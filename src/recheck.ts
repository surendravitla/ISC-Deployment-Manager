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
import { points, said } from './priority';
import { checkedLine } from './proof';
import { Run } from './run';
import { plainKeys } from './words';

export const RECHECK_FILE = 'recheck.json', OPTIONS_FILE = 'plan-options.json';
export interface Recheck {
  at: string; planned: string; bundleHash: string;
  solved: { ref: string; text: string }[];
  changed: { ref: string; before: string; now: string; checked: string }[];
  /** New since the plan was approved: it stopped the deployment. */
  added: { text: string; checked: string }[];
}
/** What the plan was made with, kept so that the same checks can run again. No connection and nothing typed for one deployment. */
export function optionsKept(o: PlanOptions): object {
  const { source, progress, policy, credential, notes, needNotes, developerChecks, previous, keepOptions, ...rest } = o;
  void [source, progress, policy, credential, notes, needNotes, developerChecks, previous, keepOptions];
  return rest;
}

const TIME = /\b\d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2}(?: [AP]M)?(?: [A-Z]{2,5})?/g, same = (t: string): string => t.replace(TIME, '');
const AGAIN_MS = 10 * 60_000;

/** The same checks as in the plan, now. */
export async function checkAgain(run: Run, target: IscClient, policy: Policy, source: IscClient | null, say: (s: string) => void): Promise<Recheck | null> {
  const p = run.load<Plan>('plan.json');
  if (!run.has(OPTIONS_FILE) || !run.has('bundle-source.json')) return null;
  const had = run.load<Recheck | null>(RECHECK_FILE, null);
  // It waited for SailPoint a moment ago and goes on: not everything is read a second time.
  if (had && had.bundleHash === p.bundleHash && !had.added.length && Date.now() - Date.parse(had.at) < AGAIN_MS) return had;
  say(`Checking again in ${target.tenantName} before anything is written`);
  const dataDir = dataDirOfRun(run), scratch = new Run(join(dataDir, 'recheck', run.id));
  try {
    const o = run.load<PlanOptions>(OPTIONS_FILE), now = await plan(scratch, run.load<ExportDoc>('bundle-source.json'), target, { ...o, dataDir: o.dataDir ?? dataDir, policy, source });
    const open = (x: Plan) => new Map(points(x, []).filter((y) => y.weight === 'break' && y.proof?.kind !== 'cant' && y.id !== 'credential').map((y) => [y.ref!, y]));
    const before = open(p), after = open(now), words = (x: Parameters<typeof said>[0]) => plainKeys(said(x));
    const any = new Set(points(p, []).map((y) => y.ref)), stops = (p.blockers ?? []).map((b) => b.replace(/\d+/g, '#'));
    const out: Recheck = {
      at: new Date().toISOString(), planned: p.created, bundleHash: p.bundleHash,
      solved: [...before].filter(([r]) => !after.has(r)).map(([ref, x]) => ({ ref, text: words(x) })),
      changed: [...after].filter(([r, x]) => before.has(r) && same(words(before.get(r)!)) !== same(words(x))).map(([ref, x]) => ({ ref, before: words(before.get(ref)!), now: words(x), checked: checkedLine(x.proof) })),
      added: [...[...after].filter(([r]) => !before.has(r) && !any.has(r)).map(([, x]) => ({ text: words(x), checked: checkedLine(x.proof) })),
        ...(now.blockers ?? []).filter((b) => !stops.includes(b.replace(/\d+/g, '#'))).map((b) => ({ text: plainKeys(b), checked: '' }))],
    };
    run.save(RECHECK_FILE, out);
    return out;
  } finally { rmSync(scratch.dir, { recursive: true, force: true }); }
}

/** One sentence for the page, the log and the report. */
export function recheckLine(r: Recheck): string {
  const n = (x: number, one: string, many: string) => (x ? [`${x} ${x === 1 ? one : many}`] : []);
  const parts = [...n(r.added.length, 'new point', 'new points'), ...n(r.solved.length, 'point is solved', 'points are solved'), ...n(r.changed.length, 'point changed', 'points changed')];
  return parts.length ? `${parts.join(', ')}.` : 'Nothing changed since the plan.';
}
