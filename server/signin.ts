/**
 * Signing in with SailPoint: the OAuth authorization code flow with the tenant. The app never sees a password.
 */
import axios from 'axios';
import type { SignInClient } from './config';
import type { Session, Tokens } from './sessions';

/** Who the person is, read from the access token this server received from the tenant (never from the browser). */
export interface Claims {
  name: string;
  identityId: string | null;
  /** SailPoint rights. Left out when the token doesn't carry them; the engine then asks SailPoint. */
  authorities?: string[];
}

export function claimsOf(accessToken: string): Claims {
  let p: Record<string, unknown> = {};
  try {
    p = JSON.parse(Buffer.from(String(accessToken).split('.')[1] ?? '', 'base64url').toString('utf8')) ?? {};
  } catch { /* not a token that can be read: no name, so the sign-in is refused */ }
  const list = Array.isArray(p.authorities) ? p.authorities : Array.isArray(p.capabilities) ? p.capabilities : undefined;
  const identityId = typeof p.identity_id === 'string' && p.identity_id ? p.identity_id : null;
  return {
    name: typeof p.user_name === 'string' && p.user_name.trim() ? p.user_name : '',
    identityId,
    authorities: list?.filter((x): x is string => typeof x === 'string'),
  };
}

/** The tenant refused (a wrong or used code, a withdrawn sign-in), as opposed to not answering. */
export class Refused extends Error {
  constructor(message: string, readonly reason = '') { super(message); }
}

export class TenantSignIn {
  private authorizeEndpoint: string | null = null;

  constructor(private readonly client: SignInClient, private readonly log: (line: string) => void, private readonly clock: () => number = Date.now) {}

  /**
   * The tenant's sign-in address. Sign-in pages live on their own host, not on the tenant's address, so the
   * tenant is asked for it.
   */
  private async endpoint(): Promise<string> {
    if (this.client.authorizeUrl) return this.client.authorizeUrl;
    if (this.authorizeEndpoint) return this.authorizeEndpoint;
    try {
      const r = await axios.get(`${this.client.apiUrl}/oauth/info`, { timeout: 15_000, maxRedirects: 0 });
      const found = String(r.data?.authorizeEndpoint ?? '');
      if (found.startsWith('https://') || (this.client.apiUrl.startsWith('http://') && found.startsWith('http://'))) {
        this.authorizeEndpoint = found;
        return found;
      }
      this.log(`${this.client.apiUrl}/oauth/info gave no sign-in address; using the usual one.`);
    } catch (e) {
      this.log(`Could not read ${this.client.apiUrl}/oauth/info (${(e as Error).message}); using the usual sign-in address.`);
    }
    const tenant = new URL(this.client.tenantUrl).hostname.split('.')[0];
    return `https://${tenant}.login.sailpoint.com/oauth/authorize`;
  }

  private asked: { at: number; answer: boolean } | null = null;
  /** Whether the tenant answers (asked at most once a minute, whoever opens the sign-in page). */
  private lastCheck: { at: number; answer: 'ok' | 'client' | 'redirect' | 'no-answer' } | null = null;
  /** The sign-in client as the tenant sees it, asked at most every five minutes, or every minute while it is refused. */
  async clientState(): Promise<'ok' | 'client' | 'redirect' | 'no-answer'> {
    if (this.lastCheck && this.clock() - this.lastCheck.at < (this.lastCheck.answer === 'ok' ? 300_000 : 60_000)) return this.lastCheck.answer;
    const said = await this.check();
    this.lastCheck = { at: this.clock(), answer: said === 'ok' && !(await this.redirectKnown()) ? 'redirect' : said };
    if (this.lastCheck.answer === 'redirect') this.log(`The tenant doesn't know the address people are sent back to: ${this.client.redirectUri}`);
    if (this.lastCheck.answer === 'client') this.log('The tenant does not accept the sign-in client any more: its ID or secret is no longer valid.');
    return this.lastCheck.answer;
  }

  /** The tenant answers a sign-in with HTTP 400 when the address to come back to isn't among the client's. Anything else says nothing. */
  async redirectKnown(): Promise<boolean> {
    try {
      const r = await axios.get(await this.address('connection-check', false), { timeout: 15_000, maxRedirects: 0, validateStatus: () => true });
      return r.status !== 400;
    } catch { return true; }
  }

