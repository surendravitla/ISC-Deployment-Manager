/**
 * When the credentials of the SailPoint connections end (Settings, Connections). Only what SailPoint tells about a personal access
 * token or an API client is read and kept: its name, owner, end date and last use. Never a secret.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { IscClient } from './client';
import { IscError } from './client';
import { inWindow } from './governance';
import type { Policy } from './policy';
import { makeDir, writeAtomic } from './shared';
import { readText } from './text';

export interface Credential {
  /** ISC_SRC, ISC_DST or the prefix of a stage. */
  prefix: string;
  tenant: string;
  /** The client this was read for. A new one is looked up at once. */
  client: string;
  works: boolean;
  problem?: string;
  kind: 'token' | 'client' | 'unknown';
  name?: string;
  owner?: string;
  ownerId?: string;
  /** False when SailPoint says that the owner is no longer active. */
  ownerActive?: boolean;
  /** When it ends (ISO). Not there: `never`, or SailPoint didn't say. */
  expires?: string;
  never?: boolean;
  lastUsed?: string;
  timeZone?: string;
  checkedAt: string;
  /** Why its end date could not be read. */
  note?: string;
  /** Warnings already sent, by day limit. */
  told?: number[];
}

export const WARN_DAYS = [30, 14, 7, 1];
const DAY = 86_400_000;
export const daysLeft = (c: Credential, at = new Date()): number | null => (c.expires ? Math.floor((Date.parse(c.expires) - at.getTime()) / DAY) : null);
export const ended = (c: Credential, at = new Date()): boolean => !!c.expires && Date.parse(c.expires) <= at.getTime();

