/** The SailPoint APIs the app uses: the list follows the code, and one that stops answering is told before a deployment needs it. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { apiCalls, apiView, checkApis } from '../src/apis';
import { IscClient } from '../src/client';
import { observationsOf } from '../src/gate';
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
