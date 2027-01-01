/** Deploying from Git: files that hold everything a deploy needs, one commit read safely, secrets by variable name only. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, rmSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { decide, getDeployment, getScan, gitPreview, gitSave, startDeploy, startNextStage, startPlan, startRollback, startScan } from '../src/engine';
import { applyTenantValues, toPlaceholders } from '../src/tenantvalues';
import { validateExtras } from '../src/extras';
import { planWorkflow, withTargetSecrets } from '../src/workflowroute';
import { fillPlaceholders, fromFile, readFolder, sameIds, tokenize, withoutVolatile } from '../src/gitfiles';
import { checkFolder, checkRef, checkUrl, gitEnv, readRepository } from '../src/gitsource';
import { IscClient } from '../src/client';
import { getSettings, saveSettings } from '../src/engine';
import { pipelineMayDeploy } from '../src/oneway';
import { planChecks } from '../src/planchecks';
import { APP_ONLY_NAME, exportConfig } from '../src/spconfig';
import { waitForJob } from '../src/jobs';
import { clearGroupCache } from '../src/roles';
import { FakeTenant, item } from '../src/testing/fakeTenant';
import { main } from '../src/cli';
import { zip } from '../src/zip';
import { Env, cli, setup } from './helpers';

/** A finished connector as small as it can be, with this in it. */
const packed = (code: string): Buffer => zip([{ name: 'index.js', data: Buffer.from(code) }, { name: 'connector-spec.json', data: Buffer.from('{}') }], new Date(2020, 0, 1));

let env: Env;
let bare: string;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const author = { name: 'test-author', identityId: 'a' };
const approver = { name: 'test-approver', identityId: 'b' };
const deployer = { name: 'test-deployer', identityId: 'c' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test-author', '-c', 'user.email=a@acme.example', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const features = { git_export: true, git_deploy: true, source_route: true, workflow_route: true, tenant_values: true, secret_replace: true };
const policy = (extra: object = {}) => writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },
  verify_wait_seconds: 0, checks: { verify_wait_seconds: 0, config_check_after_deploy: false },
  roles: { approvers: { users: ['test-approver'] }, deployers: { users: ['test-deployer'] }, authors: { users: ['test-author'] } },
  extras: { features, git: { push: true, branch: 'export/one', pull_request: false }, tenant_values: [{ name: 'HR_HOST', path: '$..host', values: { Sandbox: 'hr-sb.acme.example', acme: 'hr.acme.example' } }] }, ...extra,
}));
const ok = async (job: Promise<{ id: string }>) => { const d = await waitForJob(o().dataDir, (await job).id); assert.equal(d.status, 'succeeded', d.error); return d; };
const plan = async (ticket: string, keys: string[], more: object = {}) => {
  const job = await startPlan(o(), author, { ticket, title: ticket, keys, canaries: [], gitRef: 'main', ...more } as any);
  await ok(Promise.resolve(job));
  return job.deploymentId;
};

const FORM = '1a2b3c4d-5e6f-4000-8000-000000000001';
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
  // The repository was rewritten and the commit is gone: a rollback needs nothing but the app's own copy.
  rmSync(bare, { recursive: true, force: true });
  await ok(startRollback(o(), id, deployer, 'test', true));
  d = await getDeployment(o(), id, deployer);
  assert.equal(d.status, 'Rolled back');
  assert.ok(!('SOURCE::Acme Ledger' in env.prd.objects) && !('WORKFLOW::Acme Flow' in env.prd.objects));
  await env.sbx.start();
});

