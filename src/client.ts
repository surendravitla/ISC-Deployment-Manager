/**
 * Tenant connection built on SailPoint's official TypeScript SDK (sailpoint-api-client).
 *
 * Credentials come only from environment variables or your CI secret store:
 *   <PREFIX>_TENANT          e.g. "acme-sb" -> https://acme-sb.api.identitynow.com
 *   <PREFIX>_CLIENT_ID
 *   <PREFIX>_CLIENT_SECRET
 *   <PREFIX>_BASE_URL        optional override of the API base URL
 * Prefixes: ISC_SRC (sandbox, export only) and ISC_DST (target).
 */
import { apiAddress, tenantWord } from './tenantname';
import { parseBig, plainBig } from './bignumbers';
import { FolderAway, LockBusy, LockLost, NewerData } from './shared';
import { noteWait, recordsThere, stillMine } from './slowdown';
import axios, { AxiosError, AxiosResponse } from 'axios';
import { Configuration } from 'sailpoint-api-client';

export class IscError extends Error {
  /** SailPoint's answer in plain words, with what to do next, when the rules file recognises it. */
  plain?: { text: string; next: string; category: string; ruleId?: string };
  /** True when a firewall in front of SailPoint refused the call with a web page, before SailPoint saw it. */
  edgeRefusal?: boolean;
  /** True when the connection's own credentials were refused: nothing works until they are renewed. */
  credentials?: boolean;
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'IscError';
  }
}

/** Every call passes through the gate when one is set (see gate.ts). Set here to keep the modules independent. */
interface Gate { install: (axiosInstance: unknown, client: IscClient) => void }
let gate: Gate | null = null;
export function useGate(g: Gate | null): void {
  gate = g;
}

/** SailPoint answered 429 and the wait is longer than this call waits by itself. retryAt is unknown without a Retry-After. */
export class RateLimited extends IscError {
  /** `endpoint`: the call as SailPoint names it, such as "POST /transforms/v1". */
  constructor(readonly what: string, readonly retryAt?: Date, readonly endpoint?: string) {
    super(`${what} -> HTTP 429: rate limited${retryAt ? ` until ${retryAt.toISOString()}` : ''}`, 429);
    this.name = 'RateLimited';
  }
}

/** Seconds to wait from a Retry-After header: a number of seconds or an HTTP date. Undefined when absent or unreadable. */
export function retryAfterSeconds(value: unknown, at = Date.now()): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const v = String(Array.isArray(value) ? value[0] : value).trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  const d = Date.parse(v);
  return Number.isNaN(d) ? undefined : Math.max(0, (d - at) / 1000);
}

let pollSeconds = Number(process.env.ISCDM_POLL_SECONDS ?? '5');
export const getPollSeconds = (): number => pollSeconds;
/** Used by tests to poll without waiting. */
export const setPollSeconds = (s: number): void => {
  pollSeconds = s;
};

export const sleep = (seconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds) * 1000));

/**
 * A SailPoint job that was still running when the app stopped following it. It is not a failure: nothing was
 * decided about it, and the next attempt follows the same job instead of starting another.
 */
export class StillRunning extends IscError {
  constructor(readonly what: string, readonly jobId: string, readonly startedAt: Date) {
    super(`${what} is still running at SailPoint (job ${jobId}, started ${startedAt.toISOString()}). `
      + 'Nothing more was done. Start the step again to keep following the same job.', 409);
    this.name = 'StillRunning';
  }
}
export const isStillRunning = (e: unknown): e is StillRunning => (e as Error)?.name === 'StillRunning';

/** How long the app follows one SailPoint job before saying it is still running (default 4 hours). */
export const jobHardLimitSeconds = (): number => Number(process.env.ISCDM_JOB_HARD_LIMIT_MINUTES ?? '240') * 60;

/**
 * Paces the status checks of one SailPoint job. After `usualSeconds` the job is slower than usual: the app says so
 * once, checks less often, and keeps following it. It stops only at the hard limit, with StillRunning.
 */
