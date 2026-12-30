/**
 * SailPoint limits how often some ISC write endpoints may be called, per tenant: the allowance is shared by
 * everyone and everything writing to that tenant, not per user or per token. Three of them are used here:
 *
 *   POST   /configuration-hub/v1/deploys            Configuration Hub deploys (deploy and rollback, "confighub" route)
 *   POST   /configuration-hub/v1/backups/uploads    Configuration Hub uploads (that route, and the record after a deploy)
 *   DELETE /connector-rules/v1/{id}                 removing connector rules a deployment added, on rollback
 *
 * Before each call the app checks a per-tenant record of its own recent calls, kept in the data folder so every
 * person and computer sharing it sees the same count. When the allowance is used up it waits if the wait is
 * short; otherwise it stops and says when the next call can start. SailPoint can still refuse a call (HTTP 429),
 * for example after deploys made in Configuration Hub itself; that answer is honoured the same way and remembered
 * for everyone. The allowances are settings (Settings › Limits), so a change by SailPoint needs no new release.
 */
import { noteWait } from './slowdown';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IscClient, IscError, RateLimited, sleep } from './client';
import { LockBusy, acquire, writeAtomic } from './shared';

export type LimitKind = 'confighub_deploys' | 'confighub_uploads' | 'connector_rule_deletes';
export interface Limit {
  /** Calls allowed in one window. */
  per: number;
  /** Length of the window, in minutes. */
  minutes: number;
}
export type RateLimits = Record<LimitKind, Limit>;
/** A limited call: one of the three above, or any other call SailPoint has refused for rate ("call:POST /path/{id}"). */
export type Key = LimitKind | `call:${string}`;

/** SailPoint's published limits (per tenant). */
export const DEFAULT_RATE_LIMITS: RateLimits = {
  confighub_deploys: { per: 5, minutes: 10 },
  confighub_uploads: { per: 10, minutes: 20 },
  connector_rule_deletes: { per: 10, minutes: 20 },
};

const WORDS: Record<LimitKind, { one: string; many: string }> = {
  confighub_deploys: { one: 'deploy', many: 'deploys' },
  confighub_uploads: { one: 'upload to Configuration Hub', many: 'uploads to Configuration Hub' },
  connector_rule_deletes: { one: 'connector rule deletion', many: 'connector rule deletions' },
};

let limits: RateLimits = DEFAULT_RATE_LIMITS;
let ledgerDir: string | null = null;
/** Waits up to this long for the allowance to free up before stopping and saying when to try again. */
let maxWaitSeconds = Number(process.env.ISCDM_MAX_RATE_WAIT_SECONDS ?? '90');
/** Without a Retry-After, a refused call is tried again after base, 2×base, ... seconds, this many times. */
const blindRetries = (): number => Number(process.env.ISCDM_RATE_RETRIES ?? '2');

/** Where the shared record lives (the data folder) and which allowances apply. Called by the engine and the CLI. */
export function configureRateLimits(o: { dir?: string | null; limits?: Partial<RateLimits>; maxWaitSeconds?: number }): void {
  if (o.dir !== undefined) ledgerDir = o.dir;
  if (o.limits) limits = { ...DEFAULT_RATE_LIMITS, ...o.limits };
  if (o.maxWaitSeconds !== undefined) maxWaitSeconds = o.maxWaitSeconds;
}
export const rateLimits = (): RateLimits => limits;
/** The data folder shared by everyone (null: kept in memory). What the app learns about tenants lives there too. */
export const sharedDir = (): string | null => ledgerDir;

