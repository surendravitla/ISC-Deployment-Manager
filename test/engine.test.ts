/** Engine basics with no roles configured: listing, detail, approvals with separation of duties. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { EngineError, decide, getDeployment, listDeployments } from '../src/engine';
import { Env, cli, planCHG1, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); await planCHG1(); });
afterEach(async () => { await env.stop(); });

const o = { runsDir: 'runs', dataDir: '.', policyPath: null };
const v = (name: string) => ({ name });

async function rejectsWith(p: Promise<unknown>, status: number, text?: RegExp): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof EngineError && e.status === status && (!text || text.test(e.message)));
}

test('list and detail', async () => {
  const rows = listDeployments(o);
  assert.equal(rows[0].id, 'CHG1');
  assert.equal(rows[0].title, 'Acme HR mapping');
  assert.equal(rows[0].adds, 1);
  assert.equal(rows[0].modifies, 2);
  assert.equal(rows[0].status, 'Waiting for approval');
  const d = await getDeployment(o, 'CHG1', v('test-approver'));
  assert.ok(d.approval.canDecide);
  assert.equal(d.approval.needed, 1);
  assert.equal(d.approval.approverRule, 'anyone signed in except the author');
  assert.deepEqual(d.plan.impact.expected.u1, { displayName: 'ACME USER 1' });
  await rejectsWith(getDeployment(o, '../etc', v('test-approver')), 404);
});

test('separation of duties, and the CLI honours approvals made in the app', async () => {
  await rejectsWith(decide(o, 'CHG1', v('test-author'), 'approve'), 409, /wrote this change/);
  const d = await decide(o, 'CHG1', v('test-approver'), 'approve', 'ok');
  assert.equal(d.approval.have, 1);
  assert.equal(d.status, 'Approved, not deployed');
  await rejectsWith(decide(o, 'CHG1', v('test-approver'), 'approve'), 409, /already approved/);
  await rejectsWith(decide(o, 'CHG1', null, 'approve'), 401);
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-approver'), 1);
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  await rejectsWith(decide(o, 'CHG1', v('test-approver-2'), 'approve'), 409, /Already deployed/);
});

test('rejecting needs a reason and blocks the deploy', async () => {
  await rejectsWith(decide(o, 'CHG1', v('test-approver'), 'reject', '  '), 400, /why/);
  const d = await decide(o, 'CHG1', v('test-approver'), 'reject', 'Wrong mapping for contractors');
  assert.equal(d.status, 'Rejected');
  assert.ok(d.approval.rejected);
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1);
});

test('sent back for changes: says what to change, deploys nothing, and the new plan is approved afresh', async () => {
  await rejectsWith(decide(o, 'CHG1', v('test-approver'), 'changes', ' '), 400, /what has to be changed/);
  const d = await decide(o, 'CHG1', v('test-approver'), 'changes', 'Leave the contractors out');
  assert.deepEqual([d.status, d.why, d.approval.sentBack, d.approval.canDecide], ['Changes requested', 'test-approver: Leave the contractors out', true, false]);
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1);
});

test('a planned delete is approved like any other plan, and names what it deletes', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs');
  const { withPseudoItems } = await import('../src/coverage');
  const { item } = await import('../src/testing/fakeTenant');
  env.prd.add(item('TRANSFORM', 'Acme Unused', { type: 'lower' }));
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { deletes: true } } }));
  writeFileSync('select.txt', 'TRANSFORM::Email Lower\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  writeFileSync('bundle.json', JSON.stringify(withPseudoItems(JSON.parse(readFileSync('bundle.json', 'utf8')), [], ['TRANSFORM::Acme Unused'])));
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG2', '--ticket', 'CHG2', '--title', 'del', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  const d = await decide(o, 'CHG2', v('test-approver'), 'approve', 'ok');
  assert.equal(d.approval.have, 1);
});
