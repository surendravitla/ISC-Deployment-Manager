/**
 * Long steps (comparing tenants, planning, deploying, rolling back) run in the background inside the
 * server (or desktop app), so the app stays responsive. One job at a time per deployment, across every computer
 * using the same data folder (a lock file held for the whole step). Job records are kept in <dataDir>/jobs/ so a
 * page refresh, another user or another computer can follow progress; a running job renews a heartbeat, so a
 * computer that stopped mid-step is noticed.
 */
import { readText } from './text';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { clock, isRateLimitWait } from './ratelimit';
import { BUSY_IDENTITIES, OTHER_IMPORT, SlowDown, guarded, hearingWaits } from './slowdown';
import { HOST, OWNER, acquire, ageOf, folderBack, folderTrouble, lockHeld, mustBeThere, processAlive, writeAtomic, makeDir } from './shared';

/** How often a running job renews its heartbeat, and how old one may get before the job counts as stopped. */
const HEARTBEAT_MS = Number(process.env.ISCDM_HEARTBEAT_MS ?? 30_000);
const STOPPED_AFTER_MS = HEARTBEAT_MS * 6;

export type JobKind = 'compare' | 'credential-find' | 'credential' | 'find-values' | 'scan' | 'plan' | 'deploy' | 'rollback' | 'cleanup' | 'drift' | 'safety-check' | 'export' | 'verify';
export interface JobRecord {
  id: string;
  kind: JobKind;
  runId: string | null;
  actor: string;
  /** waiting: stopped by a SailPoint rate limit before changing anything; `wait` says until when. */
  status: 'running' | 'succeeded' | 'failed' | 'waiting';
  step: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  wait?: { message: string; until: string };
  result?: unknown;
  /** The computer and process running it, and when it last said it was still running. */
  host?: string;
  owner?: string;
  heartbeatAt?: string;
  /** What the step said while it ran, newest last (the last 200 lines). */
  log?: { at: string; text: string }[];
  /** The tenant asked the app to slow down: it carries on by itself from the same object at `until`. */
  slow?: { until: string; tenant: string; what: string };
}

const live = new Map<string, JobRecord>();
const busyRuns = new Set<string>();
/** Tenants a deploy, rollback or delete is being written to by this program right now. */
const busyTenants = new Set<string>();
const lockName = (key: string) => `job-${key}`;

const file = (dataDir: string, id: string) => join(dataDir, 'jobs', `${id}.json`);

function persist(dataDir: string, job: JobRecord): void {
  mustBeThere(dataDir);
  makeDir(join(dataDir, 'jobs'));
  writeAtomic(file(dataDir, job.id), JSON.stringify(job, null, 2));
}

/** How a job ended is written when the folder is back, if it is away just then: other computers read it there. */
function keepEnd(dataDir: string, job: JobRecord, tries = 720): void {
  try { persist(dataDir, job); } catch { if (tries > 0) setTimeout(() => keepEnd(dataDir, job, tries - 1), 5000).unref?.(); }
}

export function getJob(dataDir: string, id: string): JobRecord | null {
  if (!/^[a-f0-9-]{36}$/.test(id)) return null;
  const j = live.get(id);
  if (j) return j;
  if (!existsSync(file(dataDir, id))) return null;
  const saved = JSON.parse(readText(file(dataDir, id))) as JobRecord;
  if (saved.status === 'running') {
    const quiet = ageOf(dataDir, file(dataDir, id)) > STOPPED_AFTER_MS;
    // Stopped when: an older record with no owner (it can only have been this app, before a restart); a process
    // on this computer that no longer exists; or another computer that stopped sending heartbeats. A job still
    // running elsewhere is left alone.
    let stopped: boolean;
    if (!saved.owner) stopped = true;
    else if (saved.owner === OWNER) stopped = false;
    else if (saved.host === HOST) stopped = !processAlive(Number(saved.owner.split('#')[1]));
    else stopped = quiet;
    if (stopped) {
      saved.status = 'failed';
      saved.error = saved.host && saved.host !== HOST
        ? `Stopped: ${saved.host} stopped working on this step. Check the deployment before trying again.`
        : 'Stopped because the app was restarted while this step was running. Check the deployment before trying again.';
      saved.finishedAt = saved.finishedAt ?? new Date().toISOString();
      persist(dataDir, saved);
    }
  }
  return saved;
}

