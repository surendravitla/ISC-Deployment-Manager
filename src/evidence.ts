/**
 * Evidence export: copies a deployment's records (plan, approvals, deploy, verification, rollback, audit log,
 * report) to storage you keep, with a manifest of SHA-256 hashes so they can prove nothing was
 * changed afterwards.
 *
 * Destinations (policy.evidence):
 *   folder      a network share or a synced SharePoint/OneDrive folder
 *   azure_blob  container SAS URL in EVIDENCE_AZURE_SAS_URL (needs write + create permission)
 *   s3          bucket/prefix/region; credentials from AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN
 */
import { recordNote } from './policy';
import { zip } from './zip';
import { web } from './web';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { blankCredentials, isSealedName } from './sealed';
import { isAbsolute, join } from 'node:path';
import { Policy } from './policy';
import { Run, now } from './run';

export interface ManifestFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface Manifest {
  deployment: string;
  generatedAt: string;
  reason: string;
  files: ManifestFile[];
  /** SHA-256 of the file list (name and hash of every file), to check the manifest itself. */
  manifestHash: string;
  /** Where people can change the records themselves: said in the evidence. */
  note?: string;
}

export interface DestinationResult {
  destination: string;
  ok: boolean;
  location?: string;
  error?: string;
}

export interface EvidenceRecord {
  at: string;
  reason: string;
  manifestHash: string;
  files: number;
  results: DestinationResult[];
}

const MANIFEST = 'evidence-manifest.json';
/** Files that are working state rather than evidence. */
const SKIP = new Set([MANIFEST, 'evidence.json', 'plan-options.json']);

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/**
 * A file as it goes into evidence. Raw tenant exports are kept sealed in the run folder; evidence gets them readable,
 * with anything that looks like a credential blanked, so an auditor can read them and no credential leaves the app.
 */
export function evidenceBytes(run: Run, name: string): Buffer {
  if (!isSealedName(name)) return readFileSync(join(run.dir, name));
  return Buffer.from(`${JSON.stringify(blankCredentials(run.load(name)), null, 2)}\n`, 'utf8');
}

export function buildManifest(run: Run, reason: string): Manifest {
  const files: ManifestFile[] = readdirSync(run.dir)
    .filter((f) => !SKIP.has(f) && statSync(join(run.dir, f)).isFile())
    .sort()
    .map((name) => {
      const data = evidenceBytes(run, name);
      return { name, bytes: data.length, sha256: sha256(data) };
    });
  const manifestHash = sha256(files.map((f) => `${f.sha256}  ${f.name}`).join('\n'));
  const note = recordNote();
  return { deployment: run.id, generatedAt: now(), reason, files, manifestHash, ...(note ? { note } : {}) };
}

/**
 * The evidence of one deployment as a .zip: every file as it goes to evidence storage (raw exports readable with
 * credentials blanked) and the manifest of their SHA-256 hashes. Nothing is stored or sent anywhere.
 */
export function evidenceZip(run: Run, reason: string): { name: string; data: Buffer; files: number; manifestHash: string } {
  const m = buildManifest(run, reason);
  const entries = m.files.map((f) => ({ name: f.name, data: evidenceBytes(run, f.name) }));
  entries.push({ name: MANIFEST, data: Buffer.from(`${JSON.stringify(m, null, 2)}\n`, 'utf8') });
  return { name: `evidence-${run.id}.zip`, data: zip(entries), files: entries.length, manifestHash: m.manifestHash };
}

