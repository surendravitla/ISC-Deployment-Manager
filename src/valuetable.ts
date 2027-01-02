/**
 * The table of values per application: one row for a field of one object (a source's address, a workflow's client id),
 * one column per tenant. It is kept as ordinary values per tenant (extras.tenant_values, one object, one path, whatever
 * the sandbox has there) and names of variables (extras.secret_env), so a deploy, an export to Git and a pipeline use it
 * like any other. A secret's row holds the name of a variable, never a value.
 */
import { SECRET_PREFIX, secretVarName, tenantSlug } from './secretvars';
import { Extras, SecretEnv, TenantValue } from './extras';
import { Path, declaredSecretNames, looksSecret, secretInText, pathText, secretPaths } from './secrets';
import { SpItem, keyOf } from './spconfig';
import { fieldPath, sameKey, valueFor } from './tenantvalues';
import { readXlsx, writeXlsx } from './xlsx';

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
  const names = new Map(x.tenant_values.filter(inTable).map((v) => [`${v.types[0].trim()}|${v.path}`.toLowerCase(), v.name]));
  const taken = new Set(x.tenant_values.map((v) => v.name));
  const tenant_values: TenantValue[] = [];
  const secret_env: SecretEnv[] = [];
  for (const r of rows) {
    const filled = Object.fromEntries(Object.entries(r.values).filter(([, v]) => v !== ''));
    if (r.secret) { for (const [tenant, env] of Object.entries(filled)) if (tenant !== 'Sandbox') secret_env.push({ key: r.key, field: r.field.replace(/^\$\./, ''), tenant, env }); continue; }
    if (!Object.keys(filled).some((t) => t !== 'Sandbox')) continue;
    tenant_values.push({ name: names.get(`${r.key.trim()}|${r.field}`.toLowerCase()) ?? placeholderName(r.key, r.field, taken), types: [r.key], path: r.field, any: true, values: filled });
  }
  return { ...x, tenant_values: [...others, ...tenant_values], secret_env };
}

// ------------------------------------------------------------------------------------ names of tenants

/** Words teams use for the same kind of tenant. A file for one kind is never taken for another. */
const KINDS: string[][] = [
  ['PROD', 'PRODUCTION', 'PRD', 'LIVE'], ['UAT', 'ACCEPTANCE', 'ACC', 'ACPT'], ['QA', 'QUALITY'], ['TEST', 'TST', 'TESTING', 'SIT'],
  ['STAGING', 'STAGE', 'STG', 'PREPROD', 'PPRD'], ['DEV', 'DEVELOPMENT', 'DEVL'], ['SANDBOX', 'SBX', 'SB', 'SNDBX'],
];

/**
 * Which column a word in a file means: "prod" in prod.target.properties, or the heading "UAT" in Excel. A stage's or
 * tenant's own name first, then what was answered before, then another word for the same kind of tenant, when only one
 * stage is of that kind. Null: nobody but the person can tell. '': the answer was to leave it out.
 */
export function columnFor(word: string, stages: { name: string; tenant?: string }[], answers: Record<string, string> = {}): string | null {
  const w = tenantSlug(word);
  if (!w) return null;
  const own = stages.find((s) => tenantSlug(s.name) === w) ?? stages.find((s) => s.tenant && tenantSlug(s.tenant) === w);
  if (own) return own.name;
  const said = Object.entries(answers).find(([k]) => tenantSlug(k) === w)?.[1];
  if (said !== undefined && (said === '' || said === 'Sandbox' || stages.some((s) => s.name === said))) return said;
  const kind = KINDS.find((k) => k.includes(w));
  if (!kind) return null;
  const of = (name: string | undefined) => !!name && tenantSlug(name).split('_').some((x) => kind.includes(x));
  const byStage = stages.filter((s) => of(s.name));
  const hits = byStage.length ? byStage : stages.filter((s) => of(s.tenant));
  return hits.length === 1 ? hits[0].name : !hits.length && kind.includes('SANDBOX') ? 'Sandbox' : null;
}

/** The word a properties file starts with: prod in prod.target.properties, prod.properties or prod-target.properties. */
export const wordOf = (file: string): string => file.replace(/^.*[\\/]/, '').replace(/\.properties$/i, '').replace(/[._-]?target$/i, '');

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
  // Copied out of a sheet, or saved as Unicode text, it has tabs.
  const count = (c: string) => first.split(c).length;
  const sep = [';', '\t', ','].sort((a, b) => count(b) - count(a) || (a === ',' ? -1 : 1))[0];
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

