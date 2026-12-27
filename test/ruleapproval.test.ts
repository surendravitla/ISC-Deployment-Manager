/** Connector rules that SailPoint holds for an approval of its own. */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { compareForDeploy } from '../src/drift';
import { forgetCalls, sharedDir } from '../src/ratelimit';
import { status } from '../src/report';
import { RuleState } from '../src/ruleapproval';
import { Run } from '../src/run';
import { IscClient } from '../src/client';
import { checkRunRules } from '../src/ruleapproval';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => {
  env = await setup();
  env.prd.ext.holdRules = true;
  mkdirSync('config/connector-rule', { recursive: true });
  writeFileSync('config/connector-rule/acme.json', JSON.stringify({ type: 'CONNECTOR_RULE', name: 'Acme Rule', object: { name: 'Acme Rule', type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script: 'return null;' } } }));
  writeFileSync('changed.txt', 'config/connector-rule/acme.json');
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true } }, checks: { verify_wait_seconds: 0 } }));
  process.env.ISCDM_POLICY = 'policy.json';
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
});
afterEach(async () => { await env.stop(); });

/** The allowances are free again. */
const later = () => { const dir = sharedDir(); if (dir) rmSync(join(dir, 'rate-limits.json'), { force: true }); forgetCalls(); };
const ship = async (id: string) => {
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', `runs/${id}`, '--ticket', id, '--author', 'test-author'), 0);
  assert.equal(await cli('approve', '--run', `runs/${id}`, '--approver', 'test-approver'), 0);
  assert.equal(await cli('apply', '--run', `runs/${id}`, '--actor', 'test-deployer'), 0);
  assert.equal(await cli('verify', '--run', `runs/${id}`, '--actor', 'test-deployer'), 0);
  return new Run(`runs/${id}`);
};
const kept = (run: Run) => run.load<RuleState[]>('rule-approvals.json')[0];

test('a new rule waits for approval in SailPoint: not called deployed until it is live', async () => {
  const run = await ship('R1');
  assert.equal(kept(run).state, 'waiting');
  assert.deepEqual(status(run), ['Deployed, waiting for a rule approval in SailPoint', 'warn']);
  const target = IscClient.fromEnv('ISC_DST');
  const [id, draft] = [...env.prd.ext.ruleDrafts.entries()][0];
  env.prd.ext.ruleDrafts.clear();
  env.prd.add(item('CONNECTOR_RULE', 'Acme Rule', draft.body, id));
  await checkRunRules(run, target, 'test');
  assert.equal(kept(run).state, 'live');
  assert.equal(status(run)[0], 'Deployed and verified');
});

test('a rule refused in SailPoint is said, with who and why', async () => {
  const run = await ship('R2');
  const d = [...env.prd.ext.ruleDrafts.values()][0];
  Object.assign(d, { status: 'APPROVAL_REJECTED', by: 'Acme Admin', comment: 'Not this one' });
  await checkRunRules(run, IscClient.fromEnv('ISC_DST'), 'test');
  assert.deepEqual([kept(run).state, kept(run).by, kept(run).comment], ['refused', 'Acme Admin', 'Not this one']);
  assert.deepEqual(status(run), ['Deployed, but a rule is not live', 'bad']);
});

