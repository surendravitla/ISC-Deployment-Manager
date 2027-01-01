/**
 * Owners chosen in the target. When the sandbox owner of an object isn't in the target, the author picks a
 * person who is (or the admin the app signs in as, as a stand-in). Admins can remember a choice for a tenant,
 * so later deployments use it too. Choices are applied when planning, so the approval covers them.
 */
import { makeDir } from './shared';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { IscClient } from './client';
import { AppliedSubstitution } from './governance';
import { ExportDoc, SpItem, keyOf } from './spconfig';

/** People that these objects name by one of these names, each as the tenant calls them now. */
export async function peopleBehind(client: IscClient, objects: SpItem[], names: Set<string>): Promise<SpItem[]> {
  const ids = new Set<string>();
  const walk = (v: any): void => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (v.type === 'IDENTITY' && v.id && typeof v.name === 'string' && names.has(v.name.toLowerCase())) ids.add(String(v.id)); Object.values(v).forEach(walk); } };
  for (const x of objects) walk(x.object);
  const out: SpItem[] = [];
  for (const id of [...ids].slice(0, 50)) {
    const [p] = (await client.request<any[]>('Look up what a person is called now', 'POST', '/search/v1', { params: { limit: 1 }, data: { indices: ['identities'], query: { query: `id:"${id.replace(/["\\]/g, '')}"` }, includeNested: false } })).data ?? [];
    // By any of the names a person has: which one an object shows is for SailPoint to choose.
    for (const name of new Set([p?.displayName, p?.name].filter((n): n is string => !!n))) out.push({ version: 1, self: { type: 'IDENTITY', id, name }, object: {} } as unknown as SpItem);
  }
  return out;
}

export interface OwnerChoice {
  /** The owner's name in the sandbox. */
  from: string;
  /** The person in the target. */
  to: string;
  /** Their identity id in the target. */
  id: string;
  /** A temporary owner, to be changed after the deploy. */
  standIn?: boolean;
}

export interface Person { id: string; name: string; displayName: string; email: string; state: string }

const FILE = 'owner-choices.json';
const MAX = 200;

export function cleanOwnerChoices(x: unknown): OwnerChoice[] {
  if (!Array.isArray(x)) return [];
  const out: OwnerChoice[] = [];
  for (const c of x.slice(0, MAX)) {
    const from = String(c?.from ?? '').trim();
    const to = String(c?.to ?? '').trim();
    const id = String(c?.id ?? '').trim();
    if (!from || !to || !/^[A-Za-z0-9-]{8,64}$/.test(id)) continue;
    out.push({ from, to, id, ...(c?.standIn === true ? { standIn: true } : {}) });
  }
  return out;
}

/** Remembered choices, by target tenant. */
export function readRemembered(dataDir: string): Record<string, OwnerChoice[]> {
  const f = join(dataDir, FILE);
  if (!existsSync(f)) return {};
  try {
    const raw = JSON.parse(readFileSync(f, 'utf8'));
    return Object.fromEntries(Object.entries(raw ?? {}).map(([t, v]) => [t, cleanOwnerChoices(v)]));
  } catch {
    return {};
  }
}

export function writeRemembered(dataDir: string, all: Record<string, OwnerChoice[]>): void {
  const f = join(dataDir, FILE);
  makeDir(dirname(f));
  writeFileSync(f, JSON.stringify(all, null, 2));
}

/** Adds or replaces remembered choices for one tenant. */
export function remember(dataDir: string, tenant: string, choices: OwnerChoice[]): OwnerChoice[] {
  const all = readRemembered(dataDir);
  const list = (all[tenant] ?? []).filter((c) => !choices.some((n) => n.from === c.from));
  all[tenant] = [...list, ...choices].slice(-MAX);
  writeRemembered(dataDir, all);
  return all[tenant];
}

export function forget(dataDir: string, tenant: string, from: string): OwnerChoice[] {
  const all = readRemembered(dataDir);
  all[tenant] = (all[tenant] ?? []).filter((c) => c.from !== from);
  if (!all[tenant].length) delete all[tenant];
  writeRemembered(dataDir, all);
  return all[tenant] ?? [];
}

/** This deployment's choices win over remembered ones for the same sandbox owner. */
export function mergeChoices(remembered: OwnerChoice[], given: OwnerChoice[]): OwnerChoice[] {
  return [...remembered.filter((r) => !given.some((g) => g.from === r.from)), ...given];
}

/** Where an object names an owner: its own, its additional ones, and those of a separation of duties policy. */
export function ownersIn(object: any): { path: string; name: string; id?: string }[] {
  const one = (path: string, n: any) => (n?.type === 'IDENTITY' && n.name ? [{ path, name: String(n.name), ...(n.id ? { id: String(n.id) } : {}) }] : []);
  return [...one('owner', object?.owner), ...one('ownerRef', object?.ownerRef), ...one('violationOwnerAssignmentConfig.ownerRef', object?.violationOwnerAssignmentConfig?.ownerRef),
    ...(Array.isArray(object?.additionalOwners) ? object.additionalOwners.flatMap((n: any, i: number) => one(`additionalOwners[${i}]`, n)) : [])];
}
/** The path of an owner, as ownersIn gives it. */
export const OWNER_PATH = /(^|\.)(owner|ownerRef|additionalOwners(\[\d+\]|\.\d+)?)$/i;