/** Finds the column a heading means; null when nobody can tell, '' to leave it out. */
export type Columns = (heading: string) => string | null;
/** `ask`: headings whose tenant only the person knows. */
export interface Read { rows: ValueRow[]; problems: string[]; ask?: string[] }

/** Reads a table back from text. Every line that can't be used is named; the others are kept. */
export const fromCsv = (text: string, columns?: string[] | Columns): Read => fromLines(cells(text), columns);

/** Reads a table back from an Excel workbook: the sheet called Values, or the first one. */
export function fromXlsx(file: Buffer, columns?: string[] | Columns): Read {
  let lines: string[][];
  let once: string[][];
  try { lines = readXlsx(file, SHEET); once = readXlsx(file, ONCE, true); } catch { return { rows: [], problems: ['The file could not be read as an Excel workbook (.xlsx). In Excel use Save as, Excel workbook, without a password.'] }; }
  const read = fromLines(lines.filter((l) => l.some((x) => x.trim())), columns);
  if (read.ask?.length || once.length < 2) return read;
  // The second sheet fills what the first one leaves empty.
  const head = once[0].map((h) => h.trim());
  const find: Columns = typeof columns === 'function' ? columns : (h) => (columns ?? []).find((c) => c.toLowerCase() === h.toLowerCase()) ?? null;
  const cols = head.map((h, i) => ({ i, name: i > 2 && h ? find(h) : null })).filter((c): c is { i: number; name: string } => !!c.name && c.name !== 'Sandbox');
  const given = new Map(once.slice(1).filter((l) => l[0]).map((l) => [sameAs(unquoted(l[0]), l[1] ?? ''), l]));
  for (const r of read.rows) {
    const l = r.secret ? undefined : given.get(sameAs(r.values.Sandbox ?? '', leafOf(r.field)));
    if (l) for (const c of cols) if (!r.values[c.name] && (l[c.i] ?? '').trim()) r.values[c.name] = unquoted(l[c.i]).trim();
  }
  return read;
}

const SHEET = 'Values';
/** The sheet with each sandbox value once, however many places hold it. */
const ONCE = 'Same value once';
const unquoted = (v: string) => (/^'[=+\-@\t\r']/.test(v) ? v.slice(1) : v);
/** The last name in a field's path: url for $.definition.steps['HTTP Request'].attributes.url. */
export const leafOf = (field: string): string => /(?:\.([A-Za-z0-9_-]+)|\['([^'\]]+)'\])(?:\[\d+\])*$/.exec(field)?.slice(1).find(Boolean) ?? '';
/** Places that hold the same: the same value under the same name. An account "admin" of two systems is told apart by neither, so a person decides. */
const sameAs = (value: string, leaf: string) => `${leaf.trim().toLowerCase()}|${value.trim()}`;

/** Sandbox values that stand in several places and lack a value somewhere, the most used first. */
export function repeated(rows: ValueRow[], columns: string[]): { value: string; leaf: string; places: number }[] {
  const n = new Map<string, { value: string; leaf: string; places: number; open: boolean }>();
  for (const r of rows) {
    const value = r.values.Sandbox ?? '';
    if (r.secret || !value) continue;
    const k = sameAs(value, leafOf(r.field)), x = n.get(k) ?? { value, leaf: leafOf(r.field), places: 0, open: false };
    x.places += 1; x.open ||= columns.some((c) => c !== 'Sandbox' && !r.values[c]);
    n.set(k, x);
  }
  return [...n.values()].filter((x) => x.places > 1 && x.open).sort((a, b) => b.places - a.places || a.value.localeCompare(b.value)).map(({ open: _open, ...x }) => x);
}
/** Lines of the template that show the form. They are skipped when a file is read. */
const EXAMPLE = /^[A-Z_]+::Example /;

/** The table as an Excel workbook, with a second sheet that says how to fill it in. */
export function toXlsx(rows: ValueRow[], columns: string[]): Buffer {
  const all = ['Sandbox', ...columns.filter((c) => c !== 'Sandbox')];
  const same = repeated(rows, columns);
  return writeXlsx([
    { name: SHEET, head: true, widths: [34, 46, 10, ...all.map(() => 38)], rows: [[...HEAD, ...all], ...rows.map((r) => [r.key, r.field, r.secret ? 'secret' : 'value', ...all.map((c) => r.values[c] ?? '')])] },
    ...(same.length ? [{ name: ONCE, head: true, widths: [60, 24, 10, ...all.slice(1).map(() => 60)], rows: [['Sandbox value', 'Field', 'Places', ...all.slice(1)], ...same.map((s) => [s.value, s.leaf, String(s.places), ...all.slice(1).map(() => '')])] }] : []),
    { name: 'How to fill in', head: true, widths: [22, 90, 60], rows: howTo(columns) },
  ]);
}

