/**
 * What the app has learned about each tenant from SailPoint's own answers: limits, switched-off features,
 * missing permissions, deprecations. The rules for reading an answer live in rules/platform-rules.json (data,
 * not code), so a new SailPoint message is handled without a new release.
 *
 * Observations are kept per tenant in the data folder, so everyone sharing the folder learns together. Each
 * file is signed with the data folder's secret key: an edit made outside the app is detected, reported as
 * "edited outside the app", and the last signed state is used instead. That makes a hand edit visible; it
 * cannot stop someone who also holds the key.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { secretsKey } from './connections';
import { LockBusy, acquire, writeAtomic, makeDir } from './shared';

// ------------------------------------------------------------------------------------------------ rules

export type Category =
  | 'rate_limited' | 'feature_disabled' | 'permission' | 'auth' | 'network_blocked' | 'header_required'
  | 'busy' | 'removed' | 'moved' | 'server' | 'not_found' | 'invalid' | 'other';

export interface Rule {
  id: string;
  status: number[];
  message?: string;
  method?: string;
  path?: string;
  category: Category;
  feature?: string;
  plain: string;
  next: string;
}
export interface Limit { per: number; minutes: number }
export interface RulesFile {
  version: string;
  rules: Rule[];
  limits: { published: Record<string, Limit>; reads_per_client: { per: number; seconds: number; pace_at: number }; client_calls?: Record<string, { per: number; seconds: number }> };
  plan_checks: { workflow_size_warn_bytes: number };
  /** A record for whoever keeps this file: features run on a real tenant. The app shows nothing from it. */
  features_tried?: { ids: string[] };
}

let rulesCache: { at: string; mtime: number; file: RulesFile } | null = null;
/** Shipped inside dist/ by the build, and next to the code: <package>/rules, or two levels up from a test build. */
const BUNDLED = [join(__dirname, 'rules', 'platform-rules.json'), join(__dirname, '..', 'rules', 'platform-rules.json'), join(__dirname, '..', '..', 'rules', 'platform-rules.json')]
  .find((p) => existsSync(p)) ?? join(__dirname, '..', 'rules', 'platform-rules.json');
/** The rules file that came with the app; what else is in its folder came with it too. */
export const bundledRules = BUNDLED;

let defaultDir: string | null = null;

/** The data folder whose rules copy every call uses when it doesn't name one (set where the data folder is known). */
export function useRulesFrom(dir: string | null): void {
  defaultDir = dir;
}

/** The rules in use: a copy an admin loaded into the data folder, if any and valid, else the bundled one. */
export function loadRules(dataDir?: string | null): RulesFile {
  const dir = dataDir ?? defaultDir;
  const local = dir ? join(dir, 'platform-rules.json') : null;
  const path = local && existsSync(local) ? local : BUNDLED;
  let mtime = 0;
  try { mtime = statSync(path).mtimeMs; } catch { /* read below reports it */ }
  // An edited rules file is picked up on the next call, without a restart.
  if (rulesCache?.at === path && rulesCache.mtime === mtime) return rulesCache.file;
  let file: RulesFile;
  try {
    file = JSON.parse(readFileSync(path, 'utf8'));
    for (const r of file.rules) if (r.message) new RegExp(r.message, 'i');
  } catch (e) {
    if (path === BUNDLED) throw e;
    file = JSON.parse(readFileSync(BUNDLED, 'utf8'));
  }
  if (path !== BUNDLED) {
    // A local copy made before an update lacks what the update added: those parts come from the bundled file.
    try {
      const base = JSON.parse(readFileSync(BUNDLED, 'utf8')) as Record<string, unknown>;
      const mine = file as unknown as Record<string, unknown>;
      for (const k of Object.keys(base)) if (mine[k] === undefined) mine[k] = base[k];
      for (const k of ['endpoints', 'endpoint_headers', 'moved', 'never_copy']) {
        mine[k] = { ...((base[k] as object) ?? {}), ...((mine[k] as object) ?? {}) };
      }
    } catch { /* the local copy is used as it is */ }
  }
  rulesCache = { at: path, mtime, file };
  return file;
}

/** "POST /configuration-hub/v1/deploys"; ids in the path become {id}. */
export function endpointKey(method: string, url: string): string {
  let path = url;
  try { path = new URL(url, 'https://x').pathname; } catch { /* keep */ }
  path = path.replace(/\/+$/, '');
  const parts = path.split('/').map((s) =>
    /^[0-9a-f]{32}$/i.test(s) || /^[0-9a-f-]{36}$/i.test(s) || /^\d{3,}$/.test(s) || (/[0-9]/.test(s) && /^[A-Za-z0-9_-]{20,}$/.test(s)) ? '{id}' : s);
  return `${method.toUpperCase()} ${parts.join('/') || '/'}`;
}

