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
import { ExportDoc, SpItem, keyOf } from './spconfig';

export interface Matched { bundle: ExportDoc; applied: AppliedSubstitution[]; ids: string[]; problems: string[] }

const quoted = (s: unknown) => String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');

export async function matchReferences(bundle: ExportDoc, source: IscClient, target: IscClient, targetExport: ExportDoc,
  on: { alias: boolean; value: boolean; skipNames?: string[] }): Promise<Matched> {
  const applied: AppliedSubstitution[] = [];
  const problems = new Set<string>();
  const found = new Map<string, { id: string; name: string; by?: string } | string>();
  const skip = new Set(on.skipNames ?? []);
  const sources = new Map(targetExport.objects.filter((o) => o.self?.type === 'SOURCE').map((o) => [String(o.self?.name), String(o.self?.id ?? o.object?.id ?? '')]));

  const person = async (id: string, name: string): Promise<{ id: string; name: string; by?: string } | string> => {
    const s = await getNamed<any>(source, 'Read sandbox identity', 'identity', { id }).catch(() => null);
    const alias = String(s?.alias ?? '');
    if (!s) return `the sandbox doesn't have ${name} any more`;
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
    const kind = node.type === 'IDENTITY' && on.alias ? 'person' : node.type === 'ENTITLEMENT' && on.value ? 'entitlement' : null;
    if (kind && typeof node.id === 'string' && node.id && typeof node.name === 'string' && !(kind === 'person' && skip.has(node.name))) {
      const sig = `${kind}|${node.id}`;
      if (!found.has(sig)) found.set(sig, kind === 'person' ? await person(node.id, node.name) : await entitlement(node.id, node.name));
      const hit = found.get(sig)!;
      if (typeof hit === 'string') { problems.add(`${key}: ${kind === 'person' ? 'the person' : 'the entitlement'} "${node.name}" (${pathText(p)}) wasn't matched: ${hit}. ${kind === 'entitlement' ? 'Aggregate its source, or take the entitlement off' : /(^|\.)owner$/i.test(pathText(p)) ? 'Choose another owner, or create the person there first' : 'Take the person off, or create the person there first'}.`); return node; }
      if (hit.name !== node.name) applied.push({ key, path: pathText(p), from: node.name, to: hit.name, value: kind === 'person' ? `Matched by ${hit.by ?? 'alias'}` : 'Matched by source, attribute and value' });
      return { ...node, id: hit.id, name: hit.name };
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(node)) out[k] = await walk(v, key, [...p, k]);
    return out;
  };
  const objects: SpItem[] = [];
  for (const it of bundle.objects) objects.push({ ...it, object: await walk(it.object, keyOf(it), []) });
  const ids = [...found.values()].flatMap((h) => (typeof h === 'string' ? [] : [h.id]));
  return { bundle: { ...bundle, objects }, applied, ids: [...new Set(ids)], problems: [...problems] };
}
