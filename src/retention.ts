/**
 * How long finished deployments are kept (Settings, Evidence). Off until somebody sets it: nothing is ever removed without being asked.
 * Two steps: first the full copies of the tenant (nearly all of the space), later the deployment itself.
 * A deployment that can still be rolled back keeps both, whatever its age: one that is live, until later deployments changed all its objects.
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Policy } from './policy';
import { makeDir, writeAtomic } from './shared';

/** Copies of the tenant and of what was sent. The plan, the approvals, the results and the activity stay. */
const COPIES = ['target-before.json', 'bundle-source.json', 'canaries-before.json', 'canaries-after.json', 'hub-draft.json'];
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

/** Removes what is older than Settings say. Returns what it did, and notes each removed deployment in a list that is kept. */
export function applyRetention(runsDir: string, dataDir: string, policy: Policy, list: Finished[], at = new Date()): { copies: string[]; deployments: string[]; kept: string[] } {
  const out = { copies: [] as string[], deployments: [] as string[], kept: [] as string[] };
  const { keep_copies_days: copies = 0, keep_deployments_days: whole = 0 } = policy.evidence ?? {};
  if (!copies && !whole) return out;
  const stores = !!(policy.evidence.folder || policy.evidence.azure_blob || policy.evidence.s3);
  for (const d of list) {
    const days = (at.getTime() - Date.parse(d.updated)) / 86_400_000;
    if (d.busy || !FINISHED.test(d.status) || !(days >= 0)) continue;
    if (days >= (copies || whole) && canStillGoBack(d, list)) { out.kept.push(d.id); continue; }
    const dir = join(runsDir, d.id);
    if (whole && days >= whole) {
      // Where evidence is copied somewhere, a deployment without a copy there stays.
      if (stores && !d.evidenceCopied && /^(Deployed|Rolled back|Post-deployment|Needs attention)/.test(d.status)) { out.kept.push(d.id); continue; }
      appendFileSync(join(dataDir, 'removed-deployments.jsonl'), `${JSON.stringify({ at: at.toISOString(), id: d.id, ticket: d.ticket, title: d.title, status: d.status, author: d.author, approvedBy: d.approvedBy ?? [], deployedBy: d.deployedBy ?? null, target: d.target, last: d.updated, after: whole })}\n`);
      rmSync(dir, { recursive: true, force: true });
      out.deployments.push(d.id);
      continue;
    }
    if (!copies || days < copies || existsSync(join(dir, REMOVED))) continue;
    const there = COPIES.filter((f) => existsSync(join(dir, f)));
    if (!there.length) continue;
    // Said first, so that a deployment never lacks its rollback point without a reason.
    writeAtomic(join(dir, REMOVED), `${JSON.stringify({ at: at.toISOString(), after: copies, files: there })}\n`);
    for (const f of there) unlinkSync(join(dir, f));
    out.copies.push(d.id);
  }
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
    const r = JSON.parse(readFileSync(join(dir, REMOVED), 'utf8')) as { at: string; after: number };
    return `The copy a rollback needs was removed on ${r.at.slice(0, 10)}, ${r.after} days after the last step, as Settings, Evidence say.`;
  } catch { return null; }
}

/** Space the copies of finished deployments take, for the Settings page. */
export const copiesSize = (runsDir: string): number => (existsSync(runsDir) ? readdirSync(runsDir).reduce((n, id) => n + COPIES.reduce((m, f) => { try { return m + statSync(join(runsDir, id, f)).size; } catch { return m; } }, 0), 0) : 0);
