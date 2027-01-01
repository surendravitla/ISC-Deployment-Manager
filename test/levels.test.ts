/** Who is asked, in which order: the developer checks, a colleague reviews the technical side, a manager approves. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { approvalQueue, decide, getDeployment, getSettings, groupInSource, runApprovalReminders, runStepReminders, sendForApproval, setPlannedFor, startDeploy, startPlan, startRollback, stepDone, withdraw } from '../src/engine';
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
const lv = (name: string, groups: string[], when = 'always', more: object = {}) => ({ name, groups, users: [] as string[], count: 1, when, ...more });
const PEER = lv('Technical review', ['Acme Engineers']), HEAD = lv('Manager approval', ['Acme Managers']), BOARD = lv('Change board', ['Acme Board']);
const two = { check: false, levels: [PEER, HEAD] };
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
  assert.match(sentWord(await see(id, 'avery')), /has to write a note/);
  assert.match((await see(id, 'ada')).approval.cannotDecideReason!, /avery has to write a note about a point that needs attention first/);
  assert.deepEqual(await approvalQueue(o(), who('ada')), []);
  await assert.rejects(decide(o(), id, who('ada'), 'approve'), /has to write a note/);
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
  assert.match(mail.text, /Needs attention \(1\):\n- Found: Acme Team has 0 members in acme\. It has none in acme-sb either\. Until members are added, nobody receives the requests this group approves\.\n  Looked up in acme with SailPoint's search, .*\n  avery: "Members are added after the deployment\."\n  When this deploys: The group has 0 members\. Nobody can approve for it until somebody adds them\.\n  After the deployment: Add the members to the governance group Acme Team in acme\. avery does it\./);
  assert.match(mail.text, /Risk: +Medium, because one point needs attention/);
  assert.match(mail.text, /Approval valid: +7 days, until /);
  assert.match(mail.text, /When: +No date is set\. A deployer starts it after the approval/);
  assert.match(mail.text, /From: +\S+/);
  assert.ok(mail.text.length < 2000 && !/Worth knowing/.test(mail.text), mail.text);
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

test('the check is a setting; an author never approves, whatever an older settings file says', async () => {
  policy({ check: false });
  assert.equal((await see(await plan(RISKY), 'avery')).status, 'Waiting for approval');
  policy({}, { forbid_self_approval: false });
  const id = await plan(PLAIN, { ticket: 'OWN' });
  await assert.rejects(decide(o(), id, who('avery'), 'approve'), /You wrote this change/);
});

test('two levels: first a colleague, then the manager, who sees what the colleague said; never the same person', async () => {
  policy(two);
  const id = await plan(PLAIN);
  assert.deepEqual(to(), [['ada@acme.example', 'avery@acme.example', 'ben@acme.example', 'both@acme.example']], 'only the engineers');
  assert.match((await see(id, 'moe')).approval.cannotDecideReason!, /Technical review comes first/);
  await assert.rejects(decide(o(), id, who('moe'), 'approve'), /Technical review comes first/);
  assert.match((await see(id, 'zoe')).approval.cannotDecideReason!, /Waiting for Technical review, from the group Acme Engineers/);
  await assert.rejects(decide(o(), id, who('avery'), 'approve'), /You wrote this change/);
  assert.equal((await see(id, 'both')).approval.level, 1);
  const half = await decide(o(), id, who('both'), 'approve', 'Rules are right.');
  assert.deepEqual([half.status, half.approval.approvalNotNeeded ?? null], ['Waiting for approval', null]);
  assert.match(half.approval.cannotDecideReason!, /already approved/);
  const mails = [...sentEmails];
  assert.deepEqual(to(), [['both@acme.example', 'moe@acme.example']], 'only the managers, once');
  assert.match(mails[0].text, /What to do: Open the plan and sign in/);
  assert.match(mails[0].text, /Technical review: +Approved by both\. "Rules are right\."/);
  await assert.rejects(decide(o(), id, who('both'), 'approve'), /already approved/, 'nobody gives both');
  assert.match((await see(id, 'ada')).approval.cannotDecideReason!, /Waiting for Manager approval/);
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
  policy(two);
  const id = await plan(PLAIN);
  to();
  await decide(o(), id, who('ada'), 'changes', 'Another value, please.');
  assert.ok(!to().flat().includes('moe@acme.example'), 'the manager hears nothing');
  await plan(PLAIN, { replace: id });
  await decide(o(), id, who('ada'), 'approve');
  await plan(PLAIN, { replace: id });
  assert.equal((await see(id, 'ada')).approval.level, 1, 'both levels start again');
  policy({ ...two, levels: [PEER, { ...HEAD, when: 'risk' }] });
  const small = await plan(PLAIN, { ticket: 'LOW' });
  assert.equal((await decide(o(), small, who('ben'), 'approve')).status, 'Approved, not deployed');
  // Named one by one and not by a group: each gets the message at their turn, by the address SailPoint has.
  for (const n of ['ada', 'moe']) env.prd.addIdentity(`id-${n}`, n, 'Employees', { name: n, email: `${n}@acme.example` });
  for (const n of ['ada', 'moe']) env.prd.identities[`id-${n}`].attributes = { email: `${n}@acme.example` };
  policy({ ...two, levels: [{ ...PEER, groups: [], users: ['ada'] }, { ...HEAD, groups: [], users: ['moe'] }] });
  to();
  const byName = await plan(PLAIN, { ticket: 'NAMED' });
  assert.deepEqual(to(), [['ada@acme.example']]);
  await decide(o(), byName, who('ada'), 'approve');
  assert.deepEqual(to(), [['moe@acme.example']]);
  // A level added after an approval is asked as well. One that got another name is asked again.
  policy({ check: false, levels: [PEER] });
  const late = await plan(PLAIN, { ticket: 'LATE' });
  await decide(o(), late, who('ada'), 'approve');
  policy(two);
  const now = await see(late, 'moe');
  assert.deepEqual([now.status, now.approval.canDecide, now.approval.level], ['Waiting for approval', true, 2]);
  policy({ ...two, levels: [{ ...PEER, name: 'Peer review' }, HEAD] });
  assert.equal((await see(late, 'ben')).approval.level, 1);
});
/** Two targets: acme-test first, then acme. */
const path = (levels: object, extra: object = {}) => policy(levels, { stages: [{ name: 'test', target_prefix: 'ISC_DST' }, { name: 'live', target_prefix: 'ISC_DST', requires_previous: false }], ...extra });
const levels = (d: any) => d.approval.requirements.map((r: any) => r.name);