test('an object removed from Git and still in the target is said in every plan until it is deleted, and nothing is deleted by itself', async () => {
  policy({ min_approvals: 0 });
  const work = join(env.dir, 'w8');
  g(env.dir, 'clone', '--quiet', bare, work);
  mkdirSync(join(work, 'config', 'transform'), { recursive: true });
  const put = (name: string, value: string) => writeFileSync(join(work, 'config', 'transform', `${name}.json`), JSON.stringify({ type: 'TRANSFORM', name, object: { name, type: 'static', attributes: { value } } }));
  const push = (m: string) => { g(work, 'add', '-A'); g(work, 'commit', '-m', m); g(work, 'push', 'origin', 'HEAD:main'); };
  put('Acme One', '1'); put('Acme Two', '1'); push('two');
  const said = async (ticket: string, value: string): Promise<string> => {
    const id = await plan(ticket, ['TRANSFORM::Acme One']);
    const text = JSON.stringify((await getDeployment(o(), id, author)).plan.cautions ?? []);
    await ok(startDeploy(o(), id, deployer));
    return `${value}${text}`;
  };
  const first = await plan('GIT8', ['TRANSFORM::Acme One', 'TRANSFORM::Acme Two']);
  await ok(startDeploy(o(), first, deployer));
  put('Acme One', '2'); rmSync(join(work, 'config', 'transform', 'Acme Two.json')); push('gone');
  assert.match(await said('GIT9', ''), /An object is still in .*, but no longer in Git: TRANSFORM::Acme Two\. The app does not delete it automatically/);
  assert.ok('TRANSFORM::Acme Two' in env.prd.objects);
  put('Acme One', '3'); push('three');
  assert.match(await said('GIT10', ''), /TRANSFORM::Acme Two/, 'also the next time');
  delete env.prd.objects['TRANSFORM::Acme Two'];
  put('Acme One', '4'); push('four');
  assert.doesNotMatch(await said('GIT11', ''), /no longer in Git/);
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
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0 }, extras: { features } }));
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
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0 }, extras: { features: { ...features, owner_choice: true } } }));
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
    writeFileSync(join(dir, 'policy.json'), JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0 }, extras: { features } }));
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
  const admin = { name: 'test-admin', identityId: 'x', authorities: ['ORG_ADMIN'] };
  const choose = async (deploy_from: string) => {
    const v = await getSettings(o(), admin);
    return saveSettings(o(), admin, { ...v.settings, extras: { ...v.settings.extras, git: { ...v.settings.extras.git, deploy_from } } }, v.version);
  };
  const marked = () => Object.values(env.prd.objects).some((x) => x.self!.name === APP_ONLY_NAME);
  writeFileSync('pipeline.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features } }));
  process.env.ISCDM_POLICY = 'pipeline.json';
  try {
    assert.equal(await cli('files', '--out', 'config'), 0);
    writeFileSync('s.txt', 'TRANSFORM::New Transform\n');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--select', 's.txt', '--out', 'b.json'), 0);
    const make = (run: string) => cli('plan', '--bundle', 'b.json', '--run', `runs/${run}`, '--ticket', run, '--author', 'test-author');
    await choose('pipeline');
    assert.equal(marked(), false);
    assert.equal(await make('A1'), 0);
    assert.equal(await cli('approve', '--run', 'runs/A1', '--approver', 'test-approver'), 0);
    for (const way of ['sandbox', 'git']) {
      await choose(way);
      assert.equal(marked(), true);
      await assert.rejects(pipelineMayDeploy(IscClient.fromEnv('ISC_DST')), /made in the app only \(set by test-admin\)/);
      assert.equal(await make('A2'), 1);
      assert.equal(await cli('apply', '--run', 'runs/A1', '--actor', 'test-deployer'), 1);
    }
    assert.ok(!('TRANSFORM::New Transform' in env.prd.objects), 'nothing was written');
    assert.ok(!(await exportConfig(IscClient.fromEnv('ISC_DST'), ['TRANSFORM'])).objects.some((x) => x.self?.name === APP_ONLY_NAME), 'never compared or deployed');
    await choose('either');
    assert.equal(marked(), false);
    assert.equal(await cli('apply', '--run', 'runs/A1', '--actor', 'test-deployer'), 0);
    await choose('sandbox');
    assert.equal(await cli('rollback', '--run', 'runs/A1', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  } finally { delete process.env.ISCDM_POLICY; }
});

const val = (name: string, more: object) => ({ name, types: [], path: '', values: {}, ...more }) as any;
const one = (type: string, name: string, object: object) => ({ version: 1, objects: [{ version: 1, self: { type, name, id: '1' }, object }] }) as any;

test('values per tenant: inside text, numbers, true or false, lists, one object only, and whatever the sandbox has', () => {
  const values = [
    val('HOST', { inside: true, values: { Sandbox: 'hr-sb.acme.example', Production: 'hr.acme.example' } }),
    val('PORT', { path: '$..port', values: { Sandbox: '389', Production: '636' } }),
    val('TLS', { path: '$..tls', values: { Sandbox: 'false', Production: 'true' } }),
    val('BASES', { path: '$..bases', values: { Sandbox: '["OU=Test"]', Production: '["OU=Staff","OU=Partners"]' } }),
    val('ONLY_HR', { types: ['SOURCE::HR'], values: { Sandbox: 'note-sb', Production: 'note' } }),
    val('BATCH', { path: '$..batch', any: true, values: { Production: '500' } }),
  ];
  const object = { url: 'https://hr-sb.acme.example/api?h=hr-sb.acme.example', port: 389, tls: false, bases: ['OU=Test'], note: 'note-sb', batch: 7, other: 389 };
  const want = { url: 'https://hr.acme.example/api?h=hr.acme.example', port: 636, tls: true, bases: ['OU=Staff', 'OU=Partners'], note: 'note', batch: 500, other: 389 };
  const direct = applyTenantValues(one('SOURCE', 'HR', object), values, ['Production']);
  assert.deepEqual(direct.missing, []);
  assert.deepEqual(direct.bundle.objects[0].object, want);
  assert.equal((applyTenantValues(one('SOURCE', 'Payroll', object), values, ['Production']).bundle.objects[0].object as any).note, 'note-sb');

  // The same through files: placeholders out, values in.
  const held = toPlaceholders(one('SOURCE', 'HR', object).objects[0], values).object as any;
  assert.deepEqual(held, { url: 'https://%%HOST%%/api?h=%%HOST%%', port: '%%PORT:number%%', tls: '%%TLS:boolean%%', bases: '%%BASES:json%%', note: '%%ONLY_HR%%', batch: '%%BATCH:number%%', other: 389 });
  const back = fillPlaceholders(one('SOURCE', 'HR', held), values, ['Production']);
  assert.deepEqual(back.missing, []);
  assert.deepEqual(back.bundle.objects[0].object, want);
  // Filled files change nothing more when the values are applied after them, as a plan does.
  assert.deepEqual(applyTenantValues(back.bundle, values, ['Production']).bundle.objects[0].object, want);

  // A value of the wrong kind blocks; it is never written as text.
  const bad = [val('PORT', { path: '$..port', values: { Sandbox: '389', Production: 'ldaps' } })];
  assert.match(applyTenantValues(one('SOURCE', 'HR', object), bad, ['Production']).missing[0], /stands for a number/);
  assert.match(fillPlaceholders(one('SOURCE', 'HR', held), bad, ['Production']).missing.join(' '), /stands for a number/);
  // Text with percent signs that isn't a placeholder stays as it is, and values with $ are taken literally.
  const odd = [val('A', { inside: true, values: { Sandbox: 'abcd', Production: '$& $1' } })];
  assert.deepEqual(fillPlaceholders(one('ROLE', 'R', { d: '100%% sure %%A%%' }), odd, ['Production']).bundle.objects[0].object, { d: '100%% sure $& $1' });
  assert.match(validateExtras({ tenant_values: [{ name: 'X', any: true, values: { Production: '1' } }] }).problems.join(' '), /give the path/);
  assert.match(validateExtras({ tenant_values: [{ name: 'X', inside: true, values: { Sandbox: 'ab' } }] }).problems.join(' '), /too short/);
});

test('placeholders written wrongly never reach a tenant, and values arrive exactly as they are', () => {
  const one = (type: string, name: string, object: any) => ({ version: 1, tenant: 't', objects: [{ version: 1, self: { type, id: 'a1', name }, object }] }) as any;
  const val = (name: string, value: string, extra: any = {}) => ({ name, path: '', inside: true, any: false, objects: [], values: { Production: value }, ...extra }) as any;
  const vals = [val('HOST', 'hr.acme.example')];
  const why = (object: any, v = vals): string => fillPlaceholders(one('SOURCE', 'HR', object), v, ['Production']).missing.join(' | ');
  for (const bad of ['%%host%%', '%% HOST %%', '%%HO-ST%%', '%%HOST', 'https://%%HOST/api', '%HOST%%', '%%HOST%', '%%HOST:numbr%%', '%%Host%%', '%%HOST.NAME%%']) assert.ok(why({ url: bad }), `${bad} must block`);
  assert.match(why({ url: '%%host%%' }), /%%host%%.*not a placeholder as it is written/);
  assert.match(why({ url: '%%HOTS%%' }), /HOTS/);
  assert.match(why({ url: '%%HOST:numbr%%' }), /After the colon stands number, boolean or json/);
  assert.match(why({ port: '%%HOST:number%%' }), /^HOST stands for a number[^|]*$/);
  assert.equal(why({ url: '%%HOTS%%' }).split(' | ').length, 1);
  // Ordinary text with percent signs is none.
  for (const fine of ['100%% sure', '50% of 20% off', 'a%20b%2Fc', 'rate: 5 %', '%', '%%', 'LIKE "%adm%"', '%TEMP%', '100%%', '5%% and 6%% more']) assert.equal(why({ url: fine }), '', fine);
  // A value that holds a placeholder is not filled in again.
  assert.match(why({ url: '%%HOST%%' }, [val('HOST', '%%OTHER%%'), val('OTHER', 'x')]), /the value of the placeholder HOST holds %%OTHER%%/);
  assert.match(why({ url: '%%HOST%%' }, [val('HOST', '%%HOST%%')]), /holds %%HOST%%/);
  // A name decides which object it is.
  assert.match(fillPlaceholders(one('ROLE', 'Staff %%HOST%%', { d: 'x' }), vals, ['Production']).missing.join(' '), /can't stand in the name/);
  // Whatever a value holds arrives as it is.
  for (const v of ['a"b', "it's", 'C:\\\\share\\new', '$& $1 $$ $`', 'l\u00edne one\nline two\ttab', '</script>', '{"a":[1,2]}', ' spaces ', '\u65e5\u672c', 'x'.repeat(20000), '%', '50%']) {
    const r = fillPlaceholders(one('SOURCE', 'HR', { url: 'https://%%HOST%%/x', only: '%%HOST%%' }), [val('HOST', v)], ['Production']);
    assert.deepEqual(r.missing, []);
    assert.deepEqual(r.bundle.objects[0].object, { url: `https://${v}/x`, only: v });
  }
  // The feature is on already: the message doesn't ask to switch it on.
  assert.doesNotMatch(fillPlaceholders(one('ROLE', 'R', { d: '%%NONE%%' }), vals, ['Production'], true).missing.join(' '), /switch on/i);
});

test('one source under two ids in the files: also where the id is the name of a field', () => {
  const desk = { version: 1, self: { type: 'SERVICE_DESK_INTEGRATION', id: 'd1', name: 'Acme Desk' }, references: [{ id: '11111111222243338444555555555577', type: 'SOURCE', name: 'Acme CSV' }],
    object: { attributes: { requesterSource: '11111111222243338444555555555577', catalogItem: { '11111111222243338444555555555577': 'laptop' } } } } as any;
  const source = { version: 1, self: { type: 'SOURCE', id: 'aaaa1111aaaa1111aaaa1111aaaa1111', name: 'Acme CSV' }, object: { name: 'Acme CSV' } } as any;
  const at = sameIds([desk, source])[0].object as any;
  assert.deepEqual(at.attributes, { requesterSource: 'aaaa1111aaaa1111aaaa1111aaaa1111', catalogItem: { aaaa1111aaaa1111aaaa1111aaaa1111: 'laptop' } });
});

test('workflow secrets entered beforehand can be given per tenant', () => {
  const wf = { name: 'W', enabled: true, definition: { steps: { Call: { attributes: { token: '$.secrets.prod-1', other: '$.secrets.sandbox-2' } } } } };
  const p = planWorkflow('WORKFLOW::W', wf, null, new Set(), new Map(), ['$.secrets.prod-1']);
  assert.deepEqual(p.enterAfter, ['Call > attributes.other']);
  assert.deepEqual(withTargetSecrets(wf.definition, null, p.given).steps.Call.attributes, { token: '$.secrets.prod-1' });
});

const png = (s: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(s)]);
const put = (path: string, data: string | Buffer) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, data); };

