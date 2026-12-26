/** Deploying from Git: files that hold everything a deploy needs, one commit read safely, secrets by variable name only. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { decide, getDeployment, getScan, gitPreview, gitSave, startDeploy, startNextStage, startPlan, startRollback, startScan } from '../src/engine';
import { fromFile, readFolder, tokenize, withoutVolatile } from '../src/gitfiles';
import { checkFolder, checkRef, checkUrl, gitEnv, readRepository } from '../src/gitsource';
import { deployFrom } from '../src/engine';
import { askApp } from '../src/oneway';
import { waitForJob } from '../src/jobs';
import { clearGroupCache } from '../src/roles';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
let bare: string;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const author = { name: 'test-author', identityId: 'a' };
const approver = { name: 'test-approver', identityId: 'b' };
const deployer = { name: 'test-deployer', identityId: 'c' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test-author', '-c', 'user.email=a@acme.example', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const features = { git_export: true, git_deploy: true, source_route: true, workflow_route: true, tenant_values: true, secret_replace: true };
const policy = (extra: object = {}) => writeFileSync(o().policyPath, JSON.stringify({
  verify_wait_seconds: 0, checks: { verify_wait_seconds: 0 },
  roles: { approvers: { users: ['test-approver'] }, deployers: { users: ['test-deployer'] }, authors: { users: ['test-author'] } },
  extras: { features, git: { push: true, branch: 'export/one', pull_request: false }, tenant_values: [{ name: 'HR_HOST', path: '$..host', values: { Sandbox: 'hr-sb.acme.example', acme: 'hr.acme.example' } }] }, ...extra,
}));
const ok = async (job: Promise<{ id: string }>) => { const d = await waitForJob(o().dataDir, (await job).id); assert.equal(d.status, 'succeeded', d.error); return d; };
const plan = async (ticket: string, keys: string[], more: object = {}) => {
  const job = await startPlan(o(), author, { ticket, title: ticket, keys, canaries: [], gitRef: 'main', ...more } as any);
  await ok(Promise.resolve(job));
  return job.deploymentId;
};

const FORM = '1a2b3c4d5e6f40008000000000000001';
const GROUP = '1a2b3c4d-5e6f-4000-8000-000000000002';

beforeEach(async () => {
  env = await setup();
  clearGroupCache();
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  bare = join(env.dir, 'repo.git');
  g(env.dir, 'init', '--quiet', '--bare', '-b', 'main', bare);
  const work = join(env.dir, 'start');
  mkdirSync(work);
  g(work, 'init', '--quiet', '-b', 'main');
  writeFileSync(join(work, 'README.md'), 'config\n');
  g(work, 'add', '.'); g(work, 'commit', '-m', 'start'); g(work, 'push', bare, 'main');
  process.env.ISCDM_GIT_LOCAL = 'yes';
  process.env.ISCDM_GIT_URL = bare;
  policy();
  const { sbx } = env;
  sbx.add(item('SOURCE', 'Acme Ledger', { owner: { type: 'IDENTITY', name: 'Acme User 1', id: 'SBX-U1' }, connectorAttributes: { host: 'hr-sb.acme.example', user: 'svc', password: 'sandbox-only-password', encrypted: 'password' } }));
  sbx.add(item('GOVERNANCE_GROUP', 'Acme Reviewers', { description: 'reviewers' }, GROUP));
  sbx.add(item('FORM_DEFINITION', 'Acme Form', { description: 'form', formElements: [{ id: 'field-1', elementType: 'TEXT', key: 'a' }] }, FORM));
  sbx.add(item('WORKFLOW', 'Acme Flow', { description: 'flow', enabled: false, trigger: { type: 'EVENT' }, definition: { start: 'Show', steps: { Show: { actionId: 'sp:interactive-form', attributes: { formDefinitionId: FORM } }, End: { type: 'success' } } } }));
});
afterEach(async () => {
  for (const k of ['ISCDM_GIT_URL', 'ISCDM_GIT_TOKEN', 'ISCDM_GIT_LOCAL', 'ISCDM_SECRET_ACME_LEDGER_PASSWORD']) delete process.env[k];
  await env.stop();
});

/** Exports everything, pushes it, and merges it to main as a reviewer would. */
async function exported(branch = 'export/one'): Promise<string> {
  const pv = await gitPreview(o(), author, {});
  assert.equal(pv.remote, bare);
  const r = await gitSave(o(), author, { id: pv.id, confirmRemote: bare, branch });
  assert.equal(r.pushed, true);
  g(bare, 'update-ref', 'refs/heads/main', r.commit!);
  return r.commit!;
}
const show = (path: string) => g(bare, 'show', `main:config/${path}`);