type Allowance = (tenant: string, key: Key, published: Limit | null) => { use: Limit | null; published: Limit | null; sailpoint?: Limit | null };
let allowance: Allowance | null = null;
/** Lets what was learned about a tenant (slower allowances after refusals) change the allowance used for it. */
export function setAllowance(fn: Allowance | null): void {
  allowance = fn;
}
const isKind = (key: Key): key is LimitKind => Object.prototype.hasOwnProperty.call(DEFAULT_RATE_LIMITS, key);
/** The allowance the app keeps to for this call on this tenant. A call with no known limit is not counted. */
export function limitOf(tenant: string, key: Key): Limit | null {
  const published = isKind(key) ? limits[key] : null;
  return allowance ? allowance(tenant, key, published).use : published;
}
/** SailPoint's own allowance for the call (from Settings or the rules file), before any slowing by the app. */
export function publishedLimitOf(tenant: string, key: Key): Limit | null {
  const published = isKind(key) ? limits[key] : null;
  return allowance ? allowance(tenant, key, published).published : published;
}
/** SailPoint's own number from the rules file, ignoring a lower allowance set under Settings. */
export function sailpointLimitOf(tenant: string, key: Key): Limit | null {
  const published = isKind(key) ? limits[key] : null;
  return allowance ? (allowance(tenant, key, published).sailpoint ?? null) : null;
}
const wordsOf = (key: Key): { one: string; many: string } =>
  isKind(key) ? WORDS[key] : OTHERS.find(([re]) => re.test(key))?.[1] ?? { one: `request of this kind (${key.slice(5)})`, many: `requests of this kind (${key.slice(5)})` };
/** The other calls SailPoint publishes a limit for. */
const OTHERS: [RegExp, { one: string; many: string }][] = ([
  [/^call:POST .*\/platform-connectors\/\S*versions$/, 'upload of a custom connector', 'uploads of custom connectors'], [/^call:POST .*\/connector-customizers\/\S*versions$/, 'upload of a connector customizer', 'uploads of connector customizers'],
  [/^call:POST .*\/ui-plugins\/\S*asset-bundles$/, 'upload of a plugin', 'uploads of plugins'], [/^call:POST .*\/upload-connector-file$/, 'connector file', 'connector files'], [/^call:POST .*\/connector-rules\/\S*import$/, 'import of connector rules', 'imports of connector rules'],
  [/^call:POST .*\/connector-rules\b/, 'new connector rule', 'new connector rules'], [/^call:(PUT|PATCH) .*\/connector-rules\b/, 'change of a connector rule', 'changes of connector rules'],
  [/^call:POST .*\/transforms\b/, 'new transform', 'new transforms'], [/^call:(PUT|PATCH) .*\/transforms\b/, 'change of a transform', 'changes of transforms'],
] as [RegExp, string, string][]).map(([re, one, many]) => [re, { one, many }]);

/** "14:32 UTC". The pages and the messages turn it into the reader's own time zone (zone.ts). */
export const clock = (d: Date): string => `${d.toISOString().slice(11, 16)} UTC`;

/** A day and time that reads the same wherever it is read: "28 Dec 2026, 02:40 UTC". */
export function moment(when: string | Date): string {
  const d = new Date(when);
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}, ${d.toISOString().slice(11, 16)} UTC`;
}

/** "SailPoint allows 5 deploys per 10 minutes on acme. The next deploy can start at 14:32 UTC." */
export function waitMessage(kind: Key, tenant: string, until: Date, o: { refused?: boolean; guessed?: boolean } = {}): string {
  // A number the app only learned from refusals is no promise of SailPoint's.
  const l = publishedLimitOf(tenant, kind) ?? (isKind(kind) ? limitOf(tenant, kind) : null);
  const use = limitOf(tenant, kind);
  const w = wordsOf(kind);
  const head = o.refused ? `SailPoint refused this ${w.one} because the tenant's allowance is used up. ` : '';
  const when = o.guessed
    ? `SailPoint didn't say when to try again; the next ${w.one} can start by ${clock(until)} at the latest.`
    : `The next ${w.one} can start at ${clock(until)}.`;
  const sp = sailpointLimitOf(tenant, kind);
  const own = !!(l && sp && (l.per !== sp.per || l.minutes !== sp.minutes));
  const rule = !l ? ''
    : own ? `Settings keep this app to ${l.per} ${l.per === 1 ? w.one : w.many} per ${l.minutes} minutes on ${tenant} (SailPoint allows ${sp!.per} per ${sp!.minutes}). `
      : `SailPoint allows ${l.per} ${l.per === 1 ? w.one : w.many} per ${l.minutes} minutes on ${tenant}. `;
  const slowed = l && use && use.per < l.per ? `After refusals the app keeps to ${use.per} per ${use.minutes} minutes there for now. ` : '';
  return `${head}${rule}${when}${slowed ? ` ${slowed.trim()}` : ''}`;
}

