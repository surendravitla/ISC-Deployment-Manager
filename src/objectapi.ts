/**
 * Per-object deploy route: creates and updates the object types SailPoint's SP-Config import can't import
 * (access profiles, roles, governance groups, forms, workflows, SoD policies, lifecycle states) through each
 * type's own public API, the same APIs the admin UI uses.
 *
 * Sandbox and target give the same object different ids, so before writing anything every reference is
 * translated by name: owners and other identities, sources, entitlements, access profiles, identity profiles,
 * governance groups and the objects of this deployment. Sandbox ids that appear as plain strings (account
 * actions' source ids, approval schemes' group ids, ids inside workflow steps) are then replaced wherever
 * they occur. A reference that can't be found in the target stops the deploy before the first write.
 */
import { VOLATILE } from './secrets';
import { CLOUD_CLUSTER } from './connectors';
import {
  AccessProfilesApi, CustomFormsApi, GovernanceGroupsApi, LifecycleStatesApi, RolesApi, SODPoliciesApi, SearchApi, WorkflowsApi,
} from 'sailpoint-api-client';
import { EXPORT_REF_TYPES, Ref, collectRefs, knownIdentities } from './analysis';
import { IscClient, IscError } from './client';
import { getNamed, listNamed } from './endpoints';
import { plainIds } from './plainids';
import { GitItem, isRefType as isGitRef } from './gitfiles';
import { ExportDoc, SpItem, isVariable, keyOf, stable, strip } from './spconfig';

/** Types this route writes, in the order they are written (what's used before what uses it). */
export const OBJECT_ROUTE_ORDER = ['GOVERNANCE_GROUP', 'ACCESS_PROFILE', 'ROLE', 'FORM_DEFINITION', 'WORKFLOW', 'SOD_POLICY', 'LIFECYCLE_STATE'];
export type ImportPhase = 'import1' | 'attributes' | 'import2';
export const OBJECT_ROUTE_TYPES = new Set(OBJECT_ROUTE_ORDER);

/**
 * The whole deploy order. Tenant settings and objects nothing depends on come first; governance groups and password policies before
 * the sources that may point at them; rules, then transforms, then sources; the identity attributes, which name sources, before the
 * identity profiles that fill them; forms before the workflows whose triggers name them; lifecycle states last, after the access they grant.
 */
export const DEPLOY_ORDER: { phase: 'before' | 'sources' | 'after' | ImportPhase; types: string[] }[] = [
  { phase: 'before', types: ['CONNECTOR_RULE', 'ORG_CONFIG', 'BRANDING_CONFIG', 'BRANDING_LOGO', 'PASSWORD_INSTRUCTION', 'GOVERNANCE_GROUP', 'PASSWORD_POLICY', 'CUSTOM_CONNECTOR'] },
  { phase: 'import1', types: ['RULE', 'CONNECTOR_RULE', 'TRANSFORM', 'SOURCE'] },
  { phase: 'sources', types: ['SOURCE', 'CONNECTOR_FILE', 'SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_SUBTYPE', 'MACHINE_CLASSIFICATION', 'MACHINE_MAPPING', 'SOURCE_SCHEDULE', 'SERVICE_DESK_INTEGRATION', 'IDENTITY_OBJECT_CONFIG'] },
  { phase: 'attributes', types: ['IDENTITY_OBJECT_CONFIG'] },
  { phase: 'import2', types: ['IDENTITY_PROFILE'] },
  { phase: 'after', types: ['ACCESS_REQUEST_CONFIG', 'NOTIFICATION_TEMPLATE', 'FORM_DEFINITION', 'WORKFLOW', 'ACCESS_PROFILE', 'APPLICATION', 'ROLE', 'SOD_POLICY', 'LIFECYCLE_STATE', 'TRIGGER_SUBSCRIPTION', 'DELETE'] },
];
/** Which of the imports takes an object. The last one takes every importable object the others didn't, so nothing is left out. */
export const importPhaseOf = (key: string): ImportPhase => { const t = key.split('::')[0]; return t === 'IDENTITY_OBJECT_CONFIG' ? 'attributes' : DEPLOY_ORDER.find((x) => x.phase === 'import1')!.types.includes(t) ? 'import1' : 'import2'; };
const FULL_ORDER = DEPLOY_ORDER.flatMap((s) => s.types);

/** Writes one object of a type the deploy handles itself (sources, workflows, settings...). */
export interface WriteContext {
  client: IscClient;
  resolver: Resolver;
  /** The sandbox object as exported. */
  item: SpItem;
  /** The same with every reference translated for the target. */
  body: any;
  /** The target's object (as read before the deploy), or null for a new one. */
  current: SpItem | null;
  say: (s: string) => void;
}
export type ObjectHandler = (c: WriteContext) => Promise<{ action: 'created' | 'updated' | 'unchanged'; id: string; fields?: string[]; notes?: string[] }>;

/** Fields written for each type (others are read-only or export-only). Update sends only those that differ. */
const FIELDS: Record<string, string[]> = {
  GOVERNANCE_GROUP: ['name', 'description', 'owner'],
  ACCESS_PROFILE: ['name', 'description', 'enabled', 'owner', 'source', 'entitlements', 'requestable', 'accessRequestConfig', 'revocationRequestConfig', 'segments', 'provisioningCriteria', 'additionalOwners', 'accessModelMetadata'],
  ROLE: ['name', 'description', 'enabled', 'owner', 'accessProfiles', 'entitlements', 'membership', 'requestable', 'accessRequestConfig', 'revocationRequestConfig', 'segments', 'additionalOwners', 'accessModelMetadata'],
  FORM_DEFINITION: ['name', 'description', 'owner', 'formInput', 'formElements', 'formConditions'],
  WORKFLOW: ['name', 'description', 'owner', 'definition', 'enabled', 'trigger'],
  SOD_POLICY: ['name', 'description', 'ownerRef', 'externalPolicyReference', 'policyQuery', 'compensatingControls', 'correctionAdvice', 'state', 'tags', 'violationOwnerAssignmentConfig', 'secondaryOwnerRefs', 'allowedControls', 'level', 'scheduled', 'type', 'conflictingAccessCriteria'],
  LIFECYCLE_STATE: ['name', 'technicalName', 'description', 'enabled', 'accountActions', 'accessProfileIds', 'emailNotificationOption', 'identityState', 'accessActionConfiguration', 'priority'],
};
/** What an export says about an object and SailPoint works out itself: never sent. */
const READ_ONLY = new Set(['id', 'created', 'modified', 'creator', 'createdBy', 'modifiedBy', 'usedBy', 'members', 'memberCount', 'connections', 'connectionCount', 'segmentRefs', 'accessProfileRefs',
  'accountActionRefs', 'identityProfileRef', 'identityCount', 'dimensionRefs', 'dimensions', 'dimensional', 'legacyMembershipInfo', 'privilegeLevel', 'executionCount', 'failureCount', 'sources', 'references']);
/** Fields SailPoint has added since this version was made: passed on as they are, never dropped without a word. */
export const fieldsNotKnown = (type: string, o: any): string[] => (FIELDS[type] ? Object.keys(o ?? {}).filter((f) => !FIELDS[type].includes(f) && !(FIXED[type] ?? []).includes(f) && !READ_ONLY.has(f) && !VOLATILE.has(f) && !f.startsWith('__')
  && o[f] !== undefined && o[f] !== null) : []);
const MOST_DESCRIPTION = 2000;
/** Fields an update can't change. */
const FIXED: Record<string, string[]> = { ACCESS_PROFILE: ['source'], LIFECYCLE_STATE: ['technicalName'], SOD_POLICY: ['type', 'policyQuery'] };
const fieldWord = (f: string): string => ({ technicalName: 'the technical name', policyQuery: 'the query', source: 'the source', type: 'the type' })[f] ?? f;

