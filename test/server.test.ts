/** The web server: sign-in with the tenant, sessions, the anti-forgery check, who may open Deployments. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, IncomingHttpHeaders, request, Server } from 'node:http';
import { AddressInfo, connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp, pageOf } from '../server/app';
import { apiUrlOf, readConfig, ServerConfig, signInClientOf } from '../server/config';
import { IDLE_MS, LONGEST_MS, RateLimit, STATE_MS } from '../server/sessions';
import { handleRequest } from '../src/requests';
import { readSignInClient, saveSignInClient } from '../src/signinstore';
import { setPollSeconds } from '../src/client';
import { waitForJob } from '../src/jobs';
import { Env, setup } from './helpers';
import { clearGroupCache } from '../src/roles';

const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

interface Reply { status: number; headers: IncomingHttpHeaders; text: string; json: any }

/** A tenant that signs in whoever `person` is, and a browser with its own cookies. */
class Setup {
  now = Date.now();
  person: Record<string, unknown> = { user_name: 'mei.chen', identity_id: 'id-mei', authorities: ['ORG_ADMIN'] };
  refresh: 'ok' | 'refused' | 'down' = 'ok';
  /** The app's address is missing among the client's redirect addresses; the client's secret was changed. */
  redirect: 'known' | 'missing' = 'known';
  secret = 'app-client-secret';
  exchanges: URLSearchParams[] = [];
  issued: string[] = [];
  logs: string[] = [];
  cookies = new Map<string, string>();
  replies: string[] = [];
  tenant!: Server;
  app!: Server;
  base = '';
  tenantUrl = '';
  config!: ServerConfig;
  dir = mkdtempSync(join(tmpdir(), 'iscdm-server-'));

  async start(over: Partial<ServerConfig> = {}, signIn = true, onFolder?: (folder: string) => string | null): Promise<void> {
    this.tenant = createServer((req, res) => {
      const say = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.url === '/oauth/info') return say(200, { authorizeEndpoint: `${tenantUrl}/oauth/authorize` });
      if (req.url!.startsWith('/oauth/authorize')) { if (this.redirect === 'missing') return say(400, { error: 'Bad Request' }); res.writeHead(302, { location: '/login' }); return void res.end(); }
      let text = '';
      req.on('data', (d) => { text += d; });
      req.on('end', () => {
        const form = new URLSearchParams(text);
        if (form.get('client_secret') !== this.secret) return say(401, { error: 'invalid_client' });
        this.exchanges.push(form);
        if (form.get('grant_type') === 'refresh_token' && this.refresh !== 'ok') return this.refresh === 'down' ? say(503, {}) : say(400, { error: 'invalid_grant' });
        if (form.get('grant_type') === 'authorization_code' && form.get('code') !== 'good-code') return say(400, { error: 'invalid_grant' });
        const access = jwt({ ...this.person, n: this.issued.length });
        const refresh = `refresh-token-${this.issued.length}`;
        this.issued.push(access, refresh);
        say(200, { access_token: access, refresh_token: refresh, expires_in: 3600 });
      });
    });
    await new Promise<void>((r) => this.tenant.listen(0, '127.0.0.1', r));
    const tenantUrl = `http://127.0.0.1:${(this.tenant.address() as AddressInfo).port}`;
    this.tenantUrl = tenantUrl;
    const publicDir = join(this.dir, 'public');
    mkdirSync(join(this.dir, 'runs'), { recursive: true });
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(publicDir, 'index.html'), '<!doctype html><title>ISC Deployment Manager</title>');
    writeFileSync(join(this.dir, 'secret.txt'), 'not for the browser');
    // The app's own port is only known once it listens, so take a free one first.
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((r) => probe.close(r));
    this.base = `http://127.0.0.1:${port}`;
    this.config = {
      port, websiteUrl: this.base, runsDir: join(this.dir, 'runs'), dataDir: this.dir, policyPath: join(this.dir, 'policy.json'), publicDir,
      signIn: signIn ? { tenantUrl, apiUrl: tenantUrl, clientId: 'app-client', clientSecret: 'app-client-secret', redirectUri: `${this.base}/api/oauth/callback`, scopes: 'sp:scopes:all' } : null,
      ...over,
    };
    this.app = createApp({ config: this.config, engine: { rememberZone: () => undefined, handleRequest: handleRequest as any }, version: '1.2.0', clock: () => this.now, log: (l) => this.logs.push(l), onSignInClient: (v) => saveSignInClient(this.dir, v), onFolder });
    await new Promise<void>((r) => this.app.listen(port, '127.0.0.1', r));
  }

  call(method: string, path: string, o: { body?: unknown; headers?: Record<string, string>; cookies?: boolean } = {}): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const data = o.body === undefined ? undefined : typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
      const req = request(`${this.base}${path.startsWith('http') ? new URL(path).pathname + new URL(path).search : path}`, {
        method, agent: false,
        headers: {
          ...(data === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)) }),
          ...(o.cookies === false ? {} : { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }), ...o.headers,
        },
      }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => {
          for (const c of res.headers['set-cookie'] ?? []) {
            const [pair] = c.split(';');
            const at = pair.indexOf('=');
            if (/Max-Age=0/.test(c)) this.cookies.delete(pair.slice(0, at)); else if (o.cookies !== false) this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
          }
          this.replies.push(JSON.stringify(res.headers) + text);
          let json: any = null;
          try { json = JSON.parse(text); } catch { /* not JSON */ }
          resolve({ status: res.statusCode!, headers: res.headers, text, json });
        });
      });
      req.on('error', reject);
      req.end(data);
    });
  }

  /** Starts a sign-in and returns the state the tenant would send back. */
  async begin(query = ''): Promise<string> {
    const r = await this.call('GET', `/api/auth/login${query}`);
    assert.equal(r.status, 302);
    return new URL(r.headers.location!).searchParams.get('state')!;
  }

  back(state: string, code = 'good-code'): Promise<Reply> {
    return this.call('GET', `/api/oauth/callback?code=${code}&state=${encodeURIComponent(state)}`);
  }

  async signIn(query = ''): Promise<Reply> { return this.back(await this.begin(query)); }

  async csrf(): Promise<string> { return (await this.call('GET', '/api/auth/me')).json.csrfToken; }

  async stop(): Promise<void> {
    for (const s of [this.app, this.tenant]) if (s) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
  }
}

