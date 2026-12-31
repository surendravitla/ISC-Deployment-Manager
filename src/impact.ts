/**
 * Predicts what a deployment does to real identities before it happens: for each identity profile
 * the bundle adds or changes, the TARGET tenant's identity-preview API is called with the bundle's
 * attribute config, for the canary identities in that profile. Source references are re-pointed
 * from sandbox ids to target ids by source name first.
 *
 * Limit (SailPoint docs): a transform that doesn't exist in the target yet can't be previewed;
 * those attributes are reported as "not previewable".
 */
import type { NamedPerson } from './named';
import { IdentityProfilesApi, SearchApi } from 'sailpoint-api-client';
import { IscClient } from './client';
import { ExportDoc, idByName, keyOf } from './spconfig';
import { Snapshot } from './sanity';

export interface ProfileImpact {
  canariesInProfile: number;
  identities: Record<string, { name?: string; changes: Record<string, { from: unknown; to: unknown }> }>;
  notPreviewable: string[];
  /** What happens to people of the profile who are no test identities, from a part of them picked at random. */
  sample?: PeopleSample;
}
export interface PeopleSample {
  /** Everybody in the profile, and how many of them were looked at. */
  people: number;
  looked: number;
  /** Of those looked at: how many get any other value, and how many SailPoint gave no answer for. */
  changed?: number;
  failed?: number;
  /** Of those looked at: how many get another lifecycle state, and from which to which. */
  stateChanges: number;
  moves: Record<string, number>;
  /** Of those looked at: how many get another value, by attribute. */
  attributes: Record<string, number>;
  /** Of those looked at: who newly fits the rule of a role, or no longer does, because of those values. */
  roles?: Record<string, { gain: number; lose: number }>;
  /** Attributes whose new value could not be worked out, and why. */
  notTried?: Record<string, string>;
  /** Why the numbers cover less than the whole change, when they do. */
  because?: string;
  /** Who they are, by what happens to them. Taken out before the plan is saved: the names have a file of their own. */
  who?: Record<string, NamedPerson[]>;
}
export interface Impact {
  profiles: Record<string, ProfileImpact>;
  expected: Record<string, Record<string, unknown>>;
}

/** People looked at for each profile, and profiles for each plan. */
export const PEOPLE_LOOKED_AT = 300;
const PROFILES = 10;

/** About how many people of the profile get another lifecycle state. */
export const movedPeople = (s: PeopleSample | undefined): number => (!s?.looked ? 0 : s.people <= s.looked ? s.stateChanges : ((x: number, f = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, x))) - 1)) => Math.round(x / f) * f)((s.stateChanges / s.looked) * s.people));

/** From how many to how many it can be for everybody, when only some were looked at (95 of 100 times). */
export function peopleRange(n: number, s: PeopleSample): [number, number] {
  if (!s.looked) return [0, s.people];
  if (s.people <= s.looked) return [n, n];
  const z = 1.96, p = n / s.looked, d = 1 + (z * z) / s.looked, mid = p + (z * z) / (2 * s.looked), off = z * Math.sqrt((p * (1 - p)) / s.looked + (z * z) / (4 * s.looked * s.looked));
  const nice = (x: number, up: boolean): number => { const f = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, x))) - 1); return (up ? Math.ceil(x / f) : Math.floor(x / f)) * f; };
  return [Math.max(n, nice(((mid - off) / d) * s.people, false)), Math.min(s.people, nice(((mid + off) / d) * s.people, true))];
}

