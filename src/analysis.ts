/**
 * Works out what a deployment does before it is deployed, for whatever object types it contains:
 *
 *  1. Dependencies   - every object the deployed objects point to must exist in production or in the
 *                      deployment; ID-only and ambiguous references are called out (Configuration Hub
 *                      may only find those at deploy time).
 *  2. Access impact  - roles and access profiles: who gains or loses them, counted on production's
 *                      identities with the same search ISC uses, and which test identities are among them.
 *  3. SoD impact     - who would newly violate a separation-of-duties policy.
 *  4. Workflows      - trigger and steps in plain words, with risky steps flagged (ISC can't dry-run).
 *  5. Lifecycle      - what each changed lifecycle state now does, and how many people are in it.
 *  6. Sources        - connection health before deploy, what changed in plain words, first-aggregation steps.
 *  8. Coverage       - for each deployed object, which checks ran and what couldn't be checked.
 *
 * (7, deleting objects a deployment added during rollback, is in cleanup.ts.)
 * Everything here only reads from the tenants.
 */
import type { Proof } from './proof';
import { fewOf, NamedPerson, nameThem, PeopleGroup } from './named';
import { AccountReader, sourcesOfRule, Who } from './accountrules';
import { wanted } from './impact';
import type { PeopleSample } from './impact';
import { Newcomers, rolesForNewcomers } from './newcomers';
import { scheduleInWords } from './schedulewords';
import { TYPE_LABELS, whyFails } from './words';
import { effectsOf, Reach, ReachInput, reachOf, workflowsStarted } from './reach';
import { CLOUD_CLUSTER } from './connectors';
import { ManagedClustersApi, SODViolationsApi, SearchApi } from 'sailpoint-api-client';
import { IscClient } from './client';
import { FieldChange } from './pipeline';
import { SourceCheck, Snapshot } from './sanity';
import { VOLATILE } from './secrets';
import { ExportDoc, SpItem, isVariable, keyOf } from './spconfig';
import { OWNER_PATH } from './owners';

// ---------------------------------------------------------------- types

export type Level = 'blocker' | 'high' | 'info';
export interface Finding {
  /** Which check said it. */
  id?: string;
  proof?: Proof;
  level: Level;
  key: string;
  message: string;
}

export interface AccessImpact {
  key: string;
  kind: 'ROLE' | 'ACCESS_PROFILE';
  change: 'new' | 'changed';
  predictable: boolean;
  note?: string;
  /** People who would get it (roles: newly matching the membership rules). */
  gained?: number;
  /** People who would lose it. */
  lost?: number;
  /** People who hold it today and get its changed contents. */
  holders?: number;
  /** Of those who gain or lose it: people SailPoint has a processing error for. Its roles don't reach them before that is solved. */
  inError?: number;
  sample: { gained: string[]; lost: string[] };
  canaries: { gained: string[]; lost: string[]; holders: string[] };
  accessAdded: string[];
  accessRemoved: string[];
  /** The source each added or removed entitlement belongs to, where the export says (key: ENTITLEMENT:name). */
  sources?: Record<string, string>;
  rules?: { before: string | null; after: string | null };
}

export interface SodImpact {
  policy: string;
  change: 'new' | 'changed' | 'existing';
  /** Tenant-wide count of identities that would violate it (only when the policy itself changes). */
  violatorsAfter?: number;
  newlyViolating?: number;
  /** newlyViolating is an estimate from access gains (tenant-wide check of an unchanged policy). */
  estimated?: boolean;
  sample: string[];
  canaries: string[];
}

/** SailPoint's own SoD prediction for a test identity's predicted new access. */
export interface SodPrediction {
  identity: string;
  policies: string[];
  /** Access that couldn't be predicted because it doesn't exist in the target yet. */
  skipped: string[];
}

export interface AnalysisOptions {
  /** Count who gains or loses access across the tenant (default on). */
  counts?: boolean;
  /** Also estimate new violations of unchanged SoD policies across the tenant. */
  sodTenant?: boolean;
  /** Ask SailPoint to predict SoD violations for test identities (default on). */
  predictSod?: boolean;
  /** Most searches the plan makes in the target (impact counts, owner and entitlement checks). */
  maxSearches?: number;
}

export interface WorkflowSummary {
  key: string;
  change: 'new' | 'changed';
  enabledBefore: boolean | null;
  enabledAfter: boolean;
  trigger: string;
  steps: { name: string; action: string; risky: boolean }[];
  notes: string[];
}

export interface LifecycleImpact {
  key: string;
  change: 'new' | 'changed';
  state: string;
  peopleInState: number | null;
  does: string[];
  changes: string[];
}

export interface SourceReview {
  key: string;
  change: 'new' | 'changed';
  connectionBefore: 'ok' | 'failing' | 'not yet created' | 'unknown';
  detail: string;
  areas: string[];
  notes: string[];
}

export interface Coverage {
  key: string;
  checks: string[];
  gaps: string[];
}

export interface Analysis {
  findings: Finding[];
  dependencies: { checked: number; missing: number; idOnly: number; ambiguous: number };
  access: AccessImpact[];
  sod: SodImpact[];
  workflows: WorkflowSummary[];
  lifecycle: LifecycleImpact[];
  sources: SourceReview[];
  coverage: Coverage[];
  /** Access changes on test identities that the plan predicts, so verification doesn't flag them. */
  expectedAccess: Record<string, string[]>;
  sodPredictions?: SodPrediction[];
  /** People who get another lifecycle state because their identity profile, or a transform it uses, changes. */
  stateMoves?: { profile: string; people: number; /** The highest number it can be, when only some were looked at. */ most?: number }[];
  /** Whom each object of the deployment touches, whatever its kind. */
  reach?: Reach[];
  /** Roles that other values of people alone take or give. `about`: worked out from some of the people. */
  roleMoves?: { role: string; lose: number; gain: number; about: boolean }[];
}

export interface AnalysisInput {
  /** Takes the people the plan's numbers are about, by name. */
  onPeople?: (groups: PeopleGroup[]) => void;
  /** Says what the plan is doing, for whoever waits for it. */
  say?: (s: string) => void;
  /** Sources whose passwords go with the deployment, all of them. */
  secretsPassedOn?: string[];
  bundle: ExportDoc;
  target: ExportDoc;
  adds: string[];
  modifies: Record<string, FieldChange[]>;
  canaries: Snapshot;
  sourcesBefore: SourceCheck[];
  previewedProfiles: string[];
  options?: AnalysisOptions;
  /** Ids planning already matched in the target. */
  matched?: string[];
  /** People of each identity profile whose values change, picked at random. */
  samples?: Record<string, PeopleSample | undefined>;
  /** What is lost with each object that is deleted. */
  lost?: { key: string; effect?: string }[];
}

/** Who newly gets which access, as a search query (for tenant-wide SoD estimates). */
interface Gainer {
  query: string;
  adds: string[];
}

// ---------------------------------------------------------------- search helpers

const q = (v: string): string => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/**
 * An attribute that has this value, whole and in any capitals, as SailPoint compares it in the rule of a role. The plain search finds single
 * words: "office" would also find "idm office", and the beginning of a value with a hyphen or a space in it would find nobody.
 */
