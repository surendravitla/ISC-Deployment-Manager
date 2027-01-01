/** The app-first flow through the engine: compare, create, approve by group, deploy + verify, roll back. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  EngineError, capabilities, decide, getDeployment, findInDeployments, getScan, listDeployments, reportHtml, startDeploy, startPlan,
  startVerify, approvalQueue, deployProgress, overlapsForKeys, withdraw, gitPreview, gitSave, gitZip, startRetryCleanup, startRollback, startScan,
} from '../src/engine';
import { waitForJob } from '../src/jobs';
import { clearGroupCache } from '../src/roles';
import { Env, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const author = { name: 'test-author', identityId: 'id-test-author' };
const approver = { name: 'test-approver', identityId: 'id-test-approver' };
const deployer = { name: 'test-deployer', identityId: 'id-test-deployer' };
const mallory = { name: 'mallory', identityId: 'id-mallory' };

beforeEach(async () => {
  env = await setup();
  clearGroupCache();
  env.prd.groups['Deployment Approvers'] = { id: 'wg1', members: [{ id: 'id-test-approver', name: 'Acme Approver', email: 'test-approver@acme.test' }] };
  env.prd.groups['Deployment Operators'] = { id: 'wg2', members: [{ id: 'id-test-deployer', name: 'Acme Deployer', email: 'test-deployer@acme.test' }] };
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },
    verify_wait_seconds: 0,
    roles: { approvers: { groups: ['Deployment Approvers'] }, deployers: { groups: ['Deployment Operators'] }, authors: { users: ['test-author'] } },
  }));
});
afterEach(async () => { await env.stop(); });

async function expectError(p: Promise<unknown>, status: number, text?: RegExp): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof EngineError && e.status === status && (!text || text.test(e.message)));
}

async function createCHG1(): Promise<string> {
  const scan = await startScan(o(), author);
  assert.equal((await waitForJob(o().dataDir, scan.id)).status, 'succeeded');
  const s = getScan(o())!;
  const byKey = Object.fromEntries(s.objects.map((x) => [x.key, x.status]));
  assert.equal(byKey['TRANSFORM::New Transform'], 'new');
  assert.equal(byKey['SOURCE::HR'], 'changed');
  assert.equal(byKey['TRANSFORM::Email Lower'], 'same');
  const job = await startPlan(o(), author, {
    ticket: 'CHG1', title: 'Acme HR mapping', keys: ['SOURCE::HR', 'IDENTITY_PROFILE::Employees', 'TRANSFORM::New Transform'], canaries: ['u1', 'u2'],
  });
  const done = await waitForJob(o().dataDir, job.id);
  assert.equal(done.status, 'succeeded', done.error);
  return job.deploymentId;
}

test('a server with nobody listed tells its admins that everyone can open it', async () => {
  const path = o().policyPath, before = readFileSync(path, 'utf8');
  const admin = { name: 'tenant.admin', authorities: ['ORG_ADMIN'] };
  const say = async (roles: object, who: { name: string; authorities?: string[] } = admin) => { writeFileSync(path, JSON.stringify({ approval_levels: { check: false }, ...JSON.parse(before), roles })); return (await capabilities(o(), who)).openToEveryone; };
  const web = process.env.ISCDM_WEB, one = { groups: [], users: ['someone'] };
  try {
    delete process.env.ISCDM_WEB;
    assert.equal(await say({}), null, 'one person at a computer');
    process.env.ISCDM_WEB = '1';
    assert.equal(await say({}), 'approve');
    assert.equal(await say({ approvers: one }), 'open');
    assert.equal(await say({ viewers: one }), null);
    assert.equal(await say({}, mallory), null, 'only admins are told');
  } finally {
    if (web === undefined) delete process.env.ISCDM_WEB; else process.env.ISCDM_WEB = web;
    writeFileSync(path, before);
  }
});

test('roles decide who can create, approve and deploy', async () => {
  const caps = await capabilities(o(), author);
  assert.ok(caps.canAuthor);
  assert.ok(!caps.canDeploy);
  assert.equal(caps.roles.approvers, 'group "Deployment Approvers"');
  await expectError(startScan(o(), mallory), 403, /create deployments/);
  const id = await createCHG1();
  let d = await getDeployment(o(), id, mallory);
  assert.equal(d.approval.canDecide, false);
  assert.match(d.approval.cannotDecideReason!, /Deployment Approvers/);
  await expectError(decide(o(), id, mallory, 'approve'), 409, /Deployment Approvers/);
  await expectError(decide(o(), id, author, 'approve'), 409, /wrote this change/);
  d = await decide(o(), id, approver, 'approve', 'Looks right');
  assert.equal(d.approval.have, 1);
  assert.equal(d.status, 'Approved, not deployed');
  // approver approved, so can't deploy; test-author isn't a deployer; deployer is
  await expectError(startDeploy(o(), id, approver), 403, /Deployment Operators/);
  await expectError(startDeploy(o(), id, author), 403);
  const dd = await getDeployment(o(), id, deployer);
  assert.ok(dd.actions.canDeploy, dd.actions.cannotDeployReason ?? '');
});

test('full app flow: create, approve, deploy and verify, roll back, report', async () => {
  const id = await createCHG1();
  assert.equal(listDeployments(o())[0].status, 'Waiting for approval');
  // An object's name, or the words people say for it, finds the deployments that hold it.
  const hit = findInDeployments(o(), 'new transform');
  assert.deepEqual([hit.length, hit[0].id, hit[0].objects[0].key, hit[0].objects[0].does], [1, id, 'TRANSFORM::New Transform', 'new']);
  assert.deepEqual([findInDeployments(o(), 'nothing like this'), findInDeployments(o(), 'ne')], [[], []]);
  await decide(o(), id, approver, 'approve');
  const dep = await startDeploy(o(), id, deployer);
  const depDone = await waitForJob(o().dataDir, dep.id);
  assert.equal(depDone.status, 'succeeded', depDone.error);
  assert.deepEqual((depDone.result as any).verified, true);
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 500);
  let d = await getDeployment(o(), id, deployer);
  assert.equal(d.status, 'Deployed and verified');
  assert.ok(d.actions.canRollback);
  await expectError(startRollback(o(), id, deployer, '  '), 400, /why/);
  const rb = await startRollback(o(), id, deployer, 'HR team asked to wait');
  assert.equal((await waitForJob(o().dataDir, rb.id)).status, 'succeeded');
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 100);
  d = await getDeployment(o(), id, deployer);
  assert.equal(d.status, 'Rolled back');
  assert.equal(d.lastJob?.kind, 'rollback');
  const html = reportHtml(o(), id);
  assert.match(html, /Rolled back/);
  assert.match(html, /HR team asked to wait/);
  assert.match(html, /Still in the target/);
});

test('one step at a time, and inputs are checked', async () => {
  const id = await createCHG1();
  await expectError(startPlan(o(), author, { ticket: '', title: 'x', keys: ['SOURCE::HR'], canaries: [] }), 400, /ticket/);
  await expectError(startPlan(o(), author, { ticket: 'CHG2', title: 'x', keys: [], canaries: [] }), 400, /at least one/);
  await decide(o(), id, approver, 'approve');
  const first = await startDeploy(o(), id, deployer);
  await expectError(startDeploy(o(), id, deployer), 409);
  await waitForJob(o().dataDir, first.id);
  await expectError(getDeployment(o(), '../../etc', deployer), 404);
});

test('a tenant that drops CREATE_DRAFT actions: the app says what to do and continues once the draft exists', async () => {
  const { setup: setupEnv } = await import('./helpers');
  const env2 = await setupEnv();
  try {
    process.env.ISCDM_DRAFT_SLOW_SECONDS = '0';
    const { cli: run } = await import('./helpers');
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { FakeTenant, item } = await import('../src/testing/fakeTenant');
    env2.sbx.add(item('TRANSFORM', 'Only In Sandbox', { type: 'lower', attributes: {} }));
    writeFileSync('select.txt', 'TRANSFORM::Only In Sandbox\n');
    writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, deploy_via: 'confighub' }));
    assert.equal(await run('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await run('plan', '--bundle', 'bundle.json', '--run', 'runs/D1', '--ticket', 'D1', '--author', 'test-author'), 0);
    assert.equal(await run('approve', '--run', 'runs/D1', '--approver', 'test-approver'), 0);
    const prd: InstanceType<typeof FakeTenant> = env2.prd;
    prd.dropDraftActions = true;
    // Someone prepares the draft by hand in Configuration Hub a moment later.
    const timer = setInterval(() => {
      const ups = prd.uploadIds();
      // Not before the app has said that it waits: on a quick computer the draft was there before the app looked.
      if (ups.length && /draft-waiting/.test(readFileSync('runs/D1/audit.jsonl', 'utf8'))) {
        prd.prepareDraft(ups[ups.length - 1], 'by hand');
        clearInterval(timer);
      }
    }, 50);
    assert.equal(await run('apply', '--run', 'runs/D1', '--actor', 'test-deployer'), 0);
    clearInterval(timer);
    const audit = readFileSync('runs/D1/audit.jsonl', 'utf8');
    assert.match(audit, /draft-waiting/);
    assert.match(audit, /"deployed"|deploy/);
    assert.ok('TRANSFORM::Only In Sandbox' in prd.objects);
  } finally {
    delete process.env.ISCDM_DRAFT_SLOW_SECONDS;
    await env2.stop();
  }
});

test('a tenant not licensed for scheduled actions: the deploy says so at once and uses a draft prepared by hand', async () => {
  const { setup: setupEnv } = await import('./helpers');
  const env2 = await setupEnv();
  try {
    process.env.ISCDM_DRAFT_SLOW_SECONDS = '600';
    const { cli: run } = await import('./helpers');
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { FakeTenant, item } = await import('../src/testing/fakeTenant');
    env2.sbx.add(item('TRANSFORM', 'Only In Sandbox', { type: 'lower', attributes: {} }));
    writeFileSync('select.txt', 'TRANSFORM::Only In Sandbox\n');
    writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, deploy_via: 'confighub' }));
    assert.equal(await run('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await run('plan', '--bundle', 'bundle.json', '--run', 'runs/D1L', '--ticket', 'D1L', '--author', 'test-author'), 0);
    assert.equal(await run('approve', '--run', 'runs/D1L', '--approver', 'test-approver'), 0);
    const prd: InstanceType<typeof FakeTenant> = env2.prd;
    prd.noScheduledActions = true;
    // Someone prepares the draft by hand in Configuration Hub a moment later.
    const timer = setInterval(() => {
      const ups = prd.uploadIds();
      // Not before the app has said that it waits: on a quick computer the draft was there before the app looked.
      if (ups.length && /draft-waiting/.test(readFileSync('runs/D1L/audit.jsonl', 'utf8'))) {
        prd.prepareDraft(ups[ups.length - 1], 'by hand');
        clearInterval(timer);
      }
    }, 50);
    assert.equal(await run('apply', '--run', 'runs/D1L', '--actor', 'test-deployer'), 0);
    clearInterval(timer);
    const audit = readFileSync('runs/D1L/audit.jsonl', 'utf8');
    assert.match(audit, /draft-waiting.*licence/);
    assert.match(audit, /"deployed"|deploy/);
    assert.ok('TRANSFORM::Only In Sandbox' in prd.objects);
  } finally {
    delete process.env.ISCDM_DRAFT_SLOW_SECONDS;
    await env2.stop();
  }
});

test('default deploy uses SP-Config import: no draft, SailPoint preview at planning, rollback by import', async () => {
  const { setup: setupEnv, cli: run } = await import('./helpers');
  const env3 = await setupEnv();
  try {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { item } = await import('../src/testing/fakeTenant');
    env3.sbx.add(item('TRANSFORM', 'Imported One', { type: 'static', attributes: { value: 'new' } }));
    env3.prd.add(item('TRANSFORM', 'Imported One', { type: 'static', attributes: { value: 'old' } }));
    env3.sbx.add(item('ACCESS_PROFILE', 'Needs Missing Source', { source: { type: 'SOURCE', id: 'x', name: 'Nowhere' }, entitlements: [] }));
    env3.sbx.add(item('IDENTITY_PROFILE', 'Profile Missing Source', { authoritativeSource: { type: 'SOURCE', id: 'x', name: 'Nowhere' } }));
    writeFileSync('select.txt', 'TRANSFORM::Imported One\n');
    assert.equal(await run('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await run('plan', '--bundle', 'bundle.json', '--run', 'runs/I1', '--ticket', 'I1', '--author', 'test-author'), 0);
    const plan = JSON.parse(readFileSync('runs/I1/plan.json', 'utf8'));
    assert.equal(plan.importCheck.status, 'COMPLETE');
    assert.equal(env3.prd.importCount, 0); // the preview changed nothing
    assert.equal(env3.prd.objects['TRANSFORM::Imported One'].object!.attributes.value, 'old');
    assert.equal(await run('approve', '--run', 'runs/I1', '--approver', 'test-approver'), 0);
    assert.equal(await run('apply', '--run', 'runs/I1', '--actor', 'test-deployer'), 0);
    const dep = JSON.parse(readFileSync('runs/I1/deploy.json', 'utf8'));
    assert.equal(dep.method, 'auto');
    assert.ok(dep.backupJobId);
    assert.equal(Object.keys(env3.prd.drafts).length, 0); // no Configuration Hub draft involved
    assert.equal(env3.prd.objects['TRANSFORM::Imported One'].object!.attributes.value, 'new');
    assert.equal(await run('rollback', '--run', 'runs/I1', '--actor', 'test-deployer', '--reason', 'test'), 0);
    assert.equal(env3.prd.objects['TRANSFORM::Imported One'].object!.attributes.value, 'old');
    assert.equal(env3.prd.importCount, 2);

    // SailPoint's own preview finds a reference problem: the plan is blocked.
    writeFileSync('select.txt', 'ACCESS_PROFILE::Needs Missing Source\nIDENTITY_PROFILE::Profile Missing Source\n');
    assert.equal(await run('export', '--out', 'bundle2.json', '--select', 'select.txt'), 0);
    assert.equal(await run('plan', '--bundle', 'bundle2.json', '--run', 'runs/I2', '--ticket', 'I2', '--author', 'test-author', '--skip-analysis'), 1);
    const p2 = JSON.parse(readFileSync('runs/I2/plan.json', 'utf8'));
    assert.ok(p2.blockers.some((b: string) => /SailPoint import check: .*Nowhere/.test(b)));

    // A type SailPoint's import API can't import (access profiles) is named, with Configuration Hub as the way.
    assert.ok(p2.blockers.some((b: string) => /Deploy check: ACCESS_PROFILE::Needs Missing Source: source needs source "Nowhere"/.test(b)), p2.blockers.join('\n'));
  } finally {
    await env3.stop();
  }
});

test('after a rollback that left an added object, a deployer can try the deletes again', async () => {
  const id = await createCHG1();
  await decide(o(), id, approver, 'approve');
  assert.equal((await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id)).status, 'succeeded');
  assert.ok(env.prd.objects['TRANSFORM::New Transform']);
  assert.equal((await waitForJob(o().dataDir, (await startRollback(o(), id, deployer, 'test')).id)).status, 'succeeded');
  let d = await getDeployment(o(), id, deployer);
  assert.deepEqual(d.actions.leftToDelete, ['TRANSFORM::New Transform']);
  assert.ok(d.actions.canRetryCleanup, d.actions.cannotRetryCleanupReason ?? '');
  await expectError(startRetryCleanup(o(), id, approver), 403);
  const job = await startRetryCleanup(o(), id, deployer);
  const done = await waitForJob(o().dataDir, job.id);
  assert.equal(done.status, 'succeeded', done.error);
  assert.equal(env.prd.objects['TRANSFORM::New Transform'], undefined);
  d = await getDeployment(o(), id, deployer);
  assert.deepEqual(d.actions.leftToDelete, []);
  assert.equal(d.actions.canRetryCleanup, false);
  await expectError(startRetryCleanup(o(), id, deployer), 409, /Nothing is left/);
});

test('while a deploy runs the app says how far it is, what it said, and when the tenant asked it to slow down', async () => {
  const id = await createCHG1();
  await decide(o(), id, approver, 'approve');
  env.prd.delayMs = 15;
  env.prd.rateLimit.set('GET /sp-config/v1/import/*', { retryAfter: '2', times: 1 });
  env.prd.calls.length = 0;
  const dep = await startDeploy(o(), id, deployer);
  let slow: string | undefined;
  let status = '';
  for (let i = 0; i < 400 && !slow; i++) {
    slow = deployProgress(o(), id).job?.slow?.tenant;
    if (slow) status = listDeployments(o())[0].status;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(slow, 'acme', 'the wait was never told');
  assert.equal(status, 'Deploying');
  assert.equal((await waitForJob(o().dataDir, dep.id)).status, 'succeeded');
  env.prd.delayMs = 0;
  const p = deployProgress(o(), id);
  assert.equal(p.total, 3);
  assert.equal(p.done, 3);
  assert.equal(p.job?.slow, null);
  assert.ok(p.job!.log.some((l) => /asked the app to slow down: waiting 2 seconds/.test(l.text)));
  // The preview of the checks right before it, and two imports (sources and transforms, then identity profiles); the wait added none.
  assert.equal(env.prd.calls.filter((c) => c === 'POST /sp-config/v1/import').length, 3);
  const s = listDeployments(o())[0];
  assert.equal(s.deployedBy, 'test-deployer');
  assert.deepEqual(s.approvedBy, ['test-approver']);
  assert.ok(s.deployedAt && s.planned && !s.rolledBackAt && !s.doing);
});

test('an export can be taken as a zip, without a Git folder, by authors only', async () => {
  const { readFileSync } = await import('node:fs');
  const policy = JSON.parse(readFileSync(o().policyPath, 'utf8'));
  writeFileSync(o().policyPath, JSON.stringify({ ...policy, extras: { features: { git_export: true } } }));
  const pv = await gitPreview(o(), author, { keys: ['TRANSFORM::New Transform', 'TRANSFORM::Email Lower'] });
  assert.equal(pv.folder, '');
  assert.deepEqual(pv.files.map((f) => f.since), [null, null]);
  const z = await gitZip(o(), author, pv.id);
  assert.equal(z.files, 2);
  assert.equal(Buffer.from(z.base64, 'base64').subarray(0, 2).toString(), 'PK');
  await expectError(gitZip(o(), mallory, pv.id), 403);
  await expectError(gitZip(o(), author, 'export-../../x'), 404);
  await assert.rejects(gitSave(o(), author, { id: pv.id }), /Set the Git folder/);

  // With a folder, each file says whether it is new, changed or the same there.
  const folder = join(env.dir, 'repo');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(folder);
  writeFileSync(o().policyPath, JSON.stringify({ ...policy, extras: { features: { git_export: true }, git: { folder, push: false } } }));
  await gitSave(o(), author, { id: (await gitPreview(o(), author, { keys: ['TRANSFORM::Email Lower'] })).id });
  const next = await gitPreview(o(), author, { keys: ['TRANSFORM::New Transform', 'TRANSFORM::Email Lower'] });
  assert.deepEqual(Object.fromEntries(next.files.map((f) => [f.key, f.since])), { 'TRANSFORM::Email Lower': 'same', 'TRANSFORM::New Transform': 'new' });
});

test('approvals on one page: what each person may decide, and never a plan that changed since it was read', async () => {
  const id = await createCHG1();
  const [mine] = await approvalQueue(o(), approver);
  assert.equal(mine.id, id);
  assert.equal(mine.notYours, null);
  assert.equal(mine.openFirst, null);
  assert.equal(mine.adds.length + mine.modifies.length, 3);
  assert.match((await approvalQueue(o(), author))[0].notYours!, /You wrote this change/);
  assert.match((await approvalQueue(o(), mallory))[0].notYours!, /Deployment Approvers/);
  await expectError(approvalQueue(o(), null), 401);
  await expectError(decide(o(), id, approver, 'approve', '', '2020-01-01T00:00:00Z'), 409, /planned again after you opened the page/);
  assert.equal((await approvalQueue(o(), approver)).length, 1);
  await decide(o(), id, approver, 'approve', 'Agreed', mine.planned);
  assert.equal((await approvalQueue(o(), approver)).length, 0);
});

test('two deployments of the same object: the later one is held, then planned again; the older one is not rolled back over it', async () => {
  const plan = async (ticket: string, keys: string[], replace?: string) => {
    const job = await startPlan(o(), author, { ticket, title: ticket, keys, canaries: [], replace });
    const done = await waitForJob(o().dataDir, job.id);
    assert.equal(done.status, 'succeeded', done.error);
    return job.deploymentId;
  };
  const run = async (job: Promise<{ id: string }>) => { const d = await waitForJob(o().dataDir, (await job).id); assert.equal(d.status, 'succeeded', d.error); };
  const first = await plan('CHG-A', ['SOURCE::HR']);
  const second = await plan('CHG-B', ['SOURCE::HR', 'TRANSFORM::New Transform']);
  const apart = await plan('CHG-C', ['IDENTITY_PROFILE::Employees']);
  for (const id of [first, second, apart]) await decide(o(), id, approver, 'approve');

  // Held for everyone, in the list, on its page and at the deploy itself; the others are free.
  let d = await getDeployment(o(), second, deployer);
  assert.equal(d.actions.canDeploy, false);
  assert.match(d.actions.cannotDeployReason!, /^Held: CHG-A changes the same object \(HR\) and goes first/);
  await expectError(startDeploy(o(), second, deployer), 409, /^Held: CHG-A/);
  assert.match(listDeployments(o()).find((x) => x.id === second)!.held!, /CHG-A/);
  assert.equal(listDeployments(o()).filter((x) => x.held).length, 1);
  assert.deepEqual((await getDeployment(o(), first, deployer)).actions.overlaps.map((x) => [x.id, x.kind]), [[second, 'later']]);
  assert.ok((await getDeployment(o(), apart, deployer)).actions.canDeploy);
  assert.deepEqual(overlapsForKeys(o(), ['SOURCE::HR']).map((x) => x.id).sort(), [first, second].sort());

  // Once the first is deployed, the second has to start from what is there now.
  await run(startDeploy(o(), first, deployer));
  await expectError(startDeploy(o(), second, deployer), 409, /CHG-A has changed the same object .* Plan this again/);
  env.sbx.objects['SOURCE::HR'].object!.connectorAttributes.pageSize = 700;
  await plan('CHG-B', ['SOURCE::HR', 'TRANSFORM::New Transform'], second);
  await decide(o(), second, approver, 'approve');
  await run(startDeploy(o(), second, deployer));
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 700);

  // The older one is not rolled back over the newer one; newest first works.
  await expectError(startRollback(o(), first, deployer, 'no longer wanted'), 409, /CHG-B changed the same object .* Roll back CHG-B first/);
  await run(startRollback(o(), second, deployer, 'newest first'));
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 500);
  await run(startRollback(o(), first, deployer, 'then this one'));
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 100);
});

test('withdrawing the first deployment frees the one that waited for it', async () => {
  const first = await createCHG1();
  const job = await startPlan(o(), author, { ticket: 'CHG2', title: 'x', keys: ['TRANSFORM::New Transform'], canaries: [] });
  await waitForJob(o().dataDir, job.id);
  await decide(o(), job.deploymentId, approver, 'approve');
  assert.match((await getDeployment(o(), job.deploymentId, deployer)).actions.cannotDeployReason!, /^Held/);
  await withdraw(o(), first, author, 'not now');
  assert.ok((await getDeployment(o(), job.deploymentId, deployer)).actions.canDeploy);
});

test('approvals: one of two still waits, a higher number counts for an approved plan, none asked says so', async () => {
  const policy = JSON.parse(readFileSync(o().policyPath, 'utf8'));
  const set = (n: number) => writeFileSync(o().policyPath, JSON.stringify({ ...policy, min_approvals: n }));
  const id = await createCHG1();
  await decide(o(), id, approver, 'approve');
  assert.equal(listDeployments(o())[0].status, 'Approved, not deployed');
  set(2);
  assert.equal(listDeployments(o())[0].status, 'Waiting for approval');
  await expectError(startDeploy(o(), id, deployer), 409, /approval/i);
  set(0);
  assert.equal(listDeployments(o())[0].status, 'Approved, not deployed');
});

test('a rollback asks before it undoes what somebody changed since; the checks can be run again', async () => {
  const id = await createCHG1();
  await decide(o(), id, approver, 'approve');
  await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
  await expectError(startVerify(o(), id, mallory), 403);
  const again = await waitForJob(o().dataDir, (await startVerify(o(), id, deployer)).id);
  assert.equal((again.result as any).verified, true);
  (env.prd.objects['TRANSFORM::New Transform'].object as any).attributes = { value: 'by hand' };
  const first = await waitForJob(o().dataDir, (await startRollback(o(), id, deployer, 'x', true)).id);
  assert.deepEqual((first.result as any).laterChanges.map((c: any) => c.key), ['TRANSFORM::New Transform']);
  assert.ok('TRANSFORM::New Transform' in env.prd.objects);
  await waitForJob(o().dataDir, (await startRollback(o(), id, deployer, 'x', true, true)).id);
  assert.ok(!('TRANSFORM::New Transform' in env.prd.objects));
  await expectError(startVerify(o(), id, deployer), 409);
});

test('who wrote a change can not approve it after a colleague planned it again', async () => {
  const policy = JSON.parse(readFileSync(o().policyPath, 'utf8'));
  policy.roles.authors.users = ['test-author', 'test-approver'];
  policy.roles.approvers = { users: ['test-author', 'test-approver', 'mallory'] };
  policy.roles.admins = { users: ['test-approver'] };
  writeFileSync(o().policyPath, JSON.stringify(policy));
  const input = { ticket: 'CHG9', title: 'x', keys: ['TRANSFORM::New Transform'], canaries: [] };
  const first = await startPlan(o(), author, input);
  assert.equal((await waitForJob(o().dataDir, first.id)).status, 'succeeded');
  const again = await startPlan(o(), approver, { ...input, replace: first.deploymentId } as never);
  assert.equal((await waitForJob(o().dataDir, again.id)).status, 'succeeded');
  await expectError(decide(o(), again.deploymentId, author, 'approve'), 409);
  await expectError(decide(o(), again.deploymentId, approver, 'approve'), 409);
  await decide(o(), again.deploymentId, mallory, 'approve');
  assert.equal((await getDeployment(o(), again.deploymentId, deployer)).status, 'Approved, not deployed');
});

test('the comparison writes the target values first: they are no differences', async () => {
  const scan = async () => { await waitForJob(o().dataDir, (await startScan(o(), author)).id); return Object.fromEntries(getScan(o())!.objects.map((x) => [x.key, x.status])); };
  const own = env.sbx.objects['TRANSFORM::Email Lower'].object!;
  own.description = 'made in sandbox-text';
  env.prd.objects['TRANSFORM::Email Lower'].object!.description = 'made in production-text';
  assert.equal((await scan())['TRANSFORM::Email Lower'], 'changed');
  const policy = JSON.parse(readFileSync(o().policyPath, 'utf8'));
  policy.environments = { target: { substitutions: [{ find: 'sandbox-text', replace: 'production-text' }] } };
  writeFileSync(o().policyPath, JSON.stringify(policy));
  assert.equal((await scan())['TRANSFORM::Email Lower'], 'same');
});