/** A transform that is named is put in place as the deployment has it: the target would use the old one, or none. */
function withTransforms(node: any, transforms: Map<string, any>, depth = 0): any {
  if (Array.isArray(node)) return node.map((x) => withTransforms(x, transforms, depth));
  if (!node || typeof node !== 'object') return node;
  const name = node.type === 'reference' ? String(node.attributes?.id ?? '') : '';
  const t = name && depth < 10 ? transforms.get(name) : undefined;
  if (t) {
    const input = t.attributes?.input ?? node.attributes?.input;
    return withTransforms({ type: t.type, attributes: { ...(t.attributes ?? {}), ...(input === undefined ? {} : { input }) } }, transforms, depth + 1);
  }
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, withTransforms(v, transforms, depth)]));
}
/** A transform every tenant has and that leaves a value as it is, but for accents: SailPoint takes no changed transform written into a profile, only behind one it has. */
const THROUGH = ['Remove Diacritical Marks', 'ToLower', 'ToUpper'];
async function passThrough(client: IscClient): Promise<string | null> {
  const r = await client.request<{ name?: string }[]>('List the transforms every tenant has', 'GET', '/transforms/v1', { params: { filters: 'internal eq true', limit: 250 } }).catch(() => null);
  const names = new Set((r?.data ?? []).map((x) => String(x?.name ?? '')));
  return THROUGH.find((n) => names.has(n)) ?? null;
}
/** The values as they compare when they went through it. */
const plainValue = (v: unknown, through: string | null): string => {
  const t = String(v ?? '');
  return !through ? t : through === THROUGH[0] ? t.normalize('NFKD').replace(/\p{M}/gu, '') : t.toLowerCase();
};
/** SailPoint takes these as the first step of an attribute as they are. */
const AS_IS = new Set(['accountAttribute', 'reference', 'rule']);
/** One attribute after the other, ready for SailPoint: what it would refuse for all of them at once is left out and named. */
function readyFor(cfg: any, sources: Set<string>, through: string | null): { cfg: any; left: Record<string, string>; wrapped: Set<string> } {
  const left: Record<string, string> = {}, wrapped = new Set<string>(), keep: any[] = [];
  for (const m of cfg.attributeTransforms ?? []) {
    const name = String(m.identityAttributeName ?? ''), def = m.transformDefinition;
    const missing = sourcesIn(def).find((n) => !sources.has(n));
    if (missing) { left[name] = `the source ${missing} isn't in the target yet`; continue; }
    if (def?.type && !AS_IS.has(def.type)) {
      if (!through) { left[name] = 'SailPoint has no way to try a changed transform here'; continue; }
      wrapped.add(name);
      keep.push({ ...m, transformDefinition: { type: 'reference', attributes: { id: through, input: def } } });
    } else keep.push(m);
  }
  return { cfg: { ...cfg, attributeTransforms: keep }, left, wrapped };
}
const sourcesIn = (node: any): string[] => (Array.isArray(node) ? node.flatMap(sourcesIn) : node && typeof node === 'object'
  ? [...(typeof node.sourceName === 'string' && node.sourceName ? [node.sourceName] : []), ...Object.values(node).flatMap(sourcesIn)] : []);
/** The attribute SailPoint's refusal is about. */
const refusedAttribute = (message: string): string | undefined => /Illegal value \\*"([^"\\]+)\\*" for field \\*"attributeName/.exec(message)?.[1] ?? /Transform Type\\*" value does not exist in the system: \\*"([^".\\]+)\./.exec(message)?.[1];
/** What SailPoint said, without the envelope around it. */
const said = (message: string): string => (/"text\\*":\s*\\*"((?:[^"\\]|\\+"(?!,\\*"|\}))+)/.exec(message)?.[1] ?? message).replace(/\\+/g, '').slice(0, 200);

type Tried = { cfg: any; left: Record<string, string>; wrapped: Set<string>; through: string | null };
/** Asks SailPoint for one person's new values. An attribute it refuses is left out, for everybody after this one too. */
async function askPreview(client: IscClient, id: string, t: Tried): Promise<any> {
  for (;;) {
    try {
      return await client.call('Identity preview', () => client.api(IdentityProfilesApi).generateIdentityPreviewV1({ identityPreviewRequest: { identityId: id, identityAttributeConfig: t.cfg } as any }));
    } catch (e) {
      const m = String((e as Error).message ?? e), bad = refusedAttribute(m), list = t.cfg.attributeTransforms as any[];
      const at = bad ? list.findIndex((x) => String(x.identityAttributeName).toLowerCase() === bad.toLowerCase()) : -1;
      if (at < 0) throw new Error(said(m));
      t.left[bad!] = 'SailPoint can\'t preview this attribute';
      t.cfg = { ...t.cfg, attributeTransforms: list.filter((_, i) => i !== at) };
    }
  }
}

/** Whether a named transform is used anywhere inside, directly or through another one. */
const uses = (node: any, names: Set<string>): boolean => (Array.isArray(node) ? node.some((x) => uses(x, names)) : !!node && typeof node === 'object'
  && ((node.type === 'reference' && names.has(String(node.attributes?.id ?? ''))) || Object.values(node).some((x) => uses(x, names))));

