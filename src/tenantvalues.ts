/**
 * Values per tenant: one placeholder name, where it applies, and a value for each tenant. Deploys replace the
 * sandbox's value with the target's; Git exports replace it with %%NAME%%, so the same files fit every tenant.
 * A value can also stand inside longer text (when asked for), and for a number, true or false, or a list at its own path;
 * in files those are %%NAME:number%%, %%NAME:boolean%% and %%NAME:json%%.
 * Paths are a small JSONPath subset: $.a.b, $..b (any depth), $.a[*].b, $.a[0] and $.a['a name with spaces'].
 */
import { parseBig } from './bignumbers';
import { TenantValue } from './extras';
import { AppliedSubstitution } from './governance';
import { Path, pathText } from './secrets';
import { ExportDoc, SpItem, keyOf, stable } from './spconfig';

type Tok = { key: string } | { any: true } | { index: number } | { deep: string };

const parsedPaths = new Map<string, Tok[]>();

export function parsePath(p: string): Tok[] {
  const known = parsedPaths.get(p);
  if (known) return known;
  const out: Tok[] = [];
  const re = /\.\.([A-Za-z0-9_-]+)|\.([A-Za-z0-9_-]+)|\[\*\]|\[(\d+)\]|\['([^'\]]+)'\]/g;
  let m: RegExpExecArray | null;
  const body = p.replace(/^\$/, '');
  while ((m = re.exec(body))) {
    if (m[1]) out.push({ deep: m[1] });
    else if (m[2]) out.push({ key: m[2] });
    else if (m[3]) out.push({ index: Number(m[3]) });
    else if (m[4]) out.push({ key: m[4] });
    else out.push({ any: true });
  }
  if (parsedPaths.size > 5000) parsedPaths.clear();
  parsedPaths.set(p, out);
  return out;
}

/** The path of one field as a value per tenant writes it. */
export const fieldPath = (p: Path): string => p.reduce<string>((s, k) => s + (typeof k === 'number' ? `[${k}]` : /^[A-Za-z0-9_-]+$/.test(k) ? `.${k}` : `['${k}']`), '$');

/** True when a concrete path matches the pattern. */
export function pathMatches(pattern: Tok[], p: Path): boolean {
  const go = (i: number, j: number): boolean => {
    if (i === pattern.length) return j === p.length;
    const t = pattern[i];
    if ('deep' in t) {
      for (let k = j; k < p.length; k++) if (p[k] === t.deep && go(i + 1, k + 1)) return true;
      return false;
    }
    if (j >= p.length) return false;
    if ('any' in t) return typeof p[j] === 'number' && go(i + 1, j + 1);
    if ('index' in t) return p[j] === t.index && go(i + 1, j + 1);
    return p[j] === t.key && go(i + 1, j + 1);
  };
  return go(0, 0);
}

/** The value names a tenant or stage uses: its stage name first, then its tenant name. */
export const valueFor = (v: TenantValue, names: string[]): string | undefined => names.map((n) => v.values[n]).find((x) => x !== undefined && x !== '');

/** The same object: a table read from a file has no blanks at the end of a name, and SailPoint has names that end with one. */
export const sameKey = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether a value applies to an object: any, its type, or the object itself (SOURCE::HR). */
export const applies = (v: TenantValue, key: string): boolean => {
  const type = key.split('::')[0];
  return !v.types.length || v.types.some((t) => (t.includes('::') ? sameKey(t, key) : t === type));
};

/** The values for an object: first those for one place of just this object, which win over shared ones. */
const forObject = (values: TenantValue[], key: string): TenantValue[] => {
  const own = (v: TenantValue) => (v.any && v.types.length && v.types.every((t) => t.includes('::')) ? 0 : 1);
  return values.filter((v) => applies(v, key)).sort((a, b) => own(a) - own(b));
};

type Kind = 'text' | 'number' | 'boolean' | 'json';

const parsed = (t: string): unknown => { try { return parseBig(t); } catch { return undefined; } };

