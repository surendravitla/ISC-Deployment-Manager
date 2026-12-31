/**
 * Keeps production's own addresses and accounts. An object that is in the target already has its own there: the sandbox's address or user
 * name must not take their place because somebody changed something else. What is meant to change is given as a value per tenant, or
 * asked for when planning. Also finds what of the sandbox stays in an object: its tenant's address, a password in code.
 */
import type { AppliedSubstitution } from './governance';
import type { TenantValue } from './extras';
import { declaredSecretNames, looksSecret, matchEntries, pathText, Path, secretPaths } from './secrets';
import { ExportDoc, SpItem, keyOf } from './spconfig';
import { LIKELY_PARTS, RUN_STATE, differsByTenant, givenPaths } from './valuetable';
import { fieldPath } from './tenantvalues';

/** Each field of an object in the target that usually differs between tenants and that the sandbox would replace. */
export function ownFields(it: SpItem, there: SpItem, given: Set<string>): { path: Path; from: string; to: string }[] {
  const out: { path: Path; from: string; to: string }[] = [];
  const secret = new Set(secretPaths(it.object ?? {}, declaredSecretNames(it.object)).map(pathText));
  const walk = (a: unknown, b: unknown, p: Path): void => {
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.some((x) => x && typeof x === 'object')) for (const [i, j] of pairsOf(a, b)) walk(a[i], b[j], [...p, i]);
      // A list of texts, such as the servers of a domain, is one value.
      else if (JSON.stringify([...a].sort()) !== JSON.stringify([...b].sort()) && a.length && b.length && a.every((x) => typeof x === 'string') && differsByTenant(leafOf(p), a[0]) && !given.has(fieldPath(p))) out.push({ path: p, from: a.join(', '), to: b.join(', ') });
      return;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      for (const [k, x] of Object.entries(a)) if (!RUN_STATE.test(k) && k in (b as object)) walk(x, (b as any)[k], [...p, k]);
      return;
    }
    const leaf = leafOf(p);
    if (a === b || String(a) === String(b) || secret.has(pathText(p)) || looksSecret(leaf, a) || given.has(fieldPath(p))) return;
    if (differsByTenant(leaf, a) && differsByTenant(leaf, b)) out.push({ path: p, from: String(a), to: String(b) });
  };
  for (const part of LIKELY_PARTS[String(it.self?.type)] ?? []) walk((it.object as any)?.[part], (there.object as any)?.[part], [part]);
  return out;
}
/** Entries that stand for the same thing. One on each side is the same one, also when its address is what differs. */
const pairsOf = (a: unknown[], b: unknown[]): [number, number][] => (a.length === 1 && b.length === 1 ? [[0, 0]] : matchEntries(a, b)?.pairs ?? []);
const leafOf = (p: Path): string => String([...p].reverse().find((k) => typeof k === 'string') ?? '');

function targetValue(it: SpItem, there: SpItem, path: Path): unknown {
  let a: any = it.object, b: any = there.object;
  for (const k of path) {
    if (typeof k === 'number') { const j = pairsOf(a, b).find(([i]) => i === k)?.[1]; if (j === undefined) return undefined; a = a[k]; b = b[j]; }
    else { a = a?.[k]; b = b?.[k]; }
  }
  return b;
}

/**
 * The bundle with the target's own values in those fields (`keep`), and what they are. Fields somebody gave a value for in this tenant are
 * left to that value.
 */
export function ownValues(bundle: ExportDoc, there: ExportDoc, o: { keep: boolean; values: TenantValue[]; tenants: string[]; applied: AppliedSubstitution[] }): { bundle: ExportDoc; own: AppliedSubstitution[] } {
  const now = new Map(there.objects.map((x) => [keyOf(x).toLowerCase(), x]));
  const own: AppliedSubstitution[] = [];
  const objects = bundle.objects.map((it) => {
    const key = keyOf(it), cur = now.get(key.toLowerCase());
    if (!cur || !LIKELY_PARTS[key.split('::')[0]]) return it;
    const given = givenPaths(key, o.values, o.tenants);
    const done = new Set(o.applied.filter((x) => x.key === key).map((x) => x.path));
    const fields = ownFields(it, cur, given).filter((f) => !done.has(pathText(f.path)));
    if (!fields.length) return it;
    own.push(...fields.map((f) => ({ key, path: pathText(f.path), from: f.from, to: f.to })));
    if (!o.keep) return it;
    const copy = structuredClone(it);
    for (const f of fields) {
      let at: any = copy.object;
      for (const k of f.path.slice(0, -1)) at = at[k];
      at[f.path[f.path.length - 1]] = structuredClone(targetValue(it, cur, f.path));
    }
    return copy;
  });
  return { bundle: { ...bundle, objects }, own };
}

const INSIDE = /\b(?:https?|ldaps?|s?ftp|wss?):\/\/([A-Za-z0-9.-]+)|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gi;
const placesIn = (t: string): Set<string> => new Set([...t.matchAll(INSIDE)].map((m) => (m[1] ?? m[0]).toLowerCase()));
const TESTING = /(?:^|[.@_-])(?:non-?prod|pre-?prod|dev|devl|test|tst|qa|uat|sit|sbx|sandbox|stg|stage|staging)\d*(?=[.@_-]|$)/i;