export interface ObjectChange {
  key: string;
  action: 'created' | 'updated' | 'unchanged';
  id: string;
  /** Fields written on update. */
  fields?: string[];
  /** Fields that are not as planned: SailPoint kept one filled that should be empty, or doesn't take one it has added elsewhere. */
  notCleared?: string[];
  /** Fields of an object SailPoint made itself and lets nobody change: the name of a profile's first states. They stay as they are. */
  kept?: string[];
}

const LIVE = new Set(['IDENTITY', 'ENTITLEMENT', 'CLUSTER']);
const isRefType = (t: string) => !!EXPORT_REF_TYPES[t] || LIVE.has(t);
const hex32 = /^[0-9a-f]{32}$/i;
const dashed = (id: string) => (hex32.test(id) ? `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}` : id);
/** Who has this name in any capitals: by user name, otherwise by display name. */
function anyCapitals(hits: any[], name: string): any[] {
  const is = (x: unknown) => String(x ?? '').toLowerCase() === name.toLowerCase();
  const byName = hits.filter((h) => is(h.name));
  return byName.length ? byName : hits.filter((h) => is(h.displayName));
}
const plain = (id: string) => id.replace(/-/g, '');

/** Finds target ids by name, for configuration objects, identities and entitlements. */
export class Resolver {
  private readonly config = new Map<string, string>();
  private readonly cache = new Map<string, string | null>();
  /** References prefetch searched for and found none or several of. */
  /** Names more than one person has. */
  several = new Set<string>();
  private readonly settled = new Set<string>();
  /** Sandbox id (any format) → target id. */
  readonly ids = new Map<string, string>();
  /** Objects of this deployment that don't exist in the target yet (resolved once created). */
  readonly pending = new Set<string>();

  private segments: Promise<any[]> | null = null;

  /** Identities the target's own objects already point to, by name (search doesn't index all of them). */
  private readonly identities: Map<string, string>;

  /** Owners matched by alias, entitlements by source, attribute and value (Settings, Features). */
  /** Ids already matched to the target's when planning (matchrefs.ts): used as they are. */
  matched = new Set<string>();
  /** Ids, in the sandbox, of the objects of this deployment: each gets its id in the target once it is written. */
  own = new Set<string>();
  /** The objects come from another tenant or from Git: an id in them that nothing names is another one here. */
  fromSandbox: boolean;

  constructor(private readonly client: IscClient, target: ExportDoc, private readonly source: IscClient | null = null) {
    this.fromSandbox = source !== null;
    this.identities = knownIdentities(target.objects);
    for (const o of target.objects) {
      const id = String(o.self?.id ?? o.object?.id ?? '');
      if (id) this.config.set(keyOf(o).toLowerCase(), id);
    }
    // SailPoint leaves some rules out of exports. When the target's own objects point to one by name and id,
    // that id is the rule's id in the target.
    const refs: Ref[] = [];
    for (const o of target.objects) collectRefs(keyOf(o), o.object ?? {}, '', refs);
    for (const ref of refs) {
      if (!ref.name || !ref.id || !EXPORT_REF_TYPES[ref.type]) continue;
      const k = `${ref.type}::${ref.name}`.toLowerCase();
      if (!EXPORT_REF_TYPES[ref.type].some((t) => this.config.has(`${t}::${ref.name}`.toLowerCase()))) this.config.set(k, ref.id);
    }
  }

  /** The ids of all that share a name. */
  private readonly oneOf = new Map<string, Set<string>>();
  private among(sig: string, hits: any[]): void { if (hits.length > 1) this.oneOf.set(sig, new Set(hits.map((h) => plain(String(h.id))))); }

  /** How many in the target share this name, when it is more than one. */
  sharing(type: string, name: string, sourceName?: string): number { return this.oneOf.get(`${type}|${name}|${type === 'IDENTITY' ? '' : sourceName ?? ''}|`)?.size ?? 0; }

  created(key: string, id: string, sandboxId?: string): void {
    this.config.set(key.toLowerCase(), id);
    this.pending.delete(key);
    if (sandboxId) this.map(sandboxId, id);
  }

  map(sandboxId: string, targetId: string): void {
    if (!sandboxId || !targetId || sandboxId === targetId) return;
    this.ids.set(dashed(sandboxId), targetId.includes('-') || !hex32.test(targetId) ? targetId : dashed(targetId));
    this.ids.set(plain(sandboxId), plain(targetId));
    // Last, so that it wins: the id as this object holds it becomes the target's id as SailPoint writes it there. A lifecycle
    // state refuses an access profile whose id has dashes that SailPoint's own hasn't.
    this.ids.set(sandboxId, targetId);
  }

  private async search(index: string, query: string): Promise<any[]> {
    const api = this.client.api(SearchApi);
    return ((await this.client.call(`Search ${index}`, () => api.searchPostV1({ search: { indices: [index], query: { query } } as any, limit: 250 }))) ?? []) as any[];
  }