/** What a value's text is as a number, yes or no, or a list: the same kind as what it replaces. Undefined when it isn't one. */
export function typedValue(kind: Kind, text: string): unknown {
  if (kind === 'text') return text;
  const t = text.trim();
  if (kind === 'number') return t !== '' && Number.isFinite(Number(t)) ? parseBig(/^-?\d+$/.test(t) ? String(BigInt(t)) : JSON.stringify(Number(t))) : undefined;
  if (kind === 'boolean') return /^(true|false)$/i.test(t) ? t.toLowerCase() === 'true' : undefined;
  const v = parsed(t);
  return v && typeof v === 'object' ? v : undefined;
}

/**
 * Finds where a sandbox value stands. A whole text always counts. A number, a yes or no, and a list or group of fields
 * count only at the value's own path, since "1" or "true" is almost anywhere. Inside longer text only when asked for.
 */
function hits(v: TenantValue, key: string, node: unknown, p: Path): Kind | 'inside' | null {
  const from = v.values.Sandbox;
  if ((!from && !v.any) || !applies(v, key) || (v.path && !pathMatches(parsePath(v.path), p))) return null;
  if (v.any && v.path) return node === null || typeof node === 'string' ? 'text' : typeof node === 'object' ? 'json' : (typeof node as Kind);
  if (typeof node === 'string') return node === from ? 'text' : v.inside && from.length > SHORT && node.includes(from) ? 'inside' : null;
  if (!v.path) return null;
  if (typeof node === 'string' && /^\u2063-?\d+$/.test(node)) return node.slice(1) === from.trim() ? 'number' : null;
  if (typeof node === 'number' || typeof node === 'boolean') return String(node) === from.trim() ? (typeof node as Kind) : null;
  if (node && typeof node === 'object') { const f = typedValue('json', from); return f !== undefined && stable(f) === stable(node) ? 'json' : null; }
  return null;
}

const said = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v) ?? '');

/** Walks every value of an object, the outer ones first; fn may return { to } to put something else there. */
function rewriteAll(obj: unknown, fn: (value: unknown, p: Path) => { to: unknown } | undefined, p: Path = []): unknown {
  const r = p.length ? fn(obj, p) : undefined;
  if (r) return r.to;
  if (Array.isArray(obj)) return obj.map((x, i) => rewriteAll(x, fn, [...p, i]));
  if (obj && typeof obj === 'object') return Object.fromEntries(Object.entries(obj).map(([k, x]) => [k, rewriteAll(x, fn, [...p, k])]));
  return obj;
}

/** Walks every string of an object, calling fn with its path; fn may return a new value. */
export function rewrite(obj: unknown, fn: (value: string, p: Path) => unknown, p: Path = []): unknown {
  if (typeof obj === 'string') { const r = fn(obj, p); return r === undefined ? obj : r; }
  if (Array.isArray(obj)) return obj.map((x, i) => rewrite(x, fn, [...p, i]));
  if (obj && typeof obj === 'object') return Object.fromEntries(Object.entries(obj).map(([k, x]) => [k, rewrite(x, fn, [...p, k])]));
  return obj;
}

export const wrongKind = (name: string, key: string, p: Path, kind: string, tenant: string): string =>
  `${name} stands for ${kind === 'number' ? 'a number' : kind === 'boolean' ? 'true or false' : 'a list or group of fields (JSON)'} in ${key} (${pathText(p)}), and its value for ${tenant} isn't one. Correct it under Settings, Values per tenant.`;

/**
 * Replaces the sandbox's values by the target's in a deployment's objects. Returns the new bundle, what was
 * replaced, and blockers for placeholders whose sandbox value occurs but the target has no value.
 */
