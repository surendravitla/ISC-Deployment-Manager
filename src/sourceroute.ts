/**
 * Sources, written so that no secret is ever lost or sent from one tenant to another.
 *
 * Existing source: a partial update of the changed fields (secrets never sent; a list holding a secret patched
 * inside by path, its entries matched by an identifying field). New source: created with its secrets passed
 * through for this call only (typed on the deploy screen or read from an environment variable), or created
 * without them and shown as "Enter after deploy". Every write is read back: a secret that was there before must
 * still be there, or the deploy stops.
 *
 * SailPoint's import is used for a source only when the Secret safety check passed for its connector type (run on the
 * sandbox); then every list holding a secret is taken out of the import file and patched by path afterwards.
 */
import { ListedConnector, asIn, connectorFor, connectorIn, connectorsThere, isSaas, waitForLink, withConnectorOf } from './connectors';
import { createHash } from 'node:crypto';
import { makeDir, writeAtomic } from './shared';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IscClient, IscError } from './client';
import { JSON_PATCH, callNamed, getNamed, listNamed, multipart } from './endpoints';
import { loadRules } from './platform';
import { describe } from './sanity';
import { stable } from './spconfig';
import {
  Path, PatchOp, declaredSecretNames, deleteAt, diffPatch, getAt, lostSecrets, looksLikeSql, pathText, secretLists, secretPaths, setAt,
  suppliedSecretOps, withoutSecrets,
  VOLATILE, isMasked, pointer,
} from './secrets';
import { SpItem } from './spconfig';

export interface SecretLine {
  key: string;
  field: string;
  /** kept: the target's own, left alone. supplied: given at deploy. replaced: the target's own, replaced at deploy. enter: someone enters it in SailPoint after. */
  state: 'kept' | 'supplied' | 'replaced' | 'enter';
  how?: 'typed' | 'environment';
  /** The environment variable it is read from (its name only). */
  env?: string;
}

export interface ConnectorFilePlan { name: string; bytes: number; sha256: string; inTarget: boolean; upload: boolean; note: string }

export interface SourcePlan {
  key: string;
  name: string;
  create: boolean;
  connectorType: string;
  route: 'object' | 'import';
  routeReason: string;
  changes: string[];
  keptLists: string[];
  /** Lists taken out of the import file (import route), so the target keeps them and their secrets. */
  strippedLists: string[];
  secrets: SecretLine[];
  /** Secret fields a new source or new list entry needs (by path), and the environment variable for each, if set. */
  needed: { path: string; env?: string; replace?: boolean }[];
  problems: string[];
  notes: string[];
  sql: string[];
  files: ConnectorFilePlan[];
}

export class SecretLost extends IscError {
  constructor(readonly key: string, readonly fields: string[]) {
    super(`${key}: SailPoint no longer has ${fields.length === 1 ? 'the secret' : 'these secrets'} ${fields.join(', ')} after the write. `
      + 'The deploy stopped. The app can\'t restore a secret SailPoint has dropped: enter it again in SailPoint, then roll back or continue.');
    this.name = 'SecretLost';
  }
}

// ------------------------------------------------------------------------------------------------- reading

/** SailPoint fills these in when an identity profile starts to use the source; the ones of a sandbox mean nothing elsewhere. */
export const PROFILE_FIELDS = ['cloudAuthoritativeSourcePrecedence', 'cloudIdentityProfileName', 'cloudExternalId'];

/** Only SailPoint's export has these; a source's own API refuses them. */
const EXPORT_ONLY = ['provisioningPolicies', 'correlationConfigDetails', 'crossTenantConnectorAttributes', 'provisionAsCsv', 'connectorScriptName'];
const SKIP_TOP = new Set([...EXPORT_ONLY, 'schemas', 'accountCorrelationConfig', 'connectorId', 'connectorImplementationId', 'connectorAttributes.spConnectorInstanceName', 'authoritative', 'type', 'passwordPolicies',
  ...PROFILE_FIELDS.map((f) => `connectorAttributes.${f}`)]);

export function secretNames(dataDir?: string | null): Set<string> {
  return new Set<string>(((loadRules(dataDir) as any).secrets?.extra_names ?? []) as string[]);
}

export function identityFields(dataDir?: string | null): string[] | undefined {
  return (loadRules(dataDir) as any).secrets?.list_identity_fields;
}

/** A source as SailPoint returns it (secrets masked), by name, or null when the tenant has none of that name. */
export async function readSource(client: IscClient, name: string, dataDir?: string | null): Promise<any | null> {
  const list = await listNamed<any>(client, `Find source ${name}`, 'sources', {}, { filters: `name eq "${name.replace(/"/g, '\\"')}"` });
  const hit = list.find((s) => s.name === name);
  if (!hit) return null;
  return getNamed(client, `Read source ${name}`, 'source', { id: String(hit.id) }).catch((e) => { if ((e as IscError).status === 404) return null; throw e; });
}

/** Some tenants leave the cluster out of exported sources. Where the deployment names one, the target's own is read. */
export async function withClusters(target: IscClient, planned: SpItem[], there: SpItem[]): Promise<SpItem[]> {
  const named = new Set(planned.filter((x) => x.self?.type === 'SOURCE' && x.object?.cluster?.name).map((x) => String(x.self!.name)));
  const missing = there.filter((x) => x.self?.type === 'SOURCE' && named.has(String(x.self!.name)) && !x.object?.cluster?.name);
  if (!missing.length) return there;
  const list = await listNamed<any>(target, 'Read the clusters of sources', 'sources').catch(() => [] as any[]);
  return there.map((x) => {
    const cluster = missing.includes(x) ? list.find((s) => s.name === x.self!.name)?.cluster : null;
    return cluster?.name ? { ...x, object: { ...x.object, cluster } } : x;
  });
}

export const connectorTypeOf = (s: any): string => String(s?.connectorName ?? s?.type ?? s?.connector ?? 'unknown');

// ----------------------------------------------------------------------------------- Secret safety check

export type SafetyStatus = 'checked' | 'failed' | 'not checked';
export interface SafetyResult { status: SafetyStatus; at: string; source: string; survived: string[]; lost: string[]; detail: string }

const safetyFile = (dataDir: string) => join(dataDir, 'secret-safety.json');

export function readSafety(dataDir: string): Record<string, Record<string, SafetyResult>> {
  try { return JSON.parse(readFileSync(safetyFile(dataDir), 'utf8')); } catch { return {}; }
}

/**
 * The check runs on the sandbox; SailPoint handles a connector type's secrets the same way on every tenant, so a
 * result counts for the type. One failed result anywhere means "failed".
 */
export function safetyStatus(dataDir: string, _tenant: string, connectorType: string): SafetyStatus {
  const found = Object.values(readSafety(dataDir)).map((t) => t[connectorType]).filter(Boolean);
  if (!found.length) return 'not checked';
  return found.some((r) => r.status !== 'checked') ? 'failed' : 'checked';
}