test('levels for Production and simpler ones for other targets; the plan says which apply and why', async () => {
  path({ ...two, other_levels: [lv('Approval', [])] });
  const first = await see(await plan(PLAIN, { stage: 'test' }), 'ada');
  assert.deepEqual([first.production, levels(first), first.approval.needed, first.approval.valid.days], [false, ['Approval'], 1, 30]);
  const live = await see(await plan(PLAIN, { stage: 'live', ticket: 'LIVE' }), 'ada');
  assert.deepEqual([live.production, levels(live), live.approval.needed, live.approval.valid.days], [true, ['Technical review', 'Manager approval'], 2, 7]);
  path({ ...two, levels: [PEER, { ...HEAD, when: 'production' }] });
  assert.deepEqual(levels(await see(first.id, 'ada')), ['Technical review'], 'without levels of their own, each level says when');
  const why = (await see(live.id, 'ada')).approval;
  assert.deepEqual([why.why, why.requirements[1].why], ['Technical review is needed, because every deployment needs it.', 'Manager approval is needed, because it goes to Production.']);
  path({ ...two, levels: [PEER, { ...HEAD, when: 'risk' }] });
  const risky = await see(await plan(RISKY, { stage: 'test', ticket: 'RISK' }), 'ada');
  assert.match(risky.approval.requirements[1].why, /because the risk is medium/);
  assert.deepEqual(risky.approval.levels.map((l: any) => l.applies), [true, true]);
  const small = await see(first.id, 'ada');
  assert.deepEqual([levels(small), small.approval.levels.map((l: any) => l.applies)], [['Technical review'], [true, false]], 'nothing deleted, nobody touched, low risk');
  const view = await getSettings(o(), { ...who('mei'), authorities: ['ORG_ADMIN'] });
  assert.deepEqual(view.approvalPath.map((x) => x.production), [false, true]);
  assert.deepEqual(view.levelPeople, { levels: [4, 2], other_levels: [] });
});