let s: Setup;
const saved = { ...process.env };
beforeEach(() => {
  s = new Setup();
  clearGroupCache();
  for (const k of Object.keys(process.env)) if (/^ISC_/.test(k)) delete process.env[k];
});
afterEach(async () => { await s.stop(); Object.assign(process.env, saved); });

test('sign-in: the tenant\'s own address, a random state, then a cookie scripts cannot read', async () => {
  await s.start();
  assert.equal((await s.call('GET', '/api/auth/me')).json.signedIn, false);
  const r = await s.call('GET', '/api/auth/login');
  const to = new URL(r.headers.location!);
  assert.equal(to.origin + to.pathname, `${s.config.signIn!.tenantUrl}/oauth/authorize`);
  assert.equal(to.searchParams.get('client_id'), 'app-client');
  assert.equal(to.searchParams.get('scope'), 'sp:scopes:all');
  assert.equal(to.searchParams.get('redirect_uri'), `${s.base}/api/oauth/callback`);
  const state = to.searchParams.get('state')!;
  assert.ok(state.length >= 43);
  assert.notEqual(await s.begin(), state);

  const done = await s.back(state);
  assert.equal(done.headers.location, `${s.base}/#/deployments`);
  const cookie = done.headers['set-cookie']!.find((c) => /session/.test(c))!;
  assert.match(cookie, /; HttpOnly; SameSite=Lax/);
  assert.doesNotMatch(cookie, /Secure/);
  assert.equal(s.exchanges[0].get('redirect_uri'), `${s.base}/api/oauth/callback`);
  const me = (await s.call('GET', '/api/auth/me')).json;
  assert.equal(me.signedIn, true);
  assert.equal(me.name, 'mei.chen');
  assert.equal((await s.call('GET', '/api/deployments')).status, 200);
  assert.equal((await s.call('GET', '/api/deployments/capabilities')).json.viewer, 'mei.chen');
});

test('sign-in: on an https address the cookies are Secure and bound to the host', async () => {
  await s.start({ websiteUrl: 'https://deployments.acme.com' });
  const r = await s.call('GET', '/api/auth/login', { headers: { host: 'deployments.acme.com' } });
  assert.match(r.headers['set-cookie']![0], /^__Host-iscdm-signin=.*; Path=\/; HttpOnly; SameSite=Lax; Secure/);
  const done = await s.back(new URL(r.headers.location!).searchParams.get('state')!);
  assert.match(done.headers['set-cookie']![0], /^__Host-iscdm-session=.*; Secure/);
  assert.match(String(done.headers['strict-transport-security']), /max-age/);
});

test('sign-in: started at another address of the same server, it moves to the one the tenant sends people back to', async () => {
  await s.start();
  const r = await s.call('GET', '/api/auth/login?password=1', { headers: { host: 'other.acme.com' } });
  assert.equal(r.headers.location, `${s.base}/api/auth/login?password=1&moved=1`);
  assert.match((await s.call('GET', '/api/auth/login?moved=1', { headers: { host: 'inside:3000' } })).headers.location!, /oauth\/authorize/);
});

