/**
 * The full name of a person beside the user name they sign in with: pages and messages say "Jordan Lee", the details "jordan.lee".
 * Asked of SailPoint once and remembered, also over a restart. Somebody it doesn't know keeps the user name.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IscClient } from './client';
import { sharedDir } from './ratelimit';
import { writeAtomic } from './shared';

const FILE = 'people-names.json';
const DAY = 86_400_000, MOST = 5000;
interface Known { name: string | null; at: number }
let known: Map<string, Known> | null = null, of = '';

function all(): Map<string, Known> {
  const dir = sharedDir() ?? '';
  if (known && of === dir) return known;
  of = dir; known = new Map();
  try { if (dir && existsSync(join(dir, FILE))) known = new Map(Object.entries(JSON.parse(readFileSync(join(dir, FILE), 'utf8')) as Record<string, Known>)); } catch { /* asked again */ }
  return known;
}
export const forgetNames = (): void => { known = null; };

/** What is remembered: by user name in small letters. */
export function namesKnown(users: (string | null | undefined)[]): Record<string, string> {
  const m = all(), out: Record<string, string> = {};
  for (const u of users) { const k = u?.toLowerCase(), n = k ? m.get(k)?.name : null; if (k && n && n.toLowerCase() !== k) out[k] = n; }
  return out;
}

/** The same, after asking SailPoint for those it hasn't said yet. Never longer than a few seconds, and never an error. */
export async function fullNames(client: IscClient | null, users: (string | null | undefined)[], waitMs = 5000): Promise<Record<string, string>> {
  const m = all(), now = Date.now();
  const ask = [...new Set(users.filter((u): u is string => !!u && u.length <= 200 && !u.includes('@') && !/[\u0000-\u001f]/.test(u)))].filter((u) => { const k = m.get(u.toLowerCase()); return !k || now - k.at > (k.name ? 7 * DAY : DAY / 4); }).slice(0, 60);
  if (client && ask.length) {
    const read = (async () => {
      const q = ask.map((u) => `name.exact:"${u.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' OR ');
      const r = await client.request<any[]>('Read the full names of people', 'POST', '/search/v1', { params: { limit: 250 }, data: { indices: ['identities'], query: { query: q } } });
      const hits = Array.isArray(r.data) ? r.data : [];
      for (const u of ask) {
        const mine = hits.filter((h) => String(h?.name ?? '').toLowerCase() === u.toLowerCase());
        m.set(u.toLowerCase(), { name: mine.length === 1 ? String(mine[0].displayName ?? '').trim().slice(0, 200) || null : null, at: now });
      }
      if (of && m.size <= MOST) writeAtomic(join(of, FILE), JSON.stringify(Object.fromEntries(m)));
    })().catch(() => undefined);
    let t: NodeJS.Timeout | undefined;
    await Promise.race([read, new Promise<void>((done) => { t = setTimeout(done, waitMs); t.unref?.(); })]);
    clearTimeout(t);
  }
  return namesKnown(users);
}

/** One of them, or the user name itself. */
export const called = (names: Record<string, string>, user: string): string => names[String(user ?? '').toLowerCase()] ?? user;

/** A name in Settings that is no user name in the tenant, with the user name of the one person who has it as uid. */
export interface UnknownPerson { given: string; is: string | null }

/**
 * Those of these user names and addresses that nobody in the tenant has: a level with such a name waits for good. SailPoint lets people
 * sign in with their uid and gives an app the user name only, so a uid is looked up too. A search that fails says nothing.
 */
export async function nobodyHas(client: IscClient | null, users: string[]): Promise<UnknownPerson[]> {
  const all = [...new Set(users.filter((u) => u && u.length <= 200))].slice(0, 200), low = (x: unknown) => String(x ?? '').toLowerCase();
  if (!client || !all.length) return [];
  const quote = (u: string) => `"${u.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const look = async (list: string[], ask: (u: string) => string): Promise<any[]> => {
    const out: any[] = [];
    for (let i = 0; i < list.length; i += 40) {
      const r = await client.request<any[]>('Look up the people named in Settings', 'POST', '/search/v1', { params: { limit: 250 }, data: { indices: ['identities'], query: { query: list.slice(i, i + 40).map(ask).join(' OR ') }, queryResultFilter: { includes: ['name', 'email', 'attributes.email', 'attributes.uid'] } } });
      out.push(...(Array.isArray(r.data) ? r.data : []));
    }
    return out;
  };
  try {
    const found = new Set((await look(all, (u) => (u.includes('@') ? `email:${quote(u)} OR attributes.email:${quote(u)} OR name:${quote(u)}` : `name:${quote(u)}`))).flatMap((h) => [h?.name, h?.email, h?.attributes?.email]).map(low));
    const none = all.filter((u) => !found.has(low(u)));
    if (!none.length) return [];
    const by = await look(none, (u) => `attributes.uid:${quote(u)}`);
    return none.map((given) => { const is = [...new Set(by.filter((h) => h?.name && low(h.attributes?.uid) === low(given)).map((h) => String(h.name)))]; return { given, is: is.length === 1 ? is[0] : null }; });
  } catch { return []; }
}