  /**
   * Looks up the owners and entitlements these objects name, 40 to a search, so writing or checking many objects
   * doesn't search once per reference (SailPoint limits searches per tenant). What a search can't settle (a full page,
   * no single match) is left to resolve, which looks it up on its own as before.
   */
  async prefetch(items: SpItem[]): Promise<void> {
    const people = new Set<string>();
    const ents = new Map<string, { name: string; source?: string }>();
    const walk = (node: any, sourceOf?: string): void => {
      if (Array.isArray(node)) { for (const x of node) walk(x, sourceOf); return; }
      if (!node || typeof node !== 'object') return;
      if (node.type === 'IDENTITY' && node.name && !this.identities.has(String(node.name)) && !this.matched.has(String(node.id))) people.add(String(node.name));
      if (node.type === 'ENTITLEMENT' && node.name && !this.matched.has(String(node.id))) {
        const source = node.sourceName ? String(node.sourceName) : sourceOf;
        ents.set(`${node.name}|${source ?? ''}`, { name: String(node.name), source });
      }
      for (const v of Object.values(node)) walk(v, sourceOf);
    };
    for (const it of items) walk(it.object ?? {}, it.object?.source?.name ? String(it.object.source.name) : undefined);
    const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / 40) }, (_, i) => xs.slice(i * 40, i * 40 + 40));
    const many = async (index: string, query: string) => {
      const api = this.client.api(SearchApi);
      return ((await this.client.call(`Search ${index}`, () => api.searchPostV1({ search: { indices: [index], query: { query } } as any, limit: 250 }))) ?? []) as any[];
    };
    const unseen: string[] = [];
    for (const part of chunks([...people])) {
      const hits = await many('identities', part.map((n) => `name.exact:${JSON.stringify(n)} OR displayName.exact:${JSON.stringify(n)}`).join(' OR ')).catch(() => null);
      if (!hits || hits.length >= 250) continue;
      for (const n of part) {
        // The same rule as resolve: one by name, otherwise one by display name.
        let mine = hits.filter((h) => h.name === n);
        if (mine.length !== 1) mine = hits.filter((h) => h.displayName === n || h.name === n);
        if (mine.length === 1) this.cache.set(`IDENTITY|${n}||`, String(mine[0].id));
        else if (!mine.length) unseen.push(n);
        else { this.settled.add(`IDENTITY|${n}||`); this.several.add(n); this.among(`IDENTITY|${n}||`, mine); }
      }
    }
    // Not written this way: once more, whatever the capitals. A user name is the same one in capitals.
    for (const part of chunks(unseen)) {
      const hits = await many('identities', part.map((n) => `name:${JSON.stringify(n)} OR displayName:${JSON.stringify(n)}`).join(' OR ')).catch(() => null);
      if (!hits || hits.length >= 250) continue;
      for (const n of part) {
        const mine = anyCapitals(hits, n);
        if (mine.length === 1) this.cache.set(`IDENTITY|${n}||`, String(mine[0].id));
        else { this.settled.add(`IDENTITY|${n}||`); if (mine.length) this.several.add(n); }
      }
    }
    for (const part of chunks([...ents.values()])) {
      const query = part.map((e) => `(name.exact:${JSON.stringify(e.name)}${e.source ? ` AND source.name.exact:${JSON.stringify(e.source)}` : ''})`).join(' OR ');
      const hits = await many('entitlements', query).catch(() => null);
      if (!hits || hits.length >= 250) continue;
      for (const e of part) {
        const mine = hits.filter((h) => h.name === e.name && (!e.source || h.source?.name === e.source));
        if (mine.length === 1) this.cache.set(`ENTITLEMENT|${e.name}|${e.source ?? ''}|`, String(mine[0].id));
        else { this.settled.add(`ENTITLEMENT|${e.name}|${e.source ?? ''}|`); this.among(`ENTITLEMENT|${e.name}|${e.source ?? ''}|`, mine); }
      }
    }
  }

  /** Target id for a reference, "pending" for an object of this deployment not created yet, or null. */
  async resolve(type: string, name: string, sourceName?: string, sandboxId?: string): Promise<string | null> {
    if (sandboxId && this.matched.has(sandboxId)) return sandboxId;
    // SailPoint's own cluster in front of its cloud: a source gets it by itself.
    if (type === 'CLUSTER' && name === CLOUD_CLUSTER) return 'pending';
    // A person is found by name alone, whatever source the object that names them belongs to.
    const sig = `${type}|${name}|${type === 'IDENTITY' ? '' : sourceName ?? ''}|`;
    if (this.cache.has(sig) && this.cache.get(sig) !== null) return this.cache.get(sig)!;
    // Several have this name, and the id is one of theirs: an object put back as the target had it.
    if (sandboxId && this.oneOf.get(sig)?.has(plain(sandboxId))) return sandboxId;
    // Prefetch already searched for it and found none, or several: searching again one by one finds the same.
    if (this.settled.has(sig)) return null;
    let id: string | null = null;
    if (EXPORT_REF_TYPES[type]) {
      for (const t of EXPORT_REF_TYPES[type]) {
        const k = `${t}::${name}`;
        if (this.pending.has(k)) return 'pending';
        id = this.config.get(k.toLowerCase()) ?? null;
        if (id) break;
      }
    } else if (type === 'SEGMENT') {
      this.segments ??= listNamed<any>(this.client, 'List segments', 'segments').catch(() => [] as any[]);
      const hits = (await this.segments).filter((s) => s.name === name);
      id = hits.length === 1 ? String(hits[0].id) : null;
    } else if (type === 'CLUSTER') {
      const all = await listNamed<any>(this.client, 'List clusters', 'clusters').catch(() => [] as any[]);
      const hits = all.filter((c) => c.name === name);
      id = hits.length === 1 ? String(hits[0].id) : null;
    } else if (type === 'IDENTITY' && this.identities.has(name)) {
      id = this.identities.get(name)!;
    } else if (type === 'IDENTITY') {
      const q = JSON.stringify(name);
      let hits = (await this.search('identities', `name.exact:${q}`)).filter((h) => h.name === name);
      if (hits.length !== 1) hits = (await this.search('identities', `displayName.exact:${q}`)).filter((h) => h.displayName === name || h.name === name);
      if (!hits.length) hits = anyCapitals(await this.search('identities', `name:${q} OR displayName:${q}`), name);
      id = hits.length === 1 ? String(hits[0].id) : null;
      if (id === null) { this.settled.add(sig); if (hits.length > 1) this.several.add(name); this.among(sig, hits); }
    } else if (type === 'ENTITLEMENT') {
      const q = `name.exact:${JSON.stringify(name)}${sourceName ? ` AND source.name.exact:${JSON.stringify(sourceName)}` : ''}`;
      const hits = (await this.search('entitlements', q)).filter((h) => h.name === name && (!sourceName || h.source?.name === sourceName));
      id = hits.length === 1 ? String(hits[0].id) : null;
      this.among(sig, hits);
    }
    this.cache.set(sig, id);
    return id ?? (sandboxId && this.oneOf.get(sig)?.has(plain(sandboxId)) ? sandboxId : null);
  }

  /** The name of a sandbox governance group known only by id (approval schemes), from the sandbox tenant. */
  async sandboxGroupName(id: string): Promise<string | null> {
    if (!this.source) return null;
    try {
      const g: any = await this.source.call('Read sandbox governance group', () => this.source!.api(GovernanceGroupsApi).getWorkgroupV1({ id }));
      return g?.name ? String(g.name) : null;
    } catch {
      return null;
    }
  }
}

