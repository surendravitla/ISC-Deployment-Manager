/**
 * People and entitlements that go by another name in the target. With "Owners matched by alias" and "Entitlements
 * matched by source, attribute and value" switched on, each one a deployment refers to is looked up in the sandbox and
 * found in the target by those fields. It happens when planning: the plan shows every match, the approval covers it, and
 * the deploy uses the ids found here without looking again.
 */
import { IscClient } from './client';
import { getNamed, listNamed } from './endpoints';
import { AppliedSubstitution } from './governance';
import { Path, pathText } from './secrets';
import { ExportDoc, SpItem, isVariable, keyOf } from './spconfig';

export interface Matched { bundle: ExportDoc; applied: AppliedSubstitution[]; ids: string[]; problems: string[] }

const quoted = (s: unknown) => String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** The entitlements these objects name (sandbox ids) whose name several entitlements of the same source have in the target. */
export async function twins(bundle: ExportDoc, target: IscClient): Promise<Set<string>> {
  const named = new Map<string, { name: string; source: string; ids: Set<string> }>();
  const walk = (n: any, source: string): void => {
    if (Array.isArray(n)) { n.forEach((x) => walk(x, source)); return; }
    if (!n || typeof n !== 'object') return;
    if (n.type === 'ENTITLEMENT' && n.id && n.name && (n.sourceName || source)) {
      const src = String(n.sourceName ?? source), k = `${n.name}|${src}`.toLowerCase(), e = named.get(k) ?? { name: String(n.name), source: src, ids: new Set<string>() };
      e.ids.add(String(n.id)); named.set(k, e);
    }
    Object.values(n).forEach((x) => walk(x, source));
  };
  for (const it of bundle.objects) walk(it.object, String((it.object as any)?.source?.name ?? ''));
  const all = [...named.values()], out = new Set<string>();
  for (let i = 0; i < all.length; i += 40) {
    const part = all.slice(i, i + 40);
    const query = part.map((e) => `(name.exact:"${quoted(e.name)}" AND source.name.exact:"${quoted(e.source)}")`).join(' OR ');
    const hits = await target.request<any[]>('Search entitlements', 'POST', '/search/v1', { params: { limit: 250 }, data: { indices: ['entitlements'], query: { query } } }).then((r) => r.data, () => null);
    // Several there under one name, or several here that would become one.
    for (const e of part) if (e.ids.size > 1 || (Array.isArray(hits) && hits.filter((h) => h.name === e.name && h.source?.name === e.source).length > 1)) e.ids.forEach((id) => out.add(id));
  }
  return out;
}

/** For comparing: entitlements whose name says too little carry their id beside it, so the wrong one of two is a difference. */
export function apart(objects: SpItem[], names: string[]): SpItem[] {
  if (!names.length) return objects;
  const set = new Set(names);
  const walk = (n: any): any => {
    if (Array.isArray(n)) return n.map(walk);
    if (!n || typeof n !== 'object') return n;
    const out = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, walk(v)]));
    return n.type === 'ENTITLEMENT' && n.id && set.has(String(n.name)) ? { ...out, name: `${n.name} (${n.id})` } : out;
  };
  return objects.map((it) => ({ ...it, object: walk(it.object) }));
}

/** The names of these entitlements, as the bundle has them. */
export function namesOf(objects: SpItem[], ids: Set<string>): string[] {
  const out = new Set<string>();
  const walk = (n: any): void => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    if (n.type === 'ENTITLEMENT' && ids.has(String(n.id))) out.add(String(n.name));
    Object.values(n).forEach(walk);
  };
  objects.forEach((it) => walk(it.object));
  return [...out];
}

