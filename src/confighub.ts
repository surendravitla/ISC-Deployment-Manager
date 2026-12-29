/**
 * Drives SailPoint's own Configuration Hub engine through the SDK.
 *
 *   1. upload the bundle as a backup in the target       createUploadedConfigurationV1
 *   2. one-shot scheduled action CREATE_DRAFT -> draft    createScheduledActionV1
 *   3. wait for the draft, read its approvalStatus        listDraftsV1
 *   4. deploy the draft and wait                          createDeployV1 / getDeployV1
 *
 * If your tenant can't create scheduled actions (they may depend on your license), create the
 * draft from the uploaded backup in the Config Hub UI and pass --draft-id; the rest stays automated.
 */
import { plainItem } from './gitfiles';
import { plainBig } from './bignumbers';
import { File as NodeFile } from 'node:buffer';
import { ConfigurationHubApi } from 'sailpoint-api-client';
import { isRateLimitWait, limitedCall } from './ratelimit';
import { IscClient, IscError, getPollSeconds, jobPoller, sleep } from './client';
import { ExportDoc } from './spconfig';

const DONE = new Set(['COMPLETE', 'COMPLETED', 'SUCCESS']);
const FAILED = new Set(['FAILED', 'CANCELLED', 'ERROR']);

export interface Job {
  jobId?: string;
  id?: string;
  status?: string;
  approvalStatus?: string | null;
  sourceBackupId?: string;
  [k: string]: unknown;
}

export function jobIdOf(r: Job | undefined): string {
  const id = r?.jobId ?? r?.id;
  if (!id) throw new IscError(`No job id in Config Hub response: ${JSON.stringify(r)}`);
  return id;
}

/** A Configuration Hub job that ended FAILED, CANCELLED or ERROR. It may have changed part of the tenant. */
export class HubJobFailed extends IscError {
  constructor(what: string, readonly job: Job, readonly state: string) {
    super(`${what} ended with ${state}: ${(job as any).message ?? JSON.stringify(job)}`);
    this.name = 'HubJobFailed';
  }
}

async function waitFor(fetch: () => Promise<Job>, what: string, timeoutSeconds: number, jobId = '?', say?: (s: string) => void): Promise<Job> {
  const poll = jobPoller(what, jobId, timeoutSeconds, say);
  for (;;) {
    const cur = (await fetch()) ?? {};
    const state = String(cur.status ?? '').toUpperCase();
    if (DONE.has(state)) return cur;
    if (FAILED.has(state)) throw new HubJobFailed(what, cur, state);
    await poll.wait();
  }
}

