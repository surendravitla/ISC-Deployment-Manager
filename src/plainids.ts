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

const AN_ID = /\b(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32})\b/gi;
/** What an id can belong to, by how SailPoint writes it: with dashes, or without. */
const KINDS: [string, string][] = [['SOURCE', 'source'], ['ACCESS_PROFILE', 'access_profile'], ['ROLE', 'role'], ['IDENTITY_PROFILE', 'identity_profile'], ['ENTITLEMENT', 'entitlement'], ['IDENTITY', 'identity']];
const DASHED: [string, string][] = [['GOVERNANCE_GROUP', 'workgroup'], ['WORKFLOW', 'workflow'], ['FORM_DEFINITION', 'form']];
const MOST = 60;
export const INSIDE_TYPES = new Set(['WORKFLOW', 'TRIGGER_SUBSCRIPTION', 'FORM_DEFINITION']);
const seen = new Map<string, { at: number; ref: { type: string; name: string; source?: string } | null }>();

/**
 * Ids inside what somebody wrote in a workflow, a form or an event trigger: a workflow that is called by its id, a filter such as $.source.id == "2c91...", the identity profile a step
 * looks for. Each gets the name it has in that tenant, so a deploy writes the target's own id in its place. What the tenant doesn't know (an id of
 * another product) is left as it is.
 */
export async function nameInside(client: IscClient, objects: SpItem[]): Promise<void> {
  const known = new Map<string, { type: string; name: string }>();
  for (const x of objects) for (const id of [x.self?.id, x.object?.id]) if (id && x.self?.type && x.self.name) known.set(plain(id), { type: x.self.type, name: String(x.self.name) });
  for (const it of objects.filter((x) => INSIDE_TYPES.has(String(x.self?.type)))) {
    const o = it.object as any, had = (it as { references?: { id: string; type: string; name: string }[] }).references ?? [];
    const named = new Set([it.self?.id, o?.id, ...had.map((r) => r.id)].filter(Boolean).map(plain)), ids = new Set<string>();
    const walk = (v: any, k: string): void => {
      // References to a stored secret or parameter are not objects, and one with its name beside it is known.
      if (typeof v === 'string') { if (k !== 'paramID' && !/\$\.secrets\./.test(v)) for (const m of v.matchAll(AN_ID)) if (!named.has(plain(m[0]))) ids.add(m[0]); return; }
      if (Array.isArray(v)) { v.forEach((x) => walk(x, k)); return; }
      if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) if (!(kk === 'id' && typeof v.name === 'string' && v.name)) walk(x, kk);
    };
    for (const part of ['definition', 'trigger', 'filter', 'config', 'formElements', 'formConditions', 'formInput']) walk(o?.[part], part);
    const found: { id: string; type: string; name: string; source?: string }[] = [];
    await Promise.all([...ids].slice(0, MOST).map(async (id) => {
      const sig = `${client.tenantName}|${plain(id)}`, had2 = seen.get(sig);
      let ref = had2 && Date.now() - had2.at < 10 * 60_000 ? had2.ref : undefined;
      if (known.has(plain(id))) ref = known.get(plain(id))!;
      if (ref === undefined) {
        ref = null;
        for (const [type, name] of id.includes('-') ? DASHED : KINDS) {
          const x = await getNamed<any>(client, 'Read what an id belongs to', name, { id }).catch(() => null);
          if (x?.name && plain(x.id) === plain(id)) { ref = { type, name: String(type === 'IDENTITY' ? x.alias ?? x.name : x.name), ...(type === 'ENTITLEMENT' && x.source?.name ? { source: String(x.source.name) } : {}) }; break; }
        }
        seen.set(sig, { at: Date.now(), ref });
      }
      if (ref) found.push({ id, ...ref });
    }));
    if (found.length) (it as { references?: unknown }).references = [...had, ...found];
  }
}
