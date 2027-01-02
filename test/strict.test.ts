/** Rules that can't contradict each other or be loosened by one person, and the checks once more right before a deployment. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { offPlan } from '../src/approver';
import { decide, getDeployment, runStepReminders, sendForApproval, setPlannedFor, startDeploy, startPlan, stepDone } from '../src/engine';
import { forgetNames } from '../src/fullnames';
import { sentEmails } from '../src/integrations';
import { waitForJob } from '../src/jobs';
import { IscClient } from '../src/client';
import { nobodyHas } from '../src/fullnames';
import { isWorse } from '../src/recheck';
import { LevelPeople, neverFinished, nobodyDeploys } from '../src/levelcheck';
import { handleRequest } from '../src/requests';
import { clearGroupCache } from '../src/roles';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env, n = 0;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (name: string) => ({ name, identityId: `id-${name}` }), boss = (name: string) => ({ ...who(name), authorities: ['ORG_ADMIN'] });
const write = (x: object) => writeFileSync(o().policyPath, JSON.stringify(x));
const view = async (v: object) => (await handleRequest(o(), v as any, 'GET', '/deployments/settings', {})).body as any;
const save = async (v: object, change: (s: any) => void) => { const now = await view(v), next = structuredClone(now.settings); change(next); return await handleRequest(o(), v as any, 'PUT', '/deployments/settings', { settings: next, version: now.version }) as { status: number; body: any }; };
const answer = async (v: object, id: string, yes: boolean) => await handleRequest(o(), v as any, 'POST', `/deployments/settings/rules/${id}/${yes ? 'confirm' : 'refuse'}`, {}) as { status: number; body: any };
const lv = (name: string, users: string[], count = 1, when = 'always') => ({ name, groups: [] as string[], users, count, when });
const group = (name: string, names: string[]) => { env.prd.groups[name] = { id: `wg-${name.replace(/ /g, '-')}`, members: names.map((x) => ({ id: `id-${x}`, name: `Acme ${x}`, email: `${x}@acme.example` })) } as any; clearGroupCache(); };
const plan = async (keys: string[], more: object = {}): Promise<string> => {
  const j = await startPlan(o(), who('avery'), { ticket: `CHG${++n}`, title: 'A change', keys, canaries: [], ...more } as any), r = await waitForJob(o().dataDir, j.id);
  assert.equal(r.status, 'succeeded', r.error);
  return j.deploymentId;
};
const see = (id: string, name = 'avery') => getDeployment(o(), id, who(name));
const note = async (id: string, text = 'Agreed.') => { const refs = (await see(id)).points.filter((x) => x.weight === 'break').map((x) => x.ref!); return sendForApproval(o(), id, who('avery'), { notes: Object.fromEntries(refs.map((r) => [r, text])), steps: refs } as any); };
const deploy = async (id: string) => waitForJob(o().dataDir, (await startDeploy(o(), id, who('dee'))).id);

beforeEach(async () => {
  env = await setup(); sentEmails.length = 0; forgetNames(); process.env.ISCDM_EMAIL_TRANSPORT = 'json';
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  env.sbx.add(item('TRANSFORM', 'Acme T', { type: 'static', attributes: { value: '1' } }));
  env.sbx.add(item('GOVERNANCE_GROUP', 'Acme Team', { name: 'Acme Team', owner: { type: 'IDENTITY', id: 'a'.repeat(32), name: 'Pat Owner' } }));
  env.sbx.groups['Acme Team'] = { id: 'wg-team', members: [{ id: 'x1', name: 'Kim Able', email: 'kim@acme.example' }, { id: 'x2', name: 'Lou Away', email: 'lou@acme.example' }] } as any;
  for (const t of ['sbx', 'prd'] as const) env[t].addIdentity('a'.repeat(32), 'Pat Owner', 'Employees', { name: 'pat' });
  clearGroupCache();
});
afterEach(async () => { delete process.env.ISCDM_EMAIL_TRANSPORT; await env.stop(); });

test('levels that can be left short: the level and the reason are named, and what can be finished is fine', () => {
  const l = (name: string, count: number, ...people: string[]): LevelPeople => ({ name, count, people: people.length ? new Map(people.map((p) => [p, p])) : null }), by = (...p: string[]) => new Map(p.map((x) => [x, x]));
  const picture = [l('Technical review', 1, 'jordan', 'sam'), l('Manager approval', 1, 'casey'), l('Final approval', 2, 'sam', 'mei')];
  assert.match(neverFinished(picture, by('alex', 'sam'))!, /^Level 3, "Final approval", needs 2 approvals, and can be left with 1: sam is also an author, and nobody approves their own change\. sam can have approved "Technical review" already, and one person approves only one level\. Add people/);
  assert.equal(neverFinished([picture[0], picture[1], l('Final approval', 2, 'mei', 'noor', 'kim')], by('alex', 'sam')), null);
  assert.match(neverFinished([l('A', 1, 'x')], by('x'))!, /can be left with 0: x is also an author/);
  assert.match(neverFinished([l('A', 3, 'x', 'y')], null)!, /needs 3 approvals, and only 2 people can give one/);
  // The same three people at both levels: one is the author, one reviews, one is left.
  const team = [l('A', 1, 'x', 'y', 'z'), l('B', 1, 'x', 'y', 'z')];
  assert.equal(neverFinished(team, by('x', 'y', 'z')), null);
  assert.match(neverFinished([...team, l('C', 1, 'x', 'y', 'z')], by('x', 'y', 'z'))!, /^Level 3/);
  // Anyone can approve a level: nobody is missing there, and it can take the one a later level needs.
  assert.match(neverFinished([l('A', 1), l('B', 1, 'x')], null)!, /x can have approved "A" already/);
  assert.equal(neverFinished([l('A', 1, 'x', 'y'), l('B', 2)], by('x')), null);
  assert.match(nobodyDeploys([l('A', 1, 'x')], by('x'))!, /Everybody who may deploy is needed for an approval/);
  assert.equal(nobodyDeploys([l('A', 1, 'x', 'y')], by('x')), null);
});

test('levels that can not be finished are not saved for Production; for other targets the page says it', async () => {
  write({});
  for (const x of ['sam', 'mei']) env.prd.addIdentity(`id-${x}`, x, 'Employees', { name: x });
  group('Acme Board', ['sam', 'mei']);
  const bad = await save(boss('ann'), (s) => { s.people.authors.users = ['alex', 'sam']; s.people.levels = { check: true, levels: [lv('Technical review', ['jordan', 'sam']), { ...lv('Final approval', [], 2), groups: ['Acme Board'] }], other_levels: null }; });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /^Not saved\. For Production: Level 2, "Final approval", needs 2 approvals, and can be left with 1: /);
  assert.equal((await save(boss('ann'), (s) => { s.people.levels = { check: true, levels: [lv('Technical review', ['jordan', 'sam'])], other_levels: [lv('Approval', ['sam'], 2)] }; })).status, 200);
  const v = await view(boss('ann'));
  // A name that is typed to sign in and is no user name: said, and not refused.
  const un = (x: string) => v.unknownPeople.find((u: { given: string }) => u.given === x);
  assert.deepEqual([un('jordan'), un('sam')], [{ given: 'jordan', is: null }, undefined]);
  env.prd.addIdentity('id-uid', 'j.doe', 'Employees', { name: 'j.doe' }); env.prd.identities['id-uid'].attributes = { uid: '4711' };
  assert.deepEqual(await nobodyHas(IscClient.fromEnv('ISC_DST'), ['4711', 'J.Doe', '47']), [{ given: '4711', is: 'j.doe', full: 'j.doe' }, { given: '47', is: null }]);
  for (const x of ['k.doe', 'l.doe']) env.prd.addIdentity(`id-${x}`, x, 'Employees', { name: x, displayName: 'Kim Doe' });
  env.prd.identities['id-k.doe'].attributes = { email: 'kim@acme.example' };
  assert.deepEqual(await nobodyHas(IscClient.fromEnv('ISC_DST'), ['kim@acme.example', 'Kim Doe']), [{ given: 'kim@acme.example', is: 'k.doe', by: 'email', full: 'Kim Doe' }, { given: 'Kim Doe', is: null, by: 'display', choose: ['k.doe', 'l.doe'] }]);
  const named = await save(boss('ann'), (s) => { s.people.viewers.users = ['alex', 'kim@acme.example', 'Kim Doe', 'k.doe']; });
  assert.deepEqual([named.status, named.body.settings.people.viewers.users, named.body.meant], [200, ['alex', 'k.doe', 'Kim Doe'], [{ given: 'kim@acme.example', is: 'k.doe', full: 'Kim Doe' }]], named.body.error);
  assert.deepEqual([v.levelProblems.production, /needs 2 approvals, and only 1 person can give one/.test(v.levelProblems.others), v.strictRules], [null, true, false]);
});

test('strict rules: one admin alone changes nothing, every approver and admin hears of it, a second admin confirms, and the next report names it', async () => {
  write({ roles: { admins: { users: ['ann', 'bob'] } }, notifications: { events: [], email: { to: [] } } });
  for (const x of ['ann', 'bob', 'jordan', 'casey', 'mei']) { env.prd.addIdentity(`id-${x}`, x, 'Employees', { name: x }); env.prd.identities[`id-${x}`].attributes = { email: `${x}@acme.example` }; }
  const levels = { check: false, levels: [lv('Technical review', ['jordan', 'mei']), lv('Manager approval', ['casey', 'noor'])], other_levels: null };
  const on = await save(boss('ann'), (s) => { Object.assign(s.people, { levels, require_ticket: true, lock_in_tenant: true }); });
  assert.deepEqual([on.status, on.body.pendingRules, on.body.strictRules], [200, null, true], JSON.stringify(on.body.error));
  sentEmails.length = 0;
  // No approval at all, and a limit: the limit is saved, the rules wait.
  const asked = await save(boss('ann'), (s) => { s.people.levels.levels = []; s.people.lock_in_tenant = false; s.limits.max_objects = 77; });
  assert.equal(asked.status, 200, asked.body.error);
  assert.deepEqual([asked.body.settings.limits.max_objects, asked.body.settings.people.levels.levels.length, asked.body.settings.people.lock_in_tenant, asked.body.pendingRules.mine], [77, 2, true, true]);
  const mail = sentEmails.at(-1)!;
  assert.deepEqual(mail.to.map((x: any) => x.address).sort(), ['ann', 'bob', 'casey', 'jordan', 'mei'].map((x) => `${x}@acme.example`));
  assert.match(mail.text, /ann wants to change the approval rules\. A second admin has to confirm it first\./);
  assert.match(mail.text, /Levels of approval, today: +2 levels, one after the other\nLevels of approval, after the change: +No approval is needed/);
  const id = asked.body.pendingRules.id;
  const own = await answer(boss('ann'), id, true);
  assert.deepEqual([own.status, /another admin confirms it/.test(own.body.error)], [403, true]);
  assert.equal((await answer(who('jordan'), id, true)).status, 403);
  assert.equal((await answer(boss('bob'), 'other', true)).status, 409);
  const no = await answer(boss('bob'), id, false);
  assert.deepEqual([no.status, no.body.pendingRules, no.body.settings.people.levels.levels.length], [200, null, 2]);
  const again = await save(boss('ann'), (s) => { s.people.levels.levels[1].users = ['casey']; });
  // The second admin is an admin of the app and not of the SailPoint tenant: reads the settings, changes none alone, and can confirm.
  const bob = await view(who('bob'));
  assert.deepEqual([bob.canEdit, /only an admin of the SailPoint tenant acme can change them/.test(bob.editReason), bob.pendingRules?.mine], [false, true, false]);
  assert.equal((await save(who('bob'), (s) => { s.limits.max_objects = 78; })).status, 403);
  const yes = await answer(who('bob'), again.body.pendingRules.id, true);
  assert.deepEqual([yes.status, yes.body.settings.people.levels.levels[1].users, yes.body.pendingRules], [200, ['casey'], null], yes.body.error);
  assert.match(sentEmails.at(-1)!.text, /ann changed the approval rules, and bob confirmed it\./);
  const d = await plan(['TRANSFORM::Acme T']), report = readFileSync(join(o().runsDir, d, 'report.html'), 'utf8');
  assert.match(report, /Approval rules changed by ann on .*, confirmed by bob\./);
  assert.match(report, /ann asked on .* to change the approval rules\. Refused by bob: the rules stayed as they were\./);
  // Nobody answers: it lapses, and that is said too.
  const late = await save(boss('ann'), (s) => { s.people.levels.levels[1].users = ['casey', 'noor']; }), file0 = join(o().dataDir, 'rules-pending.json'), old = JSON.parse(readFileSync(file0, 'utf8'));
  assert.match(readFileSync(join(o().runsDir, await plan(['TRANSFORM::Acme T'], { ticket: 'W1' }), 'report.html'), 'utf8'), /ann asked on .*It waits for a second admin/);
  writeFileSync(file0, JSON.stringify({ ...old, at: new Date(Date.now() - 8 * 86_400_000).toISOString() }));
  assert.equal((await answer(boss('bob'), late.body.pendingRules.id, true)).status, 409);
  assert.match(sentEmails.at(-1)!.text, /ann asked to change the approval rules, and nobody confirmed it within 7 days\. The rules stay as they are\./);
  assert.deepEqual([(await view(boss('bob'))).pendingRules, (await view(boss('bob'))).settings.people.levels.levels[1].users], [null, ['casey']]);
  const history = readFileSync(join(o().dataDir, 'settings-audit.jsonl'), 'utf8');
  for (const w of ['rules-asked', 'rules-refused', 'rules-confirmed']) assert.ok(history.includes(w), w);
  // A file edited by hand to look less strict changes nothing: the tenant still says that the rules are strict.
  const file = JSON.parse(readFileSync(o().policyPath, 'utf8')); file.require_ticket = false; file.approval_levels.levels = []; write(file);
  const sly = await save(boss('ann'), (s) => { s.people.lock_in_tenant = false; });
  assert.deepEqual([sly.status, /changed outside the app, and the rules are strict/.test(sly.body.error)], [409, true]);
});

test('right before the deployment the checks run again: solved and changed points are kept, and a new one stops it and sends the plan back', async () => {
  write({ checks: { verify_wait_seconds: 0, import_preview: false }, notifications: { events: ['rejected'], email: { to: ['lead@acme.example'] } }, min_approvals: 1 });
  env.prd.addIdentity('k'.repeat(32), 'Kim Able', 'Employees', { name: 'kim' }); env.prd.identities['k'.repeat(32)].attributes = { email: 'kim@acme.example' };
  const id = await plan(['GOVERNANCE_GROUP::Acme Team', 'TRANSFORM::Acme T']);
  assert.match((await see(id)).points.find((x) => x.weight === 'break')!.text, /1 of its 2 members is not in acme/);
  await note(id); await decide(o(), id, who('ada'), 'approve');
  // Somebody made a transform of that name in the meantime, with a small difference in its name: new, and not in the plan.
  env.prd.add(item('TRANSFORM', 'acme t', { type: 'static', attributes: { value: '9' } }));
  const stopped = await deploy(id);
  assert.equal(stopped.status, 'failed');
  assert.match(stopped.error!, /^Nothing was written\. Something changed since the plan was approved: 1 new point\. Read .*, plan again, write a note about it, and have it approved again\.$/);
  let d = await see(id);
  assert.deepEqual([d.status, d.recheck!.added.length, 'GOVERNANCE_GROUP::Acme Team' in env.prd.objects], ['Changes requested', 1, false]);
  assert.match(sentEmails.at(-1)!.text, /was not deployed to acme, because something changed after the approval\. Nothing was written\./);
  assert.match(readFileSync(join(o().runsDir, id, 'report.html'), 'utf8'), /Checked again right before the deployment[\s\S]*New, so nothing was written/);
  await assert.rejects(startDeploy(o(), id, who('dee')), /./);
  // Planned again while it is still so, the approver reads it. Once it is solved, it is no difference any more.
  await plan(['GOVERNANCE_GROUP::Acme Team', 'TRANSFORM::Acme T'], { replace: id });
  assert.equal((await see(id)).plan.sinceApproved?.lines.length, 1);
  delete env.prd.objects['TRANSFORM::acme t'];
  // Planned again. This time the missing person is there when it deploys: the point changed, and it goes on.
  const next = await plan(['GOVERNANCE_GROUP::Acme Team', 'TRANSFORM::Acme T'], { replace: id });
  assert.equal((await see(id)).plan.sinceApproved, undefined);
  await note(next); await decide(o(), next, who('ada'), 'approve');
  env.prd.addIdentity('l'.repeat(32), 'Lou Away', 'Employees', { name: 'lou' }); env.prd.identities['l'.repeat(32)].attributes = { email: 'lou@acme.example' };
  assert.equal((await deploy(next)).status, 'succeeded');
  d = await see(next);
  assert.deepEqual([d.recheck!.added.length, d.recheck!.solved.length, d.recheck!.changed.length], [0, 0, 1]);
  assert.match(d.recheck!.changed[0].now, /All 2 members/);
  assert.ok('GOVERNANCE_GROUP::Acme Team' in env.prd.objects);
  // The app closes the step by itself once everybody the step names is in the group: one of them is not enough.
  assert.match((await see(next)).after[0].text, /Acme Team in acme: Kim Able, Lou Away\.$/);
  group('Acme Team', ['kim', 'other']);
  const half = await stepDone(o(), next, who('avery'), (await see(next)).after[0].ref);
  assert.match(half.after[0].seen!.text, /^Still missing in Acme Team: Lou Away\. 1 of 2 are there, found by email address\. Read /);
  assert.ok(!half.after[0].done);
  group('Acme Team', ['kim', 'lou']);
  await runStepReminders(o(), new Date(Date.now() + 16 * 60_000));
  assert.deepEqual([(await see(next)).after[0].done?.by, (await see(next)).status], ['avery', 'Deployed and verified']);
});

test('another member in the group of the sandbox, or one fewer person in the target: said, and it is deployed', async () => {
  write({ checks: { verify_wait_seconds: 0, import_preview: false }, min_approvals: 1 });
  env.prd.addIdentity('k'.repeat(32), 'Kim Able', 'Employees', { name: 'kim' }); env.prd.identities['k'.repeat(32)].attributes = { email: 'kim@acme.example' };
  const id = await plan(['GOVERNANCE_GROUP::Acme Team']);
  await note(id, 'I add both after deploying.'); await decide(o(), id, who('ada'), 'approve');
  delete env.prd.identities['k'.repeat(32)];
  env.sbx.groups['Acme Team'].members.push({ id: 'x3', name: 'Max New', email: 'max@acme.example' } as any); clearGroupCache();
  assert.equal((await deploy(id)).status, 'succeeded');
  const r = (await see(id)).recheck!;
  assert.deepEqual([r.worse, r.added, r.changed.length], [[], [], 1]);
  assert.match(r.changed[0].now, /None of its 3 members is in acme yet/);
});

test('worse than in the plan: nothing is written, its developer and those who approved it get the difference, and so does the next approval', async () => {
  write({ checks: { verify_wait_seconds: 0, import_preview: false }, notifications: { events: ['rejected', 'planned'], email: { to: [], approver_group: true } }, approval_levels: { levels: [lv('Approval', ['ada'])] } });
  for (const x of ['ada', 'avery']) { env.prd.addIdentity(`id-${x}`, x, 'Employees', { name: x }); env.prd.identities[`id-${x}`].attributes = { email: `${x}@acme.example` }; }
  const sales = (x: string) => { env.prd.addIdentity(`s-${x}`, x, 'Employees', { name: x }); env.prd.identities[`s-${x}`].attributes = { department: 'Sales' }; };
  env.sbx.add(item('ROLE', 'Acme Role', { name: 'Acme Role', enabled: true, owner: { type: 'IDENTITY', id: 'a'.repeat(32), name: 'Pat Owner' }, accessProfiles: [], entitlements: [], membership: { type: 'STANDARD', criteria: { operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: 'Sales', children: [] } } }));
  sales('one');
  const id = await plan(['ROLE::Acme Role']);
  if ((await see(id)).status === 'Waiting for the developer') await note(id, 'As asked.');
  await decide(o(), id, who('ada'), 'approve');
  for (const x of ['two', 'three', 'four']) sales(x);
  const other = await plan(['TRANSFORM::Acme T'], { title: 'Another change' });
  await decide(o(), other, who('ada'), 'approve'); assert.equal((await deploy(other)).status, 'succeeded');
  (env.prd.identities['s-two'] as any).created = (env.prd.identities['s-three'] as any).created = new Date(Date.now() + 1000).toISOString();
  sentEmails.length = 0;
  const writes = env.prd.writes.length, stopped = await deploy(id);
  assert.match(stopped.error!, /^Nothing was written\. Something changed since the plan was approved: \d points? (is|are) worse than in the plan\. Read /);
  assert.deepEqual([env.prd.writes.length, 'ROLE::Acme Role' in env.prd.objects], [writes, false]);
  const mail = sentEmails.at(-1)!;
  assert.deepEqual(mail.to.map((x: any) => x.address).sort(), ['ada@acme.example', 'avery@acme.example']);
  assert.match(mail.text, /What you approved: +[\s\S]*1 person gets[\s\S]*What it is now: +[\s\S]*4 people get/);
  const d = await see(id);
  // Said once: not again as a point of its own, and not as a higher risk.
  assert.deepEqual([d.recheck!.added, d.recheck!.worse.map((x) => x.now)], [[], ['4 people get the role Acme Role.']]);
  assert.equal(d.recheck!.worse[0].why, "This deployment didn't change, and the rule of the role is the same: department is Sales. 3 more people in acme fit it now. 2 of them were added to acme after the plan was made: three, two. The other 1 was already there, and their details changed since then. Between the plan and now, this app also deployed to acme: CHG" + n + ' (Another change).');
  assert.match(mail.text, /Why it changed: +This deployment didn't change/);
  assert.equal(d.status, 'Changes requested');
  await plan(['ROLE::Acme Role'], { replace: id });
  assert.equal((await see(id)).recheck, null);
  const told = (await see(id, 'ada')).inBrief.lines[0];
  assert.equal(told.label, 'Changed since the last approval');
  assert.match(told.text, /^Approved before: .*\b1 person gets.*\nNow: .*\b4 people get.*\nWhy: This deployment didn't change/);
  // Planned once more after two of them left again: today's number. After all three left, nothing is different any more.
  const gone = ['two', 'three', 'four'].map((x) => [`s-${x}`, env.prd.identities[`s-${x}`]] as const);
  delete env.prd.identities['s-two']; delete env.prd.identities['s-three'];
  await plan(['ROLE::Acme Role'], { replace: id });
  assert.equal((await see(id)).plan.sinceApproved?.lines[0].replace(/^.*\n/, '').split('\n').length, 1);
  assert.match((await see(id)).plan.sinceApproved!.lines[0], /^Approved before: 1 person gets .*\nNow: 2 people get .*$/);
  delete env.prd.identities['s-four'];
  await plan(['ROLE::Acme Role'], { replace: id });
  assert.equal((await see(id)).plan.sinceApproved, undefined);
  for (const [k, x] of gone) env.prd.identities[k] = x;
  await plan(['ROLE::Acme Role'], { replace: id });
  if ((await see(id)).status === 'Waiting for the developer') await note(id, 'Three more people joined Sales.');
  await decide(o(), id, who('ada'), 'approve');
  assert.equal((await deploy(id)).status, 'succeeded');
});

test('the marker that only this copy may deploy is no gap in an export: a plan goes on, and so does a deployment approved before it', async () => {
  write({ checks: { verify_wait_seconds: 0, import_preview: false }, min_approvals: 1 });
  const early = await plan(['TRANSFORM::Acme T']);
  await decide(o(), early, who('ada'), 'approve');
  assert.equal((await save(boss('ann'), (s) => { s.people.lock_in_tenant = true; })).status, 200);
  const later = await plan(['GOVERNANCE_GROUP::Acme Team']);
  assert.deepEqual((await see(later)).plan.blockers ?? [], []);
  const r = await deploy(early);
  assert.equal(r.status, 'succeeded', r.error);
});

test('better, a little more, and worse: what stops a deployment', () => {
  const p = (text: string): any => ({ weight: 'break', from: 'caution', text });
  assert.equal(isWorse({ ...p('1 of 2 members'), id: 'members:GOVERNANCE_GROUP::A' }, { ...p('5 of 5 members'), id: 'members:GOVERNANCE_GROUP::A' }), false, 'members never come along');
  assert.equal(isWorse(p('5,000 people lose a role.'), p('5,010 people lose a role.')), false);
  assert.equal(isWorse(p('5,000 people lose a role.'), p('6,000 people lose a role.')), true);
  assert.equal(isWorse(p('3 people lose a role, read 1 Jan 2027, 11:18 AM EST.'), p('2 people lose a role, read 5 Jan 2027, 8:00 PM EST.')), false);
  assert.equal(isWorse(p('About 20 (between 10 and 30)'), p('About 28 (between 18 and 38)')), false);
  assert.equal(isWorse(p('The source works.'), p('The source fails.')), true);
});

test('started well before or after the planned time: said before, and in the change report', async () => {
  const at = '2027-01-05T20:00:00.000Z';
  assert.equal(offPlan(at, '2027-01-05T17:00:00Z'), null);
  assert.match(offPlan(at, '2027-01-02T11:00:00Z')!, /^3 days and 9 hours before the planned time, /);
  assert.match(offPlan(at, '2027-01-06T01:30:00Z')!, /^5 hours after the planned time, /);
  write({ checks: { verify_wait_seconds: 0, import_preview: false }, min_approvals: 1 });
  const id = await plan(['TRANSFORM::Acme T']);
  await setPlannedFor(o(), id, who('avery'), new Date(Date.now() + 3 * 86_400_000).toISOString());
  await decide(o(), id, who('ada'), 'approve');
  assert.match((await see(id, 'dee')).actions.offPlan!, /^2 days and 23 hours before|^3 days before/);
  assert.equal((await deploy(id)).status, 'succeeded');
  assert.match(readFileSync(join(o().runsDir, id, 'report.html'), 'utf8'), /Not at the planned time:<\/b> dee started the deployment (2 days and 23 hours|3 days) before the planned time/);
});
