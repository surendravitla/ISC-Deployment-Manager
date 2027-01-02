/** The files for Azure DevOps, GitLab and Jenkins: they read, name steps that exist, and say who approved. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { load, loadAll } from 'js-yaml';

const file = (f: string) => readFileSync(resolve(__dirname, '../../ci', f), 'utf8');

test('each file calls the shared steps, pins the same version and passes the key the run files need', () => {
  const steps = [...file('steps.sh').matchAll(/^ {2}([a-z]+)\)$/gm)].map((m) => m[1]);
  assert.deepEqual(steps, ['plan', 'approve', 'wait', 'deploy', 'rollback']);
  const version = /APP_VERSION: (\S+)/.exec(file('github/isc-deploy.yml'))![1];
  for (const f of ['gitlab/.gitlab-ci.yml', 'azure-devops/azure-pipelines.yml', 'jenkins/Jenkinsfile']) {
    const text = file(f);
    for (const s of steps) assert.ok(text.includes(`steps.sh ${s}`) || text.includes(`app('${s}')`), `${f} has no ${s}`);
    assert.ok(text.includes(version), `${f} pins another version than ${version}`);
    assert.match(text, /ISCDM_SECRETS_KEY/);
  }
  const [head, gl] = loadAll(file('gitlab/.gitlab-ci.yml')) as any[];
  assert.deepEqual(Object.keys(gl).filter((k) => gl[k]?.script || gl[k]?.extends), ['check', 'plan', '.approve', 'approve', 'approve-2', 'approve-3', 'wait', 'deploy', 'plan-next', 'approve-next', 'approve-2-next', 'approve-3-next', 'wait-next', 'deploy-next', 'rollback']);
  // Each field of "New pipeline" becomes the variable of the same name, and what is typed is never filled in from another variable.
  for (const k of Object.keys(head.spec.inputs)) assert.deepEqual(gl.variables[k.toUpperCase()], { value: `$[[ inputs.${k} ]]`, expand: false });
  const az = load(file('azure-devops/azure-pipelines.yml')) as any;
  assert.ok(!/^\s*- [*&]/m.test(file('azure-devops/azure-pipelines.yml')), 'Azure DevOps reads no YAML anchors');
  // succeeded() is false once any stage before was skipped, and one of the two ways to approve always is: a second tenant was never reached.
  assert.ok(!/condition:.*succeeded\(\)/.test(file('azure-devops/azure-pipelines.yml')));
  // Approved in the app: nobody is asked in Azure DevOps as well, so neither its approval stages nor the environment with the check are used.
  const each = az.stages[0]["${{ if eq(parameters.action, 'deploy') }}"][0]['${{ each s in parameters.path }}'];
  const tool = each.find((x: any) => x["${{ if ne(variables['APPROVE_IN'], 'app') }}"]), app = each.find((x: any) => x["${{ if eq(variables['APPROVE_IN'], 'app') }}"]);
  assert.deepEqual(Object.values<any>(tool)[0].map((x: any) => x.stage), ['Approve${{ s.id }}', 'Exception${{ s.id }}']);
  assert.deepEqual(Object.values<any>(app)[0].map((x: any) => x.stage), ['Wait${{ s.id }}']);
  const jobs = each.find((x: any) => x.stage === 'Deploy${{ s.id }}').jobs;
  assert.match(Object.keys(jobs[0])[0], /if or\(ne\(variables\['APPROVE_IN'\], 'app'\), eq\(variables\['DEPLOY'\], 'manual'\)\)/);
  assert.deepEqual([jobs[1].job, 'environment' in jobs[1]], ['deploy', false]);
  // Every step that opens the run files gets their key.
  const envs: any[] = [];
  const walk = (v: any): void => { if (v && typeof v === 'object') { if (/steps\.sh/.test(String(v.script))) envs.push(v.env ?? {}); Object.values(v).forEach(walk); } };
  walk(az);
  assert.ok(envs.length === 6 && envs.every((x) => 'ISCDM_SECRETS_KEY' in x && 'ISCDM_APP_KEY' in x), JSON.stringify(envs));
});

test('Azure DevOps: the approver of a stage is read from the approval of that stage', async () => {
  const records = [
    { id: 's1', type: 'Stage', identifier: 'Approve', name: 'Approve' }, { id: 'c1', type: 'Checkpoint', parentId: 's1' }, { id: 'a1', type: 'Checkpoint.Approval', parentId: 'c1' },
    { id: 's2', type: 'Stage', identifier: 'Deploy', name: 'Deploy' }, { id: 'c2', type: 'Checkpoint', parentId: 's2' }, { id: 'a2', type: 'Checkpoint.Approval', parentId: 'c2' },
    { id: 's3', type: 'Stage', identifier: 'Open', name: 'Open' },
  ];
  const step = (uniqueName: string, status = 'approved') => ({ status, actualApprover: { uniqueName }, lastModifiedOn: '2026-01-01' });
  const approvals: Record<string, any> = { a1: { id: 'a1', steps: [step('blake@acme.example')] }, a2: { id: 'a2', steps: [step('casey@acme.example')] } };
  const server = createServer((q, r) => {
    const u = new URL(q.url!, 'http://x');
    r.setHeader('content-type', 'application/json');
    if (u.pathname.endsWith('/timeline')) { r.end(JSON.stringify({ records })); return; }
    r.end(JSON.stringify({ value: u.searchParams.get('approvalIds')!.split(',').map((id) => approvals[id]) }));
  });
  await new Promise<void>((d) => { server.listen(0, '127.0.0.1', d); });
  const who = (stage: string, ...more: string[]): Promise<{ code: number | null; out: string }> => new Promise((done) => {
    const p = spawn(process.execPath, [resolve(__dirname, '../../ci/azure-devops/record-approver.js'), stage, ...more], { env: { ...process.env, SYSTEM_COLLECTIONURI: `http://127.0.0.1:${(server.address() as AddressInfo).port}/acme/`, SYSTEM_TEAMPROJECT: 'Acme ISC', BUILD_BUILDID: '7', SYSTEM_ACCESSTOKEN: 'x' } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => done({ code, out }));
  });
  assert.deepEqual(await who('Approve'), { code: 0, out: 'blake@acme.example' });
  assert.deepEqual(await who('Deploy'), { code: 0, out: 'casey@acme.example' });
  approvals.a1.steps.push(step('drew@acme.example'), step('blake@acme.example'), step('casey@acme.example', 'rejected'));
  assert.deepEqual(await who('Approve', 'all'), { code: 0, out: 'blake@acme.example\ndrew@acme.example' });
  const none = await who('Open');
  assert.deepEqual([none.code, /has no Approvals check/.test(none.out)], [3, true]);
  server.close();
});

test('Azure DevOps: what is new is counted from the run before this one', async () => {
  const build = (id: number, reason: string, sourceVersion: string) => ({ id, reason, sourceVersion });
  let list = [build(9, 'individualCI', 'later'), build(7, 'individualCI', 'this'), build(6, 'manual', 'by-hand'), build(5, 'pullRequest', 'pr'), build(4, 'batchedCI', 'before'), build(3, 'individualCI', 'older')];
  let status = 200;
  const server = createServer((_q, r) => { r.statusCode = status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ value: list })); });
  await new Promise<void>((d) => { server.listen(0, '127.0.0.1', d); });
  const ask = (): Promise<string> => new Promise((done) => {
    const p = spawn(process.execPath, [resolve(__dirname, '../../ci/azure-devops/previous-commit.js')], { env: { ...process.env, SYSTEM_COLLECTIONURI: `http://127.0.0.1:${(server.address() as AddressInfo).port}/acme/`, SYSTEM_TEAMPROJECT: 'Acme ISC', SYSTEM_DEFINITIONID: '2', BUILD_BUILDID: '7', BUILD_SOURCEBRANCH: 'refs/heads/main', SYSTEM_ACCESSTOKEN: 'x' } });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => done(out));
  });
  assert.equal(await ask(), 'before');
  const ended = (id: number, sourceVersion: string, result: string) => ({ ...build(id, 'individualCI', sourceVersion), result });
  list = [build(7, 'individualCI', 'this'), ended(6, 'broken', 'failed'), ended(5, 'refused', 'canceled'), ended(4, 'good', 'succeeded'), ended(3, 'older', 'succeeded')] as any;
  assert.equal(await ask(), 'good', 'a change whose run failed comes along');
  list = [build(7, 'individualCI', 'this'), ended(6, 'broken', 'failed')] as any; assert.equal(await ask(), 'broken', 'none went well yet');
  list = [build(7, 'individualCI', 'this')]; assert.equal(await ask(), '', 'the first run');
  status = 403; assert.equal(await ask(), '', 'not allowed to read it');
  server.close();
});

test('Azure DevOps: the commit the branch was on before this push, whose rules count', async () => {
  const old = 'a'.repeat(40), asked: string[] = [];
  let push: unknown = { refUpdates: [{ name: 'refs/heads/other', oldObjectId: 'b'.repeat(40) }, { name: 'refs/heads/main', oldObjectId: old }] };
  const server = createServer((q, r) => { asked.push(q.url ?? ''); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(q.url?.includes('/commits/') ? { push: { pushId: 12 } } : push)); });
  await new Promise<void>((d) => { server.listen(0, '127.0.0.1', d); });
  const ask = (): Promise<string> => new Promise((done) => {
    const p = spawn(process.execPath, [resolve(__dirname, '../../ci/azure-devops/before-push.js')], { env: { ...process.env, SYSTEM_COLLECTIONURI: `http://127.0.0.1:${(server.address() as AddressInfo).port}/acme/`, SYSTEM_TEAMPROJECT: 'Acme ISC', BUILD_REPOSITORY_ID: 'r1', BUILD_SOURCEVERSION: 'c1', BUILD_SOURCEBRANCH: 'refs/heads/main', SYSTEM_ACCESSTOKEN: 'x' } });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => done(out));
  });
  assert.equal(await ask(), old);
  assert.deepEqual(asked, ['/acme/Acme%20ISC/_apis/git/repositories/r1/commits/c1?api-version=7.1', '/acme/Acme%20ISC/_apis/git/repositories/r1/pushes/12?includeRefUpdates=true&api-version=7.1']);
  push = { refUpdates: [{ name: 'refs/heads/main', oldObjectId: '0'.repeat(40) }] }; assert.equal(await ask(), '', 'a new branch');
  push = {}; assert.equal(await ask(), '', 'not readable');
  server.close();
});

test('GitLab: what is new is counted from the last pipeline that went well, by its deploy or its rollback', async () => {
  const good = 'a'.repeat(40), back = 'b'.repeat(40), files: Record<string, string> = { deploy: `${good}\n`, rollback: back };
  let asked = '', said = '';
  const server = createServer((q, r) => { asked = q.url ?? ''; const job = new URL(asked, 'http://x').searchParams.get('job') ?? ''; r.statusCode = files[job] && q.headers['job-token'] === 'x' ? 200 : 404; r.end(files[job] ?? 'Not Found'); });
  await new Promise<void>((d) => { server.listen(0, '127.0.0.1', d); });
  const ask = (): Promise<string> => new Promise((done) => {
    const p = spawn(process.execPath, [resolve(__dirname, '../../ci/gitlab/previous-commit.js')], { env: { ...process.env, CI_API_V4_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v4`, CI_PROJECT_ID: '7', CI_COMMIT_BRANCH: 'release/acme', CI_JOB_TOKEN: 'x' } });
    said = ''; p.stderr.on('data', (d) => { said += d; });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => done(out));
  });
  assert.equal(await ask(), good);
  assert.match(asked, /\/projects\/7\/jobs\/artifacts\/release%2Facme\/raw\/runs\/commit\?job=deploy$/);
  delete files.deploy; assert.equal(await ask(), back, 'the last one was a rollback');
  files.rollback = '<html>sign in</html>'; assert.equal(await ask(), '', 'no commit');
  assert.match(said, /^NOTE: No earlier pipeline that went well was found on this branch, so only this push is planned\./);
  delete files.rollback; assert.equal(await ask(), '', 'the first pipeline');
  server.close();
});

test('Jenkins: what is new is counted from the files of the last build that went well, not from a rollback', { skip: process.platform === 'win32' }, () => {
  const written = /# What the last build that went well[\s\S]*?export BASE MERGED=yes.*\n/.exec(file('jenkins/Jenkinsfile'))![0];
  const dir = mkdtempSync(join(tmpdir(), 'iscdm-jb-')), git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@acme.example', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q'); const made = ['deployed', 'its build failed', 'the next'].map((m) => { git('commit', '-q', '--allow-empty', '-m', m); return git('rev-parse', 'HEAD'); });
  const base = () => execFileSync('sh', ['-c', `set -eu\nHEAD="$(git rev-parse HEAD)"\n${written}echo "$BASE"`], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_PREVIOUS_SUCCESSFUL_COMMIT: made[1], GIT_PREVIOUS_COMMIT: made[1] } }).trim();
  assert.equal(base(), made[1], 'a build of an older version kept no commit');
  mkdirSync(join(dir, '.last/runs'), { recursive: true }); writeFileSync(join(dir, '.last/runs/commit'), `${made[0]}\n`);
  assert.equal(base(), made[0], 'rolled back after the failed one, which comes along');
  rmSync(dir, { recursive: true, force: true });
});

test('Jenkins, roll back: the script finds the deployment of the first tenant, of the second one, and the only one', { skip: process.platform === 'win32' }, () => {
  const written = /def ticket = sh\(returnStdout: true, script: '((?:\\.|[^'\\])*)'\)/.exec(file('jenkins/Jenkinsfile'))![1];
  const script = written.replace(/\\(.)/g, '$1'); // as Groovy hands it to the shell
  const dir = mkdtempSync(join(tmpdir(), 'iscdm-jk-'));
  // Jenkins runs a script from a file, so $0 is a path with characters that awk does not take.
  const at = join(dir, 'script@tmp.sh');
  writeFileSync(at, script);
  const find = (STAGE: string) => execFileSync('sh', [at], { cwd: dir, env: { ...process.env, STAGE }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const run = (name: string) => { mkdirSync(join(dir, 'runs', name), { recursive: true }); writeFileSync(join(dir, 'runs', name, 'plan.json'), '{}'); };
  run('CHANGE-2026-000018');
  mkdirSync(join(dir, 'runs/observations')); // the app's own notes, with a shorter name than the deployment
  assert.equal(find(''), 'CHANGE-2026-000018');
  run('CHANGE-2026-000018-production');
  assert.equal(find('first'), 'CHANGE-2026-000018');
  assert.equal(find('production'), 'CHANGE-2026-000018-production');
  rmSync(dir, { recursive: true, force: true });
});