test('a pipeline without the app: the second tenant gets the files too, each its own logo', async () => {
  process.env.ISCDM_POLICY = 'policy.json';
  process.env.ISCDM_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
  const last = new FakeTenant('acme-prod');
  await last.start();
  Object.assign(process.env, { ISC_PRD_TENANT: 'acme-prod', ISC_PRD_BASE_URL: last.baseUrl, ISC_PRD_CLIENT_ID: 'x', ISC_PRD_CLIENT_SECRET: 'y' });
  const step = async (id: string, ...from: string[]) => {
    assert.equal(await cli('plan', ...from, '--run', `runs/${id}`, '--ticket', id, '--author', 'test-author'), 0);
    assert.equal(await cli('approve', '--run', `runs/${id}`, '--approver', 'test-approver'), 0);
    // The next job has the deployments' folders only.
    rmSync('attachments', { recursive: true, force: true }); rmSync('runs/attachments', { recursive: true, force: true });
    const said: string[] = []; const rc = await main(['apply', '--run', `runs/${id}`, '--actor', 'test-deployer'], (x) => said.push(String(x)), (x) => said.push(String(x))); assert.equal(rc, 0, said.join(' / ').slice(0, 1500));
    assert.equal(await main(['verify', '--run', `runs/${id}`, '--actor', 'test-deployer'], (x) => said.push(String(x)), (x) => said.push(String(x))), 0, said.join(' / ').slice(-300));
  };
  try {
    writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, stages: [{ name: 'first', target_prefix: 'ISC_DST' }, { name: 'production', target_prefix: 'ISC_PRD' }], checks: { verify_wait_seconds: 0 }, extras: { features: { ...features, custom_connectors: true, branding: true }, connector_file_approval: false } }));
    put('config/branding-config/Acme.json', JSON.stringify({ type: 'BRANDING_CONFIG', name: 'Acme', object: { name: 'Acme', productName: 'Acme Access' } }));
    put('config/custom-connectors/acme-hr/acme-hr.zip', packed('zip bytes'));
    put('config/branding-logos/Acme/default.png', png('default'));
    put('config/branding-logos/Acme/acme-prod.png', png('own'));
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--out', 'runs/bundle.json'), 0);
    await step('L1', '--bundle', 'runs/bundle.json', '--stage', 'first');
    await step('L1-production', '--previous', 'runs/L1', '--stage', 'production');
    const logo = (t: FakeTenant) => JSON.stringify((t.writes.filter((w: any) => w.key === 'BRANDING_CONFIG::Acme').pop() as any).body);
    assert.ok(logo(env.prd).includes('default') && logo(last).includes('own'));
    // A file that is lost is said before the first object is written.
    writeFileSync('config/branding-config/Acme2.json', JSON.stringify({ type: 'BRANDING_CONFIG', name: 'Acme2', object: { name: 'Acme2', productName: 'Acme Two' } }));
    put('config/branding-logos/Acme2/default.png', png('two'));
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1235', '--out', 'runs/bundle.json'), 0);
    assert.equal(await cli('plan', '--bundle', 'runs/bundle.json', '--stage', 'first', '--run', 'runs/L2', '--ticket', 'L2', '--author', 'test-author'), 0);
    assert.equal(await cli('approve', '--run', 'runs/L2', '--approver', 'test-approver'), 0);
    rmSync('attachments', { recursive: true, force: true }); rmSync('runs/attachments', { recursive: true, force: true }); rmSync('runs/L2/files', { recursive: true });
    const before = env.prd.writes.length;
    assert.notEqual(await cli('apply', '--run', 'runs/L2', '--actor', 'test-deployer'), 0);
    assert.equal(env.prd.writes.length, before, 'nothing was written');
  } finally {
    await last.stop();
    for (const k of ['ISC_PRD_TENANT', 'ISC_PRD_BASE_URL', 'ISC_PRD_CLIENT_ID', 'ISC_PRD_CLIENT_SECRET', 'ISCDM_POLICY', 'ISCDM_SECRETS_KEY']) delete process.env[k];
  }
});