/** Uploads a tenant holds at most, as Configuration Hub shows them ("2 of your 10 available uploads are in use"). */
const UPLOAD_PLACES = 10;
/** What this app names the uploads of its own deploys and rollbacks. */
const OWN_UPLOAD = /^iscdm-[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Frees a place when all are taken: the oldest upload of an earlier deploy by this app goes, never anyone else's. Never throws. */
async function makeRoom(client: IscClient): Promise<void> {
  const api = client.api(ConfigurationHubApi);
  try {
    const all = ((await client.call('Config Hub uploads', () => api.listUploadedConfigurationsV1({} as any))) ?? []) as any[];
    const ours = all.filter((u) => OWN_UPLOAD.test(String(u.name ?? ''))).sort((a, b) => String(a.created ?? '').localeCompare(String(b.created ?? '')));
    for (const u of ours.slice(0, Math.max(0, all.length - UPLOAD_PLACES + 1))) await removeUpload(client, jobIdOf(u));
  } catch { /* the upload itself says when there is no place */ }
}

/** Removes an upload nothing came of. Never throws. */
export async function removeUpload(client: IscClient, id: string): Promise<void> {
  const api = client.api(ConfigurationHubApi);
  await client.call('Config Hub delete upload', () => api.deleteUploadedConfigurationV1({ id })).catch(() => undefined);
}

/** What someone does by hand when the app can't have a draft prepared. */
export function draftByHand(tenant: string, upload: string, why: 'licence' | undefined, what: 'deploy' | 'rollback'): string {
  return `Waiting for a draft. ${why ? `${tenant} isn't licensed for scheduled actions, which this app needs to prepare one` : "Configuration Hub hasn't prepared one through its API"}. `
    + `In Configuration Hub on ${tenant}, open Uploads, choose "${upload}" and select Prepare Draft for Deployment, then Create Draft. `
    + `This ${what} continues automatically once the draft exists (it waits up to 30 minutes). SailPoint's own page may then show an error, because the draft is already used: close it.`;
}

export async function uploadBundle(client: IscClient, bundle: ExportDoc, name: string, timeoutSeconds = 1800): Promise<string> {
  await makeRoom(client);
  const api = client.api(ConfigurationHubApi);
  // node:buffer's File works on Node 20, where the global File isn't guaranteed.
  const file = new NodeFile([plainBig(JSON.stringify({ ...bundle, git: undefined, replaceSecrets: undefined, workflowState: undefined, objects: bundle.objects.map(plainItem) }))], `${name}.json`, { type: 'application/json' }) as unknown as File;
  // Counted against the tenant's upload allowance; may wait briefly, or stop with RateLimitWait.
  const resp = await limitedCall(client, 'confighub_uploads', 'Config Hub upload', () => api.createUploadedConfigurationV1({ data: file, name }));
  const id = jobIdOf(resp as Job);
  await waitFor(async () => (await client.call('Config Hub upload status', () => api.getUploadedConfigurationV1({ id }))) as Job,
    `Configuration Hub upload ${id}`, timeoutSeconds, id);
  return id;
}

export async function listDrafts(client: IscClient): Promise<Job[]> {
  const api = client.api(ConfigurationHubApi);
  return ((await client.call('Config Hub drafts', () => api.listDraftsV1())) ?? []) as Job[];
}

export async function getDraft(client: IscClient, draftId: string): Promise<Job> {
  const d = (await listDrafts(client)).find((x) => jobIdOf(x) === draftId);
  if (!d) throw new IscError(`Draft ${draftId} not found`);
  return d;
}

/**
 * Asks Configuration Hub to prepare a draft from an upload or backup, and waits for it. The API's only
 * way to do this is a one-time CREATE_DRAFT scheduled action. On some tenants that action runs and
 * produces nothing, so a draft someone prepares by hand in Configuration Hub from the same upload
 * is picked up too, and so it is on a tenant whose licence leaves that action out (told at once). `onSlow` is called once if no draft has appeared after `slowAfterSeconds`.
 */
export async function createDraft(client: IscClient, backupId: string, name: string, sourceTenant?: string, timeoutSeconds = 1800,
  onSlow?: (why?: 'licence') => void, slowAfterSeconds = Number(process.env.ISCDM_DRAFT_SLOW_SECONDS ?? '120')): Promise<Job> {
  const api = client.api(ConfigurationHubApi);
  // Drafts that already exist for this upload count too (someone may have prepared one by hand already).
  const before = new Set((await listDrafts(client)).filter((x) => x.sourceBackupId !== backupId).map(jobIdOf));
  const startTime = new Date(Date.now() + 30_000).toISOString();
  const started = Date.now();
  let warned = false;
  await client.call('Config Hub CREATE_DRAFT scheduled action', () =>
    api.createScheduledActionV1({
      scheduledActionPayload: {
        jobType: 'CREATE_DRAFT',
        startTime,
        timeZoneId: 'UTC',
        content: { name, sourceBackupId: backupId, sourceTenant: sourceTenant ?? client.tenantName },
      } as any,
    })).catch((e: Error) => {
    if (!onSlow || !/licen[cs]e/i.test(e.message)) throw e;
    warned = true;
    onSlow('licence');
  });
  // Not a job SailPoint is running: the draft may need someone to prepare it by hand, so this wait keeps its limit.
  for (;;) {
    const d = (await listDrafts(client)).find((x) => !before.has(jobIdOf(x)) && x.sourceBackupId === backupId);
    if (d) {
      const state = String(d.status ?? '').toUpperCase();
      if (DONE.has(state)) return d;
      if (FAILED.has(state)) throw new HubJobFailed(`Draft from backup ${backupId}`, d, state);
    }
    if (!d && !warned && onSlow && Date.now() - started > slowAfterSeconds * 1000) {
      warned = true;
      onSlow();
    }
    if (Date.now() - started > timeoutSeconds * 1000) {
      throw new IscError(`No draft from upload ${name} appeared within ${Math.round(timeoutSeconds / 60)} minutes. `
        + 'Prepare one in Configuration Hub, then deploy again with its draft id. Nothing was deployed.');
    }
    await sleep(getPollSeconds());
  }
}

/**
 * Deploys a draft. Counted against the tenant's deploy allowance; `need` keeps room for more deploys than this one
 * (2 when a failed verification rolls back automatically, so the rollback isn't the one left waiting).
 */
export async function deploy(client: IscClient, draftId: string, timeoutSeconds = 3600, need = 1,
  o: { say?: (s: string) => void; onStarted?: (jobId: string) => void; followJobId?: string } = {}): Promise<Job> {
  const api = client.api(ConfigurationHubApi);
  // An earlier attempt started this deploy and stopped following it: follow the same job, don't deploy again.
  const id = o.followJobId ?? jobIdOf(await limitedCall(client, 'confighub_deploys', 'Config Hub deploy', () => api.createDeployV1({ deployRequest: { draftId } }), need) as Job);
  if (!o.followJobId) o.onStarted?.(id);
  const result = await waitFor(async () => (await client.call('Config Hub deploy status', () => api.getDeployV1({ id }))) as Job,
    `Configuration Hub deploy ${id}`, timeoutSeconds, id, o.say);
  return { ...result, jobId: result.jobId ?? id };
}

/**
 * Problems Configuration Hub recorded on a draft ("Has deploy issues", unresolved references).
 * Field names vary by API version, so any issue-like field holding a message, a non-empty list or
 * true is reported. Check against a real draft with a known issue on first use.
 */
export function draftIssues(draft: Job): string[] {
  const out: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) return node.forEach((v, i) => walk(v, `${path}[${i}]`));
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const p = path ? `${path}.${k}` : k;
      if (/issue|referenceError|deployError/i.test(k)) {
        if (v === true) out.push(p);
        else if (typeof v === 'string' && v.trim()) out.push(`${p}: ${v}`);
        else if (Array.isArray(v) && v.length) out.push(`${p}: ${v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('; ').slice(0, 400)}`);
        else if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) walk(v, p);
      } else if (v && typeof v === 'object') walk(v, p);
    }
  };
  walk(draft, '');
  return out;
}

