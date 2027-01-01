/**
 * The pipeline's side of "pipeline deployments in the app": sends a run's records to the app, and asks it for the
 * approval where that is given there. Needs ISCDM_APP_URL and ISCDM_APP_KEY; without them nothing is sent.
 */
import { existsSync } from 'node:fs';
import { web } from './web';
import { join } from 'node:path';
import { IscError } from './client';
import type { Plan } from './pipeline';
import type { NamePair } from './names';
import { Approval, Policy, checkPlan } from './policy';
import { RECORD_JSON, RECORD_TEXT } from './pipelinerecords';
import type { Run } from './run';
import { blankCredentials } from './sealed';
import { readText } from './text';

/** A variable that isn't set: also one Azure DevOps passes on as its own name in brackets. */
const env = (name: string): string => { const v = (process.env[name] ?? '').trim(); return v.startsWith('$(') ? '' : v; };

export function appLink(): { url: string; key: string } | null {
  const url = env('ISCDM_APP_URL').replace(/\/+$/, '');
  if (!url) return null;
  const key = env('ISCDM_APP_KEY');
  if (!key) throw new IscError('ISCDM_APP_URL is set, but ISCDM_APP_KEY is not. An admin makes the key in the app, under Settings, Pipelines.');
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url)) throw new IscError('ISCDM_APP_URL has to start with https://, or the key could be read on the way.');
  return { url, key };
}

/** Which tool runs this, and the page of the run. */
export function whereRun(): { tool: string; url: string } {
  const e = process.env;
  if (e.GITLAB_CI) return { tool: 'GitLab', url: e.CI_PIPELINE_URL ?? '' };
  if (e.GITHUB_ACTIONS) return { tool: 'GitHub', url: `${e.GITHUB_SERVER_URL}/${e.GITHUB_REPOSITORY}/actions/runs/${e.GITHUB_RUN_ID}` };
  if (e.TF_BUILD) return { tool: 'Azure DevOps', url: encodeURI(`${e.SYSTEM_COLLECTIONURI ?? ''}${e.SYSTEM_TEAMPROJECT ?? ''}/_build/results`) + `?buildId=${e.BUILD_BUILDID}` };
  // Without an address in its own settings Jenkins gives no JENKINS_URL, only the names of the build.
  if (e.JENKINS_URL || e.JENKINS_HOME || /^jenkins-/.test(e.BUILD_TAG ?? '')) return { tool: 'Jenkins', url: e.BUILD_URL ?? '' };
  return { tool: 'Pipeline', url: '' };
}

