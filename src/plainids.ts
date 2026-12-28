/**
 * Ids an object holds as plain text, with nothing beside them that says what they are: the access profiles of a
 * lifecycle state, the sources whose accounts it disables, the segments of a role, the group or workflow that approves a request, the form a request asks for.
 * They are other ids in every tenant, so an export gets their names beside them (`references`, as a file in Git has them),
 * and a deploy finds the target's own by name.
 */
import { IscClient } from './client';
import { getNamed, listNamed } from './endpoints';
import type { SpItem } from './spconfig';

export interface PlainId { id: string; type: string }

const APPROVERS: Record<string, string> = { GOVERNANCE_GROUP: 'GOVERNANCE_GROUP', WORKFLOW: 'WORKFLOW' };
const plain = (id: unknown): string => String(id ?? '').replace(/-/g, '').toLowerCase();

export function plainIds(it: SpItem): PlainId[] {
  const o = (it.object ?? {}) as Record<string, any>;
  const type = it.self?.type;
  const out: PlainId[] = [];
  const add = (t: string, id: unknown): void => { if (typeof id === 'string' && id && !out.some((x) => x.id === id)) out.push({ id, type: t }); };
  if (type === 'ROLE' || type === 'ACCESS_PROFILE') {
    for (const s of o.segments ?? []) add('SEGMENT', s);
    for (const c of [o.accessRequestConfig, o.revocationRequestConfig]) {
      add('FORM_DEFINITION', c?.formDefinitionId);
      for (const s of c?.approvalSchemes ?? []) if (APPROVERS[String(s?.approverType ?? '').toUpperCase()]) add(APPROVERS[String(s.approverType).toUpperCase()], s.approverId);
    }
  }
  if (type === 'LIFECYCLE_STATE') for (const id of o.accessProfileIds ?? []) add('ACCESS_PROFILE', id);
  if (['ROLE', 'ACCESS_PROFILE', 'LIFECYCLE_STATE', 'SOD_POLICY', 'FORM_DEFINITION'].includes(String(type))) {
    // The source an account rule reads, or whose accounts a lifecycle state disables.
    const walk = (n: any): void => {
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (!n || typeof n !== 'object') return;
      for (const [k, v] of Object.entries(n)) {
        if (/^sourceId$/i.test(k) && !n.sourceName) add('SOURCE', v);
        else if (/sourceIds$/i.test(k) && Array.isArray(v)) v.forEach((id) => add('SOURCE', id));
        else walk(v);
      }
    };
    walk(o);
  }
  return out;
}

const ONE: Record<string, string> = { SOURCE: 'source', ACCESS_PROFILE: 'access_profile', GOVERNANCE_GROUP: 'workgroup', WORKFLOW: 'workflow', FORM_DEFINITION: 'form' };

/** Writes the names of those ids beside each object that holds some. One that can't be read stays without a name. */
export async function nameIds(client: IscClient, objects: SpItem[]): Promise<void> {
  const holders = objects.map((it) => ({ it, ids: plainIds(it) })).filter((x) => x.ids.length);
  if (!holders.length) return;
  const names = new Map<string, string>();
  for (const o of objects) if (o.self?.name) for (const id of [o.self.id, o.object?.id]) if (id) names.set(`${o.self.type}:${plain(id)}`, String(o.self.name));
  const key = (x: PlainId): string => `${x.type}:${plain(x.id)}`;
  // Some exports say it elsewhere in the same object (segmentRefs, accessProfileRefs).
  for (const { it, ids } of holders) {
    const walk = (n: any): void => {
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (!n || typeof n !== 'object') return;
      if (typeof n.id === 'string' && typeof n.name === 'string' && n.name) for (const x of ids) if (plain(x.id) === plain(n.id) && !names.has(key(x))) names.set(key(x), n.name);
      Object.values(n).forEach(walk);
    };
    walk(it.object);
  }
  const open = [...new Map(holders.flatMap((h) => h.ids).filter((x) => !names.has(key(x))).map((x) => [key(x), x])).values()];
  if (open.some((x) => x.type === 'SEGMENT')) {
    for (const s of await listNamed<any>(client, 'List segments', 'segments').catch(() => [] as any[])) names.set(`SEGMENT:${plain(s.id)}`, String(s.name ?? ''));
  }
  const rest = open.filter((x) => ONE[x.type]);
  for (let i = 0; i < rest.length; i += 4) {
    await Promise.all(rest.slice(i, i + 4).map(async (x) => {
      const o = await getNamed<any>(client, `Read ${x.type.toLowerCase().replace(/_/g, ' ')}`, ONE[x.type], { id: x.id }).catch(() => null);
      if (o?.name) names.set(key(x), String(o.name));
    }));
  }
  for (const { it, ids } of holders) {
    const references = ids.filter((x) => names.get(key(x))).map((x) => ({ id: x.id, type: x.type, name: names.get(key(x))! }));
    if (references.length) (it as { references?: unknown }).references = references;
  }
}
