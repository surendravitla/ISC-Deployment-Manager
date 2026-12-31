/**
 * Predicts what a deployment does to real identities before it happens: for each identity profile
 * the bundle adds or changes, the TARGET tenant's identity-preview API is called with the bundle's
 * attribute config, for the canary identities in that profile. Source references are re-pointed
 * from sandbox ids to target ids by source name first.
 *
 * Limit (SailPoint docs): a transform that doesn't exist in the target yet can't be previewed;
 * those attributes are reported as "not previewable".
 */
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
  /** Of those looked at: how many get another lifecycle state, and from which to which. */
  stateChanges: number;
  moves: Record<string, number>;
  /** Of those looked at: how many get another value, by attribute. */
  attributes: Record<string, number>;
  /** Of those looked at: who newly fits the rule of a role, or no longer does, because of those values. */
  roles?: Record<string, { gain: number; lose: number }>;
  /** Why the numbers cover less than the whole change, when they do. */
  because?: string;
}
export interface Impact {
  profiles: Record<string, ProfileImpact>;
  expected: Record<string, Record<string, unknown>>;
}

/** People looked at for each profile, and profiles for each plan. */
const SAMPLE = Number(process.env.ISCDM_PREVIEW_SAMPLE ?? '40');
const PROFILES = 10;

/** About how many people of the profile get another lifecycle state. */
export const movedPeople = (s: PeopleSample | undefined): number => (!s?.looked ? 0 : s.people <= s.looked ? s.stateChanges : Math.round((s.stateChanges / s.looked) * s.people));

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
/** Whether a named transform is used anywhere inside, directly or through another one. */
const uses = (node: any, names: Set<string>): boolean => (Array.isArray(node) ? node.some((x) => uses(x, names)) : !!node && typeof node === 'object'
  && ((node.type === 'reference' && names.has(String(node.attributes?.id ?? ''))) || Object.values(node).some((x) => uses(x, names))));

/** Whether somebody with these values fits the rule of a role. Null: the rule looks at more than identity attributes. */
export function fits(c: any, values: Map<string, string>): boolean | null {
  const op = String(c?.operation ?? '').toUpperCase();
  if (op === 'AND' || op === 'OR') {
    const parts = (c.children ?? []).map((x: any) => fits(x, values));
    if (!parts.length || parts.includes(null)) return null;
    return op === 'AND' ? parts.every(Boolean) : parts.some(Boolean);
  }
  if (String(c?.key?.type ?? '').toUpperCase() !== 'IDENTITY' || c?.stringValue === undefined || c.stringValue === null) return null;
  const have = (values.get(String(c.key.property ?? '').replace(/^attribute\./, '').toLowerCase()) ?? '').toLowerCase(), want = String(c.stringValue).toLowerCase();
  switch (op) {
    case 'EQUALS': return have === want;
    case 'NOT_EQUALS': return have !== want;
    case 'CONTAINS': return have.includes(want);
    case 'STARTS_WITH': return have.startsWith(want);
    case 'ENDS_WITH': return have.endsWith(want);
    default: return null;
  }
}

async function samplePeople(client: IscClient, profile: string, cfg: any, roles: { name: string; criteria: any }[] = []): Promise<PeopleSample | undefined> {
  const api = client.api(IdentityProfilesApi), search = client.api(SearchApi);
  const query = `identityProfile.name.exact:${JSON.stringify(profile)}`;
  // Ids are random, so the first of them are as good as any.
  const r = await client.callResponse('Count the people of a profile', () => search.searchPostV1({ search: { indices: ['identities'], query: { query }, sort: ['id'] } as any, limit: SAMPLE, count: true } as any), 5, { read: true });
  const some = (r.data ?? []) as any[];
  const out: PeopleSample = { people: Number((r.headers as any)?.['x-total-count'] ?? some.length) || some.length, looked: 0, stateChanges: 0, moves: {}, attributes: {} };
  for (let i = 0; i < some.length; i += 5) {
    await Promise.all(some.slice(i, i + 5).map(async (h) => {
      const p: any = await client.call('Identity preview', () => api.generateIdentityPreviewV1({ identityPreviewRequest: { identityId: String(h.id), identityAttributeConfig: cfg } as any })).catch((e) => { out.because ??= String((e as Error).message ?? e).slice(0, 400); return null; });
      if (!p) return;
      out.looked++;
      const now = new Map<string, string>(), then = new Map<string, string>();
      for (const [k, v] of Object.entries(h.attributes ?? {})) for (const m of [now, then]) m.set(k.toLowerCase(), String(v ?? ''));
      for (const a of p.previewAttributes ?? []) { now.set(String(a.name).toLowerCase(), String(a.previousValue ?? '')); then.set(String(a.name).toLowerCase(), String(a.value ?? '')); }
      for (const r of roles) {
        const was = fits(r.criteria, now), will = fits(r.criteria, then);
        if (was === null || will === null || was === will) continue;
        const row = ((out.roles ??= {})[r.name] ??= { gain: 0, lose: 0 });
        if (will) row.gain++; else row.lose++;
      }
      for (const a of p.previewAttributes ?? []) {
        if (Array.isArray(a.errorMessages) ? a.errorMessages.length : a.errorMessages) { out.because ??= `${a.name}: ${JSON.stringify(a.errorMessages).slice(0, 300)}`; continue; }
        if (String(a.value ?? '') === String(a.previousValue ?? '')) continue;
        out.attributes[a.name] = (out.attributes[a.name] ?? 0) + 1;
        if (a.name !== 'cloudLifecycleState') continue;
        out.stateChanges++;
        const move = `${a.previousValue || 'none'} to ${a.value || 'none'}`;
        out.moves[move] = (out.moves[move] ?? 0) + 1;
      }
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

export async function preview(client: IscClient, bundle: ExportDoc, targetExport: ExportDoc, touched: Set<string>, canaries: Snapshot, people = false, say: (s: string) => void = () => undefined): Promise<Impact> {
  const api = client.api(IdentityProfilesApi);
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
  let looked = 0;
  for (const item of [...bundle.objects.filter((x) => touched.has(keyOf(x))), ...through]) {
    const key = keyOf(item);
    if (!key.startsWith('IDENTITY_PROFILE::')) continue;
    const profile = key.split('::')[1];
    const cfg = withTransforms(structuredClone(item.object?.identityAttributeConfig ?? {}), transforms);
    remapSources(cfg, sourceIds);
    const members = Object.entries(canaries).filter(([, s]) => s.identityProfile === profile).map(([id]) => id);
    const entry: ProfileImpact = { canariesInProfile: members.length, identities: {}, notPreviewable: [] };
    for (const id of members.slice(0, MAX_PER_PROFILE)) {
      let resp: any;
      try {
        resp = await client.call('Identity preview', () =>
          api.generateIdentityPreviewV1({ identityPreviewRequest: { identityId: id, identityAttributeConfig: cfg } as any }));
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
        if (JSON.stringify(a.value) !== JSON.stringify(a.previousValue)) changes[a.name] = { from: a.previousValue ?? null, to: a.value ?? null };
      }
      if (Object.keys(changes).length) {
        entry.identities[id] = { name: canaries[id]?.name, changes };
        out.expected[id] = { ...(out.expected[id] ?? {}), ...Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.to])) };
      }
    }
    if (people && there.has(key) && looked++ < PROFILES) {
      say(`Looking at what changes for people of the identity profile ${profile}`);
      entry.sample = await samplePeople(client, profile, cfg, roles).catch(() => undefined);
    }
    out.profiles[profile] = entry;
  }
  return out;
}
