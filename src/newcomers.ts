/**
 * A new identity profile makes a person of every account its source has, and roles with a rule give themselves to whoever fits it. So a
 * deployment that holds no role can still hand out access to thousands. Which roles, and to about how many, is worked out from accounts
 * of the source before anything is deployed.
 */
import { fits } from './impact';

export interface Newcomers { profile: string; source: string; people: number; looked: number; roles: { name: string; people: number }[]; perhaps: string[] }

const twoFigures = (x: number): number => { const f = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, x))) - 1); return Math.round(x / f) * f; };

/** One person who is there already: the account on a source (undefined: none, or more than one) and the value of an identity attribute (undefined: it changes as well). */
export interface OneOf { account: (source: string) => Record<string, unknown> | undefined; identity: (name: string) => string | undefined }

/** What a mapping makes of an account. Undefined: this kind of transform only SailPoint can work out. */
export function valueFrom(def: any, account: Record<string, unknown>, transforms: Map<string, any>, depth = 0, of1?: OneOf): string | undefined {
  if (!def || depth > 12) return undefined;
  if (typeof def === 'string') return def;
  const a = def.attributes ?? {}, of = (x: any) => valueFrom(x, account, transforms, depth + 1, of1);
  const input = (): string | undefined => (a.input === undefined ? undefined : of(a.input));
  const text = (f: (s: string) => string): string | undefined => { const v = input(); return v === undefined ? undefined : f(v); };
  switch (def.type) {
    case 'accountAttribute': {
      if (a.accountPropertyFilter || a.accountFilter || a.accountSortAttribute) return undefined;
      const row = of1 ? of1.account(String(a.sourceName ?? '')) : account;
      return row && !Array.isArray(row[a.attributeName]) ? String(row[a.attributeName] ?? '') : undefined;
    }
    case 'identityAttribute': return of1?.identity(String(a.name ?? ''));
    case 'replace': {
      // Java and JavaScript read these alike, but for flags inside the pattern and possessive or named parts.
      if (typeof a.regex !== 'string' || typeof (a.replacement ?? '') !== 'string' || /\(\?[^:=!]|[*+?}]\+|\\[pPQEGZAz]/.test(a.regex)) return undefined;
      try { const re = new RegExp(a.regex, 'g'); return text((s) => s.replace(re, a.replacement ?? '')); } catch { return undefined; }
    }
    case 'static': return typeof a.value === 'string' && !/[$#]/.test(a.value) ? a.value : undefined;
    case 'lower': return text((s) => s.toLowerCase());
    case 'upper': return text((s) => s.toUpperCase());
    case 'trim': return text((s) => s.trim());
    case 'lookup': return text((s) => String(a.table?.[s] ?? a.table?.default ?? ''));
    case 'concat': { const parts = (a.values ?? []).map(of); return parts.includes(undefined) ? undefined : parts.join(''); }
    case 'firstValid': for (const x of a.values ?? []) { const v = of(x); if (v === undefined) return undefined; if (v) return v; } return '';
    case 'reference': {
      const t = transforms.get(String(a.id ?? ''));
      return t ? of({ type: t.type, attributes: { ...(t.attributes ?? {}), input: t.attributes?.input ?? a.input } }) : undefined;
    }
    default: return undefined;
  }
}

/** Roles whose rule takes people made of these accounts. `total`: accounts the source has altogether. */
export function rolesForNewcomers(profile: { name: string; config: any }, source: { name: string; id: string }, accounts: Record<string, unknown>[], total: number,
  roles: { name: string; criteria: any }[], transforms: Map<string, any>): Newcomers {
  const hits = new Map<string, number>(), perhaps = new Set<string>();
  for (const acc of accounts) {
    const values = new Map<string, string>(), unknown = new Set<string>();
    for (const m of profile.config?.attributeTransforms ?? []) {
      const k = String(m.identityAttributeName ?? '').toLowerCase(), v = valueFrom(m.transformDefinition, acc, transforms);
      if (v === undefined) unknown.add(k); else values.set(k, v);
    }
    for (const r of roles) {
      const yes = fits(r.criteria, values, { unknown, account: { sourceId: source.id, values: acc } });
      if (yes) hits.set(r.name, (hits.get(r.name) ?? 0) + 1); else if (yes === null) perhaps.add(r.name);
    }
  }
  const scale = accounts.length ? Math.max(1, total / accounts.length) : 0;
  return { profile: profile.name, source: source.name, people: total, looked: accounts.length,
    roles: [...hits].map(([name, n]) => ({ name, people: scale === 1 ? n : twoFigures(n * scale) })).sort((x, y) => y.people - x.people || x.name.localeCompare(y.name)), perhaps: [...perhaps].filter((n) => !hits.has(n)).sort() };
}
