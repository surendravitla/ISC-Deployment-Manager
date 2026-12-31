/**
 * Rolling back only some objects of a deployment. Several people can deploy under one change request: one faulty object is no reason to
 * take back what works. Which objects were rolled back is kept beside the deployment (rollback-parts.json); everything that looks at a
 * deployment afterwards works with what is left of it.
 */
import type { Run } from './run';
import type { Plan, RollbackRecord } from './pipeline';
import { RollbackLine, rollbackLines } from './words';
import { refsTo } from './objectapi';
import { ExportDoc, keyOf } from './spconfig';

/** One such rollback: its record, and the objects that are as they were before the deployment. */
export interface RollbackPart extends RollbackRecord { keys: string[] }
const FILE = 'rollback-parts.json';
export const rollbackParts = (run: Run): RollbackPart[] => run.load<RollbackPart[]>(FILE, []);
export const savePart = (run: Run, part: RollbackPart): void => { run.save(FILE, [...rollbackParts(run), part]); };
const low = (k: string) => k.toLowerCase();
export const rolledBackKeys = (run: Run): Set<string> => new Set(rollbackParts(run).flatMap((x) => x.keys.map(low)));

/** The plan with only these objects, or without them. */
export function planOf(p: Plan, has: (key: string) => boolean): Plan {
  return { ...p, adds: p.adds.filter(has), modifies: Object.fromEntries(Object.entries(p.modifies).filter(([k]) => has(k))) };
}
/** What a deployment still has in the tenant: its plan without what was rolled back. */
export function planLeft(run: Run, p = run.load<Plan>('plan.json')): Plan {
  const gone = rolledBackKeys(run);
  return gone.size ? planOf(p, (k) => !gone.has(low(k))) : p;
}
export const keysOf = (p: Plan): string[] => [...p.adds, ...Object.keys(p.modifies)];

/** The object another one is a part of: the schedule of a source, a state of an identity profile, the logo of a branding. */
export function partOf(key: string): string | null {
  const [type, ...rest] = key.split('::'), name = rest.join('::'), first = name.split(' / ')[0];
  if (['SOURCE_SCHEDULE', 'SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_SUBTYPE', 'MACHINE_MAPPING', 'CONNECTOR_FILE'].includes(type)) return `SOURCE::${first}`;
  if (type === 'LIFECYCLE_STATE') return `IDENTITY_PROFILE::${first}`;
  return type === 'BRANDING_LOGO' ? `BRANDING_CONFIG::${first}` : null;
}

/** The chosen objects, with the parts of each new one: they go when it is deleted. */
export function withParts(p: Plan, chosen: string[]): string[] {
  const want = new Set(chosen.map(low)), added = new Set(p.adds.map(low));
  return keysOf(p).filter((k) => { const of = partOf(k); return want.has(low(k)) || (!!of && want.has(low(of)) && added.has(low(of))); });
}

/**
 * New objects that were chosen while one that stays uses them: SailPoint refuses such a delete, or the one that stays breaks.
 * `bundle` is what was deployed.
 */
export function stillNeeded(p: Plan, bundle: ExportDoc, chosen: string[]): { key: string; by: string[] }[] {
  const want = new Set(chosen.map(low)), going = new Map(p.adds.filter((k) => want.has(low(k)) && !k.startsWith('DELETE::')).map((k) => [low(k), k]));
  const stays = new Set(keysOf(p).filter((k) => !want.has(low(k))).map(low)), by = new Map<string, string[]>();
  for (const it of bundle.objects) {
    const key = keyOf(it);
    if (!stays.has(low(key))) continue;
    for (const r of refsTo(it)) { const g = going.get(low(r)); if (g && low(partOf(key) ?? '') !== low(g)) by.set(g, [...new Set([...(by.get(g) ?? []), key])]); }
  }
  return [...by].map(([key, list]) => ({ key, by: list })).sort((a, b) => a.key.localeCompare(b.key));
}

export interface PartView { at: string; actor: string; reason: string; lines: RollbackLine[]; notPutBack?: { key: string; reason: string }[]; deleteFailed?: { key: string; reason: string }[] }
/** Each rollback of some objects, in words and by name, and what is still deployed. For the page, the report and the messages. */
export function partsInWords(run: Run): { parts: PartView[]; stays: string[] } | null {
  const parts = rollbackParts(run);
  if (!parts.length) return null;
  const p = run.load<Plan>('plan.json');
  return { parts: parts.map((r) => ({ at: r.at, actor: r.actor, reason: r.reason, lines: rollbackLines(r, p.adds), ...(r.notPutBack?.length ? { notPutBack: r.notPutBack } : {}), ...(r.deleteFailed?.length ? { deleteFailed: r.deleteFailed } : {}) })), stays: run.has('rollback.json') ? [] : keysOf(planLeft(run, p)) };
}

/** The records of all parts as one, once nothing of the deployment is left. */
export function together(parts: RollbackPart[]): RollbackRecord {
  const last = parts[parts.length - 1], all = <T>(f: (x: RollbackPart) => T[] | undefined) => parts.flatMap((x) => f(x) ?? []);
  const { keys: _, ...rec } = last;
  return {
    ...rec, restored: [...new Set(all((x) => x.restored))].sort(), deleted: [...new Set(all((x) => x.deleted))], deleteFailed: [], manualCleanup: [],
    ...(all((x) => x.notPutBack).length ? { notPutBack: all((x) => x.notPutBack) } : {}),
    ...(all((x) => x.requestsCancelled).length ? { requestsCancelled: all((x) => x.requestsCancelled) } : {}),
    ...(all((x) => x.requestsWaiting).length ? { requestsWaiting: all((x) => x.requestsWaiting) } : {}),
    ...(all((x) => x.restoreWaiting).length ? { restoreWaiting: all((x) => x.restoreWaiting) } : {}),
  };
}

/** The objects somebody named in one text: a line each, or with commas. Names of the deployment that hold a comma are found whole. */
export function namesGiven(text: string, known: string[]): string[] {
  const out: string[] = [], byName = new Map(known.map((k) => [low(k), k]));
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split(',');
    for (let i = 0; i < parts.length;) {
      let to = parts.length;
      while (to > i + 1 && !byName.has(low(parts.slice(i, to).join(',').trim()))) to -= 1;
      const name = parts.slice(i, to).join(',').trim();
      if (name) out.push(byName.get(low(name)) ?? name);
      i = to;
    }
  }
  return [...new Set(out)];
}
