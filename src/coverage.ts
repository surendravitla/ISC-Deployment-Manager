/**
 * The wider object coverage, tied into planning, deploying and rolling back: which route each object takes, what
 * its secrets will be, the deploy order, connector files, custom connectors, tenant settings, planned deletes,
 * and the handlers that write each type. Features not yet tried on a real tenant are switched off until an admin
 * switches them on, and a plan that needs one says so.
 */
import { rememberKept } from './schemakept';
import { CLOUD_CLUSTER, ownTags, ownConnectorIn, ConnectorMove, currentVersion, useVersion, connectorNameOf, connectorsThere, isSaas, licensed, ListedConnector, namesMatch, uploadedAs } from './connectors';
import { builtConnector, connectorInZip, nameInside, problemsInside, sourceFolder } from './connectorbuild';
import { makeDir } from './shared';
import { fieldList } from './words';
import { envFor, namesFor, secretVarName } from './secretvars';
import { GitItem, originOf, repoFiles, secretEnvOf } from './gitfiles';
import { readFileSync, readdirSync, existsSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { IscClient, IscError } from './client';
import { NAMES_FILE, NamesKept, applyNames, keptNames, settingsNamed } from './names';
import { DELETABLE, NOT_BROUGHT_BACK, RETIRABLE, deleteFeature, deleteObject, deletesInOrder, inUse, notDeletedReason, whatIsLost } from './deletes';
import { callNamed, getNamed, listNamed, multipart } from './endpoints';
import { Extras, featureList, featureOffText, featureOn, ipAllowed, matcher } from './extras';
import { EXTRA_TYPES, ORG_SETTINGS, extraHandlers, featureOfKey, neverCopy, readExtras, withTargetsOwn } from './extratypes';
import { isMasked, canon, declaredSecretNames, pathText, secretPaths } from './secrets';
import { writeAttributes } from './idattributes';
import { DEPLOY_ORDER, importPhaseOf, OBJECT_ROUTE_ORDER, OBJECT_ROUTE_TYPES, ObjectHandler, Resolver } from './objectapi';
import { Caution } from './planchecks';
import { Ref, collectRefs } from './analysis';
import { sameTenant, tenantWord } from './tenantname';
import { applyTenantValues, sameKey, valueFor } from './tenantvalues';
import { observationsOf } from './gate';
import { limitOf } from './ratelimit';
import { featureOff } from './platform';
import { Policy } from './policy';
import { AppliedSubstitution } from './governance';
import { Run } from './run';
import {
  ConnectorFilePlan, SafetyStatus, SourcePlan, connectorTypeOf, planSource, readSource, recordUploaded, safetyStatus, secretNames, sha256,
  connectorSent, uploadedFiles, versionOfPackage, writeSource,
  uploadConnectorFile,
} from './sourceroute';
import { writeRule } from './ruleapproval';
import { ExportDoc, SpItem, keyOf, useExtraTypes } from './spconfig';
import { SPCONFIG_IMPORTABLE } from './spimport';
import { WorkflowPlan, formRefs, idKey, parameters, planWorkflow, secretRefs, workflowsCalled, workflowsUnknown, writeWorkflow } from './workflowroute';

/** Types that can hold a secret: never through Configuration Hub until it is checked for secrets. */
export const SECRET_TYPES = new Set(['SOURCE', 'WORKFLOW', 'TRIGGER_SUBSCRIPTION', 'SERVICE_DESK_INTEGRATION']);
const USER_FIELD = /^(user|username|loginuser|adminuser|serviceaccount|iqserviceuser|clientid|client_id)$/i;
const SECRET_FIELD = /password(?!less)|secret|token|privatekey|certificate|apikey/i;
/** Where a source names a user or client, and nothing beside it is its password or key: domainSettings[0].user. */
export function userPlaces(attrs: any): { place: string; parent: string; user: string }[] {
  const out: { place: string; parent: string; user: string }[] = [];
  const walk = (n: any, at: string): void => {
    if (Array.isArray(n)) { n.forEach((x, i) => walk(x, `${at.replace(/\.$/, '')}[${i}].`)); return; }
    if (!n || typeof n !== 'object') return;
    const filled = (v: unknown) => typeof v === 'string' && !!v.trim();
    const without = Object.entries(n).some(([k, v]) => /passwordless|gmsa/i.test(k) && String(v) === 'true');
    if (!without && !Object.entries(n).some(([k, v]) => SECRET_FIELD.test(k) && !/passwordless/i.test(k) && filled(v))) {
      for (const [k, v] of Object.entries(n)) if (USER_FIELD.test(k) && filled(v)) out.push({ place: `${at}${k}`, parent: at, user: String(v) });
    }
    // Which column or answer field fills which attribute: names of fields, and nobody's user name.
    for (const [k, v] of Object.entries(n)) if (!/^(resMappingObj|schemaColumnMapping|mapping)$/.test(k)) walk(v, `${at}${k}.`);
  };
  walk(attrs, '');
  return out;
}
/** Pseudo-objects carried in the deployment so the approval covers them (their checksums, the planned deletes). */
export const PSEUDO_TYPES = new Set(['CONNECTOR_FILE', 'CUSTOM_CONNECTOR', 'BRANDING_LOGO', 'DELETE']);

/** What can use a deleted object and is in no export of SailPoint, whether or not the app deploys such objects here. */
async function usedOutside(client: IscClient, deletes: string[], have: SpItem[]): Promise<SpItem[]> {
  const kinds = new Set(deletes.map((d) => d.split('::')[0])), read = new Set(have.map((o) => String(o.self?.type)));
  const want = [...(kinds.has('SOURCE') || kinds.has('ACCESS_PROFILE') ? ['APPLICATION'] : []), ...(kinds.has('SOURCE') || kinds.has('CONNECTOR_RULE') ? ['SERVICE_DESK_INTEGRATION'] : [])].filter((t) => !read.has(t));
  return want.length ? readExtras(client, want).catch((e) => { if ([403, 404].includes((e as { status?: number }).status ?? 0)) return []; throw e; }) : [];
}

// ------------------------------------------------------------------------------------- feature switches

/** Applies the admin's feature switches: which extra types exports read, which types the object route writes. */
export function configureExtras(p: Policy): void {
  const x = p.extras;
  const types = new Set<string>();
  if (['org_settings', 'org_network', 'org_sign_in'].some((f) => featureOn(x, f))) types.add('ORG_CONFIG');
  for (const [t, info] of Object.entries(EXTRA_TYPES)) if (t !== 'ORG_CONFIG' && featureOn(x, info.feature)) types.add(t);
  useExtraTypes(types.size ? { types: [...types], read: readWithSources } : null);
  // Start again from the built-in types, so switching a feature off takes its types back out.
  OBJECT_ROUTE_TYPES.clear();
  for (const t of [...OBJECT_ROUTE_ORDER, ...types, ...PSEUDO_TYPES]) OBJECT_ROUTE_TYPES.add(t);
}

async function readWithSources(client: IscClient, types: string[], found: Map<string, string> | null, wanted?: Set<string>): Promise<SpItem[]> {
  const sources = found ?? new Map<string, string>();
  const detail = types.some((t) => ['SOURCE_SCHEDULE', 'SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_SUBTYPE', 'MACHINE_MAPPING'].includes(t));
  if (detail && !found) for (const s of await listNamed<any>(client, 'List sources', 'sources')) if (!wanted || wanted.has(String(s.name).toLowerCase())) sources.set(String(s.name), String(s.id));
  return readExtras(client, types, sources);
}

// ------------------------------------------------------------------------------------- attachments

/** For a logo, `source` is the branding and `tenant` is who it is for ("default": every tenant without its own). `repo`: it came from Git. */
export interface Attachment { kind: 'connector-file' | 'custom-connector' | 'logo'; source?: string; tenant?: string; repo?: boolean; connector?: string; name: string; bytes: number; sha256: string; reupload?: boolean; built?: boolean; notes?: string[]; failed?: string; spec?: string }

/** Said in the plan: where a connector file ends up, and who gets it off again. */
export const FILES_GO = 'Each file is uploaded to its source and kept there by SailPoint, as if somebody had added it on the source\'s connection settings. The connector runs it, so approve only files you know. Rolling back with the choice to delete what was added takes new files off the source again; a replaced file can\'t be put back.';

const LOGO = 'logo';
/** Connector files this deploy has sent, kept so that a paused one doesn't send them twice. */
const FILES_SENT = 'files-sent.json';
const attachDir = (dataDir: string) => join(dataDir, 'attachments');

/** Keeps an uploaded file by its checksum, so a plan can refer to it. Returns its name, size and checksum. */
export function saveAttachment(dataDir: string, name: string, bytes: Buffer): { name: string; bytes: number; sha256: string } {
  if (!/^[A-Za-z0-9 ._()-]{1,120}$/.test(name)) throw new IscError('The file name may hold letters, digits, spaces and . _ - ( ) only.');
  const sum = sha256(bytes);
  const dir = join(attachDir(dataDir), sum);
  makeDir(dir);
  writeFileSync(join(dir, name), bytes);
  return { name, bytes: bytes.length, sha256: sum };
}

/** An attached file, from the deployment's own copy or the app's store, and only when it is still the approved one. */
function attachmentBytes(run: Run, dataDir: string, a: { name: string; sha256: string }): Buffer {
  const f = [join(run.dir, 'files', a.sha256, a.name), join(attachDir(dataDir), a.sha256, a.name)].find((x) => existsSync(x));
  if (!f) throw new IscError(`The attached file ${a.name} is no longer kept by the app. Attach it again and plan again.`);
  const bytes = readFileSync(f);
  if (sha256(bytes) !== a.sha256) throw new IscError(`${a.name} has changed since it was approved. Plan again.`);
  return bytes;
}

/** Before anything is written: every file this deployment sends is kept, and is the one that was approved. */
export function checkFilesKept(run: Run, dataDir: string, bundle: ExportDoc): void {
  const adds = new Set(run.load<{ adds: string[] }>('plan.json').adds);
  for (const o of bundle.objects) if (o.self?.type !== 'DELETE' && PSEUDO_TYPES.has(String(o.self?.type)) && adds.has(keyOf(o))) attachmentBytes(run, dataDir, o.object as unknown as Attachment);
}

const sameName = (folder: string, name: string) => folder === name || folder === name.replace(/[\\/:*?"<>|]+/g, '_').trim();

/**
 * The connector files, connectors and logos kept in the same Git folder, added to its objects. A connector kept as its source is
 * built first; the result is kept in cacheDir, so the same source is built once.
 */
export async function withRepoFiles(folder: string, dataDir: string, doc: ExportDoc, x: { say?: (s: string) => void; cacheDir?: string; connectors?: (folder: string) => boolean } = {}): Promise<ExportDoc> {
  const nameOf = (type: string, owner: string) => String(doc.objects.find((o) => o.self?.type === type && sameName(owner, String(o.self.name)))?.self?.name ?? owner);
  const att: Attachment[] = [];
  // Building one takes seconds, so a connector that nobody asked for isn't built.
  for (const f of repoFiles(folder).filter((r) => !r.source || !x.connectors || x.connectors(r.owner))) att.push(await (async (): Promise<Attachment> => {
    let made: { zip: Buffer; notes: string[] } | null = null;
    if (f.kind === 'custom-connector') {
      // One that can't be built stops only the deployment it is in, not every other one from this repository.
      try {
        const files = f.source ? sourceFolder(f.path) : connectorInZip(readFileSync(f.path));
        if (files) made = await builtConnector(x.cacheDir ?? dataDir, f.owner, files, x.say);
      }
      catch (e) { if (!(e instanceof IscError)) throw e; return { kind: 'custom-connector', connector: f.owner, repo: true, failed: e.message, name: f.name, bytes: 0, sha256: sha256(Buffer.from(e.message)) }; }
    }
    const kept = saveAttachment(dataDir, made ? f.name.replace(/[^A-Za-z0-9 ._()-]/g, '_').slice(-120) : f.name, made ? made.zip : readFileSync(f.path));
    if (f.kind === 'custom-connector') return { kind: f.kind, connector: f.owner, repo: true, ...(made ? { built: true } : {}), ...((made?.notes ?? problemsInside(readFileSync(f.path))).length ? { notes: made?.notes ?? problemsInside(readFileSync(f.path)) } : {}), ...(nameInside(made ? made.zip : readFileSync(f.path)) ? { spec: nameInside(made ? made.zip : readFileSync(f.path)) } : {}), ...kept };
    if (f.kind === 'logo') return { kind: f.kind, source: nameOf('BRANDING_CONFIG', f.owner), tenant: f.name.replace(/\.png$/i, ''), repo: true, ...kept };
    return { kind: f.kind, source: nameOf('SOURCE', f.owner), repo: true, ...kept };
  })());
  return att.length ? withPseudoItems(doc, att, []) : doc;
}

/** The chosen objects, and with them the files that belong to them: a source's connector files, a branding's logos. */
export function withFilesOf(doc: ExportDoc, keys: string[]): string[] {
  const chosen = new Set(keys.map((k) => k.toLowerCase()));
  const files = doc.objects.filter((o) => (o.self?.type === 'CONNECTOR_FILE' && chosen.has(`source::${String((o.object as any).source).toLowerCase()}`))
    || (o.self?.type === 'BRANDING_LOGO' && chosen.has(`branding_config::${String((o.object as any).source).toLowerCase()}`))).map(keyOf);
  return [...new Set([...keys, ...files])];
}

/** Of a branding's logos, the one for this tenant: its own, or the default one. */
export function logosFor(bundle: ExportDoc, names: string[]): ExportDoc {
  const logos = bundle.objects.filter((o) => o.self?.type === 'BRANDING_LOGO');
  if (!logos.length) return bundle;
  const lower = names.map((n) => n.toLowerCase());
  const rank = (o: SpItem) => { const t = String((o.object as any).tenant ?? 'default').toLowerCase(); return lower.includes(t) ? lower.indexOf(t) : t === 'default' ? 99 : -1; };
  const best = new Set<SpItem>();
  for (const b of new Set(logos.map((o) => String((o.object as any).source)))) {
    const mine = logos.filter((o) => String((o.object as any).source) === b && rank(o) >= 0).sort((p, q) => rank(p) - rank(q))[0];
    if (mine) best.add(mine);
  }
  return { ...bundle, objects: bundle.objects.filter((o) => o.self?.type !== 'BRANDING_LOGO' || best.has(o)) };
}

/** Adds attachments and planned deletes to the deployment as items, so the approval (its hash) covers them. */
export function withPseudoItems(bundle: ExportDoc, att: Attachment[], deletes: string[]): ExportDoc {
  const objects = bundle.objects.filter((o) => !PSEUDO_TYPES.has(String(o.self?.type)));
  for (const a of att) {
    if (a.kind === 'connector-file') objects.push({ version: 1, self: { type: 'CONNECTOR_FILE', name: `${a.source} / ${a.name}`, id: a.sha256 }, object: { ...a } });
    else if (a.kind === 'logo') objects.push({ version: 1, self: { type: 'BRANDING_LOGO', name: `${a.source} / ${a.name}`, id: a.sha256 }, object: { ...a } });
    else objects.push({ version: 1, self: { type: 'CUSTOM_CONNECTOR', name: a.connector ?? a.name, id: a.sha256 }, object: { ...a } });
  }
  for (const d of deletesInOrder(deletes)) objects.push({ version: 1, self: { type: 'DELETE', name: d, id: d }, object: { key: d } });
  return { ...bundle, objects };
}

// ------------------------------------------------------------------------------------- planning

export interface Coverage {
  /** The deploy order this plan runs, step by step (only the steps it uses). */
  order: { step: number; label: string; keys: string[] }[];
  routes: Record<string, 'import' | 'object' | 'confighub'>;
  /** How each object in the order is written, as shown on the plan (the same as routes, with the deploy method applied). */
  shownRoutes: Record<string, 'import' | 'object' | 'confighub'>;
  sources: SourcePlan[];
  workflows: WorkflowPlan[];
  secrets: { key: string; field: string; state: 'kept' | 'supplied' | 'replaced' | 'enter'; how?: string; env?: string; names?: string[] }[];
  deletes: { key: string; usedBy: string[]; limits: string; effect?: string }[];
  /** Objects only in the target (of this deployment's types): what can happen to them. */
  targetOnly: { key: string; deletable: boolean; reason: string }[];
  network?: { address: string; ranges: string[]; allowed: boolean };
  signIn?: boolean;
  files: { source: string; files: ConnectorFilePlan[] }[];
  /** Custom SaaS connector versions. inTarget: the connector is there (a new version), false: it is created, null: unknown. */
  connectors: { name: string; bytes: number; sha256: string; inTarget?: boolean | null; built?: boolean }[];
  settings: { key: string; field: string; before: unknown; after: unknown; neverCopied: boolean }[];
  neverDeployed: string[];
  /** Workflows the deployer may leave out at deploy time (a new secret while on in the target). */
  mayLeaveOut: string[];
  safety: { connectorType: string; status: SafetyStatus }[];
  /** Features this plan uses, on or off. */
  /** `here`: a deployment that used it was verified in this tenant before. */
  features: { id: string; label: string; on: boolean; keys: string[] }[];
}

export interface CoverageResult {
  coverage: Coverage; blockers: string[]; cautions: Caution[]; notes: string[]; highRisk: string[];
  /** Values per tenant put into fields that no export holds (a source's cluster), and those without a value here. */
  replaced: AppliedSubstitution[]; missing: string[];
  /** Connector files and logos the target already has: listed as unchanged. */
  same: Set<string>;
}

/** The name of a form a workflow from Git shows. */
const formNameOf = (it: SpItem, id: string): string | undefined => (it as GitItem).references?.find((r) => r.type === 'FORM_DEFINITION' && r.id === id)?.name;

/** Form definitions by id (sandbox: id to name) and by name (target: name to id). */
async function formNames(source: IscClient | null | undefined, target: IscClient): Promise<{ sandbox: Map<string, string>; target: Map<string, string> }> {
  const { exportConfig } = await import('./spconfig');
  const read = async (c: IscClient) => (await exportConfig(c, ['FORM_DEFINITION'], 'iscdm forms')).objects;
  const s = source ? await read(source) : [];
  const t = await read(target);
  return {
    sandbox: new Map(s.map((o) => [String(o.self?.id ?? o.object?.id), String(o.self?.name ?? o.object?.name)])),
    target: new Map(t.map((o) => [String(o.self?.name ?? o.object?.name), String(o.self?.id ?? o.object?.id)])),
  };
}

export interface CoverageInput {
  run: Run;
  bundle: ExportDoc;
  targetExport: ExportDoc;
  target: IscClient;
  source: IscClient | null;
  policy: Policy;
  dataDir: string;
  /** Names of the tenant or stage, for values and never-deploy lists. */
  names: string[];
  touched: Set<string>;
  sourceNames?: Record<string, string[]> | null;
  /** The fields the plan shows as changed, by object. */
  modified?: Record<string, string[]>;
}

const stepLabel: Record<string, string> = {
  before: 'Connector rules from Git, tenant settings, branding, password instructions, governance groups, password policies, custom connectors',
  import1: "SailPoint's import: rules, connector rules, transforms and sources",
  sources: 'Sources through their own API (partial updates), their files and details, service desk integrations',
  attributes: "SailPoint's import: identity attributes", import2: "SailPoint's import: identity profiles",
  after: 'Access request settings, notification templates, forms, workflows, access profiles, roles, SoD policies, lifecycle states, event trigger subscriptions, deletes',
};

export function neverDeployFilter(bundle: ExportDoc, x: Extras, names: string[]): { bundle: ExportDoc; left: string[] } {
  const lower = names.map((n) => n.toLowerCase());
  const skip = matcher(x.never_deploy.filter((n) => n.tenants.some((t) => lower.includes(tenantWord(t).toLowerCase()) || lower.includes(t.toLowerCase()))).map((n) => n.key));
  const left = bundle.objects.map(keyOf).filter(skip);
  return { bundle: { ...bundle, objects: bundle.objects.filter((o) => !skip(keyOf(o))) }, left };
}

/** Whether a branding in the tenant shows a logo of its own right now. */
const brandHasLogo = async (c: IscClient, name: string): Promise<boolean> =>
  !!(await getNamed<any>(c, `Read branding ${name}`, 'branding', { name }).catch(() => null))?.standardLogoURL;

export async function planCoverage(i: CoverageInput): Promise<CoverageResult> {
  const x = i.policy.extras;
  const viaHub = i.policy.deploy_via === 'confighub';
  const blockers: string[] = [];
  const cautions: Caution[] = [];
  const notes: string[] = [];
  const highRisk: string[] = [];
  const cov: Coverage = {
    order: [], routes: {}, shownRoutes: {}, sources: [], workflows: [], secrets: [], deletes: [], targetOnly: [], files: [], connectors: [], settings: [],
    neverDeployed: [], mayLeaveOut: [], safety: [], features: [],
  };
  const current = new Map(i.targetExport.objects.map((o) => [keyOf(o).toLowerCase(), o]));
  const useFeature = (id: string, key: string) => {
    let f = cov.features.find((e) => e.id === id);
    if (!f) { const info = featureList(i.dataDir).find((e) => e.id === id)!; f = { id, label: info?.label ?? id, on: featureOn(x, id), keys: [] }; cov.features.push(f); }
    if (!f.keys.includes(key)) f.keys.push(key);
    if (!f.on) blockers.push(`${key}: ${featureOffText(id)}`);
    return f.on;
  };
  const items = i.bundle.objects;
  let targetConnectors: CustomConnector[] | null | undefined;
  let machineIdentity: string | undefined;
  const samePackage = new Set<string>();
  const att = items.filter((o) => o.self?.type === 'CONNECTOR_FILE').map((o) => o.object as unknown as Attachment);

  // Workflow secrets an admin entered in the target beforehand: their references, given under Values per tenant.
  const givenRefs = featureOn(x, 'tenant_values') ? x.tenant_values.map((v) => valueFor(v, i.names) ?? '').filter((v) => /^\$\.secrets\.[A-Za-z0-9-]+$/.test(v)) : [];
  for (const a of att) if (!items.some((o) => o.self?.type === 'SOURCE' && o.self.name === a.source)) blockers.push(`CONNECTOR_FILE::${a.source} / ${a.name}: its source isn't in this deployment. Add SOURCE::${a.source} to it.`);
  for (const it of items) {
    const key = keyOf(it);
    const type = key.split('::')[0];
    if (!i.touched.has(key) && !PSEUDO_TYPES.has(type)) continue;
    const feat = featureOfKey(key);
    // An event trigger subscription without a secret still goes through SailPoint's import, as before, when the feature is off.
    const plainTrigger = type === 'TRIGGER_SUBSCRIPTION' && !featureOn(x, 'trigger_subscriptions')
      && ![it.object, current.get(key.toLowerCase())?.object].some((o) => /BASIC_AUTH|BEARER_TOKEN/.test(String((o as any)?.httpConfig?.httpAuthenticationType ?? '')));
    if (plainTrigger) cov.routes[key] = 'import';
    else if (feat && EXTRA_TYPES[type] || type === 'ORG_CONFIG') { if (useFeature(feat!, key)) cov.routes[key] = 'object'; }
    if ((type === 'MACHINE_SUBTYPE' || type === 'MACHINE_MAPPING') && cov.routes[key]) {
      machineIdentity ??= await listNamed<any>(i.target, 'List machine account subtypes', 'machine_subtypes').then(() => 'yes', (e) => ((e as IscError).status ?? 0) >= 400 && ((e as IscError).status ?? 0) < 500 ? 'no' : 'unknown');
      if (machineIdentity === 'no') blockers.push(`${key}: ${i.target.tenantName} doesn't offer machine accounts. SailPoint has them only in tenants with its machine identity license. Take this object out of the deployment for this tenant.`);
    }
    // SailPoint's import takes a rule only with the signature its own export gave it. One written or edited in Git has none.
    if (type === 'CONNECTOR_RULE' && originOf(i.bundle)) cov.routes[key] = 'object';
    // It refuses the list of identity attributes as soon as one of them is new: each has a call of its own.
    if (type === 'IDENTITY_OBJECT_CONFIG') cov.routes[key] = 'object';
    if (type === 'CONNECTOR_FILE') useFeature('connector_files', key);
    if (type === 'BRANDING_LOGO' && useFeature('branding', key)) {
      const b = String((it.object as any).source);
      if (!current.has(`branding_config::${b.toLowerCase()}`) && !items.some((o) => keyOf(o).toLowerCase() === `branding_config::${b.toLowerCase()}`)) blockers.push(`${key}: ${i.target.tenantName} has no branding named "${b}", and this deployment doesn't add it.`);
      if (uploadedFiles(i.dataDir, i.target.tenantName, `branding ${b}`)[LOGO] !== String(it.object?.sha256)) {
        const had = current.get(`branding_config::${b.toLowerCase()}`);
        if (had) cautions.push({ id: `logo:${key}`, key, text: `${key}: the logo of ${b} in ${i.target.tenantName} is replaced. The old picture isn't kept, so a rollback can't put it back.` });
      }
    }
    if (type === 'CUSTOM_CONNECTOR') {
      const name = String(it.self?.name);
      if ((it.object as any)?.failed) { blockers.push(`${key}: ${(it.object as any).failed}`); continue; }
      if (useFeature('custom_connectors', key)) {
        targetConnectors ??= await customConnectors(i.target);
        const found = targetConnectors ? !!findConnector(targetConnectors, name) : null;
        const sent = found ? versionOfPackage(i.dataDir, i.target.tenantName, name, String(findConnector(targetConnectors!, name)!.id), String(it.object?.sha256)) : null;
        if (sent && await currentVersion(i.target, String(findConnector(targetConnectors!, name)!.id)) === sent) { samePackage.add(key); continue; }
        cov.connectors.push({ name, bytes: Number(it.object?.bytes), sha256: String(it.object?.sha256), inTarget: found, ...((it.object as any)?.built ? { built: true } : {}) });
        const mine = targetConnectors ? findConnector(targetConnectors, name) : null;
        const users = mine ? i.targetExport.objects.filter((o) => o.self?.type === 'SOURCE' && ([o.object?.connector, o.object?.connectorScriptName, (o.object?.connectorAttributes as any)?.spConnectorSpecId].includes(String((mine as any).id)) || namesMatch(o.object, name) || isItsConnector(it, o.object))).map((o) => String(o.self?.name)) : [];
        const tags = mine ? (await ownTags(i.target, String((mine as any).id))) : [];
        const using = !found ? '' : ` ${users.length ? `${users.length} source${users.length === 1 ? '' : 's'} there use${users.length === 1 ? 's' : ''} it: ${users.slice(0, 8).join(', ')}${users.length > 8 ? ` and ${users.length - 8} more` : ''}.` : 'No source there uses it.'}`
          + `${tags.length ? ` Your own tags on it (${tags.join(', ')}) stay on the versions they are on.` : ''}`;
        cautions.push({ id: `connector-version:${key}`, key, text: found === false
          ? `${key}: there is no custom connector named "${name}" in ${i.target.tenantName}, so it is created there and then this version is uploaded. A rollback that also deletes what was added removes it.`
          : found
          ? `${key}: a new version is uploaded to the connector "${name}" in ${i.target.tenantName}. Its sources run on it from then on. A rollback makes the version before it the one in use again; the new one stays in the list of versions.${using}`
          : `${key}: the custom connectors in ${i.target.tenantName} couldn't be listed. "${name}" is created there if it is missing.` });
        const own: string[] = (it.object as any)?.notes ?? [];
        if (own.length) cautions.push({ id: `connector-build:${key}`, key, text: `${key}: ${(it.object as any)?.built ? 'built by the app from its source. ' : ''}${own.join(' ')}` });
      }
      highRisk.push(`${key}: a custom connector version is uploaded (${it.object?.name}, checksum ${String(it.object?.sha256).slice(0, 12)}).`);
    }
    if (viaHub && SECRET_TYPES.has(type)) {
      cov.routes[key] = 'object';
      cautions.push({ id: `hub:${key}`, key, text: `${key} can hold a secret and Configuration Hub hasn't been checked for secrets, so it is written through its own API after the Configuration Hub deploy.` });
    }
  }

  // Sources: route, secrets, kept lists, connector files.
  const names = secretNames(i.dataDir);
  let clusters: any[] | null = null;
  let connectors: ListedConnector[] | null | undefined;
  const filled = { applied: [] as AppliedSubstitution[], missing: [] as string[] };
  const here = envFor(i.names);
  // A source with attached files is planned even when nothing else in it changed, so its files are compared.
  for (const it of items.filter((o) => o.self?.type === 'SOURCE' && (i.touched.has(keyOf(o)) || att.some((a) => a.source === o.self?.name)))) {
    const name = String(it.self?.name);
    const targetFull = current.has(`source::${name.toLowerCase()}`) ? await readSource(i.target, name, i.dataDir).catch(() => null) : null;
    const fromSandbox = (it as GitItem).api ?? (i.source ? await sandboxSource(i.source, it, i.run, i.dataDir).catch(() => null) : null);
    const mine = { applied: [] as AppliedSubstitution[], missing: [] as string[] };
    const laid = fromSandbox ? fullPlanned(fromSandbox, it, x, i.names, mine) : null;
    const sandboxFull = laid && (it as GitItem).api ? withEdits(laid, it.object, targetFull ? (i.modified?.[keyOf(it)] ?? []) : null) : laid;
    const envNames: Record<string, string> = { ...secretEnvOf(it), ...Object.fromEntries(x.secret_env.filter((e) => sameKey(e.key, keyOf(it)) && i.names.some((n) => n.toLowerCase() === e.tenant.toLowerCase())).map((e) => [e.field, e.env])) };
    // A variable with the name the app gives it needs no entry in Settings.
    for (const p of secretPaths(sandboxFull ?? it.object ?? {}, new Set([...names, ...declaredSecretNames(sandboxFull)]))) {
      const auto = secretVarName(name, pathText(p));
      if (!envNames[pathText(p)] && here[auto]) envNames[pathText(p)] = auto;
    }
    const replaceSecrets = !!(i.bundle as { replaceSecrets?: boolean }).replaceSecrets;
    if (replaceSecrets && targetFull && Object.keys(envNames).length) useFeature('secret_replace', keyOf(it));
    const sp = planSource({
      replaceSecrets: replaceSecrets && featureOn(x, 'secret_replace'),
      item: it, sandboxFull, targetFull, tenant: i.target.tenantName, dataDir: i.dataDir, routeOn: featureOn(x, 'source_route'), viaConfigHub: viaHub, envNames,
      attachments: att.filter((a) => a.source === name), uploadedBefore: uploadedFiles(i.dataDir, i.target.tenantName, name),
    });
    if (featureOn(x, 'source_route')) useFeature('source_route', sp.key);
    // The create policy (Create Profile) says what a new account is made of. Without it SailPoint makes accounts from its own defaults.
    const policies = (it.object as any)?.provisioningPolicies ?? [], can = (it.object as any)?.features ?? [];
    if (!targetFull && Array.isArray(can) && can.includes('PROVISIONING') && !(Array.isArray(policies) && policies.some((y: any) => String(y?.usageType).toUpperCase() === 'CREATE'))) {
      cautions.push({ id: `no-create-policy:${sp.key}`, key: sp.key, text: `${sp.key} is new, can create accounts and comes without a create policy (Create Profile in SailPoint). SailPoint then uses its own defaults for new accounts. ${originOf(i.bundle) ? 'If the source has one elsewhere, export it again with its policy' : 'The sandbox has none either. Add one there if accounts need values of your own'}.` });
    }
    if (sp.create) {
      connectors ??= await connectorsThere(i.target);
      const src = sandboxFull ?? it.object, there = connectors ? ownConnectorIn(connectors, src, await uploadedAs(i.target, src, (targetConnectors ??= await customConnectors(i.target)) ?? []), specsFor(items, src)) : undefined, called = connectorNameOf(src);
      if (connectors && !there && isSaas(src) && !items.some((o) => isItsConnector(o, src))) {
        blockers.push(`${sp.key} runs on the SaaS connector "${called}", which ${i.target.tenantName} doesn't have. Upload the connector there first, or add it to this deployment.`);
      } else if (connectors && !there && !isSaas(src) && !items.some((o) => isItsConnector(o, src))) {
        cautions.push({ id: `connector:${sp.key}`, key: sp.key, text: `${sp.key} uses the connector "${called}", which SailPoint doesn't list in ${i.target.tenantName}. SailPoint makes no source for a connector it doesn't list. Compare the connector's name in the source with the list in SailPoint (Sources, Create New).` });
      } else if (there && !licensed(there) && !i.bundle.objects.some((o) => isItsConnector(o, src))) {
        cautions.push({ id: `license:${sp.key}`, key: sp.key, text: `${sp.key}: SailPoint lists the connector "${there.name}" as not licensed in ${i.target.tenantName}. SailPoint makes no source without a license. Ask your SailPoint contact before the deploy.` });
      }
    }
    // Like a logo: SailPoint gives nobody the file it has, so replacing one can't be undone.
    const over = sp.files.filter((f) => f.upload && f.inTarget).map((f) => f.name);
    if (over.length) cautions.push({ id: `files:${sp.key}`, key: sp.key, text: `${sp.key}: ${over.length === 1 ? `the connector file ${over[0]} in ${i.target.tenantName} is` : `${over.length} connector files in ${i.target.tenantName} are`} replaced${over.length === 1 ? '' : ` (${over.slice(0, 10).join(', ')}${over.length > 10 ? ` and ${over.length - 10} more` : ''})`}. SailPoint keeps no earlier copy, so a rollback can't put ${over.length === 1 ? 'it' : 'them'} back. Keep the earlier ${over.length === 1 ? 'file' : 'files'} until you know the new ${over.length === 1 ? 'one works' : 'ones work'}.` });
    cov.sources.push(sp);
    cov.routes[sp.key] = viaHub ? 'object' : sp.route;
    blockers.push(...sp.problems);
    if (sandboxFull && sp.route === 'object') {
      filled.applied.push(...mine.applied); filled.missing.push(...mine.missing);
      const refs: Ref[] = [];
      collectRefs(sp.key, sandboxFull, '', refs);
      if (sp.create && !isSaas(sandboxFull) && !refs.some((y) => y.type === 'CLUSTER' && y.name) && sp.secrets.some((s) => s.state === 'supplied')) {
        cautions.push({ id: `cluster:${sp.key}`, key: sp.key, text: `${sp.key} names no virtual appliance cluster. Without one, SailPoint takes the password only of a source whose connector runs in its cloud. For any other, name a cluster of ${i.target.tenantName} in the source.` });
      }
      for (const r of refs.filter((y) => y.type === 'CLUSTER' && y.name && y.name !== CLOUD_CLUSTER)) {
        clusters ??= await listNamed<any>(i.target, 'List clusters', 'clusters').catch(() => null);
        const mine = clusters?.find((c) => String(c.name) === r.name);
        if (mine && sp.create && clusterTrouble(mine) && sp.secrets.some((s) => s.state === 'supplied')) {
          blockers.push(`${sp.key}: cluster "${r.name}" in ${i.target.tenantName} ${clusterTrouble(mine)}. SailPoint refuses the secrets of a source whose cluster doesn't work. Choose a working cluster.`);
        } else if (mine && sp.create && sp.needed.length && clusterTrouble(mine)) {
          cautions.push({ id: `cluster:${sp.key}`, key: sp.key, text: `${sp.key}: cluster "${r.name}" in ${i.target.tenantName} ${clusterTrouble(mine)}, so SailPoint refuses the source's secrets and the source has no connection. Choose a working cluster.` });
        }
        if (clusters && !mine) {
          // Only the ones that work are worth choosing. The others are counted.
          const works = clusters.filter((c) => !clusterTrouble(c)).map((c) => String(c.name)), bad = clusters.length - works.length;
          const have = !clusters.length ? '' : works.length ? ` Clusters that work there: ${works.slice(0, 8).join(', ')}${works.length > 8 ? ` and ${works.length - 8} more` : ''}.${bad ? ` ${bad} more ${bad === 1 ? "doesn't" : "don't"} work.` : ''}` : ` None of the ${bad} clusters there works: ${clusters.slice(0, 3).map((c) => `${c.name} (${clusterTrouble(c)})`).join(', ')}${bad > 3 ? ' and more' : ''}.`;
          blockers.push(`${sp.key}: needs virtual appliance cluster "${r.name}" (${r.path}), which ${i.target.tenantName} doesn't have.${have} Add a value per tenant for the cluster name (Settings, Values per tenant), or point the source at a cluster there.`);
        }
      }
    }
    if (sp.files.length) cov.files.push({ source: name, files: sp.files });
    cov.secrets.push(...sp.secrets);
    const replaced = sp.secrets.filter((s) => s.state === 'replaced');
    if (replaced.length) highRisk.push(`${sp.key}: ${replaced.map((s) => s.field).join(', ')} already set in ${i.target.tenantName} ${replaced.length === 1 ? 'is' : 'are'} replaced. The old ${replaced.length === 1 ? 'value' : 'values'} can't be read, so a rollback can't put ${replaced.length === 1 ? 'it' : 'them'} back.`);
    if (!cov.safety.some((s) => s.connectorType === sp.connectorType)) cov.safety.push({ connectorType: sp.connectorType, status: safetyStatus(i.dataDir, i.target.tenantName, sp.connectorType) });
    if (sp.route === 'object' && featureOn(x, 'source_route') && !sp.create) {
      cautions.push({ id: `source-route:${sp.key}`, key: sp.key, text: `${sp.key} is written with partial updates only. ${sp.routeReason}` });
    }
    if (sp.keptLists.length && sp.route === 'object') notes.push(`${sp.key}: ${sp.keptLists.join(', ')} hold${sp.keptLists.length === 1 ? 's' : ''} secrets, so ${sp.keptLists.length === 1 ? 'it is' : 'they are'} kept as in the target and changed inside by path.`);
    const enter = sp.secrets.filter((s2) => s2.state === 'enter').map((s) => s.field.replace(/^connectorAttributes\./, ''));
    if (enter.length) cautions.push({ id: `secret:${sp.key}:${enter[0]}`, key: sp.key, text: `${sp.key}: ${enter.length === 1 ? `${enter[0] === 'password' ? 'its password' : `the password ${enter[0]}`} is` : `${enter.length} passwords are`} not copied from the sandbox${enter.length === 1 ? '' : ` (${enter.slice(0, 5).join(', ')}${enter.length > 5 ? ` and ${enter.length - 5} more` : ''})`}. ${sp.route === 'object' ? `Type ${enter.length === 1 ? 'it' : 'them'} on the deploy screen, or enter ${enter.length === 1 ? 'it' : 'them'} in SailPoint after the deployment.` : `Enter ${enter.length === 1 ? 'it' : 'them'} in SailPoint after the deployment.`}` });
    // A user without a password beside it: SailPoint leaves passwords out of what it gives, so the file can't point at one. It has to be typed there.
    const has = new Set(userPlaces(targetFull?.connectorAttributes).map((y) => y.place));
    const open = userPlaces((sandboxFull ?? it.object as any)?.connectorAttributes).filter((y) => !has.has(y.place) && !sp.secrets.some((z) => z.field.replace(/^connectorAttributes\./, '').startsWith(y.parent) && !z.field.replace(/^connectorAttributes\./, '').slice(y.parent.length).includes('.')));
    if (open.length) {
      cautions.push({ id: `password-missing:${sp.key}`, key: sp.key, text: `${sp.key}: ${open.length === 1 ? 'a user name has no password' : `${open.length} user names have no password`} in the file: ${open.map((y) => `${y.user} (${y.place})`).join(', ')}. Enter ${open.length === 1 ? 'it' : 'the passwords'} in ${i.target.tenantName} after the deployment, then test the connection. Until then this source can't connect. To have the deploy bring ${open.length === 1 ? 'it' : 'them'}, put a password field beside the user in the file, with \${secret:NAME} as its value.` });
    }
  }
  for (const f of cov.files.filter((y) => y.files.some((z) => z.upload))) highRisk.push(`Connector files for ${f.source}: ${f.files.filter((y) => y.upload).map((y) => `${y.name} (${y.bytes} bytes, ${y.sha256.slice(0, 12)})`).join(', ')}.`);

  // Workflows: switching off, secrets, parameters.
  const wfItems = items.filter((o) => o.self?.type === 'WORKFLOW' && i.touched.has(keyOf(o)));
  if (wfItems.length) {
    const usesParams = wfItems.some((o) => JSON.stringify(o.object ?? {}).includes('"paramID"'));
    const named = new Map(wfItems.flatMap((o) => ((o as GitItem).references ?? []).filter((r) => r.type === 'WORKFLOW_PARAMETER').map((r) => [r.id, r.name] as [string, string])));
    const sp = usesParams && named.size ? { byId: named, byName: new Map<string, string>() } : usesParams && i.source && featureOn(x, 'workflow_parameters') ? await parameters(i.source) : { byId: new Map<string, string>(), byName: new Map<string, string>() };
    const tp = usesParams && featureOn(x, 'workflow_parameters') ? await parameters(i.target) : { byId: new Map<string, string>(), byName: new Map<string, string>() };
    const pause = featureOff(observationsOf(i.target.tenantName), 'workflow-http-action');
    let forms: { sandbox: Map<string, string>; target: Map<string, string> } | null = null;
    for (const it of wfItems) {
      const key = keyOf(it);
      const cur = current.get(key.toLowerCase())?.object ?? null;
      const wp = planWorkflow(key, it.object, cur, new Set(tp.byName.keys()), sp.byId, givenRefs);
      cov.workflows.push(wp);
      const needsNew = wp.switchOff || wp.enterAfter.length || wp.kept.length;
      if (needsNew) useFeature('workflow_route', key);
      if (usesParams && JSON.stringify(it.object ?? {}).includes('"paramID"')) {
        if (useFeature('workflow_parameters', key)) for (const n of wp.missingParameters) blockers.push(`${key} uses the workflow parameter "${n}", which isn't in ${i.target.tenantName}. Create it there first.`);
      }
      if (wp.interactive && wp.create) useFeature('workflow_launchers', key);
      // A step that shows a form names it by id: the form must be in the target, or in this deployment.
      const fids = formRefs((it.object as any)?.definition);
      if (fids.length) {
        if (!forms) {
          forms = await formNames(i.source, i.target);
          const called = keptNames(i.run.load<NamesKept | null>(NAMES_FILE, null));
          for (const [id, n] of forms.sandbox) forms.sandbox.set(id, called.of('FORM_DEFINITION', n, id)?.to ?? n);
        }
        for (const fid of fids) {
          const name = formNameOf(it, fid) ?? forms.sandbox.get(fid);
          if (!name) blockers.push(originOf(i.bundle) ? `${key} shows a form (id ${fid}) no file here has. Add the form's file, or export the workflow to Git again so that the form is named under "references".` : `${key} shows a form (id ${fid}) that isn't in the sandbox any more. Fix the workflow in the sandbox first.`);
          else if (!forms.target.has(name) && !i.touched.has(`FORM_DEFINITION::${name}`)) {
            blockers.push(`${key} shows the form "${name}", which isn't in ${i.target.tenantName}. Add the form to this deployment.`);
          }
        }
      }
      if (wp.switchOff) cautions.push({ id: `wf-off:${key}`, key, text: `${key} is on in ${i.target.tenantName}: the app switches it off for a few seconds to update it, ${wp.staysOff ? 'and it stays off' : 'then switches it on again'}. If something should start it in those seconds, it does not run.${wp.hasHttpAction && pause ? ' SailPoint has paused HTTP actions on this tenant, so it is held back before anything is switched off.' : ''}` });
      if (wp.newSecretWhileOn) {
        highRisk.push(`${key} gets a step with a new secret while it is on in ${i.target.tenantName}: it will stay off until the secret is entered in SailPoint.`);
        cov.mayLeaveOut.push(key);
      } else if (wp.enterAfter.length && wp.staysOff) cautions.push({ id: `wf-stays-off:${key}`, key, text: `${key} needs ${wp.enterAfter.length === 1 ? 'a secret' : 'secrets'} (${wp.enterAfter.join(', ')}) the target doesn't have. The workflow stays off until someone enters ${wp.enterAfter.length === 1 ? 'it' : 'them'} in SailPoint.` });
      if (wp.needsCredentials) cautions.push({ id: `wf-credentials:${key}`, key, text: `${key} is started by another system. SailPoint needs new credentials for it in ${i.target.tenantName}, so the app creates it switched off. After the deployment, open the workflow, create the credentials of its external trigger and switch it on. Then give the new address and credentials to the other system.` });
      for (const k of wp.kept) cov.secrets.push({ key, field: k, state: 'kept' });
      for (const k of wp.enterAfter) cov.secrets.push({ key, field: k, state: 'enter' });
    }
  }

  // A workflow that is on and calls one that is off: SailPoint starts the first, and its step can't start the second.
  if (wfItems.length) {
    const flows = [...current.values()].filter((o) => o.self?.type === 'WORKFLOW'), touched = new Map(wfItems.map((o) => [keyOf(o).toLowerCase(), o]));
    const here = new Map(flows.map((o) => [idKey(o.self?.id ?? o.object?.id), keyOf(o)]));
    const from = new Map([...wfItems, ...items.filter((o) => o.self?.type === 'WORKFLOW')].flatMap((o) => [[idKey(o.self?.id), keyOf(o)] as [string, string], ...((o as GitItem).references ?? []).filter((r) => r.type === 'WORKFLOW').map((r) => [idKey(r.id), `WORKFLOW::${r.name}`] as [string, string])]).filter(([id]) => id));
    const after = (key: string): { on: boolean; why: string } => {
      const wp = cov.workflows.find((w) => w.key.toLowerCase() === key.toLowerCase());
      if (wp) return { on: wp.enabledInSandbox && !wp.staysOff && !(wp.create && wp.enterAfter.length), why: wp.needsCredentials ? ' until its trigger has credentials there' : wp.enterAfter.length ? ' until its secret is entered there' : '' };
      return { on: !!flows.find((o) => keyOf(o).toLowerCase() === key.toLowerCase())?.object?.enabled, why: '' };
    };
    const all = [...wfItems, ...flows.filter((o) => !touched.has(keyOf(o).toLowerCase()))], callers = new Map<string, string[]>();
    for (const o of all) {
      const key = keyOf(o), mine = touched.has(key.toLowerCase());
      if (!after(key).on) continue;
      const calls = workflowsCalled(key, o.object?.definition, mine ? new Map([...here, ...from]) : here);
      for (const c of calls) callers.set(c.toLowerCase(), [...(callers.get(c.toLowerCase()) ?? []), key]);
      // Two that this deployment leaves alone are as they were.
      const off = calls.filter((c) => (mine || touched.has(c.toLowerCase())) && !after(c).on);
      for (const c of off) cautions.push({ id: `wf-calls:${key}:${c}`, key, text: `${key} calls ${c}, but ${c.slice(10)} is off in ${i.target.tenantName} after the deployment${after(c).why}. The call will fail. Switch on ${c.slice(10)} in SailPoint, or keep ${key.slice(10)} off until then.` });
    }
    for (const o of wfItems) {
      const lost = workflowsUnknown(o.object?.definition, new Map([...here, ...from]));
      if (lost.length) cautions.push({ id: `wf-unknown:${keyOf(o)}`, key: keyOf(o), text: `${keyOf(o)} calls another workflow by its id (${lost.slice(0, 3).join(', ')}), and the app can't find that workflow. The id is copied as it is and will not work in ${i.target.tenantName}. Add the called workflow to this deployment, or enter the right address under Settings, Values per tenant.` });
    }
    for (const wp of cov.workflows.filter((w) => w.switchOff)) {
      const by = callers.get(wp.key.toLowerCase()), said = cautions.find((c) => c.id === `wf-off:${wp.key}`);
      if (by?.length && said) said.text += ` ${by.slice(0, 5).join(', ')}${by.length > 5 ? ` and ${by.length - 5} more` : ''} ${by.length === 1 ? 'calls' : 'call'} it.`;
    }
  }

  // SailPoint takes a notification template of another language and saves it over the English one.
  for (const it of items.filter((o) => o.self?.type === 'NOTIFICATION_TEMPLATE' && i.touched.has(keyOf(o)))) {
    const o = it.object as any, key = keyOf(it);
    if (String(o?.locale ?? 'en').toLowerCase() !== 'en' && !current.has(key.toLowerCase())) blockers.push(`${key}: SailPoint keeps notification templates in English only. It would save this one, in the language "${o.locale}", over the English one of ${i.target.tenantName}. Take it out of this deployment.`);
  }

  // Service desk integrations and event trigger subscriptions: secrets kept or entered.
  let deskTypes: string[] | undefined;
  for (const it of items.filter((o) => ['SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION'].includes(String(o.self?.type)) && i.touched.has(keyOf(o)))) {
    const key = keyOf(it);
    const cur = current.get(key.toLowerCase())?.object;
    if (!cur && it.self?.type === 'SERVICE_DESK_INTEGRATION') {
      // SailPoint creates only the kinds it lists; one written differently is refused halfway through the deploy.
      deskTypes ??= await getNamed<any[]>(i.target, 'Kinds of service desk integration', 'service_desk_types').then((l) => (Array.isArray(l) ? l.flatMap((t) => [t?.type, t?.name]).filter(Boolean).map(String) : []), () => []);
      const kind = String((it.object as any)?.type ?? '');
      if (deskTypes.length && !deskTypes.some((t) => t.toLowerCase() === kind.toLowerCase())) blockers.push(`${key}: ${i.target.tenantName} has no kind of service desk integration named "${kind}". It has ${[...new Set(deskTypes)].join(', ')}.`);
    }
    if (!cur && /SDIM$/i.test(String((it.object as any)?.type ?? '')) && !(it.object as any)?.clusterRef) blockers.push(`${key}: SailPoint creates this kind of service desk integration only with a virtual appliance cluster, and it names none. Add its clusterRef and plan again.`);
    if (cur) for (const p of secretPaths(cur, names)) cov.secrets.push({ key, field: pathText(p), state: 'kept' });
    else {
      const env = [...x.secret_env.filter((e) => sameKey(e.key, key) && i.names.some((n) => n.toLowerCase() === e.tenant.toLowerCase())),
        ...Object.entries(secretEnvOf(it)).map(([field, name]) => ({ field, env: name }))];
      for (const p of secretPaths(it.object ?? {}, names)) {
        const f = pathText(p);
        const auto = secretVarName(String(it.self?.name), f);
        const e = env.find((y) => y.field === f) ?? (here[auto] ? { field: f, env: auto } : undefined);
        cov.secrets.push({ key, field: f, state: e ? 'supplied' : 'enter', how: e ? 'environment' : undefined, env: e?.env });
      }
    }
    if (it.self?.type === 'TRIGGER_SUBSCRIPTION') cautions.push({ id: `trigger:${key}`, key, text: `${key}: event trigger subscriptions are "not checked" for secrets, so it is written with partial updates only and read back after the write.` });
  }

  for (const x of cov.secrets) if (['enter', 'supplied', 'replaced'].includes(x.state) && !x.key.startsWith('WORKFLOW::')) x.names = namesFor(x.env ?? secretVarName(x.key.split('::').slice(1).join('::'), x.field), i.names);

  // A field that belongs to the tenant is never copied: said, so nobody waits for a change that doesn't come.
  for (const it of items.filter((o) => !PSEUDO_TYPES.has(String(o.self?.type)))) {
    const key = keyOf(it), cur = current.get(key.toLowerCase())?.object as Record<string, unknown> | undefined;
    if (!cur) continue;
    const differ = neverCopy(key, x.never_copy, i.dataDir).filter((f) => !/[.[]|logo|url/i.test(f)).filter((f) => {
      const v = (it.object as any)?.[f];
      return v !== undefined && v !== null && v !== '' && JSON.stringify(canon(v)) !== JSON.stringify(canon(cur[f] ?? null));
    });
    if (differ.length) notes.push(`${key}: ${fieldList(differ)} ${differ.length === 1 ? 'is' : 'are'} different here, but ${differ.length === 1 ? 'this field belongs' : 'these fields belong'} to each tenant and ${differ.length === 1 ? 'is' : 'are'} never copied. ${i.target.tenantName} keeps its own. Change ${differ.length === 1 ? 'it' : 'them'} in SailPoint if needed.`);
  }

  // Tenant settings: field by field, never-copy fields, network and sign-in checks.
  for (const it of items.filter((o) => ['ORG_CONFIG', 'ACCESS_REQUEST_CONFIG', 'BRANDING_CONFIG'].includes(String(o.self?.type)) && i.touched.has(keyOf(o)))) {
    const key = keyOf(it);
    const cur: any = current.get(key.toLowerCase())?.object ?? {};
    const never = neverCopy(key, x.never_copy, i.dataDir);
    const written: any = withTargetsOwn(it.object ?? {}, cur, never);
    // A new branding has nothing of the target's own to keep: its texts are sent as they are.
    const fresh = it.self?.type === 'BRANDING_CONFIG' && !current.has(key.toLowerCase());
    for (const [f, v] of Object.entries(it.object ?? {})) {
      if (fresh) {
        if (typeof v === 'string' && v !== '' && !/logo|url/i.test(f) && !['id', 'name'].includes(f)) cov.settings.push({ key, field: f, before: undefined, after: v, neverCopied: false });
        continue;
      }
      if (['id', 'name', 'created', 'modified', 'modifiedBy'].includes(f)) continue;
      if (JSON.stringify(v) === JSON.stringify(cur[f])) continue;
      cov.settings.push({ key, field: f, before: cur[f], after: written[f], neverCopied: JSON.stringify(canon(written[f])) === JSON.stringify(canon(cur[f])) });
    }
    if (key === 'ORG_CONFIG::Network') {
      const ranges: string[] = Array.isArray((it.object as any)?.range) ? (it.object as any).range : [];
      const address = x.network_address;
      const restricted = ranges.length > 0 && (it.object as any)?.whitelisted !== false;
      const allowed = !restricted || (!!address && ipAllowed(address, ranges));
      cov.network = { address, ranges, allowed };
      highRisk.push(`${key}: the network allow list changes. The deployer confirms the address ${address || '(not set)'} is still this computer's before deploying.`);
      const had: string[] = Array.isArray(cur.range) ? cur.range : [];
      if (!ranges.length && had.length) blockers.push(`${key}: ${i.target.tenantName} only lets ${had.length} address range${had.length === 1 ? '' : 's'} in, and this deployment has no list. Deploying it would open the tenant to every address. Refused: leave it out, or change the list in SailPoint.`);
      if (restricted && !address) blockers.push(`${key}: set this computer's or server's public address under Settings before deploying network settings.`);
      else if (!allowed) blockers.push(`${key}: the new allow list (${ranges.join(', ')}) doesn't include ${address}, this computer's address. Deploying it would lock this app out. Refused.`);
    }
    if (key === 'ORG_CONFIG::Sign-in provider') {
      cov.signIn = true;
      highRisk.push(`${key}: single sign-on settings change. The deployer types the target's name to confirm.`);
    }
  }

  // Planned deletes.
  const deletes = items.filter((o) => o.self?.type === 'DELETE').map((o) => String(o.self?.name));
  if (deletes.length) {
    const launchers = await listNamed<any>(i.target, 'List launchers', 'launchers').catch(() => [] as any[]);
    const goingToo = new Set(deletes.map((d) => d.toLowerCase()));
    // Deletes come last, so what counts is the target as this deployment leaves it: a role that no longer has the access
    // profile doesn't hold its delete back, and a new access profile on a source that goes does.
    const written = items.filter((o) => !PSEUDO_TYPES.has(String(o.self?.type))), byKey = new Map(written.map((o) => [keyOf(o).toLowerCase(), o]));
    // Applications and service desks are in no export, and use sources and access profiles all the same.
    const inNoExport = await usedOutside(i.target, deletes, i.targetExport.objects);
    const afterwards = [...inNoExport, ...i.targetExport.objects.filter((o) => !byKey.has(keyOf(o).toLowerCase())), ...written];
    // Counted a few at a time: one after the other takes minutes when hundreds of roles go.
    const losses = new Map<string, Awaited<ReturnType<typeof whatIsLost>>>(), count = deletes.filter((d) => RETIRABLE.has(d.split('::')[0]) && current.has(d.toLowerCase()));
    if (featureOn(x, 'retire')) await Promise.all([0, 1, 2, 3, 4].map(async (n) => { for (let k = n; k < count.length; k += 5) losses.set(count[k], await whatIsLost(i.target, count[k], current.get(count[k].toLowerCase())!)); }));
    const nobodyHas: string[] = [];
    // Workflows and forms name what they use by an id, which only the target's own copies hold.
    const everything = [...inNoExport, ...i.targetExport.objects, ...written];
    let looked = Date.now();
    for (const d of deletes) {
      // Others use the app meanwhile.
      if (Date.now() - looked > 50) { await new Promise((r) => { setImmediate(r); }); looked = Date.now(); }
      const type = d.split('::')[0], feature = deleteFeature(type);
      if (!feature) { blockers.push(`DELETE::${d}: ${notDeletedReason(type)}`); continue; }
      if (!useFeature(feature, `DELETE::${d}`)) continue;
      const cur = current.get(d.toLowerCase());
      if (!cur) { blockers.push(`DELETE::${d}: it isn't in ${i.target.tenantName}.`); continue; }
      if (byKey.has(d.toLowerCase())) { blockers.push(`DELETE::${d}: this deployment writes it and deletes it. Take one of the two out.`); continue; }
      const u = inUse(d, cur, RETIRABLE.has(type) ? afterwards : everything, launchers, goingToo);
      u.usedBy = [...new Set(u.usedBy)];
      const lost = losses.get(d) ?? null;
      if (lost?.blocker) blockers.push(`DELETE::${lost.blocker}`);
      cov.deletes.push({ key: d, usedBy: u.usedBy, limits: u.limits, effect: lost?.effect || u.effect });
      if (lost?.nobody) nobodyHas.push(d);
      else if (lost?.effect) cautions.push({ id: `retire:${d}`, key: d, text: `${d} is deleted from ${i.target.tenantName}. ${lost.effect}` });
      if (u.namedBy?.length) cautions.push({ id: `named:${d}`, key: d, text: `${d} is named by ${u.namedBy.slice(0, 10).join(', ')}${u.namedBy.length > 10 ? ` and ${u.namedBy.length - 10} more` : ''}, which ${u.namedBy.length === 1 ? 'points' : 'point'} to nothing after the delete.` });
      if (u.usedBy.length) blockers.push(`DELETE::${d}: still used in ${i.target.tenantName} by ${u.usedBy.slice(0, 10).join(', ')}${u.usedBy.length > 10 ? ` and ${u.usedBy.length - 10} more` : ''}. Delete ${u.usedBy.length === 1 ? 'that' : 'those'} in the same deployment, or change ${u.usedBy.length === 1 ? 'it' : 'them'} first.`);
    }
    if (nobodyHas.length) cautions.push({ id: 'retire:nobody', key: nobodyHas[0], text: `${nobodyHas.slice(0, 10).join(', ')}${nobodyHas.length > 10 ? ` and ${nobodyHas.length - 10} more` : ''} ${nobodyHas.length === 1 ? 'is' : 'are'} deleted from ${i.target.tenantName}. No one has ${nobodyHas.length === 1 ? 'it' : 'any of them'}. A rollback creates ${nobodyHas.length === 1 ? 'it' : 'them'} again.` });
    if (cov.deletes.length) highRisk.push(`${cov.deletes.length.toLocaleString('en-US')} object${cov.deletes.length === 1 ? ' is' : 's are'} deleted from ${i.target.tenantName}. A copy of each is saved first, so a rollback can bring ${cov.deletes.length === 1 ? 'it' : 'them'} back${cov.deletes.some((d) => NOT_BROUGHT_BACK[d.key.split('::')[0]]) ? ', but not everything that belonged to ' + (cov.deletes.length === 1 ? 'it' : 'them') + '. What is lost is listed beside each' : ''}`);
  }

  // Objects only in the target, of this deployment's types.
  if (i.sourceNames) {
    const types = new Set(items.map((o) => String(o.self?.type)));
    for (const o of i.targetExport.objects) {
      const t = String(o.self?.type);
      if (!types.has(t) || PSEUDO_TYPES.has(t)) continue;
      if ((i.sourceNames[t] ?? []).includes(String(o.self?.name)) || items.some((y) => y.was && keyOf(y) === keyOf(o))) continue;
      cov.targetOnly.push({ key: keyOf(o), deletable: !!deleteFeature(t), reason: deleteFeature(t)
        ? (featureOn(x, deleteFeature(t)!) ? 'Stays. To delete one, choose it under "Only in" when planning a deployment.' : 'Stays. It can be deleted as a planned change once an admin switches on "' + (DELETABLE.has(t) ? 'Delete in the target' : 'Retire sources, roles and profiles') + '".')
        : notDeletedReason(t) });
    }
  }

  // SailPoint's own allowances, before anyone approves: how long this deployment has to wait for them.
  const calls: Record<string, number> = {};
  const count = (call: string, n: number) => { if (n) calls[call] = (calls[call] ?? 0) + n; };
  const written = [...i.touched].filter((k) => cov.routes[k] === 'object');
  count('POST /connector-rules/v1', written.filter((k) => k.startsWith('CONNECTOR_RULE::') && !current.has(k.toLowerCase())).length);
  count('PUT /connector-rules/v1/{id}', written.filter((k) => k.startsWith('CONNECTOR_RULE::') && current.has(k.toLowerCase())).length);
  count('POST /sources/v1/{id}/upload-connector-file', cov.files.reduce((n, f) => n + f.files.filter((a) => a.upload).length, 0));
  count('POST /platform-connectors/v1/{id}/versions', items.filter((o) => o.self?.type === 'CUSTOM_CONNECTOR').length);
  for (const [call, n] of Object.entries(calls)) {
    const l = limitOf(i.target.tenantName, `call:${call}`);
    if (!l || n <= l.per) continue;
    cautions.push({ id: `allowance:${call}`, key: '', text: `SailPoint allows only ${l.per} of these calls in ${l.minutes} minutes on ${i.target.tenantName} (${call}), and this deployment needs ${n}. The app waits when it must and continues automatically. Expect about ${Math.floor((n - 1) / l.per) * l.minutes} minutes of waiting.` });
  }

  // A file or picture that isn't sent isn't a change: it stays out of the plan's list and of the order.
  const left = cov.sources.flatMap((s) => s.files.filter((f) => !f.upload).map((f) => ({ key: `CONNECTOR_FILE::${s.name} / ${f.name}`, note: f.note })));
  const same = new Set<string>(items.map(keyOf).filter((k) => left.some((f) => f.key === k)));
  for (const f of left.filter((x2) => !/same checksum/.test(x2.note)).slice(0, 8)) notes.push(`${f.key}: ${f.note}`);
  const known = left.filter((f) => /same checksum/.test(f.note)).map((f) => f.key);
  for (const it of items.filter((o) => o.self?.type === 'BRANDING_LOGO')) {
    const b = String((it.object as any).source);
    if (uploadedFiles(i.dataDir, i.target.tenantName, `branding ${b}`)[LOGO] === String(it.object?.sha256) && await brandHasLogo(i.target, b)) { same.add(keyOf(it)); known.push(keyOf(it)); }
  }
  for (const it of items.filter((o) => o.self?.type === 'CUSTOM_CONNECTOR')) {
    if (samePackage.has(keyOf(it))) { same.add(keyOf(it)); known.push(keyOf(it)); }
  }
  if (known.length) notes.push(`Not sent again, because ${i.target.tenantName} already has ${known.length === 1 ? 'it' : 'them'}: ${known.map((k) => k.slice(k.indexOf('::') + 2)).slice(0, 8).join(', ')}${known.length > 8 ? ` and ${known.length - 8} more` : ''}.`);

  // The order this plan runs. Configuration Hub (or the SP-Config import on its own) takes the whole bundle in one go,
  // and what has to go through its own API follows.
  let step = 0;
  const via = i.policy.deploy_via ?? 'auto';
  if (via !== 'auto') {
    const touched = items.filter((o) => !same.has(keyOf(o)) && (i.touched.has(keyOf(o)) || PSEUDO_TYPES.has(String(o.self?.type))));
    const own = touched.filter((o) => PSEUDO_TYPES.has(String(o.self?.type)) || cov.routes[keyOf(o)] === 'object').map(keyOf);
    const bulk = touched.map(keyOf).filter((k) => !own.includes(k));
    if (bulk.length) cov.order.push({ step: ++step, label: via === 'confighub'
      ? 'Configuration Hub: one upload and one deploy for all of these'
      : "SailPoint's import: one import job for all of these", keys: bulk });
    for (const k of bulk) cov.shownRoutes[k] = via === 'confighub' ? 'confighub' : 'import';
    if (own.length) cov.order.push({ step: ++step, label: 'Then through their own API (they can hold a secret, or are files or deletes)', keys: own });
  }
  for (const ph of via === 'auto' ? DEPLOY_ORDER : []) {
    const isImport = ['import1', 'attributes', 'import2'].includes(ph.phase);
    const keys = items.filter((o) => {
      const k = keyOf(o);
      const t = String(o.self?.type);
      if (same.has(k) || !(i.touched.has(k) || PSEUDO_TYPES.has(t))) return false;
      const route = cov.routes[k] ?? (OBJECT_ROUTE_TYPES.has(t) || !SPCONFIG_IMPORTABLE.has(t) ? 'object' : 'import');
      if (isImport) return route === 'import' && importPhaseOf(k) === ph.phase;
      return route !== 'import' && ph.types.includes(t);
    }).map(keyOf);
    for (const k of keys) cov.shownRoutes[k] = isImport ? 'import' : (cov.routes[k] === 'confighub' ? 'confighub' : 'object');
    if (keys.length) cov.order.push({ step: ++step, label: stepLabel[ph.phase], keys });
  }
  i.run.save('coverage.json', cov);
  return { coverage: cov, blockers, cautions, notes, highRisk, replaced: filled.applied, missing: filled.missing, same };
}

// ------------------------------------------------------------------------------------- deploying

/** What the deployer gives on the deploy screen. Held in memory only: never written anywhere. */
export interface DeployInputs {
  /** Secret values, by object key then field path. */
  typed?: Record<string, Record<string, string>>;
  /** The deployer confirmed the plan's network address is still this computer's. */
  confirmAddress?: boolean;
  /** The target's name, typed to confirm a sign-in provider change. */
  signInAck?: string;
  /** Workflows left out at deploy time (only those the plan allows). */
  leaveOut?: string[];
}
const inputs = new Map<string, DeployInputs>();
export function setDeployInputs(runId: string, i: DeployInputs): void { inputs.set(runId, i); }
export function deployInputsOf(runId: string): DeployInputs { return inputs.get(runId) ?? {}; }
export function clearDeployInputs(runId: string): void { inputs.delete(runId); }

/** Secrets the plan reads from a variable that isn't set where the app runs: they can be typed, or come from a file, on the deploy screen. */
export function secretsNotSet(cov: Coverage | null | undefined, target: string, stage = ''): string[] {
  const env = envFor([stage, target]);
  return (cov?.secrets ?? []).filter((s) => (s.state === 'supplied' || s.state === 'replaced') && s.env && !env[s.env]).map((s) => `${s.key}|${s.field}`);
}

/** Checks before a deploy writes anything: confirmations the plan needs. */
export function deployChecks(cov: Coverage | null, target: string, i: DeployInputs, stage = '', needed = false): string[] {
  const out: string[] = [];
  if (!cov) return out;
  if (cov.network && !i.confirmAddress) out.push(`Confirm that ${cov.network.address || 'the address in Settings'} is still this computer's address before deploying network settings.`);
  if (cov.signIn && i.signInAck !== target) out.push(`Type the target's name (${target}) to confirm the sign-in provider change.`);
  // Said before anything is written, so a source isn't made without the password the plan promised.
  const env = envFor([stage, target]);
  const unset = cov.secrets.filter((s) => (s.state === 'supplied' || s.state === 'replaced') && s.env && !env[s.env] && !i.typed?.[s.key]?.[s.field]);
  if (unset.length) out.push(`Set ${[...new Set(unset.map((s) => s.env))].join(', ')} where the deploy runs: ${unset.map((s) => `${s.key} ${s.field}`).join(', ')} ${unset.length === 1 ? 'is' : 'are'} read from ${unset.length === 1 ? 'it' : 'them'}. In the app, ${unset.length === 1 ? 'it' : 'they'} can also be typed on the deploy screen.`);
  // Where the stage asks for them, a new object isn't made without its password: its connection couldn't work.
  const empty = needed ? cov.secrets.filter((s) => s.state === 'enter' && s.names?.length && !i.typed?.[s.key]?.[s.field] && !s.names.some((n) => env[n])) : [];
  if (empty.length) out.push(`${empty.map((s) => `${s.key} ${s.field}`).join(', ')} ${empty.length === 1 ? 'has' : 'have'} no value yet, and ${stage || target} needs ${empty.length === 1 ? 'it' : 'them'}. Type ${empty.length === 1 ? 'it' : 'them'} on the deploy screen, choose a file with ${empty.length === 1 ? 'it' : 'them'} there, or set ${empty.slice(0, 3).map((s) => s.names![0]).join(', ')}${empty.length > 3 ? ' and the others' : ''} where the deploy runs. To deploy without, plan again and ask for an exception.`);
  const bad = (i.leaveOut ?? []).filter((k) => !cov.mayLeaveOut.includes(k));
  if (bad.length) out.push(`Only workflows that get a new secret while on can be left out at deploy time (${bad.join(', ')} can't).`);
  return out;
}

export interface HandlerContext {
  run: Run;
  target: IscClient;
  source: IscClient | null;
  policy: Policy;
  dataDir: string;
  bundle: ExportDoc;
  /** The target's objects as saved before the deploy (to delete and to roll back). */
  before: ExportDoc;
  inputs: DeployInputs;
  audit: (event: string, data: Record<string, unknown>) => void;
  /** Rollback writes the saved copy back with the same rules. */
  rollback?: boolean;
}

/** The handlers the deploy (and rollback) use for the types it writes itself. */
/**
 * The sandbox's full source with the planned copy laid over it. The full copy has what exports leave out (the
 * cluster, for one) and is what SailPoint's API returns; the planned copy has the chosen owners and substitutions.
 * Only fields the full copy has are laid over, and only with values the planned copy actually has: an empty
 * value there, or a list of another length, is how the export differs from the API, not a change.
 */
export function withPlanned(full: any, planned: any, o: { listsWin?: boolean; fillEmpty?: boolean } = {}): any {
  // Put back: what the deployment emptied has its earlier value again.
  if (o.fillEmpty && full === null && planned !== undefined && planned !== '') return planned;
  if (planned === undefined || planned === null || full === undefined || full === null) return full;
  if (Array.isArray(planned) || Array.isArray(full)) {
    if (!Array.isArray(planned) || !Array.isArray(full)) return full;
    if (full.length === planned.length) return planned.map((v, n) => withPlanned(full[n], v, o));
    return o.listsWin ? planned : full;
  }
  if (typeof planned === 'object' && typeof full === 'object') {
    const out: any = { ...full };
    // Fields only the export has (provisioningPolicies, correlationConfigDetails and the like) aren't part of the
    // source's API and are never added.
    for (const [k, v] of Object.entries(planned)) if (k in full) out[k] = withPlanned(full[k], v, o);
    return out;
  }
  if (typeof planned === 'object' || typeof full === 'object') return full;
  return planned === '' ? full : planned;
}

/** Why a virtual appliance cluster can't serve a source, in words; null when nothing says so. */
export function clusterTrouble(c: any): string | null {
  const st = String(c?.status ?? '');
  if (st === 'NO_CLIENTS') return 'has no virtual appliance';
  if (st === 'FAILED') return 'has failed';
  if (st === 'CONFIGURING') return 'is still being set up';
  return null;
}

export interface CustomConnector { id: string; alias?: string; name?: string }

/** The target's custom SaaS connectors, or null when they can't be listed. */
export async function customConnectors(client: IscClient): Promise<CustomConnector[] | null> {
  try {
    const r = (await callNamed<CustomConnector[] | { items?: CustomConnector[] }>(client, 'List custom connectors', 'GET', 'custom_connectors')).data;
    return Array.isArray(r) ? r : (r?.items ?? []);
  } catch { return null; }
}

/** Whether this object of the deployment is the connector the source runs on: by the name it is uploaded with, or the one inside it. */
const isItsConnector = (o: SpItem, source: any): boolean => o.self?.type === 'CUSTOM_CONNECTOR' && [String(o.self?.name), (o.object as any)?.spec].some((n) => n && namesMatch(source, String(n)));
const specsFor = (items: SpItem[], source: any): string[] => items.filter((o) => isItsConnector(o, source)).map((o) => String((o.object as any)?.spec ?? '')).filter(Boolean);

/** A connector by its alias (as the CLI names it) or its id. */
export function findConnector(list: CustomConnector[], name: string): CustomConnector | undefined {
  const n = name.toLowerCase();
  return list.find((x) => String(x.alias ?? '').toLowerCase() === n) ?? list.find((x) => x.id === name);
}

/**
 * A source file in Git is changed in its `object`. Whatever the plan shows as a change there is written, also a field, a
 * setting or a list that the copy from SailPoint's API beside it has not, or has empty. Without the paths (a new source): every
 * field and setting that the copy has not.
 */
export function withEdits(full: any, object: any, changed: string[] | null, nulls = false): any {
  const out = structuredClone(full);
  const put = (path: string[]) => {
    let from: any = object, to: any = out;
    for (const k of path.slice(0, -1)) {
      from = from?.[k];
      if (!from || typeof from !== 'object') return;
      if (to[k] === null || to[k] === undefined) to[k] = {};
      if (typeof to[k] !== 'object' || Array.isArray(to[k])) return;
      to = to[k];
    }
    const k = path[path.length - 1], v = from?.[k];
    if (v !== undefined && (nulls || v !== null) && !isMasked(v)) to[k] = structuredClone(v);
  };
  // The name of a setting can hold a dot itself: "group.indexColumn".
  const parts = (text: string, at: any): string[] => {
    if (!text) return [];
    const k = Object.keys(at && typeof at === 'object' && !Array.isArray(at) ? at : {}).filter((x) => text === x || text.startsWith(`${x}.`)).sort((a, b) => b.length - a.length)[0];
    return k === undefined ? text.split('.') : [k, ...parts(text.slice(k.length + 1), at[k])];
  };
  if (changed) for (const c of changed) put(parts(c.split('[')[0], object));
  else {
    for (const k of Object.keys(object ?? {})) if (out[k] === null || out[k] === undefined) put([k]);
    for (const k of Object.keys(object?.connectorAttributes ?? {})) if (out.connectorAttributes?.[k] === null || out.connectorAttributes?.[k] === undefined) put(['connectorAttributes', k]);
  }
  return out;
}

/** The sandbox's full source with values per tenant filled in, then the planned copy laid over it. */
function fullPlanned(full: any, it: SpItem, x: Extras, names: string[], told?: { applied: AppliedSubstitution[]; missing: string[] }): any {
  if (!featureOn(x, 'tenant_values') || !x.tenant_values.length) return withPlanned(full, it.object);
  const r = applyTenantValues({ version: 1, objects: [{ ...it, object: full }] } as unknown as ExportDoc, x.tenant_values, names);
  told?.applied.push(...r.applied); told?.missing.push(...r.missing);
  return withPlanned(r.bundle.objects[0].object, it.object);
}

/** A source as the sandbox has it, found by its name there, with every name as the plan gave it for the target. */
export async function sandboxSource(client: IscClient, it: SpItem, run: Run, dataDir?: string | null): Promise<any | null> {
  const full = await readSource(client, it.was ? it.was.split('::').slice(1).join('::') : String(it.self?.name), dataDir);
  const names = keptNames(run.load<NamesKept | null>(NAMES_FILE, null));
  return full && names.any ? applyNames({ objects: [{ self: { type: 'SOURCE', name: String(full.name ?? '') }, object: full }] } as unknown as ExportDoc, names).bundle.objects[0].object : full;
}

export function deployHandlers(c: HandlerContext): Record<string, ObjectHandler> {
  const x = settingsNamed(c.policy.extras, c.run.load<NamesKept | null>(NAMES_FILE, null)?.renamed ?? []);
  const cov = c.run.load<Coverage | null>('coverage.json', null);
  const names = secretNames(c.dataDir);
  const sourceIds = new Map<string, string>();
  const testedFailed = new Set<string>();
  const sourceId = async (name: string) => {
    if (sourceIds.has(name)) return sourceIds.get(name)!;
    const s = await readSource(c.target, name, c.dataDir).catch(() => null);
    if (s) sourceIds.set(name, String(s.id));
    return s ? String(s.id) : null;
  };
  const onSecret = (key: string, field: string, how: 'typed' | 'environment') => c.audit('secret-supplied', { key, field, how });
  const envByKey: Record<string, Record<string, string>> = {};
  const planOf = c.run.load<{ stage?: string; modifies?: Record<string, { path: string }[]> } | null>('plan.json', null);
  const stage = String(planOf?.stage ?? '');
  const here = [stage, c.target.tenantName].filter(Boolean).map((n) => n.toLowerCase());
  for (const it of c.bundle.objects) if ((it as GitItem).secretVars) envByKey[keyOf(it)] = secretEnvOf(it);
  for (const e of x.secret_env) if (here.includes(e.tenant.toLowerCase())) (envByKey[e.key] ??= {})[e.field] = e.env;
  for (const s of cov?.secrets ?? []) if (s.state === 'supplied' && s.env) (envByKey[s.key] ??= {})[s.field] ??= s.env;
  const env = envFor([stage, c.target.tenantName]);
  const extra = extraHandlers({
    dataDir: c.dataDir, rollback: c.rollback === true, neverCopy: x.never_copy, typed: c.inputs.typed, envNames: envByKey, env, onSecret, sourceId,
    confirmedAddress: c.inputs.confirmAddress ? cov?.network?.address : undefined, signInAck: c.inputs.signInAck,
    testedSources: new Set([...testedFailed].map((n) => `!${n}`)),
  });
  const resolveRef = (r: Resolver) => async (ref: { type?: string; id?: string; name?: string }) => {
    const id = await r.resolve(String(ref.type), String(ref.name), undefined, ref.id);
    return id && id !== 'pending' ? { type: ref.type, id, name: ref.name } : null;
  };

  const handlers: Record<string, ObjectHandler> = { ...extra };
  handlers.IDENTITY_OBJECT_CONFIG = async (w) => {
    const fields = await writeAttributes(c.target, w.body, w.current, { rollback: c.rollback === true, say: w.say,
      created: (name) => c.run.save('attributes-created.json', [...new Set([...c.run.load<string[]>('attributes-created.json', []), name])]) });
    return { action: fields.length ? 'updated' : 'unchanged', id: String(w.current?.self?.id ?? w.item.self?.id ?? ''), fields };
  };
  // Kept with the deployment: one that paused half-way doesn't send them again.
  const uploadedNow = new Set<string>(c.rollback ? [] : c.run.load<string[] | null>(FILES_SENT, null) ?? []);
  const sent = (source: string, f: { name: string; sha256: string }) => {
    recordUploaded(c.dataDir, c.target.tenantName, source, [f]);
    uploadedNow.add(`${source}/${f.name}`);
    if (!c.rollback) c.run.save(FILES_SENT, [...uploadedNow]);
  };

  handlers.SOURCE = async (w) => {
    const key = keyOf(w.item);
    let plan = cov?.sources.find((s) => s.key === key);
    // A retired source that a rollback creates again was never planned as a source.
    if (!plan && c.rollback) plan = { key, name: String(w.item.self?.name), create: true, connectorType: '', route: 'object', routeReason: '', changes: [], keptLists: [], strippedLists: [], secrets: [], needed: [], problems: [], notes: [], sql: [], files: [] };
    if (!plan) throw new IscError(`${key}: no source plan; plan again.`);
    const fromSandbox = c.rollback ? null : (w.item as GitItem).api ?? (c.source ? await sandboxSource(c.source, w.item, c.run, c.dataDir) : null);
    // A rollback writes back the copy saved at plan time (export format) over the source as the API returns it
    // now, so fields only the export has are never sent; the saved lists win, so changed lists are restored.
    const nowInTarget = c.rollback ? await readSource(c.target, plan.name, c.dataDir).catch(() => null) : null;
    const laid = fromSandbox ? fullPlanned(fromSandbox, w.item, x, [stage, c.target.tenantName].filter(Boolean)) : null;
    const sandboxFull = laid ? ((w.item as GitItem).api ? withEdits(laid, w.item.object, w.current ? (planOf?.modifies?.[key] ?? []).map((y) => y.path) : null) : laid)
      // A connection setting that was a text and became a list, or was empty: put back as it was, whatever it is now.
      : nowInTarget ? withEdits(withPlanned(nowInTarget, w.item.object, { listsWin: true, fillEmpty: true }), w.item.object,
        (planOf?.modifies?.[key] ?? []).map((y) => y.path).filter((y) => y.startsWith('connectorAttributes.') && !names.has(y.split('.').pop()!.split('[')[0])), true) : w.item.object;
    let made = false;
    const out = await writeSource(c.target, sandboxFull, c.rollback ? { ...plan, needed: [], files: [] } : plan, {
      dataDir: c.dataDir, typed: c.inputs.typed?.[key], env, resolve: resolveRef(w.resolver), say: w.say, planned: w.item.object, restoring: c.rollback === true,
      ...(!c.rollback && w.current && planOf?.modifies ? { changedFields: (planOf.modifies[key] ?? []).map((y) => y.path) } : {}),
      deployed: c.rollback ? c.run.load<ExportDoc>('bundle.json', { objects: [] }).objects.find((o) => keyOf(o).toLowerCase() === key.toLowerCase())?.object : undefined, sent: (n) => uploadedNow.has(`${plan.name}/${n}`), onSent: (f) => sent(plan.name, f),
      connectorJustMade: (s) => c.bundle.objects.some((y) => isItsConnector(y, s)),
      connectorIn: async (l, s) => ownConnectorIn(l, s, await uploadedAs(c.target, s, (await customConnectors(c.target)) ?? []), specsFor(c.bundle.objects, s)),
      fileBytes: (n) => attachmentBytes(c.run, c.dataDir, { name: n, sha256: plan.files.find((f) => f.name === n)!.sha256 }),
      onSecret: (field, how) => onSecret(key, field, how),
      onAttributesKept: (schema, names) => {
        rememberKept(c.dataDir, c.target.tenantName, plan!.name, schema, names);
        c.audit('schema-attributes-kept', { key, fields: names.map((n) => `schemas[${schema}].attributes[${n}]`), reason: 'SailPoint refused to take them out' });
      },
      onMade: () => { made = true; },
    }).catch((e) => {
      // The source itself is there: the deployment stopped part-way, and its rollback takes the source out again.
      if (made && e instanceof Error) (e as { partly?: boolean }).partly = true;
      throw e;
    });
    sourceIds.set(plan.name, out.id);
    if (out.test && out.test.status !== 'SUCCESS') testedFailed.add(plan.name);
    if (out.action === 'create' && !out.test) testedFailed.add(plan.name);
    if (out.enterAfter.length) c.audit('secrets-to-enter', { key, fields: out.enterAfter });
    if (out.test) c.audit('source-tested', { key, status: out.test.status });
    return { action: out.action === 'create' ? 'created' : out.action === 'update' ? 'updated' : 'unchanged', id: out.id, fields: out.changed };
  };

  if (featureOn(x, 'workflow_route') || c.rollback) {
    handlers.WORKFLOW = async (w) => {
      const key = keyOf(w.item);
      const planned = cov?.workflows.find((p) => p.key === key) ?? planWorkflow(key, w.item.object, w.current?.object ?? null, new Set(), new Map());
      // Put back as it was: on or off as the tenant had it, whatever the deployment made of it.
      const plan = c.rollback ? { ...planned, enabledInSandbox: !!(w.item.object as any)?.enabled, staysOff: false } : planned;
      const pause = featureOff(observationsOf(c.target.tenantName), 'workflow-http-action');
      if (plan.hasHttpAction && pause) throw new IscError(`${key} has an HTTP action and SailPoint has paused them on ${c.target.tenantName}; held back before anything was switched off.`);
      const params = featureOn(x, 'workflow_parameters') && JSON.stringify(w.body).includes('"paramID"')
        ? { s: (w.item as GitItem).references ? { byId: new Map((w.item as GitItem).references!.filter((r) => r.type === 'WORKFLOW_PARAMETER').map((r) => [r.id, r.name])) } : c.source ? await parameters(c.source) : null, t: await parameters(c.target) } : null;
      // Forms shown by its steps: sandbox ids replaced by the target's ids for the same names (created earlier in this deploy).
      // Ids of forms created earlier in this deploy are already translated; the others still hold the sandbox id.
      const bodyText = JSON.stringify((w.body as any)?.definition ?? {});
      const fids = formRefs((w.item.object as any)?.definition).filter((fid) => bodyText.includes(fid));
      let formMap: Map<string, string> | undefined;
      if (fids.length) {
        const f = await formNames(c.rollback ? null : c.source, c.target);
        // A rollback writes what the target had, so the ids are the target's own. A form that was deleted and brought
        // back has a new id and is found by its name.
        const before = c.rollback ? new Map((c.run.load<ExportDoc>('target-before.json', { objects: [] }).objects ?? []).filter((o) => o.self?.type === 'FORM_DEFINITION').map((o) => [String(o.self?.id ?? o.object?.id), String(o.self?.name ?? o.object?.name)])) : null;
        const here = new Set(f.target.values());
        formMap = new Map();
        for (const fid of fids) {
          const name = before ? before.get(fid) : formNameOf(w.item, fid) ?? f.sandbox.get(fid);
          const to = before && here.has(fid) ? fid : name ? f.target.get(name) : undefined;
          if (!to) throw new IscError(`${key} shows ${name ? `the form "${name}"` : `a form (id ${fid})`}, which isn't in ${c.target.tenantName}; nothing of it was written.`);
          formMap.set(fid, to);
        }
      }
      const out = await writeWorkflow(c.target, w.body, w.current ? String(w.current.self?.id) : null, plan, {
        sandboxParams: params?.s?.byId, targetParams: params?.t?.byName, launchers: featureOn(x, 'workflow_launchers'), say: w.say, forms: formMap,
        onLauncher: (id, name) => {
          const made = c.run.load<{ id: string; name: string; of?: string }[]>('launchers-created.json', []);
          c.run.save('launchers-created.json', [...made, { id, name, of: key }]);
          c.audit('launcher-created', { key, id });
        },
      });
      if (out.staysOff) c.audit('workflow-left-off', { key, reason: out.offFor === 'credentials' ? 'its external trigger needs credentials, generated in SailPoint, first' : 'a secret must be entered in SailPoint first' });
      return { action: out.action === 'create' ? 'created' : 'updated', id: out.id };
    };
  }

  // Files of a source the deploy wrote were uploaded with it; files of an unchanged source are uploaded here.
  handlers.CONNECTOR_FILE = async (w) => {
    const a = w.item.object as unknown as Attachment;
    const plan = cov?.sources.find((s) => s.name === a.source);
    const f = plan?.files.find((y) => y.name === a.name);
    // Uploaded with its source a moment ago: reported here as uploaded, not sent twice.
    if (!c.rollback && plan && f && uploadedNow.has(`${plan.name}/${f.name}`)) return { action: 'created', id: String(w.item.self?.id) };
    if (c.rollback || !plan || !f || !f.upload) return { action: 'unchanged', id: String(w.item.self?.id) };
    const id = await sourceId(plan.name);
    if (!id) throw new IscError(`${keyOf(w.item)}: source ${plan.name} isn't in ${c.target.tenantName}.`);
    await uploadConnectorFile(c.target, id, plan, f, attachmentBytes(c.run, c.dataDir, { name: f.name, sha256: f.sha256 }), w.say);
    sent(plan.name, f);
    return { action: 'created', id: String(w.item.self?.id) };
  };

  handlers.CONNECTOR_RULE = async (w) => {
    const b = w.body as any;
    const rule = { name: b.name, description: b.description ?? null, type: b.type, signature: b.signature ?? null, attributes: b.attributes ?? {}, sourceCode: { version: b.sourceCode?.version ?? '1.0', script: b.sourceCode?.script ?? '' } };
    if (!rule.type || !rule.sourceCode.script) throw new IscError(`${keyOf(w.item)}: a connector rule needs a type and its code.`);
    const id = w.current ? String(w.current.self?.id ?? (w.current.object as any)?.id) : null;
    const out = await writeRule(c.target, rule.name, id, rule);
    if (/^PENDING/.test(out.status)) w.say?.(`SailPoint holds connector rule ${rule.name} until an admin of ${c.target.tenantName} approves it (Approvals, Connector Rules)`);
    return id ? { action: 'updated', id, fields: ['sourceCode'] } : { action: 'created', id: out.id };
  };

  handlers.BRANDING_LOGO = async (w) => {
    const a = w.item.object as unknown as Attachment;
    const b = String(a.source);
    if (c.rollback) return { action: 'unchanged', id: String(w.item.self?.id) };
    // Sent before is not enough: a branding deleted since (by a rollback, say) and made again has no logo.
    if (uploadedFiles(c.dataDir, c.target.tenantName, `branding ${b}`)[LOGO] === a.sha256
      && await brandHasLogo(c.target, b)) return { action: 'unchanged', id: String(w.item.self?.id) };
    const bytes = attachmentBytes(c.run, c.dataDir, a);
    if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new IscError(`${a.name} isn't a PNG picture.`);
    const now = (await getNamed<any>(c.target, `Read branding ${b}`, 'branding', { name: b }));
    const keep = Object.fromEntries(Object.entries(now ?? {}).filter(([k, v]) => typeof v === 'string' && v !== '' && !/logo|url/i.test(k) && !['id', 'name'].includes(k)) as [string, string][]);
    w.say?.(`Uploading the logo of ${b}`);
    const body = multipart('fileStandard', a.name, bytes, { ...keep, name: b }, 'image/png');
    await callNamed(c.target, `Upload the logo of ${b}`, 'PUT', 'branding', { name: b }, { data: body.data, headers: body.headers });
    recordUploaded(c.dataDir, c.target.tenantName, `branding ${b}`, [{ name: LOGO, sha256: a.sha256 }]);
    c.audit('logo-uploaded', { branding: b, file: a.name, sha256: a.sha256 });
    return { action: 'updated', id: String(w.item.self?.id), fields: ['logo'] };
  };

  handlers.CUSTOM_CONNECTOR = async (w) => {
    if (c.rollback) return { action: 'unchanged', id: String(w.item.self?.id) };
    const a = w.item.object as unknown as Attachment;
    const name = String(a.connector);
    const bytes = attachmentBytes(c.run, c.dataDir, a);
    // Found again by name at deploy time: created if it isn't there, then the .zip is sent as SailPoint's CLI sends it.
    let conn = findConnector((await customConnectors(c.target)) ?? [], name);
    // Made by an earlier try of this deployment: still its own.
    let created = !!conn && c.run.load<CustomConnector[]>('connectors-created.json', []).some((x) => x.id === String(conn!.id));
    if (!conn) {
      w.say?.(`Creating custom connector ${name}`);
      conn = (await callNamed<CustomConnector>(c.target, `Create connector ${name}`, 'POST', 'custom_connectors', {}, { data: { alias: name } })).data;
      if (!conn?.id) throw new IscError(`Creating the connector ${name} returned no id.`);
      created = true;
      const made = c.run.load<CustomConnector[]>('connectors-created.json', []);
      c.run.save('connectors-created.json', [...made, { id: String(conn.id), alias: name }]);
      c.audit('connector-created', { connector: name, id: conn.id });
    }
    const id = String(conn.id);
    const was = created ? null : await currentVersion(c.target, id);
    // This very package went up before and an older or newer one is in use now: its version is put into use, and nothing is sent.
    const before = created ? null : versionOfPackage(c.dataDir, c.target.tenantName, name, id, a.sha256);
    if (before && before !== was && await useVersion(c.target, id, name, before).then(() => true, () => false)) {
      const moves = c.run.load<ConnectorMove[]>('connectors-updated.json', []), first = moves.find((x) => x.id === id);
      c.run.save('connectors-updated.json', [...moves.filter((x) => x.id !== id), { id, alias: name, from: first?.from ?? was, to: before }]);
      c.audit('connector-version', { connector: name, version: before, before: was });
      connectorSent(c.dataDir, c.target.tenantName, name, id, before);
      return { action: 'updated', id };
    }
    w.say?.(`Uploading ${a.name} to connector ${name}`);
    const up = await callNamed<{ version?: number }>(c.target, `Upload connector ${name}`, 'POST', 'custom_connector_version', { id }, { data: bytes, headers: { 'Content-Type': 'application/zip' } }).catch(async (e) => {
      if (!created) throw e;
      // SailPoint checks the file only now. The connector made for it a moment ago holds nothing, so it goes again.
      w.say?.(`${['RateLimitWait', 'RateLimited'].includes((e as Error).name) ? 'The file has to wait' : 'SailPoint refused the file'}: deleting the empty connector ${name} again`);
      const gone = await callNamed(c.target, `Delete connector ${name}`, 'DELETE', 'custom_connector', { id }).then(() => true, () => false);
      if (gone) {
        c.run.save('connectors-created.json', c.run.load<CustomConnector[]>('connectors-created.json', []).filter((x) => x.id !== id));
        c.audit('connector-deleted', { connector: name, id });
      } else (e as Error).message += ` An empty connector named ${name} was left in ${c.target.tenantName} and could not be deleted: delete it in SailPoint, under Admin, Connections, Connectors.`;
      throw e;
    });
    // An upload adds a version. Which one the sources run on is said by the connector's tag "latest", which can stay where it was.
    const version = Number(up?.data?.version) || null;
    if (!created) {
      const moves = c.run.load<ConnectorMove[]>('connectors-updated.json', []).filter((x) => x.id !== id);
      const first = c.run.load<ConnectorMove[]>('connectors-updated.json', []).find((x) => x.id === id);
      c.run.save('connectors-updated.json', [...moves, { id, alias: name, from: first?.from ?? was, to: version }]);
    }
    const inUse = await currentVersion(c.target, id);
    if (version && inUse !== null && inUse !== version) {
      w.say?.(`Making version ${version} of ${name} the one in use`);
      await useVersion(c.target, id, name, version);
    }
    if (version) c.audit('connector-version', { connector: name, version, before: was });
    connectorSent(c.dataDir, c.target.tenantName, name, id, version, a.sha256);
    c.audit('connector-uploaded', { connector: name, file: a.name, sha256: a.sha256 });
    return { action: created ? 'created' : 'updated', id: String(conn.id) };
  };

  // The target is read once for all deletes, and again every few minutes: with hundreds of them, once for each would take hours.
  let read: { at: number; doc: ExportDoc; launchers: any[] } | null = null;
  const goingToo = c.bundle.objects.filter((o) => o.self?.type === 'DELETE').map((o) => String(o.self?.name));
  const goneInBulk = new Set<string>(), askedInBulk = new Set<string>();
  handlers.DELETE = async (w) => {
    const d = String(w.item.self?.name), type = d.split('::')[0];
    const cur = c.before.objects.find((o) => keyOf(o).toLowerCase() === d.toLowerCase());
    if (!cur) throw new IscError(`${d} isn't in the saved copy of the target, so it isn't deleted.`);
    if (!read || Date.now() - read.at > 5 * 60_000) {
      const types = new Set([...goingToo.map((k) => k.split('::')[0]), 'IDENTITY_PROFILE', 'SOURCE', 'WORKFLOW', 'TRIGGER_SUBSCRIPTION', 'SERVICE_DESK_INTEGRATION',
        ...(goingToo.some((k) => RETIRABLE.has(k.split('::')[0])) ? ['ACCESS_PROFILE', 'ROLE', 'LIFECYCLE_STATE', 'SOD_POLICY', 'TRANSFORM'] : [])]);
      const doc = await (await import('./spconfig')).exportConfig(c.target, [...types], `iscdm delete check ${c.run.id}`, undefined, undefined, goingToo);
      doc.objects.push(...await usedOutside(c.target, goingToo, doc.objects));
      read = { at: Date.now(), doc, launchers: await listNamed<any>(c.target, 'List launchers', 'launchers').catch(() => [] as any[]) };
    }
    const live = read, find = (k: string) => live.doc.objects.find((o) => keyOf(o).toLowerCase() === k.toLowerCase());
    const curNow = find(d);
    if (!curNow || goneInBulk.has(d.toLowerCase())) { if (curNow) c.audit('deleted', { key: d }); return { action: curNow ? 'updated' : 'unchanged', id: d, ...(curNow ? { fields: ['deleted'] } : {}) }; }
    // What this deployment deletes as well goes first, but SailPoint may list it a moment longer.
    const also = new Set(goingToo.map((k) => k.toLowerCase()));
    const usedBy = (k: string, x: SpItem) => inUse(k, x, live.doc.objects, live.launchers, also).usedBy;
    const u = usedBy(d, curNow);
    if (u.length) throw new IscError(`${d} is still used by ${u.slice(0, 10).join(', ')}${u.length > 10 ? ` and ${u.length - 10} more` : ''}; not deleted.`);
    if (RETIRABLE.has(type)) {
      const { retireOne, retireMany } = await import('./cleanup');
      if (!askedInBulk.has(type)) {
        askedInBulk.add(type);
        const free = goingToo.filter((k) => k.startsWith(`${type}::`)).map((k) => find(k)).filter((x): x is SpItem => !!x && !usedBy(keyOf(x), x).length);
        for (const k of await retireMany(c.target, type, free, w.say)) goneInBulk.add(k.toLowerCase());
      }
      if (!goneInBulk.has(d.toLowerCase())) await retireOne(c.target, curNow, live.doc.objects, w.say);
    } else await (await import('./cleanup')).deleteForSure(c.target, curNow, () => deleteObject(c.target, d, curNow));
    c.audit('deleted', { key: d });
    return { action: 'updated', id: d, fields: ['deleted'] };
  };
  return handlers;
}

/** Keys to hold back before writing (left out by the deployer). */
export function preHoldOf(i: DeployInputs): (key: string) => string | null {
  const out = new Set((i.leaveOut ?? []).map((k) => k.toLowerCase()));
  return (key) => (out.has(key.toLowerCase()) ? 'Left out by the deployer: it needs a new secret while it is on in the target.' : null);
}

/**
 * Copies the attached files a plan uses into the deployment's folder (evidence of what was approved). `before`: the
 * deployment of the tenant before this one, which has them all: a pipeline keeps no other copy.
 */
export function keepAttachmentsWithRun(run: Run, dataDir: string, bundle: ExportDoc, before?: Run | null): void {
  for (const o of bundle.objects.filter((y) => PSEUDO_TYPES.has(String(y.self?.type)) && y.self?.type !== 'DELETE')) {
    const a = o.object as unknown as Attachment;
    const f = [attachDir(dataDir), ...(before ? [join(before.dir, 'files')] : [])].map((d) => join(d, a.sha256, a.name)).find((x) => existsSync(x));
    if (!f) continue;
    const dir = join(run.dir, 'files', a.sha256);
    makeDir(dir);
    copyFileSync(f, join(dir, a.name));
  }
}

export { ORG_SETTINGS, secretRefs };

// ------------------------------------------------------------------------------------- plan text

const short = (v: unknown): string => {
  const t = v === undefined ? '(not set)' : typeof v === 'string' ? v : JSON.stringify(v);
  return t.length > 120 ? `${t.slice(0, 117)}...` : t;
};

/** The coverage as titled lists, for the plan text and the report. Plain text; callers escape it. */
export function coverageSections(cov: Coverage | null | undefined): { title: string; lines: string[] }[] {
  if (!cov) return [];
  const out: { title: string; lines: string[] }[] = [];
  if (cov.order.length) out.push({ title: 'Deploy order', lines: cov.order.map((s) => `${s.step}. ${s.label}: ${s.keys.join(', ')}`) });
  const routed = Object.entries(cov.routes);
  if (routed.length) {
    out.push({
      title: 'How each object is written',
      lines: routed.map(([k, r]) => `${k}: ${r === 'import' ? "SailPoint's import" : r === 'confighub' ? 'Configuration Hub' : 'its own API, partial updates'}${cov.sources.find((s) => s.key === k)?.routeReason ? ` (${cov.sources.find((s) => s.key === k)!.routeReason})` : ''}`),
    });
  }
  if (cov.secrets.length) {
    const word = { kept: 'kept as in the target', supplied: 'supplied on deploy', replaced: "the target's own is replaced on deploy", enter: 'to enter (on the deploy screen or in SailPoint afterwards)' };
    out.push({ title: 'Secrets', lines: cov.secrets.map((s) => `${s.key} ${s.field}: ${word[s.state]}${s.how ? ` (${s.how === 'environment' ? (s.env ? `from ${s.env}` : 'environment variable') : 'typed'})` : ''}`) });
  }
  if (cov.safety.length) out.push({ title: 'Secret safety check', lines: cov.safety.map((s) => `${s.connectorType}: ${s.status}`) });
  if (cov.workflows.length) {
    out.push({
      title: 'Workflows: switching off and secrets',
      lines: cov.workflows.map((w) => [
        `${w.key}: ${w.create ? `new, created switched off${w.needsCredentials ? ' and left off until its external trigger has credentials' : w.enabledInSandbox && !w.staysOff ? ', then switched on' : ''}` : w.switchOff ? 'on in the target, switched off for the update and switched back on' : 'off in the target'}`,
        w.kept.length ? `; keeps the target's secret at ${w.kept.join(', ')}` : '',
        w.enterAfter.length ? `; secret to enter in SailPoint after the deploy at ${w.enterAfter.join(', ')}, so it stays off until then` : '',
        w.missingParameters.length ? `; parameters missing in the target: ${w.missingParameters.join(', ')}` : '',
        cov.mayLeaveOut.includes(w.key) ? '; the deployer may leave it out' : '',
      ].join('')),
    });
  }
  if (cov.settings.length) {
    out.push({ title: 'Tenant settings, field by field', lines: cov.settings.map((s) => `${s.key} ${s.field}: ${short(s.before)} to ${s.neverCopied ? '(never copied, stays as it is)' : short(s.after)}`) });
  }
  if (cov.network) {
    out.push({ title: 'Network allow list', lines: [
      `Checked against ${cov.network.address || '(no address set in Settings)'}: ${cov.network.allowed ? 'still allowed after the change' : 'NOT allowed after the change'}.`,
      `Allowed after the change: ${cov.network.ranges.join(', ') || '(no limit)'}.`,
      'The deployer confirms on the deploy screen that this is still this computer\'s address.',
    ] });
  }
  if (cov.signIn) out.push({ title: 'Sign-in provider', lines: ['The deployer types the target\'s name to confirm the sign-in provider change.'] });
  if (cov.deletes.length) {
    out.push({ title: 'Deletes', lines: cov.deletes.map((d) => `${d.key}: ${d.usedBy.length ? `still used by ${d.usedBy.join(', ')}` : 'not in use'}. Its copy is saved before it is deleted.${d.effect ? ` ${d.effect}` : ''}${d.limits ? ` ${d.limits}` : ''}`) });
  }
  if (cov.targetOnly.length) {
    // One line per type: how many, the first few names, and the reason once.
    const byType = new Map<string, typeof cov.targetOnly>();
    for (const t of cov.targetOnly) { const k = t.key.split('::')[0]; byType.set(k, [...(byType.get(k) ?? []), t]); }
    out.push({ title: 'Only in the target', lines: [...byType].map(([type, l]) => {
      const names = l.slice(0, 5).map((t) => t.key.split('::').slice(1).join('::')).join(', ');
      return `${l.length} ${type.toLowerCase().replace(/_/g, ' ')} object${l.length === 1 ? '' : 's'} (${names}${l.length > 5 ? `, and ${l.length - 5} more` : ''}): ${l[0].reason}`;
    }) });
  }
  if (cov.files.length) out.push({ title: 'Connector files', lines: [FILES_GO, ...cov.files.flatMap((f) => f.files.map((y) => `${f.source} / ${y.name}: ${y.bytes} bytes, sha256 ${y.sha256}. ${y.note}`))] });
  if (cov.connectors.length) out.push({ title: 'Custom connectors', lines: cov.connectors.map((c) => `${c.name}: ${c.bytes} bytes, sha256 ${c.sha256}${c.built ? '. Built by the app from its source' : ''}`) });
  if (cov.neverDeployed.length) out.push({ title: 'Never deployed to this tenant', lines: cov.neverDeployed });
  if (cov.features.length) {
    out.push({ title: 'Features used', lines: cov.features.map((f) => `${f.label}: ${f.on ? 'on' : 'off'} (${f.keys.length} object${f.keys.length === 1 ? '' : 's'})`) });
  }
  return out;
}
