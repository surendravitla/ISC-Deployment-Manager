/** Several people at the same moment, and groups as approvers: what is recorded, and who is told what. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { approvalQueue, decide, getDeployment, getSettings, saveSettings, startDeploy, startPlan, startRollback, withdraw } from '../src/engine';
import { waitForJob } from '../src/jobs';
import { forgetPeople } from '../src/pipelinerecords';
import { clearGroupCache } from '../src/roles';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env;
let n = 0;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (name: string) => ({ name, identityId: `id-${name}` });
const policy = (extra: object = {}) => writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },
  checks: { verify_wait_seconds: 0, import_preview: false },
  roles: { approvers: { groups: ['Acme Approvers'] }, deployers: { users: ['ada', 'ben', 'dee', 'don'] }, authors: { users: ['avery'] }, admins: { users: ['mei', 'max'] } }, ...extra,
}));
const group = (name: string, names: string[]) => {
  env.prd.groups[name] = { id: `wg-${name.replace(/ /g, '-')}`, members: names.map((x) => ({ id: `id-${x}`, name: `Acme ${x}` })) } as any;
  clearGroupCache();
};
const create = async (): Promise<string> => {
  const j = await startPlan(o(), who('avery'), { ticket: `CHG${++n}`, title: 'A value', keys: ['TRANSFORM::Acme T'], canaries: [] } as any);
  assert.equal((await waitForJob(o().dataDir, j.id)).status, 'succeeded');
  return j.deploymentId;
};
/** Everybody presses at once: "ok", or what each is told. */
const atOnce = async (...calls: Promise<unknown>[]): Promise<string[]> => (await Promise.allSettled(calls)).map((r) => (r.status === 'fulfilled' ? 'ok' : (r.reason as Error).message));
const yes = (id: string, name: string) => decide(o(), id, who(name), 'approve');
const file = (id: string, name: string) => readFileSync(join(o().runsDir, id, name), 'utf8');
const saved = (id: string) => (JSON.parse(file(id, 'approvals.json')) as any[]).map((a) => `${a.approver} ${a.decision}`);
const logged = (id: string, event: string) => file(id, 'audit.jsonl').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.event === event).map((e) => e.actor);

beforeEach(async () => {
  env = await setup();
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  env.sbx.add(item('TRANSFORM', 'Acme T', { type: 'static', attributes: { value: '1' } }));
  group('Acme Approvers', ['ada', 'ben', 'cleo', 'avery']);
});
afterEach(async () => { await env.stop(); });

