/** ci/steps.sh: the steps every pipeline tool runs, against two simulated tenants. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { FakeTenant } from '../src/testing/fakeTenant';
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

test('after a merge the rules merged before it count, unless that merge brought them along with a change of its own', { skip }, async () => {
  const start = git('rev-parse', 'HEAD');
  const rules = (n: number) => { writeFileSync('policy.json', JSON.stringify({ min_approvals: n, checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true } } })); git('add', '.'); };
  const merge = (name: string, make: () => void) => { git('checkout', '-qb', name); make(); git('commit', '-qm', name); git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', `Merge ${name}`, name); };
  const used = () => JSON.parse(readFileSync('runs/policy.json', 'utf8')).min_approvals;
  merge('stricter', () => rules(2));
  merge('change', () => { file('two'); git('add', '.'); });
  const both = { BASE: start, HEAD: git('rev-parse', 'HEAD') };
  const p = await step('plan', { ...both, MERGED: 'yes' });
  assert.equal(p.code, 0, p.out); assert.equal(used(), 2);
  // A branch that is only checked may have merged anything into itself: the rules of the start stay, and it is said.
  const q = await step('plan', { ...both, TICKET: 'CHG2' });
  assert.equal(used(), undefined); assert.match(q.out, /count from the next deployment on/);
  git('checkout', '-q', '--', '.');
  merge('looser', () => { rules(1); file('three'); git('add', '.'); });
  merge('later', () => { file('four'); git('add', '.'); });
  await step('plan', { BASE: both.HEAD, HEAD: git('rev-parse', 'HEAD'), MERGED: 'yes', TICKET: 'CHG3' });
  assert.equal(used(), 2);
  // Merged without a merge commit: the tool says what the branch was before this push, and rules pushed on their own before it count.
  git('checkout', '-q', '--', '.');
  const from = git('rev-parse', 'HEAD');
  rules(3); git('commit', '-qm', 'rules on their own');
  const before = git('rev-parse', 'HEAD');
  file('five'); git('add', '.'); git('commit', '-qm', 'squashed');
  const squashed = { BASE: from, HEAD: git('rev-parse', 'HEAD'), MERGED: 'yes' };
  await step('plan', { ...squashed, TICKET: 'CHG4' });
  assert.equal(used(), 1, 'not told, so the older rules stay');
  await step('plan', { ...squashed, BEFORE: before, TICKET: 'CHG5' });
  assert.equal(used(), 3);
  await step('plan', { ...squashed, BEFORE: from, TICKET: 'CHG6' });
  assert.equal(used(), 1, 'both in one push: a change brings no rules of its own');
});

test('nothing changed: every step says so and ends well', { skip }, async () => {
  writeFileSync('README.md', 'x'); git('add', '.'); git('commit', '-qm', 'no object');
  const p = await step('plan', range());
  assert.deepEqual([p.code, /nothing to deploy/.test(p.out)], [0, true]);
  assert.equal((await step('approve', { APPROVER: 'blake' })).code, 0);
  assert.equal((await step('deploy', { DEPLOYER: 'casey' })).code, 0);
});

test('objects of the sandbox; a missing setting and a ticket that is a path are refused', { skip }, async () => {
  const bare = await step('plan', { SELECTION: 'select.txt', CANARIES: 'canaries.txt' }), refs = [...bare.out.matchAll(/Write a line "Note ([0-9a-f]{8}): your note"/g)].map((m) => m[1]);
  assert.ok(bare.code === 1 && refs.length, bare.out);
  const p = await step('plan', { SELECTION: 'select.txt', CANARIES: 'canaries.txt', NOTES: refs.map((r) => `Note ${r}: Agreed with the HR team.`).join('\n') });
  assert.equal(p.code, 0, p.out);
  assert.ok(existsSync('runs/CHG1/plan.json'));
  assert.match((await step('plan', { SELECTION: 'select.txt', ISCDM_SECRETS_KEY: '' })).out, /ISCDM_SECRETS_KEY is not set/);
  assert.equal((await step('plan', { TICKET: '../x', SELECTION: 'select.txt' })).code, 1);
  assert.match(readFileSync(STEPS, 'utf8'), /\[ "\$rc" -eq 75 \]/);
});

test('two approvals and an exception: the rules of the plan hold in every later step, each approver counts once', { skip }, async () => {
  const rules = (extra: object) => { writeFileSync('policy.json', JSON.stringify({ min_approvals: 2, checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true } }, ...extra })); git('add', '.'); git('commit', '-qm', 'rules'); };
  const left = () => readFileSync('runs/approvals-left', 'utf8');
  rules({});
  file('two'); git('add', '.'); git('commit', '-qm', 'two');
  assert.equal((await step('plan', range())).code, 0);
  // Another machine: the run files are there, the repository isn't.
  rmSync('policy.json');
  const first = await step('approve', { APPROVER: 'blake' });
  assert.deepEqual([first.code, left(), /Still needed: 1 more for "Approval"/.test(first.out)], [0, '1', true], first.out);
  assert.equal((await step('approve', { APPROVER: 'Blake' })).code, 0); assert.equal(left(), '1');
  const early = await step('deploy', { DEPLOYER: 'casey' });
  assert.deepEqual([early.code, /has 1/.test(early.out)], [1, true], early.out);
  // Several at once, as Azure DevOps gives them; one who wrote part of it stops them all.
  const own = await step('approve', { APPROVER: 'drew\navery' });
  assert.deepEqual([own.code, left()], [1, '1']);
  assert.equal((await step('approve', { APPROVER: 'blake\ndrew' })).code, 0); assert.equal(left(), '0');
  const done = await step('deploy', { DEPLOYER: 'casey' });
  assert.equal(done.code, 0, done.out);

  // A value the stage asks for is missing: refused, and with the exception in the commit it goes on, with the reason in the plan.
  git('checkout', '--', 'policy.json');
  rules({ min_approvals: 1, extras: { features: { git_deploy: true, tenant_values: true }, missing_values: { target: 'block' }, tenant_values: [{ name: 'LABEL', types: [], path: '', values: { target: '' } }] } });
  file('%%LABEL%%'); git('add', '.'); git('commit', '-qm', 'three');
  const refused = await step('plan', { ...range(), TICKET: 'CHG2' });
  assert.equal(refused.code, 1, refused.out);
  git('commit', '-q', '--amend', '-m', 'three\n\nException: the owner sends it on Monday');
  const asked = await step('plan', { ...range(), TICKET: 'CHG3' });
  assert.match(asked.out, /the owner sends it on Monday/);
});

test('three levels in the tool: the review of the pull request is level 1, and the tool asks for levels 2 and 3, each from the people it names', { skip }, async () => {
  const lv = (name: string, users: string[] = []) => ({ name, users, count: 1, when: 'always' });
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { levels: [lv('Technical review'), lv('Manager approval', ['moe']), lv('Final approval', ['bea'])] }, checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true } } }));
  git('add', '.'); git('commit', '-qm', 'three levels'); file('levels'); git('add', '.'); git('commit', '-qm', 'levels');
  const left = () => readFileSync('runs/approvals-left', 'utf8'), given = () => JSON.parse(readFileSync('runs/CHG1/approvals.json', 'utf8')).map((a: any) => `${a.levelName}:${a.approver}`);
  // Its own author's review is none.
  const p = await step('plan', { ...range(), REVIEWERS: 'avery\nblake' });
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /Technical review: the pull request was approved by blake/);
  assert.deepEqual(given(), ['Technical review:blake']);
  const moe = await step('approve', { APPROVER: 'moe' });
  assert.deepEqual([left(), /1 more for "Final approval"/.test(moe.out)], ['1', true], moe.out);
  // Whoever reviewed, and somebody the level doesn't name, do not fill it.
  for (const x of ['blake', 'drew']) { await step('approve', { APPROVER: x }); assert.equal(left(), '1', x); }
  assert.match((await step('deploy', { DEPLOYER: 'casey' })).out, /Final approval: needs 1 approval from bea; has 0/);
  await step('approve', { APPROVER: 'bea' }); assert.equal(left(), '0');
  const done = await step('deploy', { DEPLOYER: 'casey' });
  assert.equal(done.code, 0, done.out);
});

test('test, then production: planned for the second tenant once verified in the first, with its own values, approval and rollback', { skip }, async () => {
  const second = new FakeTenant('acme-prod'); await second.start();
  try {
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, stages: [{ name: 'test', target_prefix: 'ISC_DST' }, { name: 'production', target_prefix: 'ISC_PRD', requires_previous: true }], extras: { features: { git_deploy: true, tenant_values: true } } }));
    git('add', '.'); git('commit', '-qm', 'two stages');
    file('%%LABEL%%'); writeFileSync('config/test.target.properties', '%%LABEL%%=for test\n'); writeFileSync('config/production.target.properties', '%%LABEL%%=for production\n');
    git('add', '.'); git('commit', '-qm', 'a value of each tenant');
    const prd = { ISC_PRD_TENANT: 'acme-prod', ISC_PRD_BASE_URL: second.baseUrl, ISC_PRD_CLIENT_ID: 'x', ISC_PRD_CLIENT_SECRET: 'y' };
    const next = { ...prd, TICKET: 'CHG1-production', PREVIOUS: 'CHG1', STAGE: 'production' };
    const p1 = await step('plan', range()); assert.equal(p1.code, 0, p1.out);
    const early = await step('plan', next);
    assert.deepEqual([early.code, /hasn't been verified/.test(early.out)], [1, true], early.out);
    assert.equal((await step('approve', { APPROVER: 'blake' })).code, 0);
    const d1 = await step('deploy', { DEPLOYER: 'casey' }); assert.equal(d1.code, 0, d1.out);
    assert.equal(readFileSync('runs/last', 'utf8').trim(), 'CHG1');
    // Another machine: only the run files are there.
    rmSync('policy.json'); rmSync('config', { recursive: true });
    const p2 = await step('plan', next); assert.equal(p2.code, 0, p2.out);
    assert.equal((await step('deploy', { ...next, DEPLOYER: 'casey' })).code, 1, 'it needs an approval of its own');
    assert.equal((await step('approve', { ...next, APPROVER: 'avery' })).code, 1, 'nor its author here');
    assert.equal((await step('approve', { ...next, APPROVER: 'blake' })).code, 0);
    const d2 = await step('deploy', { ...next, DEPLOYER: 'casey' }); assert.equal(d2.code, 0, d2.out);
    const value = (t: FakeTenant) => t.objects['TRANSFORM::Acme Git']?.object!.attributes.value;
    assert.deepEqual([value(env.prd), value(second)], ['for test', 'for production']);
    assert.equal(readFileSync('runs/last', 'utf8').trim(), 'CHG1-production');
    const back = await step('rollback', { ...next, DEPLOYER: 'casey', REASON: 'x', DELETE_ADDED: 'true' }); assert.equal(back.code, 0, back.out);
    assert.deepEqual([value(env.prd), value(second)], ['for test', undefined]);
  } finally { await second.stop(); }
});

test('a next stage the rules do not have stops there: it is never planned for the first tenant instead', { skip }, async () => {
  assert.equal((await step('plan', range())).code, 0);
  assert.equal((await step('approve', { APPROVER: 'blake' })).code, 0);
  assert.equal((await step('deploy', { DEPLOYER: 'casey' })).code, 0);
  const next = await step('plan', { TICKET: 'CHG1-production', PREVIOUS: 'CHG1', STAGE: 'production' });
  assert.equal(next.code, 1, next.out);
  assert.match(next.out, /no stage named "production"; they have target\./);
  assert.ok(!existsSync('runs/CHG1-production/plan.json'));
});

test('one tenant under a connection name of its own: planned and deployed there, never in the one called ISC_DST', { skip }, async () => {
  const other = new FakeTenant('acme-prod'); await other.start();
  try {
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, stages: [{ name: 'production', target_prefix: 'ISC_PRD' }], extras: { features: { git_deploy: true } } }));
    git('add', '.'); git('commit', '-qm', 'one stage');
    file('two'); git('add', '.'); git('commit', '-qm', 'a change');
    const prd = { ISC_PRD_TENANT: 'acme-prod', ISC_PRD_BASE_URL: other.baseUrl, ISC_PRD_CLIENT_ID: 'x', ISC_PRD_CLIENT_SECRET: 'y' };
    const without = await step('plan', range());
    assert.match(without.out, /The connection ISC_PRD is not complete: ISC_PRD_TENANT, ISC_PRD_CLIENT_ID, ISC_PRD_CLIENT_SECRET are missing\./);
    const p = await step('plan', { ...prd, ...range() });
    assert.equal(p.code, 0, p.out);
    assert.match(p.out, /Deployment plan CHG1 \S+ acme-prod/);
    assert.equal(readFileSync('runs/commit', 'utf8').trim(), git('rev-parse', 'HEAD'), 'the next pipeline starts from here');
    assert.equal((await step('approve', { ...prd, APPROVER: 'blake' })).code, 0);
    const d = await step('deploy', { ...prd, DEPLOYER: 'casey' }); assert.equal(d.code, 0, d.out);
    assert.deepEqual([env.prd.objects['TRANSFORM::Acme Git'], other.objects['TRANSFORM::Acme Git']?.object!.attributes.value], [undefined, 'two']);
    const back = await step('rollback', { ...prd, DEPLOYER: 'casey', REASON: 'x', DELETE_ADDED: 'true' }); assert.equal(back.code, 0, back.out);
    assert.equal(other.objects['TRANSFORM::Acme Git'], undefined);
  } finally { await other.stop(); }
});
