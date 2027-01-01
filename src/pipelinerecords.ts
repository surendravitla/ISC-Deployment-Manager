/**
 * Deployments made by a pipeline (GitHub, GitLab, Azure DevOps, Jenkins), shown in the app beside its own. The pipeline
 * sends its records with a key an admin made; the app keeps them as a deployment of its list. Where the key says so,
 * the approval is given in the app and the pipeline asks for it before it deploys. The app never starts, stops or
 * rolls back a pipeline: it has no access to one.
 *
 * Of a key only its SHA-256 is kept. Tenant exports arrive with whatever looks like a credential taken out.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IscClient } from './client';
import type { Run } from './run';
import { writeAtomic } from './shared';

export interface PipelineKey {
  id: string;
  name: string;
  hash: string;
  createdAt: string;
  by: string;
  /** Approvals of this pipeline are given in the app. */
  approve: boolean;
  /** With two levels: every change of this pipeline is reviewed in a pull request, so only the manager is asked in the app. */
  reviewed?: boolean;
  lastUsed?: string;
}

/** What the app keeps about where a deployment came from (pipeline.json in its folder). */
export interface PipelineMeta {
  tool: string;
  url: string;
  repository: string;
  keyId: string;
  keyName: string;
  /** The deployment's name in the pipeline. */
  ticket: string;
  approveIn: 'pipeline' | 'app';
  /** Settings ask for approval in the app, but the pipeline approves by itself. */
  goesAround?: boolean;
  /** Everyone who wrote part of it: for each person the names the pipeline knows them by. */
  writers: string[][];
  /** Who approved its pull request: for each person the names the pipeline knows them by. */
  reviewers?: string[][];
  /** Why the pipeline's own rules stop this plan. */
  problems: string[];
  receivedAt: string;
  /** What the pipeline said it started. Its next message, with the outcome, takes this away. */
  doing?: 'deploying' | 'rolling back';
}

/** One person under the name a pipeline knows and the one SailPoint knows. */
export interface PipelinePerson { pipeline: string; person: string }

const FILE = 'pipeline-keys.json';
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

export function readKeys(dataDir: string): PipelineKey[] {
  const f = join(dataDir, FILE);
  if (!existsSync(f)) return [];
  const list = JSON.parse(readFileSync(f, 'utf8'));
  return Array.isArray(list) ? list : [];
}
export const saveKeys = (dataDir: string, keys: PipelineKey[]): void => writeAtomic(join(dataDir, FILE), `${JSON.stringify(keys, null, 2)}\n`);

/** A new key: the key itself, shown once, and what is kept of it. */
export function makeKey(name: string, approve: boolean, by: string): { key: string; record: PipelineKey } {
  const key = `iscdm_${randomBytes(32).toString('base64url')}`;
  return { key, record: { id: randomBytes(4).toString('hex'), name, hash: sha(key), createdAt: new Date().toISOString(), by, approve } };
}

export function keyFor(dataDir: string, given: string): PipelineKey | null {
  if (!/^iscdm_[A-Za-z0-9_-]{43}$/.test(given)) return null;
  const h = Buffer.from(sha(given), 'hex');
  return readKeys(dataDir).find((k) => { const b = Buffer.from(String(k.hash), 'hex'); return b.length === h.length && timingSafeEqual(b, h); }) ?? null;
}

export const PIPELINE_FILE = 'pipeline.json';
/** The pipeline's own activity, kept as it came, beside the app's. */
export const PIPELINE_AUDIT = 'pipeline-audit.jsonl';
export const pipelineOf = (run: Run): PipelineMeta | null => run.load<PipelineMeta | null>(PIPELINE_FILE, null);

/** What a pipeline may send, and which of it is replaced by a later plan. Anything else in a message is left out. */
export const RECORD_JSON = ['plan.json', 'people.json', 'approvals.json', 'bundle.json', 'deploy.json', 'recheck.json', 'deploy-journal.json', 'verify.json', 'rollback.json', 'rollback-parts.json',
  'rule-approvals.json', 'left-for-later.json', 'connectors-created.json', 'connectors-updated.json', 'launchers-created.json', 'attributes-created.json', 'never-reached.json'];