test('sign-in: a state that is wrong, missing, used, too old or from another browser is refused', async () => {
  await s.start();
  const refused = async (r: Promise<Reply>) => {
    assert.equal((await r).headers.location, `${s.base}/#/sign-in?problem=expired`);
    assert.equal((await s.call('GET', '/api/auth/me')).json.signedIn, false);
  };
  await s.begin();
  await refused(s.back('made-up'));
  await refused(s.call('GET', '/api/oauth/callback?code=good-code'));

  const old = await s.begin();
  s.now += STATE_MS + 1;
  await refused(s.back(old));

  const theirs = await s.begin();
  const mine = s.cookies;
  s.cookies = new Map();
  await refused(s.back(theirs));
  await s.begin();
  await refused(s.back(theirs));
  s.cookies = mine;
  assert.equal(s.exchanges.length, 0, 'no code was sent to the tenant');

  const once = await s.begin();
  assert.equal((await s.back(once)).headers.location, `${s.base}/#/deployments`);
  s.cookies.clear();
  await s.begin();
  await refused(s.back(once));
});

test('sign-in: refused by the tenant, no answer, and a token without a user name', async () => {
  await s.start();
  assert.match((await s.back(await s.begin(), 'bad-code')).headers.location!, /problem=refused/);
  assert.match((await s.call('GET', `/api/oauth/callback?error=access_denied&state=${await s.begin()}`)).headers.location!, /problem=refused/);
  s.person = { identity_id: 'x' };
  assert.match((await s.signIn()).headers.location!, /problem=no-name/);
  const state = await s.begin();
  s.tenant.closeAllConnections();
  await new Promise((r) => s.tenant.close(r));
  assert.match((await s.back(state)).headers.location!, /problem=no-answer/);
  assert.doesNotMatch(s.logs.join('\n'), /app-client-secret|good-code/);
});

test('sign-in with a user name and password: the tenant\'s own page, which carries on to the authorize address', async () => {
  await s.start();
  const to = new URL((await s.call('GET', '/api/auth/login?password=1&to=%2Fdeployment%3Fid%3DCHG1')).headers.location!);
  assert.equal(to.origin + to.pathname, `${s.config.signIn!.tenantUrl}/login/login`);
  assert.equal(to.searchParams.get('prompt'), 'true');
  const goto = new URL(to.searchParams.get('goto')!);
  assert.equal(goto.pathname, '/oauth/authorize');
  assert.equal((await s.back(goto.searchParams.get('state')!)).headers.location, `${s.base}/#/deployment?id=CHG1`);
});

test('a link opened signed out is kept through sign-in, also after a failed try; other addresses are not', async () => {
  await s.start();
  const link = '/deployment?id=CHG0012345-acme';
  assert.equal((await s.signIn(`?to=${encodeURIComponent(link)}`)).headers.location, `${s.base}/#${link}`);
  const failed = await s.back(await s.begin(`?to=${encodeURIComponent(link)}`), 'bad-code');
  assert.equal(failed.headers.location, `${s.base}/#/sign-in?problem=refused&to=${encodeURIComponent(link)}`);
  assert.equal(pageOf('/deployment-settings#git'), '/deployment-settings#git');
  // Every page of the app can be returned to after signing in.
  const routes = readFileSync(join(__dirname, '..', '..', 'ui', 'src', 'app', 'app.routes.ts'), 'utf8');
  const pages = [...routes.matchAll(/path: '([a-z-]+)', canActivate/g)].map((m) => `/${m[1]}`);
  assert.ok(pages.length >= 6);
  for (const p of pages) assert.equal(pageOf(p), p);
  for (const bad of ['https://evil.example', '//evil.example', '/deployments\r\nSet-Cookie: a=b', '/deployment?id=<script>', '/sign-in', `/deployment?id=${'x'.repeat(400)}`, undefined]) {
    assert.equal(pageOf(bad), '/deployments', String(bad));
  }
});

