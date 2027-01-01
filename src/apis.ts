/**
 * The SailPoint APIs the app depends on (rules/sailpoint-apis.json, made from its own code), and a look once a day whether each of them
 * still answers. Reads only: nothing is changed in a tenant. What stops answering, or gets an end date, is told before a deployment needs it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { IscClient } from './client';
import { changeObservations, observationsOf } from './gate';
import { bundledRules, loadRules } from './platform';
import { makeDir, writeAtomic } from './shared';

export interface ApiCall { method: string; path: string; about: string; older?: string[]; experimental?: boolean; deprecated?: boolean; unpublished?: boolean; /** The parts of the app that make the call. */ used?: string[] }
type State = 'answers' | 'older' | 'gone';
export interface ApiCheck { at: string; states: Record<string, State> }

let list: ApiCall[] | null = null;
export function apiCalls(): ApiCall[] {
  if (!list) { try { list = JSON.parse(readFileSync(join(dirname(bundledRules), 'sailpoint-apis.json'), 'utf8')).calls; } catch { list = []; } }
  return list!;
}

const fileOf = (dataDir: string): string => join(dataDir, 'cache', 'api-check.json');
export function lastApiChecks(dataDir: string): Record<string, ApiCheck> {
  try { return JSON.parse(readFileSync(fileOf(dataDir), 'utf8')); } catch { return {}; }
}

/** 404 and 410 say that there is no such call. Every other answer, a missing right included, says that there is one. */
const isGone = (e: unknown): boolean => [404, 410].includes((e as { status?: number })?.status ?? 0);

async function stateOf(client: IscClient, c: ApiCall): Promise<State | null> {
  for (const [n, path] of [c.path, ...(c.older ?? [])].entries()) {
    try {
      await client.request(`Check of ${path}`, 'GET', path, { params: { limit: 1 }, headers: c.experimental ? { 'X-SailPoint-Experimental': 'true' } : {}, retries: 1 } as any);
      return n ? 'older' : 'answers';
    } catch (e) {
      if (isGone(e)) continue;
      // No answer at all says nothing about the call.
      return (e as { status?: number })?.status ? (n ? 'older' : 'answers') : null;
    }
  }
  return 'gone';
}

export interface ApiNews { tenant: string; lines: string[] }

/** Asks every list the app reads for one entry, tenant by tenant, once a day. Returns what is different from the last time, per tenant. */
export async function checkApis(dataDir: string, clients: IscClient[], at = new Date(), everyHours = 23): Promise<ApiNews[]> {
  const news: ApiNews[] = [], all = lastApiChecks(dataDir);
  for (const client of clients) {
    const tenant = client.tenantName, was = all[tenant];
    if (was && at.getTime() - Date.parse(was.at) < everyHours * 3600_000) continue;
    const now: ApiCheck = { at: at.toISOString(), states: { ...(was?.states ?? {}) } }, lines: string[] = [];
    const noted = observationsOf(tenant), had = new Set([...Object.keys(noted.notices), ...Object.keys(noted.features)]);
    for (const c of apiCalls().filter((x) => x.method === 'GET' && !x.path.includes('{'))) {
      let s = await stateOf(client, c);
      // One odd answer is no news: asked again before anybody is told.
      if (s === 'gone' && was?.states[c.path] && was.states[c.path] !== 'gone') s = await stateOf(client, c);
      if (!s) continue;
      const before = was?.states[c.path];
      now.states[c.path] = s;
      if (before && before !== s && s === 'gone') lines.push(`${c.path} (${c.about || 'no description'}) no longer answers. What uses it does not work on ${tenant} until the app gets the new address of it.`);
      if (before === 'answers' && s === 'older') lines.push(`${c.path} (${c.about || 'no description'}) no longer answers. The app uses the older address, which SailPoint may switch off.`);
    }
    // A right the connection doesn't have, or a feature the tenant hasn't bought, is no trouble of a deployment: only this look asked for it.
    await changeObservations(tenant, (o) => {
      for (const [id, n] of Object.entries(o.notices)) if (!had.has(id) && !['deprecated', 'moved'].includes(n.kind)) delete o.notices[id];
      for (const id of Object.keys(o.features)) if (!had.has(id)) delete o.features[id];
    });
    // Marked as ending in an answer since the last look, by this check or by the work in between.
    if (was) for (const n of Object.values(observationsOf(tenant).notices)) if (['deprecated', 'removed', 'moved'].includes(n.kind) && n.firstSeen > was.at) lines.push(n.plain);
    all[tenant] = now;
    if (!existsSync(join(dataDir, 'cache'))) makeDir(join(dataDir, 'cache'));
    writeAtomic(fileOf(dataDir), JSON.stringify(all));
    if (lines.length) news.push({ tenant, lines: [...new Set(lines)] });
  }
  return news;
}

export interface ApiView { /** When SailPoint switches the older addresses off, as it has published it. */ olderEnd?: string; calls: (ApiCall & { ends?: string; troubles: { tenant: string; state: State }[] })[]; checked: { tenant: string; at: string }[] }
/** For Settings, SailPoint platform. */
export function apiView(dataDir: string): ApiView {
  const checks = Object.entries(lastApiChecks(dataDir));
  const d = (loadRules(dataDir) as { deprecations?: { api_paths?: { pattern: string; until?: string }[]; calls?: Record<string, string>; no_date?: string } }).deprecations ?? {};
  return {
    olderEnd: d.api_paths?.find((r) => r.until)?.until,
    calls: apiCalls().map((c) => ({ ...c, ...(c.deprecated ? { ends: d.calls?.[c.path] ?? d.no_date } : {}), troubles: checks.flatMap(([tenant, k]) => { const state = c.method === 'GET' ? k.states[c.path] : undefined; return state && state !== 'answers' ? [{ tenant, state }] : []; }) })),
    checked: checks.map(([tenant, k]) => ({ tenant, at: k.at })),
  };
}
