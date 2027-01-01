/**
 * The web server: sign-in, sessions, the screens' files, and the way in to the deployment engine. It is plain
 * Node.js without a web framework. What a signed-in person may do is decided by the engine, not here.
 */
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { certificateOf, OwnAddress, signInClientOf, type ServerConfig } from './config';
import { claimsOf, Refused, TenantSignIn } from './signin';
import { fingerprint, RateLimit, sameText, secret, Session, Sessions, STATE_MS } from './sessions';

export interface EngineOptions { runsDir: string; dataDir: string; policyPath: string }
export interface Viewer { name: string; identityId: string | null; authorities?: string[] }
/** What the server needs of the engine (src/): one function that answers every screen request. */
export interface Engine {
  rememberZone(dataDir: string, name: string, zone: unknown): void;
  handleRequest(o: EngineOptions, viewer: Viewer | null, method: string, path: string, body: unknown, log: (e: unknown) => void): Promise<{ status: number; body: unknown }>;
  /** Pipelines come with a key an admin made instead of a person's sign-in, and can hand in and read their own deployments only. */
  /** Throws when the folder with the deployments is away. */
  mustBeThere?(dir: string): void;
  pipelineKey?(o: EngineOptions, given: string): unknown | null;
  handlePipeline?(o: EngineOptions, key: unknown, method: string, path: string, query: Record<string, string>, body: unknown, log: (e: unknown) => void): Promise<{ status: number; body: unknown }>;
}

export interface AppParts {
  config: ServerConfig;
  engine: Engine;
  version: string;
  clock?: () => number;
  log?: (line: string) => void;
  /** Keeps the sign-in client entered on the first page of a copy that runs on one person's own computer. */
  onSignInClient?: (v: { tenantUrl: string; clientId: string; clientSecret: string }) => void;
  /** Uses a team's shared folder from now on, or the person's own again (''). Returns why it can't. The app starts again by itself. */
  onFolder?: (folder: string) => string | null;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly headers: Record<string, string> = {}) { super(message); }
}

/** Pages that a link may ask for. Anything else opens Deployments. */
const PAGE = /^\/(deployments|approvals|deployment|deployment-new|deployment-rename|deployment-settings|deployment-export|compare|credentials)(\?[A-Za-z0-9._~%&=+:-]*)?(#[A-Za-z0-9_-]+)?$/;
export const pageOf = (v: unknown): string => (typeof v === 'string' && v.length < 300 && PAGE.test(v) ? v : '/deployments');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
};
const SMALL_BODY = 5 * 1024 * 1024;
/** Connector files are sent as base64 inside JSON. */
const ATTACHMENT_BODY = 280 * 1024 * 1024;
/** The records of a pipeline's deployment. */
const RECORDS_BODY = 40 * 1024 * 1024;
const SCREEN_POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const REPORT_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; sandbox";

function cookiesOf(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

/** The caller's address, for rate limits only. Behind a reverse proxy on a private address, the one the proxy saw. */
function callerOf(req: IncomingMessage): string {
  // Answering HTTPS itself, there is no proxy whose word counts.
  if ((req.socket as { encrypted?: boolean }).encrypted) return (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd])/i.test(peer)) {
    const passed = String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim();
    if (passed) return passed.slice(0, 64);
  }
  return peer;
}

async function bodyOf(req: IncomingMessage, limit: number): Promise<unknown> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new HttpError(413, 'That is too large to send.', { Connection: 'close' });
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'That is too large to send.', { Connection: 'close' });
    parts.push(chunk as Buffer);
  }
  if (!size) return {};
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) throw new HttpError(415, 'Send JSON.');
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new HttpError(400, 'The request could not be read.');
  }
}

