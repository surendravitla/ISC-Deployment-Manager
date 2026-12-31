/**
 * How long finished deployments are kept (Settings, Where deployments are kept). Off until somebody sets it: nothing is ever removed without being asked.
 * Two steps: first the full copies of the tenant (nearly all of the space), later the deployment itself.
 * A deployment that can still be rolled back keeps both, whatever its age: one that is live, until later deployments changed all its objects.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Policy } from './policy';
import { makeDir, writeAtomic } from './shared';

/** Copies of the tenant and of what was sent. The plan, the approvals, the results and the activity stay. */
const COPIES = ['target-before.json', 'bundle-source.json', 'canaries-before.json', 'canaries-after.json', 'people.json', 'hub-draft.json', 'before-rollback.json', 'target-after.json', 'files'];
/** Statuses after which nothing more happens to a deployment by itself. */
const FINISHED = /^(Rolled back|Withdrawn|Rejected|Nothing to deploy|Deployed and verified|Deployed, not verified|Post-deployment verification failed|Needs attention after deploy)/;
export const REMOVED = 'copies-removed.json';

export interface Finished { id: string; ticket: string; title: string; status: string; author: string; target: string; updated: string; busy: boolean; approvedBy?: string[]; deployedBy?: string | null; evidenceCopied: boolean; objects?: string[] }

/** Live, with at least one object that no later deployment to the same tenant has written: a rollback still needs its copies. */
function canStillGoBack(d: Finished, list: Finished[]): boolean {
  if (!/^(Deployed|Post-deployment|Needs attention)/.test(d.status)) return false;
  if (!d.objects?.length) return true;
  const later = new Set(list.filter((x) => x !== d && x.target === d.target && x.updated > d.updated && /^Deployed/.test(x.status)).flatMap((x) => x.objects ?? []));
  return d.objects.some((k) => !later.has(k));
}

export function bytesIn(path: string): number {
  try { const st = statSync(path); return st.isDirectory() ? readdirSync(path).reduce((n, f) => n + bytesIn(join(path, f)), 0) : st.size; } catch { return 0; }
}

/** live: those old enough that could still be rolled back; kept, or among the removed ones with clean_live. */
export interface Freed { copies: string[]; deployments: string[]; kept: string[]; live: string[]; bytes?: number }

/** Asked for on the page. from, to: moments between which the last activity of a deployment was. records: the whole deployment, not only its copy of the tenant. */
export interface ByHand { by: string; look?: boolean; from?: number; to: number; records?: boolean; live?: boolean }

/**
 * Removes what is older than Settings say. Returns what it did, and notes each removed deployment in a list that is kept.
 * now: asked for by a person on the page, for a range of dates. look: says what would go, and removes nothing.
 */
export function applyRetention(runsDir: string, dataDir: string, policy: Policy, list: Finished[], at = new Date(), now?: ByHand): Freed {
  const out: Freed = { copies: [], deployments: [], kept: [], live: [], ...(now ? { bytes: 0 } : {}) };
  const count = (p: string) => { if (now) out.bytes! += bytesIn(p); };
  const { keep_copies_days: copies = 0, keep_deployments_days: whole = 0 } = policy.evidence ?? {};
  if (!now && !copies && !whole) return out;
  const stores = !!(policy.evidence.folder || policy.evidence.azure_blob || policy.evidence.s3);
  for (const d of list) {
    const days = (at.getTime() - Date.parse(d.updated)) / 86_400_000;
    if (d.busy || !FINISHED.test(d.status) || !(days >= 0)) continue;
    const last = Date.parse(d.updated), chosen = !!now && last >= (now.from ?? 0) && last < now.to;
    const wholeDue = now ? chosen && !!now.records : !!whole && days >= whole, copyDue = now ? chosen : !!copies && days >= copies;
    if (!wholeDue && !copyDue) continue;
    if (canStillGoBack(d, list)) {
      if (!(now ? now.live : policy.evidence.clean_live)) { out.kept.push(d.id); out.live.push(d.id); continue; }
      out.live.push(d.id);
    }
    const dir = join(runsDir, d.id);
    if (wholeDue) {
      // Where evidence is copied somewhere, a deployment without a copy there stays.
      if (stores && !d.evidenceCopied && /^(Deployed|Rolled back|Post-deployment|Needs attention)/.test(d.status)) { out.kept.push(d.id); continue; }
      count(dir); out.deployments.push(d.id);
      if (now?.look) continue;
      appendFileSync(join(dataDir, 'removed-deployments.jsonl'), `${JSON.stringify({ at: at.toISOString(), id: d.id, ticket: d.ticket, title: d.title, status: d.status, author: d.author, approvedBy: d.approvedBy ?? [], deployedBy: d.deployedBy ?? null, target: d.target, last: d.updated, after: now ? Math.floor(days) : whole, ...(now ? { by: now.by } : {}) })}\n`);
      rmSync(dir, { recursive: true, force: true });
      continue;
    }
    if (!copyDue || existsSync(join(dir, REMOVED))) continue;
    const there = COPIES.filter((f) => existsSync(join(dir, f)));
    if (!there.length) continue;
    there.forEach((f) => count(join(dir, f))); out.copies.push(d.id);
    if (now?.look) continue;
    // Said first, so that a deployment never lacks its rollback point without a reason.
    writeAtomic(join(dir, REMOVED), `${JSON.stringify({ at: at.toISOString(), after: now ? Math.floor(days) : copies, files: there, ...(now ? { by: now.by } : {}) })}\n`);
    for (const f of there) rmSync(join(dir, f), { recursive: true, force: true });
  }
  return out;
}