/** Translates every reference in a copy of the object. Returns the problems (unresolvable references). */
export async function translate(it: SpItem, r: Resolver, dryRun = false): Promise<{ body: any; problems: string[] }> {
  const key = keyOf(it);
  const body = structuredClone(it.object ?? {});
  const problems: string[] = [];
  const sourceOf = body?.source?.name ? String(body.source.name) : undefined;

  const walk = async (node: any, path: string): Promise<void> => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) await walk(node[i], `${path}[${i}]`);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const t = typeof node.type === 'string' ? node.type : '';
    if (path && isRefType(t) && node.name && !isVariable(node.name)) {
      const id = await r.resolve(t, String(node.name), node.sourceName ? String(node.sourceName) : sourceOf, node.id ? String(node.id) : undefined);
      if (!id) {
        const from = node.sourceName ? String(node.sourceName) : sourceOf, many = r.sharing(t, String(node.name), from);
        problems.push(many ? `${key}: ${path} needs ${t.toLowerCase().replace(/_/g, ' ')} "${node.name}", and the target has ${many} with that name${t === 'ENTITLEMENT' ? `${from ? ` on ${from}` : ''}. Only the attribute and the value tell them apart, which a file in Git doesn't have. Deploy it from the sandbox instead` : ''}.`
          : `${key}: ${path} needs ${t.toLowerCase().replace(/_/g, ' ')} "${node.name}", which wasn't found in the target${t === 'ENTITLEMENT' ? ' (aggregate its source first)' : ''}.`);
      }
      else if (id !== 'pending') {
        if (node.id) r.map(String(node.id), id);
        node.id = id;
      }
      if (node.sourceName && node.sourceId) {
        const sid = await r.resolve('SOURCE', String(node.sourceName));
        if (sid && sid !== 'pending') {
          r.map(plain(String(node.sourceId)), sid);
          node.sourceId = String(node.sourceId).includes('-') ? dashed(sid) : sid;
        }
      }
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'usedBy') await walk(v, path ? `${path}.${k}` : k);
  };
  await walk(body, '');

  // Objects from Git say what the ids they hold as plain text are called.
  const known = new Set<string>();
  for (const ref of (it as GitItem).references ?? []) {
    if (r.ids.has(ref.id) || r.matched.has(ref.id) || !isGitRef(ref.type)) { known.add(ref.id); continue; }
    const id = await r.resolve(ref.type, ref.name, ref.type === 'ENTITLEMENT' ? ref.source ?? sourceOf : undefined);
    if (!id) problems.push(`${key}: uses ${ref.type.toLowerCase().replace(/_/g, ' ')} "${ref.name}", which wasn't found in the target.`);
    else if (id !== 'pending') r.map(ref.id, id);
    known.add(ref.id);
  }
  if (r.fromSandbox) {
    for (const x of plainIds(it)) {
      if (known.has(x.id) || r.ids.has(x.id) || r.own.has(x.id) || r.matched.has(x.id) || x.type === 'GOVERNANCE_GROUP') continue;
      problems.push(`${key}: uses ${/^[aeiou]/i.test(x.type) ? 'an' : 'a'} ${x.type.toLowerCase().replace(/_/g, ' ')} whose name couldn't be read in the sandbox (${x.id}), so it can't be found in the target.`);
    }
  }

  // Approval schemes name governance groups by sandbox id only.
  const schemes = [...(body.accessRequestConfig?.approvalSchemes ?? []), ...(body.revocationRequestConfig?.approvalSchemes ?? [])];
  for (const s of schemes) {
    if (String(s?.approverType ?? '').toUpperCase() !== 'GOVERNANCE_GROUP' || !s.approverId || known.has(String(s.approverId)) || r.ids.has(String(s.approverId))) continue;
    const name = await r.sandboxGroupName(String(s.approverId));
    const id = name ? await r.resolve('GOVERNANCE_GROUP', name) : null;
    if (!id) problems.push(`${key}: an approval step uses governance group ${name ? `"${name}"` : String(s.approverId)}, which wasn't found in the target.`);
    else if (id !== 'pending') r.map(String(s.approverId), id);
  }
  // Lifecycle states belong to an identity profile.
  if (it.self?.type === 'LIFECYCLE_STATE') {
    const p = body.identityProfileRef?.name;
    if (!p) problems.push(`${key}: the export doesn't say which identity profile this lifecycle state belongs to.`);
  }
  // SailPoint takes one without entitlements only while it is off.
  if (it.self?.type === 'ACCESS_PROFILE' && body.enabled === true && !body.entitlements?.length) problems.push(`${key}: it is switched on and has no entitlements, and SailPoint refuses that. Add an entitlement, or switch it off.`);
  if (it.self?.type === 'SOD_POLICY' && body.policyQuery !== undefined) {
    // SailPoint writes the query of a policy with two lists itself. One written by hand can name objects by their id.
    if (String(body.type ?? '').toUpperCase() !== 'GENERAL') delete body.policyQuery;
    else if (r.fromSandbox) {
      const unknown = [...new Set(String(body.policyQuery).match(/\b(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi) ?? [])].filter((id) => !known.has(id) && !r.ids.has(id) && !r.own.has(id));
      if (unknown.length) problems.push(`${key}: its query names ${unknown.length === 1 ? 'an object' : 'objects'} by id (${unknown.slice(0, 3).join(', ')}), and that id is another one in the target. Write the query with names in the sandbox, then plan again.`);
    }
  }
  if (dryRun) return { body, problems };

  // Sandbox ids used as plain strings (sourceIds, approverId, ids inside workflow steps).
  let text = JSON.stringify(body);
  for (const [from, to] of [...r.ids.entries()].sort((a, b) => b[0].length - a[0].length)) text = text.split(from).join(to);
  return { body: JSON.parse(text), problems };
}

const pick = (o: any, keys: string[]) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const same = (a: unknown, b: unknown) => stable(a ?? null) === stable(b ?? null);

/**
 * SailPoint checks a workflow owner's name against its id, and not always by the name its other calls give that person.
 * The id says who it is: refused for the name, it is sent without one.
 */
export async function withOwnerOf<T>(body: any, send: (body: any) => Promise<T>): Promise<T> {
  try { return await send(body); } catch (e) {
    if (!(e instanceof IscError) || e.status !== 400 || !body?.owner?.id || !/owner\.name does not match/i.test(e.message)) throw e;
    return send({ ...body, owner: { type: body.owner.type ?? 'IDENTITY', id: body.owner.id } });
  }
}

/** A state the target's profile has under this technical name, or this name, as SailPoint lists it now. */
async function stateThere(client: IscClient, body: any): Promise<SpItem | undefined> {
  const list = (await client.call(`List lifecycle states for ${body.name}`, () => client.api(LifecycleStatesApi).getLifecycleStatesV1({ identityProfileId: body.__profileId, limit: 250 } as any))) as any[] | undefined;
  const low = (v: unknown) => String(v ?? '').toLowerCase();
  const hit = (list ?? []).find((s) => low(s.technicalName) && low(s.technicalName) === low(body.technicalName)) ?? (list ?? []).find((s) => low(s.name) === low(body.name));
  return hit ? { version: 1, self: { type: 'LIFECYCLE_STATE', id: String(hit.id), name: String(hit.name) }, object: hit } : undefined;
}

async function createOne(client: IscClient, type: string, body: any): Promise<{ id: string; notTaken: string[] }> {
  const others = fieldsNotKnown(type, body);
  if (!others.length) return { id: await createWith(client, type, body, pick(body, FIELDS[type])), notTaken: [] };
  // One field it doesn't take must not stop the object: then without them, and the check after the deploy names them.
  return createWith(client, type, body, pick(body, [...FIELDS[type], ...others])).then((id) => ({ id, notTaken: [] as string[] }), async (e) => {
    if (!(e instanceof IscError) || e.status !== 400) throw e;
    return { id: await createWith(client, type, body, pick(body, FIELDS[type])), notTaken: others };
  });
}

async function createWith(client: IscClient, type: string, body: any, b: any): Promise<string> {
  const what = `Create ${type} ${body.name}`;
  let made: any;
  switch (type) {
    case 'GOVERNANCE_GROUP': made = await client.call(what, () => client.api(GovernanceGroupsApi).createWorkgroupV1({ workgroupDto: b as any })); break;
    case 'ACCESS_PROFILE': made = await client.call(what, () => client.api(AccessProfilesApi).createAccessProfileV1({ accessProfile: b as any })).catch((e) => {
      // SailPoint says so of entitlements that are there, when no account of the source can hold them.
      if (b.entitlements?.length && /Required field \\*"ENTITLEMENT\\*" was missing or empty/.test(String(e?.message))) e.message += ' The entitlements were sent and exist in the target. SailPoint answers this when they are not tied to the accounts of the source: in the source, open Account Schema and set the entitlement type of the field that holds them. For a connector of your own, add "schemaObjectType" to that field in its connector-spec.json.';
      throw e;
    }); break;
    case 'ROLE': made = await client.call(what, () => client.api(RolesApi).createRoleV1({ role: b as any })); break;
    case 'FORM_DEFINITION': made = await client.call(what, () => client.api(CustomFormsApi).createFormDefinitionV1({ body: b as any })); break;
    case 'WORKFLOW': made = await withOwnerOf(b, (x) => client.call(what, () => client.api(WorkflowsApi).createWorkflowV1({ createWorkflowV1Request: x as any }))); break;
    case 'SOD_POLICY': made = await client.call(what, () => client.api(SODPoliciesApi).createSodPolicyV1({ sodPolicy: b as any })); break;
    case 'LIFECYCLE_STATE': made = await client.call(what, () => client.api(LifecycleStatesApi).createLifecycleStateV1({ identityProfileId: body.__profileId, lifecycleState: b as any })); break;
    default: throw new IscError(`No create API for ${type}`);
  }
  const id = String(made?.id ?? '');
  if (!id) throw new IscError(`${what}: SailPoint returned no id`);
  return id;
}

/** Not asked for, or switched off: SailPoint gives back either, and the plan calls them the same. So nothing is written, and nothing is reported. */
const sameHow = (f: string, a: unknown, b: unknown): boolean => same(a, b) || (/^(accessRequest|revocationRequest)Config$/.test(f) && same(strip(a ?? null), strip(b ?? null)));
const nothingIn = (v: unknown): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

