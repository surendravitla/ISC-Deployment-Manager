/** What can go wrong around a deployment: people moved by a profile, renames, secrets in plain text, fields nobody knows, history rewritten. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { looksRenamed, cameLater, nearlyThere } from '../src/analysis';
import { peopleAffected, riskOf } from '../src/governance';
import { userPlaces } from '../src/coverage';
import { likelyFields } from '../src/valuetable';
import { plainSecrets } from '../src/planchecks';
import { loadPolicy } from '../src/policy';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
async function plan(ticket: string, select: string[], policy: object = {}): Promise<number> {
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, ...policy }));
  writeFileSync('select.txt', `${select.join('\n')}\n`);
  if ((await cli('export', '--out', 'bundle.json', '--select', 'select.txt')) !== 0) throw new Error('export failed');
  return cli('plan', '--bundle', 'bundle.json', '--run', `runs/${ticket}`, '--ticket', ticket, '--title', ticket, '--author', 'test-author', '--canaries', 'canaries.txt');
}

/** Everybody whose department is Sales is active; the deployment changes the word. */
const profile = (value: string, id: string) => item('IDENTITY_PROFILE', 'Acme People', { name: 'Acme People', identityAttributeConfig: { enabled: true, attributeTransforms: [
  { identityAttributeName: 'cloudLifecycleState', transformDefinition: { type: 'accountAttribute', attributes: { attributeName: value } } },
] } }, id);

test('an identity profile that moves people to another lifecycle state: how many, from which to which, and one more approval', async () => {
  const { sbx, prd } = env;
  sbx.add(profile('stateB', 'S-P')); prd.add(profile('stateA', 'P-P'));
  for (let i = 0; i < 100; i++) prd.addIdentity(`p-${String(i).padStart(3, '0')}`, `person${i}`, 'Acme People', { stateA: 'active', stateB: i % 4 ? 'active' : 'inactive' });
  await plan('CHG80', ['IDENTITY_PROFILE::Acme People'], { min_approvals: 1, people_looked_at: 40, approval_rules: [{ name: 'Many people', when: { people_over: 30 }, require: { count: 2 } }] });
  const p = json('runs/CHG80/plan.json'), s = p.impact.profiles['Acme People'].sample;
  assert.deepEqual([s.people, s.looked, s.stateChanges, s.moves], [100, 40, 10, { 'active to inactive': 10 }]);
  assert.match(JSON.stringify(p.analysis.findings), /About 25 of the 100 people in the identity profile \\"Acme People\\" get a new lifecycle state/);
  // Asked for an approval, the highest number it can be counts.
  assert.ok(p.analysis.stateMoves[0].people === 25 && peopleAffected(p.analysis) > 30, JSON.stringify(p.analysis.stateMoves));
  assert.ok(p.approvalRequirements.some((r: any) => r.name === 'Many people' && r.count === 2), JSON.stringify(p.approvalRequirements));
});

test('a transform changes the people of every profile that uses it, also of one the deployment leaves alone', async () => {
  const { sbx, prd } = env;
  const t = (attr: string, id: string) => item('TRANSFORM', 'Acme State', { name: 'Acme State', type: 'accountAttribute', attributes: { attributeName: attr } }, id);
  const using = item('IDENTITY_PROFILE', 'Acme People', { name: 'Acme People', identityAttributeConfig: { enabled: true, attributeTransforms: [
    { identityAttributeName: 'cloudLifecycleState', transformDefinition: { type: 'reference', attributes: { id: 'Acme State' } } } ] } }, 'P-P');
  sbx.add(t('stateB', 'S-T')); prd.add(t('stateA', 'P-T')); prd.add(using);
  for (let i = 0; i < 10; i++) prd.addIdentity(`q-${i}`, `one${i}`, 'Acme People', { stateA: 'active', stateB: i < 3 ? 'leaver' : 'active' });
  await plan('CHG81', ['TRANSFORM::Acme State']);
  const s = json('runs/CHG81/plan.json').impact.profiles['Acme People'].sample;
  assert.equal(s.people, 10);
  assert.ok(s.moves['active to leaver'] === 3 || s.stateChanges >= 3, JSON.stringify(s));
});