const pattern = (v: string): string => [...String(v)].map((c) => {
  const [a, b] = [c.toLowerCase(), c.toUpperCase()];
  return a !== b && a.length === 1 && b.length === 1 ? `[${a}${b}]` : c.replace(/[.?+*|{}[\]()"\\#@&<>~/^$!:=,'%`-]/, '\\$&');
}).join('');
const whole = (prop: string, v: string, before = '', after = ''): string => `attributes.${prop}.exact:/${before}${pattern(v)}${after}/`;
const SAMPLE = Number(process.env.ISCDM_IMPACT_SAMPLE ?? '10');
/** Names looked up together in one search (each query stays well under SailPoint's length limit). */
const NAMES_PER_SEARCH = 40;

/** Thrown when a plan has used its searches; the section it stops is reported as not counted. */
export class OutOfSearches extends Error {
  constructor() { super('This plan used all the searches it may make.'); this.name = 'OutOfSearches'; }
}

export class Searcher {
  lookups = 0;
  /** Most searches this plan may make (Settings: "Most searches in one plan"). */
  budget = Infinity;
  /** What wasn't counted because the searches ran out. */
  skipped: string[] = [];
  /** People to be named once everything is counted. */
  readonly groups: PeopleGroup[] = [];
  /** Notes a group of people with the search that finds them. */
  group(key: string, what: string, total: number | null | undefined, query: string | null | undefined, people: NamedPerson[] = [], lookedAt?: { some: number; all: number }): void {
    if (total && (query || people.length) && !this.groups.some((g) => g.key === key && g.what === what)) this.groups.push({ key, what, total, ...(query ? { query } : {}), ...(lookedAt && lookedAt.all > lookedAt.some ? { lookedAt } : {}), people });
  }
  /** Of the entitlements counted by name: how many of that name each source has. */
  readonly onSource = new Map<string, Map<string, number>>();
  constructor(readonly client: IscClient) {}

  left(): number {
    return this.budget - this.lookups;
  }

  /**
   * How many objects carry each name, with one search for many names at a time instead of one per name. Names are
   * matched whole, ignoring case, and every page is read, so nothing is undercounted.
   */
  async countNames(names: string[], index: 'identities' | 'entitlements'): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const fields = index === 'identities' ? ['name', 'displayName'] : ['name'];
    const original = new Map(names.map((n) => [n.toLowerCase(), n]));
    // Exactly this name first. SailPoint's plain search also finds every longer name that holds the words, so it is only asked for
    // what is written with other capitals.
    const seen = new Set<string>();
    for (const exact of ['.exact', '']) {
      const todo = [...original.keys()].filter((n) => !out.get(n));
      for (let i = 0; i < todo.length; i += NAMES_PER_SEARCH) {
        const part = todo.slice(i, i + NAMES_PER_SEARCH);
        const query = part.flatMap((n) => fields.map((f) => `${f}${exact}:${q(original.get(n)!)}`)).join(' OR ');
        let offset = 0, size = 0;
        do {
          if (this.left() < 1) return out;
          this.lookups++;
          const api = this.client.api(SearchApi);
          const hits = ((await this.client.call('Search', () =>
            api.searchPostV1({ search: { indices: [index], query: { query }, sort: ['id'] } as any, limit: 250, offset }))) ?? []) as any[];
          size = hits.length;
          offset += size;
          for (const h of hits) {
            if (seen.has(String(h?.id))) continue;
            const mine = new Set(fields.map((f) => String(h?.[f] ?? '').toLowerCase()).filter((v) => part.includes(v)));
            if (mine.size) seen.add(String(h?.id));
            for (const n of mine) {
              out.set(n, (out.get(n) ?? 0) + 1);
              if (index !== 'entitlements') continue;
              const per = this.onSource.get(n) ?? new Map<string, number>(), src = String(h?.source?.name ?? '').toLowerCase();
              this.onSource.set(n, per.set(src, (per.get(src) ?? 0) + 1));
            }
          }
          // SailPoint gives at most 10,000 results of one search.
        } while (size >= 250 && offset < (exact ? 10_000 : 1000));
        for (const n of part) if (!out.has(n)) out.set(n, 0);
      }
    }
    return out;
  }

  async count(query: string, index = 'identities'): Promise<number> {
    if (this.left() < 1) throw new OutOfSearches();
    this.lookups++;
    const api = this.client.api(SearchApi);
    const r = await this.client.callResponse('Search count', () =>
      api.searchCountV1({ search: { indices: [index], query: { query } } as any }));
    const n = Number((r.headers as any)?.['x-total-count'] ?? (r.headers as any)?.['X-Total-Count']);
    return Number.isFinite(n) ? n : 0;
  }

  /** Accounts on a source, also those that belong to nobody: the search knows only people. */
  async accounts(sourceId: string): Promise<number | null> {
    if (this.accountsOf.has(sourceId)) return this.accountsOf.get(sourceId)!;
    if (!sourceId || this.left() < 1) return null;
    this.lookups++;
    const r = await this.client.request('Count accounts', 'GET', '/accounts/v1', { params: { filters: `sourceId eq "${sourceId}"`, limit: 1, count: true } }).catch(() => null);
    const v = (r?.headers as any)?.['x-total-count'] ?? (r?.headers as any)?.['X-Total-Count'];
    const n = v === undefined || v === '' ? null : Number(v);
    this.accountsOf.set(sourceId, n);
    return n;
  }
  /** Some accounts of a source with their values. */
  async someAccounts(sourceId: string, most: number, not: Set<string> = new Set()): Promise<Record<string, unknown>[]> {
    if (!sourceId || this.left() < 1) return [];
    this.lookups++;
    const r = await this.client.request<any[]>('Read some accounts', 'GET', '/accounts/v1', { params: { filters: `sourceId eq "${sourceId}"`, limit: most, detailLevel: 'FULL' } }).catch(() => null);
    return (Array.isArray(r?.data) ? r!.data : []).filter((x: any) => !not.has(String(x?.identityId ?? x?.identity?.id ?? ''))).map((x: any) => (x?.attributes ?? {}) as Record<string, unknown>);
  }
  private readonly accountsOf = new Map<string, number | null>();

  async find(query: string, limit = SAMPLE, index = 'identities'): Promise<{ id: string; name: string }[]> {
    if (this.left() < 1) throw new OutOfSearches();
    this.lookups++;
    const api = this.client.api(SearchApi);
    const hits = ((await this.client.call('Search', () =>
      api.searchPostV1({ search: { indices: [index], query: { query } } as any, limit }))) ?? []) as any[];
    return hits.map((h) => ({ id: String(h.id), name: String(h.displayName ?? h.name ?? h.id) }));
  }
}

const accessQuery = (type: string, name: string): string => `@access(type:${type} AND name.exact:${q(name)})`;
const canaryFilter = (ids: string[]): string => `(${ids.map((id) => `id:${q(id)}`).join(' OR ')})`;

// ---------------------------------------------------------------- helpers

const typeOf = (key: string): string => key.split('::')[0];
const nameOf = (key: string): string => key.split('::').slice(1).join('::');
const byKey = (doc: ExportDoc): Map<string, SpItem> => new Map(doc.objects.map((o) => [keyOf(o), o]));
const refNames = (list: any): string[] => (Array.isArray(list) ? list : []).map((x) => String(x?.name ?? x?.id ?? '')).filter(Boolean).sort();
const minus = (a: string[], b: string[]): string[] => a.filter((x) => !b.includes(x));
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- 1. dependencies

/** SPConfig object types a reference can point to, checked against the exports. */
export const EXPORT_REF_TYPES: Record<string, string[]> = {
  SOURCE: ['SOURCE'], RULE: ['RULE', 'CONNECTOR_RULE'], CONNECTOR_RULE: ['CONNECTOR_RULE', 'RULE'],
  ACCESS_PROFILE: ['ACCESS_PROFILE'], ROLE: ['ROLE'], IDENTITY_PROFILE: ['IDENTITY_PROFILE'],
  TRANSFORM: ['TRANSFORM'], GOVERNANCE_GROUP: ['GOVERNANCE_GROUP'], WORKFLOW: ['WORKFLOW'],
  FORM_DEFINITION: ['FORM_DEFINITION'], LIFECYCLE_STATE: ['LIFECYCLE_STATE'], SOD_POLICY: ['SOD_POLICY'],
  NOTIFICATION_TEMPLATE: ['NOTIFICATION_TEMPLATE'], PASSWORD_POLICY: ['PASSWORD_POLICY'],
};
/** Reference types that live in production data rather than configuration, checked with live lookups. */
const LIVE_REF_TYPES = new Set(['IDENTITY', 'ENTITLEMENT', 'CLUSTER']);

export interface Ref {
  from: string;
  path: string;
  type: string;
  name?: string;
  id?: string;
  /** Named inside a transform, by name only: a source it reads from, or a rule it runs. */
  inTransform?: boolean;
  /** A setting that looks like the name of a rule, but isn't one of those known to be. */
  perhaps?: boolean;
}

/** Settings of a connection that hold the name of a connector rule: buildMapRule, jdbcProvisionRule, the before and after rule of an operation. */
const RULE_SETTING = /rule$/i;
const KNOWN_RULE_SETTING = /(?:map|maps|provision|create|modify|delete|enable|disable|unlock|before|after|operation|iteration|iterate|object|customi[sz]ation|response|aggregation)rule$/i;
const NATIVE_RULES = /^nativeRules$/i;
const ruleName = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 128 && !/[\r\n{};]/.test(v) && !/^(?:true|false|yes|no|none|null|\d+)$/i.test(v.trim());

/** Which sources run a connector rule: those that name it in their connection settings. */
export function sourcesRunning(name: string, items: SpItem[]): string[] {
  const has = (n: any): boolean => (Array.isArray(n) ? n.some(has) : !!n && typeof n === 'object' && Object.entries(n).some(([k, v]) => (RULE_SETTING.test(k) && v === name) || (NATIVE_RULES.test(k) && Array.isArray(v) && v.includes(name)) || has(v)));
  return items.filter((x) => x.self?.type === 'SOURCE' && has((x.object as any)?.connectorAttributes)).map((x) => String(x.self?.name)).sort();
}

const BACK_REFS = new Set(['self', 'usedBy', 'usedByList']);

/**
 * Identities the target's own configuration already points to (owners and the like), by name. SailPoint's
 * identity search doesn't index every identity that can own objects, so these are checked before searching.
 */
export function knownIdentities(objects: SpItem[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (n: any): void => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    if (n.type === 'IDENTITY' && typeof n.id === 'string' && typeof n.name === 'string' && n.name) out.set(n.name, n.id);
    for (const v of Object.values(n)) walk(v);
  };
  for (const o of objects) walk(o.object);
  return out;
}

export function collectRefs(key: string, node: any, path: string, out: Ref[]): void {
  if (Array.isArray(node)) {
    node.forEach((v, i) => collectRefs(key, v, `${path}[${i}]`, out));
    return;
  }
  if (!node || typeof node !== 'object') return;
  const t = typeof node.type === 'string' ? node.type : '';
  // Transforms used by name: {"type": "reference", "attributes": {"id": "<transform name>"}}
  if (t === 'reference' && typeof node.attributes?.id === 'string') {
    out.push({ from: key, path, type: 'TRANSFORM', name: node.attributes.id });
  } else if (t === 'accountAttribute' && typeof node.attributes?.sourceName === 'string' && node.attributes.sourceName) {
    out.push({ from: key, path, type: 'SOURCE', name: node.attributes.sourceName, inTransform: true });
  } else if (t === 'rule' && typeof node.attributes?.name === 'string' && node.attributes.name) {
    out.push({ from: key, path, type: 'RULE', name: node.attributes.name, inTransform: true });
  } else if (path && t && t === t.toUpperCase() && (EXPORT_REF_TYPES[t] || LIVE_REF_TYPES.has(t)) && (node.id || node.name) && !isVariable(node.name ?? node.id)) {
    out.push({ from: key, path, type: t, name: node.name ? String(node.name) : undefined, id: node.id ? String(node.id) : undefined });
  }
  for (const [k, v] of Object.entries(node)) {
    // "self" is the object itself; "usedBy" lists the objects that use this one (back-references, not needs).
    if (BACK_REFS.has(k)) continue;
    if (key.startsWith('SOURCE::') && path.startsWith('connectorAttributes') && RULE_SETTING.test(k) && ruleName(v)) out.push({ from: key, path: `${path}.${k}`, type: 'RULE', name: v, ...(KNOWN_RULE_SETTING.test(k) ? {} : { perhaps: true }) });
    // Active Directory, Entra ID and SharePoint keep the rules that run before and after a change in a list of names.
    if (key.startsWith('SOURCE::') && path.startsWith('connectorAttributes') && NATIVE_RULES.test(k) && Array.isArray(v)) v.filter(ruleName).forEach((name, i) => out.push({ from: key, path: `${path}.${k}[${i}]`, type: 'RULE', name }));
    collectRefs(key, v, path ? `${path}.${k}` : k, out);
  }
}

/** True when some object in the target refers to this type and name, so it exists there even if not exported. */
export function usedInTarget(target: ExportDoc, type: string, name: string): boolean {
  const cache = usedCache.get(target) ?? (() => {
    const refs: Ref[] = [];
    for (const it of target.objects) collectRefs(keyOf(it), it.object ?? {}, '', refs);
    const set = new Set(refs.filter((x) => x.name).map((x) => `${x.type}::${x.name}`));
    usedCache.set(target, set);
    return set;
  })();
  return cache.has(`${type}::${name}`);
}
const usedCache = new WeakMap<ExportDoc, Set<string>>();

/** The same name but for capitals and spaces: nearly always meant to be the same thing. */
export const loosely = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').replace(/::\s/g, '::').trim().toLowerCase();
export const differs = (a: string, b: string): string => (a.toLowerCase() === b.toLowerCase() ? 'the capitals differ' : a.replace(/\s/g, '') === b.replace(/\s/g, '') ? 'the spaces differ' : loosely(a) === loosely(b) && a.normalize('NFKD').replace(/\p{M}/gu, '') === b.normalize('NFKD').replace(/\p{M}/gu, '') ? 'the accents differ' : 'capitals, accents or spaces differ');

/** Objects a deployment would create although the target has nearly the same name: one more beside it is hardly ever meant. */
export function nearlyThere(adds: string[], target: ExportDoc): { id: string; key: string; text: string }[] {
  const there = new Map(target.objects.map((x) => [loosely(keyOf(x)), keyOf(x)]));
  return adds.flatMap((key) => {
    const other = key.startsWith('DELETE::') ? undefined : there.get(loosely(key));
    return other && other !== key ? [{ id: `nearly-there:${key}`, key, text: `${key} is new in the target, but "${nameOf(other)}" is there already (${differs(nameOf(key), nameOf(other))}). After this deployment there are two${/capitals/.test(differs(nameOf(key), nameOf(other))) ? ', and the app can no longer change or delete either of them' : ''}. If they are the same object, give both the same name and plan again.` }] : [];
  });
}

/** The same, when it came after the approval: whoever approved didn't see it, so it is said what happened. */
export function cameLater(key: string, text: string, tenant: string): string | null {
  const m = /but "(.+?)" is there already \(the (capitals|spaces|accents) differ\)/.exec(text), t = (TYPE_LABELS[key.split('::')[0]] ?? 'Object').toLowerCase().replace(/^sod/, 'SoD');
  if (!m) return null;
  return `After the approval, somebody created or renamed ${/^[aeiou]/.test(t) ? 'an' : 'a'} ${t} in ${tenant}: it is now called "${m[1]}". This deployment would create "${nameOf(key)}" next to it. There would be two whose names differ only in ${m[2] === 'capitals' ? 'capital letters' : m[2]}. If it is the same one, use the same name in both tenants and plan again. If you want two, plan again and say so in the note.`;
}

/** What an object is made of, without what names it: two with the same are one that was renamed, or a copy. */
function madeOf(it: SpItem): string | null {
  const name = String(it.self?.name ?? '');
  const own = new Set(['id', 'name', 'displayName', 'description', 'created', 'modified', 'technicalName', 'creator', 'modifiedBy', 'createdBy', 'enabled', 'priority', 'connectorAttributes.cloudDisplayName']);
  let parts = 0;
  const clean = (v: any, path: string): any => {
    if (Array.isArray(v)) return v.map((x) => clean(x, path));
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).filter(([k, x]) => !own.has(path ? `${path}.${k}` : k) && k !== 'id' && x !== null && x !== undefined && x !== '' && !VOLATILE.has(k)).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, clean(x, path ? `${path}.${k}` : k)]));
    }
    // Two groups with one owner are not one group.
    if (!/^owner(Ref)?\b/.test(path)) parts++;
    return typeof v === 'string' && name.length > 3 ? v.split(name).join('<name>') : v;
  };
  const text = JSON.stringify(clean(it.object ?? {}, ''));
  // Two empty roles are alike, and mean nothing.
  return parts >= 4 && text.length > 80 ? `${it.self?.type}|${text}` : null;
}