/**
 * Thrown when a call has to wait longer than the app waits by itself. Nothing was sent for that call; the caller
 * records it as a wait (not an error) and the person tries again from the time given.
 */
export class RateLimitWait extends IscError {
  constructor(readonly kind: Key, readonly tenant: string, readonly until: Date, readonly refused = false, readonly guessed = false) {
    super(waitMessage(kind, tenant, until, { refused, guessed }), 429);
    this.name = 'RateLimitWait';
  }

  /** What is kept in the audit log and shown on the deployment. */
  get record(): { kind: Key; limit: Limit | null; tenant: string; until: string; message: string } {
    return { kind: this.kind, limit: limitOf(this.tenant, this.kind), tenant: this.tenant, until: this.until.toISOString(), message: this.message };
  }
}

export const isRateLimitWait = (e: unknown): e is RateLimitWait => e instanceof RateLimitWait;

// ------------------------------------------------------------------------------------- the shared record

interface Entry { sent: string[]; blockedUntil?: string; guessed?: boolean }
type Ledger = Record<string, Record<string, Entry>>;
const memory: Ledger = {};
const FILE = 'rate-limits.json';

async function withLedger<T>(fn: (l: Ledger) => { result: T; changed: boolean }): Promise<T> {
  if (!ledgerDir) return fn(memory).result;
  // One left behind, by a computer whose network went away in that moment, is taken over after 30 seconds: wait for that.
  const until = Date.now() + 40_000;
  for (;;) {
    let lock;
    try {
      lock = acquire(ledgerDir, 'rate-limits', 'The rate-limit record', 30_000);
    } catch (e) {
      if (e instanceof LockBusy && Date.now() < until) { await sleep(0.1); continue; }
      throw e;
    }
    try {
      const path = join(ledgerDir, FILE);
      let ledger: Ledger = {};
      try { if (existsSync(path)) ledger = JSON.parse(readFileSync(path, 'utf8')); } catch { ledger = {}; }
      const { result, changed } = fn(ledger);
      if (changed) writeAtomic(path, JSON.stringify(ledger, null, 2));
      return result;
    } finally {
      lock.release();
    }
  }
}

/** How far back calls are kept: the allowance's window, or an hour for calls with no allowance yet. */
const windowMs = (tenant: string, kind: Key): number => (limitOf(tenant, kind)?.minutes ?? 60) * 60_000;

function entryOf(l: Ledger, tenant: string, kind: Key, at: number): Entry {
  const t = (l[tenant] ??= {});
  const e = (t[kind] ??= { sent: [] });
  e.sent = e.sent.filter((s) => at - Date.parse(s) < windowMs(tenant, kind)).sort();
  if (e.blockedUntil && Date.parse(e.blockedUntil) <= at) { delete e.blockedUntil; delete e.guessed; }
  return e;
}

/** When `need` calls of this kind could start on this tenant (now, or later). */
function freeAt(e: Entry, tenant: string, kind: Key, need: number, at: number): number {
  const l = limitOf(tenant, kind);
  let t = at;
  if (l) {
    need = Math.min(need, l.per);
    const free = l.per - e.sent.length;
    if (free < need) {
      const i = Math.min(need - Math.max(free, 0), e.sent.length) - 1;
      t = Math.max(t, Date.parse(e.sent[Math.max(i, 0)]) + l.minutes * 60_000);
    }
  }
  if (e.blockedUntil) t = Math.max(t, Date.parse(e.blockedUntil));
  return t;
}

/**
 * Takes one call from the tenant's allowance, waiting first if the wait is short. `need` asks for room for more
 * than this call (a Configuration Hub deploy keeps room for its own automatic rollback). Throws RateLimitWait
 * when the wait would be longer than the app waits by itself.
 */
