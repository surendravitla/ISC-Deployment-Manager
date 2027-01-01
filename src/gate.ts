/**
 * Every call to a tenant passes through here, whichever part of the app makes it.
 *
 * Before a call:   reads are paced under SailPoint's per-client allowance; writes are counted against the
 *                  tenant's allowance for that call (published, or learned from refusals); writes never follow a
 *                  redirect.
 * After a call:    SailPoint's answer is read with the rules file. A refusal for rate becomes a wait; a switched-off
 *                  feature, a missing permission, a blocked address, a removed or moved call is remembered for the
 *                  tenant and shown under Settings › Platform. The computer's clock is compared with SailPoint's.
 *
 * Slowing down: when SailPoint refuses a call the app's own count had room for, the app keeps to a smaller
 * allowance on that tenant for a day. Refusals like that on 3 different calendar days make the smaller allowance
 * last, until an admin restores it. The app never slows itself below the floor: half the published allowance and
 * never below one deploy plus its rollback, or 1 per window for a learned one. A real refusal from SailPoint
 * always wins over the floor.
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as https from 'node:https';
import * as tls from 'node:tls';
import { join } from 'node:path';
import { IscClient, retryAfterSeconds, sleep, useGate } from './client';
import {
  Classified, Evidence, LimitObservation, Observations, blankObservations, classify, endpointKey, isReserve, loadRules,
  noteFeatureOff, noteNotice, readObservations, updateObservations,
} from './platform';
import * as rl from './ratelimit';

/** Same folder as the shared rate-limit record, so the two never disagree. */
const dataDirNow = (): string | null => rl.sharedDir();
const memory = new Map<string, Observations>();
const cache = new Map<string, { mtimeMs: number; o: Observations }>();

/** The kinds the deploy code counts itself (it needs room for a rollback too), by the call they stand for. */
const KIND_OF: Record<string, rl.LimitKind> = {
  'POST /configuration-hub/v1/deploys': 'confighub_deploys',
  'POST /configuration-hub/v1/backups/uploads': 'confighub_uploads',
  'DELETE /connector-rules/v1/{id}': 'connector_rule_deletes',
};
const ENDPOINT_OF: Record<string, string> = Object.fromEntries(Object.entries(KIND_OF).map(([e, k]) => [k, e]));
/** SailPoint counts a call the same under its older addresses (/beta, /v3, /v2025), so the app does too. */
export function sameCall(ep: string): string {
  const m = ep.match(/^(\w+) \/(?:beta|v3|v20\d\d)\/([a-z-]+)(\/.*)?$/);
  const now = m ? `${m[1]} /${m[2]}/v1${m[3] ?? ''}` : ep;
  return KIND_OF[now] || loadRules(dataDirNow()).limits.published[now] ? now : ep;
}
const endpointOfKey = (key: rl.Key): string => (key.startsWith('call:') ? key.slice(5) : ENDPOINT_OF[key]);

const DAY = 24 * 3600_000;
const SURPRISE_DAYS_FOR_LASTING = 3;
const SURPRISE_MEMORY_DAYS = 30;
const CLOCK_SKEW_MS = 2 * 60_000;

// --------------------------------------------------------------------------------------------- the store

