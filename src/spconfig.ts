/** SPConfig export and normalization, so two tenants can be compared object by object. */
import { nameIds, nameInside } from './plainids';
import { LifecycleStatesApi, SPConfigApi } from 'sailpoint-api-client';
import { IscClient, IscError, getPollSeconds, jobPoller, sleep } from './client';
import { LOST_EXPORT, noteWait } from './slowdown';

export interface SpItem {
  version?: number;
  self?: { type?: string; id?: string; name?: string };
  object?: Record<string, any>;
  /** Its key where it comes from, when it goes by another name in the target (names.ts). */
  was?: string;
  jwsHeader?: string;
  jwsSignature?: string;
  [k: string]: unknown;
}
export interface ExportDoc {
  objects: SpItem[];
  [k: string]: unknown;
}
export type Normalized = Record<string, any>;

/** Types worth watching for drift. Unsupported ones are ignored by the tenant. */
export const DEFAULT_TYPES = [
  'SOURCE', 'TRANSFORM', 'RULE', 'CONNECTOR_RULE', 'IDENTITY_PROFILE', 'IDENTITY_OBJECT_CONFIG',
  'TRIGGER_SUBSCRIPTION', 'ROLE', 'ACCESS_PROFILE', 'WORKFLOW', 'LIFECYCLE_STATE', 'GOVERNANCE_GROUP',
  'SOD_POLICY', 'FORM_DEFINITION', 'NOTIFICATION_TEMPLATE', 'PASSWORD_POLICY',
];

/** Keys that differ between tenants by nature and never count as drift. */
const VOLATILE_KEYS = new Set([
  'templateName',
  'id', 'created', 'modified', 'lastUpdated', 'lastModified', 'createdAt', 'updatedAt', 'cloudExternalId',
  'connectorId', 'healthy', 'status', 'since', 'lastAggregationDate', 'jwsHeader', 'jwsSignature',
  'sourceConnected', 'cloudCacheUpdate', 'hasFullAggregationCompleted', 'connectorFileUploadHistory', 'modifiedBy',
  'accountsFile', 'dateCreated', 'creatorId', 'creatorRef', 'modifierId', 'identityRefreshRequired',
]);

/**
 * Extra object types read through their own APIs (see extratypes.ts), set from the admin's feature switches. When
 * an export asks for them, or asks for the usual types, they are read and added to the export.
 */
let extraReader: { types: string[]; read: (client: IscClient, types: string[], sources: Map<string, string> | null, wanted?: Set<string>) => Promise<SpItem[]> } | null = null;
export function useExtraTypes(r: typeof extraReader): void {
  extraReader = r;
}

/**
 * Values SailPoint keeps up to date by itself while a tenant runs: aggregation bookmarks on sources
 * (cloudCacheUpdate, and delta tokens such as userDeltaToken or groupsDeltaToken), and the identity count of an
 * identity profile and its last report of people with errors. They change with no one touching the configuration, so they never count as a change, and
 * they are never copied to another tenant: a sandbox's delta token on a target source would make the target's
 * next delta aggregation start from the wrong point. Without one, the next aggregation reads everything again.
 */
export function isRunState(key: string): boolean {
  return key === 'cloudCacheUpdate' || key === 'identityCount' || key === 'identityExceptionReportReference' || /deltatoken$/i.test(key);
}

/**
 * In the approval step of a workflow SailPoint fills in by itself where the request comes from ("requestedFor.$": "$.trigger.requestedFor")
 * and the times of the reminders as a cron text. A workflow saved before SailPoint did that has none of them.
 */
const filledIn = (k: string, v: unknown): boolean => k === 'reminderFrequency_cronString' || (/^[A-Za-z]+\.\$$/.test(k) && typeof v === 'string' && /^\$\.trigger\.[A-Za-z]+$/.test(v));

/** A workflow that works on what it is given names it by a variable, "{{$.loop.loopInput.name}}": nobody can look that up before it runs. */
export const isVariable = (v: unknown): boolean => typeof v === 'string' && /^\s*(?:\{\{.*\}\}|\$\.[A-Za-z].*)\s*$/s.test(v);

/** Settings SailPoint adds to a source some time after it was made, when it first checks its connection. */
const ADDED_LATER = ['healthCheckTimeout'];