/** Whether somebody with these values fits the rule of a role. Null: the rule looks at more than identity attributes. */
export function fits(c: any, values: Map<string, string>, more: { unknown?: Set<string>; account?: { sourceId: string; values: Record<string, unknown> } } = {}): boolean | null {
  const op = String(c?.operation ?? '').toUpperCase();
  if (op === 'AND' || op === 'OR') {
    const parts: (boolean | null)[] = (c.children ?? []).map((x: any) => fits(x, values, more));
    if (!parts.length) return null;
    // One that settles it settles it, whatever the unknown ones are.
    const settles = op === 'OR';
    return parts.includes(settles) ? settles : parts.includes(null) ? null : !settles;
  }
  const kind = String(c?.key?.type ?? '').toUpperCase(), prop = String(c?.key?.property ?? '').replace(/^attribute\./, ''), want = wanted(c);
  if (kind === 'ACCOUNT' && more.account && want.length) {
    // Somebody new has an account on this one source and nowhere else.
    if (String(c.key.sourceId ?? '').replace(/-/g, '') !== more.account.sourceId.replace(/-/g, '')) return op === 'NOT_EQUALS' ? null : false;
    return compares(op, [more.account.values[prop]].flat().map((v) => String(v ?? '')), want);
  }
  if (kind !== 'IDENTITY' || !want.length) return kind === 'ENTITLEMENT' && more.account ? false : null;
  if (more.unknown?.has(prop.toLowerCase())) return null;
  return compares(op, [values.get(prop.toLowerCase()) ?? ''], want);
}

/** What a rule compares with. SailPoint keeps it as one value in older roles and as a list in newer ones; any of the list will do. */
export const wanted = (c: any): string[] => (c?.stringValue !== undefined && c?.stringValue !== null ? [String(c.stringValue)] : Array.isArray(c?.values) ? c.values.filter((v: unknown) => v !== null && v !== undefined).map(String) : []);

export function compares(op: string, have: string[], want: string[]): boolean | null {
  const any = (f: (h: string, w: string) => boolean): boolean => have.some((h) => want.some((w) => f(h.toLowerCase(), w.toLowerCase())));
  switch (op) {
    case 'EQUALS': return any((h, w) => h === w);
    case 'NOT_EQUALS': return !any((h, w) => h === w);
    case 'CONTAINS': return any((h, w) => h.includes(w));
    case 'STARTS_WITH': return any((h, w) => h.startsWith(w));
    case 'ENDS_WITH': return any((h, w) => h.endsWith(w));
    default: return null;
  }
}

/** People asked for at the same time. */
const AT_ONCE = 10;
const sameValue = (a: any, t: Tried): boolean => (t.wrapped.has(a.name) ? plainValue(a.value, t.through).trim() === plainValue(a.previousValue, t.through).trim() : String(a.value ?? '') === String(a.previousValue ?? ''));