test('export to the repository, deploy from the commit with no sandbox at all, then roll back', async () => {
  const commit = await exported();
  assert.equal(g(bare, 'log', '-1', '--format=%an', 'main'), 'test-author');
  const file = show('source/Acme Ledger.json');
  assert.ok(!file.includes('sandbox-only-password'));
  assert.match(file, /\$\{secret:ACME_LEDGER_PASSWORD\}/);
  assert.match(file, /%%HR_HOST%%/);
  assert.match(show('form-definition/Acme Form.json'), /"id": "field-1"/, 'ids that are part of the configuration stay');
  assert.deepEqual(JSON.parse(show('workflow/Acme Flow.json')).references, [{ id: FORM, type: 'FORM_DEFINITION', name: 'Acme Form' }]);

  // The sandbox is gone: everything comes from the files.
  await env.sbx.stop();
  await ok(startScan(o(), author, { git: true }));
  const s = getScan(o(), true)!;
  assert.equal(s.git!.commit, commit);
  assert.equal(s.objects.find((x) => x.key === 'SOURCE::Acme Ledger')!.status, 'new');
  assert.equal(s.objects.find((x) => x.key === 'TRANSFORM::Email Lower')!.status, 'same');
  assert.equal(getScan(o()), null, 'the sandbox comparison is its own');
  const id = await plan('GIT1', ['SOURCE::Acme Ledger', 'SOURCE::HR', 'TRANSFORM::New Transform', 'GOVERNANCE_GROUP::Acme Reviewers', 'FORM_DEFINITION::Acme Form', 'WORKFLOW::Acme Flow']);
  let d = await getDeployment(o(), id, approver);
  assert.equal(d.plan.git!.commit, commit);
  assert.deepEqual(d.plan.blockers, []);
  assert.deepEqual(d.plan.coverage!.secrets.map((x) => [x.field, x.state, x.env]), [['connectorAttributes.password', 'supplied', 'ISCDM_SECRET_ACME_LEDGER_PASSWORD']]);
  assert.ok(d.plan.substitutions!.some((x) => x.value === 'HR_HOST' && x.to === 'hr.acme.example'));
  await decide(o(), id, approver, 'approve');

  // Without the variable nothing is written.
  await assert.rejects(startDeploy(o(), id, deployer), /Set ISCDM_SECRET_ACME_LEDGER_PASSWORD where the deploy runs/);
  assert.ok(!('SOURCE::Acme Ledger' in env.prd.objects));
  process.env.ISCDM_SECRET_ACME_LEDGER_PASSWORD = 'target-password';
  const dep = await ok(startDeploy(o(), id, deployer));
  assert.equal((dep.result as any).verified, true);
  const src = env.prd.objects['SOURCE::Acme Ledger'].object!;
  assert.equal(src.connectorAttributes.host, 'hr.acme.example');
  assert.equal(src.connectorAttributes.password, 'target-password');
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 500);
  assert.equal(env.prd.objects['WORKFLOW::Acme Flow'].object!.definition.steps.Show.attributes.formDefinitionId, env.prd.objects['FORM_DEFINITION::Acme Form'].self!.id);
  const kept = readdirSync(join(o().runsDir, id), { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => readFileSync(join(x.parentPath, x.name), 'utf8')).join('\n');
  assert.ok(!kept.includes('target-password'), 'the value is in no file of the deployment');
  await ok(startRollback(o(), id, deployer, 'test', true));
  d = await getDeployment(o(), id, deployer);
  assert.equal(d.status, 'Rolled back');
  assert.ok(!('SOURCE::Acme Ledger' in env.prd.objects) && !('WORKFLOW::Acme Flow' in env.prd.objects));
  await env.sbx.start();
});

