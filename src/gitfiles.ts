/**
 * One object as a file in Git, and back. The file holds what SailPoint exports, plus what an export leaves out and a
 * deploy needs later, so a deployment can be made from the files alone:
 *
 * - `id`: the object's id in the tenant it was exported from. Never sent as the target's id.
 * - `references`: names for the ids the object holds as plain text (a workflow's form, a role's approval group), since
 *   an id means nothing in another tenant.
 * - `api`: for a source, the copy SailPoint's API returns, which holds fields the export leaves out. To change a
 *   source, change `object`: it is laid over this copy.
 *
 * A secret is never written. In its place stands ${secret:NAME}, and the deploy reads NAME from the environment
 * variable ISCDM_SECRET_NAME. Only variables with that prefix can be read, so a file in the repository can't ask for
 * the app's own credentials.
 */
import { parseBig } from './bignumbers';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { EXPORT_REF_TYPES } from './analysis';
import { IscError } from './client';
import { AppliedSubstitution } from './governance';
import { TenantValue } from './extras';
import { Path, VOLATILE, declaredSecretNames, deleteAt, getAt, looksSecret, pathText, secretPaths, setAt } from './secrets';
import { SECRET_PREFIX, secretPart } from './secretvars';
import { ExportDoc, SpItem, isRunState, keyOf, placeStates, withoutHistory } from './spconfig';
import { isConnectorSource } from './connectorbuild';
import { rewrite, typedValue, valueFor, wrongKind } from './tenantvalues';

export { SECRET_PREFIX };
const MASK = '********';
/** Fields of a source that SailPoint's API has and its export leaves out. */
const API_ONLY = ['connector', 'connectorId', 'connectorName', 'connectorImplementationId', 'connectionType', 'authoritative', 'category', 'credentialProviderEnabled'];
const TOKEN = /^\$\{secret:([A-Z][A-Z0-9_]{0,99})\}$/;
const ANY_TOKEN = /\$\{\s*secrets?\s*[:.=]/i;
/** An id as SailPoint gives them. */
const ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32})$/i;
const PLACEHOLDER = /^%%([A-Z][A-Z0-9_]*)(?::(number|boolean|json))?%%$/;
const INSIDE = /%%([A-Z][A-Z0-9_]*)%%/g;
/** Meant as a placeholder and not written as one: small letters, a space, a dash, a word after the colon, or one % at an end. */
const NEARLY = /%%?\s*([A-Za-z][\w.-]{0,63}(?::[\w.-]*)?)\s*%%?/g;
/** Placeholders that would reach the tenant as they stand. A % sign in ordinary text is none. */
function nearly(s: string): string[] {
  if (!s.includes('%%')) return [];
  const found = [...s.matchAll(NEARLY)].filter((m) => m[0].startsWith('%%') || m[0].endsWith('%%')).map((m) => m[0]);
  // Opened and never closed.
  for (const m of s.matchAll(/%%([A-Z][A-Z0-9_]{2,})(?![A-Z0-9_%:])/g)) if (!found.some((x) => x.includes(m[1]))) found.push(m[0]);
  return [...new Set(found)];
}
const ID_TEXT = /[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export interface Reference { id: string; type: string; name: string; /** Of an entitlement. */ source?: string }

/** Where a bundle's files came from. Part of the bundle, so an approval covers one commit. */
export interface GitOrigin { repository: string; ref: string; commit: string; folder: string }

/** What an object read from Git carries besides the export's own fields. */
export interface GitItem extends SpItem {
  references?: Reference[];
  /** A source as SailPoint's API returned it, secrets masked. */
  api?: Record<string, any>;
  /** Secret field (path in the object) to the name of the variable that holds it. */
  secretVars?: Record<string, string>;
}

export const isRefType = (t: unknown): t is string => typeof t === 'string' && (!!EXPORT_REF_TYPES[t] || ['IDENTITY', 'ENTITLEMENT', 'CLUSTER', 'SEGMENT'].includes(t));

const plainId = (id: string) => id.replace(/-/g, '').toLowerCase();

/** The names of the ids in a tenant's configuration: its objects, and everything they point to by id and name. */
export function idIndex(objects: SpItem[], more: Reference[] = []): Map<string, Reference> {
  const out = new Map<string, Reference>();
  const add = (r: Reference) => { if (r.id && r.name && !out.has(plainId(r.id))) out.set(plainId(r.id), r); };
  for (const o of objects) if (isRefType(o.self?.type) && o.self?.id && o.self.name) add({ id: String(o.self.id), type: o.self.type, name: String(o.self.name) });
  more.forEach(add);
  const walk = (n: any): void => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    if (isRefType(n.type) && typeof n.id === 'string' && typeof n.name === 'string') add({ id: n.id, type: n.type, name: n.name });
    Object.values(n).forEach(walk);
  };
  objects.forEach((o) => walk(o.object));
  return out;
}

