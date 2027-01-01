/**
 * Objects that go by another name in the target: Workday-NonProd in the sandbox is Workday-Prod in production. SailPoint gives an object
 * another id in every tenant, so the first time a rule in Settings says which name is meant. What was deployed once is remembered as a
 * pair of ids: renamed later in either tenant, it is still the same object.
 *
 * The objects of a deployment get the target's names before anything is compared, so that every later step (plan, checks, deploy,
 * verification, rollback) works with names that are right there.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AppliedSubstitution } from './governance';
import { makeDir, writeAtomic } from './shared';
import { readText } from './text';
import { ExportDoc, SpItem, keyOf } from './spconfig';

/** One rule: a name, or a name with one * in it, and what it is called in each tenant or stage. `type` empty: every kind. */
export interface NameRule { type: string; from: string; names: Record<string, string> }
/** An object of the sandbox and the one of the target it was deployed as. */
export interface NamePair { type: string; from: string; fromId: string; to: string; toId: string; at: string }
/** An object that goes by another name: why says where the name comes from. */
export interface Renamed { from: string; to: string; why: 'rule' | 'pair' }

/** Kinds whose name people choose. The others are settings of a tenant, or named by SailPoint. */
export const NAMEABLE = new Set(['SOURCE', 'TRANSFORM', 'RULE', 'CONNECTOR_RULE', 'IDENTITY_PROFILE', 'ROLE', 'ACCESS_PROFILE', 'APPLICATION', 'WORKFLOW', 'FORM_DEFINITION', 'GOVERNANCE_GROUP',
  'SOD_POLICY', 'PASSWORD_POLICY', 'SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION', 'CUSTOM_CONNECTOR']);
/** Named like the source they belong to, alone or with something behind it: "HR" and "HR / ACCOUNT_AGGREGATION". */
const OF_SOURCE = new Set(['SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_MAPPING', 'SOURCE_SCHEDULE', 'MACHINE_SUBTYPE']);
const WITH_MORE = new Set(['SOURCE_SCHEDULE', 'MACHINE_SUBTYPE']);

const typeOf = (k: string): string => k.split('::')[0];
const nameOf = (k: string): string => k.split('::').slice(1).join('::');
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
/** A rule of either kind covers both: SailPoint calls them both a rule where an object names one. */
const fits = (rule: string, type: string): boolean => !rule || rule === type || (/RULE$/.test(rule) && /RULE$/.test(type));

/** What a rule makes of a name, or null when it says nothing about it. */
export function byRule(rule: NameRule, type: string, name: string, tenants: string[]): string | null {
  if (!fits(rule.type, type)) return null;
  const to = tenants.map((t) => rule.names[t]).find((x) => x !== undefined && x !== '');
  if (!to) return null;
  const at = rule.from.indexOf('*');
  if (at < 0) return same(rule.from, name) ? to : null;
  const head = rule.from.slice(0, at), tail = rule.from.slice(at + 1), low = name.toLowerCase();
  if (name.length <= head.length + tail.length || !low.startsWith(head.toLowerCase()) || !low.endsWith(tail.toLowerCase())) return null;
  return to.replace('*', () => name.slice(head.length, name.length - tail.length));
}

/** The rule that counts: a whole name before one with a *, a kind before every kind, a longer one before a shorter. */
const weight = (r: NameRule): number => (r.from.includes('*') ? 0 : 1000) + (r.type ? 500 : 0) + Math.min(r.from.length, 400);

const HERE = 'target';
export class Names {
  private readonly rules: NameRule[];
  private readonly seen = new Map<string, Renamed | null>();
  constructor(rules: NameRule[], private readonly pairs: NamePair[], private readonly tenants: string[], private readonly there?: Map<string, string>) {
    this.rules = [...rules].sort((a, b) => weight(b) - weight(a));
  }

  get any(): boolean { return this.rules.length > 0 || this.pairs.length > 0; }

