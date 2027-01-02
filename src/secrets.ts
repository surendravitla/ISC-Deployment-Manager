/**
 * Secret-safe writes. SailPoint reads secrets back as eight asterisks and leaves them out of exports, a full
 * update without them wipes them, and an import replaces any list in its file, secrets inside it included. So:
 *
 * - A secret is any value that reads back masked, at any depth, plus every name the source lists in
 *   connectorAttributes.encrypted. Nothing here depends on the connector type.
 * - Changes are sent as partial updates of the changed fields. A secret field is never sent, and a list that
 *   holds a secret is never replaced: its entries are matched by an identifying field and patched by path.
 * - After a write, the object is read back and every secret that was there before must still be there.
 */

export type Path = (string | number)[];
export interface PatchOp { op: 'add' | 'replace' | 'remove'; path: string; value?: unknown }

export const MASK_RE = /^\*{8}$/;
export const isMasked = (v: unknown): boolean => typeof v === 'string' && MASK_RE.test(v);

/** Fields that change by themselves in a tenant and never count as a change (rules file can add more). */
export const VOLATILE = new Set([
  'id', 'created', 'modified', 'healthy', 'status', 'since', 'sourceConnected', 'cloudCacheUpdate', 'hasFullAggregationCompleted',
  'connectorFileUploadHistory', 'cloudExternalId', 'slpt-source-diagnostics', 'deltaAggregation', 'accountDeltaToken', 'groupDeltaToken',
  'groupMembershipDeltaToken', 'lastAggregationDate_account', 'lastAggregationDate_group', 'lastAggregationDate_role',
  'spConnectorInstanceId', 'spConnectorSpecId', 'modifiedBy', 'createdBy', 'identityCount',
  // A delimited file source's last uploaded file (name, storage key, time): each tenant's own upload.
  'accountsFile',
]);

/** Fields that identify an entry of a list, in order of preference (rules file can replace them). */
export const IDENTITY_FIELDS = ['domainDN', 'forestName', 'name', 'technicalName', 'key', 'host', 'url', 'id'];

export const pathText = (p: Path): string => p.reduce<string>((s, k) => (typeof k === 'number' ? `${s}[${k}]` : s ? `${s}.${k}` : String(k)), '');
export const pointer = (p: Path): string => '/' + p.map((k) => String(k).replace(/~/g, '~0').replace(/\//g, '~1')).join('/');

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Names the object itself declares as secret (connectorAttributes.encrypted, as a list or comma-separated). */
export function declaredSecretNames(obj: any): Set<string> {
  const e = obj?.connectorAttributes?.encrypted ?? obj?.encrypted;
  const list = Array.isArray(e) ? e : typeof e === 'string' ? e.split(',') : [];
  return new Set(list.map((x: unknown) => String(x).trim()).filter(Boolean));
}

/** Every path whose value reads back masked, at any depth, inside lists too. */
export function maskedPaths(obj: unknown, base: Path = []): Path[] {
  const out: Path[] = [];
  if (isMasked(obj)) return [base];
  if (Array.isArray(obj)) obj.forEach((v, i) => out.push(...maskedPaths(v, [...base, i])));
  else if (isObj(obj)) for (const [k, v] of Object.entries(obj)) out.push(...maskedPaths(v, [...base, k]));
  return out;
}

/** True when the key names a secret for this object: declared, or one of the extra names given. */
const secretKey = (k: string | number, names: Set<string>): boolean => typeof k === 'string' && names.has(k);

/** Containers whose own fields hold credentials: the object itself, a source's connectorAttributes, a service desk's attributes. */
const CREDENTIAL_PARENTS = new Set(['connectorAttributes', 'attributes', 'basicAuthConfig', 'bearerTokenAuthConfig', 'httpConfig']);

/**
 * True when a field found by name (not masked) is where a credential lives: at the top of the object, directly in a
 * credential container, or in an entry of a list a source declares (`domainSettings.password` in `encrypted`).
 * A field of the same name deeper down, such as a Web Services `resMappingObj.password` (a response mapping, not a
 * secret), only counts when SailPoint reads it back masked.
 */
function credentialPlace(p: Path, declaredLists: Set<string>): boolean {
  const parent = p.length >= 2 ? p[p.length - 2] : null;
  if (p.length === 1) return true;
  if (typeof parent === 'string' && CREDENTIAL_PARENTS.has(parent)) return true;
  if (typeof parent === 'number' && p.length >= 3) {
    const list = p[p.length - 3];
    return typeof list === 'string' && declaredLists.has(`${list}.${String(p[p.length - 1])}`);
  }
  return false;
}

/** Every secret path of an object as the target shows it: masked values, plus named credential fields that are present. */
export function secretPaths(obj: unknown, names: Set<string> = declaredSecretNames(obj), base: Path = []): Path[] {
  const out = new Map<string, Path>();
  for (const p of maskedPaths(obj)) out.set(pathText(p), p);
  const rel = (p: Path) => p.slice(base.length);
  const declaredLists = new Set([...declaredSecretNames(obj), ...names].filter((n) => n.includes('.')));
  const leafNames = new Set([...names].map((n) => n.split('.').pop()!));
  const walk = (v: unknown, base: Path) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...base, i]));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) {
      const p = [...base, k];
      if (secretKey(k, leafNames) && x !== undefined && x !== null && x !== '' && typeof x !== 'object' && credentialPlace(p, declaredLists)) out.set(pathText(rel(p)), rel(p));
      else walk(x, p);
    }
  };
  walk(obj, base);
  return [...out.values()];
}

