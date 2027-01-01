/**
 * Before a plan is made: can the sign-in see all of each tenant? A sign-in with a lower user level, or without
 * the scopes for a type, gets a partial list from SailPoint without any error, and a plan made from it could
 * add a duplicate or miss what it would overwrite.
 *
 * Two checks, on both tenants:
 *   1. The user level and scopes in the sign-in's token, against what the plan's object types need (rules file).
 *   2. For each type, the count in the export against a second source: a search count, or the list call's count
 *      header. Search can lag behind, so a disagreement is counted again a few times, and then the names in
 *      SailPoint's own list decide.
 * A check that can't be made (no claims in the token, no second count for the type) is noted, not blocked.
 */
import { AxiosResponse } from 'axios';
import { IscClient, IscError, sleep } from './client';
import { loadRules } from './platform';
import { APP_ONLY_NAME, LOCK_NAME } from './spconfig';

export interface TypeCount { type: string; exported: number; second: number | null; via: string; agrees: boolean | null }
export interface VisibilityCheck {
  tenant: string;
  side: 'source' | 'target';
  level: string[] | null;
  scopes: string[] | null;
  counts: TypeCount[];
  /** Block the plan. */
  problems: string[];
  /** Shown, not blocking: the scope names in the rules file are not yet verified on a real tenant. */
  warnings: string[];
  /** The approver acknowledges these by approving (for example, a user level that couldn't be read). */
  cautions: { id: string; text: string }[];
  /** Types of which the tenant lists objects that the export doesn't have. */
  missing?: string[];
  /** Checks that couldn't be made. */
  notes: string[];
}

interface VisibilityRules {
  full_levels: string[];
  all_scopes: string[];
  types: Record<string, { read?: string[]; write?: string[]; count?: { list?: string; search?: string } }>;
  recount_seconds: number[];
}

const rulesOf = (dataDir?: string | null): VisibilityRules =>
  ((loadRules(dataDir) as unknown as { visibility?: VisibilityRules }).visibility) ?? { full_levels: [], all_scopes: [], types: {}, recount_seconds: [] };

const listOf = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[ ,]+/).filter(Boolean) : null;

const header = (r: AxiosResponse, name: string): number | null => {
  const v = (r.headers as Record<string, unknown>)?.[name] ?? (r.headers as Record<string, unknown>)?.[name.toLowerCase()];
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n;
};