/** The tenant's observations (from the data folder when there is one, so everyone sharing it learns together). */
export function observationsOf(tenant: string): Observations {
  const dataDir = dataDirNow();
  if (!dataDir) return memory.get(tenant) ?? blankObservations(tenant);
  const path = join(dataDir, 'observations', `${tenant.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  let mtimeMs = -1;
  try { mtimeMs = statSync(path).mtimeMs; } catch { /* none yet */ }
  const hit = cache.get(`${dataDir}|${tenant}`);
  if (hit && hit.mtimeMs === mtimeMs) return hit.o;
  const o = readObservations(dataDir, tenant);
  cache.set(`${dataDir}|${tenant}`, { mtimeMs, o });
  return o;
}

export async function changeObservations<T>(tenant: string, fn: (o: Observations) => T): Promise<T> {
  const dataDir = dataDirNow();
  if (!dataDir) {
    const o = memory.get(tenant) ?? blankObservations(tenant);
    const out = fn(o);
    memory.set(tenant, o);
    return out;
  }
  const out = await updateObservations(dataDir, tenant, fn);
  cache.delete(`${dataDir}|${tenant}`);
  return out;
}

// ------------------------------------------------------------------------------------------- allowances

const localDay = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** The lowest allowance the app slows itself to. */
export function floorOf(key: rl.Key, l: { per: number }, published: boolean): number {
  if (!published) return 1;
  const half = Math.floor(l.per / 2);
  return Math.max(half, key === 'confighub_deploys' ? Math.min(2, l.per) : 1);
}

const publishedOf = (key: rl.Key, fromSettings: rl.Limit | null): rl.Limit | null =>
  fromSettings ?? loadRules(dataDirNow()).limits.published[endpointOfKey(key)] ?? null;

/** The allowance kept to on this tenant: the published (or learned) one, slowed after surprise refusals. */
export function allowanceOf(tenant: string, key: rl.Key, fromSettings: rl.Limit | null, at = Date.now()): rl.Limit | null {
  const published = publishedOf(key, fromSettings);
  const seen = observationsOf(tenant).limits[endpointOfKey(key)];
  if (!seen) return published;
  const base = published ?? { per: seen.per, minutes: seen.minutes };
  const floor = floorOf(key, base, !!published);
  if (seen.lasting) return { per: Math.max(floor, Math.min(base.per, seen.lasting.per)), minutes: base.minutes };
  if (seen.lastSurprise && at - Date.parse(seen.lastSurprise) < DAY) {
    const recent = seen.surpriseDays.filter((d) => at - Date.parse(`${d}T12:00:00`) < SURPRISE_MEMORY_DAYS * DAY).length;
    return { per: Math.max(floor, base.per - Math.max(1, recent)), minutes: base.minutes };
  }
  return base;
}

/**
 * SailPoint refused a call the app's own count had room for. Several refusals on one calendar day count once;
 * refusals on 3 different days make the slower allowance last.
 */
export async function noteSurprise(tenant: string, key: rl.Key, evidence: Evidence, learned?: { per: number; minutes: number }): Promise<void> {
  const endpoint = endpointOfKey(key);
  const at = Date.parse(evidence.at);
  await changeObservations(tenant, (o) => {
    const published = publishedOf(key, key.startsWith('call:') ? null : rl.rateLimits()[key as rl.LimitKind]);
    const cur: LimitObservation = o.limits[endpoint] ?? {
      per: published?.per ?? learned?.per ?? 1, minutes: published?.minutes ?? learned?.minutes ?? 10,
      source: published ? 'published' : 'learned', surpriseDays: [], refusals: 0, firstSeen: evidence.at, lastSeen: evidence.at,
    };
    cur.refusals += 1;
    cur.lastSeen = evidence.at;
    cur.last = evidence;
    cur.lastSurprise = evidence.at;
    const day = localDay(at);
    if (!cur.surpriseDays.includes(day)) cur.surpriseDays.push(day);
    cur.surpriseDays = cur.surpriseDays.filter((d) => at - Date.parse(`${d}T12:00:00`) < SURPRISE_MEMORY_DAYS * DAY).sort();
    o.limits[endpoint] = cur;
    const base = published ?? { per: cur.per, minutes: cur.minutes };
    if (!cur.lasting && cur.surpriseDays.length >= SURPRISE_DAYS_FOR_LASTING) {
      cur.lasting = { per: Math.max(floorOf(key, base, !!published), base.per - cur.surpriseDays.length), since: evidence.at, by: `refusals on ${cur.surpriseDays.length} different days` };
    }
    const slowed = cur.lasting ? cur.lasting.per : Math.max(floorOf(key, base, !!published), base.per - Math.max(1, cur.surpriseDays.length));
    noteNotice(o, {
      id: `limit:${endpoint}`, kind: 'limit',
      plain: cur.lasting
        ? `SailPoint refused ${endpoint} on ${tenant} on ${cur.surpriseDays.length} different days although the app's own count had room. The app now keeps to ${slowed} per ${base.minutes} minutes there until an admin restores the allowance.`
        : `SailPoint refused ${endpoint} on ${tenant} although the app's own count had room (${base.per} per ${base.minutes} minutes). The app keeps to ${slowed} per ${base.minutes} minutes there for a day.`,
      next: 'Something else may be using the same allowance (Configuration Hub itself, another tool or a script). Restore the allowance under Settings › Platform once SailPoint confirms the limit.',
    }, evidence.at);
  });
}

/** Admin: SailPoint's allowance is back; drop the slower allowance and the refusals counted for it. */
export async function restoreAllowance(tenant: string, endpoint: string): Promise<void> {
  await changeObservations(tenant, (o) => {
    delete o.limits[endpoint];
    delete o.notices[`limit:${endpoint}`];
  });
}

// ------------------------------------------------------------------------------------------ the answers

const seenOnce = new Set<string>();

