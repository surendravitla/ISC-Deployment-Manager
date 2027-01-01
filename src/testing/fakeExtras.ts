/**
 * The fake tenant's answers for the wider object coverage, behaving as the partner tenant was seen to behave
 * (2026-12-17): secrets read back as eight asterisks and are left out of exports; a partial update keeps them; a
 * full update without them wipes them; SP-Config import keeps a missing field but replaces a list; a workflow that
 * is switched on can't be updated; a workflow secret can't be passed through the API; a service desk integration
 * refuses a full update without its password.
 */
import { createDecipheriv, createECDH, createHash } from 'node:crypto';
import { SpItem } from '../spconfig';

export const MASK = '********';
/** Source fields SailPoint's export adds that its source API doesn't take. */
export const EXPORT_ONLY_SOURCE_FIELDS = new Set(['provisionAsCsv', 'crossTenantConnectorAttributes', 'correlationConfigDetails', 'provisioningPolicies', 'connectorScriptName']);
export const FAKE_SECRET_NAMES = ['password', 'forestAdminPassword', 'IQServicePassword', 'clientSecret', 'privateKey', 'bearerToken'];

type Fake = {
  objects: Record<string, SpItem>;
  add(it: SpItem): SpItem;
  writes: { op: 'create' | 'patch' | 'put'; key: string; body: any }[];
  deleted: string[];
  failWrites: Set<string>;
  failStatus: number;
};

export interface FakeExtraState {
  secretNames: Set<string>;
  schedules: Record<string, any[]>;
  /** A provisioning policy this tenant gives every new source, as SailPoint does for some connectors. */
  defaultPolicy?: Record<string, unknown>;
  /** Schemas a new source gets by itself. */
  defaultSchemas?: any[];
  /** Attributes something else in the tenant uses, besides those a create policy uses: a schema update without them is refused. */
  heldAttributes?: string[];
  attrSync: Record<string, any>;
  ncd: Record<string, any>;
  machineClassification: Record<string, any>;
  /** Machine account mappings by source id, and the subtypes; null: a tenant without the machine identity license. */
  machineMappings: Record<string, any[]>; mappingsPut?: boolean; machineSubtypes: any[] | null;
  uploads: Record<string, { fileName: string; bytes: number; at: string }[]>;
  connectorVersions: { connector: string; bytes: number; contentType: string }[];
  /** What the tenant offers to make a source with. */
  connectorList: { name: string; scriptName: string; type?: string; connectorMetadata?: object }[];
  connectors: { id: string; alias: string }[];
  /** The Content-Type of the request being answered. */
  lastContentType: string;
  testFails: Set<string>;
  /** Workflows answer PUT with "enabled: not allowed" while on (as the partner tenant did). */
  refuseEnabledUpdate: boolean;
  /** So many changes of an application are refused, because its access profile was made a moment ago. */
  notKnownYet?: number;
  /** A new application is made, and the change that completes it is refused. */
  refuseApplicationChange?: boolean;
  /** Source ids whose next import or update loses list secrets (to prove the read-back catches it). */
  dropSecretsOnPatch: Set<string>;
  /** New sources of a cloud connector that SailPoint didn't link: made with their settings in one piece, or whenever `links` is off. */
  waitsForLink: Set<string>; links: boolean;
  holdRules: boolean;
  ruleDrafts: Map<string, { status: string; body: any; by?: string; comment?: string; created?: string }>;
  /** SailPoint doesn't let the app cancel requests, or see them. */
  noCancel?: boolean;
  /** A new source with any of these fields is refused in one piece, and says nothing about which. */
  refuseOnCreate: Set<string>;
  /** Like SailPoint: a refused new source can stay behind, empty and without a name. */
  keepRefused?: boolean;
  /** A setting refused in a partial update. */
  refuseOnPatch: Set<string>;
  /** Lets a firewall refuse import files that contain SQL. */
  edgeRefusesSql: boolean;
  launchers: any[];
  /** Refuse switching any workflow on (as SailPoint does when a step's form is missing). */
  refuseSwitchOn?: boolean;
  parameters: { id: string; name: string; type: string; publicFields?: any; ownerId?: string; /** What was sealed inside, opened as SailPoint's enclave does. */ secret?: any }[];
  /** The tenant has no Parameter Storage. */
  noParameters?: boolean;
  /** The enclave's key for each key a program asked with. */
  enclave: Map<string, { key: any; theirs: Buffer }>;
  singletons: Record<string, any>;
  nextId: number;
  /** The start of the ids given out, when a test needs them to look like SailPoint's. */
  idStart?: string;
}

/** SailPoint keeps this mapping itself, whatever is sent. */
const nativeOne = (sourceId: string) => ({ target: { type: 'IDENTITY', attributeName: 'nativeIdentity', sourceId }, transformDefinition: { type: 'accountAttribute', attributes: { attributeName: 'name', sourceName: 'HR' } } });

export function newExtraState(): FakeExtraState {
  return {
    secretNames: new Set(FAKE_SECRET_NAMES), schedules: {}, attrSync: {}, ncd: {}, machineClassification: {}, machineMappings: {}, machineSubtypes: [], uploads: {}, connectorVersions: [], connectorList: [], connectors: [], lastContentType: '', enclave: new Map(),
    testFails: new Set(), refuseEnabledUpdate: true, dropSecretsOnPatch: new Set(), waitsForLink: new Set(), links: true, holdRules: false, ruleDrafts: new Map(), refuseOnCreate: new Set(), refuseOnPatch: new Set(), edgeRefusesSql: false, launchers: [], parameters: [],
    singletons: {
      'network-config': { range: [], geolocation: [], whitelisted: false },
      'session-config': { maxIdleTime: 15, maxSessionTime: 480, rememberMe: false },
      'lockout-config': { maximumAttempts: 5, lockoutDuration: 15, lockoutWindow: 5 },
      'service-provider-config': { enabled: false, bypassIdp: false, federationProtocolDetails: [] },
      'password-org-config': { customInstructionsEnabled: false, digitTokenLength: 6 },
      'public-identities-config': { attributes: [] },
      'access-request-config': { approvalsMustBeExternal: false, autoApprovalEnabled: false, reauthorizationEnabled: false },
    },
    nextId: 1,
  };
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A copy with secret fields masked (what a GET returns). */
export function masked(v: unknown, names: Set<string>): any {
  if (Array.isArray(v)) return v.map((x) => masked(x, names));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, names.has(k) && typeof x === 'string' && x ? MASK : masked(x, names)]));
  return v;
}

