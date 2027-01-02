/** Rolling back only some objects of a deployment: the rest stays deployed, everything is named, and nothing is taken back twice. */
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { decide, getDeployment, listDeployments, reportHtml, rollbackObjects, startDeploy, startPlan, startRollback } from '../src/engine';
import { sentEmails } from '../src/integrations';
import { waitForJob } from '../src/jobs';
import { namesGiven } from '../src/rollbackpart';
import { clearGroupCache } from '../src/roles';
import { Run } from '../src/run';
import { item } from '../src/testing/fakeTenant';
import { main } from '../src/cli';
import { plainError } from '../src/words';
import { Env, cli, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (name: string) => ({ name, identityId: `id-${name}` });
const t = (name: string, value: string, id = '') => item('TRANSFORM', name, { type: 'static', attributes: { value } }, `${id}-${name}`);
const value = (name: string) => (env.prd.objects[`TRANSFORM::${name}`]?.object as any)?.attributes.value;


beforeEach(async () => {
  env = await setup(); clearGroupCache();
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, checks: { verify_wait_seconds: 0 }, extras: { features: { source_route: true, workflow_route: true } },
    roles: { deployers: { users: ['dee'] }, authors: { users: ['ann'] }, approvers: { users: ['ada'] } } }));
  for (const [f, v, id] of [[env.sbx, 'new', 'S'], [env.prd, 'old', 'P']] as const) for (const n of ['One', 'Two', 'Four']) f.add(t(n, v, id));
  env.sbx.add(t('Three', 'new', 'S'));
  env.sbx.add(item('ACCESS_PROFILE', 'Acme Access', { description: 'x', enabled: false, requestable: false, entitlements: [], source: { type: 'SOURCE', name: 'HR', id: 'S-HR' }, owner: null }, 'S-AP'));
  env.sbx.add(item('ROLE', 'Acme Role', { description: 'x', enabled: true, requestable: false, accessProfiles: [{ type: 'ACCESS_PROFILE', id: 'S-AP', name: 'Acme Access' }], entitlements: [], membership: null, owner: null }, 'S-RO'));
});
afterEach(async () => { await env.stop(); });

const T = ['One', 'Two', 'Four'].map((n) => `TRANSFORM::${n}`), NEW = ['TRANSFORM::Three', 'ACCESS_PROFILE::Acme Access', 'ROLE::Acme Role'];
const done = async (job: Promise<{ id: string }>) => { const d = await waitForJob(o().dataDir, (await job).id); assert.equal(d.status, 'succeeded', d.error); return d; };
async function deployed(ticket: string, keys: string[]): Promise<string> {
  const job = await startPlan(o(), who('ann'), { ticket, title: ticket, keys, canaries: [] });
  const d = await waitForJob(o().dataDir, job.id); assert.equal(d.status, 'succeeded', d.error);
  await done(startDeploy(o(), job.deploymentId, who('dee')));
  assert.equal(listDeployments(o()).find((x) => x.id === job.deploymentId)!.status, 'Deployed and verified');
  return job.deploymentId;
}
const back = (id: string, only?: string[], del = false) => startRollback(o(), id, who('dee'), 'It gave the wrong value', del, false, only);