export function createApp({ config, engine, version, clock = Date.now, log = (l) => console.log(l), onSignInClient, onFolder }: AppParts): Server {
  const secure = config.websiteUrl.startsWith('https://');
  const port = new URL(config.websiteUrl).port;
  // On http (this computer only) cookies are shared by every port, so the name carries the port.
  const cookieName = (what: string) => (secure ? `__Host-iscdm-${what}` : `iscdm-${what}${port ? `-${port}` : ''}`);
  const SESSION = cookieName('session');
  const BROWSER = cookieName('signin');
  const cookie = (name: string, value: string, maxAge?: number) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`;

  const sessions = new Sessions(clock);
  let signIn = config.signIn ? new TenantSignIn(config.signIn, log, clock) : null;
  const signInLimit = new RateLimit(120, 5 * 60_000, clock);
  const callerLimit = new RateLimit(600, 60_000, clock);
  const sessionLimit = new RateLimit(1200, 60_000, clock);
  const options: EngineOptions = { dataDir: config.dataDir, runsDir: config.runsDir, policyPath: config.policyPath };
  const files = new Map<string, { data: Buffer; gzip: Buffer | null }>();

  const send = (res: ServerResponse, status: number, type: string, data: string | Buffer, headers: Record<string, string | string[]> = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': String(Buffer.byteLength(data)), 'Cache-Control': 'no-store', ...headers });
    res.end(res.req.method === 'HEAD' ? undefined : data);
  };
  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}) =>
    send(res, status, 'application/json; charset=utf-8', JSON.stringify(body ?? null), headers);
  const go = (res: ServerResponse, to: string, cookies: string[] = []) => {
    res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
    res.end();
  };
  const signInPage = (why: string, to?: string) =>
    `${config.websiteUrl}/#/sign-in?problem=${why}${to && to !== '/deployments' ? `&to=${encodeURIComponent(to)}` : ''}`;
  const limited = (wait: number) => {
    if (wait) throw new HttpError(429, `Too many requests. Try again in ${wait} seconds.`, { 'Retry-After': String(wait) });
  };

  /** The signed-in person's session, renewed with the tenant when it is due. */
  async function sessionOf(req: IncomingMessage): Promise<Session | null> {
    const id = cookiesOf(req)[SESSION];
    const s = sessions.get(id, !req.headers['x-page-refresh']);
    if (!s || !signIn) return null;
    if (!(await signIn.keep(s))) {
      sessions.close(id);
      return null;
    }
    return s;
  }

  function mustCarryToken(req: IncomingMessage, s: Session): void {
    const token = req.headers['x-csrf-token'];
    if (req.headers['sec-fetch-site'] === 'cross-site' || typeof token !== 'string' || !sameText(token, s.csrf)) {
      throw new HttpError(403, 'This request did not come from the app\'s own page (csrf). Reload the page and try again.');
    }
  }

  // ------------------------------------------------------------------------------------ sign-in

  async function startSignIn(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    limited(signInLimit.hit(callerOf(req)));
    if (!signIn) return go(res, `${config.websiteUrl}/#/sign-in`);
    // Opened at another address of this server (127.0.0.1 for localhost, say): move to the one the tenant sends
    // people back to, or the cookie set here would not be there on the way back.
    if (req.headers.host !== new URL(config.websiteUrl).host && !url.searchParams.has('moved')) {
      url.searchParams.set('moved', '1');
      return go(res, `${config.websiteUrl}/api/auth/login?${url.searchParams}`);
    }
    // One value per browser, so signing in from two tabs works.
    const had = cookiesOf(req)[BROWSER];
    const browser = had && /^[A-Za-z0-9_-]{43}$/.test(had) ? had : secret();
    const state = sessions.begin(browser, pageOf(url.searchParams.get('to')));
    go(res, await signIn.address(state, url.searchParams.get('password') === '1'), [cookie(BROWSER, browser, STATE_MS / 1000)]);
  }

  /** Which part of the sign-in client is wrong, as far as the tenant says. */
  const whyOf = (text: string): string => (/redirect/i.test(text) ? 'redirect' : /(invalid|unauthorized)_client/i.test(text) ? 'client' : 'refused');

  async function finishSignIn(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    limited(signInLimit.hit(callerOf(req)));
    if (!signIn) return go(res, `${config.websiteUrl}/#/sign-in`);
    const pending = sessions.finish(url.searchParams.get('state') ?? '', cookiesOf(req)[BROWSER] ?? '');
    if (!pending) return go(res, signInPage('expired'));
    const said = url.searchParams.get('error');
    if (said) {
      log(`The tenant ended a sign-in: ${String(url.searchParams.get('error')).replace(/[^\w .-]/g, '').slice(0, 80)}`);
      return go(res, signInPage(whyOf(`${said} ${url.searchParams.get('error_description') ?? ''}`), pending.to));
    }
    const code = url.searchParams.get('code');
    if (!code) return go(res, signInPage('refused', pending.to));
    try {
      const tokens = await signIn.exchange(code);
      const who = claimsOf(tokens.access);
      if (!who.name) {
        log('A sign-in was refused: the token names no user (user_name).');
        return go(res, signInPage('no-name', pending.to));
      }
      sessions.close(cookiesOf(req)[SESSION]);
      const { id } = sessions.open(who.name, tokens);
      go(res, `${config.websiteUrl}/#${pending.to}`, [cookie(SESSION, id), cookie(BROWSER, '', 0)]);
    } catch (e) {
      log(`A sign-in failed: ${(e as Error).message}.`);
      go(res, signInPage(e instanceof Refused ? whyOf(e.reason) : 'no-answer', pending.to));
    }
  }

  async function me(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const about = { version, signInReady: !!signIn, ...(config.setUpHere ? { setUpHere: true, teamFolder: teamFolder() } : {}), tenant: config.signIn ? new URL(config.signIn.tenantUrl).host : null,
      tenantSignOut: config.signIn ? `${config.signIn.tenantUrl}/logout` : null };
    const s = await sessionOf(req);
    json(res, 200, s ? { ...about, signedIn: true, name: s.name, csrfToken: s.csrf } : { ...about, signedIn: false });
  }

  /** What is wrong with the sign-in client, before anybody tries it. */
  async function problemNow(): Promise<{ problem?: string }> {
    if (!signIn || !(await signIn.reachable())) return {};
    const said = await signIn.clientState();
    return said === 'client' || said === 'redirect' ? { problem: said } : {};
  }

  /** Whether the tenant answers right now, for the sign-in page. */
  async function tenantState(res: ServerResponse): Promise<void> {
    json(res, 200, { tenant: config.signIn ? new URL(config.signIn.tenantUrl).host : null, reachable: signIn ? await signIn.reachable() : null,
      ...(await problemNow()) });
  }

  /** The shared folder in use; '' for the person's own; null when it can't be chosen here. */
  const teamFolder = (): string | null => {
    if (!config.folderFile || !onFolder) return null;
    try { return readFileSync(config.folderFile, 'utf8').trim(); } catch { return ''; }
  };

  function fromOwnPage(req: IncomingMessage): void {
    // Another website open in the same browser can't send this: it is asked for by the app's own page, at the app's own address.
    const own = new URL(config.websiteUrl);
    if (req.headers.host !== own.host || req.headers.origin !== own.origin) throw new HttpError(403, `Open ${config.websiteUrl} on this computer to do this.`);
    limited(signInLimit.hit(callerOf(req)));
  }

  /** Works alone, or with a team in one shared folder. */
  async function useFolder(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!config.setUpHere || teamFolder() === null) throw new HttpError(404, 'Not found');
    fromOwnPage(req);
    const folder = String(((await bodyOf(req, SMALL_BODY) ?? {}) as Record<string, unknown>).folder ?? '').trim();
    if (/[\r\n\0]/.test(folder) || folder.length > 500) throw new HttpError(400, 'That is not the path of a folder.');
    const why = onFolder!(folder);
    if (why) throw new HttpError(400, why);
    json(res, 200, { folder });
  }

  /** The first page of a copy on somebody's own computer: which tenant to sign in to, and with which client. */
  async function setUp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!config.setUpHere || !onSignInClient) throw new HttpError(404, 'Not found');
    fromOwnPage(req);
    const b = (await bodyOf(req, SMALL_BODY) ?? {}) as Record<string, unknown>;
    const given = { tenantUrl: String(b.tenant ?? '').trim(), clientId: String(b.clientId ?? '').trim(), clientSecret: String(b.clientSecret ?? '').trim() };
    if (!given.tenantUrl || !given.clientId || !given.clientSecret) throw new HttpError(400, 'Fill in all three fields.');
    let client;
    try { client = signInClientOf(config.websiteUrl, given); } catch (e) { throw new HttpError(400, e instanceof OwnAddress ? 'That is a web address of your own for the tenant. Enter the tenant\'s name in SailPoint instead, for example acme: signing in works with both.' : 'That is not a tenant address. It looks like https://acme.identitynow.com'); }
    const next = new TenantSignIn(client, log, clock);
    const said = await next.check();
    if (said === 'no-answer') throw new HttpError(400, `${new URL(client.tenantUrl).host} did not answer. Check the tenant address and that this computer is online.`);
    if (said === 'client') throw new HttpError(400, 'SailPoint does not know this client ID and secret. Copy both again, or create the client again if the secret is lost.');
    if (!(await next.redirectKnown())) throw new HttpError(400, `The client is right, but SailPoint doesn't know this app's address for it. Add ${client.redirectUri} to the redirect addresses of the client, exactly like this.`);
    onSignInClient({ tenantUrl: client.tenantUrl, clientId: client.clientId, clientSecret: client.clientSecret });
    config.signIn = client;
    signIn = next;
    sessions.endAll();
    log(`Signing in was connected to ${new URL(client.tenantUrl).host}.`);
    json(res, 200, { tenant: new URL(client.tenantUrl).host });
  }

  async function signOut(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = cookiesOf(req)[SESSION];
    const s = sessions.get(id);
    if (s) {
      mustCarryToken(req, s);
      sessions.close(id);
    }
    json(res, 200, { signedIn: false }, { 'Set-Cookie': cookie(SESSION, '', 0) });
  }

  // ------------------------------------------------------------------------------------ the engine

  async function deployments(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method === 'HEAD' ? 'GET' : req.method ?? 'GET';
    let body: unknown;
    if (!signIn) throw new HttpError(503, 'Signing in is not set up on this server yet.');
    const s = await sessionOf(req);
    if (!s) throw new HttpError(401, 'Sign in first.');
    limited(sessionLimit.hit(fingerprint(s.csrf)));
    if (method !== 'GET') {
      mustCarryToken(req, s);
      // Read only once the caller is known, so nobody else can send large files.
      body = await bodyOf(req, path === '/api/deployments/attachments' ? ATTACHMENT_BODY : SMALL_BODY);
    }
    const who = claimsOf(s.tokens.access);
    const viewer: Viewer = { name: s.name, identityId: who.identityId, authorities: who.authorities };
    // Kept for the messages about this person's deployments, which are written while no browser is there.
    if (viewer?.name && req.headers['x-time-zone']) engine.rememberZone(config.dataDir, viewer.name, req.headers['x-time-zone']);
    const r = await engine.handleRequest(options, viewer, method, path, body, (e) => log(`Deployment engine error: ${(e as Error)?.stack ?? e}`));
    if (/\/report$/.test(path) && r.status === 200 && typeof r.body === 'string') {
      return send(res, 200, TYPES['.html'], r.body, { 'Content-Security-Policy': REPORT_POLICY });
    }
    json(res, r.status, r.body);
  }

  async function pipeline(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const given = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? '';
    try { engine.mustBeThere?.(config.dataDir); } catch (e) { throw new HttpError(503, (e as Error).message); }
    const key = given && engine.pipelineKey ? engine.pipelineKey(options, given) : null;
    if (!key || !engine.handlePipeline) throw new HttpError(401, 'This key is not known here. An admin makes one under Settings, Pipelines.');
    const body = req.method === 'POST' ? await bodyOf(req, RECORDS_BODY) : undefined;
    const r = await engine.handlePipeline(options, key, req.method ?? 'GET', url.pathname.slice('/api/pipeline'.length), Object.fromEntries(url.searchParams), body, (e) => log(`Deployment engine error: ${(e as Error)?.stack ?? e}`));
    json(res, r.status, r.body);
  }

  // ------------------------------------------------------------------------------------ the screens' files

  async function screen(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Not allowed');
    const name = path === '/' ? '/index.html' : path;
    const ext = extname(name);
    // Every page lives behind # on the first address; anything else goes there.
    if (!ext) return go(res, '/');
    const file = normalize(join(config.publicDir, name));
    if (!TYPES[ext] || name.includes('\0') || !file.startsWith(normalize(config.publicDir) + sep)) throw new HttpError(404, 'Not found');
    let f = files.get(file);
    if (!f) {
      const data = await readFile(file).catch(() => { throw new HttpError(404, 'Not found'); });
      f = { data, gzip: /^(\.html|\.js|\.css|\.json|\.svg|\.txt)$/.test(ext) ? gzipSync(data) : null };
      files.set(file, f);
    }
    const zipped = f.gzip && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    send(res, 200, TYPES[ext], zipped ? f.gzip! : f.data, {
      'Cache-Control': /-[A-Z0-9]{8}\.\w+$/.test(name) ? 'public, max-age=31536000, immutable' : 'no-cache',
      Vary: 'Accept-Encoding', ...(zipped ? { 'Content-Encoding': 'gzip' } : {}),
    });
  }

  async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    let path: string;
    try {
      url = new URL(req.url ?? '/', 'http://app');
      path = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, 'The request could not be read.');
    }
    if (path === '/api/config') return json(res, 200, { name: 'ISC Deployment Manager', version, ok: true });
    // Everyone in an office can share one address, so people who are signed in are counted one by one instead.
    if (!sessions.get(cookiesOf(req)[SESSION], false)) limited(callerLimit.hit(callerOf(req)));
    const is = (m: string, p: string) => req.method === m && path === p;
    if (is('GET', '/api/auth/login')) return startSignIn(req, res, url);
    if (is('GET', '/api/oauth/callback')) return finishSignIn(req, res, url);
    if (is('GET', '/api/auth/me')) return me(req, res);
    if (is('GET', '/api/auth/tenant')) return tenantState(res);
    if (is('POST', '/api/setup')) return setUp(req, res);
    if (is('POST', '/api/setup/folder')) return useFolder(req, res);
    if (is('POST', '/api/auth/logout')) return signOut(req, res);
    if (path.startsWith('/api/pipeline/')) return pipeline(req, res, url);
    // The path is passed on as it was sent: the engine decodes the parts itself.
    if (path === '/api/deployments' || path.startsWith('/api/deployments/')) return deployments(req, res, url.pathname.replace(/\/+$/, ''));
    if (path === '/api' || path.startsWith('/api/')) throw new HttpError(404, 'Not found');
    return screen(req, res, path);
  }

  const listener = (req: IncomingMessage, res: ServerResponse): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', SCREEN_POLICY);
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    answer(req, res).catch((e) => {
      const known = e instanceof HttpError;
      if (!known) log(`Server error: ${(e as Error)?.stack ?? e}`);
      if (res.headersSent) { res.destroy(); return; }
      json(res, known ? e.status : 500, { error: known ? e.message : 'The server hit an error. Check its log.' }, known ? e.headers : {});
    });
  };
  const server: Server = config.certificate ? (createSecureServer(certificateOf(config.certificate), listener) as unknown as Server) : createServer(listener);
  // A large connector file over a slow line takes a while.
  server.requestTimeout = 20 * 60_000;
  // A proxy in front keeps its connections for a minute or two. Closed here first, the click that comes just then is answered with "502".
  server.keepAliveTimeout = 3 * 60_000;
  server.headersTimeout = 3 * 60_000 + 10_000;
  const sweep = setInterval(() => sessions.sweep(), 60_000);
  sweep.unref();
  server.on('close', () => clearInterval(sweep));
  return server;
}
