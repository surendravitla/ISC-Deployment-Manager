/**
 * Applies configuration with SailPoint's SP-Config import API (POST /sp-config/v1/import), the
 * supported way to import configuration objects programmatically. Unlike Configuration Hub, it needs
 * no draft: the import runs straight away, resolves references by name, and (unless told not to)
 * backs up the target's configuration before importing. With preview it only reports what would
 * happen and changes nothing, which the plan uses to have SailPoint itself check references.
 */
import { withReasons } from './refusals';
import { plainBig } from './bignumbers';
import { File as NodeFile } from 'node:buffer';
import { SPConfigApi } from 'sailpoint-api-client';
import { IscClient, IscError, getPollSeconds, jobPoller, sleep } from './client';
import { plainItem } from './gitfiles';
import { BUSY_IDENTITIES, OTHER_IMPORT, noteWait } from './slowdown';
import { reserve } from './ratelimit';
import { ExportDoc, keyOf, withoutRunState } from './spconfig';

export interface ImportMessage {
  type: string;
  level: 'error' | 'warning' | 'info';
  text: string;
}

export interface ImportOutcome {
  jobId: string;
  status: string;
  preview: boolean;
  /** SP-Config export job holding the target's configuration from just before the import. */
  backupJobId?: string;
  imported: string[];
  /** Preview only: TYPE::name of objects SailPoint says it would import. */
  wouldImport: string[];
  /** Object types the results mention at all. */
  types: string[];
  errors: ImportMessage[];
  warnings: ImportMessage[];
  infos: ImportMessage[];
}

const FINISHED = new Set(['COMPLETE', 'FAILED', 'CANCELLED']);

/**
 * The object types SailPoint's SP-Config import API can import (SailPoint docs, "SaaS configuration", Supported
 * objects). It skips every other type without an error, so those have to go through Configuration Hub.
 */
export const SPCONFIG_IMPORTABLE = new Set(['CONNECTOR_RULE', 'IDENTITY_OBJECT_CONFIG', 'IDENTITY_PROFILE', 'RULE', 'SOURCE', 'TRANSFORM', 'TRIGGER_SUBSCRIPTION']);

function messageText(m: any): string {
  // The reason is often only in the detail: "An error occurred while importing ..." says nothing by itself.
  const more = m?.details ?? m?.detail;
  const said = typeof more?.exceptionMessage === 'string' ? more.exceptionMessage : typeof more === 'string' ? more : more && Object.keys(more).length ? JSON.stringify(more) : '';
  const details = said ? ` (${said.slice(0, 300)})` : '';
  return `${m?.text ?? m?.key ?? JSON.stringify(m)}${details}`;
}

/**
 * SailPoint takes no new or changed identity profile while it is still working through identities, for example just
 * after a deploy of many roles: "The system cannot "Create Identity Profile" while Identity Tasks are in progress".
 * That passes by itself, so the import waits and is sent again, without what already went in.
 */
const BUSY = /while identity tasks? (is|are) in progress/i;
/** About two and a half hours: a tenant with many people can need that long after new identity profiles. */
const BUSY_TRIES = 120;

/** SailPoint runs one import at a time on a tenant: another deployment, a pipeline or somebody in the console has one running. */
export const isOtherImport = (e: unknown): boolean => /another import is in progress/i.test(String((e as Error)?.message ?? ''));
const otherImportSeconds = () => Math.min(20, getPollSeconds() * 10);
/** How often an import is offered again while another one runs: about an hour, and ten minutes for a preview. */
const OTHER_TRIES = 180, OTHER_PREVIEW_TRIES = 30;

/** Waits for the other import once. */
export async function waitForOtherImport(client: IscClient, say?: (s: string) => void): Promise<void> {
  const seconds = otherImportSeconds();
  say?.(`Another import is running on ${client.tenantName}, and SailPoint takes one at a time; trying again in ${seconds} seconds`);
  noteWait({ seconds, tenant: client.tenantName, what: OTHER_IMPORT });
  await sleep(seconds);
}

export async function importConfig(client: IscClient, doc: ExportDoc, o: ImportOptions = {}): Promise<ImportOutcome> {
  let out = await importOnce(client, doc, o);
  const imported = new Set(out.imported);
  for (let i = 0; i < BUSY_TRIES && !out.preview && out.errors.length && out.errors.every((e) => BUSY.test(e.text)); i++) {
    const seconds = Math.min(i < 20 ? 30 : 60, getPollSeconds() * (i < 20 ? 10 : 20));
    o.say?.(`${client.tenantName} is working through identities and takes no identity profile until that is done; trying again in ${seconds} seconds`);
    noteWait({ seconds, tenant: client.tenantName, what: BUSY_IDENTITIES });
    await sleep(seconds);
    const rest = doc.objects.filter((it) => !imported.has(keyOf(it)));
    out = await importOnce(client, { ...doc, objects: rest }, { ...o, followJobId: undefined });
    for (const k of out.imported) imported.add(k);
  }
  out.imported = [...imported];
  out.errors = await withReasons(client, out.errors, doc.objects);
  return out;
}