/** Objects a deployment would create that are the same, but for the name, as one the target has and this deployment doesn't: renamed, most likely. */
export function looksRenamed(adds: string[], bundle: ExportDoc, target: ExportDoc): { id: string; key: string; text: string }[] {
  const coming = new Set(bundle.objects.map(keyOf)), isNew = new Set(adds);
  const there = new Map<string, string[]>();
  for (const it of target.objects.filter((x) => !coming.has(keyOf(x)))) { const m = madeOf(it); if (m) there.set(m, [...(there.get(m) ?? []), keyOf(it)]); }
  if (!there.size) return [];
  return bundle.objects.filter((it) => isNew.has(keyOf(it))).flatMap((it) => {
    const key = keyOf(it), m = madeOf(it), same = m ? there.get(m) ?? [] : [];
    // Several alike say nothing about which one it was.
    if (same.length !== 1 || loosely(same[0]) === loosely(key)) return [];
    return [{ id: `renamed:${key}`, key, text: `${key} is not in the target. "${nameOf(same[0])}" is there with the same content. This deployment creates a second one. If somebody renamed it, give both the same name and plan again.` }];
  });
}

/** Where in the object it is named, when that is not the object itself. */
const at = (r: Ref): string => (r.path ? ` (${r.path})` : '');

async function checkDependencies(inp: AnalysisInput, s: Searcher, client: IscClient, findings: Finding[]) {
  const touched = new Set([...inp.adds, ...Object.keys(inp.modifies)]);
  const bundleKeys = new Set(inp.bundle.objects.map(keyOf));
  const targetKeys = new Set(inp.target.objects.map(keyOf));
  const targetIdentities = knownIdentities(inp.target.objects);
  const newSources = new Set(inp.adds.filter((k) => typeOf(k) === 'SOURCE').map(nameOf));
  const refs: Ref[] = [];
  for (const it of inp.bundle.objects) if (touched.has(keyOf(it))) collectRefs(keyOf(it), it.object ?? {}, '', refs);
  const matched = new Set(inp.matched ?? []);
  for (let i = refs.length - 1; i >= 0; i--) if (refs[i].id && matched.has(refs[i].id!)) refs.splice(i, 1);

  const stats = { checked: 0, missing: 0, idOnly: 0, ambiguous: 0 };
  // Rules SailPoint leaves out of what it gives to the app: said once for each object that uses them.
  const hidden = new Map<string, Set<string>>();
  // Owners and entitlements are looked up in production together, a few searches for all of them.
  const wanted = (type: string) => [...new Set(refs.filter((r) => r.type === type && r.name && !(type === 'IDENTITY' && targetIdentities.has(r.name))).map((r) => r.name!))];
  const people = await s.countNames(wanted('IDENTITY'), 'identities');
  const ents = await s.countNames(wanted('ENTITLEMENT'), 'entitlements');
  /** A rule SailPoint reviews and installs, and nobody else can make: a source names it outside its connector's own settings. */
  const cloudRule = (r: Ref): boolean => r.type === 'RULE' && r.from.startsWith('SOURCE::') && !r.path.startsWith('connectorAttributes');
  const kind = (r: Ref): string => (r.type === 'RULE' ? (cloudRule(r) ? 'cloud rule' : 'rule') : (TYPE_LABELS[r.type] ?? r.type.toLowerCase().replace(/_/g, ' ')).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()));
  const seen = new Set<string>();
  let clusters: Set<string> | null = null;
  for (const r of refs) {
    const sig = `${r.from}|${r.type}|${r.name ?? ''}|${r.id ?? ''}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    stats.checked++;
    if (!r.name) {
      stats.idOnly++;
      findings.push({ id: 'f-id-only', level: 'high', key: r.from, message: `${r.path} names ${/^[aeiou]/.test(kind(r)) ? 'an' : 'a'} ${kind(r)} only by its id (${r.id}). An id is different in every tenant, so there it means nothing. Add the name of the object.` });
      continue;
    }
    if (EXPORT_REF_TYPES[r.type]) {
      const ok = EXPORT_REF_TYPES[r.type].some((t) => bundleKeys.has(`${t}::${r.name}`) || targetKeys.has(`${t}::${r.name}`));
      const spelled = ok ? undefined : [...targetKeys, ...bundleKeys].find((k) => EXPORT_REF_TYPES[r.type].some((t) => loosely(k) === loosely(`${t}::${r.name}`)));
      if (spelled) {
        stats.missing++;
        findings.push({ level: 'blocker', key: r.from, message: `Names the ${kind(r)} "${r.name}"${at(r)}, but it is called "${nameOf(spelled)}" ${targetKeys.has(spelled) ? 'in production' : 'in this deployment'}: ${differs(r.name, nameOf(spelled))}, so they are two different names. Use exactly the same name in both, then plan again.` });
        continue;
      }
      if (!ok && r.inTransform && r.type === 'RULE') {
        // SailPoint's own rule for generated values is in every tenant and in no export.
        if (r.name !== 'Cloud Services Deployment Utility') hidden.set(r.from, new Set([...(hidden.get(r.from) ?? []), r.name]));
        continue;
      }
      if (!ok && r.inTransform && usedInTarget(inp.target, r.type, r.name)) {
        findings.push({ id: 'f-no-source', level: 'high', key: r.from, message: `Uses the source "${r.name}"${at(r)}, and there is no such source. The value stays empty until it is there.` });
        continue;
      }
      if (!ok && usedInTarget(inp.target, r.type, r.name)) {
        // SailPoint leaves some rules out of exports. Objects already in the target use this one, so it is there.
        findings.push({ level: 'info', key: r.from, message: `${r.type} "${r.name}" isn't in either tenant's export, but objects already in the target use it, so it exists there (SailPoint leaves some rules out of exports).` });
        continue;
      }
      if (!ok && r.perhaps) {
        findings.push({ id: 's-rule-name', level: 'high', key: r.from, message: `"${r.name}"${at(r)} is no name of a rule there. If a rule is meant, add it to the deployment.` });
        continue;
      }
      if (!ok) {
        stats.missing++;
        findings.push({ level: 'blocker', key: r.from, message: `Needs the ${kind(r)} "${r.name}"${at(r)}, which is not in production and not in this deployment. ${cloudRule(r) ? 'SailPoint must install this cloud rule in production. Ask SailPoint Support, then plan again.' : 'Add it to the deployment, or create it in production first.'}` });
      }
      continue;
    }
    if (r.type === 'IDENTITY') {
      if (targetIdentities.has(r.name)) continue;
      const n = people.get(r.name.toLowerCase());
      if (n === undefined) { s.skipped.push(`identity "${r.name}"`); continue; }
      if (n === 0) {
        stats.missing++;
        findings.push({ level: 'blocker', key: r.from, message: `Needs identity "${r.name}"${at(r)}, who doesn't exist in production. ${OWNER_PATH.test(r.path) ? 'Change the owner' : 'Take the person off the object'} or create the identity first.` });
      }
    } else if (r.type === 'ENTITLEMENT') {
      const n = ents.get(r.name.toLowerCase());
      if (n === undefined) { s.skipped.push(`entitlement "${r.name}"`); continue; }
      const owner = inp.bundle.objects.find((o) => keyOf(o) === r.from)?.object?.source?.name;
      // Its own source comes with this deployment: one of the same name on another source is not the one.
      if (n === 0 || (owner && newSources.has(String(owner)))) {
        stats.missing++;
        findings.push({ level: 'blocker', key: r.from, message: newSources.has(String(owner))
          ? `Needs entitlement "${r.name}" from source "${owner}", which this deployment creates. Entitlements only exist after the source's first aggregation: deploy the source first, aggregate, then deploy this.`
          : `Needs entitlement "${r.name}"${at(r)}, which doesn't exist in production. Aggregate its source first.` });
      } else if (owner && !newSources.has(String(owner))) {
        // The object's own source says which one is meant. Only what is left unclear there is worth a look.
        const per = s.onSource.get(r.name.toLowerCase());
        const mine = per ? per.get(String(owner).toLowerCase()) ?? 0 : s.left() >= 1 ? await s.count(`name.exact:${q(r.name)} AND source.name.exact:${q(String(owner))}`, 'entitlements') : 1;
        if (mine === 0) {
          stats.missing++;
          findings.push({ level: 'blocker', key: r.from, message: `Needs entitlement "${r.name}"${at(r)}, which the source "${owner}" in production doesn't have. Other sources have one with this name. Aggregate the source first, or correct the entitlement.` });
        } else if (mine > 1) {
          stats.ambiguous++;
          findings.push({ id: 'f-namesakes', level: 'high', key: r.from, message: `Source "${owner}" in production has ${mine} entitlements named "${r.name}", and this object doesn't say which of them. After the deployment, look whether it has the right one.` });
        }
      } else if (n > 1) {
        stats.ambiguous++;
        findings.push({ id: 'f-namesakes-any', level: 'high', key: r.from, message: `${n} entitlements in production are named "${r.name}", and this object doesn't say which source it means. After the deployment, look whether it has the right one.` });
      }
    } else if (r.type === 'CLUSTER' && r.name === CLOUD_CLUSTER) {
      // SailPoint's own, in front of the connectors in its cloud: a new source gets it by itself.
    } else if (r.type === 'CLUSTER') {
      if (!clusters) {
        const api = client.api(ManagedClustersApi);
        const list = ((await client.call('List clusters', () => api.getManagedClustersV1({ limit: 250 }))) ?? []) as any[];
        clusters = new Set(list.map((c) => String(c.name)));
      }
      if (!clusters.has(r.name)) {
        stats.missing++;
        findings.push({ level: 'blocker', key: r.from, message: `Needs virtual appliance cluster "${r.name}", which production doesn't have. Choose a production cluster for it.` });
      }
    }
  }
  for (const [key, rules] of hidden) {
    const n = [...rules], one = n.length === 1;
    findings.push({ id: 'f-hidden-rule', level: 'high', key, message: `Uses ${one ? `the rule "${n[0]}"` : `${n.length} rules (${n.slice(0, 6).map((x) => `"${x}"`).join(', ')}${n.length > 6 ? ` and ${n.length - 6} more` : ''})`}. Look in SailPoint whether ${one ? 'it is' : 'they are'} in production. Without ${one ? 'it, its value stays' : 'them, their values stay'} empty.` });
  }
  return stats;
}

// ---------------------------------------------------------------- 2. roles and access profiles