/**
 * Leaves out what a tenant changes by itself: ids, dates and status of the object and of what it points to, and a
 * source's aggregation bookmarks. An id anywhere else is part of the configuration (a form's fields have them) and stays.
 */
export function withoutVolatile(v: unknown): unknown {
  const walk = (n: any, top: boolean): unknown => {
    if (Array.isArray(n)) return n.map((x) => walk(x, false));
    if (!n || typeof n !== 'object') return n;
    const ref = isRefType(n.type) && typeof n.name === 'string';
    return Object.fromEntries(Object.entries(n)
      .filter(([k]) => !isRunState(k) && !(top && VOLATILE.has(k)) && !(ref && k === 'id'))
      .map(([k, x]) => [k, walk(x, top && k === 'connectorAttributes')]));
  };
  return walk(v, true);
}

const varName = (name: string, p: Path): string => secretPart(name, pathText(p));

/** The types a deploy can hand a secret to. A new secret in a workflow step is entered in SailPoint. */
const TAKES_SECRETS = new Set(['SOURCE', 'SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION']);

/** Puts a token where every secret is (masked, or a field the object names as secret). */
export function tokenize(obj: unknown, type: string, name: string, extraNames: Set<string>): unknown {
  if (!TAKES_SECRETS.has(type)) return obj;
  const copy = structuredClone(obj);
  for (const p of secretPaths(copy, new Set([...declaredSecretNames(copy), ...extraNames]))) {
    const v = getAt(copy, p);
    if (typeof v === 'string' && !TOKEN.test(v) && !PLACEHOLDER.test(v)) setAt(copy, p, `\${secret:${varName(name, p)}}`);
  }
  return copy;
}

export const isSecretToken = (v: unknown): boolean => typeof v === 'string' && TOKEN.test(v);

