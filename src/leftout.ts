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
      return String(there?.id ?? '') === String(x.self!.id) ? x : null;
    }))).filter((x): x is SpItem => !!x));
  }
  return out;
}

/** The later reading, with what the export left out put back. */
export async function whole(client: IscClient, before: SpItem[], now: ExportDoc, gone?: (key: string) => boolean): Promise<ExportDoc> {
  const more = await leftOut(client, before, now.objects, gone);
  return more.length ? { ...now, objects: [...now.objects, ...more] } : now;
}