export async function matchReferences(bundle: ExportDoc, source: IscClient, target: IscClient, targetExport: ExportDoc,
  on: { alias: boolean; value: boolean; skipNames?: string[]; /** Only these entitlements, by their sandbox id. */ only?: Set<string> }): Promise<Matched> {
  const applied: AppliedSubstitution[] = [];
  const problems = new Set<string>();
  const found = new Map<string, { id: string; name: string; by?: string } | string>();
  const skip = new Set(on.skipNames ?? []);
  const sources = new Map(targetExport.objects.filter((o) => o.self?.type === 'SOURCE').map((o) => [String(o.self?.name), String(o.self?.id ?? o.object?.id ?? '')]));

  const person = async (id: string, name: string): Promise<{ id: string; name: string; by?: string } | string> => {
    const s = await getNamed<any>(source, 'Read sandbox identity', 'identity', { id }).catch(() => null);
    const alias = String(s?.alias ?? '');
    if (!s) return name ? `the sandbox doesn't have ${name} any more` : 'this person is not in the sandbox any more';
    // User names often differ between a sandbox and production: then the address, then the employee number. Two people with one is nobody.
    const email = String(s?.emailAddress ?? s?.email ?? ''), number = String(s?.attributes?.employeeNumber ?? s?.attributes?.identificationNumber ?? '');
    const asked: [string, string, () => Promise<any[]>][] = [
      ['alias', alias, () => listNamed<any>(target, `Find identity ${alias}`, 'identities', {}, { filters: `alias eq "${quoted(alias)}"` })],
      ['email address', email, () => listNamed<any>(target, 'Find an identity by email', 'identities', {}, { filters: `email eq "${quoted(email)}"` })],
      ['employee number', number, async () => (await target.request<any[]>('Find an identity by employee number', 'POST', '/search/v1', { params: { limit: 5 },
        data: { indices: ['identities'], query: { query: `attributes.employeeNumber.exact:"${quoted(number)}" OR attributes.identificationNumber.exact:"${quoted(number)}"` } } })).data ?? []],
    ];
    const tried: string[] = [];
    for (const [what, value, look] of asked) {
      if (!value) continue;
      const hits = await look();
      if (hits.length === 1) return { id: String(hits[0].id), name: String(hits[0].name ?? name), by: what };
      if (hits.length) return `${hits.length} people in ${target.tenantName} have the ${what} "${value}"`;
      tried.push(`${what} "${value}"`);
    }
    return tried.length ? `nobody in ${target.tenantName} has the ${tried.join(' or the ')}` : `the sandbox gives no alias, email address or employee number for ${name}`;
  };
  const entitlement = async (id: string, name: string): Promise<{ id: string; name: string } | string> => {
    const e = await getNamed<any>(source, 'Read sandbox entitlement', 'entitlement', { id }).catch(() => null);
    const src = String(e?.source?.name ?? '');
    if (!src) return `the sandbox gives no source for ${name}`;
    const sid = sources.get(src);
    if (!sid) return `source "${src}" isn't in ${target.tenantName} yet`;
    const hits = await listNamed<any>(target, 'Find entitlement', 'entitlements', {}, { filters: `source.id eq "${sid}" and attribute eq "${quoted(e.attribute)}" and value eq "${quoted(e.value)}"` });
    if (hits.length === 1) return { id: String(hits[0].id), name: String(hits[0].name ?? name) };
    return `${hits.length ? `${hits.length} entitlements` : 'no entitlement'} on "${src}" in ${target.tenantName} with ${e.attribute} = "${e.value}"`;
  };

  const walk = async (node: any, key: string, p: Path): Promise<any> => {
    if (Array.isArray(node)) { const out = []; for (const [i, x] of node.entries()) out.push(await walk(x, key, [...p, i])); return out; }
    if (!node || typeof node !== 'object') return node;
    const kind = node.type === 'IDENTITY' && on.alias ? 'person' : node.type === 'ENTITLEMENT' && on.value && (!on.only || on.only.has(String(node.id))) ? 'entitlement' : null;
    if (kind && typeof node.id === 'string' && node.id && typeof node.name === 'string' && !isVariable(node.name) && !isVariable(node.id) && !(kind === 'person' && skip.has(node.name))) {
      const sig = `${kind}|${node.id}`;
      if (!found.has(sig)) found.set(sig, kind === 'person' ? await person(node.id, node.name) : await entitlement(node.id, node.name));
      const hit = found.get(sig)!;
      // The sandbox can't say which one it is: the plan says that the name isn't enough, as before.
      if (typeof hit === 'string' && on.only && hit.startsWith('the sandbox gives')) return node;
      if (typeof hit === 'string') { problems.add(`${key}: ${kind === 'person' ? 'the person' : 'the entitlement'}${node.name ? ` "${node.name}"` : ''} (${pathText(p)}) wasn't matched: ${hit}. ${kind === 'entitlement' ? 'Aggregate its source, or take the entitlement off' : /(^|\.)owner(Ref)?$/i.test(pathText(p)) ? 'Choose another owner, or create the person there first' : 'Take the person off, or create the person there first'}.`); return node; }
      if (hit.name !== node.name) applied.push({ key, path: pathText(p), from: node.name, to: hit.name, value: kind === 'person' ? `Matched by ${hit.by ?? 'alias'}` : 'Matched by source, attribute and value' });
      return { ...node, id: hit.id, name: hit.name };
    }
    const out: Record<string, any> = {};
    // Who made or changed it last is SailPoint's own note, and is never written.
    for (const [k, v] of Object.entries(node)) out[k] = /^((creator|modifier)(Ref)?|(created|modified)By)$/.test(k) ? v : await walk(v, key, [...p, k]);
    return out;
  };
  const objects: SpItem[] = [];
  for (const it of bundle.objects) objects.push({ ...it, object: await walk(it.object, keyOf(it), []) });
  const ids = [...found.values()].flatMap((h) => (typeof h === 'string' ? [] : [h.id]));
  return { bundle: { ...bundle, objects }, applied, ids: [...new Set(ids)], problems: [...problems] };
}