function saveSafety(dataDir: string, tenant: string, connectorType: string, r: SafetyResult): void {
  const all = readSafety(dataDir);
  (all[tenant] ??= {})[connectorType] = r;
  makeDir(dataDir);
  writeFileSync(safetyFile(dataDir), JSON.stringify(all, null, 2));
}

/**
 * Makes a throwaway copy of one source on the given (sandbox) tenant with made-up secrets, tries a partial update
 * and an import as the app would send it, reads the copy back after each, records which secrets survived, and
 * deletes the copy. No aggregation and no connection test run on the copy.
 */
export async function runSafetyCheck(client: IscClient, sourceName: string, dataDir: string,
  importer: (doc: { objects: SpItem[] }) => Promise<void>, exporter: (name: string) => Promise<SpItem | null>): Promise<SafetyResult> {
  const names = secretNames(dataDir);
  const original = await readSource(client, sourceName, dataDir);
  if (!original) throw new IscError(`There is no source named "${sourceName}" on ${client.tenantName}.`);
  const type = connectorTypeOf(original);
  const copyName = `iscdm-check-${type.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-${Date.now().toString(36)}`;
  const body: any = withoutSecrets(original, new Set([...names, ...declaredSecretNames(original)]));
  for (const k of ['id', 'created', 'modified', 'healthy', 'status', 'since', 'connectorFileUploadHistory', 'schemas', 'accountCorrelationConfig']) delete body[k];
  body.name = copyName;
  body.description = 'Temporary copy made by the Secret safety check. Deleted when the check ends.';
  const paths = secretPaths(original, new Set([...names, ...declaredSecretNames(original)]));
  for (const p of paths) setAt(body, p, `chk-${createHash('sha256').update(`${p.join('.')}${Math.random()}`).digest('hex').slice(0, 16)}`);
  const allNames = new Set([...names, ...declaredSecretNames(original)]);
  let copyId = '';
  const lost = new Set<string>();
  let detail = '';
  try {
    const made = (await callNamed<any>(client, 'Create safety check copy', 'POST', 'sources', {}, { data: body })).data;
    copyId = String(made.id);
    // Read back with the same field names used to fill it, so secrets inside lists are counted too.
    const before = secretPaths(await getNamed(client, 'Read safety check copy', 'source', { id: copyId }), allNames);
    if (before.length < paths.length) detail += `SailPoint kept ${before.length} of ${paths.length} secrets on create. `;
    await callNamed(client, 'Partial update of safety check copy', 'PATCH', 'source', { id: copyId },
      { data: [{ op: 'replace', path: '/description', value: 'Temporary copy (partial update tried).' }], headers: JSON_PATCH });
    for (const f of lostSecrets(before, await getNamed(client, 'Read safety check copy', 'source', { id: copyId }))) lost.add(`${f} (partial update)`);
    const exported = await exporter(copyName);
    if (exported) {
      const target = await getNamed(client, 'Read safety check copy', 'source', { id: copyId });
      const item = prepareImportItem(exported, target, names);
      await importer({ objects: [item.item] });
      for (const f of lostSecrets(before, await getNamed(client, 'Read safety check copy', 'source', { id: copyId }))) lost.add(`${f} (import)`);
    } else detail += 'The copy could not be exported, so the import was not tried. ';
    const survived = before.map(pathText).filter((p) => ![...lost].some((l) => l.startsWith(p)));
    const r: SafetyResult = {
      status: lost.size || !exported ? 'failed' : 'checked', at: new Date().toISOString(), source: sourceName, survived, lost: [...lost],
      detail: (detail + (lost.size ? `Lost: ${[...lost].join(', ')}.` : `All ${before.length} secrets survived.`)).trim(),
    };
    saveSafety(dataDir, client.tenantName, type, r);
    return r;
  } finally {
    if (copyId) await callNamed(client, 'Delete safety check copy', 'DELETE', 'source', { id: copyId }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------------- planning

export interface SourcePlanInput {
  item: SpItem;
  sandboxFull: any | null;
  targetFull: any | null;
  tenant: string;
  dataDir: string;
  /** The safe route is switched on (Settings, Features). */
  routeOn: boolean;
  /** The deploy method is Configuration Hub (which can't take a list out of a draft). */
  viaConfigHub: boolean;
  /** Environment variable names for secrets of new objects, by field path. */
  envNames: Record<string, string>;
  /** The author chose to replace secrets the target already has with the ones the deploy is given. */
  replaceSecrets?: boolean;
  /** Connector files attached for this source. */
  attachments?: { name: string; bytes: number; sha256: string; reupload?: boolean; repo?: boolean }[];
  /** Checksums this app uploaded before, by file name, on this tenant. */
  uploadedBefore?: Record<string, string>;
}

export function planSource(i: SourcePlanInput): SourcePlan {
  const key = `SOURCE::${i.item.self?.name}`;
  const name = String(i.item.self?.name);
  const names = new Set([...secretNames(i.dataDir), ...declaredSecretNames(i.sandboxFull), ...declaredSecretNames(i.targetFull)]);
  const sbx = asIn(i.sandboxFull ?? i.item.object ?? {}, i.targetFull);
  const sql = looksLikeSql(i.item.object ?? sbx);
  const connectorType = connectorTypeOf(sbx);
  const p: SourcePlan = {
    key, name, create: !i.targetFull, connectorType, route: 'object', routeReason: '', changes: [], keptLists: [], strippedLists: [], secrets: [],
    needed: [], problems: [], notes: [], sql, files: [],
  };
  const lists = i.targetFull ? secretLists(i.targetFull, names).map(pathText) : [];
  const status = safetyStatus(i.dataDir, i.tenant, connectorType);
  if (!i.routeOn) {
    // The safe route is switched off: SailPoint's import, as before, refused where it would lose a secret.
    p.route = 'import';
    p.routeReason = 'Sources: partial updates and secret checks is switched off, so SailPoint\'s import is used as before.';
    if (lists.length) p.problems.push(`${key}: ${lists.join(', ')} holds a secret, and SailPoint's import replaces the whole list, losing it. Switch on "Sources: partial updates and secret checks" under Settings, Features, or change this source by hand.`);
    if (i.viaConfigHub && lists.length) p.problems.push(`${key}: Configuration Hub can't keep a list that holds a secret.`);
  } else if (i.viaConfigHub) {
    p.route = 'object';
    p.routeReason = 'Configuration Hub hasn\'t been checked for secrets, so this source is written with partial updates after the Configuration Hub deploy.';
  } else if (sql.length) {
    p.route = 'object';
    p.routeReason = `It contains SQL or a database address (${sql.slice(0, 3).join(', ')}), which the firewall in front of SailPoint refuses in import files.`;
  } else if (status !== 'checked' || p.create) {
    p.route = 'object';
    p.routeReason = p.create ? 'A new source is created through its own API, so its secrets can be passed through.'
      : `The Secret safety check is "${status}" for ${connectorType}, so only partial updates are used.`;
  } else {
    p.route = 'import';
    p.routeReason = `The Secret safety check passed for ${connectorType}.`;
  }

  if (i.targetFull) {
    for (const s of secretPaths(i.targetFull, names)) {
      const t = pathText(s);
      // Entries of a list can stand in another order in the target, so a secret inside one is never replaced by its place.
      const env = i.replaceSecrets && i.routeOn && !t.includes('[') ? i.envNames[t] : undefined;
      p.secrets.push(env ? { key, field: t, state: 'replaced', how: 'environment', env } : { key, field: t, state: 'kept' });
      if (env) p.needed.push({ path: t, env, replace: true });
    }
    const plan = diffPatch(sbx, i.targetFull, { names, identity: identityFields(i.dataDir), skip: (pp) => SKIP_TOP.has(String(pp[0])) || SKIP_TOP.has(pathText(pp)), ref: (v) => v });
    p.changes = plan.changes;
    p.keptLists = plan.keptLists;
    // With the safe route off, the import is used (or refused above), so problems of the partial update don't apply.
    if (i.routeOn) p.problems.push(...plan.problems.map((x) => `${key}: ${x}`));
    p.notes.push(...plan.notes);
    if (p.route === 'import') p.strippedLists = lists;
    for (const np of plan.newSecrets) {
      const t = pathText(np);
      p.needed.push({ path: t, env: i.envNames[t] });
      p.secrets.push({ key, field: t, state: i.envNames[t] ? 'supplied' : 'enter', how: i.envNames[t] ? 'environment' : undefined, env: i.envNames[t] });
    }
  } else {
    for (const s of secretPaths(sbx, names)) {
      const t = pathText(s);
      // SailPoint's import can't take a secret: with the safe route off, a new source's secrets are entered in SailPoint.
      if (!i.routeOn) { p.secrets.push({ key, field: t, state: 'enter' }); continue; }
      p.needed.push({ path: t, env: i.envNames[t] });
      p.secrets.push({ key, field: t, state: i.envNames[t] ? 'supplied' : 'enter', how: i.envNames[t] ? 'environment' : undefined, env: i.envNames[t] });
    }
    if (!i.routeOn && p.secrets.length) p.notes.push(`New source: SailPoint's import creates it without its ${p.secrets.length === 1 ? 'secret' : `${p.secrets.length} secrets`}; enter ${p.secrets.length === 1 ? 'it' : 'them'} in SailPoint after the deploy. To type them on the deploy screen instead, switch on "Sources: partial updates and secret checks".`);
    if (p.needed.length) p.notes.push(`New source: ${p.needed.length === 1 ? 'its secret' : `its ${p.needed.length} secrets`} can be typed on the deploy screen or read from an environment variable set in Settings; otherwise it is created without ${p.needed.length === 1 ? 'it' : 'them'}. Its connection is tested once they are in, and its aggregation schedule waits for that test to pass.`);
  }

  // A secret given under Settings for a field that neither tenant shows: SailPoint leaves an empty one out. It is written, not passed over.
  if (i.routeOn) {
    const seen = new Set([...p.secrets.map((x) => x.field), ...(i.targetFull ? secretPaths(i.targetFull, names).map(pathText) : [])]);
    for (const [t, env] of Object.entries(i.envNames)) if (!seen.has(t) && !t.includes('[')) {
      p.needed.push({ path: t, env });
      p.secrets.push({ key, field: t, state: 'supplied', how: 'environment', env });
    }
  }

  // Connector files: attached by hand, compared with what the target lists as uploaded.
  const listed = String(sbx?.connectorAttributes?.connector_files ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  // An upload stays in SailPoint's history after its file was taken off the source, so the source's own list counts when it has one.
  const own = i.targetFull?.connectorAttributes?.connector_files;
  const uploads: string[] = (i.targetFull?.connectorFileUploadHistory ?? []).map((h: any) => String(h.fileName ?? h.name ?? '')).filter(Boolean);
  // Some tenants keep no such history: then the source's own list is all there is to go by.
  const history: string[] = uploads.length ? uploads.filter((n) => typeof own !== 'string' || listOf(own).includes(n)) : typeof own === 'string' ? listOf(own) : [];
  for (const a of i.attachments ?? []) {
    const inTarget = history.includes(a.name);
    const before = i.uploadedBefore?.[a.name];
    const changed = !inTarget || (!!before && before !== a.sha256);
    // SailPoint doesn't tell what is in a file it has. One attached by hand, or changed in the commit being deployed, is meant to go in.
    const unknown = inTarget && !before;
    const upload = changed || !!a.reupload || (unknown && !a.repo);
    p.files.push({ ...a, inTarget, upload, note: upload ? (unknown ? 'Replaces the file of this name in the target. A rollback can\'t put the old one back.' : inTarget ? 'Changed since it was last uploaded: uploaded again.' : 'New in the target: uploaded.') : before ? 'Already in the target with the same checksum: not uploaded.' : 'The source in the target already has a file of this name. It was not sent by this app, so the app can\'t tell whether it is the same one, and leaves it. To replace it, attach the file by hand when planning.' });
  }
  const lacking = listed.filter((f) => !(i.attachments ?? []).some((a) => a.name === f) && !history.includes(f));
  // One line for all of them, so a source with many files doesn't bury what else needs fixing.
  if (lacking.length === 1) p.problems.push(`${key}: the source needs the connector file ${lacking[0]}, which isn't in the target. Attach it when planning.`);
  else if (lacking.length) p.problems.push(`${key}: the source needs ${lacking.length} connector files that aren't in the target: ${lacking.join(', ')}. Attach them when planning.`);
  return p;
}

// ---------------------------------------------------------------------------------------------- writing

export interface SourceWriteOptions {
  dataDir: string;
  /** Secret values typed on the deploy screen, by field path. Held in memory only. */
  typed?: Record<string, string>;
  /** The environment as this tenant's deployment sees it (secretvars.envFor). */
  env?: NodeJS.ProcessEnv;
  /** The source as planned, in the form of SailPoint's export: its schemas, provisioning policies and correlation have calls of their own. */
  planned?: any;
  /** The fields the plan lists as changed. A field that is in `planned` and not listed is as planned already, and is not written. */
  changedFields?: string[];
  /** Attributes SailPoint refused to take out of a schema: they stay. */
  onAttributesKept?: (schema: string, names: string[]) => void;
  /** A rollback: `planned` is the source as it was, so parts added since are taken out. */
  restoring?: boolean;
  /** A rollback: the source as this deployment wrote it. Settings it added are taken off again. */
  deployed?: any;
  /** Turns a sandbox reference into the target's ({type, id, name}); null when it isn't there. */
  resolve: (ref: { type?: string; id?: string; name?: string }) => Promise<unknown | null>;
  /** The new source is there; its schemas, policies, files and test follow. */
  onMade?: () => void;
  /** Connector files by name, read when uploading. */
  fileBytes?: (name: string) => Buffer;
  /** Whether this deployment uploads the source's own connector. */
  connectorJustMade?: (source: any) => boolean;
  /** Finds the source's connector in SailPoint's list, also one of your own that is listed under another name. */
  connectorIn?: (list: ListedConnector[], source: any) => Promise<ListedConnector | undefined>;
  say?: (s: string) => void;
  /** Connector files an earlier attempt of this deploy already sent, and a note of each one sent now. */
  sent?: (name: string) => boolean;
  onSent?: (f: ConnectorFilePlan) => void;
  /** Records that a secret was supplied and how (never its value). */
  onSecret?: (field: string, how: 'typed' | 'environment') => void;
}

export interface SourceWriteResult {
  id: string;
  action: 'create' | 'update' | 'none';
  changed: string[];
  test?: { status: string; details: string };
  enterAfter: string[];
  uploaded: string[];
}

/** Resolves every reference in an object (a copy), by name. Returns the problems for those not found. */
async function translateRefs(obj: any, resolve: SourceWriteOptions['resolve']): Promise<string[]> {
  const problems: string[] = [];
  const walk = async (v: any, p: Path): Promise<void> => {
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) await walk(v[i], [...p, i]); return; }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      if (x && typeof x === 'object' && !Array.isArray(x) && typeof (x as any).name === 'string' && typeof (x as any).type === 'string'
        && Object.keys(x).every((kk) => ['type', 'id', 'name'].includes(kk))) {
        const r = await resolve(x as any);
        if (r === null) problems.push(`${pathText([...p, k])}: ${(x as any).type} "${(x as any).name}" isn't in the target.`);
        else v[k] = r;
      } else await walk(x, [...p, k]);
    }
  };
  await walk(obj, []);
  return problems;
}

const toPath = (t: string): Path => t.split(/\.|\[(\d+)\]/).filter((x) => x !== undefined && x !== '').map((x) => (/^\d+$/.test(x) ? Number(x) : x));

/**
 * SailPoint refuses some new sources in one piece without saying which field it minds. They are made the way its own
 * page does it: the source first, then its settings. When a setting is refused, it is named and the source is removed.
 */
/** Sources without a name and owner: what SailPoint can leave behind when it refuses a new source half-way. */
async function unnamed(target: IscClient): Promise<{ id: string; connector: string }[]> {
  const list = await listNamed<any>(target, 'List sources', 'sources');
  return list.filter((s) => !s.name && !s.owner).map((s) => ({ id: String(s.id), connector: String(s.connector ?? s.connectorScriptName ?? '') }));
}

/**
 * SailPoint can answer a new source with a refusal and keep an empty one without a name. Only one that wasn't there before
 * this call, of the same connector, is this deployment's own: it is removed, or named so that someone can.
 */
async function removeLeftover(target: IscClient, name: string, connector: string, before: Set<string> | null, say?: (s: string) => void): Promise<string> {
  if (!before) return '';
  const mine = (await unnamed(target).catch(() => [])).filter((s) => !before.has(s.id) && s.connector === connector);
  const left: string[] = [];
  for (const s of mine) {
    await callNamed(target, `Remove what SailPoint left of the refused source ${name}`, 'DELETE', 'source', { id: s.id })
      .then(() => say?.(`SailPoint kept an empty source without a name after refusing ${name}: removed`)).catch(() => left.push(s.id));
  }
  return left.length ? ` SailPoint kept an empty source without a name (${left.join(', ')}) and would not delete it: remove it there under Sources.` : '';
}

async function createInSteps(target: IscClient, sandboxFull: any, body: any, secrets: PatchOp[], plan: SourcePlan, o: SourceWriteOptions,
  names: Set<string>, asCsv: object, first: IscError | null): Promise<string> {
  if (first) o.say?.(`SailPoint refused ${plan.name} in one piece: creating it first, then adding its settings`);
  const start: any = { name: body.name, connector: body.connector, ...(body.description ? { description: body.description } : {}), ...(body.cluster ? { cluster: body.cluster } : {}) };
  if (body.owner) start.owner = { type: body.owner.type, id: body.owner.id };
  const made = await callNamed<any>(target, `Create source ${plan.name}`, 'POST', 'sources', {}, { data: start, ...asCsv }).catch((e) => {
    throw first && e instanceof IscError && e.status === 400 ? Object.assign(first, { message: `${first.message} Creating it with only ${Object.keys(start).join(', ')} was refused as well.` }) : e;
  });
  const id = String(made.data.id);
  try {
    const now = await getNamed(target, `Read back source ${plan.name}`, 'source', { id });
    const fresh = diffPatch(sandboxFull, now, { names, identity: identityFields(o.dataDir), skip: (pp) => SKIP_TOP.has(String(pp[0])) || SKIP_TOP.has(pathText(pp)) });
    const ops = [...(await resolveOps(fresh.ops, o.resolve)).filter((x) => (x.op === 'remove' ? !!first : x.value !== null && x.value !== undefined)), ...secrets];
    // Without a refusal nothing is taken off: what the new source has by itself is its link to the connector.
    const send = (list: PatchOp[]) => callNamed(target, `Set up source ${plan.name}`, 'PATCH', 'source', { id }, { data: list, headers: JSON_PATCH });
    const refusedOne = (e: unknown) => e instanceof IscError && e.status === 400;
    if (ops.length) {
      await send(ops).catch(async (e) => {
        if (!refusedOne(e)) throw e;
        const refused: string[] = [];
        for (const x of ops) await send([x]).catch((e1) => { if (!refusedOne(e1)) throw e1; refused.push(`${x.path.slice(1).replace(/\//g, '.')} (${(e1 as Error).message.slice(0, 300)})`); });
        if (refused.length) throw new IscError(`${plan.key}: SailPoint refused ${refused.length === 1 ? 'this setting' : 'these settings'}: ${refused.join('; ')}. ${ops.some((x) => secrets.includes(x) && refused.some((r) => r.startsWith(x.path.slice(1).replace(/\//g, '.')))) ? (start.cluster ? 'SailPoint takes a secret only when the virtual appliance cluster of the source works: check the cluster. ' : 'SailPoint takes a secret only on a source with a working virtual appliance cluster, and this one has none. ') : ''}The new source was removed again.`, 400);
      });
    }
    return id;
  } catch (e) {
    await callNamed(target, `Remove unfinished source ${plan.name}`, 'DELETE', 'source', { id }).catch(() => undefined);
    throw e;
  }
}

/** Connection settings that a deployment added: it wrote them, they weren't there before, and they are there now. Never a secret. */
function addedSettings(deployed: any, before: any, now: any, secrets: Path[]): Path[] {
  const out: Path[] = [];
  const hidden = new Set(secrets.map(pathText));
  const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const walk = (d: unknown, b: unknown, n: unknown, p: Path): void => {
    if (!obj(d) || !obj(n)) return;
    for (const [k, v] of Object.entries(d)) {
      const at = [...p, k];
      if (!(k in n) || hidden.has(pathText(at)) || isMasked(n[k]) || VOLATILE.has(k)) continue;
      if (!obj(b) || b[k] === undefined) out.push(at); else walk(v, b[k], n[k], at);
    }
  };
  walk(deployed?.connectorAttributes, before?.connectorAttributes, now?.connectorAttributes, ['connectorAttributes']);
  return out;
}

/** Writes one source through its own API with partial updates; reads it back after every write. */
const fieldOf = (pointerText: string): string[] => { const p = pointerText.split('/').slice(1).map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~')); return p[0] === 'connectorAttributes' ? p.slice(0, 2) : p.slice(0, 1); };
/** Whether the plan shows a change of this field, or can't speak of it because its copy doesn't hold the field. */
function isListed(pointerText: string, planned: any, changed: string[]): boolean {
  const f = fieldOf(pointerText), text = f.join('.'), has = f.length === 2 ? planned?.connectorAttributes : planned;
  if (!has || !(f[f.length - 1] in has)) return true;
  return changed.some((c) => c === text || c.startsWith(`${text}.`) || c.startsWith(`${text}[`) || c.startsWith(`${text} (`) || text.startsWith(`${c}.`));
}

export async function writeSource(target: IscClient, sandboxFull: any, plan: SourcePlan, o: SourceWriteOptions): Promise<SourceWriteResult> {
  const names = new Set([...secretNames(o.dataDir), ...declaredSecretNames(sandboxFull)]);
  const envNames = Object.fromEntries(plan.needed.filter((n) => n.env).map((n) => [n.path, n.env!]));
  const current = await readSource(target, plan.name, o.dataDir);
  const res: SourceWriteResult = { id: '', action: 'none', changed: [], enterAfter: [], uploaded: [] };

  if (!current) {
    let body: any = withoutSecrets(sandboxFull, names);
    for (const k of ['id', 'created', 'modified', 'healthy', 'status', 'since', 'connectorFileUploadHistory', 'schemas', 'accountCorrelationConfig', 'authoritative', 'connectorId', 'connectorImplementationId', ...EXPORT_ONLY]) delete body[k];
    if (!body.connector && sandboxFull.connectorScriptName) body.connector = sandboxFull.connectorScriptName;
    for (const f of PROFILE_FIELDS) if (body.connectorAttributes) delete body.connectorAttributes[f];
    const find = o.connectorIn ?? (async (l: ListedConnector[], s: any) => connectorIn(l, s));
    let there = await connectorFor(target, sandboxFull) ?? await find((await connectorsThere(target)) ?? [], sandboxFull);
    // One uploaded a moment ago by this deployment can take a while to be listed.
    for (let n = 0; !there && n < 6 && o.connectorJustMade?.(sandboxFull); n++) {
      o.say?.(`Waiting until SailPoint offers the connector of ${plan.name}`);
      await new Promise((r) => setTimeout(r, 10_000));
      there = await find((await connectorsThere(target)) ?? [], sandboxFull);
    }
    if (!there && o.connectorJustMade?.(sandboxFull)) throw new IscError(`${plan.key}: SailPoint doesn't list the connector uploaded by this deployment yet, after waiting a minute. Nothing of this source was written. Try again in a few minutes: resume the deploy, or roll it back.`, 503);
    body = withConnectorOf(body, there);
    for (const [k, v] of Object.entries(body)) if (v === null) delete body[k];
    const problems = await translateRefs(body, o.resolve);
    if (problems.length) throw new IscError(`${plan.key}: ${problems.join(' ')}`);
    const needed = plan.needed.map((n) => toPath(n.path));
    const sup = suppliedSecretOps(needed, o.typed, envNames, o.env);
    for (const op of sup.ops) setAt(body, op.path.split('/').slice(1).map((x) => (/^\d+$/.test(x) ? Number(x) : x)), op.value);
    o.say?.(`Creating source ${plan.name}`);
    const asCsv = o.planned?.provisionAsCsv === true ? { params: { provisionAsCsv: true } } : {};
    const before = await unnamed(target).then((l) => new Set(l.map((s) => s.id)), () => null);
    const tidy = async (e: unknown): Promise<string> => (e instanceof IscError && (e.status ?? 0) >= 400 ? removeLeftover(target, plan.name, String(body.connector ?? ''), before, o.say) : '');
    const cloud = isSaas(body, there);
    // One in SailPoint's cloud is always made in steps: see waitForLink.
    const whole = cloud ? null : await callNamed<any>(target, `Create source ${plan.name}`, 'POST', 'sources', {}, { data: body, ...asCsv }).then((r) => r.data, async (e) => {
      const left = await tidy(e);
      if (e instanceof IscError) e.message += left;
      if (!(e instanceof IscError) || e.status !== 400) throw e;
      return e;
    });
    res.id = !whole || whole instanceof IscError ? await createInSteps(target, { ...sandboxFull, connector: body.connector, cluster: body.cluster }, body, sup.ops, plan, o, names, asCsv, whole).catch(async (e) => {
      const left = await tidy(e);
      if (e instanceof IscError) e.message += left;
      throw e;
    }) : String(whole.id);
    res.action = 'create';
    o.onMade?.();
    for (const s of sup.supplied) o.onSecret?.(s.path, s.how);
    if (cloud) await waitForLink(target, res.id, plan.name, o.say);
    const after = await getNamed(target, `Read back source ${plan.name}`, 'source', { id: res.id });
    res.enterAfter = [...sup.missing, ...lostSecrets(needed.filter((p) => sup.supplied.some((s) => s.path === pathText(p))), after)];
  } else {
    res.id = String(current.id);
    const before = secretPaths(current, names);
    const fresh = diffPatch(asIn(sandboxFull, current), current, { names, identity: identityFields(o.dataDir), skip: (pp) => SKIP_TOP.has(String(pp[0])) || SKIP_TOP.has(pathText(pp)) });
    if (fresh.problems.length) throw new IscError(`${plan.key}: ${fresh.problems.join(' ')}`);
    const listed = o.changedFields ? fresh.ops.filter((x) => isListed(x.path, o.planned, o.changedFields!)) : fresh.ops;
    const ops = await resolveOps(listed, o.resolve);
    if (ops.length) {
      o.say?.(`Updating source ${plan.name}: ${ops.length} field${ops.length === 1 ? '' : 's'}`);
      await callNamed(target, `Update source ${plan.name}`, 'PATCH', 'source', { id: res.id }, { data: ops, headers: JSON_PATCH }).catch((e) => {
        // Name the fields sent, so a refusal can be traced to one of them.
        if (e instanceof IscError && e.status && e.status >= 400 && e.status < 500) e.message += ` Fields sent: ${ops.map((x) => `${x.op} ${x.path}`).join(', ')}.`;
        throw e;
      });
      res.action = 'update';
      res.changed = listed.length === fresh.ops.length ? fresh.changes : listed.map((x) => fieldOf(x.path).join('.'));
      const after = await getNamed(target, `Read back source ${plan.name}`, 'source', { id: res.id });
      const lost = lostSecrets(before, after);
      if (lost.length) throw new SecretLost(plan.key, lost);
    }
    // Settings this deployment added have nothing to go back to: they are taken off. One SailPoint keeps is named afterwards.
    const added = o.restoring && o.deployed ? addedSettings(o.deployed, o.planned, current, before) : [];
    if (added.length) {
      const gone = await callNamed(target, `Take off added settings of source ${plan.name}`, 'PATCH', 'source', { id: res.id }, { data: added.map((p) => ({ op: 'remove', path: pointer(p) })), headers: JSON_PATCH }).then(() => true, () => false);
      if (gone) { res.action = 'update'; res.changed = [...res.changed, ...added.map(pathText)]; }
    }
    // Fields of the source itself that were empty before and that this deployment filled are emptied again, one by one.
    if (o.restoring && o.deployed) {
      const empty = (v: unknown) => v === null || v === undefined || v === '';
      for (const f of Object.keys(o.deployed).filter((k) => !SKIP_TOP.has(k) && !VOLATILE.has(k) && k !== 'connectorAttributes' && !empty(o.deployed[k]) && o.deployed[k] !== false && empty(o.planned?.[k]) && k in current && !empty(current[k]))) {
        const send = (data: unknown[]) => callNamed(target, `Empty ${f} of source ${plan.name}`, 'PATCH', 'source', { id: res.id }, { data, headers: JSON_PATCH }).then(() => true, () => false);
        if (await send([{ op: 'replace', path: pointer([f]), value: null }]) || await send([{ op: 'remove', path: pointer([f]) }])) { res.action = 'update'; res.changed = [...res.changed, f]; }
      }
    }
    if (fresh.newSecrets.length) {
      const sup = suppliedSecretOps(fresh.newSecrets, o.typed, envNames, o.env);
      if (sup.ops.length) {
        await callNamed(target, `Set new secrets of source ${plan.name}`, 'PATCH', 'source', { id: res.id }, { data: sup.ops, headers: JSON_PATCH });
        for (const s of sup.supplied) o.onSecret?.(s.path, s.how);
      }
      res.enterAfter = sup.missing;
    }
    const replace = plan.needed.filter((n) => n.replace);
    if (replace.length) {
      const sup = suppliedSecretOps(replace.map((n) => toPath(n.path)), o.typed, envNames, o.env);
      if (sup.missing.length) throw new IscError(`${plan.key}: no value was given for ${sup.missing.join(', ')}, so the secret in the target was left as it is.`);
      o.say?.(`Replacing ${replace.length === 1 ? 'a secret' : `${replace.length} secrets`} of source ${plan.name}`);
      await callNamed(target, `Replace secrets of source ${plan.name}`, 'PATCH', 'source', { id: res.id }, { data: sup.ops.map((x) => ({ ...x, op: 'replace' })), headers: JSON_PATCH });
      for (const s of sup.supplied) o.onSecret?.(s.path, s.how);
      res.action = 'update';
      res.changed = [...res.changed, ...replace.map((n) => n.path)];
      const lost = lostSecrets(before, await getNamed(target, `Read back source ${plan.name}`, 'source', { id: res.id }));
      if (lost.length) throw new SecretLost(plan.key, lost);
    }
  }

  if (o.planned) {
    const parts = await writeSourceParts(target, res.id, plan.name, o.planned, o.say, o.restoring, res.action === 'create', o.onAttributesKept);
    if (parts.length) {
      res.changed = [...res.changed, ...parts];
      if (res.action === 'none') res.action = 'update';
    }
  }

  // Connector files of a new source go up now, before its connection is tested with them. Those of a source that is
  // there are objects of the deployment by themselves, so a deploy that has to wait half-way knows which ones went.
  for (const f of res.action === 'create' || res.enterAfter.length || o.restoring ? plan.files.filter((x) => x.upload && !o.sent?.(x.name)) : []) {
    try { await uploadConnectorFile(target, res.id, plan, f, o.fileBytes?.(f.name), o.say); } catch (e) {
      // Tried once more as an object of its own, and held back there: no reason to stop the source.
      if ((e as IscError).edgeRefusal && !o.restoring) continue;
      throw e;
    }
    o.onSent?.(f);
    res.uploaded.push(f.name);
  }

  // The connection test is the proof that the secrets work. Only when nothing is left to enter.
  if (!res.enterAfter.length && (res.action === 'create' || plan.needed.length)) res.test = await testSource(target, res.id, plan.name);
  return res;
}

const SCHEMA_FIELDS = ['nativeObjectType', 'identityAttribute', 'displayAttribute', 'hierarchyAttribute', 'includePermissions', 'features', 'configuration'];
const ATTRIBUTE_FIELDS = ['name', 'nativeName', 'type', 'description', 'isMulti', 'isEntitlement', 'isGroup'];
const picked = (v: any, fields: string[]) => Object.fromEntries(fields.filter((f) => v?.[f] !== undefined && v[f] !== null).map((f) => [f, v[f]]));
const schemaCore = (s: any) => ({
  ...picked(s, SCHEMA_FIELDS),
  attributes: (s?.attributes ?? []).map((a: any) => ({ ...picked(a, ATTRIBUTE_FIELDS), ...(a.schema?.name ? { schema: a.schema.name } : {}) })),
});
const policyCore = (p: any) => ({ ...picked(p, ['name', 'description']), fields: p?.fields ?? [] });
const inUse = (e: unknown): boolean => e instanceof IscError && e.status === 400 && /Unable to delete attributes?/i.test(e.message);
const alike = (a: unknown, b: unknown) => stable(a) === stable(b);

/**
 * A source's account and entitlement schemas, provisioning policies and correlation: SailPoint keeps each behind a call
 * of its own, so a partial update of the source doesn't carry them. Only what differs is written; a schema or policy
 * only the target has stays, except when a rollback puts the source back as it was before.
 */
export async function writeSourceParts(target: IscClient, id: string, name: string, planned: any, say?: (s: string) => void, restoring = false, made = false, onKept?: (schema: string, names: string[]) => void): Promise<string[]> {
  const done: string[] = [], later: (() => Promise<void>)[] = [];
  const schemas: any[] = Array.isArray(planned.schemas) ? planned.schemas.filter((s: any) => s?.name && Array.isArray(s.attributes)) : [];
  if (schemas.length) {
    const there = await getNamed<any[]>(target, `Read schemas of ${name}`, 'source_schemas', { id });
    const ids = new Map<string, string>(there.map((s) => [String(s.name), String(s.id)]));
    // The account schema points at the others (its groups), so it goes last.
    for (const s of [...schemas].sort((a, b) => Number(a.name === 'account') - Number(b.name === 'account'))) {
      const now = there.find((x) => x.name === s.name);
      if (now && alike(schemaCore(now), schemaCore(s))) continue;
      const attributes = s.attributes.map((a: any) => {
        const to = a.schema?.name;
        if (to && !ids.has(String(to))) throw new IscError(`SOURCE::${name}: schema ${s.name}, attribute ${a.name}: there is no schema "${to}" to point at.`);
        return { ...picked(a, ATTRIBUTE_FIELDS), schema: to ? { type: 'CONNECTOR_SCHEMA', id: ids.get(String(to)), name: to } : null };
      });
      const body: any = { ...picked(s, SCHEMA_FIELDS), name: s.name, attributes };
      say?.(`${now ? 'Updating' : 'Adding'} schema ${s.name} of source ${name}`);
      if (now) {
        const put = (b: any) => callNamed(target, `Update schema ${s.name} of ${name}`, 'PUT', 'source_schema', { id, schemaId: String(now.id) }, { data: { ...picked(now, ['id', 'created', 'modified']), ...b } });
        // SailPoint gives a new source a create policy of its own, and keeps the attributes that one uses: it is replaced first, and then the schema.
        await put(body).catch((e) => {
          if (!inUse(e)) throw e;
          later.push(async () => {
            await put(body).catch(async (e2) => {
              if (!inUse(e2)) throw e2;
              const names = new Set([...String(e2.message).matchAll(/attributes? \\?"([^"\\]+)/gi)].flatMap((m) => m[1].split(',').map((x) => x.trim().toLowerCase())));
              const stay = (now.attributes ?? []).filter((a: any) => names.has(String(a?.name).toLowerCase()) && !attributes.some((x: any) => String(x?.name).toLowerCase() === String(a?.name).toLowerCase()));
              if (!stay.length) throw e2;
              say?.(`${name}: SailPoint keeps ${stay.map((a: any) => a.name).join(', ')} in schema ${s.name}, because something else uses ${stay.length === 1 ? 'it' : 'them'}`);
              await put({ ...body, attributes: [...attributes, ...stay] });
              onKept?.(String(s.name), stay.map((a: any) => String(a.name)));
            });
          });
        });
      }
      else ids.set(String(s.name), String((await callNamed<any>(target, `Add schema ${s.name} to ${name}`, 'POST', 'source_schemas', { id }, { data: body })).data?.id));
      done.push(`schemas.${s.name}`);
    }
    for (const s of restoring ? there.filter((x) => !schemas.some((y) => y.name === x.name)) : []) {
      await callNamed(target, `Remove schema ${s.name} of ${name}`, 'DELETE', 'source_schema', { id, schemaId: String(s.id) });
      done.push(`schemas.${s.name}`);
    }
  }
  const policies: any[] = Array.isArray(planned.provisioningPolicies) ? planned.provisioningPolicies.filter((p: any) => p?.usageType) : [];
  // SailPoint gives a new source of some connectors a create policy of its own: one that wasn't planned goes again.
  if (policies.length || ((restoring || made) && Array.isArray(planned.provisioningPolicies))) {
    const there = await getNamed<any[]>(target, `Read provisioning policies of ${name}`, 'source_policies', { id });
    for (const p of policies) {
      const now = there.find((x) => x.usageType === p.usageType);
      if (now && alike(policyCore(now), policyCore(p))) continue;
      const data = { ...policyCore(p), name: p.name ?? p.usageType, usageType: p.usageType };
      say?.(`${now ? 'Updating' : 'Adding'} provisioning policy ${p.usageType} of source ${name}`);
      if (now) await callNamed(target, `Update provisioning policy ${p.usageType} of ${name}`, 'PUT', 'source_policy', { id, usageType: String(p.usageType) }, { data });
      else await callNamed(target, `Add provisioning policy ${p.usageType} to ${name}`, 'POST', 'source_policies', { id }, { data });
      done.push(`provisioningPolicies.${p.usageType}`);
    }
    for (const p of restoring || made ? there.filter((x) => x.usageType && !policies.some((y) => y.usageType === x.usageType)) : []) {
      await callNamed(target, `Remove provisioning policy ${p.usageType} of ${name}`, 'DELETE', 'source_policy', { id, usageType: String(p.usageType) });
      done.push(`provisioningPolicies.${p.usageType}`);
    }
  }
  for (const again of later) await again();
  const rows = planned.correlationConfigDetails?.attributeAssignments ?? (restoring && planned.correlationConfigDetails ? [] : null);
  if (Array.isArray(rows)) {
    const now = await getNamed<any>(target, `Read correlation of ${name}`, 'source_correlation', { id });
    const core = (list: any[]) => (list ?? []).map((a) => picked(a, ['property', 'value', 'operation', 'complex', 'ignoreCase', 'matchMode', 'filterString']));
    if (!alike(core(now?.attributeAssignments), core(rows))) {
      say?.(`Updating correlation of source ${name}`);
      await callNamed(target, `Update correlation of ${name}`, 'PUT', 'source_correlation', { id }, { data: { ...picked(now, ['id']), name: now?.name ?? planned.correlationConfigDetails.name ?? `${name} correlation`, attributeAssignments: rows } });
      done.push('correlationConfigDetails');
    }
  }
  return done;
}

