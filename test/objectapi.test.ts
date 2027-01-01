/** The per-object deploy route: objects SailPoint's import API skips are written through their own APIs. */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { item } from '../src/testing/fakeTenant';
import { cli as run, setup } from './helpers';

async function world() {
  const env = await setup();
  const { sbx, prd } = env;
  sbx.add(item('SOURCE', 'AD', {}, 'SBX-AD'));
  const prdAd = prd.objects['SOURCE::AD'].self!.id!;
  prd.entitlements.push({ id: 'PRD-E1', name: 'VPN', source: 'AD' });
  prd.addIdentity('own1', 'Acme Owner', 'Employees', { name: 'Acme Owner' });
  const owner = { type: 'IDENTITY', id: 'SBX-OWNER', name: 'Acme Owner' };
  const ap = sbx.add(item('ACCESS_PROFILE', 'ZZ VPN', {
    description: 'new', enabled: true, requestable: true, owner,
    source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' },
    entitlements: [{ type: 'ENTITLEMENT', id: 'SBX-E1', name: 'VPN' }],
  }));
  sbx.add(item('ROLE', 'ZZ VPN Role', {
    description: 'role', enabled: true, requestable: false, owner,
    accessProfiles: [{ type: 'ACCESS_PROFILE', id: ap.self!.id, name: 'ZZ VPN' }], entitlements: [],
  }));
  const common = { enabled: false, requestable: false, owner, source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' }, entitlements: [] };
  sbx.add(item('ACCESS_PROFILE', 'ZZ Changed', { ...common, description: 'new text' }));
  prd.add(item('ACCESS_PROFILE', 'ZZ Changed', { ...common, owner: { type: 'IDENTITY', id: 'own1', name: 'Acme Owner' },
    source: { type: 'SOURCE', id: prdAd, name: 'AD' }, description: 'old text' }));
  return { env, prdAd };
}

async function planAndApprove(run_: string, keys: string[], extra: string[] = []): Promise<number> {
  writeFileSync('select.txt', keys.join('\n') + '\n');
  assert.equal(await run('export', '--out', `${run_}.json`, '--select', 'select.txt'), 0);
  const rc = await run('plan', '--bundle', `${run_}.json`, '--run', `runs/${run_}`, '--ticket', run_, '--author', 'test-author', ...extra);
  if (rc === 0) assert.equal(await run('approve', '--run', `runs/${run_}`, '--approver', 'test-approver'), 0);
  return rc;
}

test('auto route: new and changed access profiles and roles are written with references translated, and roll back', async () => {
  const { env, prdAd } = await world();
  const { prd } = env;
  try {
    assert.equal(await planAndApprove('O1', ['ACCESS_PROFILE::ZZ VPN', 'ROLE::ZZ VPN Role', 'ACCESS_PROFILE::ZZ Changed']), 0);
    const plan = JSON.parse(readFileSync('runs/O1/plan.json', 'utf8'));
    assert.deepEqual(plan.blockers, []);
    assert.equal(await run('apply', '--run', 'runs/O1', '--actor', 'test-deployer'), 0);
    const dep = JSON.parse(readFileSync('runs/O1/deploy.json', 'utf8'));
    assert.equal(dep.method, 'auto');
    assert.equal(dep.deploy.status, 'COMPLETE');

    // References now point at the target's own ids.
    const ap = prd.objects['ACCESS_PROFILE::ZZ VPN'].object!;
    assert.equal(ap.source.id, prdAd);
    assert.equal(ap.entitlements[0].id, 'PRD-E1');
    assert.equal(ap.owner.id, 'own1');
    const role = prd.objects['ROLE::ZZ VPN Role'].object!;
    assert.equal(role.accessProfiles[0].id, ap.id);
    assert.ok(!JSON.stringify(role).includes('SBX-'), JSON.stringify(role));
    // Access profile before role (dependency order); the changed one is patched, not recreated.
    const order = prd.writes.map((w) => `${w.op} ${w.key}`);
    assert.ok(order.indexOf('create ACCESS_PROFILE::ZZ VPN') < order.indexOf('create ROLE::ZZ VPN Role'), order.join('\n'));
    const patch = prd.writes.find((w) => w.key === 'ACCESS_PROFILE::ZZ Changed')!;
    assert.equal(patch.op, 'patch');
    assert.deepEqual(patch.body, [{ op: 'replace', path: '/description', value: 'new text' }]);
    assert.equal(prd.objects['ACCESS_PROFILE::ZZ Changed'].object!.description, 'new text');

    // Rollback puts the changed object back as it was.
    assert.equal(await run('rollback', '--run', 'runs/O1', '--actor', 'test-deployer', '--reason', 'test'), 0);
    assert.equal(prd.objects['ACCESS_PROFILE::ZZ Changed'].object!.description, 'old text');
  } finally {
    await env.stop();
  }
});

test('auto route: a reference missing in the target blocks the plan before anything is written', async () => {
  const { env } = await world();
  const { sbx, prd } = env;
  try {
    sbx.add(item('ACCESS_PROFILE', 'ZZ Bad', {
      description: 'x', enabled: true, owner: { type: 'IDENTITY', id: 'SBX-OWNER', name: 'Acme Owner' },
      source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' }, entitlements: [{ type: 'ENTITLEMENT', id: 'SBX-E9', name: 'Not There' }],
    }));
    assert.equal(await planAndApprove('O2', ['ACCESS_PROFILE::ZZ Bad'], ['--skip-analysis']), 1);
    const plan = JSON.parse(readFileSync('runs/O2/plan.json', 'utf8'));
    assert.ok(plan.blockers.some((b: string) => /Deploy check: ACCESS_PROFILE::ZZ Bad: .*Not There/.test(b)), plan.blockers.join('\n'));
    assert.equal(prd.writes.length, 0);
  } finally {
    await env.stop();
  }
});

test('auto route: a refused write part-way stops, records what was written, and rollback undoes it', async () => {
  const { env } = await world();
  const { prd } = env;
  try {
    assert.equal(await planAndApprove('O3', ['ACCESS_PROFILE::ZZ Changed', 'ROLE::ZZ VPN Role', 'ACCESS_PROFILE::ZZ VPN']), 0);
    prd.failWrites.add('ZZ VPN Role');
    prd.failStatus = 400;
    assert.equal(await run('apply', '--run', 'runs/O3', '--actor', 'test-deployer'), 1);
    const dep = JSON.parse(readFileSync('runs/O3/deploy.json', 'utf8'));
    assert.equal(dep.deploy.status, 'PARTIAL');
    assert.ok(!('ROLE::ZZ VPN Role' in prd.objects));
    assert.equal(prd.objects['ACCESS_PROFILE::ZZ Changed'].object!.description, 'new text');
    prd.failWrites.clear();
    assert.equal(await run('rollback', '--run', 'runs/O3', '--actor', 'test-deployer', '--reason', 'partial'), 0);
    assert.equal(prd.objects['ACCESS_PROFILE::ZZ Changed'].object!.description, 'old text');
  } finally {
    await env.stop();
  }
});

test('auto route: governance groups, forms, workflows, SoD policies and lifecycle states use their own APIs', async () => {
  const { env } = await world();
  const { sbx, prd } = env;
  try {
    const owner = { type: 'IDENTITY', id: 'SBX-OWNER', name: 'Acme Owner' };
    const prof = (t: typeof sbx) => t.objects['IDENTITY_PROFILE::Employees'];
    const sbxProf = prof(sbx).self!;
    sbx.add(item('GOVERNANCE_GROUP', 'ZZ Approvers', { description: 'g', owner }));
    sbx.add(item('FORM_DEFINITION', 'ZZ Form', { description: 'new form', owner, formElements: [] }));
    prd.add(item('FORM_DEFINITION', 'ZZ Form', { description: 'old form', owner: { type: 'IDENTITY', id: 'own1', name: 'Acme Owner' }, formElements: [] }));
    sbx.add(item('WORKFLOW', 'ZZ Flow', { description: 'v2', owner, enabled: false, definition: { start: 'a', steps: {} }, trigger: null }));
    prd.add(item('WORKFLOW', 'ZZ Flow', { description: 'v1', owner: { type: 'IDENTITY', id: 'own1', name: 'Acme Owner' }, enabled: false, definition: { start: 'a', steps: {} }, trigger: null }));
    sbx.add(item('SOD_POLICY', 'ZZ SoD', { description: 's', ownerRef: owner, type: 'GENERAL', policyQuery: 'name:nobody', state: 'ENFORCED' }));
    sbx.add(item('LIFECYCLE_STATE', 'ZZ Leave', {
      technicalName: 'zzleave', enabled: true, description: 'l',
      identityProfileRef: { type: 'IDENTITY_PROFILE', id: sbxProf.id, name: sbxProf.name },
    }));
    const keys = ['GOVERNANCE_GROUP::ZZ Approvers', 'FORM_DEFINITION::ZZ Form', 'WORKFLOW::ZZ Flow', 'SOD_POLICY::ZZ SoD', 'LIFECYCLE_STATE::ZZ Leave'];
    assert.equal(await planAndApprove('O4', keys, ['--skip-analysis']), 0, JSON.stringify(JSON.parse(readFileSync('runs/O4/plan.json', 'utf8')).blockers));
    assert.equal(await run('apply', '--run', 'runs/O4', '--actor', 'test-deployer'), 0);
    const ops = Object.fromEntries(prd.writes.map((w) => [w.key, w.op]));
    assert.deepEqual(ops, {
      'GOVERNANCE_GROUP::ZZ Approvers': 'create', 'FORM_DEFINITION::ZZ Form': 'patch', 'WORKFLOW::ZZ Flow': 'put',
      'SOD_POLICY::ZZ SoD': 'create', 'LIFECYCLE_STATE::ZZ Leave': 'create',
    });
    assert.equal(prd.objects['SOD_POLICY::ZZ SoD'].object!.policyQuery, 'name:nobody');
    assert.equal(prd.objects['WORKFLOW::ZZ Flow'].object!.description, 'v2');
    // SailPoint refuses another query on an existing policy: said by the plan, not by the deploy.
    sbx.objects['SOD_POLICY::ZZ SoD'].object!.description = 's2';
    assert.equal(await planAndApprove('O4S', ['SOD_POLICY::ZZ SoD'], ['--skip-analysis']), 0);
    assert.equal(await run('apply', '--run', 'runs/O4S', '--actor', 'test-deployer'), 0);
    sbx.objects['SOD_POLICY::ZZ SoD'].object!.policyQuery = 'name:somebody';
    await planAndApprove('O4Q', ['SOD_POLICY::ZZ SoD'], ['--skip-analysis']);
    // One with two lists takes only its changed fields; its tags are kept in capitals.
    const two = (right: string, tags: string[]) => ({ description: right, ownerRef: owner, type: 'CONFLICTING_ACCESS_BASED', state: 'ENFORCED', tags, conflictingAccessCriteria: { leftCriteria: { name: 'A', criteriaList: [] }, rightCriteria: { name: right, criteriaList: [] } } });
    sbx.add(item('SOD_POLICY', 'ZZ Two', two('new', ['acme-x'])));
    prd.add(item('SOD_POLICY', 'ZZ Two', { ...two('old', ['ACMEX']), ownerRef: { type: 'IDENTITY', id: 'own1', name: 'Acme Owner' } }));
    assert.equal(await planAndApprove('O4T', ['SOD_POLICY::ZZ Two'], ['--skip-analysis']), 0);
    assert.deepEqual(JSON.parse(readFileSync('runs/O4T/plan.json', 'utf8')).modifies['SOD_POLICY::ZZ Two'].map((c: any) => c.path), ['conflictingAccessCriteria.rightCriteria.name', 'description']);
    assert.equal(await run('apply', '--run', 'runs/O4T', '--actor', 'test-deployer'), 0);
    assert.equal(prd.objects['SOD_POLICY::ZZ Two'].object!.conflictingAccessCriteria.rightCriteria.name, 'new');
    // Who made or last changed a policy is history: no difference.
    sbx.objects['SOD_POLICY::ZZ SoD'].object!.policyQuery = 'name:nobody';
    Object.assign(sbx.objects['SOD_POLICY::ZZ SoD'].object!, { creatorId: 'a1', modifierId: 'b1' });
    await planAndApprove('O4H', ['SOD_POLICY::ZZ SoD'], ['--skip-analysis']);
    assert.deepEqual(JSON.parse(readFileSync('runs/O4H/plan.json', 'utf8')).modifies, {});
    assert.match(JSON.stringify(JSON.parse(readFileSync('runs/O4Q/plan.json', 'utf8')).blockers), /doesn't let the query of an existing one be changed/);
    // Longer than SailPoint takes: said in the plan. An old, longer one that nobody changes is left alone.
    sbx.add(item('ACCESS_PROFILE', 'ZZ Long', { owner, description: 'x'.repeat(2001), entitlements: [] }));
    await planAndApprove('O4L', ['ACCESS_PROFILE::ZZ Long'], ['--skip-analysis']);
    assert.match(JSON.stringify(JSON.parse(readFileSync('runs/O4L/plan.json', 'utf8')).blockers), /its description has 2,001 characters, and SailPoint accepts 2,000/);
    prd.ignorePatch.add('ZZ Form');
    assert.equal(prd.objects['FORM_DEFINITION::ZZ Form'].object!.description, 'new form');
    assert.equal(prd.objects['LIFECYCLE_STATE::ZZ Leave'].object!.identityProfileRef.id, prof(prd).self!.id);
    assert.equal(await run('rollback', '--run', 'runs/O4', '--actor', 'test-deployer', '--reason', 'test'), 0);
    assert.equal(prd.objects['WORKFLOW::ZZ Flow'].object!.description, 'v1');
    assert.equal(prd.objects['FORM_DEFINITION::ZZ Form'].object!.description, 'old form');
  } finally {
    await env.stop();
  }
});

test('owners that identity search does not return are found from the target\'s own objects', async () => {
  const { env } = await world();
  const { sbx, prd } = env;
  try {
    // Like a real tenant: "Pat Owner" owns objects in the target but isn't in the identities search index.
    prd.add(item('ACCESS_PROFILE', 'Existing Owned', { owner: { type: 'IDENTITY', id: 'PRD-OWNER', name: 'Pat Owner' }, entitlements: [] }));
    sbx.add(item('ACCESS_PROFILE', 'ZZ Admin Owned', {
      description: 'x', enabled: true, requestable: false, owner: { type: 'IDENTITY', id: 'SBX-OWNER', name: 'Pat Owner' },
      source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' }, entitlements: [{ type: 'ENTITLEMENT', id: 'SBX-E1', name: 'VPN' }],
    }));
    assert.equal(await planAndApprove('O5', ['ACCESS_PROFILE::ZZ Admin Owned']), 0,
      JSON.stringify(JSON.parse(readFileSync('runs/O5/plan.json', 'utf8')).blockers));
    assert.equal(await run('apply', '--run', 'runs/O5', '--actor', 'test-deployer'), 0);
    assert.equal(prd.objects['ACCESS_PROFILE::ZZ Admin Owned'].object!.owner.id, 'PRD-OWNER');
  } finally {
    await env.stop();
  }
});

// ------------------------------------------------------------------------------------------- pausing

const O4 = ['ACCESS_PROFILE::ZZ Changed', 'ROLE::ZZ VPN Role', 'ACCESS_PROFILE::ZZ VPN'];
const journal = () => JSON.parse(readFileSync('runs/O4/deploy-journal.json', 'utf8'));
const deployStatus = () => JSON.parse(readFileSync('runs/O4/deploy.json', 'utf8')).deploy.status;

test('a deploy that SailPoint stops answering part-way is paused, then resumed without writing anything twice', async () => {
  const { env } = await world();
  const { prd } = env;
  try {
    assert.equal(await planAndApprove('O4', O4), 0);
    prd.failWrites.add('ZZ VPN Role');
    assert.equal(await run('apply', '--run', 'runs/O4', '--actor', 'test-deployer'), 75, 'try again later');
    assert.equal(deployStatus(), 'PAUSED');
    assert.deepEqual(journal().written.map((c: { key: string }) => c.key).sort(), ['ACCESS_PROFILE::ZZ Changed', 'ACCESS_PROFILE::ZZ VPN']);
    assert.equal(journal().pause.reason, 'unavailable');
    prd.failWrites.clear();
    const before = prd.calls.filter((c) => c.startsWith('POST') && /access-profiles/.test(c)).length;
    assert.equal(await run('apply', '--run', 'runs/O4', '--actor', 'test-deployer'), 0);
    assert.equal(deployStatus(), 'COMPLETE');
    assert.equal(prd.calls.filter((c) => c.startsWith('POST') && /access-profiles/.test(c)).length, before, 'access profiles not created again');
    assert.ok('ROLE::ZZ VPN Role' in prd.objects);
    assert.equal(journal().resumes.length, 1);
    const created = JSON.parse(readFileSync('runs/O4/deploy.json', 'utf8')).objects.filter((c: { action: string }) => c.action === 'created').map((c: { key: string }) => c.key).sort();
    assert.deepEqual(created, ['ACCESS_PROFILE::ZZ VPN', 'ROLE::ZZ VPN Role'], 'rollback still knows what this deploy created');
  } finally {
    await env.stop();
  }
});

test('a paused deploy is not resumed when the target changed since the plan; it can be rolled back', async () => {
  const { env } = await world();
  const { prd } = env;
  try {
    assert.equal(await planAndApprove('O4', O4), 0);
    prd.failWrites.add('ZZ VPN Role');
    assert.equal(await run('apply', '--run', 'runs/O4', '--actor', 'test-deployer'), 75);
    prd.failWrites.clear();
    prd.add(item('ROLE', 'ZZ VPN Role', { description: 'made by someone else' }));
    assert.equal(await run('apply', '--run', 'runs/O4', '--actor', 'test-deployer'), 1);
    assert.equal(prd.objects['ROLE::ZZ VPN Role'].object!.description, 'made by someone else', 'not overwritten');
    assert.equal(deployStatus(), 'PAUSED');
    delete prd.objects['ROLE::ZZ VPN Role'];
    assert.equal(await run('rollback', '--run', 'runs/O4', '--actor', 'test-deployer', '--reason', 'target changed'), 0);
    assert.equal(prd.objects['ACCESS_PROFILE::ZZ Changed'].object!.description, 'old text');
  } finally {
    await env.stop();
  }
});

test('a paused deploy can only be resumed within the limit, and reminders go out at 15 minutes, 1 hour and 4 hours', async () => {
  const { env } = await world();
  const { prd } = env;
  try {
    assert.equal(await planAndApprove('O4', O4), 0);
    prd.failWrites.add('ZZ VPN Role');
    assert.equal(await run('apply', '--run', 'runs/O4', '--actor', 'test-deployer'), 75);
    const { runPausedReminders } = await import('../src/engine');
    const o = { runsDir: 'runs', dataDir: '.', policyPath: null };
    const since = Date.parse(journal().firstPausedAt);
    assert.deepEqual(await runPausedReminders(o, new Date(since + 5 * 60_000)), []);
    assert.deepEqual(await runPausedReminders(o, new Date(since + 20 * 60_000)), [{ id: 'O4', after: '15m' }]);
    assert.deepEqual(await runPausedReminders(o, new Date(since + 25 * 60_000)), [], 'once each');
    assert.deepEqual(await runPausedReminders(o, new Date(since + 5 * 3600_000)), [{ id: 'O4', after: '4h' }], 'only the latest one that is due');
    assert.deepEqual(journal().alerts, ['15m', '1h', '4h']);
    prd.failWrites.clear();
    process.env.ISCDM_RESUME_LIMIT_HOURS = '0';
    try {
      assert.equal(await run('apply', '--run', 'runs/O4', '--actor', 'test-deployer'), 1);
    } finally {
      delete process.env.ISCDM_RESUME_LIMIT_HOURS;
    }
    assert.ok(!('ROLE::ZZ VPN Role' in prd.objects), 'nothing more written after the limit');
  } finally {
    await env.stop();
  }
});

// ---------------------------------------------------------------------------------------- holding back

test('an object refused for a switched-off feature is held back with what needs it; the rest deploys, and it can be deployed later', async () => {
  const { env } = await world();
  const { prd, sbx } = env;
  try {
    assert.equal(await planAndApprove('O5', ['ACCESS_PROFILE::ZZ Changed', 'ROLE::ZZ VPN Role', 'ACCESS_PROFILE::ZZ VPN']), 0);
    const refusal = { status: 403, body: { messages: [{ text: 'Usage of the External HTTP Action is disabled for your tenant. Contact support to re-enable' }] } };
    for (const p of ['POST /access-profiles/v1', 'POST /v3/access-profiles', 'POST /beta/access-profiles']) prd.answers.set(p, refusal);
    assert.equal(await run('apply', '--run', 'runs/O5', '--actor', 'test-deployer'), 0, 'not a failure');
    const dep = JSON.parse(readFileSync('runs/O5/deploy.json', 'utf8'));
    assert.equal(dep.deploy.status, 'COMPLETE');
    assert.deepEqual(dep.heldBack.map((h: { key: string }) => h.key), ['ACCESS_PROFILE::ZZ VPN', 'ROLE::ZZ VPN Role']);
    assert.match(dep.heldBack[0].reason, /switched off creating or changing workflows that contain an HTTP action/);
    assert.equal(dep.heldBack[1].because, 'ACCESS_PROFILE::ZZ VPN');
    assert.equal(prd.objects['ACCESS_PROFILE::ZZ Changed'].object!.description, 'new text', 'the rest deployed');
    assert.ok(!('ROLE::ZZ VPN Role' in prd.objects), 'nothing of the held-back objects written');
    const { status } = await import('../src/report');
    const { Run } = await import('../src/run');
    const r = new Run('runs/O5');
    assert.match(status(r)[0], /, 2 held back$/);

    // SailPoint switches it back on: deploy the held-back objects under the same approval.
    prd.answers.clear();
    const { deployHeldBack } = await import('../src/pipeline');
    const { IscClient } = await import('../src/client');
    const target = new IscClient({ name: 'prd', baseUrl: prd.baseUrl, clientId: 'x', clientSecret: 'y' });
    const source = new IscClient({ name: 'sbx', baseUrl: sbx.baseUrl, clientId: 'x', clientSecret: 'y' });
    const out = await deployHeldBack(r, target, source, 'test-deployer');
    assert.deepEqual(out.deployed.sort(), ['ACCESS_PROFILE::ZZ VPN', 'ROLE::ZZ VPN Role']);
    assert.deepEqual(out.stillHeld, []);
    assert.ok('ROLE::ZZ VPN Role' in prd.objects);
    assert.doesNotMatch(status(r)[0], /held back/);
    // Rollback knows about everything now written.
    assert.equal(await run('rollback', '--run', 'runs/O5', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
    assert.ok(!('ROLE::ZZ VPN Role' in prd.objects));
  } finally {
    await env.stop();
  }
});

test('held-back objects are not deployed later if they changed in the sandbox since the plan', async () => {
  const { env } = await world();
  const { prd, sbx } = env;
  try {
    assert.equal(await planAndApprove('O6', ['ACCESS_PROFILE::ZZ VPN']), 0);
    prd.answers.set('POST /access-profiles/v1', { status: 403, body: 'External HTTP action is disabled for this tenant' });
    assert.equal(await run('apply', '--run', 'runs/O6', '--actor', 'test-deployer'), 0);
    prd.answers.clear();
    sbx.objects['ACCESS_PROFILE::ZZ VPN'].object!.description = 'changed later';
    const { deployHeldBack } = await import('../src/pipeline');
    const { IscClient } = await import('../src/client');
    const { Run } = await import('../src/run');
    const target = new IscClient({ name: 'prd', baseUrl: prd.baseUrl, clientId: 'x', clientSecret: 'y' });
    const source = new IscClient({ name: 'sbx', baseUrl: sbx.baseUrl, clientId: 'x', clientSecret: 'y' });
    await assert.rejects(deployHeldBack(new Run('runs/O6'), target, source, 'test-deployer'), /ACCESS_PROFILE::ZZ VPN was changed in sbx after the plan/);
    assert.ok(!('ACCESS_PROFILE::ZZ VPN' in prd.objects));
  } finally {
    await env.stop();
  }
});

test('a state SailPoint gives a new profile a moment later is updated, not created twice', async () => {
  const { env } = await world();
  const { sbx, prd } = env;
  try {
    const prof = sbx.objects['IDENTITY_PROFILE::Employees'].self!;
    sbx.add(item('LIFECYCLE_STATE', 'Leave of Absence', { technicalName: 'leaveOfAbsence', enabled: true, description: 'ours', identityProfileRef: { type: 'IDENTITY_PROFILE', id: prof.id, name: prof.name } }));
    assert.equal(await planAndApprove('O9', ['LIFECYCLE_STATE::Leave of Absence'], ['--skip-analysis']), 0);
    prd.lateStates.push({ name: 'Leave of Absence', technicalName: 'leaveOfAbsence', enabled: false, description: null });
    rmSync('runs/O9/plan-options.json'); // they come while it is written, and not to the checks right before it
    assert.equal(await run('apply', '--run', 'runs/O9', '--actor', 'test-deployer'), 0);
    const states = Object.values(prd.objects).filter((o) => (o.object as any)?.technicalName === 'leaveOfAbsence');
    assert.deepEqual(states.map((o) => [(o.object as any).description, (o.object as any).enabled]), [['ours', true]]);
    assert.ok(!prd.writes.some((w) => w.op === 'create' && w.key.startsWith('LIFECYCLE_STATE')));
  } finally {
    await env.stop();
  }
});

test('a new profile comes with states of its own: their name stays, and no two states get the same priority', async () => {
  const { env } = await world();
  const { sbx, prd } = env;
  try {
    const prof = sbx.objects['IDENTITY_PROFILE::Employees'].self!;
    const state = (name: string, priority: number, more = {}) => ({ name, technicalName: name.toLowerCase(), enabled: true, priority, description: 'ours', ...more });
    for (const x of [state('active', 10, { identityState: null }), state('leaver', 20), state('inactive', 30)]) sbx.add(item('LIFECYCLE_STATE', x.name, { ...x, identityProfileRef: { type: 'IDENTITY_PROFILE', id: prof.id, name: prof.name } }));
    assert.equal(await planAndApprove('O9B', ['LIFECYCLE_STATE::active', 'LIFECYCLE_STATE::leaver', 'LIFECYCLE_STATE::inactive'], ['--skip-analysis']), 0);
    // "inactive" holds the number "active" needs and is deployed too; "guest" holds the one of "leaver" and isn't.
    prd.lateStates.push(state('Active', 5, { ownOfSailPoint: true, description: null, identityState: 'ACTIVE' }), state('Inactive', 10, { ownOfSailPoint: true, description: null }), state('Guest', 20));
    rmSync('runs/O9B/plan-options.json'); // they come while it is written, and not to the checks right before it
    assert.equal(await run('apply', '--run', 'runs/O9B', '--actor', 'test-deployer'), 0);
    const now = Object.fromEntries(Object.values(prd.objects).filter((o) => o.self?.type === 'LIFECYCLE_STATE').map((o) => [(o.object as any).technicalName, [(o.object as any).name, (o.object as any).priority, (o.object as any).description]]));
    assert.deepEqual([now.active, now.inactive, now.guest], [['Active', 10, 'ours'], ['Inactive', 30, 'ours'], ['Guest', 20, 'ours']]);
    assert.ok(now.leaver[1] > 30, String(now.leaver));
    const done = JSON.parse(readFileSync('runs/O9B/deploy.json', 'utf8')).objects;
    assert.deepEqual(Object.fromEntries(done.map((x: any) => [x.key.split(' / ').pop(), x.kept])), { active: ['name', 'identityState'], leaver: ['priority'], inactive: ['name'] });
  } finally {
    await env.stop();
  }
});

test('what an object names by id alone becomes the target\'s own: access profiles, segments, approval steps, forms', async () => {
  const { env, prdAd } = await world();
  const { sbx, prd } = env;
  try {
    const owner = { type: 'IDENTITY', id: 'SBX-OWNER', name: 'Acme Owner' };
    const prdOwner = { type: 'IDENTITY', id: 'own1', name: 'Acme Owner' };
    const idOf = (type: string) => (type === 'ACCESS_PROFILE' ? randomUUID().replace(/-/g, '') : randomUUID());
    const both = (type: string, name: string, extra: any = {}, there: any = extra): [string, string] => {
      const a = sbx.add(item(type, name, { description: 'x', owner, ...extra }, idOf(type)));
      const b = prd.add(item(type, name, { description: 'x', owner: prdOwner, ...there }, idOf(type)));
      return [a.self!.id!, b.self!.id!];
    };
    const [sap, pap] = both('ACCESS_PROFILE', 'ZZ There', { entitlements: [], source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' } }, { entitlements: [], source: { type: 'SOURCE', id: prdAd, name: 'AD' } });
    const [sflow, pflow] = both('WORKFLOW', 'ZZ Decide', { enabled: false, definition: { start: 'a', steps: {} } });
    const [sform, pform] = both('FORM_DEFINITION', 'ZZ Ask', { formElements: [] });
    const srcId = randomUUID().replace(/-/g, '');
    const prdSrc = randomUUID().replace(/-/g, '');
    sbx.add(item('SOURCE', 'ZZ Payroll', {}, srcId));
    prd.add(item('SOURCE', 'ZZ Payroll', {}, prdSrc));
    sbx.segments.push({ id: '11111111-1111-4111-8111-111111111111', name: 'Acme West' });
    prd.segments.push({ id: '22222222-2222-4222-8222-222222222222', name: 'Acme West' });
    const attribute = (value: string, text: string) => ({ attributes: [{ key: 'iscRisk', name: 'Risk', description: text, values: [{ value, name: value }] }] });
    prd.metadata.push({ key: 'iscRisk', name: 'Risk', values: [{ value: 'high' }] });
    sbx.add(item('ROLE', 'ZZ Named', {
      description: 'r', owner, enabled: true, requestable: true, accessProfiles: [{ type: 'ACCESS_PROFILE', id: sap, name: 'ZZ There' }], entitlements: [],
      segments: ['11111111-1111-4111-8111-111111111111'], additionalOwners: [owner], accessModelMetadata: attribute('high', 'sandbox text'), dimensional: true, privilegeLevel: 'HIGH',
      membership: { type: 'STANDARD', criteria: { operation: 'EQUALS', key: { type: 'ACCOUNT', property: 'attribute.memberOf', sourceId: srcId }, stringValue: 'x' } },
      accessRequestConfig: { formDefinitionId: sform, approvalSchemes: [{ approverType: 'WORKFLOW', approverId: sflow }, { approverType: 'MANAGER', approverId: null }] },
    }));
    const of = (t: typeof sbx) => { const p = t.objects['IDENTITY_PROFILE::Employees'].self!; return { type: 'IDENTITY_PROFILE', id: p.id, name: p.name }; };
    sbx.add(item('LIFECYCLE_STATE', 'ZZ Leave', { technicalName: 'zzleave', enabled: true, accessProfileIds: [sap], accountActions: [{ action: 'DISABLE', sourceIds: [srcId] }], identityProfileRef: of(sbx) }));
    assert.equal(await planAndApprove('O7', ['ROLE::ZZ Named', 'LIFECYCLE_STATE::ZZ Leave'], ['--skip-analysis']), 0, JSON.stringify(JSON.parse(readFileSync('runs/O7/plan.json', 'utf8')).blockers));
    assert.ok(JSON.parse(readFileSync('runs/O7/plan.json', 'utf8')).cautions.some((c: any) => /dimensions/.test(c.text)));
    assert.equal(await run('apply', '--run', 'runs/O7', '--actor', 'test-deployer'), 0);
    const role = prd.objects['ROLE::ZZ Named'].object!;
    assert.equal(role.accessProfiles[0].id, pap);
    assert.deepEqual(role.segments, ['22222222-2222-4222-8222-222222222222']);
    assert.equal(role.accessRequestConfig.formDefinitionId, pform);
    assert.equal(role.accessRequestConfig.approvalSchemes[0].approverId, pflow);
    assert.equal(role.additionalOwners[0].id, 'own1');
    assert.equal(role.accessModelMetadata.attributes[0].values[0].value, 'high');
    assert.deepEqual(prd.objects['LIFECYCLE_STATE::ZZ Leave'].object!.accessProfileIds, [pap]);
    assert.deepEqual(prd.objects['LIFECYCLE_STATE::ZZ Leave'].object!.accountActions[0].sourceIds, [prdSrc]);
    assert.equal(role.membership.criteria.key.sourceId, prdSrc);
    assert.equal(await run('verify', '--run', 'runs/O7', '--actor', 'test-deployer'), 0, readFileSync('runs/O7/verify.json', 'utf8'));
    // Also with an access profile that is switched off there, which SailPoint's export leaves out of the state.
    prd.objects['ACCESS_PROFILE::ZZ There'].object!.enabled = false;
    // The same again: nothing differs, though every id does.
    writeFileSync('select.txt', 'ROLE::ZZ Named\nLIFECYCLE_STATE::ZZ Leave\n');
    assert.equal(await run('export', '--out', 'again.json', '--select', 'select.txt'), 0);
    await run('plan', '--bundle', 'again.json', '--run', 'runs/O8', '--ticket', 'O8', '--author', 'test-author', '--skip-analysis');
    const again = JSON.parse(readFileSync('runs/O8/plan.json', 'utf8'));
    assert.deepEqual([again.adds, again.modifies], [[], {}]);
    assert.equal(await run('rollback', '--run', 'runs/O7', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
    assert.equal(prd.objects['ROLE::ZZ Named'], undefined);
    // Missing in the target: said when planning, before anything is written.
    prd.segments.length = 0;
    prd.metadata.length = 0;
    assert.notEqual(await planAndApprove('O9', ['ROLE::ZZ Named'], ['--skip-analysis']), 0);
    const missing = JSON.parse(readFileSync('runs/O9/plan.json', 'utf8')).blockers.join('\n');
    assert.match(missing, /segment "Acme West"/);
    assert.match(missing, /"Risk"/);
  } finally {
    await env.stop();
  }
});

test('an object SailPoint leaves out of an export, though it is there, is not taken for new or for deleted', async () => {
  const { env } = await world();
  const { sbx, prd } = env;
  try {
    const of = (t: typeof sbx) => { const p = t.objects['IDENTITY_PROFILE::Employees'].self!; return { type: 'IDENTITY_PROFILE', id: p.id, name: p.name }; };
    const state = (t: typeof sbx, name: string, description: string) => t.add(item('LIFECYCLE_STATE', name, { technicalName: name.replace(/ /g, '').toLowerCase(), enabled: true, description, identityProfileRef: of(t) }));
    state(sbx, 'ZZ Leave', 'new');
    state(prd, 'ZZ Leave', 'old');
    state(prd, 'ZZ Hire', 'x');
    prd.hiddenFromExport.add('LIFECYCLE_STATE::ZZ Leave');
    assert.equal(await planAndApprove('L1', ['LIFECYCLE_STATE::ZZ Leave'], ['--skip-analysis']), 0);
    const l1 = JSON.parse(readFileSync('runs/L1/plan.json', 'utf8'));
    assert.deepEqual([l1.adds, Object.values(l1.modifies).flat().map((c: any) => [c.path, c.target, c.bundle])], [[], [['description', 'old', 'new']]], 'read from its profile');
    prd.hiddenFromExport.clear();
    // Left out while planning and listed again afterwards: nobody changed anything.
    prd.hiddenFromExport.add('LIFECYCLE_STATE::ZZ Hire');
    assert.equal(await planAndApprove('L2', ['LIFECYCLE_STATE::ZZ Leave'], ['--skip-analysis']), 0);
    prd.hiddenFromExport.clear();
    assert.equal(await run('apply', '--run', 'runs/L2', '--actor', 'test-deployer'), 0);
    assert.equal(await run('verify', '--run', 'runs/L2', '--actor', 'test-deployer'), 0);
    assert.deepEqual(JSON.parse(readFileSync('runs/L2/verify.json', 'utf8')).configCheck.otherChanges, []);
    delete prd.objects['LIFECYCLE_STATE::ZZ Hire'];
    assert.equal(await run('verify', '--run', 'runs/L2', '--actor', 'test-deployer'), 0);
    assert.deepEqual(JSON.parse(readFileSync('runs/L2/verify.json', 'utf8')).configCheck.otherChanges, ['LIFECYCLE_STATE::Employees / ZZ Hire'], 'one that is really gone is still said');
    // One this deployment has just created, which no export lists yet: asked for by its id.
    state(sbx, 'ZZ Fresh', 'made');
    assert.equal(await planAndApprove('L3', ['LIFECYCLE_STATE::ZZ Fresh'], ['--skip-analysis']), 0);
    prd.hiddenFromExport.add('LIFECYCLE_STATE::ZZ Fresh');
    assert.equal(await run('apply', '--run', 'runs/L3', '--actor', 'test-deployer'), 0);
    assert.equal(await run('verify', '--run', 'runs/L3', '--actor', 'test-deployer'), 0);
    const check = () => JSON.parse(readFileSync('runs/L3/verify.json', 'utf8')).configCheck;
    assert.deepEqual([check().missing, check().mismatched], [[], {}]);
    const fresh = Object.keys(prd.objects).find((k) => k.includes('ZZ Fresh'))!;
    delete prd.objects[fresh];
    assert.notEqual(await run('verify', '--run', 'runs/L3', '--actor', 'test-deployer'), 0);
    assert.equal(check().missing.length, 1, 'gone is still missing');
  } finally {
    await env.stop();
  }
});

test('the subscription of a workflow is no object of its own, and a role has no comments on its revocation', async () => {
  const { normalize } = await import('../src/spconfig');
  const doc = (objects: any[]) => ({ objects } as any);
  const sub = (name: string, type: string) => ({ self: { type: 'TRIGGER_SUBSCRIPTION', name }, object: { name, type, triggerId: 'idn:identity-created' } });
  assert.deepEqual(Object.keys(normalize(doc([sub('ZZ Flow', 'WORKFLOW'), sub('ZZ Hook', 'HTTP')]))), ['TRIGGER_SUBSCRIPTION::ZZ Hook']);
  const role = (revocationRequestConfig: any) => normalize(doc([{ self: { type: 'ROLE', name: 'R' }, object: { name: 'R', revocationRequestConfig } }]));
  assert.deepEqual(role({ approvalSchemes: [{ approverType: 'OWNER' }], commentsRequired: true }), role({ approvalSchemes: [{ approverType: 'OWNER' }] , commentsRequired: null }));
});