/** Role membership rules as an identity search, or null when they can't be expressed as one. */
export function criteriaToQuery(c: any): string | null {
  const op = String(c?.operation ?? '').toUpperCase();
  if (op === 'AND' || op === 'OR') {
    const parts = (c.children ?? []).map(criteriaToQuery);
    if (!parts.length || parts.some((p: string | null) => p === null)) return null;
    return parts.length === 1 ? parts[0] : `(${parts.join(` ${op} `)})`;
  }
  const key = c?.key ?? {};
  if (String(key.type ?? '').toUpperCase() !== 'IDENTITY') return null;
  const prop = String(key.property ?? '').replace(/^attribute\./, '');
  const want = wanted(c);
  if (!prop || !want.length) return null;
  const any = (f: (v: string) => string): string => (want.length > 1 ? `(${want.map(f).join(' OR ')})` : f(want[0]));
  switch (op) {
    case 'EQUALS': return any((v) => whole(prop, v));
    case 'NOT_EQUALS': return `(NOT ${any((v) => whole(prop, v))})`;
    case 'CONTAINS': return any((v) => whole(prop, v, '.*', '.*'));
    case 'STARTS_WITH': return any((v) => whole(prop, v, '', '.*'));
    case 'ENDS_WITH': return any((v) => whole(prop, v, '.*'));
    default: return null;
  }
}

const COMPARED: Record<string, string> = { EQUALS: 'is', NOT_EQUALS: 'is not', CONTAINS: 'contains', STARTS_WITH: 'starts with', ENDS_WITH: 'ends with' };
/** The rule of a role for people to read: department is Sales or Finance. */
export function ruleInWords(c: any): string {
  const op = String(c?.operation ?? '').toUpperCase();
  if (op !== 'AND' && op !== 'OR') return `${String(c?.key?.property ?? '').replace(/^attribute\./, '')} ${COMPARED[op] ?? op} ${wanted(c).join(' or ')}`;
  const parts = (c.children ?? []).map((x: any) => (x.children?.length > 1 ? `(${ruleInWords(x)})` : ruleInWords(x)));
  return parts.join(` ${op.toLowerCase()} `);
}

interface Membership {
  query: string | null; // null = nobody gets it automatically
  complex: boolean;
  label: string;
}

function membershipOf(role: any): Membership {
  if (!role) return { query: null, complex: false, label: 'not in production' };
  if (role.enabled === false) return { query: null, complex: false, label: 'role disabled' };
  const m = role.membership;
  const type = String(m?.type ?? '').toUpperCase();
  if (!m || !type) return { query: null, complex: false, label: 'assigned by request only' };
  if (type === 'IDENTITY_LIST') {
    const names = (m.identities ?? []).map((i: any) => i?.name).filter(Boolean);
    // SailPoint refuses a search with more than about a thousand names in it.
    if (names.length > 500) return { query: null, complex: true, label: plural(names.length, 'named identity', 'named identities') };
    return names.length
      ? { query: `(${names.map((n: string) => `name.exact:${q(n)}`).join(' OR ')})`, complex: false, label: `${plural(names.length, 'named identity', 'named identities')}` }
      : { query: null, complex: false, label: 'empty identity list' };
  }
  if (type === 'STANDARD') {
    const query = criteriaToQuery(m.criteria);
    return query ? { query, complex: false, label: ruleInWords(m.criteria) } : { query: null, complex: true, label: 'rules on accounts or entitlements, or nested beyond what search can express' };
  }
  return { query: null, complex: true, label: `${type.toLowerCase()} membership` };
}

function entitlementsOfAccessProfiles(names: string[], bundle: Map<string, SpItem>, target: Map<string, SpItem>, sources?: Record<string, string>): string[] {
  const out = new Set<string>();
  for (const n of names) {
    const ap = bundle.get(`ACCESS_PROFILE::${n}`) ?? target.get(`ACCESS_PROFILE::${n}`);
    const src = sourceName(ap?.object);
    for (const e of refNames(ap?.object?.entitlements)) {
      out.add(e);
      if (src && sources) sources[`ENTITLEMENT:${e}`] ??= src;
    }
  }
  return [...out].sort();
}

/** An access profile's source, by name, as the export gives it. */
const sourceName = (o: any): string | undefined => (typeof o?.source?.name === 'string' && o.source.name ? o.source.name : undefined);

function predict(exp: Record<string, Set<string>>, id: string, what: string[]): void {
  if (!what.length) return;
  const set = (exp[id] ??= new Set());
  for (const w of what) set.add(w);
}

/** Compares the rules of a role before and after by reading accounts. Null: neither has a rule on accounts. */
async function throughAccounts(inp: AnalysisInput, reader: AccountReader, after: any, before: any): Promise<{ gained: Who; lost: Who } | { why: string } | null> {
  const rules = [before, after].map((r) => {
    if (!r) return null;
    const m = r.membership;
    if (String(m?.type ?? '').toUpperCase() === 'STANDARD') return structuredClone(m.criteria);
    return undefined;
  });
  if (rules.includes(undefined)) return { why: 'the role changes between a list of names and a rule' };
  const sources = new Map<string, { id: string; name: string }>();
  // The rule carries the id its source has where it was made; the accounts are read in the target.
  const here = (c: any): void => {
    if (c?.children?.length) { c.children.forEach(here); return; }
    if (!c?.key?.sourceId) return;
    const name = String(c.key.sourceName ?? namesOfIds('SOURCE', [c.key.sourceId], inp)[0] ?? ''), there = inp.target.objects.find((o) => o.self?.type === 'SOURCE' && o.self.name === name);
    // A source that isn't in the target has no accounts there: nobody fits yet.
    if (there?.self?.id) { c.key.sourceId = there.self.id; sources.set(String(there.self.id), { id: String(there.self.id), name }); }
  };
  rules.forEach(here);
  if (!rules.some((c) => c && sourcesOfRule(c).length)) return null;
  return reader.compare(rules[0], rules[1], [...sources.values()]);
}

