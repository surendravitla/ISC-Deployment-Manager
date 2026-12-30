/**
 * SailPoint's import answers a source it doesn't take with "An error occurred importing source" and no reason (SOURCE_IMPORT_FAILED). What is
 * known to cause that is looked up in the target, and said in place of it.
 */
import { IscClient } from './client';
import { listNamed } from './endpoints';
import { SpItem, exportConfig } from './spconfig';

/** Whether SailPoint's answer says no more than that it failed. */
export const saysNothing = (text: string): boolean => /^(?:SOURCE_IMPORT_FAILED|An error occurred (?:while )?importing source\b[^()]*)$/i.test(text.replace(/ ?\(\{"exceptionMessage":(?:null|"")\}\)/g, '').trim());

/** The same answers with the reason in them, for sources refused without one. */
export async function withReasons<T extends { type: string; text: string }>(client: IscClient, errors: T[], items: SpItem[]): Promise<T[]> {
  const out: T[] = [];
  for (const e of errors) {
    const name = e.type === 'SOURCE' && saysNothing(e.text) ? /source(?: with name)?:? ?'(.+)'/i.exec(e.text)?.[1] : undefined;
    const all = items.filter((x) => x.self?.type === 'SOURCE'), it = name ? all.find((x) => x.self?.name === name) : saysNothing(e.text) && all.length === 1 ? all[0] : undefined;
    out.push(it ? { ...e, text: `Source "${it.self?.name}" was not taken. ${await whyRefused(client, it)}` } : e);
  }
  return out;
}

/** Attributes that match accounts to people: those the target's identities, or the source's own accounts, don't have. */
export function correlationGaps(source: any, attributes: Set<string>): string[] {
  const rows: any[] = source?.correlationConfigDetails?.attributeAssignments ?? [];
  const account = (source?.schemas ?? []).find((s: any) => /^account$/i.test(String(s?.name ?? '')));
  const has = new Set((account?.attributes ?? []).map((a: any) => String(a?.name ?? '').toLowerCase()));
  return [
    ...rows.map((r) => String(r?.property ?? '')).filter((n) => n && attributes.size && !attributes.has(n.toLowerCase())).map((n) => `it matches accounts by the identity attribute "${n}", which isn't there`),
    ...rows.map((r) => String(r?.value ?? '')).filter((n) => n && has.size && !has.has(n.toLowerCase())).map((n) => `it matches accounts by their attribute "${n}", which isn't in its account schema`),
  ];
}

export async function identityAttributes(client: IscClient): Promise<Set<string>> {
  const list = await client.request<{ name?: string }[]>('Read the identity attributes', 'GET', '/identity-attributes/v1', { params: { includeSystem: true, includeSilent: true }, retries: 1 }).then((r) => r.data, () => null);
  return new Set((Array.isArray(list) ? list : []).map((a) => String(a?.name ?? '').toLowerCase()).filter(Boolean));
}

/** Of these names, those the tenant really lacks: SailPoint's list leaves some of its own out (inactive), its export has them all. */
export async function lacking(client: IscClient, names: string[], have: Set<string>): Promise<string[]> {
  const gone = names.filter((n) => n && !have.has(n.toLowerCase()));
  if (!gone.length) return gone;
  const all = await exportConfig(client, ['IDENTITY_OBJECT_CONFIG'], 'iscdm identity attributes').then((d) => d.objects.flatMap((x) => (x.object as any)?.objectAttributeDetails ?? []), () => [] as any[]);
  for (const d of all) have.add(String(d?.name ?? '').toLowerCase());
  return gone.filter((n) => !have.has(n.toLowerCase()));
}

const quoted = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** What is wrong with this source in the target, in words; or what was looked at when nothing is. Never throws. */
export async function whyRefused(client: IscClient, it: SpItem): Promise<string> {
  const o = (it.object ?? {}) as any, tenant = client.tenantName, found: string[] = [], looked: string[] = [];
  const owner = String(o.owner?.name ?? '');
  if (owner) {
    const hits = await listNamed<any>(client, 'Look for the owner', 'identities', {}, { filters: `alias eq "${quoted(owner)}" or name eq "${quoted(owner)}"` }).catch(() => null);
    if (hits) looked.push('its owner');
    if (hits && !hits.length) found.push(`its owner "${owner}" isn't in ${tenant}`);
    else if (hits && hits.every((h) => /inactive|terminated/i.test(String(h.identityStatus ?? h.lifecycleState?.stateName ?? '')))) found.push(`its owner "${owner}" is no longer active in ${tenant}`);
  } else found.push('it names no owner');
  const cluster = String(o.cluster?.name ?? '');
  if (cluster) {
    const list = await listNamed<any>(client, 'Look for the virtual appliance cluster', 'clusters').catch(() => null);
    if (list) looked.push('its virtual appliance cluster');
    const hit = list?.find((c) => String(c.name) === cluster);
    if (list && !hit) found.push(`its virtual appliance cluster "${cluster}" isn't in ${tenant}`);
    else if (hit?.status && !/^(CONFIGURED|HEALTHY|NORMAL|OK)$/i.test(String(hit.status))) found.push(`its virtual appliance cluster "${cluster}" is in the state ${String(hit.status).toLowerCase().replace(/_/g, ' ')}`);
  }
  if (o.correlationConfigDetails?.attributeAssignments?.length) {
    const names = await identityAttributes(client);
    if (names.size) await lacking(client, o.correlationConfigDetails.attributeAssignments.map((a: any) => String(a?.property ?? '')), names);
    if (names.size) looked.push('its correlation');
    found.push(...correlationGaps(o, names));
  }
  return found.length ? `SailPoint gave no reason. Most likely: ${found.join('; ')}.`
    : `SailPoint gave no reason. ${looked.length ? `The app looked at ${looked.join(', ').replace(/, ([^,]*)$/, ' and $1')} in ${tenant}, and ${looked.length === 1 ? 'that is' : 'they are'} in order. ` : ''}Switch on "Write sources through their own API" (Settings, Features): SailPoint then names the field it doesn't take.`;
}