test('files taken from elsewhere: a form is found by its id, one line for each placeholder, and a reference is no typed secret', async () => {
  const FORM = '57e25357-e5d5-4ba0-a6ac-d3bb6520731d', http = (n: string) => ({ type: 'action', actionId: 'sp:http', attributes: { url: '%%API_URL%%/x', oAuthClientId: '%%CLIENT%%', jsonRequestBody: { secret: '{{$.trigger._metadata.secret}}' } }, nextStep: n });
  put('w/form-definition/a.json', JSON.stringify({ type: 'FORM_DEFINITION', name: 'Acme Ask', object: { id: FORM, name: 'Acme Ask', formElements: [] } }));
  put('w/workflow/a.json', JSON.stringify({ type: 'WORKFLOW', name: 'Acme Flow', object: { name: 'Acme Flow', definition: { start: 'Ask', steps: { Ask: { type: 'action', actionId: 'sp:forms', attributes: { formDefinitionId: FORM }, nextStep: 'A' }, A: http('B'), B: http('End'), End: { type: 'success' } } } } }));
  const doc = readFolder('w'), form = doc.objects.find((x) => x.self!.type === 'FORM_DEFINITION')!, flow = doc.objects.find((x) => x.self!.type === 'WORKFLOW')!;
  assert.equal(form.self!.id, FORM);
  assert.deepEqual((flow as any).references, [{ id: FORM, type: 'FORM_DEFINITION', name: 'Acme Ask' }]);
  const { missing } = fillPlaceholders(doc, [], ['acme'], true);
  assert.equal(missing.length, 2, missing.join('|'));
  assert.match(missing[0], /^WORKFLOW::Acme Flow holds the placeholder API_URL in 2 places \(.*A\.attributes\.url, .*B\.attributes\.url\), which has no value for acme/);
  const out = await planChecks(IscClient.fromEnv('ISC_DST'), doc);
  assert.ok(!out.cautions.some((c) => /typed into its steps/.test(c.text)), JSON.stringify(out.cautions));
});