/** Every text of an object with its place. */
function texts(o: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (v: unknown, p: Path): void => {
    if (typeof v === 'string') out.set(pathText(p), v);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!RUN_STATE.test(k)) walk(x, [...p, Array.isArray(v) ? Number(k) : k]);
  };
  walk(o, []);
  return out;
}

/**
 * Addresses inside longer texts: the code of a rule, the body of a call, the text of a mail. They can't be kept field by field, so it is said
 * when the target's own would go, and when what comes looks like the address of a test system. `told`: places the plan speaks of already.
 */
export function addressesInside(items: SpItem[], there: ExportDoc, tenant: string, stage: string, told: Set<string>): { id: string; key: string; text: string }[] {
  const now = new Map(there.objects.map((x) => [keyOf(x).toLowerCase(), x]));
  const testing = TESTING.test(tenant) || TESTING.test(stage);
  return items.flatMap((it) => {
    const key = keyOf(it), theirs = now.get(key.toLowerCase());
    const own = theirs ? texts(theirs.object) : null;
    const lost = new Set<string>(), come = new Set<string>(), test = new Set<string>();
    for (const [path, text] of texts(it.object)) {
      if (told.has(`${key}|${path}`)) continue;
      const mine = placesIn(text), was = placesIn(own?.get(path) ?? '');
      const fresh = [...mine].filter((x) => !was.has(x)), gone = [...was].filter((x) => !mine.has(x));
      if (fresh.length && gone.length) { fresh.forEach((x) => come.add(x)); gone.forEach((x) => lost.add(x)); }
      else if (!testing) fresh.filter((x) => TESTING.test(x)).forEach((x) => test.add(x));
    }
    const few = (s: Set<string>) => [...s].slice(0, 4).join(', ') + (s.size > 4 ? ` and ${s.size - 4} more` : '');
    return [
      ...(lost.size ? [{ id: `address-inside:${key}`, key, text: `${key} contains addresses, and this deployment changes them in ${tenant}. Now: ${few(lost)}. After this: ${few(come)}. Check that the new addresses are right for ${tenant}. If not, correct the object and plan again.` }] : []),
      ...(test.size ? [{ id: `test-address:${key}`, key, text: `${key} contains what looks like the address of a test system: ${few(test)}. Correct the object, or enter the address of ${tenant} under Settings, Values per tenant.` }] : []),
    ];
  });
}

const short = (v: string) => (v.length > 60 ? `${v.slice(0, 57)}...` : v);
const nameOf = (path: string) => path.replace(/^(connectorAttributes|definition)\./, '');

/** One line for each object. */
export function ownLines(own: AppliedSubstitution[], tenant: string, kept: boolean): { key: string; text: string }[] {
  const by = new Map<string, AppliedSubstitution[]>();
  for (const x of own) by.set(x.key, [...(by.get(x.key) ?? []), x]);
  return [...by].map(([key, xs]) => {
    const list = xs.slice(0, 5).map((x) => (kept ? `${nameOf(x.path)} (${short(x.to)}; the sandbox has ${short(x.from)})` : `${nameOf(x.path)} (${short(x.to)} becomes ${short(x.from)})`)).join(', ') + (xs.length > 5 ? ` and ${xs.length - 5} more` : '');
    return { key, text: kept ? `${key}: ${tenant} keeps its own ${list}.`
      : `${key}: this replaces ${tenant}'s own ${list}. That is a common cause of failures after a deployment. If it isn't meant, give ${tenant}'s value under Settings, Values per tenant, or in the files, and plan again.` };
  });
}

const RULE_PASSWORD = /\b(pass(?:word|wd)?|pwd|secret|api_?key|token)\s*=\s*(["'])(?!\s*\2)(?!\$|%%)[^"'\r\n]{4,}\2/i;

/** What of the sandbox is still in the objects: the address of its tenant, and passwords typed into code. */
export function leftFromSandbox(items: SpItem[], sandboxes: string[], tenant: string): { id: string; key: string; text: string }[] {
  const others = sandboxes.filter((s) => s && s.toLowerCase() !== tenant.toLowerCase());
  const address = others.length ? new RegExp(`(?:^|[^A-Za-z0-9-])((?:${others.map((s) => s.replace(/[^A-Za-z0-9-]/g, '\\$&')).join('|')})\\.(?:api\\.|login\\.)?(?:identitynow|identitynow-demo|saas|sailpoint)[a-z.-]*)`, 'i') : null;
  return items.flatMap((it) => {
    const key = keyOf(it), out: { id: string; key: string; text: string }[] = [], found = new Set<string>();
    let password = false;
    const walk = (v: unknown, k: string): void => {
      if (typeof v === 'string') {
        const m = address?.exec(v);
        if (m) found.add(m[1]);
        if (/^(script|sourceCode)$/i.test(k) && RULE_PASSWORD.test(v)) password = true;
      } else if (v && typeof v === 'object') for (const [n, x] of Object.entries(v)) walk(x, Array.isArray(v) ? k : n);
    };
    walk(it.object, '');
    if (found.size) out.push({ id: `sandbox-address:${key}`, key, text: `${key} still has the address of another tenant in it: ${[...found].slice(0, 3).join(', ')}. If you deploy it, ${tenant} will call that other tenant. Enter the address of ${tenant} under Settings, Values per tenant, or correct the object.` });
    if (password) out.push({ id: `code-password:${key}`, key, text: `${key} has what looks like a password or key in its code. It is copied to ${tenant} as it is, and anyone who can read the rule can see it.` });
    return out;
  });
}