  /** What an object of the sandbox is called in the target. `id`: its id in the sandbox. */
  of(type: string, name: string, id?: string): Renamed | null {
    if (!NAMEABLE.has(type) || !name) return null;
    const sig = `${type}|${name}|${id ?? ''}`;
    if (!this.seen.has(sig)) this.seen.set(sig, this.find(type, name, id));
    return this.seen.get(sig)!;
  }

  /** Every name asked for that is another one in the target, as rules of their own: what a later step needs to come to the same. */
  changes(): NameRule[] { return [...this.seen].flatMap(([sig, x]) => (x ? [{ type: sig.split('|')[0], from: x.from, names: { [HERE]: x.to } }] : [])); }

  private find(type: string, name: string, id?: string): Renamed | null {
    const plain = (x: string) => x.replace(/-/g, '').toLowerCase(), mine = this.pairs.filter((p) => fits(p.type, type));
    const pair = (id && mine.find((p) => p.fromId && plain(p.fromId) === plain(id))) || mine.find((p) => same(p.from, name) && (!id || !p.fromId));
    // The name it has there now, when the target has been read already. One that is gone is no pair any more.
    const to = pair ? (this.there ? this.there.get(plain(pair.toId)) : pair.to) : undefined;
    if (to) return to === name ? null : { from: name, to, why: 'pair' };
    for (const r of this.rules) { const x = byRule(r, type, name, this.tenants); if (x) return x === name ? null : { from: name, to: x, why: 'rule' }; }
    return null;
  }

  /** The key an object has in the target. */
  key(key: string, id?: string): string {
    if (key.startsWith('DELETE::')) return key;
    const type = typeOf(key), name = nameOf(key);
    if (OF_SOURCE.has(type)) {
      const cut = WITH_MORE.has(type) ? name.lastIndexOf(' / ') : -1, source = cut < 0 ? name : name.slice(0, cut), to = this.of('SOURCE', source)?.to;
      return to ? `${type}::${to}${cut < 0 ? '' : name.slice(cut)}` : key;
    }
    if (type === 'LIFECYCLE_STATE') {
      const cut = name.indexOf(' / '), to = cut < 0 ? undefined : this.of('IDENTITY_PROFILE', name.slice(0, cut))?.to;
      return to ? `${type}::${to}${name.slice(cut)}` : key;
    }
    const to = this.of(type, name, id)?.to;
    return to ? `${type}::${to}` : key;
  }
}

const RULE_FIELD = /rule$/i;
/** Texts SailPoint reads as a search: a name stands there in quotation marks. */
const SEARCHES = /(?:^|\.)(?:policyQuery|query|searchQuery|filter|filter\.\$|scope)$/i;
/** Kinds whose texts can be the name of an object and nothing else says so: a comparison in a workflow, a choice in a form. */
const SPEAKS = new Set(['WORKFLOW', 'FORM_DEFINITION', 'SOD_POLICY', 'TRIGGER_SUBSCRIPTION']);

export interface NamesApplied { bundle: ExportDoc; applied: AppliedSubstitution[]; renamed: { key: string; to: string; why: Renamed['why'] }[]; left: { key: string; path: string; name: string }[] }

/**
 * Gives the objects the names of the target, and everything in them that names another object. `left`: places that hold such a name inside
 * the code of a rule or a longer text. They are not touched, and said.
 */