/** `now` without what SailPoint added by itself since `before`: that isn't a change anybody made. */
export function withoutAddedLater(before: Normalized, now: Normalized): Normalized {
  const out: Normalized = {};
  for (const [k, v] of Object.entries(now)) {
    const was = before[k]?.connectorAttributes;
    const is = (v as any)?.connectorAttributes;
    const extra = k.startsWith('SOURCE::') && was && is ? ADDED_LATER.filter((f) => f in is && !(f in was)) : [];
    // A lifecycle state without an identity state is given one by SailPoint after a later change, and it doesn't take it off again.
    if (k.startsWith('LIFECYCLE_STATE::') && before[k] && ((before[k] as any).identityState ?? null) === null && (v as any)?.identityState) {
      out[k] = { ...(v as any), identityState: (before[k] as any).identityState ?? null };
      continue;
    }
    // It keeps the mapping for the machine account's own name itself.
    if (k.startsWith('MACHINE_MAPPING::') && Array.isArray((v as any)?.mappings) && before[k]) {
      const own = (m: any): boolean => m?.target?.attributeName === 'nativeIdentity';
      out[k] = ((before[k] as any).mappings ?? []).some(own) ? v : { ...(v as any), mappings: (v as any).mappings.filter((m: any) => !own(m)) };
      continue;
    }
    out[k] = extra.length ? { ...(v as any), connectorAttributes: Object.fromEntries(Object.entries(is).filter(([f]) => !extra.includes(f))) } : v;
  }
  return out;
}

/** A copy of an object without the values SailPoint maintains by itself (see isRunState). Order is kept. */
export function withoutRunState(value: any): any {
  if (Array.isArray(value)) return value.map(withoutRunState);
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) if (!isRunState(k)) out[k] = withoutRunState(v);
    return out;
  }
  return value;
}

/**
 * Lifecycle states are named within their identity profile, and most profiles have an "Active". Each goes by its
 * profile and its own name ("Employees / Active"), so two of them are never taken for one another.
 */
export function placeStates<T extends SpItem>(items: T[]): T[] {
  return items.map((it) => {
    const profile = it.self?.type === 'LIFECYCLE_STATE' ? it.object?.identityProfileRef?.name : null;
    const name = it.self?.name ?? it.object?.name;
    if (!profile || !name || String(name).startsWith(`${profile} / `)) return it;
    return { ...it, self: { ...it.self, name: `${profile} / ${name}` }, object: { ...it.object, name: it.object?.name ?? name } };
  });
}

/** How each type is read now: by SailPoint's export, or through its own call. The two write some fields differently. */
export function readingOf(types?: string[]): Record<string, 'export' | 'own'> {
  const own = new Set(extraReader?.types ?? []);
  return Object.fromEntries((types ?? [...DEFAULT_TYPES, ...own]).map((t) => [t, own.has(t) || t === 'LIFECYCLE_STATE' ? 'own' : 'export']));
}

/** The transform that holds the settings lock (settingslock.ts): the app's own, never compared or deployed. */
export const LOCK_NAME = 'ISC Deployment Manager settings lock';
/** The transform that tells a pipeline to leave this tenant to the app. */
export const APP_ONLY_NAME = 'ISC Deployment Manager deploys from the app only';

export async function exportConfig(client: IscClient, types?: string[], description = 'iscdm export', timeoutSeconds = 1800,
  objectOptions?: Record<string, { includedNames?: string[] }>, detailsFor?: Iterable<string>): Promise<ExportDoc> {
  const asked = types ?? [...DEFAULT_TYPES, ...(extraReader?.types ?? [])];
  const extra = extraReader ? asked.filter((t) => extraReader!.types.includes(t)) : [];
  // Planned deletes and attached files are this app's own entries, not SailPoint types: never asked of SP-Config.
  const spTypes = asked.filter((t) => !extra.includes(t) && !SOURCE_DETAIL_TYPES.has(t) && !NOT_SP_CONFIG.has(t));
  const doc = spTypes.length ? await spConfigExport(client, spTypes, description, timeoutSeconds, objectOptions) : { objects: [] as SpItem[] };
  doc.objects = doc.objects.filter((it) => !(it.self?.type === 'TRANSFORM' && (it.self?.name === LOCK_NAME || it.self?.name === APP_ONLY_NAME)));
  doc.objects = placeStates(doc.objects).map(withoutHistory);
  if (spTypes.includes('LIFECYCLE_STATE')) {
    const wanted = objectOptions ? new Set([...(detailsFor ?? [])].map((k) => k.toLowerCase())) : null;
    if (!wanted || wanted.size) doc.objects.push(...(await statesLeftOut(client, doc.objects)).filter((x) => !wanted || wanted.has(keyOf(x).toLowerCase())));
  }
  if (extra.length && extraReader) {
    const sources = new Map(doc.objects.filter((o) => o.self?.type === 'SOURCE' && o.self.name).map((o) => [String(o.self!.name), String(o.self!.id)]));
    const wanted = detailsFor && sourcesWithDetails(detailsFor);
    if (wanted) for (const name of [...sources.keys()]) if (!wanted.has(name.toLowerCase())) sources.delete(name);
    // None of them may be there yet (all new to this tenant): then there is nothing to read, rather than every source.
    const known = wanted ? spTypes.includes('SOURCE') || !wanted.size : sources.size > 0;
    doc.objects.push(...await extraReader.read(client, extra, known ? sources : null, wanted || undefined));
  }
  doc.objects = doc.objects.filter((it) => !ofAWorkflow(it));
  await nameIds(client, doc.objects);
  // Ids inside a workflow are looked up only for the ones a deployment is about.
  if (detailsFor) { const about = new Set([...detailsFor].map((k) => k.toLowerCase())); await nameInside(client, doc.objects.filter((it) => about.has(keyOf(it).toLowerCase()))); }
  doc.objects = namesAsTheyAre(doc.objects);
  return doc;
}