/** Uploads one approved connector file, after checking its checksum against the approved one. */
export async function uploadConnectorFile(target: IscClient, sourceId: string, plan: { key: string; name: string }, f: ConnectorFilePlan,
  bytes: Buffer | null | undefined, say?: (s: string) => void): Promise<void> {
  if (!bytes) throw new IscError(`${plan.key}: the attached connector file ${f.name} is missing from the deployment.`);
  if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw new IscError(`${plan.key}: ${f.name} has changed since it was approved (its checksum differs). Plan again.`);
  const body = multipart('file', f.name, bytes);
  say?.(`Uploading connector file ${f.name} to ${plan.name}`);
  await callNamed(target, `Upload connector file ${f.name}`, 'POST', 'connector_file', { id: sourceId }, { data: body.data, headers: body.headers }).catch((e) => {
    if (e instanceof IscError && e.edgeRefusal) e.message = `The firewall in front of SailPoint refused the file ${f.name}. Add it by hand in SailPoint, on the connection settings of ${plan.name}.`;
    throw e;
  });
}

export async function testSource(target: IscClient, id: string, name: string): Promise<{ status: string; details: string }> {
  try {
    const r = (await callNamed<any>(target, `Test connection of ${name}`, 'POST', 'source_test', { id })).data;
    return { status: String(r?.status ?? 'UNKNOWN'), details: r?.details ? describe(r) : '' };
  } catch (e) {
    return { status: 'ERROR', details: (e as Error).message.slice(0, 300) };
  }
}