async function accessImpact(inp: AnalysisInput, s: Searcher, exp: Record<string, Set<string>>, gainers: Gainer[]): Promise<AccessImpact[]> {
  const out: AccessImpact[] = [];
  const countsOn = inp.options?.counts !== false;
  const bundle = byKey(inp.bundle);
  const target = byKey(inp.target);
  const canaryIds = Object.keys(inp.canaries).filter((id) => !inp.canaries[id].missing);
  const holds = (id: string, type: string, name: string): boolean => (inp.canaries[id]?.access ?? []).includes(`${type}:${name}`);
  // Changed roles and access profiles first: they are the ones people already hold, so searches go to them first.
  const touched = [...inp.adds, ...Object.keys(inp.modifies)].filter((k) => ['ROLE', 'ACCESS_PROFILE'].includes(typeOf(k)))
    .sort((a, b) => Number(inp.adds.includes(a)) - Number(inp.adds.includes(b)) || a.localeCompare(b));
  const reader = new AccountReader(s.client, s, inp.say);
  // A row takes up to 6 searches; past the plan's limit the rest are listed as not counted.
  const PER_ROW = 6 + (canaryIds.length ? 2 : 0);

  for (const key of touched) {
    const counts = countsOn && s.left() >= PER_ROW;
    const outOfSearches = countsOn && !counts && !!target.get(key);
    if (outOfSearches) s.skipped.push(key);
    const kind = typeOf(key) as 'ROLE' | 'ACCESS_PROFILE';
    const name = nameOf(key);
    const after = bundle.get(key)?.object ?? {};
    const before = target.get(key)?.object;
    const change = before ? 'changed' : 'new';
    const row: AccessImpact = { key, kind, change, predictable: true, sample: { gained: [], lost: [] }, canaries: { gained: [], lost: [], holders: [] }, accessAdded: [], accessRemoved: [] };

    if (kind === 'ACCESS_PROFILE') {
      const ea = refNames(after.entitlements);
      const eb = refNames(before?.entitlements);
      row.accessAdded = minus(ea, eb).map((e) => `ENTITLEMENT:${e}`);
      row.accessRemoved = minus(eb, ea).map((e) => `ENTITLEMENT:${e}`);
      const sources: Record<string, string> = {};
      for (const k of row.accessAdded) { const src = sourceName(after); if (src) sources[k] = src; }
      for (const k of row.accessRemoved) { const src = sourceName(before); if (src) sources[k] = src; }
      if (Object.keys(sources).length) row.sources = sources;
      if (before && (row.accessAdded.length || row.accessRemoved.length)) {
        const held = accessQuery('ACCESS_PROFILE', name);
        if (row.accessAdded.length) gainers.push({ query: held, adds: row.accessAdded });
        if (counts) {
          row.holders = await s.count(held);
          row.sample.gained = (await s.find(held)).map((x) => x.name);
          s.group(key, 'Have it and get its new contents', row.holders, held);
        }
        for (const id of canaryIds.filter((i) => holds(i, 'ACCESS_PROFILE', name))) {
          row.canaries.holders.push(inp.canaries[id].name ?? id);
          predict(exp, id, [...row.accessAdded.map((a) => `gained:${a}`), ...row.accessRemoved.map((a) => `lost:${a}`)]);
        }
      } else if (!before) {
        // Nobody can hold an access profile that doesn't exist yet.
        row.gained = row.lost = row.holders = 0;
        row.note = 'New access profile: nobody has it until it is requested or added to a role.';
      } else {
        row.note = 'Entitlements unchanged: holders keep the same access.';
      }
      if (outOfSearches && !row.note) row.note = `Not counted: this plan reached its limit of ${s.budget} searches (Settings › Limits and links). Test identities are still compared after deploy.`;
      out.push(row);
      continue;
    }

    // Roles: contents and membership.
    const apA = refNames(after.accessProfiles);
    const apB = refNames(before?.accessProfiles);
    const enA = refNames(after.entitlements);
    const enB = refNames(before?.entitlements);
    const roleSources: Record<string, string> = {};
    const contentsAfter = [...apA.map((a) => `ACCESS_PROFILE:${a}`), ...entitlementsOfAccessProfiles(apA, bundle, target, roleSources).map((e) => `ENTITLEMENT:${e}`), ...enA.map((e) => `ENTITLEMENT:${e}`)];
    const contentsBefore = [...apB.map((a) => `ACCESS_PROFILE:${a}`), ...entitlementsOfAccessProfiles(apB, bundle, target, roleSources).map((e) => `ENTITLEMENT:${e}`), ...enB.map((e) => `ENTITLEMENT:${e}`)];
    row.accessAdded = minus([...new Set(contentsAfter)], contentsBefore);
    row.accessRemoved = minus([...new Set(contentsBefore)], contentsAfter);
    const shown = Object.fromEntries(Object.entries(roleSources).filter(([k]) => row.accessAdded.includes(k) || row.accessRemoved.includes(k)));
    if (Object.keys(shown).length) row.sources = shown;

    const mA = membershipOf(after);
    const mB = before ? membershipOf(before) : { query: null, complex: false, label: 'not in production' };
    row.rules = { before: before ? mB.label : null, after: mA.label };
    const byAccounts = (mA.complex || mB.complex) && counts ? await throughAccounts(inp, reader, mA.complex || mA.query ? after : null, before && (mB.complex || mB.query) ? before : null) : null;
    if (byAccounts && !('why' in byAccounts)) {
      if (before) {
        const has = accessQuery('ROLE', name), have = byAccounts.gained.people.size + byAccounts.lost.people.size ? await reader.idsOf(has) : new Set<string>();
        for (const id of byAccounts.gained.people.keys()) if (have.has(id)) byAccounts.gained.people.delete(id);
        for (const id of byAccounts.lost.people.keys()) if (!have.has(id)) byAccounts.lost.people.delete(id);
        if (byAccounts.gained.rest) byAccounts.gained.rest = `(${byAccounts.gained.rest} AND NOT ${has})`;
        if (byAccounts.lost.rest) byAccounts.lost.rest = `(${byAccounts.lost.rest} AND ${has})`;
      }
      const all = async (w: Who): Promise<{ n: number; names: string[]; tests: string[] }> => ({
        n: w.people.size + (w.rest ? await s.count(w.rest) : 0),
        names: [...[...w.people.values()].slice(0, SAMPLE), ...(w.rest && w.people.size < SAMPLE ? (await s.find(w.rest)).map((x) => x.name) : [])].slice(0, SAMPLE),
        tests: [...canaryIds.filter((id) => w.people.has(id)), ...(w.rest && canaryIds.length ? (await s.find(`${w.rest} AND ${canaryFilter(canaryIds)}`, 250)).map((h) => h.id) : [])],
      });
      const g = await all(byAccounts.gained), l = await all(byAccounts.lost);
      Object.assign(row, { gained: g.n, lost: l.n, sample: { gained: g.names, lost: l.names } });
      for (const [what, w, n] of [['Get it', byAccounts.gained, g.n], ['Lose it', byAccounts.lost, l.n]] as const) {
        const its = [...w.people.keys()];
        s.group(key, what, n, its.length > 200 ? null : [...(its.length ? [canaryFilter(its)] : []), ...(w.rest ? [w.rest] : [])].join(' OR '), its.length > 200 ? [...w.people].map(([id, name]) => ({ id, name })) : []);
      }
      row.canaries.gained.push(...g.tests);
      row.canaries.lost.push(...l.tests);
      // For the separation of duties estimate, as far as one search holds that many names.
      const ids = [...byAccounts.gained.people.keys()].slice(0, 500), who = [...(ids.length ? [canaryFilter(ids)] : []), ...(byAccounts.gained.rest ? [byAccounts.gained.rest] : [])];
      if (who.length) gainers.push({ query: who.length > 1 ? `(${who.join(' OR ')})` : who[0], adds: [`ROLE:${name}`, ...contentsAfter] });
      if (who.length && row.gained && s.left() >= 1) row.inError = await s.count(`(${who.join(' OR ')}) AND processingState:ERROR`);
    } else if (mA.complex || mB.complex) {
      row.predictable = false;
      row.note = `Who gets or loses this role was not counted: ${byAccounts?.why ?? (counts ? (mA.complex ? mA : mB).label : 'no searches were left')}. Test identities are compared after deploy instead.`;
    } else {
      // Only somebody who has it can lose it, and nobody gets what they have already, by request or because SailPoint is behind.
      const has = before ? accessQuery('ROLE', name) : '';
      const gainedQ = mA.query ? (mB.query ? `(${mA.query} AND NOT ${mB.query} AND NOT ${has})` : has ? `(${mA.query} AND NOT ${has})` : mA.query) : null;
      const lostQ = mB.query ? (mA.query ? `(${mB.query} AND NOT ${mA.query} AND ${has})` : `(${mB.query} AND ${has})`) : null;
      const same = mA.query === mB.query;
      if (!same && gainedQ) gainers.push({ query: gainedQ, adds: [`ROLE:${name}`, ...contentsAfter] });
      if (!same && gainedQ && counts) {
        row.gained = await s.count(gainedQ);
        row.sample.gained = (await s.find(gainedQ)).map((x) => x.name);
        if (canaryIds.length) for (const h of await s.find(`${gainedQ} AND ${canaryFilter(canaryIds)}`, 250)) row.canaries.gained.push(h.id);
      }
      if (!same && lostQ && !counts && canaryIds.length && s.left() >= 2) {
        for (const h of await s.find(`${lostQ} AND ${canaryFilter(canaryIds)}`, 250)) row.canaries.lost.push(h.id);
      }
      if (!same && gainedQ && !counts && canaryIds.length && s.left() >= 2) {
        for (const h of await s.find(`${gainedQ} AND ${canaryFilter(canaryIds)}`, 250)) row.canaries.gained.push(h.id);
      }
      if (!same && lostQ && counts) {
        row.lost = await s.count(lostQ);
        row.sample.lost = (await s.find(lostQ)).map((x) => x.name);
        if (canaryIds.length) for (const h of await s.find(`${lostQ} AND ${canaryFilter(canaryIds)}`, 250)) row.canaries.lost.push(h.id);
      }
      const moving = [...(row.gained ? [gainedQ!] : []), ...(row.lost ? [lostQ!] : [])];
      if (!same && moving.length && counts && s.left() >= 1) row.inError = await s.count(`(${moving.join(' OR ')}) AND processingState:ERROR`);
      s.group(key, 'Get it', row.gained, gainedQ);
      s.group(key, 'Lose it', row.lost, lostQ);
      s.group(key, 'Have a processing error in SailPoint', row.inError, `(${moving.join(' OR ')}) AND processingState:ERROR`);
      if (same && mA.query) row.gained = row.lost = 0;
      if (!mA.query && !mB.query && !before) {
        row.gained = row.lost = 0;
        row.note = `Nobody gets this role automatically (${mA.label}).`;
      }
    }
    if (!before) row.holders = 0;
    if (before && (row.accessAdded.length || row.accessRemoved.length)) {
      const held = accessQuery('ROLE', name);
      if (row.accessAdded.length) gainers.push({ query: mA.query && mA.query !== mB.query ? `(${held} OR ${mA.query})` : held, adds: row.accessAdded });
      if (counts) row.holders = await s.count(held);
      if (!row.lost) s.group(key, 'Have it and get its new contents', row.holders, held);
    }
    if (outOfSearches && row.predictable) row.note = row.note ?? `Not counted: this plan reached its limit of ${s.budget} searches (Settings › Limits and links). Test identities are still compared after deploy.`;
    if (!counts && row.predictable) row.note = row.note ?? 'Counting who gains or loses access was switched off for this deployment.';
    for (const id of row.canaries.gained) predict(exp, id, [`gained:ROLE:${name}`, ...contentsAfter.map((a) => `gained:${a}`)]);
    for (const id of row.canaries.lost) predict(exp, id, [`lost:ROLE:${name}`, ...contentsBefore.map((a) => `lost:${a}`)]);
    for (const id of canaryIds.filter((i) => holds(i, 'ROLE', name) && !row.canaries.lost.includes(i))) {
      row.canaries.holders.push(inp.canaries[id].name ?? id);
      if (row.accessAdded.length || row.accessRemoved.length) {
        predict(exp, id, [...row.accessAdded.map((a) => `gained:${a}`), ...row.accessRemoved.map((a) => `lost:${a}`)]);
      }
    }
    row.canaries.gained = row.canaries.gained.map((id) => inp.canaries[id]?.name ?? id);
    row.canaries.lost = row.canaries.lost.map((id) => inp.canaries[id]?.name ?? id);
    out.push(row);
  }
  return out;
}

// ---------------------------------------------------------------- 3. SoD

function sodSides(policy: any): { left: string[]; right: string[] } {
  const c = policy?.conflictingAccessCriteria ?? {};
  return { left: refNames(c.leftCriteria?.criteriaList), right: refNames(c.rightCriteria?.criteriaList) };
}

function violates(access: Set<string>, sides: { left: string[]; right: string[] }): boolean {
  const has = (n: string) => access.has(`ENTITLEMENT:${n}`) || access.has(`ACCESS_PROFILE:${n}`) || access.has(`ROLE:${n}`);
  return sides.left.length > 0 && sides.right.length > 0 && sides.left.some(has) && sides.right.some(has);
}