test('one changed object goes back, the others stay; the page, the list and the report name it; the rest is rolled back later without touching it again', async () => {
  const id = await deployed('CHG-1', [...T, NEW[0]]);
  const list = (await rollbackObjects(o(), id, who('dee'))).objects;
  assert.deepEqual(list.map((x) => [x.key, x.does]), [['TRANSFORM::Four', 'changed'], ['TRANSFORM::One', 'changed'], ['TRANSFORM::Three', 'new'], ['TRANSFORM::Two', 'changed']]);
  await done(back(id, ['TRANSFORM::One']));
  assert.deepEqual(['One', 'Two', 'Four', 'Three'].map(value), ['old', 'new', 'new', 'new']);
  let d = await getDeployment(o(), id, who('dee'));
  assert.equal(d.status, 'Deployed and verified, 1 rolled back');
  assert.deepEqual(d.rolledBackParts!.parts.map((x) => [x.actor, x.reason, x.lines.map((l) => [l.what, l.keys])]), [['dee', 'It gave the wrong value', [['changed', ['TRANSFORM::One']]]]]);
  assert.deepEqual([...d.rolledBackParts!.stays].sort(), ['TRANSFORM::Four', 'TRANSFORM::Three', 'TRANSFORM::Two']);
  assert.equal(d.rollback, null); assert.ok(d.actions.canRollback && d.actions.canRollbackSome);
  const html = reportHtml(o(), id);
  assert.match(html, /Objects rolled back on their own[\s\S]*Transform One <code>TRANSFORM::One<\/code>[\s\S]*Still deployed \(3\)[\s\S]*TRANSFORM::Two/);
  // Not twice, and nothing that isn't there.
  await assert.rejects(back(id, ['TRANSFORM::One']), /no object TRANSFORM::One, or it was rolled back already/);
  await assert.rejects(back(id, []), /Choose at least one object/);
  await assert.rejects(back(id, ['TRANSFORM::Three']), /is new, so rolling it back deletes it/);
  // Somebody corrects it by hand: the rollback of the rest leaves that alone, and doesn't ask about it.
  (env.prd.objects['TRANSFORM::One'].object as any).attributes.value = 'corrected';
  const j = await done(back(id, undefined, true));
  assert.equal((j as any).result.laterChanges, undefined);
  assert.deepEqual(['One', 'Two', 'Four', 'Three'].map(value), ['corrected', 'old', 'old', undefined]);
  d = await getDeployment(o(), id, who('dee'));
  assert.equal(d.status, 'Rolled back');
  assert.ok(!(d.rollback as any).restored.includes('TRANSFORM::One'));
  assert.equal(d.rolledBackParts!.parts.length, 1);
});

test('a new object that one which stays uses is not deleted; both together are; when nothing is left, the deployment is rolled back', async () => {
  const id = await deployed('CHG-2', [T[0], ...NEW.slice(1)]);
  const list = (await rollbackObjects(o(), id, who('dee'))).objects;
  assert.deepEqual(list.find((x) => x.key === NEW[1])!.usedBy, [NEW[2]]);
  await assert.rejects(back(id, [NEW[1]], true), /ACCESS_PROFILE::Acme Access can't be deleted while ROLE::Acme Role of this deployment uses it\. Choose both, or keep both\./);
  assert.ok(env.prd.objects[NEW[1]]);
  await done(back(id, [NEW[1], NEW[2]], true));
  assert.ok(!env.prd.objects[NEW[1]] && !env.prd.objects[NEW[2]]); assert.equal(value('One'), 'new');
  await done(back(id, [T[0]]));
  const d = await getDeployment(o(), id, who('dee'));
  assert.equal(d.status, 'Rolled back'); assert.equal(value('One'), 'old');
  assert.deepEqual([[...(d.rollback as any).restored], [...(d.rollback as any).deleted].sort()], [[T[0]], [NEW[1], NEW[2]]]);
  assert.equal(d.rolledBackParts!.parts.length, 2); assert.deepEqual(d.rolledBackParts!.stays, []);
});

test('a newer deployment of one object holds that one only; only a deployer may; what is left counts for later deployments', async () => {
  const id = await deployed('CHG-3', T);
  (env.sbx.objects[T[0]].object as any).attributes.value = 'newer';
  const newer = await deployed('CHG-4', [T[0]]);
  const d = await getDeployment(o(), id, who('dee'));
  assert.equal(d.actions.canRollback, false); assert.equal(d.actions.canRollbackSome, true);
  assert.equal((await rollbackObjects(o(), id, who('dee'))).objects.find((x) => x.key === T[0])!.heldBy, newer);
  await assert.rejects(back(id, [T[0]]), /changed by CHG-4 after this was deployed\. Roll back CHG-4 first/);
  await assert.rejects(back(id), /^EngineError: Held|Held: CHG-4/);
  await assert.rejects(startRollback(o(), id, who('ann'), 'x', false, false, [T[1]]), /Only (members of|the people named)/);
  await done(back(id, [T[1]]));
  assert.deepEqual(['One', 'Two', 'Four'].map(value), ['newer', 'old', 'new']);
});

test('one that changed since the deployment is said first; one that failed the checks is taken back and the rest is checked again', async () => {
  const id = await deployed('CHG-5', T);
  (env.prd.objects[T[1]].object as any).attributes.value = 'by hand';
  const other = await done(back(id, [T[0]]));
  assert.equal((other as any).result.laterChanges, undefined, 'somebody\'s change of another object is no reason to ask');
  const asked = await done(back(id, [T[1]]));
  assert.deepEqual((asked as any).result.laterChanges.map((x: any) => x.key), [T[1]]);
  assert.equal(value('Two'), 'by hand');
  const run = new Run(join(o().runsDir, id)), v = run.load<any>('verify.json');
  run.save('verify.json', { ...v, passed: false, configCheck: { ...v.configCheck, mismatched: { [T[1]]: ['attributes.value'] } } });
  await done(startRollback(o(), id, who('dee'), 'wrong', false, true, [T[1]]));
  assert.equal(value('Two'), 'old');
  assert.equal((await getDeployment(o(), id, who('dee'))).status, 'Deployed and verified, 2 rolled back');
});

test('the message names what went back and what stays; when all of it is rolled back, every object is named too', async () => {
  process.env.ISCDM_EMAIL_TRANSPORT = 'json';
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, ...JSON.parse(readFileSync(o().policyPath, 'utf8')), notifications: { email: { to: ['iam-team@acme.test'] } } }));
  try {
    const id = await deployed('CHG-6', [...T, NEW[0]]);
    sentEmails.length = 0;
    await done(back(id, [T[0], NEW[0]], true));
    const mail = sentEmails.at(-1)!;
    assert.match(mail.subject, /^Some objects rolled back: CHG-6/);
    assert.match(mail.text, /The others stay deployed/);
    assert.match(mail.text, /Set back: +Transform: One/); assert.match(mail.text, /Deleted: +Transform: Three/);
    assert.match(mail.text, /Still deployed: +Transforms \(2\): (Two, Four|Four, Two)/); assert.match(mail.text, /It gave the wrong value/); assert.match(mail.text, /dee/);
    await done(back(id));
    const all = sentEmails.at(-1)!;
    assert.match(all.subject, /^Rolled back: CHG-6/); assert.match(all.text, /Set back: +Transforms \(2\): (Two, Four|Four, Two)/); assert.doesNotMatch(all.text, /One|Still deployed/);
  } finally { delete process.env.ISCDM_EMAIL_TRANSPORT; }
});

