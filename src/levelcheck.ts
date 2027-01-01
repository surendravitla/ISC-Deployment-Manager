/**
 * Levels of approval that can never be finished: one person approves one level only, and the author of a change none. Worked out for the
 * worst case, when the settings are saved: an author who could approve is the one who asks, and those who approved earlier were the ones
 * a later level needs.
 */
import type { IscClient } from './client';
import { ApprovalLevel, ApprovalLevels } from './policy';
import { personFinder } from './pipelinerecords';
import { groupMembers } from './roles';

type Rule = { groups: string[]; users: string[] };
/** People by a name of their own, each with the name that is shown. Null: anyone, or it can't be read. */
export type Persons = Map<string, string> | null;
export interface LevelPeople { name: string; count: number; people: Persons }

const low = (x: unknown): string => String(x ?? '').trim().toLowerCase();

/** Somebody who is named and in a group too is one person: SailPoint says who a user name is. */
export async function personsOf(rule: Rule, client: IscClient | null): Promise<Persons> {
  if (!rule.groups.length && !rule.users.length) return null;
  const out = new Map<string, string>(), find = personFinder(client, []);
  try {
    for (const u of rule.users) { const who = client ? await find([u]).catch(() => null) : null; out.set(low(who?.id || u), u); }
    for (const g of rule.groups) {
      if (!client) return null;
      for (const m of await groupMembers(client, g)) { const k = low(m.id || m.email || m.name); if (!out.has(k)) out.set(k, m.name || m.email || k); }
    }
  } catch { return null; }
  return out;
}

/** The most seats that can be taken by different people, where each seat takes only some of them. */
function seated(seats: string[][]): number {
  const by = new Map<string, number>();
  const sit = (i: number, seen: Set<string>): boolean => seats[i].some((p) => {
    if (seen.has(p)) return false;
    seen.add(p);
    const had = by.get(p);
    if (had !== undefined && !sit(had, seen)) return false;
    by.set(p, i);
    return true;
  });
  return seats.reduce((n, _, i) => n + (sit(i, new Set()) ? 1 : 0), 0);
}

const and = (l: string[]): string => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`);
const few = (l: string[]): string => (l.length > 4 ? `${l.slice(0, 3).join(', ')} and ${l.length - 3} more` : and(l));

/** Why a level can be left without enough people, or null. The levels in their order, all of them taken to apply. */
export function neverFinished(levels: LevelPeople[], authors: Persons): string | null {
  for (const [i, l] of levels.entries()) {
    if (!l.people) continue;
    const all = [...l.people.keys()], needs = `Level ${i + 1}, "${l.name}", needs ${l.count} ${l.count === 1 ? 'approval' : 'approvals'}`;
    if (all.length < l.count) return `${needs}, and ${!all.length ? 'nobody is in it' : `only ${all.length === 1 ? '1 person' : `${all.length} people`} can give one`}. Add people to it.`;
    const before = levels.slice(0, i), asks = authors ? all.filter((p) => authors.has(p)) : [];
    for (const who of [null, ...asks]) {
      const here = all.filter((p) => p !== who), seats = before.flatMap((b) => Array.from({ length: b.count }, () => here.filter((p) => !b.people || b.people.has(p))));
      const left = here.length - seated(seats);
      if (left >= l.count) continue;
      const earlier = here.filter((p) => before.some((b) => !b.people || b.people.has(p))), names = (x: string[]) => few(x.map((p) => l.people!.get(p)!));
      const why = [...(asks.length ? [`${names(asks)} ${asks.length === 1 ? 'is also an author' : 'are also authors'}, and nobody approves their own change`] : []),
        ...(earlier.length ? [`${names(earlier)} can have approved ${and(before.filter((b) => earlier.some((p) => !b.people || b.people.has(p))).map((b) => `"${b.name}"`))} already, and one person approves only one level`] : [])];
      return `${needs}, and can be left with ${left}: ${why.join('. ')}. Add people who have no other part in it.`;
    }
  }
  return null;
}

/** Everybody who may deploy has to approve first, and then can't deploy. */
export function nobodyDeploys(levels: LevelPeople[], deployers: Persons): string | null {
  if (!deployers || levels.some((l) => !l.people)) return null;
  const seats = (without: string) => levels.flatMap((l) => Array.from({ length: l.count }, () => [...l.people!.keys()].filter((p) => p !== without)));
  return [...deployers.keys()].some((d) => { const s = seats(d); return seated(s) === s.length; }) ? null
    : `Everybody who may deploy is needed for an approval, and "Approvers can't deploy what they approved" is on. Add a deployer, or another approver.`;
}

/** What is wrong with the levels as they would be saved: for Production, and for the other targets. */
export async function levelProblems(p: { levels: ApprovalLevels; authors: Rule; deployers: Rule; forbid_approver_as_deployer: boolean }, client: IscClient | null): Promise<{ production: string | null; others: string | null }> {
  const authors = await personsOf(p.authors, client), deployers = p.forbid_approver_as_deployer ? await personsOf(p.deployers, client) : null;
  const look = async (l: ApprovalLevel[]): Promise<string | null> => {
    const seen = await Promise.all(l.map(async (x) => ({ name: x.name, count: x.count, people: await personsOf(x, client) })));
    return neverFinished(seen, authors) ?? nobodyDeploys(seen, deployers);
  };
  return { production: await look(p.levels.levels), others: await look(p.levels.other_levels ?? p.levels.levels.filter((x) => x.when !== 'production')) };
}
