/**
 * What the server is started with. Only what is needed before anyone can sign in comes from the environment;
 * everything else is set on the app's Settings page.
 */
import { dirname, join } from 'node:path';

export interface SignInClient {
  /** The tenant people sign in to, for example https://acme.identitynow.com */
  tenantUrl: string;
  /** The tenant's API address, for example https://acme.api.identitynow.com */
  apiUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
  /** Set only when the tenant's own answer about its sign-in address must not be used. */
  authorizeUrl?: string;
}

export interface ServerConfig {
  host?: string;
  port: number;
  /** The address people open the app at, without a trailing slash. */
  websiteUrl: string;
  /** Null when no sign-in client is set: the app then only shows how to set one up. */
  signIn: SignInClient | null;
  /** Only this computer reaches the app and its environment names no sign-in client: it is then entered on the first page. */
  setUpHere?: boolean;
  /** Where the start script reads which folder to use: a team's shared one, or none for the person's own. */
  folderFile?: string;
  runsDir: string;
  dataDir: string;
  policyPath: string;
  publicDir: string;
}

export const loopback = (host: string): boolean => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';

/** https://acme.identitynow.com -> https://acme.api.identitynow.com */
export function apiUrlOf(tenantUrl: string): string {
  const u = new URL(tenantUrl);
  if (loopback(u.hostname)) return u.origin;
  const parts = u.hostname.split('.');
  parts.splice(1, 0, 'api');
  return `https://${parts.join('.')}`;
}

export function address(name: string, value: string): string {
  let u: URL;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new Error(`${name} is not a web address: it should look like https://acme.identitynow.com`);
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback(u.hostname))) throw new Error(`${name} must start with https://`);
  return u.origin;
}

/** The sign-in client as entered on the first page: "acme", "acme.identitynow.com" and the full address all mean the same tenant. */
export function signInClientOf(websiteUrl: string, v: { tenantUrl: string; clientId: string; clientSecret: string }): SignInClient {
  const said = v.tenantUrl.trim().replace(/^https?:\/\/([a-z0-9-]+)\.api\./i, 'https://$1.');
  const tenantUrl = address('The tenant address', /^[a-z0-9-]+$/i.test(said) ? `https://${said}.identitynow.com` : said);
  return { tenantUrl, apiUrl: apiUrlOf(tenantUrl), clientId: v.clientId.trim(), clientSecret: v.clientSecret.trim(), redirectUri: `${websiteUrl}/api/oauth/callback`, scopes: 'sp:scopes:all' };
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a number between 1 and 65535.');
  let websiteUrl = (env.WEBSITE_URL || '').trim().replace(/\/+$/, '');
  if (!websiteUrl && env.REDIRECT_URI) {
    try { websiteUrl = new URL(env.REDIRECT_URI).origin; } catch { throw new Error('REDIRECT_URI is not a web address.'); }
  }
  if (!websiteUrl) websiteUrl = `http://localhost:${port}`;
  if (!/^https?:\/\/[^\s/?#]+/.test(websiteUrl)) throw new Error('WEBSITE_URL must be a web address, for example https://deployments.acme.com');

  const runsDir = env.ISCDM_RUNS || '/data/runs';
  const names = ['TENANT_URL', 'CLIENT_ID', 'CLIENT_SECRET'] as const;
  const missing = names.filter((n) => !env[n]?.trim());
  if (missing.length && missing.length < names.length) {
    throw new Error(`The sign-in client is only partly set: ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no value.`);
  }
  let signIn: SignInClient | null = null;
  if (!missing.length) {
    const tenantUrl = address('TENANT_URL', env.TENANT_URL!.trim());
    signIn = {
      tenantUrl, apiUrl: apiUrlOf(tenantUrl), clientId: env.CLIENT_ID!.trim(), clientSecret: env.CLIENT_SECRET!.trim(),
      redirectUri: env.REDIRECT_URI?.trim() || `${websiteUrl}/api/oauth/callback`,
      scopes: env.OAUTH_SCOPES?.trim() || 'sp:scopes:all',
      authorizeUrl: env.AUTHORIZE_URL?.trim() || undefined,
    };
  }
  return {
    ...(!signIn && loopback(env.HOST?.trim() ?? '') ? { setUpHere: true, ...(env.ISCDM_FOLDER_FILE ? { folderFile: env.ISCDM_FOLDER_FILE } : {}) } : {}),
    host: env.HOST?.trim() || undefined, port, websiteUrl, signIn, runsDir,
    dataDir: env.ISCDM_DATA || dirname(runsDir),
    policyPath: env.ISCDM_POLICY || '/data/policy.json',
    publicDir: env.ISCDM_PUBLIC || join(__dirname, '..', '..', 'public'),
  };
}
