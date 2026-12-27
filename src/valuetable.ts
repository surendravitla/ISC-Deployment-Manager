/**
 * The table of values per application: one row for a field of one object (a source's address, a workflow's client id),
 * one column per tenant. It is kept as ordinary values per tenant (extras.tenant_values, one object, one path, whatever
 * the sandbox has there) and names of variables (extras.secret_env), so a deploy, an export to Git and a pipeline use it
 * like any other. A secret's row holds the name of a variable, never a value.
 */
import { SECRET_PREFIX, secretVarName, tenantSlug } from './secretvars';
import { Extras, SecretEnv, TenantValue } from './extras';
import { Path, declaredSecretNames, looksSecret, pathText, secretPaths } from './secrets';
import { SpItem, keyOf } from './spconfig';
import { fieldPath } from './tenantvalues';

export interface ValueRow {
  key: string;
  /** Where in the object, as a value per tenant writes it: $.connectorAttributes.url. */
  field: string;
  secret: boolean;
  /** Per column ("Sandbox" and each stage). For a secret, the variable's name; empty: the name the app looks for by itself. */
  values: Record<string, string>;
}

const TABLE_PATH = /^\$(\.[A-Za-z0-9_-]+|\[\d+\]|\['[^'\]]+'\])+$/;

/** True for a value that belongs in the table: one object, one exact place, whatever the sandbox has there. */
export const inTable = (v: TenantValue): boolean => v.any === true && !v.inside && v.types.length === 1 && v.types[0].includes('::') && TABLE_PATH.test(v.path);

export function rowsOf(x: Pick<Extras, 'tenant_values' | 'secret_env'>): ValueRow[] {
  const rows = x.tenant_values.filter(inTable).map((v): ValueRow => ({ key: v.types[0], field: v.path, secret: false, values: { ...v.values } }));
  const secrets = new Map<string, ValueRow>();
  for (const e of x.secret_env) {
    const at = `${e.key}|${e.field}`.toLowerCase();
    if (!secrets.has(at)) secrets.set(at, { key: e.key, field: `$.${e.field}`, secret: true, values: {} });
    secrets.get(at)!.values[e.tenant] = e.env;
  }
  return sorted([...rows, ...secrets.values()]);
}

const sorted = (rows: ValueRow[]) => rows.sort((a, b) => a.key.localeCompare(b.key) || Number(a.secret) - Number(b.secret) || a.field.localeCompare(b.field));

/** A placeholder's name for a field of one object, not used yet: SOURCE::Acme HR, $.connectorAttributes.url is ACME_HR_URL. */
export function placeholderName(key: string, field: string, taken: Set<string>): string {
  const parts = field.replace(/^\$\.?/, '').split(/[.[\]']+/).filter((p) => p && !['connectorAttributes', 'definition', 'attributes'].includes(p));
  let base = tenantSlug([key.split('::').slice(1).join('::'), ...parts].join('_')).slice(0, 60).replace(/_+$/, '');
  if (!/^[A-Z]/.test(base)) base = `V_${base}`.slice(0, 60);
  let name = base;
  for (let i = 2; taken.has(name); i += 1) name = `${base}_${i}`;
  taken.add(name);
  return name;
}

/** The settings with the table's rows in place of the ones they had. A field keeps its placeholder's name, since files in Git use it. */
export function withRows<T extends Pick<Extras, 'tenant_values' | 'secret_env'>>(x: T, rows: ValueRow[]): T {
  const others = x.tenant_values.filter((v) => !inTable(v));
  const names = new Map(x.tenant_values.filter(inTable).map((v) => [`${v.types[0]}|${v.path}`.toLowerCase(), v.name]));
  const taken = new Set(x.tenant_values.map((v) => v.name));
  const tenant_values: TenantValue[] = [];
  const secret_env: SecretEnv[] = [];
  for (const r of rows) {
    const filled = Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== ''));
    if (r.secret) { for (const [tenant, env] of Object.entries(filled)) if (tenant !== 'Sandbox') secret_env.push({ key: r.key, field: r.field.replace(/^\$\./, ''), tenant, env }); continue; }
    if (!Object.keys(filled).some((t) => t !== 'Sandbox')) continue;
    tenant_values.push({ name: names.get(`${r.key}|${r.field}`.toLowerCase()) ?? placeholderName(r.key, r.field, taken), types: [r.key], path: r.field, any: true, values: filled });
  }
  return { ...x, tenant_values: [...others, ...tenant_values], secret_env };
}

// ------------------------------------------------------------------------------------------------ CSV

