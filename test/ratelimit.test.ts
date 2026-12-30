/**
 * SailPoint's per-tenant rate limits on Configuration Hub deploys and uploads (and connector rule deletions):
 * a long Retry-After stops the step and says when it can start, recorded as a wait rather than an error; a 429
 * without the header is tried a couple of times, then waits; and the app spaces its own calls per tenant.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { IscClient, retryAfterSeconds } from '../src/client';
import { deleteAdded } from '../src/cleanup';
import { RateLimitWait, configureRateLimits, reserve } from '../src/ratelimit';
import { item } from '../src/testing/fakeTenant';
import { exportConfig, useExtraTypes } from '../src/spconfig';
import { configureExtras } from '../src/coverage';
import { EXTRA_TYPES } from '../src/extratypes';
import { DEFAULT_POLICY } from '../src/policy';
import { Env, cli, planCHG1, setup } from './helpers';

let env: Env;
beforeEach(async () => {
  env = await setup();
  // A fresh shared record per test, and quick blind retries.
  process.env.ISCDM_DATA_DIR = env.dir;
  process.env.ISCDM_RETRY_BASE_SECONDS = '0.01';
});
afterEach(async () => { await env.stop(); });

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const events = (): { event: string; message?: string; until?: string; limit?: { per: number; minutes: number } }[] =>
  readFileSync('runs/CHG1/audit.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const count = (call: string) => env.prd.calls.filter((c) => c === call).length;
const DEPLOYS = 'POST /configuration-hub/v1/deploys';
const UPLOADS = 'POST /configuration-hub/v1/backups/uploads';
const HUB = { deploy_via: 'confighub', confighub_approval: 'ignore' };
const minutesFromNow = (iso: string) => (Date.parse(iso) - Date.now()) / 60_000;

test('Retry-After values: seconds, an HTTP date, zero, and nonsense', () => {
  assert.equal(retryAfterSeconds('540'), 540);
  assert.equal(retryAfterSeconds('0'), 0);
  const at = Date.parse('2026-12-15T14:00:00Z');
  assert.equal(retryAfterSeconds('Tue, 15 Dec 2026 14:09:00 GMT', at), 540);
  assert.equal(retryAfterSeconds(undefined), undefined);
  assert.equal(retryAfterSeconds('soon'), undefined);
});

test('a deploy refused with a 9-minute Retry-After waits, says when, and is not a failure', async () => {
  await planCHG1(HUB);
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  env.prd.rateLimit.set(DEPLOYS, { retryAfter: '540' });
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 75); // 75: try again later
  assert.equal(count(DEPLOYS), 1, 'no blind retries against a long limit');
  assert.ok(!existsSync('runs/CHG1/deploy.json'), 'nothing recorded as deployed');
  const wait = events().find((e) => e.event === 'deploy-waiting');
  assert.ok(wait, 'recorded as a wait');
  assert.match(wait!.message!, /^SailPoint refused this deploy because the tenant's allowance is used up\. SailPoint allows 5 deploys per 10 minutes on acme\. The next deploy can start at \d\d:\d\d \S+\. After refusals the app keeps to 4 per 10 minutes there for now\.$/);
  // The record keeps the allowance in use: slowed by one for a day, because the app's own count had room.
  assert.deepEqual(wait!.limit, { per: 4, minutes: 10 });
  assert.ok(Math.abs(minutesFromNow(wait!.until!) - 9) < 0.5);
  assert.ok(!events().some((e) => /fail/.test(e.event)), 'no failure in the record');

  // Trying again straight away is answered from the shared record, without calling ISC.
  env.prd.rateLimit.clear();
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 75);
  assert.equal(count(DEPLOYS), 1);

  // Once the time has come (simulated by clearing the record), the draft from the first attempt is deployed: no second upload.
  rmSync(join(env.dir, 'rate-limits.json'));
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  assert.equal(count(DEPLOYS), 2);
  assert.equal(count(UPLOADS), 1);
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 500);
  await cli('report', '--run', 'runs/CHG1');
  assert.match(readFileSync('runs/CHG1/report.html', 'utf8'), /Waits for the rate limits of SailPoint[\s\S]*SailPoint allows 5 deploys per 10 minutes/);
});

test('an upload refused with an 18-minute Retry-After changes nothing and says when', async () => {
  await planCHG1(HUB);
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  env.prd.rateLimit.set(UPLOADS, { retryAfter: '1080' });
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 75);
  const wait = events().find((e) => e.event === 'deploy-waiting')!;
  assert.match(wait.message!, /SailPoint allows 10 uploads to Configuration Hub per 20 minutes on acme\. The next upload to Configuration Hub can start at \d\d:\d\d \S+\./);
  assert.ok(Math.abs(minutesFromNow(wait.until!) - 18) < 0.5);
  assert.equal(count(UPLOADS), 1);
  assert.equal(count(DEPLOYS), 0);
  assert.equal(Object.keys(env.prd.drafts).length, 0);
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 100, 'target untouched');
});

test('a 429 without Retry-After is tried twice more, then waits until the window has surely passed', async () => {
  await planCHG1(HUB);
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  env.prd.rateLimit.set(DEPLOYS, { retryAfter: null });
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 75);
  assert.equal(count(DEPLOYS), 3);
  const wait = events().find((e) => e.event === 'deploy-waiting')!;
  assert.match(wait.message!, /SailPoint allows 5 deploys per 10 minutes on acme\. SailPoint didn't say when to try again; the next deploy can start by \d\d:\d\d \S+ at the latest\./);
  assert.ok(Math.abs(minutesFromNow(wait.until!) - 10) < 0.5);
});

test('a short Retry-After is waited out and the deploy goes ahead', async () => {
  await planCHG1(HUB);
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  env.prd.rateLimit.set(DEPLOYS, { retryAfter: '1', times: 1 });
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  assert.equal(count(DEPLOYS), 2);
  assert.ok(!events().some((e) => e.event === 'deploy-waiting'));
});

test('a record upload that has to wait leaves the deploy done and says the record was skipped', async () => {
  await planCHG1({ record_in_confighub: true });
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  env.prd.rateLimit.set(UPLOADS, { retryAfter: '1080' });
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  const d = json('runs/CHG1/deploy.json');
  assert.equal(d.confighubRecord.status, 'SKIPPED');
  assert.match(d.confighubRecord.message, /^Not recorded: .*SailPoint allows 10 uploads to Configuration Hub per 20 minutes on acme/);
  assert.equal(env.prd.objects['SOURCE::HR'].object!.connectorAttributes.pageSize, 500);
});

test('calls per deployment: the automatic route makes no Configuration Hub deploys; the Configuration Hub route makes 2 with its rollback', async () => {
  await planCHG1({ record_in_confighub: true });
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  assert.equal(count(DEPLOYS), 0);
  assert.equal(count(UPLOADS), 1, 'one record upload');
  await env.stop();

  env = await setup();
  process.env.ISCDM_DATA_DIR = env.dir;
  env.prd.breakOnDeploy = 'HR';
  await planCHG1({ ...HUB, auto_rollback: true });
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  assert.equal(await cli('verify', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--wait', '0'), 3); // failed, rolled back
  assert.equal(count(DEPLOYS), 2, 'deploy + automatic rollback');
  assert.equal(count(UPLOADS), 2);
  const ledger = json(join(env.dir, 'rate-limits.json'));
  assert.equal(ledger.acme.confighub_deploys.sent.length, 2);
  assert.equal(ledger.acme.confighub_uploads.sent.length, 2);
});

test('an automatic rollback that has to wait is recorded as waiting, with the time', async () => {
  env.prd.breakOnDeploy = 'HR';
  await planCHG1({ ...HUB, auto_rollback: true });
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  env.prd.rateLimit.set(DEPLOYS, { retryAfter: '540' }); // someone used the allowance in Configuration Hub meanwhile
  assert.equal(await cli('verify', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--wait', '0'), 3);
  const v = json('runs/CHG1/verify.json');
  assert.equal(v.rollback, undefined);
  assert.match(v.rollbackWaiting.message, /SailPoint allows 5 deploys per 10 minutes on acme\. The next deploy can start at \d\d:\d\d \S+\./);
  assert.ok(events().some((e) => e.event === 'rollback-waiting'));
});

test('the allowance is spaced per tenant: a sixth deploy inside 10 minutes waits without calling ISC', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iscdm-rl-'));
  configureRateLimits({ dir });
  for (let i = 0; i < 5; i++) await reserve('acme', 'confighub_deploys');
  await reserve('acme-qa', 'confighub_deploys'); // another tenant has its own allowance
  const e = await reserve('acme', 'confighub_deploys').catch((x) => x);
  assert.ok(e instanceof RateLimitWait);
  assert.ok(Math.abs(minutesFromNow(e.until.toISOString()) - 10) < 0.2);
  assert.match(e.message, /^SailPoint allows 5 deploys per 10 minutes on acme\. The next deploy can start at \d\d:\d\d \S+\.$/);
  // Everyone sharing the folder reads the same record.
  assert.equal(json(join(dir, 'rate-limits.json')).acme.confighub_deploys.sent.length, 5);
  // A deploy that keeps room for its own rollback needs 2 free.
  const dir2 = mkdtempSync(join(tmpdir(), 'iscdm-rl-'));
  configureRateLimits({ dir: dir2 });
  for (let i = 0; i < 4; i++) await reserve('acme', 'confighub_deploys');
  assert.ok((await reserve('acme', 'confighub_deploys', 2).catch((x) => x)) instanceof RateLimitWait);
  await reserve('acme', 'confighub_deploys'); // 1 still fits
});

test('a short wait for the allowance is waited out', async () => {
  configureRateLimits({ dir: mkdtempSync(join(tmpdir(), 'iscdm-rl-')), limits: { confighub_deploys: { per: 1, minutes: 0.02 } } }); // 1.2-second window
  await reserve('acme', 'confighub_deploys');
  const t = Date.now();
  await reserve('acme', 'confighub_deploys');
  assert.ok(Date.now() - t >= 1000);
});

test('rollback clean-up stops deleting connector rules once that allowance is used, and says when', async () => {
  configureRateLimits({ dir: env.dir });
  env.prd.add(item('CONNECTOR_RULE', 'Rule A', { type: 'BuildMap' }));
  env.prd.add(item('CONNECTOR_RULE', 'Rule B', { type: 'BuildMap' }));
  env.prd.rateLimit.set('DELETE /connector-rules/v1/*', { retryAfter: '1200' });
  const r = await deleteAdded(IscClient.fromEnv('ISC_DST'), ['CONNECTOR_RULE::Rule A', 'CONNECTOR_RULE::Rule B']);
  assert.deepEqual(r.deleted, []);
  assert.equal(r.failed.length, 2);
  for (const f of r.failed) assert.match(f.reason, /^Not deleted yet: .*SailPoint allows 10 connector rule deletions per 20 minutes on acme/);
  assert.equal(env.prd.calls.filter((c) => c.startsWith('DELETE /connector-rules/v1/')).length, 1, 'stops after the first refusal');
});

test('many roles are deleted 50 at a time, and what SailPoint leaves is deleted one by one', async () => {
  configureRateLimits({ dir: env.dir });
  const keys = Array.from({ length: 120 }, (_, i) => `ROLE::Acme ${i}`);
  for (const k of keys) env.prd.add(item('ROLE', k.slice(6), {}));
  env.prd.keptInBulk.add('ROLE::Acme 7');
  const said: string[] = [];
  const r = await deleteAdded(IscClient.fromEnv('ISC_DST'), keys, (x) => said.push(x));
  assert.deepEqual(r.failed, []);
  assert.deepEqual([...r.deleted].sort(), [...keys].sort());
  assert.ok(!keys.some((k) => k in env.prd.objects));
  assert.equal(env.prd.calls.filter((c) => c === 'POST /roles/v1/bulk-delete').length, 3);
  assert.equal(env.prd.calls.filter((c) => c.startsWith('DELETE /roles/v1/')).length, 1);
  assert.ok(said.includes('Deleting 120 added objects') && said.some((x) => /deletes 120 roles in 3 parts/.test(x)), said.join(' | '));
});

test('an ISC error through the SDK keeps its status and body in the message', async () => {
  const { ConfigurationHubApi } = await import('sailpoint-api-client');
  const c = IscClient.fromEnv('ISC_DST');
  const e = await c.call('Config Hub upload status', () => c.api(ConfigurationHubApi).getUploadedConfigurationV1({ id: 'missing' })).catch((x) => x);
  assert.equal(e.status, 404);
  assert.match(e.message, /^Config Hub upload status -> HTTP 404: /);
});

test('the allowances are settings: saved, read back by the deploy path, and checked', async () => {
  const { readSettings, validateSettings, writeSettings } = await import('../src/settings');
  const { loadPolicy } = await import('../src/policy');
  const path = join(env.dir, 'policy.json');
  const s = readSettings(path);
  assert.deepEqual(s.limits.rate_limits.confighub_deploys, { per: 5, minutes: 10 });
  s.limits.rate_limits.confighub_deploys = { per: 4, minutes: 15 };
  const ok = validateSettings(s, ['target']);
  assert.deepEqual(ok.problems, []);
  writeSettings(path, ok.settings, 'admin');
  assert.deepEqual(loadPolicy(path).rate_limits.confighub_deploys, { per: 4, minutes: 15 });
  assert.deepEqual(loadPolicy(path).rate_limits.confighub_uploads, { per: 10, minutes: 20 });
  s.limits.rate_limits.confighub_uploads = { per: 0, minutes: 20 };
  assert.ok(validateSettings(s, ['target']).problems.some((p) => /Configuration Hub uploads per tenant: calls/.test(p)));
});

test('a read SailPoint fails inside is tried again; a write never is', async () => {
  const c = new IscClient({ name: 'prd', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'x' } as never);
  env.prd.answers.set('GET /sources/v1/a/schedules', { status: 500, body: { detailCode: '500.0 Internal fault' }, times: 6 });
  env.prd.answers.set('GET /sources/v1/b/schedules', { status: 500, body: { detailCode: '500.0 Internal fault' } });
  env.prd.answers.set('POST /sources/v1/a/schedules', { status: 500, body: {} });
  assert.deepEqual((await c.request('Read', 'GET', '/sources/v1/a/schedules')).data, [], 'past the failures it gets the answer');
  await assert.rejects(c.request('Read', 'GET', '/sources/v1/b/schedules'), /HTTP 500/);
  assert.ok(count('GET /sources/v1/b/schedules') > 4 && count('GET /sources/v1/b/schedules') < 20, 'tried again with a pause, and not for ever');
  await assert.rejects(c.request('Write', 'POST', '/sources/v1/a/schedules', { data: {} }), /HTTP 500/);
  assert.equal(count('POST /sources/v1/a/schedules'), 1);
});

test('details are read for the sources asked about only, and for none when they are all new to the tenant', async () => {
  const p = JSON.parse(JSON.stringify(DEFAULT_POLICY));
  p.extras.features[EXTRA_TYPES.SOURCE_SCHEDULE.feature] = true;
  configureExtras(p);
  try {
    const c = new IscClient({ name: 'prd', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'x' });
    const reads = () => env.prd.calls.filter((x) => /^GET \/sources\/v1\/[^/]+\/schedules/.test(x)).length;
    for (const types of [['SOURCE', 'SOURCE_SCHEDULE'], ['TRANSFORM', 'SOURCE_SCHEDULE']]) {
      const before = reads();
      await exportConfig(c, types, 'x', undefined, undefined, ['SOURCE::Brand New']);
      assert.equal(reads(), before, `${types[0]}: nothing of other sources`);
      await exportConfig(c, types, 'x', undefined, undefined, ['SOURCE::HR']);
      assert.equal(reads(), before + 1, `${types[0]}: the one asked about`);
    }
  } finally { useExtraTypes(null); }
});

test('a record held by a computer whose network went away is waited for, not taken for an answer of SailPoint', async () => {
  configureRateLimits({ dir: env.dir });
  mkdirSync(join(env.dir, 'locks'), { recursive: true });
  const at = (ago: number) => { const f = join(env.dir, 'locks', 'rate-limits.lock'), t = new Date(Date.now() - ago); writeFileSync(f, JSON.stringify({ owner: 'LAPTOP-A#1', host: 'LAPTOP-A', at: t.toISOString() })); utimesSync(f, t, t); };
  at(23_000);
  const began = Date.now();
  await reserve('prd', 'confighub_deploys');
  assert.ok(Date.now() - began > 5_500, 'taken over when it is 30 seconds old');
  const c = new IscClient({ name: 'prd', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' });
  const { LockBusy } = await import('../src/shared');
  await assert.rejects(c.call('SPConfig export', async () => { throw new LockBusy({ owner: 'a', host: 'LAPTOP-A', at: new Date().toISOString() }, 'The rate-limit record'); }), /The rate-limit record is in use on LAPTOP-A/);
});
