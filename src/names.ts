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
import { ExportDoc, SpItem, isRunState, keyOf } from './spconfig';

/** One rule: a name, or a name with one * in it, and what it is called in each tenant or stage. `type` empty: every kind. */
export interface NameRule { type: string; from: string; names: Record<string, string> }
/** An object of the sandbox and the one of the target it was deployed as. */
export interface NamePair { type: string; from: string; fromId: string; to: string; toId: string; at: string; /** It was renamed before it was ever deployed from here, and only a name with a * says that the two are one: it is asked. */ guess?: boolean }
/** An object that goes by another name: why says where the name comes from. */
export interface Renamed { from: string; to: string; why: 'rule' | 'pair'; /** By a pattern: nobody wrote this very name down. */ guess?: boolean; /** What it was deployed as before is not in the target any more. */ gone?: NamePair }
/** What is known of the target once it has been read: names by id, and which of its rules are cloud rules. */
export interface There { ids: Map<string, string>; cloud: Set<string>; types: Set<string> }
export const thereOf = (doc: ExportDoc, types?: string[]): There => ({ ids: new Map(doc.objects.filter((x) => x.self?.id).map((x) => [plainId(x.self!.id!), String(x.self!.name)])), cloud: new Set(doc.objects.filter((x) => x.self?.type === 'RULE').map((x) => String(x.self!.name).toLowerCase())), types: new Set(types ?? doc.objects.map((x) => String(x.self?.type))) });
const plainId = (x: string): string => x.replace(/-/g, '').toLowerCase();

/** Kinds whose name people choose. The others are settings of a tenant, or named by SailPoint. */
export const NAMEABLE = new Set(['SOURCE', 'TRANSFORM', 'CONNECTOR_RULE', 'IDENTITY_PROFILE', 'ROLE', 'ACCESS_PROFILE', 'APPLICATION', 'WORKFLOW', 'FORM_DEFINITION', 'GOVERNANCE_GROUP',
  'SOD_POLICY', 'PASSWORD_POLICY', 'SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION', 'CUSTOM_CONNECTOR']);
/** Named like the source they belong to, alone or with something behind it: "HR" and "HR / ACCOUNT_AGGREGATION". */
export const OF_SOURCE = new Set(['SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_MAPPING', 'SOURCE_SCHEDULE', 'MACHINE_SUBTYPE']);
const WITH_MORE = new Set(['SOURCE_SCHEDULE', 'MACHINE_SUBTYPE']);

const typeOf = (k: string): string => k.split('::')[0];
const nameOf = (k: string): string => k.split('::').slice(1).join('::');
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
/** An object names a rule as RULE, whether it is a connector rule or a cloud rule. Only connector rules get another name. */
const kindOf = (type: string): string => (type === 'RULE' ? 'CONNECTOR_RULE' : type);

