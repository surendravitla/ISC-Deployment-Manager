/**
 * Applies configuration with SailPoint's SP-Config import API (POST /sp-config/v1/import), the
 * supported way to import configuration objects programmatically. Unlike Configuration Hub, it needs
 * no draft: the import runs straight away, resolves references by name, and (unless told not to)
 * backs up the target's configuration before importing. With preview it only reports what would
 * happen and changes nothing, which the plan uses to have SailPoint itself check references.
 */
import { File as NodeFile } from 'node:buffer';
import { SPConfigApi } from 'sailpoint-api-client';
import { IscClient, IscError, getPollSeconds, jobPoller, sleep } from './client';
import { ExportDoc, withoutRunState } from './spconfig';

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
  const details = m?.details && Object.keys(m.details).length ? ` (${JSON.stringify(m.details).slice(0, 300)})` : '';
  return `${m?.text ?? m?.key ?? JSON.stringify(m)}${details}`;
}

export async function importConfig(client: IscClient, doc: ExportDoc, o: {
  preview?: boolean; name?: string; timeoutSeconds?: number;
  say?: (s: string) => void; onStarted?: (jobId: string) => void; followJobId?: string;
} = {}): Promise<ImportOutcome> {
  const api = client.api(SPConfigApi);
  const preview = o.preview === true;
  // Never carry one tenant's aggregation bookmarks or counts into another (see isRunState).
  const body = JSON.stringify({ ...doc, objects: doc.objects.map((it) => (it.object ? { ...it, object: withoutRunState(it.object) } : it)) });
  const file = new NodeFile([body], `${o.name ?? 'iscdm-import'}.json`, { type: 'application/json' }) as unknown as File;
  // An earlier attempt started this import and stopped following it: follow the same job, don't import again.
  const started: any = o.followJobId ? { jobId: o.followJobId } : await client.call(`SP-Config import${preview ? ' preview' : ''}`, () =>
    // No "options" part: some tenants answer HTTP 500 to a preview that carries {excludeBackup: true}. Previews make
    // no backup anyway, and real imports keep SailPoint's default (back up first), which rollback relies on.
    api.importSpConfigV1({ data: file, preview }));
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