export const RECORD_TEXT = ['plan.md', 'audit.jsonl'];

/** A folder name for a pipeline's deployment: which pipeline, then its own name for it. */
export const recordId = (keyName: string, ticket: string): string =>
  `${keyName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'pipeline'}-${ticket}`.slice(0, 80);

const low = (s: unknown): string => String(s ?? '').trim().toLowerCase();

/** The names a pipeline may use for one person: an address, the part of GitHub's own addresses that is the login. */
export function namesOf(list: string[]): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const n = low(raw);
    if (!n) continue;
    out.add(n);
    const gh = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/.exec(n);
    if (gh) out.add(gh[1]);
  }
  return [...out];
}

/** The tool itself, which commits a merge made on its page: nobody to compare with. */
const isTool = (names: string[]): boolean => names.includes('noreply@github.com');

export interface KnownPerson { id: string; name: string; email: string }
export type FindPerson = (names: string[]) => Promise<KnownPerson | null>;

const seen = new Map<string, { until: number; person: KnownPerson | null }>();
export const forgetPeople = (): void => seen.clear();

/**
 * Finds the SailPoint person behind the names of a pipeline: the list in Settings first, then someone in the tenant
 * with exactly one of the names as email address or user name. More than one person: nobody, since it isn't certain.
 */
export function personFinder(client: IscClient | null, listed: PipelinePerson[]): FindPerson {
  return async (given) => {
    const names = namesOf(given);
    const mapped = listed.find((x) => names.includes(low(x.pipeline)));
    const want = mapped ? [low(mapped.person)] : names;
    if (!want.length) return null;
    const key = `${client?.tenantName}|${want.slice().sort().join('|')}`;
    const had = seen.get(key);
    if (had && had.until > Date.now()) return had.person;
    let person: KnownPerson | null = null;
    if (client) {
      const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      // "email" alone misses an address that is kept with capitals, and so a second person with the same one.
      const r = await client.request<any[]>('Find a person of a pipeline', 'POST', '/search/v1', {
        params: { limit: 250 }, data: { indices: ['identities'], query: { query: want.map((n) => (n.includes('@') ? `email:${quote(n)} OR attributes.email:${quote(n)} OR name:${quote(n)}` : `name:${quote(n)}`)).join(' OR ') } },
      });
      const hits = (r.data ?? []).filter((h) => want.includes(low(h?.name)) || want.includes(low(h?.email)));
      const ids = new Set(hits.map((h) => String(h.id)));
      if (ids.size === 1) person = { id: String(hits[0].id), name: String(hits[0].name ?? ''), email: String(hits[0].email ?? '') };
    }
    // What an admin wrote down holds, also for somebody the search doesn't show.
    if (!person && mapped) person = { id: '', name: mapped.person.trim(), email: '' };
    seen.set(key, { until: Date.now() + 5 * 60_000, person });
    return person;
  };
}

/** Whether this viewer wrote part of it. `unknown`: names nobody could be found for, so it can't be said. */
export async function wroteIt(writers: string[][], viewer: { name: string; identityId?: string | null }, find: FindPerson): Promise<{ wrote: boolean; unknown: string[] }> {
  const unknown: string[] = [];
  for (const w of writers) {
    const names = namesOf(w);
    if (!names.length || isTool(names)) continue;
    if (names.includes(low(viewer.name))) return { wrote: true, unknown: [] };
    const p = await find(w);
    if (!p) { unknown.push(w.find((x) => x.trim()) ?? ''); continue; }
    if (low(p.name) === low(viewer.name) || (p.id && p.id === viewer.identityId)) return { wrote: true, unknown: [] };
  }
  return { wrote: false, unknown: [...new Set(unknown)] };
}