/**
 * Asks Configuration Hub for a backup of the tenant, named `name`, and waits up to `timeoutSeconds` for it
 * to be listed. The API's only way is a one-time BACKUP scheduled action. Never throws: the result says
 * whether the backup was seen, so a deploy is never failed by it.
 */
export async function requestBackup(client: IscClient, name: string, timeoutSeconds = 180):
  Promise<{ name: string; status: 'COMPLETE' | 'REQUESTED' | 'FAILED'; id?: string; message?: string }> {
  const api = client.api(ConfigurationHubApi);
  try {
    await client.call('Config Hub BACKUP scheduled action', () =>
      api.createScheduledActionV1({
        scheduledActionPayload: { jobType: 'BACKUP', startTime: new Date(Date.now() + 15_000).toISOString(), timeZoneId: 'UTC', content: { name } } as any,
      }));
  } catch (e) {
    return { name, status: 'FAILED', message: (e as Error).message.slice(0, 300) };
  }
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (Date.now() < deadline) {
    try {
      const list = ((await client.call('Config Hub backups', () => api.listBackupsV1({} as any))) ?? []) as any[];
      const b = list.find((x) => x.name === name);
      if (b && DONE.has(String(b.status ?? '').toUpperCase())) return { name, status: 'COMPLETE', id: jobIdOf(b) };
      if (b && FAILED.has(String(b.status ?? '').toUpperCase())) return { name, status: 'FAILED', id: jobIdOf(b), message: String(b.status) };
    } catch { /* keep waiting */ }
    await sleep(getPollSeconds());
  }
  return { name, status: 'REQUESTED', message: `Not listed within ${timeoutSeconds} seconds; check Configuration Hub's Backups later.` };
}

/**
 * Every record the app puts in Configuration Hub's Uploads starts with this. Configuration Hub can't mark an upload
 * as read-only, so the name says it. Pruning only ever touches uploads whose names start with it.
 */
export const RECORD_PREFIX = 'RECORD ONLY - do not deploy: ';

/**
 * Keeps the newest `keep` of the app's records in Uploads and deletes older ones (0 = keep all). Never throws;
 * returns the names it deleted.
 */
export async function pruneRecords(client: IscClient, keep: number, prefix = RECORD_PREFIX): Promise<{ deleted: string[]; message?: string }> {
  if (!keep || keep < 1) return { deleted: [] };
  // A short prefix could match other people's uploads, so never prune on one.
  if (prefix.trim().length < 8) return { deleted: [], message: 'the record name start is too short to tidy safely' };
  const api = client.api(ConfigurationHubApi);
  try {
    const all = ((await client.call('Config Hub uploads', () => api.listUploadedConfigurationsV1({} as any))) ?? []) as any[];
    const ours = all
      .filter((u) => typeof u.name === 'string' && u.name.startsWith(prefix))
      .sort((a, b) => String(b.created ?? '').localeCompare(String(a.created ?? '')));
    const deleted: string[] = [];
    for (const u of ours.slice(keep)) {
      const id = jobIdOf(u);
      await client.call('Config Hub delete upload', () => api.deleteUploadedConfigurationV1({ id }));
      deleted.push(u.name);
    }
    return { deleted };
  } catch (e) {
    return { deleted: [], message: (e as Error).message.slice(0, 300) };
  }
}

/**
 * Uploads a bundle to Configuration Hub's Uploads as a record of what was deployed. Never throws: the result
 * says whether the upload finished, so a deploy is never failed by it.
 */
export async function recordUpload(client: IscClient, bundle: ExportDoc, name: string, timeoutSeconds = 180):
  Promise<{ name: string; status: 'COMPLETE' | 'FAILED' | 'SKIPPED'; id?: string; message?: string; until?: string }> {
  try {
    const id = await uploadBundle(client, bundle, name, timeoutSeconds);
    return { name, status: 'COMPLETE', id };
  } catch (e) {
    // The deploy itself is done; only the record is skipped, and it says why and until when.
    if (isRateLimitWait(e)) return { name, status: 'SKIPPED', message: `Not recorded: ${e.message}`, until: e.until.toISOString() };
    return { name, status: 'FAILED', message: (e as Error).message.slice(0, 300) };
  }
}