export async function reserve(tenant: string, kind: Key, need = 1): Promise<void> {
  for (;;) {
    const at = Date.now();
    const next = await withLedger((l) => {
      const e = entryOf(l, tenant, kind, at);
      const t = freeAt(e, tenant, kind, need, at);
      if (t <= at) { e.sent.push(new Date(at).toISOString()); return { result: { t, refused: false, guessed: false }, changed: true }; }
      return { result: { t, refused: !!e.blockedUntil, guessed: !!e.guessed }, changed: true };
    });
    if (next.t <= at) return;
    if (next.t - at > maxWaitSeconds * 1000) throw new RateLimitWait(kind, tenant, new Date(next.t), next.refused, next.guessed);
    noteWait({ seconds: (next.t - at) / 1000 + 0.5, tenant, what: kind });
    await sleep((next.t - at) / 1000 + 0.5);
  }
}

/** Checks, without taking anything, that `need` calls could start now (or after a short wait). */
export async function checkRoom(tenant: string, kind: Key, need = 1): Promise<void> {
  for (;;) {
    const at = Date.now();
    const next = await withLedger((l) => {
      const e = entryOf(l, tenant, kind, at);
      return { result: { t: freeAt(e, tenant, kind, need, at), refused: !!e.blockedUntil, guessed: !!e.guessed }, changed: false };
    });
    if (next.t <= at) return;
    if (next.t - at > maxWaitSeconds * 1000) throw new RateLimitWait(kind, tenant, new Date(next.t), next.refused, next.guessed);
    noteWait({ seconds: (next.t - at) / 1000 + 0.5, tenant, what: kind });
    await sleep((next.t - at) / 1000 + 0.5);
  }
}

/** How many calls of this kind were sent on this tenant in the last `ms` (by everyone sharing the data folder). */
export async function sentWithin(tenant: string, kind: Key, ms: number): Promise<number> {
  const at = Date.now();
  return withLedger((l) => ({ result: (l[tenant]?.[kind]?.sent ?? []).filter((s) => at - Date.parse(s) < ms).length, changed: false }));
}

/** SailPoint refused a call: nobody sharing the data folder tries this kind of call on this tenant before `until`. */
export async function noteRefused(tenant: string, kind: Key, until: Date, guessed: boolean): Promise<void> {
  await withLedger((l) => {
    const e = entryOf(l, tenant, kind, Date.now());
    if (!e.blockedUntil || Date.parse(e.blockedUntil) < until.getTime()) { e.blockedUntil = until.toISOString(); e.guessed = guessed; }
    return { result: undefined, changed: true };
  });
}

type RefusalListener = (tenant: string, key: Key, until: Date) => void | Promise<void>;
let refusalListener: RefusalListener | null = null;
/** Told when SailPoint refuses a call the app's own count had room for. */
export function onSurpriseRefusal(fn: RefusalListener | null): void {
  refusalListener = fn;
}

/** Counts and spaces one call of a limited kind, and turns SailPoint's 429 into a RateLimitWait with the time. */
export async function limitedCall<T>(client: IscClient, kind: LimitKind, what: string, fn: Parameters<IscClient['call']>[1], need = 1): Promise<T> {
  const tenant = client.tenantName;
  await reserve(tenant, kind, need);
  try {
    return (await client.call(what, fn, blindRetries(), { maxWaitSeconds })) as T;
  } catch (e) {
    if (!(e instanceof RateLimited)) throw e;
    // Without a Retry-After, the whole window is the honest upper bound.
    const guessed = !e.retryAt;
    const until = e.retryAt ?? new Date(Date.now() + windowMs(tenant, kind));
    await noteRefused(tenant, kind, until, guessed);
    // The app's own count had room for this call, so SailPoint's allowance is smaller than the one used here.
    await refusalListener?.(tenant, kind, until);
    throw new RateLimitWait(kind, tenant, until, true, guessed);
  }
}

/** Tests: forgets every call counted in memory. */
export function forgetCalls(): void {
  for (const k of Object.keys(memory)) delete memory[k];
}
