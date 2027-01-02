/**
 * Who approves decides what reaches Production. With strict rules, one admin alone can't loosen them: a change waits for a second admin.
 * Every change of these rules is named in the change reports that come after it.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ApprovalLevels } from './policy';
import type { Settings } from './settings';
import { writeAtomic } from './shared';

export type Rules = { people: Settings['people']; stages: Settings['stages'] };
export interface PendingRules { id: string; at: string; by: string; byId: string; base: string; rules: Rules; lines: [what: string, before: string, after: string][] }
export interface RulesChange { at: string; by: string; confirmedBy?: string; /** Asked for, and it didn't come to it. */ outcome?: 'refused' | 'taken back' | 'lapsed' | 'waiting'; refusedBy?: string; lines?: [string, string, string][] }

const file = (path: string): string => join(dirname(path), 'rules-pending.json');
const history = (path: string): string => join(dirname(path), 'rules-history.jsonl');
const plain = (r: Rules): Rules => ({ people: { ...r.people, lock_in_tenant: !!r.people.lock_in_tenant }, stages: r.stages });
const sorted = (x: unknown): unknown => (Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)])) : x);
export const rulesHash = (r: Rules): string => createHash('sha256').update(JSON.stringify(sorted(plain(r)))).digest('hex').slice(0, 16);

/** At least two levels that always apply in Production, a change ticket, and only this copy of the app deploys. */
export const isStrict = (p: { levels: Pick<ApprovalLevels, 'levels'>; require_ticket: boolean; lock_in_tenant?: boolean }): boolean => p.levels.levels.filter((x) => x.when !== 'risk').length >= 2 && p.require_ticket && !!p.lock_in_tenant;

const WHEN = { always: 'every change', production: 'every change for Production', risk: 'only the riskier changes' };
/** Who approves at a level and when, as a sentence. */
const approves = (x: ApprovalLevels['levels'][number]): string => {
  const people = [...x.users, ...x.groups.map((g) => `${x.count === 1 ? 'somebody in ' : ''}the group ${g}`)], or = people.length > 1 ? `${people.slice(0, -1).join(', ')} or ${people[people.length - 1]}` : people[0];
  const who = !people.length ? (x.count === 1 ? 'Anyone who can open the app approves' : `${x.count} people who can open the app approve`)
    : x.count > 1 ? `${x.count} people out of ${people.join(', ')} approve` : `${or.charAt(0) === 's' && !x.users.length ? 'S' + or.slice(1) : or} approves`;
  return `${who} ${WHEN[x.when]}.`;
};
const whoIs = (r: { groups: string[]; users: string[] }): string => [...r.groups.map((g) => `group ${g}`), ...r.users].join(', ') || 'anyone signed in';
const levels = (n: number): string => (!n ? 'No approval is needed' : n === 1 ? '1 level' : `${n} levels, one after the other`);
const flat = (r: Rules): Map<string, string> => {
  const p = r.people, out = new Map<string, string>(), on = (x: unknown) => (x ? 'On' : 'Off');
  const level = (where: string, l: ApprovalLevels['levels'] | null) => (l ?? []).forEach((x, i) => out.set(`${where}level ${i + 1}`, `${x.name}. ${approves(x)}`));
  out.set('Levels of approval', levels(p.levels.levels.length));
  level('Approval ', p.levels.levels);
  out.set('Other targets have their own levels', p.levels.other_levels ? `Yes: ${levels(p.levels.other_levels.length)}` : 'No');
  level('Other targets, ', p.levels.other_levels);
  out.set('The developer writes notes first', on(p.levels.check));
  for (const [k, n] of [['admins', 'Admins'], ['authors', 'Authors'], ['deployers', 'Deployers'], ['viewers', 'Who can view the Deployments page']] as const) out.set(n, k === 'admins' && !p[k].groups.length && !p[k].users.length ? 'SailPoint tenant admins' : whoIs(p[k]));
  out.set("Approvers can't deploy what they approved", on(p.forbid_approver_as_deployer));
  out.set('A change ticket is required', on(p.require_ticket));
  out.set('Only this copy of the app may deploy', on(p.lock_in_tenant));
  out.set('Tenant admins need to be listed too', on(p.open_listed_only));
  out.set('Identity profiles need more care', on(p.guard_identity_profiles));
  out.set('Remind after (hours)', String(p.reminder_hours));
  out.set('An approval for Production is valid for (days)', String(p.valid_days_production));
  out.set('An approval for other targets is valid for (days)', String(p.valid_days));
  out.set('Deployment path', r.stages.map((s) => `${s.name}${s.requires_previous ? ' (after the one before)' : ''}`).join(', ') || 'one target');
  return out;
};
/** What changes, in the words of the Settings page. */
export function rulesDiff(before: Rules, after: Rules): PendingRules['lines'] {
  const a = flat(before), b = flat(after), out = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).map((k): [string, string, string] => [k, a.get(k) ?? 'There is no such level', b.get(k) ?? 'This level is taken away']);
  return out.length || rulesHash(before) === rulesHash(after) ? out : [['Deployment path', 'as it was', 'other connections or settings of a target']];
}

export const pendingRules = (path: string | null | undefined): PendingRules | null => { try { return path && existsSync(file(path)) ? JSON.parse(readFileSync(file(path), 'utf8')) as PendingRules : null; } catch { return null; } };
export const keepPending = (path: string, p: PendingRules): void => writeAtomic(file(path), JSON.stringify(p, null, 2) + '\n');
export const dropPending = (path: string): void => rmSync(file(path), { force: true });

export const noteRules = (path: string, c: RulesChange): void => appendFileSync(history(path), JSON.stringify(c) + '\n');
/** One sentence for the change reports. */
export function rulesLine(c: RulesChange, who: (u: string) => string, when: (at: string) => string): string {
  if (!c.outcome) return `Approval rules changed by ${who(c.by)} on ${when(c.at)}${c.confirmedBy ? `, confirmed by ${who(c.confirmedBy)}` : ''}.`;
  return `${who(c.by)} asked on ${when(c.at)} to change the approval rules. ${{ refused: `Refused by ${who(c.refusedBy ?? '')}`, 'taken back': 'Taken back', lapsed: 'Nobody confirmed it in time', waiting: 'It waits for a second admin' }[c.outcome]}: the rules stayed as they were.`;
}
/** The changes after this moment, the newest last. */
export function rulesChangedSince(path: string | null | undefined, since: string): RulesChange[] {
  if (!path || !existsSync(history(path))) return [];
  return readFileSync(history(path), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as RulesChange]; } catch { return []; } }).filter((c) => c.at > since).slice(-20);
}