/** The ids an object holds as plain text, with the names they have in the tenant. */
export function referencesIn(parts: unknown[], own: string, index: Map<string, Reference>): Reference[] {
  const out = new Map<string, Reference>();
  const look = (id: string) => {
    const r = index.get(plainId(id));
    if (r && plainId(id) !== plainId(own)) out.set(plainId(id), r);
  };
  const walk = (n: unknown): void => {
    if (typeof n === 'string') { look(n); for (const m of n.matchAll(ID_TEXT)) look(m[0]); }
    else if (n && typeof n === 'object') Object.values(n).forEach(walk);
  };
  walk(parts);
  return [...out.values()].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

// -------------------------------------------------------------------------------------------- reading

/** An id for an object written by hand, the same each time. */
function madeUpId(key: string): string {
  const h = createHash('sha256').update(key.toLowerCase()).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

const MAY_BE_SECRET = /pass|secret|token|key|credential|authorization/i;

/** Takes the tokens out of an object: a mask in their place, and which variable each one is read from. */
function readTokens(obj: any, names: Set<string>, where: string, vars: Record<string, string>): void {
  const declared = new Set([...names].map((n) => n.split('.').pop()!));
  const walk = (n: any, p: Path): void => {
    if (typeof n === 'string') {
      const m = TOKEN.exec(n);
      if (!m) {
        if (ANY_TOKEN.test(n)) throw new IscError(`${where}: ${pathText(p)} holds a secret token inside other text. A token must be the whole value, as \${secret:NAME} with capitals, digits and underscores.`);
        return;
      }
      const leaf = String([...p].reverse().find((k) => typeof k === 'string') ?? '');
      if (!declared.has(leaf) && !MAY_BE_SECRET.test(leaf)) throw new IscError(`${where}: ${pathText(p)} is not a secret field, so a secret can't be put there.`);
      vars[pathText(p)] = m[1];
      setAt(obj, p, MASK);
    } else if (Array.isArray(n)) n.forEach((x, i) => walk(x, [...p, i]));
    else if (n && typeof n === 'object') for (const [k, x] of Object.entries(n)) walk(x, [...p, k]);
  };
  walk(obj, []);
}

const toPath = (t: string): Path => t.split(/\.|\[(\d+)\]/).filter((x) => x !== undefined && x !== '').map((x) => (/^\d+$/.test(x) ? Number(x) : x));

/** Whether a value has more levels than this, looked at without going down into it by function calls. */
function deeper(v: unknown, levels: number): boolean {
  let now: unknown[] = [v];
  for (let i = 0; now.length; i++) {
    if (i > levels) return true;
    now = now.flatMap((x) => (x && typeof x === 'object' ? Object.values(x) : []));
  }
  return false;
}

/** Fields that SailPoint always writes as a list, and where: in the object itself, or in the entries of another list of it. */
const LISTS = new Set(['entitlements', 'accessProfiles', 'segments', 'approvalSchemes', 'accessProfileIds', 'accountActions', 'attributeTransforms', 'schemas', 'provisioningPolicies', 'features',
  'formInput', 'formElements', 'formConditions', 'usedBy', 'managedAttributeSources', 'emailRecipients', 'attributeAssignments']);
/** The first list field that holds something else. A placeholder may stand for a list. */
function notAList(object: Record<string, any>): string | null {
  const look = (o: any, at: string, depth: number): string | null => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    for (const [k, v] of Object.entries(o)) {
      if (v === null || v === undefined) continue;
      if (LISTS.has(k) && !Array.isArray(v) && !(typeof v === 'string' && v.includes('%%'))) return `${at}${k}`;
      if (depth && ['accessRequestConfig', 'revocationRequestConfig', 'identityAttributeConfig'].includes(k)) { const x = look(v, `${at}${k}.`, 0); if (x) return x; }
    }
    return null;
  };
  return look(object, '', 1);
}

/** One file back into an object. `where` names the file in messages. */
export function fromFile(text: string, where: string, extraNames: Set<string> = new Set(), code?: (name: string) => string): GitItem {
  let f: any;
  // Some Windows editors put an invisible mark at the start of a file.
  try { f = parseBig(text.replace(/^\uFEFF/, '')); } catch (e) { throw new IscError(`${where} isn't valid JSON: ${(e as Error).message}`); }
  if (deeper(f, 200)) throw new IscError(`${where} is nested more than 200 levels deep. No object of SailPoint is.`);
  if (!f || typeof f !== 'object' || !/^[A-Z][A-Z_]{1,60}$/.test(String(f.type ?? '')) || typeof f.name !== 'string' || !f.name.trim() || !f.object || typeof f.object !== 'object' || Array.isArray(f.object)) {
    throw new IscError(`${where} needs "type", "name" and "object".`);
  }
  const odd = ['TRANSFORM', 'WORKFLOW'].includes(f.type) ? null : notAList(f.object);
  if (odd) throw new IscError(`${where}: "${odd}" has to be a list, in square brackets.`);
  const steps = f.type === 'WORKFLOW' ? f.object.definition?.steps : null;
  const step = steps && typeof steps === 'object' ? Object.keys(steps).find((k) => !steps[k] || typeof steps[k] !== 'object') : undefined;
  if (step !== undefined) throw new IscError(`${where}: the step "${step}" is empty.`);
  const key = `${f.type}::${f.name}`;
  // A workflow that somebody starts by hand names itself in its trigger. Without an id in the file, that is its id: the target's own takes its place.
  const named = f.type === 'WORKFLOW' ? /workflowid\s*==\s*['"]([0-9a-f-]{32,36})['"]/i.exec(JSON.stringify(f.object.trigger ?? null).replace(/\\"/g, '"'))?.[1] : undefined;
  // Taken from the API or a download, the object holds its id itself.
  const inside = typeof f.object.id === 'string' && ID.test(f.object.id) ? f.object.id : undefined;
  const id = typeof f.id === 'string' && f.id ? f.id : named ?? inside ?? madeUpId(key);
  const references: Reference[] = (Array.isArray(f.references) ? f.references : [])
    .filter((r: any) => typeof r?.id === 'string' && r.id && typeof r?.type === 'string' && typeof r?.name === 'string')
    .map((r: any) => ({ id: r.id, type: r.type, name: r.name }));
  const object = structuredClone(f.object);
  if (f.code !== undefined) {
    if (f.type !== 'CONNECTOR_RULE' || !code) throw new IscError(`${where}: "code" is only for a connector rule, whose code is in a file beside it.`);
    object.sourceCode = { ...(object.sourceCode ?? {}), script: code(String(f.code)) };
  }
  let api = f.api && typeof f.api === 'object' ? structuredClone(f.api) : undefined;
  const vars: Record<string, string> = {};
  if (!TAKES_SECRETS.has(f.type) && ANY_TOKEN.test(JSON.stringify([object, api]))) throw new IscError(`${where} holds a secret token. Only sources, service desk integrations and event trigger subscriptions can be given a secret by a deploy; for a workflow, enter it in SailPoint.`);
  const names = new Set([...extraNames, ...declaredSecretNames(object), ...declaredSecretNames(api)]);
  if (api) readTokens(api, names, where, vars);
  const typed: Record<string, string> = {};
  readTokens(object, names, where, typed);
  if (f.type === 'SOURCE') {
    // Exports hold no secrets, so a token written into `object` belongs to the API's copy; there it wins.
    if (!api && Object.keys(typed).length) api = structuredClone(object);
    for (const p of Object.keys(typed)) {
      deleteAt(object, toPath(p));
      setAt(api, toPath(p), MASK);
    }
  }
  if (f.type === 'SOURCE' && API_ONLY.some((k) => object[k] !== undefined)) {
    // Copied from the API's answer: an export doesn't have these fields, so compared with one they would always differ.
    if (!api) api = structuredClone(object);
    for (const k of API_ONLY) if (object[k] !== undefined) { api[k] ??= object[k]; delete object[k]; }
  }
  Object.assign(vars, typed);
  // Every reference gets an id, as SailPoint's import expects; it resolves them by name.
  const walk = (n: any): void => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    if (isRefType(n.type) && typeof n.name === 'string' && n.name && n.id === undefined && n !== object) {
      n.id = references.find((r) => r.type === n.type && r.name === n.name)?.id ?? madeUpId(`${n.type}::${n.name}`);
    }
    Object.values(n).forEach(walk);
  };
  walk(object);
  object.id ??= id;
  object.name ??= f.name;
  return withoutHistory(placeStates([{
    version: 1, self: { type: f.type, id, name: f.name }, object,
    ...(f.jwsHeader ? { jwsHeader: f.jwsHeader } : {}), ...(f.jwsSignature ? { jwsSignature: f.jwsSignature } : {}),
    ...(references.length ? { references } : {}), ...(api ? { api } : {}), ...(Object.keys(vars).length ? { secretVars: vars } : {}),
  }])[0]) as GitItem;
}