test('people who hold something whose contents change, or are in a state that does something else, count as affected', () => {
  const analysis = { access: [{ gained: 3, lost: 2, holders: 50, accessAdded: ['ENTITLEMENT:x'], accessRemoved: [] }, { holders: 900, accessAdded: [], accessRemoved: [] }],
    lifecycle: [{ change: 'changed', changes: ['Now: Disable accounts'], peopleInState: 40 }, { change: 'changed', changes: [], peopleInState: 1000 }], findings: [] } as any;
  assert.equal(peopleAffected(analysis), 95);
  // A role outside the deployment that people lose because their values change: the same people who get another state.
  const moved = { access: [], findings: [], stateMoves: [{ profile: 'P', people: 9989 }], roleMoves: [{ role: 'Growth', lose: 9690, gain: 0, about: false }] } as any;
  assert.equal(peopleAffected(moved), 9989);
  assert.equal(peopleAffected({ ...moved, stateMoves: [] }), 9690);
  assert.ok(riskOf(['TRANSFORM::T'], moved).reasons.includes('9,989 people lose access'), JSON.stringify(riskOf(['TRANSFORM::T'], moved)));
});

test('approval rules of an older version become levels: nobody is asked less than before, and the settings say so', () => {
  const f = join(process.cwd(), 'old-policy.json'), read = (x: object) => { writeFileSync(f, JSON.stringify(x)); return loadPolicy(f); };
  const two = [{ name: 'test' }, { name: 'prod' }].map((x) => ({ ...x, target_prefix: 'ISC_DST' })), rule = (name: string, when: object, count = 1) => ({ name, when, require: { groups: [`${name} group`], count } });
  const p = read({ min_approvals: 2, roles: { approvers: { users: ['ada', 'ben'] } }, stages: two, approval_rules: [rule('Production', { stages: ['prod'] }), rule('Many', { people_over: 30 }, 2), rule('Roles', { types: ['ROLE'] })] });
  assert.deepEqual(p.approval_levels.levels.map((l) => [l.name, l.count, l.when, l.groups, l.users]), [['Approval', 2, 'always', [], ['ada', 'ben']], ['Production', 1, 'production', ['Production group'], []], ['Many, Roles', 2, 'always', ['Many group', 'Roles group'], []]]);
  assert.deepEqual([p.carried, p.approval_levels.other_levels], [['Production', 'Many', 'Roles'], null]);
  assert.deepEqual(read({ min_approvals: 0 }).approval_levels.levels, []);
  assert.deepEqual(read({ deploy_via: 'auto' }).approval_levels.levels.map((l) => l.count), [1]);
});

test('renamed objects and names that differ by accents are pointed out; unlike objects and empty ones are not', () => {
  const role = (name: string, more: object = {}) => item('ROLE', name, { name, description: `The role ${name}`, requestable: true, accessProfiles: [{ type: 'ACCESS_PROFILE', id: `${name}-1`, name: 'Acme Desk' }], membership: { type: 'STANDARD', criteria: { operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: 'Sales' } }, ...more }, name);
  const doc = (...objects: any[]) => ({ version: 1, tenant: 't', objects }) as any;
  const is = looksRenamed(['ROLE::Sales Staff'], doc(role('Sales Staff')), doc(role('Sales People'), role('Other', { requestable: false })));
  assert.match(is[0].text, /^ROLE::Sales Staff is not in the target\. "Sales People" is there with the same content\. This deployment creates a second one\./);
  assert.deepEqual(looksRenamed(['ROLE::Sales Staff'], doc(role('Sales Staff')), doc(role('One'), role('Two'))), [], 'two alike say nothing');
  assert.deepEqual(looksRenamed(['ROLE::A'], doc(item('ROLE', 'A', { name: 'A' }, 'a')), doc(item('ROLE', 'B', { name: 'B' }, 'b'))), []);
  assert.match(nearlyThere(['ROLE::Vert\u00e9 Team'], doc(role('Verte Team')))[0].text, /the accents differ/);
  assert.match(nearlyThere(['ROLE::verte team'], doc(role('Verte Team')))[0].text, /the capitals differ/);
  assert.match(cameLater('ROLE::verte team', nearlyThere(['ROLE::verte team'], doc(role('Verte Team')))[0].text, 'acme')!, /^After the approval, somebody created or renamed a role in acme: it is now called "Verte Team"\. This deployment would create "verte team" next to it\. There would be two whose names differ only in capital letters\./);
});

test('a password in the code of a rule or a token in a transform is said in the plan; tokens, templates and ordinary words are not', () => {
  assert.deepEqual(plainSecrets({ sourceCode: { script: 'import x;\nString password = "Sommer2026!";\nreturn password;' } }), ['sourceCode.script']);
  assert.deepEqual(plainSecrets({ attributes: { apiToken: 'abcdef123456' } }), ['attributes.apiToken']);
  assert.deepEqual(plainSecrets({ sourceCode: { script: 'String password = "${secret:HR}"; String token = config.get("token"); // the password policy is checked elsewhere' } }), []);
  assert.deepEqual(plainSecrets({ password: '********', tokenUrl: 'https://x', apiToken: '%%TOKEN%%', connectorAttributes: { password: 'x' } }, new Set(['password'])), []);
});