export function applyNames(doc: ExportDoc, names: Names): NamesApplied {
  const applied: AppliedSubstitution[] = [], renamed: NamesApplied['renamed'] = [], left: NamesApplied['left'] = [];
  if (!names.any) return { bundle: doc, applied, renamed, left };
  // Names that change, for texts that don't say of which kind they are. A name two kinds share with different results is not guessed.
  const loose = new Map<string, string | null>();
  for (const it of doc.objects) collect(it.object, String(it.self?.type), (type, name, id) => {
    const to = names.of(type, name, id)?.to ?? name, had = loose.get(name);
    loose.set(name, had !== undefined && had !== to ? null : to);
  });
  for (const it of doc.objects) { const n = String(it.self?.name ?? ''), t = String(it.self?.type); if (NAMEABLE.has(t)) { const to = names.of(t, n, it.self?.id)?.to ?? n, had = loose.get(n); loose.set(n, had !== undefined && had !== to ? null : to); } }
  const changing = new Map([...loose].filter((x): x is [string, string] => x[1] !== null && x[1] !== x[0] && x[0].trim().length > 2));

  const objects = doc.objects.map((it: SpItem): SpItem => {
    const key = keyOf(it), type = typeOf(key), to = names.key(key, it.self?.id), at = (path: string, from: string, next: string): string => { if (from !== next) applied.push({ key: to, path, from, to: next, value: 'Name in the target' }); return next; };
    const is = (kind: string, name: unknown, id: unknown, path: string): unknown => (typeof name === 'string' ? at(path, name, names.of(kind, name, typeof id === 'string' ? id : undefined)?.to ?? name) : name);
    const walk = (n: any, path: string): any => {
      if (typeof n === 'string') return text(n, path);
      if (Array.isArray(n)) return n.map((x, i) => walk(x, `${path}[${i}]`));
      if (!n || typeof n !== 'object') return n;
      const t = typeof n.type === 'string' ? n.type : '', out: Record<string, any> = {};
      for (const [k, v] of Object.entries(n)) {
        const p = path ? `${path}.${k}` : k;
        if (k === 'name' && path && NAMEABLE.has(t)) out[k] = is(t, v, n.id, p);
        else if (k === 'name' && path && t === 'LIFECYCLE_STATE' && typeof v === 'string' && v.includes(' / ')) out[k] = nameOf(names.key(`LIFECYCLE_STATE::${v}`));
        else if (k === 'sourceName' || (k === 'applicationName' && SPEAKS.has(type))) out[k] = is('SOURCE', v, n.sourceId, p);
        else if (k === 'attributes' && t === 'reference' && typeof v === 'object' && v) out[k] = { ...walk(v, p), id: is('TRANSFORM', (v as any).id, undefined, `${p}.id`) };
        else if (k === 'attributes' && t === 'rule' && typeof v === 'object' && v) out[k] = { ...walk(v, p), name: is('RULE', (v as any).name, undefined, `${p}.name`) };
        else if (type === 'SOURCE' && path.startsWith('connectorAttributes') && RULE_FIELD.test(k) && typeof v === 'string') out[k] = is('CONNECTOR_RULE', v, undefined, p);
        else if (type === 'SOURCE' && /^nativeRules$/i.test(k) && Array.isArray(v)) out[k] = v.map((x, i) => is('CONNECTOR_RULE', x, undefined, `${p}[${i}]`));
        else if (type === 'SOURCE' && k === 'connectorName' && typeof v === 'string') { const tag = / \(tag: [^)]*\)$/.exec(v)?.[0] ?? ''; out[k] = `${is('CUSTOM_CONNECTOR', v.slice(0, v.length - tag.length), undefined, p)}${tag}`; }
        else if (type === 'CONNECTOR_FILE' && k === 'source' && typeof v === 'string') out[k] = is('SOURCE', v, undefined, p);
        else if (type === 'CUSTOM_CONNECTOR' && k === 'connector' && typeof v === 'string') out[k] = is('CUSTOM_CONNECTOR', v, undefined, p);
        else out[k] = walk(v, p);
      }
      return out;
    };
    const text = (v: string, path: string): string => {
      if (!changing.size || v.length < 3) return v;
      const whole = changing.get(v);
      if (whole !== undefined) { if (SPEAKS.has(type) && !/(?:^|\.)(?:name|description|label|title)$/i.test(path)) return at(path, v, whole); return v; }
      let out = v;
      if (SEARCHES.test(path)) for (const [from, next] of changing) out = out.split(JSON.stringify(from)).join(JSON.stringify(next));
      if (out !== v) at(path, v, out);
      if (path === 'name' || /(?:^|\.)description$/i.test(path)) return out;
      for (const [from] of changing) if (holds(out, from)) left.push({ key: to, path, name: from });
      return out;
    };
    const object: any = walk(it.object, '');
    // Files of Git name what they refer to a second time, and hold a source as SailPoint's API returns it.
    const more: Record<string, unknown> = {};
    if (Array.isArray(it.references)) more.references = (it.references as any[]).map((x) => ({ ...x, name: names.of(String(x?.type), String(x?.name ?? ''), x?.id)?.to ?? x?.name }));
    if (it.api) more.api = { ...applyNames({ objects: [{ self: it.self, object: it.api as any }] } as unknown as ExportDoc, names).bundle.objects[0].object };
    if (to === key) return { ...it, ...more, object };
    renamed.push({ key, to, why: names.of(type, String(it.self?.name ?? ''), it.self?.id)?.why ?? 'rule' });
    const name = nameOf(to);
    if (object && typeof object === 'object' && 'name' in object && !['LIFECYCLE_STATE'].includes(type)) object.name = name;
    return { ...it, ...more, was: it.was ?? key, self: { ...it.self, name }, object } as SpItem;
  });
  return { bundle: { ...doc, objects }, applied, renamed, left };
}