const HEAD = ['Object', 'Field', 'Kind'];
/** Excel takes a cell that starts like a formula for one, so such a cell gets a quote in front, which reading takes off. */
const cell = (v: string): string => { const t = /^[=+\-@\t\r']/.test(v) ? `'${v}` : v; return /[",\r\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

export function toCsv(rows: ValueRow[], columns: string[]): string {
  const all = ['Sandbox', ...columns.filter((c) => c !== 'Sandbox')];
  return `\ufeff${[[...HEAD, ...all], ...rows.map((r) => [r.key, r.field, r.secret ? 'secret' : 'value', ...all.map((c) => r.values[c] ?? '')])].map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`;
}

function cells(text: string): string[][] {
  const t = text.replace(/^\ufeff/, '');
  // Excel writes semicolons where the comma is the decimal sign.
  const first = t.split(/\r?\n/, 1)[0];
  const sep = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const out: string[][] = [[]];
  let v = '';
  let quoted = false;
  for (let i = 0; i < t.length; i += 1) {
    const c = t[i];
    if (quoted) { if (c === '"' && t[i + 1] === '"') { v += '"'; i += 1; } else if (c === '"') quoted = false; else v += c; } else if (c === '"' && v === '') quoted = true;
    else if (c === sep) { out[out.length - 1].push(v); v = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i += 1; out[out.length - 1].push(v); v = ''; out.push([]); } else v += c;
  }
  if (v || out[out.length - 1].length) out[out.length - 1].push(v);
  return out.filter((l) => l.some((x) => x.trim()));
}

/** Reads a table back. Every line that can't be used is named; the others are kept. */
export function fromCsv(text: string, columns?: string[]): { rows: ValueRow[]; problems: string[] } {
  const problems: string[] = [];
  const lines = cells(text);
  const head = (lines.shift() ?? []).map((h) => h.trim());
  const at = (name: string) => head.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  if (at('Object') < 0 || at('Field') < 0) return { rows: [], problems: ['The first line needs the columns Object and Field, then one column for each tenant. Download the table to get a file in this form.'] };
  // In a pipeline any other column is a tenant: the deployment uses the ones of its own stage and tenant.
  const known = new Map(['Sandbox', ...(columns ?? head.filter((h) => h && ![...HEAD, 'Sandbox'].some((x) => x.toLowerCase() === h.toLowerCase())))].map((c) => [c.toLowerCase(), c]));
  const cols = head.map((h, i) => ({ i, name: known.get(h.toLowerCase()) })).filter((c): c is { i: number; name: string } => !!c.name);
  for (const h of head) if (h && !known.has(h.toLowerCase()) && !HEAD.some((x) => x.toLowerCase() === h.toLowerCase())) problems.push(`The column "${h}" is no tenant of the deployment path, so it is not used.`);
  const rows = new Map<string, ValueRow>();
  lines.forEach((l, n) => {
    const get = (i: number) => { const v = i < 0 ? '' : (l[i] ?? ''); return v.startsWith("'") && /^'[=+\-@\t\r']/.test(v) ? v.slice(1) : v; };
    const key = get(at('Object')).trim();
    let field = get(at('Field')).trim();
    if (field && !field.startsWith('$')) field = `$.${field}`;
    const where = `Line ${n + 2}`;
    if (!/^[A-Z][A-Z_]*::.+/.test(key)) { problems.push(`${where}: "${key}" should be TYPE::name, for example SOURCE::Acme HR.`); return; }
    if (!TABLE_PATH.test(field)) { problems.push(`${where}: "${field}" isn't one place in the object, for example $.connectorAttributes.url.`); return; }
    const secret = /^secret$/i.test(get(at('Kind')).trim());
    const values = Object.fromEntries(cols.map((c): [string, string] => [c.name, get(c.i).trim()]).filter(([, v]) => v !== ''));
    if (secret) for (const [t, v] of Object.entries(values)) if (t === 'Sandbox') delete values[t]; else if (!new RegExp(`^${SECRET_PREFIX}[A-Z0-9_]{1,100}$`).test(v)) { problems.push(`${where}: the ${t} column of a secret holds the name of a variable that starts with ${SECRET_PREFIX}, or nothing. What was there is not shown or kept.`); delete values[t]; }
    const id = `${key}|${field}`.toLowerCase();
    if (rows.has(id)) problems.push(`${where}: ${key} ${field} was listed before; this line is used.`);
    rows.set(id, { key, field, secret, values });
  });
  return { rows: sorted([...rows.values()]), problems };
}

// ---------------------------------------------------------------------------------- target properties

const PLACE = /^(?:%%([A-Za-z][A-Za-z0-9_]{0,63})%%|([A-Za-z][A-Za-z0-9_]{0,63}))$/;
const SECRET_NAME = /(PASSWORD|PASSWD|PWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY)$/i;

