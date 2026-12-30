/**
 * An identity profile can fill only identity attributes that exist. The attributes of a tenant are one object that every profile shares, so the
 * sandbox's is never put over it: only those a profile of the deployment needs and the target lacks are added to the target's own.
 */
import { IscClient } from './client';
import type { Dependency } from './dependencies';
import { ExportDoc, SpItem, exportConfig, keyOf } from './spconfig';
import { identityAttributes } from './refusals';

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
  const gone = there.size ? [...filled].filter(([k]) => !there.has(k)) : [];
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