const bareId = (id: unknown): string => String(id ?? '').replace(/-/g, '').toLowerCase();
/** Kinds that something refers to by id and name together. Parts of a form or a workflow have an id and a name as well: those are somebody's own text. */
const REFERRED = new Set(['IDENTITY', 'GOVERNANCE_GROUP', 'SOURCE', 'ROLE', 'ACCESS_PROFILE', 'ENTITLEMENT', 'IDENTITY_PROFILE', 'RULE', 'TRANSFORM', 'WORKFLOW', 'FORM_DEFINITION', 'CLUSTER', 'SEGMENT', 'PASSWORD_POLICY', 'CONNECTOR_SCHEMA', 'APPLICATION', 'SOD_POLICY', 'USAGE_TYPE', 'DIMENSION']);
const refKind = (t: unknown): string => { const k = String(t ?? '').toUpperCase(); return k === 'CONNECTOR_RULE' ? 'RULE' : k; };
interface Called { ids: Map<string, string>; names: Map<string, string> }
const calledIn = new WeakMap<SpItem[], Called>();

/**
 * What each id is called, in these readings of one tenant. SailPoint keeps the name of what an object refers to beside its id, and goes on
 * showing the old one for hours after a rename: the owner of a policy, a source of an access profile, a person. `names` holds the other
 * names of a thing, where no second one has that name.
 */
function called(objects: SpItem[], refs: boolean): Called {
  const had = refs ? calledIn.get(objects) : undefined;
  if (had) return had;
  const ids = new Map<string, string>(), aka = new Map<string, Set<string>>();
  const say = (kind: string, id: string, name: string) => { const k = `${kind}|${name.toLowerCase()}`; aka.set(k, (aka.get(k) ?? new Set()).add(id)); if (!ids.has(id)) ids.set(id, name); };
  for (const x of objects) if (x.self?.id && x.self.name && x.self.type !== 'LIFECYCLE_STATE' && !/^(?:SOURCE_|MACHINE_|BRANDING_LOGO)/.test(String(x.self.type)) && !ofAWorkflow(x)) say(refKind(x.self.type), bareId(x.self.id), String(x.self.name));
  const walk = (v: any): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    if (typeof v.name === 'string' && v.name && v.id && REFERRED.has(refKind(v.type))) say(refKind(v.type), bareId(v.id), v.name);
    if (typeof v.sourceName === 'string' && v.sourceName && v.sourceId) say('SOURCE', bareId(v.sourceId), v.sourceName);
    Object.values(v).forEach(walk);
  };
  // In one reading, only what an object itself is called is sure: of a person there are just the references.
  if (refs) for (const x of objects) walk(x.object);
  const names = new Map<string, string>();
  for (const [k, of] of aka) if (of.size === 1) names.set(k, ids.get([...of][0])!);
  const out = { ids, names };
  if (refs) calledIn.set(objects, out);
  return out;
}