async function updateOne(client: IscClient, type: string, id: string, body: any, current: any): Promise<{ fields: string[]; notCleared: string[]; kept?: string[] }> {
  const fixed = (FIXED[type] ?? []).filter((f) => body[f] !== undefined && !same(body[f], current?.[f]));
  if (fixed.length) throw new IscError(`${type} "${body.name}": SailPoint doesn't let ${fixed.map(fieldWord).join(' and ')} of an existing one be changed. Give the changed one a new name, or delete it in the target and deploy it again.`);
  const fields = FIELDS[type].filter((f) => body[f] !== undefined && !(FIXED[type] ?? []).includes(f) && !sameHow(f, body[f], current?.[f]));
  const others = fieldsNotKnown(type, body).filter((f) => !same(body[f], current?.[f]));
  if (!fields.length && !others.length) return { fields: [], notCleared: [] };
  const what = `Update ${type} ${body.name}`;
  let whole = FIELDS[type];
  const write = async (ops: { op: string; path: string; value?: unknown }[]): Promise<void> => {
  switch (type) {
    case 'GOVERNANCE_GROUP': await client.call(what, () => client.api(GovernanceGroupsApi).patchWorkgroupV1({ id, jsonPatchOperation: ops as any })); break;
    case 'ACCESS_PROFILE': await client.call(what, () => client.api(AccessProfilesApi).patchAccessProfileV1({ id, jsonPatchOperation: ops as any })); break;
    case 'ROLE': await client.call(what, () => client.api(RolesApi).patchRoleV1({ id, jsonPatchOperation: ops as any })); break;
    case 'FORM_DEFINITION': await client.call(what, () => client.api(CustomFormsApi).patchFormDefinitionV1({ formDefinitionID: id, body: ops as any })); break;
    case 'WORKFLOW': await withOwnerOf(pick({ ...current, ...body }, whole), (x) => client.call(what, () => client.api(WorkflowsApi).putWorkflowV1({ id, workflowBody: x as any }))); break;
    // Two lists: only the changed fields. Sending the whole policy with another list and another owner ends in an error inside SailPoint,
    // with part of it written. One with a query takes nothing but the whole policy.
    case 'SOD_POLICY': if (String(current?.type ?? body.type ?? '').toUpperCase() !== 'GENERAL') {
      await client.call(what, () => client.api(SODPoliciesApi).patchSodPolicyV1({ id, jsonPatchOperation: ops as any }));
    } else await client.call(what, () => client.api(SODPoliciesApi).putSodPolicyV1({ id, sodPolicy: pick({ ...current, ...body }, whole) as any })); break;
    case 'LIFECYCLE_STATE': await client.call(what, () => client.api(LifecycleStatesApi).updateLifecycleStatesV1({ identityProfileId: body.__profileId, lifecycleStateId: id, jsonPatchOperation: ops as any } as any)); break;
    default: throw new IscError(`No update API for ${type}`);
  }
  };
  const ops = fields.map((f) => ({ op: 'replace', path: `/${f}`, value: body[f] }));
  // SailPoint often refuses a whole change without saying which part it doesn't take: then one field at a time, and the refused ones are named.
  const kept: string[] = [], isKept = (e: unknown): boolean => type === 'LIFECYCLE_STATE' && /read.only field/i.test(String((e as Error)?.message ?? ''));
  if (ops.length) await write(ops).catch(async (e) => {
    if (ops.length === 1 && isKept(e)) { kept.push(ops[0].path.slice(1)); return; }
    const single = ['GOVERNANCE_GROUP', 'ACCESS_PROFILE', 'ROLE', 'FORM_DEFINITION', 'LIFECYCLE_STATE'].includes(type);
    if (!single || ops.length < 2 || !(e instanceof IscError) || e.status !== 400) throw e;
    let open = ops;
    let why: { field: string; e: unknown }[] = [];
    // One can need another: as long as something is taken, the rest is asked again.
    for (let before = -1; open.length && open.length !== before;) {
      before = open.length;
      why = [];
      const refused: typeof ops = [];
      for (const op of open) await write([op]).catch(async (e1) => {
        if (!(e1 instanceof IscError) || e1.status !== 400) throw e1;
        // A field that was never filled is shown as empty, and can only be added, not replaced.
        if (nothingIn(current?.[op.path.slice(1)]) && op.value !== null) {
          const added = await write([{ ...op, op: 'add' }]).then(() => true, (e2) => { if (!(e2 instanceof IscError) || e2.status !== 400) throw e2; return false; });
          if (added) return;
        }
        refused.push(op);
        why.push({ field: op.path.slice(1), e: e1 });
      });
      open = refused;
    }
    const own = why.filter((x) => isKept(x.e)).map((x) => x.field);
    kept.push(...own);
    open = open.filter((op) => !own.includes(op.path.slice(1)));
    why = why.filter((x) => !own.includes(x.field));
    if (!open.length) return;
    if (open.length === ops.length) throw e;
    if (open.length) throw Object.assign(new IscError(`SailPoint refused ${open.length === 1 ? 'this field' : 'these fields'} of ${body.name}: ${why.map((x) => `${x.field} = ${JSON.stringify(body[x.field]).slice(0, 200)}`).join('; ')}. The others were written. Its answer: ${(why[0].e as Error).message}`), { status: 400, partly: true });
  });
  const notTaken: string[] = [];
  const oneByOne = !(type === 'WORKFLOW' || (type === 'SOD_POLICY' && String(current?.type ?? body.type ?? '').toUpperCase() === 'GENERAL'));
  if (others.length && !oneByOne) whole = [...FIELDS[type], ...others];
  for (const f of oneByOne ? others : others.slice(0, 1)) {
    await write([{ op: f in (current ?? {}) ? 'replace' : 'add', path: `/${f}`, value: body[f] }]).then(() => { fields.push(...(oneByOne ? [f] : others)); }, (e) => {
      if (!(e instanceof IscError) || e.status !== 400) throw e;
      notTaken.push(...(oneByOne ? [f] : others));
    });
  }
  // SailPoint accepts an update that empties a field and can leave the field as it was: read back, and asked in another way.
  let left = fields.filter((f) => body[f] === null);
  const filled = async (): Promise<string[]> => {
    const now = await readOne(client, type, id, body).catch(() => null);
    return now ? left.filter((f) => now[f] !== null && now[f] !== undefined && now[f] !== '') : [];
  };
  if (left.length) left = await filled();
  for (const how of ['remove', 'blank']) {
    if (!left.length || type === 'WORKFLOW' || type === 'SOD_POLICY') break;
    for (const f of left) {
      if (how === 'blank' && typeof current?.[f] !== 'string') continue;
      await write([how === 'remove' ? { op: 'remove', path: `/${f}` } : { op: 'replace', path: `/${f}`, value: '' }]).catch(() => undefined);
    }
    left = await filled();
  }
  // SailPoint gives its own states an identity state and never lets it be empty: it stays, and is no fault of the deployment.
  if (type === 'LIFECYCLE_STATE' && left.includes('identityState')) { left = left.filter((f) => f !== 'identityState'); kept.push('identityState'); }
  return { fields: fields.filter((f) => !kept.includes(f)), notCleared: [...left, ...notTaken], ...(kept.length ? { kept } : {}) };
}

/**
 * No two states of a profile may have the same priority, and SailPoint gives a new profile states of its own. One that this deployment
 * writes too steps aside until its turn. Is it another one, the target's number stays (true), and the page says so.
 */
