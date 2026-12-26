/**
 * Deprecation notes for a plan: things in the objects being deployed, or in the calls the app makes itself, that
 * SailPoint is retiring. Information only: nothing here blocks or needs acknowledging.
 *
 * Three sources:
 *   - the target's workflow library, which marks deprecated actions and triggers and may give the date;
 *   - the patterns in the rules file (rules/platform-rules.json, "deprecations"), looked for in every object;
 *   - what the app noticed on its own calls to either tenant (the X-Deprecated header, or an older path used
 *     because the tenant doesn't answer the new one).
 */
import { IscClient } from './client';
import { listNamed } from './endpoints';
import { observationsOf } from './gate';
import { loadRules } from './platform';
import { ExportDoc, SpItem, keyOf } from './spconfig';

export interface Deprecation {
  /** The object, or '' for a note about the app's own calls. */
  key: string;
  /** Where in the object (a workflow step, a field), or the tenant for the app's own calls. */
  where: string;
  what: string;
  note: string;
  /** The date SailPoint gives, when it gives one. */
  by?: string;
}
export interface DeprecationNotes {
  items: Deprecation[];
  /** What couldn't be checked, in plain words. */
  notChecked: string[];
}

interface PathRule { pattern: string; name: string; note: string }
interface TextRule { types?: string[]; pattern: string; name: string; note: string }
interface Rules { host?: string; api_paths?: PathRule[]; text?: TextRule[] }

const rulesOf = (dataDir?: string | null): Rules => ((loadRules(dataDir) as { deprecations?: Rules }).deprecations ?? {});
const rx = (source: string, flags = 'i'): RegExp | null => { try { return new RegExp(source, flags); } catch { return null; } };

/** The rule a path the app calls falls under, if SailPoint is retiring that kind of path. */
export function retiredPathOf(path: string, dataDir?: string | null): PathRule | null {
  for (const r of rulesOf(dataDir).api_paths ?? []) {
    const re = rx(`^${r.pattern}`);
    if (re?.test(path)) return r;
  }
  return null;
}

/** Every string in an object with the path to it. */
function strings(value: unknown, path: string[], out: { path: string[]; text: string }[]): void {
  if (typeof value === 'string') { if (value.length > 3) out.push({ path, text: value }); return; }
  if (Array.isArray(value)) { value.forEach((v, i) => strings(v, [...path, String(i)], out)); return; }
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, [...path, k], out);
}

/** A path inside an object in words: a workflow step by its name, anything else by its field. */
function whereOf(type: string, path: string[]): string {
  const i = path.indexOf('steps');
  if (type === 'WORKFLOW' && i >= 0 && path[i + 1]) return `step "${path[i + 1]}"`;
  if (type === 'WORKFLOW' && path.includes('trigger')) return 'trigger';
  const last = path.filter((p) => !/^\d+$/.test(p)).slice(-2).join('.');
  return last || 'object';
}

const dateOf = (v: unknown): string | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  // The library gives year 1 or a year far ahead (2099) for "no date".
  return Number.isFinite(t) && t > Date.parse('2000-01-01') && t < Date.parse('2090-01-01') ? new Date(t).toISOString().slice(0, 10) : undefined;
};

/** "step A", or `steps "A", "B" and 3 more`; other places are joined the same way. */
function placesText(places: string[]): string {
  const uniq = [...new Set(places)];
  const steps = uniq.filter((w) => w.startsWith('step "')).map((w) => w.slice(5));
  const rest = uniq.filter((w) => !w.startsWith('step "'));
  const cut = (list: string[]) => (list.length > 6 ? `${list.slice(0, 6).join(', ')} and ${list.length - 6} more` : list.join(', '));
  return [steps.length ? `${steps.length === 1 ? 'step' : 'steps'} ${cut(steps)}` : '', cut(rest)].filter(Boolean).join('; ');
}

/** What in these objects matches the rules file's patterns, one line per object and kind. Pure: no calls. */
export function scanObjects(objects: SpItem[], dataDir?: string | null): Deprecation[] {
  const rules = rulesOf(dataDir);
  const host = rules.host ?? '';
  const paths = (rules.api_paths ?? []).map((r) => ({ r, re: rx(`${host}(${r.pattern}[A-Za-z][A-Za-z0-9_-]*)`) })).filter((x) => x.re);
  const texts = (rules.text ?? []).map((r) => ({ r, re: rx(r.pattern) })).filter((x) => x.re);
  const groups = new Map<string, { key: string; name: string; note: string; calls: boolean; places: string[]; shown: Set<string> }>();
  const add = (key: string, r: { name: string; note: string }, calls: boolean, where: string, shown?: string) => {
    const id = `${key}|${r.name}`;
    const g = groups.get(id) ?? { key, name: r.name, note: r.note, calls, places: [], shown: new Set<string>() };
    g.places.push(where);
    if (shown) g.shown.add(shown);
    groups.set(id, g);
  };
  for (const it of objects) {
    const key = keyOf(it);
    const type = key.split('::')[0];
    const all: { path: string[]; text: string }[] = [];
    strings(it.object, [], all);
    for (const s of all) {
      for (const { r, re } of paths) {
        const m = re!.exec(s.text);
        if (m) add(key, r, true, whereOf(type, s.path), m[1]);
      }
      for (const { r, re } of texts) {
        if (r.types?.length && !r.types.includes(type)) continue;
        if (re!.test(s.text)) add(key, r, false, whereOf(type, s.path));
      }
    }
  }
  return [...groups.values()].map((g) => {
    const shown = [...g.shown];
    const list = shown.length > 4 ? `${shown.slice(0, 4).join(', ')} and ${shown.length - 4} more` : shown.join(', ');
    return { key: g.key, where: placesText(g.places), what: g.calls ? `calls ${g.name}${list ? ` (${list})` : ''}` : `uses ${g.name}`, note: g.note };
  });
}