test('a rollback says when a rule still waits, since it would appear once approved', async () => {
  const run = await ship('R3');
  assert.equal(await cli('rollback', '--run', 'runs/R3', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 1, 'something is left to do by hand');
  const r = run.load<{ deleted: string[]; deleteFailed: { key: string; reason: string }[] }>('rollback.json');
  assert.deepEqual(r.deleted, []);
  assert.match(r.deleteFailed[0].reason, /still waits for approval/);
});

test('only the fields a file in Git holds count as a change to a password policy', () => {
  const r = compareForDeploy({ 'PASSWORD_POLICY::A': { name: 'A', minLength: 14 } }, { 'PASSWORD_POLICY::A': { name: 'A', minLength: 12, minUpper: 0, useDictionary: false } });
  assert.deepEqual(r.changed['PASSWORD_POLICY::A'].map((c) => c.path), ['minLength']);
  assert.deepEqual(r.stays['PASSWORD_POLICY::A'], ['minUpper', 'useDictionary']);
});

test('what a deployment leaves as the target has it is information: the plan can be approved', async () => {
  mkdirSync('config/password-policy', { recursive: true });
  writeFileSync('config/password-policy/acme.json', JSON.stringify({ type: 'PASSWORD_POLICY', name: 'Acme Policy', object: { name: 'Acme Policy', minLength: 14 } }));
  env.prd.add(item('PASSWORD_POLICY', 'Acme Policy', { name: 'Acme Policy', minLength: 12, minUpper: 0 }));
  writeFileSync('changed.txt', 'config/password-policy/acme.json');
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true, password_policies: true } }, checks: { verify_wait_seconds: 0 } }));
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/K1', '--ticket', 'K1', '--author', 'test-author'), 0);
  const p = new Run('runs/K1').load<{ warnings: string[]; kept: string[] }>('plan.json');
  assert.deepEqual(p.warnings, []);
  assert.match(p.kept[0], /minUpper/);
  assert.equal(await cli('approve', '--run', 'runs/K1', '--approver', 'test-approver'), 0);
});

test('12 rules from Git: the plan says it waits; 10 are written, the deploy pauses and carries on with the last 2', async () => {
  env.prd.ext.holdRules = false;
  later();
  const files = Array.from({ length: 12 }, (_, i) => `config/connector-rule/r${i}.json`);
  files.forEach((f, i) => writeFileSync(f, JSON.stringify({ type: 'CONNECTOR_RULE', name: `Acme R${i}`, object: { name: `Acme R${i}`, type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script: 'return null;' } } })));
  writeFileSync('changed.txt', files.join('\n'));
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/L12', '--ticket', 'L12', '--author', 'test-author'), 0);
  const run = new Run('runs/L12');
  assert.match(run.load<{ cautions: { text: string }[] }>('plan.json').cautions.map((c) => c.text).join(' '), /12 calls of a kind SailPoint limits to 10 per 20 minutes .* about 20 minutes/);
  assert.equal(await cli('approve', '--run', 'runs/L12', '--approver', 'test-approver'), 0);
  const mine = () => Object.keys(env.prd.objects).filter((k) => k.startsWith('CONNECTOR_RULE::Acme R')).length;
  assert.notEqual(await cli('apply', '--run', 'runs/L12', '--actor', 'test-deployer'), 0);
  assert.equal(mine(), 10);
  assert.equal(status(run)[0], 'Deploy paused part-way');
  // 20 minutes later.
  later();
  assert.equal(await cli('apply', '--run', 'runs/L12', '--actor', 'test-deployer'), 0);
  assert.equal(mine(), 12);
  assert.equal(env.prd.writes.filter((w) => w.op === 'create' && w.key.startsWith('CONNECTOR_RULE::Acme R')).length, 12, 'none written twice');
});

test('12 connector rules: 10 are sent, the deploy pauses, and carries on though none of them is live yet', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `Acme Rule ${String(i).padStart(2, '0')}`);
  names.forEach((name, i) => writeFileSync(`config/connector-rule/r${i}.json`, JSON.stringify({ type: 'CONNECTOR_RULE', name, object: { name, type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script: 'return null;' } } })));
  writeFileSync('changed.txt', names.map((_, i) => `config/connector-rule/r${i}.json`).join('\n'));
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/R12', '--ticket', 'R12', '--author', 'test-author'), 0);
  assert.equal(await cli('approve', '--run', 'runs/R12', '--approver', 'test-approver'), 0);
  const go = () => cli('apply', '--run', 'runs/R12', '--actor', 'test-deployer');
  later();
  assert.notEqual(await go(), 0);
  assert.equal(env.prd.ext.ruleDrafts.size, 10);
  later();
  assert.equal(await go(), 0);
  assert.deepEqual([...env.prd.ext.ruleDrafts.values()].map((d: any) => d.body.name).sort(), names, 'each one once');
  assert.equal(await cli('verify', '--run', 'runs/R12', '--actor', 'test-deployer'), 0);
  assert.equal(status(new Run('runs/R12'))[0], 'Deployed, waiting for a rule approval in SailPoint');
});
