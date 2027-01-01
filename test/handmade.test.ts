/** Tenants changed only through deployments, copies in Git that show real changes only, and SailPoint's preview is never proof. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { acceptDriftNow, bringBack, decide, driftStatus, getDeployment, recordInGit, preparedExport, runDueDrift, startDeploy, startDriftCheck } from '../src/engine';
import { keepCopy, sameFile, saveExport, stageExport } from '../src/gitexport';
import { waitForJob } from '../src/jobs';
import { clearGroupCache } from '../src/roles';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (n: string) => ({ name: `test-${n}`, identityId: `id-test-${n}` });
const policy = (extra: object = {}): void => writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0, import_preview: false }, min_approvals: 1,
  roles: { admins: { users: ['boss@acme.example'] }, authors: { users: ['test-author'] }, approvers: { users: ['test-approver'] }, deployers: { users: ['test-deployer'] } }, drift: { only_deployments: ['target'], types: ['TRANSFORM', 'WORKFLOW'] }, ...extra }));
beforeEach(async () => { process.env.ISCDM_GIT_LOCAL = 'yes'; env = await setup(); clearGroupCache(); mkdirSync(join(env.dir, 'data'), { recursive: true }); policy(); });
afterEach(async () => { delete process.env.ISCDM_GIT_LOCAL; await env.stop(); });
const ok = async (job: { id: string }) => { const d = await waitForJob(o().dataDir, job.id); assert.equal(d.status, 'succeeded', d.error); return d; };

test('a tenant changed only through deployments: a change by hand is a violation, brought back by a plan, or accepted with a reason', async () => {
  const { prd } = env;
  prd.add(item('TRANSFORM', 'Acme Keep', { type: 'lower', attributes: { a: 1 } })); prd.add(item('TRANSFORM', 'Acme Gone', { type: 'upper', attributes: {} }));
  assert.equal((await runDueDrift(o())).length, 1, 'watched without a number of hours');
  assert.equal((await runDueDrift(o())).length, 0, 'not again at once');
  prd.objects['TRANSFORM::Acme Keep'].object!.attributes = { a: 2 }; delete prd.objects['TRANSFORM::Acme Gone']; prd.add(item('TRANSFORM', 'Acme Extra', { type: 'lower', attributes: {} }));
  process.env.SLACK_WEBHOOK_URL = 'http://127.0.0.1:9/none';
  try { assert.equal((await runDueDrift(o(), new Date(Date.now() + 7 * 3600_000))).length, 1); } finally { delete process.env.SLACK_WEBHOOK_URL; }
  const [s] = await driftStatus(o(), who('approver'));
  assert.deepEqual([s.onlyDeployments, s.count, s.everyHours], [true, 3, 6]);
  await assert.rejects(acceptDriftNow(o(), who('deployer')), /Say why/);
  await assert.rejects(bringBack(o(), who('deployer'), {}), /can/i);
  const job = await bringBack(o(), who('author'), { ticket: 'CHG-9' });
  assert.match(job.left.join(), /TRANSFORM::Acme Extra: it was added by hand\. An admin can switch on "Delete in the target"/);
  await ok(job);
  const d = await getDeployment(o(), job.deploymentId, who('author'));
  assert.deepEqual([d.plan.adds, Object.keys(d.plan.modifies), d.plan.blockers], [['TRANSFORM::Acme Gone'], ['TRANSFORM::Acme Keep'], []]);
  await decide(o(), job.deploymentId, who('approver'), 'approve');
  await ok(await startDeploy(o(), job.deploymentId, who('deployer'), {}));
  assert.deepEqual([(prd.objects['TRANSFORM::Acme Keep'].object as any).attributes, !!prd.objects['TRANSFORM::Acme Gone']], [{ a: 1 }, true]);
  await ok(await startDriftCheck(o(), who('approver')));
  const [t] = await driftStatus(o(), who('approver'));
  assert.deepEqual([t.latest!.added, t.latest!.removed, t.latest!.changed], [['TRANSFORM::Acme Extra'], [], {}], 'the deployment that brought them back is no change by hand');

  // With deletes switched on, what was added goes too.
  policy({ min_approvals: 0, extras: { features: { deletes: true } } });
  // Gone again since the check: nothing to delete, and no reason to stop.
  const extra = prd.objects['TRANSFORM::Acme Extra']; delete prd.objects['TRANSFORM::Acme Extra'];
  const early = await bringBack(o(), who('author'), { ticket: 'CHG-9B' });
  await ok(early);
  assert.deepEqual([(await getDeployment(o(), early.deploymentId, who('author'))).plan].map((p) => [p.adds, p.blockers]), [[[], []]]);
  prd.objects['TRANSFORM::Acme Extra'] = extra;
  const second = await bringBack(o(), who('author'), { ticket: 'CHG-10' });
  assert.deepEqual(second.left, []);
  await ok(second); await decide(o(), second.deploymentId, who('approver'), 'approve'); await ok(await startDeploy(o(), second.deploymentId, who('deployer'), {}));
  assert.ok(!prd.objects['TRANSFORM::Acme Extra']);
  prd.add(item('TRANSFORM', 'Acme Agreed', { type: 'lower', attributes: {} }));
  await ok(await startDriftCheck(o(), who('approver')));
  assert.equal((await acceptDriftNow(o(), who('deployer'), undefined, 'Agreed in CHG-12')).accepted!.reason, 'Agreed in CHG-12');
  await assert.rejects(bringBack(o(), who('author'), { ticket: 'CHG-11' }), /Nothing was changed by hand/);
});

test('a change by hand is recorded in Git: only its files, and the file of a deleted object is taken out', async () => {
  const { prd } = env, folder = mkdtempSync(join(tmpdir(), 'iscdm-hand-'));
  policy({ extras: { features: { git_export: true }, git: { folder } } });
  prd.add(item('TRANSFORM', 'Acme Keep', { type: 'lower', attributes: { a: 1 } })); prd.add(item('TRANSFORM', 'Acme Gone', { type: 'upper', attributes: {} }));
  mkdirSync(join(folder, 'transform')); writeFileSync(join(folder, 'transform', 'Acme Gone.json'), '{}');
  await ok(await startDriftCheck(o(), who('approver')));
  prd.objects['TRANSFORM::Acme Keep'].object!.attributes = { a: 2 }; delete prd.objects['TRANSFORM::Acme Gone'];
  await ok(await startDriftCheck(o(), who('approver')));
  const id = String(((await ok(await recordInGit(o(), who('author'), {}))) as any).result.id);
  const pv = await preparedExport(o(), who('author'), id);
  assert.deepEqual(pv.files.map((f) => [f.path, f.since]), [['transform/Acme Keep.json', 'new'], ['transform/Acme Gone.json', 'gone']]);
  await saveExport(pv, { push: false, branch: '', pullRequest: false, confirmRemote: '', message: 'x' });
  assert.deepEqual(readdirSync(join(folder, 'transform')), ['Acme Keep.json']);
});

const rule = (code: string) => item('CONNECTOR_RULE', 'Acme Build Map', { name: 'Acme Build Map', type: 'BuildMap', sourceCode: { version: '1.0', script: code } }, 'R1');
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
function repository(): { root: string; bare: string } {
  const root = mkdtempSync(join(tmpdir(), 'iscdm-copy-')), bare = join(root, 'remote.git'), work = join(root, 'w');
  mkdirSync(work); git(root, 'init', '--quiet', '--bare', '-b', 'main', bare); git(work, 'init', '--quiet', '-b', 'main');
  writeFileSync(join(work, 'README.md'), 'x\n'); git(work, 'add', '.'); git(work, '-c', 'user.name=t', '-c', 'user.email=t@acme.example', 'commit', '--quiet', '-m', 'start'); git(work, 'push', '--quiet', bare, 'main');
  return { root, bare };
}

test('an export shows real changes only: another order of fields and lists is none, and unchanged files are not written', async () => {
  const src = (list: string[], x: object = {}) => item('SOURCE', 'Acme HR', { features: list, connectorAttributes: { b: 1, a: 2, list }, ...x }, 'S1');
  const root = mkdtempSync(join(tmpdir(), 'iscdm-order-')), folder = join(root, 'repo');
  mkdirSync(folder);
  const save = async (...items: any[]) => { const pv = stageExport(items, [], join(root, 'st'), folder); await saveExport(pv, { push: false, branch: '', pullRequest: false, confirmRemote: '', message: 'x' }); return pv.files.map((f) => f.since); };
  assert.deepEqual(await save(src(['A', 'B']), rule('return 1;')), ['new', 'new', 'new']);
  const at = join(folder, 'source', 'Acme HR.json'), text = readFileSync(at, 'utf8');
  assert.deepEqual(await save(src(['B', 'A']), rule('return 1;')), ['same', 'same', 'same']);
  assert.equal(readFileSync(at, 'utf8'), text, 'the file stays letter by letter');
  assert.deepEqual(await save(src(['B', 'C']), rule('return 2;')), ['changed', 'changed', 'same']);
  assert.equal(readFileSync(join(folder, 'connector-rule', 'Acme Build Map.bsh'), 'utf8'), 'return 2;', 'the code of a rule is a file to read');
  assert.ok(!sameFile('{"type":"TRANSFORM","name":"A","object":{"attributes":{"values":["a","b"]}}}', '{"type":"TRANSFORM","name":"A","object":{"attributes":{"values":["b","a"]}}}'), 'inside a transform the order means something');
});

test('a copy of the whole tenant in Git: one branch, a commit only when something changed, files of deleted objects go', async () => {
  const { root, bare } = repository(), access = { url: bare, token: '' } as any;
  const copy = (...items: any[]) => keepCopy(stageExport(items, [], join(root, 'st'), ''), { access, workDir: join(root, 'wk'), subfolder: 'config', branch: 'configuration/acme', message: 'copy' });
  const t = (n: string, v = 1) => item('TRANSFORM', n, { type: 'lower', attributes: { v } }, `id-${n}`);
  assert.ok((await copy(t('A'), t('B'), rule('x'))).commit);
  assert.deepEqual(await copy(t('A'), t('B'), rule('x')), { commit: null, changed: 0 });
  assert.equal((await copy(t('A', 2), rule('x'))).changed, 2);
  assert.deepEqual(git(bare, 'ls-tree', '-r', '--name-only', 'configuration/acme').split('\n'), ['config/.gitattributes', 'config/connector-rule/Acme Build Map.bsh', 'config/connector-rule/Acme Build Map.json', 'config/transform/A.json']);
  assert.equal(git(bare, 'rev-list', '--count', 'configuration/acme'), '2');
  assert.equal(git(bare, 'ls-tree', '--name-only', 'main'), 'README.md', 'main is untouched');
  await assert.rejects(keepCopy(stageExport([t('A')], [], join(root, 'st'), ''), { access, workDir: join(root, 'wk'), subfolder: 'config', branch: 'main', message: 'x' }), /can't be kept on the branch main/);
});

test('a very large tenant is exported whole: 6,000 objects, one of 5 MB, a million lines in all', async () => {
  const root = mkdtempSync(join(tmpdir(), 'iscdm-large-')), folder = join(root, 'repo'); mkdirSync(folder);
  const items = Array.from({ length: 6000 }, (_, i) => item('TRANSFORM', `T ${i}`, { type: 'lookup', attributes: { table: Object.fromEntries(Array.from({ length: 165 }, (_x, k) => [`k${k}`, `v${i}-${k}`])) } }, `id${i}`));
  items.push(item('WORKFLOW', 'Huge', { name: 'Huge', definition: { steps: Object.fromEntries(Array.from({ length: 20_000 }, (_x, k) => [`step ${k}`, { actionId: 'sp:x', note: 'n'.repeat(200) }])) } }, 'big'));
  const pv = stageExport(items, [], join(root, 'st'), folder);
  await saveExport(pv, { push: false, branch: '', pullRequest: false, confirmRemote: '', message: 'x' });
  assert.equal(readdirSync(join(folder, 'transform')).length, 6000);
  const huge = readFileSync(join(folder, 'workflow', 'Huge.json'), 'utf8');
  assert.ok(huge.length > 5_000_000 && Object.keys(JSON.parse(huge).object.definition.steps).length === 20_000);
  const lines = readFileSync(join(folder, 'transform', 'T 5999.json'), 'utf8').split('\n').length;
  assert.ok(lines * 6000 > 1_000_000, String(lines));
});

test('a preview of SailPoint that finds nothing is no proof: own checks block all the same, and a tenant changed since the plan stops the deploy', async () => {
  const { sbx, prd } = env;
  process.env.ISCDM_POLICY = 'policy.json';
  try {
    const plan = async (t: string, key: string) => {
      writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, checks: { verify_wait_seconds: 0, import_preview: true } })); writeFileSync('select.txt', `${key}\n`);
      assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
      await cli('plan', '--bundle', 'bundle.json', '--run', `runs/${t}`, '--ticket', t, '--title', t, '--author', 'a', '--canaries', 'canaries.txt');
      return JSON.parse(readFileSync(`runs/${t}/plan.json`, 'utf8'));
    };
    sbx.add(item('ROLE', 'Acme R', { name: 'Acme R', accessProfiles: [{ type: 'ACCESS_PROFILE', id: 'x', name: 'Not There' }] }));
    const p = await plan('P1', 'ROLE::Acme R');
    assert.deepEqual(p.importCheck?.errors ?? [], [], 'SailPoint found nothing');
    assert.match(p.blockers.join(), /the access profile "Not There"/);
    sbx.add(item('TRANSFORM', 'Acme V', { type: 'upper', attributes: {} })); prd.add(item('TRANSFORM', 'Acme V', { type: 'upper', attributes: { x: 1 } }));
    const q = await plan('P2', 'TRANSFORM::Acme V');
    assert.deepEqual([q.importCheck.status, q.importCheck.errors, q.blockers], ['COMPLETE', [], []]);
    sbx.add(item('GOVERNANCE_GROUP', 'Acme G', { name: 'Acme G', description: 'x' }));
    const g = await plan('P3', 'GOVERNANCE_GROUP::Acme G\nTRANSFORM::Acme V');
    assert.match(JSON.stringify(g), /preview doesn't look at these kinds of objects: governance groups?\. The app checked them itself/);
    prd.objects['TRANSFORM::Acme V'].object!.attributes = { x: 2 };
    assert.notEqual(await cli('apply', '--run', 'runs/P2', '--actor', 'd'), 0);
    assert.ok(!existsSync('runs/P2/deploy.json') && (prd.objects['TRANSFORM::Acme V'].object as any).attributes.x === 2, 'nothing was written');
  } finally { delete process.env.ISCDM_POLICY; }
});