function howTo(columns: string[]): string[][] {
  const c = columns[columns.length - 1] ?? 'Production';
  return [
    ['Column', 'What to put there', 'Example'],
    ['Object', 'The type and the exact name, with two colons between. Types: SOURCE, WORKFLOW, SERVICE_DESK_INTEGRATION, TRIGGER_SUBSCRIPTION and every other type the app deploys.', 'SOURCE::Workday'],
    ['Field', 'Where the value stands in the object. "Find values" on the page fills this in. A name with spaces goes in [\'...\'], an entry of a list in [0].', "$.connectorAttributes.url   or   $.definition.steps['HTTP Request'].attributes.url"],
    ['Kind', 'value for ordinary text. secret for a password, token or key.', 'value'],
    ['Sandbox', 'Only for your information. It is not deployed and may be empty.', 'https://workday-test.acme.example'],
    [columns.join(', '), 'The value that tenant gets. An empty cell means it has none of its own.', 'https://workday.acme.example'],
    ['', 'For a secret: never the password. Leave the cell empty, or give the name of the variable it is read from.', secretVarName('Workday', 'connectorAttributes.password', c)],
    ['', 'A number, true or false is written as it is. A list or a group of fields is written as JSON.', '8443   or   true   or   ["OU=Staff","OU=Partners"]'],
    ['', 'Keep the first line and the order of the first three columns as they are. Lines can be added, sorted and deleted. A line left out here keeps the value it has in the app.', ''],
    ['', 'Lines whose object starts with "Example " are skipped.', 'SOURCE::Example HR'],
    ['Same value once', 'The sheet of this name is there when one sandbox value stands in several places, such as one client id in 200 workflow steps. Fill it in there once: every one of those places that is still empty in the sheet Values gets it.', ''],
  ];
}

/** The lines a template starts with, one of each kind. */
const exampleRows = (columns: string[]): ValueRow[] => {
  const each = (f: (c: string) => string) => Object.fromEntries(columns.map((c) => [c, f(c)]));
  const low = (c: string) => tenantSlug(c).toLowerCase().replace(/_/g, '-');
  return [
    { key: 'SOURCE::Example HR', field: '$.connectorAttributes.url', secret: false, values: { Sandbox: 'https://hr-test.acme.example/api', ...each((c) => `https://hr-${low(c)}.acme.example/api`) } },
    { key: 'SOURCE::Example HR', field: '$.connectorAttributes.username', secret: false, values: { Sandbox: 'svc_iga_test', ...each((c) => `svc_iga_${low(c)}`) } },
    { key: 'SOURCE::Example HR', field: '$.connectorAttributes.password', secret: true, values: each((c) => secretVarName('Example HR', 'connectorAttributes.password', c)) },
    { key: 'WORKFLOW::Example Notify', field: "$.definition.steps['HTTP Request'].attributes.url", secret: false, values: { Sandbox: 'https://desk-test.acme.example/api', ...each((c) => `https://desk-${low(c)}.acme.example/api`) } },
  ];
};

/** Files to start from, one for each form the app reads, each with examples and what the lines mean. */
export function templates(columns: string[]): { name: string; about: string; data: Buffer }[] {
  const rows = exampleRows(columns);
  const c = columns[columns.length - 1] ?? 'Production';
  const text = (t: string) => Buffer.from(t, 'utf8');
  return [
    { name: 'values-template.xlsx', about: 'Excel', data: toXlsx(rows, columns) },
    { name: 'values-template.csv', about: 'CSV, for Git and pipelines', data: text(toCsv(rows, columns)) },
    { name: `${c}.target.properties`, about: 'Target properties', data: text([
      `# Values of one tenant. The file's name starts with the tenant: ${columns.map((x) => `${x}.target.properties`).join(', ')}.`,
      '#',
      '# Each line is %%NAME%%=value. The name has letters, digits and underscores, and is the one between %% in the files',
      '# in Git, or the name shown in the plan. Spaces after the = belong to the value only when written as \\ (backslash, space).',
      '# A backslash in a value is written twice. A line that starts with # is not read. A name can stand here only once.',
      '# Passwords, tokens and keys do not belong here: such lines are not read, and the app says so.',
      '',
      '# An address',
      '%%HR_URL%%=https://hr.acme.example/api',
      '# An account, with a backslash',
      '%%HR_USER%%=ACME\\\\svc_iga',
      '# A number, and true or false: written as they are',
      '%%HR_PORT%%=8443',
      '%%HR_USE_TLS%%=true',
      '# A list, as JSON',
      '%%SEARCH_BASES%%=["OU=Staff,DC=acme,DC=example","OU=Partners,DC=acme,DC=example"]',
      ''].join('\n')) },
    { name: 'secrets-template.json', about: 'Secrets, for the deploy screen or the server', data: text(`${JSON.stringify({
      _1: 'Names and values. Keep this file where you keep passwords, and never in Git.',
      _2: `The name is ${SECRET_PREFIX}<TENANT>_<APPLICATION>_<FIELD>, in capitals, with _ for everything else. "Names of the secrets" on the page writes them for you.`,
      _3: 'Entries that start with _ are not read.',
      [secretVarName('Example HR', 'connectorAttributes.password', c)]: 'the password goes here',
      [secretVarName('Example ERP', 'connectorAttributes.client_secret', c)]: 'the client secret goes here' }, null, 2)}\n`) },
  ];
}