/** Puts the chosen owners into the objects. Nobody is an additional owner twice, or beside being the owner. */
export function applyOwners(bundle: ExportDoc, choices: OwnerChoice[]): { bundle: ExportDoc; applied: (AppliedSubstitution & { standIn?: boolean })[]; used: OwnerChoice[] } {
  if (!choices.length) return { bundle, applied: [], used: [] };
  const applied: (AppliedSubstitution & { standIn?: boolean })[] = [];
  const used = new Set<OwnerChoice>();
  const objects = bundle.objects.map((it: SpItem) => {
    const spots = ownersIn(it.object).flatMap((s) => { const c = choices.find((x) => x.from === s.name); return c && c.to !== s.name ? [{ ...s, c }] : []; });
    if (!spots.length) return it;
    const object: any = { ...it.object };
    for (const { path, name, c } of spots) {
      used.add(c);
      applied.push({ key: keyOf(it), path, from: name, to: c.to, value: c.standIn ? 'Stand-in owner' : 'Owner chosen', ...(c.standIn ? { standIn: true } : {}) });
      const person = { type: 'IDENTITY', id: c.id, name: c.to }, at = /^additionalOwners\[(\d+)\]$/.exec(path);
      if (at) object.additionalOwners = object.additionalOwners.map((n: any, i: number) => (i === Number(at[1]) ? person : n));
      else if (path.startsWith('violation')) object.violationOwnerAssignmentConfig = { ...object.violationOwnerAssignmentConfig, ownerRef: person };
      else object[path] = person;
    }
    if (Array.isArray(object.additionalOwners)) {
      const seen = new Set([String(object.owner?.name ?? '').toLowerCase()]);
      object.additionalOwners = object.additionalOwners.filter((n: any) => { const who = String(n?.name ?? '').toLowerCase(); if (n?.type !== 'IDENTITY' || !who) return true; if (seen.has(who)) return false; seen.add(who); return true; });
    }
    return { ...it, object } as SpItem;
  });
  return { bundle: { ...bundle, objects }, applied, used: [...used] };
}

/** Escapes the search syntax's reserved characters so a typed name is matched as text. */
const escape = (s: string) => s.replace(/[+\-=&|><!(){}\[\]^"~*?:\\/]/g, (c) => `\\${c}`);

const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function person(h: any): Person {
  return {
    id: String(h?.id ?? ''), name: String(h?.name ?? ''), displayName: String(h?.displayName ?? h?.name ?? ''),
    email: String(h?.email ?? ''), state: String(h?.attributes?.cloudLifecycleState ?? (h?.inactive ? 'inactive' : '')),
  };
}

/** People in the target whose name, display name, user name or email starts with the text. Reads only. */
export async function searchPeople(target: IscClient, text: string, limit = 15): Promise<Person[]> {
  const t = text.trim().replace(/[*?]/g, '');
  if (t.length < 2) return [];
  const words = t.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
  // SailPoint keeps "Smith-Jones" as two words, and a word with the hyphen in it finds neither: each part is asked for by itself.
  const parts = (w: string) => w.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const holds = (field: string, w: string) => parts(w).map((x) => `${field}:${x}*`).join(' AND ');
  // "email" is kept with its capitals: jane.doe@ doesn't find Jane.Doe@. Its words, before and after the @, are kept in small letters.
  const mail = (w: string) => w.split('@').filter((x) => /[\p{L}\p{N}]/u.test(x)).map((x) => `attributes.email:${escape(x)}*`).join(' AND ');
  const one = (w: string) => `(${['name', 'displayName', 'attributes.uid'].filter(() => parts(w).length).map((f) => `(${holds(f, w)}) OR `).join('')}${mail(w) ? `(${mail(w)}) OR ` : ''}email:${escape(w)}*)`;
  const r = await target.request<any[]>('Find people', 'POST', '/search/v1', {
    params: { limit },
    data: { indices: ['identities'], query: { query: words.map(one).join(' AND ') }, sort: ['displayName'] },
  });
  return (r.data ?? []).map(person).filter((p) => p.id);
}

/** Everyone in the target with exactly this user name. */
export async function peopleNamed(target: IscClient, name: string): Promise<Person[]> {
  // Exactly this name, and otherwise the same name with other capitals: a plain search also finds every longer name that holds it.
  for (const field of ['name.exact', 'name']) {
    const r = await target.request<any[]>('Find a person by name', 'POST', '/search/v1', {
      params: { limit: 250 }, data: { indices: ['identities'], query: { query: `${field}:${quote(name)}` } },
    });
    const hits = (r.data ?? []).map(person).filter((p) => p.id && p.name.toLowerCase() === name.toLowerCase());
    if (hits.length) return hits;
  }
  return [];
}

/** The person the app signs in to the target as, when the sign-in belongs to one. */
export async function signedInPerson(target: IscClient): Promise<Person | null> {
  const claims = await target.tokenClaims();
  const id = String(claims?.identity_id ?? '');
  if (!id) return null;
  const r = await target.request<any[]>('Find the sign-in person', 'POST', '/search/v1', {
    params: { limit: 1 }, data: { indices: ['identities'], query: { query: `id:${quote(id)}` } },
  });
  const h = (r.data ?? [])[0];
  return h ? person(h) : null;
}

/** Which of these email addresses somebody in the tenant has, in small letters. SailPoint keeps capitals in one field and not in the other: both are asked. */
export async function mailsThere(target: IscClient, mails: (string | undefined)[]): Promise<Set<string>> {
  const all = [...new Set(mails.filter((m): m is string => !!m))], known = new Set<string>();
  for (let i = 0; i < all.length; i += 25) {
    const r = await target.request<any[]>('Look up people by their email address', 'POST', '/search/v1', { params: { limit: 250 }, data: { indices: ['identities'], query: { query: all.slice(i, i + 25).map((m) => `email:${quote(m)} OR attributes.email:${quote(m)}`).join(' OR ') } } });
    for (const h of r.data ?? []) for (const m of [h?.email, h?.attributes?.email]) if (m) known.add(String(m).toLowerCase());
  }
  return known;
}