test('sessions end: after no use, after the longest time, on sign out, and with an unknown cookie', async () => {
  await s.start();
  const open = async () => (await s.call('GET', '/api/deployments')).status;
  await s.signIn();
  s.now += IDLE_MS - 1000;
  assert.equal(await open(), 200);
  s.now += IDLE_MS + 1000;
  assert.equal(await open(), 401);

  // A page left open refreshes itself: that is nobody using the app.
  await s.signIn();
  for (let t = 0; t <= IDLE_MS; t += 3600_000) { s.now += 3600_000; await s.call('GET', '/api/deployments', { headers: { 'x-page-refresh': '1' } }); }
  assert.equal(await open(), 401);

  await s.signIn();
  for (let t = 0; t < LONGEST_MS; t += 4 * 3600_000) { s.now += 4 * 3600_000; await open(); }
  s.now += 1000;
  assert.equal(await open(), 401);

  await s.signIn();
  const kept = new Map(s.cookies);
  assert.equal((await s.call('POST', '/api/auth/logout')).status, 403);
  assert.equal(await open(), 200);
  assert.equal((await s.call('POST', '/api/auth/logout', { headers: { 'x-csrf-token': await s.csrf() } })).status, 200);
  s.cookies = kept;
  assert.equal(await open(), 401, 'the old cookie is worth nothing after sign out');
  for (const k of s.cookies.keys()) s.cookies.set(k, 'guess');
  assert.equal(await open(), 401);
});

test('signing in again gives a new session and ends the old one', async () => {
  await s.start();
  await s.signIn();
  const first = new Map(s.cookies);
  await s.signIn();
  assert.notDeepEqual([...s.cookies.values()], [...first.values()]);
  s.cookies = first;
  assert.equal((await s.call('GET', '/api/deployments')).status, 401);
});

test('the sign-in is renewed when due; changed rights count; a refusal ends the session', async () => {
  await s.start();
  await s.signIn();
  s.person = { ...s.person, authorities: [] };
  s.now += 3600_000;
  // Several requests at once renew it once.
  assert.deepEqual((await Promise.all([1, 2, 3].map(() => s.call('GET', '/api/deployments')))).map((r) => r.status), [200, 200, 200]);
  assert.equal(s.exchanges.filter((f) => f.get('grant_type') === 'refresh_token').length, 1);
  assert.equal((await s.call('PUT', '/api/deployments/settings', { body: { settings: {}, version: '' }, headers: { 'x-csrf-token': await s.csrf() } })).status, 403, 'no longer an admin');

  s.refresh = 'down';
  s.now += 3600_000 + 60_000;
  assert.equal((await s.call('GET', '/api/deployments')).status, 200, 'a short outage does not sign anyone out');
  s.now += 15 * 60_000;
  assert.equal((await s.call('GET', '/api/deployments')).status, 401);

  s.refresh = 'ok';
  await s.signIn();
  s.refresh = 'refused';
  s.now += 3600_000;
  assert.equal((await s.call('GET', '/api/deployments')).status, 401);

  s.refresh = 'ok';
  await s.signIn();
  s.person = { ...s.person, user_name: 'someone.else' };
  s.now += 3600_000;
  assert.equal((await s.call('GET', '/api/deployments')).status, 401, 'a renewed sign-in must be the same person');
});

test('changes need the page\'s token; reading does not', async () => {
  await s.start();
  await s.signIn();
  const body = { checks: {}, objects: 1, canaries: 0 };
  const post = (headers: Record<string, string> = {}) => s.call('POST', '/api/deployments/estimate', { body, headers });
  assert.equal((await post()).status, 403);
  assert.match((await post()).json.error, /csrf/);
  assert.equal((await post({ 'x-csrf-token': 'guess' })).status, 403);
  const token = await s.csrf();
  assert.equal((await post({ 'x-csrf-token': token, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ 'x-csrf-token': token })).status, 200);
  for (const [m, p] of [['PUT', '/settings'], ['PUT', '/settings/connections'], ['DELETE', '/templates/t1'], ['POST', '/x/deploy'], ['POST', '/attachments']]) {
    assert.equal((await s.call(m, `/api/deployments${p}`, { body: {} })).status, 403, `${m} ${p}`);
  }
  // Another person's token is no use either.
  s.cookies = new Map();
  await s.signIn();
  assert.equal((await post({ 'x-csrf-token': token })).status, 403);
});

test('SailPoint\'s tokens and the client secret are in no answer and no log line', async () => {
  await s.start();
  await s.signIn('?to=%2Fdeployment-settings');
  s.now += 3600_000;
  for (const p of ['/api/auth/me', '/api/config', '/api/deployments', '/api/deployments/capabilities', '/api/deployments/settings', '/api/deployments/platform', '/api/deployments/support-bundle', '/api/deployments/nope', '/']) await s.call('GET', p);
  await s.back('again');
  assert.ok(s.issued.length >= 4);
  const all = s.replies.join('\n') + s.logs.join('\n');
  for (const t of [...s.issued, 'app-client-secret']) assert.ok(!all.includes(t));
});

