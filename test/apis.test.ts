/** The SailPoint APIs the app uses: the list follows the code, and one that stops answering is told before a deployment needs it. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { apiCalls, apiView, checkApis } from '../src/apis';
import { getPlatform } from '../src/engine';
import { isReserve, noteNotice, updateObservations } from '../src/platform';
import { IscClient } from '../src/client';
import { configureGate, observationsOf } from '../src/gate';
import { loadRules, useRulesFrom } from '../src/platform';
import { configureRateLimits } from '../src/ratelimit';
import { Env, setup } from './helpers';

const HOME = process.cwd(), SCRIPT = join(HOME, 'scripts', 'sailpoint-apis.mjs'), SDK = join(HOME, 'node_modules', 'sailpoint-api-client');
let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); process.chdir(HOME); });

test('the list is the one the code calls', () => {
  assert.match(execFileSync(process.execPath, [SCRIPT, '--check'], { encoding: 'utf8' }), /up to date/);
  const at = (m: string, p: string) => apiCalls().find((c) => c.method === m && c.path === p);
  assert.ok(at('POST', '/sp-config/v1/import') && at('POST', '/roles/v1') && at('PATCH', '/sources/v1/{id}'));
  assert.equal(at('GET', '/password-policies/v1')!.experimental, true);
  assert.equal(at('GET', '/roles/v1/{id}')!.experimental, undefined);
  assert.ok(!apiCalls().some((c) => c.path.startsWith('/deployments')), 'the app\'s own addresses are not SailPoint\'s');
});

test('compared with a newer client of SailPoint: gone, deprecated and experimental calls are named', () => {
  const same = spawnSync(process.execPath, [SCRIPT, '--against', SDK], { encoding: 'utf8' });
  assert.deepEqual([same.status, same.stdout.trim()], [0, 'Nothing changed.']);
  const newer = join(mkdtempSync(join(tmpdir(), 'iscdm-sdk-')), 'sdk');
  for (const d of readdirSync(join(SDK, 'dist'), { withFileTypes: true })) if (d.isDirectory() && existsSync(join(SDK, 'dist', d.name, 'api.js'))) { mkdirSync(join(newer, 'dist', d.name), { recursive: true }); cpSync(join(SDK, 'dist', d.name, 'api.js'), join(newer, 'dist', d.name, 'api.js')); }
  const edit = (api: string, f: (t: string) => string) => { const p = join(newer, 'dist', api, 'api.js'); writeFileSync(p, f(readFileSync(p, 'utf8'))); };
  edit('roles', (t) => t.replaceAll('"/roles/v1/bulk-delete"', '"/roles/v2/bulk-delete"').replace('* @summary Create a role', '* @deprecated\n         * @summary Create a role'));
  const r = spawnSync(process.execPath, [SCRIPT, '--against', newer], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /`POST \/roles\/v1\/bulk-delete` \(.*\) is no longer among the APIs/);
  assert.match(r.stdout, /`POST \/roles\/v1` \(.*\) is marked as deprecated now/);
  assert.equal(r.stdout.trim().split('\n').length, 2, r.stdout);
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--against', resolve(newer, 'nothing')]).status, 1);
  // The update is prepared: the newer version goes into the rules file, and what has none is left to a person.
  const copy = mkdtempSync(join(tmpdir(), 'iscdm-home-'));
  for (const d of ['scripts', 'rules']) cpSync(join(HOME, d), join(copy, d), { recursive: true });
  const was = readFileSync(join(copy, 'rules', 'platform-rules.json'), 'utf8');
  edit('sources', (t) => t.replaceAll('"/sources/v1/{id}"', '"/sources/v3/{id}"'));
  for (let i = 0; i < 2; i += 1) {
    const u = spawnSync(process.execPath, [join(copy, 'scripts', 'sailpoint-apis.mjs'), '--update', newer], { encoding: 'utf8' });
    assert.equal(u.status, 1, u.stderr);
    assert.match(u.stdout, /Its newer version is `\/roles\/v2\/bulk-delete`/);
    assert.match(u.stdout, /To be done by hand:\n- `POST \/roles\/v1` /);
  }
  const text = readFileSync(join(copy, 'rules', 'platform-rules.json'), 'utf8'), moved = JSON.parse(text).moved;
  assert.equal(moved['POST /roles/v1/bulk-delete'], '/roles/v2/bulk-delete');
  assert.equal(moved['PATCH /sources/v1/{id}'], '/sources/v3/{id}');
  const rest = (x: string) => x.replace(/"moved": \{(?:[^{}"]|"[^"]*")*\}/, '"moved": {}');
  assert.equal(rest(text), rest(was), 'nothing else of the file changed');
});

test('once a day each list is asked for: one that stops answering, or answers at its older address only, is told once', async () => {
  const data = join(env.dir, 'data'); mkdirSync(data, { recursive: true }); configureRateLimits({ dir: data });
  const client = new IscClient({ name: 'acme', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' });
  const day = (n: number) => new Date(Date.now() + n * 86_400_000);
  assert.deepEqual(await checkApis(data, [client], day(0)), [], 'the first look only learns');
  assert.deepEqual(Object.values(observationsOf('acme').notices).filter((n) => !['deprecated', 'moved', 'clock'].includes(n.kind)), [], 'what the tenant doesn\'t have is no notice');
  const writes = env.prd.writes.length;
  const asked = env.prd.calls.length;
  assert.deepEqual(await checkApis(data, [client], day(0)), []);
  assert.equal(env.prd.calls.length, asked, 'not twice a day');
  env.prd.answers.set('GET /sources/v1', { status: 410, body: {} }); env.prd.answers.set('GET /v3/sources', { status: 200, body: [] });
  env.prd.answers.set('GET /transforms/v1', { status: 404, body: {} });
  const [n] = await checkApis(data, [client], day(1));
  assert.match(n.lines.join('\n'), /\/sources\/v1 .*no longer answers\. The app uses the older address/);
  assert.match(n.lines.join('\n'), /\/transforms\/v1 .*no longer answers\. What uses it does not work on acme/);
  assert.deepEqual(await checkApis(data, [client], day(2)), [], 'told once');
  assert.deepEqual(apiView(data).calls.find((c) => c.path === '/transforms/v1' && c.method === 'GET')!.troubles, [{ tenant: 'acme', state: 'gone' }]);
  assert.equal(env.prd.writes.length, writes, 'nothing is written');
});

test('a call SailPoint moved to a newer version goes there by itself, reads and writes; an object that is gone stays gone', async () => {
  const { prd } = env, dir = mkdtempSync(join(tmpdir(), 'iscdm-moved-'));
  writeFileSync(join(dir, 'platform-rules.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(HOME, 'rules', 'platform-rules.json'), 'utf8')), moved: { 'GET /roles/v1': '/roles/v7', 'POST /roles/v1': '/roles/v7', 'GET /roles/v1/{id}': '/roles/v7/{id}' } }));
  configureGate();
  useRulesFrom(dir);
  try {
    const c = new IscClient({ name: 'acme', baseUrl: prd.baseUrl, clientId: 'x', clientSecret: 'y' } as any);
    prd.answers.set('GET /roles/v1', { status: 410, body: {} }); prd.answers.set('GET /roles/v7', { status: 200, body: [{ name: 'A' }] });
    prd.answers.set('POST /roles/v1', { status: 404, body: {} }); prd.answers.set('POST /roles/v7', { status: 201, body: { id: 'new' } });
    assert.deepEqual((await c.request<any>('Read', 'GET', '/roles/v1', { params: { limit: 1 } })).data, [{ name: 'A' }]);
    assert.equal((await c.request<any>('Create', 'POST', '/roles/v1', { data: { name: 'B' } })).data.id, 'new');
    await assert.rejects(c.request('Read one', 'GET', '/roles/v1/0123'), (e: any) => e.status === 404);
  } finally { useRulesFrom(null); }
});

test('SailPoint changes a limit: said, and written into the rules file with nothing else touched', () => {
  const copy = mkdtempSync(join(tmpdir(), 'iscdm-limits-'));
  try {
    for (const d of ['scripts', 'rules', 'src']) cpSync(join(HOME, d), join(copy, d), { recursive: true });
    const limit = (n: number, s: number, type = 'tenant') => ({ 'x-sailpoint-rate-limit': { limit: n, intervalSeconds: s, type } });
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`/acme-${i}/v1`, { get: limit(1000, 10, 'client') }]));
    const file = join(copy, 'api.json');
    writeFileSync(file, JSON.stringify({ paths: { ...many, '/configuration-hub/v1/deploys': { post: limit(7, 1200) }, '/workflows/v1/{id}': { get: limit(4, 10, 'client') }, '/roles/v1/{id}': { patch: limit(30, 600) } } }));
    const was = JSON.parse(readFileSync(join(copy, 'rules', 'platform-rules.json'), 'utf8'));
    const run = (...a: string[]) => spawnSync(process.execPath, [join(copy, 'scripts', 'sailpoint-apis.mjs'), ...a, SDK, '--limits', file], { encoding: 'utf8' });
    const u = run('--update');
    assert.match(u.stdout, /`POST \/configuration-hub\/v1\/deploys`: SailPoint allows 7 in 20 minutes for a tenant now\. It was 5 in 10\./, u.stderr);
    assert.match(u.stdout, /allows a client only 4 in 10 seconds now/);
    const now = JSON.parse(readFileSync(join(copy, 'rules', 'platform-rules.json'), 'utf8'));
    assert.deepEqual(now.limits.published['POST /configuration-hub/v1/deploys'], { per: 7, minutes: 20 });
    assert.deepEqual(now.limits.client_calls['GET /workflows/v1/{id}'], { per: 4, seconds: 10 });
    assert.deepEqual({ ...now, limits: null }, { ...was, limits: null });
    assert.doesNotMatch(run('--against').stdout, /SailPoint allows/, 'the second time there is nothing new');
  } finally { rmSync(copy, { recursive: true, force: true }); }
});

test('one workflow is read no faster than SailPoint allows a client', async () => {
  const target = IscClient.fromEnv('ISC_DST'), at = Date.now(), sent: number[] = [];
  const rules = loadRules(null) as any, was = rules.limits.client_calls;
  rules.limits.client_calls = { 'GET /workflows/v1/{id}': { per: 3, seconds: 1 } };
  try {
    await Promise.all(Array.from({ length: 7 }, () => target.request('Read', 'GET', '/workflows/v1/5d3f7a10-0000-4000-8000-0000000000b7').catch(() => null).then(() => sent.push(Date.now() - at))));
    assert.ok(Math.max(...sent) >= 1900, `the seventh one waited: ${sent}`);
  } finally { rules.limits.client_calls = was; }
});

test('the list says where the app uses each call and how long it works; an old address asked only as a reserve is no notice', () => {
  const v = apiView(join(env.dir, 'nothing')), of = (k: string) => v.calls.find((c) => `${c.method} ${c.path}` === k)!;
  assert.ok(v.calls.every((c) => c.used?.length), 'every call names a part of the app');
  assert.deepEqual(of('PUT /workflows/v1/{id}').used, ['Deploy and roll back']);
  assert.match(v.olderEnd!, /2029/);
  for (const c of v.calls) assert.equal(!!c.ends, !!c.deprecated, c.path);
  assert.equal(isReserve('/v3/workflows/{id}'), true);
  assert.equal(isReserve('/workflows/v1/{id}'), false);
});

test('Settings, SailPoint platform shows only the tenants that are connected', async () => {
  const o = { dataDir: '.' } as any, admin = { name: 'acme.admin', isTenantAdmin: true } as any;
  for (const t of ['acme-old', env.prd.name]) await updateObservations(o.dataDir, t, (x) => {
    noteNotice(x, { id: 'deprecated:GET /v3/workflows/{id}', kind: 'deprecated', plain: 'old', next: '' });
    noteNotice(x, { id: 'deprecated:GET /tags/v1', kind: 'deprecated', plain: 'tags', next: '' });
  });
  const r: any = await getPlatform(o, admin);
  assert.ok(!r.tenants.some((t: any) => t.tenant === 'acme-old'));
  assert.deepEqual(r.tenants.find((t: any) => t.tenant === env.prd.name).notices.filter((n: any) => n.kind === 'deprecated').map((n: any) => n.plain), ['tags']);
});