/** A connector rule's code, from the file beside it. */
export function readCode(folder: string, name: string, where: string): string {
  if (!/^[^/\\\0]+\.(?:bsh|ps1)$/.test(name)) throw new IscError(`${where}: "code" must name a .bsh or .ps1 file in the same folder.`);
  const at = join(folder, name);
  if (!existsSync(at) || !lstatSync(at).isFile() || lstatSync(at).size > MAX_BYTES) throw new IscError(`${where}: its code file ${name} is missing or isn't an ordinary file.`);
  return readFileSync(at, 'utf8');
}

/** Folders that hold a source's connector files and finished custom connectors, not objects. */
export const FILE_FOLDERS = { source: 'connector-files', connector: 'custom-connectors', logo: 'branding-logos' } as const;

/** source: a custom connector kept as its source folder, to be built, instead of a finished .zip. */
export interface RepoFile { kind: 'connector-file' | 'custom-connector' | 'logo'; owner: string; name: string; path: string; source?: boolean }

/** The connector files in the folder: connector-files/<source>/<file> and custom-connectors/<connector>/<file>.zip or its source, branding-logos/<branding>/<tenant or default>.png. */
export function repoFiles(folder: string): RepoFile[] {
  const out: RepoFile[] = [];
  for (const [kind, dir] of [['connector-file', FILE_FOLDERS.source], ['custom-connector', FILE_FOLDERS.connector], ['logo', FILE_FOLDERS.logo]] as const) {
    const root = join(folder, dir);
    if (!existsSync(root) || !lstatSync(root).isDirectory()) continue;
    for (const owner of readdirSync(root).sort()) {
      if (owner.startsWith('.') || !lstatSync(join(root, owner)).isDirectory()) continue;
      if (kind === 'custom-connector' && isConnectorSource(join(root, owner))) { out.push({ kind, owner, name: `${owner}.zip`, path: join(root, owner), source: true }); continue; }
      const names = readdirSync(join(root, owner)).filter((n) => !n.startsWith('.')).sort();
      if (kind === 'custom-connector' && names.length > 1) throw new IscError(`${dir}/${owner} holds more than one file. Keep the finished .zip only, or the source folder of the connector with its connector-spec.json, package.json and package-lock.json.`);
      if (kind === 'logo' && names.some((n) => !/\.png$/i.test(n))) throw new IscError(`${dir}/${owner} may hold .png files only, named after the tenant they are for, or default.png.`);
      for (const name of names) {
        const st = lstatSync(join(root, owner, name));
        if (!st.isFile() || st.size > 200 * 1024 * 1024) throw new IscError(`${dir}/${owner}/${name} isn't an ordinary file, or is over 200 MB.`);
        out.push({ kind, owner, name, path: join(root, owner, name) });
      }
    }
  }
  return out;
}