async function resolveOps(ops: PatchOp[], resolve: SourceWriteOptions['resolve']): Promise<PatchOp[]> {
  const out: PatchOp[] = [];
  for (const op of ops) {
    const v = op.value as any;
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.name === 'string' && typeof v.type === 'string' && Object.keys(v).every((k) => ['type', 'id', 'name'].includes(k))) {
      const r = await resolve(v);
      if (r === null) throw new IscError(`${op.path}: ${v.type} "${v.name}" isn't in the target.`);
      out.push({ ...op, value: r });
    } else if (v && typeof v === 'object') {
      const copy = structuredClone(v);
      const problems = await translateRefs(Array.isArray(copy) ? { list: copy } : copy, resolve);
      if (problems.length) throw new IscError(`${op.path}: ${problems.join(' ')}`);
      out.push({ ...op, value: copy });
    } else out.push(op);
  }
  return out;
}

// --------------------------------------------------------------------------------------- import route

/** The import file's copy of a source without the lists that hold secrets in the target, so the target keeps them. */
export function prepareImportItem(item: SpItem, targetFull: any | null, names: Set<string>): { item: SpItem; stripped: string[] } {
  const copy = structuredClone(item);
  const stripped: string[] = [];
  if (targetFull && copy.object) {
    // A file written by hand may not say the type. The import takes that for another one, which it never allows.
    if (copy.object.type === undefined && targetFull.type) copy.object.type = targetFull.type;
    for (const lp of secretLists(targetFull, new Set([...names, ...declaredSecretNames(targetFull)]))) {
      if (getAt(copy.object, lp) !== undefined) { deleteAt(copy.object, lp); stripped.push(pathText(lp)); }
    }
  }
  return { item: copy, stripped };
}