export const day = (iso: string, timeZone?: string): string => {
  const o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  try { return new Intl.DateTimeFormat('en-GB', { ...o, timeZone: timeZone || 'UTC' }).format(new Date(iso)); } catch { return new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' }).format(new Date(iso)); }
};

const HOW = 'Its owner can set a later date in SailPoint under Preferences, Personal Access Tokens, and a tenant admin under Admin, Global, Security Settings, Personal Access Tokens. That also works for up to 3 months after it ended.';

/** One line for people: what ends, when, whose it is and what to do. Null when there is nothing to warn about. */
export function warningOf(c: Credential, at = new Date()): string | null {
  const what = c.kind === 'client' ? 'API client' : c.kind === 'token' ? 'personal access token' : 'sign-in';
  const named = `the ${what}${c.name ? ` "${c.name}"` : ''} of the connection to ${c.tenant}${c.owner ? ` (owner ${c.owner})` : ''}`;
  const zone = c.timeZone && c.timeZone !== 'UTC' ? ` ${c.timeZone}` : ' UTC';
  if (ended(c, at)) return `T${named.slice(1)} ended on ${day(c.expires!, c.timeZone)}${zone}. ${HOW}`;
  if (!c.works) return `The connection to ${c.tenant} doesn't work: ${c.problem ?? 'SailPoint refused it.'}`;
  if (c.ownerActive === false) return `T${named.slice(1)} belongs to somebody who is no longer active. SailPoint may stop accepting it at any time. Use one of an active person or a service account.`;
  const left = daysLeft(c, at);
  if (left === null || left > WARN_DAYS[0]) return null;
  return `T${named.slice(1)} ends on ${day(c.expires!, c.timeZone)}${zone}, ${left < 1 ? 'in less than a day' : `in ${left} day${left === 1 ? '' : 's'}`}. ${HOW}`;
}

/** Why a deploy until `until` can't be done with this credential, or null. */
export function endsBefore(c: Credential | null | undefined, until: Date): string | null {
  if (!c?.expires || Date.parse(c.expires) > until.getTime()) return null;
  return ended(c)
    ? `The personal access token for ${c.tenant} has ended, on ${day(c.expires, c.timeZone)} ${c.timeZone || 'UTC'}.`
    : `The personal access token for ${c.tenant} ends on ${day(c.expires, c.timeZone)} ${c.timeZone || 'UTC'}, before the change window does.`;
}

/** When the change window ends that is open at `at` or opens next, within two weeks. Null without windows. */
export function windowEnds(policy: Policy, stage: string, at = new Date()): Date | null {
  const windows = (policy.change_windows ?? []).filter((w) => !w.stages?.length || w.stages.includes(stage));
  if (!windows.length) return null;
  const step = 15 * 60_000, first = Math.floor(at.getTime() / step) * step, last = first + 14 * DAY;
  let open = false;
  for (let t = first; t <= last; t += step) {
    const now = windows.some((w) => inWindow(w, new Date(t)));
    if (open && !now) return new Date(t);
    open = now;
  }
  return open ? new Date(last) : null;
}

/** What a plan says about the end of the token it will be deployed with. */
export function forPlan(c: Credential, policy: Policy, stage: string, at = new Date()): { blocker?: string; caution?: string } {
  const until = windowEnds(policy, stage, at) ?? at;
  const early = endsBefore(c, until);
  if (early) return { blocker: `${early} ${HOW}` };
  const left = daysLeft(c, at);
  if (left !== null && left < 7) return { caution: `${warningOf(c, at)} Deploy before that, or extend it first.` };
  return c.ownerActive === false ? { caution: warningOf(c, at)! } : {};
}

interface Pat { id: string; name?: string; owner?: { id?: string; name?: string }; expirationDate?: string | null; userAwareTokenNeverExpires?: boolean; lastUsed?: string | null }

/** Asks the tenant about the credential in use. Never throws: what can't be read is said in the result. */
export async function readCredential(client: IscClient, prefix: string, at = new Date()): Promise<Credential> {
  const id = client.tenant.clientId;
  const c: Credential = { prefix, tenant: client.tenantName, client: id, works: true, kind: 'unknown', checkedAt: at.toISOString() };
  const claims = await (async () => {
    try { await client.token(); } catch (e) { c.works = false; c.problem = (e as Error).message.slice(0, 400); return null; }
    return client.tokenClaims();
  })();
  if (!c.works) return c;
  const get = <T>(what: string, path: string, params?: Record<string, unknown>) => client.request<T>(what, 'GET', path, { params, retries: 1 }).then((r) => r.data);
  let refused = '';
  for (const params of [{ 'owner-id': 'me' }, undefined]) {
    try {
      const mine = ((await get<Pat[]>('Read the end date of the personal access token', '/personal-access-tokens/v1', params)) ?? []).find((p) => p.id === id);
      if (!mine) continue;
      Object.assign(c, { kind: 'token', name: mine.name, owner: mine.owner?.name, ownerId: mine.owner?.id, lastUsed: mine.lastUsed ?? undefined });
      if (mine.expirationDate) c.expires = new Date(mine.expirationDate).toISOString(); else c.never = true;
      break;
    } catch (e) { if ((e as IscError).status === 401) { c.works = false; c.problem = (e as Error).message.slice(0, 400); return c; } refused = (e as Error).message.slice(0, 160); }
  }
  if (c.kind === 'unknown') {
    try {
      const a = await get<{ name?: string; lastUsed?: string | null; enabled?: boolean }>('Read the API client', `/oauth-clients/v1/${encodeURIComponent(id)}`);
      if (a?.name !== undefined || a?.lastUsed) Object.assign(c, { kind: 'client', name: a.name, lastUsed: a.lastUsed ?? undefined });
      if (a?.enabled === false) { c.works = false; c.problem = 'The API client is switched off in SailPoint.'; }
    } catch (e) { refused ||= (e as Error).message.slice(0, 160); }
  }
  if (c.kind === 'unknown') c.note = `SailPoint doesn't let this connection read its own end date${/HTTP 403/.test(refused) ? ' (it lacks the right to read personal access tokens)' : ''}. Look it up in SailPoint.`;
  const owner = c.ownerId ?? (typeof claims?.identity_id === 'string' ? claims.identity_id : undefined);
  if (owner) {
    try {
      const p = await get<{ name?: string; identityStatus?: string; lifecycleState?: { stateName?: string } }>('Read the owner of the credential', `/identities/v1/${encodeURIComponent(owner)}`);
      c.owner ??= p?.name; c.ownerId ??= owner;
      if (p?.identityStatus) c.ownerActive = !/^(DISABLED|DEACTIVATED|TERMINATED)/i.test(p.identityStatus);
    } catch { /* not allowed to read people: nothing is said about the owner */ }
  }
  try { c.timeZone = (await get<{ timeZone?: string }>('Read the time zone of the tenant', '/org-config/v1'))?.timeZone; } catch { /* shown in UTC */ }
  return c;
}

const fileOf = (dataDir: string) => join(dataDir, 'cache', 'credentials.json');
export function knownCredentials(dataDir: string): Record<string, Credential> {
  try { return existsSync(fileOf(dataDir)) ? JSON.parse(readText(fileOf(dataDir))) : {}; } catch { return {}; }
}
/** The last answer for this connection, if it is about the client that is set now. */
export const knownFor = (dataDir: string, prefix: string, clientId?: string): Credential | null => {
  const c = knownCredentials(dataDir)[prefix];
  return c && (!clientId || c.client === clientId) ? c : null;
};

/** Looks a connection up again and keeps the answer. */
export async function lookAgain(dataDir: string, prefix: string, client: IscClient, at = new Date()): Promise<Credential> {
  const was = knownFor(dataDir, prefix, client.tenant.clientId);
  const c = await readCredential(client, prefix, at);
  // A connection that stopped working still says when its token ended.
  if (!c.works && was) for (const k of ['kind', 'name', 'owner', 'ownerId', 'ownerActive', 'expires', 'never', 'lastUsed', 'timeZone'] as const) if (was[k] !== undefined && (c[k] === undefined || c[k] === 'unknown')) (c as any)[k] = was[k];
  if (was?.expires === c.expires && was?.told) c.told = was.told;
  keep(dataDir, c);
  return c;
}
function keep(dataDir: string, c: Credential): void {
  makeDir(join(dataDir, 'cache'));
  writeAtomic(fileOf(dataDir), JSON.stringify({ ...knownCredentials(dataDir), [c.prefix]: c }, null, 1));
}

/** The warning to send now: once for each of 30, 14, 7 and 1 days, once when it ended, and once when it stops working. */
export function dueWarning(dataDir: string, c: Credential, at = new Date()): string | null {
  const left = daysLeft(c, at);
  const step = ended(c, at) ? 0 : !c.works ? -1 : c.ownerActive === false ? -2 : left !== null ? [...WARN_DAYS].reverse().find((n) => left < n || left === n) : undefined;
  if (step === undefined) {
    if (c.told?.length) keep(dataDir, { ...c, told: [] });
    return null;
  }
  if (c.told?.includes(step)) return null;
  keep(dataDir, { ...c, told: [...(c.told ?? []), step] });
  return warningOf(c, at);
}
