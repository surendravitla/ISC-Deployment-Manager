/**
 * Parts of a source that production looks after by itself (Settings, Values per tenant): how an account is created, how accounts are matched
 * to people, when it is read. With a part switched on, a source that is in the target already keeps the target's own, whatever the sandbox has.
 * A new source gets everything, because there is nothing to keep.
 */
import { AppliedSubstitution } from './governance';
import { ExportDoc, SpItem, keyOf } from './spconfig';

export interface SourceKeeps { parts: string[]; sources: string[] }
export interface SourcePart { id: string; label: string; detail: string; fields?: string[]; policy?: 'create' | 'other'; type?: string }

export const SOURCE_PARTS: SourcePart[] = [
  { id: 'create_profile', label: 'Create profile', detail: 'What SailPoint fills in when it creates an account.', policy: 'create' },
  { id: 'other_policies', label: 'Other provisioning policies', detail: 'What it sends when an account is changed, enabled, disabled or deleted.', policy: 'other' },
  { id: 'correlation', label: 'Correlation', detail: 'How accounts are matched to people and people to their managers.', fields: ['correlationConfigDetails', 'accountCorrelationConfig', 'accountCorrelationRule', 'managerCorrelationMapping', 'managerCorrelationRule'] },
  { id: 'schemas', label: 'Account schema', detail: 'The attributes of its accounts and groups.', fields: ['schemas'] },
  { id: 'delete_threshold', label: 'Delete threshold', detail: 'How many accounts may disappear before the aggregation stops.', fields: ['deleteThreshold'] },
  { id: 'schedules', label: 'Schedules', detail: 'When accounts and entitlements are read.', type: 'SOURCE_SCHEDULE' },
  { id: 'attribute_sync', label: 'Attribute sync', detail: 'Which attributes are written back to its accounts.', type: 'SOURCE_ATTR_SYNC' },
  { id: 'native_change', label: 'Native change detection', detail: 'Which changes made in the application itself are noticed.', type: 'SOURCE_NCD' },
];

const isCreate = (p: any): boolean => String(p?.usageType ?? '').toUpperCase() === 'CREATE';
const sourceOf = (it: SpItem): string => String((it.object as any)?.source?.name ?? String(it.self?.name ?? '').replace(/ \/ [^/]*$/, ''));

export interface Kept { bundle: ExportDoc; lines: string[]; left: string[] }

export function keepSourceParts(bundle: ExportDoc, there: ExportDoc, k: SourceKeeps | undefined, tenant: string, applied: AppliedSubstitution[] = []): Kept {
  const parts = SOURCE_PARTS.filter((p) => k?.parts.includes(p.id));
  if (!parts.length) return { bundle, lines: [], left: [] };
  const only = new Set((k!.sources ?? []).map((n) => n.toLowerCase()));
  const now = new Map(there.objects.filter((o) => o.self?.type === 'SOURCE').map((o) => [String(o.self?.name).toLowerCase(), o]));
  const mine = (name: string) => now.has(name.toLowerCase()) && (!only.size || only.has(name.toLowerCase()));
  const kept = new Map<string, string[]>(), left: string[] = [];
  const note = (name: string, label: string) => { const l = kept.get(name) ?? []; if (!l.includes(label)) kept.set(name, [...l, label]); };
  const changed = (a: unknown, b: unknown) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
  const objects = bundle.objects.flatMap((it): SpItem[] => {
    const type = String(it.self?.type), own = parts.find((p) => p.type === type);
    if (own && mine(sourceOf(it))) { note(sourceOf(it), own.label); left.push(keyOf(it)); return []; }
    const name = String(it.self?.name ?? '');
    if (type !== 'SOURCE' || !mine(name)) return [it];
    const cur = now.get(name.toLowerCase())!.object as Record<string, any>, o = structuredClone(it.object ?? {}) as Record<string, any>;
    for (const p of parts) {
      for (const f of p.fields ?? []) {
        // A value somebody gave for this tenant is meant for it.
        if (!(f in o) && !(f in cur) || applied.some((x) => x.key === keyOf(it) && (x.path === f || x.path.startsWith(`${f}.`) || x.path.startsWith(`${f}[`)))) continue;
        if (changed(o[f], cur[f])) note(name, p.label);
        o[f] = structuredClone(cur[f] ?? null);
      }
      if (p.policy && (Array.isArray(o.provisioningPolicies) || Array.isArray(cur.provisioningPolicies))) {
        const same = (x: any) => isCreate(x) === (p.policy === 'create');
        const theirs = (cur.provisioningPolicies ?? []).filter(same), from = (o.provisioningPolicies ?? []).filter(same);
        if (changed(from, theirs)) note(name, p.label);
        o.provisioningPolicies = [...(o.provisioningPolicies ?? []).filter((x: any) => !same(x)), ...structuredClone(theirs)];
      }
    }
    return [{ ...it, object: o }];
  });
  return { bundle: { ...bundle, objects }, left, lines: [...kept].map(([name, labels]) => `SOURCE::${name}: ${tenant} keeps its own ${labels.map((l) => l.toLowerCase()).join(', ')}, as Settings say (Values per tenant).`) };
}
