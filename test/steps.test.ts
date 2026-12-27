/** ci/steps.sh: the steps every pipeline tool runs, against two simulated tenants. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Env, setup } from './helpers';

const STEPS = resolve(__dirname, '../../ci/steps.sh');
const skip = process.platform === 'win32' ? 'the pipeline tools run it on Linux' : false;
let env: Env;
const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Avery Acme', '-c', 'user.email=avery@acme.example', ...a], { cwd: env.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const step = (name: string, more: Record<string, string> = {}): Promise<{ code: number; out: string }> => new Promise((done) => {
  const p = spawn('sh', [STEPS, name], { cwd: env.dir, env: { ...process.env, TICKET: 'CHG1', TITLE: 'Acme change', AUTHOR: 'avery', ISCDM_SECRETS_KEY: Buffer.alloc(32, 7).toString('base64'), WAIT: '0', ISCDM_POLL_SECONDS: '0', ...more } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => done({ code: code ?? -1, out }));
});
const file = (value: string) => { mkdirSync('config/transform', { recursive: true }); writeFileSync('config/transform/Acme Git.json', JSON.stringify({ type: 'TRANSFORM', name: 'Acme Git', object: { name: 'Acme Git', type: 'static', attributes: { value } } })); };

beforeEach(async () => {
  env = await setup();
  git('init', '--quiet', '-b', 'main');
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true } } }));
  writeFileSync('.gitignore', 'runs/\n');
  git('add', 'policy.json', '.gitignore'); git('commit', '-qm', 'start');
  file('one'); git('add', '.'); git('commit', '-qm', 'a transform');
});
afterEach(async () => env.stop());
const range = () => ({ BASE: git('rev-parse', 'HEAD^'), HEAD: git('rev-parse', 'HEAD') });

test('files in Git: planned, approved by somebody else, deployed, rolled back with what was added', { skip }, async () => {
  // A change that loosens the rules for itself is planned with the rules it started from.
  const planned = await step('plan', range());
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /TRANSFORM::Acme Git/);
  assert.ok(!existsSync('runs/bundle.json'), 'the open copy is gone');

  for (const who of ['avery', 'Avery@acme.example', 'Avery Acme']) {
    const own = await step('approve', { APPROVER: who });
    assert.equal(own.code, 1); assert.match(own.out, /wrote part of this change/);
  }
  assert.equal((await step('approve', { APPROVER: 'blake', APPROVER_EMAIL: 'avery@acme.example' })).code, 1);
  assert.equal((await step('approve', { APPROVER: 'blake' })).code, 0);
  assert.equal((await step('deploy', { DEPLOYER: 'blake' })).code, 1, 'an approver does not deploy');
  const done = await step('deploy', { DEPLOYER: 'casey' });
  assert.equal(done.code, 0, done.out);
  assert.equal(env.prd.objects['TRANSFORM::Acme Git'].object!.attributes.value, 'one');
  assert.ok(existsSync('runs/CHG1/report.html'));

  const back = await step('rollback', { DEPLOYER: 'casey', REASON: 'test', DELETE_ADDED: 'true' });
  assert.equal(back.code, 0, back.out);
  assert.ok(!env.prd.objects['TRANSFORM::Acme Git']);
});

test('nothing changed: every step says so and ends well', { skip }, async () => {
  writeFileSync('README.md', 'x'); git('add', '.'); git('commit', '-qm', 'no object');
  const p = await step('plan', range());
  assert.deepEqual([p.code, /nothing to deploy/.test(p.out)], [0, true]);
  assert.equal((await step('approve', { APPROVER: 'blake' })).code, 0);
  assert.equal((await step('deploy', { DEPLOYER: 'casey' })).code, 0);
});

test('objects of the sandbox; a missing setting and a ticket that is a path are refused', { skip }, async () => {
  const p = await step('plan', { SELECTION: 'select.txt', CANARIES: 'canaries.txt' });
  assert.equal(p.code, 0, p.out);
  assert.ok(existsSync('runs/CHG1/plan.json'));
  assert.match((await step('plan', { SELECTION: 'select.txt', ISCDM_SECRETS_KEY: '' })).out, /ISCDM_SECRETS_KEY is not set/);
  assert.equal((await step('plan', { TICKET: '../x', SELECTION: 'select.txt' })).code, 1);
  assert.match(readFileSync(STEPS, 'utf8'), /\[ "\$rc" -eq 75 \]/);
});