/** Workflow steps and triggers the target's workflow library marks as deprecated. */
async function scanWorkflowLibrary(target: IscClient, workflows: SpItem[], notChecked: string[]): Promise<Deprecation[]> {
  type Entry = { id?: string; name?: string; versionNumber?: number; deprecated?: boolean; deprecatedBy?: string };
  let actions: Entry[] = [];
  let triggers: Entry[] = [];
  try {
    actions = await listNamed<Entry>(target, 'List workflow actions', 'workflow_library_actions');
    triggers = await listNamed<Entry>(target, 'List workflow triggers', 'workflow_library_triggers');
  } catch (e) {
    notChecked.push(`Workflow actions and triggers couldn't be checked against ${target.tenantName}'s workflow library: ${(e as Error).message.slice(0, 200)}`);
    return [];
  }
  // The library lists each version of an action on its own: only the version a step uses counts.
  const versionOf = (v: unknown): number => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 1);
  const idOf = (id: unknown, v: unknown): string => `${String(id ?? '').toLowerCase()}|${versionOf(v)}`;
  const old = new Map<string, Entry>();
  const newest = new Map<string, number>();
  for (const a of [...actions, ...triggers]) {
    if (!a?.id) continue;
    if (a.deprecated) old.set(idOf(a.id, a.versionNumber), a);
    else newest.set(a.id.toLowerCase(), Math.max(newest.get(a.id.toLowerCase()) ?? 0, versionOf(a.versionNumber)));
  }
  if (!old.size) return [];
  const noteOf = (a: Entry, kind: string): { note: string; by?: string } => {
    const by = dateOf(a.deprecatedBy);
    const newer = newest.get(String(a.id).toLowerCase());
    return { note: `SailPoint marks this version of the ${kind} as deprecated${by ? ` and plans to remove it by ${by}` : ''}.`
      + (newer && newer > versionOf(a.versionNumber) ? ` The workflow library has version ${newer}.` : ''), ...(by ? { by } : {}) };
  };
  const out: Deprecation[] = [];
  for (const it of workflows) {
    const obj = it.object as { trigger?: { attributes?: { id?: string } }; definition?: { steps?: Record<string, { actionId?: string; versionNumber?: number }>; trigger?: { attributes?: { id?: string } } } } | undefined;
    const def = obj?.definition;
    const byAction = new Map<string, { a: Entry; steps: string[] }>();
    for (const [name, step] of Object.entries(def?.steps ?? {})) {
      const id = idOf(step?.actionId, step?.versionNumber);
      const a = old.get(id);
      if (!a) continue;
      const g = byAction.get(id) ?? { a, steps: [] };
      g.steps.push(`step "${name}"`);
      byAction.set(id, g);
    }
    for (const { a, steps } of byAction.values()) {
      out.push({ key: keyOf(it), where: placesText(steps), what: `uses version ${versionOf(a.versionNumber)} of the action "${a.name ?? a.id}" (${a.id})`, ...noteOf(a, 'action') });
    }
    const t = old.get(idOf((obj?.trigger ?? def?.trigger)?.attributes?.id, 1));
    if (t) out.push({ key: keyOf(it), where: 'trigger', what: `starts on "${t.name ?? t.id}" (${t.id})`, ...noteOf(t, 'trigger') });
  }
  return out;
}

/** What the app noticed on its own calls to these tenants. */
export function ownCallNotes(tenants: string[]): Deprecation[] {
  const out: Deprecation[] = [];
  for (const tenant of [...new Set(tenants.filter(Boolean))]) {
    let notices: { kind: string; plain: string; next: string }[] = [];
    try { notices = Object.values(observationsOf(tenant).notices ?? {}); } catch { continue; }
    for (const n of notices) if (n.kind === 'deprecated') out.push({ key: '', where: tenant, what: n.plain, note: n.next });
  }
  return out;
}

export async function deprecationNotes(target: IscClient, bundle: ExportDoc, o: { dataDir?: string | null; source?: string | null }): Promise<DeprecationNotes> {
  const notChecked: string[] = [];
  const workflows = bundle.objects.filter((it) => keyOf(it).startsWith('WORKFLOW::'));
  const items = [
    ...(workflows.length ? await scanWorkflowLibrary(target, workflows, notChecked) : []),
    ...scanObjects(bundle.objects, o.dataDir),
    ...ownCallNotes([target.tenantName, o.source ?? '']),
  ];
  return { items, notChecked };
}

/** The notes as lines for the plan text. */
export function deprecationLines(d: DeprecationNotes): string[] {
  const L: string[] = [];
  for (const x of d.items) L.push(x.key ? `- \`${x.key}\`, ${x.where}: ${x.what}. ${x.note}` : `- The app's own calls to ${x.where}: ${x.what} ${x.note}`);
  for (const n of d.notChecked) L.push(`- Not checked: ${n}`);
  return L;
}
