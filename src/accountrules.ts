/**
 * Roles whose membership rule looks at accounts. SailPoint's search knows who has an account on a source, but not what is in the
 * account, so the accounts of the sources a rule names are read and compared here. People without such an account are counted by search.
 */
import { SearchApi } from 'sailpoint-api-client';
import { criteriaToQuery, Searcher } from './analysis';
import { compares, wanted } from './impact';
import type { IscClient } from './client';

/** Most accounts read from one source. More than that, and the rest is said not to be counted. */
export const MOST_ACCOUNTS = 25_000;
const PAGE = 250, AT_ONCE = 4;
const plain = (id: unknown): string => String(id ?? '').replace(/-/g, '').toLowerCase();
const on = (source: string): string => `@accounts(source.name.exact:${JSON.stringify(source)})`;
const leaf = (c: any): boolean => !['AND', 'OR'].includes(String(c?.operation ?? '').toUpperCase());
const kindOf = (c: any): string => String(c?.key?.type ?? '').toUpperCase();

interface Person { name: string; attributes?: Map<string, string>; accounts: Map<string, Record<string, unknown>[]> }

/** The ids of the sources a rule reads accounts of. */
export function sourcesOfRule(c: any): string[] {
  if (!c) return [];
  return [...new Set<string>(leaf(c) ? (kindOf(c) !== 'IDENTITY' && c.key?.sourceId ? [String(c.key.sourceId)] : []) : (c.children ?? []).flatMap(sourcesOfRule))];
}
const looksAtPeople = (c: any): boolean => (leaf(c) ? kindOf(c) === 'IDENTITY' : (c.children ?? []).some(looksAtPeople));

/** Whether the rule takes this person. Null: can't be said. */
export function takes(c: any, p: Person): boolean | null {
  const op = String(c?.operation ?? '').toUpperCase();
  if (!leaf(c)) {
    const parts = (c.children ?? []).map((x: any) => takes(x, p)), settles = op === 'OR';
    return !parts.length ? null : parts.includes(settles) ? settles : parts.includes(null) ? null : !settles;
  }
  const want = wanted(c), prop = String(c?.key?.property ?? '').replace(/^attribute\./, '').toLowerCase();
  if (!want.length || !prop) return null;
  if (kindOf(c) === 'IDENTITY') return p.attributes ? compares(op, [p.attributes.get(prop) ?? ''], want) : null;
  const rows = p.accounts.get(plain(c.key?.sourceId)) ?? [];
  // Nobody without the account has the value. Whether SailPoint calls that "not equal" it doesn't say.
  if (!rows.length) return op === 'NOT_EQUALS' ? null : false;
  const have = rows.map((r) => Object.entries(r).find(([k]) => k.toLowerCase() === prop)?.[1]).flatMap((v) => (Array.isArray(v) ? v : [v])).map((v) => String(v ?? ''));
  return compares(op, have.length ? have : [''], want);
}

/** The rule for people without any of those accounts, as a search. '' : it takes none of them. Null: can't be said. */
export function withoutAccounts(c: any): string | null {
  if (leaf(c)) return kindOf(c) === 'IDENTITY' ? criteriaToQuery(c) : String(c?.operation ?? '').toUpperCase() === 'NOT_EQUALS' ? null : '';
  const parts: (string | null)[] = (c.children ?? []).map(withoutAccounts);
  if (!parts.length) return null;
  if (String(c.operation).toUpperCase() === 'AND') return parts.includes('') ? '' : parts.includes(null) ? null : `(${parts.join(' AND ')})`;
  if (parts.includes(null)) return null;
  const some = parts.filter(Boolean);
  return some.length > 1 ? `(${some.join(' OR ')})` : some[0] ?? '';
}

export class AccountReader {
  private readonly read = new Map<string, Promise<{ people: Map<string, { name: string; rows: Record<string, unknown>[] }>; all: boolean }>>();
  private readonly about = new Map<string, Promise<Map<string, Map<string, string>>>>();
  constructor(private readonly client: IscClient, private readonly s: Searcher, private readonly say: (s: string) => void = () => undefined, private readonly most = MOST_ACCOUNTS) {}

