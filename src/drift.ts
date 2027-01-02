/** Compare two normalized snapshots and render a change-board-friendly Markdown report. */
import { fromDifference } from './textdiff';
import { Normalized, ordered, stable } from './spconfig';

export interface Change {
  path: string;
  left: unknown;
  right: unknown;
}

export interface DriftResult {
  onlyLeft: string[];
  onlyRight: string[];
  changed: Record<string, Change[]>;
  warnings: string[];
}

export const hasDrift = (r: DriftResult): boolean => r.onlyLeft.length > 0 || r.onlyRight.length > 0 || Object.keys(r.changed).length > 0;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const LIST_KEYS = ['identityAttributeName', 'name', 'attributeName', 'key', 'id', 'type'];

/** A field that names every item in both lists uniquely, so items can be matched by it. */
function listKey(a: unknown[], b: unknown[]): string | null {
  const items = [...a, ...b];
  if (!items.length || !items.every(isObj)) return null;
  for (const k of LIST_KEYS) {
    if (items.every((x) => k in (x as object))) {
      const uniq = (xs: unknown[]) => new Set(xs.map((x) => stable(said((x as any)[k])))).size === xs.length;
      if (uniq(a) && uniq(b)) return k;
    }
  }
  return null;
}

/** A key made of several fields, without those that hold nothing: SailPoint fills them in where a file leaves them out. */
const said = (v: unknown): unknown => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined)) : v);

/** SailPoint finds a person by name whatever its capitals: "Avery.Acme" and "avery.acme" are one person. */
const samePerson = (a: any, b: any): boolean => a?.type === 'IDENTITY' && b?.type === 'IDENTITY' && typeof a.name === 'string' && typeof b.name === 'string' && a.name.toLowerCase() === b.name.toLowerCase();
const byKey = (x: any, k: string): string => (k === 'name' && x?.type === 'IDENTITY' ? stable(String(x.name).toLowerCase()) : stable(said(x[k])));

const label = (v: unknown): string => (typeof v === 'string' ? v : stable(v));

const nothing = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length);

