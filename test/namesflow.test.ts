// Objects with another name, through the whole app: two stages with names of their own, drift, earlier versions, deletes, Git and back.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { bringBack, decide, driftStatus, forgetNamePair, getDeployment, getScan, namePairs, objectVersions, preparedExport, previewName, recordInGit, startDeploy, startDriftCheck, startGitPreview, startNextStage, startPlan, startRollback, startScan, startTenantCompare } from '../src/engine';
import * as E from '../src/engine';
import { clearGroupCache } from '../src/roles';
import { waitForJob } from '../src/jobs';
import { pairsFor } from '../src/names';
import { FakeTenant, item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env, live: FakeTenant;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (n: string) => ({ name: n, identityId: `id-${n}` }), one = (n: string) => ({ groups: [], users: [n] });
const owner = { type: 'IDENTITY', id: 'a'.repeat(32), name: 'Acme User 1' };
const policy = (extras: object = {}, features: object = {}) => writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0, import_preview: false }, roles: { admins: one('admin'), authors: one('author'), approvers: one('approver'), deployers: one('deployer') },
  stages: [{ name: 'test', target_prefix: 'ISC_DST' }, { name: 'live', target_prefix: 'ISC_LIVE' }],
  extras: { features: { object_names: true, deletes: true, retire: true, git_export: true, ...features }, object_names: [{ type: '', from: '*-Dev', names: { test: '*-Test', live: '*-Live' } }], ...extras } }));
beforeEach(async () => {
  env = await setup(); clearGroupCache(); mkdirSync(join(env.dir, 'data'), { recursive: true }); policy();
  live = new FakeTenant('acme-live'); await live.start();
  live.addIdentity('v1', 'Acme User 1', 'Employees', { name: 'Acme User 1' });
  Object.assign(process.env, { ISC_LIVE_TENANT: live.name, ISC_LIVE_BASE_URL: live.baseUrl, ISC_LIVE_CLIENT_ID: 'x', ISC_LIVE_CLIENT_SECRET: 'y' });
  env.sbx.add(item('TRANSFORM', 'Low-Dev', { name: 'Low-Dev', type: 'lower', attributes: { a: 1 } }));
  env.sbx.add(item('TRANSFORM', 'Mail-Dev', { name: 'Mail-Dev', type: 'concat', attributes: { values: [{ type: 'reference', attributes: { id: 'Low-Dev' } }] } }));
  env.sbx.add(item('ROLE', 'Guest-Dev', { name: 'Guest-Dev', description: 'One', enabled: true, owner, accessProfiles: [], entitlements: [] }));
});
afterEach(async () => { await live.stop(); await env.stop(); });
const KEYS = ['TRANSFORM::Low-Dev', 'TRANSFORM::Mail-Dev', 'ROLE::Guest-Dev'];
const ok = async (job: any) => { const d = await waitForJob(o().dataDir, job.id); assert.equal(d.status, 'succeeded', d.error); return d; };
const deploy = async (id: string) => { const d = await getDeployment(o(), id, who('author')); assert.deepEqual(d.plan.blockers ?? [], []); await decide(o(), id, who('approver'), 'approve'); await ok(await startDeploy(o(), id, who('deployer'))); await ok(await E.startVerify(o(), id, who('deployer'))).catch(() => undefined); return d; };
const plan = async (ticket: string, keys: string[], more: object = {}) => { const j = await startPlan(o(), who('author'), { ticket, title: ticket, keys, canaries: [], ...more } as any); await ok(j); return j.deploymentId; };
const has = (t: FakeTenant) => Object.keys(t.objects).filter((k) => /-(Dev|Test|Live)$/.test(k)).sort();

test('two stages, each with its own names, from one plan; rolled back in both', async () => {
  const a = await plan('T1', KEYS);
  await deploy(a);
  assert.deepEqual(has(env.prd), ['ROLE::Guest-Test', 'TRANSFORM::Low-Test', 'TRANSFORM::Mail-Test']);
  const n = await startNextStage(o(), a, who('author'), {}); await ok(n);
  const b = String((n as any).deploymentId);
  assert.deepEqual((await getDeployment(o(), b, who('author'))).plan.renamed!.map((x) => [x.key, x.to]).sort(), [['ROLE::Guest-Dev', 'ROLE::Guest-Live'], ['TRANSFORM::Low-Dev', 'TRANSFORM::Low-Live'], ['TRANSFORM::Mail-Dev', 'TRANSFORM::Mail-Live']]);
  await deploy(b);
  assert.deepEqual(has(live), ['ROLE::Guest-Live', 'TRANSFORM::Low-Live', 'TRANSFORM::Mail-Live']);
  assert.equal((live.objects['TRANSFORM::Mail-Live'].object as any).attributes.values[0].attributes.id, 'Low-Live');
  for (const [id, t] of [[b, live], [a, env.prd]] as const) { await ok(await startRollback(o(), id, who('deployer'), 'x', true)); assert.deepEqual(has(t), []); }
  assert.deepEqual([pairsFor(o().dataDir, 'acme'), pairsFor(o().dataDir, 'acme-live')], [[], []], 'what was rolled back is not known any more');
});

