/**
 * An in-memory ISC tenant served over local HTTP, speaking the API subset the engine uses through
 * SailPoint's SDK: OAuth token, SPConfig export jobs, Config Hub upload -> draft -> deploy (upsert
 * by type+name, never deletes), sources and connection checks, identity search, identity processing
 * (attributes computed from identity profiles) and identity preview. Used by the tests.
 */
import { AddressInfo } from 'node:net';
import { IncomingMessage, Server, ServerResponse, createServer } from 'node:http';
import { SpItem } from '../spconfig';
import { compile } from './searchQuery';
import { FakeExtraState, handleExtras, importMerge, masked, newExtraState, stripped } from './fakeExtras';

/** This app's own entries and per-source details, which SP-Config refuses in an export. */
const NOT_EXPORTABLE = new Set(['ORG_CONFIG', 'BRANDING_CONFIG', 'ACCESS_REQUEST_CONFIG', 'PASSWORD_INSTRUCTION', 'SERVICE_DESK_INTEGRATION', 'APPLICATION', 'DELETE', 'CONNECTOR_FILE', 'BRANDING_LOGO', 'CUSTOM_CONNECTOR', 'SOURCE_SCHEDULE', 'SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_SUBTYPE', 'MACHINE_MAPPING']);

let counter = 1000;
/** As SailPoint writes them: 32 hex digits, for forms and workflows with dashes. */
export const newId = (type = ''): string => {
  const id = (counter++).toString(16).padStart(32, '0');
  return /^(?:FORM_DEFINITION|WORKFLOW)$/.test(type) ? id.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-') : id;
};

export function item(type: string, name: string, obj: Record<string, unknown>, id?: string): SpItem {
  const oid = id ?? newId(type);
  return { version: 1, self: { type, id: oid, name }, object: { id: oid, name, ...obj } };
}

/** Transforms every tenant has. */
const BUILT_IN = ['ToUpper', 'ToLower', 'Remove Diacritical Marks'];

function applyTransform(tdef: any, raw: unknown): unknown {
  if (raw === undefined || raw === null) return null;
  const t = tdef?.type;
  return t === 'lower' ? String(raw).toLowerCase() : t === 'upper' ? String(raw).toUpperCase() : raw;
}

interface Identity {
  name: string;
  profile: string;
  raw: Record<string, string>;
  attributes: Record<string, unknown>;
  /** Access given directly (requests), kept across re-processing. */
  direct: { type: string; name: string }[];
  access: { type: string; name: string }[];
}

/** Role membership rules on identity attributes, as ISC evaluates them on identity refresh. */
function matches(c: any, attrs: Record<string, unknown>): boolean {
  const op = String(c?.operation ?? '').toUpperCase();
  if (op === 'AND') return (c.children ?? []).every((x: any) => matches(x, attrs));
  if (op === 'OR') return (c.children ?? []).some((x: any) => matches(x, attrs));
  const v = String(attrs[String(c?.key?.property ?? '').replace(/^attribute\./, '')] ?? '');
  const want = String(c?.stringValue ?? '');
  switch (op) {
    case 'EQUALS': return v === want;
    case 'NOT_EQUALS': return v !== want;
    case 'CONTAINS': return v.includes(want);
    case 'STARTS_WITH': return v.startsWith(want);
    case 'ENDS_WITH': return v.endsWith(want);
    default: return false;
  }
}

export class FakeTenant {
  objects: Record<string, SpItem> = {};
  brokenSources = new Set<string>();
  /** What a failing source answers its connection test with; its own name when not set. */
  brokenDetail = '';
  /** Accounts of a source with their values, by its id. */
  accountRows: Record<string, Record<string, unknown>[]> = {};
  /** Identity attributes this tenant doesn't have. */
  readonly unknownAttributes = new Set<string>();
  /** Sources whose connector in the cloud has to wake up: the first test runs out of time. */
  readonly asleep = new Set<string>();
  identities: Record<string, Identity> = {};
  /** Lists of what the app doesn't move, by path. */
  byHand: Record<string, { name: string }[]> = {};
  uploads: Record<string, any> = {};
  drafts: Record<string, any> = {};
  deploys: Record<string, any> = {};
  exports: Record<string, any> = {};
  draftApprovalStatus: string | null = null;
  breakOnDeploy: string | null = null;
  groups: Record<string, { id: string; members: { id: string; name: string; email?: string }[] }> = {};
  /** Accounts by source id. */
  accountCounts: Record<string, number> = {};
  entitlements: { id: string; name: string; source: string; attribute?: string; value?: string }[] = [];
  /** Aliases of identities, by id. */
  aliases: Record<string, string> = {};
  clusters: string[] = ['Production VA'];
  /** Set to leave the cluster out of exported sources, as some tenants do; the source's own API still has it. */
  exportDropsCluster = false;
  /** Fields that only the export has (SailPoint's export adds a few to sources), added to exported sources. */
  exportOnlySourceFields: Record<string, unknown> | null = null;
  /** Set to make the next draft carry Configuration Hub deploy issues. */
  draftIssues: string[] | null = null;
  /** Like some real tenants: accept CREATE_DRAFT scheduled actions but never produce the draft. */
  dropDraftActions = false;
  /** Like a tenant whose licence leaves scheduled actions out. */
  noScheduledActions = false;
  imports: Record<string, { status: string; results: any; preview: boolean }> = {};
  /** Count of non-preview SP-Config imports, for tests. */
  importCount = 0;
  /** After this many non-preview imports, the next ones are answered with 503 (the tenant went away mid-deploy). */
  importsBeforeOutage: number | null = null;
  /** Types SP-Config import skips (Configuration Hub can still deploy them). */
  /** Types the import API skips (as SailPoint documents: everything but these seven). */
  notImportable = new Set<string>(['ACCESS_PROFILE', 'ACCESS_REQUEST_CONFIG', 'ATTR_SYNC_SOURCE_CONFIG', 'AUTH_ORG', 'CAMPAIGN_FILTER', 'FORM_DEFINITION', 'GOVERNANCE_GROUP', 'LIFECYCLE_STATE', 'NOTIFICATION_TEMPLATE', 'PASSWORD_POLICY', 'PASSWORD_SYNC_GROUP', 'PUBLIC_IDENTITIES_CONFIG', 'ROLE', 'SEGMENT', 'SERVICE_DESK_INTEGRATION', 'SOD_POLICY', 'TAG', 'WORKFLOW']);
  deleted: string[] = [];
  /** How many times a source delete is refused as still in use by an identity profile. */
  sourceBusy = 0;
  /** As SailPoint: a source whose create profile names it, and a governance group a source has, count as used. */
  realUse = false;
  /** How many times an identity profile delete is refused while identity tasks run. */
  profileBusy = 0;
  /** Writes through the per-object APIs: what was created, patched or replaced, with the body sent. */
  writes: { op: 'create' | 'patch' | 'put'; key: string; body: any }[] = [];
  /** Object names whose per-object create or update fails (to test a deploy that stops part-way). */
  failWrites = new Set<string>();
  /** Objects SailPoint's import refuses ("TYPE::name"): every object of that type in the same import job fails with it. */
  refusedOnImport = new Set<string>();
  /**
   * Creates that never get an answer, as when the computer running the deploy is switched off mid-call: 'lost' never
   * reaches the tenant, 'landed' is created and only the answer is lost. `hung` counts the calls held so far.
   */
  hangWrites = new Map<string, 'lost' | 'landed'>();
  hung = 0;
  /** The status a failed write answers with (500: SailPoint unavailable; 400: the object was refused). */
  failStatus = 500;
  /** An update that empties a field is answered with 200 and ignored: only for null, or for an empty text too. */
  keepsFilled: false | 'null' | 'always' = false;
  /**
   * Rate limits to answer with 429, keyed by "METHOD /path" ("DELETE /connector-rules/v1/*" matches any id).
   * retryAfter is the Retry-After header's value (null: no header). times: how many calls to refuse (default: all).
   */
  rateLimit = new Map<string, { retryAfter: string | null; times?: number }>();
  /**
   * Fixed answers, keyed like rateLimit: a status with a body and headers (a feature switched off, a missing
   * permission, a redirect). times: how many calls to answer this way (default: all).
   */
  answers = new Map<string, { status: number; body?: unknown; headers?: Record<string, string>; times?: number }>();
  /** Lifecycle states SailPoint adds to a new profile only after it was first read. */
  lateStates: Record<string, unknown>[] = [];
  /** Like SailPoint: its export leaves access profiles that are switched off out of a lifecycle state. */
  private stateForExport(it: SpItem): SpItem {
    const o = it.object as any;
    if (it.self?.type !== 'LIFECYCLE_STATE' || !Array.isArray(o?.accessProfileIds)) return it;
    const off = new Set(Object.values(this.objects).filter((x) => x.self?.type === 'ACCESS_PROFILE' && (x.object as any)?.enabled === false).map((x) => x.self!.id));
    return { ...it, object: { ...o, accessProfileIds: o.accessProfileIds.filter((id: string) => !off.has(id)) } };
  }
  /** Added by somebody else right after the next export was taken. */
  addedAfterExport: SpItem[] = [];
  /** How many deleted objects the search index still counts. */
  searchStillHas = new Map<string, number>();
  segments: { id: string; name: string }[] = [];
  /** Attributes of the access model. */
  metadata: { key: string; name: string; values: { value: string; name?: string }[] }[] = [];
  /** Fields refused in a PATCH, as SailPoint does it: the whole call, without saying which. */
  refusedFields = new Set<string>();
  /** People who can't own anything any more: an object that names one of these ids as its owner is refused. */
  refusedOwners = new Set<string>();
  /** Names whose next PATCH is answered 200 and changes nothing. */
  ignorePatch = new Set<string>();
  /** Objects whose first delete is answered with "done" and does nothing, as SailPoint does now and then. */
  keepsOnce = new Set<string>();
  /** Objects a bulk delete leaves where they are, as SailPoint does for one it can't delete. */
  keptInBulk = new Set<string>();
  /** Objects the sign-in can't see: left out of exports, as for a sign-in with a lower user level ("TYPE::name"). */
  hiddenFromExport = new Set<string>();
  /** So many exports never end, as a very busy tenant's can. */
  loseExports = 0;
  private lostExports = new Set<string>();
  /** Identities that are inactive (left the company), by id. */
  inactiveIdentities = new Set<string>();
  /** The most items a list call gives per page, whatever was asked for (some real calls give fewer). */
  pageCap = 250;
  /** Objects search hasn't caught up with yet ("TYPE::name"), for this many more searches. */
  searchLag = new Map<string, number>();
  /** What the access token says (user level in "authorities", scopes in "scope"); none: a plain token. */
  tokenClaims: Record<string, unknown> | null = null;
  /** New import and deploy jobs report IN_PROGRESS for this many status checks before they finish. */
  slowPolls = 0;
  private pending: Record<string, number> = {};
  /** Configuration Hub deploys write the draft, then end FAILED. */
  deployFails = false;
  private forExport(o: any): any {
    if (!o || typeof o !== 'object') return o;
    let out = o;
    if (this.exportDropsCluster) { const { cluster: _c, ...rest } = out; out = rest; }
    if (this.exportOnlySourceFields) out = { ...out, ...this.exportOnlySourceFields };
    return out;
  }