/** A copy without secret fields (what an export contains). */
export function stripped(v: unknown, names: Set<string>): any {
  if (Array.isArray(v)) return v.map((x) => stripped(x, names));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).filter(([k]) => !names.has(k)).map(([k, x]) => [k, stripped(x, names)]));
  return v;
}

/** SP-Config import into an existing object: a field missing from the file is kept, a list in the file replaces. */
export function importMerge(target: any, file: any): any {
  if (!isObj(target) || !isObj(file)) return structuredClone(file);
  const out: Record<string, any> = { ...target };
  for (const [k, v] of Object.entries(file)) out[k] = isObj(v) && isObj(target[k]) ? importMerge(target[k], v) : structuredClone(v);
  return out;
}

/** Applies a JSON Patch (add, replace, remove; nested paths; "-" appends). */
export function applyPatch(obj: any, ops: { op: string; path: string; value?: unknown }[]): void {
  for (const o of ops) {
    const parts = String(o.path).split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
    let v = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = Array.isArray(v) ? Number(parts[i]) : parts[i];
      if (v[k] === undefined) v[k] = /^\d+$/.test(parts[i + 1]) || parts[i + 1] === '-' ? [] : {};
      v = v[k];
    }
    const last = parts[parts.length - 1];
    if (o.op === 'remove') { if (Array.isArray(v)) v.splice(Number(last), 1); else delete v[last]; continue; }
    if (Array.isArray(v) && last === '-') v.push(structuredClone(o.value));
    else if (Array.isArray(v) && o.op === 'add') v.splice(Number(last), 0, structuredClone(o.value));
    else v[Array.isArray(v) ? Number(last) : last] = structuredClone(o.value);
  }
}

const SQLISH = /\b(select\s+[\s\S]+\s+from|insert\s+into)\b|jdbc:/i;

/**
 * Handles the calls added for the wider coverage. Returns true when it answered.
 */