function diff(a: unknown, b: unknown, path = ''): Change[] {
  // No settings, or an empty set of them: the same.
  if (path && nothing(a) && nothing(b)) return [];
  if (Array.isArray(a) && Array.isArray(b) && stable(a) !== stable(b)) {
    const k = listKey(a, b);
    if (k) {
      const left = new Map(a.map((x: any) => [byKey(x, k), x]));
      const right = new Map(b.map((x: any) => [byKey(x, k), x]));
      const out: Change[] = [];
      for (const key of [...new Set([...left.keys(), ...right.keys()])].sort()) {
        const l = left.get(key);
        const r = right.get(key);
        const p = `${path}[${label((l ?? r)[k])}]`;
        out.push(...(left.has(key) && right.has(key) ? diff(l, r, p) : [{ path: p, left: l ?? null, right: r ?? null }]));
      }
      // The same parts in another order: that counts where the order means something.
      const inOrder = (xs: unknown[]) => xs.map((x: any) => label(x[k]));
      if (!out.length && ordered.has(a) && ordered.has(b) && stable(inOrder(a)) !== stable(inOrder(b))) out.push({ path: `${path} (order)`, left: inOrder(a), right: inOrder(b) });
      return out;
    }
    if (a.length === b.length) return a.flatMap((x, i) => diff(x, b[i], `${path}[${i}]`));
  }
  if (isObj(a) && isObj(b)) {
    const out: Change[] = [];
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      const p = path ? `${path}.${k}` : k;
      if (k === 'name' && samePerson(a, b)) continue;
      // A field one side leaves out and the other holds as empty is the same thing: nothing there.
      if (!(k in a)) { if (!nothing(b[k])) out.push({ path: p, left: null, right: b[k] }); }
      else if (!(k in b)) { if (!nothing(a[k])) out.push({ path: p, left: a[k], right: null }); }
      else out.push(...diff(a[k], b[k], p));
    }
    return out;
  }
  // A person whose id stands in a text or a field by itself is shown by the user name, and that one has other capitals in another tenant.
  const person = (v: unknown): string => stable(v).replace(/IDENTITY::[^"',;)\]}<>]+/g, (x) => x.toLowerCase());
  return stable(a) === stable(b) || (typeof a === 'string' && typeof b === 'string' && a.includes('IDENTITY::') && person(a) === person(b)) ? [] : [{ path: path || '(root)', left: a ?? null, right: b ?? null }];
}

function looksNonEmployee(o: Record<string, any>): boolean {
  const blob = `${o.type ?? ''} ${o.connector ?? ''} ${o.connectorName ?? ''}`.toLowerCase();
  return blob.includes('non-employee') || blob.replace(/[\s-]/g, '').includes('nonemployee');
}

export function compare(left: Normalized, right: Normalized): DriftResult {
  const res: DriftResult = {
    onlyLeft: Object.keys(left).filter((k) => !(k in right)).sort(),
    onlyRight: Object.keys(right).filter((k) => !(k in left)).sort(),
    changed: {},
    warnings: [],
  };
  for (const key of Object.keys(left).filter((k) => k in right).sort()) {
    const changes = diff(left[key], right[key]);
    if (changes.length) res.changed[key] = changes;
  }
  for (const key of [...res.onlyLeft, ...Object.keys(res.changed)]) {
    const type = key.split('::')[0];
    if (type === 'SOURCE' && looksNonEmployee(left[key] ?? {})) {
      res.warnings.push(`${key}: looks like a Non-Employee source - cannot be deployed, handle manually.`);
    }
    if (type === 'RULE') res.warnings.push(`${key}: cloud rule - needs SailPoint rule review before it can exist in the target.`);
  }
  return res;
}

/** Set by SailPoint when an identity profile starts to use a source: never written by a deployment. */
export const PROFILE_PATHS = new Set(['cloudAuthoritativeSourcePrecedence', 'cloudIdentityProfileName', 'cloudExternalId', 'cloudDisplayName'].map((f) => `connectorAttributes.${f}`));
/** Written by adding the deployment's fields to what the target has. */
/** Types written field by field: one the deployment's copy doesn't mention stays as the target has it. */
const MERGED = new Set(['PASSWORD_POLICY', 'BRANDING_CONFIG', 'GOVERNANCE_GROUP', 'ACCESS_PROFILE', 'ROLE', 'FORM_DEFINITION', 'WORKFLOW', 'SOD_POLICY', 'LIFECYCLE_STATE', 'TRIGGER_SUBSCRIPTION', 'SERVICE_DESK_INTEGRATION', 'APPLICATION']);
/** Who is in a governance group belongs to each tenant: read, compared within one tenant, never written to another. */
export const isMember = (key: string, path: string): boolean => key.startsWith('GOVERNANCE_GROUP::') && /^members\b/.test(path);
const CONNECTOR_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MADE_WITH = new Set(['authoritative', 'provisionAsCsv', 'connectorScriptName']);
const plainWord = (v: unknown) => String(v ?? '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();

/**
 * The same comparison for a deployment: what it would change. A source keeps every setting the sandbox doesn't have,
 * whichever way it is written, and SailPoint adds some of its own to a new source. Those are no change; neither is the
 * connector type, which SailPoint writes "Delimited File" on one source and "DelimitedFile" on another.
 */
export function compareForDeploy(sandbox: Normalized, target: Normalized): DriftResult & { stays: Record<string, string[]>; fixed: Record<string, string[]> } {
  const res = compare(sandbox, target);
  const stays: Record<string, string[]> = {}, fixed: Record<string, string[]> = {};
  for (const [key, changes] of Object.entries(res.changed)) {
    if (MERGED.has(key.split('::')[0])) {
      // Only the fields the deployment has are written, so a file in Git may hold a few of them.
      const own = changes.filter((c) => !isMember(key, c.path) && !(c.left === null && /^[^.[]+$/.test(c.path) && (!(c.path in (sandbox[key] ?? {}))
        // SailPoint gives a lifecycle state one of these when it has none.
        || c.path === 'identityState')));
      if (own.length < changes.length) stays[key] = changes.filter((c) => !own.includes(c) && !isMember(key, c.path)).map((c) => c.path);
      if (!stays[key]?.length) delete stays[key];
      if (own.length) res.changed[key] = own; else delete res.changed[key];
      continue;
    }
    if (!key.startsWith('SOURCE::')) continue;
    // A field the deployment's copy doesn't mention (a file in Git may hold a few), or a schema or provisioning policy it doesn't have, is not written.
    const mine = sandbox[key] as Record<string, any> ?? {};
    const unsaid = (path: string): boolean => {
      if (/^(schemas|provisioningPolicies)\[[^\]]+\]$/.test(path)) return true;
      if (path.endsWith(']')) return false;
      const m = /^schemas\[([^\]]+)\](?:\.attributes\[([^\]]+)\])?\.([^.[\]]+)$/.exec(path);
      if (!m) return /^[^.[]+$/.test(path) && !(path in mine);
      const schema = (mine.schemas ?? []).find((s: any) => s?.name === m[1]);
      const at = m[2] ? (schema?.attributes ?? []).find((a: any) => a?.name === m[2]) : schema;
      return !!at && !(m[3] in at);
    };
    const onlyThere = changes.filter((c) => c.left === null && (unsaid(c.path) || (c.path.startsWith('connectorAttributes.') && !c.path.endsWith(']'))));
    // Set when a source is made; SailPoint lets nobody change them afterwards, so they are told and not planned.
    const set = changes.filter((c) => MADE_WITH.has(c.path) && plainWord(c.left) !== plainWord(c.right) && !onlyThere.includes(c));
    if (set.length) fixed[key] = set.map((c) => c.path);
    const left = changes.filter((c) => !onlyThere.includes(c) && !PROFILE_PATHS.has(c.path) && !MADE_WITH.has(c.path)
      // Another spelling of the type, or another word for it while the connector is the same.
      // A source on a connector of the company's own has the connector's id there, another one in each tenant.
      && !(c.path === 'type' && (plainWord(c.left) === plainWord(c.right) || CONNECTOR_ID.test(String(c.left)) || CONNECTOR_ID.test(String(c.right)) || (!!mine.connectorClass && mine.connectorClass === (target[key] as any)?.connectorClass))));
    if (onlyThere.length) stays[key] = onlyThere.map((c) => c.path);
    if (left.length) res.changed[key] = left; else delete res.changed[key];
  }
  return { ...res, stays, fixed };
}

const sides = (a: unknown, b: unknown): [string, string] => fromDifference(typeof a === 'string' ? a : stable(a), typeof b === 'string' ? b : stable(b), 160);

export function toMarkdown(res: DriftResult, leftName: string, rightName: string, maxFields = 15): string {
  const L = [`# Configuration drift: ${leftName} → ${rightName}`, '',
    `**Only in ${leftName}:** ${res.onlyLeft.length} · **Only in ${rightName}:** ${res.onlyRight.length} · **Different:** ${Object.keys(res.changed).length}`, ''];
  if (res.warnings.length) L.push('## ⚠️ Needs manual handling', '', ...[...new Set(res.warnings)].sort().map((w) => `- ${w}`), '');
  if (res.onlyLeft.length) L.push(`## Only in ${leftName} (would be added by a deployment)`, '', ...res.onlyLeft.map((k) => `- \`${k}\``), '');
  if (res.onlyRight.length) L.push(`## Only in ${rightName} (a deploy will NOT delete these)`, '', ...res.onlyRight.map((k) => `- \`${k}\``), '');
  const changed = Object.entries(res.changed);
  if (changed.length) {
    L.push('## Different', '');
    for (const [key, changes] of changed) {
      L.push(`### \`${key}\` - ${changes.length} field${changes.length === 1 ? '' : 's'}`, '', `| Field | ${leftName} | ${rightName} |`, '|---|---|---|');
      for (const c of changes.slice(0, maxFields)) L.push(`| \`${c.path}\` | ${sides(c.left, c.right).join(' | ')} |`.replace(/\n/g, ' '));
      if (changes.length > maxFields) L.push(`| ... ${changes.length - maxFields} more | | |`);
      L.push('');
    }
  }
  if (!hasDrift(res)) L.push('No drift detected.');
  return `${L.join('\n')}\n`;
}