export function jobPoller(what: string, jobId: string, usualSeconds: number, say?: (s: string) => void): { wait: () => Promise<void> } {
  if (process.env.ISCDM_JOB_USUAL_SECONDS) usualSeconds = Number(process.env.ISCDM_JOB_USUAL_SECONDS);
  const started = Date.now();
  let told = false;
  return {
    async wait(): Promise<void> {
      const elapsed = (Date.now() - started) / 1000;
      if (elapsed > Math.max(usualSeconds, jobHardLimitSeconds())) throw new StillRunning(what, jobId, new Date(started));
      if (elapsed > usualSeconds) {
        if (!told) {
          told = true;
          say?.(`${what} is taking longer than usual. Still running at SailPoint (job ${jobId}); still following it.`);
        }
        await sleep(pollSeconds > 0 ? Math.max(pollSeconds, 30) : 0);
        return;
      }
      await sleep(pollSeconds);
    },
  };
}

export interface TenantSettings {
  name: string;
  baseUrl: string;
  clientId: string;
  clientSecret: string;
}

export function tenantFromEnv(prefix: string, env: NodeJS.ProcessEnv = process.env): TenantSettings {
  const tenant = (env[`${prefix}_TENANT`] || '').trim();
  const given = (k: string) => env[`${prefix}_${k}`] || '';
  // All of them at once, and the name of the tenant rather than an address nobody has to enter.
  const missing = [tenant || given('BASE_URL') ? '' : 'TENANT', ...['CLIENT_ID', 'CLIENT_SECRET'].filter((k) => !given(k))].filter(Boolean).map((k) => `${prefix}_${k}`);
  if (missing.length) throw new IscError(`The connection ${prefix} is not complete: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing. Enter ${missing.length === 1 ? 'it' : 'them'} under Settings, Connections, or in a pipeline as variables. A variable that is protected there only reaches protected branches.`);
  const baseUrl = (given('BASE_URL') || apiAddress(tenant)).trim().replace(/\/+$/, '').replace(/^(?![a-z]+:\/\/)/i, 'https://');
  const name = tenantWord(tenant) || baseUrl.replace(/^https?:\/\//, '').split('.')[0];
  return { name, baseUrl, clientId: given('CLIENT_ID'), clientSecret: given('CLIENT_SECRET') };
}

type ApiCtor<T> = new (configuration: Configuration) => T;

/** One tenant. Builds SDK API objects and refreshes the token before it gets old. */
const CREDENTIALS_NEXT = 'Extend the token in SailPoint, or enter a new client ID and secret under Settings, Connections (in a pipeline: its variables). Then start the step again: it goes on with what is left.';

/** Client credentials sign-in: one form post to the tenant's token address. */
async function fetchToken(url: string, clientId: string, clientSecret: string): Promise<string> {
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }).toString();
  try {
    const r = await axios.post(url, body, { headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, timeout: 60_000 });
    const t = r.data?.access_token;
    if (!t) throw new IscError('SailPoint answered the sign-in without an access token.');
    return String(t);
  } catch (e) {
    if (e instanceof IscError) throw e;
    const err = e as AxiosError<{ error_description?: string; error?: string }>;
    const status = err.response?.status;
    const why = err.response?.data?.error_description ?? err.response?.data?.error ?? err.message;
    const out = new IscError(`Signing in to ${new URL(url).host} failed${status ? ` (HTTP ${status})` : ''}: ${why}`, status);
    if (status === 401 || (status === 400 && /invalid_(client|grant)|unauthorized|full authentication is required/i.test(why))) {
      const text = `SailPoint no longer accepts the credentials for ${tenantWord(new URL(url).host.split('.')[0])}: the personal access token or API client ending in ${clientId.slice(-4)} has expired, was deleted, or its secret was changed.`;
      out.message = `${text} (HTTP ${status}: ${why}) ${CREDENTIALS_NEXT}`;
      out.plain = { text, next: CREDENTIALS_NEXT, category: 'credentials' };
      out.credentials = true;
    }
    throw out;
  }
}

export class IscClient {
  /** How far SailPoint's clock is ahead of this computer's, from its last answer. */
  private ahead: number | undefined;
  /** The time by SailPoint's own clock, when an answer has told it. */
  tenantNow(): string | undefined {
    return this.ahead === undefined ? undefined : new Date(Date.now() + this.ahead).toISOString();
  }

  private config?: Configuration;
  private configAt = 0;
  private readonly apis = new Map<unknown, unknown>();

  constructor(readonly tenant: TenantSettings) {}