test('an approval covers one commit: planning again after the branch moved needs a new one', async () => {
  await exported();
  const id = await plan('GIT2', ['TRANSFORM::New Transform']);
  const first = (await getDeployment(o(), id, author)).plan;
  await decide(o(), id, approver, 'approve');
  env.sbx.objects['TRANSFORM::Email Lower'].object!.type = 'upper';
  await exported('export/two');
  await plan('GIT2', ['TRANSFORM::New Transform'], { replace: id });
  const d = await getDeployment(o(), id, author);
  assert.notEqual(d.plan.git!.commit, first.git!.commit);
  assert.notEqual(d.plan.bundleHash, first.bundleHash);
  assert.equal(d.approval.have, 0);
  await assert.rejects(startNextStage(o(), id, author), /last stage/);
});

test('a secret already in the target is replaced only when the author asks, and the plan says so', async () => {
  process.env.ISCDM_SECRET_ACME_LEDGER_PASSWORD = 'new-password';
  env.prd.add(item('SOURCE', 'Acme Ledger', { owner: { type: 'IDENTITY', name: 'Acme User 1', id: 'u1' }, connectorAttributes: { host: 'hr.acme.example', user: 'svc', password: 'old-password', encrypted: 'password' } }));
  await exported();
  const same = await plan('GIT3', ['SOURCE::Acme Ledger']);
  assert.equal(Object.keys((await getDeployment(o(), same, author)).plan.modifies).length, 0, 'nothing to change');
  const id = await plan('GIT4', ['SOURCE::Acme Ledger'], { replaceSecrets: true });
  const d = await getDeployment(o(), id, author);
  assert.deepEqual(d.plan.coverage!.secrets.map((x) => x.state), ['replaced']);
  assert.equal(d.plan.risk!.level, 'high');
  assert.match(d.plan.risk!.reasons.join(' '), /a rollback can't put it back/);
  await decide(o(), id, approver, 'approve');
  await ok(startDeploy(o(), id, deployer));
  assert.equal(env.prd.objects['SOURCE::Acme Ledger'].object!.connectorAttributes.password, 'new-password');
  policy({ extras: { features: { ...features, secret_replace: false, git_deploy: false } } });
  await assert.rejects(plan('GIT5', ['SOURCE::HR'], { replaceSecrets: true, gitRef: undefined }), /Replace secrets already set in the target is switched off/);
  await assert.rejects(plan('GIT5', ['SOURCE::HR']), /Deploy from Git is switched off/);
});

test('a placeholder without a value for the target blocks the plan', async () => {
  await exported();
  policy({ extras: { features, tenant_values: [{ name: 'HR_HOST', path: '$..host', values: { Sandbox: 'hr-sb.acme.example' } }] } });
  const id = await plan('GIT6', ['SOURCE::Acme Ledger']);
  assert.match((await getDeployment(o(), id, author)).plan.blockers.join(' '), /holds the placeholder HR_HOST, which has no value for acme/);
});

test('the command line makes files and a bundle from what a pull request changed', async () => {
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features } }));
  process.env.ISCDM_POLICY = 'policy.json';
  try {
    assert.equal(await cli('files', '--out', 'config'), 0);
    writeFileSync('changed.txt', 'README.md\nconfig/transform/New Transform.json\nconfig/transform/Gone.json\n');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
    assert.deepEqual(JSON.parse(readFileSync('b.json', 'utf8')).objects.map((x: any) => x.self.name), ['New Transform']);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/P1', '--ticket', 'P1', '--author', 'test-author'), 0);
    assert.equal(await cli('approve', '--run', 'runs/P1', '--approver', 'test-approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/P1', '--actor', 'test-deployer'), 0);
    assert.ok('TRANSFORM::New Transform' in env.prd.objects);
    writeFileSync('changed.txt', 'README.md\n');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 1);
  } finally { delete process.env.ISCDM_POLICY; }
});