test('files kept in Git go with their objects: connector files, finished connectors, a logo per tenant, rule code', async () => {
  const saved = process.cwd();
  process.env.ISCDM_POLICY = 'policy.json';
  process.env.ISCDM_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
  const on = { ...features, connector_files: true, custom_connectors: true, branding: true };
  const pol = JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: on, connector_file_approval: false, git: { never_export: ['WORKFLOW::Acme Flow'] } } });
  env.sbx.add(item('BRANDING_CONFIG', 'Acme', { name: 'Acme', productName: 'Acme Access' }));
  env.sbx.add(item('CONNECTOR_RULE', 'Acme Rule', { type: 'BuildMap', sourceCode: { version: '1.0', script: 'import java.util.*;\nreturn "a";\n' } }));
  process.env.ISCDM_SECRET_ACME_LEDGER_PASSWORD = 'pw';
  try {
    writeFileSync('policy.json', pol);
    assert.equal(await cli('files', '--out', 'config'), 0);
    assert.ok(!existsSync('config/workflow/Acme Flow.json'), 'never exported');
    assert.equal(readFileSync('config/connector-rule/Acme Rule.bsh', 'utf8'), 'import java.util.*;\nreturn "a";\n');
    assert.ok(!readFileSync('config/connector-rule/Acme Rule.json', 'utf8').includes('java.util'));
    put('config/connector-files/Acme Ledger/driver.jar', 'jar bytes');
    put('config/custom-connectors/acme-hr/acme-hr.zip', packed('zip bytes'));
    put('config/branding-logos/Acme/default.png', png('default'));
    put('config/branding-logos/Acme/acme.png', png('own'));
    writeFileSync('changed.txt', ['connector-files/Acme Ledger/driver.jar', 'custom-connectors/acme-hr/acme-hr.zip', 'branding-logos/Acme/acme.png', 'connector-rule/Acme Rule.bsh'].map((x) => `config/${x}`).join('\n'));
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
    const b = JSON.parse(readFileSync('b.json', 'utf8'));
    assert.deepEqual(b.objects.map((x: any) => `${x.self.type}::${x.self.name}`).sort(), ['BRANDING_CONFIG::Acme', 'BRANDING_LOGO::Acme / acme.png', 'BRANDING_LOGO::Acme / default.png', 'CONNECTOR_FILE::Acme Ledger / driver.jar', 'CONNECTOR_RULE::Acme Rule', 'CUSTOM_CONNECTOR::acme-hr', 'SOURCE::Acme Ledger']);
    assert.equal(b.objects.find((x: any) => x.self.type === 'CONNECTOR_RULE').object.sourceCode.script, 'import java.util.*;\nreturn "a";\n');
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/F1', '--ticket', 'F1', '--author', 'test-author'), 0);
    // Another machine: only the deployment's folder is there.
    mkdirSync('other'); cpSync('runs', 'other/runs', { recursive: true }); process.chdir('other');
    writeFileSync('policy.json', pol);
    assert.equal(await cli('approve', '--run', 'runs/F1', '--approver', 'test-approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/F1', '--actor', 'test-deployer'), 0);
    const wrote = env.prd.writes.map((w: any) => w.key);
    assert.ok(wrote.some((k: string) => k.startsWith('CONNECTOR_FILE::') && k.endsWith('driver.jar')), wrote.join('|'));
    const rule = env.prd.writes.find((w: any) => w.key === 'CONNECTOR_RULE::Acme Rule') as any;
    assert.equal(rule.op, 'create', 'written through its own call: the import wants a signature a file from Git has not');
    assert.equal(rule.body.sourceCode.script, 'import java.util.*;\nreturn "a";\n');
    const logo = env.prd.writes.filter((w: any) => w.key === 'BRANDING_CONFIG::Acme').pop() as any;
    assert.ok(JSON.stringify(logo.body).includes('own'), 'its own logo, not the default one');
    assert.equal(logo.body.productName, 'Acme Access');
    assert.ok(existsSync('runs/F1/files'));
    // Another colour of a branding that is there: its logo didn't change, so it isn't sent again.
    const brand = JSON.parse(readFileSync('../config/branding-config/Acme.json', 'utf8'));
    brand.object.actionButtonColor = '1F5FD0';
    brand.object.productName = 'Acme Other';
    writeFileSync('../config/branding-config/Acme.json', JSON.stringify(brand));
    process.chdir('..');
    writeFileSync('changed.txt', 'config/branding-config/Acme.json');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1236', '--changed', 'changed.txt', '--out', 'b.json'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/F3', '--ticket', 'F3', '--author', 'test-author'), 0);
    const f3 = JSON.parse(readFileSync('runs/F3/plan.json', 'utf8'));
    assert.deepEqual([f3.adds, Object.keys(f3.modifies)], [[], ['BRANDING_CONFIG::Acme']]);
    assert.ok(f3.kept.some((t: string) => /Product name \(productName\) is different here, but this field belongs to each tenant/.test(t)), f3.kept.join('|'));
    // The commit changed the driver: it goes in although nothing here remembers what was sent before.
    writeFileSync('changed.txt', 'config/connector-files/Acme Ledger/driver.jar');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1237', '--changed', 'changed.txt', '--out', 'b.json'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/F4', '--ticket', 'F4', '--author', 'test-author'), 0);
    const f4 = JSON.parse(readFileSync('runs/F4/plan.json', 'utf8'));
    assert.deepEqual([f4.adds, f4.coverage.files[0].files.map((x: any) => x.upload)], [['CONNECTOR_FILE::Acme Ledger / driver.jar'], [true]]);
    assert.ok(f4.cautions.some((c: any) => c.id === 'files:SOURCE::Acme Ledger' && /driver\.jar in acme is replaced.*can't put it back/.test(c.text)), 'said before anybody approves');
    assert.ok(readFileSync('runs/F4/plan.md', 'utf8').includes('uploaded to its source and kept there by SailPoint'));
    // Without a change to it, a file the target has already is no change, and the plan says so.
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1237', '--out', 'b.json'), 0);
    await cli('plan', '--bundle', 'b.json', '--run', 'runs/F5', '--ticket', 'F5', '--author', 'test-author');
    const f5 = JSON.parse(readFileSync('runs/F5/plan.json', 'utf8'));
    assert.deepEqual([f5.adds.filter((k: string) => /^CONNECTOR_FILE/.test(k)), f5.coverage.order.flatMap((x: any) => x.keys).filter((k: string) => /^CONNECTOR_FILE/.test(k))], [[], []]);
    assert.ok(f5.kept.some((t: string) => /driver\.jar: The source in the target already has a file of this name/.test(t)), f5.kept.join('|'));
    process.chdir('other');
    // A file changed after the approval is refused.
    process.chdir('..');
    writeFileSync('changed.txt', 'config/connector-files/Acme Ledger/driver.jar');
    put('config/connector-files/Acme Ledger/driver.jar', 'jar bytes 2');
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1235', '--changed', 'changed.txt', '--out', 'b.json'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/F2', '--ticket', 'F2', '--author', 'test-author'), 0);
    assert.equal(await cli('approve', '--run', 'runs/F2', '--approver', 'test-approver'), 0);
    const sum = readdirSync('runs/F2/files')[0];
    writeFileSync(`runs/F2/files/${sum}/driver.jar`, 'something else');
    const before = env.prd.writes.filter((w: any) => w.key.startsWith('CONNECTOR_FILE::')).length;
    await cli('apply', '--run', 'runs/F2', '--actor', 'test-deployer').catch(() => 1);
    assert.equal(env.prd.writes.filter((w: any) => w.key.startsWith('CONNECTOR_FILE::')).length, before, 'the changed file is not sent');
  } finally { process.chdir(saved); delete process.env.ISCDM_POLICY; delete process.env.ISCDM_SECRETS_KEY; }
});

