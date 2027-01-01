/** Who is asked, in which order: the developer checks, a colleague reviews the technical side, a manager approves. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { approvalQueue, decide, getDeployment, getSettings, groupInSource, runApprovalReminders, sendForApproval, startDeploy, startPlan, startRollback, stepDone } from '../src/engine';
import { forgetNames } from '../src/fullnames';
import { loadPolicy } from '../src/policy';
import { readdirSync } from 'node:fs';
import { sentEmails } from '../src/integrations';
import { waitForJob } from '../src/jobs';
import { clearGroupCache } from '../src/roles';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env;
let n = 0;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (name: string) => ({ name, identityId: `id-${name}` });
const nobody = { groups: [] as string[], users: [] as string[] };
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
/** The developer's notes, one for each point that could break something. */
const withNotes = async (id: string, name = 'avery', text = 'Members are added after the deployment.', steps = false) => {
  const refs = (await see(id, name)).points.filter((x) => x.weight === 'break').map((x) => x.ref!);
  return { notes: Object.fromEntries(refs.map((x) => [x, text])), ...(steps ? { steps: refs } : {}) };
};
const sentWord = (d: any): string => String(d.approval.cannotDecideReason);
const RISKY = ['GOVERNANCE_GROUP::Acme Team'], PLAIN = ['TRANSFORM::Acme T'];