const MAX_FILES = 20_000;
const MAX_BYTES = 20 * 1024 * 1024;

/**
 * Files written at different times, or by hand, can give one object several ids: its own file has one, the file of an object that uses it
 * another. SailPoint's import looks for ids, so every mention of an object that has a file here gets the id of that file. The name decides.
 */
export function sameIds(objects: GitItem[]): GitItem[] {
  const own = new Map(objects.map((o) => [keyOf(o), String(o.self?.id ?? '')]));
  const taken = new Set([...own.values()].map(plainId));
  return objects.map((it) => {
    const swap = new Map<string, string>();
    const meant = (type: string, name: string, id: unknown): string | undefined => {
      const now = own.get(`${type}::${name}`);
      if (!now || typeof id !== 'string' || !id || plainId(id) === plainId(now)) return undefined;
      // An id that another object here has is changed only where the name stands beside it.
      if (!taken.has(plainId(id))) swap.set(plainId(id), now);
      return now;
    };
    const walk = (n: any, top = false): any => {
      if (Array.isArray(n)) return n.map((x) => walk(x));
      if (!n || typeof n !== 'object') return n;
      const out: Record<string, any> = Object.fromEntries(Object.entries(n).map(([k, x]) => [k, walk(x)]));
      if (!top && isRefType(n.type) && typeof n.name === 'string') out.id = meant(n.type, n.name, n.id) ?? n.id;
      if (typeof n.sourceName === 'string' && n.sourceId) out.sourceId = meant('SOURCE', n.sourceName, n.sourceId) ?? n.sourceId;
      if (out.id === undefined) delete out.id;
      return out;
    };
    const references = it.references?.map((r) => ({ ...r, id: meant(r.type, r.name, r.id) ?? r.id }));
    const object = walk(it.object, true), api = it.api ? walk(it.api, true) : undefined;
    if (!swap.size && !references && JSON.stringify(object) === JSON.stringify(it.object)) return it;
    // Ids that stand alone in a text: the form of a workflow's step, the group of an approval, and the source a service desk's catalog item is listed under.
    const text = (v: any): any => (typeof v === 'string' ? (v.length < 32 ? v : v.replace(/\b(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32})\b/gi, (id) => swap.get(plainId(id)) ?? id))
      : Array.isArray(v) ? v.map(text) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), text(x)])) : v);
    return { ...it, object: text(object), ...(api ? { api: text(api) } : {}), ...(references ? { references } : {}) } as GitItem;
  });
}

/**
 * Objects name each other by their id alone in many places: the form a workflow shows, a workflow another one starts, the group that approves a
 * request, the access profiles of a lifecycle state. When that object has a file here with that id, its name is put beside it. Only then is it
 * made first, and does its id in the target take the place of this one.
 */