async function ask(link: { url: string; key: string }, method: string, path: string, body?: unknown): Promise<any> {
  let last = '';
  for (let n = 0; n < 3; n++) {
    if (n) await new Promise((r) => setTimeout(r, Number(process.env.ISCDM_APP_RETRY_MS ?? 5000) * n));
    try {
      const r = await web(`${link.url}/api/pipeline${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { Authorization: `Bearer ${link.key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      let j: any = null;
      try { j = JSON.parse(text); } catch { /* not the app's answer */ }
      if (r.ok && j) return j;
      last = j?.error ?? `HTTP ${r.status}`;
      if (r.status < 500 && r.status !== 429) throw new IscError(`The app at ${link.url} didn't take it: ${last}`);
    } catch (e) {
      if (e instanceof IscError) throw e;
      last = (e as Error & { cause?: Error }).cause?.message || (e as Error).message; }
  }
  throw new Away(`The app at ${link.url} didn't take it: ${last}`);
}

/** No answer, or an error of the app's own: it may be starting again. */
class Away extends IscError {}

/** Every record of the run as it leaves the pipeline: exports of the tenants without anything that looks like a credential. */
export function recordsOf(run: Run): Record<string, unknown> {
  const files: Record<string, unknown> = {};
  for (const f of RECORD_JSON) if (run.has(f)) files[f] = f === 'bundle.json' ? blankCredentials(run.load(f)) : run.load(f);
  for (const f of RECORD_TEXT) if (existsSync(join(run.dir, f))) files[f] = readText(join(run.dir, f));
  // The change is in the plan too. A very large one is left with the pipeline.
  if (JSON.stringify(files['bundle.json'] ?? '').length > 15 * 1024 * 1024) delete files['bundle.json'];
  return files;
}

/** What the app remembers of earlier deployments to a tenant: which object of the sandbox is which one there. Null: no app. */
export async function pairsFromApp(tenant: string): Promise<NamePair[] | null> {
  const link = appLink();
  if (!link) return null;
  const got = await ask(link, 'GET', `/names?tenant=${encodeURIComponent(tenant)}`);
  return Array.isArray(got?.pairs) ? got.pairs : [];
}

export interface Sent { id: string; url: string; approveIn: 'app' | 'pipeline'; note: string | null }

/** `people`: a line for each person who wrote part of it, their names separated by tabs. */
export async function sendRecords(run: Run, policy: Policy, o: { people?: string; reviewers?: string; repository?: string; approveIn?: string; doing?: string; pairs?: NamePair[] }): Promise<Sent | null> {
  const link = appLink();
  if (!link) return null;
  const p = run.load<Plan>('plan.json');
  const lines = (f?: string) => (f && existsSync(f) ? readText(f).split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split('\t').map((x) => x.trim()).filter(Boolean)) : []);
  const writers = [...(p.author ? [[p.author]] : []), ...lines(o.people)];
  return ask(link, 'POST', '/deployments', {
    reviewers: lines(o.reviewers),
    ticket: run.id, ...whereRun(), repository: o.repository ?? '', approveIn: o.approveIn === 'app' ? 'app' : 'pipeline', ...(o.doing ? { doing: o.doing } : {}),
    writers: [...new Map(writers.map((w) => [w.join('\t').toLowerCase(), w])).values()], problems: checkPlan(policy, p), files: recordsOf(run), pairs: (o.pairs ?? []).filter((x) => x.at >= p.created),
  });
}

/** Nobody said no: the same files can go on once it is approved. The command ends with 76. */
export class NotApprovedYet extends IscError {}

/** The approvals given in the app for exactly this plan. Throws with the reason when the deploy may not start. */
export async function approvalsFromApp(run: Run, deployer: string, waitMinutes: number, say: (s: string) => void): Promise<Approval[]> {
  const link = appLink();
  if (!link) throw new IscError('Approvals are given in the app, so ISCDM_APP_URL and ISCDM_APP_KEY have to be set where the deploy runs.');
  const p = run.load<Plan>('plan.json');
  const q = new URLSearchParams({ deployer, planned: p.created, bundle: p.bundleHash ?? '' });
  const until = Date.now() + waitMinutes * 60_000;
  for (let told = false; ; told = true) {
    let a: any;
    try { a = await ask(link, 'GET', `/deployments/${encodeURIComponent(run.id)}/approvals?${q}`); } catch (e) {
      // An app that is being updated is back in a minute: somebody waiting for it goes on waiting.
      if (!(e instanceof Away) || Date.now() >= until) throw e;
      await new Promise((r) => setTimeout(r, Number(process.env.ISCDM_APP_POLL_MS ?? 20_000)));
      told = false;
      continue;
    }
    if (a.state === 'approved') {
      // Empty where neither the app nor policy.json asks for one; the deploy checks policy.json again.
      const list = (a.approvals ?? []) as Approval[];
      if (list.some((x) => x.bundleHash !== p.bundleHash || x.decision !== 'approve')) throw new IscError('The app answered with an approval of something else. Nothing was deployed.');
      return list;
    }
    if (a.state !== 'waiting') throw new IscError(`${a.text}${a.url ? ` ${a.url}` : ''}`);
    if (Date.now() >= until) throw new NotApprovedYet(`${a.text}${a.url ? ` ${a.url}` : ''}`);
    if (!told) say(`${a.text} ${a.url ?? ''} Waiting for up to ${waitMinutes} minute${waitMinutes === 1 ? '' : 's'}.`);
    await new Promise((r) => setTimeout(r, Number(process.env.ISCDM_APP_POLL_MS ?? 20_000)));
  }
}
