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
import { ExportDoc, exportConfig, keyOf, normalize } from './spconfig';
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

/** Called after a deploy or rollback: these objects changed through the app. */
export function markDeployed(dataDir: string, stage: string, keys: string[]): void {
  const dir = dirOf(dataDir, stage);
  if (!existsSync(join(dir, 'baseline.json'))) return;
  const f = join(dir, 'adopt.json');
  const list = new Set(readJson<string[]>(f, []));
  keys.forEach((k) => list.add(k));
  writeJson(f, [...list].sort());
}

export async function checkDrift(client: IscClient, dataDir: string, stage: string, actor: string, types?: string[], progress: (s: string) => void = () => undefined): Promise<DriftReport> {
  const dir = dirOf(dataDir, stage);
  mkdirSync(dir, { recursive: true });
  progress(`Reading ${client.tenantName}`);
  const current = await exportConfig(client, types?.length ? types : undefined, `iscdm drift check ${stage}`);
  writeJson(join(dir, 'current.json'), current);
  const base = readJson<{ at: string; doc: ExportDoc } | null>(join(dir, 'baseline.json'), null);
  let report: DriftReport;
  if (!base) {
    writeJson(join(dir, 'baseline.json'), { at: now(), doc: current });
    report = { stage, tenant: client.tenantName, at: now(), by: actor, baselineCreated: true, baselineAt: now(), added: [], removed: [], changed: {}, adopted: [] };
  } else {
    progress('Comparing with the baseline');
    // Objects deployments changed since the last check: the tenant's version becomes the baseline's.
    const adopt = new Set(readJson<string[]>(join(dir, 'adopt.json'), []));
    if (adopt.size) {
      const cur = new Map(current.objects.map((o) => [keyOf(o), o]));
      base.doc.objects = [
        ...base.doc.objects.filter((o) => !adopt.has(keyOf(o))),
        ...[...adopt].map((k) => cur.get(k)).filter((o): o is NonNullable<typeof o> => !!o),
      ];
      writeJson(join(dir, 'baseline.json'), base);
      writeJson(join(dir, 'adopt.json'), []);
    }
    const r = compare(normalize(base.doc), normalize(current));
    report = {
      stage, tenant: client.tenantName, at: now(), by: actor, baselineAt: base.at,
      added: r.onlyRight, removed: r.onlyLeft,
      changed: Object.fromEntries(Object.entries(r.changed).map(([k, ch]) => [k, ch.map((c) => c.path)])),
      adopted: [...adopt].sort(),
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
  writeJson(join(dir, 'baseline.json'), { at: now(), doc: readJson(join(dir, 'current.json'), null) });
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
