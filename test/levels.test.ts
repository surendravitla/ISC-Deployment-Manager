/** Who is asked, in which order: the developer checks, a colleague reviews the technical side, a manager approves. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { approvalQueue, decide, getDeployment, sendForApproval, startDeploy, startPlan, startRollback } from '../src/engine';
import { sentEmails } from '../src/integrations';
import { waitForJob } from '../src/jobs';
import { clearGroupCache } from '../src/roles';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env;
let n = 0;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (name: string) => ({ name, identityId: `id-${name}` });
const two = { check: true, two: true, peer: { groups: ['Acme Engineers'], users: [] }, manager: { groups: ['Acme Managers'], users: [] }, manager_when: 'always' };
const policy = (levels: object = {}, extra: object = {}) => writeFileSync(o().policyPath, JSON.stringify({
  checks: { verify_wait_seconds: 0, import_preview: false }, approval_levels: levels, notifications: { events: ['planned', 'approved', 'rejected'], email: { to: [], approver_group: true, requester: true } },
  roles: { approvers: { groups: ['Acme Engineers'] }, admins: { users: ['mei'] } }, ...extra,
}));
const group = (name: string, names: string[]) => { env.prd.groups[name] = { id: `wg-${name.replace(/ /g, '-')}`, members: names.map((x) => ({ id: `id-${x}`, name: `Acme ${x}`, email: `${x}@acme.example` })) } as any; clearGroupCache(); };
const plan = async (keys: string[], more: object = {}): Promise<string> => {
  const j = await startPlan(o(), who('avery'), { ticket: `CHG${++n}`, title: 'A change', keys, canaries: [], ...more } as any);
  assert.equal((await waitForJob(o().dataDir, j.id)).status, 'succeeded');
  return j.deploymentId;
};
const see = (id: string, name: string) => getDeployment(o(), id, who(name));
const to = (): string[][] => sentEmails.splice(0).map((m) => m.to.map((x: any) => x.address).sort());
const sentWord = (d: any): string => String(d.approval.cannotDecideReason);
const RISKY = ['GOVERNANCE_GROUP::Acme Team'], PLAIN = ['TRANSFORM::Acme T'];

beforeEach(async () => {
  env = await setup(); sentEmails.length = 0;
  process.env.ISCDM_EMAIL_TRANSPORT = 'json';
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  env.sbx.add(item('TRANSFORM', 'Acme T', { type: 'static', attributes: { value: '1' } }));
  env.sbx.groups['Acme Team'] = { id: 'wg-team', members: [] } as any;
  env.sbx.add(item('GOVERNANCE_GROUP', 'Acme Team', { name: 'Acme Team', owner: { type: 'IDENTITY', id: 'a'.repeat(32), name: 'Pat Owner' } }));
  for (const t of ['sbx', 'prd'] as const) env[t].addIdentity('a'.repeat(32), 'Pat Owner', 'Employees', { name: 'pat' });
  group('Acme Engineers', ['ada', 'ben', 'avery', 'both']); group('Acme Managers', ['moe', 'both']);
});
afterEach(async () => { delete process.env.ISCDM_EMAIL_TRANSPORT; await env.stop(); });

test('the developer checks the technical points before anybody is asked; the approver gets a few plain sentences', async () => {
  policy();
  const id = await plan(RISKY);
  const mine = await see(id, 'avery');
  assert.deepEqual([mine.status, mine.approval.check?.open, mine.approval.check?.mine, to()], ['Waiting for the developer', true, true, []]);
  assert.match(sentWord(await see(id, 'avery')), /has to check/);
  assert.match((await see(id, 'ada')).approval.cannotDecideReason!, /avery has to check .* first\. You can approve it after that/);
  assert.deepEqual(await approvalQueue(o(), who('ada')), []);
  await assert.rejects(decide(o(), id, who('ada'), 'approve'), /has to check/);
  await assert.rejects(sendForApproval(o(), id, who('ada')), /made this change has to check it/);
  const sent = await sendForApproval(o(), id, who('avery'));
  assert.deepEqual([sent.status, sentWord(sent)], ['Waiting for approval', "You wrote this change, so you can't approve it."]);
  const mail = sentEmails[0];
  assert.match(mail.text, /avery wants to add the .*Acme Team in acme/);
  assert.match(mail.text, /What to do: Approve it, send it back or reject it/);
  assert.ok(mail.text.length < 900 && !/Warning|Worth knowing|no members yet/.test(mail.text), mail.text);
  assert.deepEqual(to(), [['ada@acme.example', 'avery@acme.example', 'ben@acme.example', 'both@acme.example']]);
  await assert.rejects(sendForApproval(o(), id, who('avery')), /nothing left to check/);
  const [card] = await approvalQueue(o(), who('ada'));
  assert.ok(card.inBrief.lines.length <= 4 && card.inBrief.lines.some((l) => /avery checked/.test(l.text)), JSON.stringify(card.inBrief));
  assert.equal((await decide(o(), id, who('ada'), 'approve')).status, 'Approved, not deployed');
  // Planned again with the same points: they were read. Nothing to check at all: nobody has to press anything.
  await plan(RISKY, { replace: id });
  assert.equal((await see(id, 'avery')).status, 'Waiting for approval');
  assert.equal((await see(await plan(PLAIN), 'avery')).approval.check, null);
});

test('the check is a setting, and somebody who may approve their own change is not asked twice', async () => {
  policy({ check: false });
  assert.equal((await see(await plan(RISKY), 'avery')).status, 'Waiting for approval');
  policy({}, { forbid_self_approval: false });
  const id = await plan(RISKY, { ticket: 'OWN' });
  assert.equal((await decide(o(), id, who('avery'), 'approve')).approval.check?.by, 'avery');
});

test('two levels: first a colleague, then the manager, who sees what the colleague said; never the same person', async () => {
  policy({ ...two, check: false });
  const id = await plan(PLAIN);
  assert.deepEqual(to(), [['ada@acme.example', 'avery@acme.example', 'ben@acme.example', 'both@acme.example']], 'only the engineers');
  assert.match((await see(id, 'moe')).approval.cannotDecideReason!, /technical review comes first/);
  await assert.rejects(decide(o(), id, who('moe'), 'approve'), /technical review comes first/);
  assert.match((await see(id, 'zoe')).approval.cannotDecideReason!, /Waiting for the technical review, from the group Acme Engineers/);
  await assert.rejects(decide(o(), id, who('avery'), 'approve'), /You wrote this change/);
  assert.equal((await see(id, 'both')).approval.level, 1);
  const half = await decide(o(), id, who('both'), 'approve', 'Rules are right.');
  assert.deepEqual([half.status, half.approval.approvalNotNeeded ?? null], ['Waiting for approval', null]);
  assert.match(half.approval.cannotDecideReason!, /already approved/);
  const mails = [...sentEmails];
  assert.deepEqual(to(), [['both@acme.example', 'moe@acme.example']], 'only the managers, once');
  assert.match(mails[0].text, /What to do: Approve it or reject it\. The technical side was reviewed already/);
  assert.match(mails[0].text, /Technical review: Approved by both\. "Rules are right\."/);
  await assert.rejects(decide(o(), id, who('both'), 'approve'), /already approved/, 'nobody gives both');
  assert.match((await see(id, 'ada')).approval.cannotDecideReason!, /Waiting for the manager approval/);
  const [card] = await approvalQueue(o(), who('moe'));
  assert.ok(card.inBrief.lines.some((l) => l.label === 'Technical review' && /Approved by both/.test(l.text)));
  const full = await decide(o(), id, who('moe'), 'approve');
  assert.equal(full.status, 'Approved, not deployed');
  assert.match((await see(id, 'both')).actions.cannotDeployReason!, /approved this change/);
  const job = await startDeploy(o(), id, who('dee'));
  const went = await waitForJob(o().dataDir, job.id); assert.equal(went.status, 'succeeded', JSON.stringify(went.error ?? went));
  assert.ok(env.prd.objects['TRANSFORM::Acme T']);
  assert.deepEqual(JSON.parse(readFileSync(join(o().runsDir, id, 'approvals.json'), 'utf8')).map((a: any) => [a.approver, a.level]), [['both', 1], ['moe', 2]]);
  const back = await startRollback(o(), id, who('dee'), 'test', true);
  const undone = await waitForJob(o().dataDir, back.id); assert.equal(undone.status, 'succeeded', JSON.stringify(undone.error ?? undone));
});

test('two levels: sent back by the colleague, planned again from the start; the manager only for the risk chosen', async () => {
  policy({ ...two, check: false });
  const id = await plan(PLAIN);
  to();
  await decide(o(), id, who('ada'), 'changes', 'Another value, please.');
  assert.ok(!to().flat().includes('moe@acme.example'), 'the manager hears nothing');
  await plan(PLAIN, { replace: id });
  await decide(o(), id, who('ada'), 'approve');
  await plan(PLAIN, { replace: id });
  assert.equal((await see(id, 'ada')).approval.level, 1, 'both levels start again');
  policy({ ...two, check: false, manager_when: 'high' });
  const small = await plan(PLAIN, { ticket: 'LOW' });
  assert.equal((await decide(o(), small, who('ben'), 'approve')).status, 'Approved, not deployed');
  // Named one by one and not by a group: each gets the message at their turn, by the address SailPoint has.
  for (const n of ['ada', 'moe']) env.prd.addIdentity(`id-${n}`, n, 'Employees', { name: n, email: `${n}@acme.example` });
  for (const n of ['ada', 'moe']) env.prd.identities[`id-${n}`].attributes = { email: `${n}@acme.example` };
  policy({ ...two, check: false, peer: { groups: [], users: ['ada'] }, manager: { groups: [], users: ['moe'] } });
  to();
  const byName = await plan(PLAIN, { ticket: 'NAMED' });
  assert.deepEqual(to(), [['ada@acme.example']]);
  await decide(o(), byName, who('ada'), 'approve');
  assert.deepEqual(to(), [['moe@acme.example']]);
  // Switched on after an approval: the manager is asked as well.
  policy({ check: false });
  const late = await plan(PLAIN, { ticket: 'LATE' });
  await decide(o(), late, who('ada'), 'approve');
  policy({ ...two, check: false });
  const now = await see(late, 'moe');
  assert.deepEqual([now.status, now.approval.canDecide, now.approval.level], ['Waiting for approval', true, 2]);
});