async function roomForPriority(client: IscClient, it: SpItem, body: any, cur: SpItem | undefined, items: SpItem[], current: Map<string, SpItem>): Promise<boolean> {
  if (body.priority === undefined || body.priority === null || Number((cur?.object as any)?.priority) === Number(body.priority)) return false;
  const list = ((await client.call(`List lifecycle states for ${body.name}`, () => client.api(LifecycleStatesApi).getLifecycleStatesV1({ identityProfileId: body.__profileId, limit: 250 } as any))) ?? []) as any[];
  const low = (v: unknown) => String(v ?? '').toLowerCase(), profile = String(it.object?.identityProfileRef?.name ?? '');
  const holder = list.find((s) => Number(s.priority) === Number(body.priority) && String(s.id) !== String(cur?.self?.id ?? cur?.object?.id) && low(s.technicalName) !== low(body.technicalName));
  if (!holder) return false;
  const ours = items.filter((x) => x.self?.type === 'LIFECYCLE_STATE' && (!profile || String((x.object as any)?.identityProfileRef?.name ?? '') === profile));
  const free = Math.max(...list.map((s) => Number(s.priority) || 0), ...ours.map((x) => Number((x.object as any)?.priority) || 0)) + 10;
  const comes = ours.find((x) => low((x.object as any)?.technicalName) === low(holder.technicalName) && (x.object as any)?.priority != null);
  if (!comes) { body.priority = (cur?.object as any)?.priority ?? free; return true; }
  await client.call(`Move ${holder.name} aside`, () => client.api(LifecycleStatesApi).updateLifecycleStatesV1({ identityProfileId: body.__profileId, lifecycleStateId: String(holder.id), jsonPatchOperation: [{ op: 'replace', path: '/priority', value: free }] } as any));
  for (const c of current.values()) if (String(c.self?.id ?? (c.object as any)?.id) === String(holder.id) && c.object) (c.object as any).priority = free;
  return false;
}

/** One object as the target has it now; null for a type with no call of its own here. */
async function readOne(client: IscClient, type: string, id: string, body: any): Promise<any> {
  const what = `Read back ${type} ${body.name}`;
  switch (type) {
    case 'GOVERNANCE_GROUP': return client.call(what, () => client.api(GovernanceGroupsApi).getWorkgroupV1({ id }));
    case 'ACCESS_PROFILE': return client.call(what, () => client.api(AccessProfilesApi).getAccessProfileV1({ id }));
    case 'ROLE': return client.call(what, () => client.api(RolesApi).getRoleV1({ id }));
    case 'FORM_DEFINITION': return client.call(what, () => client.api(CustomFormsApi).getFormDefinitionByKeyV1({ formDefinitionID: id }));
    case 'LIFECYCLE_STATE': return client.call(what, () => client.api(LifecycleStatesApi).getLifecycleStateV1({ identityProfileId: body.__profileId, lifecycleStateId: id }));
    default: return null;
  }
}

const orderOf = (k: string) => {
  const t = k.split('::')[0];
  const i = FULL_ORDER.lastIndexOf(t);
  return i < 0 ? FULL_ORDER.length : i;
};

/** Checks, without writing, that every object can be written: all references resolve. */
/** Attributes of the access model, and their values, that these objects have and the target doesn't know. */
async function missingMetadata(client: IscClient, items: SpItem[]): Promise<string[]> {
  const uses = items.map((it) => ({ key: keyOf(it), attributes: (it.object?.accessModelMetadata?.attributes ?? []) as any[] })).filter((x) => x.attributes.length);
  if (!uses.length) return [];
  const there = await listNamed<any>(client, 'List access model metadata', 'access_model_metadata').catch(() => null);
  if (!there) return [];
  const out: string[] = [];
  for (const { key, attributes } of uses) for (const a of attributes) {
    const name = `"${a.name || a.key}"`;
    const mine = there.find((x) => x.key === a.key);
    if (!mine) { out.push(`${key}: the access model attribute ${name} isn't in ${client.tenantName}. Add it there first.`); continue; }
    const values = new Set((mine.values ?? []).map((v: any) => String(v?.value ?? v)));
    for (const v of a.values ?? []) if (!values.has(String(v?.value ?? v))) out.push(`${key}: the access model attribute ${name} has no value "${v?.name || v?.value || v}" in ${client.tenantName}. Add it there first.`);
  }
  return out;
}

/** The people that sources and other types with a route of their own name: they are written by id, so each has to be found now, not during the deploy. */
export async function preflightPeople(client: IscClient, items: SpItem[], target: ExportDoc, matched: string[] = []): Promise<string[]> {
  const r = new Resolver(client, target, null);
  r.matched = new Set(matched);
  await r.prefetch(items);
  const problems = new Set<string>();
  for (const it of items) {
    const refs: Ref[] = [];
    collectRefs(keyOf(it), it.object ?? {}, '', refs);
    for (const ref of refs) if (ref.type === 'IDENTITY' && ref.name && !(ref.id && r.matched.has(ref.id)) && !await r.resolve('IDENTITY', ref.name)) {
      problems.add(`${ref.from}: ${ref.path || 'it'} needs identity "${ref.name}", ${r.several.has(ref.name) ? 'and several people in the target have that name. Choose one' : "which wasn't found in the target"}.`);
    }
  }
  return [...problems];
}

export async function preflightObjects(client: IscClient, items: SpItem[], target: ExportDoc, source: IscClient | null = null,
  alsoNew: string[] = [], matched: string[] = []): Promise<string[]> {
  const r = new Resolver(client, target, source);
  r.matched = new Set(matched);
  r.own = new Set(items.map((it) => String(it.self?.id ?? '')));
  r.fromSandbox = true;
  const existing = new Set(target.objects.map((o) => keyOf(o).toLowerCase()));
  const leftOutStates: string[] = [];
  for (const it of items.filter((x) => x.self?.type === 'LIFECYCLE_STATE' && !existing.has(keyOf(x).toLowerCase()))) {
    // The export can leave a state out that is there. Planned as new, a rollback would delete it.
    const profile = target.objects.find((o) => o.self?.type === 'IDENTITY_PROFILE' && o.self.name === it.object?.identityProfileRef?.name);
    if (profile && await stateThere(client, { ...it.object, name: it.object?.name ?? it.self?.name, __profileId: String(profile.self?.id ?? profile.object?.id) }).catch(() => undefined)) {
      leftOutStates.push(`${keyOf(it)} is in ${client.tenantName}, but SailPoint's export left it out. Plan again.`);
    }
  }
  // New objects of this deployment (including ones imported before these are written) count as found.
  for (const k of [...items.map(keyOf), ...alsoNew]) if (!existing.has(k.toLowerCase())) r.pending.add(k);
  await r.prefetch(items);
  const problems: string[] = [...leftOutStates, ...await missingMetadata(client, items)];
  for (const it of [...items].sort((a, b) => orderOf(keyOf(a)) - orderOf(keyOf(b)))) {
    const { body, problems: p } = await translate(it, r, true);
    problems.push(...p);
    const cur = target.objects.find((o) => keyOf(o).toLowerCase() === keyOf(it).toLowerCase())?.object;
    const type = keyOf(it).split('::')[0];
    // SailPoint takes no longer description for a new one or a changed one, and keeps an older, longer one as it is.
    const words = String(body?.description ?? '');
    if ((type === 'ROLE' || type === 'ACCESS_PROFILE') && words.length > MOST_DESCRIPTION && !same(words, String(cur?.description ?? ''))) {
      problems.push(`${keyOf(it)}: its description has ${words.length.toLocaleString('en-US')} characters, and SailPoint accepts ${MOST_DESCRIPTION.toLocaleString('en-US')}. Shorten it in the sandbox and plan again.`);
    }
    if (cur) {
      for (const f of FIXED[type] ?? []) {
        const a = f === 'source' ? body?.source?.name : body?.[f];
        const b = f === 'source' ? cur?.source?.name : cur?.[f];
        if (a !== undefined && !same(a, b)) problems.push(`${keyOf(it)}: SailPoint doesn't let ${fieldWord(f)} of an existing one be changed (the target has ${typeof b === 'string' ? `"${b}"` : JSON.stringify(b)}). Give the changed one a new name, or delete it in the target and plan again.`);
      }
    }
  }
  return problems;
}