export interface Classified {
  category: Category;
  rule: Rule | null;
  /** The plain sentence for people, with the tenant and call filled in. */
  plain: string;
  next: string;
  feature?: string;
  endpoint: string;
  status: number;
  message: string;
}

/** Reads one SailPoint answer: which kind of problem it is, in plain words, and what to do next. */
export function classify(o: { status: number; data?: unknown; method?: string; url?: string; tenant: string; dataDir?: string | null }): Classified {
  const endpoint = endpointKey(o.method ?? 'GET', o.url ?? '/');
  const message = typeof o.data === 'string' ? o.data : JSON.stringify(o.data ?? '');
  const rules = loadRules(o.dataDir).rules;
  const rule = rules.find((r) =>
    r.status.includes(o.status)
    && (!r.message || new RegExp(r.message, 'i').test(message))
    && (!r.method || r.method.toUpperCase() === endpoint.split(' ')[0])
    && (!r.path || new RegExp(r.path).test(endpoint.split(' ')[1]))) ?? null;
  const fill = (s: string) => s.replace(/\{tenant\}/g, o.tenant).replace(/\{call\}/g, endpoint).replace(/\{path\}/g, endpoint.split(' ')[1]);
  const category: Category = rule?.category ?? (o.status === 404 ? 'not_found' : o.status === 400 || o.status === 422 ? 'invalid' : o.status >= 500 ? 'server' : 'other');
  return {
    category, rule, endpoint, status: o.status, message: message.slice(0, 500),
    plain: rule ? fill(rule.plain) : `SailPoint answered ${o.status} to ${endpoint} on ${o.tenant}.`,
    next: rule ? fill(rule.next) : '',
    feature: rule?.feature ? fill(rule.feature) : undefined,
  };
}

// ------------------------------------------------------------------------------------------ observations

export interface Evidence { at: string; status: number; call: string; message: string; actor?: string }
export interface LimitObservation {
  /** The limit the app keeps to for this call on this tenant (from the published list, or learned). */
  per: number;
  minutes: number;
  /** published: from SailPoint's list; learned: seen in refusals with no published number. */
  source: 'published' | 'learned';
  /** Calendar days (YYYY-MM-DD) with a refusal while the app's own count showed room. Several on one day count once. */
  surpriseDays: string[];
  /** A lower allowance kept after refusals on 3 different days, or an admin's confirmation. */
  lasting?: { per: number; since: string; by: string };
  refusals: number;
  /** The last refusal the app's own count had room for: the allowance is slowed for a day after it. */
  lastSurprise?: string;
  firstSeen: string;
  lastSeen: string;
  last?: Evidence;
}
export interface FeatureObservation {
  status: 'off' | 'fixed';
  ruleId: string;
  plain: string;
  next: string;
  firstSeen: string;
  lastSeen: string;
  count: number;
  evidence: Evidence;
  fixed?: { by: string; at: string };
}
export interface Notice {
  id: string;
  kind: 'limit' | 'feature' | 'permission' | 'auth' | 'network' | 'header' | 'removed' | 'moved' | 'clock' | 'deprecated' | 'edited';
  plain: string;
  next: string;
  firstSeen: string;
  lastSeen: string;
  count: number;
  acknowledged?: { by: string; at: string };
}
export interface Observations {
  tenant: string;
  /** The tenant's own id from the sign-in, when known: a different id means a different tenant at that name. */
  tenantId?: string;
  limits: Record<string, LimitObservation>;
  features: Record<string, FeatureObservation>;
  notices: Record<string, Notice>;
  /** Set when the file was found edited outside the app; the last signed state was used. */
  editedOutside?: { at: string };
  updatedAt: string;
}

const dirOf = (dataDir: string) => join(dataDir, 'observations');
const safe = (t: string) => t.replace(/[^A-Za-z0-9._-]/g, '_');
const pathOf = (dataDir: string, tenant: string) => join(dirOf(dataDir), `${safe(tenant)}.json`);
const signedCopyOf = (dataDir: string, tenant: string) => join(dirOf(dataDir), `.${safe(tenant)}.last-signed.json`);
export const blankObservations = (tenant: string): Observations => ({ tenant, limits: {}, features: {}, notices: {}, updatedAt: new Date(0).toISOString() });

function sign(dataDir: string, body: string): string {
  return createHmac('sha256', secretsKey(dataDir)).update(body).digest('base64');
}
function verified(dataDir: string, path: string): Observations | null {
  if (!existsSync(path)) return null;
  try {
    const f = JSON.parse(readFileSync(path, 'utf8')) as { body: string; sig: string };
    const want = Buffer.from(sign(dataDir, f.body));
    const got = Buffer.from(String(f.sig));
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    return JSON.parse(f.body);
  } catch {
    return null;
  }
}