/** Every reference with the name that what it refers to has now: by its id, and where the id is another tenant's, by a name only one thing had. */
export function namesAsTheyAre(objects: SpItem[], known: SpItem[] = objects): SpItem[] {
  const { ids, names } = called(known, known !== objects);
  const now = (kind: string, id: unknown, name: string): string => ids.get(bareId(id)) ?? names.get(`${kind}|${name.toLowerCase()}`) ?? name;
  const walk = (v: any): any => {
    if (Array.isArray(v)) { let same = true; const out = v.map((x) => { const y = walk(x); if (y !== x) same = false; return y; }); return same ? v : out; }
    if (!v || typeof v !== 'object') return v;
    let out = v;
    for (const [k, x] of Object.entries(v)) { const y = walk(x); if (y !== x) { if (out === v) out = { ...v }; out[k] = y; } }
    if (typeof v.name === 'string' && v.name && REFERRED.has(refKind(v.type)) && (v.id || known !== objects)) { const n = now(refKind(v.type), v.id, v.name); if (n !== v.name) out = { ...out, name: n }; }
    if (typeof v.sourceName === 'string' && v.sourceName && v.sourceId) { const n = now('SOURCE', v.sourceId, v.sourceName); if (n !== v.sourceName) out = { ...out, sourceName: n }; }
    return out;
  };
  return objects.map((x) => { const object = x.object && typeof x.object === 'object' ? Object.fromEntries(Object.entries(x.object).map(([k, v]) => [k, walk(v)])) : x.object; return object && Object.keys(object).some((k) => (object as any)[k] !== (x.object as any)[k]) ? { ...x, object } as SpItem : x; });
}

/**
 * SailPoint's export can leave a lifecycle state out for minutes or for good, and lists it again the next time. Every profile is
 * asked for its own list, so a state that is there is never taken for new, for gone, or for a change somebody made.
 */
async function statesLeftOut(client: IscClient, there: SpItem[]): Promise<SpItem[]> {
  const known = new Map(there.map((x) => [keyOf(x).toLowerCase(), x]));
  const profiles = there.filter((x) => x.self?.type === 'IDENTITY_PROFILE' && x.self.name && x.self.id);
  const found: SpItem[][] = profiles.map(() => []);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(5, profiles.length) }, async () => {
    for (let n = next++; n < profiles.length; n = next++) {
      const p = profiles[n], ref = { type: 'IDENTITY_PROFILE', id: String(p.self!.id), name: String(p.self!.name) };
      const list = (await client.call(`List lifecycle states of ${ref.name}`, () => client.api(LifecycleStatesApi)
        .getLifecycleStatesV1({ identityProfileId: ref.id, limit: 250 } as any)).catch(() => [])) as any[] | undefined;
      for (const s of Array.isArray(list) ? list : []) {
        const { id, created: _c, modified: _m, identityCount: _i, ...object } = s;
        const [state] = placeStates([{ version: 1, self: { type: 'LIFECYCLE_STATE', id: String(id), name: String(s.name) }, object: { ...object, identityProfileRef: ref } }]);
        const had = known.get(keyOf(state).toLowerCase());
        if (!had) found[n].push(state);
        // The export leaves out access profiles that are switched off, though the state has them.
        else if (Array.isArray(s.accessProfileIds)) had.object = { ...had.object, accessProfileIds: s.accessProfileIds };
      }
    }
  }));
  return found.flat();
}

/** The subscription SailPoint keeps for a workflow that an event starts. It comes and goes with the workflow and is never deployed. */
export const ofAWorkflow = (it: SpItem): boolean => it.self?.type === 'TRIGGER_SUBSCRIPTION' && String((it.object as any)?.type ?? '').toUpperCase() === 'WORKFLOW';

/** With their feature off nothing reads these types, and SP-Config refuses a whole export that names one of them. */
const NOT_SP_CONFIG = new Set(['DELETE', 'CONNECTOR_FILE', 'BRANDING_LOGO',
  'ORG_CONFIG', 'BRANDING_CONFIG', 'ACCESS_REQUEST_CONFIG', 'PASSWORD_INSTRUCTION', 'SERVICE_DESK_INTEGRATION', 'APPLICATION']);

/** Per-source details: read with the sources, never asked of SP-Config. */
const SOURCE_DETAIL_TYPES = new Set(['SOURCE_SCHEDULE', 'SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_SUBTYPE', 'MACHINE_MAPPING', 'CUSTOM_CONNECTOR']);

/**
 * The sources, in lower case, that these objects are or belong to. A source's schedules, attribute sync, change
 * detection and classification are read one by one: on a tenant with hundreds of sources that takes minutes, so a step
 * that is about some objects reads them for those sources only.
 */
export function sourcesWithDetails(keys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const k of keys) {
    const [type, ...rest] = k.replace(/^DELETE::/, '').split('::');
    const name = rest.join('::').toLowerCase();
    if (type === 'SOURCE' || SOURCE_DETAIL_TYPES.has(type)) { out.add(name); if (type === 'SOURCE_SCHEDULE' || type === 'MACHINE_SUBTYPE') out.add(name.replace(/ \/ [^/]*$/, '')); }
  }
  return out;
}