async function samplePeople(client: IscClient, profile: string, t: Tried, roles: { name: string; criteria: any }[] = [], most = PEOPLE_LOOKED_AT, say: (s: string) => void = () => undefined): Promise<PeopleSample | undefined> {
  const search = client.api(SearchApi);
  const query = `identityProfile.name.exact:${JSON.stringify(profile)}`;
  // Ids are random, so the first of them are as good as any.
  const r = await client.callResponse('Count the people of a profile', () => search.searchPostV1({ search: { indices: ['identities'], query: { query }, sort: ['id'] } as any, limit: Math.min(250, most), count: true } as any), 5, { read: true });
  let some = (r.data ?? []) as any[];
  const out: PeopleSample = { people: Number((r.headers as any)?.['x-total-count'] ?? some.length) || some.length, looked: 0, stateChanges: 0, moves: {}, attributes: {} };
  const goal = Math.min(out.people, most);
  // The first person alone: what SailPoint refuses for one it refuses for all.
  for (let i = 0; i < some.length; i += i ? AT_ONCE : 1) {
    // Page by page, each after the last id: SailPoint gives at most 10,000 results by number.
    if (i + AT_ONCE >= some.length && some.length < goal) {
      const more = ((await client.call('More people of a profile', () => search.searchPostV1({ search: { indices: ['identities'], query: { query }, sort: ['id'], searchAfter: [String(some[some.length - 1].id)] } as any, limit: Math.min(250, goal - some.length) } as any))) ?? []) as any[];
      some = [...some, ...more];
    }
    if (i > 1 && Math.floor(i / 250) !== Math.floor((i - AT_ONCE) / 250)) say(`Looking at what changes for people of the identity profile ${profile}: ${i.toLocaleString('en-US')} of ${goal.toLocaleString('en-US')}`);
    // Not one answer so far: the rest would get none either.
    if (i > 1 && !out.looked) break;
    await Promise.all(some.slice(i, i ? i + AT_ONCE : 1).map(async (h) => {
      const p: any = await askPreview(client, String(h.id), t).catch((e) => { out.because ??= (e as Error).message; return null; });
      if (!p) { out.failed = (out.failed ?? 0) + 1; return; }
      out.looked++;
      let other = false;
      const note = (what: string) => { ((out.who ??= {})[what] ??= []).push({ id: String(h.id), name: String(h.displayName ?? h.name ?? h.id), ...(h.name ? { user: String(h.name) } : {}), ...(h.email ? { email: String(h.email) } : {}) }); };
      const now = new Map<string, string>(), then = new Map<string, string>();
      for (const [k, v] of Object.entries(h.attributes ?? {})) for (const m of [now, then]) m.set(k.toLowerCase(), String(v ?? ''));
      for (const a of p.previewAttributes ?? []) { now.set(String(a.name).toLowerCase(), String(a.previousValue ?? '')); then.set(String(a.name).toLowerCase(), String(a.value ?? '')); }
      for (const r of roles) {
        const was = fits(r.criteria, now), will = fits(r.criteria, then);
        if (was === null || will === null || was === will) continue;
        const row = ((out.roles ??= {})[r.name] ??= { gain: 0, lose: 0 });
        if (will) row.gain++; else row.lose++;
        note(`${will ? 'Get' : 'Lose'} the role ${r.name}`);
      }
      for (const a of p.previewAttributes ?? []) {
        if (Array.isArray(a.errorMessages) ? a.errorMessages.length : a.errorMessages) { out.because ??= `${a.name}: ${JSON.stringify(a.errorMessages).slice(0, 300)}`; continue; }
        if (sameValue(a, t)) continue;
        other = true;
        out.attributes[a.name] = (out.attributes[a.name] ?? 0) + 1;
        if (a.name !== 'cloudLifecycleState') continue;
        out.stateChanges++;
        const move = `${a.previousValue || 'none'} to ${a.value || 'none'}`;
        out.moves[move] = (out.moves[move] ?? 0) + 1;
        note(`Move from the state ${move}`);
      }
      if (other) { out.changed = (out.changed ?? 0) + 1; note('Get another value'); }
    }));
  }
  return out;
}

const MAX_PER_PROFILE = Number(process.env.ISCDM_PREVIEW_MAX ?? '10');

function remapSources(node: any, sourceIds: Record<string, string>): void {
  if (Array.isArray(node)) {
    node.forEach((v) => remapSources(v, sourceIds));
  } else if (node && typeof node === 'object') {
    if (node.sourceName in sourceIds) node.sourceId = sourceIds[node.sourceName];
    if (node.type === 'SOURCE' && node.name in sourceIds && 'id' in node) node.id = sourceIds[node.name];
    Object.values(node).forEach((v) => remapSources(v, sourceIds));
  }
}