test('one approval is needed and three members of the group press Approve at once: the first is recorded, the others are told who it was', async () => {
  policy();
  const id = await create();
  const said = await atOnce(yes(id, 'ada'), yes(id, 'ben'), yes(id, 'cleo'));
  const first = saved(id)[0].split(' ')[0];
  assert.deepEqual(said.filter((x) => x === 'ok').length, 1);
  assert.ok(said.filter((x) => x !== 'ok').every((x) => x === `Already approved by ${first}. No further approval is needed.`), said.join('\n'));
  assert.deepEqual([saved(id), logged(id, 'approve')], [[`${first} approve`], [first]]);
  // Those who came too late were not recorded, so they may still deploy it.
  const late = ['ada', 'ben'].find((x) => x !== first)!;
  assert.equal((await getDeployment(o(), id, who(late))).actions.canDeploy, true);
  assert.match((await getDeployment(o(), id, who(first))).actions.cannotDeployReason ?? '', first === 'cleo' ? /./ : /approved this change and so can't deploy it/);
});

test('two approvals are needed: two are recorded by name, the third is told; one person pressing five times counts once', async () => {
  policy({ min_approvals: 2 });
  const id = await create();
  const said = await atOnce(yes(id, 'ada'), yes(id, 'ben'), yes(id, 'cleo'));
  assert.equal(said.filter((x) => x === 'ok').length, 2);
  assert.match(said.find((x) => x !== 'ok')!, /^Already approved by \w+ and \w+\. No further/);
  assert.equal(new Set(logged(id, 'approve')).size, 2);
  assert.equal((await getDeployment(o(), id, who('dee'))).approval.have, 2);

  const again = await create();
  const same = await atOnce(...[1, 2, 3, 4, 5].map(() => yes(again, 'ada')), yes(again, 'ADA'));
  assert.deepEqual([same.filter((x) => x === 'ok').length, saved(again).length], [1, 1]);
  assert.ok(same.includes("You've already approved this change."));
  assert.deepEqual((await approvalQueue(o(), who('ben'))).filter((x) => x.id === again).map((x) => [x.requirements[0].have, x.requirements[0].count, x.notYours]), [[1, 2, null]]);
});

test('one approves and one rejects at once: the rejection counts, whichever came first', async () => {
  policy();
  for (const order of [['approve', 'reject'], ['reject', 'approve']]) {
    const id = await create();
    await atOnce(decide(o(), id, who('ada'), order[0], 'x'), decide(o(), id, who('ben'), order[1], 'x'));
    assert.ok(saved(id).some((x) => / reject$/.test(x)));
    assert.match((await getDeployment(o(), id, who('dee'))).actions.cannotDeployReason ?? '', /rejected/);
  }
});

test('the group as approver: its author, a non-member, an emptied and a deleted group; leaving it later takes nothing back', async () => {
  policy();
  const id = await create();
  assert.deepEqual(await atOnce(yes(id, 'avery'), yes(id, 'dee')), ["You wrote this change, so you can't approve it.", 'Only members of the "Acme Approvers" governance group can approve deployments.']);
  group('Acme Approvers', []);
  assert.match((await atOnce(yes(id, 'ada')))[0], /Only members of the "Acme Approvers"/);
  delete env.prd.groups['Acme Approvers']; clearGroupCache();
  assert.match((await atOnce(yes(id, 'ada')))[0], /Governance group "Acme Approvers" not found/);
  group('Acme Approvers', ['ada']);
  assert.deepEqual(await atOnce(yes(id, 'ada')), ['ok']);
  group('Acme Approvers', ['ben']);
  assert.equal((await getDeployment(o(), id, who('dee'))).actions.canDeploy, true);
});

test('a second group asked by a rule: each group has to approve, and somebody of that group alone is not the normal approver too', async () => {
  policy({ approval_rules: [{ name: 'Security review', when: { types: ['TRANSFORM'] }, require: { count: 1, groups: ['Acme Security'] } }] });
  group('Acme Security', ['sam', 'sue', 'ada']);
  let id = await create();
  assert.deepEqual(await atOnce(yes(id, 'sam')), ['ok']);
  let d = await getDeployment(o(), id, who('dee'));
  assert.deepEqual(d.approval.requirements.map((r) => [r.name, r.met]), [['Independent approval', false], ['Security review', true]]);
  assert.equal(d.actions.canDeploy, false);
  assert.match((await atOnce(yes(id, 'sue')))[0], /^What is still missing is "Independent approval" from the group Acme Approvers, and you can't give that one\.$/);
  assert.deepEqual(await atOnce(yes(id, 'ben')), ['ok']);
  assert.equal((await getDeployment(o(), id, who('dee'))).actions.canDeploy, true);

  id = await create();
  assert.deepEqual(await atOnce(yes(id, 'ben')), ['ok']);
  assert.match((await atOnce(yes(id, 'cleo')))[0], /still missing is "Security review" from the group Acme Security/);
  assert.deepEqual(await atOnce(yes(id, 'sue'), yes(id, 'sam')).then((x) => x.filter((y) => y === 'ok').length), 1);
  // A member of both groups gives both.
  id = await create();
  assert.deepEqual(await atOnce(yes(id, 'ada')), ['ok']);
  d = await getDeployment(o(), id, who('dee'));
  assert.ok(d.approval.requirements.every((r) => r.met));
});

test('approve and withdraw, two who deploy, two who roll back, two admins who save: one goes through, the other is told', async () => {
  policy({ min_approvals: 1 });
  let id = await create();
  await atOnce(yes(id, 'ada'), withdraw(o(), id, who('avery'), 'not needed'));
  assert.match((await getDeployment(o(), id, who('dee'))).actions.cannotDeployReason ?? '', /withdrawn/);

  id = await create();
  await yes(id, 'ada');
  let said = await atOnce(startDeploy(o(), id, who('dee')), startDeploy(o(), id, who('don')), withdraw(o(), id, who('avery'), 'late'));
  assert.equal(said.filter((x) => x === 'ok').length, 1, said.join('\n'));
  await new Promise((r) => { setTimeout(r, 50); });
  for (let i = 0; i < 100 && !/Deployed and verified|withdrawn/i.test((await getDeployment(o(), id, who('dee'))).status); i++) await new Promise((r) => { setTimeout(r, 50); });
  assert.equal((await getDeployment(o(), id, who('dee'))).status, said[2] === 'ok' ? 'Withdrawn' : 'Deployed and verified');
  if (said[2] !== 'ok') {
    said = await atOnce(startRollback(o(), id, who('dee'), 'x', true), startRollback(o(), id, who('don'), 'x', true));
    assert.equal(said.filter((x) => x === 'ok').length, 1, said.join('\n'));
    assert.ok(said.some((x) => /already running|Wait for it to finish/.test(x)), said.join('\n'));
    for (let i = 0; i < 100 && (await getDeployment(o(), id, who('dee'))).status !== 'Rolled back'; i++) await new Promise((r) => { setTimeout(r, 50); });
  }

  const v = await getSettings(o(), who('mei')), w = await getSettings(o(), who('max'));
  v.settings.people.min_approvals = 2; w.settings.people.min_approvals = 3;
  said = await atOnce(saveSettings(o(), who('mei'), v.settings, v.version), saveSettings(o(), who('max'), w.settings, w.version));
  assert.deepEqual(said.map((x) => (x === 'ok' ? 'ok' : /Someone changed the settings/.test(x) ? 'told' : x)).sort(), ['ok', 'told']);
});

test('people sign in with the sandbox tenant and the group is in the target, where they have another id and are listed by display name', async () => {
  policy();
  env.prd.addIdentity('prd-0042', 'ada', 'Employees', {});
  env.prd.groups['Acme Approvers'] = { id: 'wg-1', members: [{ id: 'prd-0042', name: 'Ada of Acme' }] } as any;
  clearGroupCache(); forgetPeople();
  const id = await create();
  assert.match((await atOnce(yes(id, 'ben')))[0], /Only members of the "Acme Approvers"/);
  assert.deepEqual(await atOnce(yes(id, 'ada')), ['ok']);
});

test('a group that does not exist is not saved, since nobody could approve or deploy then', async () => {
  policy();
  env.prd.groups['Acme Approvers'] = { id: 'wg-1', members: [{ id: 'prd-0042', name: 'Ada of Acme' }] } as any;
  clearGroupCache();
  const admin = { name: 'Avery Acme', identityId: null, authorities: ['ORG_ADMIN'] };
  const { handleRequest } = await import('../src/requests');
  const save = async (group: string) => {
    const now = (await handleRequest(o(), admin, 'GET', '/deployments/settings', {})).body as any;
    now.settings.people.deployers = { groups: [group], users: [] };
    return handleRequest(o(), admin, 'PUT', '/deployments/settings', { settings: now.settings, version: now.version });
  };
  const wrong = await save('Acme Deployerz');
  assert.equal(wrong.status, 400);
  assert.match((wrong.body as any).error, /Not saved: Governance group "Acme Deployerz" not found in .* Groups are read from the tenant people sign in with/);
  assert.equal((await save('Acme Approvers')).status, 200);
});

test('more approvals are asked for than people may give: the deployment says so, the person who asked is not counted, and somebody added later counts', async () => {
  // Named and in the group is one person; avery asked for it.
  group('Acme Approvers', ['ada', 'avery']); forgetPeople();
  for (const x of ['ada', 'avery']) env.prd.addIdentity(`id-${x}`, x, 'Employees', {});
  policy({ min_approvals: 2, roles: { approvers: { groups: ['Acme Approvers'], users: ['ada'] }, deployers: { users: ['dee'] }, authors: { users: ['avery'] } } });
  const id = await create();
  const few = async () => (await getDeployment(o(), id, who('dee'))).approval.tooFew;
  assert.match((await few()) ?? '', /^2 approvals are needed, but only 1 person may approve this deployment \(the person who asked for it doesn't count\)\. An admin adds approvers/);
  policy({ min_approvals: 2, roles: { approvers: { groups: ['Acme Approvers'], users: ['ada', 'cleo'] }, deployers: { users: ['dee'] }, authors: { users: ['avery'] } } });
  assert.equal(await few(), null);
  assert.deepEqual([await atOnce(yes(id, 'cleo')), await atOnce(yes(id, 'ada'))], [['ok'], ['ok']]);
  assert.equal((await getDeployment(o(), id, who('dee'))).actions.canDeploy, true);
  assert.match((await atOnce(yes(id, 'ben')))[0], /Only members of/);
});

test('a rule whose group nobody is in, or only the person who asked, says so; with somebody in it nothing is said', async () => {
  group('Acme Owners', []); forgetPeople();
  for (const x of ['cleo', 'avery']) env.prd.addIdentity(`id-${x}`, x, 'Employees', {});
  policy({ min_approvals: 1, approval_rules: [{ name: 'Owners', when: { stages: ['target'] }, require: { count: 1, groups: ['Acme Owners'], users: [] } }], roles: { approvers: { users: ['ada', 'ben'] }, deployers: { users: ['dee'] }, authors: { users: ['avery'] } } });
  const id = await create();
  const few = async () => { clearGroupCache(); return (await getDeployment(o(), id, who('dee'))).approval.tooFew; };
  assert.match((await few()) ?? '', /^"Owners" needs 1 approval from the group Acme Owners, but nobody there is able to give one/);
  group('Acme Owners', ['avery']); assert.match((await few()) ?? '', /nobody there is able/);
  group('Acme Owners', ['avery', 'cleo']); assert.equal(await few(), null);
});

test('messages are sent after the decision is recorded: a slow server keeps nobody waiting, and the first of two is not told to deploy', async () => {
  const { createServer } = await import('node:http');
  const got: any[] = [];
  const slow = createServer((q, r) => { let b = ''; q.on('data', (x) => { b += x; }); q.on('end', () => { got.push(JSON.parse(b)); setTimeout(() => r.end('ok'), 1500); }); });
  await new Promise<void>((r) => { slow.listen(0, '127.0.0.1', r); });
  const before = process.env.SLACK_WEBHOOK_URL;
  try {
    policy({ min_approvals: 2 });
    const id = await create();
    process.env.SLACK_WEBHOOK_URL = `http://127.0.0.1:${(slow.address() as any).port}/x`;
    const all = Promise.all([yes(id, 'ada'), yes(id, 'ben')]);
    const start = Date.now();
    const count = () => { try { return saved(id).length; } catch { return 0; } };
    while (count() < 2 && Date.now() - start < 1200) await new Promise((r) => { setTimeout(r, 20); });
    assert.equal(count(), 2, 'the second is recorded while the first message is still being sent');
    await all;
    const texts = got.map((x) => JSON.stringify(x));
    assert.equal(texts.length, 2);
    const one = texts.filter((t) => /One more approval is needed before it can be deployed/.test(t));
    assert.equal(one.length, 1);
    assert.ok(!/press Deploy/.test(one[0]), one[0]);
    assert.ok(/press Deploy/.test(texts.find((t) => t !== one[0])!));
    const d = await getDeployment(o(), id, who('dee'));
    assert.deepEqual([d.activityProblem, logged(id, 'notified').length], [null, 2]);
  } finally {
    if (before === undefined) delete process.env.SLACK_WEBHOOK_URL; else process.env.SLACK_WEBHOOK_URL = before;
    slow.closeAllConnections(); await new Promise((r) => { slow.close(r); });
  }
});

test('one person on their own computer deploys without a second person, also a delete; the same settings in a team or on a server ask for one', async () => {
  const { loadPolicy } = await import('../src/policy');
  const { capabilities } = await import('../src/engine');
  process.env.ISCDM_ALONE = '1';
  try {
    writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0, import_preview: false } }));
    const id = await create();
    const d = await getDeployment(o(), id, who('avery'));
    assert.deepEqual([d.status, d.actions.canDeploy, d.actions.cannotDeployReason], ['No approval needed, not deployed', true, null]);
    assert.equal((await capabilities(o(), who('avery'))).openToEveryone, null);
    // What is saved in Settings counts here too.
    writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 1, forbid_self_approval: true }));
    assert.deepEqual([loadPolicy(o().policyPath).min_approvals, loadPolicy(o().policyPath).forbid_self_approval], [1, true]);
  } finally { delete process.env.ISCDM_ALONE; }
  assert.deepEqual([loadPolicy(null).min_approvals, loadPolicy(null).forbid_self_approval, loadPolicy(null).forbid_approver_as_deployer], [1, true, true]);
});