export function handleExtras(f: Fake, x: FakeExtraState, m: string, path: string, url: URL, body: () => any, raw: Buffer,
  send: (status: number, body: unknown, headers?: Record<string, string>) => void): boolean {
  let mm: RegExpMatchArray | null;
  const id = () => `${x.idStart ?? 'x'}${x.nextId++}`;
  const byId = (type: string, oid: string) => Object.values(f.objects).find((i) => i.self!.type === type && i.self!.id === oid);
  const ofType = (type: string) => Object.values(f.objects).filter((i) => i.self!.type === type);
  const store = (type: string, name: string, obj: any) => f.add({ version: 1, self: { type, id: obj.id, name }, object: obj });

  // Firewall in front of SailPoint: refuses import files that contain SQL with a web page.
  if (m === 'POST' && path === '/sp-config/v1/import' && x.edgeRefusesSql && SQLISH.test(raw.toString('utf8'))) {
    send(403, '<!DOCTYPE html><html><body>Sorry, you have been blocked</body></html>', { 'Content-Type': 'text/html; charset=UTF-8' });
    return true;
  }

  // Sources: one source, create, partial and full update, test, schedules and other details, connector files.
  if ((mm = path.match(/^\/sources\/v1\/([^/]+)$/)) && ['GET', 'PATCH', 'PUT'].includes(m)) {
    const it = byId('SOURCE', mm[1]);
    if (!it) { send(404, { error: 'not found' }); return true; }
    if (m === 'GET') { const api: any = { ...it.object }; for (const k of EXPORT_ONLY_SOURCE_FIELDS) delete api[k]; send(200, masked({ ...api, connectorFileUploadHistory: x.uploads[mm[1]] ?? [] }, x.secretNames)); return true; }
    if (f.failWrites.has(it.self!.name!)) { send(f.failStatus, { error: 'simulated failure' }); return true; }
    const b = body();
    if (m === 'PATCH') {
      // As SailPoint does: fields that only the export format has are refused in an update of the source.
      if (Array.isArray(b) && b.some((op: any) => x.refuseOnPatch.has(String(op?.path)))) { send(400, { messages: [{ text: 'Illegal value' }] }); return true; }
      if (Array.isArray(b) && b.some((op: any) => EXPORT_ONLY_SOURCE_FIELDS.has(String(op?.path ?? '').split('/')[1]))) {
        send(400, { detailCode: '400.1 Bad request content', messages: [{ text: 'The request was syntactically correct but its content is semantically invalid.' }] });
        return true;
      }
      applyPatch(it.object, b);
      if (x.dropSecretsOnPatch.has(mm[1])) { it.object = stripped(it.object, x.secretNames); x.dropSecretsOnPatch.delete(mm[1]); }
      f.writes.push({ op: 'patch', key: `SOURCE::${it.self!.name}`, body: b });
    } else {
      // A full update without the secrets wipes them (masks are stored as they are: not a real value).
      it.object = { ...b, id: it.self!.id };
      f.writes.push({ op: 'put', key: `SOURCE::${it.self!.name}`, body: b });
    }
    send(200, masked(it.object, x.secretNames));
    return true;
  }
  // Schemas, provisioning policies and correlation: calls of their own, never part of an update of the source.
  if ((mm = path.match(/^\/sources\/v1\/([^/]+)\/(schemas|provisioning-policies|correlation-config)(?:\/([^/]+))?$/))) {
    const it = byId('SOURCE', mm[1]);
    if (!it) { send(404, { error: 'not found' }); return true; }
    const o = it.object as any;
    if (mm[2] === 'correlation-config') {
      if (m === 'PUT') { o.correlationConfigDetails = body(); f.writes.push({ op: 'put', key: `SOURCE::${it.self!.name}/correlation`, body: body() }); }
      send(200, o.correlationConfigDetails ?? { id: null, name: null, attributeAssignments: null });
      return true;
    }
    const field = mm[2] === 'schemas' ? 'schemas' : 'provisioningPolicies';
    const list: any[] = (o[field] ??= []);
    const which = mm[3] ? list.findIndex((v) => (field === 'schemas' ? v.id : v.usageType) === mm![3]) : -1;
    if (m === 'GET') { send(200, mm[3] ? list[which] : list); return true; }
    if (mm[3] && which < 0) { send(404, { error: 'not found' }); return true; }
    if (m === 'DELETE') { list.splice(which, 1); f.deleted.push(`SOURCE::${it.self!.name}/${field}/${mm[3]}`); send(204, {}); return true; }
    const b = field === 'schemas' ? { id: id(), ...body() } : body();
    if (field === 'schemas' && which >= 0 && x.heldAttributes) {
      const stays = new Set((b.attributes ?? []).map((a: any) => a.name)), used = [...x.heldAttributes, ...(o.provisioningPolicies ?? []).flatMap((p: any) => (p.fields ?? []).map((y: any) => y.name))];
      const gone = (list[which].attributes ?? []).map((a: any) => a.name).filter((n: string) => !stays.has(n) && used.includes(n));
      if (gone.length) { send(400, { detailCode: '400.1', messages: [{ locale: 'en-US', text: `Unable to delete attributes "${gone.join(', ')}" because it is referenced by "other configuration".` }] }); return true; }
    }
    if (which >= 0) list[which] = b; else list.push(b);
    f.writes.push({ op: which >= 0 ? 'put' : 'create', key: `SOURCE::${it.self!.name}/${field}/${b.name}`, body: b });
    send(which >= 0 ? 200 : 201, b);
    return true;
  }
  if (m === 'POST' && path === '/sources/v1') {
    const b = body();
    if (f.failWrites.has(b.name)) { send(f.failStatus, { error: 'simulated failure' }); return true; }
    if ([...x.refuseOnCreate].some((k) => k in b)) { if (x.keepRefused) { const sid = id(); f.objects[`SOURCE::${sid}`] = { version: 1, self: { type: 'SOURCE', id: sid, name: null as any }, object: { id: sid, name: null, owner: null, connector: b.connector } } as any; } send(400, { detailCode: '400.1 Bad request content', messages: [{ text: 'its content is semantically invalid.' }] }); return true; }
    if (f.objects[`SOURCE::${b.name}`]) { send(400, { error: 'exists' }); return true; }
    const obj = { ...b, id: id(), ...(x.defaultPolicy ? { provisioningPolicies: [structuredClone(x.defaultPolicy)] } : {}), ...(x.defaultSchemas ? { schemas: structuredClone(x.defaultSchemas) } : {}) };
    if ((x.connectorList ?? []).some((c: any) => c.scriptName === b.connector && c.connectorMetadata?.platform === 'sp-connect')) {
      if (x.links && !b.connectorAttributes) {
        (obj as any).connectorAttributes = { spConnectorInstanceId: id() };
        (obj as any).cluster = { type: 'CLUSTER', id: 'cloud-1', name: 'sp_connect_proxy_cluster' };
      } else x.waitsForLink.add(obj.id);
    }
    store('SOURCE', b.name, obj);
    f.writes.push({ op: 'create', key: `SOURCE::${b.name}`, body: masked(b, x.secretNames) });
    send(201, masked(obj, x.secretNames));
    return true;
  }
  if (m === 'POST' && (mm = path.match(/^\/sources\/v1\/([^/]+)\/connector\/test-configuration$/))) {
    const it = byId('SOURCE', mm[1]);
    if (!it) { send(404, {}); return true; }
    if (x.waitsForLink.has(mm[1])) { send(400, { messages: [{ text: 'The source has no connector.' }] }); return true; }
    const declared = String(it.object?.connectorAttributes?.encrypted ?? '').split(',').filter(Boolean);
    const missing = declared.filter((n) => !it.object?.connectorAttributes?.[n]);
    const ok = !missing.length && !x.testFails.has(it.self!.name!) && !(f as any).misconfiguredSources?.has(it.self!.name!);
    send(200, { status: ok ? 'SUCCESS' : 'FAILURE', details: ok ? 'Test connection succeeded' : { error: `Missing ${missing.join(', ') || 'connection'}` } });
    return true;
  }
  if ((mm = path.match(/^\/sources\/v1\/([^/]+)\/schedules(?:\/([^/]+))?$/))) {
    const sid = mm[1];
    const list = (x.schedules[sid] ??= []);
    if (m === 'GET' && !mm[2]) { send(200, list); return true; }
    const b = body();
    if (m === 'POST') { list.push(b); f.writes.push({ op: 'create', key: `SOURCE_SCHEDULE::${sid}/${b.type}`, body: b }); send(201, b); return true; }
    // Like SailPoint: a schedule takes no PUT.
    if (m === 'PUT') { send(405, { errorName: 'NotAllowedException' }); return true; }
    if (m === 'PATCH') {
      const i = list.findIndex((s) => s.type === mm![2]);
      if (i < 0) { send(404, {}); return true; }
      applyPatch(list[i], b);
      f.writes.push({ op: 'patch', key: `SOURCE_SCHEDULE::${sid}/${mm[2]}`, body: b });
      send(200, list[i]);
      return true;
    }
    if (m === 'DELETE') { x.schedules[sid] = list.filter((s) => s.type !== mm![2]); send(204, {}); return true; }
  }
  if ((mm = path.match(/^\/sources\/v1\/([^/]+)\/machine-(account-)?mappings$/))) {
    if (!x.machineSubtypes) { send(403, { messages: [{ text: 'Forbidden' }] }); return true; }
    if (m === 'GET') { send(200, x.machineMappings[mm[1]] ?? []); return true; }
    if (m === 'DELETE') { delete x.machineMappings[mm[1]]; send(204, null); return true; }
    // As on a real tenant: the address in SailPoint's client isn't there.
    if (!mm[2]) { send(404, {}); return true; }
    if (m === 'POST' && x.mappingsPut === false) { x.machineMappings[mm[1]] = [...(x.machineMappings[mm[1]] ?? []).filter((y: any) => y.target.attributeName !== 'nativeIdentity'), body(), nativeOne(mm[1])]; send(200, body()); return true; }
    if (m === 'PUT' && x.mappingsPut !== false) { x.machineMappings[mm[1]] = [...body().filter((y: any) => y.target.attributeName !== 'nativeIdentity'), nativeOne(mm[1])]; f.writes.push({ op: 'put', key: `machine-account-mappings::${mm[1]}`, body: body() }); send(200, body()); return true; }
  }
  if ((mm = path.match(/^\/source-subtypes\/v1(?:\/([^/]+))?$/))) {
    if (!x.machineSubtypes) { send(403, { messages: [{ text: 'Forbidden' }] }); return true; }
    const one = x.machineSubtypes.find((s) => s.id === mm![1]);
    if (m === 'GET' && !mm[1]) { send(200, x.machineSubtypes); return true; }
    if (m === 'POST') { const s = { id: id(), systemManaged: false, ...body() }; x.machineSubtypes.push(s); f.writes.push({ op: 'create', key: `machine-subtype::${s.technicalName}`, body: body() }); send(200, s); return true; }
    if (!one) { send(404, {}); return true; }
    if (m === 'PATCH') { applyPatch(one, body()); f.writes.push({ op: 'patch', key: `machine-subtype::${one.technicalName}`, body: body() }); send(200, one); return true; }
    if (m === 'DELETE') { x.machineSubtypes = x.machineSubtypes.filter((s) => s !== one); send(204, null); return true; }
  }
  for (const [seg, storeOf] of [['attribute-sync-config', x.attrSync], ['native-change-detection-config', x.ncd], ['machine-classification-config', x.machineClassification]] as [string, Record<string, any>][]) {
    if ((mm = path.match(new RegExp(`^/sources/v1/([^/]+)/${seg}$`)))) {
      if (m === 'GET') { send(storeOf[mm[1]] ? 200 : 404, storeOf[mm[1]] ?? {}); return true; }
      if (m === 'DELETE' && seg !== 'attribute-sync-config') { delete storeOf[mm[1]]; send(204, null); return true; }
      // Like SailPoint: an attribute sync with an empty list is refused.
      if (m === 'PUT' && seg === 'attribute-sync-config' && Array.isArray(body()?.attributes) && body().attributes.length === 0) { send(400, { messages: [{ text: 'Required field "attributes" was missing or empty.' }] }); return true; }
      if (m === 'PUT') { storeOf[mm[1]] = body(); f.writes.push({ op: 'put', key: `${seg}::${mm[1]}`, body: storeOf[mm[1]] }); send(200, storeOf[mm[1]]); return true; }
    }
  }
  if (m === 'POST' && (mm = path.match(/^\/sources\/v1\/([^/]+)\/upload-connector-file$/))) {
    const name = /filename="([^"]+)"/.exec(raw.toString('latin1'))?.[1] ?? 'file';
    (x.uploads[mm[1]] ??= []).push({ fileName: name, bytes: raw.length, at: new Date().toISOString() });
    // As SailPoint does: the source's own list names the file from now on.
    const src = byId('SOURCE', mm[1]);
    if (src) {
      const ca = ((src.object as any).connectorAttributes ??= {});
      ca.connector_files = [...new Set([...String(ca.connector_files ?? '').split(',').filter(Boolean), name])].join(',');
    }
    f.writes.push({ op: 'create', key: `CONNECTOR_FILE::${mm[1]}/${name}`, body: { bytes: raw.length } });
    send(200, { id: mm[1] });
    return true;
  }
  if (path === '/connectors/v1' && m === 'GET') { send(200, x.connectorList); return true; }
  // Custom SaaS connectors: listed, created by alias, deleted; a version goes to an existing connector (id or alias).
  if (path === '/platform-connectors/v1' && m === 'GET') { send(200, x.connectors); return true; }
  if (path === '/platform-connectors/v1' && m === 'POST') {
    const c = { id: id(), alias: String(body()?.alias ?? '') };
    x.connectors.push(c);
    send(200, c);
    return true;
  }
  if ((mm = path.match(/^\/platform-connectors\/v1\/([^/]+)$/)) && m === 'DELETE') {
    const n = x.connectors.findIndex((c) => c.id === mm![1]);
    if (n < 0) { send(404, {}); return true; }
    x.connectors.splice(n, 1);
    send(204, null);
    return true;
  }
  if (m === 'POST' && (mm = path.match(/^\/platform-connectors\/v1\/([^/]+)\/versions$/))) {
    const c = x.connectors.find((y) => y.id === mm![1] || y.alias === mm![1]);
    if (!c) { send(404, { error: 'connector not found' }); return true; }
    if (raw.includes('no specification')) { send(400, { error: 'connector specification validation failed' }); return true; }
    x.connectorVersions.push({ connector: c.id, bytes: raw.length, contentType: x.lastContentType });
    const version = x.connectorVersions.filter((v) => v.connector === c.id).length;
    // The first version gets the tag "latest". Later ones don't move it.
    (c as any).latest ??= version;
    send(200, { connectorID: c.id, version });
    return true;
  }
  if ((mm = path.match(/^\/platform-connectors\/v1\/([^/]+)\/tags(?:\/([^/]+))?$/))) {
    const c: any = x.connectors.find((y) => y.id === mm![1]);
    if (!c) { send(404, {}); return true; }
    if (m === 'PUT') c.latest = Number(body()?.activeVersion);
    const tag = { id: `tag-of-${c.id}`, tagName: 'latest', activeVersion: c.latest };
    send(200, mm[2] ? tag : c.latest ? [tag] : []);
    return true;
  }

  if (m === 'GET' && path === '/workflows/v1') { const from = Number(url.searchParams.get('offset') ?? 0); send(200, ofType('WORKFLOW').map((i) => ({ id: i.self!.id, name: i.self!.name, ...i.object })).slice(from, from + Number(url.searchParams.get('limit') ?? 250))); return true; }
  // Workflows: one workflow, switching on and off, and updates refused while on.
  if ((mm = path.match(/^\/workflows\/v1\/([^/]+)$/)) && ['GET', 'PUT', 'PATCH'].includes(m)) {
    const it = byId('WORKFLOW', mm[1]);
    if (!it) { send(404, {}); return true; }
    if (m === 'GET') { send(200, it.object); return true; }
    if (f.failWrites.has(it.self!.name!)) { send(f.failStatus, { error: 'simulated failure' }); return true; }
    const b = body();
    if (m === 'PATCH') {
      if (it.object?.enabled && Array.isArray(b) && b.some((op: any) => String(op.path).startsWith('/definition'))) { send(400, { messages: [{ text: 'failed to update workflow because it is enabled: not allowed' }] }); return true; }
      // Like SailPoint: a workflow is only switched on when every form its steps show exists.
      const on = Array.isArray(b) && b.some((op: any) => op.path === '/enabled' && op.value === true);
      const formIds = new Set(ofType('FORM_DEFINITION').map((fd) => String(fd.self!.id)));
      const missing = on ? (JSON.stringify(it.object?.definition ?? {}).match(/"formDefinitionId":"([^"]+)"/g) ?? []).map((t) => t.split('"')[3]).filter((x2) => !formIds.has(x2)) : [];
      if (on && x.refuseSwitchOn) missing.push('refused-by-test');
      // SailPoint: an external trigger needs credentials, made there by a person, before its workflow goes on.
      if (on && it.object?.trigger?.type === 'EXTERNAL' && !it.object.trigger.attributes?.clientId) { send(400, { message: 'Please fix the following validation errors before updating your workflow', details: { 'Error 1': 'This workflow must have generated External Trigger OAuth credentials before it can be published or enabled.' } }); return true; }
      if (missing.length) { send(400, { message: 'Please fix the following validation errors before updating your workflow', details: { 'Error 1': `unable to find form definition by ID '${missing[0]}'` } }); return true; }
      applyPatch(it.object, b); f.writes.push({ op: 'patch', key: `WORKFLOW::${it.self!.name}`, body: b }); send(200, it.object); return true;
    }
    if (x.refuseEnabledUpdate && it.object!.enabled) { send(400, { detailCode: '400.0 Bad request', messages: [{ text: 'failed to update workflow because it is enabled: not allowed' }] }); return true; }
    it.object = { ...noPlainSecrets(b), id: it.self!.id };
    f.writes.push({ op: 'put', key: `WORKFLOW::${it.self!.name}`, body: b });
    send(200, it.object);
    return true;
  }

  // Event trigger subscriptions and service desk integrations: lists, create, partial update; secrets masked.
  if (m === 'GET' && path === '/service-desk-integrations/v1/types') { send(200, [{ name: 'ServiceNow SDIM', type: 'ServiceNow SDIM', scriptName: 'servicenow-sdim' }]); return true; }
  for (const [seg, type] of [['trigger-subscriptions', 'TRIGGER_SUBSCRIPTION'], ['service-desk-integrations', 'SERVICE_DESK_INTEGRATION']] as [string, string][]) {
    if (path === `/${seg}/v1`) {
      if (m === 'GET') { send(200, ofType(type).map((i) => masked(i.object, x.secretNames))); return true; }
      if (m === 'POST') {
        const b = body();
        const obj = { ...b, id: id() };
        store(type, b.name, obj);
        f.writes.push({ op: 'create', key: `${type}::${b.name}`, body: masked(b, x.secretNames) });
        send(201, masked(obj, x.secretNames));
        return true;
      }
    }
    if ((mm = path.match(new RegExp(`^/${seg}/v1/([^/]+)$`)))) {
      const it = byId(type, mm[1]);
      if (!it) { send(404, {}); return true; }
      if (m === 'GET') { send(200, masked(it.object, x.secretNames)); return true; }
      const b = body();
      if (m === 'PATCH') { applyPatch(it.object, b); f.writes.push({ op: 'patch', key: `${type}::${it.self!.name}`, body: b }); send(200, masked(it.object, x.secretNames)); return true; }
      if (m === 'PUT') {
        if (type === 'SERVICE_DESK_INTEGRATION' && !b?.attributes?.password) { send(400, { messages: [{ text: "The 'password' attribute must be included with 'Basic' authentication" }] }); return true; }
        it.object = { ...b, id: it.self!.id };
        f.writes.push({ op: 'put', key: `${type}::${it.self!.name}`, body: b });
        send(200, masked(it.object, x.secretNames));
        return true;
      }
      if (m === 'DELETE') { delete f.objects[`${type}::${it.self!.name}`]; f.deleted.push(`${type}::${it.self!.name}`); send(204, {}); return true; }
    }
  }

  // Applications: experimental, so refused without the header. Their access profiles are in no answer but that of their own list.
  if (path.startsWith('/source-apps/v1')) {
    const shown = (o: any) => { const { accessProfiles: _a, ...rest } = o; return rest; };
    const named = (type: string, v: any) => { const it = v?.id ? byId(type, v.id) : null; return v ? { type, id: v.id, name: it?.self?.name ?? v.name } : null; };
    if (m === 'GET' && path === '/source-apps/v1/all') { send(200, ofType('APPLICATION').map((i) => shown(i.object))); return true; }
    if (m === 'POST' && path === '/source-apps/v1') {
      const b = body();
      if (!b.name || !b.description || !b.accountSource?.id || !byId('SOURCE', b.accountSource.id)) { send(400, { messages: [{ text: 'name, description and accountSource are required' }] }); return true; }
      const obj = { id: id(), name: b.name, description: b.description, matchAllAccounts: b.matchAllAccounts === true, enabled: false, provisionRequestEnabled: false, appCenterEnabled: true, owner: null, accountSource: named('SOURCE', b.accountSource), accessProfiles: [] };
      store('APPLICATION', b.name, obj); f.writes.push({ op: 'create', key: `APPLICATION::${b.name}`, body: b }); send(201, shown(obj)); return true;
    }
    if ((mm = path.match(/^\/source-apps\/v1\/([^/]+)(\/access-profiles)?$/))) {
      const it = byId('APPLICATION', mm[1]), o = it?.object as any;
      if (!it) { send(404, {}); return true; }
      if (mm[2]) { send(200, (o.accessProfiles ?? []).map((v: any) => named('ACCESS_PROFILE', typeof v === 'string' ? { id: v } : v))); return true; }
      if (m === 'GET') { send(200, shown(o)); return true; }
      if (m === 'DELETE') { delete f.objects[`APPLICATION::${it.self!.name}`]; f.deleted.push(`APPLICATION::${it.self!.name}`); send(204, {}); return true; }
      if (m === 'PATCH') {
        const b = body();
        const wrong = b.find((p: any) => p.path === '/accessProfiles' && p.value.some((v: any) => typeof v !== 'string' || !byId('ACCESS_PROFILE', v)));
        if (wrong || x.refuseApplicationChange) { send(400, { messages: [{ text: 'accessProfiles must be a list of ids' }] }); return true; }
        const ids = b.find((p: any) => p.path === '/accessProfiles')?.value ?? [];
        if (ids.length && x.notKnownYet && x.notKnownYet-- > 0) { send(404, { detailCode: '404 Not found', causes: [{ text: `Access Profile with ID or name ${ids[0]} was not found.` }] }); return true; }
        applyPatch(it.object, b); if (o.accountSource) o.accountSource = named('SOURCE', o.accountSource);
        f.writes.push({ op: 'patch', key: `APPLICATION::${it.self!.name}`, body: b }); send(200, shown(o)); return true;
      }
    }
  }

  // Workflow parameters (secret values are never returned) and launchers.
  if (path.startsWith('/parameter-storage/v1/')) {
    if (x.noParameters) { send(404, { messages: [{ text: 'not found' }] }); return true; }
    const shown = (p: any) => { const { secret: _s, ...rest } = p; return { ...rest, hasReferences: false }; };
    const refuse = (text: string) => { send(400, { detailCode: 'Bad Request', messages: [{ text }] }); return null; };
    if (m === 'GET' && path === '/parameter-storage/v1/attestation') {
      const k = String(url.searchParams.get('key') ?? '');
      if (k.length !== 132) { refuse('invalid recipientKey format'); return true; }
      const e = createECDH('secp384r1'); e.generateKeys();
      const ikid = `${id()}/+=`;
      x.enclave.set(ikid, { key: e, theirs: Buffer.from(k, 'base64url') });
      const doc = Buffer.concat([Buffer.from('moduleid public_key'), Buffer.from([0x58, 0x61]), e.getPublicKey(), Buffer.from(`user_data${JSON.stringify({ ikid })}`)]);
      send(200, { attestationDocument: doc.toString('base64url') });
      return true;
    }
    const open = (jwe: string): any => {
      const [h, , iv, text, tag] = String(jwe).split('.');
      const head = JSON.parse(Buffer.from(h, 'base64url').toString());
      const e = x.enclave.get(head['ingress-key-id']);
      if (!e || head.alg !== 'dir') return refuse('validation error, failed to decrypt ingress JWE');
      try {
        const key = createHash('sha256').update(Buffer.concat([Buffer.from([0, 0, 0, 1]), e.key.computeSecret(e.theirs), Buffer.from('parameter-storage')])).digest();
        const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url')); d.setAAD(Buffer.from(h)); d.setAuthTag(Buffer.from(tag, 'base64url'));
        return JSON.parse(Buffer.concat([d.update(Buffer.from(text, 'base64url')), d.final()]).toString());
      } catch { return refuse('aead.Open failed: cipher: message authentication failed'); }
    };
    if (m === 'GET' && path === '/parameter-storage/v1/parameters') { send(200, x.parameters.map(shown)); return true; }
    if (m === 'POST' && path === '/parameter-storage/v1/parameters') {
      const b = body();
      if (!b.ownerId || !b.name || !b.type) { refuse('ownerId, name and type are required'); return true; }
      // Asked for with every kind, also one that keeps nothing secret (scopes).
      if (!b.privateFields) { refuse('validation error, failed to read ingress key id from private fields: failed to parse ingress JWE: jwe.Parse: empty buffer'); return true; }
      if (b.type === '3.1' && !Array.isArray(b.publicFields?.scopes)) { refuse('validation error, failed to validate Parameter: public fields validation failed: json: cannot unmarshal string into Go struct field .scopes of type []string'); return true; }
      const secret = open(b.privateFields);
      if (secret === null) return true;
      const p = { id: id(), name: b.name, type: b.type, ownerId: b.ownerId, publicFields: b.publicFields, ...(secret ? { secret } : {}) };
      x.parameters.push(p); f.writes.push({ op: 'create', key: `PARAMETER::${b.name}`, body: b }); send(201, shown(p)); return true;
    }
    if ((mm = path.match(/^\/parameter-storage\/v1\/parameters\/([^/]+)$/)) && m === 'PATCH') {
      const p = x.parameters.find((q) => q.id === mm![1]);
      if (!p) { send(404, {}); return true; }
      const b = body();
      if (Array.isArray(b)) { refuse('merge patch is not a valid JSON object'); return true; }
      if (b.privateFields) { const s = open(b.privateFields); if (s === null) return true; p.secret = { ...p.secret, ...s }; }
      f.writes.push({ op: 'patch', key: `PARAMETER::${p.name}`, body: b }); send(200, shown(p)); return true;
    }
  }
  if ((mm = path.match(/^\/launchers\/v1\/([^/]+)$/)) && m === 'DELETE') {
    const n = x.launchers.findIndex((l) => l.id === mm![1]);
    if (n < 0) { send(404, {}); return true; }
    const [gone] = x.launchers.splice(n, 1);
    f.deleted.push(`LAUNCHER::${gone.name}`);
    send(204, {});
    return true;
  }
  // Identity attributes: one list for the tenant, each with a call of its own.
  if ((mm = path.match(/^\/identity-attributes\/v1(?:\/([^/]+))?$/))) {
    const it = ofType('IDENTITY_OBJECT_CONFIG')[0], list: any[] = ((it?.object as any)?.objectAttributeDetails ?? []), n = decodeURIComponent(mm[1] ?? '');
    if (m === 'GET' && !mm[1]) { send(200, Number(url.searchParams.get('offset') ?? 0) ? [] : list.filter((d) => d.name !== 'inactive').map((d) => ({ name: d.name, displayName: d.displayName ?? d.name, type: d.type ?? 'string', multi: !!d.multi, searchable: !!d.searchable, standard: !!d.standard, system: !!d.system, sources: [] }))); return true; }
    const put = (next: any[]) => store('IDENTITY_OBJECT_CONFIG', 'Identity', { ...(it?.object ?? {}), id: it?.self?.id ?? id(), objectAttributeDetails: next });
    const kept = (b: any) => ({ name: b.name, displayName: b.displayName, attributeSources: null, ...(b.searchable ? { searchable: true } : {}) });
    // One of SailPoint's own that the list leaves out.
    if (m === 'POST' && body().name === 'inactive') { send(400, { detailCode: '400.1 Bad request content', messages: [{ text: 'The request was syntactically correct but its content is semantically invalid.' }] }); return true; }
    if (m === 'POST') { const b = body(); put([...list, kept(b)]); f.writes.push({ op: 'create', key: `IDENTITY_ATTRIBUTE::${b.name}`, body: b }); send(201, b); return true; }
    if (!list.some((d) => d.name === n)) { send(404, {}); return true; }
    if (m === 'PUT') { const b = body(); put(list.map((d) => (d.name === n ? { ...d, ...kept(b), attributeSources: d.attributeSources } : d))); f.writes.push({ op: 'put', key: `IDENTITY_ATTRIBUTE::${n}`, body: b }); send(200, b); return true; }
    if (ofType('IDENTITY_PROFILE').some((p) => JSON.stringify((p.object as any)?.identityAttributeConfig ?? '').includes(`"identityAttributeName":"${n}"`))) { send(400, { detailCode: '400.1', messages: [{ text: `Identity attribute ${n} is in use` }] }); return true; }
    put(list.filter((d) => d.name !== n)); f.deleted.push(`IDENTITY_ATTRIBUTE::${n}`); send(204, {}); return true;
  }
    if (path === '/launchers/v1') {
    if (m === 'GET') { send(200, { items: x.launchers }); return true; }
    if (m === 'POST') { const b = { ...body(), id: id() }; x.launchers.push(b); f.writes.push({ op: 'create', key: `LAUNCHER::${b.name}`, body: b }); send(201, b); return true; }
  }

  // Tenant-wide settings: one object each.
  if ((mm = path.match(/^\/auth-org\/v1\/(network-config|session-config|lockout-config|service-provider-config)$/))
    || (mm = path.match(/^\/(password-org-config|public-identities-config|access-request-config)\/v1$/))) {
    const k = mm[1];
    if (m === 'GET') { send(200, x.singletons[k]); return true; }
    const b = body();
    if (m === 'PATCH') applyPatch(x.singletons[k], b); else x.singletons[k] = b;
    f.writes.push({ op: m === 'PATCH' ? 'patch' : 'put', key: `SETTING::${k}`, body: b });
    send(200, x.singletons[k]);
    return true;
  }

  if (m === 'POST' && path === '/notification-templates/v1/bulk-delete') {
    for (const t of body() as any[]) {
      const it = ofType('NOTIFICATION_TEMPLATE').find((i) => (i.object as any).key === t.key && (i.object as any).medium === t.medium && (i.object as any).locale === t.locale);
      if (it) { delete f.objects[`NOTIFICATION_TEMPLATE::${it.self!.name}`]; f.deleted.push(`NOTIFICATION_TEMPLATE::${it.self!.name}`); }
    }
    send(204, {});
    return true;
  }

  // Connector rules through their own call. With approvals on, a change waits as a draft until it is approved.
  if ((mm = path.match(/^\/connector-rules\/v1\/([^/]+)\/draft$/)) && m === 'GET') {
    const d = x.ruleDrafts.get(mm[1]);
    send(d ? 200 : 404, d ? { id: mm[1], status: d.status, draft: { created: d.created, approval: { decidedBy: d.by ?? null, comments: d.comment ? [{ comment: d.comment }] : [] } } } : {});
    return true;
  }
  if (m === 'GET' && path === '/generic-approvals/v1') {
    if (x.noCancel) { send(403, {}); return true; }
    send(200, [...x.ruleDrafts.entries()].filter(([, d]) => d.status === 'PENDING_APPROVAL').map(([rid, d]) => ({ approvalId: `req-${rid}`, status: 'PENDING', name: [{ value: `Create: ${d.body?.name}`, locale: 'en-US' }], referenceData: [{ id: rid, type: 'CONNECTOR_RULE' }], assignedTo: [{ name: 'Acme Admin' }] })));
    return true;
  }
  if (m === 'POST' && (mm = path.match(/^\/generic-approvals\/v1\/req-([^/]+)\/cancel$/))) {
    const d = x.ruleDrafts.get(mm[1]);
    if (d) d.status = 'APPROVAL_CANCELLED';
    send(d ? 202 : 404, {});
    return true;
  }
  if (m === 'GET' && path === '/connector-rules/v1') { send(200, ofType('CONNECTOR_RULE').map((i) => ({ ...i.object, id: i.self!.id, name: i.self!.name }))); return true; }
  if (x.holdRules && (mm = path.match(/^\/connector-rules\/v1(?:\/([^/]+))?$/)) && (m === 'POST' || m === 'PUT')) {
    const rid = mm[1] ?? id();
    if (/^PENDING/.test(x.ruleDrafts.get(rid)?.status ?? '')) { send(400, { detailCode: '400.1.409 Reference conflict', messages: [{ text: 'Unable to create rule because the name is already being used.' }] }); return true; }
    x.ruleDrafts.set(rid, { status: 'PENDING_APPROVAL', body: body(), created: new Date().toISOString() });
    send(202, { id: rid, status: 'PENDING_APPROVAL' });
    return true;
  }
  if ((mm = path.match(/^\/connector-rules\/v1(?:\/([^/]+))?$/)) && (m === 'POST' || m === 'PUT')) {
    const it = mm[1] ? byId('CONNECTOR_RULE', mm[1]) : null;
    if (mm[1] && !it) { send(404, {}); return true; }
    const b = body();
    const obj = { ...b, id: it?.self?.id ?? id() };
    store('CONNECTOR_RULE', b.name, obj);
    f.writes.push({ op: it ? 'put' : 'create', key: `CONNECTOR_RULE::${b.name}`, body: b });
    send(it ? 200 : 201, obj);
    return true;
  }

  // Collections read and written whole: branding, password instructions, notification templates, password policies.
  const COLL: [RegExp, string, string][] = [
    [/^\/brandings\/v1(?:\/([^/]+))?$/, 'BRANDING_CONFIG', 'name'],
    [/^\/custom-password-instructions\/v1(?:\/([^/]+))?$/, 'PASSWORD_INSTRUCTION', 'pageId'],
    [/^\/notification-templates\/v1(?:\/([^/]+))?$/, 'NOTIFICATION_TEMPLATE', 'id'],
    [/^\/password-policies\/v1(?:\/([^/]+))?$/, 'PASSWORD_POLICY', 'id'],
  ];
  for (const [re, type, keyField] of COLL) {
    if (!(mm = path.match(re))) continue;
    const which = mm[1];
    const find = (v: string) => ofType(type).find((i) => String((i.object as any)[keyField]) === v || i.self!.id === v);
    // SailPoint has no list call for password instructions; they are read one page at a time.
    if (m === 'GET' && !which && type === 'PASSWORD_INSTRUCTION') { send(405, { errorName: 'NotAllowedException' }); return true; }
    if (m === 'GET' && !which) { send(200, ofType(type).map((i) => i.object)); return true; }
    if (m === 'GET') { const it = find(decodeURIComponent(which)); send(it ? 200 : 404, it?.object ?? {}); return true; }
    if (m === 'DELETE') {
      const it = find(decodeURIComponent(which));
      if (!it) { send(404, {}); return true; }
      delete f.objects[`${type}::${it.self!.name}`];
      f.deleted.push(`${type}::${it.self!.name}`);
      send(204, {});
      return true;
    }
    const b = type === 'BRANDING_CONFIG' ? formFields(raw) : body();
    if (type === 'NOTIFICATION_TEMPLATE') b.locale = 'en'; // as the real tenants do, whatever is asked for
    const name = type === 'NOTIFICATION_TEMPLATE' ? `${b.key} (${b.medium}, ${b.locale})` : type === 'PASSWORD_INSTRUCTION' ? `${b.pageId}${b.locale ? ` (${b.locale})` : ''}` : String(b.name);
    const existing = which ? find(decodeURIComponent(which)) : f.objects[`${type}::${name}`];
    const obj = { ...(existing?.object ?? {}), ...b, id: existing?.self?.id ?? id() };
    if (existing) delete f.objects[`${type}::${existing.self!.name}`];
    store(type, name, obj);
    f.writes.push({ op: existing ? 'put' : 'create', key: `${type}::${name}`, body: b });
    send(existing ? 200 : 201, obj);
    return true;
  }
  return false;
}

/** Workflow secrets can't be passed through the API: plain values sent in a step come back empty. */
function noPlainSecrets(v: any): any {
  if (Array.isArray(v)) return v.map(noPlainSecrets);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /secret|password/i.test(k) && typeof x === 'string' && !x.startsWith('$.secrets.') ? '' : noPlainSecrets(x)]));
  return v;
}

function formFields(raw: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  const text = raw.toString('utf8');
  for (const m of text.matchAll(/ name="([^"]+)"(?:; filename="[^"]*")?\r\n(?:Content-Type:[^\r\n]*\r\n)?\r\n([\s\S]*?)\r\n--/g)) out[m[1] === 'fileStandard' ? 'standardLogoURL' : m[1]] = m[2];
  return out;
}