/** A name inside a longer text, as a word of its own. */
function holds(text: string, name: string): boolean {
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    if (!/[\p{L}\p{N}]/u.test(text[i - 1] ?? '') && !/[\p{L}\p{N}]/u.test(text[i + name.length] ?? '')) return true;
  }
  return false;
}

function collect(n: any, type: string, say: (type: string, name: string, id?: string) => void): void {
  if (Array.isArray(n)) { n.forEach((x) => collect(x, type, say)); return; }
  if (!n || typeof n !== 'object') return;
  if (typeof n.type === 'string' && NAMEABLE.has(n.type) && typeof n.name === 'string') say(n.type, n.name, n.id ? String(n.id) : undefined);
  if (typeof n.sourceName === 'string') say('SOURCE', n.sourceName, n.sourceId ? String(n.sourceId) : undefined);
  Object.values(n).forEach((x) => collect(x, type, say));
}

/** Two objects that would get one name, each named. */
export function clashes(doc: ExportDoc): { key: string; from: string[] }[] {
  const by = new Map<string, string[]>();
  for (const it of doc.objects) { const k = keyOf(it).toLowerCase(); by.set(k, [...(by.get(k) ?? []), it.was ?? keyOf(it)]); }
  return [...by].filter(([, l]) => new Set(l).size > 1).map(([, l]) => ({ key: keyOf(doc.objects.find((x) => l.includes(x.was ?? keyOf(x)))!), from: [...new Set(l)] }));
}

/** What a plan decided about names, kept with the deployment: the deploy itself reads sources of the sandbox once more. */
export const NAMES_FILE = 'names.json';
export interface NamesKept { map: NameRule[]; renamed: NamesApplied['renamed']; left: NamesApplied['left'] }
export const keptNames = (k: NamesKept | null | undefined): Names => new Names(k?.map ?? [], [], [HERE]);

/** Settings that name an object of the sandbox hold for it under its other name too. */
export function settingsNamed<T extends { tenant_values: { types: string[] }[]; secret_env: { key: string }[]; source_keeps: { sources: string[] } }>(x: T, renamed: NamesApplied['renamed']): T {
  if (!renamed.length) return x;
  const to = new Map(renamed.map((r) => [r.key.toLowerCase(), r.to])), more = (k: string): string[] => { const n = to.get(k.trim().toLowerCase()); return n && n !== k ? [k, n] : [k]; };
  return { ...x, tenant_values: x.tenant_values.map((v) => ({ ...v, types: v.types.flatMap(more) })), secret_env: x.secret_env.flatMap((e) => more(e.key).map((key) => ({ ...e, key }))),
    source_keeps: { ...x.source_keeps, sources: (x.source_keeps?.sources ?? []).flatMap((s) => more(`SOURCE::${s}`).map(nameOf)) } };
}

