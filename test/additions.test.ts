/** Dependency auto-include, drift alerts, approver digest and deployment templates. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  acceptDriftNow, buildDigest, decide, deleteTemplate, dependencies, driftStatus, getDeployment, listTemplates, outsideHistory, runDueDigest, runDueDrift,
  saveTemplate, startDeploy, startDriftCheck, startPlan, startScan, templateFromDeployment,
} from '../src/engine';
import { findDependencies } from '../src/dependencies';
import { waitForJob } from '../src/jobs';
import { clearGroupCache } from '../src/roles';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';
import { Run } from '../src/run';

import { driftHistory, markDeployed } from '../src/tenantdrift';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const author = { name: 'test-author', identityId: 'id-test-author' };
const approver = { name: 'test-approver', identityId: 'id-test-approver' };
const deployer = { name: 'test-deployer', identityId: 'id-test-deployer' };

function policy(extra: object = {}): void {
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },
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
  // Payroll Role → Payroll Users (new) → Payroll source (new) → Payroll Date transform (new); Email Lower differs.
  env.sbx.add(item('TRANSFORM', 'Payroll Date', { type: 'dateFormat' }));
  env.sbx.add(item('SOURCE', 'Payroll', { connectorAttributes: { hireDate: { type: 'reference', attributes: { id: 'Payroll Date' } } } }, 'SBX-PAY'));
  env.sbx.add(item('ACCESS_PROFILE', 'Payroll Users', { source: { type: 'SOURCE', name: 'Payroll' }, entitlements: [] }));
  env.sbx.add(item('ROLE', 'Payroll Role', {
    accessProfiles: [{ type: 'ACCESS_PROFILE', name: 'Payroll Users' }],
    attributes: { email: { type: 'reference', attributes: { id: 'Email Lower' } } },
  }));
  env.sbx.objects['TRANSFORM::Email Lower'].object!.attributes = { changed: true };
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  policy();
});
afterEach(async () => { await env.stop(); });

const ok = async (job: { id: string }) => {
  const d = await waitForJob(o().dataDir, job.id);
  assert.equal(d.status, 'succeeded', d.error);
  return d;
};

test('dependencies: follows references, required vs optional, and plans include them', async () => {
  // Without a comparison there is nothing to suggest yet.
  assert.deepEqual((await dependencies(o(), author, ['ROLE::Payroll Role'])).required, []);
  await ok(await startScan(o(), author));
  const r = await dependencies(o(), author, ['ROLE::Payroll Role']);
  assert.deepEqual(r.required.map((d) => d.key), ['ACCESS_PROFILE::Payroll Users', 'SOURCE::Payroll', 'TRANSFORM::Payroll Date']);
  assert.deepEqual(r.optional.map((d) => d.key), ['TRANSFORM::Email Lower']);
  assert.deepEqual(r.required.find((d) => d.key === 'SOURCE::Payroll')!.neededBy.map((n) => n.key), ['ACCESS_PROFILE::Payroll Users']);
  assert.ok(r.comparedAt);
  // Already chosen = not suggested.
  assert.deepEqual((await dependencies(o(), author, ['ROLE::Payroll Role', 'ACCESS_PROFILE::Payroll Users'])).required.map((d) => d.key), ['SOURCE::Payroll', 'TRANSFORM::Payroll Date']);

  const job = await startPlan(o(), author, { ticket: 'CHG7', title: 'Payroll', keys: ['ROLE::Payroll Role'], canaries: [], includeDependencies: 'required' });
  await ok(job);
  const d = await getDeployment(o(), job.deploymentId, deployer);
  assert.deepEqual(d.plan.includedDependencies!.map((x) => x.key), ['ACCESS_PROFILE::Payroll Users', 'SOURCE::Payroll', 'TRANSFORM::Payroll Date']);
  assert.deepEqual([...d.plan.adds].sort(), ['ACCESS_PROFILE::Payroll Users', 'ROLE::Payroll Role', 'SOURCE::Payroll', 'TRANSFORM::Payroll Date']);
  assert.ok(!d.plan.blockers!.some((b) => /Payroll/.test(b)), d.plan.blockers!.join('; '));

  // Chosen together with an object of a kind an admin switched on, which is read on top of the usual ones.
  policy({ extras: { features: { branding: true } } });
  env.sbx.add(item('BRANDING_CONFIG', 'Acme', { name: 'Acme', productName: 'Acme One' }));
  const more = await startPlan(o(), author, { ticket: 'CHG7B', title: 'Payroll', keys: ['ROLE::Payroll Role', 'BRANDING_CONFIG::Acme'], canaries: [], includeDependencies: 'required' });
  await ok(more);
  const both = (await getDeployment(o(), more.deploymentId, deployer)).plan.adds;
  assert.ok(['BRANDING_CONFIG::Acme', 'ROLE::Payroll Role', 'SOURCE::Payroll'].every((k) => both.includes(k)), both.join());
  policy();

  // Without them the plan is blocked by the missing access profile.
  const bare = await startPlan(o(), author, { ticket: 'CHG8', title: 'Payroll', keys: ['ROLE::Payroll Role'], canaries: [] });
  await ok(bare);
  assert.ok((await getDeployment(o(), bare.deploymentId, deployer)).plan.blockers!.some((b) => /Payroll Users/.test(b)));

  // Command line.
  writeFileSync('select.txt', 'ROLE::Payroll Role\n');
  assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt', '--with-dependencies', 'all'), 0);
  const doc = JSON.parse(require('node:fs').readFileSync('b.json', 'utf8'));
  assert.equal(doc.objects.length, 5);
});

test('dependencies: "usedBy" back-references are not needs', () => {
  const sb: any = { version: 1, objects: [
    { self: { type: 'FORM_DEFINITION', name: 'F' }, object: { usedBy: [{ type: 'WORKFLOW', name: 'W' }] } },
    { self: { type: 'WORKFLOW', name: 'W' }, object: { definition: { start: 'x' } } },
  ] };
  const r = findDependencies(sb, { version: 1, objects: [] } as any, ['FORM_DEFINITION::F']);
  assert.deepEqual(r.required, []);
});

test('dependencies: a reference found in neither tenant is reported, not invented', () => {
  const sb: any = { version: 1, objects: [{ self: { type: 'ROLE', name: 'R' }, object: { accessProfiles: [{ type: 'ACCESS_PROFILE', name: 'Ghost' }] } }] };
  const r = findDependencies(sb, { version: 1, objects: [] } as any, ['ROLE::R']);
  assert.deepEqual(r.required, []);
  assert.deepEqual(r.unresolved.map((u) => u.name), ['Ghost']);
});

test('drift: baseline, changes outside the app, own deploys not reported, accept', async () => {
  policy({ drift: { every_hours: 6, types: ['TRANSFORM', 'SOURCE'] } });
  await ok(await startDriftCheck(o(), approver));
  let st = (await driftStatus(o(), approver))[0];
  assert.equal(st.latest!.baselineCreated, true);
  assert.equal(st.count, 0);
  await assert.rejects(startDriftCheck(o(), author), (e: any) => e.status === 403);

  // Someone edits the target directly; meanwhile the app deploys a change.
  env.prd.add(item('TRANSFORM', 'Made By Hand', { type: 'upper' }));
  env.prd.objects['SOURCE::AD'].object!.connectorAttributes = { host: 'dc2' };
  const job = await startPlan(o(), author, { ticket: 'CHG9', title: 'New transform', keys: ['TRANSFORM::New Transform'], canaries: [] });
  await ok(job);
  await decide(o(), job.deploymentId, approver, 'approve');
  await ok(await startDeploy(o(), job.deploymentId, deployer));

  assert.deepEqual(await runDueDrift(o()), [], 'not due yet');
  const later = new Date(Date.now() + 7 * 3600_000);
  assert.deepEqual(await runDueDrift(o(), later), [{ stage: 'target', changes: 2 }]);
  st = (await driftStatus(o(), approver))[0];
  assert.deepEqual(st.latest!.added, ['TRANSFORM::Made By Hand']);
  assert.deepEqual(Object.keys(st.latest!.changed), ['SOURCE::AD']);
  assert.deepEqual(st.latest!.adopted, ['TRANSFORM::New Transform']);
  assert.match(buildDigest(o()).summary, /2 objects were changed outside the app/);

  await acceptDriftNow(o(), deployer);
  await ok(await startDriftCheck(o(), deployer));
  st = (await driftStatus(o(), approver))[0];
  assert.equal(st.count, 0);
});

test('drift: a kind watched for the first time, or read another way since a feature was switched, is no change', async () => {
  policy({ drift: { types: ['TRANSFORM'] } });
  await ok(await startDriftCheck(o(), approver));
  policy({ drift: { types: ['TRANSFORM', 'SOURCE', 'PASSWORD_POLICY'] } });
  env.prd.add(item('TRANSFORM', 'Made By Hand', { type: 'upper' }));
  await ok(await startDriftCheck(o(), approver));
  let l = (await driftStatus(o(), approver))[0].latest!;
  assert.deepEqual([l.added, l.removed, l.changed], [['TRANSFORM::Made By Hand'], [], {}]);
  assert.ok(l.started!.includes('SOURCE'));
  env.prd.objects['SOURCE::AD'].object!.connectorAttributes = { host: 'dc3' };
  await ok(await startDriftCheck(o(), approver));
  l = (await driftStatus(o(), approver))[0].latest!;
  assert.deepEqual([Object.keys(l.changed), l.started], [['SOURCE::AD'], undefined]);
});

test('drift: the states SailPoint gives a new identity profile come with the deployment that added it', async () => {
  policy({ drift: { types: ['IDENTITY_PROFILE', 'LIFECYCLE_STATE'] } });
  await ok(await startDriftCheck(o(), approver));
  const ref = (name: string) => ({ technicalName: 'active', identityProfileRef: { type: 'IDENTITY_PROFILE', name } });
  env.prd.add(item('IDENTITY_PROFILE', 'Acme New', {}));
  env.prd.objects['LIFECYCLE_STATE::n1'] = item('LIFECYCLE_STATE', 'Active', ref('Acme New'), 'n1');
  env.prd.objects['LIFECYCLE_STATE::n2'] = item('LIFECYCLE_STATE', 'Active', ref('Acme Other'), 'n2');
  markDeployed(o().dataDir!, 'target', ['IDENTITY_PROFILE::Acme New']);
  await ok(await startDriftCheck(o(), approver));
  const l = (await driftStatus(o(), approver))[0].latest!;
  assert.deepEqual([l.added, l.adopted], [['LIFECYCLE_STATE::Acme Other / Active'], ['IDENTITY_PROFILE::Acme New', 'LIFECYCLE_STATE::Acme New / Active']]);

  // Rolled back: the profile and its states go together. A state somebody deletes by hand is still a change.
  await acceptDriftNow(o(), deployer);
  delete env.prd.objects['IDENTITY_PROFILE::Acme New'];
  delete env.prd.objects['LIFECYCLE_STATE::n1'];
  delete env.prd.objects['LIFECYCLE_STATE::n2'];
  markDeployed(o().dataDir!, 'target', ['IDENTITY_PROFILE::Acme New']);
  await ok(await startDriftCheck(o(), approver));
  assert.deepEqual((await driftStatus(o(), approver))[0].latest!.removed, ['LIFECYCLE_STATE::Acme Other / Active']);
});

test('drift: what a deployment deleted is its own doing, and what it changed since the last check is shown no more', async () => {
  policy({ drift: { types: ['TRANSFORM'] } });
  env.prd.add(item('TRANSFORM', 'Acme Old', { type: 'lower' }));
  await ok(await startDriftCheck(o(), approver));
  env.prd.add(item('TRANSFORM', 'Acme By Hand', { type: 'lower' })); env.prd.add(item('TRANSFORM', 'Acme Later', { type: 'lower' }));
  delete env.prd.objects['TRANSFORM::Acme Old'];
  markDeployed(o().dataDir!, 'target', ['DELETE::TRANSFORM::Acme Old']);
  await ok(await startDriftCheck(o(), approver));
  let d = (await driftStatus(o(), approver))[0];
  assert.deepEqual([d.latest!.added, d.latest!.removed, d.count], [['TRANSFORM::Acme By Hand', 'TRANSFORM::Acme Later'], [], 2]);
  markDeployed(o().dataDir!, 'target', ['TRANSFORM::Acme Later']);
  d = (await driftStatus(o(), approver))[0];
  assert.deepEqual([d.latest!.added, d.count], [['TRANSFORM::Acme By Hand'], 1]);
});

test('drift history: what was found, between which checks, and how it ended', async () => {
  policy({ drift: { types: ['TRANSFORM'], keep_days: 30 } });
  const check = async () => ok(await startDriftCheck(o(), approver));
  const told = async () => (await outsideHistory(o(), approver)).changes.map((x) => `${x.key.slice(11)} ${x.change} ${x.end}${x.by ? ` ${x.by}` : ''}`).sort();
  await check();
  assert.deepEqual(await told(), []);
  for (const n of ['Acme One', 'Acme Two', 'Acme Three']) env.prd.add(item('TRANSFORM', n, { type: 'lower' }));
  const event = (name: string, actor: string, action = 'CREATE_TRANSFORM', more: object = {}) => env.prd.events.push({ created: new Date().toISOString(), action, status: 'PASSED', actor: { name: actor }, target: { name }, ...more });
  event('Acme One [transform-1]', 'Robin Acme'); event('Acme Two', 'System'); event('Acme Three', 'Wrong Kind', 'UPDATE_ROLE'); event('Acme Three', 'Did Not', 'UPDATE_TRANSFORM', { status: 'FAILED' }); event('Acme Three and more', 'Other Name');
  await check(); await check(); await check();
  assert.deepEqual(await told(), ['Acme One added ', 'Acme Three added ', 'Acme Two added ']);
  assert.equal(driftHistory(o().dataDir!, 'target').length, 2, 'the same found again is one entry');
  const x = (await outsideHistory(o(), approver)).changes[0];
  // Only what SailPoint's audit says of exactly that object and kind; an import names no person, and no event names nobody.
  const who = (await outsideHistory(o(), approver)).changes.map((c) => [c.key.slice(11), c.who!.map((w) => w.actor).join()]).sort();
  assert.deepEqual(who, [['Acme One', 'Robin Acme'], ['Acme Three', ''], ['Acme Two', 'System']]);
  assert.ok(Date.parse(x.after) <= Date.parse(x.foundAt) && x.tenant && x.stage === 'target');
  delete env.prd.objects['TRANSFORM::Acme One'];
  markDeployed(o().dataDir!, 'target', ['TRANSFORM::Acme Two']);
  await check();
  assert.deepEqual(await told(), ['Acme One added undone', 'Acme Three added ', 'Acme Two added deployment']);
  await acceptDriftNow(o(), deployer);
  await check();
  env.prd.objects['TRANSFORM::Acme Three'].object!.type = 'upper';
  await check();
  assert.deepEqual(await told(), ['Acme One added undone', 'Acme Three added accepted test-deployer', 'Acme Three changed ', 'Acme Two added deployment']);
});

test('drift: the source SailPoint adds to an identity attribute for a new profile comes with that profile; another one is a change', async () => {
  policy({ drift: { types: ['IDENTITY_PROFILE', 'IDENTITY_OBJECT_CONFIG'] } });
  const src = (name: string) => ({ applicationRef: { type: 'SOURCE', name } });
  const conf = (...names: string[]) => item('IDENTITY_OBJECT_CONFIG', 'Identity', { objectAttributeDetails: [{ name: 'manager', attributeSources: names.map(src) }, { name: 'lastLogin', attributeSources: null }, { name: 'bundles' }] });
  env.prd.add(conf('HR'));
  await ok(await startDriftCheck(o(), approver));
  env.prd.add(item('IDENTITY_PROFILE', 'Acme New', { authoritativeSource: { type: 'SOURCE', name: 'Acme Feed' } }));
  env.prd.add(conf('HR', 'Acme Feed'));
  markDeployed(o().dataDir!, 'target', ['IDENTITY_PROFILE::Acme New']);
  await ok(await startDriftCheck(o(), approver));
  assert.deepEqual((await driftStatus(o(), approver))[0].latest!.changed, {});
  env.prd.add(conf('HR', 'Acme Feed', 'Somebody Else'));
  await ok(await startDriftCheck(o(), approver));
  assert.deepEqual(Object.keys((await driftStatus(o(), approver))[0].latest!.changed), ['IDENTITY_OBJECT_CONFIG::Identity']);

  // Rolled back: SailPoint takes the profile's source off the attribute again.
  await acceptDriftNow(o(), deployer);
  delete env.prd.objects['IDENTITY_PROFILE::Acme New'];
  env.prd.add(conf('HR', 'Somebody Else'));
  markDeployed(o().dataDir!, 'target', ['IDENTITY_PROFILE::Acme New']);
  await ok(await startDriftCheck(o(), approver));
  const l = (await driftStatus(o(), approver))[0].latest!;
  assert.deepEqual([l.changed, l.removed], [{}, []]);
});

test('digest: what waits for approvers and deployers, once a day', async () => {
  policy({ digest: { at: '07:30', time_zone: 'UTC', days: [1, 2, 3, 4, 5, 6, 7] }, min_approvals: 1 });
  const a = await startPlan(o(), author, { ticket: 'CHG10', title: 'Waiting', keys: ['TRANSFORM::New Transform'], canaries: [] });
  await ok(a);
  const b = await startPlan(o(), author, { ticket: 'CHG11', title: 'Approved', keys: ['SOURCE::HR'], canaries: [] });
  await ok(b);
  await decide(o(), b.deploymentId, approver, 'approve');
  const morning = new Date('2026-12-15T07:45:00Z');
  assert.equal(await runDueDigest(o(), new Date('2026-12-15T07:00:00Z')), null, 'before the time');
  const dg = (await runDueDigest(o(), morning))!;
  assert.equal(dg.waitingApproval, 1);
  assert.equal(dg.readyToDeploy, 1);
  assert.match(dg.lines.join('\n'), /Needs approval: CHG10 "Waiting" to acme, Independent approval: 0 of 1/);
  assert.match(dg.lines.join('\n'), /Ready to deploy: CHG11/);
  assert.equal(await runDueDigest(o(), new Date('2026-12-15T15:00:00Z')), null, 'already sent today');
  assert.ok(await runDueDigest(o(), new Date('2026-12-16T08:00:00Z')));
});

test('templates: admin ones, saved ones, from a deployment, delete rules', async () => {
  policy({ templates: [{ name: 'Onboard app', keys: ['SOURCE::HR', 'TRANSFORM::Email Lower'], include_dependencies: 'required', checks: { sod: 'tenant' } }] });
  let list = await listTemplates(o(), author);
  assert.deepEqual(list.map((t) => [t.name, t.readOnly, t.includeDependencies]), [['Onboard app', true, 'required']]);
  const t = await saveTemplate(o(), author, { name: 'Transforms', keys: ['TRANSFORM::New Transform', 'bad'], canaries: ['u1'], checks: { test_identities: 'auto' } });
  assert.deepEqual(t.keys, ['TRANSFORM::New Transform']);
  await assert.rejects(saveTemplate(o(), author, { name: 'onboard APP', keys: ['SOURCE::HR'] }), (e: any) => e.status === 409);
  await assert.rejects(saveTemplate(o(), approver, { name: 'X', keys: ['SOURCE::HR'] }), (e: any) => e.status === 403);
  await assert.rejects(saveTemplate(o(), author, { name: 'Y', checks: { sod: 'nope' } as any, keys: ['SOURCE::HR'] }), (e: any) => e.status === 400);

  const job = await startPlan(o(), author, { ticket: 'CHG12', title: 'HR change', keys: ['SOURCE::HR'], canaries: ['u2'], checks: { sod: 'tenant' } });
  await ok(job);
  const fromRun = await templateFromDeployment(o(), job.deploymentId, author, 'HR changes');
  assert.deepEqual([fromRun.keys, fromRun.canaries, fromRun.checks, fromRun.title], [['SOURCE::HR'], ['u2'], { sod: 'tenant' }, 'HR change']);
  list = await listTemplates(o(), author);
  assert.equal(list.length, 3);
  // Only its author or an approver deletes a saved template; the admin's stay.
  await assert.rejects(deleteTemplate(o(), deployer, t.id), (e: any) => e.status === 403);
  await deleteTemplate(o(), approver, t.id);
  await assert.rejects(deleteTemplate(o(), author, 'policy-0'), (e: any) => e.status === 404);
  assert.equal((await listTemplates(o(), author)).length, 2);
});

// ------------------------------------------------------------------------------ fixing and withdrawing

test('a plan with mistakes is not sent for approval; the author fixes it and plans again under the same ticket', async () => {
  policy();
  const { withdraw } = await import('../src/engine');
  // Missing the access profile the role needs: blocked.
  const bad = await startPlan(o(), author, { ticket: 'CHG20', title: 'Payroll', keys: ['ROLE::Payroll Role'], canaries: [] });
  await ok(bad);
  let d = await getDeployment(o(), bad.deploymentId, approver);
  assert.equal(d.status, 'Needs fixing');
  assert.equal(d.approval.canDecide, false);
  assert.match(d.approval.cannotDecideReason!, /needs fixing before anyone can approve it/);
  await assert.rejects(decide(o(), bad.deploymentId, approver, 'approve', 'ok'), /needs fixing/);
  assert.equal(d.actions.canChange, false, 'only the author or an admin');
  assert.equal((await getDeployment(o(), bad.deploymentId, author)).actions.canChange, true);

  // Fix: add what the role needs, same ticket and deployment.
  const fixed = await startPlan(o(), author, { replace: bad.deploymentId, ticket: 'ignored', title: 'Payroll, fixed', keys: ['ROLE::Payroll Role'], canaries: [], includeDependencies: 'required' });
  assert.equal(fixed.deploymentId, bad.deploymentId);
  await ok(fixed);
  d = await getDeployment(o(), bad.deploymentId, approver);
  assert.equal(d.plan.ticket, 'CHG20');
  assert.equal(d.plan.title, 'Payroll, fixed');
  assert.equal(d.status, 'Waiting for approval');
  assert.equal(d.approval.canDecide, true);
  assert.ok(d.events.some((e) => e.event === 're-planned'));
  void withdraw;
});

test('a change after approval needs approving again; the earlier plan and approval stay in history', async () => {
  policy();
  const { existsSync, readFileSync } = await import('node:fs');
  const job = await startPlan(o(), author, { ticket: 'CHG21', title: 'Transform', keys: ['TRANSFORM::Payroll Date'], canaries: [] });
  await ok(job);
  await decide(o(), job.deploymentId, approver, 'approve', 'looks right');
  let d = await getDeployment(o(), job.deploymentId, author);
  assert.equal(d.approval.have, 1);
  const again = await startPlan(o(), author, { replace: job.deploymentId, ticket: '', title: 'Transform, renamed', keys: ['TRANSFORM::Payroll Date'], canaries: [] });
  await ok(again);
  d = await getDeployment(o(), job.deploymentId, author);
  assert.equal(d.approval.have, 0, 'the approval was for the earlier plan');
  assert.equal(d.status, 'Waiting for approval');
  const dir = join(o().runsDir, job.deploymentId, 'history', 'plan-1');
  assert.ok(existsSync(join(dir, 'plan.json')));
  assert.equal(JSON.parse(readFileSync(join(dir, 'approvals.json'), 'utf8'))[0].comment, 'looks right');
});

test('the author or an admin withdraws a deployment that is not deployed; it stays in the history', async () => {
  policy();
  const { withdraw } = await import('../src/engine');
  const job = await startPlan(o(), author, { ticket: 'CHG22', title: 'Transform', keys: ['TRANSFORM::Payroll Date'], canaries: [] });
  await ok(job);
  await assert.rejects(withdraw(o(), job.deploymentId, approver, 'not mine'), /Only the author or an admin/);
  const d = await withdraw(o(), job.deploymentId, author, 'Wrong transform chosen');
  assert.equal(d.status, 'Withdrawn');
  assert.deepEqual([d.actions.withdrawn!.by, d.actions.withdrawn!.reason], ['test-author', 'Wrong transform chosen']);
  assert.equal(d.actions.canDeploy, false);
  assert.equal(d.approval.canDecide, false);
  await assert.rejects(decide(o(), job.deploymentId, approver, 'approve', ''), /Withdrawn|withdrawn/);
  await assert.rejects(startDeploy(o(), job.deploymentId, deployer), /Withdrawn|withdrawn/);
  await assert.rejects(withdraw(o(), job.deploymentId, author, 'again'), /withdrawn/);
  assert.ok(d.events.some((e) => e.event === 'withdrawn'));
});

test('the approval panel follows the self-approval setting and shows names as recorded', async () => {
  policy({ forbid_self_approval: false });
  const job = await startPlan(o(), author, { ticket: 'CHG23', title: 'Transform', keys: ['TRANSFORM::Payroll Date'], canaries: [] });
  await ok(job);
  await decide(o(), job.deploymentId, { name: 'Test Approver', identityId: 'id-test-approver' }, 'approve', '');
  const d = await getDeployment(o(), job.deploymentId, author);
  assert.match(d.approval.approverRule, /the author too$/);
  assert.deepEqual(d.approval.approvers, ['Test Approver']);
  assert.deepEqual(d.evidenceStores, []);
});

test('planning again without new files keeps the files attached to the earlier plan', async () => {
  policy({ extras: { features: { connector_files: true } } });
  const { readFileSync } = await import('node:fs');
  const { saveAttachment } = await import('../src/coverage');
  const f = saveAttachment(o().dataDir, 'acme-test-driver.jar', Buffer.from('acme test file'));
  const job = await startPlan(o(), author, { ticket: 'CHG22', title: 'File', keys: ['SOURCE::HR'], canaries: [], attachments: [{ kind: 'connector-file', source: 'HR', ...f }] });
  await ok(job);
  const again = await startPlan(o(), author, { replace: job.deploymentId, ticket: '', title: 'File', keys: ['SOURCE::HR'], canaries: [] });
  await ok(again);
  const b = new Run(join(o().runsDir, job.deploymentId)).load('bundle-source.json');
  assert.ok(b.objects.some((it: any) => it.self?.type === 'CONNECTOR_FILE' && it.object?.sha256 === f.sha256), 'the file is still attached');
});

test('planning again keeps the deployment visible; it cannot be approved meanwhile, and a failed re-plan says so', async () => {
  policy();
  const job = await startPlan(o(), author, { ticket: 'CHG23', title: 'Transform', keys: ['TRANSFORM::Payroll Date'], canaries: [] });
  await ok(job);
  await decide(o(), job.deploymentId, approver, 'approve', 'looks right');
  // The sandbox export is refused, so the new plan can't finish.
  env.sbx.answers.set('POST /sp-config/v1/export', { status: 403, body: { messages: [{ text: 'Forbidden' }] } });
  const again = await startPlan(o(), author, { replace: job.deploymentId, ticket: '', title: 'Transform, again', keys: ['TRANSFORM::Payroll Date'], canaries: [] });
  const done = await waitForJob(o().dataDir, again.id);
  assert.equal(done.status, 'failed');
  const d = await getDeployment(o(), job.deploymentId, author);
  assert.equal(d.status, 'Planning again failed');
  assert.equal(d.approval.have, 0, 'the earlier approval stays with the earlier plan');
  assert.match(d.plan.replanning?.failed ?? '', /./);
  assert.equal(d.actions.canDeploy, false);
  await assert.rejects(decide(o(), job.deploymentId, approver, 'approve', 'again'), /Planning again failed/);
  assert.ok(d.events.some((e) => e.event === 'plan-failed'));
  // Once the sandbox answers again, planning again replaces the earlier plan as usual.
  env.sbx.answers.delete('POST /sp-config/v1/export');
  await ok(await startPlan(o(), author, { replace: job.deploymentId, ticket: '', title: 'Transform, fixed', keys: ['TRANSFORM::Payroll Date'], canaries: [] }));
  const fixed = await getDeployment(o(), job.deploymentId, author);
  assert.equal(fixed.status, 'Waiting for approval');
  assert.equal(fixed.plan.replanning, undefined);
  assert.equal(fixed.plan.title, 'Transform, fixed');
});

test('first deployment in waves: objects left for later are kept with the deployment, minus those planned now', async () => {
  policy();
  const job = await startPlan(o(), author, { ticket: 'CHG24', title: 'Wave 1', keys: ['TRANSFORM::Payroll Date'], canaries: [],
    leftForLater: [{ key: 'ROLE::Payroll Role', why: 'People the target does not have yet' }, { key: 'TRANSFORM::Payroll Date', why: 'x' }, { key: 'not a key', why: '' }] });
  await ok(job);
  let d = await getDeployment(o(), job.deploymentId, author);
  assert.deepEqual(d.leftForLater, [{ key: 'ROLE::Payroll Role', why: 'People the target does not have yet' }]);
  assert.ok(d.events.some((e) => e.event === 'left-for-later'));
  // Planning again without a new list keeps it.
  await ok(await startPlan(o(), author, { replace: job.deploymentId, ticket: '', title: 'Wave 1', keys: ['TRANSFORM::Payroll Date'], canaries: [] }));
  d = await getDeployment(o(), job.deploymentId, author);
  assert.equal(d.leftForLater.length, 1);
});

test('earlier plans beyond the number kept lose their tenant exports but stay as a record', async () => {
  policy({ keep_earlier_plans: 1 });
  const job = await startPlan(o(), author, { ticket: 'CHG26', title: 'First', keys: ['TRANSFORM::Payroll Date'], canaries: [] });
  await ok(job);
  for (const title of ['Second', 'Third']) {
    await ok(await startPlan(o(), author, { replace: job.deploymentId, ticket: '', title, keys: ['TRANSFORM::Payroll Date'], canaries: [] }));
  }
  const { existsSync: there } = await import('node:fs');
  const hist = (n: number, f: string) => there(join(o().runsDir, job.deploymentId, 'history', `plan-${n}`, f));
  assert.equal(hist(1, 'plan.json'), true);
  assert.equal(hist(1, 'plan.md'), true);
  assert.equal(hist(1, 'target-before.json'), false);
  assert.equal(hist(1, 'bundle.json'), false);
  assert.equal(hist(2, 'target-before.json'), true, 'the most recent earlier plan is kept in full');
  const d = await getDeployment(o(), job.deploymentId, author);
  assert.equal(d.plan.title, 'Third');
  assert.equal(d.status, 'Waiting for approval');
});

test('fields are named in plain words with the name SailPoint uses next to them', async () => {
  const { fieldWords, fieldList } = await import('../src/words');
  assert.equal(fieldWords('managementWorkgroup'), 'Management group (managementWorkgroup)');
  assert.equal(fieldWords('connectorAttributes.idleTimeout'), 'Connection settings / idle timeout (connectorAttributes.idleTimeout)');
  assert.equal(fieldWords('description'), 'Description');
  assert.equal(fieldWords('steps[2].displayName'), 'Steps / display name (steps[2].displayName)');
  assert.match(fieldWords('membership.criteria.children[{"property":"attribute.department"}].stringValue'), /^Membership \/ criteria \/ children \/ string value \(membership/);
  assert.match(fieldList(Array.from({ length: 12 }, (_x, i) => `f${i}`)), / and 2 more$/);
});

test('a rule for who gets a role is the same with and without the empty parts SailPoint adds', async () => {
  const { compare } = await import('../src/drift');
  const { normalize } = await import('../src/spconfig');
  const doc = (membership: unknown): any => ({ objects: [{ version: 1, self: { type: 'ROLE', name: 'Acme Reader', id: 'r1' }, object: { name: 'Acme Reader', membership } }] });
  const file = (value: string) => ({ type: 'STANDARD', criteria: { operation: 'AND', children: [{ operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: value }] } });
  const tenant = { type: 'STANDARD', identities: null, criteria: { operation: 'AND', key: null, stringValue: '', children: [{ operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department', sourceId: null }, stringValue: 'Acme', children: [] }] } };
  assert.deepEqual(compare(normalize(doc(file('Acme'))), normalize(doc(tenant))).changed, {});
  const other = Object.values(compare(normalize(doc(file('Other'))), normalize(doc(tenant))).changed).flat() as any[];
  assert.deepEqual(other.map((c) => [c.left, c.right]), [['Other', 'Acme']]);
});

test('a rollback says in full sentences what was set back, brought back and deleted', async () => {
  const { rollbackLines } = await import('../src/words');
  const r = rollbackLines({ restored: ['TRANSFORM::A', 'WORKFLOW::B', 'FORM_DEFINITION::C'], deleted: ['ROLE::D', 'ROLE::E'] }, ['DELETE::WORKFLOW::B', 'ROLE::D', 'ROLE::E']);
  assert.deepEqual(r.map((x) => [x.text, x.keys]), [
    ['2 changed objects were set back to their earlier version.', ['TRANSFORM::A', 'FORM_DEFINITION::C']],
    ['1 deleted object was created again.', ['WORKFLOW::B']],
    ['2 objects that this deployment had created were deleted.', ['ROLE::D', 'ROLE::E']]]);
  assert.deepEqual(rollbackLines({ restored: [] }, []), []);
  const { namesByType } = await import('../src/words');
  assert.equal(namesByType(['TRANSFORM::a', 'TRANSFORM::b', 'TRANSFORM::c', 'TRANSFORM::d', 'TRANSFORM::e', 'ROLE::X', 'SOD_POLICY::p', 'SOD_POLICY::q']), 'Transforms (5): a, b, c and 2 more; Role: X; SoD policies (2): p, q');
});

test('a refused call and a failed verification are said in words, with what failed', async () => {
  const { plainError, verifyFailure } = await import('../src/words');
  assert.equal(plainError('SERVICE_DESK_INTEGRATION::Acme desk: Create SERVICE_DESK_INTEGRATION::Acme desk -> HTTP 400: {"detailMessage":"The \'clusterRef\' attribute must be specified.","stackTrace":[]}\nAlready written: TRANSFORM::A.'),
    "Create Service desk integration Acme desk: SailPoint answered with an error (HTTP 400): The 'clusterRef' attribute must be specified.");
  assert.equal(plainError('Something else went wrong with ROLE::A'), 'Something else went wrong with Role A');
  const v = { passed: false, newlyFailingSources: [{ name: 'Acme AD' }], unexpectedChanges: { 'avery.acme': [] }, configCheck: { mismatched: { 'SOURCE::Acme HR': ['managementWorkgroup', 'description'] }, missing: ['ROLE::Acme Reader'] } };
  assert.equal(verifyFailure(v), "1 object does not match the plan: Source Acme HR (Management group, Description). 1 object is missing in the tenant: Role Acme Reader. 1 source can't connect: Acme AD. 1 test identity changed unexpectedly: avery.acme.");
  assert.equal(verifyFailure({ ...v, passed: true }), '');
});

test('the address of whoever asked for a deployment is the one SailPoint has, for exactly one person', async () => {
  const { emailOf } = await import('../src/roles');
  const client = (hits: unknown[]) => ({ request: async () => ({ data: hits }) }) as any;
  assert.deepEqual(await emailOf('avery.acme', client([{ id: '1', name: 'Avery.Acme', email: 'avery@acme.example' }])), ['avery@acme.example']);
  assert.deepEqual(await emailOf('avery.acme', client([{ id: '1', name: 'avery.acme', email: 'a@acme.example' }, { id: '2', name: 'avery.acme', email: 'b@acme.example' }])), []);
  assert.deepEqual(await emailOf('avery.acme', client([])), []);
  assert.deepEqual(await emailOf('avery@acme.example', null), ['avery@acme.example']);
});