test('files are checked: secret tokens only where a secret belongs, and no object twice', () => {
  const file = (object: object, type = 'SOURCE') => JSON.stringify({ type, name: 'A', object });
  assert.throws(() => fromFile(file({ description: '${secret:HR}' }), 'a.json'), /not a secret field/);
  assert.throws(() => fromFile(file({ connectorAttributes: { password: 'x${secret:HR}' } }), 'a.json'), /must be the whole value/);
  assert.throws(() => fromFile(file({ definition: { password: '${secret:HR}' } }, 'WORKFLOW'), 'a.json'), /for a workflow, enter it in SailPoint/);
  assert.throws(() => fromFile('{}', 'a.json'), /needs "type", "name" and "object"/);
  assert.throws(() => fromFile('nope', 'a.json'), /isn't valid JSON/);
  const it = fromFile(file({ connectorAttributes: { password: '${secret:HR}', host: 'h' } }), 'a.json');
  assert.deepEqual(it.secretVars, { 'connectorAttributes.password': 'HR' });
  assert.equal(it.object!.connectorAttributes.password, undefined);
  assert.equal(it.api!.connectorAttributes.password, '********');
  assert.deepEqual(tokenize({ a: 1 }, 'ROLE', 'x', new Set()), { a: 1 });
  assert.deepEqual(withoutVolatile({ id: '1', owner: { type: 'IDENTITY', id: '2', name: 'n' }, steps: [{ id: 'keep', status: 'on' }] }), { owner: { type: 'IDENTITY', name: 'n' }, steps: [{ id: 'keep', status: 'on' }] });
  mkdirSync('twice/a', { recursive: true });
  writeFileSync('twice/a/1.json', file({})); writeFileSync('twice/a/2.json', file({}));
  assert.throws(() => readFolder('twice'), /hold the same object/);
  mkdirSync('link/a', { recursive: true });
  symlinkSync('/etc/hostname', 'link/a/x.json');
  assert.throws(() => readFolder('link'), /isn't an ordinary file/);
});

test('addresses, branches and folders are checked, and the token stays out of commands and messages', async () => {
  delete process.env.ISCDM_GIT_LOCAL;
  for (const u of ['http://git.acme.example/x', 'file:///etc', '/srv/repo', 'ssh://git@acme.example/x', 'ext::sh -c id', 'https://me:tok@git.acme.example/x']) assert.throws(() => checkUrl(u), /./, u);
  assert.equal(checkUrl('https://git.acme.example/acme/config/'), 'https://git.acme.example/acme/config');
  for (const r of ['--upload-pack=x', '-x', 'a..b', 'a b', '', 'a@{1}', 'x.lock']) assert.throws(() => checkRef(r), /./, r);
  assert.equal(checkRef('release/2026.1'), 'release/2026.1');
  for (const f of ['../x', 'a/../b', '.git', 'a/.git/b']) assert.throws(() => checkFolder(f), /./, f);
  process.env.ISCDM_SECRETS_KEY = 'not-for-git';
  const e = gitEnv({ url: 'https://git.acme.example/x', token: 'tok-123' });
  assert.ok(!JSON.stringify(e).includes('not-for-git') && !JSON.stringify(e).includes('tok-123'), 'only an encoded header, nothing else of the app');
  delete process.env.ISCDM_SECRETS_KEY;
  process.env.ISCDM_GIT_LOCAL = 'yes';
  await assert.rejects(readRepository({ url: bare }, 'no-such-branch', 'config', 'w'), /no such branch, tag or commit/);
  await assert.rejects(readRepository({ url: bare }, 'main', 'config', 'w'), /isn't in the repository at main/);
  assert.deepEqual(readdirSync('w'), [], 'nothing is left behind');
});

test('deployments can be limited to one place, also for a plan made before', async () => {
  await exported();
  const id = await plan('GIT7', ['TRANSFORM::New Transform']);
  await decide(o(), id, approver, 'approve');
  const only = (deploy_from: string) => policy({ extras: { features, git: { push: true, branch: 'export/x', pull_request: false, deploy_from } } });
  only('sandbox');
  await assert.rejects(plan('GIT8', ['SOURCE::HR']), /come from the sandbox only/);
  await assert.rejects(startDeploy(o(), id, deployer), /come from the sandbox only/);
  only('pipeline');
  await assert.rejects(plan('GIT8', ['SOURCE::HR']), /by the Git pipeline only/);
  await assert.rejects(startDeploy(o(), id, deployer), /by the Git pipeline only/);
  only('git');
  await assert.rejects(plan('GIT8', ['SOURCE::HR'], { gitRef: '' }), /come from Git only/);
  await ok(startDeploy(o(), id, deployer));
  only('pipeline');
  await ok(startRollback(o(), id, deployer, 'still possible', true));
});

test('the import preview is told of a source that goes in first, and the command line can name owners', async () => {
  env.sbx.add(item('IDENTITY_PROFILE', 'Acme Ledger People', { owner: { type: 'IDENTITY', name: 'Gone Person', id: 'SBX-GONE' }, authoritativeSource: { type: 'SOURCE', name: 'Acme Ledger' }, identityAttributeConfig: { enabled: true, attributeTransforms: [] } }));
  const seen: string[][] = [];
  env.prd.onImport = (doc: any, preview: boolean) => { if (preview) seen.push(doc.objects.map((x: any) => x.self.name)); };
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { ...features, owner_choice: true } } }));
  process.env.ISCDM_POLICY = 'policy.json';
  try {
    assert.equal(await cli('files', '--out', 'config'), 0);
    writeFileSync('s.txt', 'SOURCE::Acme Ledger\nIDENTITY_PROFILE::Acme Ledger People\n');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--select', 's.txt', '--out', 'b.json'), 0);
    const args = ['plan', '--bundle', 'b.json', '--ticket', 'P1', '--author', 'test-author', '--owners', 'owners.json'];
    await cli(...args, '--run', 'runs/P1');
    assert.deepEqual(seen.at(-1)!.sort(), ['Acme Ledger', 'Acme Ledger People']);
    writeFileSync('owners.json', JSON.stringify({ 'Gone Person': 'nobody.here' }));
    assert.equal(await cli(...args, '--run', 'runs/P2'), 1);
    const someone = Object.values(env.prd.identities)[0] as any;
    writeFileSync('owners.json', JSON.stringify({ 'Gone Person': someone.name }));
    await cli(...args, '--run', 'runs/P3');
    const p = JSON.parse(readFileSync('runs/P3/plan.json', 'utf8'));
    assert.ok(p.substitutions.some((x: any) => x.from === 'Gone Person' && x.to === someone.name), JSON.stringify(p.substitutions));
  } finally { delete process.env.ISCDM_POLICY; }
});