  /** Lets every slow job finish at its next status check. */
  finishJobs(): void {
    this.pending = {};
  }
  /** A real import that writes this many objects, then stops with FAILED (null: imports finish). */
  importFailsAfter: number | null = null;
  /** The tenant's clock is this far from the computer's (sent in the Date header). */
  clockOffsetMs = 0;
  /** Configuration Hub backups made through BACKUP scheduled actions. */
  backups: { jobId: string; name: string; status: string; type: string }[] = [];
  /** Like some real tenants: BACKUP scheduled actions are accepted but nothing is made. */
  dropBackupActions = false;
  /** Answers every request this much later (to test steps that take a while). */
  delayMs = 0;
  /** How many imports of an identity profile are refused because identity tasks are still running. */
  identityTasksFor = 0;
  /** How many more times an import is refused because another one runs. */
  otherImportFor = 0;
  /** What the other import does to the tenant when it is done. */
  otherImportDoes: (() => void) | null = null;
  /** Told of each import's document. */
  onImport: ((doc: any, preview: boolean) => void) | null = null;
  /** Identity ids SailPoint reports as tenant admins (ORG_ADMIN). */
  orgAdmins = new Set<string>();
  /** Names given to Configuration Hub uploads, by upload id. */
  uploadNames: Record<string, string> = {};
  /** Sources whose deep configuration test fails. */
  misconfiguredSources = new Set<string>();
  calls: string[] = [];
  /** Audit events, as SailPoint's search index "events" gives them. */
  events: { created: string; action: string; type?: string; status?: string; actor?: { name: string }; target?: { name: string } }[] = [];
  /** Each search's index and query, in order. */
  searches: string[] = [];
  /** When each call arrived (milliseconds), in the order of calls. */
  callTimes: number[] = [];
  /** State for the wider object coverage (secrets, schedules, tenant settings...). See fakeExtras.ts. */
  ext: FakeExtraState = newExtraState();
  private server?: Server;
  baseUrl = '';

  constructor(readonly name: string) {}

  add(it: SpItem): SpItem {
    this.objects[`${it.self!.type}::${it.self!.name}`] = it;
    return it;
  }

  /** What a person does with "Prepare Draft for Deployment" in Configuration Hub. */
  prepareDraft(backupId: string, name = 'draft'): string {
    const id = newId();
    this.drafts[id] = {
      jobId: id, status: 'COMPLETE', type: 'CREATE_DRAFT', mode: 'UPLOAD', name,
      sourceBackupId: backupId, approvalStatus: this.draftApprovalStatus,
      ...(this.draftIssues ? { objectsWithIssues: this.draftIssues } : {}),
    };
    this.draftIssues = null;
    return id;
  }

  /** Ids of uploads, newest last. */
  uploadIds(): string[] {
    return Object.keys(this.uploads);
  }

  /** People SailPoint counts in an identity profile, by its id. */
  profileCounts: Record<string, number> = {};
  addIdentity(id: string, name: string, profile: string, raw: Record<string, string>, direct: { type: string; name: string }[] = []): void {
    this.identities[id] = { name, profile, raw, attributes: {}, direct, access: [] };
    this.compute(id);
  }

  private accessFor(attrs: Record<string, unknown>, direct: { type: string; name: string }[]): { type: string; name: string }[] {
    const out = new Map<string, { type: string; name: string }>();
    const add = (type: string, name: string) => out.set(`${type}:${name}`, { type, name });
    const addAp = (name: string) => {
      add('ACCESS_PROFILE', name);
      for (const e of this.objects[`ACCESS_PROFILE::${name}`]?.object?.entitlements ?? []) add('ENTITLEMENT', e.name);
    };
    for (const d of direct) (d.type === 'ACCESS_PROFILE' ? addAp(d.name) : add(d.type, d.name));
    for (const it of Object.values(this.objects)) {
      if (it.self!.type !== 'ROLE') continue;
      const r = it.object ?? {};
      if (r.enabled === false || String(r.membership?.type ?? '') !== 'STANDARD' || !matches(r.membership.criteria, attrs)) continue;
      add('ROLE', it.self!.name!);
      for (const ap of r.accessProfiles ?? []) addAp(ap.name);
      for (const e of r.entitlements ?? []) add('ENTITLEMENT', e.name);
    }
    return [...out.values()].sort((a, b) => `${a.type}:${a.name}`.localeCompare(`${b.type}:${b.name}`));
  }