test('one, two and three levels: in their order, one person one level, each as many as it says, and deployed only after the last', async () => {
  group('Acme Board', ['bea', 'bob', 'both']);
  policy({ check: false, levels: [PEER] });
  const first = await plan(PLAIN, { ticket: 'THREE' }), one = await plan(PLAIN, { ticket: 'ONE' });
  assert.equal((await decide(o(), one, who('ada'), 'approve')).status, 'Approved, not deployed');
  policy({ check: false, levels: [PEER, HEAD, { ...BOARD, count: 2 }] });
  const id = first;
  to();
  assert.equal((await see(id, 'ada')).approval.needed, 4);
  await assert.rejects(decide(o(), id, who('bea'), 'approve'), /Technical review comes first/);
  await decide(o(), id, who('both'), 'approve');
  assert.deepEqual(to(), [['both@acme.example', 'moe@acme.example']]);
  await assert.rejects(decide(o(), id, who('both'), 'approve'), /already approved/, 'not at the second level either');
  await assert.rejects(decide(o(), id, who('ben'), 'approve'), /Waiting for Manager approval/);
  const mid = await decide(o(), id, who('moe'), 'approve', 'Fine.');
  assert.deepEqual([mid.status, mid.approval.have], ['Waiting for approval', 2]);
  assert.match(sentEmails[0].text, /Technical review: +Approved by both\.[\s\S]*Manager approval: +Approved by moe\. "Fine\."/);
  assert.deepEqual(to(), [['bea@acme.example', 'bob@acme.example', 'both@acme.example']]);
  assert.match((await see(id, 'dee')).actions.cannotDeployReason!, /Change board: needs 2 approvals from group "Acme Board"; has 0/);
  assert.equal((await decide(o(), id, who('bea'), 'approve')).status, 'Waiting for approval');
  await assert.rejects(decide(o(), id, who('both'), 'approve'), /already approved/);
  assert.equal((await decide(o(), id, who('bob'), 'approve')).status, 'Approved, not deployed');
  assert.equal((await waitForJob(o().dataDir, (await startDeploy(o(), id, who('dee'))).id)).status, 'succeeded');
  await withdraw(o(), one, who('avery'), 'not needed');
  // None at all, for somebody who works alone: nothing asks for an approval of its own, a delete neither.
  policy({ check: false, levels: [] }, { extras: { features: { deletes: true } }, forbid_approver_as_deployer: false });
  const gone = await plan([], { ticket: 'NONE', deletes: ['TRANSFORM::Acme T'] });
  assert.deepEqual([(await see(gone, 'avery')).approval.requirements, (await see(gone, 'avery')).actions.cannotDeployReason], [[], null]);
});

test('only what was found raises the risk; what can not be checked says why, and both need a note', async () => {
  policy({}, {});
  const d = await see(await plan(RISKY), 'avery'), x = d.points.find((p) => p.weight === 'break')!;
  assert.deepEqual([x.proof!.kind, d.plan.risk!.level], ['found', 'medium']);
  assert.match(x.proof!.call!, /^(GET|POST) \/\S+ on acme/);
  env.sbx.add(item('CONNECTOR_RULE', 'Acme Code', { type: 'ConnectorBeforeModify', sourceCode: { version: '1.0', script: 'return 1;' } }));
  env.prd.add(item('CONNECTOR_RULE', 'Acme Code', { type: 'ConnectorBeforeModify', sourceCode: { version: '1.0', script: 'return 0;' } }));
  env.prd.add(item('SOURCE', 'Acme Uses', { connectorAttributes: { nativeRules: ['Acme Code'], useTLSForIQService: 'true' } }));
  const r2 = await see(await plan(['CONNECTOR_RULE::Acme Code'], { ticket: 'RULE' }), 'avery'), c = r2.points.filter((p) => p.weight === 'break');
  assert.deepEqual(c.map((p) => p.proof!.kind), ['cant'], JSON.stringify(c));
  assert.match(c[0].text, /The rule's code runs in SailPoint; the app can't test what it does/);
  assert.ok(!r2.plan.risk!.reasons.some((w) => /attention/.test(w)), JSON.stringify(r2.plan.risk));
});