/** Lists (by path) that hold a secret somewhere inside them. */
export function secretLists(obj: unknown, names: Set<string> = declaredSecretNames(obj)): Path[] {
  const lists = new Map<string, Path>();
  for (const p of secretPaths(obj, names)) {
    for (let i = p.length - 1; i >= 0; i--) {
      if (typeof p[i] === 'number') {
        const lp = p.slice(0, i);
        lists.set(pathText(lp), lp);
      }
    }
  }
  // Keep only the outermost list of each chain.
  const all = [...lists.values()];
  return all.filter((a) => !all.some((b) => b.length < a.length && pathText(a).startsWith(pathText(b))));
}

/**
 * A copy with every secret removed: masked values, and named credential fields where credentials live (see
 * credentialPlace). `base` is where obj sits inside the whole object, so a part is judged like the whole.
 */
export function withoutSecrets<T>(obj: T, names: Set<string> = declaredSecretNames(obj), base: Path = []): T {
  const declaredLists = new Set([...names].filter((n) => n.includes('.')));
  const leafNames = new Set([...names].map((n) => n.split('.').pop()!));
  const strip = (v: unknown, at: Path): unknown => {
    if (Array.isArray(v)) return v.map((x, i) => strip(x, [...at, i]));
    if (isObj(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        if (isMasked(x)) continue;
        if (secretKey(k, leafNames) && typeof x !== 'object' && credentialPlace([...at, k], declaredLists)) continue;
        out[k] = strip(x, [...at, k]);
      }
      return out;
    }
    return v;
  };
  return strip(obj, base) as T;
}

export function getAt(obj: unknown, p: Path): unknown {
  let v: any = obj;
  for (const k of p) { if (v === null || v === undefined) return undefined; v = v[k as any]; }
  return v;
}

/** Removes the value at a path (in place). */
export function deleteAt(obj: any, p: Path): void {
  const parent = getAt(obj, p.slice(0, -1)) as any;
  if (parent && typeof parent === 'object') delete parent[p[p.length - 1] as any];
}

/** How entries of two lists correspond, by an identifying field present and unique in both. Null when unsure. */
export function matchEntries(a: unknown[], b: unknown[], fields = IDENTITY_FIELDS): { field: string; pairs: [number, number][]; added: number[]; removed: number[] } | null {
  if (!a.every(isObj) || !b.every(isObj)) return null;
  for (const f of fields) {
    const va = a.map((x: any) => x[f]);
    const vb = b.map((x: any) => x[f]);
    const ok = (vs: unknown[]) => vs.every((v) => typeof v === 'string' && v !== '' || typeof v === 'number') && new Set(vs.map(String)).size === vs.length;
    if (!ok(va) || !ok(vb)) continue;
    const idx = new Map(vb.map((v, i) => [String(v).toLowerCase(), i]));
    const pairs: [number, number][] = [];
    const added: number[] = [];
    va.forEach((v, i) => { const j = idx.get(String(v).toLowerCase()); if (j === undefined) added.push(i); else pairs.push([i, j]); });
    const matched = new Set(pairs.map(([, j]) => j));
    return { field: f, pairs, added, removed: vb.map((_, j) => j).filter((j) => !matched.has(j)) };
  }
  // One entry on each side (an Active Directory source's single Exchange setting has no name field): they are
  // the same entry. Two or more without a unique field can't be paired for certain.
  if (a.length === 1 && b.length === 1) return { field: '(the only entry)', pairs: [[0, 0]], added: [], removed: [] };
  return null;
}