test('a team folder that went away is never made again, also when Windows still says it is there', async () => {
  const { makeDir, rememberHome } = await import('../src/shared');
  const { existsSync, renameSync } = await import('node:fs');
  const dir = join(env.dir, 'team'); mkdirSync(dir);
  rememberHome(dir);
  makeDir(join(dir, 'a', 'b')); makeDir(join(dir, 'a', 'b'));
  assert.ok(existsSync(join(dir, 'a', 'b')));
  renameSync(dir, `${dir}-away`);
  assert.throws(() => makeDir(join(dir, 'a', 'c')), /can't be reached/);
  assert.equal(existsSync(dir), false);
  // Folders elsewhere are made as before.
  makeDir(join(env.dir, 'x', 'y')); assert.ok(existsSync(join(env.dir, 'x', 'y')));
  rememberHome(join(env.dir, 'none'));
});

test('an approver whose account was disabled before the deploy no longer counts', async () => {
  policy({ min_approvals: 1 });
  group('Acme Approvers', ['ada', 'ben']);
  const id = await create();
  await decide(o(), id, who('ada'), 'approve', '');
  env.prd.addIdentity('gone-1', 'ada', 'Acme Staff', {});
  env.prd.inactiveIdentities.add('gone-1');
  const j = await startDeploy(o(), id, who('dee'));
  const done = await waitForJob(o().dataDir, j.id);
  assert.equal(done.status, 'failed');
  assert.match(done.error!, /The approval of ada no longer counts: the account is disabled/);
  assert.equal(env.prd.writes.length, 0);
  // Somebody else approves, and it goes ahead.
  await decide(o(), id, who('ben'), 'approve', '');
  const k = await startDeploy(o(), id, who('dee'));
  assert.equal((await waitForJob(o().dataDir, k.id)).status, 'succeeded');
});

test('an approver taken out of the group before the deploy no longer counts; somebody else approves and it goes on', async () => {
  policy({ min_approvals: 1 });
  const id = await create();
  await yes(id, 'cleo');
  group('Acme Approvers', ['ada', 'ben']);
  const j = await startDeploy(o(), id, who('dee'));
  const done = await waitForJob(o().dataDir, j.id);
  assert.equal(done.status, 'failed');
  assert.match(done.error!, /The approval of cleo no longer counts: this person is no longer among the approvers in Settings\. Somebody else has to approve/);
  assert.equal(await yes(id, 'ada').then(() => 'ok'), 'ok');
  assert.equal((await waitForJob(o().dataDir, (await startDeploy(o(), id, who('dee'))).id)).status, 'succeeded');
});

test('a rule asks for a group of its own: its approval counts while the person is in it, also when the list was read a moment ago', async () => {
  policy({ min_approvals: 1, approval_rules: [{ name: 'Transforms', when: { types: ['TRANSFORM'] }, require: { count: 1, groups: ['Acme Owners'] } }] });
  group('Acme Owners', ['cleo', 'ada']);
  const id = await create();
  await yes(id, 'cleo');
  assert.equal((await getDeployment(o(), id, who('dee'))).actions.canDeploy, true);
  // Taken out in SailPoint: nobody tells the app, whose list of members is still fresh.
  (env.prd.groups['Acme Owners'] as any).members = [{ id: 'id-ada', name: 'Acme ada' }];
  const done = await waitForJob(o().dataDir, (await startDeploy(o(), id, who('dee'))).id);
  assert.equal(done.status, 'failed');
  assert.match(done.error!, /cleo is no longer in the group Acme Owners\. Somebody who is in it has to approve/);
  assert.equal(env.prd.writes.length, 0);
  // Still out of it, approving again adds nothing. Back in, it does.
  clearGroupCache();
  await assert.rejects(yes(id, 'cleo'), /already approved/);
  (env.prd.groups['Acme Owners'] as any).members = [{ id: 'id-cleo', name: 'Acme cleo' }]; clearGroupCache();
  await yes(id, 'cleo');
  assert.deepEqual((await getDeployment(o(), id, who('dee'))).approval.requirements!.map((r) => r.met), [true, true]);
  assert.equal((await waitForJob(o().dataDir, (await startDeploy(o(), id, who('dee'))).id)).status, 'succeeded');
});

test('identity profiles that need more care: one more approval, and only in a deploy window', async () => {
  env.sbx.add(item('IDENTITY_PROFILE', 'Acme People', { name: 'Acme People', description: 'new' })); env.prd.add(item('IDENTITY_PROFILE', 'Acme People', { name: 'Acme People', description: 'old' }));
  const start = async () => {
    const j = await startPlan(o(), who('avery'), { ticket: `CHG${++n}`, title: 'People', keys: ['IDENTITY_PROFILE::Acme People'], canaries: [] } as any);
    assert.equal((await waitForJob(o().dataDir, j.id)).status, 'succeeded');
    return getDeployment(o(), j.deploymentId, who('dee'));
  };
  policy({ guard_identity_profiles: true, min_approvals: 1 });
  assert.match((await start()).plan.blockers.join(), /only deployed in a change window, and there is none for target/);
  policy({ guard_identity_profiles: true, min_approvals: 1, change_windows: [{ days: [], start: '00:00', end: '00:00', time_zone: 'UTC' }] });
  const d = await start();
  assert.deepEqual(d.plan.approvalRequirements!.map((r) => [r.name, r.count]), [['Independent approval', 1], ['Identity profile', 2]]);
  assert.match(d.plan.kept!.join(), /SailPoint works the change out for everybody in the profile by itself/);
});