/** One tenant's file, <tenant>.target.properties: %%NAME%%=value on each line, as Java reads such a file. */
export function fromProperties(text: string): { values: Record<string, string>; problems: string[] } {
  const values: Record<string, string> = {};
  const problems: string[] = [];
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
  const plain = (s: string) => s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_all, c: string) => (c.length === 5 ? String.fromCharCode(parseInt(c.slice(1), 16)) : ({ t: '\t', n: '\n', r: '\r', f: '\f' } as Record<string, string>)[c] ?? c));
  for (let i = 0; i < lines.length; i += 1) {
    const at = i + 1;
    let l = lines[i].trimStart();
    if (!l || l.startsWith('#') || l.startsWith('!')) continue;
    while (/(^|[^\\])(\\\\)*\\$/.test(l) && i + 1 < lines.length) { i += 1; l = l.slice(0, -1) + lines[i].trimStart(); }
    const m = /^((?:\\.|[^\\=:\s])+)\s*(?:[=:]\s*)?(.*)$/.exec(l);
    const name = m ? PLACE.exec(plain(m[1])) : null;
    if (!m || !name) { problems.push(`Line ${at}: a name is written as %%NAME%%, with letters, digits and underscores.`); continue; }
    const key = (name[1] ?? name[2]).toUpperCase();
    if (SECRET_NAME.test(key)) { problems.push(`Line ${at}: ${key} looks like a password or token, so it was not read. Secrets are typed or chosen as a file on the deploy screen, or come from the pipeline's own secret store.`); continue; }
    values[key] = plain(m[2]);
  }
  return { values, problems };
}

const escaped = (s: string): string => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/^\s/, (c) => `\\${c}`);

/** Every value one tenant has, as its target properties. A value it lacks is there as a comment. */
export function toProperties(values: TenantValue[], tenant: string): string {
  return `# Values of ${tenant}. Passwords do not belong here.\n${[...values].sort((a, b) => a.name.localeCompare(b.name)).map((v) => (v.values[tenant] !== undefined && v.values[tenant] !== '' ? `%%${v.name}%%=${escaped(v.values[tenant])}` : `#%%${v.name}%%=`)).join('\n')}\n`;
}

/** Lays one tenant's properties over the values. A name nobody knew yet is added: files in Git may hold it as %%NAME%%. */
export function withProperties(values: TenantValue[], tenant: string, given: Record<string, string>): TenantValue[] {
  const out = values.map((v) => (given[v.name] === undefined ? v : { ...v, values: { ...v.values, [tenant]: given[v.name] } }));
  const known = new Set(values.map((v) => v.name));
  return [...out, ...Object.entries(given).filter(([n]) => !known.has(n)).map(([name, x]): TenantValue => ({ name, types: [], path: '', values: { [tenant]: x } }))];
}

// ---------------------------------------------------------------------------------------------- finding

const ENDS = new Set(['url', 'uri', 'host', 'hostname', 'server', 'servers', 'domain', 'port', 'user', 'username', 'login', 'issuer', 'audience', 'database', 'dbname', 'sid',
  'instance', 'endpoint', 'address', 'email', 'bucket', 'region', 'principal', 'workspace', 'subdomain', 'dn', 'forest', 'tenant', 'environment', 'arn', 'scope',
  'client id', 'tenant id', 'account id', 'user id', 'subscription id', 'project id', 'org id', 'app id', 'application id', 'key id', 'user name', 'host name', 'search base', 'account name', 'service account', 'domain name', 'forest name']);
const NOT_ENDS = /(class|type|script|template|version|format|namespace|attribute|filter|rule|pattern|schema|mapping)$/i;
const ADDRESS = /^(https?|ldaps?|jdbc|sftp|ftp|wss?|amqps?):\S+$|^[^\s@]+@[^\s@]+\.[^\s@]+$|^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/i;

