/** When the token of a connection ends: read, shown, told in time, and what happens when it ended in the middle of something. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { IscClient } from '../src/client';
import { EngineOptions, capabilities, lookAtCredentials, runDueCredentials, testConnection } from '../src/engine';
import { Credential, dueWarning, forPlan, knownFor, lookAgain, readCredential, warningOf, windowEnds } from '../src/expiry';
import { main } from '../src/cli';
import { loadPolicy } from '../src/policy';
import { handleRequest } from '../src/requests';
import { Env, cli, planCHG1, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); delete process.env.GITHUB_ACTIONS; });

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const token = (t: Env['prd'], more: object = {}) => {
  t.answers.set('GET /personal-access-tokens/v1', { status: 200, body: [{ id: 'other', name: 'Not this one' }, { id: 'x', name: 'Acme deploy', owner: { id: 'own1', name: 'Acme Service' }, lastUsed: '2026-12-01T00:00:00Z', ...more }] });
  t.answers.set('GET /identities/v1/own1', { status: 200, body: { id: 'own1', name: 'Acme Service', identityStatus: 'ACTIVE' } });
  t.answers.set('GET /org-config/v1', { status: 200, body: { timeZone: 'America/Chicago' } });
};
const o = (): EngineOptions => ({ runsDir: 'runs', dataDir: 'data', policyPath: 'policy.json' } as EngineOptions);
const admin = { name: 'acme.admin', identityId: 'id-admin', authorities: ['ORG_ADMIN'] } as any;

test('the end date, owner and last use are read for the token in use, and nothing secret is kept', async () => {
  token(env.prd, { expirationDate: inDays(64) });
  const c = await lookAgain('data', 'ISC_DST', IscClient.fromEnv('ISC_DST'));
  assert.deepEqual([c.kind, c.name, c.owner, c.ownerActive, c.timeZone, c.works], ['token', 'Acme deploy', 'Acme Service', true, 'America/Chicago', true]);
  assert.equal(warningOf(c), null, 'not within 30 days');
  assert.doesNotMatch(readFileSync('data/cache/credentials.json', 'utf8'), /secret|"y"/i);
  assert.equal(knownFor('data', 'ISC_DST', 'another'), null, 'a new client is looked up anew');
});

test('a token without an end, an API client, and one that may not be read are told apart', async () => {
  token(env.prd, { expirationDate: null });
  assert.equal((await readCredential(IscClient.fromEnv('ISC_DST'), 'ISC_DST')).never, true);
  env.prd.answers.set('GET /personal-access-tokens/v1', { status: 200, body: [] });
  env.prd.answers.set('GET /oauth-clients/v1/x', { status: 200, body: { id: 'x', name: 'Acme client', lastUsed: '2026-12-20T00:00:00Z', enabled: true } });
  const client = await readCredential(IscClient.fromEnv('ISC_DST'), 'ISC_DST');
  assert.deepEqual([client.kind, client.name, client.lastUsed, client.expires], ['client', 'Acme client', '2026-12-20T00:00:00Z', undefined]);
  env.prd.answers.set('GET /personal-access-tokens/v1', { status: 403, body: {} });
  env.prd.answers.set('GET /oauth-clients/v1/x', { status: 403, body: {} });
  const none = await readCredential(IscClient.fromEnv('ISC_DST'), 'ISC_DST');
  assert.equal(none.kind, 'unknown'); assert.equal(none.works, true); assert.match(none.note!, /doesn't let this connection read its own end date/);
});

test('told once at 30, 14, 7 and 1 days and when it ended, and again after a new date', () => {
  const end = Date.parse('2027-03-03T06:00:00Z'), at = (days: number) => new Date(end - days * 86_400_000);
  const c = (): Credential => knownFor('data', 'P') ?? { prefix: 'P', tenant: 'acme', client: 'x', works: true, kind: 'token', name: 'N', owner: 'O', expires: new Date(end).toISOString(), timeZone: 'America/Chicago', checkedAt: '' };
  const told = [40, 30, 29, 15, 14, 10, 7, 3, 1, 0.5, -1, -2].map((d) => !!dueWarning('data', c(), at(d)));
  assert.deepEqual(told, [false, true, false, false, true, false, true, false, true, false, true, false]);
  assert.match(warningOf(c(), at(29))!, /The personal access token "N" of the connection to acme \(owner O\) ends on 3 Mar 2027, 06:00 UTC, in 29 days\. Its owner can set a later date/);
  assert.match(warningOf(c(), at(-1))!, /ended on 3 Mar 2027/);
});

test('the daily look sends a message to the admins, and the start page shows it', async () => {
  token(env.prd, { expirationDate: inDays(6.5) });
  writeFileSync('policy.json', '{}');
  const said = await runDueCredentials(o());
  assert.equal(said.length, 1); assert.match(said[0], /in 6 days/);
  assert.deepEqual(await runDueCredentials(o()), [], 'once a day');
  assert.match((await capabilities(o(), admin)).credentials[0], /Acme deploy/);
  assert.match((await testConnection(o(), admin, 'ISC_DST')).message, /Connected to acme\. The personal access token "Acme deploy".* in 6 days/);
  assert.equal((await lookAtCredentials(o(), admin)).length, 2);
});

test('a token that ends before the change window does blocks the plan', async () => {
  const policy = { ...loadPolicy('none.json'), change_windows: [{ days: [6], start: '20:00', end: '23:00', time_zone: 'UTC' }] } as any;
  const at = new Date('2026-12-29T12:00:00Z'); // a Tuesday; the window is Saturday 2 January
  assert.equal(windowEnds(policy, 'target', at)!.toISOString(), '2027-01-02T23:00:00.000Z');
  const c = (expires: string) => ({ prefix: '', tenant: 'acme', client: 'x', works: true, kind: 'token', expires, checkedAt: '' }) as Credential;
  assert.match(forPlan(c('2027-01-02T06:00:00Z'), policy, 'target', at).blocker!, /ends on 2 Jan 2027, 06:00 UTC, before the change window does/);
  assert.match(forPlan(c('2027-01-04T06:00:00Z'), policy, 'target', at).caution!, /Deploy before that/);
  assert.deepEqual(forPlan(c('2027-03-04T06:00:00Z'), policy, 'target', at), {});
  assert.match(forPlan(c('2026-12-30T06:00:00Z'), { change_windows: [] } as any, 'target', at).caution!, /in less than a day/);
});

test('a pipeline is warned from 30 days, in the way its log shows it, and stops with the reason when the token is refused', async () => {
  token(env.sbx, { expirationDate: inDays(20) });
  const said: string[] = [];
  process.env.GITHUB_ACTIONS = 'true';
  await main(['export', '--out', 'b.json'], () => undefined, (s) => said.push(s));
  assert.match(said.join('\n'), /^::warning::The personal access token "Acme deploy" of the connection to acme-sb/);
  delete process.env.GITHUB_ACTIONS; said.length = 0;
  env.sbx.tokenRefused = true;
  assert.equal(await main(['export', '--out', 'b.json'], () => undefined, (s) => said.push(s)), 1);
  assert.match(said.join('\n'), /has expired, was deleted, or its secret was changed.*Extend the token in SailPoint, or enter a new client ID and secret/s);
});

test('a token whose end date has passed (HTTP 400 from the sign-in): a deploy and a rollback stop before any write and say why', async () => {
  await planCHG1({ min_approvals: 0, forbid_self_approval: false, checks: { verify_wait_seconds: 0 } });
  const said: string[] = [];
  const run = (...a: string[]) => { said.length = 0; return main(a, () => undefined, (s) => said.push(s)); };
  env.prd.tokenRefused = 'ended';
  assert.notEqual(await run('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  assert.match(said.join('\n'), /has expired, was deleted, or its secret was changed.*Extend the token in SailPoint/s);
  assert.doesNotMatch(said.join('\n'), /SPConfig export -> HTTP/);
  env.prd.tokenRefused = false;
  assert.equal(await run('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  env.prd.tokenRefused = 'ended';
  assert.notEqual(await run('rollback', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--confirm', 'CHG1'), 0);
  assert.match(said.join('\n'), /has expired, was deleted, or its secret was changed/);
  env.prd.tokenRefused = false;
  assert.equal(await run('rollback', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--confirm', 'CHG1'), 0);
});

test('refused in the middle of a deploy: it pauses with the reason and resumes; a rollback can be started again', async () => {
  await planCHG1({ min_approvals: 0, forbid_self_approval: false, checks: { verify_wait_seconds: 0 } });
  // Refused right before the first write.
  const real = (env.prd as any).handle.bind(env.prd);
  let cut = true;
  
  (env.prd as any).handle = (req: any, res: any) => { if (cut && !['GET'].includes(req.method) && /sp-config|transforms|sources\/|identity-profiles/.test(req.url) && !/export|test-connection|check-connection|preview=true/.test(req.url)) env.prd.tokenRefused = true; return real(req, res); };
  const said: string[] = [];
  assert.notEqual(await main(['apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'], () => undefined, (s) => said.push(s)), 0);
  assert.match(said.join('\n'), /expired, was deleted, or its secret was changed/);
  cut = false; env.prd.tokenRefused = false;
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  cut = true;
  assert.notEqual(await cli('rollback', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--confirm', 'CHG1'), 0);
  cut = false; env.prd.tokenRefused = false;
  assert.equal(await cli('rollback', '--run', 'runs/CHG1', '--actor', 'test-deployer', '--confirm', 'CHG1'), 0);
});

test('a refused connection is never mistaken for the end of the person\'s own sign-in', async () => {
  writeFileSync('policy.json', '{}');
  env.prd.tokenRefused = true; env.sbx.tokenRefused = true;
  for (const [m, p, b] of [['POST', '/deployments/scan', {}], ['POST', '/deployments/drift/check', {}], ['GET', '/deployments/settings', undefined]] as const) {
    const r = await handleRequest(o(), admin, m, p, b);
    assert.notEqual(r.status, 401, `${m} ${p}`);
  }
});
