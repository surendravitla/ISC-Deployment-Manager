/** A deploy that waits for a rate limit starts again by itself at the time given, unless Settings turn that off. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { decide, getDeployment, startDeploy, startPlan } from '../src/engine';
import { startJob, waitForJob } from '../src/jobs';
import { configureRateLimits, reserve } from '../src/ratelimit';
import { noteSurprise } from '../src/gate';
import { clearGroupCache } from '../src/roles';
import { Env, setup } from './helpers';
import { item } from '../src/testing/fakeTenant';
import { Run } from '../src/run';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const author = { name: 'test-author', identityId: 'id-test-author' };
const approver = { name: 'test-approver', identityId: 'id-test-approver' };
const deployer = { name: 'test-deployer', identityId: 'id-test-deployer' };
// One deploy per 3 seconds, so the wait is short enough to watch.
const QUICK = { confighub_deploys: { per: 1, minutes: 0.05 } };

function policy(extra: object = {}): void {
  writeFileSync(o().policyPath, JSON.stringify({
    deploy_via: 'confighub', confighub_approval: 'ignore', rate_limits: QUICK,
    checks: { verify_wait_seconds: 0, import_preview: false },
    roles: { approvers: { groups: ['Deployment Approvers'] }, deployers: { groups: ['Deployment Operators'] }, authors: { users: ['test-author'] } },
    ...extra,
  }));
}

beforeEach(async () => {
  env = await setup();
  clearGroupCache();
  env.prd.groups['Deployment Approvers'] = { id: 'wg1', members: [{ id: 'id-test-approver', name: 'Acme Approver' }] };
  env.prd.groups['Deployment Operators'] = { id: 'wg2', members: [{ id: 'id-test-deployer', name: 'Acme Deployer' }] };
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  // Waits are never sat out inside the call here: the step stops and says when.
  configureRateLimits({ maxWaitSeconds: 0 });
});
afterEach(async () => {
  configureRateLimits({ maxWaitSeconds: 90 });
  await env.stop();
});

async function approvedPlan(): Promise<string> {
  const job = await startPlan(o(), author, { ticket: 'CHG31', title: 'Resume', keys: ['TRANSFORM::New Transform'], canaries: [] });
  const done = await waitForJob(o().dataDir, job.id);
  assert.equal(done.status, 'succeeded', done.error);
  await decide(o(), job.deploymentId, approver, 'approve');
  return job.deploymentId;
}
const names = async (id: string) => (await getDeployment(o(), id, deployer)).events.map((e) => (e as { event: string }).event);

test('a deploy held by the allowance starts again by itself and finishes', async () => {
  policy();
  const id = await approvedPlan();
  configureRateLimits({ dir: o().dataDir, limits: QUICK });
  await reserve('acme', 'confighub_deploys'); // someone else just used the allowance
  const first = await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
  assert.equal(first.status, 'waiting');
  assert.match(first.wait!.message, /^Settings keep this app to 1 deploy per 0\.05 minutes on acme \(ISC allows 5 per 10\)\./);
  const d = await getDeployment(o(), id, deployer);
  assert.equal(d.waiting?.resumes, true);
  assert.ok((await names(id)).includes('resume-scheduled'));
  assert.ok(!(await names(id)).includes('uploaded'), 'nothing sent while waiting');

  for (let i = 0; i < 200 && !(await names(id)).includes('deployed'); i++) await new Promise((r) => setTimeout(r, 100));
  const after = await names(id);
  assert.ok(after.includes('resumed-automatically'), after.join(', '));
  assert.ok(after.includes('deployed'), after.join(', '));
  assert.equal((await getDeployment(o(), id, deployer)).waiting, null, 'the wait is no longer shown');
});

test('a deploy whose time has come while another one writes to the tenant goes on after it', async () => {
  process.env.ISCDM_BUSY_RETRY_SECONDS = '1';
  try {
    policy();
    const id = await approvedPlan();
    configureRateLimits({ dir: o().dataDir, limits: QUICK });
    await reserve('acme', 'confighub_deploys');
    const first = await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
    assert.equal(first.status, 'waiting');
    let done = () => {};
    const other = startJob(o().dataDir, 'rollback', 'OTHER', 'test-deployer', () => new Promise<void>((r) => { done = r; }), undefined, 'acme');
    await new Promise((r) => setTimeout(r, Math.max(0, Date.parse(first.wait!.until) + 7000 - Date.now())));
    assert.ok(!(await names(id)).some((e) => e === 'resume-skipped' || e === 'resumed-automatically'), 'still trying');
    done();
    await waitForJob(o().dataDir, other.id);
    for (let i = 0; i < 200 && !(await names(id)).includes('deployed'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok((await names(id)).includes('deployed'));
  } finally { delete process.env.ISCDM_BUSY_RETRY_SECONDS; }
});

test('with "start again by itself" off, the deploy waits for a person', async () => {
  policy({ resume_after_wait: false });
  const id = await approvedPlan();
  configureRateLimits({ dir: o().dataDir, limits: QUICK });
  await reserve('acme', 'confighub_deploys');
  const first = await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
  assert.equal(first.status, 'waiting');
  assert.equal((await getDeployment(o(), id, deployer)).waiting?.resumes, false);
  await new Promise((r) => setTimeout(r, 9000));
  assert.ok(!(await names(id)).includes('deployed'));
  assert.ok(!(await names(id)).includes('resume-scheduled'));
});

test('the plan for a Configuration Hub deploy shows one upload and one deploy, not SailPoint\'s import', async () => {
  policy();
  const id = await approvedPlan();
  const cv = (await getDeployment(o(), id, deployer)).plan.coverage!;
  assert.equal(cv.order[0].label, 'Configuration Hub: one upload and one deploy for all of these');
  assert.equal(cv.shownRoutes['TRANSFORM::New Transform'], 'confighub');
});

test('a plan stopped by a rate limit on search starts again by itself and is planned', async () => {
  policy({ deploy_via: 'auto' });
  configureRateLimits({ dir: o().dataDir, limits: QUICK });
  // As on a real tenant during a large plan: SailPoint refused searches, and the app learned to keep to fewer.
  // Here it keeps to 10 searches per 6 seconds, and they were just used.
  const ev = { at: new Date().toISOString(), status: 429, call: 'POST /search/v1', message: 'Rate Limit Exceeded' };
  await noteSurprise('acme', 'call:POST /search/v1', ev as any, { per: 10, minutes: 0.1 });
  // Use the allowance up (it may already be lower after earlier refusals in the same run).
  for (let i = 0; i < 10; i++) { try { await reserve('acme', 'call:POST /search/v1' as any); } catch { break; } }
  env.prd.addIdentity('u9', 'Acme Owner 9', 'Employees', { name: 'Acme Owner 9' });
  // An access profile whose owner is looked up in the target: the plan has to search.
  const owner = { type: 'IDENTITY', id: 'SBX-9', name: 'Acme Owner 9' };
  env.sbx.add(item('ACCESS_PROFILE', 'ZZ Wait AP', { description: 'x', enabled: true, requestable: true, owner, source: { type: 'SOURCE', id: 'SBX-HR', name: 'HR' }, entitlements: [] }));
  const job = await startPlan(o(), author, { ticket: 'CHG32', title: 'Plan wait', keys: ['ACCESS_PROFILE::ZZ Wait AP'], canaries: [] });
  const first = await waitForJob(o().dataDir, job.id);
  assert.equal(first.status, 'waiting', `${first.error} searches: ${env.prd.searches.length}`);
  const run = new Run(join(o().runsDir, job.deploymentId));
  assert.ok(run.events().some((e) => e.event === 'plan-waiting'));
  assert.ok(run.events().some((e) => e.event === 'resume-scheduled'));
  for (let i = 0; i < 400 && !run.has('plan.json'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(run.has('plan.json'), `planned after the wait: ${JSON.stringify(run.events().map((e) => [e.event, (e as any).message ?? (e as any).reason ?? '']))}`);
  assert.ok(run.events().some((e) => e.event === 'resumed-automatically'));
});

test('a step that keeps running into the limit is started again by itself 3 times, then left for a person', async () => {
  policy({ deploy_via: 'auto' });
  configureRateLimits({ dir: o().dataDir, limits: QUICK });
  // 1 search per 3 seconds and the plan needs several: every start runs into the limit again.
  const ev = { at: new Date().toISOString(), status: 429, call: 'POST /search/v1', message: 'Rate Limit Exceeded' };
  await noteSurprise('acme', 'call:POST /search/v1', ev as any, { per: 1, minutes: 0.05 });
  try { await reserve('acme', 'call:POST /search/v1' as any); } catch { /* already used up */ }
  const owner = { type: 'IDENTITY', id: 'SBX-9', name: 'Acme Owner 9' };
  env.sbx.add(item('ACCESS_PROFILE', 'ZZ Loop AP', { description: 'x', enabled: true, requestable: true, owner, source: { type: 'SOURCE', id: 'SBX-HR', name: 'HR' }, entitlements: [{ type: 'ENTITLEMENT', id: 'SBX-E1', name: 'VPN' }] }));
  env.prd.entitlements.push({ id: 'PRD-E1', name: 'VPN', source: 'HR' });
  const job = await startPlan(o(), author, { ticket: 'CHG33', title: 'Loop', keys: ['ACCESS_PROFILE::ZZ Loop AP'], canaries: [] });
  await waitForJob(o().dataDir, job.id);
  const run = new Run(join(o().runsDir, job.deploymentId));
  for (let i = 0; i < 600 && !run.events().some((e) => e.event === 'resume-skipped'); i++) await new Promise((r) => setTimeout(r, 100));
  const names = run.events().map((e) => e.event);
  assert.equal(names.filter((e) => e === 'resumed-automatically').length, 3, names.join(', '));
  assert.ok(names.includes('resume-skipped'));
  assert.ok(!run.has('plan.json'));
});
