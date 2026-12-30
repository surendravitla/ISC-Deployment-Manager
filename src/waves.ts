/**
 * A first deployment to a tenant usually can't go in one piece: people and entitlements only exist after the
 * sources are aggregated, connector files have to be attached, and some features are switched off. This sorts a
 * plan's blockers by what unlocks them and says which objects are ready now, so the ready ones can be planned
 * and deployed first and the rest in a later wave.
 */

export type BlockerKind = 'people' | 'entitlements' | 'files' | 'features' | 'objects' | 'names' | 'waits' | 'other';

export interface BlockerGroup {
  kind: BlockerKind;
  /** What is missing, in a few words. */
  label: string;
  /** What unlocks these objects. */
  next: string;
  /** Blockers of this kind, and the objects they hold up. */
  count: number;
  objects: string[];
}

export interface BlockerSummary {
  /** Objects with no blocker of their own that need none of the blocked ones. */
  ready: string[];
  blocked: string[];
  groups: BlockerGroup[];
}

const KINDS: { kind: BlockerKind; test: RegExp; label: string; next: string }[] = [
  { kind: 'names', test: /can't tell them apart/i, label: 'Names used more than once',
    next: 'Rename one of them in the sandbox and compare again, or make the change in SailPoint.' },
  { kind: 'files', test: /connector file|Attach it when planning/i, label: 'Connector files to attach',
    next: 'Attach each file when planning (Change and plan again).' },
  { kind: 'features', test: /is switched off/i, label: 'Features that are switched off',
    next: 'An admin switches the feature on under Settings, Features, or these objects wait.' },
  { kind: 'entitlements', test: /entitlement/i, label: 'Entitlements the target does not have yet',
    next: 'Entitlements exist after their source is aggregated: deploy the sources, aggregate, then plan these.' },
  { kind: 'people', test: /identity/i, label: 'People the target does not have yet',
    next: 'People exist after the authoritative source is aggregated. Until then, choose an owner in the target or a stand-in; for members named one by one, plan these after the aggregation.' },
  { kind: 'objects', test: /\bneeds\b|neither in/i, label: 'Other objects these need',
    next: 'Add the objects they need to the deployment, or deploy those first.' },
];

/** The object a blocker is about: "<key>: ..." or "Deploy check: <key>: ...". The longest matching key wins. */
function keyOfBlocker(text: string, keys: string[]): string | null {
  const t = text.replace(/^Deploy check: /, '');
  let hit: string | null = null;
  for (const k of keys) if (t.startsWith(`${k}:`) && (!hit || k.length > hit.length)) hit = k;
  return hit;
}

/** `needs`: what each object of the deployment refers to, so that one waiting for a blocked object waits with it. */
export function blockerSummary(keys: string[], blockers: string[], needs: Map<string, string[]> = new Map()): BlockerSummary {
  const groups = new Map<BlockerKind, BlockerGroup>();
  const blocked = new Set<string>();
  for (const b of blockers) {
    const key = keyOfBlocker(b, keys);
    const k = KINDS.find((x) => x.test.test(b)) ?? { kind: 'other' as const, label: 'Other problems', next: 'See each line under Needs your attention.' };
    const g = groups.get(k.kind) ?? { kind: k.kind, label: k.label, next: k.next, count: 0, objects: [] };
    g.count += 1;
    if (key) {
      blocked.add(key);
      if (!g.objects.includes(key)) g.objects.push(key);
    }
    groups.set(k.kind, g);
  }
  const low = new Set([...blocked].map((k) => k.toLowerCase()));
  const waits: string[] = [];
  for (let more = blocked.size > 0; more;) {
    const next = keys.filter((k) => !blocked.has(k) && (needs.get(k) ?? []).some((n) => low.has(n.toLowerCase())));
    for (const k of next) { blocked.add(k); low.add(k.toLowerCase()); waits.push(k); }
    more = next.length > 0;
  }
  if (waits.length) groups.set('waits', { kind: 'waits', label: 'Objects that need one of these', next: 'They go in the same wave as what they need.', count: waits.length, objects: waits });
  return {
    ready: keys.filter((k) => !blocked.has(k)),
    blocked: keys.filter((k) => blocked.has(k)),
    groups: [...groups.values()].sort((a, b) => b.objects.length - a.objects.length),
  };
}
