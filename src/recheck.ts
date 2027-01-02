/**
 * Days can pass between the plan and the deployment. Right before anything is written the same checks run once more against the tenant as
 * it is then: what was solved or changed is said and kept, and something new stops the deployment and sends the plan back.
 */
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cameLater } from './analysis';
import type { IscClient } from './client';
import type { ExportDoc } from './spconfig';
import type { Plan, PlanOptions } from './pipeline';
import { dataDirOfRun, plan } from './pipeline';
import { PEOPLE_FILE, PeopleGroup } from './named';
import { Policy } from './policy';
import { Point, points, said } from './priority';
import { checkedLine } from './proof';
import { Run } from './run';
import { plainKeys } from './words';

export const RECHECK_FILE = 'recheck.json', OPTIONS_FILE = 'plan-options.json';
export interface Recheck {
  at: string; planned: string; bundleHash: string;
  solved: { ref: string; text: string }[];
  changed: { ref: string; before: string; now: string; checked: string }[];
  /** Worse than in the plan that was approved: it stopped the deployment, like something new. */
  worse: { before: string; now: string; checked: string; /** Why, as far as the tenant tells. */ why?: string }[];
  /** New since the plan was approved: it stopped the deployment. */
  added: { text: string; checked: string }[];
}
/** What the plan was made with, kept so that the same checks can run again. No connection and nothing typed for one deployment. */
export function optionsKept(o: PlanOptions): object {
  const { source, progress, policy, credential, notes, needNotes, developerChecks, previous, keepOptions, ...rest } = o;
  void [progress, policy, credential, notes, needNotes, developerChecks, previous, keepOptions];
  // A rename and an object from Git are planned without the sandbox: looked at again with it, they would find something new that is none.
  return { ...rest, withSource: !!source };
}

const TIME = /\b\d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2}(?: [AP]M)?(?: [A-Z]{2,5})?/g, same = (t: string): string => t.replace(TIME, '');
/** How the difference starts for whoever approves it again: what was approved, what it is now, and why, a line each. */
export const WAS = 'Approved before: ';
const AGAIN_MS = 10 * 60_000;
/** It stopped the deployment: what was approved is not how it is any more. */
export const stopsIt = (r: Recheck): boolean => r.added.length + (r.worse?.length ?? 0) > 0;

/** A few people more in a big company are no other change: more than a tenth is. */
const more = (before: number, now: number): boolean => now > before * 1.1;
const numbers = (t: string): number[] => (same(t).match(/\d[\d,]*/g) ?? []).map((x) => Number(x.replace(/,/g, '')));

/** Members never come along with a group, so who is in it, here or in the sandbox, changes nothing about what is written: said, never a stop. */
const isMembers = (x: { id?: string }): boolean => !!x.id?.startsWith('members:');

/** Whether a point that was approved says something worse now. Where that can't be told from numbers or names, it counts as worse. */
export function isWorse(old: Point, now: Point): boolean {
  if (isMembers(now)) return false;
  const a = said(old), b = said(now), between = (t: string) => /between ([\d,]+) and ([\d,]+)/.exec(t)?.slice(1).map((x) => Number(x.replace(/,/g, '')));
  // Worked out from people picked at random: another pick gives another number.
  const ra = between(a), rb = between(b);
  if (ra && rb) return rb[0] > ra[1];
  if (same(a).replace(/\d[\d,]*/g, '#') !== same(b).replace(/\d[\d,]*/g, '#')) return true;
  const na = numbers(a), nb = numbers(b);
  return nb.some((x, i) => more(na[i] ?? 0, x));
}