  static fromEnv(prefix: string): IscClient {
    return new IscClient(tenantFromEnv(prefix));
  }

  get tenantName(): string {
    return this.tenant.name;
  }

  private configuration(): Configuration {
    // The SDK fetches its token once per Configuration, so make a fresh one every 10 minutes.
    if (!this.config || Date.now() - this.configAt > 10 * 60 * 1000) {
      // The token is fetched here with a plain form post. The SDK's own fetch loads a form library through a
      // lookup that comes back empty inside the desktop app, and then fails before any call is made.
      const tokenUrl = `${this.tenant.baseUrl}/oauth/token`;
      const accessToken = fetchToken(tokenUrl, this.tenant.clientId, this.tenant.clientSecret);
      accessToken.catch(() => undefined); // read by each call; an unread failure must not crash the process
      this.config = new Configuration({
        baseurl: this.tenant.baseUrl,
        tokenUrl,
        accessToken,
        consumerIdentifier: 'isc-deployment-manager',
        consumerVersion: '1.0.0',
      });
      // Identity processing (used to refresh canary identities in verify) is an experimental API
      // in SailPoint's SDK and is refused unless this is on.
      (this.config as unknown as { experimental: boolean }).experimental = true;
      // The SDK replaces HTTP errors with its own ApiError, which keeps the status and body but drops the response
      // headers, Retry-After among them. Hand it an error that keeps all three instead (it passes non-Axios errors on).
      const inst = (this.config as unknown as { axiosInstance?: { interceptors: { request: { use: (ok: (c: any) => any) => void }; response: { use: (ok: unknown, bad: (e: any) => Promise<never>) => void } } } }).axiosInstance;
      // Nothing is written once another computer has taken over the step this one was running. Added before the gate, so it is asked last, after any wait.
      inst?.interceptors.request.use(async (c: any) => { await recordsThere(); if (String(c.method ?? 'get').toLowerCase() !== 'get') stillMine(); return c; });
      // A write whose answer never came may have been done. It is only sent again when it can't have left this computer;
      // otherwise the step stops, and looks in the tenant before it goes on.
      inst?.interceptors.request.use((c: any) => {
        if (/^(post|patch)$/i.test(String(c.method)) && !/\/search\/v1/.test(String(c.url))) c['axios-retry'] = { retries: 3, retryCondition: (e: { code?: string }) => ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(String(e?.code)) };
        return c;
      });
      // Whole numbers above 2^53 pass through unchanged (see bignumbers.ts).
      if (inst) (inst as any).defaults.transformResponse = [(data: unknown) => { if (typeof data !== 'string' || !data) return data; try { return parseBig(data); } catch { return data; } }];
      inst?.interceptors.request.use((c: any) => {
        if (typeof c.data === 'string') c.data = plainBig(c.data);
        else if (c.data && typeof c.data === 'object' && (Array.isArray(c.data) || Object.getPrototypeOf(c.data) === Object.prototype)) {
          const text = JSON.stringify(c.data), out = plainBig(text);
          if (out !== text) c.data = out;
        }
        return c;
      });
      if (inst && gate) gate.install(inst, this);
      const clock = (r: any): void => { const at = Date.parse(String(r?.headers?.date ?? '')); if (at) this.ahead = at - Date.now(); };
      const note = (x: any): void => { if (!x?.config?.url || this.calls.length >= 20_000) return; try { this.calls.push({ method: String(x.config.method ?? 'get').toUpperCase(), path: new URL(String(x.config.url)).pathname, at: new Date().toISOString(), status: Number(x.status) }); } catch { /* no address */ } };
      inst?.interceptors.response.use((r: any) => { clock(r); note(r); return r; }, (error: any) => {
        clock(error?.response); note(error?.response);
        if (error?.isAxiosError && error.response) {
          const e = Object.assign(new Error(error.message), {
            name: 'HttpError', status: error.response.status, data: error.response.data, headers: error.response.headers ?? {}, code: error.code,
            classified: error.classified,
          });
          return Promise.reject(e);
        }
        return Promise.reject(error);
      });
      this.configAt = Date.now();
      this.apis.clear();
    }
    return this.config;
  }