/** What a rule makes of a name, or null when it says nothing about it. */
export function byRule(rule: NameRule, type: string, name: string, tenants: string[]): string | null {
  if (rule.type && rule.type !== kindOf(type)) return null;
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
  /** `cloud`: cloud rules among the objects themselves, in small letters. SailPoint reviews those, so they keep their name. */
  constructor(rules: NameRule[], private readonly pairs: NamePair[], private readonly tenants: string[], private readonly there?: There, private readonly cloud: Set<string> = new Set()) {
    this.rules = [...rules].sort((a, b) => weight(b) - weight(a));
  }

  /** Every object of the place the deployment comes from, by kind. A text can name one that is not part of the deployment. Without a list of the sources, words that fit a name in Settings are looked at too. */
  all: Record<string, string[]> | null = null;
  /** Objects a text can name: the remembered ones, the ones named in full in Settings, and all others that get another name. `texts`: where to look when nobody knows the names. */
  nameable(texts: () => Iterable<string>): { type: string; name: string }[] {
    const out = this.pairs.map((p) => ({ type: p.type, name: p.from }));
    for (const r of this.rules) if (!r.from.includes('*')) for (const type of r.type ? [r.type] : ['SOURCE']) out.push({ type, name: r.from });
    const wild = this.rules.filter((r) => r.from.includes('*') && this.tenants.some((t) => r.names[t]));
    if (!wild.length) return out;
    if (this.all) { for (const [type, l] of Object.entries(this.all)) if (NAMEABLE.has(type)) for (const name of l) if (wild.some((r) => byRule(r, type, name, this.tenants))) out.push({ type, name }); if (this.all.SOURCE?.length) return out; }
    const plain = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const find = wild.map((r) => { const [head, tail] = r.from.split('*'); return { type: r.type || 'SOURCE', re: new RegExp(`(?<![\\p{L}\\p{N}_-])${plain(head)}[^\\s"'<>,;:(){}=&/]+?${plain(tail)}(?![\\p{L}\\p{N}_-])`, 'giu') }; });
    const seen = new Set<string>();
    for (const t of texts()) if (t.length > 2) for (const f of find) for (const m of t.matchAll(f.re)) if (!seen.has(`${f.type}|${m[0]}`)) { seen.add(`${f.type}|${m[0]}`); out.push({ type: f.type, name: m[0] }); }
    return out;
  }

  get any(): boolean { return this.rules.length > 0 || this.pairs.length > 0; }

  /** What an object of the sandbox is called in the target. `id`: its id in the sandbox. */
  of(type: string, name: string, id?: string): Renamed | null {
    if ((type !== 'RULE' && !NAMEABLE.has(type)) || !name) return null;
    if (type === 'RULE' && (this.cloud.has(name.toLowerCase()) || this.there?.cloud.has(name.toLowerCase()))) return null;
    const sig = `${type}|${name}|${id ?? ''}`;
    if (!this.seen.has(sig)) this.seen.set(sig, this.find(kindOf(type), name, id));
    return this.seen.get(sig)!;
  }

  /** Every name asked for that is another one in the target, as rules of their own: what a later step needs to come to the same. */
  changes(): NameRule[] { return [...this.seen].flatMap(([sig, x]) => (x ? [{ type: sig.split('|')[0], from: x.from, names: { [HERE]: x.to } }] : [])); }

  private find(type: string, name: string, id?: string): Renamed | null {
    const mine = this.pairs.filter((p) => p.type === type);
    const pair = (id && mine.find((p) => p.fromId && plainId(p.fromId) === plainId(id))) || mine.find((p) => same(p.from, name) && (!id || !p.fromId));
    // The name it has there now, when the target has been read already.
    const to = pair ? (this.there?.types.has(type) ? this.there.ids.get(plainId(pair.toId)) : pair.to) : undefined, gone = pair && !to ? { gone: pair } : {};
    if (to) return to === name ? null : { from: name, to, why: 'pair', ...(pair?.guess ? { guess: true } : {}) };
    for (const r of this.rules) { const x = byRule(r, type, name, this.tenants); if (x) return x === name ? null : { from: name, to: x, why: 'rule', ...(r.from.includes('*') ? { guess: true } : {}), ...gone }; }
    return null;
  }

  /** A cloud rule whose name a rule in Settings would change. */
  cloudWould(name: string): boolean { return this.rules.some((r) => { const x = byRule({ ...r, type: r.type }, 'CONNECTOR_RULE', name, this.tenants); return !!x && x !== name; }); }

  /** What this object was deployed as before, when that one is gone. */
  lost(type: string, name: string, id?: string): NamePair | null {
    if (!this.there?.types.has(type)) return null;
    const pair = this.pairs.find((p) => p.type === type && !!id && !!p.fromId && plainId(p.fromId) === plainId(id));
    return pair && !this.there.ids.has(plainId(pair.toId)) ? pair : null;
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
/** Where a search of SailPoint names a source or an identity profile. Another field with the same words, a department say, is something else. */
const NAMED_IN_SEARCH: [RegExp, string][] = [[/((?:\bsource\.name|\bsourceName)(?:\.exact)?\s*:\s*)"((?:[^"\\]|\\.)*)"/g, 'SOURCE'], [/((?:\bidentityProfile\.name)(?:\.exact)?\s*:\s*)"((?:[^"\\]|\\.)*)"/g, 'IDENTITY_PROFILE']];
/** Kinds where a text can be the name of an object, or a department that is called the same. Nobody but a person knows, so it is asked. */
const SPEAKS = new Set(['WORKFLOW', 'FORM_DEFINITION', 'SOD_POLICY', 'TRIGGER_SUBSCRIPTION']);

/** Something only a person can answer. link: an object that is there already is taken for this one. text: a text in a workflow or form. code: a name in code, which stays. */
export interface NameQuestion { id: string; kind: 'link' | 'text' | 'code' | 'technical'; key: string; path?: string; from: string; to: string; /** The name stands in a longer text: nobody else can tell, so it has to be answered. */ part?: boolean; answer?: NameAnswer; /** Who answered: a person, policy.json, or the target, which has it that way already. */ by?: string; /** Of a technical name: what is known of the target's. */ why?: 'other' | 'new' | 'not-in-log' | 'taken'; mayChange?: boolean }
export type NameAnswer = 'yes' | 'no';
export const questionId = (kind: string, key: string, path: string, name: string): string => [kind, key, path, name].join('|');

export interface NamesApplied { bundle: ExportDoc; applied: AppliedSubstitution[]; renamed: { key: string; to: string; why: Renamed['why']; guess?: boolean }[]; questions: NameQuestion[]; cloudKept: string[]; gone: { key: string; pair: NamePair }[] }

/**
 * Gives the objects the names of the target, and everything in them that names another object. A text that only happens to be the same words
 * is a question, answered under its id, and so is a name inside code.
 */
export function applyNames(doc: ExportDoc, names: Names, answers: Record<string, NameAnswer> = {}): NamesApplied {
  const applied: AppliedSubstitution[] = [], renamed: NamesApplied['renamed'] = [], questions: NameQuestion[] = [], cloudKept: string[] = [], gone: NamesApplied['gone'] = [];
  if (!names.any) return { bundle: doc, applied, renamed, questions, cloudKept, gone };
  // Names that change, for texts that don't say of which kind they are. A name two kinds share with different results is not guessed.
  const loose = new Map<string, string | null>();
  for (const it of doc.objects) collect(it.object, String(it.self?.type), (type, name, id) => {
    const to = names.of(type, name, id)?.to ?? name, had = loose.get(name);
    loose.set(name, had !== undefined && had !== to ? null : to);
  });
  for (const it of doc.objects) { const n = String(it.self?.name ?? ''), t = String(it.self?.type); if (NAMEABLE.has(t)) { const to = names.of(t, n, it.self?.id)?.to ?? n, had = loose.get(n); loose.set(n, had !== undefined && had !== to ? null : to); } }
  for (const { type, name } of names.nameable(function* () { for (const it of doc.objects) yield* textsOf(it.object).values(); })) if (!loose.has(name)) loose.set(name, names.of(type, name)?.to ?? name);
  const changing = new Map([...loose].filter((x): x is [string, string] => x[1] !== null && x[1] !== x[0] && x[0].trim().length > 2));

  const objects = doc.objects.map((it: SpItem): SpItem => {
    // What is deleted is chosen in the target, under the name it has there.
    if (keyOf(it).startsWith('DELETE::')) return it;
    const key = keyOf(it), type = typeOf(key), to = names.key(key, it.self?.id), at = (path: string, from: string, next: string): string => { if (from !== next) applied.push({ key: to, path, from, to: next, value: 'Name in the target' }); return next; };
    const is = (kind: string, name: unknown, id: unknown, path: string): unknown => (typeof name === 'string' ? at(path, name, names.of(kind, name, typeof id === 'string' ? id : undefined)?.to ?? name) : name);
    const walk = (n: any, path: string): any => {
      if (typeof n === 'string') return text(n, path);
      if (Array.isArray(n)) return n.map((x, i) => walk(x, `${path}[${i}]`));
      if (!n || typeof n !== 'object') return n;
      const t = typeof n.type === 'string' ? n.type : '', out: Record<string, any> = {};
      for (const [k, v] of Object.entries(n)) {
        const p = path ? `${path}.${k}` : k;
        // SailPoint's own notes, such as its last report on an identity profile, are not deployed: a name in them asks nobody anything.
        if (isRunState(k)) { out[k] = v; continue; }
        if (k === 'stringValue' && type === 'ROLE' && /source\.?_?name|^source$/i.test(String(n.key?.property ?? '').replace(/^attribute\./, ''))) out[k] = is('SOURCE', v, undefined, p);
        else if (k === 'name' && path && (NAMEABLE.has(t) || t === 'RULE')) out[k] = is(t, v, n.id, p);
        else if (k === 'name' && path && t === 'LIFECYCLE_STATE' && typeof v === 'string' && v.includes(' / ')) out[k] = nameOf(names.key(`LIFECYCLE_STATE::${v}`));
        else if (k === 'sourceName' || (k === 'applicationName' && SPEAKS.has(type))) out[k] = is('SOURCE', v, n.sourceId, p);
        else if (k === 'attributes' && t === 'reference' && typeof v === 'object' && v) out[k] = { ...walk({ ...v, id: undefined }, p), id: is('TRANSFORM', (v as any).id, undefined, `${p}.id`) };
        else if (k === 'attributes' && t === 'rule' && typeof v === 'object' && v) out[k] = { ...walk({ ...v, name: undefined }, p), name: is('RULE', (v as any).name, undefined, `${p}.name`) };
        else if (type === 'SOURCE' && path.startsWith('connectorAttributes') && RULE_FIELD.test(k) && typeof v === 'string') out[k] = is('CONNECTOR_RULE', v, undefined, p);
        else if (type === 'SOURCE' && /^nativeRules$/i.test(k) && Array.isArray(v)) out[k] = v.map((x, i) => is('CONNECTOR_RULE', x, undefined, `${p}[${i}]`));
        else if (type === 'SOURCE' && k === 'connectorName' && typeof v === 'string') { const tag = / \(tag: [^)]*\)$/.exec(v)?.[0] ?? ''; out[k] = `${is('CUSTOM_CONNECTOR', v.slice(0, v.length - tag.length), undefined, p)}${tag}`; }
        else if (type === 'SOURCE' && k === 'cloudDisplayName' && typeof v === 'string') out[k] = at(p, v, same(v, String(it.self?.name ?? '')) ? nameOf(to) : names.of('SOURCE', v)?.to ?? v);
        else if (type === 'SOURCE' && k === 'cloudIdentityProfileName') out[k] = is('IDENTITY_PROFILE', v, undefined, p);
        else if (type === 'CONNECTOR_FILE' && k === 'source' && typeof v === 'string') out[k] = is('SOURCE', v, undefined, p);
        else if (type === 'CUSTOM_CONNECTOR' && k === 'connector' && typeof v === 'string') out[k] = is('CUSTOM_CONNECTOR', v, undefined, p);
        else out[k] = walk(v, p);
      }
      return out;
    };
    const ask = (kind: 'text' | 'code', path: string, from: string, next: string, part: boolean): boolean => {
      const id = questionId(kind, to, path, from), answer = answers[id];
      questions.push({ id, kind, key: to, path, from, to: next, ...(kind === 'text' && part ? { part } : {}), ...(answer ? { answer } : {}) });
      return kind === 'text' && answer === 'yes';
    };
    const text = (v: string, path: string): string => {
      if (v.length < 3) return v;
      let out = v;
      for (const [re, kind] of NAMED_IN_SEARCH) if (v.includes('ame')) out = out.replace(re, (all, head: string, n: string) => { const x = names.of(kind, n)?.to; return x ? `${head}"${x}"` : all; });
      if (out !== v) at(path, v, out);
      if (path === 'name' || !changing.size || /(?:^|\.)(?:description|label|title)$/i.test(path)) return out;
      for (const [from, next] of changing) {
        // "HR PROD" has the name "HR" in it, and is the new name already.
        if (!places(out, from, next).length) continue;
        // A whole value is a question everywhere: a create profile or a transform can hold the name of a source as a plain text.
        const speaks = SPEAKS.has(type) || out === from;
        // With SailPoint's addition behind it, it is the technical name of a source, which is looked up by itself.
        if (technical(out, from)) continue;
        if (ask(speaks ? 'text' : 'code', path, from, next, out !== from)) out = at(path, out, swap(out, from, next));
      }
      return out;
    };
    const object: any = walk(it.object, '');
    const before = names.lost(type, String(it.self?.name ?? ''), it.self?.id);
    if (before) gone.push({ key: to, pair: before });
    if (type === 'RULE' && names.cloudWould(String(it.self?.name ?? ''))) cloudKept.push(key);
    // Files of Git name what they refer to a second time, and hold a source as SailPoint's API returns it.
    const more: Record<string, unknown> = {};
    if (Array.isArray(it.references)) more.references = (it.references as any[]).map((x) => ({ ...x, name: names.of(String(x?.type), String(x?.name ?? ''), x?.id)?.to ?? x?.name }));
    if (it.api) more.api = { ...applyNames({ objects: [{ self: it.self, object: it.api as any }] } as unknown as ExportDoc, names).bundle.objects[0].object };
    if (to === key) return { ...it, ...more, object };
    // What belongs to another object is called like that one, and is known when that one is.
    const mine = String(it.self?.name ?? ''), by = names.of(type, mine, it.self?.id) ?? (OF_SOURCE.has(type) ? names.of('SOURCE', WITH_MORE.has(type) ? mine.slice(0, mine.lastIndexOf(' / ')) : mine) : type === 'LIFECYCLE_STATE' ? names.of('IDENTITY_PROFILE', mine.split(' / ')[0]) : null);
    renamed.push({ key, to, why: by?.why ?? 'rule', ...(by?.guess ? { guess: true } : {}) });
    const name = nameOf(to);
    if (object && typeof object === 'object' && 'name' in object && !['LIFECYCLE_STATE'].includes(type)) object.name = name;
    return { ...it, ...more, was: it.was ?? key, self: { ...it.self, name }, object } as SpItem;
  });
  return { bundle: { ...doc, objects }, applied, renamed, questions, cloudKept, gone };
}

/** The way back: an object of a tenant under the name the sandbox has for it, for files of Git that are kept under the sandbox's names. */
export function backNames(rules: NameRule[], pairs: NamePair[], tenants: string[], doc: ExportDoc, gone: string[] = []): Names {
  const cloud = new Set(doc.objects.filter((x) => x.self?.type === 'RULE').map((x) => String(x.self!.name).toLowerCase())), ahead = new Names(rules, [], tenants), exact: NameRule[] = [];
  const turned = rules.flatMap((r) => { const to = tenants.map((t) => r.names[t]).find((x) => x); return to ? [{ type: r.type, from: to, names: { [HERE]: r.from } }] : []; });
  const one = (type: string, name: string, id?: string): void => {
    if (!NAMEABLE.has(type)) return;
    const pair = pairs.find((p) => p.type === type && (id ? plainId(p.toId) === plainId(id) : same(p.to, name)));
    const from = pair?.from ?? turned.map((r) => byRule(r, type, name, [HERE])).find((x) => x && ahead.of(type, x)?.to === name);
    if (from && from !== name) exact.push({ type, from: name, names: { [HERE]: from } });
  };
  doc.objects.forEach((x) => one(String(x.self?.type), String(x.self?.name ?? ''), x.self?.id));
  gone.forEach((k) => one(typeOf(k), nameOf(k)));
  return new Names(exact, [], [HERE], undefined, cloud);
}

/** Where a name stands in a text as a word of its own, and not as a part of the other name `next`. */
function places(text: string, name: string, next = ''): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + name.length)) if (!/[\p{L}\p{N}]/u.test(text[i - 1] ?? '') && !/[\p{L}\p{N}]/u.test(text[i + name.length] ?? '')) out.push(i);
  const at = next === name ? -1 : next.indexOf(name);
  return at < 0 ? out : out.filter((i) => i < at || !text.startsWith(next, i - at));
}
/** Every place where the name stands is part of a technical name. */
const technical = (text: string, name: string): boolean => { const l = places(text, name); return l.length > 0 && l.every((i) => /^ \[source(?:-[A-Za-z0-9]+)?\]/i.test(text.slice(i + name.length))); };
const holds = (text: string, name: string): boolean => places(text, name).length > 0;
const swap = (text: string, name: string, next: string): string => places(text, name, next).reverse().reduce((t, i) => `${t.slice(0, i)}${next}${t.slice(i + name.length)}`, text);