test('drift, an earlier version, back to how it was, and nothing renamed is said to be missing or extra', async () => {
  await deploy(await plan('D1', KEYS));
  await ok(await startScan(o(), who('author')));
  assert.deepEqual([getScan(o())!.objects.filter((x) => KEYS.includes(x.key)).map((x) => x.status), getScan(o())!.targetOnly!.filter((x) => /-Test$/.test(x.key))], [['same', 'same', 'same'], []]);
  await ok(await startDriftCheck(o(), who('approver'), 'test'));
  (env.prd.objects['ROLE::Guest-Test'].object as any).description = 'By hand';
  await ok(await startDriftCheck(o(), who('approver'), 'test'));
  const d = (await driftStatus(o(), who('author'))).find((x: any) => x.stage === 'test')!.latest!;
  assert.deepEqual([Object.keys(d.changed), d.added, d.removed], [['ROLE::Guest-Test'], [], []]);
  const back = await bringBack(o(), who('author'), { stage: 'test', ticket: 'D2' }); await ok(back);
  const p = (await getDeployment(o(), back.deploymentId, who('author'))).plan;
  assert.deepEqual([p.adds, Object.keys(p.modifies), p.renamed], [[], ['ROLE::Guest-Test'], undefined]);
  await deploy(back.deploymentId);
  assert.equal((env.prd.objects['ROLE::Guest-Test'].object as any).description, 'One');
  (env.sbx.objects['ROLE::Guest-Dev'].object as any).description = 'Two';
  await deploy(await plan('D3', ['ROLE::Guest-Dev']));
  assert.ok((await objectVersions(o(), who('author'), 'ROLE::Guest-Test', 'test')).versions.length >= 2);
  const older = await plan('D4', ['ROLE::Guest-Test'], { stage: 'test', restore: { run: (await objectVersions(o(), who('author'), 'ROLE::Guest-Test', 'test')).versions[1].run, side: 'after' } });
  const q = (await getDeployment(o(), older, who('author'))).plan;
  assert.deepEqual([q.adds, Object.keys(q.modifies)], [[], ['ROLE::Guest-Test']]);
});

test('planned deletes name the object of the target; the known one is forgotten, and can be made again', async () => {
  await deploy(await plan('X1', KEYS));
  await deploy(await plan('X2', [], { deletes: ['TRANSFORM::Mail-Test'], stage: 'test' }));
  assert.ok(!env.prd.objects['TRANSFORM::Mail-Test']);
  const p = (await getDeployment(o(), await plan('X3', ['TRANSFORM::Mail-Dev']), who('author'))).plan;
  assert.deepEqual(p.adds, ['TRANSFORM::Mail-Test']);
});

test('the preview of a name, known objects that are gone, and unlinking', async () => {
  env.prd.add(item('TRANSFORM', 'Low-Test', { name: 'Low-Test', type: 'lower', attributes: {} }));
  await ok(await startScan(o(), who('author')));
  const r = await previewName(o(), who('author'), { type: 'TRANSFORM', from: '*-Dev', names: { test: '*-Test' } });
  assert.deepEqual([r.count, r.there, r.examples[0].to, r.examples[0].there], [2, 1, 'Low-Test', true]);
  assert.match((await previewName(o(), who('author'), { from: '*-Dev', names: { test: 'Test' } })).problems.join(), /needs a \* too/);
  delete env.prd.objects['TRANSFORM::Low-Test'];
  await deploy(await plan('P1', KEYS));
  delete env.prd.objects['TRANSFORM::Mail-Test'];
  await ok(await startScan(o(), who('author')));
  const mine = (await namePairs(o(), who('author')))[0];
  assert.deepEqual([mine.count, mine.gone, mine.list[0].to, mine.list[0].gone], [3, 1, 'Mail-Test', true]);
  await assert.rejects(forgetNamePair(o(), who('author'), { tenant: mine.tenant, toId: mine.list[0].toId }), /admin/i);
  assert.equal((await forgetNamePair(o(), who('admin'), { tenant: mine.tenant, toId: mine.list[0].toId }))[0].count, 2);
});

test('Git keeps the names of the sandbox: what production changed by hand goes into the file it has already', async () => {
  const folder = join(env.dir, 'repo'); mkdirSync(folder); policy({ git: { folder } });
  await deploy(await plan('G1', KEYS));
  await ok(await startDriftCheck(o(), who('approver'), 'test'));
  (env.prd.objects['TRANSFORM::Mail-Test'].object as any).attributes.note = 'By hand';
  delete env.prd.objects['ROLE::Guest-Test'];
  mkdirSync(join(folder, 'role')); writeFileSync(join(folder, 'role', 'Guest-Dev.json'), '{}');
  await ok(await startDriftCheck(o(), who('approver'), 'test'));
  const pv = await preparedExport(o(), who('author'), String(((await ok(await recordInGit(o(), who('author'), { stage: 'test' }))) as any).result.id));
  assert.deepEqual(pv.files.map((f) => [f.path, f.since]), [['transform/Mail-Dev.json', 'new'], ['role/Guest-Dev.json', 'gone']]);
  const text = readFileSync(join(pv.staged, 'transform', 'Mail-Dev.json'), 'utf8');
  assert.match(text, /Low-Dev/); assert.doesNotMatch(text, /-Test/);
});

test('an answer about names is a technical point: the developer checks it, and the approver gets the short version', async () => {
  env.prd.add(item('TRANSFORM', 'Low-Test', { name: 'Low-Test', type: 'lower', attributes: {} }));
  const a = await plan('Q1', ['TRANSFORM::Low-Dev']);
  const q = (await getDeployment(o(), a, who('author'))).plan.nameQuestions!;
  await ok(await startPlan(o(), who('author'), { ticket: 'Q1', title: 'Q1', keys: ['TRANSFORM::Low-Dev'], canaries: [], replace: a, nameAnswers: { [q[0].id]: 'yes' } } as any));
  const [card] = await E.approvalQueue(o(), who('approver'));
  assert.equal(card.openFirst, null);
  assert.ok(card.points.some((x) => /already exists in/.test(x.text)) && card.inBrief.lines.length <= 4, JSON.stringify([card.points, card.inBrief]));
});
void existsSync; void readdirSync; void startGitPreview; void startTenantCompare;
