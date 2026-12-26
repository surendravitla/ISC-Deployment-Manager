/** Full deployment lifecycle against two simulated tenants over HTTP, through the real CLI and SailPoint's SDK. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { item } from '../src/testing/fakeTenant';
import { Run } from '../src/run';
import { Env, cli, planCHG1, profileCfg, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

test('happy path: plan, separation of duties, apply, verify, report', async () => {
  const { prd } = env;
  await planCHG1();
  const plan = json('runs/CHG1/plan.json');
  assert.deepEqual(plan.adds, ['TRANSFORM::New Transform']);
  assert.deepEqual(Object.keys(plan.modifies).sort(), ['IDENTITY_PROFILE::Employees', 'SOURCE::HR']);
  // identity impact predicted on production data, with the HR source id re-pointed to production
  assert.deepEqual(plan.impact.expected, { u1: { displayName: 'ACME USER 1' }, u2: { displayName: 'ACME USER 2' } });

  assert.equal(await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-author'), 0); // self-approval doesn't count
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1);
  assert.equal(await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver'), 0);
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-approver'), 1); // approver can't deploy
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);

  assert.equal(prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 500);
  assert.equal(prd.objects['SOURCE::HR'].self!.id, 'PRD-HR'); // production id kept
  assert.ok('SOURCE::AD' in prd.objects); // never deleted

  assert.equal(await cli('verify', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--wait', '0'), 0);
  const v = json('runs/CHG1/verify.json');
  assert.ok(v.passed);
  assert.equal(Object.keys(v.expectedChanges).length, 2);
  assert.deepEqual(v.unexpectedChanges, {});

  assert.equal(await cli('report', '--run', 'runs/CHG1'), 0);
  const html = readFileSync('runs/CHG1/report.html', 'utf8');
  assert.match(html, /Deployed and verified/);
  assert.match(html, /ACME USER 1/);
  assert.match(html, /test-deployer/);
});

test('a bundle changed after approval is refused', async () => {
  await planCHG1();
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  // Someone edits the bundle after approval (sealed or not, the approval covers its hash).
  const b = new Run('runs/CHG1').load('bundle.json');
  b.objects[0].object.sneaky = true;
  writeFileSync('runs/CHG1/bundle.json', JSON.stringify(b));
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1);
});

test('a pending Config Hub draft approval blocks the deploy until approved', async () => {
  const { prd } = env;
  prd.draftApprovalStatus = 'PENDING_APPROVAL';
  await planCHG1({ deploy_via: 'confighub', confighub_approval: 'auto' });
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1);
  const draftId = Object.keys(prd.drafts)[0];
  prd.drafts[draftId].approvalStatus = 'APPROVED'; // someone approves it in Config Hub
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--draft-id', draftId), 0);
});

test('a failed verification rolls back automatically', async () => {
  const { prd } = env;
  prd.breakOnDeploy = 'HR';
  await planCHG1({ auto_rollback: true });
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  assert.equal(await cli('verify', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--wait', '0'), 3);
  const rb = json('runs/CHG1/rollback.json');
  assert.equal(prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 100); // restored
  assert.deepEqual(prd.objects['IDENTITY_PROFILE::Employees'].object!.identityAttributeConfig, profileCfg('lower'));
  assert.deepEqual(rb.manualCleanup, ['TRANSFORM::New Transform']);
  assert.ok('TRANSFORM::New Transform' in prd.objects); // needs deleting by hand
  await cli('report', '--run', 'runs/CHG1');
  assert.match(readFileSync('runs/CHG1/report.html', 'utf8'), /Delete these by hand/);
});

test('a Non-Employee source blocks the plan and the deploy', async () => {
  const { sbx } = env;
  sbx.add(item('SOURCE', 'Contractors', { type: 'Non-Employee' }));
  appendFileSync('select.txt', 'SOURCE::Contractors\n');
  await cli('export', '--out', 'bundle.json', '--select', 'select.txt');
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG2', '--ticket', 'CHG2', '--author', 'test-author'), 1);
  await cli('approve', '--run', 'runs/CHG2', '--approver', 'test-approver');
  assert.equal(await cli('apply', '--run', 'runs/CHG2', '--actor', 'test-deployer'), 1);
});