  /** Sources on which a person has an account, by the person's id. */
  readonly accountsOn = new Map<string, string[]>();

  private doc(id: string): Record<string, any> {
    const i = this.identities[id];
    return { id, name: i.name, created: (i as any).created ?? '2026-01-01T00:00:00.000Z', displayName: i.raw.displayName ?? i.name, ...(i.attributes.email ? { email: i.attributes.email } : {}), inactive: this.inactiveIdentities.has(id), processingState: (i as any).processingState ?? 'OK', identityProfile: { name: i.profile }, attributes: { ...i.attributes }, access: i.access.map((a) => ({ ...a })), accounts: (this.accountsOn.get(id) ?? []).map((name) => ({ source: { name } })) };
  }

  private search(index: string, query: string): Record<string, any>[] {
    const match = query.trim() === '*' ? () => true : compile(query);
    if (index === 'entitlements') return this.entitlements.map((e) => ({ ...e, source: { name: e.source } })).filter(match);
    const typed: Record<string, string> = { roles: 'ROLE', accessprofiles: 'ACCESS_PROFILE' };
    if (typed[index]) {
      return Object.values(this.objects).filter((i) => i.self!.type === typed[index])
        .map((i) => ({ id: i.self!.id, name: i.self!.name })).filter((d) => {
          const k = `${typed[index]}::${d.name}`;
          const left = this.searchLag.get(k) ?? 0;
          if (left > 0) this.searchLag.set(k, left - 1);
          return left <= 0;
        }).filter(match);
    }
    return Object.keys(this.identities).sort().map((id) => this.doc(id)).filter(match);
  }

  private profileCfg(profile: string): any {
    return this.objects[`IDENTITY_PROFILE::${profile}`]?.object?.identityAttributeConfig ?? {};
  }

  /** What a transform makes of somebody's account: the few kinds the tests use, by name and one inside another. */
  private valueOf(td: any, raw: Record<string, string>): unknown {
    if (td.type === 'reference') {
      if (BUILT_IN.includes(td.attributes?.id)) return this.valueOf(td.attributes.input ?? {}, raw);
      const named = this.objects[`TRANSFORM::${td.attributes?.id}`]?.object as any;
      return named ? this.valueOf({ type: named.type, attributes: { ...(named.attributes ?? {}), input: named.attributes?.input ?? td.attributes?.input } }, raw) : null;
    }
    const input = td.attributes?.input ? this.valueOf(td.attributes.input, raw) : raw[td.attributes?.attributeName];
    if (td.type === 'lookup') return td.attributes?.table?.[String(input)] ?? td.attributes?.table?.default ?? null;
    return applyTransform(td, input);
  }

