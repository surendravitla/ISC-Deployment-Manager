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
export interface UnknownPerson { given: string; is: string | null; /** What was given: the display name or the email address, and not the uid. */ by?: 'display' | 'email'; /** Their full name. */ full?: string; /** Several people have it: their user names, to pick one. */ choose?: string[] }

/**
 * Who is meant by what somebody typed: a user name, an email address, a display name or a uid. An app gets only the user name when
 * somebody signs in, so the others are turned into it. Comes back for each that is no user name. A search that fails says nothing.
 */
export async function nobodyHas(client: IscClient | null, users: string[]): Promise<UnknownPerson[]> {
  const all = [...new Set(users.filter((u) => u && u.length <= 200))].slice(0, 200), low = (x: unknown) => String(x ?? '').toLowerCase();
  if (!client || !all.length) return [];
  const quote = (u: string) => `"${u.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const look = async (list: string[], ask: (u: string) => string, each = 40): Promise<any[]> => {
    const out: any[] = [];
    for (let i = 0; i < list.length; i += each) {
      const r = await client.request<any[]>('Look up the people named in Settings', 'POST', '/search/v1', { params: { limit: 250 }, data: { indices: ['identities'], query: { query: list.slice(i, i + each).map(ask).join(' OR ') }, queryResultFilter: { includes: ['name', 'email', 'attributes.email', 'attributes.uid', 'displayName'] } } });
      out.push(...(Array.isArray(r.data) ? r.data : []));
    }
    return out;
  };
  try {
    const found = new Set((await look(all, (u) => `name:${quote(u)}`)).map((h) => low(h?.name))), none = all.filter((u) => !found.has(low(u)));
    if (!none.length) return [];
    const hits = await look(none, (u) => (u.includes('@') ? `email:${quote(u)} OR attributes.email:${quote(u)}` : `attributes.uid:${quote(u)} OR displayName:${quote(u)}`), 10);
    return none.map((given): UnknownPerson => {
      const who = (of: (h: any) => unknown[]) => [...new Map(hits.filter((h) => h?.name && of(h).some((x) => low(x) === low(given))).map((h) => [String(h.name), String(h.displayName ?? '')])).entries()];
      for (const [by, l] of [['email', given.includes('@') ? who((h) => [h.email, h.attributes?.email]) : []], ['uid', who((h) => [h.attributes?.uid])], ['display', who((h) => [h.displayName])]] as const) {
        const what = by === 'uid' ? {} : { by };
        if (l.length === 1) return { given, is: l[0][0], ...what, ...(l[0][1] ? { full: l[0][1] } : {}) };
        if (l.length) return { given, is: null, ...what, choose: l.slice(0, 10).map(([x]) => x).sort() };
      }
      return { given, is: null };
    });
  } catch { return []; }
}
