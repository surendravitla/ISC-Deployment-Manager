/**
 * The people behind the numbers of a plan, by name, so an approver can check them. Read once, after everything is counted, and kept in a
 * file of their own beside the plan: the approver, the evidence and somebody who looks a year later see the same people.
 */
import { SearchApi } from 'sailpoint-api-client';
import type { IscClient } from './client';

export interface NamedPerson { id: string; name: string; user?: string; email?: string }
export interface PeopleGroup {
  /** The object they are affected by, TYPE::name. */
  key: string;
  /** What happens to them: Get it, Lose it, Are in it. */
  what: string;
  total: number;
  /** The search behind it, for SailPoint's own search page. */
  query?: string;
  /** Only some of all people were looked at: these are the ones found among them. */
  lookedAt?: { some: number; all: number };
  people: NamedPerson[];
}
/** Named in the plan itself, for one line. The file has them all, up to the most. */
export interface FewNamed { what: string; total: number; few: string[]; /** Only some of all people were looked at. */ of?: { some: number; all: number } }

export const PEOPLE_FILE = 'people.json';
/** Names kept for one group. 0 keeps none, for a company that doesn't want people named in plans. */
export const MOST_NAMED = Math.max(0, Number(process.env.ISCDM_PEOPLE_NAMED ?? '10000') || 0);
/** Who has it now or is behind it stays as it is: one page of names is enough to see that these are the right ones. */
const ONE_PAGE = 250;
/** Calls spent on names in one plan. The counts come first and are not touched by it. */
const MOST_CALLS = 80;
const FEW = 5;
const MOVES = /^(Get|Lose|Move|Newly break|Have a processing error)/;

export const personLabel = (p: NamedPerson): string => (p.user && p.user.toLowerCase() !== p.name.toLowerCase() ? `${p.name} (${p.user})` : p.name);

/** Reads the names of every group that has none yet: first who gains, loses or moves, the biggest numbers last. */
export async function nameThem(client: IscClient, groups: PeopleGroup[], left: () => number, spent: () => void, most = MOST_NAMED): Promise<PeopleGroup[]> {
  const asked = groups.filter((g) => g.total > 0);
  if (!most) return [];
  let calls = 0;
  const order = [...asked].sort((a, b) => Number(!MOVES.test(a.what)) - Number(!MOVES.test(b.what)) || a.total - b.total);
  for (const g of order) {
    if (g.people.length || !g.query) continue;
    const goal = Math.min(g.total, MOVES.test(g.what) ? most : Math.min(most, ONE_PAGE)), seen = new Set<string>();
    while (seen.size < goal && calls < MOST_CALLS && left() >= 1) {
      calls++; spent();
      const last = g.people[g.people.length - 1]?.id, want = Math.min(250, goal - seen.size);
      let hits: any[];
      try {
        hits = ((await client.call('Names of people', () => client.api(SearchApi).searchPostV1({ search: { indices: ['identities'], query: { query: g.query! }, sort: ['id'],
          queryResultFilter: { includes: ['id', 'name', 'displayName', 'email'] }, ...(last ? { searchAfter: [last] } : {}) } as any, limit: want }))) ?? []) as any[];
      } catch { break; }
      for (const h of hits) {
        const id = String(h.id ?? '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        g.people.push({ id, name: String(h.displayName ?? h.name ?? id), ...(h.name ? { user: String(h.name) } : {}), ...(h.email ? { email: String(h.email) } : {}) });
      }
      if (hits.length < want) break;
    }
  }
  return asked;
}

/** The first few of each group of one object. */
export const fewOf = (key: string, groups: PeopleGroup[]): FewNamed[] =>
  groups.filter((g) => g.key === key && g.people.length).map((g) => ({ what: g.what, total: g.total, few: g.people.slice(0, FEW).map(personLabel), ...(g.lookedAt && g.lookedAt.some < g.lookedAt.all ? { of: g.lookedAt } : {}) }));

/** "Get it: A, B and 8 more." */
export const fewInWords = (w: FewNamed, most = FEW): string => {
  const few = w.few.slice(0, most), more = w.total - few.length;
  return `${w.what}: ${few.join(', ')}${more > 0 ? ` and ${more.toLocaleString('en-US')} more` : ''}.`;
};