test('no answer: a reminder goes to the people whose turn it is, three times at most', async () => {
  policy(two, { approval_reminder_hours: 2 });
  const id = await plan(PLAIN);
  to();
  const later = (h: number) => new Date(Date.now() + h * 3600_000);
  assert.deepEqual([await runApprovalReminders(o(), later(1)), to()], [[], []]);
  assert.deepEqual(await runApprovalReminders(o(), later(3)), [id]);
  const mail = sentEmails[0];
  assert.match(mail.subject, /^Reminder: technical review needed/);
  assert.deepEqual(to(), [['ada@acme.example', 'avery@acme.example', 'ben@acme.example', 'both@acme.example']]);
  assert.deepEqual([await runApprovalReminders(o(), later(5)), await runApprovalReminders(o(), later(8)), await runApprovalReminders(o(), later(11))], [[id], [id], []]);
  to();
  assert.equal((await decide(o(), id, who('ada'), 'approve')).status, 'Waiting for approval');
  assert.deepEqual(to(), [['both@acme.example', 'moe@acme.example']]);
  policy(two, { approval_reminder_hours: 0 });
  assert.deepEqual(await runApprovalReminders(o(), later(50)), []);
});

test('an approval counts for the days in Settings, and the page says until when', async () => {
  policy({}, { min_approvals: 1, approval_valid_days_production: 10 });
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

test('an approval for Production counts for hours where a change has to go out within a day; given too early, that is said', async () => {
  policy({}, { min_approvals: 1, approval_valid_hours_production: 24 });
  const id = await plan(PLAIN), day = 86_400_000;
  let ada = await see(id, 'ada');
  assert.match(ada.inBrief.facts.find(([k]) => k === 'Approval valid')![1], /^24 hours, until .* if you approve now\. A new plan/);
  await setPlannedFor(o(), id, who('avery'), new Date(Date.now() + 4 * day).toISOString());
  ada = await see(id, 'ada');
  assert.match(ada.inBrief.facts.find(([k]) => k === 'Approval valid')![1], /That is before the planned time: approve it within the 24 hours before that\./);
  await decide(o(), id, who('ada'), 'approve');
  const file = join(o().runsDir, id, 'approvals.json'), given = JSON.parse(readFileSync(file, 'utf8'));
  const aged = (h: number) => writeFileSync(file, JSON.stringify(given.map((x: any) => ({ ...x, at: new Date(Date.now() - h * 3_600_000).toISOString() }))));
  aged(23); assert.equal((await see(id, 'avery')).status, 'Approved, not deployed');
  aged(25); assert.equal((await see(id, 'avery')).status, 'Waiting for approval');
  await assert.rejects(startDeploy(o(), id, who('dee')), /counts for 24 hours|needs 1 approval/);
});

test('help with a new group: its members in the source, and "add the members" as a step that is ticked off after the deployment', async () => {
  policy({}, { min_approvals: 1, notifications: { events: ['planned', 'deployed'], email: { to: ['lead@acme.example'] } } });
  env.sbx.groups['Acme Team'] = { id: 'wg-team', members: [{ id: 'x1', name: 'Kim Able', email: 'kim@acme.example' }, { id: 'x2', name: 'Lou Away', email: 'lou@acme.example' }] } as any;
  env.prd.addIdentity('k'.repeat(32), 'Kim Able', 'Employees', { name: 'kim' }); env.prd.identities['k'.repeat(32)].attributes = { email: 'kim@acme.example' };
  clearGroupCache();
  const id = await plan(RISKY), point = (await see(id, 'avery')).points.find((x) => x.weight === 'break')!, ref = point.ref!;
  assert.match(point.text, /1 of 2 members don't exist in acme yet: Lou Away was looked up by email address at .* and not found\. Until members are added/);
  assert.match(point.ask!, /Say how this person is created in acme, and when the members are added/);
  assert.match(point.fact!, /The group has 0 members\. Nobody can approve for it/);
  const got = await groupInSource(o(), id, who('avery'), ref);
  assert.deepEqual([got.total, got.members.map((m) => m.name)], [2, ['Kim Able', 'Lou Away']]);
  assert.deepEqual(got.members.map((m) => m.there), [true, false]);
  await assert.rejects(groupInSource(o(), id, who('avery'), 'nope'), /not in the plan any more/);
  await sendForApproval(o(), id, who('avery'), await withNotes(id, 'avery', undefined, true));
  await assert.rejects(stepDone(o(), id, who('avery'), ref), /comes after the deployment/);
  await decide(o(), id, who('ada'), 'approve');
  assert.equal((await waitForJob(o().dataDir, (await startDeploy(o(), id, who('dee'))).id)).status, 'succeeded');
  const open = await see(id, 'avery');
  assert.deepEqual([open.status, open.verify && (open.verify as any).passed], ['Deployed, 1 step still to do', true]);
  const soon = (h: number) => new Date(Date.now() + h * 3600_000);
  assert.deepEqual([await runStepReminders(o(), soon(1)), await runStepReminders(o(), soon(30))], [[], [id]]);
  assert.deepEqual(open.after.map((x) => [/^Add the members to the governance group Acme Team in /.test(x.text), x.by, !!x.done]), [[true, 'avery', false]]);
  // A tick is not enough: the app reads the group, and goes on reminding, as often as it takes.
  const said = await stepDone(o(), id, who('avery'), ref);
  assert.deepEqual([said.status, said.after[0].claimed?.by, !!said.after[0].done], ['Deployed, 1 step still to do', 'avery', false]);
  assert.match(said.after[0].seen!.text, /^Acme Team (has 0 members|is not) in acme\. Read /);
  for (const h of [60, 90, 120, 150]) assert.deepEqual(await runStepReminders(o(), soon(h)), [id]);
  assert.match(sentEmails.at(-1)!.text, /In the tenant: +Acme Team /);
  group('Acme Team', ['kim', 'lou']);
  const finished = await stepDone(o(), id, who('avery'), ref);
  assert.match(finished.after[0].done!.checked!, /^All 2 people are in Acme Team, found by email address\. Read /);
  assert.deepEqual([finished.after[0].done?.by, finished.status], ['avery', 'Deployed and verified']);
  const report = readFileSync(join(o().runsDir, id, 'report.html'), 'utf8');
  assert.match(report, /How this was checked[\s\S]*Lou Away \(lou@acme\.example\): not found/);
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

test('a planned day and the names of the deployers are said to the approver; the last approver for Production says that they read what was found', async () => {
  policy({}, { roles: { approvers: { groups: ['Acme Engineers'] }, deployers: { users: ['dee'] }, admins: { users: ['mei'] } } });
  const id = await plan(RISKY, { plannedFor: '2027-03-04T20:00:00Z' });
  const when = async () => (await see(id, 'ada')).inBrief.facts.find(([k]) => k === 'When')![1];
  assert.equal(await when(), 'Planned for 4 Mar 2027, 20:00 UTC, by dee.');
  await assert.rejects(setPlannedFor(o(), id, who('zoe'), ''), /or a deployer sets the date/);
  await setPlannedFor(o(), id, who('dee'), '');
  assert.equal(await when(), 'No date is set. Dee starts it after the approval.');
  await sendForApproval(o(), id, who('avery'), await withNotes(id));
  assert.equal((await see(id, 'ada')).approval.confirmRead, true);
  await assert.rejects(decide(o(), id, who('ada'), 'approve', '', '', false), /Tick "I read the points that need attention" first/);
  assert.equal((await decide(o(), id, who('ada'), 'approve', '', '', true)).status, 'Approved, not deployed');
});