function collect(n: any, type: string, say: (type: string, name: string, id?: string) => void): void {
  if (Array.isArray(n)) { n.forEach((x) => collect(x, type, say)); return; }
  if (!n || typeof n !== 'object') return;
  if (typeof n.type === 'string' && (NAMEABLE.has(n.type) || n.type === 'RULE') && typeof n.name === 'string') say(n.type, n.name, n.id ? String(n.id) : undefined);
  if (typeof n.sourceName === 'string') say('SOURCE', n.sourceName, n.sourceId ? String(n.sourceId) : undefined);
  Object.values(n).forEach((x) => collect(x, type, say));
}

/**
 * Answers that the target gives itself: what stands at the same place there was deployed before, after somebody answered. So a question is
 * asked once, and a comparison of two tenants does not show a difference that is none.
 */
export function answeredThere(n: NamesApplied, there: ExportDoc): Record<string, NameAnswer> {
  const cur = new Map(there.objects.map((x) => [keyOf(x).toLowerCase(), x])), mine = new Map(n.bundle.objects.map((x) => [keyOf(x).toLowerCase(), x])), texts = new Map<string, Map<string, string>>(), out: Record<string, NameAnswer> = {};
  const at = (from: Map<string, SpItem>, side: string, key: string, path: string): string | undefined => {
    const k = `${side}${key.toLowerCase()}`;
    if (!texts.has(k)) texts.set(k, textsOf(from.get(key.toLowerCase())?.object));
    return texts.get(k)!.get(path);
  };
  for (const q of n.questions) {
    if (q.answer || !q.path) continue;
    const is = at(cur, 't', q.key, q.path);
    if (is === undefined) continue;
    if (q.kind === 'code') { if (is === at(mine, 's', q.key, q.path)) out[q.id] = 'yes'; } else if (q.kind === 'text') { if (places(is, q.from, q.to).length) out[q.id] = 'no'; else if (holds(is, q.to)) out[q.id] = 'yes'; }
  }
  return out;
}