/** After an import that left the secret-holding lists out: the in-list changes, patched by path. */
export async function patchKeptLists(target: IscClient, sandboxFull: any, plan: SourcePlan, before: Path[], o: SourceWriteOptions): Promise<string[]> {
  const names = new Set([...secretNames(o.dataDir), ...declaredSecretNames(sandboxFull)]);
  const current = await readSource(target, plan.name, o.dataDir);
  if (!current) throw new IscError(`${plan.key} isn't in the target after the import.`);
  const lost = lostSecrets(before, current);
  if (lost.length) throw new SecretLost(plan.key, lost);
  const wanted = new Set(plan.strippedLists);
  const fresh = diffPatch(sandboxFull, current, { names, identity: identityFields(o.dataDir) });
  const ops = fresh.ops.filter((op) => [...wanted].some((l) => op.path.startsWith(`/${l.replace(/\[(\d+)\]/g, '/$1').replace(/\./g, '/')}/`)));
  if (ops.length) {
    await callNamed(target, `Update lists of source ${plan.name}`, 'PATCH', 'source', { id: String(current.id) }, { data: ops, headers: JSON_PATCH });
    const after = await getNamed(target, `Read back source ${plan.name}`, 'source', { id: String(current.id) });
    const lost2 = lostSecrets(before, after);
    if (lost2.length) throw new SecretLost(plan.key, lost2);
  }
  return ops.map((o2) => o2.path);
}

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const listOf = (v: unknown): string[] => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Takes connector files off a source, for a rollback: SailPoint keeps the upload but the source no longer uses it, so a
 * later deployment sends it again. Returns once the source's list doesn't name them.
 */