function fromLines(lines: string[][], columns?: string[] | Columns): Read {
  const problems: string[] = [];
  const head = (lines.shift() ?? []).map((h) => h.trim());
  const at = (name: string) => head.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  if (at('Object') < 0 || at('Field') < 0) return { rows: [], problems: ['The first line needs the columns Object and Field, then one column for each tenant. Download the table to get a file in this form.'] };
  // In a pipeline any other column is a tenant: the deployment uses the ones of its own stage and tenant.
  const fixed = (h: string) => HEAD.some((x) => x.toLowerCase() === h.toLowerCase());
  const others = head.filter((h) => h && !fixed(h));
  const list = Array.isArray(columns) ? columns : null;
  const find: Columns = typeof columns === 'function' ? columns : (h) => (/^sandbox$/i.test(h) ? 'Sandbox' : list ? list.find((c) => c.toLowerCase() === h.toLowerCase()) ?? null : h);
  const cols = head.map((h, i) => ({ i, name: h && !fixed(h) ? find(h) : null })).filter((c): c is { i: number; name: string } => !!c.name);
  const unknown = others.filter((h) => find(h) === null);
  if (unknown.length && typeof columns === 'function') return { rows: [], problems: [], ask: unknown };
  for (const h of unknown) problems.push(`The column "${h}" is no tenant of the deployment path, so it is not used.`);
  for (const c of cols) if (cols.some((x) => x.i < c.i && x.name === c.name)) problems.push(`Two columns are for ${c.name}: ${cols.filter((x) => x.name === c.name).map((x) => `"${head[x.i]}"`).join(' and ')}. The last one is used where it has a value.`);
  const rows = new Map<string, ValueRow>();
  lines.forEach((l, n) => {
    const get = (i: number) => { const v = i < 0 ? '' : (l[i] ?? ''); return v.startsWith("'") && /^'[=+\-@\t\r']/.test(v) ? v.slice(1) : v; };
    const key = get(at('Object')).trim();
    let field = get(at('Field')).trim();
    if (field && !field.startsWith('$')) field = `$.${field}`;
    if (EXAMPLE.test(key)) return;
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
    const m = /^((?:\\.|[^\\=:\s])+)\s*[=:]\s*(.*)$/.exec(l);
    const name = m ? PLACE.exec(plain(m[1])) : null;
    if (!m || !name) { problems.push(`Line ${at}: it should read %%NAME%%=value, the name in letters, digits and underscores.`); continue; }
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
  'client id', 'tenant id', 'account id', 'user id', 'subscription id', 'project id', 'org id', 'app id', 'application id', 'key id', 'user name', 'host name', 'search base', 'account name', 'service account', 'domain name', 'forest name',
  'client', 'kid', 'key alias', 'organization', 'org', 'company', 'company id', 'channel', 'queue', 'topic', 'bucket name', 'container name', 'role arn']);
/** A place on a disk or a file share, unless the field holds the path of a call. */
const DISK = /^(?:\/[^/\s]+\/[^\s]|\\\\[^\s\\]+\\|[A-Za-z]:\\)/;
const DISK_FIELD = /(file|file_?name|(?<!context|root|json|resource|request|url|x)_?path|folder|directory|share)$/i;
/** Settings of how a connector works, which no tenant has of its own. */
const NEVER = /(searchScope|sequenceNumberForEndpoint|ordinalNumberForEndpoint)$/i;
const NOT_ENDS = /(class|type|script|template|version|format|namespace|attribute|filter|rule|pattern|schema|mapping)$/i;
const ADDRESS = /^arn:[a-z-]+:\S+$|^\\\\[^\s\\]+\\\S|^(https?|ldaps?|jdbc|sftp|ftp|wss?|amqps?):\S+$|^[^\s@]+@[^\s@]+\.[^\s@]+$|^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/i;