async function spConfigExport(client: IscClient, types: string[], description: string, timeoutSeconds: number,
  objectOptions?: Record<string, { includedNames?: string[] }>): Promise<ExportDoc> {
  const api = client.api(SPConfigApi);
  const start = async (): Promise<string> => {
    const job = await client.call('SPConfig export', () =>
      api.exportSpConfigV1({ exportPayload: { description, includeTypes: types as any, ...(objectOptions ? { objectOptions: objectOptions as any } : {}) } }));
    const id = (job as any).jobId ?? (job as any).id;
    if (!id) throw new IscError(`Unexpected export response: ${JSON.stringify(job)}`);
    return String(id);
  };
  // A very busy tenant can lose an export: it stays "in progress" for good. It only reads, so it is asked for again, and the first to end is used.
  const againAfter = Number(process.env.ISCDM_EXPORT_AGAIN_MINUTES ?? 10) * 60_000;
  const running = [await start()];
  let jobId = '', asked = 1, last = Date.now();
  const poll = jobPoller(`Export ${running[0]}`, running[0], timeoutSeconds);
  while (!jobId) {
    for (const id of [...running]) {
      const st: any = await client.call('SPConfig export status', () => api.getSpConfigExportStatusV1({ id }));
      if (st.status === 'COMPLETE') { jobId = id; break; }
      if (st.status !== 'FAILED' && st.status !== 'CANCELLED') continue;
      if (running.length === 1) throw new IscError(`Export job ${id} ended with ${st.status}: ${st.message ?? ''}`);
      running.splice(running.indexOf(id), 1);
    }
    if (jobId) break;
    if (asked < 4 && Date.now() - last > againAfter) {
      running.push(await start()); asked++; last = Date.now();
      noteWait({ seconds: 5, tenant: client.tenantName, what: LOST_EXPORT });
    }
    await poll.wait();
  }
  const doc: any = await client.call('SPConfig export download', () => api.getSpConfigExportV1({ id: jobId }));
  return { ...doc, objects: doc.objects ?? [] };
}

export function keyOf(item: SpItem): string {
  const self = item.self ?? {};
  const obj = item.object ?? {};
  const type = self.type ?? obj.type ?? 'UNKNOWN';
  const name = self.name ?? obj.name ?? self.id ?? '?';
  return `${type}::${name}`;
}

/** Who made or last changed a workflow is history, not configuration: nothing to deploy, compare or look up in the target. */
export function withoutHistory(it: SpItem): SpItem {
  if (it.self?.type !== 'WORKFLOW' || !it.object) return it;
  const { creator: _c, createdBy: _b, modifiedBy: _m, ...object } = it.object as Record<string, any>;
  return { ...it, object };
}

/** Keep only the objects named as TYPE::name (TYPE::* = every object of a type). */
export function select(doc: ExportDoc, keys: string[]): ExportDoc {
  // A lifecycle state asked for by its own name alone is found when only one identity profile has it.
  const states = doc.objects.map(keyOf).filter((k) => k.startsWith('LIFECYCLE_STATE::'));
  const wanted = new Set(keys.map((k) => {
    if (!k.startsWith('LIFECYCLE_STATE::') || k.endsWith('::*') || states.includes(k)) return k;
    const hits = states.filter((s) => s.endsWith(` / ${k.split('::')[1]}`));
    return hits.length === 1 ? hits[0] : k;
  }));
  // An object can be named * itself: then only that one is meant.
  const all = new Set(doc.objects.map(keyOf));
  const wholeTypes = new Set(keys.filter((k) => /^[A-Z_]+::\*$/.test(k) && !all.has(k)).map((k) => k.split('::')[0]));
  const objects = doc.objects.filter((o) => wanted.has(keyOf(o)) || wholeTypes.has(keyOf(o).split('::')[0]));
  const found = new Set(objects.map(keyOf));
  const missing = [...wanted].filter((k) => !k.endsWith('::*') && !found.has(k));
  if (missing.length) throw new IscError(`Not found where the objects come from: ${missing.sort().join(', ')}. They may have been renamed or deleted since the comparison: compare again.`);
  return { ...doc, objects };
}

export function idByName(doc: ExportDoc, type: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const o of doc.objects) if (o.self?.type === type && o.self.name && o.self.id) out[o.self.name] = o.self.id;
  return out;
}

/** Lists whose order means something: the parts a transform joins, the steps of an approval. A comparison says when only it changed. */
export const ordered = new WeakSet<object>();
const ORDERED_KEYS = new Set(['approvalSchemes', 'connectionParameters']);
/** Servers a connector tries one after the other. */
const ONE_AFTER_THE_OTHER = /^(?:servers|hosts|\w*(?:Servers|Hosts|URLs|Urls))$/;