/** The evidence of several deployments in one .zip: a folder for each, and a list of them all for an auditor. */
export function evidenceOfMany(runs: Run[], rows: string[][], reason: string): { data: Buffer; files: number } {
  const cell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""');
  const entries = [{ name: 'deployments.csv', data: Buffer.from(`\ufeff${rows.map((r) => r.map((v) => `"${cell(v)}"`).join(',')).join('\r\n')}\r\n`, 'utf8') }];
  for (const run of runs) {
    const m = buildManifest(run, reason);
    for (const f of m.files) entries.push({ name: `${run.id}/${f.name}`, data: evidenceBytes(run, f.name) });
    entries.push({ name: `${run.id}/${MANIFEST}`, data: Buffer.from(`${JSON.stringify(m, null, 2)}\n`, 'utf8') });
  }
  return { data: zip(entries), files: entries.length };
}

/** Checks a run folder against its manifest. Returns the files that differ or are missing. */
export function checkManifest(run: Run): string[] {
  const m = run.load<Manifest | null>(MANIFEST, null);
  if (!m) return ['no manifest'];
  const bad: string[] = [];
  for (const f of m.files) {
    const p = join(run.dir, f.name);
    if (!existsSync(p)) bad.push(`${f.name} (missing)`);
    else if (sha256(evidenceBytes(run, f.name)) !== f.sha256) bad.push(`${f.name} (changed)`);
  }
  return bad;
}

const configured = (policy: Policy): boolean =>
  !!(policy.evidence?.folder || policy.evidence?.azure_blob || policy.evidence?.s3?.bucket);

export function evidenceConfigured(policy: Policy): string[] {
  const out: string[] = [];
  if (policy.evidence?.folder) out.push('folder');
  if (policy.evidence?.azure_blob) out.push(process.env.EVIDENCE_AZURE_SAS_URL ? 'Azure Blob' : 'Azure Blob (EVIDENCE_AZURE_SAS_URL not set)');
  if (policy.evidence?.s3?.bucket) out.push(process.env.AWS_ACCESS_KEY_ID ? 'S3' : 'S3 (AWS credentials not set)');
  return out;
}

// ------------------------------------------------------------------------------- destinations

/** Why a folder can't take evidence, or null. A web address would otherwise become a folder of that name on the server. */
export function evidenceFolderProblem(folder: string): string | null {
  const f = folder.trim();
  if (/^[a-z][a-z0-9+.-]+:\/?\/?/i.test(f) && !/^[a-z]:[\\/]/i.test(f)) return 'Evidence folder: a web address, such as a SharePoint or OneDrive link, can\'t be used here. Give a folder on the computer that runs the app: a network share, or a SharePoint or OneDrive folder that is synced to it.';
  if (!isAbsolute(f)) return `Evidence folder: give the full path as the computer that runs the app sees it, for example ${process.platform === 'win32' ? '\\\\server\\share\\evidence' : '/mnt/evidence. A Windows share has to be mounted there first'}.`;
  return null;
}

function toFolder(run: Run, folder: string, names: string[]): DestinationResult {
  const wrong = evidenceFolderProblem(folder);
  if (wrong) return { destination: 'folder', ok: false, error: wrong };
  const dest = join(folder, run.id);
  try {
    mkdirSync(dest, { recursive: true });
    for (const n of names) writeFileSync(join(dest, n), evidenceBytes(run, n));
    return { destination: 'folder', ok: true, location: dest };
  } catch (e) {
    return { destination: 'folder', ok: false, error: (e as Error).message.slice(0, 300) };
  }
}