// Every request the screens make. Someone who may not open Deployments is refused all of them.
const table = readFileSync(join(__dirname, '..', '..', 'src', 'requests.ts'), 'utf8');
const ROUTES = [...table.matchAll(/route\('([A-Z]+)', '([^']+)'/g)].map((m) => [m[1], m[2].replace(/:\w+/g, 'CHG1')]);

test('someone who may not open Deployments gets 403 on every request, and nobody signed in gets 401', async () => {
  await s.start();
  writeFileSync(s.config.policyPath, JSON.stringify({ roles: { viewers: { users: ['listed.person'] } } }));
  assert.ok(ROUTES.length >= 43, `${ROUTES.length} routes`);
  for (const [m, p] of ROUTES) assert.equal((await s.call(m, `/api${p}`, m === 'GET' ? {} : { body: {} })).status, 401, `${m} ${p} signed out`);
  s.person = { user_name: 'acme.visitor', identity_id: 'id-v', authorities: [] };
  await s.signIn();
  const token = await s.csrf();
  for (const [m, p] of ROUTES) {
    const r = await s.call(m, `/api${p}`, m === 'GET' ? {} : { body: {}, headers: { 'x-csrf-token': token } });
    assert.equal(r.status, 403, `${m} ${p}`);
    assert.match(r.json.error, /You don't have access to Deployments/, `${m} ${p}`);
  }
});

test('downloads arrive whole: change report, evidence zip and problem report', async () => {
  const env: Env = await setup();
  try {
    await s.start();
    writeFileSync(s.config.policyPath, JSON.stringify({ min_approvals: 0, forbid_self_approval: false }));
    await s.signIn();
    const headers = { 'x-csrf-token': await s.csrf() };
    const made = await s.call('POST', '/api/deployments', { body: { ticket: 'CHG1', title: 'Acme transform', keys: ['TRANSFORM::New Transform'] }, headers });
    assert.equal(made.status, 202, made.text);
    assert.equal((await waitForJob(s.dir, made.json.id)).status, 'succeeded');
    const r = await s.call('GET', '/api/deployments/CHG1/report');
    assert.match(r.text, /<html[\s\S]*<\/html>\s*$/i, 'the whole page');
    assert.match(String(r.headers['content-type']), /text\/html/);
    assert.match(String(r.headers['content-security-policy']), /default-src 'none'.*sandbox/);
    for (const [path, inside] of [['/CHG1/evidence-zip', 'evidence-manifest.json'], ['/CHG1/support-bundle', 'support.json'], ['/support-bundle', 'support.json']]) {
      const z = await s.call('GET', `/api/deployments${path}`);
      const bytes = Buffer.from(z.json.base64, 'base64');
      assert.equal(bytes.readUInt32LE(0), 0x04034b50, `${path} starts as a zip`);
      const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
      assert.equal(end, bytes.length - 22, `${path} is not cut off`);
      const dir = bytes.readUInt32LE(end + 16);
      assert.equal(bytes.readUInt32LE(dir), 0x02014b50, `${path}: its list of files is where it says`);
      assert.ok(bytes.subarray(dir).includes(Buffer.from(inside)), `${path} holds ${inside}`);
    }
  } finally { await env.stop(); setPollSeconds(0); }
});

test('attachments may be large; other requests may not; bad JSON is said plainly', async () => {
  await s.start();
  await s.signIn();
  const headers = { 'x-csrf-token': await s.csrf() };
  const big = 'A'.repeat(6 * 1024 * 1024);
  const file = await s.call('POST', '/api/deployments/attachments', { body: { name: 'acme-connector.jar', content: big }, headers });
  assert.equal(file.status, 200, file.text.slice(0, 200));
  assert.equal((await s.call('POST', '/api/deployments/estimate', { body: { x: big }, headers }).catch(() => ({ status: 413 }))).status, 413);
  assert.equal((await s.call('POST', '/api/deployments/estimate', { body: '{', headers })).status, 400);
  assert.equal((await s.call('POST', '/api/deployments/estimate', { body: 'a=b', headers: { ...headers, 'content-type': 'text/plain' } })).status, 415);
});

test('files: only the screens\' own, with security headers; errors carry no stack trace', async () => {
  await s.start();
  const page = await s.call('GET', '/');
  assert.equal(page.status, 200);
  assert.match(String(page.headers['content-security-policy']), /default-src 'none'; script-src 'self'/);
  assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  for (const p of ['/../secret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt', '/none.js', '/policy.json', '/api/none']) assert.equal((await s.call('GET', p)).status, 404, p);
  assert.equal((await s.call('GET', '/%E0%A4%A')).status, 400);
  assert.equal((await s.call('GET', '/anything')).headers.location, '/');
  assert.equal((await s.call('POST', '/', { body: {} })).status, 405);
  assert.equal((await s.call('GET', '/api/config')).json.ok, true);
  assert.deepEqual(Object.keys((await s.call('GET', '/api/config')).json).sort(), ['name', 'ok', 'version'], 'no more than this without a sign-in');
  await s.signIn();
  const bad = await s.call('GET', '/api/deployments/%E0%A4%A');
  assert.ok(bad.status >= 400 && !/at \w+.*\.js/.test(bad.text));
});

test('an engine fault is a plain message to the browser and a full one in the log', async () => {
  await s.start();
  await s.signIn();
  s.app.close();
  s.app.closeAllConnections();
  s.app = createApp({ config: s.config, engine: { rememberZone: () => undefined, handleRequest: async () => { throw new Error('inner detail'); } }, version: '1', log: (l) => s.logs.push(l) });
  await new Promise<void>((r) => s.app.listen(s.config.port, '127.0.0.1', r));
  await s.signIn();
  const r = await s.call('GET', '/api/deployments');
  assert.equal(r.status, 500);
  assert.doesNotMatch(r.text, /inner detail/);
  assert.match(s.logs.join('\n'), /inner detail/);
});

test('sign-in is rate limited for each caller', async () => {
  await s.start();
  const from = (a: string) => s.call('GET', '/api/auth/login', { headers: { 'x-forwarded-for': a } });
  for (let i = 0; i < 120; i++) assert.equal((await from('203.0.113.7')).status, 302);
  const r = await from('203.0.113.7');
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers['retry-after']) > 0);
  assert.equal((await from('203.0.113.8')).status, 302);
  s.now += 5 * 60_000;
  assert.equal((await from('203.0.113.7')).status, 302);
  const l = new RateLimit(1, 1000, () => 5);
  assert.equal(l.hit('a'), 0);
  assert.equal(l.hit('a'), 1);
});