function withNamesOfIds(objects: GitItem[]): GitItem[] {
  const by = new Map(objects.filter((o) => o.self?.id && o.self.name && o.self.type && isRefType(String(o.self.type))).map((o) => [plainId(String(o.self!.id)), { type: String(o.self!.type), name: String(o.self!.name) }]));
  return objects.map((it) => {
    const own = new Set([it.self?.id, (it.object as any)?.id, ...(it.references ?? []).map((r) => r.id)].filter(Boolean).map(plainId)), found = new Map<string, { id: string; type: string; name: string }>();
    const walk = (v: any, k: string): void => {
      if (typeof v === 'string') {
        if (v.length < 32 || k === 'paramID' || /\$\.secrets\./.test(v)) return;
        for (const [id] of v.matchAll(ID_TEXT)) { const x = own.has(plainId(id)) ? undefined : by.get(plainId(id)); if (x) found.set(plainId(id), { id, ...x }); }
      } else if (Array.isArray(v)) v.forEach((x) => walk(x, k));
      // One with its name beside it is found by that.
      else if (v && typeof v === 'object') for (const [n, x] of Object.entries(v)) if (!(n === 'id' && typeof v.name === 'string' && v.name) && !(n === 'sourceId' && v.sourceName)) walk(x, n);
    };
    walk(it.object, '');
    return found.size ? { ...it, references: [...(it.references ?? []), ...found.values()] } : it;
  });
}

/** Every object file under a folder (one folder per type), as one bundle. */
export function readFolder(folder: string, extraNames?: Set<string>): ExportDoc {
  if (!existsSync(folder) || !lstatSync(folder).isDirectory()) throw new IscError('There is no such folder in the repository at that commit.');
  const objects: GitItem[] = [];
  const from = new Map<string, string>();
  for (const dir of readdirSync(folder).sort()) {
    if (dir.startsWith('.') || Object.values(FILE_FOLDERS).includes(dir as never) || !lstatSync(join(folder, dir)).isDirectory()) continue;
    for (const name of readdirSync(join(folder, dir)).sort()) {
      if (!name.toLowerCase().endsWith('.json')) continue;
      const rel = `${dir}/${name}`;
      const st = lstatSync(join(folder, dir, name));
      if (!st.isFile()) throw new IscError(`${rel} isn't an ordinary file.`);
      if (st.size > MAX_BYTES) throw new IscError(`${rel} is larger than 20 MB.`);
      if (objects.length >= MAX_FILES) throw new IscError(`The folder holds more than ${MAX_FILES} files.`);
      const it = fromFile(readFileSync(join(folder, dir, name), 'utf8'), rel, extraNames, (code) => readCode(join(folder, dir), code, rel));
      const other = from.get(keyOf(it).toLowerCase());
      if (other) throw new IscError(`${rel} and ${other} hold the same object, ${keyOf(it)}. Keep one of them.`);
      from.set(keyOf(it).toLowerCase(), rel);
      objects.push(it);
    }
  }
  if (!objects.length) throw new IscError('There are no object files in that folder. Each is <type>/<name>.json, as Export to Git writes them.');
  return { version: 1, objects: sameIds(withNamesOfIds(objects)) } as unknown as ExportDoc;
}

export const originOf = (b: ExportDoc | null | undefined): GitOrigin | null => ((b as any)?.git as GitOrigin | undefined) ?? null;

/** What a placeholder for a list stands for inside a list. */
class Entries extends Array<unknown> {}
const spliced = (v: any): any => (Array.isArray(v) ? v.flatMap((x) => (x instanceof Entries ? [...x] : [spliced(x)])) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, spliced(x)])) : v);