export async function detachFiles(target: IscClient, source: string, names: string[], dataDir: string): Promise<void> {
  const now = await readSource(target, source, dataDir);
  if (!now) return;
  const gone = new Set(names);
  const listed = listOf(now.connectorAttributes?.connector_files);
  const left = listed.filter((n) => !gone.has(n));
  if (left.length !== listed.length) {
    await callNamed(target, `Take connector files off source ${source}`, 'PATCH', 'source', { id: String(now.id) },
      { data: [{ op: 'replace', path: '/connectorAttributes/connector_files', value: left.join(',') }], headers: JSON_PATCH });
    const after = listOf((await readSource(target, source, dataDir))?.connectorAttributes?.connector_files).filter((n) => gone.has(n));
    if (after.length) throw new IscError(`SailPoint still lists ${after.join(', ')} on source ${source}. Remove ${after.length === 1 ? 'it' : 'them'} there.`);
  }
  const f = join(dataDir, 'connector-files.json');
  if (!existsSync(f)) return;
  const all = JSON.parse(readFileSync(f, 'utf8'));
  for (const n of names) delete all?.[target.tenantName]?.[source]?.[n];
  writeFileSync(f, JSON.stringify(all, null, 2));
}

/** Checksums this app uploaded per tenant, source and file, to upload only new or changed files next time. */
export function uploadedFiles(dataDir: string, tenant: string, source: string): Record<string, string> {
  const f = join(dataDir, 'connector-files.json');
  if (!existsSync(f)) return {};
  try { return JSON.parse(readFileSync(f, 'utf8'))?.[tenant]?.[source] ?? {}; } catch { return {}; }
}

