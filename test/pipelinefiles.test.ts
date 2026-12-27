/** The files for Azure DevOps, GitLab and Jenkins: they read, name steps that exist, and say who approved. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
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
  assert.deepEqual(Object.keys(gl).filter((k) => gl[k]?.script || gl[k]?.extends), ['check', 'plan', '.approve', 'approve', 'approve-2', 'approve-3', 'wait', 'deploy', 'rollback']);
  // Each field of "New pipeline" becomes the variable of the same name, and what is typed is never filled in from another variable.
  for (const k of Object.keys(head.spec.inputs)) assert.deepEqual(gl.variables[k.toUpperCase()], { value: `$[[ inputs.${k} ]]`, expand: false });
  const az = load(file('azure-devops/azure-pipelines.yml')) as any;
  assert.ok(!/^\s*- [*&]/m.test(file('azure-devops/azure-pipelines.yml')), 'Azure DevOps reads no YAML anchors');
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
  assert.deepEqual([none.code, /has no Approvals check/.test(none.out)], [1, true]);
  server.close();
});