test('a pipeline: plan, deploy and rollback on different machines, with the same key', async () => {
  const saved = { cwd: process.cwd(), key: process.env.ISCDM_SECRETS_KEY };
  const machine = (name: string, from?: string) => {
    const dir = join(env.dir, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'policy.json'), JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features } }));
    if (from) cpSync(join(env.dir, from, 'runs'), join(dir, 'runs'), { recursive: true });
    process.chdir(dir);
  };
  process.env.ISCDM_POLICY = 'policy.json';
  process.env.ISCDM_SECRET_ACME_LEDGER_PASSWORD = 'pw';
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };
  try {
    delete process.env.ISCDM_SECRETS_KEY;
    machine('plan-1');
    assert.equal(await cli('files', '--out', 'config'), 0);
    writeFileSync('s.txt', 'SOURCE::Acme Ledger\nGOVERNANCE_GROUP::Acme Reviewers\n');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--select', 's.txt', '--out', 'b.json'), 0);
    const plan1 = (run: string) => cli('plan', '--bundle', 'b.json', '--run', `runs/${run}`, '--ticket', run, '--author', 'test-author');
    assert.equal(await plan1('PR-1'), 0);
    machine('deploy-1', 'plan-1');
    assert.equal(await cli('approve', '--run', 'runs/PR-1', '--approver', 'test-approver'), 0);
    await cli('apply', '--run', 'runs/PR-1', '--actor', 'test-deployer').catch((e) => errors.push(e.message));
    assert.match(errors.join(' '), /every job needs that variable with the same value/);
    assert.ok(!('SOURCE::Acme Ledger' in env.prd.objects), 'nothing is written');

    process.env.ISCDM_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
    process.chdir(join(env.dir, 'plan-1'));
    assert.equal(await plan1('PR-2'), 0);
    machine('deploy-2', 'plan-1');
    assert.equal(await cli('approve', '--run', 'runs/PR-2', '--approver', 'test-approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/PR-2', '--actor', 'test-deployer'), 0);
    assert.equal(await cli('verify', '--run', 'runs/PR-2', '--actor', 'test-deployer'), 0);
    assert.equal(await cli('report', '--run', 'runs/PR-2'), 0);
    assert.ok('SOURCE::Acme Ledger' in env.prd.objects);
    machine('rollback', 'deploy-2');
    assert.equal(await cli('rollback', '--run', 'runs/PR-2', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
    assert.ok(!('SOURCE::Acme Ledger' in env.prd.objects) && !('GOVERNANCE_GROUP::Acme Reviewers' in env.prd.objects));
  } finally {
    console.error = real;
    process.chdir(saved.cwd);
    delete process.env.ISCDM_POLICY;
    if (saved.key === undefined) delete process.env.ISCDM_SECRETS_KEY; else process.env.ISCDM_SECRETS_KEY = saved.key;
  }
});

