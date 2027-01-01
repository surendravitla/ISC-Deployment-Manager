/**
 * Reading SailPoint's answers and remembering them per tenant: the rules file, signed observations, slowing down
 * after refusals the app's own count had room for, and the gate every call passes through.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { SourcesApi, TransformsApi, WorkflowsApi } from 'sailpoint-api-client';
import { IscClient, IscError } from '../src/client';
import { allowanceOf, configureGate, publishedUse, sameCall, floorOf, noteSurprise, observationsOf, resetGateMemory, restoreAllowance } from '../src/gate';
import { classify, endpointKey, featureOff, loadRules, markFeatureFixed, readObservations, updateObservations, useRulesFrom } from '../src/platform';
import { RateLimitWait, configureRateLimits } from '../src/ratelimit';
import { FakeTenant } from '../src/testing/fakeTenant';

let tenant: FakeTenant;
let dir: string;
let client: IscClient;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'iscdm-pl-'));
  configureRateLimits({ dir, maxWaitSeconds: 1 });
  configureGate();
  resetGateMemory();
  tenant = new FakeTenant('acme');
  await tenant.start();
  client = new IscClient({ name: 'acme', baseUrl: tenant.baseUrl, clientId: 'id', clientSecret: 'secret' });
});
afterEach(async () => {
  await tenant.stop();
  configureRateLimits({ dir: null, maxWaitSeconds: 90 });
});

const day = (d: string) => ({ at: `${d}T10:00:00.000Z`, status: 429, call: 'POST /configuration-hub/v1/deploys', message: 'rate limit exceeded' });

test('calls are named the same way whatever the id: "POST /transforms/v1/{id}"', () => {
  assert.equal(endpointKey('put', 'https://acme.api.identitynow.com/transforms/v1/2c9180835d2e5168015d32f890ca1581'), 'PUT /transforms/v1/{id}');
  assert.equal(endpointKey('delete', '/connector-rules/v1/8a0b2c4d-1e2f-4a5b-9c8d-7e6f5a4b3c2d/'), 'DELETE /connector-rules/v1/{id}');
  assert.equal(endpointKey('get', '/v3/sources?limit=250'), 'GET /v3/sources');
});

test('an answer is read with the rules file: a switched-off feature, a missing permission, and one it does not know', () => {
  const off = classify({ status: 403, data: { messages: [{ text: 'External HTTP action is disabled for this tenant' }] }, method: 'POST', url: '/v2025/workflows', tenant: 'acme' });
  assert.equal(off.category, 'feature_disabled');
  assert.equal(off.feature, 'workflow-http-action');
  assert.match(off.plain, /on acme\./);
  const scope = classify({ status: 403, data: { detailCode: '403 Forbidden', messages: [{ text: 'The server understood the request but refuses to authorize it. Missing scope idn:transform:manage' }] }, method: 'POST', url: '/transforms/v1', tenant: 'acme' });
  assert.equal(scope.category, 'permission');
  const other = classify({ status: 404, data: {}, method: 'GET', url: '/v3/sources/x1', tenant: 'acme' });
  assert.equal(other.category, 'not_found');
  assert.equal(other.rule, null);
});

test('observations are signed: a hand edit is noticed and the last state the app saved is used', async () => {
  await updateObservations(dir, 'acme', (o) => { o.notices.x = { id: 'x', kind: 'clock', plain: 'saved by the app', next: '', firstSeen: 'a', lastSeen: 'a', count: 1 }; });
  assert.equal(readObservations(dir, 'acme').notices.x.plain, 'saved by the app');
  const path = join(dir, 'observations', 'acme.json');
  const f = JSON.parse(readFileSync(path, 'utf8'));
  f.body = f.body.replace('saved by the app', 'changed by hand');
  writeFileSync(path, JSON.stringify(f));
  const o = readObservations(dir, 'acme');
  assert.equal(o.notices.x.plain, 'saved by the app');
  assert.ok(o.editedOutside);
  assert.match(o.notices['edited-outside'].plain, /changed outside the app/);
});

test('floors: half the published allowance, never below a deploy and its rollback; 1 for a learned one', () => {
  assert.equal(floorOf('confighub_deploys', { per: 5 }, true), 2);
  assert.equal(floorOf('confighub_deploys', { per: 3 }, true), 2);
  assert.equal(floorOf('confighub_uploads', { per: 10 }, true), 5);
  assert.equal(floorOf('call:POST /v2025/workflows', { per: 4 }, false), 1);
});

test('refusals with room: slowed for a day; several on one day count once; three different days make it last', async () => {
  const key = 'confighub_deploys' as const;
  const pub = { per: 5, minutes: 10 };
  await noteSurprise('acme', key, day('2026-12-01'));
  await noteSurprise('acme', key, { ...day('2026-12-01'), at: '2026-12-01T15:00:00.000Z' });
  let seen = observationsOf('acme').limits['POST /configuration-hub/v1/deploys'];
  assert.deepEqual(seen.surpriseDays, ['2026-12-01']);
  assert.equal(seen.refusals, 2);
  assert.deepEqual(allowanceOf('acme', key, pub, Date.parse('2026-12-01T16:00:00Z')), { per: 4, minutes: 10 });
  assert.deepEqual(allowanceOf('acme', key, pub, Date.parse('2026-12-03T16:00:00Z')), pub, 'back to the published allowance after a day');
  await noteSurprise('acme', key, day('2026-12-02'));
  await noteSurprise('acme', key, day('2026-12-04'));
  seen = observationsOf('acme').limits['POST /configuration-hub/v1/deploys'];
  assert.ok(seen.lasting);
  assert.deepEqual(allowanceOf('acme', key, pub, Date.parse('2026-12-20T16:00:00Z')), { per: 2, minutes: 10 }, 'never below the floor');
  assert.match(observationsOf('acme').notices['limit:POST /configuration-hub/v1/deploys'].plain, /3 different days/);
  await restoreAllowance('acme', 'POST /configuration-hub/v1/deploys');
  assert.deepEqual(allowanceOf('acme', key, pub), pub);
});

test('a call with a published allowance is counted: the eleventh transform in 5 minutes waits without calling ISC', async () => {
  const api = client.api(TransformsApi);
  for (let i = 0; i < 10; i++) await client.call('create transform', () => api.createTransformV1({ transform: { name: `T${i}`, type: 'lower', attributes: {} } as any })).catch(() => undefined);
  const before = tenant.calls.length;
  await assert.rejects(client.call('create transform', () => api.createTransformV1({ transform: { name: 'T10', type: 'lower', attributes: {} } as any })),
    (e: unknown) => e instanceof RateLimitWait && /SailPoint allows 10 new transforms per 5 minutes on acme/.test(e.message));
  assert.equal(tenant.calls.length, before, 'not sent');
});

test('a refusal on a call with no published allowance teaches one, and everyone waits for it', async () => {
  const api = client.api(WorkflowsApi);
  const call = () => client.call('create workflow', () => api.createWorkflowV1({ createWorkflowV1Request: { name: 'Acme joiner' } as any }), 0);
  const path = (): string => tenant.calls.filter((c) => c.startsWith('POST ') && /workflows/.test(c))[0];
  await call().catch(() => undefined);
  await call().catch(() => undefined);
  tenant.rateLimit.set(path(), { retryAfter: '600' });
  await assert.rejects(call(), /HTTP 429|SailPoint refused/);
  const learned = Object.values(observationsOf('acme').limits)[0];
  assert.equal(learned.source, 'learned');
  assert.equal(learned.per, 2, 'the two calls that went through');
  tenant.rateLimit.clear();
  const before = tenant.calls.length;
  await assert.rejects(call(), (e: unknown) => e instanceof RateLimitWait);
  assert.equal(tenant.calls.length, before, 'the wait is answered from the shared record');
});

test('a switched-off feature is remembered for the tenant with SailPoint\'s words, until an admin marks it fixed', async () => {
  const api = client.api(WorkflowsApi);
  tenant.answers.set('POST /workflows/v1', { status: 403, body: { messages: [{ text: 'External HTTP action is disabled for this tenant' }] } });
  tenant.answers.set('POST /v3/workflows', { status: 403, body: { messages: [{ text: 'External HTTP action is disabled for this tenant' }] } });
  tenant.answers.set('POST /v2025/workflows', { status: 403, body: { messages: [{ text: 'External HTTP action is disabled for this tenant' }] } });
  await assert.rejects(client.call('create workflow', () => api.createWorkflowV1({ createWorkflowV1Request: { name: 'Acme mover' } as any }), 0),
    (e: unknown) => e instanceof IscError && e.plain?.category === 'feature_disabled' && /switched off/.test(e.plain.text));
  const off = featureOff(observationsOf('acme'), 'workflow-http-action');
  assert.ok(off);
  assert.equal(off!.evidence.status, 403);
  await updateObservations(dir, 'acme', (o) => markFeatureFixed(o, 'workflow-http-action', 'Test approver'));
  assert.equal(featureOff(readObservations(dir, 'acme'), 'workflow-http-action'), null);
});

test('a write is never redirected: the move is reported instead', async () => {
  const api = client.api(TransformsApi);
  tenant.answers.set('POST /transforms/v1', { status: 307, headers: { Location: 'https://elsewhere.example.com/transforms/v1' } });
  tenant.answers.set('POST /v3/transforms', { status: 307, headers: { Location: 'https://elsewhere.example.com/transforms/v1' } });
  await assert.rejects(client.call('create transform', () => api.createTransformV1({ transform: { name: 'Acme', type: 'lower', attributes: {} } as any }), 0), /HTTP 307/);
  assert.ok(Object.values(observationsOf('acme').notices).some((n) => n.kind === 'moved'));
});

test("the computer's clock is compared with SailPoint's", async () => {
  tenant.clockOffsetMs = -10 * 60_000;
  await client.call('list sources', () => client.api(SourcesApi).listSourcesV1());
  const n = observationsOf('acme').notices.clock;
  assert.match(n.plain, /about 10 minutes ahead of SailPoint's/);
});

test('reads are paced under the per-client allowance', async () => {
  writeFileSync(join(dir, 'platform-rules.json'), JSON.stringify({
    ...JSON.parse(readFileSync(join(__dirname, '..', '..', 'rules', 'platform-rules.json'), 'utf8')),
    limits: { published: {}, reads_per_client: { per: 10, seconds: 0.4, pace_at: 0.2 } },
  }));
  const start = Date.now();
  for (let i = 0; i < 5; i++) await client.call('list sources', () => client.api(SourcesApi).listSourcesV1());
  assert.ok(Date.now() - start >= 700, 'two per 0.4 seconds');
});

test('proxy and trusted certificate are settings, with no password in the proxy address', async () => {
  const { readSettings, validateSettings, writeSettings } = await import('../src/settings');
  const { loadPolicy } = await import('../src/policy');
  const path = join(dir, 'policy.json');
  const s = readSettings(path);
  assert.deepEqual(s.limits.network, { proxy: '', no_proxy: '', ca_file: '' });
  const pem = join(dir, 'acme-proxy.pem');
  writeFileSync(pem, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
  s.limits.network = { proxy: 'http://proxy.acme.example:8080', no_proxy: 'localhost', ca_file: pem };
  const ok = validateSettings(s, ['target']);
  assert.deepEqual(ok.problems, []);
  writeSettings(path, ok.settings, 'Test approver');
  assert.equal(loadPolicy(path).network.proxy, 'http://proxy.acme.example:8080');
  s.limits.network = { proxy: 'http://user:secret@proxy.acme.example:8080', no_proxy: '', ca_file: join(dir, 'missing.pem') };
  const bad = validateSettings(s, ['target']).problems;
  assert.ok(bad.some((p) => /leave the user name and password out/.test(p)));
  assert.ok(bad.some((p) => /isn't a readable certificate file/.test(p)));
});

// ---------------------------------------------------------------------------------------- visibility

test('an object added to the target while a plan reads it is read again; another type for a transform stops the plan', async () => {
  const { setup, cli } = await import('./helpers');
  const env = await setup();
  const planned = async (run: string, more: string[] = []) => { await cli('plan', '--bundle', 'bundle.json', '--run', `runs/${run}`, '--ticket', run, '--author', 'Test author', '--canaries', 'canaries.txt', ...more); return JSON.parse(readFileSync(`runs/${run}/plan.json`, 'utf8')); };
  try {
    const own = env.sbx.objects['TRANSFORM::Cost Center'] ?? Object.values(env.sbx.objects).find((o) => o.self!.type === 'TRANSFORM')!;
    const name = String(own.self!.name);
    writeFileSync('select.txt', `TRANSFORM::${name}\n`);
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    env.prd.addedAfterExport.push({ version: 1, self: { type: 'TRANSFORM', id: 'late1', name: 'Acme Late' }, object: { name: 'Acme Late', type: 'static', attributes: { value: 'x' } } });
    assert.deepEqual((await planned('L1')).blockers.filter((b: string) => /Visibility/.test(b)), []);
    assert.ok(env.prd.objects['TRANSFORM::Acme Late'], 'it was added meanwhile');
    const there = env.prd.objects[`TRANSFORM::${name}`] ?? env.prd.add({ version: 1, self: { type: 'TRANSFORM', id: 'tt1', name }, object: structuredClone(own.object!) } as any);
    void there;
    (env.prd.objects[`TRANSFORM::${name}`].object as any).type = 'otherType';
    assert.match((await planned('L2')).blockers.join(' '), /doesn't let the type of an existing transform be changed \(it is "otherType" in acme/);
  } finally {
    await env.stop();
  }
});

test('visibility: a sign-in with a lower user level blocks the plan and says why', async () => {
  const { setup, cli } = await import('./helpers');
  const env = await setup();
  try {
    env.prd.tokenClaims = { authorities: ['ROLE_SUBADMIN'], scope: ['sp:scopes:all'] };
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG1', '--ticket', 'CHG1', '--author', 'Test author', '--canaries', 'canaries.txt'), 1, 'a blocked plan');
    const p = JSON.parse(readFileSync('runs/CHG1/plan.json', 'utf8'));
    assert.ok(p.blockers.some((b: string) => /^Visibility: The sign-in for acme has the user level ROLE_SUBADMIN/.test(b)), p.blockers.join('\n'));
  } finally {
    await env.stop();
  }
});

test('visibility: scopes are read from the PAT itself; sp:scopes:all passes, named scopes are checked against the deployed types', async () => {
  const { checkVisibility } = await import('../src/visibility');
  tenant.tokenClaims = { authorities: ['sp:user', 'ORG_ADMIN'], scope: ['Bg=='] };
  client = new IscClient({ name: 'acme', baseUrl: tenant.baseUrl, clientId: 'pat-acme', clientSecret: 'secret' });
  tenant.answers.set('GET /personal-access-tokens/v1', { status: 200, body: [{ id: 'pat-acme', scope: ['sp:scopes:all'] }] });
  let v = await checkVisibility(client, 'target', ['SOURCE', 'TRANSFORM'], null);
  assert.deepEqual([v.warnings, v.problems, v.scopes], [[], [], ['sp:scopes:all']]);
  tenant.answers.set('GET /personal-access-tokens/v1', { status: 200, body: [{ id: 'pat-acme', scope: ['idn:transform:read', 'idn:sources:manage'] }] });
  v = await checkVisibility(client, 'source', ['SOURCE', 'TRANSFORM'], null);
  assert.deepEqual(v.warnings, [], 'reading the sandbox: transform read and source manage are enough');
  v = await checkVisibility(client, 'target', ['SOURCE', 'TRANSFORM', 'ROLE'], null, { scopeTypes: ['TRANSFORM'] });
  assert.equal(v.warnings.length, 1, 'only the deployed type is checked');
  assert.match(v.warnings[0], /^The personal access token used for acme has no right of its own to change transform objects: it has none of the scopes idn:transform:manage\. Its scopes are idn:transform:read, idn:sources:manage\./);
  assert.deepEqual(v.problems, []);
});

test('visibility: an API client\'s scopes are read when the credential is not the owner\'s PAT; unreadable scopes are only noted', async () => {
  const { checkVisibility } = await import('../src/visibility');
  client = new IscClient({ name: 'acme', baseUrl: tenant.baseUrl, clientId: 'client-acme', clientSecret: 'secret' });
  tenant.answers.set('GET /personal-access-tokens/v1', { status: 200, body: [] });
  tenant.answers.set('GET /oauth-clients/v1/client-acme', { status: 200, body: { id: 'client-acme', scope: ['idn:transform:manage'] } });
  let v = await checkVisibility(client, 'target', ['TRANSFORM'], null);
  assert.deepEqual(v.warnings, []);
  v = await checkVisibility(client, 'target', ['SOURCE'], null);
  assert.match(v.warnings[0], /^The API client used for acme has no right of its own to change source objects/);
  tenant.answers.clear();
  v = await checkVisibility(client, 'target', ['SOURCE'], null);
  assert.deepEqual(v.warnings, []);
  assert.match(v.notes.join(' '), /scopes of the credential used for acme couldn't be read/);
});

test('visibility: an export that sees fewer objects than the list count blocks the plan', async () => {
  const { checkVisibility, countByType } = await import('../src/visibility');
  const { exportConfig } = await import('../src/spconfig');
  const { item } = await import('../src/testing/fakeTenant');
  process.env.ISCDM_VISIBILITY_RECOUNT_SECONDS = '0';
  try {
    for (const n of ['Acme HR', 'Acme Directory', 'Acme Badges']) tenant.add(item('SOURCE', n, {}));
    tenant.hiddenFromExport.add('SOURCE::Acme Badges');
    const doc = await exportConfig(client, ['SOURCE']);
    const v = await checkVisibility(client, 'target', ['SOURCE'], countByType(doc, ['SOURCE']));
    const { namesByType } = await import('../src/visibility');
    let v2 = await checkVisibility(client, 'target', ['SOURCE'], countByType(doc, ['SOURCE']));
    assert.match(v2.problems[0], /^acme shows 2 source objects in the export but 3 by count header of \/sources\/v1\./, 'without names: counts only');
    v2 = await checkVisibility(client, 'target', ['SOURCE'], countByType(doc, ['SOURCE']), { names: namesByType(doc, ['SOURCE']) });
    assert.deepEqual(v2.counts, [{ type: 'SOURCE', exported: 2, second: 3, via: 'count header of /sources/v1', agrees: false }]);
    assert.match(v2.problems[0], /^acme lists 1 source object that the export doesn't have: Acme Badges\./);
    void v;
  } finally {
    delete process.env.ISCDM_VISIBILITY_RECOUNT_SECONDS;
  }
});

test('visibility: search that is catching up is counted again, and search behind the export never blocks', async () => {
  const { checkVisibility } = await import('../src/visibility');
  const { item } = await import('../src/testing/fakeTenant');
  process.env.ISCDM_VISIBILITY_RECOUNT_SECONDS = '0,0,0';
  try {
    tenant.add(item('ROLE', 'Acme Engineering', {}));
    tenant.add(item('ROLE', 'Acme Finance', {}));
    tenant.searchLag.set('ROLE::Acme Finance', 2);
    let v = await checkVisibility(client, 'target', ['ROLE'], { ROLE: 2 });
    assert.deepEqual(v.problems, []);
    assert.equal(v.counts[0].agrees, true);
    tenant.searchLag.set('ROLE::Acme Finance', 10);
    v = await checkVisibility(client, 'target', ['ROLE'], { ROLE: 2 });
    assert.equal(v.problems.length, 0, 'search behind the export hides nothing from the plan');
    assert.match(v.notes.join(' '), /the export has 1 more than search count \(roles\)/);
    // After a rollback search still counts what was deleted; SailPoint's own list decides.
    tenant.searchLag.clear();
    tenant.searchStillHas.set('roles', 5);
    const names = { ROLE: ['Acme Engineering', 'Acme Finance'] };
    v = await checkVisibility(client, 'target', ['ROLE'], { ROLE: 2 }, { names });
    assert.deepEqual(v.problems, []);
    assert.match(v.notes.join(' '), /search still counts 5 that aren't there any more/);
    v = await checkVisibility(client, 'target', ['ROLE'], { ROLE: 1 }, { names: { ROLE: ['Acme Finance'] } });
    assert.match(v.problems.join(' '), /1 role object that the export doesn't have: Acme Engineering/);
  } finally {
    delete process.env.ISCDM_VISIBILITY_RECOUNT_SECONDS;
  }
});

test('lists are read to the end even when a call gives fewer per page than asked for', async () => {
  const { listSources } = await import('../src/sanity');
  const { item } = await import('../src/testing/fakeTenant');
  for (let i = 0; i < 7; i++) tenant.add(item('SOURCE', `Acme ${i}`, {}));
  tenant.pageCap = 3;
  const all = await listSources(client);
  assert.equal(all.length, 7);
});

test('a failing source whose connector answers with an error page is described in plain words', async () => {
  const { checkSources } = await import('../src/sanity');
  const { item } = await import('../src/testing/fakeTenant');
  tenant.add(item('SOURCE', 'Acme Directory', {}));
  tenant.brokenSources.add('Acme Directory');
  tenant.brokenDetail = 'Exception in Test Connection. Message: 502 : <html> <head><title>502 Bad Gateway</title></head> <body> <center><h1>502 Bad Gateway</h1></center> </body></html>';
  try {
    const row = (await checkSources(client, ['Acme Directory'])).find((s) => s.name === 'Acme Directory')!;
    assert.equal(row.ok, false);
    assert.doesNotMatch(row.detail, /[<>]/);
    assert.match(row.detail, /502 Bad Gateway/);
  } finally {
    tenant.brokenSources.delete('Acme Directory');
    tenant.brokenDetail = '';
  }
});

test('a list that ends before the total SailPoint gave is refused, not used', async () => {
  const { listAll } = await import('../src/visibility');
  await assert.rejects(listAll('List acme things', async (limit, offset) => ({
    data: offset === 0 ? [1, 2] : [], headers: { 'x-total-count': '5' },
  }) as any), /SailPoint said 5 but gave 2/);
});

// ---------------------------------------------------------------------------------------- plan checks

test('plan checks: an HTTP-action workflow is never a blocker; once the tenant has refused one, the caution says so', async () => {
  const { planChecks } = await import('../src/planchecks');
  const { changeObservations } = await import('../src/gate');
  const { item } = await import('../src/testing/fakeTenant');
  const flow = item('WORKFLOW', 'Acme joiner', { definition: { start: 'Call', steps: { Call: { actionId: 'sp:http', attributes: { url: 'https://hr.acme.example' } } } } });
  let r = await planChecks(client, { objects: [flow] } as any);
  assert.equal(r.blockers.length, 0);
  assert.match(r.cautions[0].text, /^WORKFLOW::Acme joiner has an HTTP action \(Call\).*skips this workflow and deploys the rest/);
  await changeObservations('acme', (o) => noteFeatureOffFor(o));
  r = await planChecks(client, { objects: [flow] } as any);
  assert.equal(r.blockers.length, 0);
  assert.match(r.cautions[0].text, /SailPoint has switched off .* on acme\..*SailPoint last said so on 2026-12-15\. If SailPoint still refuses it/);
  await changeObservations('acme', (o) => markFeatureFixed(o, 'workflow-http-action', 'Test approver'));
  r = await planChecks(client, { objects: [flow] } as any);
  assert.match(r.cautions[0].text, /SailPoint does not allow such workflows on every tenant/);
});

function noteFeatureOffFor(o: any): void {
  const { noteFeatureOff: note } = require('../src/platform');
  const c = classify({ status: 403, data: 'External HTTP action is disabled for this tenant', method: 'PUT', url: '/v2025/workflows/abc', tenant: 'acme' });
  note(o, c, { at: '2026-12-15T09:00:00.000Z', status: 403, call: c.endpoint, message: c.message });
}

test('plan checks: secrets the export leaves out, very large workflows, and owners who are missing, doubled or inactive', async () => {
  const { planChecks } = await import('../src/planchecks');
  const { item } = await import('../src/testing/fakeTenant');
  tenant.addIdentity('i1', 'Acme Leaver', 'Employees', {});
  tenant.addIdentity('i2', 'Acme Shared Name', 'Employees', {});
  tenant.addIdentity('i3', 'Acme Shared Name', 'Employees', {});
  tenant.inactiveIdentities.add('i1');
  const big = 'x'.repeat(1_600_000);
  const r = await planChecks(client, { objects: [
    item('WORKFLOW', 'Acme mover', { owner: { type: 'IDENTITY', name: 'Acme Leaver' }, definition: { steps: { Send: { actionId: 'sp:send-email', attributes: { clientSecret: '', password: null } } } } }),
    item('WORKFLOW', 'Acme bulk', { owner: { type: 'IDENTITY', name: 'Acme Shared Name' }, definition: { steps: {}, note: big } }),
    item('ROLE', 'Acme Admins', { owner: { type: 'IDENTITY', name: 'Acme Missing Owner' } }),
  ] } as any);
  const ids = r.cautions.map((c) => c.id).sort();
  assert.deepEqual(ids, ['owner-inactive:Acme Leaver', 'owner-missing:Acme Missing Owner', 'secrets:WORKFLOW::Acme mover', 'size:WORKFLOW::Acme bulk']);
  assert.match(r.blockers.join(), /^2 people in acme are named "Acme Shared Name" \(owner of WORKFLOW::Acme bulk\)/);
  assert.match(r.cautions.find((c) => c.id.startsWith('secrets'))!.text, /2 fields that hold secrets \(steps\.Send\.attributes\.clientSecret, steps\.Send\.attributes\.password\)/);
});

test('Settings › Platform lists what was learned per tenant; an admin marks a feature fixed and restores an allowance', async () => {
  const { setup } = await import('./helpers');
  const { getPlatform, changePlatform } = await import('../src/engine');
  const { changeObservations } = await import('../src/gate');
  const env = await setup();
  try {
    writeFileSync('policy.json', JSON.stringify({ roles: { admins: { groups: [], users: ['Test admin'] } } }));
    const o = { runsDir: 'runs', dataDir: '.', policyPath: 'policy.json' };
    const admin = { name: 'Test admin' };
    let view = await getPlatform(o, admin);
    assert.deepEqual(view.tenants, []);
    await changeObservations('acme', (obs) => noteFeatureOffFor(obs));
    await noteSurprise('acme', 'confighub_deploys', { at: new Date().toISOString(), status: 429, call: 'POST /configuration-hub/v1/deploys', message: '' });
    view = await getPlatform(o, admin);
    const t = view.tenants[0];
    assert.equal(t.tenant, 'acme');
    assert.equal(t.features[0].status, 'off');
    assert.deepEqual(t.limits.map((l) => [l.call, l.published, l.keptTo]), [['POST /configuration-hub/v1/deploys', '5 per 10 minutes', '4 per 10 minutes']]);
    view = await changePlatform(o, admin, { tenant: 'acme', action: 'mark-fixed', feature: 'workflow-http-action' });
    assert.equal(view.tenants[0].features[0].status, 'fixed');
    assert.equal(view.tenants[0].features[0].fixedBy, 'Test admin');
    await assert.rejects(changePlatform(o, { name: 'Test author' }, { tenant: 'acme', action: 'dismiss', notice: 'clock' }), /admins/);
    view = await changePlatform(o, admin, { tenant: 'acme', action: 'restore-limit', call: 'POST /configuration-hub/v1/deploys' });
    assert.deepEqual(view.tenants[0].limits, []);
    assert.match(readFileSync('observations/changes.jsonl', 'utf8'), /"action":"restore-limit"/);
  } finally {
    await env.stop();
  }
});

test('running SailPoint tasks are noted at deploy time, without stopping the deploy', async () => {
  const { runningTasks } = await import('../src/pipeline');
  assert.deepEqual(await runningTasks(client), [], 'nothing listed');
  tenant.answers.set('GET /task-status/v1', { status: 200, body: [{ type: 'IDENTITY_REFRESH' }, { type: 'CLOUD_ACCOUNT_AGGREGATION' }] });
  assert.deepEqual(await runningTasks(client), ['identity refresh', 'account aggregation']);
});

test('visibility: a sign-in that does not give its user level is a caution the approver acknowledges', async () => {
  const { checkVisibility } = await import('../src/visibility');
  const v = await checkVisibility(client, 'target', ['SOURCE'], null);
  assert.deepEqual(v.problems, []);
  assert.equal(v.cautions.length, 1);
  assert.equal(v.cautions[0].id, 'level-unchecked:target:acme');
  assert.match(v.cautions[0].text, /didn't give its user level or scopes/);
  tenant.tokenClaims = { scope: ['sp:scopes:all'] };
  client = new IscClient({ name: 'acme', baseUrl: tenant.baseUrl, clientId: 'id', clientSecret: 'secret' });
  const w = await checkVisibility(client, 'target', ['SOURCE'], null);
  assert.match(w.cautions[0].text, /doesn't say its user level/);
});

test('a plan carries the unread-level caution, and approving records that it was acknowledged', async () => {
  const { setup, cli } = await import('./helpers');
  const env = await setup();
  try {
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG1', '--ticket', 'CHG1', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
    const p = JSON.parse(readFileSync('runs/CHG1/plan.json', 'utf8'));
    assert.ok(p.cautions.some((c: { id: string }) => c.id === 'level-unchecked:target:acme'));
    assert.equal(await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver'), 0);
    const a = JSON.parse(readFileSync('runs/CHG1/approvals.json', 'utf8'))[0];
    assert.ok(a.acknowledged.includes('level-unchecked:target:acme'));
  } finally {
    await env.stop();
  }
});

test('reasons a deploy pauses: allowance, sign-in rejected after a secret rotation, SailPoint down, another job running', async () => {
  const { pauseReasonOf } = await import('../src/pipeline');
  const busy = Object.assign(new IscError('x', 409), { plain: { text: '', next: '', category: 'busy' } });
  assert.equal(pauseReasonOf(new IscError('Create role -> HTTP 401: {}', 401)), 'sign-in');
  assert.equal(pauseReasonOf(new IscError('Create role -> HTTP 503: {}', 503)), 'unavailable');
  assert.equal(pauseReasonOf(busy), 'busy');
  assert.equal(pauseReasonOf(new IscError('Create role -> HTTP 400: bad', 400)), null);
  const c = classify({ status: 409, data: { messages: [{ text: 'Another import is already in progress' }] }, method: 'POST', url: '/sp-config/v1/import', tenant: 'acme' });
  assert.equal(c.category, 'busy');
});

test('a burst of 300 lookups stays under the per-client allowance', async () => {
  writeFileSync(join(dir, 'platform-rules.json'), JSON.stringify({
    ...JSON.parse(readFileSync(join(__dirname, '..', '..', 'rules', 'platform-rules.json'), 'utf8')),
    limits: { published: {}, reads_per_client: { per: 100, seconds: 0.2, pace_at: 0.8 } },
  }));
  // When each call reached the tenant: what the pacing controls (when answers come back depends on the machine's load).
  const first = tenant.callTimes.length;
  await Promise.all(Array.from({ length: 300 }, async () => {
    await client.call('list sources', () => client.api(SourcesApi).listSourcesV1());
  }));
  const times = tenant.callTimes.slice(first).filter((_, n) => tenant.calls[first + n].startsWith('GET /sources')).sort((a, b) => a - b);
  assert.equal(times.length, 300);
  // 80 are let through in each 0.2 seconds, so 300 take at least 0.55 seconds however busy the machine is.
  assert.ok(times[299] - times[0] >= 500, `300 calls took ${times[299] - times[0]} ms`);
  // Arrival times bunch up on a busy machine, so the window is checked with room: never two windows' worth at once.
  for (let i = 160; i < times.length; i++) assert.ok(times[i] - times[i - 160] >= 150, `no more than 160 in any 0.15 seconds (at ${i})`);
});

test("visibility: SailPoint's built-in objects, listed but never exported, don't block; nor does an export that sees more", async () => {
  const { checkVisibility, countByType, namesByType } = await import('../src/visibility');
  const { exportConfig } = await import('../src/spconfig');
  const { item } = await import('../src/testing/fakeTenant');
  for (const n of ['Acme HR', 'Acme Directory']) tenant.add(item('SOURCE', n, {}));
  tenant.add(item('SOURCE', 'Built-in Source', { internal: true }));
  tenant.hiddenFromExport.add('SOURCE::Built-in Source');
  const doc = await exportConfig(client, ['SOURCE']);
  let v = await checkVisibility(client, 'target', ['SOURCE'], countByType(doc, ['SOURCE']), { names: namesByType(doc, ['SOURCE']) });
  assert.deepEqual(v.problems, []);
  assert.match(v.notes.join(' '), /1 built-in object listed by SailPoint is never exported/);
  v = await checkVisibility(client, 'target', ['SOURCE'], { SOURCE: 5 }, { names: { SOURCE: ['a', 'b', 'c', 'd', 'e'] } });
  assert.deepEqual(v.problems, []);
  assert.match(v.notes.join(' '), /the export has 2 more than count header of \/sources\/v1; that can't hide anything/);
});

test('test identities can be typed as ids or names; one not found, or found twice, blocks the plan with a clear reason', async () => {
  const { resolveIdentities } = await import('../src/pipeline');
  tenant.addIdentity('id-acme-1', 'Acme Tester', 'Employees', {});
  tenant.addIdentity('id-acme-2', 'Acme Twin', 'Employees', {});
  tenant.addIdentity('id-acme-3', 'Acme Twin', 'Employees', {});
  const r = await resolveIdentities(client, ['id-acme-1', 'Acme Tester', 'Acme Nobody', 'Acme Twin']);
  assert.deepEqual(r.ids, ['id-acme-1']);
  assert.deepEqual(r.problems, [
    'Test identity "Acme Nobody" isn\'t in acme. Enter an identity ID or the person\'s name exactly, one per line.',
    'More than one identity in acme matches "Acme Twin". Enter the ID of the right one: Acme Twin, Employees: id-acme-2; Acme Twin, Employees: id-acme-3.',
  ]);
});

test('a rules copy in the data folder is used by calls that name no folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rules-'));
  const copy = JSON.parse(JSON.stringify(loadRules(null)));
  copy.version = 'local-test';
  copy.endpoint_headers = { ...(copy.endpoint_headers ?? {}), custom_connectors: { 'X-Test': '1' } };
  writeFileSync(join(dir, 'platform-rules.json'), JSON.stringify(copy));
  useRulesFrom(dir);
  try {
    assert.equal(loadRules().version, 'local-test');
    assert.deepEqual((loadRules() as any).endpoint_headers.custom_connectors, { 'X-Test': '1' });
  } finally { useRulesFrom(null); }
  assert.notEqual(loadRules().version, 'local-test');
});

test('an edited rules file in the data folder is read again without a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rules-edit-'));
  const base = JSON.parse(readFileSync(join(__dirname, '..', '..', 'rules', 'platform-rules.json'), 'utf8'));
  const f = join(dir, 'platform-rules.json');
  writeFileSync(f, JSON.stringify({ ...base, version: 'first' }));
  assert.equal(loadRules(dir).version, 'first');
  writeFileSync(f, JSON.stringify({ ...base, version: 'second' }));
  const later = new Date(Date.now() + 5000);
  utimesSync(f, later, later);
  assert.equal(loadRules(dir).version, 'second');
});

/** SailPoint's announcement of December 15, 2026, line by line: calls and minutes, per tenant. */
const ANNOUNCED: [string, number, number][] = [
  ['POST /transforms/v1', 10, 5], ['PUT /transforms/v1/{id}', 15, 5],
  ['POST /configuration-hub/v1/deploys', 5, 10], ['POST /configuration-hub/v1/backups/uploads', 10, 20],
  ['POST /connector-rules/v1', 10, 20], ['PUT /connector-rules/v1/{id}', 15, 10], ['DELETE /connector-rules/v1/{id}', 10, 20], ['POST /connector-rules/v1/import', 5, 20],
  ['POST /connector-customizers/v1/{id}/versions', 5, 20], ['POST /platform-connectors/v1/{id}/versions', 5, 20],
  ['POST /sources/v1/{id}/upload-connector-file', 20, 10], ['POST /ui-plugins/v1/{id}/asset-bundles', 5, 20],
];