/**
 * Writes the objects in dependency order. Stops at the first failure and reports what was already written,
 * so a rollback can restore it.
 */
export async function applyObjects(client: IscClient, items: SpItem[], target: ExportDoc, source: IscClient | null = null,
  say: (s: string) => void = () => undefined,
  o: {
    skip?: Set<string>; onWritten?: (c: ObjectChange) => void;
    /** Just before an object is written, so a deploy stopped mid-call knows which object may have been written. */
    onWriting?: (key: string, action: 'created' | 'updated') => void;
    /** A refusal that holds this object back instead of stopping the deploy: the reason, or null to stop as usual. */
    holdBack?: (key: string, err: unknown) => string | null;
    onHeldBack?: (h: HeldBack) => void;
    /** Types written by their own handler instead of the built-in create and update. */
    handlers?: Record<string, ObjectHandler>;
    /** Ids of the target's that planning matched people and entitlements to. */
    matched?: string[];
    /** Before writing an object: a reason to hold it back without touching it (null: go ahead). */
    preHold?: (key: string) => string | null;
    /** A rollback: everything was there before, so each object stands for itself. One that can't be written stops none of the others. */
    alone?: boolean;
    /** Held back earlier in this deploy (by an import, say): what needs one of these is held back too. */
    heldBefore?: HeldBack[];
  } = {}): Promise<{ changes: ObjectChange[]; heldBack: HeldBack[]; error?: string; cause?: unknown }> {
  const r = new Resolver(client, target, source);
  r.matched = new Set(o.matched ?? []);
  r.own = new Set(items.map((it) => String(it.self?.id ?? '')));
  const current = new Map(target.objects.map((o) => [keyOf(o).toLowerCase(), o]));
  for (const it of items) if (!current.has(keyOf(it).toLowerCase())) r.pending.add(keyOf(it));
  // Objects of this deployment that exist: map their sandbox ids to the target's.
  for (const it of items) {
    const cur = current.get(keyOf(it).toLowerCase());
    if (cur && it.self?.id) r.map(String(it.self.id), String(cur.self?.id ?? cur.object?.id));
  }
  const sorted = usedFirst([...items].sort((a, b) => orderOf(keyOf(a)) - orderOf(keyOf(b))));
  // Written while something they name by id wasn't there yet: a form that calls a workflow made after it, two workflows that call each other.
  const revisit: { it: SpItem; id: string }[] = [];
  const waitsFor = (it: SpItem): boolean => ((it as GitItem).references ?? []).some((x) => r.pending.has(`${x.type}::${x.name}`));
  await r.prefetch(items);
  const heldKeys = new Set((o.heldBefore ?? []).map((h) => h.key.toLowerCase()));
  // What needs a held-back object, directly or through another one, is held back below; its missing reference is no problem.
  for (let more = heldKeys.size > 0; more;) {
    const next = sorted.filter((it) => !heldKeys.has(keyOf(it).toLowerCase()) && refsTo(it).some((ref) => heldKeys.has(ref.toLowerCase())));
    for (const it of next) heldKeys.add(keyOf(it).toLowerCase());
    more = next.length > 0;
  }
  const lacking = new Map<string, string[]>();
  const problems = (await Promise.all(sorted.filter((it) => !heldKeys.has(keyOf(it).toLowerCase())).map(async (it) => { const l = (await translate(it, r, true)).problems; if (l.length) lacking.set(keyOf(it), l); return l; }))).flat();
  if (problems.length && !o.alone) return { changes: [], heldBack: [], error: `These references couldn't be found in ${client.tenantName}, so this step wrote nothing:\n  - ${problems.join('\n  - ')}` };

  const changes: ObjectChange[] = [];
  const heldBack: HeldBack[] = [];
  const hold = (h: HeldBack) => { heldBack.push(h); o.onHeldBack?.(h); };
  for (const it of sorted) {
    const key = keyOf(it);
    const type = key.split('::')[0];
    // Written by an earlier attempt of this deploy (it was paused): already done.
    if (o.skip?.has(key.toLowerCase())) {
      // Stopped before it was pointed at what was made after it.
      const now = current.get(key.toLowerCase()), text = now ? JSON.stringify(now.object ?? {}) : '';
      if (now?.self?.id && ((it as GitItem).references ?? []).some((x) => text.includes(x.id) && r.ids.get(x.id) !== x.id && !r.own.has(String(now.self!.id)))) revisit.push({ it, id: String(now.self.id) });
      continue;
    }
    // Something it needs was held back: hold it back too, so nothing points at a version that isn't there.
    const needs = o.alone ? undefined : refsTo(it).find((ref) => [...(o.heldBefore ?? []), ...heldBack].some((h) => h.key.toLowerCase() === ref.toLowerCase()));
    if (needs) {
      say(`Holding back ${key}: it needs ${needs}, which was held back`);
      hold({ key, reason: `It needs ${needs}, which was held back.`, because: needs });
      continue;
    }
    const early = o.preHold?.(key) ?? (o.alone ? lacking.get(key)?.join(' ') : null) ?? null;
    if (early) {
      say(`Holding back ${key}: ${early}`);
      hold({ key, reason: early });
      continue;
    }
    try {
      const { body, problems: p } = await translate(it, r);
      if (p.length) throw new IscError(p.join(' '));
      const handler = o.handlers?.[type];
      if (handler) {
        const cur0 = current.get(key.toLowerCase()) ?? null;
        say(key.startsWith('DELETE::') ? `Deleting ${key.slice('DELETE::'.length)}` : `${cur0 ? 'Updating' : 'Creating'} ${key}`);
        o.onWriting?.(key, cur0 ? 'updated' : 'created');
        const out = await handler({ client, resolver: r, item: it, body, current: cur0, say });
        if (waitsFor(it)) revisit.push({ it, id: out.id });
        if (out.action === 'created') r.created(key, out.id, it.self?.id ? String(it.self.id) : undefined);
        changes.push({ key, action: out.action, id: out.id, fields: out.fields });
        o.onWritten?.(changes[changes.length - 1]);
        continue;
      }
      if (type === 'LIFECYCLE_STATE') {
        const pid = await r.resolve('IDENTITY_PROFILE', String(it.object?.identityProfileRef?.name ?? ''));
        if (!pid || pid === 'pending') throw new IscError(`identity profile "${it.object?.identityProfileRef?.name}" not found in the target`);
        body.__profileId = pid;
      }
      // SailPoint gives a new profile states of its own, one after the other: one may have come since the tenant was read.
      const cur = current.get(key.toLowerCase()) ?? (type === 'LIFECYCLE_STATE' ? await stateThere(client, body) : undefined);
      const keptAsIs: string[] = type === 'LIFECYCLE_STATE' && await roomForPriority(client, it, body, cur, items, current) ? ['priority'] : [];
      if (cur) {
        const id = String(cur.self?.id ?? cur.object?.id);
        say(`Updating ${key}`);
        o.onWriting?.(key, 'updated');
        const { fields, notCleared, kept } = await updateOne(client, type, id, body, cur.object ?? {});
        if (waitsFor(it)) revisit.push({ it, id });
        changes.push({ key, action: fields.length ? 'updated' : 'unchanged', id, fields, ...(notCleared.length ? { notCleared } : {}), ...(kept || keptAsIs.length ? { kept: [...(kept ?? []), ...keptAsIs] } : {}) });
        o.onWritten?.(changes[changes.length - 1]);
      } else {
        say(`Creating ${key}`);
        o.onWriting?.(key, 'created');
        let id: string, notTaken: string[] = [], kept: string[] | undefined;
        try { ({ id, notTaken } = await createOne(client, type, body)); } catch (e) {
          // It came between the look and the call.
          const now = type === 'LIFECYCLE_STATE' && e instanceof IscError && [400, 409].includes(e.status ?? 0) ? await stateThere(client, body) : undefined;
          if (!now) throw e;
          id = now.self!.id!;
          ({ kept } = await updateOne(client, type, id, body, now.object ?? {}));
        }
        if (waitsFor(it)) revisit.push({ it, id });
        r.created(key, id, it.self?.id ? String(it.self.id) : undefined);
        changes.push({ key, action: 'created', id, ...(notTaken.length ? { notCleared: notTaken } : {}), ...(kept || keptAsIs.length ? { kept: [...(kept ?? []), ...keptAsIs] } : {}) });
        o.onWritten?.(changes[changes.length - 1]);
      }
    } catch (e) {
      const why = o.holdBack?.(key, e) ?? null;
      if (why) {
        say(`Holding back ${key}: ${why}`);
        hold({ key, reason: why });
        continue;
      }
      return { changes, heldBack, error: (e as Error).message.startsWith(`${key}: `) ? (e as Error).message : `${key}: ${(e as Error).message}`, cause: e };
    }
  }
  for (const { it, id } of revisit) {
    const key = keyOf(it), type = key.split('::')[0];
    if (waitsFor(it)) continue;
    try {
      const { body } = await translate(it, r);
      say(`Pointing ${key} at what was made after it`);
      if (type === 'WORKFLOW' && o.handlers?.WORKFLOW) await o.handlers.WORKFLOW({ client, resolver: r, item: it, body, current: { version: 1, self: { type, id, name: it.self?.name }, object: { ...(it.object ?? {}), id } } as SpItem, say });
      else await updateOne(client, type, id, body, {});
    } catch (e) { return { changes, heldBack, error: `${key}: ${(e as Error).message}`, cause: e }; }
  }
  return { changes, heldBack };
}