test('without a sign-in client the app says so, and nothing can be read', async () => {
  await s.start({}, false);
  assert.deepEqual((await s.call('GET', '/api/auth/me')).json, { version: '1.2.0', signInReady: false, tenant: null, tenantSignOut: null, signedIn: false });
  for (const [m, p] of ROUTES) assert.equal((await s.call(m, `/api${p}`, m === 'GET' ? {} : { body: {} })).status, 503, `${m} ${p}`);
  assert.equal((await s.call('GET', '/api/auth/login')).headers.location, `${s.base}/#/sign-in`);
});

test('the sign-in page can tell whether the tenant answers', async () => {
  await s.start();
  assert.deepEqual((await s.call('GET', '/api/auth/tenant')).json, { tenant: new URL(s.config.signIn!.tenantUrl).host, reachable: true });
  s.tenant.closeAllConnections();
  await new Promise((r) => s.tenant.close(r));
  assert.equal((await s.call('GET', '/api/auth/tenant')).json.reachable, true, 'asked at most once a minute');
  s.now += 61_000;
  assert.equal((await s.call('GET', '/api/auth/tenant')).json.reachable, false);
});

test('the sign-in page says that the client no longer works, or that the address is missing, before anybody tries', async () => {
  await s.start();
  s.secret = 'changed';
  assert.equal((await s.call('GET', '/api/auth/tenant')).json.problem, 'client');
  const at = await s.back(await s.begin(''), 'good-code');
  assert.equal(at.headers.location, `${s.base}/#/sign-in?problem=client`);
  s.secret = 'app-client-secret'; s.redirect = 'missing'; s.now += 61_000;
  assert.equal((await s.call('GET', '/api/auth/tenant')).json.problem, 'redirect');
  s.redirect = 'known'; s.now += 61_000;
  assert.equal((await s.call('GET', '/api/auth/tenant')).json.problem, undefined);
  assert.throws(() => apiUrlOf('https://iam.acme.example'), /web address of your own/);
  assert.equal(readConfig({ TENANT_URL: 'https://iam.acme.example', API_URL: 'https://acme.api.identitynow.com', CLIENT_ID: 'a', CLIENT_SECRET: 'b' }).signIn!.apiUrl, 'https://acme.api.identitynow.com');
});