const ASKED_OF_A_REQUEST = ['commentsRequired', 'denialCommentsRequired', 'reauthorizationRequired', 'requireEndDate'];
export function strip(value: any): any {
  if (Array.isArray(value)) {
    const items = value.map(strip);
    return items.sort((a, b) => (stable(a) < stable(b) ? -1 : stable(a) > stable(b) ? 1 : 0));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    // A source named beside its id is the same source on every tenant, though its id is not: SailPoint puts the
    // target's own id into an identity profile's mappings when it imports them.
    const named = typeof value.sourceName === 'string' && value.sourceName !== '';
    for (const [k, v] of Object.entries(value)) if (!VOLATILE_KEYS.has(k) && !isRunState(k) && !(named && k === 'sourceId')) {
      if ((ORDERED_KEYS.has(k) || ONE_AFTER_THE_OTHER.test(k)) && Array.isArray(v)) { out[k] = v.map(strip); ordered.add(out[k]); }
      // A transform inside a provisioning policy names the one it uses by an id.
      else if (k === 'attributes' && value.type === 'reference') out[k] = v;
      else out[k] = strip(v);
    }
    // SailPoint returns an unset group of fields as null on one tenant and as its fields, all null, on another.
    // Nobody asked for it, or it is off: the same, and SailPoint gives back either.
    for (const k of ASKED_OF_A_REQUEST) if (out[k] === false) out[k] = null;
    const vals = Object.values(out);
    if (vals.length && vals.every((v) => v === null)) return null;
    return out;
  }
  return value;
}

/** JSON with sorted keys: a stable form for hashing and ordering. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    // Fields left undefined are skipped, as JSON does: a bundle hashes the same before and after it is saved.
    return `{${Object.keys(value as object).filter((k) => (value as any)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable((value as any)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Without fields that hold nothing: null, an empty text or an empty list. */
function withoutEmpty(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutEmpty);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== '' && !(Array.isArray(x) && !x.length)).map(([k, x]) => [k, withoutEmpty(x)]));
}

/** Fields that hold what somebody wrote, not what SailPoint keeps about an object. */
const AS_WRITTEN: Record<string, string[]> = { TRANSFORM: ['attributes'], WORKFLOW: ['definition', 'trigger'], FORM_DEFINITION: ['formElements', 'formConditions', 'formInput'] };

/** {"TYPE::name": normalized object} keyed by type and name, because ids differ between tenants. */
const AN_ID = /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})\b/gi;

const hasReturns = (v: unknown): boolean => (typeof v === 'string' ? v.includes('\r\n') : !!v && typeof v === 'object' && Object.values(v).some(hasReturns));
const withoutReturns = (v: any): any => (typeof v === 'string' ? v.replace(/\r\n/g, '\n') : Array.isArray(v) ? v.map(withoutReturns)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutReturns(x)])) : v);
/** The line ends of Windows and of everything else say the same: a script saved on Windows is not a change. */
const sameLineEnds = (it: SpItem): SpItem => (hasReturns(it.object) ? { ...it, object: withoutReturns(it.object) } : it);

/**
 * Objects in a form to compare across tenants. An id written as plain text (the form a workflow shows, the workflow a
 * trigger filters on) is another one in every tenant, so it reads as the name of what it points to. `known` holds the
 * objects whose ids are looked up, when that is more than the ones compared. `tenant`: the readings of the one tenant that both sides are
 * compared for, so that something renamed between them is one thing.
 */
