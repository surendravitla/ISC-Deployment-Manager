/** A deploy that waits for a rate limit starts again by itself at the time given, unless Settings turn that off. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { decide, getDeployment, listDeployments, startDeploy, startPlan, startRollback } from '../src/engine';
import { startJob, waitForJob } from '../src/jobs';
import { configureRateLimits, noteRefused, reserve } from '../src/ratelimit';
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
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },
    deploy_via: 'confighub', confighub_approval: 'ignore', rate_limits: QUICK,
    checks: { verify_wait_seconds: 0, import_preview: false, config_check_after_deploy: false },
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
  assert.match(first.wait!.message, /^Settings keep this app to 1 deploy per 0\.05 minutes on acme \(SailPoint allows 5 per 10\)\./);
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
  env.sbx.add(item('ACCESS_PROFILE', 'ZZ Wait AP', { description: 'x', enabled: false, requestable: false, owner, source: { type: 'SOURCE', id: 'SBX-HR', name: 'HR' }, entitlements: [] }));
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

test('a rollback that may not delete more for now continues by itself and deletes the rest', async () => {
  policy({ deploy_via: 'auto' });
  for (const n of ['Acme One', 'Acme Two', 'Acme Three']) env.sbx.add(item('ROLE', n, { description: 'x', owner: { type: 'IDENTITY', name: 'Acme User 1', id: 'SBX-U1' } }));
  const keys = ['ROLE::Acme One', 'ROLE::Acme Two', 'ROLE::Acme Three'];
  const job = await startPlan(o(), author, { ticket: 'CHG40', title: 'Roles', keys, canaries: [] });
  const planned = await waitForJob(o().dataDir, job.id);
  assert.equal(planned.status, 'succeeded', planned.error);
  const id = job.deploymentId;
  await decide(o(), id, approver, 'approve');
  const dep = await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
  assert.equal(dep.status, 'succeeded', dep.error);
  keys.forEach((k, i) => { env.prd.objects[k].self!.id = `2c9180867a7c4f3b017a7c4f3b01${1000 + i}`; });
  // SailPoint refused such a call a moment ago, and takes them again in 2 seconds.
  await noteRefused('acme', 'call:DELETE /roles/v1/{id}' as any, new Date(Date.now() + 2000), false);
  const back = await waitForJob(o().dataDir, (await startRollback(o(), id, deployer, 'test', true)).id);
  assert.equal(back.status, 'succeeded', back.error);
  const d = await getDeployment(o(), id, deployer);
  assert.equal(d.actions.leftToDelete.length, 3);
  assert.equal(d.actions.goesOnDeleting, true);
  assert.ok((d.rollback as any).deleteWaitsUntil);
  assert.equal(env.prd.calls.filter((c) => c.startsWith('DELETE /roles/v1/')).length, 0, 'nothing is asked for before that');
  for (let i = 0; i < 120 && (await getDeployment(o(), id, deployer)).actions.leftToDelete.length; i++) await new Promise((r) => setTimeout(r, 100));
  const after = await getDeployment(o(), id, deployer);
  assert.deepEqual(after.actions.leftToDelete, []);
  assert.equal(after.actions.goesOnDeleting, false);
  assert.equal((after.rollback as any).deleteWaitsUntil, undefined);
  for (const k of keys) assert.ok(!(k in env.prd.objects), k);
});

test('a rollback whose identity profile SailPoint holds goes on by itself, and the list says what is left', async () => {
  policy({ deploy_via: 'auto' });
  const { useSourceRetrySeconds } = await import('../src/cleanup');
  env.sbx.add(item('IDENTITY_PROFILE', 'Acme Busy People', { authoritativeSource: { type: 'SOURCE', name: 'Acme Feed', id: 'SBX-FEED' } }));
  env.sbx.add(item('SOURCE', 'Acme Feed', { description: 'x' }, 'SBX-FEED')); env.prd.add(item('SOURCE', 'Acme Feed', { description: 'x' }, 'PRD-FEED'));
  const key = 'IDENTITY_PROFILE::Acme Busy People';
  const job = await startPlan(o(), author, { ticket: 'CHG41', title: 'Profile', keys: [key], canaries: [] });
  const planned = await waitForJob(o().dataDir, job.id);
  assert.equal(planned.status, 'succeeded', planned.error);
  const id = job.deploymentId;
  await decide(o(), id, approver, 'approve');
  const dep = await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
  assert.equal(dep.status, 'succeeded', dep.error);
  useSourceRetrySeconds(0); env.prd.profileBusy = 50;
  try {
    const back = await waitForJob(o().dataDir, (await startRollback(o(), id, deployer, 'test', true)).id);
    assert.equal(back.status, 'succeeded', back.error);
    const d = await getDeployment(o(), id, deployer);
    assert.equal(d.actions.goesOnDeleting, true);
    assert.ok(Date.parse((d.rollback as any).deleteWaitsUntil) > Date.now() + 60_000);
    const row = listDeployments(o()).find((x: any) => x.id === id) as any;
    assert.match(row.why, /^1 object this deployment added is still there: .*Acme Busy People.*The app tries again by itself\./);
  } finally { useSourceRetrySeconds(10); env.prd.profileBusy = 0; }
});

/** Every call to the target that fits is done and its answer lost, or refused with a server error, up to `times`. */
function meddle(fits: RegExp, how: 'lost' | 500, times = 1): () => void {
  const srv = (env.prd as any).server, old = srv.listeners('request');
  srv.removeAllListeners('request');
  srv.on('request', (q: any, r: any) => {
    if (times > 0 && fits.test(`${q.method} ${q.url}`)) {
      times--;
      if (how === 500) { r.writeHead(500, { 'content-type': 'application/json' }); return r.end('{"detailCode":"500.0"}'); }
      r.write = () => true; r.end = () => { q.socket.destroy(); return r; };
    }
    for (const l of old) l.call(srv, q, r);
  });
  return () => { srv.removeAllListeners('request'); for (const l of old) srv.on('request', l); };
}
const askFlow = () => item('WORKFLOW', 'Acme Ask', { name: 'Acme Ask', enabled: true, owner: { type: 'IDENTITY', name: 'Acme User 1', id: 'SBX-U1' },
  trigger: { type: 'EVENT', attributes: { id: 'idn:interactive-process-launched', 'filter.$': "$[?(@.workflowId == '11111111-1111-4111-8111-000000000009')]" } }, definition: { start: 'End', steps: { End: { type: 'success' } } } }, '11111111-1111-4111-8111-000000000009');