/** People who get or lose access, compared with what was approved. */
function moreAccess(p: Plan, now: Plan): (Recheck['worse'][number] & { key: string; kind: 'gained' | 'lost'; more: number; rule: string })[] {
  const rows = (x: Plan) => new Map((Array.isArray(x.analysis?.access) ? x.analysis!.access : []).map((r) => [r.key, r])), was = rows(p);
  return [...rows(now)].flatMap(([key, r]) => (['gained', 'lost'] as const).flatMap((k) => {
    const a = was.get(key)?.[k], b = r[k];
    if (b === undefined || (a === undefined && was.get(key)?.predictable === false) || !more(a ?? 0, b)) return [];
    return [{ before: accessWords(key, k, a ?? 0), now: accessWords(key, k, b), checked: now.counted?.checked ?? '', key, kind: k, more: b - (a ?? 0), rule: r.rules?.after ?? '' }];
  }));
}
/**
 * Of what stopped it, what the new plan still says, with its numbers: whoever approves it again never reads something that is solved or
 * counted otherwise by now.
 */
export function stillSo(p: Plan, lines: string[]): string[] {
  const now = new Set([...points(p, []).flatMap((x) => [plainKeys(said(x)), ...(x.id?.startsWith('nearly-there:') ? [onlyWhat(cameLater(x.key!, x.text, p.target) ?? '')] : [])]), ...(p.blockers ?? []).map(plainKeys)].map(same));
  const count = (t: string) => { const m = /^([\d,]+) (?:person|people) (get|lose)s? (.+)\.$/.exec(t); return m ? { n: Number(m[1].replace(/,/g, '')), what: `${m[2]} ${m[3]}`.replace(/^loses /, 'lose ') } : null; };
  const today = new Map(peopleRows(p).map((t) => [count(t)?.what, t]));
  return lines.flatMap((l) => {
    if (!l.startsWith(WAS)) return now.has(same(l)) ? [l] : [];
    const [was, is, ...why] = l.split('\n'), before = count(was.slice(WAS.length)), then = is.replace(/^Now: /, '');
    if (!before) return now.has(same(then)) || then.startsWith(`The risk is ${p.risk?.level}:`) ? [l] : [];
    const t = today.get(before.what), n = t ? count(t)!.n : 0;
    return !t || !more(before.n, n) ? [] : [t === then ? l : [was, `Now: ${t}`].join('\n')];
  });
}
/** What happened, without what its developer does about it: that is done once it is planned again. */
export const onlyWhat = (t: string): string => t.replace(/ If it is the same one, [\s\S]*$/, '');
/** "12 people get the role A", for everything whose people were counted. */
const accessWords = (key: string, k: 'gained' | 'lost', n: number): string => `${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'} ${k === 'gained' ? (n === 1 ? 'gets' : 'get') : n === 1 ? 'loses' : 'lose'} the ${key.startsWith('ROLE::') ? 'role' : 'access profile'} ${key.split('::').slice(1).join('::')}.`;
/** A point that only says how many people get or lose access: the numbers and the reason are said once, with the role. */
const isAccess = (x: Point): boolean => (x.from === 'fact' && / a role or access profile\.$/.test(x.text)) || /(?:get|gets|lose|loses) this (?:role|access profile)\.$/.test(x.text);
const peopleRows = (p: Plan): string[] => (Array.isArray(p.analysis?.access) ? p.analysis!.access : []).flatMap((r) => (['gained', 'lost'] as const).flatMap((k) => (r[k] === undefined ? [] : [accessWords(r.key, k, r[k]!)])));
/** Other deployments of this app that went to the tenant since the plan was made: often the reason itself. */
function inBetween(run: Run, planned: string): string {
  const since = Date.parse(planned), home = dirname(run.dir), mine = run.load<Plan>('plan.json'), out: string[] = [];
  for (const id of readdirSync(home)) try {
    const at = join(home, id, 'deploy.json');
    if (join(home, id) === run.dir || statSync(at).mtimeMs < since) continue;
    const p = JSON.parse(readFileSync(join(home, id, 'plan.json'), 'utf8')) as Plan;
    if (p.target === mine.target && Date.parse(JSON.parse(readFileSync(at, 'utf8')).at) > since) out.push(p.title && p.title !== p.ticket ? `${p.ticket || id} (${p.title})` : p.ticket || id);
  } catch { /* no deployment of this kind */ }
  return out.length ? ` Between the plan and now, this app also deployed to ${mine.target}: ${out.slice(0, 3).join(', ')}${out.length > 3 ? ` and ${out.length - 3} more` : ''}.` : '';
}
/** What was approved didn't change, so the people did: who of them is new in the tenant since the plan, and what that means for the rest. */
async function whyMore(x: { key: string; kind: 'gained' | 'lost'; more: number; rule: string }, groups: PeopleGroup[], planned: string, target: IscClient): Promise<string> {
  const n = (v: number, one: string, many: string) => `${v.toLocaleString('en-US')} ${v === 1 ? one : many}`, t = target.tenantName, role = x.key.startsWith('ROLE::') ? 'role' : 'access profile';
  if (x.kind === 'lost') return `This deployment didn't change. Since the plan was made, ${n(x.more, 'more person in ' + t + ' has', 'more people in ' + t + ' have')} this ${role} and would lose it.`;
  const start = `This deployment didn't change${x.rule && !/^rules on accounts/.test(x.rule) ? `, and the rule of the ${role} is the same: ${plainKeys(x.rule)}` : ''}. ${n(x.more, 'more person', 'more people')} in ${t} ${x.more === 1 ? 'fits' : 'fit'} it now.`;
  const query = groups.find((g) => g.key === x.key && g.what === 'Get it')?.query;
  try {
    if (!query) throw new Error('no search');
    const since = `(${query}) AND created:[${new Date(planned).toISOString()} TO now]`;
    const made = Math.min(x.more, Number((await target.request('Count people added since the plan', 'POST', '/search/v1/count', { data: { indices: ['identities'], query: { query: since } } })).headers['x-total-count']));
    if (!Number.isFinite(made)) throw new Error('no count');
    const few = made ? ((await target.request<any[]>('Names of people added since the plan', 'POST', '/search/v1', { params: { limit: 3 }, data: { indices: ['identities'], query: { query: since }, sort: ['id'], queryResultFilter: { includes: ['id', 'name', 'displayName'] } } })).data ?? []).map((h) => String(h.displayName ?? h.name ?? '')).filter(Boolean) : [];
    const rest = x.more - made, named = !few.length ? '' : few.length < made ? `, for example ${few.join(', ')}` : `: ${few.join(', ')}`;
    return [start, made ? `${rest ? `${made.toLocaleString('en-US')} of them` : made === 1 ? 'This person' : 'All of them'} ${made === 1 ? 'was' : 'were'} added to ${t} after the plan was made${named}.` : '',
      rest ? `${made ? `The other ${rest.toLocaleString('en-US')}` : rest === 1 ? 'This person' : 'They'} ${rest === 1 ? 'was' : 'were'} already there, and their details changed since then.` : ''].filter(Boolean).join(' ');
  } catch { return `${start} The app could not find out who was added and whose details changed.`; }
}
const LEVEL = ['low', 'medium', 'high'];
const moreRisk = (p: Plan, now: Plan): Recheck['worse'] => (LEVEL.indexOf(now.risk?.level ?? 'low') > LEVEL.indexOf(p.risk?.level ?? 'low') ? [{ before: `The risk was ${p.risk?.level ?? 'low'}.`, now: `The risk is ${now.risk!.level}: ${now.risk!.reasons.join('; ')}.`, checked: '' }] : []);

