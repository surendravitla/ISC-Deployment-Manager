/**
 * SailPoint jobs that are slow, or that stop part-way: the app keeps following a slow job, the next attempt follows
 * the same job instead of starting another, and an import or Configuration Hub deploy that fails part-way can be
 * rolled back.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { Env, cli, planCHG1, setup } from './helpers';

let env: Env;
beforeEach(async () => {
  env = await setup();
  process.env.ISCDM_DATA_DIR = env.dir;
});
afterEach(async () => {
  delete process.env.ISCDM_JOB_USUAL_SECONDS;
  delete process.env.ISCDM_JOB_HARD_LIMIT_MINUTES;
  await env.stop();
});

const SPCONFIG = { deploy_via: 'spconfig' };
const HUB = { deploy_via: 'confighub', confighub_approval: 'ignore' };
const deployRecord = () => JSON.parse(readFileSync('runs/CHG1/deploy.json', 'utf8'));
const events = () => readFileSync('runs/CHG1/audit.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l).event as string);

test('an import slower than usual is followed until it finishes, not called timed out', async () => {
  await planCHG1(SPCONFIG);
  assert.equal(await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver'), 0);
  process.env.ISCDM_JOB_USUAL_SECONDS = '0';
  env.prd.slowPolls = 5;
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  assert.equal(deployRecord().deploy.status, 'COMPLETE');
});

test('past the hard limit the job is reported still running; the next attempt follows the same job', async () => {
  await planCHG1(SPCONFIG);
  assert.equal(await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver'), 0);
  process.env.ISCDM_JOB_USUAL_SECONDS = '0';
  process.env.ISCDM_JOB_HARD_LIMIT_MINUTES = '0';
  env.prd.slowPolls = 1000;
  const imports = env.prd.importCount;
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 75, 'try again later, not a failure');
  assert.ok(!existsSync('runs/CHG1/deploy.json'));
  assert.ok(events().includes('still-running'));
  assert.ok(!events().includes('deploy-failed'));
  const job = JSON.parse(readFileSync('runs/CHG1/sailpoint-job.json', 'utf8'));
  env.prd.finishJobs();
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  assert.equal(env.prd.importCount, imports + 1, 'imported once');
  assert.equal(deployRecord().deploy.jobId, job.jobId, 'the same job');
});

test('an import that stops part-way is recorded so it can be rolled back', async () => {
  await planCHG1(SPCONFIG);
  assert.equal(await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver'), 0);
  env.prd.importFailsAfter = 1;
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1);
  const d = deployRecord();
  assert.equal(d.deploy.status, 'PARTIAL');
  assert.equal(d.imported.length, 1);
  env.prd.importFailsAfter = null;
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1, 'no second deploy over a part-way one');
  assert.equal(await cli('rollback', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--reason', 'import stopped'), 0);
});

test('a Configuration Hub deploy that ends FAILED is recorded so it can be rolled back', async () => {
  await planCHG1(HUB);
  assert.equal(await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver'), 0);
  env.prd.deployFails = true;
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1);
  assert.equal(deployRecord().deploy.status, 'PARTIAL');
  assert.ok(events().includes('deploy-failed'));
  env.prd.deployFails = false;
  assert.equal(await cli('rollback', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--reason', 'deploy failed'), 0);
});