test('build writes one tenant\'s files without contacting a tenant, and says what is missing', async () => {
  process.env.ISCDM_POLICY = 'policy.json';
  const values = (v: object) => writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, extras: { features, never_deploy: [{ key: 'WORKFLOW::Acme Flow', tenants: ['Production'] }], tenant_values: [{ name: 'HR_HOST', path: '$..host', values: { Sandbox: 'hr-sb.acme.example', ...v } }] } }));
  try {
    values({ Production: 'hr.acme.example' });
    assert.equal(await cli('files', '--out', 'config'), 0);
    await env.sbx.stop(); await env.prd.stop();
    assert.equal(await cli('build', '--folder', 'config', '--tenant', 'Production', '--out', 'built'), 0);
    const src = JSON.parse(readFileSync('built/source/Acme Ledger.json', 'utf8'));
    assert.equal(src.object.connectorAttributes.host, 'hr.acme.example');
    assert.deepEqual(src.secretsFrom, { 'connectorAttributes.password': 'ACME_LEDGER_PASSWORD' });
    assert.ok(!existsSync('built/workflow/Acme Flow.json'));
    values({});
    assert.equal(await cli('build', '--folder', 'config', '--tenant', 'Production', '--out', 'built'), 1);
  } finally { delete process.env.ISCDM_POLICY; }
});