/** The tenant's observations; a file edited outside the app is replaced by its last signed state, and flagged. */
export function readObservations(dataDir: string, tenant: string): Observations {
  const path = pathOf(dataDir, tenant);
  if (!existsSync(path)) return blankObservations(tenant);
  const ok = verified(dataDir, path);
  if (ok) return ok;
  const last = verified(dataDir, signedCopyOf(dataDir, tenant)) ?? blankObservations(tenant);
  const at = new Date().toISOString();
  last.editedOutside = { at };
  last.notices['edited-outside'] = {
    id: 'edited-outside', kind: 'edited', firstSeen: at, lastSeen: at, count: 1,
    plain: `The observations for ${tenant} were changed outside the app. The last state the app saved is used instead.`,
    next: 'Find out who changed the file in the data folder. Use "mark fixed" in the app to lift a block.',
  };
  return last;
}

function write(dataDir: string, o: Observations): void {
  makeDir(dirOf(dataDir));
  o.updatedAt = new Date().toISOString();
  const body = JSON.stringify(o);
  const file = JSON.stringify({ body, sig: sign(dataDir, body) }, null, 1);
  writeAtomic(pathOf(dataDir, o.tenant), file);
  writeAtomic(signedCopyOf(dataDir, o.tenant), file);
}

/** Read, change and save one tenant's observations under a short lock, so two computers can't overwrite each other. */
export async function updateObservations<T>(dataDir: string, tenant: string, fn: (o: Observations) => T): Promise<T> {
  for (let i = 0; ; i++) {
    let lock;
    try {
      lock = acquire(dataDir, `observations-${safe(tenant)}`, 'Tenant observations', 30_000);
    } catch (e) {
      if (e instanceof LockBusy && i < 50) { await new Promise((r) => setTimeout(r, 100)); continue; }
      throw e;
    }
    try {
      const o = readObservations(dataDir, tenant);
      const out = fn(o);
      write(dataDir, o);
      return out;
    } finally {
      lock.release();
    }
  }
}

/** Whether a path is only the reserve of a newer one. It is asked when the newer one says "not found", which an object that is gone answers too. */
export function isReserve(path: string, dataDir?: string | null): boolean {
  const same = (p: string) => p.replace(/\{[^}]+\}/g, '{}');
  const all = Object.values((loadRules(dataDir) as { endpoints?: Record<string, unknown> }).endpoints ?? {}).filter(Array.isArray) as string[][];
  return all.some((e) => e.slice(1).some((p) => same(String(p)) === same(path)));
}

/** One notice per observation: a repeat updates its count and last-seen time instead of adding another. */
export function noteNotice(o: Observations, n: Omit<Notice, 'firstSeen' | 'lastSeen' | 'count'>, at = new Date().toISOString()): { notice: Notice; isNew: boolean } {
  const cur = o.notices[n.id];
  if (cur) {
    cur.lastSeen = at;
    cur.count += 1;
    cur.plain = n.plain;
    cur.next = n.next;
    return { notice: cur, isNew: false };
  }
  const notice: Notice = { ...n, firstSeen: at, lastSeen: at, count: 1 };
  o.notices[n.id] = notice;
  return { notice, isNew: true };
}

/** Records a refusal that switched a feature off on this tenant. Returns true when it's new (or came back after "fixed"). */
export function noteFeatureOff(o: Observations, c: Classified, evidence: Evidence): boolean {
  if (!c.feature || !c.rule) return false;
  const cur = o.features[c.feature];
  const isNew = !cur || cur.status === 'fixed';
  o.features[c.feature] = {
    status: 'off', ruleId: c.rule.id, plain: c.plain, next: c.next,
    firstSeen: isNew ? evidence.at : cur!.firstSeen, lastSeen: evidence.at, count: (isNew ? 0 : cur!.count) + 1, evidence,
  };
  noteNotice(o, { id: `feature:${c.feature}`, kind: 'feature', plain: c.plain, next: c.next }, evidence.at);
  return isNew;
}

/** An admin says SailPoint has switched the feature back on: plans stop blocking on it straight away. */
export function markFeatureFixed(o: Observations, feature: string, by: string): void {
  const f = o.features[feature];
  if (!f) return;
  f.status = 'fixed';
  f.fixed = { by, at: new Date().toISOString() };
  delete o.notices[`feature:${feature}`];
}

/** Whether a feature is known to be switched off on this tenant (a refusal seen, not marked fixed). */
export const featureOff = (o: Observations, feature: string): FeatureObservation | null =>
  o.features[feature]?.status === 'off' ? o.features[feature] : null;
