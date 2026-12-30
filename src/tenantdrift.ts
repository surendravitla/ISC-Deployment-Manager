/**
 * Drift alerts: notices changes made directly in a target tenant, outside Deployment Manager.
 *
 * Each stage keeps a baseline (the tenant as the app last knew it). A check exports the tenant and compares.
 * Objects the app deployed or rolled back are taken into the baseline at the next check without being
 * reported, so the app's own changes never show as drift. "Accept" makes the tenant as it is now the baseline.
 */
import { makeDir } from './shared';
import { whole } from './leftout';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { IscClient } from './client';
import { compare } from './drift';
import { DEFAULT_TYPES, ExportDoc, SpItem, exportConfig, placeStates, keyOf, normalize, readingOf, withoutAddedLater } from './spconfig';
import { now } from './run';
import { isSealedName, open, seal } from './sealed';
import { readText } from './text';

export interface DriftReport {
  stage: string;
  tenant: string;
  at: string;
  by: string;
  /** First check: the baseline was created and nothing is reported. */
  baselineCreated?: boolean;
  baselineAt: string;
  added: string[];
  removed: string[];
  changed: Record<string, string[]>;
  /** Objects deployments changed since the last check, taken into the baseline without being reported. */
  adopted: string[];
  /** Kinds of objects watched for the first time by this check: nothing is reported for them yet. */
  started?: string[];
  accepted?: { by: string; at: string; reason?: string };
  /** What SailPoint's own audit says of an object found by this check. No entry: it names nobody for it. */
  who?: Record<string, AuditLine[]>;
  /** SailPoint's audit could not be read. */
  whoError?: string;
  /** In the history: later checks found exactly the same, the last one then. */
  seenAt?: string;
  error?: string;
}

/** One audit event of SailPoint, as it stands there. */
export interface AuditLine { at: string; actor: string; action: string }

