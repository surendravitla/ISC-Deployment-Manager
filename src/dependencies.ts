/**
 * Dependency auto-include: objects the chosen ones refer to (transforms, rules, access profiles, sources,
 * identity profiles, workflows, ...) that the target is missing or has in a different version.
 *
 * Works offline on two exports (sandbox and target), following references recursively: an object that must
 * be added may itself need others.
 */
import { EXPORT_REF_TYPES, Ref, collectRefs, usedInTarget } from './analysis';
import { compareForDeploy } from './drift';
import { ExportDoc, keyOf, normalize } from './spconfig';

export interface Dependency {
  key: string;
  /** missing: not in the target, the deployment fails without it. differs: in the target, but not as in the sandbox. */
  reason: 'missing' | 'differs';
  /** The chosen (or included) objects that refer to it, and where. */
  neededBy: { key: string; path: string }[];
}

export interface DependencyResult {
  required: Dependency[];
  optional: Dependency[];
  /** References found in neither tenant (the plan blocks these; they must be created by hand). */
  unresolved: { key: string; path: string; type: string; name: string }[];
}

const byKey = (d: ExportDoc) => new Map(d.objects.map((o) => [keyOf(o), o]));

/**
 * Follows references from `keys`. Missing objects are followed further (they will be added); objects that
 * only differ are reported but not followed, since the target's version is what stays in use.
 */
export function findDependencies(sandbox: ExportDoc, target: ExportDoc, keys: string[]): DependencyResult {
  const src = byKey(sandbox);
  const dst = byKey(target);
  const chosen = new Set(keys);
  const found = new Map<string, Dependency>();
  const unresolved: DependencyResult['unresolved'] = [];
  const unresolvedSeen = new Set<string>();
  const queue = [...keys];
  const visited = new Set<string>();
  const differs = (k: string): boolean => {
    const one = (d: Map<string, any>) => ({ version: 1, objects: [d.get(k)] }) as ExportDoc;
    const r = compareForDeploy(normalize(one(src), [...src.values()], [...dst.values()]), normalize(one(dst), [...dst.values()]));
    return Object.keys(r.changed).length > 0;
  };
  while (queue.length) {
    const from = queue.shift()!;
    if (visited.has(from)) continue;
    visited.add(from);
    const it = src.get(from);
    if (!it) continue;
    const refs: Ref[] = [];
    collectRefs(from, it.object ?? {}, '', refs);
    for (const r of refs) {
      if (!r.name || !EXPORT_REF_TYPES[r.type]) continue;
      const candidates = EXPORT_REF_TYPES[r.type].map((t) => `${t}::${r.name}`);
      if (candidates.some((c) => chosen.has(c))) continue;
      const inSource = candidates.find((c) => src.has(c));
      const inTarget = candidates.find((c) => dst.has(c));
      if (!inSource) {
        if (!inTarget && !usedInTarget(target, r.type, r.name)) {
          const sig = `${from}|${r.type}|${r.name}`;
          if (!unresolvedSeen.has(sig)) {
            unresolvedSeen.add(sig);
            unresolved.push({ key: from, path: r.path, type: r.type, name: r.name });
          }
        }
        continue;
      }
      const reason: Dependency['reason'] | null = !inTarget ? 'missing' : differs(inSource) ? 'differs' : null;
      if (!reason) continue;
      const d = found.get(inSource) ?? { key: inSource, reason, neededBy: [] };
      if (!d.neededBy.some((n) => n.key === from && n.path === r.path)) d.neededBy.push({ key: from, path: r.path });
      found.set(inSource, d);
      if (reason === 'missing') queue.push(inSource);
    }
  }
  const all = [...found.values()].sort((a, b) => a.key.localeCompare(b.key));
  return { required: all.filter((d) => d.reason === 'missing'), optional: all.filter((d) => d.reason === 'differs'), unresolved };
}

/** The keys plus their dependencies: required ones always, optional ones when asked. */
export function withDependencies(sandbox: ExportDoc, target: ExportDoc, keys: string[], mode: 'required' | 'all'): { keys: string[]; added: Dependency[] } {
  let current = [...new Set(keys)];
  const added: Dependency[] = [];
  // Optional ones are followed too once included (they might need something themselves).
  for (let round = 0; round < 10; round++) {
    const r = findDependencies(sandbox, target, current);
    const more = [...r.required, ...(mode === 'all' ? r.optional : [])].filter((d) => !current.includes(d.key));
    if (!more.length) break;
    added.push(...more);
    current = [...current, ...more.map((d) => d.key)];
  }
  return { keys: current, added };
}