/** Fills the %%NAME%% placeholders of a bundle read from Git with the target's values. */
export function fillPlaceholders(bundle: ExportDoc, values: TenantValue[], target: string[], on = values.length > 0): { bundle: ExportDoc; applied: AppliedSubstitution[]; missing: string[] } {
  const applied: AppliedSubstitution[] = [];
  const missing = new Set<string>();
  const where = target[target.length - 1];
  const empty = new Map<string, { key: string; name: string; at: Set<string>; known: boolean }>();
  const objects = bundle.objects.map((it) => {
    const key = keyOf(it);
    const lookUp = (name: string, p: Path): string | undefined => {
      const v = values.find((x) => x.name === name);
      const to = v ? valueFor(v, target) : undefined;
      if (to === undefined) { const e = empty.get(`${key}|${name}`) ?? { key, name, at: new Set<string>(), known: !!v }; e.at.add(pathText(p)); empty.set(`${key}|${name}`, e); }
      return to;
    };
    const fill = (s: string, p: Path): unknown => {
      const m = PLACEHOLDER.exec(s);
      if (m) {
        const to = lookUp(m[1], p);
        if (to === undefined) return undefined;
        const kind = (m[2] ?? 'text') as 'text' | 'number' | 'boolean' | 'json';
        const typed = typedValue(kind, to);
        if (typed === undefined) { missing.add(wrongKind(m[1], key, p, kind, where)); return undefined; }
        applied.push({ key, path: pathText(p), from: s, to, value: m[1] });
        // A list in the place of one entry of a list: its entries go in there.
        if (Array.isArray(typed) && typeof p[p.length - 1] === 'number') return Entries.from(typed);
        return typed;
      }
      let changed = false;
      const out = s.replace(INSIDE, (all, name: string) => {
        const to = lookUp(name, p);
        if (to === undefined) return all;
        changed = true;
        applied.push({ key, path: pathText(p), from: all, to, value: name });
        return to;
      });
      return changed ? out : undefined;
    };
    const g = it as GitItem;
    if (/%%/.test(String(it.self?.name ?? ''))) missing.add(`${key}: a placeholder can't stand in the name of an object. The name is how the object is found in every tenant: write it out.`);
    const object = spliced(rewrite(it.object, fill)) as Record<string, any>;
    // What is left over would be deployed as it stands: one written wrongly, or one inside a value.
    const said = new Set([...[...empty.values()].filter((e) => e.key === key).map((e) => e.name), ...[...missing].filter((x) => x.includes(`${key} (`)).map((x) => (/placeholder (\w+)/.exec(x) ?? /^(\w+) stands for/.exec(x))?.[1] ?? '')]);
    const look = (v: unknown, p: Path): void => {
      if (typeof v === 'string') {
        for (const t of nearly(v)) {
          const name = /[A-Za-z][\w.-]*/.exec(t)?.[0] ?? t;
          if (said.has(name)) continue;
          const from = applied.find((a) => a.key === key && a.path === pathText(p) && a.to.includes(t));
          missing.add(from ? `${key} (${pathText(p)}): the value of the placeholder ${from.value} holds ${t}, which is not filled in there. Give the value itself.`
            : `${key} (${pathText(p)}) holds ${t}, which is not a placeholder as it is written, so it would reach ${where} as it stands. ${/%%[A-Z][A-Z0-9_]*:/.test(t) ? 'After the colon stands number, boolean or json.' : 'A placeholder is %%NAME%%: capitals, digits and underscores between two % signs on each side.'}`);
        }
      } else if (Array.isArray(v)) v.forEach((x, i) => look(x, [...p, i]));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) look(x, [...p, k]);
    };
    look(object, []);
    const seen = applied.length;
    const api = g.api ? rewrite(g.api, fill) as Record<string, any> : undefined;
    applied.length = seen; // the API's copy holds the same values again
    return { ...it, object, ...(api ? { api } : {}) } as SpItem;
  });
  // One line for each placeholder of an object, however many of its fields use it.
  const lacking = [...empty.values()].map(({ key, name, at, known }) => {
    const p = [...at], many = p.length > 1;
    return `${key}${many ? '' : ` (${p[0]})`} holds the placeholder ${name}${many ? ` in ${p.length} places (${p.slice(0, 3).join(', ')}${p.length > 3 ? ` and ${p.length - 3} more` : ''})` : ''}, which has no value for ${where}. ${known ? 'Add it' : 'Add the placeholder'} under Settings, Values per tenant${known || on ? '' : ', and switch on "Values per tenant" under Features'}. For files in Git, a line %%${name}%%=value in config/<tenant>.target.properties does the same.`;
  });
  return { bundle: { ...bundle, objects }, applied, missing: [...lacking, ...missing] };
}

/** The environment variables that supply an object's secrets, by field. */
export function secretEnvOf(it: SpItem): Record<string, string> {
  return Object.fromEntries(Object.entries((it as GitItem).secretVars ?? {}).map(([p, n]) => [p, `${SECRET_PREFIX}${n}`]));
}

/** What SailPoint is sent: the export's own fields only. */
export function plainItem(it: SpItem): SpItem {
  const { references, api, secretVars, ...rest } = it as GitItem;
  void references; void api; void secretVars;
  return rest;
}

/** A value that must not reach a file: looks like a secret, and isn't a token or an empty field. */
export const mustBlank = (key: string, v: string): boolean => !TOKEN.test(v) && looksSecret(key, v);
