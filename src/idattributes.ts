/**
 * An identity profile can fill only identity attributes that exist. The attributes of a tenant are one object that every profile shares, so the
 * sandbox's is never put over it: only those a profile of the deployment needs and the target lacks are added to the target's own.
 */
import { IscClient, IscError } from './client';
import { callNamed, listNamed } from './endpoints';
import type { Dependency } from './dependencies';
import { ExportDoc, SpItem, exportConfig, keyOf } from './spconfig';
import { identityAttributes, lacking } from './refusals';

const TYPE = 'IDENTITY_OBJECT_CONFIG';
const low = (v: unknown): string => String(v ?? '').toLowerCase();
const details = (it: SpItem | undefined): any[] => ((it?.object as any)?.objectAttributeDetails ?? []) as any[];

/** Which identity attributes the profiles of a bundle fill, with the profiles. */
export function filledBy(bundle: ExportDoc): Map<string, { name: string; keys: string[] }> {
  const out = new Map<string, { name: string; keys: string[] }>();
  for (const it of bundle.objects.filter((x) => x.self?.type === 'IDENTITY_PROFILE')) for (const t of (it.object?.identityAttributeConfig as any)?.attributeTransforms ?? []) {
    const name = String(t?.identityAttributeName ?? ''); if (!name) continue;
    const e = out.get(low(name)) ?? { name, keys: [] };
    e.keys.push(keyOf(it)); out.set(low(name), e);
  }
  return out;
}

/** The target's identity attributes with the missing ones added, or null when none is missing or the sandbox lacks them as well. */
export async function missingAttributes(bundle: ExportDoc, source: IscClient, target: IscClient): Promise<{ item: SpItem; names: string[]; dependency: Dependency } | null> {
  if (bundle.objects.some((it) => it.self?.type === TYPE)) return null;
  const filled = filledBy(bundle);
  if (!filled.size) return null;
  const there = await identityAttributes(target);
  const names = new Set(there.size ? await lacking(target, [...filled.keys()], there) : []);
  const gone = [...filled].filter(([k]) => names.has(k));
  if (!gone.length) return null;
  const [mine, theirs] = await Promise.all([source, target].map((c) => exportConfig(c, [TYPE], 'iscdm identity attributes').then((d) => d.objects.find((x) => x.self?.type === TYPE))));
  const add = gone.flatMap(([k]) => details(mine).filter((d) => low(d?.name) === k));
  if (!mine || !theirs || !add.length) return null;
  // What feeds an attribute is written by SailPoint itself, from the mappings of the profiles.
  const fresh = add.map((d) => ({ ...structuredClone(d), ...('attributeSources' in d ? { attributeSources: null } : {}) }));
  return {
    item: { ...theirs, self: { ...mine.self, name: theirs.self?.name } as SpItem['self'], object: { ...structuredClone(theirs.object), objectAttributeDetails: [...structuredClone(details(theirs)), ...fresh] } },
    names: add.map((d) => String(d.name)),
    dependency: { key: `${TYPE}::${theirs.self?.name}`, reason: 'missing', neededBy: gone.flatMap(([, v]) => v.keys.map((key) => ({ key, path: 'identityAttributeConfig' }))) },
  };
}

interface Attribute { name: string; displayName?: string; type?: string | null; multi?: boolean; searchable?: boolean; standard?: boolean; system?: boolean; sources?: unknown[] }
/** SailPoint numbers the columns its search reads: an attribute with one can be searched for. */
const shown = (d: any): Attribute => ({ name: String(d.name), displayName: String(d.displayName ?? d.name), type: d.type ?? 'string', multi: !!d.multi, searchable: d.searchable === true || Number(d.extendedNumber ?? 0) > 0 });

/**
 * The bundle's list with what only the target has, and with the target's own mappings: SailPoint writes those from the profiles. An
 * attribute is never taken away by a deployment, so the plan doesn't show one as removed.
 */
export function withTargetsAttributes(it: SpItem, target: SpItem | undefined): SpItem {
  if (!target) return it;
  const theirs = new Map(details(target).map((d) => [low(d?.name), d])), mine = details(it), have = new Set(mine.map((d) => low(d?.name)));
  const same = (d: any): any => {
    const t = theirs.get(low(d?.name));
    return t ? { ...d, ...('attributeSources' in t ? { attributeSources: structuredClone(t.attributeSources) } : {}) } : { ...d, ...('attributeSources' in d ? { attributeSources: null } : {}) };
  };
  return { ...it, object: { ...it.object, objectAttributeDetails: [...mine.map(same), ...details(target).filter((d) => !have.has(low(d?.name))).map((d) => structuredClone(d))] } };
}

/**
 * Creates and changes identity attributes with their own call: SailPoint's import refuses the whole list when one of them is new, and
 * doesn't say why. Everything else about the list stays as it is. `created` hears of each new one, so that a rollback can delete it.
 */
export async function writeAttributes(client: IscClient, body: any, before: SpItem | null, o: { rollback?: boolean; created?: (name: string) => void; say?: (s: string) => void }): Promise<string[]> {
  const live = new Map((await listNamed<Attribute>(client, 'Read the identity attributes', 'identity_attributes', {}, { includeSystem: true, includeSilent: true })).map((a) => [low(a.name), a]));
  const was = new Map(details(before ?? undefined).map((d) => [low(d?.name), shown(d)])), done: string[] = [];
  for (const d of (body?.objectAttributeDetails ?? []) as any[]) {
    const want = shown(d), now = live.get(low(want.name)), old = was.get(low(want.name));
    if (!now) {
      // Some of SailPoint's own (inactive) are in the export and not in its list of attributes: the tenant has them.
      if (old) continue;
      // One that was deleted since the plan isn't brought back by a rollback of something else.
      if (o.rollback) continue;
      o.say?.(`Creating the identity attribute ${want.name}`);
      await callNamed(client, `Create identity attribute ${want.name}`, 'POST', 'identity_attributes', {}, { data: { ...want, standard: false, system: false, sources: [] } });
      o.created?.(want.name);
      done.push(want.name);
      continue;
    }
    if (!old || (['displayName', 'type', 'multi', 'searchable'] as const).every((f) => String(want[f] ?? '') === String(old[f] ?? ''))) continue;
    o.say?.(`Changing the identity attribute ${want.name}`);
    await callNamed(client, `Change identity attribute ${want.name}`, 'PUT', 'identity_attribute', { name: now.name }, { data: { ...now, ...want, name: now.name } });
    done.push(want.name);
  }
  return done;
}

/** Deletes an identity attribute the deploy created: true when it is gone (already gone counts), or why not. */
export async function deleteAttribute(client: IscClient, name: string): Promise<true | string> {
  try {
    await callNamed(client, `Delete identity attribute ${name}`, 'DELETE', 'identity_attribute', { name });
    return true;
  } catch (e) { return (e as IscError).status === 404 ? true : (e as Error).message.slice(0, 300); }
}