interface ImportOptions {
  preview?: boolean; name?: string; timeoutSeconds?: number;
  say?: (s: string) => void; onStarted?: (jobId: string) => void; followJobId?: string;
  /** Another import running: say so instead of waiting, because the caller has to look at the tenant again first. */
  otherImport?: 'throw';
}

const RULE_IMPORT = 'call:POST /connector-rules/v1/import';

async function importOnce(client: IscClient, doc: ExportDoc, o: ImportOptions = {}): Promise<ImportOutcome> {
  const api = client.api(SPConfigApi);
  const preview = o.preview === true;
  // Never carry one tenant's aggregation bookmarks or counts into another (see isRunState).
  const { git: _origin, replaceSecrets: _replace, workflowState: _state, ...sent } = doc as ExportDoc & { git?: unknown; replaceSecrets?: unknown; workflowState?: unknown };
  const body = plainBig(JSON.stringify({ ...sent, objects: doc.objects.map((x) => { const it = plainItem(x); return it.object ? { ...it, object: withoutRunState(it.object) } : it; }) }));
  const file = new NodeFile([body], `${o.name ?? 'iscdm-import'}.json`, { type: 'application/json' }) as unknown as File;
  // An earlier attempt started this import and stopped following it: follow the same job, don't import again.
  // An import with connector rules in it uses SailPoint's own call for importing them, which has an allowance.
  if (!preview && !o.followJobId && doc.objects.some((x) => keyOf(x).startsWith('CONNECTOR_RULE::'))) await reserve(client.tenantName, RULE_IMPORT);
  const start = () => client.call(`SP-Config import${preview ? ' preview' : ''}`, () =>
    // No "options" part: some tenants answer HTTP 500 to a preview that carries {excludeBackup: true}. Previews make
    // no backup anyway, and real imports keep SailPoint's default (back up first), which rollback relies on.
    api.importSpConfigV1({ data: file, preview }));
  let started: any = o.followJobId ? { jobId: o.followJobId } : null;
  for (let i = 0; !started; i++) {
    try { started = await start(); } catch (e) {
      if (!isOtherImport(e) || o.otherImport === 'throw' || i >= (preview ? OTHER_PREVIEW_TRIES : OTHER_TRIES)) throw e;
      await waitForOtherImport(client, o.say);
    }
  }
  const jobId = String(started?.jobId ?? started?.id ?? '');
  if (!jobId) throw new IscError(`SP-Config import did not return a job id: ${JSON.stringify(started).slice(0, 300)}`);
  if (!o.followJobId) o.onStarted?.(jobId);

  const poll = jobPoller(`SP-Config import${preview ? ' preview' : ''} ${jobId}`, jobId, o.timeoutSeconds ?? 1800, o.say);
  let status: any;
  for (;;) {
    status = await client.call('SP-Config import status', () => api.getSpConfigImportStatusV1({ id: jobId }));
    const s = String(status?.status ?? '').toUpperCase();
    if (FINISHED.has(s)) break;
    await poll.wait();
  }
  const state = String(status.status).toUpperCase();
  const out: ImportOutcome = { jobId, status: state, preview, imported: [], wouldImport: [], types: [], errors: [], warnings: [], infos: [] };
  if (state === 'COMPLETE' || state === 'FAILED') {
    let results: any = null;
    try {
      results = await client.call('SP-Config import results', () => api.getSpConfigImportV1({ id: jobId }));
    } catch (e) {
      if (state === 'COMPLETE') throw e;
    }
    out.backupJobId = results?.exportJobId;
    for (const [type, r] of Object.entries<any>(results?.results ?? {})) {
      out.types.push(type);
      for (const m of r?.errors ?? []) out.errors.push({ type, level: 'error', text: messageText(m) });
      for (const m of r?.warnings ?? []) out.warnings.push({ type, level: 'warning', text: messageText(m) });
      for (const m of r?.infos ?? []) {
        out.infos.push({ type, level: 'info', text: messageText(m) });
        // e.g. {key: IMPORT_PREVIEW, text: "Object to be imported: [<id>, <name>]"}
        const hit = String(m?.text ?? '').match(/Object to be imported:\s*\[[^,\]]*,\s*(.+)\]\s*$/);
        if (hit) out.wouldImport.push(`${type}::${hit[1].trim()}`);
      }
      for (const it of r?.importedObjects ?? []) {
        const k = `${it.type ?? type}::${it.name ?? it.id}`;
        if (preview) out.wouldImport.push(k);
        else out.imported.push(k);
      }
    }
  }
  if (state === 'FAILED' && !out.errors.length) out.errors.push({ type: 'IMPORT', level: 'error', text: String(status.message ?? 'Import failed') });
  return out;
}