test("SailPoint's published limits are the ones the app keeps to, every one of them", async () => {
  const got = await publishedUse('acme');
  assert.deepEqual(got.map((c) => [c.call, c.per, c.minutes]).sort(), [...ANNOUNCED].map((a) => [...a]).sort());
  assert.deepEqual(loadRules().limits.reads_per_client, { per: 100, seconds: 10, pace_at: 0.8 });
});

for (const [call, per, minutes] of ANNOUNCED.filter(([c]) => !/configuration-hub|^DELETE/.test(c))) {
  test(`${call}: ${per} go through, the next waits without being sent`, async () => {
    const [method, path] = call.split(' ');
    const url = path.replace('{id}', '2c9180867b2a34e0017b3078d60b0699');
    const send = (u = url) => client.request('Try', method, u, { data: {} }).catch((e) => { if (e instanceof RateLimitWait) throw e; });
    for (let i = 0; i < per; i++) await send();
    const before = tenant.calls.length;
    await assert.rejects(send(), (e: unknown) => e instanceof RateLimitWait && new RegExp(`allows ${per} [a-z ]+ per ${minutes} minutes`).test(e.message) && !e.message.includes('/v1'));
    // The older address of the same call is the same allowance.
    await assert.rejects(send(url.replace(/^\/([a-z-]+)\/v1/, '/beta/$1')), (e: unknown) => e instanceof RateLimitWait);
    assert.equal(tenant.calls.length, before, 'nothing sent');
    assert.equal((await publishedUse('acme')).find((c) => c.call === call)!.used, per);
  });
}

