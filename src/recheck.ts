/**
 * Days can pass between the plan and the deployment. Right before anything is written the same checks run once more against the tenant as
 * it is then: what was solved or changed is said and kept, and something new stops the deployment and sends the plan back.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { IscClient } from './client';
import type { ExportDoc } from './spconfig';
import type { Plan, PlanOptions } from './pipeline';
import { dataDirOfRun, plan } from './pipeline';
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
  worse: { before: string; now: string; checked: string }[];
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
function moreAccess(p: Plan, now: Plan): Recheck['worse'] {
  const rows = (x: Plan) => new Map((Array.isArray(x.analysis?.access) ? x.analysis!.access : []).map((r) => [r.key, r])), was = rows(p);
  return [...rows(now)].flatMap(([key, r]) => (['gained', 'lost'] as const).flatMap((k) => {
    const a = was.get(key)?.[k], b = r[k];
    if (b === undefined || (a === undefined && was.get(key)?.predictable === false) || !more(a ?? 0, b)) return [];
    const word = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'} ${k === 'gained' ? (n === 1 ? 'gets' : 'get') : n === 1 ? 'loses' : 'lose'} ${plainKeys(key)}`;
    return [{ before: `${word(a ?? 0)}.`, now: `${word(b)}.`, checked: now.counted?.checked ?? '' }];
  }));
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
    const any = new Set(points(p, []).map((y) => y.ref)), stops = (p.blockers ?? []).map((b) => b.replace(/\d+/g, '#'));
    const both = [...after].filter(([r, x]) => before.has(r) && same(words(before.get(r)!)) !== same(words(x))).map(([ref, x]) => ({ ref, old: before.get(ref)!, x }));
    const out: Recheck = {
      at: new Date().toISOString(), planned: p.created, bundleHash: p.bundleHash,
      solved: [...before].filter(([r]) => !after.has(r)).map(([ref, x]) => ({ ref, text: words(x) })),
      changed: both.filter((y) => !isWorse(y.old, y.x)).map(({ ref, old, x }) => ({ ref, before: words(old), now: words(x), checked: checkedLine(x.proof) })),
      worse: [...both.filter((y) => isWorse(y.old, y.x)).map(({ old, x }) => ({ before: words(old), now: words(x), checked: checkedLine(x.proof) })), ...moreAccess(p, now), ...moreRisk(p, now)],
      added: [...[...after].filter(([r, x]) => !before.has(r) && !any.has(r) && !isMembers(x)).map(([, x]) => ({ text: words(x), checked: checkedLine(x.proof) })),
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