/** The same checks as in the plan, now. */
export async function checkAgain(run: Run, target: IscClient, policy: Policy, source: IscClient | null, say: (s: string) => void): Promise<Recheck | null> {
  const p = run.load<Plan>('plan.json');
  if (!run.has(OPTIONS_FILE) || !run.has('bundle-source.json')) return null;
  const had = run.load<Recheck | null>(RECHECK_FILE, null);
  // It waited for SailPoint a moment ago and goes on: not everything is read a second time.
  if (had && had.bundleHash === p.bundleHash && !stopsIt(had) && Date.now() - Date.parse(had.at) < AGAIN_MS) return had;
  say(`Checking again in ${target.tenantName} before anything is written`);
  const dataDir = dataDirOfRun(run), scratch = new Run(join(dataDir, 'recheck', run.id));
  try {
    const { withSource, ...o } = run.load<PlanOptions & { withSource?: boolean }>(OPTIONS_FILE), now = await plan(scratch, run.load<ExportDoc>('bundle-source.json'), target, { ...o, dataDir: o.dataDir ?? dataDir, policy, source: withSource === false ? null : source });
    const open = (x: Plan) => new Map(points(x, []).filter((y) => y.weight === 'break' && y.proof?.kind !== 'cant' && y.id !== 'credential').map((y) => [y.ref!, y]));
    const before = open(p), after = open(now), words = (x: Parameters<typeof said>[0]) => plainKeys(said(x));
    const between = inBetween(run, p.created);
    const access = await Promise.all(moreAccess(p, now).map(async ({ key, kind, more: many, rule, ...x }) => ({ ...x, why: await whyMore({ key, kind, more: many, rule }, scratch.load<PeopleGroup[]>(PEOPLE_FILE, []), p.created, target) + between })));
    const any = new Set(points(p, []).map((y) => y.ref)), stops = (p.blockers ?? []).map((b) => b.replace(/\d+/g, '#'));
    const both = [...after].filter(([r, x]) => before.has(r) && same(words(before.get(r)!)) !== same(words(x))).map(([ref, x]) => ({ ref, old: before.get(ref)!, x })).filter((y) => !access.length || !isAccess(y.x));
    const out: Recheck = {
      at: new Date().toISOString(), planned: p.created, bundleHash: p.bundleHash,
      solved: [...before].filter(([r]) => !after.has(r)).map(([ref, x]) => ({ ref, text: words(x) })),
      changed: both.filter((y) => !isWorse(y.old, y.x)).map(({ ref, old, x }) => ({ ref, before: words(old), now: words(x), checked: checkedLine(x.proof) })),
      worse: [...both.filter((y) => isWorse(y.old, y.x)).map(({ old, x }) => ({ before: words(old), now: words(x), checked: checkedLine(x.proof) })), ...access, ...(access.length ? [] : moreRisk(p, now))],
      added: [...[...after].filter(([r, x]) => !before.has(r) && !any.has(r) && !isMembers(x) && (!access.length || !isAccess(x))).map(([, x]) => ({ text: (x.id?.startsWith('nearly-there:') && cameLater(x.key!, x.text, target.tenantName)) || words(x), checked: checkedLine(x.proof) })),
        // Something that somebody else just made and that the export doesn't have yet says nothing about what was approved.
        ...(now.blockers ?? []).filter((b) => !b.startsWith('Visibility: ') && !stops.includes(b.replace(/\d+/g, '#'))).map((b) => ({ text: plainKeys(b), checked: '' }))],
    };
    run.save(RECHECK_FILE, out);
    return out;
  } finally { rmSync(scratch.dir, { recursive: true, force: true }); }
}

/** One sentence for the page, the log and the report. */
export function recheckLine(r: Recheck): string {
  const n = (x: number, one: string, many: string) => (x ? [`${x} ${x === 1 ? one : many}`] : []);
  const parts = [...n(r.added.length, 'new point', 'new points'), ...n(r.worse?.length ?? 0, 'point is worse than in the plan', 'points are worse than in the plan'), ...n(r.solved.length, 'point is solved', 'points are solved'), ...n(r.changed.length, 'point changed', 'points changed')];
  return parts.length ? `${parts.join(', ')}.` : 'Nothing changed since the plan.';
}