  /** The sign-in's access token (fetched by the SDK). */
  async token(): Promise<string> {
    const at = (this.configuration() as unknown as { accessToken?: unknown }).accessToken;
    const v = typeof at === 'function' ? await (at as () => unknown)() : await at;
    return String(v ?? '');
  }

  /** What the access token says about the sign-in (user level, scopes), or null when it can't be read. */
  async tokenClaims(): Promise<Record<string, unknown> | null> {
    try {
      const part = (await this.token()).split('.')[1];
      if (!part) return null;
      return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    } catch {
      return null;
    }
  }

  private readonly made = new Map<string, number>();
  private noteMade(data: unknown): void {
    const id = (data as { id?: unknown } | null)?.id, t = Date.now();
    for (const [k, at] of this.made) if (t - at > 600_000) this.made.delete(k);
    if (typeof id === 'string' && id.length > 8) this.made.set(id.replace(/-/g, '').toLowerCase(), t);
  }
  /** SailPoint says that it doesn't find something, and names an object that was made or changed here in the last ten minutes. */
  private namesJustMade(body: string): boolean {
    return /not found|did not find|does ?n[o']t exist|could not be found/i.test(body) && (body.replace(/-/g, '').toLowerCase().match(/[0-9a-f]{32}/g) ?? []).some((id) => this.made.has(id));
  }

  /** A call the SDK has no method for, through the same connection (and the same gate) as every other call. */
  async request<T = unknown>(what: string, method: string, path: string,
    o: { params?: Record<string, unknown>; data?: unknown; headers?: Record<string, string>; retries?: number } = {}): Promise<AxiosResponse<T>> {
    const send = async (): Promise<AxiosResponse<T>> => {
      const token = await this.token();
      const inst = (this.configuration() as unknown as { axiosInstance: { request: (c: unknown) => Promise<AxiosResponse<T>> } }).axiosInstance;
      return inst.request({
        method, url: `${this.tenant.baseUrl}${path}`, params: o.params, data: o.data, maxBodyLength: Infinity,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(o.headers ?? {}) },
      });
    };
    const m = method.toUpperCase();
    return this.callResponse(what, send, o.retries ?? 5, { read: m === 'GET', method: m });
  }

  /** Requests of this connection, with the time and the status of the answer: what a plan names as its evidence. No values and no answers. */
  readonly calls: { method: string; path: string; at: string; status: number }[] = [];

  api<T>(Ctor: ApiCtor<T>): T {
    const cfg = this.configuration();
    let api = this.apis.get(Ctor) as T | undefined;
    if (!api) {
      api = new Ctor(cfg);
      this.apis.set(Ctor, api);
    }
    return api;
  }

  /**
   * Runs one SDK call; turns HTTP errors into readable IscErrors. When SailPoint answers 429 it waits the whole
   * Retry-After if that is at most maxWaitSeconds (default 60), and otherwise stops with RateLimited saying when
   * the call may be made again, rather than trying early and being refused again. Without a Retry-After it tries
   * again after 1, 2, 4... seconds, `retries` times, then stops with RateLimited (time unknown). A read that fails
   * inside SailPoint (500, 502, 503, 504), after the quick tries of the SDK, is tried again up to three times in the
   * same way; a write never is.
   */
  async call<T>(what: string, fn: () => Promise<AxiosResponse<T>>, retries = 5, o: { maxWaitSeconds?: number } = {}): Promise<T> {
    return (await this.callResponse(what, fn, retries, o)).data;
  }