test('the command line: --only with names, a name with a comma in it, and what stays is listed', async () => {
  assert.deepEqual(namesGiven('ROLE::A, B,ROLE::C\nrole::d', ['ROLE::A, B', 'ROLE::C', 'ROLE::D']), ['ROLE::A, B', 'ROLE::C', 'ROLE::D']);
  writeFileSync('policy.json', readFileSync(o().policyPath)); writeFileSync('canaries.txt', ''); writeFileSync('select.txt', T.join('\n'));
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/C1', '--ticket', 'C1', '--title', 'C1', '--author', 'ann', '--canaries', 'canaries.txt');
  assert.equal(await cli('apply', '--run', 'runs/C1', '--actor', 'dee'), 0); assert.equal(await cli('verify', '--run', 'runs/C1', '--actor', 'dee'), 0);
  const roll = (...m: string[]) => cli('rollback', '--run', 'runs/C1', '--actor', 'dee', '--reason', 'test', ...m);
  assert.notEqual(await roll('--only', 'TRANSFORM::Nothing'), 0);
  assert.equal(value('Two'), 'new');
  assert.equal(await roll('--only', 'TRANSFORM::Two, transform::four'), 0);
  assert.deepEqual(['One', 'Two', 'Four'].map(value), ['new', 'old', 'old']);
  assert.equal(await cli('verify', '--run', 'runs/C1', '--actor', 'dee'), 0);
  assert.equal(await roll(), 0); assert.equal(value('One'), 'old');
  // The next run of a pipeline starts from the files of the deployment again, which know nothing of the rollback before.
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/C2', '--ticket', 'C2', '--title', 'C2', '--author', 'ann', '--canaries', 'canaries.txt');
  assert.equal(await cli('apply', '--run', 'runs/C2', '--actor', 'dee'), 0); assert.equal(await cli('verify', '--run', 'runs/C2', '--actor', 'dee'), 0);
  cpSync('runs/C2', 'kept', { recursive: true });
  const said: string[] = [], next = (...m: string[]) => { rmSync('runs/C2', { recursive: true }); cpSync('kept', 'runs/C2', { recursive: true }); said.length = 0; return main(['rollback', '--run', 'runs/C2', '--actor', 'dee', '--reason', 'test', ...m], (x) => said.push(String(x)), (x) => said.push(String(x))); };
  assert.equal(await next('--only', 'TRANSFORM::Two'), 0, said.join('|'));
  assert.equal(await next('--only', 'TRANSFORM::Four'), 0, said.join('|'));
  assert.ok(said.includes('Rolled back already, by an earlier run: TRANSFORM::Two') && said.includes('Still deployed: 1 object.') && !said.includes('  TRANSFORM::Two'), said.join('|'));
  assert.equal(await next(), 0, said.join('|'));
  assert.deepEqual(['One', 'Two', 'Four'].map(value), ['old', 'old', 'old']);
});