test('files in Git reach a deployment planned in the app, and a finished connector can be chosen by itself', async () => {
  policy({ extras: { features: { ...features, connector_files: true, custom_connectors: true }, connector_file_approval: false, git: { push: true, branch: 'export/one', pull_request: false } } });
  await exported();
  const work = join(env.dir, 'more');
  g(env.dir, 'clone', '--quiet', bare, work);
  put(join(work, 'config/connector-files/Acme Ledger/driver.jar'), 'jar bytes');
  put(join(work, 'config/custom-connectors/acme-hr/acme-hr.zip'), packed('zip bytes'));
  g(work, 'add', '.'); g(work, 'commit', '-m', 'files'); g(work, 'push', 'origin', 'HEAD:main');
  await ok(startScan(o(), author, { git: true }));
  const s = getScan(o(), true)!;
  assert.equal(s.objects.find((x) => x.key === 'CUSTOM_CONNECTOR::acme-hr')!.status, 'new');
  assert.ok(!s.objects.some((x) => x.type === 'CONNECTOR_FILE'));
  const id = await plan('GITF', ['SOURCE::Acme Ledger', 'CUSTOM_CONNECTOR::acme-hr']);
  const d = await getDeployment(o(), id, approver);
  assert.deepEqual(d.plan.blockers, []);
  assert.deepEqual(d.plan.coverage!.files.map((f) => [f.source, f.files.map((x) => x.name)]), [['Acme Ledger', ['driver.jar']]]);
  assert.deepEqual(d.plan.coverage!.connectors.map((c) => c.name), ['acme-hr']);
});

test('files of a type whose feature is off, and a plan that could not be made: the reason is in plan.md', async () => {
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, extras: { features } }));
  put('config/org-config/Network.json', JSON.stringify({ type: 'ORG_CONFIG', name: 'Network', object: { name: 'Network', range: [] } }));
  writeFileSync('changed.txt', 'config/org-config/Network.json');
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1240', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/N1', '--ticket', 'N1', '--author', 'test-author'), 1);
  assert.match(readFileSync('runs/N1/plan.md', 'utf8'), /ORG_CONFIG::Network: .*(off|on)/);
  // An object Settings never deploys to this tenant is left out, and the plan and the report say so.
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, extras: { features, never_deploy: [{ key: 'TRANSFORM::Acme Never*', tenants: ['target'] }] } }));
  for (const n of ['Acme Never Here', 'Acme Fine']) put(`config/transform/${n}.json`, JSON.stringify({ type: 'TRANSFORM', name: n, object: { name: n, type: 'static', attributes: { value: 'x' } } }));
  writeFileSync('changed.txt', 'config/transform/Acme Never Here.json\nconfig/transform/Acme Fine.json');
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1241', '--changed', 'changed.txt', '--out', 'n.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'n.json', '--run', 'runs/N3', '--ticket', 'N3', '--author', 'test-author'), 0);
  assert.match(readFileSync('runs/N3/plan.md', 'utf8'), /## Never deployed to this tenant\n\n- TRANSFORM::Acme Never Here/);
  writeFileSync('owners.json', JSON.stringify({ a: 'nobody' }));
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/N2', '--ticket', 'N2', '--author', 'test-author', '--owners', 'owners.json'), 1);
  assert.match(readFileSync('runs/N2/plan.md', 'utf8'), /^# No plan/);
});