async function record(tenant: string, c: Classified, evidence: Evidence): Promise<void> {
  const ep = c.endpoint;
  const notice = (id: string, kind: Parameters<typeof noteNotice>[1]['kind']) =>
    changeObservations(tenant, (o) => { noteNotice(o, { id, kind, plain: c.plain, next: c.next }, evidence.at); });
  switch (c.category) {
    case 'feature_disabled': await changeObservations(tenant, (o) => { noteFeatureOff(o, c, evidence); }); return;
    case 'permission': await notice(`permission:${ep}`, 'permission'); return;
    case 'network_blocked': await notice('network', 'network'); return;
    case 'header_required': await notice(`header:${ep}`, 'header'); return;
    case 'removed': await notice(`removed:${ep}`, 'removed'); return;
    case 'moved': await notice(`moved:${ep}`, 'moved'); return;
    case 'auth': await notice('auth', 'auth'); return;
    default: return;
  }
}

/** SailPoint counts all calls of a client over ten seconds. */
const CLIENT_WINDOW_SECONDS = 10;

/** A 429 on a call the deploy code doesn't count itself: learn the allowance, and make everyone wait. */
async function learnRefusal(tenant: string, ep: string, retryAfter: number | undefined, evidence: Evidence): Promise<void> {
  const key: rl.Key = `call:${ep}`;
  // A wait of some seconds is SailPoint's limit for a client as a whole (100 calls in 10 seconds, whoever shares it). It says nothing about this call.
  if (retryAfter !== undefined && retryAfter <= CLIENT_WINDOW_SECONDS) { await rl.noteRefused(tenant, key, new Date(Date.now() + retryAfter * 1000), false); return; }
  const known = allowanceOf(tenant, key, null);
  const minutes = Math.min(60, Math.max(10, Math.ceil((retryAfter ?? 0) / 60)));
  // The refused call was counted when it was sent; the ones before it went through.
  const sent = Math.max(1, (await rl.sentWithin(tenant, key, minutes * 60_000)) - 1);
  const until = new Date(Date.now() + (retryAfter !== undefined ? retryAfter * 1000 : (known?.minutes ?? minutes) * 60_000));
  await rl.noteRefused(tenant, key, until, retryAfter === undefined);
  if (known) await noteSurprise(tenant, key, evidence);
  else await noteSurprise(tenant, key, evidence, { per: sent, minutes });
}

const isWrite = (m: string) => !['GET', 'HEAD', 'OPTIONS'].includes(m);
/** Searches are reads, sent as POST. */
const isRead = (m: string, ep: string) => !isWrite(m) || / \/(v\d+|beta|v\d+\/[a-z-]+)\/search(\/|$)/.test(ep) || ep.endsWith('/search') || ep.endsWith('/search/count');

// ------------------------------------------------------------------------------------------- the wiring

interface Pace { sent: number[] }
const paces = new WeakMap<IscClient, Pace>();
const callPaces = new WeakMap<IscClient, Map<string, number[]>>();

async function pace(client: IscClient, ep: string): Promise<void> {
  const limits = loadRules(dataDirNow()).limits, r = limits.reads_per_client;
  // Some calls have a lower allowance of their own: one workflow read by itself, say, 10 times in 10 seconds.
  const own = Object.entries(limits.client_calls ?? {}).find(([call]) => sameCall(call) === ep)?.[1];
  if (own) {
    const all = callPaces.get(client) ?? new Map<string, number[]>();
    callPaces.set(client, all);
    for (;;) {
      const now = Date.now(), sent = (all.get(ep) ?? []).filter((t) => now - t < own.seconds * 1000);
      all.set(ep, sent);
      if (sent.length < own.per) { sent.push(now); break; }
      await sleep((sent[0] + own.seconds * 1000 - now) / 1000 + 0.01);
    }
  }
  const p = paces.get(client) ?? { sent: [] };
  paces.set(client, p);
  const windowMs = r.seconds * 1000;
  const room = Math.max(1, Math.floor(r.per * r.pace_at));
  for (;;) {
    const now = Date.now();
    p.sent = p.sent.filter((t) => now - t < windowMs);
    if (p.sent.length < room) { p.sent.push(now); return; }
    await sleep((p.sent[0] + windowMs - now) / 1000 + 0.01);
  }
}

type Interceptors = { interceptors: { request: { use: (ok: (c: any) => any) => void }; response: { use: (ok: (r: any) => any, bad: (e: any) => any) => void } } };