export function applyTenantValues(bundle: ExportDoc, values: TenantValue[], target: string[]): { bundle: ExportDoc; applied: AppliedSubstitution[]; missing: string[] } {
  const applied: AppliedSubstitution[] = [];
  const missing = new Set<string>();
  const objects = bundle.objects.map((it: SpItem) => {
    const key = keyOf(it);
    const mine = forObject(values, key);
    const object = !mine.length ? it.object : rewriteAll(it.object, (node, p) => {
      let text = typeof node === 'string' ? node : null;
      for (const v of mine) {
        const kind = hits(v, key, text ?? node, p);
        if (!kind) continue;
        const from = v.any ? said(node) : v.values.Sandbox;
        const to = valueFor(v, target);
        if (to === undefined) { missing.add(`${v.name} is used in ${key} (${pathText(p)}) but has no value for ${target[target.length - 1]}. Add it under Settings, Values per tenant.`); return undefined; }
        if (kind === 'inside') { text = text!.split(from).join(to); applied.push({ key, path: pathText(p), from, to, value: v.name }); continue; }
        const t = typedValue(kind, to);
        if (t === undefined) { missing.add(wrongKind(v.name, key, p, kind, target[target.length - 1])); return undefined; }
        if (stable(t) === stable(node)) return v.any ? { to: node } : undefined; // its own value is the sandbox's: a shared one doesn't change it
        applied.push({ key, path: pathText(p), from, to, value: v.name });
        return { to: t };
      }
      return text !== null && text !== node ? { to: text } : undefined;
    });
    return { ...it, object } as SpItem;
  });
  return { bundle: { ...bundle, objects }, applied, missing: [...missing] };
}

/** The sandbox's values replaced by %%NAME%% placeholders (for Git exports). */
export function toPlaceholders(it: SpItem, values: TenantValue[]): { object: unknown; replaced: { name: string; value: string; path: string }[] } {
  const key = keyOf(it);
  const replaced: { name: string; value: string; path: string }[] = [];
  const mine = forObject(values, key);
  const object = rewriteAll(it.object, (node, p) => {
    let text = typeof node === 'string' ? node : null;
    for (const v of mine) {
      const kind = hits(v, key, text ?? node, p);
      if (!kind) continue;
      replaced.push({ name: v.name, value: v.any ? said(node) : v.values.Sandbox, path: pathText(p) });
      if (kind !== 'inside') return { to: `%%${v.name}${kind === 'text' ? '' : `:${kind}`}%%` };
      text = text!.split(v.values.Sandbox).join(`%%${v.name}%%`);
    }
    return text !== null && text !== node ? { to: text } : undefined;
  });
  return { object, replaced };
}

/** Sandbox values still present after placeholders were put in (inside longer text, or outside the given path). */
export function leftoverValues(obj: unknown, values: TenantValue[], key?: string): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  rewrite(obj, (s, p) => {
    for (const v of values) {
      const sb = v.values.Sandbox;
      if (!sb) continue;
      // A value kept to named objects says nothing about the others.
      if (key && v.types.some((t) => t.includes('::')) && !applies(v, key)) continue;
      // A very short value (a delimiter, a digit) is in almost any text: it only counts as left over where a
      // field of its own object types is exactly that value.
      if (sb.length <= SHORT) {
        if (s === sb && (!key || applies(v, key))) out.push({ name: v.name, path: pathText(p) });
      } else if (s.includes(sb)) out.push({ name: v.name, path: pathText(p) });
    }
    return undefined;
  });
  return out;
}

/**
 * After the values were put in: places that still hold the source tenant's value inside longer text, or outside the path set for it.
 * What the target's own value holds anyway, and a value both tenants share, is no mistake.
 */
export function stillFromSource(it: SpItem, values: TenantValue[], target: string[]): { name: string; path: string }[] {
  const own = values.filter((v) => { const to = valueFor(v, target); return !!v.values.Sandbox && to !== undefined && !to.includes(v.values.Sandbox); });
  const seen = new Set<string>();
  return leftoverValues(it.object, own, keyOf(it)).filter((l) => !seen.has(`${l.name}|${l.path}`) && !!seen.add(`${l.name}|${l.path}`));
}

/** Sandbox values this short are matched whole, never inside longer text. */
const SHORT = 3;