async function toAzure(run: Run, names: string[]): Promise<DestinationResult> {
  const sas = process.env.EVIDENCE_AZURE_SAS_URL;
  if (!sas) return { destination: 'azure_blob', ok: false, error: 'EVIDENCE_AZURE_SAS_URL is not set.' };
  try {
    const u = new URL(sas);
    const base = `${u.origin}${u.pathname.replace(/\/$/, '')}`;
    for (const n of names) {
      const url = `${base}/${encodeURIComponent(run.id)}/${encodeURIComponent(n)}${u.search}`;
      const r = await web(url, {
        method: 'PUT', body: evidenceBytes(run, n),
        headers: { 'x-ms-blob-type': 'BlockBlob', 'x-ms-version': '2021-12-02', 'Content-Type': 'application/octet-stream' },
      });
      if (!r.ok) throw new Error(`${n}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    }
    return { destination: 'azure_blob', ok: true, location: `${base}/${run.id}/` };
  } catch (e) {
    return { destination: 'azure_blob', ok: false, error: (e as Error).message.slice(0, 300) };
  }
}

/** AWS Signature Version 4 for a single-object PUT. */
function signS3(method: string, url: URL, body: Buffer, region: string, key: string, secret: string, token?: string): Record<string, string> {
  const amz = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amz.slice(0, 8);
  const payload = sha256(body);
  const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payload, 'x-amz-date': amz };
  if (token) headers['x-amz-security-token'] = token;
  const names = Object.keys(headers).sort();
  const canonical = [method, url.pathname, url.searchParams.toString(), ...names.map((h) => `${h}:${headers[h]}`), '', names.join(';'), payload].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, sha256(canonical)].join('\n');
  const hmac = (k: Buffer | string, d: string) => createHmac('sha256', k).update(d).digest();
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request');
  const sig = createHmac('sha256', kSigning).update(toSign).digest('hex');
  const out: Record<string, string> = { ...headers, Authorization: `AWS4-HMAC-SHA256 Credential=${key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` };
  delete out.host;
  return out;
}

async function toS3(run: Run, s3: NonNullable<Policy['evidence']['s3']>, names: string[]): Promise<DestinationResult> {
  const key = process.env.AWS_ACCESS_KEY_ID;
  const secret = process.env.AWS_SECRET_ACCESS_KEY;
  if (!key || !secret) return { destination: 's3', ok: false, error: 'AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are not set.' };
  const region = s3.region || process.env.AWS_REGION || 'us-east-1';
  const endpoint = process.env.EVIDENCE_S3_ENDPOINT || `https://${s3.bucket}.s3.${region}.amazonaws.com`;
  const prefix = (s3.prefix ?? '').replace(/^\/+/, '').replace(/([^/])$/, '$1/');
  try {
    for (const n of names) {
      const objectKey = `${prefix}${run.id}/${n}`.split('/').map(encodeURIComponent).join('/');
      const url = new URL(`${endpoint.replace(/\/$/, '')}/${objectKey}`);
      const body = evidenceBytes(run, n);
      const r = await web(url, { method: 'PUT', body, headers: signS3('PUT', url, body, region, key, secret, process.env.AWS_SESSION_TOKEN) });
      if (!r.ok) throw new Error(`${n}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    }
    return { destination: 's3', ok: true, location: `s3://${s3.bucket}/${prefix}${run.id}/` };
  } catch (e) {
    return { destination: 's3', ok: false, error: (e as Error).message.slice(0, 300) };
  }
}

/** Writes the manifest and copies the evidence to every configured destination. Never throws. */
export async function exportEvidence(run: Run, policy: Policy, actor: string, reason: string): Promise<EvidenceRecord | null> {
  if (!configured(policy)) return null;
  // Audited first, so the exported audit log includes this export; results go to evidence.json.
  run.audit('evidence-exported', actor, { reason, destinations: evidenceConfigured(policy) });
  const m = buildManifest(run, reason);
  run.save(MANIFEST, m);
  const names = [...m.files.map((f) => f.name), MANIFEST];
  const results: DestinationResult[] = [];
  if (policy.evidence.folder) results.push(toFolder(run, policy.evidence.folder, names));
  if (policy.evidence.azure_blob) results.push(await toAzure(run, names));
  if (policy.evidence.s3?.bucket) results.push(await toS3(run, policy.evidence.s3, names));
  const rec: EvidenceRecord = { at: now(), reason, manifestHash: m.manifestHash, files: names.length, results };
  const history = run.load<EvidenceRecord[]>('evidence.json', []);
  history.push(rec);
  run.save('evidence.json', history);
  return rec;
}