export function recordUploaded(dataDir: string, tenant: string, source: string, files: { name: string; sha256: string }[]): void {
  const f = join(dataDir, 'connector-files.json');
  let all: any = {};
  try { all = JSON.parse(readFileSync(f, 'utf8')); } catch { /* new */ }
  for (const x of files) ((all[tenant] ??= {})[source] ??= {})[x.name] = x.sha256;
  makeDir(dataDir);
  writeAtomic(f, JSON.stringify(all, null, 2));
}

/**
 * Which package each version of a custom connector was, as far as the app sent it. Kept for one connector by its id: one of the same name
 * made later starts anew. Without a checksum, another version is in use.
 */
export function connectorSent(dataDir: string, tenant: string, name: string, id: string, version: number | null, sha256?: string): void {
  const f = join(dataDir, 'connector-files.json'), key = `connector ${name}`;
  let all: any = {};
  try { all = JSON.parse(readFileSync(f, 'utf8')); } catch { /* new */ }
  const was = all[tenant]?.[key] ?? {}, e: Record<string, string> = was.id === id ? was : { id };
  if (sha256 && version) e[`version ${version}`] = sha256;
  e.connector = sha256 ?? e[`version ${version}`] ?? '';
  (all[tenant] ??= {})[key] = e;
  makeDir(dataDir);
  writeAtomic(f, JSON.stringify(all, null, 2));
}
/** The version of a custom connector that is this very package, sent by the app before; null when there is none. */
export function versionOfPackage(dataDir: string, tenant: string, name: string, id: string, sha256: string): number | null {
  const e = uploadedFiles(dataDir, tenant, `connector ${name}`);
  const k = e.id === id ? Object.entries(e).find(([n, v]) => n.startsWith('version ') && v === sha256) : undefined;
  return k ? Number(k[0].slice('version '.length)) : null;
}