async function secondCount(client: IscClient, how: { list?: string; search?: string }): Promise<{ n: number | null; via: string }> {
  if (how.search) {
    const r = await client.request('Search count', 'POST', '/search/v1/count', { data: { indices: [how.search], query: { query: '*' } } });
    return { n: header(r, 'X-Total-Count'), via: `search count (${how.search})` };
  }
  if (how.list) {
    const r = await client.request('Count', 'GET', how.list, { params: { limit: 1, count: true } });
    return { n: header(r, 'X-Total-Count'), via: `count header of ${how.list}` };
  }
  return { n: null, via: '' };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const words = (type: string) => type.toLowerCase().replace(/_/g, ' ');

/**
 * Checks one tenant. `exported` holds the count of each type in a full export of that type (types not in it are
 * not counted). Recount waits come from the rules file; ISCDM_VISIBILITY_RECOUNT_SECONDS overrides them ("0" in tests).
 */
export async function checkVisibility(client: IscClient, side: 'source' | 'target', types: string[], exported: Record<string, number> | null,
  o: { dataDir?: string | null; names?: Record<string, string[]>; scopeTypes?: string[]; readOnly?: boolean } = {}): Promise<VisibilityCheck> {
  const rules = rulesOf(o.dataDir);
  const tenant = client.tenantName;
  const out: VisibilityCheck = { tenant, side, level: null, scopes: null, counts: [], problems: [], warnings: [], cautions: [], notes: [] };

  const claims = await client.tokenClaims();
  out.level = listOf(claims?.authorities);
  const unchecked = (why: string) => out.cautions.push({ id: `level-unchecked:${side}:${tenant}`,
    text: `${why} The app couldn't confirm that the sign-in for ${tenant} (${side === 'source' ? 'sandbox' : 'target'}) sees the whole tenant. `
      + `Make sure it belongs to a user with ${rules.full_levels.join(' or ') || 'full access'}.` });
  if (!claims) unchecked(`The sign-in for ${tenant} didn't give its user level or scopes, so they weren't checked.`);
  else if (!out.level) unchecked(`The sign-in for ${tenant} doesn't say its user level, so it wasn't checked.`);
  else if (rules.full_levels.length && !out.level.some((l) => rules.full_levels.includes(l))) {
    out.problems.push(`The sign-in for ${tenant} has the user level ${out.level.join(', ') || 'none'}, which sees only part of the tenant. `
      + `Plans need ${rules.full_levels.join(' or ')} on both tenants; otherwise a deployment could add duplicates or miss what it overwrites.`);
  }
  // The scope names: SailPoint's tokens carry them encoded, so they are read from the PAT or API client itself.
  const named = await scopesOf(client);
  out.scopes = named.scopes;
  if (named.source === 'unknown') {
    out.notes.push(`The scopes of the credential used for ${tenant} couldn't be read (${named.why}), so they weren't checked.`);
  } else if (!out.scopes && named.source === 'API client') {
    out.notes.push(`The API client used for ${tenant} lists no scopes, so they weren't checked.`);
  } else if (!out.scopes || out.scopes.some((x) => rules.all_scopes.includes(x))) {
    // sp:scopes:all, or no scopes set: everything its owner may do, which the user level above covers.
  } else {
    const need = side === 'target' && !o.readOnly ? 'write' : 'read';
    for (const t of o.scopeTypes ?? types) {
      const r = rules.types[t];
      // Writing implies reading: a write scope counts on the sandbox too.
      const accepted = need === 'write' ? r?.write ?? [] : [...(r?.read ?? []), ...(r?.write ?? [])];
      if (accepted.length && !accepted.some((x) => out.scopes!.includes(x))) {
        out.warnings.push(`The ${named.source} used for ${tenant} has no right of its own to ${need === 'write' ? 'change' : 'read'} ${words(t)} objects: `
          + `it has none of the scopes ${accepted.join(', ')}. Its scopes are ${out.scopes.join(', ')}.`);
      }
    }
  }

  if (!exported) return out;
  const waits = (process.env.ISCDM_VISIBILITY_RECOUNT_SECONDS ?? '').trim()
    ? process.env.ISCDM_VISIBILITY_RECOUNT_SECONDS!.split(',').map(Number)
    : rules.recount_seconds;
  for (const type of types) {
    const how = rules.types[type]?.count;
    if (!how || exported[type] === undefined) continue;
    let second: { n: number | null; via: string };
    try {
      second = await secondCount(client, how);
      // Search can lag behind; a list call's count can't, so only search counts are taken again.
      for (let i = 0; how.search && second.n !== null && second.n !== exported[type] && i < waits.length; i++) {
        await sleep(waits[i]);
        second = await secondCount(client, how);
      }
    } catch (e) {
      out.notes.push(`${words(type)} on ${tenant}: the second count couldn't be made (${(e as Error).message.slice(0, 160)}).`);
      continue;
    }
    if (second.n === null) {
      out.notes.push(`${words(type)} on ${tenant}: SailPoint gave no count to compare with.`);
      out.counts.push({ type, exported: exported[type], second: null, via: second.via, agrees: null });
      continue;
    }
    let agrees = second.n === exported[type];
    if (!agrees && second.n < exported[type]) {
      // The export sees more than the list: nothing the list shows is hidden from the plan.
      out.notes.push(`${words(type)} on ${tenant}: the export has ${exported[type] - second.n} more than ${second.via}; that can't hide anything from the plan.`);
      agrees = true;
    } else if (!agrees && how.list && o.names?.[type]) {
      // More listed than exported: compare names, setting aside SailPoint's built-in objects, which are never exported.
      const missing = await missingFromExport(client, how.list, o.names[type], how.search ? 50 : 250);
      if (missing && !missing.names.length && how.search) {
        // Search still finds what was deleted a while ago: SailPoint's own list has nothing the export doesn't.
        out.notes.push(`${words(type)} on ${tenant}: search still counts ${second.n - exported[type]} that ${second.n - exported[type] === 1 ? "isn't" : "aren't"} there any more. SailPoint's list and the export agree.`);
        agrees = true;
      } else if (missing && !missing.names.length) {
        out.notes.push(`${words(type)} on ${tenant}: ${missing.builtIn} built-in object${missing.builtIn === 1 ? '' : 's'} listed by SailPoint ${missing.builtIn === 1 ? 'is' : 'are'} never exported; all the others are in the export.`);
        agrees = true;
      } else if (missing) {
        out.counts.push({ type, exported: exported[type], second: second.n, via: second.via, agrees: false });
        (out.missing ??= []).push(type);
        out.problems.push(`${tenant} lists ${plural(missing.names.length, `${words(type)} object`)} that the export doesn't have: `
          + `${missing.names.slice(0, 5).join(', ')}${missing.names.length > 5 ? ', ...' : ''}. The plan would be made from an incomplete picture. `
          + "Check the sign-in's user level, or plan again in a few minutes.");
        continue;
      }
    }
    out.counts.push({ type, exported: exported[type], second: second.n, via: second.via, agrees });
    if (!agrees) {
      out.problems.push(`${tenant} shows ${plural(exported[type], `${words(type)} object`)} in the export but ${second.n} by ${second.via}. `
        + 'The plan would be made from an incomplete picture. Check the sign-in\'s user level and scopes, or wait for search to catch up and plan again.');
    }
  }
  return out;
}

/**
 * The scope names of the credential the app uses on this tenant: a PAT of the signed-in owner, or an API client.
 * A PAT with no scopes set has sp:scopes:all.
 */
async function scopesOf(client: IscClient): Promise<{ source: 'personal access token' | 'API client' | 'unknown'; scopes: string[] | null; why?: string }> {
  const id = client.tenant.clientId;
  try {
    const pats = (await client.request<{ id: string; scope?: string[] | null }[]>('Read PAT scopes', 'GET', '/personal-access-tokens/v1',
      { params: { 'owner-id': 'me' } })).data ?? [];
    const mine = pats.find((p) => p.id === id);
    if (mine) return { source: 'personal access token', scopes: mine.scope?.length ? mine.scope : ['sp:scopes:all'] };
  } catch { /* not a PAT owner's token, or not allowed: try as an API client */ }
  try {
    const c = (await client.request<{ scope?: string[] | null }>('Read API client scopes', 'GET', `/oauth-clients/v1/${encodeURIComponent(id)}`)).data;
    return { source: 'API client', scopes: c?.scope?.length ? c.scope : null };
  } catch (e) {
    return { source: 'unknown', scopes: null, why: (e as Error).message.slice(0, 120) };
  }
}

/** Names listed by SailPoint (built-in objects set aside) that the export doesn't have; null if the list couldn't be read. */
async function missingFromExport(client: IscClient, path: string, exportedNames: string[], limit: number): Promise<{ names: string[]; builtIn: number } | null> {
  try {
    const all = await listAll<{ name?: string; internal?: boolean }>(`List ${path}`, (limit, offset) =>
      client.request<{ name?: string; internal?: boolean }[]>(`List ${path}`, 'GET', path, { params: { limit, offset, count: true } }), limit);
    const have = new Set(exportedNames.map((n) => n.toLowerCase()));
    // The app's own two are left out of every export, and so they are no gap in it.
    const never = (x: { name?: string; internal?: boolean }) => x.internal === true || x.name === LOCK_NAME || x.name === APP_ONLY_NAME;
    const builtIn = all.filter(never).length;
    const names = all.filter((x) => !never(x) && x.name && !have.has(String(x.name).toLowerCase())).map((x) => String(x.name));
    return { names, builtIn };
  } catch {
    return null;
  }
}

/** Names per type in an export. */
export function namesByType(doc: { objects: { self?: { type?: string; name?: string } }[] }, types?: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const it of doc.objects) {
    const t = it.self?.type;
    if (t && (!types || types.includes(t)) && it.self?.name) (out[t] ??= []).push(String(it.self.name));
  }
  return out;
}

/** Counts per type in an export. */
export function countByType(doc: { objects: { self?: { type?: string } }[] }, types?: string[]): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries((types ?? []).map((t) => [t, 0]));
  for (const it of doc.objects) {
    const t = it.self?.type;
    if (t && (!types || types.includes(t))) out[t] = (out[t] ?? 0) + 1;
  }
  return out;
}

/**
 * Every page of a list. Stops on an empty page (not on a short one: some calls give fewer than asked for
 * without being at the end), and, when SailPoint gives a total, checks that all of it arrived.
 */
export async function listAll<T>(what: string, page: (limit: number, offset: number) => Promise<AxiosResponse<T[]>>, limit = 250, max = 100_000): Promise<T[]> {
  const out: T[] = [];
  let total: number | null = null;
  for (let offset = 0; out.length < max;) {
    const r = await page(limit, offset);
    const items = (r.data ?? []) as T[];
    total ??= header(r, 'X-Total-Count');
    if (!items.length) break;
    out.push(...items);
    offset += items.length;
    if (total !== null && out.length >= total) break;
  }
  if (total !== null && out.length < total) {
    throw new IscError(`${what}: SailPoint said ${total} but gave ${out.length}. The list is incomplete, so nothing was decided from it.`);
  }
  return out;
}