  private attrsFor(raw: Record<string, string>, cfg: any): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const t of cfg.attributeTransforms ?? []) {
      const td = t.transformDefinition ?? {};
      out[t.identityAttributeName] = this.valueOf(td, raw);
    }
    return out;
  }

  private compute(id: string): void {
    const i = this.identities[id];
    i.attributes = this.attrsFor(i.raw, this.profileCfg(i.profile));
    i.access = this.accessFor(i.attributes, i.direct);
  }

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e) => this.send(res, 500, { error: String(e) }));
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    const data = JSON.stringify(body ?? null);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...this.dateHeader() });
    res.end(data);
  }

  private accessToken(): string {
    if (!this.tokenClaims) return `tok-${this.name}`;
    const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'none' })}.${b(this.tokenClaims)}.sig`;
  }

  private dateHeader(): Record<string, string> {
    return this.clockOffsetMs ? { Date: new Date(Date.now() + this.clockOffsetMs).toUTCString() } : {};
  }

  private async body(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  }

  /** The token has expired, was deleted, or its secret was changed: nothing is accepted any more. */
  /** 'ended' answers as the real service does for a personal access token whose end date has passed. */
  tokenRefused: boolean | 'ended' = false;

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.callTimes.push(Date.now());
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    const m = req.method ?? 'GET';
    this.calls.push(`${m} ${path}`);
    const raw = await this.body(req);
    const json = (): any => (raw.length ? JSON.parse(raw.toString('utf8')) : {});
    let mm: RegExpMatchArray | null;

    if (path === '/oauth/token' && this.tokenRefused === 'ended') return this.send(res, 400, { error: 'invalid_request', error_description: 'Full authentication is required to access this resource' });
    if (path === '/oauth/token' && this.tokenRefused) return this.send(res, 401, { error: 'invalid_client', error_description: 'Client authentication failed' });
    if (path === '/oauth/token') return this.send(res, 200, { access_token: this.accessToken(), expires_in: 3600, token_type: 'bearer' });
    const auth = String(req.headers.authorization ?? '');
    if (this.tokenRefused || !auth.startsWith('Bearer tok-') && auth !== `Bearer ${this.accessToken()}`) return this.send(res, 401, { error: 'no token' });
    for (const [k, rule] of this.rateLimit) {
      const call = `${m} ${path}`;
      if (call !== k && !(k.endsWith('/*') && call.startsWith(k.slice(0, -1)))) continue;
      if (rule.times !== undefined && rule.times <= 0) continue;
      if (rule.times !== undefined) rule.times--;
      const data = JSON.stringify({ errorName: 'TooManyRequests', messages: [{ text: 'rate limit exceeded' }] });
      res.writeHead(429, { 'Content-Type': 'application/json', ...this.dateHeader(), ...(rule.retryAfter !== null ? { 'Retry-After': rule.retryAfter } : {}) });
      res.end(data);
      return;
    }
    for (const [k, rule] of this.answers) {
      const call = `${m} ${path}`;
      if (call !== k && !(k.endsWith('/*') && call.startsWith(k.slice(0, -1)))) continue;
      if (rule.times !== undefined && rule.times <= 0) continue;
      if (rule.times !== undefined) rule.times--;
      const data = JSON.stringify(rule.body ?? {});
      res.writeHead(rule.status, { 'Content-Type': 'application/json', ...this.dateHeader(), ...(rule.headers ?? {}) });
      res.end(data);
      return;
    }

    this.ext.lastContentType = String(req.headers['content-type'] ?? '');
    if (path.startsWith('/source-apps/') && req.headers['x-sailpoint-experimental'] !== 'true') return this.send(res, 400, { messages: [{ text: 'The X-SailPoint-Experimental header is required for this API.' }] });
    // A new name for one object: what refers to it by its id shows the new name, a text keeps the old one.
    const KINDS: Record<string, string> = { sources: 'SOURCE', 'identity-profiles': 'IDENTITY_PROFILE', roles: 'ROLE', 'access-profiles': 'ACCESS_PROFILE', 'source-apps': 'APPLICATION', workflows: 'WORKFLOW', 'form-definitions': 'FORM_DEFINITION', workgroups: 'GOVERNANCE_GROUP', 'sod-policies': 'SOD_POLICY', 'connector-rules': 'CONNECTOR_RULE', 'password-policies': 'PASSWORD_POLICY' };
    const one = /^\/([a-z-]+)\/v1\/([^/]+)$/.exec(path), kind = one ? KINDS[one[1]] : undefined, mine = kind ? Object.keys(this.objects).find((k) => k.startsWith(`${kind}::`) && this.objects[k].self!.id === one![2]) : undefined;
    if (mine && m === 'GET' && ['IDENTITY_PROFILE', 'CONNECTOR_RULE', 'PASSWORD_POLICY'].includes(kind!) && this.profileCounts[one![2]] === undefined) return this.send(res, 200, { ...this.objects[mine].object, id: one![2], name: this.objects[mine].self!.name });
    const asked = mine && m === 'PATCH' && Array.isArray(json()) && json().length === 1 && json()[0].path === '/name' ? String(json()[0].value) : mine && m === 'PUT' && ['CONNECTOR_RULE', 'PASSWORD_POLICY'].includes(kind!) && json().name !== this.objects[mine].self!.name ? String(json().name) : undefined;
    if (mine && asked !== undefined) {
      if (this.failWrites.has(asked)) return this.send(res, this.failStatus, { error: 'simulated failure' });
      const it = this.objects[mine];
      delete this.objects[mine];
      it.self!.name = asked; (it.object as any).name = asked;
      if ((it.object as any).connectorAttributes?.cloudDisplayName) (it.object as any).connectorAttributes.cloudDisplayName = asked;
      this.add(it);
      const was = mine.split('::').slice(1).join('::');
      const shown = (v: any): void => { if (!v || typeof v !== 'object') return; if (kind === 'IDENTITY_PROFILE' && v.cloudIdentityProfileName === was) v.cloudIdentityProfileName = asked; if (v.type === kind && v.id === one![2] && typeof v.name === 'string') v.name = asked; Object.values(v).forEach(shown); };
      Object.values(this.objects).forEach((x) => shown(x.object));
      this.writes.push({ op: 'rename', key: `${kind}::${asked}`, body: json() } as any);
      return this.send(res, 200, { ...it.object, id: one![2] });
    }
    if (m === 'GET' && path.startsWith('/source-apps/') && this.byHand[path]) return this.send(res, 200, this.byHand[path]);
    if (handleExtras(this as any, this.ext, m, path, url, json, raw, (status, b, headers) => {
      if (typeof b === 'string') { res.writeHead(status, { ...(headers ?? {}), ...this.dateHeader() }); res.end(b); } else this.send(res, status, b);
    })) return;

    // SPConfig
    if (m === 'POST' && path === '/sp-config/v1/export') {
      const types = new Set<string>(json().includeTypes ?? []);
      const id = newId();
      // Like SailPoint: an export that names a type SP-Config doesn't know fails as a whole.
      const unknown = [...types].filter((t) => NOT_EXPORTABLE.has(t));
      if (unknown.length) {
        this.exports[id] = { failed: `java.lang.IllegalArgumentException: Supplied types are not supported: [${unknown.join(', ')}]` } as any;
        return this.send(res, 202, { jobId: id, status: 'NOT_STARTED' });
      }
      this.exports[id] = {
        objects: Object.keys(this.objects).sort().map((k) => this.objects[k])
          .filter((i) => !types.size || types.has(i.self!.type!)).filter((i) => !this.hiddenFromExport.has(`${i.self!.type}::${i.self!.name}`))
          .map((i) => (i.self!.type === 'SOURCE' ? { ...structuredClone(i), object: this.forExport(stripped(i.object, this.ext.secretNames)) } : this.stateForExport(structuredClone(i)))),
      };
      return this.send(res, 202, { jobId: id, status: 'NOT_STARTED' });
    }
    if ((mm = path.match(/^\/sp-config\/v1\/export\/([^/]+)\/download$/))) {
      this.send(res, 200, this.exports[mm[1]]);
      for (const late of this.addedAfterExport.splice(0)) this.add(late);
      return;
    }
    if ((mm = path.match(/^\/sp-config\/v1\/export\/([^/]+)$/))) {
      const e = this.exports[mm[1]] as any;
      if (this.lostExports.has(mm[1]) || this.loseExports > 0 && this.lostExports.size < this.loseExports && this.lostExports.add(mm[1])) return this.send(res, 200, { jobId: mm[1], status: 'IN_PROGRESS' });
      if (e?.failed) return this.send(res, 200, { jobId: mm[1], status: 'FAILED', message: e.failed });
      return e ? this.send(res, 200, { jobId: mm[1], status: 'COMPLETE' }) : this.send(res, 404, {});
    }

    // How many accounts a source has.
    if (m === 'GET' && path === '/accounts/v1') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Total-Count': String(this.accountCounts[/sourceId eq "([^"]*)"/.exec(url.searchParams.get('filters') ?? '')?.[1] ?? ''] ?? 0) });
      const from = Number(url.searchParams.get('offset') ?? 0);
      return void res.end(JSON.stringify((this.accountRows[/sourceId eq "([^"]*)"/.exec(url.searchParams.get('filters') ?? '')?.[1] ?? ''] ?? []).slice(from, from + Number(url.searchParams.get('limit') ?? 250)).map(({ identity, ...attributes }: any) => ({ attributes, ...(identity ? { identityId: identity, identity: { id: identity, name: identity } } : {}) }))));
    }

    // Roles and access profiles, at most 50 to a page.
    if (m === 'GET' && (path === '/roles/v1' || path === '/access-profiles/v1')) {
      const limit = Number(url.searchParams.get('limit') ?? 50);
      if (limit > 50) return this.send(res, 400, { error: 'limit must be 50 or less' });
      const all = Object.values(this.objects).filter((i) => i.self!.type === (path === '/roles/v1' ? 'ROLE' : 'ACCESS_PROFILE')).map((i) => ({ ...i.object, id: i.self!.id, name: i.self!.name }));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      res.writeHead(200, { 'Content-Type': 'application/json', ...(url.searchParams.get('count') === 'true' ? { 'X-Total-Count': String(all.length) } : {}) });
      return void res.end(JSON.stringify(all.slice(offset, offset + limit)));
    }

    // Sources
    if (m === 'GET' && path === '/sources/v1') {
      const all = Object.values(this.objects).filter((i) => i.self!.type === 'SOURCE')
        .map((i) => ({ id: i.self!.id, name: i.self!.name, ...(i.object?.created ? { created: i.object.created } : {}), connectorName: 'fake', connector: i.object?.connector, cluster: i.object?.cluster ?? null, owner: i.object?.owner ?? null, ...(i.object?.internal ? { internal: true } : {}), connectorAttributes: masked(i.object?.connectorAttributes, this.ext.secretNames) }));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 250), this.pageCap);
      const data = JSON.stringify(all.slice(offset, offset + limit));
      res.writeHead(200, { 'Content-Type': 'application/json', ...this.dateHeader(), ...(url.searchParams.get('count') === 'true' ? { 'X-Total-Count': String(all.length) } : {}) });
      return void res.end(data);
    }
    if ((mm = path.match(/^\/sources\/v1\/([^/]+)\/connector\/check-connection$/))) {
      const src = Object.values(this.objects).find((i) => i.self!.id === mm![1]);
      if (!src) return this.send(res, 404, {});
      if (this.ext.waitsForLink.has(mm[1])) return this.send(res, 400, { messages: [{ text: 'The source has no connector.' }] });
      if (this.asleep.delete(src.self!.name!)) return this.send(res, 200, { status: 'FAILURE', details: 'command invocation expired' });
      return this.send(res, 200, { status: this.brokenSources.has(src.self!.name!) ? 'FAILURE' : 'SUCCESS', details: (this.brokenSources.has(src.self!.name!) && this.brokenDetail) || src.self!.name });
    }

    // Identities
    if (m === 'POST' && (path === '/search/v1' || path === '/search/v1/count')) {
      const b = json();
      let hits: Record<string, any>[];
      try {
        this.searches.push(`${b.indices?.[0] ?? 'identities'}: ${b.query?.query ?? '*'}`);
        hits = b.indices?.[0] === 'events' ? this.events.filter((e) => (/SOURCE_CREATE\*/.test(String(b.query?.query)) && e.action === 'SOURCE_CREATE') || String(b.query?.query ?? '').includes(`"${String(e.target?.name ?? '').split(' [')[0]}"`)) : this.search(String(b.indices?.[0] ?? 'identities'), String(b.query?.query ?? '*'));
      } catch (e) {
        return this.send(res, 400, { error: String(e) });
      }
      if (path.endsWith('/count')) {
        res.writeHead(204, { 'X-Total-Count': String(hits.length + (this.searchStillHas.get(String(b.indices?.[0])) ?? 0)) });
        return void res.end();
      }
      if (url.searchParams.get('count') === 'true') res.setHeader('X-Total-Count', String(hits.length));
      if (b.searchAfter?.length) hits = hits.filter((h) => String(h.id) > String(b.searchAfter[0]));
      const from = Number(url.searchParams.get('offset') ?? 0);
      return this.send(res, 200, hits.slice(from, from + Math.min(250, Number(url.searchParams.get('limit') ?? 250))));
    }
    if ((mm = path.match(/^\/sources\/v1\/([^/]+)\/connector\/(test-configuration|ping-cluster)$/))) {
      const src = Object.values(this.objects).find((o) => o.self!.type === 'SOURCE' && (o.object?.id === mm![1] || o.self!.id === mm![1] || o.self!.name === mm![1]));
      const nm = src?.self?.name ?? '';
      const bad = mm[2] === 'test-configuration' ? this.misconfiguredSources.has(nm) : this.brokenSources.has(nm);
      return this.send(res, 200, bad ? { status: 'ERROR', details: `${mm[2]} failed` } : { status: 'SUCCESS' });
    }
    if (m === 'POST' && path === '/sod-violations/v1/predict') {
      const b = json();
      const i = this.identities[b.identityId];
      if (!i) return this.send(res, 404, { error: 'identity not found' });
      const have = new Set(i.access.map((a) => a.name));
      for (const r of b.accessRefs ?? []) {
        const e = this.entitlements.find((x) => x.id === r.id);
        if (e) have.add(e.name);
        const o = Object.values(this.objects).find((x) => x.self!.id === r.id || x.object?.id === r.id);
        if (o) {
          have.add(o.self!.name!);
          for (const en of o.object?.entitlements ?? []) have.add(en.name);
        }
      }
      const names = (l: any) => (l ?? []).map((x: any) => x.name);
      const contexts = Object.values(this.objects).filter((o) => o.self!.type === 'SOD_POLICY').filter((o) => {
        const c = o.object?.conflictingAccessCriteria ?? {};
        return names(c.leftCriteria?.criteriaList).some((n: string) => have.has(n)) && names(c.rightCriteria?.criteriaList).some((n: string) => have.has(n));
      }).map((o) => ({ policy: { type: 'SOD_POLICY', name: o.self!.name } }));
      return this.send(res, 200, { violationContexts: contexts });
    }
    const eq = (field: string) => new RegExp(`${field.replace('.', '\\.')} eq "([^"]*)"`).exec(url.searchParams.get('filters') ?? '')?.[1];
    if (m === 'GET' && path === '/identities/v1') return this.send(res, 200, Object.keys(this.identities).filter((id) => (eq('email') !== undefined ? this.identities[id].raw.mail === eq('email') : this.aliases[id] === eq('alias'))).map((id) => ({ id, name: this.identities[id].name, alias: this.aliases[id] })));
    if (m === 'GET' && path.startsWith('/identities/v1/')) {
      const id = path.split('/')[3];
      return this.identities[id] ? this.send(res, 200, { id, name: this.identities[id].name, alias: this.aliases[id], emailAddress: this.identities[id].raw.mail }) : this.send(res, 404, {});
    }
    if (m === 'GET' && path === '/entitlements/v1') {
      return this.send(res, 200, this.entitlements.filter((e) => e.attribute === eq('attribute') && e.value === eq('value') && this.objects[`SOURCE::${e.source}`]?.self?.id === eq('source.id')).map((e) => ({ ...e, source: { name: e.source } })));
    }
    if (m === 'GET' && path.startsWith('/entitlements/v1/')) {
      const e = this.entitlements.find((y) => y.id === path.split('/')[3]);
      return e ? this.send(res, 200, { ...e, source: { name: e.source } }) : this.send(res, 404, {});
    }
    if (m === 'GET' && path === '/segments/v1') return this.send(res, 200, this.segments);
    if (m === 'GET' && this.byHand[path]) return this.send(res, 200, path === '/campaign-filters/v1' ? { items: this.byHand[path], count: this.byHand[path].length } : this.byHand[path]);
    if (m === 'GET' && path === '/access-model-metadata/v1/attributes') return this.send(res, 200, this.metadata);
    if (m === 'GET' && path === '/managed-clusters/v1') return this.send(res, 200, this.clusters.map((name, i) => ({ id: `c${i}`, name })));
    if (m === 'POST' && path === '/identities/v1/process') {
      for (const id of json().identityIds ?? []) if (this.identities[id]) this.compute(id);
      return this.send(res, 202, { id: newId(), type: 'QUARTZ' });
    }
    if (m === 'GET' && (mm = path.match(/^\/identity-profiles\/v1\/([^/]+)$/)) && this.profileCounts[mm[1]] !== undefined) return this.send(res, 200, { id: mm[1], identityCount: this.profileCounts[mm[1]] });
    if (m === 'POST' && path === '/identity-profiles/v1/identity-preview') {
      const r = json();
      const i = this.identities[r.identityId];
      if (!i) return this.send(res, 404, {});
      for (const t of r.identityAttributeConfig?.attributeTransforms ?? []) {
        const no = (text: string) => this.send(res, 400, { detailCode: '400.1.3 Illegal value', messages: [{ locale: 'en-US', text }] });
        if (this.unknownAttributes.has(t.identityAttributeName)) return no(`Illegal value "${t.identityAttributeName}" for field "attributeName".`);
        if (!['accountAttribute', 'reference', 'rule'].includes(t.transformDefinition?.type)) return no(`The following "Transform Type" value does not exist in the system: "${t.identityAttributeName}.${t.transformDefinition?.type}".`);
      }
      const next = this.attrsFor(i.raw, r.identityAttributeConfig ?? {});
      return this.send(res, 200, {
        identity: { id: r.identityId, name: i.name },
        previewAttributes: Object.entries(next).map(([name, value]) => ({ name, value, previousValue: i.attributes[name] ?? null })),
      });
    }

    // Governance groups
    if (m === 'GET' && path === '/workgroups/v1') {
      const f = url.searchParams.get('filters') ?? '';
      const want = (f.match(/^name eq "(.*)"$/) ?? [])[1];
      return this.send(res, 200, Object.entries(this.groups).filter(([n]) => !want || n === want).map(([name, g]) => ({ id: g.id, name })));
    }
    if ((mm = path.match(/^\/workgroups\/v1\/([^/]+)\/members$/))) {
      const g = Object.values(this.groups).find((x) => x.id === mm![1]);
      if (!g) return this.send(res, 404, {});
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 250);
      return this.send(res, 200, g.members.slice(offset, offset + limit).map((x) => ({ type: 'IDENTITY', ...x })));
    }

    // A person's SailPoint rights (auth users)
    let au: RegExpMatchArray | null;
    if (m === 'GET' && (au = path.match(/^\/auth-users\/v1\/([^/]+)$/))) {
      return this.send(res, 200, { id: au[1], capabilities: this.orgAdmins.has(au[1]) ? ['ORG_ADMIN'] : [] });
    }

    // Transforms by name
    if (m === 'GET' && path === '/transforms/v1') {
      const f = url.searchParams.get('filters') ?? url.searchParams.get('name') ?? '';
      if (f === 'internal eq true') return this.send(res, 200, BUILT_IN.map((name) => ({ id: name, name, type: 'x', internal: true })));
      const want = (f.match(/^name eq "(.*)"$/) ?? [])[1] ?? (url.searchParams.get('name') || undefined);
      const all = Object.values(this.objects).filter((o) => o.self!.type === 'TRANSFORM' && (!want || o.self!.name === want)).map((o) => ({ ...o.object, id: o.self!.id, name: o.self!.name }));
      const from = Number(url.searchParams.get('offset') ?? 0);
      res.writeHead(200, { 'Content-Type': 'application/json', ...(url.searchParams.get('count') === 'true' ? { 'X-Total-Count': String(all.length) } : {}) });
      return void res.end(JSON.stringify(all.slice(from, from + Number(url.searchParams.get('limit') ?? 250))));
    }

    // Per-object create, patch and replace (the APIs the per-object deploy route uses)
    const COLLECTIONS: [string, string][] = [
      ['transforms', 'TRANSFORM'],
      ['access-profiles', 'ACCESS_PROFILE'], ['roles', 'ROLE'], ['workgroups', 'GOVERNANCE_GROUP'],
      ['form-definitions', 'FORM_DEFINITION'], ['workflows', 'WORKFLOW'], ['sod-policies', 'SOD_POLICY'],
    ];
    const lc = path.match(/^\/identity-profiles\/v1\/([^/]+)\/lifecycle-states(?:\/([^/]+))?$/);
    const col = COLLECTIONS.find(([c]) => path === `/${c}/v1` || path.startsWith(`/${c}/v1/`));
    const colId = col ? path.slice(`/${col[0]}/v1/`.length) : '';
    if ((col && !colId.includes('/')) || lc) {
      const type = lc ? 'LIFECYCLE_STATE' : col![1];
      const id = lc ? lc[2] : colId;
      const store = (it: SpItem) => this.add(it);
      if (m === 'POST' && !id) {
        const b = json();
        if (this.failWrites.has(b.name)) return this.send(res, this.failStatus, { error: 'simulated failure' });
        const hang = this.hangWrites.get(b.name);
        if (hang === 'lost') { this.hung++; return; }
        if (type === 'SOD_POLICY' && b.type === 'GENERAL' && !b.policyQuery) return this.send(res, 400, { error: 'Required field "policy.policyQuery" was missing or empty.' });
        const key = `${type}::${b.name}`;
        if (this.objects[key]) return this.send(res, 400, { error: `${key} already exists` });
        const nid = newId(key.split('::')[0]);
        const obj = { ...b, id: nid };
        if (lc) {
          const prof = Object.values(this.objects).find((o) => o.self!.type === 'IDENTITY_PROFILE' && o.self!.id === lc[1]);
          if (!prof) return this.send(res, 404, { error: 'identity profile not found' });
          obj.identityProfileRef = { type: 'IDENTITY_PROFILE', id: prof.self!.id, name: prof.self!.name };
          if (b.priority != null && Object.values(this.objects).some((o) => o.self!.type === type && (o.object as any)?.identityProfileRef?.id === lc[1] && Number((o.object as any)?.priority) === Number(b.priority))) {
            return this.send(res, 400, { messages: [{ text: 'Value of priority should be unique.' }] });
          }
        }
        store({ version: 1, self: { type, id: nid, name: b.name }, object: obj });
        this.writes.push({ op: 'create', key, body: b });
        if (hang === 'landed') { this.hung++; return; }
        return this.send(res, 201, obj);
      }
      if (m === 'GET' && lc && !id) {
        // States that come a moment after the profile, as SailPoint makes them.
        for (const late of this.lateStates.splice(0)) store({ version: 1, self: { type, id: newId(), name: String(late.name) }, object: { ...late, identityProfileRef: { type: 'IDENTITY_PROFILE', id: lc[1], name: Object.values(this.objects).find((o) => o.self!.id === lc[1])?.self!.name } } } as any);
        return this.send(res, 200, Object.values(this.objects).filter((o) => o.self!.type === type && (o.object as any)?.identityProfileRef?.id === lc[1]).map((o) => ({ ...o.object, id: o.self!.id })));
      }
      if (m === 'GET' && id) {
        const one = Object.entries(this.objects).find(([k, x]) => k.startsWith(`${type}::`) && x.self!.id === id)?.[1];
        return one ? this.send(res, 200, { ...one.object, id, name: one.self!.name }) : this.send(res, 404, { error: 'not found' });
      }
      if ((m === 'PATCH' || m === 'PUT') && id) {
        const key = Object.keys(this.objects).find((k) => k.startsWith(`${type}::`) && this.objects[k].self!.id === id);
        if (!key) return this.send(res, 404, { error: 'not found' });
        const it = this.objects[key];
        const b = json();
        if ([...this.refusedOwners].some((o) => JSON.stringify(b).includes(`"${o}"`))) return this.send(res, 400, { message: 'Please fix the following validation errors before updating your workflow', details: { 'Error 1': 'Provided identity is either invalid or not found.' } });
        if (this.failWrites.has(it.self!.name!)) return this.send(res, this.failStatus, { error: 'simulated failure' });
        if (type === 'SOD_POLICY' && m === 'PATCH' && (it.object as any)?.type === 'GENERAL') return this.send(res, 400, { error: 'Illegal attempt to modify Sod Policy' });
        if (type === 'SOD_POLICY' && m === 'PUT' && (it.object as any)?.type !== 'GENERAL') return this.send(res, 500, { error: 'An internal fault occurred.' });
        if (type === 'SOD_POLICY' && m === 'PUT' && (it.object as any)?.type === 'GENERAL' && b.policyQuery !== (it.object as any).policyQuery) return this.send(res, 400, { error: 'The request was syntactically correct but its content is semantically invalid.' });
        if (m === 'PATCH' && this.ignorePatch.delete(it.self!.name!)) return this.send(res, 200, it.object);
        if (m === 'PATCH') {
          const wants = lc ? (b as any[]).find((op) => op.path === '/priority')?.value : undefined;
          if (wants != null && Object.values(this.objects).some((o) => o !== it && o.self!.type === type && (o.object as any)?.identityProfileRef?.id === lc![1] && Number((o.object as any)?.priority) === Number(wants))) {
            return this.send(res, 400, { messages: [{ text: 'Value of priority should be unique.' }] });
          }
          // The states a profile comes with: SailPoint lets nobody change these.
          const fixed = lc && (it.object as any)?.ownOfSailPoint ? (b as any[]).map((op) => String(op.path).slice(1)).find((f) => f === 'name') : undefined;
          if (fixed) return this.send(res, 400, { messages: [{ text: `Read only field "${fixed}" cannot be updated.` }] });
          if ((b as any[]).some((op) => this.refusedFields.has(String(op.path).slice(1)))) return this.send(res, 400, { error: 'The request was syntactically correct but its content is semantically invalid.' });
          for (const op of b as any[]) {
            // Its own states always keep an identity state.
            if (lc && (it.object as any)?.ownOfSailPoint && op.path === '/identityState' && !op.value) continue;
            if (op.op !== 'replace' && op.op !== 'add') return this.send(res, 400, { error: `unsupported op ${op.op}` });
            const f = String(op.path).replace(/^\//, '');
            if (f.includes('/')) return this.send(res, 400, { error: 'nested paths not supported' });
            // SailPoint answers 200 to a field set to null and leaves some fields as they were.
            if (this.keepsFilled && (op.value === null || (this.keepsFilled === 'always' && op.value === ''))) continue;
            it.object![f] = op.value;
          }
        } else {
          it.object = { ...b, id };
        }
        const name = String(it.object!.name ?? it.self!.name);
        if (name !== it.self!.name) {
          delete this.objects[key];
          it.self!.name = name;
          store(it);
        }
        this.writes.push({ op: m === 'PATCH' ? 'patch' : 'put', key: `${type}::${name}`, body: b });
        return this.send(res, 200, it.object);
      }
    }

    // Deletes by object type (Configuration Hub can't delete)
    const DELETES: [RegExp, string][] = [
      [/^\/transforms\/v1\/([^/]+)$/, 'TRANSFORM'], [/^\/roles\/v1\/([^/]+)$/, 'ROLE'], [/^\/access-profiles\/v1\/([^/]+)$/, 'ACCESS_PROFILE'],
      [/^\/workflows\/v1\/([^/]+)$/, 'WORKFLOW'], [/^\/sod-policies\/v1\/([^/]+)$/, 'SOD_POLICY'], [/^\/form-definitions\/v1\/([^/]+)$/, 'FORM_DEFINITION'],
      [/^\/connector-rules\/v1\/([^/]+)$/, 'CONNECTOR_RULE'], [/^\/password-policies\/v1\/([^/]+)$/, 'PASSWORD_POLICY'],
      [/^\/identity-profiles\/v1\/([^/]+)$/, 'IDENTITY_PROFILE'], [/^\/workgroups\/v1\/([^/]+)$/, 'GOVERNANCE_GROUP'],
      [/^\/sources\/v1\/([^/]+)$/, 'SOURCE'], [/^\/trigger-subscriptions\/v1\/([^/]+)$/, 'TRIGGER_SUBSCRIPTION'],
    ];
    if (m === 'DELETE' && lc && lc[2]) {
      const key = Object.keys(this.objects).find((k) => k.startsWith('LIFECYCLE_STATE::') && this.objects[k].self!.id === lc[2]);
      if (!key) return this.send(res, 404, { error: 'not found' });
      delete this.objects[key];
      this.deleted.push(key);
      res.writeHead(204);
      return void res.end();
    }
    if (m === 'POST' && (path === '/roles/v1/bulk-delete' || path === '/access-profiles/v1/bulk-delete')) {
      const b = json();
      const ids: string[] = b.roleIds ?? b.accessProfileIds ?? [];
      if (ids.length > 50) return this.send(res, 400, { messages: [{ text: 'at most 50' }] });
      for (const key of Object.keys(this.objects)) {
        if (!ids.includes(String(this.objects[key].self!.id)) || this.keptInBulk.has(key)) continue;
        delete this.objects[key];
        this.deleted.push(key);
      }
      return this.send(res, 202, path.startsWith('/roles') ? { id: 'task-bulk' } : { taskId: 'task-bulk', pending: ids, inUse: [] });
    }
    if (m === 'GET' && path === '/task-status/v1/task-bulk') return this.send(res, 200, { id: 'task-bulk', completed: new Date().toISOString(), completionStatus: 'SUCCESS' });
    if (m === 'DELETE') {
      for (const [re, type] of DELETES) {
        const hit = path.match(re);
        if (!hit) continue;
        const key = Object.keys(this.objects).find((k) => k.startsWith(`${type}::`) && this.objects[k].self!.id === hit[1]);
        if (!key) return this.send(res, 404, { error: 'not found' });
        if (type === 'IDENTITY_PROFILE' && this.profileBusy > 0) {
          this.profileBusy--;
          return this.send(res, 400, { detailCode: '400.2 Invalid request in current state', messages: [{ text: 'The system cannot "Delete Identity Profile" while Identity Tasks are in progress.' }] });
        }
        if (type === 'SOURCE' && this.sourceBusy > 0) {
          this.sourceBusy--;
          return this.send(res, 400, { detailCode: '400.2.0.3 Object in use by activity', messages: [{ text: `Unable to delete Source because it is in use by [identityProfiles].` }] });
        }
        if (this.realUse && type === 'SOURCE' && JSON.stringify((this.objects[key].object as any)?.provisioningPolicies ?? '').includes(`"${this.objects[key].self!.name}"`)) return this.send(res, 400, { messages: [{ text: `Unable to delete Source "${this.objects[key].self!.name}" because it is in use by [provisioningPolicies].` }] });
        if (this.realUse && type === 'GOVERNANCE_GROUP' && Object.values(this.objects).some((x) => x.self?.type === 'SOURCE' && (x.object as any)?.managementWorkgroup?.id === hit[1])) return this.send(res, 400, { messages: [{ text: `Unable to delete GOVERNANCE_GROUP "${this.objects[key].self!.name}" because it is in use.` }] });
        if (type === 'WORKFLOW' && this.objects[key].object?.enabled) return this.send(res, 400, { messages: [{ text: 'not allowed: cannot delete a workflow when it is enabled' }] });
        if (this.keepsOnce.delete(key)) { res.writeHead(204); return void res.end(); }
        delete this.objects[key];
        this.deleted.push(key);
        res.writeHead(204);
        return void res.end();
      }
    }

    // SP-Config import
    if (m === 'POST' && path === '/sp-config/v1/import') {
      if (this.otherImportFor > 0 && !/true/.test(String(url.searchParams.get('preview') ?? ''))) {
        if (--this.otherImportFor === 0) this.otherImportDoes?.();
        return this.send(res, 400, { messages: [{ localeOrigin: 'DEFAULT', locale: 'en-US', text: 'Another import is in progress for the tenant.' }], detailCode: '400.1 Bad request content' });
      }
      const ctype = String(req.headers['content-type'] ?? '');
      const boundary = ctype.split('boundary=')[1];
      if (!boundary) return this.send(res, 400, { error: 'expected multipart' });
      const parts = raw.toString('utf8').split(`--${boundary}`);
      const data = parts.find((p) => /name="data"/.test(p));
      if (!data) return this.send(res, 400, { error: 'no data part' });
      const doc = JSON.parse(data.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, ''));
      const preview = url.searchParams.get('preview') === 'true';
      this.onImport?.(doc, preview);
      if (!preview && this.importsBeforeOutage !== null && this.importCount >= this.importsBeforeOutage) return this.send(res, 503, { messages: [{ text: 'Service unavailable' }] });
      const results: Record<string, any> = {};
      let stopped = false;
      const sources = new Set([...Object.keys(this.objects), ...(doc.objects as SpItem[]).map((o) => `${o.self!.type}::${o.self!.name}`)]
        .filter((k) => k.startsWith('SOURCE::')).map((k) => k.slice(8)));
      // A refused object fails its whole type in that import job, as SailPoint's own services do; the preview doesn't see it.
      const badTypes = new Set(preview ? [] : (doc.objects as SpItem[]).filter((o) => this.refusedOnImport.has(`${o.self!.type}::${o.self!.name}`)
        // SailPoint refuses the whole list of identity attributes when one of them is new.
        || o.self!.type === 'IDENTITY_OBJECT_CONFIG'
        // SailPoint changes only the attributes of a transform that is there.
        || (o.self!.type === 'TRANSFORM' && this.objects[`TRANSFORM::${o.self!.name}`] && (this.objects[`TRANSFORM::${o.self!.name}`].object as any)?.type !== (o.object as any)?.type)).map((o) => o.self!.type!));
      for (const it of doc.objects as SpItem[]) {
        const t = it.self!.type!;
        if (this.notImportable.has(t)) continue;
        const r = (results[t] ??= { infos: [], warnings: [], errors: [], importedObjects: [] });
        if (!preview && t === 'IDENTITY_PROFILE' && this.identityTasksFor > 0) {
          this.identityTasksFor--;
          r.errors.push({ key: 'IDENTITY_PROFILE_IMPORT_FAILED', text: `An error occurred while importing Identity Profile with name '${it.self!.name}'`, detail: { exceptionMessage: 'The system cannot "Create Identity Profile" while Identity Tasks are in progress.' } });
          stopped = true;
          continue;
        }
        if (badTypes.has(t)) {
          if (!r.errors.length) r.errors.push({ key: 'IMPORT_FAILED', text: `Exception communicating with target service. action=import type=${t} status=400`, details: {} });
          stopped = true;
          continue;
        }
        const srcRef = it.object?.source?.name ?? it.object?.authoritativeSource?.name;
        if (srcRef && !sources.has(srcRef)) {
          r.errors.push({ key: 'UNRESOLVED_REFERENCE', text: `Unable to resolve reference to SOURCE "${srcRef}"`, details: {} });
          continue;
        }
        if (preview) {
          r.infos.push({ key: 'IMPORT_PREVIEW', text: `Object to be imported: [${it.self!.id}, ${it.self!.name}]`, details: null });
          continue;
        }
        if (this.importFailsAfter !== null && Object.values(results).reduce((n, x: any) => n + x.importedObjects.length, 0) >= this.importFailsAfter) {
          r.errors.push({ key: 'IMPORT_FAILED', text: `Import stopped before ${it.self!.name}`, details: {} });
          stopped = true;
          break;
        }
        r.importedObjects.push({ type: t, id: it.self!.id, name: it.self!.name });
        const key = `${t}::${it.self!.name}`;
        // With approvals on, an imported rule waits like one written by itself, and the live one stays.
        if (t === 'CONNECTOR_RULE' && this.ext.holdRules) {
          this.ext.ruleDrafts.set(this.objects[key]?.self?.id ?? String(it.self!.id), { status: 'PENDING_APPROVAL', body: it.object, created: new Date().toISOString() });
          continue;
        }
        const keep = this.objects[key]?.self?.id ?? newId(key.split('::')[0]);
        const copy = structuredClone(it);
        copy.self!.id = keep;
        if (copy.object) copy.object.id = keep;
        // An existing source keeps fields missing from the file, but a list in the file replaces its list.
        if (t === 'SOURCE' && this.objects[key]) copy.object = importMerge(this.objects[key].object, copy.object);
        this.objects[key] = copy;
      }
      if (!preview) {
        this.importCount++;
        if (this.breakOnDeploy) {
          this.brokenSources.add(this.breakOnDeploy);
          this.breakOnDeploy = null;
        }
      }
      const id = newId();
      this.imports[id] = { status: stopped ? 'FAILED' : 'COMPLETE', results: { results, ...(preview ? {} : { exportJobId: newId() }) }, preview };
      if (!preview) this.pending[id] = this.slowPolls;
      return this.send(res, 202, { jobId: id, status: 'NOT_STARTED', type: 'IMPORT' });
    }
    if (m === 'GET' && (mm = path.match(/^\/sp-config\/v1\/import\/([^/]+)$/))) {
      const j = this.imports[mm[1]];
      const waiting = (this.pending[mm[1]] ?? 0) > 0;
      if (waiting) this.pending[mm[1]]--;
      return j ? this.send(res, 200, { jobId: mm[1], status: waiting ? 'IN_PROGRESS' : j.status, type: 'IMPORT', created: new Date().toISOString(), modified: new Date().toISOString() }) : this.send(res, 404, {});
    }
    if (m === 'GET' && (mm = path.match(/^\/sp-config\/v1\/import\/([^/]+)\/download$/))) {
      const j = this.imports[mm[1]];
      return j ? this.send(res, 200, j.results) : this.send(res, 404, {});
    }

    // Configuration Hub
    if (m === 'POST' && path === '/configuration-hub/v1/backups/uploads') {
      const ctype = String(req.headers['content-type'] ?? '');
      const boundary = ctype.split('boundary=')[1];
      if (!boundary) return this.send(res, 400, { error: 'expected multipart' });
      const parts = raw.toString('utf8').split(`--${boundary}`);
      const data = parts.find((p) => /name="data"/.test(p));
      if (!data) return this.send(res, 400, { error: 'no data part' });
      const content = data.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
      const id = newId();
      this.uploads[id] = JSON.parse(content);
      const namePart = parts.find((p) => /name="name"/.test(p));
      if (namePart) this.uploadNames[id] = namePart.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
      return this.send(res, 202, { jobId: id, status: 'NOT_STARTED' });
    }
    if (m === 'GET' && path === '/configuration-hub/v1/backups/uploads') {
      return this.send(res, 200, Object.keys(this.uploads).map((id, i) => ({
        jobId: id, name: this.uploadNames[id] ?? id, status: 'COMPLETE', type: 'UPLOADED', created: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      })));
    }
    if (m === 'DELETE' && (mm = path.match(/^\/configuration-hub\/v1\/backups\/uploads\/([^/]+)$/))) {
      if (!this.uploads[mm[1]]) return this.send(res, 404, {});
      delete this.uploads[mm[1]];
      delete this.uploadNames[mm[1]];
      return this.send(res, 204, null);
    }
    if ((mm = path.match(/^\/configuration-hub\/v1\/backups\/uploads\/([^/]+)$/))) {
      return this.uploads[mm[1]] ? this.send(res, 200, { jobId: mm[1], status: 'COMPLETE' }) : this.send(res, 404, {});
    }
    if (m === 'POST' && path === '/configuration-hub/v1/scheduled-actions') {
      if (this.noScheduledActions) return this.send(res, 500, { detailCode: '500.2.0 Invalid or unsupported configuration', messages: [{ text: 'Scheduled Actions license not enabled for this tenant' }] });
      const r = json();
      if (r.jobType === 'BACKUP') {
        const id = newId();
        if (!this.dropBackupActions) this.backups.push({ jobId: id, name: r.content?.name, status: 'COMPLETE', type: 'BACKUP' });
        return this.send(res, 201, { id: newId(), jobType: 'BACKUP' });
      }
      if (r.jobType !== 'CREATE_DRAFT') return this.send(res, 400, { error: 'unsupported jobType' });
      if (this.dropDraftActions) return this.send(res, 200, { id: newId(), jobType: 'CREATE_DRAFT' });
      this.prepareDraft(r.content.sourceBackupId, r.content.name);
      return this.send(res, 201, { id: newId(), jobType: 'CREATE_DRAFT' });
    }
    if (m === 'GET' && path === '/configuration-hub/v1/backups') return this.send(res, 200, this.backups);
    if (m === 'GET' && path === '/configuration-hub/v1/drafts') return this.send(res, 200, Object.values(this.drafts));
    if (m === 'POST' && path === '/configuration-hub/v1/deploys') {
      const draft = this.drafts[json().draftId];
      if (!draft) return this.send(res, 404, {});
      for (const it of this.uploads[draft.sourceBackupId].objects as SpItem[]) {
        const key = `${it.self!.type}::${it.self!.name}`;
        const keep = this.objects[key]?.self?.id ?? newId(key.split('::')[0]);
        const copy = structuredClone(it);
        copy.self!.id = keep;
        if (copy.object) copy.object.id = keep;
        // An existing source keeps fields missing from the file, but a list in the file replaces its list.
        if (it.self!.type === 'SOURCE' && this.objects[key]) copy.object = importMerge(this.objects[key].object, copy.object);
        this.objects[key] = copy;
      }
      if (this.breakOnDeploy) {
        this.brokenSources.add(this.breakOnDeploy);
        this.breakOnDeploy = null;
      }
      const id = newId();
      this.deploys[id] = { jobId: id, status: this.deployFails ? 'FAILED' : 'COMPLETE', draftId: draft.jobId };
      this.pending[id] = this.slowPolls;
      return this.send(res, 202, { jobId: id, status: 'NOT_STARTED' });
    }
    if ((mm = path.match(/^\/configuration-hub\/v1\/deploys\/([^/]+)$/))) {
      if (!this.deploys[mm[1]]) return this.send(res, 404, {});
      const waiting = (this.pending[mm[1]] ?? 0) > 0;
      if (waiting) this.pending[mm[1]]--;
      return this.send(res, 200, waiting ? { ...this.deploys[mm[1]], status: 'IN_PROGRESS' } : this.deploys[mm[1]]);
    }
    return this.send(res, 404, { error: `no fake route for ${m} ${path}` });
  }
}