test('the pipeline follows the setting in the app, for a new plan and for one approved earlier', async () => {
  let answer: () => { status: number; body: unknown } = () => ({ status: 200, body: { deployFrom: deployFrom(o()) } });
  const app = createServer((_req, res) => { const a = answer(); res.writeHead(a.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.body)); });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  const only = (deploy_from: string) => policy({ extras: { features, git: { push: true, branch: 'export/x', pull_request: false, deploy_from } } });
  writeFileSync('pipeline.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features } }));
  process.env.ISCDM_POLICY = 'pipeline.json';
  process.env.ISCDM_APP_URL = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  try {
    assert.equal(await cli('files', '--out', 'config'), 0);
    writeFileSync('s.txt', 'TRANSFORM::New Transform\n');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--select', 's.txt', '--out', 'b.json'), 0);
    const make = (run: string) => cli('plan', '--bundle', 'b.json', '--run', `runs/${run}`, '--ticket', run, '--author', 'test-author');
    only('pipeline');
    assert.equal(await make('A1'), 0);
    assert.equal(await cli('approve', '--run', 'runs/A1', '--approver', 'test-approver'), 0);
    for (const way of ['sandbox', 'git']) {
      only(way);
      await assert.rejects(askApp(), /made in the app only/);
      assert.equal(await make('A2'), 1);
      assert.equal(await cli('apply', '--run', 'runs/A1', '--actor', 'test-deployer'), 1);
    }
    writeFileSync(o().policyPath, '{ not json');
    await assert.rejects(askApp(), /didn't say where deployments may come from/);
    answer = () => ({ status: 503, body: {} });
    await assert.rejects(askApp(), /couldn't be asked/);
    await assert.rejects(askApp('http://app.acme.example'), /must start with https/);
    assert.ok(!('TRANSFORM::New Transform' in env.prd.objects), 'nothing was written');
    answer = () => ({ status: 200, body: { deployFrom: 'either' } });
    assert.equal(await cli('apply', '--run', 'runs/A1', '--actor', 'test-deployer'), 0);
    answer = () => ({ status: 200, body: { deployFrom: 'sandbox' } });
    assert.equal(await cli('rollback', '--run', 'runs/A1', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  } finally {
    delete process.env.ISCDM_APP_URL; delete process.env.ISCDM_POLICY;
    await new Promise((r) => app.close(r));
  }
});