beforeEach(async () => {
  env = await setup(); sentEmails.length = 0; forgetNames();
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
  await assert.rejects(sendForApproval(o(), id, who('avery')), /Write a short note for each point/);
  await assert.rejects(sendForApproval(o(), id, who('avery'), { notes: { unknown: 'Something' } }), /Write a short note/);
  const sent = await sendForApproval(o(), id, who('avery'), await withNotes(id, 'avery', undefined, true));
  assert.deepEqual([sent.status, sentWord(sent)], ['Waiting for approval', "You wrote this change, so you can't approve it."]);
  const mail = sentEmails[0];
  assert.match(mail.text, /avery wants to add the .*Acme Team in acme/);
  assert.match(mail.text, /^PRODUCTION\n/);
  assert.match(mail.subject, /\(Production\)$/);
  assert.match(mail.text, /What to do: Open the plan and sign in\. There you approve it, send it back or reject it/);
  // Whoever decides never sees less risk than the developer, and reads what the developer says about it.
  assert.match(mail.text, /Could break something \(1\):\n- Governance group Acme Team is new .* has no members yet.*\n  avery: "Members are added after the deployment\."\n  After the deployment: Add the members to the governance group Acme Team/);
  assert.match(mail.text, /Risk: +Medium, because one point could break something/);
  assert.match(mail.text, /Approval valid: +30 days, until /);
  assert.match(mail.text, /When: +After the approval, when a deployer starts it/);
  assert.match(mail.text, /From: +\S+/);
  assert.ok(mail.text.length < 1700 && !/Worth knowing/.test(mail.text), mail.text);
  assert.ok((mail.html.match(/<a /g) ?? []).length <= 1, 'one button at most');
  assert.deepEqual(to(), [['ada@acme.example', 'avery@acme.example', 'ben@acme.example', 'both@acme.example']]);
  await assert.rejects(sendForApproval(o(), id, who('avery')), /nothing left to check/);
  const [card] = await approvalQueue(o(), who('ada'));
  assert.ok(card.inBrief.lines.length <= 5 && card.inBrief.attention.length === 1 && card.inBrief.attention[0].note === 'Members are added after the deployment.' && card.inBrief.attention[0].by === 'avery', JSON.stringify(card.inBrief));
  assert.equal(card.risk?.level, 'medium');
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
  assert.match(mails[0].text, /What to do: .*A manager approves every deployment to Production/);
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
  policy({ ...two, check: false, manager_when: 'risk' });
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

/** Two targets: acme-test first, then acme. */
const path = (levels: object, extra: object = {}) => policy(levels, { min_approvals: 1, stages: [{ name: 'test', target_prefix: 'ISC_DST' }, { name: 'live', target_prefix: 'ISC_DST', requires_previous: false }], ...extra });

test('two levels for Production only: another target needs the usual approval, and the plan says why a manager is asked', async () => {
  path({ ...two, check: false });
  const first = await see(await plan(PLAIN, { stage: 'test' }), 'ada');
  assert.deepEqual([first.production, first.approval.requirements.map((r) => r.level ?? 0), first.approval.needed], [false, [0], 1]);
  const live = await see(await plan(PLAIN, { stage: 'live', ticket: 'LIVE' }), 'ada');
  assert.deepEqual([live.production, live.approval.requirements.map((r) => r.level ?? 0), live.approval.needed], [true, [1, 2], 2]);
  path({ ...two, check: false, apply_to: 'all', manager_when: 'production' });
  assert.deepEqual((await see(first.id, 'ada')).approval.requirements.map((r) => r.level), [1]);
  assert.equal((await see(live.id, 'ada')).approval.managerWhy, 'A manager approves every deployment to Production.');
  path({ ...two, check: false, apply_to: 'all', manager_when: 'risk' });
  const risky = await see(await plan(RISKY, { stage: 'test', ticket: 'RISK' }), 'ada');
  assert.match(risky.approval.managerWhy!, /because the risk is medium/);
  assert.deepEqual((await see(first.id, 'ada')).approval.requirements.map((r) => r.level), [1], 'nothing deleted, nobody touched, low risk');
  const view = await getSettings(o(), { ...who('mei'), authorities: ['ORG_ADMIN'] });
  assert.deepEqual(view.approvalPath.map((x) => x.production), [false, true]);
  assert.deepEqual(view.levelPeople, { peer: 4, manager: 2 });
});

test('two levels keep "authors can not approve their own" on, and old settings ask for the manager more often, never less', () => {
  policy({ ...two, manager_when: 'high', apply_to: 'somewhere' }, { forbid_self_approval: false });
  const p = loadPolicy(o().policyPath);
  assert.deepEqual([p.forbid_self_approval, p.approval_levels.manager_when, p.approval_levels.apply_to, p.approval_levels.manager_deputy], [true, 'risk', 'all', nobody]);
});

test('no answer: a reminder goes to the same people and their deputies, three times at most; a deputy can answer', async () => {
  group('Acme Deputies', ['dot']);
  policy({ ...two, check: false, peer_deputy: { groups: ['Acme Deputies'], users: [] } }, { approval_reminder_hours: 2 });
  const id = await plan(PLAIN);
  to();
  const later = (h: number) => new Date(Date.now() + h * 3600_000);
  assert.deepEqual([await runApprovalReminders(o(), later(1)), to()], [[], []]);
  assert.deepEqual(await runApprovalReminders(o(), later(3)), [id]);
  const mail = sentEmails[0];
  assert.match(mail.subject, /^Reminder: technical review needed/);
  assert.deepEqual(to(), [['ada@acme.example', 'avery@acme.example', 'ben@acme.example', 'both@acme.example', 'dot@acme.example']]);
  assert.deepEqual([await runApprovalReminders(o(), later(5)), await runApprovalReminders(o(), later(8)), await runApprovalReminders(o(), later(11))], [[id], [id], []]);
  to();
  assert.equal((await decide(o(), id, who('dot'), 'approve')).status, 'Waiting for approval');
  assert.deepEqual(to(), [['both@acme.example', 'moe@acme.example']]);
  policy({ ...two, check: false }, { approval_reminder_hours: 0 });
  assert.deepEqual(await runApprovalReminders(o(), later(50)), []);
});

test('an approval counts for the days in Settings, and the page says until when', async () => {
  policy({}, { min_approvals: 1, approval_valid_days: 10 });
  const id = await plan(PLAIN);
  const yes = await decide(o(), id, who('ada'), 'approve');
  assert.ok(Math.abs(Date.parse(yes.approval.valid.until!) - Date.now() - 10 * 86_400_000) < 60_000);
  const f = join(o().runsDir, id, 'approvals.json'), l = JSON.parse(readFileSync(f, 'utf8'));
  l[0].at = new Date(Date.now() - 11 * 86_400_000).toISOString(); writeFileSync(f, JSON.stringify(l));
  const old = await see(id, 'dee');
  assert.equal(old.status, 'Waiting for approval');
  assert.match(old.actions.cannotDeployReason!, /The approval of ada has ended\. An approval counts for 10 days/);
  assert.equal((await see(id, 'ben')).approval.canDecide, true);
});

test('help with a new group: its members in the source, and "add the members" as a step that is ticked off after the deployment', async () => {
  policy({}, { min_approvals: 1 });
  env.sbx.groups['Acme Team'] = { id: 'wg-team', members: [{ id: 'x1', name: 'Kim Able', email: 'kim@acme.example' }, { id: 'x2', name: 'Lou Away', email: 'lou@acme.example' }] } as any;
  env.prd.addIdentity('k'.repeat(32), 'Kim Able', 'Employees', { name: 'kim', email: 'kim@acme.example' });
  clearGroupCache();
  const id = await plan(RISKY), ref = (await see(id, 'avery')).points.find((x) => x.weight === 'break')!.ref!;
  const got = await groupInSource(o(), id, who('avery'), ref);
  assert.deepEqual([got.total, got.members.map((m) => m.name)], [2, ['Kim Able', 'Lou Away']]);
  await assert.rejects(groupInSource(o(), id, who('avery'), 'nope'), /not in the plan any more/);
  await sendForApproval(o(), id, who('avery'), await withNotes(id, 'avery', undefined, true));
  await assert.rejects(stepDone(o(), id, who('avery'), ref), /comes after the deployment/);
  await decide(o(), id, who('ada'), 'approve');
  assert.equal((await waitForJob(o().dataDir, (await startDeploy(o(), id, who('dee'))).id)).status, 'succeeded');
  const open = await see(id, 'avery');
  assert.deepEqual(open.after.map((x) => [/^Add the members to the governance group Acme Team in /.test(x.text), x.by, !!x.done]), [[true, 'avery', false]]);
  assert.equal((await stepDone(o(), id, who('avery'), ref)).after[0].done?.by, 'avery');
  const report = readFileSync(join(o().runsDir, id, 'report.html'), 'utf8');
  assert.match(report, /Note from avery: Members are added after the deployment\./);
  assert.match(report, /To do after the deployment/);
});

test('full names in the message and on the page, the user name beside them', async () => {
  policy({ check: false }, { min_approvals: 1 });
  env.prd.addIdentity('v'.repeat(32), 'avery', 'Employees', { name: 'avery', displayName: 'Avery Stone' });
  env.prd.identities['v'.repeat(32)].attributes = { email: 'avery@acme.example' };
  env.prd.addIdentity('d'.repeat(32), 'ada', 'Employees', { name: 'ada', displayName: 'Ada Young' });
  const id = await plan(PLAIN);
  assert.match(sentEmails[0].text, /Avery Stone wants to add the transform Acme T in /);
  await decide(o(), id, who('ada'), 'approve');
  const d = await see(id, 'ada');
  assert.deepEqual([d.names.avery, d.names.ada, d.author], ['Avery Stone', 'Ada Young', 'avery']);
  assert.match(sentEmails.at(-1).text, /Approved by: +Ada Young/);
  assert.match(readFileSync(join(o().runsDir, id, 'report.html'), 'utf8'), /Avery Stone \(avery\)/);
  assert.ok(readdirSync(join(o().runsDir, id)).includes('names.json'));
});