/** The search a policy consists of. One that names something by its id means nothing in another tenant. */
const queryOf = (policy: any): string => (String(policy?.type ?? '').toUpperCase() === 'GENERAL' && !/\b(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/i.test(String(policy?.policyQuery ?? '')) ? String(policy?.policyQuery ?? '').trim() : '');

async function sodImpact(inp: AnalysisInput, s: Searcher, exp: Record<string, Set<string>>, gainers: Gainer[]): Promise<SodImpact[]> {
  const bundle = byKey(inp.bundle);
  const target = byKey(inp.target);
  const touched = new Set([...inp.adds, ...Object.keys(inp.modifies)]);
  const policies = new Map<string, { after: any; before: any; change: SodImpact['change'] }>();
  for (const [k, it] of target) if (typeOf(k) === 'SOD_POLICY') policies.set(nameOf(k), { after: it.object, before: it.object, change: 'existing' });
  for (const k of touched) {
    if (typeOf(k) !== 'SOD_POLICY') continue;
    policies.set(nameOf(k), { after: bundle.get(k)?.object, before: target.get(k)?.object ?? null, change: target.has(k) ? 'changed' : 'new' });
  }
  const out: SodImpact[] = [];
  for (const [name, p] of policies) {
    const sides = sodSides(p.after);
    const row: SodImpact = { policy: name, change: p.change, sample: [], canaries: [] };
    // Test identities: their access after this deployment, as predicted above.
    for (const [id, snap] of Object.entries(inp.canaries)) {
      if (snap.missing) continue;
      const now = new Set(snap.access ?? []);
      const next = new Set(now);
      for (const e of exp[id] ?? []) {
        const [dir, ...rest] = e.split(':');
        const item = rest.join(':');
        if (dir === 'gained') next.add(item);
        else next.delete(item);
      }
      const was = p.before ? violates(now, sodSides(p.before)) : false;
      if (violates(next, sides) && !was) row.canaries.push(snap.name ?? id);
    }
    // The policy itself changed: who in production it would flag.
    if (p.change !== 'existing' && sides.left.length && sides.right.length) {
      const side = (names: string[]) => `(${names.map((n) => `@access(name.exact:${q(n)})`).join(' OR ')})`;
      const afterQ = `${side(sides.left)} AND ${side(sides.right)}`;
      row.violatorsAfter = await s.count(afterQ);
      const b = p.before ? sodSides(p.before) : null;
      const newQ = b && b.left.length && b.right.length ? `(${afterQ}) AND NOT (${side(b.left)} AND ${side(b.right)})` : afterQ;
      row.newlyViolating = newQ === afterQ ? row.violatorsAfter : await s.count(newQ);
      row.sample = (await s.find(newQ)).map((x) => x.name);
      s.group(`SOD_POLICY::${name}`, 'Newly break it', row.newlyViolating, newQ);
    } else if (p.change !== 'existing' && queryOf(p.after)) {
      // A policy that is a search: the same search says who it would flag.
      const b = p.before ? queryOf(p.before) : '', newQ = b ? `(${queryOf(p.after)}) AND NOT (${b})` : queryOf(p.after);
      const counted = await s.count(newQ).then((x) => x, () => undefined);
      if (counted !== undefined) { row.newlyViolating = counted; row.sample = counted ? (await s.find(newQ)).map((x) => x.name) : []; s.group(`SOD_POLICY::${name}`, 'Newly break it', counted, newQ); }
    } else if (p.change === 'existing' && inp.options?.sodTenant && sides.left.length && sides.right.length && gainers.length) {
      // Unchanged policy: people who gain one side and already hold the other.
      const side = (names: string[]) => `(${names.map((n) => `@access(name.exact:${q(n)})`).join(' OR ')})`;
      const onSide = (adds: string[], names: string[]) => adds.some((a) => names.includes(a.split(':').slice(1).join(':')));
      const parts: string[] = [];
      for (const g of gainers) {
        if (onSide(g.adds, sides.left)) parts.push(`(${g.query} AND ${side(sides.right)})`);
        if (onSide(g.adds, sides.right)) parts.push(`(${g.query} AND ${side(sides.left)})`);
      }
      if (parts.length) {
        const all = parts.join(' OR ');
        row.newlyViolating = await s.count(all);
        row.estimated = true;
        if (row.newlyViolating) row.sample = (await s.find(all)).map((x) => x.name);
      }
    }
    if (row.canaries.length || p.change !== 'existing' || row.newlyViolating) out.push(row);
  }
  return out;
}

// ---------------------------------------------------------------- 4. workflows

const EVENTS: [RegExp, string][] = [
  [/identity-created/, 'a new identity is created (joiner)'],
  [/identity-attributes-changed/, "an identity's attributes change (mover, leaver)"],
  [/identity-deleted/, 'an identity is deleted'],
  [/lifecycle-state-changed/, "an identity's lifecycle state changes"],
  [/account-created/, 'an account is created'], [/account-updated/, 'an account changes'], [/account-deleted/, 'an account is deleted'],
  [/outlier-detected/, 'SailPoint detects an outlier'],
  [/campaign-ended/, 'a certification campaign ends'], [/campaign-activated/, 'a certification campaign starts'],
  [/device-compliance-change/, 'a device starts or stops meeting the rules'],
  [/account-aggregation-completed|aggregation/, 'an account aggregation finishes'],
  [/form-submitted/, 'a person submits a form'],
  [/interactive-process-launched/, 'a person starts it from the Launchpad'],
  [/access-request/, 'an access request is submitted or decided'],
  [/certification/, 'a certification campaign event happens'],
  [/provisioning/, 'provisioning completes'],
  [/source/, 'a source changes'],
];

export function describeTrigger(t: any): string {
  const type = String(t?.type ?? '').toUpperCase();
  const a = t?.attributes ?? {};
  if (type === 'SCHEDULED') { const words = a.cronString ? scheduleInWords(String(a.cronString), a.timeZone ? String(a.timeZone) : undefined) : null; return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'On a schedule'; }
  if (type === 'EXTERNAL') return 'When an external system calls it (API trigger)';
  if (type === 'REQUEST_RESPONSE' || type === 'FORM') return 'When a person submits a form or request';
  const id = String(a.id ?? '');
  if (!id) return "Nothing starts it yet, because its trigger isn't chosen";
  const what = EVENTS.find(([re]) => re.test(id))?.[1] ?? `the event "${id.replace(/^[a-z]+:/, '').replace(/[-_:]+/g, ' ')}" happens`;
  const given = a['filter.$'] ?? a.filter;
  // Which form or which workflow it is: an id that says nothing to a reader.
  const filter = /^\$\[\?\(@\.(?:formDefinitionId|workflowId) == '[0-9a-f-]{36}'\)\]$/i.test(String(given ?? '')) ? '' : given;
  return `When ${what}${filter ? `, if ${filterInWords(String(filter))}` : ''}`;
}

const SIGNS: Record<string, string> = { '==': 'is', '!=': 'is not', '>=': 'is at least', '<=': 'is at most', '>': 'is over', '<': 'is under' };
/** The filter of a trigger in words: "department changes", 'the department is "sales"'. What isn't understood stays as it is written. */
export function filterInWords(f: string): string {
  const shown = (v: string) => v.trim().replace(/^'(.*)'$/, '"$1"');
  const many = (v: string) => { const all = [...v.matchAll(/"[^"]*"|'[^']*'|[\d.]+/g)].map((m) => shown(m[0])); return all.length > 1 ? `${all.slice(0, -1).join(', ')} or ${all[all.length - 1]}` : all[0] ?? ''; };
  const inside = /^\$(?:\.trigger)?(\.changes)?\[\?\((.+)\)\]$/s.exec(f.trim()) ?? /^.*\]()\$?\[\?\((.+)\)\]$/s.exec(f.trim());
  if (!inside || /\|\|/.test(inside[2])) return f;
  const parts = inside[2].split(/\s*&&\s*/).map((c) => /^\(?[@$]\.([\w.]+)\s*(==|!=|>=|<=|>|<|in\b|contains\b)\s*(.+?)\)?$/s.exec(c.trim()));
  if (parts.some((x) => !x)) return f;
  const said = (parts as RegExpExecArray[]).map(([, field, sign, value]) => ({ field, sign, value: value.trim() }));
  if (inside[1]) {
    const name = said.find((x) => x.field === 'attribute' && x.sign === '=='), from = said.find((x) => x.field === 'oldValue'), to = said.find((x) => x.field === 'newValue');
    const rest = said.filter((x) => x !== name && x !== from && x !== to);
    if (!name || rest.length || said.length > 3) return f;
    const plain = shown(name.value).replace(/"/g, '');
    if (from?.value === '@.newValue' || to?.value === '@.oldValue') return said.length === 2 && (from ?? to)!.sign === '!=' ? `${plain} changes` : f;
    if ([from, to].some((x) => x && !['==', 'in'].includes(x.sign))) return f;
    return `${plain} changes${from ? ` from ${many(from.value)}` : ''}${to ? ` to ${many(to.value)}` : ''}`;
  }
  if (said.some((x) => !/^(".*"|'.*'|[\d.]+|\[.*\]|true|false)$/s.test(x.value))) return f;
  return said.map((x) => `${x.field.split('.').slice(-2).join(' ').replace(/^attributes /, '').replace(/_/g, ' ')} ${x.sign === 'in' ? `is ${many(x.value)}` : x.sign === 'contains' ? `contains ${shown(x.value)}` : `${SIGNS[x.sign]} ${shown(x.value)}`}`).join(' and ');
}

const RISKY: [RegExp, string][] = [
  [/delete/i, 'deletes'], [/disable/i, 'disables accounts'], [/remove|revoke/i, 'removes access'],
  [/access|provision|entitlement|role/i, 'changes access'], [/http|webhook|rest/i, 'calls an external system'],
  [/password/i, 'changes passwords'],
];
const SAFE: [RegExp, string][] = [[/email|mail|notif/i, 'sends email'], [/form/i, 'shows a form'], [/campaign|certif/i, 'starts a certification'], [/compare|condition|choice|wait|end|success|failure|define|variable|loop/i, 'logic']];

function describeStep(name: string, step: any): { name: string; action: string; risky: boolean } {
  const id = String(step?.actionId ?? step?.type ?? '');
  const label = String(step?.displayName ?? name);
  const risky = RISKY.find(([re]) => re.test(id) || re.test(label));
  const safe = SAFE.find(([re]) => re.test(id) || re.test(label));
  return { name: label, action: risky?.[1] ?? safe?.[1] ?? (id || 'step'), risky: !!risky && !(safe && safe[1] === 'logic') };
}

function workflowSummaries(inp: AnalysisInput, findings: Finding[]): WorkflowSummary[] {
  const bundle = byKey(inp.bundle);
  const target = byKey(inp.target);
  const out: WorkflowSummary[] = [];
  for (const key of [...inp.adds, ...Object.keys(inp.modifies)].filter((k) => typeOf(k) === 'WORKFLOW').sort()) {
    const w = bundle.get(key)?.object ?? {};
    const old = target.get(key)?.object;
    const steps = Object.entries(w.definition?.steps ?? {}).map(([n, st]) => describeStep(n, st));
    const row: WorkflowSummary = {
      key, change: old ? 'changed' : 'new', enabledBefore: old ? old.enabled !== false : null, 
      // SailPoint switches a new workflow started from outside on only once its trigger has credentials there.
      enabledAfter: w.enabled !== false && !(!old && w.trigger?.type === 'EXTERNAL'),
      trigger: describeTrigger(w.trigger), steps,
      notes: ['ISC has no dry run for workflows: this describes what it will do; it is not run.'],
    };
    const risky = steps.filter((x) => x.risky);
    if (row.enabledAfter && (row.enabledBefore === null || row.enabledBefore === false)) {
      findings.push({ id: 'f-wf-on', level: 'high', key, message: `This workflow is on after the deployment. It runs ${row.trigger.charAt(0).toLowerCase()}${row.trigger.slice(1)}.` });
    }
    if (risky.length && row.enabledAfter) {
      findings.push({ id: 's-wf-steps', level: 'high', key, message: `Steps of this workflow that change production: ${risky.map((x) => `${x.name} (${x.action})`).join(', ')}.` });
    }
    if (old && JSON.stringify(old.trigger ?? null) !== JSON.stringify(w.trigger ?? null)) row.notes.push(`Trigger changed from: ${describeTrigger(old.trigger)}`);
    out.push(row);
  }
  return out;
}

// ---------------------------------------------------------------- 5. lifecycle states

/** What the ids are called: by the objects of this deployment and of the target, and by what a file in Git says of the ids it holds. */
export function namesOfIds(type: string, ids: unknown, inp: AnalysisInput): string[] {
  const plain = (id: unknown) => String(id ?? '').replace(/-/g, '').toLowerCase(), names = new Map<string, string>();
  for (const doc of [inp.bundle, inp.target]) {
    for (const o of doc.objects) {
      if (o.self?.type === type && o.self.id) names.set(plain(o.self.id), String(o.self.name));
      for (const r of (o as { references?: { id: string; type: string; name: string }[] }).references ?? []) if (r.type === type && !names.has(plain(r.id))) names.set(plain(r.id), r.name);
    }
  }
  return (Array.isArray(ids) ? ids : []).map((i: any) => names.get(plain(i?.id ?? i)) ?? String(i?.name ?? i));
}
const sourceNames = (ids: unknown, inp: AnalysisInput): string[] => namesOfIds('SOURCE', ids, inp);

export function lifecycleDoes(s: any, inp: AnalysisInput): string[] {
  if (!s) return [];
  const out: string[] = [];
  if (s.enabled === false) out.push('State is switched off');
  for (const a of s.accountActions ?? []) {
    const act = String(a.action ?? '').toLowerCase();
    const where = a.allSources ? 'all sources' : sourceNames(a.sourceIds, inp).join(', ') || 'no sources';
    out.push(`${act.charAt(0).toUpperCase()}${act.slice(1)} accounts on ${where}${a.excludeSourceIds?.length ? ` (except ${sourceNames(a.excludeSourceIds, inp).join(', ')})` : ''}`);
  }
  const aps = s.accessProfileIds ? namesOfIds('ACCESS_PROFILE', s.accessProfileIds, inp) : refNames(s.accessProfiles);
  if (aps.length) out.push(`Give access profiles: ${aps.join(', ')}`);
  if (s.accessActionConfiguration?.removeAllAccessEnabled) out.push('Remove all access');
  const mail = s.emailNotificationOption ?? {};
  if (mail.notifyManagers) out.push("Email the person's manager");
  if (mail.notifyAllAdmins) out.push('Email all admins');
  if (mail.notifySpecificUsers && (mail.emailAddressList ?? []).length) out.push(`Email ${mail.emailAddressList.join(', ')}`);
  if (s.identityState) out.push(`Identity state: ${s.identityState}`);
  return out;
}

/** People in a lifecycle state: those of its own identity profile, since other profiles can have a state of the same name. */
const inState = (tech: string, st: any): string => {
  const profile = st?.identityProfileRef?.name;
  return `${whole('cloudLifecycleState', tech)}${profile ? ` AND identityProfile.name.exact:${q(String(profile))}` : ''}`;
};

async function lifecycleImpact(inp: AnalysisInput, s: Searcher, findings: Finding[]): Promise<LifecycleImpact[]> {
  const bundle = byKey(inp.bundle);
  const target = byKey(inp.target);
  const out: LifecycleImpact[] = [], quiet = new Map<string, { key: string; finding: Finding }[]>();
  for (const key of [...inp.adds, ...Object.keys(inp.modifies)].filter((k) => typeOf(k) === 'LIFECYCLE_STATE').sort()) {
    const st = bundle.get(key)?.object ?? {};
    const old = target.get(key)?.object;
    const tech = String(st.technicalName ?? st.name ?? nameOf(key));
    const does = lifecycleDoes(st, inp);
    const before = lifecycleDoes(old, inp);
    const row: LifecycleImpact = {
      key, change: old ? 'changed' : 'new', state: tech, peopleInState: null, does,
      changes: old ? [...minus(does, before).map((d) => `Now: ${d}`), ...minus(before, does).map((d) => `No longer: ${d}`)] : does.map((d) => `New: ${d}`),
    };
    row.peopleInState = await s.count(inState(tech, st));
    s.group(key, 'Are in this state today', row.peopleInState, inState(tech, st));
    const destructive = minus(does, before).filter((d) => /^(Delete|Disable) accounts|Remove all access/.test(d));
    if (destructive.length) {
      const will = destructive.map((d) => d.charAt(0).toLowerCase() + d.slice(1)).join(' and ');
      const finding: Finding = { id: 'f-states', level: 'high', key, message: `Lifecycle state "${tech}" will now ${will}. This happens to people who move into this state from now on. ${row.peopleInState} ${row.peopleInState === 1 ? 'person is' : 'people are'} in it today, and nothing changes for them.` };
      // New ones nobody is in say the same again and again: one line for each thing they do.
      if (!old && !row.peopleInState) quiet.set(will, [...(quiet.get(will) ?? []), { key, finding }]); else findings.push(finding);
    }
    out.push(row);
  }
  for (const [will, of] of quiet) {
    findings.push(of.length === 1 ? of[0].finding : { id: 'f-states', level: 'high', key: of[0].key, message: `${of.length} new lifecycle states will ${will} for everyone who moves into them. No one is in them today: ${of.slice(0, 12).map((x) => nameOf(x.key)).join(', ')}${of.length > 12 ? ` and ${of.length - 12} more` : ''}.` });
  }
  return out;
}

// ---------------------------------------------------------------- 6. sources

const SOURCE_AREAS: [RegExp, string][] = [
  [/^connectorAttributes\.(.*(password|secret|token|key|credential).*)/i, 'Connection credentials'],
  [/^connectorAttributes/, 'Connection settings'], [/^accountCorrelation|correlation/i, 'Account correlation'],
  [/^managerCorrelation/, 'Manager correlation'], [/^schemas|schema/i, 'Account schema'],
  [/^provisioningPolicies|provisioning/i, 'Provisioning policies (create, update)'], [/^cluster/, 'Virtual appliance cluster'],
  [/rule/i, 'Rules'], [/^owner|^management/, 'Owner or management workgroup'], [/^features/, 'Connector features'],
  [/^passwordPolicies/, 'Password policies'], [/^deleteThreshold/, 'Delete threshold'],
];

function sourceReviews(inp: AnalysisInput, findings: Finding[]): SourceReview[] {
  const out: SourceReview[] = [];
  const bundle = byKey(inp.bundle);
  for (const key of [...inp.adds, ...Object.keys(inp.modifies)].filter((k) => typeOf(k) === 'SOURCE').sort()) {
    const name = nameOf(key);
    const isNew = inp.adds.includes(key);
    const health = inp.sourcesBefore.find((x) => x.name === name);
    const row: SourceReview = {
      key, change: isNew ? 'new' : 'changed',
      connectionBefore: isNew ? 'not yet created' : health ? (health.ok ? 'ok' : 'failing') : 'unknown',
      detail: health?.detail ?? '', areas: [], notes: [],
    };
    const areas = new Set<string>();
    for (const c of inp.modifies[key] ?? []) areas.add(SOURCE_AREAS.find(([re]) => re.test(c.path))?.[1] ?? c.path.split(/[.[]/)[0]);
    row.areas = [...areas].sort();
    const attrs = bundle.get(key)?.object?.connectorAttributes ?? {};
    if (!inp.secretsPassedOn?.includes(key) && (Object.keys(attrs).some((k) => /password|secret|token|privatekey|credential/i.test(k)) || String(attrs.encrypted ?? '').trim() || areas.has('Connection credentials'))) {
      row.notes.push("Passwords and other secrets aren't deployed. Enter them in production after the deploy, before testing the connection.");
    }
    if (row.connectionBefore === 'failing') {
      findings.push({ id: 'f-source-fails', level: 'high', key, message: `Source "${name}" already fails its connection test in production: ${whyFails(row.detail)}. Repair it first. Otherwise the check after the deployment can't tell if this change broke it.` });
    }
    if (isNew) {
      row.notes.push(`After the deploy: ${inp.secretsPassedOn?.includes(key) ? '' : 'enter credentials, '}test the connection, run an account aggregation, then check uncorrelated accounts before anyone relies on it.`);
      row.notes.push('Accounts and entitlements from this source only exist after that first aggregation.');
    } else if (areas.has('Account correlation') || areas.has('Account schema')) {
      row.notes.push('Correlation or schema changes take effect on the next account aggregation: run one in the change window and check uncorrelated accounts.');
    }
    out.push(row);
  }
  return out;
}

// ---------------------------------------------------------------- 8. coverage

function coverage(inp: AnalysisInput, a: Omit<Analysis, 'coverage' | 'expectedAccess'>): Coverage[] {
  const out: Coverage[] = [];
  const hasCanaries = Object.values(inp.canaries).some((c) => !c.missing);
  for (const key of [...inp.adds, ...Object.keys(inp.modifies)].sort()) {
    const t = typeOf(key);
    const checks = [inp.adds.includes(key) ? 'New object listed' : 'Field-by-field changes', 'Dependencies'];
    const gaps: string[] = [];
    if (t === 'IDENTITY_PROFILE') {
      if (inp.previewedProfiles.includes(nameOf(key))) checks.push('Attribute preview on people of the profile');
      else gaps.push('Nobody of this profile was looked at, so attributes were not previewed');
    }
    if (t === 'TRANSFORM') gaps.push('Previewed only through an identity profile in this deployment that uses it');
    if (t === 'ROLE' || t === 'ACCESS_PROFILE') {
      const r = a.access.find((x) => x.key === key);
      if (r?.predictable) checks.push('Who gains or loses access');
      else gaps.push(r?.note ?? 'Access impact not predicted');
    }
    if (t === 'SOD_POLICY') checks.push('Who would violate it');
    if (t === 'ROLE' || t === 'ACCESS_PROFILE') checks.push('SoD on test identities');
    if (t === 'WORKFLOW') {
      checks.push('Trigger and steps summary');
      gaps.push('ISC has no workflow dry run');
    }
    if (t === 'LIFECYCLE_STATE') {
      checks.push('What the state does, people in it');
      gaps.push('Effects happen when people next move into the state');
    }
    if (t === 'SOURCE') {
      const r = a.sources.find((x) => x.key === key);
      if (r?.change === 'changed') checks.push('Connection tested before and after deploy');
      else gaps.push('New source: connection, accounts and correlation can only be checked after the deploy');
    }
    if (t === 'RULE' || t === 'CONNECTOR_RULE') gaps.push('Rule code is not run; SailPoint rule review covers cloud rules');
    if (['FORM_DEFINITION', 'NOTIFICATION_TEMPLATE', 'PASSWORD_POLICY', 'GOVERNANCE_GROUP', 'TRIGGER_SUBSCRIPTION', 'IDENTITY_OBJECT_CONFIG'].includes(t)) gaps.push('Content reviewed as field changes only');
    if (hasCanaries) checks.push('Test identities compared after deploy');
    else gaps.push('No test identities chosen, so nothing is compared after deploy');
    out.push({ key, checks, gaps });
  }
  return out;
}

// ---------------------------------------------------------------- entry point

export async function analyze(client: IscClient, inp: AnalysisInput): Promise<Analysis> {
  const s = new Searcher(client);
  s.budget = inp.options?.maxSearches ?? Infinity;
  const findings: Finding[] = [];
  const exp: Record<string, Set<string>> = {};
  // A section that runs out of searches part-way keeps what it found and says what it couldn't count.
  const within = async <T>(what: string, empty: T, f: () => Promise<T>): Promise<T> => {
    try { return await f(); } catch (e) {
      if (!(e instanceof OutOfSearches)) throw e;
      s.skipped.push(what);
      return empty;
    }
  };
  const dependencies = await checkDependencies(inp, s, client, findings);
  const gainers: Gainer[] = [];
  const access = await within('who gains or loses access', [] as AccessImpact[], () => accessImpact(inp, s, exp, gainers));
  const sod = await within('SoD policies', [] as SodImpact[], () => sodImpact(inp, s, exp, gainers));
  const sodPredictions = inp.options?.predictSod === false ? [] : await within('SoD predictions', [] as SodPrediction[], () => predictSod(client, inp, s, exp));
  for (const pr of sodPredictions) {
    if (pr.policies.length) findings.push({ id: 'f-sod-person', level: 'high', key: `IDENTITY::${pr.identity}`, message: `SailPoint says that ${pr.identity} breaks ${pr.policies.length === 1 ? 'this rule' : 'these rules'} for separation of duties with this change: ${pr.policies.join(', ')}.` });
  }
  for (const r of sod) {
    if (r.canaries.length) findings.push({ id: 'f-sod-tests', level: 'high', key: `SOD_POLICY::${r.policy}`, message: `These test identities break this separation of duties policy with this change: ${r.canaries.join(', ')}.` });
    if ((r.newlyViolating ?? 0) > 0) findings.push({ id: 'f-sod-count', level: 'high', key: `SOD_POLICY::${r.policy}`, message: `${r.estimated ? 'About ' : ''}${plural(r.newlyViolating!, 'person', 'people')} in the target newly break this policy with this change.` });
  }
  const workflows = workflowSummaries(inp, findings);
  const lifecycle = await within('people in lifecycle states', [] as LifecycleImpact[], () => lifecycleImpact(inp, s, findings));
  if (s.skipped.length) {
    findings.push({ level: 'info', key: '', message: `This plan reached its limit of ${s.budget} searches in ${client.tenantName} (Settings › Limits and links), so some impact wasn't counted: `
      + `${s.skipped.slice(0, 8).join(', ')}${s.skipped.length > 8 ? `, and ${s.skipped.length - 8} more` : ''}. Test identities are still compared after deploy.` });
  }
  const sources = sourceReviews(inp, findings);
  for (const r of access) {
    if (!r.predictable) findings.push({ level: 'info', key: r.key, message: r.note ?? 'Access impact not predicted.' });
    const n = (r.gained ?? 0) + (r.lost ?? 0);
    if (n >= 100) findings.push({ id: 'f-access', level: 'high', key: r.key, message: `${[r.gained ? `${r.gained.toLocaleString('en-US')} ${r.gained === 1 ? 'person gets' : 'people get'}` : '', r.lost ? `${r.lost.toLocaleString('en-US')} ${r.lost === 1 ? 'person loses' : 'people lose'}` : ''].filter(Boolean).join(' and ')} this ${r.kind === 'ROLE' ? 'role' : 'access profile'}.` });
  }
  // People a new profile makes of the accounts its source has already.
  let made = 0;
  const taken = new Map<string, { accounts: number; stay: number; move: number; fresh: number }>();
  const newcomers: Newcomers[] = [];
  for (const k of inp.adds.filter((x) => typeOf(x) === 'IDENTITY_PROFILE')) {
    const src = inp.bundle.objects.find((o) => keyOf(o) === k)?.object as any, there = inp.target.objects.find((o) => keyOf(o) === `SOURCE::${src?.authoritativeSource?.name}`);
    if (!there || inp.options?.counts === false) continue;
    const id = String(there.self?.id ?? ''), all = (await s.accounts(id)) ?? 0;
    if (!all) continue;
    // Somebody with accounts on the sources of two profiles belongs to the one with the higher priority: the lower number.
    const mineAt = Number(src?.priority), profiles = inp.target.objects.filter((o) => o.self?.type === 'IDENTITY_PROFILE').map((o) => ({ name: String(o.self!.name), at: Number((o.object as any)?.priority) }));
    const holds = `@accounts(source.name.exact:${q(String(there.self?.name))})`, named = (list: { name: string }[]) => `(${list.map((x) => `identityProfile.name.exact:${q(x.name)}`).join(' OR ')})`;
    const below = profiles.filter((x) => mineAt && x.at > mineAt), above = profiles.filter((x) => !below.includes(x));
    const stayQ = above.length ? `${holds} AND ${named(above)}` : '';
    const stay = stayQ && s.left() > 1 ? await s.count(stayQ).catch(() => 0) : 0, move = below.length && s.left() > 1 ? await s.count(`${holds} AND ${named(below)}`).catch(() => 0) : 0;
    const n = Math.max(0, all - stay), fresh = Math.max(0, n - move), say = (x: number) => x.toLocaleString('en-US');
    taken.set(nameOf(k), { accounts: all, stay, move, fresh });
    if (move) s.group(k, 'Move into it from another identity profile', move, `${holds} AND ${named(below)}`);
    made += fresh;
    if (move) findings.push({ id: 'f-move', level: 'high', key: k, message: `${say(move)} ${move === 1 ? 'person moves' : 'people move'} from another identity profile into this new one. This profile has a higher priority (${mineAt}), and they have an account on its source ${there.self?.name}. SailPoint then works out their attributes, lifecycle state and access again.` });
    if (!n) continue;
    const mine = new Set([...inp.adds, ...Object.keys(inp.modifies)]), after = new Map([...inp.target.objects, ...inp.bundle.objects.filter((o) => mine.has(keyOf(o)))].map((o) => [keyOf(o), o]));
    const kind = (t: string) => [...after.values()].filter((o) => o.self?.type === t);
    const roles = kind('ROLE').filter((o) => (o.object as any)?.enabled !== false && String((o.object as any)?.membership?.type ?? '').toUpperCase() === 'STANDARD').map((o) => ({ name: String(o.self!.name), criteria: (o.object as any).membership.criteria }));
    if (!roles.length) continue;
    const c = rolesForNewcomers({ name: nameOf(k), config: src?.identityAttributeConfig }, { name: String(there.self?.name), id }, await s.someAccounts(id, 250, stay ? await new AccountReader(client, s).idsOf(stayQ).catch(() => new Set<string>()) : undefined), n, roles, new Map(kind('TRANSFORM').map((o) => [String(o.self!.name), o.object])));
    newcomers.push(c);
    const num = (x: number) => x.toLocaleString('en-US'), about = c.looked < n ? 'about ' : '';
    if (c.roles.length) findings.push({ id: 'f-new-people', level: 'high', key: k, message: `${num(n)} ${n === 1 ? 'person comes' : 'people come'} into this new profile from the source ${c.source}. These roles are then assigned to them automatically by their membership rules: ${c.roles.slice(0, 8).map((r) => `${r.name} (${about}${num(r.people)})`).join(', ')}${c.roles.length > 8 ? ` and ${c.roles.length - 8} more` : ''}. They also get the access of these roles in the connected systems.` });
    if (c.perhaps.length) findings.push({ level: 'info', key: k, message: `Whether the new people also get ${c.perhaps.slice(0, 8).join(', ')}${c.perhaps.length > 8 ? ` and ${c.perhaps.length - 8} more roles` : ''} is not known, because only SailPoint can work out that rule.` });
  }
  const reached: ReachInput = { ...inp, made, newcomers, taken };
  for (const w of workflowsStarted(reached).slice(0, 10)) {
    const it = [...inp.bundle.objects, ...inp.target.objects].find((o) => keyOf(o) === w.key), risky = Object.entries((it?.object as any)?.definition?.steps ?? {}).map(([n, st]) => describeStep(n, st)).filter((x) => x.risky);
    findings.push({ id: 'f-wf-starts', level: 'high', key: w.key, message: `This deployment ${w.why === 'made' ? 'creates new identities' : `changes identity attributes${w.attributes.length ? ` (${w.attributes.join(', ')})` : ''}`}. This workflow starts automatically when that happens: about ${w.people.toLocaleString('en-US')} ${w.people === 1 ? 'time' : 'times'}.${risky.length ? ` It then does this in production: ${risky.slice(0, 4).map((x) => `${x.name} (${x.action})`).join(', ')}.` : ''} Switch it off for the change if that isn't meant.` });
  }
  const partial = { findings, dependencies, access, sod, workflows, lifecycle, sources };
  const reach = await reachOf(reached, partial, s);
  const people = inp.options?.counts === false ? [] : await nameThem(client, s.groups, () => s.left(), () => { s.lookups++; });
  for (const r of reach) { const who = fewOf(r.key, people); if (who.length) { r.who = who; r.says = effectsOf(r); } }
  inp.onPeople?.(people);
  return named({
    ...partial,
    reach,
    coverage: coverage(inp, partial),
    expectedAccess: Object.fromEntries(Object.entries(exp).map(([id, v]) => [id, [...v].sort()])),
    sodPredictions,
  }, client.tenantName);
}

/** Messages are written about "production"; say which tenant the plan actually targets (QA, prod, ...). */
function named(a: Analysis, tenant: string): Analysis {
  if (!tenant) return a;
  const fix = (t: string) => t
    .replace(/\bproduction's\b/g, `${tenant}'s`)
    .replace(/\bwhich production doesn't have\b/g, `which ${tenant} doesn't have`)
    .replace(/\ba production cluster\b/g, `a cluster in ${tenant}`)
    .replace(/\bthat change production\b/g, `that change ${tenant}`)
    .replace(/\bin production\b/g, `in ${tenant}`);
  const walk = (v: any): any => (typeof v === 'string' ? fix(v) : Array.isArray(v) ? v.map(walk)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'key' || k === 'query' ? x : walk(x)])) : v);
  return walk(a);
}

/** Asks SailPoint which SoD policies each test identity would violate with its predicted new access. */
async function predictSod(client: IscClient, inp: AnalysisInput, s: Searcher, exp: Record<string, Set<string>>): Promise<SodPrediction[]> {
  const target = byKey(inp.target);
  const ids = new Map<string, string | null>();
  const resolve = async (item: string): Promise<string | null> => {
    if (ids.has(item)) return ids.get(item)!;
    const [type, ...rest] = item.split(':');
    const name = rest.join(':');
    let id: string | null = null;
    if (type === 'ROLE' || type === 'ACCESS_PROFILE') {
      const it = target.get(`${type}::${name}`);
      id = (it?.self?.id ?? it?.object?.id ?? null) as string | null;
    } else if (type === 'ENTITLEMENT') {
      id = (await s.find(`name.exact:${q(name)}`, 1, 'entitlements'))[0]?.id ?? null;
    }
    ids.set(item, id);
    return id;
  };
  const api = client.api(SODViolationsApi);
  const out: SodPrediction[] = [];
  for (const [id, set] of Object.entries(exp)) {
    const gains = [...set].filter((e) => e.startsWith('gained:')).map((e) => e.slice(7)).filter((e) => !e.startsWith('ROLE:'));
    if (!gains.length || inp.canaries[id]?.missing) continue;
    const refs: { type: string; id: string }[] = [];
    const skipped: string[] = [];
    for (const g of gains) {
      const rid = await resolve(g);
      if (rid) refs.push({ type: g.split(':')[0], id: rid });
      else skipped.push(g);
    }
    if (!refs.length) {
      out.push({ identity: inp.canaries[id]?.name ?? id, policies: [], skipped });
      continue;
    }
    try {
      const r: any = await client.call('SoD prediction', () =>
        api.startPredictSodViolationsV1({ identityWithNewAccess: { identityId: id, accessRefs: refs as any } }));
      const policies = [...new Set(((r?.violationContexts ?? []) as any[]).map((c) => String(c?.policy?.name ?? c?.policy?.id ?? '')).filter(Boolean))].sort();
      out.push({ identity: inp.canaries[id]?.name ?? id, policies, skipped });
    } catch (e) {
      out.push({ identity: inp.canaries[id]?.name ?? id, policies: [], skipped: [...skipped, `prediction failed: ${(e as Error).message.slice(0, 120)}`] });
    }
  }
  return out;
}

// ---------------------------------------------------------------- automatic test identities

export interface PickedIdentity {
  id: string;
  name: string;
  reason: string;
}

/** Picks a few real people from each group the deployment affects, to compare before and after. */
export async function pickTestIdentities(client: IscClient, bundle: ExportDoc, targetDoc: ExportDoc, touched: Iterable<string>, perGroup = 2): Promise<PickedIdentity[]> {
  const s = new Searcher(client);
  const b = byKey(bundle);
  const t = byKey(targetDoc);
  const picked = new Map<string, PickedIdentity>();
  const take = async (query: string, reason: string) => {
    if (perGroup <= 0) return;
    try {
      let n = 0;
      for (const h of await s.find(query, perGroup + picked.size)) {
        if (n >= perGroup) break;
        if (picked.has(h.id)) continue;
        picked.set(h.id, { id: h.id, name: h.name, reason });
        n++;
      }
    } catch {
      // A group that can't be searched is skipped; the rest still get picked.
    }
  };
  for (const key of [...touched].sort()) {
    const type = typeOf(key);
    const name = nameOf(key);
    const after = b.get(key)?.object ?? {};
    const before = t.get(key)?.object;
    if (type === 'ROLE') {
      const mA = membershipOf(after);
      const mB = before ? membershipOf(before) : { query: null, complex: false, label: '' };
      if (mA.query && mA.query !== mB.query) await take(mB.query ? `(${mA.query} AND NOT ${mB.query})` : mA.query, `would get role ${name}`);
      if (mB.query && mA.query !== mB.query) await take(mA.query ? `(${mB.query} AND NOT ${mA.query})` : mB.query, `would lose role ${name}`);
      if (before) await take(accessQuery('ROLE', name), `has role ${name}`);
    } else if (type === 'ACCESS_PROFILE' && before) {
      await take(accessQuery('ACCESS_PROFILE', name), `has access profile ${name}`);
    } else if (type === 'IDENTITY_PROFILE') {
      await take(`identityProfile.name.exact:${q(name)}`, `in identity profile ${name}`);
    } else if (type === 'LIFECYCLE_STATE') {
      const tech = String(after.technicalName ?? after.name ?? name);
      await take(inState(tech, after), `in lifecycle state ${tech}`);
    } else if (type === 'SOURCE' && before) {
      await take(`@accounts(source.name.exact:${q(name)})`, `has an account on ${name}`);
    }
  }
  return [...picked.values()];
}

export function emptyAnalysis(): Analysis {
  return { findings: [], dependencies: { checked: 0, missing: 0, idOnly: 0, ambiguous: 0 }, access: [], sod: [], workflows: [], lifecycle: [], sources: [], coverage: [], expectedAccess: {} };
}

/** "ENTITLEMENT:y" as "y (entitlement, HR Source)". */
export function accessLabel(x: string, sources?: Record<string, string>): string {
  const i = x.indexOf(':');
  const type = x.slice(0, i);
  const what = type === 'ACCESS_PROFILE' ? 'access profile' : type.toLowerCase();
  const src = sources?.[x];
  return `${x.slice(i + 1)} (${what}${src ? `, ${src}` : ''})`;
}
