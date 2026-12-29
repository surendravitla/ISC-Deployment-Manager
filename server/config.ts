/**
 * What the server is started with. Only what is needed before anyone can sign in comes from the environment;
 * everything else is set on the app's Settings page.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createSecureContext, type SecureContextOptions } from 'node:tls';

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
  /** The certificate, when this server answers HTTPS itself and no other web server stands in front of it. */
  certificate?: CertificateFiles;
  /** With a certificate: the plain port that only sends people on to the HTTPS address. */
  redirectPort?: number;
}

export interface CertificateFiles { pfx?: string; passphrase?: string; cert?: string; key?: string }

/** Reads the certificate and makes sure it can be used, in words an administrator understands. */
export function certificateOf(c: CertificateFiles): SecureContextOptions {
  const read = (p: string): Buffer => {
    try { return readFileSync(p); } catch (e) { throw new Error(`The certificate file ${p} can't be read (${(e as NodeJS.ErrnoException).code}).`); }
  };
  const out: SecureContextOptions = { minVersion: 'TLSv1.2', ...(c.pfx ? { pfx: read(c.pfx), passphrase: c.passphrase } : { cert: read(c.cert!), key: read(c.key!), passphrase: c.passphrase }) };
  try { createSecureContext(out); } catch (e) {
    const m = (e as Error).message;
    throw new Error(/mac verify|invalid password|bad decrypt/i.test(m) ? `The password of the certificate file ${c.pfx ?? c.key} is wrong.`
      : /unsupported/i.test(m) ? `The certificate file ${c.pfx ?? c.key} is protected in an old way that can't be read. Export it again with AES256.` : `The certificate file ${c.pfx ?? c.cert} can't be used: ${m}`);
  }
  return out;
}

export const loopback = (host: string): boolean => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';

/** The tenant is given by a web address of the customer's own, which has no API address that can be worked out. */
export class OwnAddress extends Error {
  constructor(host: string) { super(`${host} is a web address of your own for the tenant, and its API has another one. Set API_URL to the API address, for example https://acme.api.identitynow.com`); }
}

/** https://acme.identitynow.com -> https://acme.api.identitynow.com */
export function apiUrlOf(tenantUrl: string): string {
  const u = new URL(tenantUrl);
  if (loopback(u.hostname)) return u.origin;
  // A web address of your own for the tenant says nothing about where its API is.
  if (!/^[^.]+\.(identitynow(-[a-z]+)?\.com|saas\.sailpoint\.com)$/i.test(u.hostname)) throw new OwnAddress(u.hostname);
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
      tenantUrl, apiUrl: env.API_URL?.trim() ? address('API_URL', env.API_URL.trim()) : apiUrlOf(tenantUrl), clientId: env.CLIENT_ID!.trim(), clientSecret: env.CLIENT_SECRET!.trim(),
      redirectUri: env.REDIRECT_URI?.trim() || `${websiteUrl}/api/oauth/callback`,
      scopes: env.OAUTH_SCOPES?.trim() || 'sp:scopes:all',
      authorizeUrl: env.AUTHORIZE_URL?.trim() || undefined,
    };
  }
  const text = (n: string): string | undefined => env[n]?.trim() || undefined;
  const files: CertificateFiles = { pfx: text('HTTPS_PFX'), passphrase: env.HTTPS_PASSWORD || undefined, cert: text('HTTPS_CERT'), key: text('HTTPS_KEY') };
  if (!files.pfx && !!files.cert !== !!files.key) throw new Error('HTTPS needs both HTTPS_CERT and HTTPS_KEY, or HTTPS_PFX.');
  const certificate = files.pfx || files.cert ? files : undefined;
  if (certificate && !websiteUrl.startsWith('https://')) throw new Error('With a certificate, WEBSITE_URL must start with https://');
  const redirectPort = Number(env.HTTPS_REDIRECT_PORT || 0);
  return {
    ...(certificate ? { certificate, ...(redirectPort > 0 ? { redirectPort } : {}) } : {}),
    ...(!signIn && loopback(env.HOST?.trim() ?? '') ? { setUpHere: true, ...(env.ISCDM_FOLDER_FILE ? { folderFile: env.ISCDM_FOLDER_FILE } : {}) } : {}),
    host: env.HOST?.trim() || undefined, port, websiteUrl, signIn, runsDir,
    dataDir: env.ISCDM_DATA || dirname(runsDir),
    policyPath: env.ISCDM_POLICY || '/data/policy.json',
    publicDir: env.ISCDM_PUBLIC || join(__dirname, '..', '..', 'public'),
  };
}