test('older addresses of a limited call are counted with it; other calls are left as they are', () => {
  assert.equal(sameCall('DELETE /v2025/connector-rules/{id}'), 'DELETE /connector-rules/v1/{id}');
  assert.equal(sameCall('POST /beta/workflows'), 'POST /beta/workflows');
});

test('the words SailPoint uses for paused HTTP actions are recognised', () => {
  for (const message of ['Usage of the External HTTP Action is disabled for your tenant. Contact support to re-enable.', 'External HTTP action is disabled']) {
    const c = classify({ status: 400, data: { messages: [{ text: message }] }, method: 'POST', url: '/workflows/v1', tenant: 'acme', dataDir: null });
    assert.equal(c.category, 'feature_disabled', message);
  }
});

test('a wait of a few seconds is the limit of the whole client: nothing is learned about the call that met it', async () => {
  let refused = 0;
  const srv = (tenant as any).server, old = srv.listeners('request');
  srv.removeAllListeners('request');
  srv.on('request', (q: any, r: any) => {
    if (q.method === 'POST' && /^\/roles\/v1/.test(q.url) && refused < 2) { refused++; r.writeHead(429, { 'retry-after': '1', 'content-type': 'application/json' }); return r.end('{}'); }
    for (const l of old) l.call(srv, q, r);
  });
  for (let i = 0; i < 5; i++) await client.call(`Create ${i}`, () => client.request(`Create ${i}`, 'POST', '/roles/v1', { data: { name: `R${i}`, owner: { type: 'IDENTITY', id: 'x' } } }) as any);
  assert.equal(refused, 2);
  assert.deepEqual(observationsOf('acme').limits, {});
});