/** Whether a field usually differs between tenants: an address, an account to sign in with, the name of an environment. */
export function differsByTenant(leaf: string, value: unknown): boolean {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean' || typeof value === 'object') return false;
  const v = String(value);
  // "local" is how a file that is uploaded by hand says that it has no server.
  if (/^\$\.|\{\{|^%%|^local$|^none$/i.test(v) || v.length > 1000) return false;
  if (DISK_FIELD.test(leaf) && DISK.test(v)) return true;
  if (v.startsWith('/')) return false;
  if (ADDRESS.test(v)) return true;
  const words = leaf.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (NEVER.test(leaf) || NOT_ENDS.test(leaf) || !words.length) return false;
  // The path of a call behind the base address, which is a field of its own.
  if (/^contextUrl$/i.test(leaf)) return false;
  return ENDS.has(words[words.length - 1]) || ENDS.has(words.slice(-2).join(' ')) || ENDS.has(words.join(''));
}

/** Where the fields that differ between tenants stand, by type. */
export const LIKELY_PARTS: Record<string, string[]> = { SOURCE: ['connectorAttributes'], WORKFLOW: ['definition'], SERVICE_DESK_INTEGRATION: ['attributes'], TRIGGER_SUBSCRIPTION: ['httpConfig', 'eventBridgeConfig'] };
const PARTS = LIKELY_PARTS;
export const RUN_STATE = /^(resMappingObj|schemaColumnMapping$|mapping$|since|status|healthy|lastAggregation|slpt|spConnector|cloud|connectorFileUpload|.*DeltaToken|deltaAggregation|encrypted|connector_files|supportEmail|issueTrackerUrl|helpUrl|docUrl|templateApplication)/;

/** The fields of an object that usually differ between tenants, with what they hold. */
export function likelyFields(it: SpItem): { path: Path; value: string }[] {
  const out: { path: Path; value: string }[] = [];
  const secret = new Set(secretPaths(it.object ?? {}, declaredSecretNames(it.object)).map(pathText));
  const walk = (n: unknown, p: Path): void => {
    if (Array.isArray(n)) { n.forEach((x, i) => walk(x, [...p, i])); return; }
    if (n && typeof n === 'object') { for (const [k, x] of Object.entries(n)) if (!RUN_STATE.test(k) && !/['\]]/.test(k)) walk(x, [...p, k]); return; }
    const leaf = String([...p].reverse().find((k) => typeof k === 'string') ?? '');
    if (!secret.has(pathText(p)) && !looksSecret(leaf, n) && !secretInText(String(n)) && differsByTenant(leaf, n)) out.push({ path: p, value: String(n) });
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
  const seen = new Set<string>();
  const by = new Map(saved.map((r) => [`${r.key}|${r.field}`.toLowerCase(), r]));
  const there = stages.map((s) => ({ name: s.name, items: new Map(s.items.map((i) => [keyOf(i).toLowerCase(), i])) }));
  for (const it of sandbox) {
    const key = keyOf(it);
    // Two objects of one name can't be told apart, here or in a deployment: one set of rows stands for them.
    if (!PARTS[key.split('::')[0]] || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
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
  for (const r of saved) if (!out.some((x) => sameKey(x.key, r.key) && x.field.toLowerCase() === r.field.toLowerCase())) out.push({ ...r, now: {}, newIn: [] });
  return out.sort((a, b) => a.key.localeCompare(b.key) || Number(a.secret) - Number(b.secret) || a.field.localeCompare(b.field));
}

/** The variable the app looks for by itself for a secret in one tenant. */
export const automaticName = (key: string, field: string, tenant: string): string => secretVarName(key.split('::').slice(1).join('::'), field.replace(/^\$\./, ''), tenant);

/** The fields of an object that have a value given for this tenant, also in a row that names several objects. */
export const givenPaths = (key: string, values: TenantValue[], tenants: string[]): Set<string> =>
  new Set(values.filter((v) => v.any === true && !v.inside && TABLE_PATH.test(v.path) && v.types.some((t) => t.toLowerCase() === key.toLowerCase()) && valueFor(v, tenants) !== undefined).map((v) => v.path));

/** Likely fields of an object that nobody gave a value for in this tenant. The sandbox's own value, given on purpose, counts as one. */
export function withoutValue(it: SpItem, values: TenantValue[], tenants: string[], replaced: Set<string>): { path: Path; value: string }[] {
  const given = givenPaths(keyOf(it), values, tenants);
  return likelyFields(it).filter((f) => !replaced.has(pathText(f.path)) && !given.has(fieldPath(f.path)));
}