test('fields the app has never heard of are passed on, compared and rolled back like any other', async () => {
  const { sbx, prd } = env;
  const t = (type: string, name: string, v: string, id: string) => item(type, name, { name, description: 'x', type: 'static', attributes: { value: 'x' }, brandNewThing: { mode: v, list: [{ deep: v }] } }, id);
  for (const [type, name] of [['TRANSFORM', 'Acme T9'], ['ROLE', 'Acme R9'], ['GOVERNANCE_GROUP', 'Acme G9'], ['FORM_DEFINITION', 'Acme F9']]) { sbx.add(t(type, name, 'new', `S-${name.replace(' ', '-')}`)); prd.add(t(type, name, 'old', `P-${name.replace(' ', '-')}`)); }
  assert.equal(await plan('CHG82', ['TRANSFORM::Acme T9', 'ROLE::Acme R9', 'FORM_DEFINITION::Acme F9'], { min_approvals: 0 }), 0);
  const p = json('runs/CHG82/plan.json');
  for (const k of ['TRANSFORM::Acme T9', 'ROLE::Acme R9', 'FORM_DEFINITION::Acme F9']) assert.ok(JSON.stringify(p.modifies[k] ?? '').includes('brandNewThing'), k);
  assert.equal(await cli('apply', '--run', 'runs/CHG82', '--actor', 'test-deployer'), 0);
  for (const k of ['TRANSFORM::Acme T9', 'ROLE::Acme R9', 'FORM_DEFINITION::Acme F9']) assert.deepEqual((prd.objects[k].object as any).brandNewThing, { mode: 'new', list: [{ deep: 'new' }] }, k);
  assert.equal(await cli('rollback', '--run', 'runs/CHG82', '--actor', 'test-deployer', '--reason', 'test'), 0);
  for (const k of ['TRANSFORM::Acme T9', 'ROLE::Acme R9', 'FORM_DEFINITION::Acme F9']) assert.deepEqual((prd.objects[k].object as any).brandNewThing, { mode: 'old', list: [{ deep: 'old' }] }, k);
});

test('a field SailPoint has in the sandbox and not in the target yet: said in the plan, the rest is written, and the check names it', async () => {
  const { sbx, prd } = env;
  const role = (n: number, more: object, id: string) => item('ROLE', `Acme N${n}`, { name: `Acme N${n}`, description: 'old', accessProfiles: [], ...more }, id);
  for (let n = 1; n < 7; n++) prd.add(role(n, {}, `P-${n}`));
  sbx.add(role(1, { description: 'new', newFeature: { on: true } }, 'S-1')); sbx.add(role(9, { newFeature: { on: true } }, 'S-9'));
  prd.refusedFields.add('newFeature');
  await plan('CHG83', ['ROLE::Acme N1', 'ROLE::Acme N9'], { min_approvals: 0 });
  assert.match(JSON.stringify(json('runs/CHG83/plan.json').cautions), /no role in .* has the field .*newFeature.*It is sent as it is/);
  assert.equal(await cli('apply', '--run', 'runs/CHG83', '--actor', 'test-deployer'), 0);
  assert.equal(prd.objects['ROLE::Acme N1'].object!.description, 'new');
  assert.ok(prd.objects['ROLE::Acme N9'], 'the new one is made without it');
  await cli('verify', '--run', 'runs/CHG83', '--actor', 'test-deployer');
  const v = json('runs/CHG83/verify.json');
  assert.equal(v.passed, false);
  assert.deepEqual(v.configCheck.mismatched['ROLE::Acme N1'], ['newFeature']);
});

