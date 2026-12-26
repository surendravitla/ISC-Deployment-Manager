/**
 * Values per tenant: one placeholder name, where it applies, and a value for each tenant. Deploys replace the
 * sandbox's value with the target's; Git exports replace it with %%NAME%%, so the same files fit every tenant.
 * Paths are a small JSONPath subset: $.a.b, $..b (any depth), $.a[*].b and $.a[0].
 */
import { TenantValue } from './extras';
import { AppliedSubstitution } from './governance';
import { Path, pathText } from './secrets';
import { ExportDoc, SpItem, keyOf } from './spconfig';

type Tok = { key: string } | { any: true } | { index: number } | { deep: string };

export function parsePath(p: string): Tok[] {
  const out: Tok[] = [];
  const re = /\.\.([A-Za-z0-9_-]+)|\.([A-Za-z0-9_-]+)|\[\*\]|\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  const body = p.replace(/^\$/, '');
  while ((m = re.exec(body))) {
    if (m[1]) out.push({ deep: m[1] });
    else if (m[2]) out.push({ key: m[2] });
    else if (m[3]) out.push({ index: Number(m[3]) });
    else out.push({ any: true });
  }
  return out;
}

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

const applies = (v: TenantValue, type: string) => !v.types.length || v.types.includes(type);

/** Walks every string of an object, calling fn with its path; fn may return a new value. */
export function rewrite(obj: unknown, fn: (value: string, p: Path) => string | undefined, p: Path = []): unknown {
  if (typeof obj === 'string') { const r = fn(obj, p); return r === undefined ? obj : r; }
  if (Array.isArray(obj)) return obj.map((x, i) => rewrite(x, fn, [...p, i]));
  if (obj && typeof obj === 'object') return Object.fromEntries(Object.entries(obj).map(([k, x]) => [k, rewrite(x, fn, [...p, k])]));
  return obj;
}

/**
 * Replaces the sandbox's values by the target's in a deployment's objects. Returns the new bundle, what was
 * replaced, and blockers for placeholders whose sandbox value occurs but the target has no value.
 */
export function applyTenantValues(bundle: ExportDoc, values: TenantValue[], target: string[]): { bundle: ExportDoc; applied: AppliedSubstitution[]; missing: string[] } {
  const applied: AppliedSubstitution[] = [];
  const missing = new Set<string>();
  const objects = bundle.objects.map((it: SpItem) => {
    const key = keyOf(it);
    const type = key.split('::')[0];
    const object = rewrite(it.object, (s, p) => {
      for (const v of values) {
        const from = v.values.Sandbox;
        if (!from || !applies(v, type) || s !== from) continue;
        if (v.path && !pathMatches(parsePath(v.path), p)) continue;
        const to = valueFor(v, target);
        if (to === undefined) { missing.add(`${v.name} is used in ${key} (${pathText(p)}) but has no value for ${target[target.length - 1]}. Add it under Settings, Values per tenant.`); return undefined; }
        applied.push({ key, path: pathText(p), from, to, value: v.name });
        return to;
      }
      return undefined;
    });
    return { ...it, object } as SpItem;
  });
  return { bundle: { ...bundle, objects }, applied, missing: [...missing] };
}

/** The sandbox's values replaced by %%NAME%% placeholders (for Git exports). */
export function toPlaceholders(it: SpItem, values: TenantValue[]): { object: unknown; replaced: { name: string; value: string; path: string }[] } {
  const type = String(it.self?.type);
  const replaced: { name: string; value: string; path: string }[] = [];
  const object = rewrite(it.object, (s, p) => {
    for (const v of values) {
      const from = v.values.Sandbox;
      if (!from || !applies(v, type) || s !== from) continue;
      if (v.path && !pathMatches(parsePath(v.path), p)) continue;
      replaced.push({ name: v.name, value: from, path: pathText(p) });
      return `%%${v.name}%%`;
    }
    return undefined;
  });
  return { object, replaced };
}

/** Sandbox values still present after placeholders were put in (inside longer text, or outside the given path). */
export function leftoverValues(obj: unknown, values: TenantValue[], type?: string): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  rewrite(obj, (s, p) => {
    for (const v of values) {
      const sb = v.values.Sandbox;
      if (!sb) continue;
      // A very short value (a delimiter, a digit) is in almost any text: it only counts as left over where a
      // field of its own object types is exactly that value.
      if (sb.length <= SHORT) {
        if (s === sb && (!type || !v.types?.length || v.types.includes(type))) out.push({ name: v.name, path: pathText(p) });
      } else if (s.includes(sb)) out.push({ name: v.name, path: pathText(p) });
    }
    return undefined;
  });
  return out;
}

/** Sandbox values this short are matched whole, never inside longer text. */
const SHORT = 3;