test('someone who may only look: deployments yes; settings, export and planning no', async () => {
  await s.start();
  const only = { groups: [], users: ['listed.person'] };
  writeFileSync(s.config.policyPath, JSON.stringify({ roles: { viewers: { groups: [], users: ['acme.visitor'] }, authors: only, approvers: only, deployers: only } }));
  s.person = { user_name: 'acme.visitor', identity_id: 'id-v', authorities: [] };
  await s.signIn();
  const headers = { 'x-csrf-token': await s.csrf() };
  const caps = (await s.call('GET', '/api/deployments/capabilities')).json;
  assert.deepEqual([caps.viewOnly, caps.canAuthor, caps.canApprove, caps.canDeploy, caps.canAdmin], [true, false, false, false, false]);
  assert.equal((await s.call('GET', '/api/deployments')).status, 200);
  assert.equal((await s.call('GET', '/api/deployments/settings')).status, 403);
  assert.equal((await s.call('POST', '/api/deployments/git/preview', { body: {}, headers })).status, 403);
  assert.equal((await s.call('POST', '/api/deployments', { body: { ticket: 'X', keys: ['ROLE::x'] }, headers })).status, 403);
  // Someone who may do one of the jobs can read the settings.
  s.person = { user_name: 'listed.person', identity_id: 'id-l', authorities: [] };
  await s.signIn();
  assert.equal((await s.call('GET', '/api/deployments/capabilities')).json.viewOnly, false);
  const st = await s.call('GET', '/api/deployments/settings');
  assert.equal(st.status, 200);
  assert.equal(st.json.canEdit, false);
  assert.equal(st.json.storage, undefined, 'where records are kept is for admins');
});

test('HOST decides who can reach the server', async () => {
  assert.equal(readConfig({ HOST: '127.0.0.1' }).host, '127.0.0.1');
  assert.equal(readConfig({}).host, undefined);
  await s.start();
  const other = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  if (!other) return;
  await assert.rejects(new Promise((ok, no) => connect(s.config.port, other).on('connect', ok).on('error', no)), /ECONNREFUSED/);
});

test('settings from the environment', () => {
  const env = { TENANT_URL: 'https://acme.identitynow.com/', CLIENT_ID: 'c', CLIENT_SECRET: 's' };
  const c = readConfig(env);
  assert.equal(c.signIn!.tenantUrl, 'https://acme.identitynow.com');
  assert.equal(c.signIn!.apiUrl, 'https://acme.api.identitynow.com');
  assert.equal(c.signIn!.redirectUri, 'http://localhost:3000/api/oauth/callback');
  assert.equal(apiUrlOf('https://acme-sb.identitynow-demo.com'), 'https://acme-sb.api.identitynow-demo.com');
  assert.equal(readConfig({ ...env, TENANT_URL: 'acme.identitynow.com' }).signIn!.tenantUrl, 'https://acme.identitynow.com');
  assert.equal(readConfig({ ...env, REDIRECT_URI: 'https://deployments.acme.com/api/oauth/callback' }).websiteUrl, 'https://deployments.acme.com');
  assert.equal(readConfig({}).signIn, null);
  assert.throws(() => readConfig({ TENANT_URL: 'https://acme.identitynow.com' }), /CLIENT_ID, CLIENT_SECRET have no value/);
  assert.throws(() => readConfig({ ...env, TENANT_URL: 'http://acme.identitynow.com' }), /must start with https/);
  assert.throws(() => readConfig({ PORT: 'x' }), /PORT/);
});

test('people who are signed in do not use up what others at the same address may ask', async () => {
  await s.start();
  await s.signIn();
  const at = { headers: { 'x-forwarded-for': '203.0.113.9' } };
  for (let i = 0; i < 650; i++) assert.notEqual((await s.call('GET', '/api/auth/me', at)).status, 429, `call ${i}`);
  const stranger = { ...at, cookies: false } as const;
  let last = 0;
  for (let i = 0; i < 601; i++) last = (await s.call('GET', '/api/auth/me', stranger)).status;
  assert.equal(last, 429, 'someone not signed in is still limited');
});