  async reachable(): Promise<boolean> {
    if (this.asked && this.clock() - this.asked.at < 60_000) return this.asked.answer;
    let answer = false;
    try {
      const r = await axios.get(`${this.client.apiUrl}/oauth/info`, { timeout: 8_000, maxRedirects: 0, validateStatus: () => true });
      answer = r.status < 500;
    } catch { /* no answer */ }
    this.asked = { at: this.clock(), answer };
    return answer;
  }

  /**
   * Where to send the browser. With `password`, the tenant's own sign-in page with its prompt: it shows the user
   * name and password boxes where the tenant would otherwise send everyone to single sign-on, and then carries on
   * to the same authorize address.
   */
  async address(state: string, password: boolean): Promise<string> {
    const base = await this.endpoint();
    const q = Object.entries({
      client_id: this.client.clientId, response_type: 'code', redirect_uri: this.client.redirectUri, scope: this.client.scopes, state,
    }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const authorize = `${base}${base.includes('?') ? '&' : '?'}${q}`;
    return password ? `${this.client.tenantUrl}/login/login?prompt=true&goto=${encodeURIComponent(authorize)}` : authorize;
  }

  private async tokens(form: Record<string, string>, old?: Tokens): Promise<Tokens> {
    let status = 0;
    let data: Record<string, unknown> = {};
    try {
      const r = await axios.post(`${this.client.apiUrl}/oauth/token`,
        new URLSearchParams({ ...form, client_id: this.client.clientId, client_secret: this.client.clientSecret }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, timeout: 30_000, maxRedirects: 0, validateStatus: () => true });
      status = r.status;
      data = (r.data && typeof r.data === 'object' ? r.data : {}) as Record<string, unknown>;
    } catch (e) {
      // Only the reason: the request itself holds the client's secret.
      throw new Error(`the tenant did not answer (${(e as { code?: string }).code ?? 'no connection'})`);
    }
    const access = typeof data.access_token === 'string' ? data.access_token : '';
    if (status === 200 && access) {
      const seconds = Number(data.expires_in);
      return {
        access, refresh: typeof data.refresh_token === 'string' ? data.refresh_token : old?.refresh,
        expiresAt: this.clock() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 600) * 1000,
      };
    }
    const why = typeof data.error === 'string' ? data.error.slice(0, 80) : 'no reason given';
    if (status >= 400 && status < 500 && status !== 429) throw new Refused(`the tenant refused (HTTP ${status}, ${why})`, why);
    throw new Error(`the tenant answered HTTP ${status}`);
  }

  /** Asks the tenant about a code that can't exist: it names the client first, so a wrong ID or secret is told apart from everything else. */
  async check(): Promise<'ok' | 'client' | 'no-answer'> {
    try {
      const r = await axios.post(`${this.client.apiUrl}/oauth/token`,
        new URLSearchParams({ grant_type: 'authorization_code', code: 'connection-check', redirect_uri: this.client.redirectUri, client_id: this.client.clientId, client_secret: this.client.clientSecret }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, timeout: 15_000, maxRedirects: 0, validateStatus: () => true });
      if (r.status === 401 || r.data?.error === 'invalid_client' || r.data?.error === 'unauthorized_client') return 'client';
      return r.status >= 400 && r.status < 500 && r.data && typeof r.data === 'object' ? 'ok' : 'no-answer';
    } catch { return 'no-answer'; }
  }

  exchange(code: string): Promise<Tokens> {
    return this.tokens({ grant_type: 'authorization_code', code, redirect_uri: this.client.redirectUri });
  }

  /**
   * Keeps a session's access token current, so a change to the person's rights or a closed account is noticed.
   * False when the session is over: the tenant refused to renew it, or it can't be renewed. When the tenant just
   * doesn't answer, the session goes on for up to 15 minutes past the token's end.
   */
  async keep(s: Session): Promise<boolean> {
    const left = s.tokens.expiresAt - this.clock();
    if (left > 60_000) return true;
    if (!s.tokens.refresh) return left > 0;
    s.refreshing ??= (async () => {
      try {
        const next = await this.tokens({ grant_type: 'refresh_token', refresh_token: s.tokens.refresh! }, s.tokens);
        // The renewed sign-in must still be the same person.
        if (claimsOf(next.access).name !== s.name) return false;
        s.tokens = next;
        return true;
      } catch (e) {
        this.log(`A sign-in could not be renewed: ${(e as Error).message}.`);
        if (e instanceof Refused) return s.tokens.expiresAt > this.clock();
        return this.clock() - s.tokens.expiresAt < 15 * 60_000;
      }
    })().finally(() => { s.refreshing = undefined; });
    return s.refreshing;
  }
}