/** Steps this copy of the app is running right now: what would stop if it closed. */
export function stepsRunningHere(): { kind: JobKind; runId: string | null; actor: string; step: string; startedAt: string }[] {
  return [...live.values()].filter((j) => j.status === 'running')
    .map((j) => ({ kind: j.kind, runId: j.runId, actor: j.actor, step: j.step, startedAt: j.startedAt }));
}

/** Whether a step is running for this deployment here or on another computer using the same data folder. */
export function isBusy(runId: string, dataDir?: string): boolean {
  if (busyRuns.has(runId)) return true;
  return !!dataDir && lockHeld(dataDir, lockName(runId), STOPPED_AFTER_MS);
}

/** Starts work in the background and returns at once. `work` can report its current step. */
export function startJob(dataDir: string, kind: JobKind, runId: string | null, actor: string,
  work: (step: (s: string) => void) => Promise<unknown>, after?: (job: JobRecord) => void, writesTo?: string): JobRecord {
  const lockKey = runId ?? `__${kind}`;
  if (busyRuns.has(lockKey)) throw Object.assign(new Error('Another step is already running for this deployment. Wait for it to finish.'), { status: 409, busy: true });
  let lock: ReturnType<typeof acquire>;
  try {
    lock = acquire(dataDir, lockName(lockKey), runId ? `Deployment ${runId}` : 'This step', STOPPED_AFTER_MS);
  } catch (e) {
    throw Object.assign(new Error(`Another step is already running for this deployment${(e as Error).message.includes(' on ') ? (e as Error).message.replace(/^.* is in use( on [^(]*[^( ]).*$/, '$1') : ''}. Wait for it to finish.`), { status: 409, busy: true });
  }
  // Two deployments are never written to the same tenant at once: each checked the tenant as it was before the other.
  let tenantLock: ReturnType<typeof acquire> | null = null;
  const tenantKey = writesTo ? writesTo.toLowerCase() : null;
  if (writesTo) {
    try {
      if (busyTenants.has(tenantKey!)) throw new Error('busy here');
      tenantLock = acquire(dataDir, `writes-${writesTo.toLowerCase().replace(/[^a-z0-9-]+/g, '_')}`, `Tenant ${writesTo}`, STOPPED_AFTER_MS);
    } catch {
      lock.release();
      throw Object.assign(new Error(`Another deployment is being written to ${writesTo} right now. Wait for it to finish, then try again.`), { status: 409, busy: true });
    }
  }
  if (tenantKey) busyTenants.add(tenantKey);
  const now = new Date().toISOString();
  const job: JobRecord = { id: randomUUID(), kind, runId, actor, status: 'running', step: 'Starting', startedAt: now, host: HOST, owner: OWNER, heartbeatAt: now };
  live.set(job.id, job);
  busyRuns.add(lockKey);
  persist(dataDir, job);
  const note = (text: string) => { job.log = [...(job.log ?? []).slice(-199), { at: new Date().toISOString(), text }]; };
  const step = (s: string) => {
    if (s !== job.step) note(s);
    job.step = s;
    delete job.slow;
    job.heartbeatAt = new Date().toISOString();
    // What is being done is said, no more: a folder that is away for a moment doesn't stop the work here. The call that follows waits for it.
    try { persist(dataDir, job); lock.renew(); tenantLock?.renew(); } catch { /* said again at the next step */ }
  };
  const slowed = (w: SlowDown) => {
    job.slow = { until: new Date(Date.now() + w.seconds * 1000).toISOString(), tenant: w.tenant, what: w.what };
    note(w.what === OTHER_IMPORT ? `Another import is running on ${w.tenant}, and SailPoint takes one at a time: trying again in ${Math.ceil(w.seconds)} seconds` : w.what === BUSY_IDENTITIES ? `${w.tenant} is still working through its identities and takes no identity profile until that is done: trying again in ${Math.ceil(w.seconds)} seconds`
      : `${w.tenant} asked the app to slow down: waiting ${Math.ceil(w.seconds)} second${Math.ceil(w.seconds) === 1 ? '' : 's'}, then carrying on from the same object`);
    try { persist(dataDir, job); } catch { /* the wait goes on */ }
  };
  // The folder went away with the network: the step waits for it, and says so to whoever still sees this page.
  let before = '';
  const away = (gone: boolean) => {
    if (!gone) { note('The folder is back'); job.step = before; before = ''; return; }
    if (before) return;
    before = job.step;
    job.step = 'Waiting for the folder with the deployments, which can\'t be reached';
    note(job.step);
  };
  const beat = setInterval(() => {
    job.heartbeatAt = new Date().toISOString();
    try { persist(dataDir, job); lock.renew(); tenantLock?.renew(); } catch { /* the folder may be briefly unreachable */ }
  }, HEARTBEAT_MS);
  beat.unref?.();
  void (async () => {
    try {
      for (let again = 0; ; again++) {
        try {
          job.result = await guarded(() => { lock.mine(); tenantLock?.mine(); }, () => hearingWaits(slowed, () => work(step)), () => folderBack(dataDir, away));
          break;
        } catch (e) {
          // The folder went away in the middle of something. The step is started again when it is back, as after a restart: what was done is known.
          if (again >= 5 || !(folderTrouble(e) || (e as { folder?: boolean }).folder)) throw e;
          note('The folder with the deployments went away in the middle of this step');
          await folderBack(dataDir, away, true);
          lock.renew(); tenantLock?.renew();
        }
      }
      job.status = 'succeeded';
      job.step = 'Done';
    } catch (e) {
      if (isRateLimitWait(e)) {
        job.status = 'waiting';
        job.wait = { message: e.message, until: e.until.toISOString() };
        job.step = `Waiting until ${clock(e.until)}`;
      } else if ((e as Error).name === 'StillRunning') {
        // SailPoint is still working on it; the next attempt follows the same job.
        job.status = 'waiting';
        job.wait = { message: (e as Error).message, until: '' };
        job.step = 'Still running at SailPoint';
      } else if ((e as Error).name === 'DeployPaused') {
        // Part of the deploy is written; it can be resumed or rolled back.
        const until = (e as { until?: string }).until;
        job.status = 'waiting';
        job.wait = { message: (e as Error).message, until: until ?? '' };
        job.step = until ? `Paused until ${clock(new Date(until))}` : 'Paused';
      } else {
        job.status = 'failed';
      }
      job.error = (e as Error).message;
    } finally {
      delete job.slow;
      job.finishedAt = new Date().toISOString();
      clearInterval(beat);
      busyRuns.delete(lockKey);
      keepEnd(dataDir, job);
      lock.release();
      tenantLock?.release();
      if (tenantKey) busyTenants.delete(tenantKey);
      setTimeout(() => live.delete(job.id), 60 * 60 * 1000).unref?.();
      try { after?.(job); } catch { /* never stops the job from finishing */ }
    }
  })();
  return job;
}

/** Waits for a job to finish (used by tests and scripts). */
export async function waitForJob(dataDir: string, id: string, timeoutMs = 60_000): Promise<JobRecord> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const j = getJob(dataDir, id);
    if (j && j.status !== 'running') return j;
    if (Date.now() > until) throw new Error(`Job ${id} still running`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