  /** Everybody with an account on the source, with what is in it. */
  private of(id: string, name: string): Promise<{ people: Map<string, { name: string; rows: Record<string, unknown>[] }>; all: boolean }> {
    if (!this.read.has(id)) this.read.set(id, (async () => {
      const people = new Map<string, { name: string; rows: Record<string, unknown>[] }>();
      const total = (await this.s.accounts(id)) ?? this.most + 1, goal = Math.min(total, this.most);
      if (total > this.most) return { people, all: false };
      this.say(`Reading the ${total.toLocaleString('en-US')} accounts of ${name} for role membership rules`);
      for (let at = 0; at < goal; at += PAGE * AT_ONCE) {
        const pages = await Promise.all(Array.from({ length: AT_ONCE }, (_, i) => at + i * PAGE).filter((o) => o < goal).map((offset) =>
          this.client.request<any[]>('Read the accounts of a source', 'GET', '/accounts/v1', { params: { filters: `sourceId eq "${id}"`, limit: PAGE, offset, sorters: 'id', detailLevel: 'FULL' } })));
        for (const a of pages.flatMap((p) => (Array.isArray(p.data) ? p.data : []))) {
          const who = String(a.identityId ?? a.identity?.id ?? '');
          if (!who) continue;
          const p = people.get(who) ?? { name: String(a.identity?.name ?? who), rows: [] };
          p.rows.push(a.attributes ?? {});
          people.set(who, p);
        }
      }
      return { people, all: true };
    })());
    return this.read.get(id)!;
  }

  /** The identity attributes of everybody with an account on the source. */
  private attributes(id: string, name: string): Promise<Map<string, Map<string, string>>> {
    if (!this.about.has(id)) this.about.set(id, this.everybody(on(name)));
    return this.about.get(id)!;
  }

  /** Who a search finds, all of them. */
  async idsOf(query: string): Promise<Set<string>> {
    return new Set((await this.everybody(query)).keys());
  }

  private async everybody(query: string): Promise<Map<string, Map<string, string>>> {
    const out = new Map<string, Map<string, string>>(), api = this.client.api(SearchApi);
    for (let last = ''; ;) {
      const hits = ((await this.client.call('Read the people a search finds', () => api.searchPostV1({ search: { indices: ['identities'], query: { query }, sort: ['id'], ...(last ? { searchAfter: [last] } : {}) } as any, limit: PAGE } as any))) ?? []) as any[];
      for (const h of hits) out.set(String(h.id), new Map(Object.entries(h.attributes ?? {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '')])));
      if (hits.length < PAGE || String(hits[hits.length - 1].id) === last) return out;
      last = String(hits[hits.length - 1].id);
    }
  }

  /**
   * Who a role takes before and after. `sources`: the ones the rules name, as they are in the target. Null with a reason: can't be said.
   */
  async compare(before: any, after: any, sources: { id: string; name: string }[]): Promise<{ gained: Who; lost: Who } | { why: string }> {
    const holders = new Map<string, Person>();
    for (const src of sources) {
      const r = await this.of(src.id, src.name);
      if (!r.all) return { why: `${src.name} has more than ${this.most.toLocaleString('en-US')} accounts, too many to read in a plan` };
      for (const [id, x] of r.people) {
        const p: Person = holders.get(id) ?? { name: x.name, accounts: new Map() };
        p.accounts.set(plain(src.id), x.rows);
        holders.set(id, p);
      }
    }
    if ([before, after].some((c) => c && looksAtPeople(c))) for (const src of sources) for (const [id, attrs] of await this.attributes(src.id, src.name)) { const p = holders.get(id); if (p) p.attributes ??= attrs; }
    const out = { gained: { people: new Map<string, string>(), rest: '' }, lost: { people: new Map<string, string>(), rest: '' } };
    for (const [id, p] of holders) {
      // Somebody SailPoint made since the search was filled: the search doesn't know them yet.
      const was = before ? takes(before, p) : false, will = after ? takes(after, p) : false;
      if (was === null || will === null) { if (!p.attributes) continue; return { why: 'its rule compares in a way only SailPoint can work out' }; }
      if (was !== will) (will ? out.gained : out.lost).people.set(id, p.name);
    }
    const a = before ? withoutAccounts(before) : '', b = after ? withoutAccounts(after) : '';
    if (a === null || b === null) return { why: 'its rule also takes people without an account, in a way only SailPoint can work out' };
    const none = sources.map((x) => ` AND NOT ${on(x.name)}`).join('');
    if (a !== b) {
      if (b) out.gained.rest = `(${b}${a ? ` AND NOT ${a}` : ''}${none})`;
      if (a) out.lost.rest = `(${a}${b ? ` AND NOT ${b}` : ''}${none})`;
    }
    return out;
  }
}

/** People found by their accounts, and a search for the others. */
export interface Who { people: Map<string, string>; rest: string }
