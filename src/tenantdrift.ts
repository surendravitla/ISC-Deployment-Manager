/**
 * Drift alerts: notices changes made directly in a target tenant, outside Deployment Manager.
 *
 * Each stage keeps a baseline (the tenant as the app last knew it). A check exports the tenant and compares.
 * Objects the app deployed or rolled back are taken into the baseline at the next check without being
 * reported, so the app's own changes never show as drift. "Accept" makes the tenant as it is now the baseline.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
  accepted?: { by: string; at: string };
  error?: string;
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

export function driftHistory(dataDir: string, stage: string): DriftReport[] {
  return readJson<DriftReport[]>(join(dirOf(dataDir, stage), 'history.json'), []);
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
const SOURCE_PARTS = new Set(['SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'SOURCE_ATTR_SYNC', 'SOURCE_SCHEDULE']);

/** Called after a deploy or rollback: these objects changed through the app. */
export function markDeployed(dataDir: string, stage: string, keys: string[]): void {
  const dir = dirOf(dataDir, stage);
  if (!existsSync(join(dir, 'baseline.json'))) return;
  const f = join(dir, 'adopt.json');
  const list = new Set(readJson<string[]>(f, []));
  for (const k of keys) {
    list.add(k);
    // A connector file is a setting of its source.
    if (k.startsWith('CONNECTOR_FILE::')) list.add(`SOURCE::${k.slice('CONNECTOR_FILE::'.length).replace(/ \/ [^/]*$/, '')}`);
  }
  writeJson(f, [...list].sort());
}

/** A baseline kept before the app noted how it read each kind: what SailPoint's export gives. */
const readingBefore: Record<string, string> = Object.fromEntries(DEFAULT_TYPES.map((t) => [t, 'export']));

export async function checkDrift(client: IscClient, dataDir: string, stage: string, actor: string, types?: string[], progress: (s: string) => void = () => undefined): Promise<DriftReport> {
  const dir = dirOf(dataDir, stage);
  mkdirSync(dir, { recursive: true });
  progress(`Reading ${client.tenantName}`);
  const current = await exportConfig(client, types?.length ? types : undefined, `iscdm drift check ${stage}`);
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
    const was = normalize(base.doc);
    const r = compare(was, withoutAddedLater(was, normalize(current)));
    report = {
      stage, tenant: client.tenantName, at: now(), by: actor, baselineAt: base.at,
      added: r.onlyRight, removed: r.onlyLeft,
      changed: Object.fromEntries(Object.entries(r.changed).map(([k, ch]) => [k, ch.map((c) => c.path)])),
      adopted: [...adopt].sort(), ...(started.length ? { started } : {}),
    };
  }
  writeJson(join(dir, 'latest.json'), report);
  const history = driftHistory(dataDir, stage);
  history.push({ ...report, changed: Object.fromEntries(Object.entries(report.changed).map(([k, v]) => [k, v.slice(0, 20)])) });
  writeJson(join(dir, 'history.json'), history.slice(-200));
  return report;
}

/** Makes the tenant as last read the new baseline. */
export function acceptDrift(dataDir: string, stage: string, actor: string): DriftReport {
  const dir = dirOf(dataDir, stage);
  const latest = latestDrift(dataDir, stage);
  if (!latest || !existsSync(join(dir, 'current.json'))) throw new Error('Check for changes first.');
  const reading = readJson<{ reading?: Record<string, string> }>(join(dir, 'baseline.json'), {}).reading;
  writeJson(join(dir, 'baseline.json'), { at: now(), doc: readJson(join(dir, 'current.json'), null), ...(reading ? { reading } : {}) });
  writeJson(join(dir, 'adopt.json'), []);
  latest.accepted = { by: actor, at: now() };
  writeJson(join(dir, 'latest.json'), latest);
  return latest;
}

/** Whether a scheduled check is due. */
export function driftDue(dataDir: string, stage: string, everyHours: number, at = new Date()): boolean {
  if (!everyHours || everyHours <= 0) return false;
  const last = latestDrift(dataDir, stage);
  return !last || at.getTime() - new Date(last.at).getTime() >= everyHours * 3600_000;
}
