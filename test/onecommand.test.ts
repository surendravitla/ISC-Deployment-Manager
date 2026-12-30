/** "iscdm deploy": plan, ask, deploy and check in one go, and what it doesn't skip. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { main } from '../src/cli';
import { Env, setup } from './helpers';

let env: Env;
let said: string[] = [];
const run = (...argv: string[]) => { said = []; return main(argv, (x) => said.push(String(x)), (x) => said.push(String(x))); };
const all = () => said.join('\n');
beforeEach(async () => {
  env = await setup();
  process.env.ISCDM_RUNS = join(env.dir, 'kept'); process.env.ISCDM_POLICY = 'policy.json'; process.env.ISCDM_ACTOR = 'acme.user';
  mkdirSync('config/transform', { recursive: true });
  writeFileSync('config/transform/Acme One.json', JSON.stringify({ type: 'TRANSFORM', name: 'Acme One', object: { name: 'Acme One', type: 'lower', attributes: {} } }));
});
afterEach(async () => { for (const k of ['ISCDM_RUNS', 'ISCDM_POLICY', 'ISCDM_ACTOR']) delete process.env[k]; await env.stop(); });
const policy = (min_approvals: number) => writeFileSync('policy.json', JSON.stringify({ min_approvals, checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true } } }));

test('without a needed approval: planned, deployed and checked, found again by its ticket and rolled back', async () => {
  policy(0);
  assert.equal(await run('deploy', '--ticket', 'CHG1', '--folder', 'config'), 1, all());
  assert.match(all(), /Nobody can answer .*--run CHG1 --yes/s);
  assert.equal(env.prd.objects['TRANSFORM::Acme One'], undefined);
  assert.equal(await run('deploy', '--run', 'CHG1', '--yes'), 0, all());
  assert.ok(env.prd.objects['TRANSFORM::Acme One'] && existsSync('kept/CHG1/deploy.json'));
  assert.match(all(), /Deployed and checked/);
  assert.equal(await run('deploy', '--ticket', 'CHG1', '--folder', 'config', '--yes'), 1);
  assert.match(all(), /CHG1 was deployed already/);
  assert.equal(await run('deploy', '--ticket', 'CHG2', '--folder', 'config', '--yes'), 0);
  assert.match(all(), /Nothing to deploy/);
  // Started in another folder, the ticket alone is enough.
  assert.equal(await run('rollback', '--run', 'CHG1', '--actor', 'acme.user', '--reason', 'test', '--delete-added'), 0, all());
  assert.equal(env.prd.objects['TRANSFORM::Acme One'], undefined);
});

test('where the policy asks for an approval it stops, also with --yes, and goes on after it', async () => {
  policy(1);
  assert.equal(await run('deploy', '--ticket', 'CHG3', '--folder', 'config', '--yes'), 76, all());
  assert.match(all(), /Nothing has been deployed.*approve --run CHG3/s);
  assert.equal(await run('deploy', '--run', 'CHG3', '--yes'), 76);
  assert.equal(env.prd.objects['TRANSFORM::Acme One'], undefined);
  assert.equal(await run('approve', '--run', 'CHG3', '--approver', 'acme.other'), 0, all());
  assert.equal(await run('deploy', '--run', 'CHG3', '--yes'), 0, all());
  assert.ok(env.prd.objects['TRANSFORM::Acme One']);
});

test('from the sandbox, a blocked plan ends it', async () => {
  policy(0);
  writeFileSync('one.txt', 'TRANSFORM::New Transform\n');
  assert.equal(await run('deploy', '--ticket', 'CHG4', '--select', 'one.txt', '--yes'), 0, all());
  assert.ok(env.prd.objects['TRANSFORM::New Transform']);
  writeFileSync('config/transform/Acme Two.json', JSON.stringify({ type: 'TRANSFORM', name: 'Acme Two', object: { name: 'Acme Two', type: 'static', attributes: { value: '%%NOT_FILLED%%' } } }));
  assert.equal(await run('deploy', '--ticket', 'CHG5', '--folder', 'config', '--yes'), 1);
  assert.ok(!env.prd.objects['TRANSFORM::Acme Two'] && !existsSync('kept/CHG5/deploy.json'));
});