test('somebody who owned an object is gone: the owner stays, the rest of it and everything else goes back', async () => {
  for (const f of [env.sbx, env.prd]) { f.addIdentity('now-1', 'here.now', 'Employees', {}); f.addIdentity('gone-1', 'left.long.ago', 'Employees', {}); }
  const role = (id: string, description: string, owner: { id: string; name: string }, name = 'Acme Owned') => item('ROLE', name, { description, enabled: true, requestable: false, accessProfiles: [], entitlements: [], owner: { type: 'IDENTITY', ...owner } }, id);
  env.sbx.add(role('S-OWN', 'new', { id: 'now-1', name: 'here.now' })); env.prd.add(role('P-OWN', 'old', { id: 'gone-1', name: 'left.long.ago' }));
  env.sbx.add(role('S-BAD', 'new', { id: 'now-1', name: 'here.now' }, 'Acme Refused')); env.prd.add(role('P-BAD', 'old', { id: 'now-1', name: 'here.now' }, 'Acme Refused'));
  const id = await deployed('GONE-1', ['ROLE::Acme Owned', 'ROLE::Acme Refused', 'TRANSFORM::One', 'TRANSFORM::Three']);
  env.prd.refusedOwners.add('gone-1'); env.prd.failWrites.add('Acme Refused'); env.prd.failStatus = 400;
  await done(startRollback(o(), id, who('dee'), 'test', true, true));
  const d: any = await getDeployment(o(), id, who('dee')), has = (k: string) => env.prd.objects[k]?.object as any;
  assert.equal(d.status, 'Rolled back');
  assert.deepEqual([has('ROLE::Acme Owned').description, has('ROLE::Acme Owned').owner.name, value('One'), value('Three')], ['old', 'here.now', 'old', undefined]);
  const said = new Map(d.rollback.notPutBack.map((x: any) => [x.key, x.reason]));
  assert.match(String(said.get('ROLE::Acme Owned')), /the owner stays here\.now\. SailPoint doesn't accept the earlier owner, left\.long\.ago, any more/);
  assert.equal(plainError('ROLE::Acme: Update role Acme -> HTTP 400: {"message":"Please fix the following validation errors before updating","details":{"Error 1":"Provided identity is either invalid or not found."}}'), 'Update role Acme: SailPoint answered with an error (HTTP 400): Provided identity is either invalid or not found.');
  assert.match(String(said.get('ROLE::Acme Refused')), /^It stays as this deployment left it\. SailPoint refused the earlier version: /);
  assert.ok(!d.rollback.restored.includes('ROLE::Acme Owned') && d.rollback.restored.includes('TRANSFORM::One'), d.rollback.restored.join());
});

test('SailPoint refuses one of several objects of an import: the others go back, and that one is named', async () => {
  const id = await deployed('IMP-1', ['TRANSFORM::One', 'TRANSFORM::Two', 'TRANSFORM::Four']);
  env.prd.refusedOnImport.add('TRANSFORM::Two');
  await done(startRollback(o(), id, who('dee'), 'test', true, true));
  assert.deepEqual([value('One'), value('Two'), value('Four')], ['old', 'new', 'old']);
  const d: any = await getDeployment(o(), id, who('dee'));
  assert.deepEqual(d.rollback.notPutBack.map((x: any) => x.key), ['TRANSFORM::Two']);
  assert.deepEqual(d.rollback.restored, ['TRANSFORM::Four', 'TRANSFORM::One']);
});

test('a rollback that SailPoint interrupts says why on the page, and goes on with what is left', async () => {
  const id = await deployed('STOP-1', ['TRANSFORM::One', 'ROLE::Acme Role', 'ACCESS_PROFILE::Acme Access']);
  const run = new Run(join(o().runsDir, id));
  run.save('rolling-back.json', { at: new Date().toISOString() });
  run.audit('restored-objects', 'dee', { objects: [], error: 'ROLE::Acme Role: SailPoint is not available (HTTP 503).' });
  assert.match(String((await getDeployment(o(), id, who('dee')) as any).why), /^The rollback stopped: .*not available \(HTTP 503\)\. Roll back again once that is solved: it goes on with what is left\.$/);
});