/** A reference to another object ({type, id, name}): compared by name, never by id. */
export const isRef = (v: unknown): v is { type?: string; id?: string; name?: string } =>
  isObj(v) && typeof v.name === 'string' && (typeof v.type === 'string' || typeof v.id === 'string') && Object.keys(v).every((k) => ['type', 'id', 'name'].includes(k));

export interface PatchPlan {
  ops: PatchOp[];
  /** Readable list of what will change, by path. */
  changes: string[];
  /** Secret fields of new list entries (they need a value at deploy, or are entered after). */
  newSecrets: Path[];
  /** Lists that hold secrets and are kept as they are in the target (patched inside, never replaced). */
  keptLists: string[];
  /** Things that can't be changed safely: the plan shows them as Needs fixing. */
  problems: string[];
  /** Things left as they are (entries only in the target are not removed). */
  notes: string[];
}

export interface PatchOptions {
  names: Set<string>;
  /** Paths (as text) to leave alone: volatile fields, never-copy fields. */
  skip?: (p: Path) => boolean;
  /** Fields identifying list entries. */
  identity?: string[];
  /** Turns a sandbox reference into the target's (resolves the id by name). Null when it can't be found. */
  ref?: (v: { type?: string; id?: string; name?: string }, p: Path) => unknown;
}

/**
 * The partial update that makes the target match the sandbox, field by field. Never sends a secret, never replaces
 * a list that holds one, never removes what only the target has. Both sides as SailPoint returns them (masked).
 */
export function diffPatch(sandbox: unknown, target: unknown, o: PatchOptions): PatchPlan {
  const plan: PatchPlan = { ops: [], changes: [], newSecrets: [], keptLists: [], problems: [], notes: [] };
  const names = new Set([...o.names, ...declaredSecretNames(target), ...declaredSecretNames(sandbox)]);
  // Aggregation bookmarks (any ...DeltaToken) are each tenant's own run state: never sent.
  const skip = (p: Path) => VOLATILE.has(String(p[p.length - 1])) || /deltatoken$/i.test(String(p[p.length - 1])) || !!o.skip?.(p);
  const holdsSecret = (v: unknown, p: Path) => secretPaths(v, names, p).length > 0;
  const refOf = (v: any, p: Path) => (o.ref ? o.ref(v, p) : v);
  const declaredLists = new Set([...names].filter((n) => n.includes('.')));
  const leafNames = new Set([...names].map((n) => n.split('.').pop()!));
  const same = (a: unknown, b: unknown, p: Path = []): boolean => JSON.stringify(canon(withoutSecrets(a, names, p))) === JSON.stringify(canon(withoutSecrets(b, names, p)));

  const visit = (s: unknown, t: unknown, p: Path): void => {
    if (p.length && skip(p)) return;
    // A credential field is never sent; a field of the same name elsewhere (a response mapping) is ordinary data.
    if (p.length && secretKey(p[p.length - 1], leafNames) && credentialPlace(p, declaredLists)) return;
    if (isMasked(t) || isMasked(s)) return;
    if (isRef(s)) {
      if (isRef(t) && String(s.name).toLowerCase() === String(t.name).toLowerCase()) return;
      const v = refOf(s, p);
      if (v === null) { plan.problems.push(`${pathText(p)}: "${s.name}" isn't in the target.`); return; }
      plan.ops.push({ op: t === undefined ? 'add' : 'replace', path: pointer(p), value: v });
      plan.changes.push(`${pathText(p)}: ${t && isRef(t) ? t.name : '(none)'} to ${s.name}`);
      return;
    }
    if (isObj(s) && isObj(t)) {
      for (const k of Object.keys(s)) visit(s[k], t[k], [...p, k]);
      return;
    }
    if (Array.isArray(s) && Array.isArray(t)) {
      if (same(s, t, p)) return;
      // What a connector can do is a set: SailPoint lists it in any order.
      if (pathText(p) === 'features' && same([...s].sort(), [...t].sort(), p)) return;
      if (!holdsSecret(t, p) && !holdsSecret(s, p)) {
        plan.ops.push({ op: 'replace', path: pointer(p), value: withoutSecrets(s, names, p) });
        plan.changes.push(`${pathText(p)}: list replaced (${t.length} to ${s.length} entries)`);
        return;
      }
      plan.keptLists.push(pathText(p));
      // This list holds secrets: its entries' own fields of a secret's name are credentials too.
      const listKey = p[p.length - 1];
      if (typeof listKey === 'string') for (const l of leafNames) { declaredLists.add(`${listKey}.${l}`); names.add(`${listKey}.${l}`); }
      const m = matchEntries(s, t, o.identity ?? IDENTITY_FIELDS);
      if (!m) { plan.problems.push(`${pathText(p)}: this list holds secrets and its entries can't be matched for certain, so it isn't changed. Change it in SailPoint by hand.`); return; }
      for (const [i, j] of m.pairs) visit(s[i], t[j], [...p, j]);
      m.added.forEach((i, n) => {
        const entry = s[i];
        plan.ops.push({ op: 'add', path: pointer([...p, '-']), value: withoutSecrets(entry, names, [...p, 0]) });
        plan.changes.push(`${pathText(p)}: new entry ${String((entry as any)[m.field])}`);
        const at = t.length + n;
        for (const sp of secretPaths(entry, names, [...p, at])) plan.newSecrets.push([...p, at, ...sp]);
        for (const sp of declaredFieldsIn(entry, names)) if (!plan.newSecrets.some((x) => pathText(x) === pathText([...p, at, ...sp]))) plan.newSecrets.push([...p, at, ...sp]);
      });
      for (const j of m.removed) plan.notes.push(`${pathText(p)}: entry ${String((t[j] as any)[m.field])} is only in the target and stays.`);
      return;
    }
    if (s === undefined) return; // only in the target: left alone
    if (unset(s) && (t === undefined || unset(t))) return; // nothing set on either side, however it is written
    if (t === undefined) {
      if (s === null) return; // an empty field the target doesn't have: nothing to add
      if (holdsSecret(s, p)) for (const sp of secretPaths(s, names, p)) plan.newSecrets.push([...p, ...sp]);
      plan.ops.push({ op: 'add', path: pointer(p), value: withoutSecrets(s, names, p) });
      plan.changes.push(`${pathText(p)}: added`);
      return;
    }
    if (JSON.stringify(s) !== JSON.stringify(t)) {
      plan.ops.push({ op: 'replace', path: pointer(p), value: withoutSecrets(s, names, p) });
      plan.changes.push(`${pathText(p)}: ${short(t)} to ${short(s)}`);
    }
  };
  visit(sandbox, target, []);
  return plan;
}

