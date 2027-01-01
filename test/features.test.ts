/**
 * Deployment path, environment-specific values, approvals by risk, change windows and freezes, deep source
 * checks, config check after deploy, watch after deploy, and evidence export.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  EngineError, capabilities, decide, estimate, exportEvidenceNow, getDeployment, getScan, runDueWatches, startDeploy, startScan, startPlan, startNextStage,
} from '../src/engine';
import { riskOf, substitute, windowProblem } from '../src/governance';
import { waitForJob } from '../src/jobs';
import { loadPolicy } from '../src/policy';
import { clearGroupCache } from '../src/roles';
import { FakeTenant, item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env;
let prod: FakeTenant;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const author = { name: 'test-author', identityId: 'id-test-author' };
const approver = { name: 'test-approver', identityId: 'id-test-approver' };
const deployer = { name: 'test-deployer', identityId: 'id-test-deployer' };
const dave = { name: 'dave', identityId: 'id-dave' };

function policy(extra: object): void {
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },
    verify_wait_seconds: 0, checks: { verify_wait_seconds: 0, import_preview: false },
    roles: { approvers: { groups: ['Deployment Approvers'] }, deployers: { groups: ['Deployment Operators'] }, authors: { users: ['test-author'] } },
    ...extra,
  }));
}

beforeEach(async () => {
  env = await setup();
  clearGroupCache();
  env.sbx.add(item('SOURCE', 'HR', { connectorAttributes: { pageSize: 500, url: 'https://hr-sandbox.acme.test/api' } }, 'SBX-HR'));
  for (const t of [env.prd]) {
    t.groups['Deployment Approvers'] = { id: 'wg1', members: [{ id: 'id-test-approver', name: 'Acme Approver' }] };
    t.groups['Deployment Operators'] = { id: 'wg2', members: [{ id: 'id-test-deployer', name: 'Acme Deployer' }] };
    t.groups['Security Approvers'] = { id: 'wg3', members: [{ id: 'id-dave', name: 'Dave Sec' }] };
  }
  prod = new FakeTenant('acme-prod');
  prod.add(item('SOURCE', 'HR', { connectorAttributes: { pageSize: 100 } }, 'PROD-HR'));
  prod.add(item('IDENTITY_PROFILE', 'Employees', { identityAttributeConfig: {} }));
  await prod.start();
  Object.assign(process.env, { ISC_PRD_TENANT: prod.name, ISC_PRD_BASE_URL: prod.baseUrl, ISC_PRD_CLIENT_ID: 'x', ISC_PRD_CLIENT_SECRET: 'y' });
  mkdirSync(join(env.dir, 'data'), { recursive: true });
});
afterEach(async () => { await env.stop(); await prod.stop(); });

async function create(req: Partial<Parameters<typeof startPlan>[2]> = {}): Promise<string> {
  const job = await startPlan(o(), author, { ticket: 'CHG9', title: 'HR url', keys: ['SOURCE::HR', 'TRANSFORM::New Transform'], canaries: ['u1'], ...req });
  const done = await waitForJob(o().dataDir, job.id);
  assert.equal(done.status, 'succeeded', done.error);
  return job.deploymentId;
}

async function deploy(id: string, who = deployer): Promise<void> {
  const j = await startDeploy(o(), id, who);
  const done = await waitForJob(o().dataDir, j.id);
  assert.equal(done.status, 'succeeded', done.error);
}

test('deployment path: QA first, then prod reuses the verified bundle with prod values', async () => {
  policy({
    stages: [{ name: 'qa', target_prefix: 'ISC_DST' }, { name: 'prod', target_prefix: 'ISC_PRD', requires_previous: true }],
    environments: {
      qa: { substitutions: [{ find: 'hr-sandbox.acme.test', replace: 'hr-qa.acme.test', types: ['SOURCE'] }] },
      prod: { substitutions: [{ find: 'hr-sandbox.acme.test', replace: 'hr.acme.test', path: 'connectorAttributes.url' }] },
    },
  });
  const caps = await capabilities(o(), author);
  assert.deepEqual(caps.stages.map((s) => [s.name, s.tenant, s.requiresPrevious]), [['qa', 'acme', false], ['prod', 'acme-prod', true]]);
  // Prod won't take a deployment straight from the sandbox.
  await assert.rejects(startPlan(o(), author, { ticket: 'X', title: '', keys: ['SOURCE::HR'], canaries: [], stage: 'prod' }), (e: any) => e.status === 400 && /only accepts deployments verified in qa/.test(e.message));

  const qa = await create();
  let d = await getDeployment(o(), qa, deployer);
  assert.equal(d.plan.stage, 'qa');
  assert.deepEqual(d.plan.substitutions!.map((s) => s.to), ['https://hr-qa.acme.test/api']);
  assert.equal(d.nextStage!.name, 'prod');
  assert.equal(d.nextStage!.canDeployNext, false);
  await assert.rejects(startNextStage(o(), qa, author), (e: any) => e.status === 409 && /hasn't been deployed/.test(e.message));

  await decide(o(), qa, approver, 'approve');
  await deploy(qa);
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.url, 'https://hr-qa.acme.test/api');
  d = await getDeployment(o(), qa, deployer);
  assert.ok(d.nextStage!.canDeployNext, d.nextStage!.reason ?? '');

  const job = await startNextStage(o(), qa, author, { canaries: [] });
  assert.equal((await waitForJob(o().dataDir, job.id)).status, 'succeeded');
  const pd = await getDeployment(o(), job.deploymentId, deployer);
  assert.equal(pd.plan.stage, 'prod');
  assert.equal(pd.plan.previousRun, qa);
  assert.equal(pd.plan.sourceBundleHash, d.plan.sourceBundleHash);
  assert.deepEqual(pd.plan.blockers, []);
  assert.equal(pd.plan.target, 'acme-prod');
  assert.deepEqual(pd.plan.substitutions!.map((s) => s.to), ['https://hr.acme.test/api']);
  assert.ok((await getDeployment(o(), qa, deployer)).laterStages.some((x) => x.id === job.deploymentId));
  // Planned again on the later stage (another owner, say): the same verified bundle, still after QA.
  const again = await startPlan(o(), author, { ticket: 'CHG9', title: 'HR url', keys: pd.plan.requested!, canaries: [], stage: 'prod', replace: job.deploymentId });
  assert.equal((await waitForJob(o().dataDir, again.id)).status, 'succeeded');
  const pa = await getDeployment(o(), again.deploymentId, deployer);
  assert.deepEqual([pa.plan.previousRun, pa.plan.sourceBundleHash, pa.plan.stage], [qa, d.plan.sourceBundleHash, 'prod']);
  await assert.rejects(startPlan(o(), author, { ticket: 'CHG9', title: '', keys: ['SOURCE::HR'], canaries: [], stage: 'prod', replace: again.deploymentId }), /takes everything that was verified/);
  // Only one live continuation per stage.
  assert.match((await getDeployment(o(), qa, deployer)).nextStage!.reason!, /Already continued in prod/);
  await assert.rejects(startNextStage(o(), qa, author), (e: any) => e.status === 409);
});

test('a path that starts with another connection: that tenant is compared, shown and deployed to', async () => {
  policy({ stages: [{ name: 'production', target_prefix: 'ISC_PRD' }] });
  assert.equal((await capabilities(o(), author)).tenants.target, 'acme-prod');
  const j = await waitForJob(o().dataDir, (await startScan(o(), author)).id);
  assert.equal(j.status, 'succeeded', j.error);
  const scan = getScan(o());
  assert.equal(scan!.target, 'acme-prod');
  // The path is changed afterwards: that list is of another tenant, so it is not shown any more.
  policy({});
  assert.equal(getScan(o()), null);
  policy({ stages: [{ name: 'production', target_prefix: 'ISC_PRD' }] });
  assert.ok(getScan(o()));
  assert.equal((await getDeployment(o(), await create({ keys: ['SOURCE::HR'], canaries: [] }), deployer)).target, 'acme-prod');
});

test('a prod deployment stops if the QA one is rolled back meanwhile', async () => {
  policy({ stages: [{ name: 'qa', target_prefix: 'ISC_DST' }, { name: 'prod', target_prefix: 'ISC_PRD' }] });
  const qa = await create();
  await decide(o(), qa, approver, 'approve');
  await deploy(qa);
  const job = await startNextStage(o(), qa, author);
  await waitForJob(o().dataDir, job.id);
  writeFileSync(join(o().runsDir, qa, 'rollback.json'), '{}');
  await decide(o(), job.deploymentId, approver, 'approve');
  const d = await getDeployment(o(), job.deploymentId, deployer);
  assert.match(d.actions.cannotDeployReason!, /Deployment path: .*rolled back/);
});

test('approvals by risk: source changes also need a security approver', async () => {
  policy({ approval_rules: [{ name: 'Security review', when: { types: ['SOURCE', 'RULE', 'WORKFLOW'] }, require: { count: 1, groups: ['Security Approvers'] } }] });
  const id = await create();
  let d = await decide(o(), id, approver, 'approve');
  assert.deepEqual(d.approval.requirements.map((r) => [r.name, r.met]), [['Independent approval', true], ['Security review', false]]);
  d = await getDeployment(o(), id, deployer);
  assert.match(d.actions.cannotDeployReason!, /Security review: needs 1 approval from group "Security Approvers"; has 0/);
  // Dave isn't an approver, but the security rule names his group.
  d = await decide(o(), id, dave, 'approve');
  assert.ok(d.approval.requirements.every((r) => r.met));
  assert.ok((await getDeployment(o(), id, deployer)).actions.canDeploy);
});

test('change windows and freezes', async () => {
  const p = loadPolicy(null);
  p.change_windows = [{ days: [6], start: '22:00', end: '02:00', time_zone: 'UTC' }];
  assert.equal(windowProblem(p, 'target', new Date('2026-12-12T23:00:00Z')), null); // Saturday night
  assert.equal(windowProblem(p, 'target', new Date('2026-12-13T01:30:00Z')), null); // after midnight, Saturday's window
  assert.match(windowProblem(p, 'target', new Date('2026-12-13T03:00:00Z'))!, /Outside the change window/);
  // The same time twice is the whole day; a freeze counts the days of its own time zone.
  p.change_windows = [{ days: [6], start: '00:00', end: '00:00', time_zone: 'UTC' }];
  assert.equal(windowProblem(p, 'target', new Date('2026-12-12T13:00:00Z')), null);
  assert.match(windowProblem(p, 'target', new Date('2026-12-13T13:00:00Z'))!, /\(Sat 00:00-00:00 UTC\)/);
  p.change_windows = [];
  p.freeze_periods = [{ from: '2026-12-30', to: '2026-12-31', time_zone: 'America/New_York' }];
  assert.match(windowProblem(p, 'target', new Date('2027-01-01T03:00:00Z'))!, /frozen from 2026-12-30 to 2026-12-31 \(America\/New_York\)/);
  assert.equal(windowProblem(p, 'target', new Date('2026-12-30T03:00:00Z')), null);
  p.freeze_periods = [];
  p.change_windows = [];
  p.freeze_periods = [{ from: '2026-12-20', to: '2027-01-02', reason: 'year-end', stages: ['prod'] }];
  assert.equal(windowProblem(p, 'qa', new Date('2026-12-24T12:00:00Z')), null);
  assert.match(windowProblem(p, 'prod', new Date('2026-12-24T12:00:00Z'))!, /frozen .*year-end/);

  const today = new Date().toISOString().slice(0, 10);
  policy({ freeze_periods: [{ from: today, to: today, reason: 'audit week' }] });
  const id = await create();
  await decide(o(), id, approver, 'approve');
  assert.match((await getDeployment(o(), id, deployer)).actions.cannotDeployReason!, /frozen .*audit week/);
  assert.match((await capabilities(o(), author)).deployWindow!, /audit week/);
});

test('checks panel: locked checks, author choices and the time estimate', async () => {
  policy({ checks: { verify_wait_seconds: 0, sod: 'test_identities' }, locked_checks: ['source_checks'] });
  const caps = await capabilities(o(), author);
  assert.equal(caps.checks.defaults.source_checks, 'related');
  assert.deepEqual(caps.checks.locked, ['source_checks']);
  const cheap = estimate(o(), { checks: { import_preview: false, access_impact: false }, objects: 10 });
  const full = estimate(o(), { checks: { sod: 'tenant', source_check_depth: 'deep', test_identities: 'auto', source_checks: 'all' }, objects: 10 });
  assert.ok(full.planSeconds > cheap.planSeconds);
  assert.deepEqual(full.refused, ['source_checks']);
  assert.equal(full.checks.source_checks, 'related');
  await assert.rejects(startPlan(o(), author, { ticket: 'X', title: '', keys: ['SOURCE::HR'], canaries: [], checks: { sod: 'everyone' as any } }), (e: any) => e instanceof EngineError && e.status === 400);
});

test('deep source check, config check after deploy, watch after deploy', async () => {
  policy({ checks: { verify_wait_seconds: 0, import_preview: false, source_check_depth: 'deep', config_check_after_deploy: true, watch_after_hours: 2 } });
  env.prd.misconfiguredSources.add('AD');
  const id = await create({ checks: {} });
  let d = await getDeployment(o(), id, deployer);
  const hr = d.plan.sourcesBefore.find((s) => s.name === 'HR')!;
  assert.ok(hr.config && hr.cluster, 'deep checks ran');
  // The plan says how long it really took, and the next one is estimated from it.
  assert.ok(d.plan.tookSeconds! >= 1);
  const file = join(o().runsDir, id, 'plan.json'); const saved = readFileSync(file, 'utf8');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), tookSeconds: 400 }));
  assert.equal(estimate(o(), { objects: 1 }).planSeconds, 400);
  writeFileSync(file, saved);
  await decide(o(), id, approver, 'approve');
  await deploy(id);
  d = await getDeployment(o(), id, deployer);
  const v: any = d.verify;
  assert.equal(v.passed, true);
  assert.deepEqual(v.configCheck.mismatched, {});
  assert.deepEqual(v.configCheck.missing, []);
  assert.equal(d.watch!.status, 'scheduled');
  // Not due yet; then due and healthy; a later failure is found by the next watch.
  assert.deepEqual(await runDueWatches(o()), []);
  const later = new Date(Date.now() + 3 * 3600_000);
  assert.deepEqual(await runDueWatches(o(), later), [{ id, status: 'passed' }]);
  writeFileSync(join(o().runsDir, id, 'watch.json'), JSON.stringify({ dueAt: new Date().toISOString(), status: 'scheduled' }));
  env.prd.misconfiguredSources.add('HR');
  assert.deepEqual(await runDueWatches(o(), later), [{ id, status: 'failed' }]);
  d = await getDeployment(o(), id, deployer);
  assert.deepEqual(d.watch!.newlyFailingSources!.map((s) => s.name), ['HR']);
  assert.ok(d.events.some((e) => e.event === 'watched'));
});

test('config check notices someone else changed the target, and a deployed object that differs', async () => {
  policy({ checks: { verify_wait_seconds: 0, import_preview: false, config_check_after_deploy: true } });
  const id = await create();
  await decide(o(), id, approver, 'approve');
  env.prd.add(item('TRANSFORM', 'Someone Else', { type: 'lower' }));
  // Another deployment of the app that was written meanwhile is known here.
  env.prd.add(item('TRANSFORM', 'Known Change', { type: 'lower' }));
  mkdirSync(join(o().runsDir, 'OTHER-1'), { recursive: true });
  writeFileSync(join(o().runsDir, 'OTHER-1', 'plan.json'), JSON.stringify({ target: (await getDeployment(o(), id, deployer)).plan.target, adds: ['TRANSFORM::Known Change'], modifies: {} }));
  writeFileSync(join(o().runsDir, 'OTHER-1', 'deploy.json'), '{}');
  env.prd.notImportable.add('TRANSFORM');
  const j = await startDeploy(o(), id, deployer);
  await waitForJob(o().dataDir, j.id);
  const v: any = (await getDeployment(o(), id, deployer)).verify;
  assert.equal(v.passed, false);
  assert.deepEqual(v.configCheck.missing, ['TRANSFORM::New Transform']);
  assert.deepEqual(v.configCheck.otherChanges, ['TRANSFORM::Someone Else']);
  assert.equal(v.onFailure, 'report');
});

test('environment values: exact, contains, by type and by path', () => {
  const doc: any = { version: 1, objects: [
    { self: { type: 'SOURCE', name: 'AD' }, object: { connectorAttributes: { url: 'ldap://dev-dc', host: 'dev-dc' }, description: 'dev-dc' } },
    { self: { type: 'TRANSFORM', name: 'T' }, object: { attributes: { value: 'dev-dc' } } },
  ] };
  const r = substitute(doc, [{ find: 'dev-dc', replace: 'prod-dc', types: ['SOURCE'], path: 'connectorAttributes' }, { find: 'dev-dc', replace: 'X', mode: 'exact', types: ['TRANSFORM'] }]);
  assert.equal(r.bundle.objects[0].object!.connectorAttributes.url, 'ldap://prod-dc');
  assert.equal(r.bundle.objects[0].object!.description, 'dev-dc');
  assert.equal(r.bundle.objects[1].object!.attributes.value, 'X');
  assert.equal(doc.objects[0].object.connectorAttributes.url, 'ldap://dev-dc', 'original untouched');
  assert.equal(r.applied.length, 3);
  assert.equal(riskOf(['SOURCE::AD', 'RULE::x', 'WORKFLOW::y', 'ROLE::z'], undefined).level, 'high');
  assert.equal(riskOf(['ACCESS_PROFILE::a'], undefined).level, 'low');
});

test('evidence goes to a folder, Azure Blob and S3 with a SHA-256 manifest', async () => {
  const puts: { url: string; headers: any; body: Buffer }[] = [];
  const store = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { puts.push({ url: req.url!, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(201); res.end(); });
  });
  await new Promise<void>((r) => store.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    EVIDENCE_AZURE_SAS_URL: `${base}/evidence?sv=2021&sig=abc`, EVIDENCE_S3_ENDPOINT: `${base}/s3`,
    AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE', AWS_SECRET_ACCESS_KEY: 'secret',
  });
  try {
    const folder = join(env.dir, 'evidence-share');
    policy({ evidence: { folder, azure_blob: true, s3: { bucket: 'audit', prefix: 'isc', region: 'eu-west-1' } } });
    const id = await create();
    await decide(o(), id, approver, 'approve');
    await deploy(id);
    const d = await getDeployment(o(), id, deployer);
    assert.equal(d.evidence.length, 1);
    assert.deepEqual(d.evidence[0].results.map((r) => [r.destination, r.ok]), [['folder', true], ['azure_blob', true], ['s3', true]]);
    const manifest = JSON.parse(readFileSync(join(folder, id, 'evidence-manifest.json'), 'utf8'));
    for (const f of manifest.files) {
      assert.equal(createHash('sha256').update(readFileSync(join(folder, id, f.name))).digest('hex'), f.sha256, f.name);
    }
    for (const name of ['plan.json', 'approvals.json', 'deploy.json', 'verify.json', 'audit.jsonl', 'report.html']) assert.ok(existsSync(join(folder, id, name)), name);
    const az = puts.filter((p) => p.url.startsWith('/evidence/'));
    assert.ok(az.some((p) => p.url === `/evidence/${id}/plan.json?sv=2021&sig=abc` && p.headers['x-ms-blob-type'] === 'BlockBlob'));
    const s3 = puts.filter((p) => p.url.startsWith('/s3/'));
    assert.ok(s3.some((p) => p.url === `/s3/isc/${id}/evidence-manifest.json`));
    assert.ok(s3.every((p) => /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/eu-west-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(p.headers.authorization)));
    assert.deepEqual(d.evidenceChanged, []);
    // On request too; tampering with an exported file shows up.
    writeFileSync(join(o().runsDir, id, 'approvals.json'), '[]');
    assert.deepEqual((await getDeployment(o(), id, deployer)).evidenceChanged, ['approvals.json (changed)']);
    const rec = await exportEvidenceNow(o(), id, approver);
    assert.ok(rec.results.every((r) => r.ok));
  } finally {
    for (const k of ['EVIDENCE_AZURE_SAS_URL', 'EVIDENCE_S3_ENDPOINT', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) delete process.env[k];
    store.close();
  }
});

test('change windows go by the clock on the wall of their time zone, also when that clock changes', () => {
  const w = (o: object) => ({ change_windows: [{ days: [], time_zone: 'America/New_York', ...o }] }) as any;
  const open = (p: any, at: string) => windowProblem(p, 'target', new Date(at)) === null;
  // 20:00 to 22:00 in New York is 00:00 to 02:00 UTC in summer and 01:00 to 03:00 in winter.
  const evening = w({ start: '20:00', end: '22:00' });
  assert.deepEqual(['2026-10-31T23:59:00Z', '2026-11-01T00:00:00Z', '2026-11-01T01:59:00Z', '2026-11-01T02:00:00Z'].map((x) => open(evening, x)), [false, true, true, false]);
  assert.deepEqual(['2026-11-02T00:59:00Z', '2026-11-02T01:00:00Z', '2026-11-02T02:59:00Z', '2026-11-02T03:00:00Z'].map((x) => open(evening, x)), [false, true, true, false]);
  // The night the clock goes forward: 02:00 to 03:00 doesn't exist there. A window over midnight still ends where it says.
  const night = w({ start: '22:00', end: '02:30' });
  assert.deepEqual(['2026-03-08T06:59:00Z', '2026-03-08T07:00:00Z', '2026-03-08T07:29:00Z'].map((x) => open(night, x)), [true, false, false]);
  // The night it goes back, 01:30 comes twice, and both are inside.
  assert.deepEqual(['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z', '2026-11-01T07:30:00Z'].map((x) => open(night, x)), [true, true, false]);
  // The same moment is judged the same for an approver anywhere: Kolkata, Berlin and New York write it differently.
  for (const at of ['2026-06-10T06:30:00+05:30', '2026-06-10T03:00:00+02:00', '2026-06-09T21:00:00-04:00']) assert.equal(open(evening, at), true);
});

test('a deploy window until 23:59 is open to the end of the day', () => {
  const at = (t: string) => windowProblem({ change_windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:59' }] } as any, 'target', new Date(`2026-12-31T${t}Z`));
  assert.deepEqual([at('00:00:00'), at('23:58:30'), at('23:59:45')], [null, null, null]);
  const night = (t: string) => windowProblem({ change_windows: [{ days: [4], start: '22:00', end: '23:59' }] } as any, 'target', new Date(`2026-12-31T${t}Z`));
  assert.equal(night('23:59:59'), null);
  assert.match(night('21:59:59') ?? '', /Outside the change window/);
});