test('a source changed in Git: only the fields the plan lists are written, though the older copy beside them says something else', async () => {
  const { sbx, prd } = env;
  const body = (d: string, name = 'Acme CSV') => ({ description: d, type: 'DelimitedFile', connectorName: 'Delimited File', managerCorrelationMapping: { accountAttributeName: 'manager', identityAttributeName: 'uid' }, connectorAttributes: { delimiter: ';', cloudDisplayName: name, mergeRows: true } });
  sbx.add(item('SOURCE', 'Acme CSV', body('one')));
  await exported();
  // Changed by hand in Git: the exported part is right, the copy beside it is from another source.
  const work = join(env.dir, 'hand'), file = join(work, 'config/source/Acme CSV.json');
  g(env.dir, 'clone', '--quiet', bare, work);
  const f = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(f.api, 'the file holds the copy from the API too');
  f.object.description = 'two'; f.object.connectorAttributes.cloudDisplayName = 'Another';
  f.api = { ...f.api, description: 'one', managerCorrelationMapping: null, connectorAttributes: { ...f.api.connectorAttributes, delimiter: ',', cloudDisplayName: 'Another', mergeRows: false } };
  writeFileSync(file, JSON.stringify(f, null, 2));
  g(work, 'add', '.'); g(work, 'commit', '-m', 'hand'); g(work, 'push', bare, 'main');
  prd.add(item('SOURCE', 'Acme CSV', body('one'), 'P-CSV'));
  const id = await plan('GITOLD', ['SOURCE::Acme CSV']);
  const d = await getDeployment(o(), id, approver);
  assert.deepEqual(d.plan.modifies['SOURCE::Acme CSV'].map((c: any) => c.path), ['description'], 'the name SailPoint keeps for a source is no change either');
  await decide(o(), id, approver, 'approve');
  await ok(startDeploy(o(), id, deployer));
  const now = prd.objects['SOURCE::Acme CSV'].object as any;
  assert.deepEqual([now.description, now.managerCorrelationMapping, now.connectorAttributes], ['two', body('x').managerCorrelationMapping, body('x').connectorAttributes]);
});

test('a custom connector: the same package is not sent twice, a rollback puts the version before in use, and a package sent before is only put in use', async () => {
  const { prd } = env;
  policy({ extras: { features: { ...features, custom_connectors: true }, connector_file_approval: false, git: { push: true, branch: 'export/one', pull_request: false } } });
  await exported();
  const work = join(env.dir, 'conn');
  g(env.dir, 'clone', '--quiet', bare, work);
  const KEY = 'CUSTOM_CONNECTOR::acme-hr', version = (bytes: string) => { put(join(work, 'config/custom-connectors/acme-hr/acme-hr.zip'), packed(bytes)); g(work, 'add', '.'); g(work, 'commit', '-m', bytes); g(work, 'push', 'origin', 'HEAD:main'); };
  const go = async (id: string) => { await decide(o(), id, approver, 'approve'); await ok(startDeploy(o(), id, deployer)); };
  const inUse = () => (prd.ext.connectors.find((c: any) => c.alias === 'acme-hr') as any).latest, sent = () => prd.ext.connectorVersions.length;
  version('package one'); await go(await plan('CON1', [KEY]));
  version('package two'); const two = await plan('CON2', [KEY]); await go(two);
  assert.deepEqual([inUse(), sent()], [2, 2]);
  const same = await getDeployment(o(), await plan('CON3', [KEY]), approver);
  assert.match(same.plan.warnings.concat(same.plan.kept ?? []).join('\n'), /Not sent again, because .* already has it: acme-hr/);
  assert.ok(!same.plan.coverage!.order.some((x) => x.keys.includes(KEY)));
  await ok(startRollback(o(), two, deployer, 'test'));
  const rolled = await getDeployment(o(), two, deployer);
  assert.deepEqual([inUse(), (rolled.rollback as any).restored], [1, [KEY]]);
  const again = await plan('CON4', [KEY]);
  assert.ok((await getDeployment(o(), again, approver)).plan.coverage!.order.some((x) => x.keys.includes(KEY)), 'version one is in use, so two is a change again');
  await go(again);
  assert.deepEqual([inUse(), sent()], [2, 2], 'put in use without sending it once more');
});

test('a token that may read a repository and not write to it is told apart from a wrong address', async () => {
  const { gitWith } = await import('../src/gitsource');
  await exported();
  writeFileSync(join(bare, 'hooks', 'pre-receive'), '#!/bin/sh\necho "Write access to repository not granted." >&2\nexit 1\n', { mode: 0o755 });
  const work = join(env.dir, 'nowrite'); g(env.dir, 'clone', '--quiet', bare, work);
  writeFileSync(join(work, 'x'), 'x'); g(work, 'add', '.'); g(work, 'commit', '-m', 'x');
  await assert.rejects(gitWith({ url: bare, token: 't' } as any, work, ['push', '--quiet', 'origin', 'HEAD:refs/heads/x']), /can be read, but the access token may not write/);
});

test('a source copied from the API into Git: the fields an export leaves out go with the call, not with what is compared', () => {
  const it = fromFile(JSON.stringify({ type: 'SOURCE', name: 'Acme HR', object: { name: 'Acme HR', description: 'x', connector: 'delimited-file', connectorName: 'Delimited File', connectionType: 'file', connectorAttributes: { delimiter: ',' } } }), 'hr.json') as any;
  assert.deepEqual([it.object.connector, it.object.connectorName, it.object.connectionType, it.object.description], [undefined, undefined, undefined, 'x']);
  assert.deepEqual([it.api.connector, it.api.connectorName, it.api.connectionType, it.api.connectorAttributes.delimiter], ['delimited-file', 'Delimited File', 'file', ',']);
});