export async function preview(client: IscClient, bundle: ExportDoc, targetExport: ExportDoc, touched: Set<string>, canaries: Snapshot, people = false, say: (s: string) => void = () => undefined, most = PEOPLE_LOOKED_AT): Promise<Impact> {
  const sourceIds = idByName(targetExport, 'SOURCE');
  const out: Impact = { profiles: {}, expected: {} };
  const transforms = new Map(bundle.objects.filter((it) => it.self?.type === 'TRANSFORM' && touched.has(keyOf(it))).map((it) => [String(it.self!.name), it.object as any]));
  // A changed transform changes the people of every profile that uses it, also of one this deployment doesn't touch.
  const names = new Set(transforms.keys());
  for (const t of [...targetExport.objects, ...bundle.objects].filter((x) => x.self?.type === 'TRANSFORM')) if (names.size && uses(t.object, names)) { names.add(String(t.self!.name)); if (!transforms.has(String(t.self!.name))) transforms.set(String(t.self!.name), t.object); }
  const inBundle = new Set(bundle.objects.map(keyOf));
  const through = names.size ? targetExport.objects.filter((it) => it.self?.type === 'IDENTITY_PROFILE' && !(inBundle.has(keyOf(it)) && touched.has(keyOf(it))) && uses(it.object?.identityAttributeConfig, names)) : [];
  const there = new Set(targetExport.objects.map(keyOf));
  // Roles given by a rule on identity attributes, as they are after the deploy: other values can give or take them.
  const after = new Map([...targetExport.objects, ...bundle.objects.filter((x) => touched.has(keyOf(x)))].filter((x) => x.self?.type === 'ROLE').map((x) => [keyOf(x), x]));
  const roles = [...after.values()].filter((x) => x.object?.enabled !== false && String(x.object?.membership?.type ?? '').toUpperCase() === 'STANDARD').map((x) => ({ name: String(x.self!.name), criteria: x.object?.membership?.criteria }));
  // SailPoint takes about 95 calls in 10 seconds: many profiles share the time two take, unless an admin asked for more people.
  const profiles = [...bundle.objects.filter((x) => touched.has(keyOf(x))), ...through].filter((x) => x.self?.type === 'IDENTITY_PROFILE' && there.has(keyOf(x))).length;
  const each = most > PEOPLE_LOOKED_AT ? most : Math.min(most, Math.max(40, Math.floor((2 * PEOPLE_LOOKED_AT) / Math.max(1, Math.min(PROFILES, profiles)))));
  let looked = 0;
  let pass: { name: string | null } | undefined;
  for (const item of [...bundle.objects.filter((x) => touched.has(keyOf(x))), ...through]) {
    const key = keyOf(item);
    if (!key.startsWith('IDENTITY_PROFILE::')) continue;
    const profile = key.split('::')[1];
    const cfg = withTransforms(structuredClone(item.object?.identityAttributeConfig ?? {}), transforms);
    remapSources(cfg, sourceIds);
    if ((cfg.attributeTransforms ?? []).some((m: any) => m.transformDefinition?.type && !AS_IS.has(m.transformDefinition.type))) pass ??= { name: await passThrough(client) };
    const t: Tried = { ...readyFor(cfg, new Set(Object.keys(sourceIds)), pass?.name ?? null), through: pass?.name ?? null };
    const members = Object.entries(canaries).filter(([, s]) => s.identityProfile === profile).map(([id]) => id);
    const entry: ProfileImpact = { canariesInProfile: members.length, identities: {}, notPreviewable: [] };
    for (const id of members.slice(0, MAX_PER_PROFILE)) {
      let resp: any;
      try {
        resp = await askPreview(client, id, t);
      } catch (e) {
        entry.notPreviewable.push(`${id}: ${(e as Error).message.slice(0, 200)}`);
        continue;
      }
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const a of resp?.previewAttributes ?? []) {
        if (a.errorMessages && (!Array.isArray(a.errorMessages) || a.errorMessages.length)) {
          entry.notPreviewable.push(`${id}.${a.name}: ${JSON.stringify(a.errorMessages)}`);
          continue;
        }
        if (t.wrapped.has(a.name) ? !sameValue(a, t) : JSON.stringify(a.value) !== JSON.stringify(a.previousValue)) changes[a.name] = { from: a.previousValue ?? null, to: a.value ?? null };
      }
      if (Object.keys(changes).length) {
        entry.identities[id] = { name: canaries[id]?.name, changes };
        const was = new Map(Object.entries(canaries[id]?.attributes ?? {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '')])), will = new Map(was);
        for (const [k, v] of Object.entries(changes)) { was.set(k.toLowerCase(), String(v.from ?? '')); will.set(k.toLowerCase(), String(v.to ?? '')); }
        const follows = new Set<string>('cloudLifecycleState' in changes ? ['gained', 'lost'] : []);
        for (const r of roles) { const a = fits(r.criteria, was), b = fits(r.criteria, will); if (a !== null && b !== null && a !== b) follows.add(b ? 'gained' : 'lost'); }
        out.expected[id] = { ...(out.expected[id] ?? {}), ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.to])), ...(follows.size ? { __follows: [...follows] } : {}) };
      }
    }
    if (people && there.has(key) && looked++ < PROFILES) {
      say(`Looking at what changes for people of the identity profile ${profile}`);
      entry.sample = await samplePeople(client, profile, t, roles, each, say).catch(() => undefined);
      if (entry.sample && Object.keys(t.left).length) entry.sample.notTried = { ...t.left };
    }
    out.profiles[profile] = entry;
  }
  return out;
}