/** Whether a field usually differs between tenants: an address, an account to sign in with, the name of an environment. */
export function differsByTenant(leaf: string, value: unknown): boolean {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean' || typeof value === 'object') return false;
  const v = String(value);
  if (/^\$\.|\{\{|^\/|^%%/.test(v) || v.length > 1000) return false;
  if (ADDRESS.test(v)) return true;
  const words = leaf.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (NOT_ENDS.test(leaf) || !words.length) return false;
  return ENDS.has(words[words.length - 1]) || ENDS.has(words.slice(-2).join(' ')) || ENDS.has(words.join(''));
}

const PARTS: Record<string, string[]> = { SOURCE: ['connectorAttributes'], WORKFLOW: ['definition'], SERVICE_DESK_INTEGRATION: ['attributes'], TRIGGER_SUBSCRIPTION: ['httpConfig', 'eventBridgeConfig'] };
const RUN_STATE = /^(since|status|healthy|lastAggregation|slpt|spConnector|cloud|connectorFileUpload|.*DeltaToken|deltaAggregation|encrypted|connector_files|supportEmail|issueTrackerUrl|helpUrl|docUrl|templateApplication)/;

/** The fields of an object that usually differ between tenants, with what they hold. */
export function likelyFields(it: SpItem): { path: Path; value: string }[] {
  const out: { path: Path; value: string }[] = [];
  const secret = new Set(secretPaths(it.object ?? {}, declaredSecretNames(it.object)).map(pathText));
  const walk = (n: unknown, p: Path): void => {
    if (Array.isArray(n)) { n.forEach((x, i) => walk(x, [...p, i])); return; }
    if (n && typeof n === 'object') { for (const [k, x] of Object.entries(n)) if (!RUN_STATE.test(k) && !/['\]]/.test(k)) walk(x, [...p, k]); return; }
    const leaf = String([...p].reverse().find((k) => typeof k === 'string') ?? '');
    if (!secret.has(pathText(p)) && !looksSecret(leaf, n) && differsByTenant(leaf, n)) out.push({ path: p, value: String(n) });
  };
  for (const part of PARTS[String(it.self?.type)] ?? []) walk((it.object as any)?.[part], [part]);
  return out;
}

const valueAt = (o: unknown, p: Path): unknown => p.reduce<any>((v, k) => (v === null || v === undefined ? undefined : v[k as any]), o);

export interface FoundRow extends ValueRow {
  /** What each tenant has there now; a secret says only whether it is set. */
  now: Record<string, string>;
  /** Stages that don't have the object yet: a value left out there means the sandbox's is deployed. */
  newIn: string[];
}

/**
 * The rows a table should have for these objects. Where an object is in a stage already, that stage's own value is
 * filled in; a field that is the same in every tenant is left out. What was saved before wins.
 */
export function findRows(sandbox: SpItem[], stages: { name: string; items: SpItem[] }[], saved: ValueRow[], extraSecrets: Set<string> = new Set()): FoundRow[] {
  const out: FoundRow[] = [];
  const by = new Map(saved.map((r) => [`${r.key}|${r.field}`.toLowerCase(), r]));
  const there = stages.map((s) => ({ name: s.name, items: new Map(s.items.map((i) => [keyOf(i).toLowerCase(), i])) }));
  for (const it of sandbox) {
    const key = keyOf(it);
    if (!PARTS[key.split('::')[0]]) continue;
    const newIn = there.filter((s) => !s.items.has(key.toLowerCase())).map((s) => s.name);
    for (const f of likelyFields(it)) {
      const field = fieldPath(f.path);
      if (!TABLE_PATH.test(field)) continue;
      const mine = by.get(`${key}|${field}`.toLowerCase());
      const now: Record<string, string> = { Sandbox: f.value };
      for (const s of there) { const v = valueAt(s.items.get(key.toLowerCase())?.object, f.path); if (v !== undefined && v !== null && typeof v !== 'object') now[s.name] = String(v); }
      if (!mine && !newIn.length && there.every((s) => now[s.name] === f.value)) continue;
      out.push({ key, field, secret: false, now, newIn, values: { ...Object.fromEntries(Object.entries(now).filter(([t, v]) => t !== 'Sandbox' && v !== '')), ...(mine?.values ?? {}) } });
    }
    if (key.startsWith('WORKFLOW::')) continue; // SailPoint takes a workflow's secrets only from a person
    for (const p of secretPaths(it.object ?? {}, new Set([...declaredSecretNames(it.object), ...extraSecrets]))) {
      const field = fieldPath(p);
      const mine = by.get(`${key}|${field}`.toLowerCase());
      const now: Record<string, string> = {};
      for (const s of there) if (secretPaths(s.items.get(key.toLowerCase())?.object ?? {}, declaredSecretNames(it.object)).some((x) => pathText(x) === pathText(p))) now[s.name] = 'set';
      out.push({ key, field, secret: true, now, newIn, values: { ...(mine?.values ?? {}) } });
    }
  }
  for (const r of saved) if (!out.some((x) => x.key.toLowerCase() === r.key.toLowerCase() && x.field.toLowerCase() === r.field.toLowerCase())) out.push({ ...r, now: {}, newIn: [] });
  return out.sort((a, b) => a.key.localeCompare(b.key) || Number(a.secret) - Number(b.secret) || a.field.localeCompare(b.field));
}

/** The variable the app looks for by itself for a secret in one tenant. */
export const automaticName = (key: string, field: string, tenant: string): string => secretVarName(key.split('::').slice(1).join('::'), field.replace(/^\$\./, ''), tenant);