/** What somebody has to know about the names before approving. */
export function nameNotes(n: NamesApplied, there: ExportDoc, tenant: string): { blockers: string[]; cautions: { id: string; key: string; text: string }[] } {
  const has = new Set(there.objects.map((x) => keyOf(x).toLowerCase())), left = new Map<string, Set<string>>();
  for (const x of n.left) left.set(`${x.key}|${x.name}`, (left.get(`${x.key}|${x.name}`) ?? new Set()).add(x.path));
  return {
    blockers: clashes(n.bundle).map((c) => `${c.from.join(' and ')} would both become ${c.key} in ${tenant}. Change one of the names under Settings, Names per tenant, then plan again.`),
    cautions: [
      ...n.renamed.filter((r) => has.has(r.key.toLowerCase())).map((r) => ({ id: `name-twice:${r.to}`, key: r.to, text: `${r.key} is deployed as ${r.to}, and ${tenant} also has an object with the name ${nameOf(r.key)}. ${has.has(r.to.toLowerCase()) ? 'That one is left as it is.' : `${r.to} isn't there yet, so there will be two. If the one that is there is meant, rename it in ${tenant} first.`}` })),
      ...[...left].map(([k, paths]) => { const at = k.lastIndexOf('|'), key = k.slice(0, at), name = k.slice(at + 1); return { id: `name-in-text:${key}:${name}`, key, text: `${key} contains the name "${name}" in its text or code (${[...paths].slice(0, 3).join(', ')}${paths.size > 3 ? ` and ${paths.size - 3} more` : ''}). It has another name in ${tenant}. The app doesn't change text or code, so check it.` }; }),
    ],
  };
}

// ------------------------------------------------------------------------------------------------- remembered pairs

const fileOf = (dataDir: string): string => join(dataDir, 'name-pairs.json');
const MOST = 20_000;

export function readPairs(dataDir: string | null | undefined): Record<string, NamePair[]> {
  if (!dataDir) return {};
  const f = fileOf(dataDir);
  try { return existsSync(f) ? JSON.parse(readText(f)) : {}; } catch { return {}; }
}
export const pairsFor = (dataDir: string | null | undefined, tenant: string): NamePair[] => readPairs(dataDir)[tenant] ?? [];

/** Keeps which object of the sandbox became which one of the target. A newer pair of either of them takes the place of an older one. */
export function rememberPairs(dataDir: string, tenant: string, pairs: NamePair[]): void {
  if (!pairs.length) return;
  const all = readPairs(dataDir), ids = new Set(pairs.flatMap((p) => [`f${p.fromId}`, `t${p.toId}`]));
  all[tenant] = [...(all[tenant] ?? []).filter((p) => !(p.fromId && ids.has(`f${p.fromId}`)) && !ids.has(`t${p.toId}`)), ...pairs].slice(-MOST);
  makeDir(dataDir);
  writeAtomic(fileOf(dataDir), JSON.stringify(all));
}
export function forgetPair(dataDir: string, tenant: string, toId: string): void {
  const all = readPairs(dataDir);
  all[tenant] = (all[tenant] ?? []).filter((p) => p.toId !== toId);
  if (!all[tenant].length) delete all[tenant];
  makeDir(dataDir);
  writeAtomic(fileOf(dataDir), JSON.stringify(all));
}

/** The pairs of a deployment: what was sent, and what the target has under those names now. */
export function pairsOf(sent: ExportDoc, after: ExportDoc, at: string): NamePair[] {
  const there = new Map(after.objects.map((x) => [keyOf(x).toLowerCase(), x]));
  return sent.objects.flatMap((it) => {
    const key = keyOf(it), type = typeOf(key), now = there.get(key.toLowerCase());
    if (!NAMEABLE.has(type) || !now?.self?.id || !it.self?.id || now.self.id === it.self.id) return [];
    return [{ type, from: nameOf(it.was ?? key), fromId: String(it.self.id), to: nameOf(keyOf(now)), toId: String(now.self.id), at }];
  });
}