/** Declared secret names that appear (even empty) in a new list entry: they need a value. */
/** The credential fields of a new entry in a list that holds secrets: its own fields only, not deeper mappings. */
function declaredFieldsIn(entry: unknown, names: Set<string>): Path[] {
  const leaf = new Set([...names].map((n) => n.split('.').pop()!));
  return isObj(entry) ? Object.keys(entry).filter((k) => leaf.has(k)).map((k) => [k]) : [];
}

function short(v: unknown): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s === undefined ? '(none)' : s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

/** Sorted keys, so two objects with the same content compare equal. */
/** Null, or a group of fields that are all null: the same thing written two ways. */
function unset(v: unknown): boolean {
  if (v === null) return true;
  if (!isObj(v)) return false;
  const vals = Object.values(v);
  return vals.length > 0 && vals.every((x) => x === null || x === undefined);
}

export function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return v;
}

/** Secrets present before a write that are gone after it (compared by path, masked or not). */
export function lostSecrets(before: Path[], after: unknown): string[] {
  return before.filter((p) => { const v = getAt(after, p); return v === undefined || v === null || v === ''; }).map(pathText);
}

/**
 * Secret values supplied for this deploy only, by path: typed on the deploy screen or read from an environment
 * variable. Held in memory for the call; never written anywhere. Returns the ops and how each was supplied.
 */
export function suppliedSecretOps(needed: Path[], typed: Record<string, string> | undefined, envNames: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env): { ops: PatchOp[]; supplied: { path: string; how: 'typed' | 'environment' }[]; missing: string[] } {
  const ops: PatchOp[] = [];
  const supplied: { path: string; how: 'typed' | 'environment' }[] = [];
  const missing: string[] = [];
  for (const p of needed) {
    const t = pathText(p);
    const typedValue = typed?.[t];
    const envName = envNames[t];
    const envValue = envName ? env[envName] : undefined;
    if (typedValue) { ops.push({ op: 'add', path: pointer(p), value: typedValue }); supplied.push({ path: t, how: 'typed' }); }
    else if (envValue) { ops.push({ op: 'add', path: pointer(p), value: envValue }); supplied.push({ path: t, how: 'environment' }); }
    else missing.push(t);
  }
  return { ops, supplied, missing };
}

/** Sets values on a copy of an object by path (for a create body). */
export function setAt(obj: any, p: Path, value: unknown): void {
  let v = obj;
  for (let i = 0; i < p.length - 1; i++) {
    const k = p[i] as any;
    if (v[k] === undefined || v[k] === null) v[k] = typeof p[i + 1] === 'number' ? [] : {};
    v = v[k];
  }
  v[p[p.length - 1] as any] = value;
}