test('kept as long as Settings say: first the full copies go, then the deployment, never one that is running or lacks its evidence', async () => {
  const { applyRetention, copiesRemoved } = await import('../src/retention');
  const { existsSync, mkdirSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const data = mkdtempSync(join(tmpdir(), 'iscdm-keep-')), runs = join(data, 'runs'), at = new Date('2026-12-29T12:00:00Z');
  const make = (id: string, days: number, status = 'Deployed and verified', more: object = {}) => {
    mkdirSync(join(runs, id), { recursive: true });
    for (const f of ['plan.json', 'target-before.json', 'audit.jsonl']) writeFileSync(join(runs, id, f), '{}');
    return { id, ticket: id, title: id, status, author: 'a', target: 'acme', updated: new Date(at.getTime() - days * 86_400_000).toISOString(), busy: false, evidenceCopied: true, ...more };
  };
  const list = [make('new', 5, 'Deployed and verified', { objects: ['ROLE::a'] }), make('old', 40, 'Deployed and verified', { objects: ['ROLE::a'] }), make('older', 400, 'Rolled back'), make('live', 400, 'Deployed and verified', { objects: ['ROLE::a', 'ROLE::b'] }), make('unknown', 400), make('waiting', 400, 'Waiting for approval'), make('busy', 400, 'Rolled back', { busy: true }), make('uncopied', 400, 'Rolled back', { evidenceCopied: false })];
  assert.deepEqual(applyRetention(runs, data, { evidence: {} } as any, list, at), { copies: [], deployments: [], kept: [], live: [] }, 'nothing without being asked');
  const r = applyRetention(runs, data, { evidence: { keep_copies_days: 30, keep_deployments_days: 365, folder: '/x' } } as any, list, at);
  assert.deepEqual(r, { copies: ['old'], deployments: ['older'], kept: ['live', 'unknown', 'uncopied'], live: ['live', 'unknown'] }, 'one that can still be rolled back stays, whatever its age');
  assert.deepEqual(['new', 'old', 'live', 'waiting', 'busy', 'uncopied'].map((x) => existsSync(join(runs, x, 'target-before.json'))), [true, false, true, true, true, true]);
  assert.ok(existsSync(join(runs, 'old', 'plan.json')) && !existsSync(join(runs, 'older')));
  assert.match(copiesRemoved(join(runs, 'old'))!, /deleted on 2026-12-29, 30 days after/);
  assert.equal(JSON.parse(readFileSync(join(data, 'removed-deployments.jsonl'), 'utf8')).id, 'older');
  // Included on purpose: the days count for them too. What is waiting or running never goes.
  const all = applyRetention(runs, data, { evidence: { keep_copies_days: 30, clean_live: true } } as any, list.filter((x) => x.id !== 'older'), at);
  assert.deepEqual([all.copies, all.kept, all.live], [['live', 'unknown', 'uncopied'], [], ['live', 'unknown']]);
  assert.deepEqual(['new', 'live', 'waiting', 'busy'].map((x) => existsSync(join(runs, x, 'target-before.json'))), [true, false, true, true]);
});

test('space freed on the page: said first, removed when asked, by an admin only; what a rollback needs stays', async () => {
  const E = await import('../src/engine');
  const { existsSync, mkdirSync, utimesSync } = await import('node:fs');
  const { Run } = await import('../src/run');
  const o = { runsDir: 'runs', dataDir: '.', policyPath: 'policy.json' } as any;
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  writeFileSync('policy.json', JSON.stringify({ min_approvals: 0, people: { admins: ['Ada Admin'] }, checks: { verify_wait_seconds: 0 } }));
  change();
  assert.equal(await plan('CHG85', ['TRANSFORM::Acme V'], { min_approvals: 0 }), 0);
  const run = new Run('runs/CHG85');
  // Withdrawn long ago: every entry of its activity is moved back.
  run.audit('withdrawn', 'Ada Admin', { reason: 'x' }); run.save('withdrawn.json', { by: 'Ada Admin' });
  writeFileSync('runs/CHG85/audit.jsonl', readFileSync('runs/CHG85/audit.jsonl', 'utf8').replace(/"at":"[^"]+"/g, `"at":"${ago(200).toISOString()}"`));
  for (const [f, days] of [['attachments/old', 40], ['attachments/new', 1], ['connector-builds/old', 40], ['backup-before-1.2.0', 100], ['backup-before-1.2.1', 50]] as const) { mkdirSync(f, { recursive: true }); writeFileSync(`${f}/x`, 'x'.repeat(1000)); utimesSync(f, ago(days), ago(days)); }
  const admin = { name: 'Ada Admin', identityId: null, authorities: ['ORG_ADMIN'] } as any;
  const till = (days: number) => ago(days).toISOString();
  await assert.rejects(E.freeUpSpace(o, { name: 'Ben', identityId: null, authorities: [] } as any, { to: till(90) }), /admin/i);
  await assert.rejects(E.freeUpSpace(o, admin, {}), /Choose the date/);
  await assert.rejects(E.freeUpSpace(o, admin, { from: till(1), to: till(5) }), /before the last one/);
  // Outside the range: older than its first date, or newer than its last.
  for (const range of [{ from: till(150), to: till(1) }, { to: till(210) }]) assert.equal((await E.freeUpSpace(o, admin, range)).copies, 0);
  const range = { from: till(230), to: till(190) }, look = await E.freeUpSpace(o, admin, range);
  assert.deepEqual([look.copies, look.deployments, look.leftovers, look.removed], [1, [], 3, false]);
  assert.ok(look.bytes > 3000 && existsSync('runs/CHG85/target-before.json') && existsSync('attachments/old'), 'only looked');
  const done = await E.freeUpSpace(o, admin, { ...range, remove: true });
  assert.deepEqual({ ...done, removed: false }, look, 'exactly what was shown');
  assert.deepEqual(['runs/CHG85/target-before.json', 'attachments/old', 'attachments/new', 'connector-builds/old', 'backup-before-1.2.0', 'backup-before-1.2.1', 'runs/CHG85/plan.json'].map((f) => existsSync(f)), [false, false, true, false, false, true, true]);
  assert.match((await import('../src/retention')).copiesRemoved('runs/CHG85')!, /by Ada Admin to free up space/);
  const all = await E.freeUpSpace(o, admin, { ...range, records: true, remove: true });
  assert.deepEqual([all.deployments, existsSync('runs/CHG85')], [['CHG85'], false]);
  assert.equal(JSON.parse(readFileSync('removed-deployments.jsonl', 'utf8')).by, 'Ada Admin');
});

const T = (v: string, id: string) => item('TRANSFORM', 'Acme V', { name: 'Acme V', type: 'static', attributes: { value: v } }, id);
const change = () => { env.sbx.add(T('new', 'S-V')); env.prd.add(T('old', 'P-V')); };

test('a Configuration Hub backup before each deploy: waited for, and without it nothing is written', async () => {
  change();
  const policy = { min_approvals: 0, backup_before_deploy: true };
  assert.equal(await plan('CHG84', ['TRANSFORM::Acme V'], policy), 0);
  process.env.ISCDM_BACKUP_BEFORE_WAIT_SECONDS = '1';
  env.prd.noScheduledActions = true;
  assert.notEqual(await cli('apply', '--run', 'runs/CHG84', '--actor', 'test-deployer'), 0);
  assert.equal((env.prd.objects['TRANSFORM::Acme V'].object as any).attributes.value, 'old');
  assert.match(readFileSync('runs/CHG84/audit.jsonl', 'utf8'), /Nothing was written: the Configuration Hub backup that has to come first failed/);
  env.prd.noScheduledActions = false;
  assert.equal(await cli('apply', '--run', 'runs/CHG84', '--actor', 'test-deployer'), 0);
  assert.deepEqual(env.prd.backups.map((b: any) => b.name), ['Before deployment CHG84']);
  assert.equal((env.prd.objects['TRANSFORM::Acme V'].object as any).attributes.value, 'new');
  delete process.env.ISCDM_BACKUP_BEFORE_WAIT_SECONDS;
});

test('checks of your own: an address and a search, tried again, and a rollback when one fails', async () => {
  const { FakeServices } = await import('./fakeServices');
  const svc = new FakeServices();
  await svc.start();
  process.env.ISCDM_SMOKE_WAIT_MS = '5';
  try {
    change();
    env.prd.addIdentity('i-1', 'one', 'P', {});
    const policy = (path: string) => ({ min_approvals: 0, checks: { verify_wait_seconds: 0, on_verify_failure: 'rollback' }, smoke_checks: [
      { name: 'App answers', kind: 'url', url: `${svc.baseUrl}${path}`, status: 200, contains: 'ok' }, { name: 'People there', kind: 'search', query: 'name.exact:"one"', compare: 'exactly', count: 1 }, { name: 'Elsewhere', kind: 'url', url: 'http://127.0.0.1:1/', stages: ['qa'] }] });
    assert.equal(await plan('CHG85', ['TRANSFORM::Acme V'], policy('/hook')), 0);
    assert.equal(await cli('apply', '--run', 'runs/CHG85', '--actor', 'test-deployer'), 0);
    await cli('verify', '--run', 'runs/CHG85', '--actor', 'test-deployer');
    assert.deepEqual(json('runs/CHG85/verify.json').ownChecks.map((x: any) => [x.name, x.ok]), [['App answers', true], ['People there', true]]);
    change();
    assert.equal(await plan('CHG86', ['TRANSFORM::Acme V'], policy('/broken')), 0);
    assert.equal(await cli('apply', '--run', 'runs/CHG86', '--actor', 'test-deployer'), 0);
    await cli('verify', '--run', 'runs/CHG86', '--actor', 'test-deployer');
    const v = json('runs/CHG86/verify.json');
    assert.equal(v.passed, false);
    assert.match(v.ownChecks[0].detail, /answered HTTP 500, not 200/);
    assert.equal(svc.at('/broken').length, 3);
    assert.equal((env.prd.objects['TRANSFORM::Acme V'].object as any).attributes.value, 'old', 'rolled back by itself');
  } finally { await svc.stop(); delete process.env.ISCDM_SMOKE_WAIT_MS; }
});

test('deploy rights for single object types: only the people named deploy and roll back those', async () => {
  const { typeRightProblem } = await import('../src/roles');
  const policy = { ...loadPolicy('none.json'), deploy_rights: [{ types: ['SOURCE', 'ROLE'], groups: [], users: ['kim'] }] } as any;
  assert.match((await typeRightProblem(policy, ['ROLE::A', 'TRANSFORM::B'], { name: 'lee' }, null))!, /holds role objects, which only kim may deploy or roll back/);
  assert.equal(await typeRightProblem(policy, ['ROLE::A'], { name: 'Kim' }, null), null);
  assert.equal(await typeRightProblem(policy, ['TRANSFORM::B'], { name: 'lee' }, null), null);
  assert.match((await typeRightProblem(policy, ['DELETE::SOURCE::A'], { name: 'lee' }, null))!, /source/);
});

test('the ticket gets the evidence and is closed when all passed; one that refuses is noted and changes nothing', async () => {
  const { FakeServices } = await import('./fakeServices');
  for (const system of ['servicenow', 'jira'] as const) {
    const svc = new FakeServices();
    await svc.start();
    Object.assign(process.env, { SN_INSTANCE: svc.baseUrl, SN_USER: 'u', SN_PASSWORD: 'p', JIRA_BASE_URL: svc.baseUrl, JIRA_USER: 'u', JIRA_TOKEN: 't' });
    try {
      const run = async (dir: string) => {
        change();
        writeFileSync('policy.json', JSON.stringify({ min_approvals: 0, checks: { verify_wait_seconds: 0 }, ticket: { system, attach_evidence: true, post_updates: false, close_as: system === 'jira' ? 'Done' : 'Closed' } }));
        writeFileSync('select.txt', 'TRANSFORM::Acme V\n');
        await cli('export', '--out', 'bundle.json', '--select', 'select.txt');
        await cli('plan', '--bundle', 'bundle.json', '--run', `runs/${dir}`, '--ticket', 'CHG1', '--title', 'x', '--author', 'test-author', '--canaries', 'canaries.txt');
        assert.equal(await cli('apply', '--run', `runs/${dir}`, '--actor', 'test-deployer'), 0);
        await cli('verify', '--run', `runs/${dir}`, '--actor', 'test-deployer');
        assert.equal(json(`runs/${dir}/verify.json`).passed, true);
        return readFileSync(`runs/${dir}/audit.jsonl`, 'utf8');
      };
      const log = await run(`T-${system}`);
      assert.match(log, /"ticket-evidence"/); assert.match(log, /"ticket-closed"/);
      if (system === 'servicenow') {
        assert.equal(svc.at('/api/now/attachment/file').length, 1);
        assert.equal(svc.snState, '3');
        svc.snStuck = true; svc.snState = '-1';
        assert.match(await run('T-stuck'), /"ticket-update-failed".*a change goes through its states in order/);
      } else {
        assert.equal(svc.at('/rest/api/2/issue/CHG1/attachments')[0].headers['x-atlassian-token'], 'no-check');
        assert.deepEqual(svc.at('/rest/api/2/issue/CHG1/transitions').filter((r) => r.method === 'POST')[0].body, { transition: { id: '31' } });
      }
    } finally { await svc.stop(); for (const k of ['SN_INSTANCE', 'SN_USER', 'SN_PASSWORD', 'JIRA_BASE_URL', 'JIRA_USER', 'JIRA_TOKEN']) delete process.env[k]; }
  }
});

test('on laptops the report and the evidence say that they are not tamper-proof; on a server they do not', async () => {
  change();
  await plan('CHG87', ['TRANSFORM::Acme V'], { min_approvals: 0 });
  const { render } = await import('../src/report');
  const { buildManifest } = await import('../src/evidence');
  const { Run } = await import('../src/run');
  const run = new Run('runs/CHG87');
  assert.doesNotMatch(render(run), /tamper-proof/);
  process.env.ISCDM_FOLDER_FILE = '/x/team-folder.txt';
  try {
    assert.match(render(run), /Not tamper-proof: these records are kept in a folder the team shares/);
    assert.match(buildManifest(run, 'x').note!, /approvals included/);
    process.env.ISCDM_ALONE = '1';
    assert.match(render(run), /kept on one person/);
  } finally { delete process.env.ISCDM_FOLDER_FILE; delete process.env.ISCDM_ALONE; }
});

test('an identity profile that fills an identity attribute the target lacks is blocked with its name; with the attributes in the deployment it isn\'t', async () => {
  const { sbx, prd } = env;
  const people = item('IDENTITY_PROFILE', 'Acme People', { name: 'Acme People', identityAttributeConfig: { enabled: true, attributeTransforms: ['costCentre', 'displayName'].map((n) => (
    { identityAttributeName: n, transformDefinition: { type: 'accountAttribute', attributes: { attributeName: n, sourceName: 'HR' } } })) } }, 'S-P');
  sbx.add(people);
  prd.answers.set('GET /identity-attributes/v1', { status: 200, body: [{ name: 'displayName' }, { name: 'uid' }] });
  await plan('CHG90', ['IDENTITY_PROFILE::Acme People']);
  assert.match(json('runs/CHG90/plan.json').blockers.join(), /IDENTITY_PROFILE::Acme People fills the identity attribute "costCentre", which acme doesn't have\. Switch on "Missing identity attributes come with their identity profile"/);
  sbx.add(item('IDENTITY_OBJECT_CONFIG', 'Identity', { objectAttributeDetails: [{ name: 'costCentre' }] }, 'S-I'));
  await plan('CHG91', ['IDENTITY_PROFILE::Acme People', 'IDENTITY_OBJECT_CONFIG::Identity']);
  assert.doesNotMatch(json('runs/CHG91/plan.json').blockers.join(), /costCentre/);
});

test('a secret inside the body of a request: named in the plan, shown nowhere, taken out of a Git export, and such a file is not deployed', async () => {
  const { hideInText, secretInText } = await import('../src/secrets');
  const { stageExport } = await import('../src/gitexport');
  const { mkdtempSync } = await import('node:fs');
  const form = 'grant_type=client_credentials&client_id=abc&client_secret=s3cr3t-value-1';
  assert.equal(hideInText(form, 'X'), 'grant_type=client_credentials&client_id=abc&client_secret=X');
  assert.equal(hideInText('{"user":"a","password":"hunter-22","n":1}', 'X'), '{"user":"a","password":"X","n":1}');
  assert.equal(hideInText('https://x.example/a?api_key=abcdef123&b=1', 'X'), 'https://x.example/a?api_key=X&b=1');
  assert.equal(hideInText('Call it with Authorization: Bearer abcdef0123456789xyz, please', 'X'), 'Call it with Authorization: Bearer X, please');
  for (const ok of ['Authorization: Bearer {{$.a.b}}', 'Basic authentication-is-used here', 'client_secret={{$.trigger.secret}}', '{"token":"{{$.a.b}}"}', 'client_secret=%%HOOK_KEY%%', 'String password = getPassword(user);', 'tokenUrl=https://acme.example/t', 'grant_type=client_credentials', 'Please enter your password: it is needed']) assert.equal(secretInText(ok), false, ok);
  const { sbx, prd } = env;
  const flow = (body: string, id: string) => item('WORKFLOW', 'Acme Call', { name: 'Acme Call', enabled: false, definition: { start: 'A', steps: { A: { actionId: 'sp:http', attributes: { url: 'https://a.example', body } } } } }, id);
  sbx.add(flow(form, 'S-W')); prd.add(flow(form.replace('value-1', 'value-0'), 'P-W'));
  await plan('CHG95', ['WORKFLOW::Acme Call'], { min_approvals: 0 });
  const p = json('runs/CHG95/plan.json');
  assert.match(JSON.stringify(p.cautions), /Acme Call has a credential typed into its steps \(steps\.A\.attributes\.body\)/);
  for (const f of ['plan.json', 'plan.md', 'report.html']) assert.doesNotMatch(readFileSync(`runs/CHG95/${f}`, 'utf8'), /s3cr3t/, f);
  const pv = stageExport([flow(form, 'S-W')], [], mkdtempSync(join(tmpdir(), 'iscdm-git-')), '');
  const text = readFileSync(`${pv.staged}/${pv.files[0].path}`, 'utf8');
  assert.match(text, /client_secret=SECRET-REMOVED/); assert.doesNotMatch(text, /s3cr3t/);
  assert.match(pv.findings.map((f) => f.text).join(), /Holds a secret inside longer text/);
  sbx.add(flow(form.replace('s3cr3t-value-1', 'SECRET-REMOVED'), 'S-W'));
  await plan('CHG96', ['WORKFLOW::Acme Call'], { min_approvals: 0 });
  assert.match(json('runs/CHG96/plan.json').blockers.join(), /took a secret out of its steps/);
});

test('a custom SaaS connector is listed once for each tag: found by its name, and "latest" where the target lacks the tag', async () => {
  const { connectorIn, connectorNameOf, namesMatch } = await import('../src/connectors');
  const list = [{ name: 'Acme CRM (tag: latest)', scriptName: 'u-latest' }, { name: 'Acme CRM (tag: blue)', scriptName: 'u-blue' }, { name: 'Acme HR', scriptName: 'hr' }];
  const at = (connectorName: string, connector = 'other') => connectorIn(list, { connector, connectorName })?.scriptName;
  assert.deepEqual([at('Acme CRM (tag: blue)'), at('Acme CRM (tag: green)'), at('Acme CRM'), at('Acme HR'), at('Acme X'), at('Acme X', 'u-blue')], ['u-blue', 'u-latest', 'u-latest', 'hr', undefined, 'u-blue']);
  assert.equal(connectorNameOf({ connectorName: 'Acme CRM (tag: latest)' }), 'Acme CRM');
  assert.ok(namesMatch({ connectorName: 'Acme CRM (tag: latest)' }, 'Acme CRM'));
});

test('a new Active Directory source whose file names users and no passwords: each is named in the plan, with where it belongs', async () => {
  const ad = (more: object) => ({ name: 'Acme AD', type: 'Active Directory - Direct', connector: 'active-directory-angularsc', features: [], connectorAttributes: {
    forestSettings: [{ forestName: 'acme.example', user: 'ACME\\svc', authorizationType: 'simple' }],
    domainSettings: [{ domainDN: 'DC=acme,DC=example', user: 'ACME\\svc', enablePasswordLessAuthenticationForDomain: false, ...more }, { domainDN: 'DC=west', user: 'ACME\\west', enablePasswordLessAuthenticationForDomain: true }] } });
  assert.deepEqual(userPlaces(ad({}).connectorAttributes).map((x) => x.place), ['forestSettings[0].user', 'domainSettings[0].user']);
  assert.deepEqual(userPlaces(ad({ password: '${secret:ACME_AD}' }).connectorAttributes).map((x) => x.place), ['forestSettings[0].user'], 'one with a token needs nothing');
  env.sbx.add(item('SOURCE', 'Acme AD', ad({}), 'S-AD'));
  await plan('CHG91', ['SOURCE::Acme AD'], { min_approvals: 0 });
  const c = json('runs/CHG91/plan.json').cautions.filter((x: any) => x.id === 'password-missing:SOURCE::Acme AD');
  assert.equal(c.length, 1);
  assert.match(c[0].text, /with \$\{secret:NAME\} as its value/);
  assert.match(c[0].text, /2 user names have no password in the file: ACME\\svc \(forestSettings\[0\]\.user\), ACME\\svc \(domainSettings\[0\]\.user\)\. Enter the passwords in acme after the deployment/);
  env.prd.add(item('SOURCE', 'Acme AD', { ...ad({}), description: 'old' }, 'P-AD'));
  await plan('CHG92', ['SOURCE::Acme AD'], { min_approvals: 0 });
  assert.ok(!json('runs/CHG92/plan.json').cautions.some((x: any) => x.id.startsWith('password-missing')), 'a source that is there has its passwords already');
});

test('the names of columns and answer fields are no user names, addresses or passwords', () => {
  const attrs = { schemaColumnMapping: { userName: 'userName', email: 'email' }, connectionParameters: [{ resMappingObj: { username: 'username' } }], group: { host: 'local' }, host: 'local' };
  assert.deepEqual(userPlaces(attrs), []);
  assert.deepEqual(likelyFields({ self: { type: 'SOURCE', name: 'Acme' }, object: { connectorAttributes: attrs } } as any), []);
  const step = { definition: { steps: { Call: { attributes: { param_oauth: { mapping: { auth_client_id: 'clientId', auth_token_url: 'tokenURL' } } } } } } };
  assert.deepEqual(likelyFields({ self: { type: 'WORKFLOW', name: 'Acme' }, object: step } as any), []);
});