test('the answer to creating a workflow is lost: resumed, it is switched on and has its launcher, and a rollback takes both away', async () => {
  policy({ deploy_via: 'auto', extras: { features: { workflow_route: true, workflow_launchers: true } } });
  env.sbx.add(askFlow());
  const job = await startPlan(o(), author, { ticket: 'CHG42', title: 'Flow', keys: ['WORKFLOW::Acme Ask'], canaries: [] });
  assert.equal((await waitForJob(o().dataDir, job.id)).status, 'succeeded');
  const id = job.deploymentId, made = () => env.prd.objects['WORKFLOW::Acme Ask'], launchers = () => (env.prd as any).ext.launchers as any[];
  await decide(o(), id, approver, 'approve');
  const undo = meddle(/^POST \/workflows\/v1/, 'lost');
  await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
  undo();
  assert.ok(made()); assert.equal(launchers().length, 0);
  assert.equal((await getDeployment(o(), id, deployer)).status, 'Deploy paused part-way');
  const dep = await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
  assert.equal(dep.status, 'succeeded', dep.error);
  assert.equal(made().object!.enabled, true);
  assert.deepEqual(launchers().map((l) => l.reference.id), [made().self!.id]);
  // The launchers can't be read for a moment: the workflow is not deleted without them.
  (new Run(join(o().runsDir, id))).save('launchers-created.json', []);
  const again = meddle(/^GET \/launchers\/v1/, 500, 40);
  await waitForJob(o().dataDir, (await startRollback(o(), id, deployer, 'test', true)).id);
  again();
  assert.ok(made(), 'it waits for its launchers');
  assert.deepEqual((await getDeployment(o(), id, deployer)).actions.leftToDelete.length, 1);
});

test('a connection test that never reached SailPoint is sent again before the source counts as failing', async () => {
  const { checkSources } = await import('../src/sanity'), { IscClient } = await import('../src/client');
  env.prd.add(item('SOURCE', 'Acme Feed', { description: 'x' }, 'P-F'));
  const target = new IscClient({ name: 'acme', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' });
  let undo = meddle(/check-connection/, 'lost', 2);
  assert.deepEqual((await checkSources(target, ['Acme Feed'])).map((x) => x.ok), [true]);
  undo(); undo = meddle(/check-connection/, 500, 20);
  assert.deepEqual((await checkSources(target, ['Acme Feed'])).map((x) => x.ok), [false]);
  undo();
  env.prd.asleep.add('Acme Feed'); // a connector in the cloud that has to wake up first
  assert.deepEqual((await checkSources(target, ['Acme Feed'])).map((x) => x.ok), [true]);
});

test('two apps make the same object at the same moment: the second one does not take it for its own', async () => {
  policy({ deploy_via: 'auto', extras: { features: { workflow_route: true } } });
  env.sbx.add(item('WORKFLOW', 'Acme Two', { name: 'Acme Two', enabled: false, owner: { type: 'IDENTITY', name: 'Acme User 1', id: 'SBX-U1' }, trigger: { type: 'EVENT', attributes: {} }, definition: { start: 'End', steps: { End: { type: 'success' } } } }));
  const job = await startPlan(o(), author, { ticket: 'CHG43', title: 'Two', keys: ['WORKFLOW::Acme Two'], canaries: [] });
  assert.equal((await waitForJob(o().dataDir, job.id)).status, 'succeeded');
  const id = job.deploymentId;
  await decide(o(), id, approver, 'approve');
  // The other app's workflow comes ten seconds before this one's call, after the tenant was looked at.
  const srv = (env.prd as any).server, old = srv.listeners('request');
  srv.removeAllListeners('request');
  srv.on('request', (q: any, r: any) => {
    if (q.method === 'POST' && /^\/workflows\/v1/.test(q.url)) {
      env.prd.add(item('WORKFLOW', 'Acme Two', { name: 'Acme Two', enabled: false, created: new Date(Date.now() - 10_000).toISOString(), trigger: { type: 'EVENT', attributes: {} }, definition: { start: 'End', steps: { End: { type: 'success' } } } }, '22222222-1111-4111-8111-000000000001'));
      r.writeHead(400, { 'content-type': 'application/json' }); return r.end('{"message":"Names must be unique","details":{}}');
    }
    for (const l of old) l.call(srv, q, r);
  });
  const dep = await waitForJob(o().dataDir, (await startDeploy(o(), id, deployer)).id);
  srv.removeAllListeners('request'); for (const l of old) srv.on('request', l);
  assert.equal(dep.status, 'failed');
  assert.match(String(dep.error), /Names must be unique/);
  const d = await getDeployment(o(), id, deployer);
  assert.equal(d.status, 'Approved, not deployed');
  assert.ok(env.prd.objects['WORKFLOW::Acme Two'], 'nothing of the other app is deleted');
});