const NAMED = '(?:[a-z0-9]+[_-])*(?:secret|password|passwd|pwd|passphrase|assertion|api[_-]?key)|(?:access|refresh|id|api|auth|bearer|user)[_-]?token|token';
const IN_FORM = new RegExp(`((?:^|[?&])(?:${NAMED})=)([^&\\s"'<>]{6,})`, 'gi');
const IN_JSON = new RegExp(`(\\\\?"(?:${NAMED}|authorization)\\\\?"\\s*:\\s*\\\\?")((?:Bearer |Basic )?[^"\\\\]{6,})`, 'gi');
/** A credential as a header writes it, anywhere in a text. With a digit in it, so that words after "Basic" are left alone. */
const IN_HEADER = /\b((?:Bearer|Basic)\s+)(?=[A-Za-z._~+/=-]*\d)([A-Za-z0-9._~+/=-]{16,})/gi;
/** What stands for a value that is filled in later, or for one that isn't there. */
const FILLED_IN = /\{\{|\$\.|%%[A-Z0-9_:]+%%|\$\{|^\*+$|^SECRET-REMOVED$/;
export const SECRET_REMOVED = 'SECRET-REMOVED';

/** Replaces secrets inside a longer text: the body of a web request (client_id=...&client_secret=...), its JSON, or an address. Code is left alone. */
export function hideInText(v: string, mark: string): string {
  const swap = (all: string, before: string, value: string) => (FILLED_IN.test(value) ? all : `${before}${mark}`);
  if (/^\s*[[{]/.test(v)) return v.replace(IN_JSON, swap).replace(IN_HEADER, swap);
  return /\s/.test(v.trim()) || !v.includes('=') ? v.replace(IN_HEADER, swap) : v.replace(IN_FORM, swap);
}
export const secretInText = (v: string): boolean => hideInText(v, '') !== v;

/** The values of a change for people to read: whatever is a secret is only named. */
export function shownValue(path: string, v: unknown): unknown {
  const leaf = path.replace(/\[[^\]]*\]/g, '').split('.').pop() ?? '';
  if (typeof v === 'string') return v && !isMasked(v) && looksSecret(leaf, v) ? '(not shown)' : hideInText(v, '(not shown)');
  if (Array.isArray(v)) return v.map((x) => shownValue(path, x));
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shownValue(k, x)])) : v;
}

/** Text that looks like a secret, for scanning files before they leave the app (Git export). */
export function looksSecret(key: string, value: unknown): boolean {
  if (typeof value !== 'string' || !value) return false;
  if (isMasked(value)) return true;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) return true;
  if (/^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/.test(value)) return true;
  // A credential typed into a header (an HTTP step's Authorization), not a reference such as {{$.step.access_token}}.
  const template = /\{\{|\$\.|^%%[A-Z0-9_]+%%$/.test(value);
  // A word after it isn't one: "Token validity in minutes" is a help text.
  const typed = /^(Basic|Bearer|Token|ApiKey|SSWS)\s+(\S{8,})\s*$/i.exec(value)?.[2];
  if (!template && typed && /\d|[a-z][A-Z]|[+/=_]/.test(typed)) return true;
  if (!template && /^(authorization|proxy-authorization|x-api-key|api-key|ocp-apim-subscription-key)$/i.test(key) && value.length >= 8) return true;
  // A field named after a secret holds one, unless the name says it holds something about it:
  // tokenUrl, oAuthCredentialLocation, enforcePasswordPolicy, userDeltaToken and the like are settings, not secrets.
  if (/(url|uri|location|policy|type|name|enabled|length|format|field|attribute|expiry|expiration|lifetime|ttl|deltatoken)$/i.test(key.replace(/[^A-Za-z]/g, ''))) return false;
  if (/(password|passwd|secret|token|apikey|api_key|privatekey|private_key|credential)/i.test(key) && !/^\$\.secrets\./.test(value) && !/^%%[A-Z0-9_]+%%$/.test(value)) return true;
  return false;
}

/** SQL statements or database addresses, which the firewall in front of SailPoint may refuse in an import file. */
export function looksLikeSql(obj: unknown): string[] {
  const hits: string[] = [];
  const walk = (v: unknown, p: Path) => {
    if (typeof v === 'string') {
      if (/\b(select\s+[\s\S]+\s+from|insert\s+into|update\s+\S+\s+set|delete\s+from|exec(ute)?\s+\w+)\b/i.test(v) || /^jdbc:/i.test(v.trim())) hits.push(pathText(p));
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...p, i]));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, [...p, k]);
  };
  walk(obj, []);
  return hits;
}
