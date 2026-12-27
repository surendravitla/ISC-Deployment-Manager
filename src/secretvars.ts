/**
 * Names of the variables secrets are read from, and where they come from. Only names that start with ISCDM_SECRET_ are
 * ever read. A tenant's own variable, ISCDM_SECRET_<TENANT>_<NAME>, comes before the one for every tenant.
 */
import { existsSync, readFileSync } from 'node:fs';

export const SECRET_PREFIX = 'ISCDM_SECRET_';

export const tenantSlug = (t: string): string => t.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** The part of a variable's name for a field of an object: Acme HR, connectorAttributes.password is ACME_HR_PASSWORD. */
export function secretPart(name: string, field: string): string {
  const parts = [name, ...field.split(/[.[\]']+/).filter((k) => k && k !== 'connectorAttributes')].map(tenantSlug);
  const n = parts.filter(Boolean).join('_').slice(0, 100).replace(/_+$/, '');
  return /^[A-Z]/.test(n) ? n : `S_${n}`.slice(0, 100);
}

export const secretVarName = (name: string, field: string, tenant?: string): string => `${SECRET_PREFIX}${tenant ? `${tenantSlug(tenant)}_` : ''}${secretPart(name, field)}`;

/** The names looked at for a variable in a tenant, in order: its stage's, its tenant's, then the one for every tenant. */
export function namesFor(env: string, tenants: string[]): string[] {
  if (!env.startsWith(SECRET_PREFIX)) return [env];
  const rest = env.slice(SECRET_PREFIX.length);
  return [...new Set([...tenants.map(tenantSlug).filter((t) => t && !rest.startsWith(`${t}_`)).map((t) => `${SECRET_PREFIX}${t}_${rest}`), env])];
}

/** The environment as one tenant's deployment sees it: a variable stands for the tenant's own where there is one. */
export function envFor(tenants: string[], env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return new Proxy({} as NodeJS.ProcessEnv, { get: (_t, name) => (typeof name === 'string' ? namesFor(name, tenants).map((n) => env[n]).find((v) => !!v) : undefined) });
}

/**
 * Many secrets in one: ISCDM_SECRETS_JSON (GitHub: toJSON(secrets)) or the file ISCDM_SECRETS_FILE names, each a JSON
 * object. Only names starting with ISCDM_SECRET_ are taken. An entry named ISCDM_SECRETS_... may hold such an object
 * itself, so that one secret of the pipeline tool can carry those of a hundred applications. A variable that is set stays.
 */
export function loadSecretBundles(env: NodeJS.ProcessEnv = process.env): number {
  let n = 0;
  const take = (text: string, where: string, deeper: boolean): void => {
    let o: any;
    try { o = JSON.parse(text); } catch { throw new Error(`${where} isn't valid JSON.`); }
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`${where} has to be a JSON object of names and values.`);
    for (const [k, v] of Object.entries(o)) {
      if (typeof v !== 'string' || !v) continue;
      if (/^ISCDM_SECRET_[A-Z0-9_]+$/.test(k)) { if (!env[k]) { env[k] = v; n += 1; } } else if (deeper && /^ISCDM_SECRETS_/.test(k) && !['ISCDM_SECRETS_KEY', 'ISCDM_SECRETS_FILE', 'ISCDM_SECRETS_JSON'].includes(k)) take(v, k, false);
    }
  };
  const json = env.ISCDM_SECRETS_JSON;
  delete env.ISCDM_SECRETS_JSON;
  if (json) take(json, 'ISCDM_SECRETS_JSON', true);
  const file = env.ISCDM_SECRETS_FILE;
  if (file) {
    if (!existsSync(file)) throw new Error('The file ISCDM_SECRETS_FILE names is not there.');
    take(readFileSync(file, 'utf8').replace(/^\ufeff/, ''), 'The file ISCDM_SECRETS_FILE names', true);
  }
  return n;
}