/** Days after which an uploaded file or a built connector that lies beside the deployments is no longer needed: each deployment has its own copy. */
const LEFTOVER_DAYS = 30;

/** What is left over in the data folder and can be made again or was copied into its deployment: uploads, built connectors, Git work folders, and all but the newest copy from before an update. */
export function leftovers(dataDir: string, at = new Date(), remove = false): { bytes: number; count: number } {
  const old: string[] = [], inside = (d: string) => (existsSync(join(dataDir, d)) ? readdirSync(join(dataDir, d)).map((f) => join(dataDir, d, f)) : []);
  const days = (p: string): number => { try { return (at.getTime() - statSync(p).mtimeMs) / 86_400_000; } catch { return -1; } };
  old.push(...[...inside('attachments'), ...inside('connector-builds')].filter((p) => days(p) >= LEFTOVER_DAYS), ...inside('git-work').filter((p) => days(p) >= 2));
  const before = existsSync(dataDir) ? readdirSync(dataDir).filter((f) => /^backup-before-/.test(f)).map((f) => join(dataDir, f)).sort((a, b) => days(a) - days(b)) : [];
  old.push(...before.slice(1).filter((p) => days(p) >= LEFTOVER_DAYS));
  const out = { bytes: old.reduce((n, p) => n + bytesIn(p), 0), count: old.length };
  if (remove) for (const p of old) rmSync(p, { recursive: true, force: true });
  return out;
}

/** Once a day, by the time of the last run kept in the data folder. */
export function retentionDue(dataDir: string, at = new Date()): boolean {
  const p = join(dataDir, 'cache', 'retention.txt');
  let last = 0;
  try { last = Date.parse(readFileSync(p, 'utf8')); } catch { /* never */ }
  if (at.getTime() - last < 20 * 3600_000) return false;
  makeDir(join(dataDir, 'cache'));
  writeAtomic(p, at.toISOString());
  return true;
}

/** Why a rollback isn't possible any more, when the copy it needs was removed. */
export function copiesRemoved(dir: string): string | null {
  try {
    const r = JSON.parse(readFileSync(join(dir, REMOVED), 'utf8')) as { at: string; after: number; by?: string };
    return `This deployment can no longer be rolled back. Its rollback copy was deleted on ${r.at.slice(0, 10)}${r.by ? ` by ${r.by} to free up space` : `, ${r.after} days after its last activity, by the daily clean-up`}.`;
  } catch { return null; }
}

/** Space the copies of finished deployments take, for the Settings page. */
export const copiesSize = (runsDir: string): number => (existsSync(runsDir) ? readdirSync(runsDir).reduce((n, id) => n + COPIES.reduce((m, f) => { try { return m + statSync(join(runsDir, id, f)).size; } catch { return m; } }, 0), 0) : 0);
