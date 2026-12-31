/**
 * Several deployments can be planned at the same time. When two of them change the same object in the same tenant,
 * only one can go first: the other was planned against the object as it was before. The one planned first goes first,
 * the later one is held, and once the first is deployed the later one has to be planned again.
 *
 * The deploy itself also compares the target with the plan before it writes; this says so days earlier, to the
 * author, the approver and the deployer. It covers rolling back as well: undoing an older deployment would put back
 * its old copy of an object that a newer one has changed since.
 */
import { sameTenant, tenantWord } from './tenantname';

export interface OpenPlan {
  id: string;
  ticket: string;
  target: string;
  planned: string;
  /** open: waiting or approved. writing: being deployed, paused or stopped part-way. closed: withdrawn, rejected, rolled back, needs fixing. */
  state: 'open' | 'writing' | 'deployed' | 'closed';
  deployedAt: string | null;
  /** Object keys (TYPE::name) this plan writes or deletes. */
  keys: string[];
}

export interface Overlap {
  id: string;
  ticket: string;
  /** first: it goes before this one. newer: deployed after this was planned (or, for a rollback, after this was deployed). later: waits for this one. */
  kind: 'first' | 'newer' | 'later';
  keys: string[];
  /** It has written a part of its changes: being deployed, paused or stopped. */
  writing?: boolean;
}

const plain = (key: string) => key.replace(/^DELETE::/, '').toLowerCase();

/** The keys of `mine` that `other` writes too, in the same tenant. */
export function sharedKeys(mine: { target: string; keys: string[] }, other: { target: string; keys: string[] }): string[] {
  if (!sameTenant(mine.target, other.target)) return [];
  const theirs = new Set(other.keys.map(plain));
  return mine.keys.filter((k) => theirs.has(plain(k)));
}

/** For a long list: the plans that share an object with one, found without comparing every plan with every other. */
export function sharedWith(all: OpenPlan[]): (me: OpenPlan) => OpenPlan[] {
  const by = new Map<string, OpenPlan[]>();
  const at = (p: OpenPlan, key: string) => `${tenantWord(p.target).toLowerCase()} ${plain(key)}`;
  for (const p of all) {
    if (p.state === 'closed') continue;
    for (const k of new Set(p.keys.map((x) => at(p, x)))) { const l = by.get(k); if (l) l.push(p); else by.set(k, [p]); }
  }
  return (me) => { const found = new Set(me.keys.flatMap((k) => by.get(at(me, k)) ?? [])); return all.filter((p) => found.has(p)); };
}

/** Older records hold whole seconds, newer ones milliseconds, so times are compared as times. */
const t = (iso: string | null) => (iso ? Date.parse(iso) : 0);
const earlier = (a: OpenPlan, b: OpenPlan) => t(a.planned) < t(b.planned) || (t(a.planned) === t(b.planned) && a.id < b.id);

export function overlapsOf(me: OpenPlan, all: OpenPlan[]): Overlap[] {
  const out: Overlap[] = [];
  for (const x of all) {
    if (x.id === me.id || x.state === 'closed') continue;
    const keys = sharedKeys(me, x);
    if (!keys.length) continue;
    const add = (kind: Overlap['kind']) => out.push({ id: x.id, ticket: x.ticket || x.id, kind, keys, ...(x.state === 'writing' ? { writing: true } : {}) });
    if (me.state === 'open') {
      if (x.state === 'writing') add('first');
      else if (x.state === 'deployed') { if (t(x.deployedAt) >= t(me.planned)) add('newer'); }
      else add(earlier(x, me) ? 'first' : 'later');
    } else if (me.state === 'deployed' || me.state === 'writing') {
      const since = me.deployedAt ?? me.planned;
      if (x.state === 'writing' || (x.state === 'deployed' && t(x.deployedAt) > t(since))) add('newer');
      else if (x.state === 'open' && me.state === 'writing') add('later');
    }
  }
  return out;
}

const objects = (keys: string[]) => {
  const names = keys.slice(0, 3).map((k) => k.replace(/^DELETE::/, '').split('::').slice(1).join('::'));
  return `${keys.length === 1 ? 'the same object' : `${keys.length} of the same objects`} (${names.join(', ')}${keys.length > 3 ? ` and ${keys.length - 3} more` : ''})`;
};
const named = (o: Overlap) => (o.ticket === o.id ? o.id : `${o.ticket} (${o.id})`);

/** Why a deployment may not be deployed now, or null. */
export function heldReason(list: Overlap[]): string | null {
  const newer = list.find((x) => x.kind === 'newer');
  if (newer) return `Held: ${named(newer)} has changed ${objects(newer.keys)} since this was planned. Plan this again, so it starts from what is there now.`;
  const first = list.find((x) => x.kind === 'first');
  if (first) return `Held: ${named(first)} changes ${objects(first.keys)} and goes first. ${first.writing ? 'It has written part of its changes: finish it or roll it back' : 'Deploy or withdraw that one'}, then come back to this one.`;
  return null;
}

/** Why a deployment may not be rolled back now, or null. */
export function rollbackHeldReason(list: Overlap[]): string | null {
  const newer = list.find((x) => x.kind === 'newer');
  return newer ? `Held: ${named(newer)} changed ${objects(newer.keys)} after this was deployed, and rolling this back would undo that too. Roll back ${newer.id} first.` : null;
}