  /** As call(), but returns the whole response (for headers such as X-Total-Count). */
  async callResponse<T>(what: string, fn: () => Promise<AxiosResponse<T>>, retries = 5, o: { maxWaitSeconds?: number; read?: boolean; method?: string } = {}): Promise<AxiosResponse<T>> {
    const maxWait = o.maxWaitSeconds ?? 60;
    const base = Number(process.env.ISCDM_RETRY_BASE_SECONDS ?? '1');
    let renewed = false, notYet = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fn();
        if (/^(post|put|patch)$/i.test(o.method ?? String((r as { config?: { method?: string } })?.config?.method ?? ''))) this.noteMade(r.data);
        return r;
      } catch (e) {
        // A wait decided before the call was sent (the tenant's allowance is used up): nothing to retry here.
        if ((e as Error)?.name === 'RateLimitWait') throw e;
        // Nor when the team's shared folder was away: that is said in its own words, and is no answer of SailPoint.
        if (e instanceof FolderAway || e instanceof LockBusy || e instanceof LockLost || e instanceof NewerData) throw e;
        // An AxiosError (calls made directly), or the error built above (calls through the SDK).
        const err = e as AxiosError & { status?: number; data?: unknown; headers?: Record<string, unknown> };
        const status = err.response?.status ?? err.status;
        const headers = (err.response?.headers ?? err.headers ?? {}) as Record<string, unknown>;
        const data = err.response ? err.response.data : err.data;
        if (status === 429) {
          const after = retryAfterSeconds(headers['retry-after']), ep = (err as { classified?: { endpoint?: string } }).classified?.endpoint;
          if (after !== undefined) {
            if (after > maxWait || attempt >= retries) throw new RateLimited(what, new Date(Date.now() + after * 1000), ep);
            noteWait({ seconds: after, tenant: this.tenantName, what });
            await sleep(after);
            continue;
          }
          if (attempt >= retries) throw new RateLimited(what, undefined, ep);
          noteWait({ seconds: base * 2 ** attempt, tenant: this.tenantName, what });
          await sleep(base * 2 ** attempt);
          continue;
        }
        // The token in use was refused. A new one is fetched once; if the credentials themselves are no longer accepted, that says so.
        if (status === 401 && !renewed) {
          renewed = true;
          this.config = undefined;
          await this.token();
          continue;
        }
        // SailPoint sometimes fails a read under load and answers the same one a moment later. Only reads: a write may have been done.
        const read = o.read ?? String((err.config as { method?: string } | undefined)?.method).toLowerCase() === 'get';
        if (read && status !== undefined && [500, 502, 503, 504].includes(status) && attempt < Math.min(retries, 3)) {
          await sleep(base * 2 ** attempt * (0.75 + Math.random() / 2));
          continue;
        }
        // SailPoint refuses a change that names an object made a moment ago until it knows it everywhere. Nothing was written, so the same change is sent again, for about a minute.
        const writes = /^(post|put|patch)$/i.test(o.method ?? String((err.config as { method?: string } | undefined)?.method ?? (/^(Create|Update)\b/.test(what) ? 'post' : '')));
        if (writes && (status === 400 || status === 404) && notYet < 6 && this.namesJustMade(typeof data === 'string' ? data : JSON.stringify(data ?? ''))) {
          await sleep(base * Math.min(2 ** ++notYet, 16));
          continue;
        }
        // The sign-in itself failed: that is already said in words, and is not an answer to this call.
        if (e instanceof IscError) throw e;
        // A line that broke has a code and no answer; it is said like any other failed call.
        if (err.isAxiosError || status || /^(E[A-Z_]+|ERR_[A-Z_]+)$/.test(String(err.code ?? '')) || /socket hang up/.test(err.message ?? '')) {
          const body = typeof data === 'string' ? data : JSON.stringify(data ?? '');
          if (isEdgeRefusal(status, headers, body)) {
            const out = new IscError(`${what}: a firewall in front of SailPoint refused this request (HTTP 403 with a web page, not a SailPoint answer). `
              + 'This usually means the request contains SQL, a database address or other text the firewall blocks.', status);
            out.edgeRefusal = true;
            throw out;
          }
          const out = new IscError(`${what} -> HTTP ${status ?? err.code ?? 'ECONNRESET'}: ${body.slice(0, 500)}`, status);
          const c = (err as unknown as { classified?: { plain: string; next: string; category: string; rule?: { id: string } | null } }).classified;
          if (c?.rule) out.plain = { text: c.plain, next: c.next, category: c.category, ruleId: c.rule.id };
          throw out;
        }
        throw e;
      }
    }
  }
}

/** A 403 answered with a web page by the edge in front of SailPoint (not SailPoint's own JSON error). */
export function isEdgeRefusal(status: number | undefined, headers: Record<string, unknown>, body: string): boolean {
  if (status !== 403) return false;
  const type = String(headers['content-type'] ?? headers['Content-Type'] ?? '').toLowerCase();
  const text = body.replace(/^"|"$/g, '').trimStart().toLowerCase();
  return type.includes('text/html') || text.startsWith('<!doctype html') || text.startsWith('<html');
}