/** The same order, but an object of a type comes after those of its type that it uses. Two that use each other stay as they were. */
function usedFirst(items: SpItem[]): SpItem[] {
  const by = new Map(items.map((it) => [keyOf(it).toLowerCase(), it])), out: SpItem[] = [], done = new Set<SpItem>();
  const put = (it: SpItem, path: Set<SpItem>): void => {
    if (done.has(it) || path.has(it)) return;
    path.add(it);
    for (const x of (it as GitItem).references ?? []) { const y = by.get(`${x.type}::${x.name}`.toLowerCase()); if (y && x.type === it.self?.type) put(y, path); }
    if (!done.has(it)) { done.add(it); out.push(it); }
  };
  for (const it of items) put(it, new Set());
  return out;
}

/** An object the deploy didn't write because the target refused it for a reason outside the object itself. */
export interface HeldBack {
  key: string;
  reason: string;
  /** Held back because it needs this other held-back object. */
  because?: string;
  /** Deployed later with "Deploy held-back objects". */
  deployedAt?: string;
  /** "Deploy held-back objects" was tried at this time and the target refused the object again. */
  triedAgainAt?: string;
  /** Held back by SailPoint's import (not by its own API): deployed again with an import of its own. */
  via?: 'import';
}

/** Other objects this one refers to, as TYPE::name (references written {type, name} anywhere in it). */
export function refsTo(it: SpItem): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (typeof o.type === 'string' && typeof o.name === 'string' && /^[A-Z_]+$/.test(o.type)) out.add(`${o.type}::${o.name}`);
    Object.values(o).forEach(walk);
  };
  walk(it.object);
  // Transforms, sources and rules that are named without a type: a create policy, a transform or a source's settings.
  const refs: Ref[] = [];
  collectRefs(keyOf(it), it.object ?? {}, '', refs);
  for (const r of refs) if (r.name) for (const t of EXPORT_REF_TYPES[r.type] ?? []) out.add(`${t}::${r.name}`);
  // Named only by an id in a text, such as the filter of a workflow.
  for (const r of (it as GitItem).references ?? []) if (EXPORT_REF_TYPES[r.type]) out.add(`${r.type}::${r.name}`);
  out.delete(keyOf(it));
  return [...out];
}

/** Those that need one of these objects, directly or through another one, with the one each needs. */
export function needing(items: SpItem[], keys: string[]): Map<string, string> {
  const names = new Map(keys.map((k) => [k.toLowerCase(), k])), out = new Map<string, string>();
  const refs = items.map((it) => ({ key: keyOf(it), to: refsTo(it).map((k) => k.toLowerCase()) }));
  for (let more = names.size > 0; more;) {
    more = false;
    for (const x of refs) {
      const hit = names.has(x.key.toLowerCase()) ? undefined : x.to.find((k) => names.has(k));
      if (hit === undefined) continue;
      out.set(x.key, names.get(hit)!); names.set(x.key.toLowerCase(), x.key); more = true;
    }
  }
  return out;
}

/** Every kind of object these ones refer to and SailPoint exports: a deploy reads them to find the target's own ids. */
export function typesNeeded(items: SpItem[]): string[] {
  const named = items.flatMap((it) => [...refsTo(it).map((k) => k.split('::')[0]), ...((it as GitItem).references ?? []).map((r) => r.type)]);
  return [...new Set(named.flatMap((t) => EXPORT_REF_TYPES[t] ?? []))];
}

/**
 * SailPoint brings new features to a sandbox before production. A field that no object of that type has in the target is one, most likely:
 * said before the deploy, since SailPoint refuses it or takes no notice of it there.
 */
export function notThereYet(bundle: ExportDoc, target: ExportDoc, tenant: string): { id: string; key: string; text: string }[] {
  const seen = new Map<string, { n: number; keys: Set<string> }>();
  for (const it of target.objects) {
    const t = String(it.self?.type), s = seen.get(t) ?? { n: 0, keys: new Set<string>() };
    s.n++;
    for (const k of Object.keys(it.object ?? {})) s.keys.add(k);
    seen.set(t, s);
  }
  const found = new Map<string, string[]>();
  for (const it of bundle.objects) {
    const t = String(it.self?.type), s = seen.get(t);
    // Too few to say what the tenant knows.
    if (!s || s.n < 5) continue;
    for (const [k, v] of Object.entries(it.object ?? {})) {
      // SailPoint's export of a source leaves its cluster out; a file in Git has it.
      if (t === 'SOURCE' && k === 'cluster') continue;
      const empty = v === null || v === undefined || v === '' || v === false || (typeof v === 'object' && !Object.keys(v as object).length);
      if (!empty && !s.keys.has(k) && !READ_ONLY.has(k) && !VOLATILE.has(k) && !k.startsWith('__')) found.set(`${t}|${k}`, [...(found.get(`${t}|${k}`) ?? []), keyOf(it)]);
    }
  }
  return [...found].map(([tk, keys]) => {
    const [t, k] = tk.split('|');
    return { id: `not-there-yet:${tk}`, key: keys.length === 1 ? keys[0] : '', text: `${keys.slice(0, 5).join(', ')}${keys.length > 5 ? ` and ${keys.length - 5} more` : ''}: no ${t.toLowerCase().replace(/_/g, ' ')} in ${tenant} has the field "${k}". It is sent as it is. If ${tenant} doesn't take it, the rest is written and the check after the deployment names the field.` };
  });
}