test('a copy on one person\'s own computer connects its tenant on the first page: checked, kept encrypted, and only from its own page', async () => {
  await s.start({ setUpHere: true }, false);
  const origin = s.base, body = { tenant: s.tenantUrl, clientId: 'app-client', clientSecret: 'app-client-secret' };
  assert.equal((await s.call('GET', '/api/auth/me')).json.setUpHere, true);
  const post = (b: object, headers: Record<string, string> = { origin }) => s.call('POST', '/api/setup', { body: b, headers });
  assert.equal((await post(body, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(body, {})).status, 403);
  assert.match((await post({ ...body, clientSecret: '' })).json.error, /all three fields/);
  assert.match((await post({ ...body, tenant: 'not a tenant' })).json.error, /not a tenant address/);
  assert.match((await post({ ...body, clientSecret: 'wrong' })).json.error, /does not know this client/);
  assert.match((await post({ ...body, tenant: 'http://127.0.0.1:1' })).json.error, /did not answer/);
  assert.equal((await post(body)).status, 200);
  assert.deepEqual(readSignInClient(s.dir), { tenantUrl: s.tenantUrl, clientId: 'app-client', clientSecret: 'app-client-secret' });
  assert.ok(!readFileSync(join(s.dir, 'sign-in.enc.json'), 'utf8').includes('app-client'));
  assert.ok(!s.logs.join('\n').includes('app-client-secret'));
  await s.signIn();
  assert.equal((await s.call('GET', '/api/deployments')).status, 200);
});

test('a server that others reach never offers to connect a tenant without a sign-in', async () => {
  assert.equal(readConfig({ HOST: '127.0.0.1' }).setUpHere, true);
  for (const env of [{}, { HOST: '0.0.0.0' }, { HOST: '127.0.0.1', TENANT_URL: 'https://acme.identitynow.com', CLIENT_ID: 'a', CLIENT_SECRET: 'b' }]) assert.equal(readConfig(env).setUpHere, undefined);
  await s.start({}, false);
  assert.equal((await s.call('POST', '/api/setup', { body: {}, headers: { origin: s.base } })).status, 404);
  for (const said of ['acme', 'acme.identitynow.com', 'https://acme.identitynow.com/ui/', 'https://acme.api.identitynow.com']) {
    assert.equal(signInClientOf('http://localhost:3000', { tenantUrl: said, clientId: 'a', clientSecret: 'b' }).apiUrl, 'https://acme.api.identitynow.com', said);
  }
});

test('alone or with a team: the folder is chosen on the first page, checked, and kept for the start script', async () => {
  const { teamFolderProblem } = await import('../src/signinstore');
  const file = join(s.dir, 'team-folder.txt'), asked: string[] = [];
  await s.start({ setUpHere: true, folderFile: file }, false, (f) => { asked.push(f); return f ? teamFolderProblem(f) : null; });
  const post = (folder: string, headers: Record<string, string> = { origin: s.base }) => s.call('POST', '/api/setup/folder', { body: { folder }, headers });
  assert.equal((await s.call('GET', '/api/auth/me')).json.teamFolder, '');
  assert.equal((await post('/x', { origin: 'https://evil.example' })).status, 403);
  assert.match((await post('team')).json.error, /whole path/);
  assert.match((await post(join(s.dir, 'OneDrive', 'x'))).json.error, /sync service/);
  writeFileSync(join(s.dir, 'plain'), 'a file');
  assert.match((await post(join(s.dir, 'plain', 'x'))).json.error, /can't be reached/);
  assert.equal((await post('/tmp/a\nb')).status, 400);
  assert.equal((await post(join(s.dir, 'team'))).status, 200);
  assert.equal((await post('')).status, 200);
  assert.deepEqual(asked.slice(-2), [join(s.dir, 'team'), '']);
});

test('with a certificate the server answers HTTPS itself, sends http on, and says plainly what is wrong with a certificate', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { certificateOf, readConfig } = await import('../server/config');
  const dir = mkdtempSync(join(tmpdir(), 'tls-')), at = (n: string) => join(dir, n);
  const site = { WEBSITE_URL: 'https://deployments.acme.example' };
  assert.throws(() => readConfig({ ...site, HTTPS_CERT: 'a' }), /both HTTPS_CERT and HTTPS_KEY/);
  assert.throws(() => readConfig({ HTTPS_PFX: 'a' }), /WEBSITE_URL must start with https/);
  assert.deepEqual(readConfig({ ...site, HTTPS_PFX: 'a.pfx', HTTPS_PASSWORD: 'x', HTTPS_REDIRECT_PORT: '80' }).redirectPort, 80);
  assert.equal(readConfig(site).certificate, undefined);
  assert.throws(() => certificateOf({ pfx: at('gone.pfx') }), /can't be read \(ENOENT\)/);
  writeFileSync(at('no.pfx'), 'nothing');
  assert.throws(() => certificateOf({ pfx: at('no.pfx') }), /can't be used/);
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { return; }
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('k.pem'), '-out', at('c.pem'), '-days', '2', '-subj', '/CN=deployments.acme.example'], { stdio: 'ignore' });
  execFileSync('openssl', ['pkcs12', '-export', '-inkey', at('k.pem'), '-in', at('c.pem'), '-out', at('c.pfx'), '-passout', 'pass:made-up'], { stdio: 'ignore' });
  assert.throws(() => certificateOf({ pfx: at('c.pfx'), passphrase: 'wrong' }), /password of the certificate file .* is wrong/);
  assert.equal(certificateOf({ pfx: at('c.pfx'), passphrase: 'made-up' }).minVersion, 'TLSv1.2');
  assert.ok(certificateOf({ cert: at('c.pem'), key: at('k.pem') }));
});