const words = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z]/g, '');
const lucene = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`;

/**
 * SailPoint's audit events for these objects between two checks. Only an event about exactly this name and this kind of
 * object counts: anything less is left out, so that nobody is named for a change that wasn't theirs.
 */
export async function auditLines(client: IscClient, keys: string[], from: string, to: string): Promise<Record<string, AuditLine[]>> {
  const out: Record<string, AuditLine[]> = {};
  const named = keys.map((key) => ({ key, type: words(key.split('::')[0]), name: key.split('::').slice(1).join('::') })).filter((k) => k.name && !/^[0-9a-f]{32}$/.test(k.name));
  for (let i = 0; i < Math.min(named.length, 200); i += 20) {
    const part = named.slice(i, i + 20);
    const query = `(${part.map((k) => `target.name:${lucene(k.name)}`).join(' OR ')}) AND created:[${from} TO ${to}]`;
    const events = (await client.request<any[]>('Search audit events', 'POST', '/search/v1', { params: { limit: 250 }, data: { indices: ['events'], query: { query }, sort: ['-created'] } })).data ?? [];
    for (const k of part) {
      // A new source is listed as "Acme HR [source-1700000000000]".
      const about = (n: unknown) => { const s = String(n ?? ''); return s === k.name || (s.startsWith(`${k.name} [`) && s.endsWith(']')); };
      const mine = events.filter((e) => about(e.target?.name) && [e.action, e.type, e.technicalName].some((x) => words(x).includes(k.type)) && String(e.status ?? 'PASSED') !== 'FAILED');
      if (mine.length) out[k.key] = mine.slice(0, 5).map((e) => ({ at: String(e.created), actor: String(e.actor?.name ?? ''), action: String(e.action ?? '') }));
    }
  }
  return out;
}

export const driftCount = (r: DriftReport | null): number =>
  r ? r.added.length + r.removed.length + Object.keys(r.changed).length : 0;

const dirOf = (dataDir: string, stage: string) => join(dataDir, 'drift', stage.replace(/[^A-Za-z0-9._-]/g, '_'));
// <data>/drift/<stage>/<file>: the comparisons themselves are tenant exports, sealed with the data folder's key.
const dataOf = (path: string) => dirname(dirname(dirname(path)));
const readJson = <T>(path: string, fallback: T): T => (existsSync(path) ? open<T>(dataOf(path), readText(path)) : fallback);
const writeJson = (path: string, v: unknown) => writeFileSync(path, isSealedName(path) ? seal(dataOf(path), v) : JSON.stringify(v));

export function latestDrift(dataDir: string, stage: string): DriftReport | null {
  return readJson<DriftReport | null>(join(dirOf(dataDir, stage), 'latest.json'), null);
}

/** The last check as it can still be told: what a deployment has changed since then is no longer somebody else's change. */
export function shownDrift(dataDir: string, stage: string): DriftReport | null {
  const r = latestDrift(dataDir, stage);
  const since = new Set(readJson<string[]>(join(dirOf(dataDir, stage), 'adopt.json'), []));
  if (!r || !since.size) return r;
  const other = (k: string) => !since.has(k);
  return { ...r, added: r.added.filter(other), removed: r.removed.filter(other), changed: Object.fromEntries(Object.entries(r.changed).filter(([k]) => other(k))) };
}

export function driftHistory(dataDir: string, stage: string): DriftReport[] {
  return readJson<DriftReport[]>(join(dirOf(dataDir, stage), 'history.json'), []);
}

const lastSeen = (r: DriftReport) => r.seenAt ?? r.at;

/** Drops what is older than an admin wants it kept. The newest entry stays: the next one is told apart from it. */
function keepHistory(dir: string, history: DriftReport[], days: number): void {
  const from = Date.now() - days * 24 * 3600_000;
  writeJson(join(dir, 'history.json'), history.filter((r, i) => i === history.length - 1 || Date.parse(lastSeen(r)) >= from).slice(-5000));
}

/** One change nobody made through a deployment, from the check that first saw it to how it ended. */
export interface OutsideChange {
  stage: string;
  tenant: string;
  key: string;
  change: 'added' | 'deleted' | 'changed';
  fields: string[];
  /** It happened between these two checks. */
  after: string;
  foundAt: string;
  /** accepted: somebody took it over as it is. deployment: a deployment wrote the object since. undone: gone again by itself. Empty: still so at the last check. */
  end: '' | 'accepted' | 'deployment' | 'undone';
  endAt: string | null;
  by: string | null;
  /** SailPoint's audit events about it between the two checks. Empty: it names nobody. Null: its audit wasn't or couldn't be read. */
  who: AuditLine[] | null;
}

/** Every change made outside the app that the kept checks show, the newest first. */
export function outsideChanges(dataDir: string, stage: string): OutsideChange[] {
  const out: OutsideChange[] = [];
  let open = new Map<string, OutsideChange>();
  let before: DriftReport | null = null;
  const pending = new Set(readJson<string[]>(join(dirOf(dataDir, stage), 'adopt.json'), []));
  for (const r of driftHistory(dataDir, stage)) {
    const now = new Map<string, OutsideChange>();
    const adopted = new Set(r.adopted);
    const add = (key: string, change: OutsideChange['change'], fields: string[]) => {
      const id = `${change}|${key}|${fields.join()}`;
      const had = open.get(id);
      const x = had ?? { stage, tenant: r.tenant, key, change, fields, after: before ? lastSeen(before) : r.baselineAt, foundAt: r.at, end: '' as const, endAt: null, by: null, who: r.who ? r.who[key] ?? [] : null };
      if (!had) out.push(x);
      now.set(id, x);
    };
    for (const k of r.added) add(k, 'added', []);
    for (const k of r.removed) add(k, 'deleted', []);
    for (const [k, f] of Object.entries(r.changed)) add(k, 'changed', f);
    for (const [id, x] of open) if (!now.has(id)) Object.assign(x, { end: adopted.has(x.key) ? 'deployment' : 'undone', endAt: r.at });
    if (r.accepted) { for (const x of now.values()) Object.assign(x, { end: 'accepted', endAt: r.accepted.at, by: r.accepted.by }); now.clear(); }
    open = now;
    before = r;
  }
  for (const x of open.values()) if (pending.has(x.key)) x.end = 'deployment';
  return out.reverse();
}

/** Brings the attribute sources of these sources in the starting point to what the tenant has now: added or taken off. */
function takeSources(was: SpItem, now: SpItem | undefined, sources: Set<string>): void {
  const nameOf = (s: any) => String(s?.applicationRef?.name ?? '');
  for (const d of (was.object?.objectAttributeDetails ?? []) as any[]) {
    const there = ((now?.object?.objectAttributeDetails ?? []) as any[]).find((x) => x.name === d.name)?.attributeSources ?? [];
    const had = new Set((d.attributeSources ?? []).map(nameOf));
    const more = there.filter((s: any) => sources.has(nameOf(s)) && !had.has(nameOf(s)));
    const has = new Set(there.map(nameOf));
    const gone = (s: any) => sources.has(nameOf(s)) && !has.has(nameOf(s));
    if (more.length || (d.attributeSources ?? []).some(gone)) d.attributeSources = [...(d.attributeSources ?? []).filter((s: any) => !gone(s)), ...more];
  }
}

/** Settings SailPoint keeps apart from the source they belong to. */
const SOURCE_PARTS = new Set(['SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_SUBTYPE', 'MACHINE_MAPPING', 'SOURCE_ATTR_SYNC', 'SOURCE_SCHEDULE']);

/** Called after a deploy or rollback: these objects changed through the app. */
export function markDeployed(dataDir: string, stage: string, keys: string[]): void {
  const dir = dirOf(dataDir, stage);
  if (!existsSync(join(dir, 'baseline.json'))) return;
  const f = join(dir, 'adopt.json');
  const list = new Set(readJson<string[]>(f, []));
  for (const key of keys) {
    // A planned delete is of the object it names.
    const k = key.replace(/^DELETE::/, '');
    list.add(k);
    // A connector file is a setting of its source.
    if (k.startsWith('CONNECTOR_FILE::')) list.add(`SOURCE::${k.slice('CONNECTOR_FILE::'.length).replace(/ \/ [^/]*$/, '')}`);
  }
  writeJson(f, [...list].sort());
}

/** A baseline kept before the app noted how it read each kind: what SailPoint's export gives. */
const readingBefore: Record<string, string> = Object.fromEntries(DEFAULT_TYPES.map((t) => [t, 'export']));

export async function checkDrift(client: IscClient, dataDir: string, stage: string, actor: string, types?: string[], progress: (s: string) => void = () => undefined, keepDays = 365): Promise<DriftReport> {
  const dir = dirOf(dataDir, stage);
  makeDir(dir);
  progress(`Reading ${client.tenantName}`);
  let current = await exportConfig(client, types?.length ? types : undefined, `iscdm drift check ${stage}`);
  writeJson(join(dir, 'current.json'), current);
  const reading = readingOf(types?.length ? types : undefined);
  const base = readJson<{ at: string; doc: ExportDoc; reading?: Record<string, string> } | null>(join(dir, 'baseline.json'), null);
  let report: DriftReport;
  if (!base) {
    writeJson(join(dir, 'baseline.json'), { at: now(), doc: current, reading });
    report = { stage, tenant: client.tenantName, at: now(), by: actor, baselineCreated: true, baselineAt: now(), added: [], removed: [], changed: {}, adopted: [] };
  } else {
    progress('Comparing with the baseline');
    // A kind of object watched only now, or read another way than before (a feature was switched), starts here.
    const before: Record<string, string> = base.reading ?? readingBefore;
    const started = Object.keys(reading).filter((t) => before[t] !== reading[t]);
    const typeOf = (x: SpItem) => keyOf(x).split('::')[0];
    base.doc.objects = [
      ...placeStates(base.doc.objects).filter((x) => typeOf(x) in reading && !started.includes(typeOf(x))),
      ...current.objects.filter((x) => started.includes(typeOf(x))),
    ];
    base.reading = reading;
    const all = await whole(client, base.doc.objects, current);
    if (all !== current) { current = all; writeJson(join(dir, 'current.json'), current); }
    // Objects deployments changed since the last check: the tenant's version becomes the baseline's.
    const adopt = new Set(readJson<string[]>(join(dir, 'adopt.json'), []));
    if (adopt.size) {
      const had = new Set(base.doc.objects.map(keyOf));
      // SailPoint gives a new identity profile states of its own (Active, Terminated and so on) and a new source
      // its own change detection and classification, and takes them away with it: part of adding or removing it.
      const has = new Set(current.objects.map(keyOf));
      const comesWith = (x: SpItem, others: Set<string>) => {
        const owner = typeOf(x) === 'LIFECYCLE_STATE' ? `IDENTITY_PROFILE::${x.object?.identityProfileRef?.name}`
          : SOURCE_PARTS.has(typeOf(x)) ? `SOURCE::${x.object?.source?.name}` : '';
        return adopt.has(owner) && !others.has(owner);
      };
      const together = [...current.objects.filter((x) => comesWith(x, had)), ...base.doc.objects.filter((x) => comesWith(x, has))].map(keyOf);
      for (const k of together) adopt.add(k);
      // SailPoint also adds the profile's source to the identity attributes it can be read from, and takes it off again.
      const fed = new Set([...current.objects, ...base.doc.objects].filter((x) => typeOf(x) === 'IDENTITY_PROFILE' && adopt.has(keyOf(x))).map((x) => String(x.object?.authoritativeSource?.name ?? '')));
      if (fed.size) for (const x of base.doc.objects.filter((y) => typeOf(y) === 'IDENTITY_OBJECT_CONFIG')) takeSources(x, current.objects.find((y) => keyOf(y) === keyOf(x)), fed);
      base.doc.objects = [
        ...base.doc.objects.filter((o) => !adopt.has(keyOf(o))),
        ...current.objects.filter((o) => adopt.has(keyOf(o))),
      ];
      writeJson(join(dir, 'adopt.json'), []);
    }
    writeJson(join(dir, 'baseline.json'), base);
    // One tenant, so each reading knows the names of the other's ids: a baseline of an earlier version kept fewer.
    const known = [...base.doc.objects, ...current.objects];
    const was = normalize(base.doc, known);
    const r = compare(was, withoutAddedLater(was, normalize(current, known)));
    report = {
      stage, tenant: client.tenantName, at: now(), by: actor, baselineAt: base.at,
      added: r.onlyRight, removed: r.onlyLeft,
      changed: Object.fromEntries(Object.entries(r.changed).map(([k, ch]) => [k, ch.map((c) => c.path)])),
      adopted: [...adopt].sort(), ...(started.length ? { started } : {}),
    };
  }
  const past = driftHistory(dataDir, stage), prior = past[past.length - 1];
  const fresh = [...report.added, ...report.removed, ...Object.keys(report.changed)].filter((k) => !prior || prior.accepted || !(prior.added.includes(k) || prior.removed.includes(k) || k in prior.changed));
  if (fresh.length) {
    progress("Reading SailPoint's audit");
    try { report.who = await auditLines(client, fresh, prior ? lastSeen(prior) : report.baselineAt, report.at); } catch (e) { report.whoError = (e as Error).message; }
  }
  writeJson(join(dir, 'latest.json'), report);
  const history = driftHistory(dataDir, stage);
  const short = { ...report, changed: Object.fromEntries(Object.entries(report.changed).map(([k, v]) => [k, v.slice(0, 20)])) };
  // A check that finds the same as the one before is the same entry, seen for longer: a year of checks stays small.
  const last = history[history.length - 1], same = (r: DriftReport) => JSON.stringify([r.baselineAt, r.added, r.removed, r.changed]);
  if (last && !last.accepted && !short.adopted.length && same(last) === same(short)) last.seenAt = report.at;
  else history.push(short);
  keepHistory(dir, history, keepDays);
  return report;
}

/** Makes the tenant as last read the new baseline. */
export function acceptDrift(dataDir: string, stage: string, actor: string, reason = ''): DriftReport {
  const dir = dirOf(dataDir, stage);
  const latest = latestDrift(dataDir, stage);
  if (!latest || !existsSync(join(dir, 'current.json'))) throw new Error('Check for changes first.');
  const reading = readJson<{ reading?: Record<string, string> }>(join(dir, 'baseline.json'), {}).reading;
  writeJson(join(dir, 'baseline.json'), { at: now(), doc: readJson(join(dir, 'current.json'), null), ...(reading ? { reading } : {}) });
  writeJson(join(dir, 'adopt.json'), []);
  latest.accepted = { by: actor, at: now(), ...(reason ? { reason } : {}) };
  writeJson(join(dir, 'latest.json'), latest);
  const history = driftHistory(dataDir, stage);
  if (history.length) { history[history.length - 1].accepted = latest.accepted; writeJson(join(dir, 'history.json'), history); }
  return latest;
}

/** Objects of the starting point, as the tenant had them before somebody changed them by hand. */
export function baselineObjects(dataDir: string, stage: string, keys: string[]): SpItem[] {
  const base = readJson<{ doc: ExportDoc } | null>(join(dirOf(dataDir, stage), 'baseline.json'), null), want = new Set(keys);
  return (base?.doc.objects ?? []).filter((x) => want.has(keyOf(x)));
}

/** Whether a scheduled check is due. */
export function driftDue(dataDir: string, stage: string, everyHours: number, at = new Date()): boolean {
  if (!everyHours || everyHours <= 0) return false;
  const last = latestDrift(dataDir, stage);
  return !last || at.getTime() - new Date(last.at).getTime() >= everyHours * 3600_000;
}