/** The newer address of a call, from "moved" in the rules file: { "GET /roles/v1/{id}": "/roles/v2/{id}" }. Null when none is known. */
export function movedTo(method: string, url: string): string | null {
  const at = /^(https?:\/\/[^/]+)?([^?#]*)(.*)$/.exec(url);
  if (!at) return null;
  for (const [call, to] of Object.entries((loadRules() as { moved?: Record<string, string> }).moved ?? {})) {
    const [m, from] = call.split(' ');
    if (m !== method.toUpperCase() || typeof to !== 'string' || !from) continue;
    const ids = new RegExp(`^${from.split(/\{[^}]+\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([^/]+)')}/?$`).exec(at[2]);
    if (!ids) continue;
    let i = 0;
    return `${at[1] ?? ''}${to.replace(/\{[^}]+\}/g, () => ids[++i] ?? '')}${at[3]}`;
  }
  return null;
}

function install(inst: unknown, client: IscClient): void {
  const ax = inst as Interceptors;
  const tenant = (): string => client.tenantName;
  ax.interceptors.request.use(async (config: any) => {
    const method = String(config.method ?? 'get').toUpperCase();
    const ep = sameCall(endpointKey(method, String(config.url ?? '/')));
    config.__iscdm = { ep, method };
    // A write that is redirected could land somewhere nobody chose; stop and say so instead.
    if (isWrite(method)) config.maxRedirects = 0;
    await pace(client, ep);
    if (isWrite(method) && !isRead(method, ep) && !KIND_OF[ep]) await rl.reserve(tenant(), `call:${ep}`);
    return config;
  });
  ax.interceptors.response.use(async (res: any) => {
    await afterAnswer(client, res?.config, res?.status, res?.headers, undefined);
    return res;
  }, async (error: any) => {
    // An address that is gone, and SailPoint has a newer version of the same call: that one is asked, once. Nothing was done at the first.
    const next = [404, 410].includes(error?.response?.status) && !error.config?.__moved ? movedTo(String(error.config?.method ?? 'get'), String(error.config?.url ?? '')) : null;
    if (next) {
      try { return await (inst as any).request({ ...error.config, url: next, __moved: true }); } catch (e: any) {
        // Not there either: the first answer is the one that is about the object.
        if (![404, 410].includes(e?.status ?? e?.response?.status)) throw e;
      }
    }
    if (error?.response) {
      const c = await afterAnswer(client, error.config, error.response.status, error.response.headers, error.response.data);
      if (c) error.classified = c;
    }
    return Promise.reject(error);
  });
}

async function afterAnswer(client: IscClient, config: any, status: number, headers: Record<string, unknown> = {}, data: unknown): Promise<Classified | null> {
  const tenant = client.tenantName;
  const { ep, method } = config?.__iscdm ?? { ep: endpointKey(String(config?.method ?? 'GET'), String(config?.url ?? '/')), method: 'GET' };
  try {
    const date = headers?.date ?? headers?.Date;
    if (date && !seenOnce.has(`clock:${tenant}`)) {
      const skew = Date.now() - Date.parse(String(date));
      if (Number.isFinite(skew) && Math.abs(skew) > CLOCK_SKEW_MS) {
        seenOnce.add(`clock:${tenant}`);
        const mins = Math.round(Math.abs(skew) / 60_000);
        await changeObservations(tenant, (o) => {
          noteNotice(o, {
            id: 'clock', kind: 'clock',
            plain: `This computer's clock is about ${mins} minutes ${skew > 0 ? 'ahead of' : 'behind'} SailPoint's. Wait times and change windows are worked out from it.`,
            next: "Set the computer's clock to update automatically.",
          });
        });
      }
    }
    // X-Deprecated: true is the header SailPoint documents; Deprecation and Sunset are sent by some services.
    for (const h of ['x-deprecated', 'deprecation', 'sunset']) {
      if (h === 'x-deprecated' && String(headers?.[h] ?? '').toLowerCase() !== 'true') continue;
      if (headers?.[h] && !seenOnce.has(`dep:${tenant}:${ep}`) && !isReserve(ep.slice(ep.indexOf(' ') + 1), dataDirNow())) {
        seenOnce.add(`dep:${tenant}:${ep}`);
        await changeObservations(tenant, (o) => {
          noteNotice(o, {
            id: `deprecated:${ep}`, kind: 'deprecated',
            plain: `SailPoint marks ${ep} as ${h === 'sunset' ? `ending on ${headers[h]}` : 'deprecated'}.`,
            next: 'Check SailPoint\'s API changes for the replacement before the date, and update the app.',
          });
        });
      }
    }
    if (status < 300) return null;
    const c = classify({ status, data, method, url: config?.url, tenant, dataDir: dataDirNow() });
    const evidence: Evidence = { at: new Date().toISOString(), status, call: ep, message: c.message.slice(0, 300) };
    if (status === 429) {
      if (!KIND_OF[ep] && !isRead(method, ep)) await learnRefusal(tenant, ep, retryAfterSeconds(headers?.['retry-after']), evidence);
      return c;
    }
    await record(tenant, c, evidence);
    return c;
  } catch {
    // Noting what happened must never break the call itself.
    return null;
  }
}

// ----------------------------------------------------------------------------------------------- set-up

export interface NetworkSettings { proxy?: string | null; no_proxy?: string | null; ca_file?: string | null }

let gitCa = { file: '', holds: '' };
/** What Settings put into the environment: taken out again when it is cleared there, and what the server was started with comes back. */
const started = new Map<string, string | undefined>();
function fromSettings(names: string[], value: string | null | undefined): void {
  // All are looked at before one is written: Windows takes HTTPS_PROXY and https_proxy for the same name.
  if (value) {
    const were = names.map((k) => process.env[k]);
    names.forEach((k, n) => { if (!started.has(k)) started.set(k, were[n]); });
    for (const k of names) process.env[k] = value;
    return;
  }
  for (const k of names.filter((x) => started.has(x))) {
    const was = started.get(k);
    if (was === undefined) delete process.env[k]; else process.env[k] = was;
    started.delete(k);
  }
}

/** Proxy and extra trusted certificate (a company's inspection proxy, for example). */
export function applyNetwork(n: NetworkSettings = {}): { caApplied: boolean } {
  fromSettings(['HTTPS_PROXY', 'https_proxy'], n.proxy);
  fromSettings(['NO_PROXY', 'no_proxy'], n.no_proxy);
  if (!n.ca_file) { fromSettings(['GIT_SSL_CAINFO'], null); return { caApplied: false }; }
  const extra = readFileSync(n.ca_file, 'utf8');
  // Git takes one file with all the certificates to trust.
  if (!process.env.GIT_SSL_CAINFO || started.has('GIT_SSL_CAINFO')) {
    try {
      if (gitCa.holds !== extra) {
        const file = join(tmpdir(), `iscdm-certificates-${process.pid}.pem`);
        writeFileSync(file, [...tls.rootCertificates, extra].join('\n'), { mode: 0o600 });
        gitCa = { file, holds: extra };
      }
      fromSettings(['GIT_SSL_CAINFO'], gitCa.file);
    } catch { /* Git trusts what the computer trusts */ }
  }
  const set = (tls as unknown as { setDefaultCACertificates?: (c: string[]) => void }).setDefaultCACertificates;
  if (set) {
    set([...tls.rootCertificates, extra]);
    return { caApplied: true };
  }
  // Older runtimes: covers calls made without a proxy; with a proxy the launcher sets NODE_EXTRA_CA_CERTS.
  (https.globalAgent.options as { ca?: unknown }).ca = [...tls.rootCertificates, extra];
  return { caApplied: false };
}

/** SailPoint's published allowances, and how much of each everyone sharing this app has used on a tenant right now. */
export async function publishedUse(tenant: string): Promise<{ call: string; per: number; minutes: number; keptTo: number; used: number }[]> {
  const out = [];
  for (const [call, l] of Object.entries(loadRules(dataDirNow()).limits.published)) {
    if (sameCall(call) !== call) continue;
    const key = (KIND_OF[call] ?? `call:${call}`) as rl.Key;
    const kept = rl.limitOf(tenant, key) ?? l;
    out.push({ call, per: l.per, minutes: l.minutes, keptTo: kept.per, used: await rl.sentWithin(tenant, key, l.minutes * 60_000) });
  }
  return out;
}

/** Turns the gate on for every client. What it learns is kept in the shared data folder (or in memory without one). */
export function configureGate(): void {
  rl.setAllowance((tenant, key, published) => ({
    use: allowanceOf(tenant, key, published), published: publishedOf(key, published),
    sailpoint: loadRules(dataDirNow()).limits.published[endpointOfKey(key)] ?? null,
  }));
  rl.onSurpriseRefusal(async (tenant, key, until) => {
    await noteSurprise(tenant, key, { at: new Date().toISOString(), status: 429, call: endpointOfKey(key), message: `refused until ${until.toISOString()}` });
  });
  useGate({ install });
}

/** Tests: forget everything learned in memory. */
export function resetGateMemory(): void {
  memory.clear();
  cache.clear();
  seenOnce.clear();
}