/** Every text of an object by its path, as a question names it. */
export function textsOf(v: unknown, path = '', out = new Map<string, string>()): Map<string, string> {
  if (typeof v === 'string') out.set(path, v);
  else if (Array.isArray(v)) v.forEach((x, i) => textsOf(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) textsOf(x, path ? `${path}.${k}` : k, out);
  return out;
}

/** Two objects that would get one name, each named. */
export function clashes(doc: ExportDoc): { key: string; from: string[] }[] {
  const by = new Map<string, string[]>();
  for (const it of doc.objects) { const k = keyOf(it).toLowerCase(); by.set(k, [...(by.get(k) ?? []), it.was ?? keyOf(it)]); }
  return [...by].filter(([, l]) => new Set(l).size > 1).map(([, l]) => ({ key: keyOf(doc.objects.find((x) => l.includes(x.was ?? keyOf(x)))!), from: [...new Set(l)] }));
}

/** What a plan decided about names, kept with the deployment: the deploy itself reads sources of the sandbox once more. */
export const NAMES_FILE = 'names.json';
export interface NamesKept { map: NameRule[]; renamed: NamesApplied['renamed'] }
export const keptNames = (k: NamesKept | null | undefined): Names => new Names(k?.map ?? [], [], [HERE]);

/** Settings that name an object of the sandbox hold for it under its other name too. */
export function settingsNamed<T extends { tenant_values: { types: string[] }[]; secret_env: { key: string }[]; source_keeps: { sources: string[] } }>(x: T, renamed: NamesApplied['renamed']): T {
  if (!renamed.length) return x;
  const to = new Map(renamed.map((r) => [r.key.toLowerCase(), r.to])), more = (k: string): string[] => { const n = to.get(k.trim().toLowerCase()); return n && n !== k ? [k, n] : [k]; };
  return { ...x, tenant_values: x.tenant_values.map((v) => ({ ...v, types: v.types.flatMap(more) })), secret_env: x.secret_env.flatMap((e) => more(e.key).map((key) => ({ ...e, key }))),
    source_keeps: { ...x.source_keeps, sources: (x.source_keeps?.sources ?? []).flatMap((s) => more(`SOURCE::${s}`).map(nameOf)) } };
}

/** A value that a role compares with: wrong there, people lose the role. */
const inCriteria = (q: NameQuestion): boolean => q.key.startsWith('ROLE::') && /^membership\b/.test(q.path ?? '');

/** Sources that are created under a name another source there is shown under: its name was changed in SailPoint, or the other way round. */
export function shownAlready(bundle: ExportDoc, there: ExportDoc): { key: string; other: string; renamed: boolean }[] {
  const sources = there.objects.filter((x) => x.self?.type === 'SOURCE'), has = new Set(sources.map((x) => keyOf(x).toLowerCase()));
  return bundle.objects.filter((x) => x.self?.type === 'SOURCE' && !has.has(keyOf(x).toLowerCase())).flatMap((x) => {
    const other = sources.find((s) => same(String((s.object as any)?.connectorAttributes?.cloudDisplayName ?? ''), String(x.self!.name)));
    return other ? [{ key: keyOf(x), other: String(other.self!.name), renamed: !!x.was }] : [];
  });
}

export const textBlocker = (q: NameQuestion, tenant: string): string => `${q.key} has the name "${q.from}" in a text (${q.path}). In ${tenant} the name is "${q.to}". Should this text change too? Choose "Change it" or "Leave it".`;

export const codeBlocker = (q: NameQuestion, tenant: string): string => `The code of ${q.key} uses the name "${q.from}" (${q.path}). In ${tenant} the name is "${q.to}", so the code asks for a name that isn't there. The app does not change code. Correct the code, or confirm that it is right as it is.`;

/** What somebody has to know or answer about the names before the deploy. `touched`: what is created or changed. */
export function nameNotes(n: NamesApplied, there: ExportDoc, tenant: string, touched: Set<string>, answers: Record<string, NameAnswer> = {}, /** Every text has to be answered: one object gets another name in its own tenant. */ every = false): { blockers: string[]; cautions: { id: string; key: string; text: string }[]; questions: NameQuestion[] } {
  const has = new Set(there.objects.map((x) => keyOf(x).toLowerCase())), is = new Set([...touched].map((k) => k.toLowerCase()));
  const links: NameQuestion[] = n.renamed.filter((r) => r.guess && has.has(r.to.toLowerCase())).map((r) => { const id = questionId('link', r.to, '', nameOf(r.key)), answer = answers[id]; return { id, kind: 'link', key: r.to, from: nameOf(r.key), to: nameOf(r.to), ...(answer ? { answer } : {}) }; });
  const questions = [...links, ...n.questions.filter((q) => is.has(q.key.toLowerCase()))], open = (k: string) => questions.filter((q) => q.kind === k && q.answer !== 'yes');
  const shown = shownAlready(n.bundle, there), must = (q: NameQuestion): boolean => !q.answer && !inCriteria(q) && (every || !!q.part);
  return {
    questions,
    blockers: [
      ...clashes(n.bundle).map((c) => `${c.from.join(' and ')} would both be called ${c.key} in ${tenant}. Give one of them another name under Settings, Names per tenant, then plan again.`),
      ...open('link').map((q) => (q.answer === 'no' ? `You said that ${q.key} is a different object, so ${q.from} needs another name in ${tenant}. Choose one under Settings, Names per tenant, then plan again.`
        : `${q.key} already exists in ${tenant}, and this app did not create it. Is it the same object as ${q.from} in the sandbox? If yes, choose "Link it", and this deployment will change it. If no, choose another name under Settings, Names per tenant.`)),
      ...shown.filter((s) => s.renamed).map((s) => `${s.key} can't be created. In ${tenant} the source ${s.other} is already shown to people under that name. Choose another name under Settings, Names per tenant, or change the shown name of ${s.other} in SailPoint.`),
      ...open('text').filter((q) => q.answer !== 'no' && inCriteria(q)).map((q) => `${q.key} is given to people by a rule that has the name "${q.from}" in it (${q.path}). In ${tenant} the name is "${q.to}". If the rule keeps the old name, people can lose the role. Choose "Change it" or "Leave it".`),
      ...open('text').filter(must).map((q) => textBlocker(q, tenant)),
      ...open('code').map((q) => codeBlocker(q, tenant)),
    ],
    cautions: [
      ...n.renamed.filter((r) => r.why === 'rule' && !r.guess && NAMEABLE.has(typeOf(r.to)) && has.has(r.to.toLowerCase())).map((r) => ({ id: `name-links:${r.to}`, key: r.to, text: `Links to existing object ${r.to} in ${tenant}. This app did not create it. Settings says that it is the same object as ${nameOf(r.key)} in the sandbox, so this deployment changes it.` })),
      ...shown.filter((s) => !s.renamed).map((s) => ({ id: `source-shown:${s.key}`, key: s.key, text: `In ${tenant} the source ${s.other} is already shown to people under the name ${nameOf(s.key)}. After this deployment they will see two sources with the same name.` })),
      ...n.renamed.filter((r) => has.has(r.key.toLowerCase())).map((r) => ({ id: `name-twice:${r.to}`, key: r.to, text: `${tenant} already has an object with the sandbox name, ${nameOf(r.key)}. This deployment does not touch it and uses ${r.to}. ${has.has(r.to.toLowerCase()) ? '' : `${nameOf(r.to)} doesn't exist yet, so there will be two objects. If they are meant to be one, rename ${nameOf(r.key)} in ${tenant} first.`}`.trim() })),
      ...n.gone.map((g) => ({ id: `name-gone:${g.key}`, key: g.key, text: `${g.pair.type}::${g.pair.to} was deployed to ${tenant} on ${g.pair.at.slice(0, 10)}, but somebody has deleted it there since. ${has.has(g.key.toLowerCase()) ? `Another object has that name now, and this deployment uses it: ${g.key}.` : 'This deployment creates it again.'}` })),
      ...n.cloudKept.map((k) => ({ id: `name-cloud:${k}`, key: k, text: `${k} keeps its name. SailPoint treats a cloud rule with a new name as a new rule and would have to review it again.` })),
      ...[...new Set(open('text').filter((q) => q.answer !== 'no' && !inCriteria(q) && !must(q)).map((q) => q.key))].map((key) => { const l = open('text').filter((q) => q.key === key && q.answer !== 'no' && !must(q)); return { id: `name-text:${key}`, key, text: `${key} has the name ${[...new Set(l.map((q) => `"${q.from}"`))].slice(0, 3).join(', ')} in ${l.length === 1 ? 'a text' : `${l.length} texts`}. In ${tenant} ${l.length === 1 ? `the name is "${l[0].to}"` : 'the names are different'}. ${l.length === 1 ? 'The text stays' : 'The texts stay'} as in the sandbox unless you choose "Change it".` }; }),
    ],
  };
}

// ------------------------------------------------------------------------------------------------- remembered pairs

const fileOf = (dataDir: string): string => join(dataDir, 'name-pairs.json');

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
  all[tenant] = [...(all[tenant] ?? []).filter((p) => !(p.fromId && ids.has(`f${p.fromId}`)) && !ids.has(`t${p.toId}`)), ...pairs];
  makeDir(dataDir);
  writeAtomic(fileOf(dataDir), JSON.stringify(all));
}
/**
 * An object of a tenant has another name from now on: the pairs that hold it say so. One that was never deployed from here gets a pair, by the
 * name it had: otherwise the next deployment from the sandbox would not find it and make it a second time.
 */
export function renameInPairs(dataDir: string, tenant: string, id: string, name: string, had?: { type: string; name: string; rules: NameRule[]; tenants: string[]; at: string }): void {
  const all = readPairs(dataDir);
  if (!all[tenant]?.some((p) => plainId(p.toId) === plainId(id))) {
    if (!had || !NAMEABLE.has(had.type)) return;
    const ahead = new Names(had.rules, [], had.tenants), turned = had.rules.flatMap((r) => { const to = had.tenants.map((t) => r.names[t]).find((x) => x); return to ? [{ type: r.type, from: to, names: { [HERE]: r.from }, guess: r.from.includes('*') }] : []; }).sort((a, b) => weight(b) - weight(a));
    const by = turned.find((r) => { const x = byRule(r, had.type, had.name, [HERE]); return !!x && ahead.of(had.type, x)?.to === had.name; });
    rememberPairs(dataDir, tenant, [{ type: had.type, from: by ? byRule(by, had.type, had.name, [HERE])! : had.name, fromId: '', to: name, toId: id, at: had.at, ...(by?.guess ? { guess: true } : {}) }]);
    return;
  }
  all[tenant] = all[tenant].map((p) => (plainId(p.toId) === plainId(id) ? { ...p, to: name } : p));
  writeAtomic(fileOf(dataDir), JSON.stringify(all));
}
export function forgetPairs(dataDir: string, tenant: string, toIds: string[]): void {
  const all = readPairs(dataDir), out = new Set(toIds);
  if (!all[tenant]?.some((p) => out.has(p.toId))) return;
  all[tenant] = all[tenant].filter((p) => !out.has(p.toId));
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