export function normalize(doc: ExportDoc, known: SpItem[] = doc.objects ?? [], tenant: SpItem[] = known): Normalized {
  if (tenant !== doc.objects && doc.objects?.length) doc = { ...doc, objects: namesAsTheyAre(doc.objects, tenant) };
  const out: Normalized = {};
  const names = new Map<string, string>();
  const plainId = (id: unknown) => String(id ?? '').replace(/-/g, '').toLowerCase();
  // The first name found for an id counts, so two readings of one tenant that know the same objects name it alike. What starts a
  // workflow has the workflow's own id and is no object by itself.
  const first = (id: unknown, name: string) => { if (id && !names.has(plainId(id))) names.set(plainId(id), name); };
  // Settings of a source (its classification, schedules, attribute sync) have the id of the source itself. The object by itself gives the name,
  // in whatever order SailPoint lists them.
  const part = (x: SpItem) => /^(?:SOURCE_|MACHINE_|BRANDING_LOGO)/.test(String(x.self?.type));
  const inOrder = (list: SpItem[]) => { const l = list.filter((x) => !ofAWorkflow(x)); return [...l.filter((x) => !part(x)), ...l.filter(part)]; };
  const all = [...inOrder([...known, ...(doc.objects ?? [])])];
  for (const x of all) for (const id of [x.self?.id, x.object?.id]) first(id, keyOf(x));
  for (const x of all) for (const r of (x as { references?: { id: string; type: string; name: string }[] }).references ?? []) first(r.id, `${r.type}::${r.name}`);
  const named = (v: any): any => {
    if (typeof v === 'string') return v.length < 32 ? v : v.replace(AN_ID, (id) => names.get(plainId(id)) ?? id);
    if (Array.isArray(v)) return v.map(named);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'id' ? x : named(x)])) : v;
  };
  /**
   * What somebody wrote as it is: the inside of a transform, a workflow, a form. Every field counts there, also one called id or
   * status, and so does the order. Only the id of something that is named beside it, or of an object by itself, differs between tenants.
   */
  const authored = (v: any): any => {
    if (Array.isArray(v)) { const list = v.map(authored); ordered.add(list); return list; }
    if (!v || typeof v !== 'object') return named(v);
    if (v.actionId === 'sp:access-request-approval' && v.attributes && typeof v.attributes === 'object') v = { ...v, attributes: Object.fromEntries(Object.entries(v.attributes).filter(([k, x]) => !filledIn(k, x))) };
    const isId = (x: unknown) => typeof x === 'string' && /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32})$/i.test(x);
    const made = Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === 'id' && isId(x) && typeof v.name === 'string' && v.name) && !(k === 'sourceId' && typeof v.sourceName === 'string' && v.sourceName)).map(([k, x]) => [k, authored(x)]));
    const vals = Object.values(made);
    return vals.length && vals.every((x) => x === null) ? null : made;
  };
  for (const item of doc.objects ?? []) {
    if (ofAWorkflow(item)) continue;
    const o = { ...(withoutHistory(sameLineEnds(item)).object ?? {}) } as Record<string, unknown>;
    // Settings of a source are kept under its name; an id or a name of their own says nothing more.
    if (item.self?.type === 'MACHINE_CLASSIFICATION') delete o.sourceId;
    if (['SOURCE_SCHEDULE', 'MACHINE_SUBTYPE'].includes(String(item.self?.type))) delete o.name;
    // What a trigger is called follows from its id, and an empty filter is none.
    if (item.self?.type === 'TRIGGER_SUBSCRIPTION') { delete o.triggerName; if (o.filter === '') o.filter = null; }
    // SailPoint drops the settings of a service desk integration that hold nothing.
    if (item.self?.type === 'SERVICE_DESK_INTEGRATION' && o.attributes) o.attributes = withoutEmpty(o.attributes);
    // An attribute a schema doesn't name is unset or an empty text.
    if (item.self?.type === 'SOURCE' && Array.isArray(o.schemas)) {
      o.schemas = (o.schemas as any[]).map((x) => (x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v === '' && /Attribute$/.test(k) ? null : v])) : x));
    }
    // No description, or an empty one: the same.
    if (o.description === '') o.description = null;
    // Whether a transform is one of SailPoint's own is for SailPoint to say.
    if (item.self?.type === 'TRANSFORM') delete o.internal;
    // What SailPoint fills in by itself for a connector rule: the version of the code a second time, and an empty signature.
    if (item.self?.type === 'CONNECTOR_RULE') {
      if (o.attributes && typeof o.attributes === 'object') {
        const { sourceVersion: _, ...kept } = o.attributes as Record<string, unknown>;
        o.attributes = Object.keys(kept).length ? kept : null;
      }
      const sig = o.signature as { input?: unknown[]; output?: unknown } | null | undefined;
      if (!sig || (!(sig.input ?? []).length && !sig.output)) o.signature = null;
    }
    // How many members and uses a governance group has is counted by SailPoint; the members themselves are compared.
    if (item.self?.type === 'GOVERNANCE_GROUP') { delete o.memberCount; delete o.connectionCount; }
    // SailPoint fills this in when a workflow doesn't say it.
    // SailPoint writes this one into approval steps itself, whether it was sent or not.
    if (item.self?.type === 'WORKFLOW') for (const st of Object.values(((o.definition as any)?.steps ?? {}) as Record<string, any>)) {
      const at = st?.attributes;
      if (at?.['notificationContext.$'] === '$.trigger.notificationContext') st.attributes = Object.fromEntries(Object.entries(at).filter(([k]) => k !== 'notificationContext.$'));
    }
    if (item.self?.type === 'WORKFLOW' && (o.trigger as any)?.mode === 'advanced') { const { mode: _, ...trigger } = o.trigger as Record<string, unknown>; o.trigger = trigger; }
    if (item.self?.type === 'LIFECYCLE_STATE') {
      // Said a second time by name, and what SailPoint fills in when an action names its sources.
      delete o.accountActionRefs; delete o.accessProfileRefs;
      if (Array.isArray(o.accountActions)) o.accountActions = (o.accountActions as any[]).map((a) => Object.fromEntries(Object.entries(a ?? {}).filter(([, v]) => v !== null && v !== false && !(Array.isArray(v) && !v.length))));
    }
    if (item.self?.type === 'ROLE' || item.self?.type === 'ACCESS_PROFILE') {
      delete o.segmentRefs;
      // A rule for who gets a role: SailPoint adds the parts a file leaves out, empty.
      if (item.self.type === 'ROLE' && o.membership) o.membership = withoutEmpty(o.membership);
      // SailPoint takes comments on the revocation of a role and keeps none.
      if (item.self.type === 'ROLE' && o.revocationRequestConfig) o.revocationRequestConfig = { ...(o.revocationRequestConfig as any), commentsRequired: null, denialCommentsRequired: null };
      // How privileged it is follows from its entitlements, and dimensions are objects of their own: neither is written.
      delete o.privilegeLevel; delete o.dimensional; delete o.dimensionRefs; delete o.dimensions;
      // What an attribute of the access model is called and says belongs to the tenant; which values an object has is its own.
      const meta = ((o.accessModelMetadata as any)?.attributes ?? []) as any[];
      o.accessModelMetadata = meta.length ? Object.fromEntries(meta.map((a) => [String(a?.key), (a?.values ?? []).map((v: any) => String(v?.value ?? v)).sort()]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))) : null;
    }
    // Whether a policy has a schedule is known by SailPoint; the schedule isn't exported.
    if (item.self?.type === 'SOD_POLICY') delete o.scheduled;
    // It keeps their tags in capitals, letters and digits only.
    if (item.self?.type === 'SOD_POLICY' && Array.isArray(o.tags)) o.tags = (o.tags as unknown[]).map((t) => String(t).toUpperCase().replace(/[^\p{L}\p{N}]/gu, ''));
    // SailPoint writes the query of a policy with two lists of access itself, from the lists.
    if (item.self?.type === 'SOD_POLICY' && String(o.type ?? '').toUpperCase() !== 'GENERAL') delete o.policyQuery;
    // Where a form is used is for SailPoint to say.
    if (item.self?.type === 'FORM_DEFINITION') delete o.usedBy;
    // Whether an attribute is managed is in the export only: SailPoint works it out, and its own call for a schema doesn't have it.
    if (item.self?.type === 'SOURCE' && Array.isArray(o.schemas)) o.schemas = (o.schemas as any[]).map((x) => (Array.isArray(x?.attributes) ? { ...x, attributes: x.attributes.map(({ isManaged: _, ...a }: any) => a) } : x));
    // SailPoint names the correlation of a source and numbers its rules, in the order they stand in.
    const corr = o.correlationConfigDetails as any;
    if (item.self?.type === 'SOURCE' && Array.isArray(corr?.attributeAssignments)) {
      o.correlationConfigDetails = { ...corr, name: null, attributeAssignments: [...corr.attributeAssignments].sort((a, b) => Number(a?.sequence ?? 0) - Number(b?.sequence ?? 0)).map((a: any) => ({ ...a, sequence: null })) };
    }
    // An identity attribute read from no source: SailPoint gives nothing, an empty list says the same.
    if (item.self?.type === 'IDENTITY_OBJECT_CONFIG' && Array.isArray(o.objectAttributeDetails)) {
      o.objectAttributeDetails = o.objectAttributeDetails.map((d: any) => (Array.isArray(d?.attributeSources) && !d.attributeSources.length ? { ...d, attributeSources: null } : d));
    }
    const written: Record<string, unknown> = {};
    for (const f of AS_WRITTEN[String(item.self?.type)] ?? []) if (o[f] !== undefined) { written[f] = authored(o[f]); delete o[f]; }
    const read = strip(named(o)) ?? {};
    // The mappings of an identity profile stand in any order; each of them is a transform.
    const maps = (o.identityAttributeConfig as any)?.attributeTransforms;
    if (item.self?.type === 'IDENTITY_PROFILE' && Array.isArray(maps) && read.identityAttributeConfig) {
      read.identityAttributeConfig = { ...read.identityAttributeConfig, attributeTransforms: maps.map((m: any) => ({ ...strip(named({ ...m, transformDefinition: null })), transformDefinition: authored(m?.transformDefinition ?? null) }))
        .sort((a: any, b: any) => String(a.identityAttributeName).localeCompare(String(b.identityAttributeName))) };
    }
    out[keyOf(item)] = { ...read, ...written };
  }
  return out;
}
