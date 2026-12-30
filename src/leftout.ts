/**
 * SailPoint's export now and then leaves out an object that is there (seen with lifecycle states). Taken at its word, the
 * app would say that somebody deleted it. So what an export lacks and an earlier one had is asked for by its id first.
 */
import { IscClient } from './client';
import { getNamed } from './endpoints';
import { ExportDoc, SpItem, keyOf } from './spconfig';

const ONE: Record<string, string> = {
  SOURCE: 'source', TRANSFORM: 'transform', ROLE: 'role', ACCESS_PROFILE: 'access_profile', GOVERNANCE_GROUP: 'workgroup', WORKFLOW: 'workflow',
  FORM_DEFINITION: 'form', IDENTITY_PROFILE: 'identity_profile', LIFECYCLE_STATE: 'lifecycle_state', CONNECTOR_RULE: 'connector_rule', SOD_POLICY: 'sod_policy',
};
/** Whether an object is still in the tenant, asked by its id. Null when that can't be told. */
export async function stillThere(client: IscClient, x: SpItem): Promise<boolean | null> {
  const type = String(x.self?.type), profile = (x.object as any)?.identityProfileRef?.id;
  if (!ONE[type] || !x.self?.id || (type === 'LIFECYCLE_STATE' && !profile)) return null;
  try {
    await getNamed<any>(client, `Look for ${keyOf(x)}`, ONE[type], { id: String(x.self.id), ...(profile ? { profile: String(profile) } : {}) });
    return true;
  } catch (e) { return (e as { status?: number }).status === 404 ? false : null; }
}

/** More than this at once is no slip of an export. */
const MOST = 200;

/** The objects of an earlier reading that the later one lacks although they are still in the tenant, as they were. */
export async function leftOut(client: IscClient, before: SpItem[], now: SpItem[], gone: (key: string) => boolean = () => false): Promise<SpItem[]> {
  const keys = new Set(now.map((x) => keyOf(x).toLowerCase()));
  const ids = new Set(now.map((x) => String(x.self?.id ?? '')));
  const lacks = before.filter((x) => ONE[String(x.self?.type)] && x.self?.id && !keys.has(keyOf(x).toLowerCase()) && !ids.has(String(x.self.id)) && !gone(keyOf(x)));
  if (!lacks.length || lacks.length > MOST) return [];
  const out: SpItem[] = [];
  for (let i = 0; i < lacks.length; i += 4) {
    out.push(...(await Promise.all(lacks.slice(i, i + 4).map(async (x) => {
      const profile = (x.object as any)?.identityProfileRef?.id;
      if (x.self!.type === 'LIFECYCLE_STATE' && !profile) return null;
      const there = await getNamed<any>(client, `Look for ${keyOf(x)}`, ONE[x.self!.type!], { id: String(x.self!.id), ...(profile ? { profile: String(profile) } : {}) }).catch(() => null);
      // Another name by now: whatever is called that way is gone.
      const name = (x.object as any)?.name ?? x.self!.name;
      return String(there?.id ?? '') === String(x.self!.id) && (!there.name || !name || there.name === name) ? x : null;
    }))).filter((x): x is SpItem => !!x));
  }
  return out;
}

/**
 * SailPoint's export leaves access profiles that are switched off out of a lifecycle state, though the state has them. The states
 * a deployment is about are read by themselves, where the tenant has such access profiles.
 */
export async function wholeStates(client: IscClient, doc: ExportDoc, keys: string[]): Promise<void> {
  if (!doc.objects.some((x) => x.self?.type === 'ACCESS_PROFILE' && (x.object as any)?.enabled === false)) return;
  const wanted = new Set(keys.filter((k) => k.startsWith('LIFECYCLE_STATE::')).map((k) => k.toLowerCase()));
  for (const x of doc.objects) {
    const profile = (x.object as any)?.identityProfileRef?.id;
    if (!wanted.has(keyOf(x).toLowerCase()) || !profile || !x.self?.id) continue;
    const there = await getNamed<any>(client, `Read ${keyOf(x)}`, ONE.LIFECYCLE_STATE, { id: String(x.self.id), profile: String(profile) }).catch(() => null);
    if (Array.isArray(there?.accessProfileIds)) x.object = { ...x.object, accessProfileIds: there.accessProfileIds };
  }
}

/**
 * Objects a deployment made a moment ago that no export has yet: asked for by the ids SailPoint gave when they were made. What the
 * object's own call doesn't return is taken as planned, since nothing says otherwise.
 */
export async function justMade(client: IscClient, planned: SpItem[], now: SpItem[], earlier: SpItem[], made: { key: string; id?: string }[]): Promise<SpItem[]> {
  const keys = new Set(now.map((x) => keyOf(x).toLowerCase()));
  const out: SpItem[] = [];
  for (const m of made.filter((x) => x.id && ONE[x.key.split('::')[0]] && !keys.has(x.key.toLowerCase())).slice(0, MOST)) {
    const plan = planned.find((x) => keyOf(x).toLowerCase() === m.key.toLowerCase());
    if (!plan) continue;
    const type = m.key.split('::')[0];
    // A lifecycle state is asked for through its identity profile.
    const ref = (plan.object as any)?.identityProfileRef?.name ?? m.key.slice('LIFECYCLE_STATE::'.length).split(' / ')[0];
    const profile = type === 'LIFECYCLE_STATE' ? now.find((x) => x.self?.type === 'IDENTITY_PROFILE' && x.self.name === ref)?.self?.id
      ?? earlier.find((x) => x.self?.type === 'IDENTITY_PROFILE' && x.self.name === ref)?.self?.id : undefined;
    if (type === 'LIFECYCLE_STATE' && !profile) continue;
    const there = await getNamed<any>(client, `Look for ${m.key}`, ONE[type], { id: String(m.id), ...(profile ? { profile: String(profile) } : {}) }).catch(() => null);
    if (String(there?.id ?? '').replace(/-/g, '') !== String(m.id).replace(/-/g, '')) continue;
    const was = (plan.object ?? {}) as Record<string, unknown>;
    out.push({ ...plan, self: { ...plan.self, id: String(m.id) }, object: Object.fromEntries(Object.keys(was).map((k) => [k, k in there ? there[k] : was[k]])) } as SpItem);
  }
  return out;
}

/** The later reading, with what the export left out put back. */
export async function whole(client: IscClient, before: SpItem[], now: ExportDoc, gone?: (key: string) => boolean): Promise<ExportDoc> {
  const more = await leftOut(client, before, now.objects, gone);
  return more.length ? { ...now, objects: [...now.objects, ...more] } : now;
}
