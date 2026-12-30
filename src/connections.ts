/**
 * Connections and secrets entered on the Settings screen: SailPoint API clients, email, Teams, Slack, webhook,
 * ServiceNow, Jira and the evidence stores.
 *
 * - Stored encrypted (AES-256-GCM) in `connections.enc.json` in the data folder. The key comes from
 *   ISCDM_SECRETS_KEY (32 bytes, base64; set it from a secret manager in production) or, when that isn't set,
 *   from `connections.key`, made once beside the store with owner-only permissions.
 * - Secrets are write-only: the screen can set, replace or remove one, but no API ever returns a secret's value,
 *   only whether it is set, where from, when and by whom.
 * - Values entered on the screen take precedence over the server's environment (.env); removing one falls back
 *   to the environment value, if any. They are applied to the running process at once, so nothing restarts.
 * - Every change is written to settings-audit.jsonl without the value.
 */
import { makeDir } from './shared';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface ConnectionField {
  key: string;
  label: string;
  secret: boolean;
  hint?: string;
  /** Shown as a choice of these values (non-secret fields only). */
  choices?: string[];
}

export interface ConnectionGroup {
  id: string;
  label: string;
  hint?: string;
  fields: ConnectionField[];
}

const sailpoint = (prefix: string): ConnectionField[] => [
  { key: `${prefix}_TENANT`, label: 'Tenant name', secret: false, hint: 'e.g. acme-sb (the part before .identitynow.com)' },
  { key: `${prefix}_BASE_URL`, label: 'API address', secret: false, hint: 'Only if it isn\'t https://<tenant>.api.identitynow.com' },
  { key: `${prefix}_CLIENT_ID`, label: 'Client ID', secret: false },
  { key: `${prefix}_CLIENT_SECRET`, label: 'Client secret', secret: true },
];

/** The fixed connection groups, plus one SailPoint group per extra stage of the deployment path. */
export function connectionGroups(stages: { name: string; target_prefix: string }[] = []): ConnectionGroup[] {
  const groups: ConnectionGroup[] = [
    { id: 'src', label: 'SailPoint sandbox (source)', hint: 'The API client the app reads the sandbox with. It only needs read access.', fields: sailpoint('ISC_SRC') },
    { id: 'dst', label: 'SailPoint target', hint: 'The API client the app plans, deploys and verifies with.', fields: sailpoint('ISC_DST') },
  ];
  for (const s of stages) {
    if (!/^ISC_[A-Z0-9_]+$/.test(s.target_prefix) || ['ISC_SRC', 'ISC_DST'].includes(s.target_prefix)) continue;
    groups.push({ id: `stage-${s.target_prefix}`, label: `SailPoint stage: ${s.name}`, fields: sailpoint(s.target_prefix) });
  }
  groups.push(
    {
      id: 'email', label: 'Email', fields: [
        { key: 'SMTP_HOST', label: 'Mail server', secret: false },
        { key: 'SMTP_PORT', label: 'Port', secret: false, hint: '587 unless your mail server says otherwise' },
        { key: 'SMTP_SECURE', label: 'TLS from the start', secret: false, choices: ['false', 'true'], hint: 'true for port 465' },
        { key: 'SMTP_USER', label: 'User', secret: false },
        { key: 'SMTP_PASSWORD', label: 'Password', secret: true },
        { key: 'SMTP_FROM', label: 'From address', secret: false, hint: 'e.g. Deployments <deployments@acme.com>. It has to be an address your mail server lets this user send from.' },
      ],
    },
    { id: 'teams', label: 'Microsoft Teams', fields: [{ key: 'TEAMS_WEBHOOK_URL', label: 'Workflows webhook address', secret: true }] },
    { id: 'slack', label: 'Slack', fields: [{ key: 'SLACK_WEBHOOK_URL', label: 'Incoming webhook address', secret: true }] },
    {
      id: 'webhook', label: 'Your own webhook', fields: [
        { key: 'WEBHOOK_URL', label: 'Address', secret: true },
        { key: 'WEBHOOK_SECRET', label: 'Signing secret', secret: true, hint: 'Messages are signed with it (X-ISCDM-Signature)' },
      ],
    },
    {
      id: 'servicenow', label: 'ServiceNow', hint: 'A user and password, or a token.', fields: [
        { key: 'SN_INSTANCE', label: 'Instance address', secret: false, hint: 'e.g. https://acme.service-now.com' },
        { key: 'SN_USER', label: 'User', secret: false },
        { key: 'SN_PASSWORD', label: 'Password', secret: true },
        { key: 'SN_TOKEN', label: 'Token', secret: true },
      ],
    },
    {
      id: 'jira', label: 'Jira', hint: 'Cloud: email and API token. Server or Data Center: a personal access token.', fields: [
        { key: 'JIRA_BASE_URL', label: 'Address', secret: false, hint: 'e.g. https://acme.atlassian.net' },
        { key: 'JIRA_USER', label: 'Email', secret: false },
        { key: 'JIRA_TOKEN', label: 'API token', secret: true },
        { key: 'JIRA_PAT', label: 'Personal access token', secret: true },
      ],
    },
    {
      id: 'git', label: 'Git repository', hint: 'Where deployments from Git are read from and exports are pushed to. The token needs to read the repository, and to write to it only if exports are pushed.', fields: [
        { key: 'ISCDM_GIT_URL', label: 'Address', secret: false, hint: 'e.g. https://github.com/acme/isc-config' },
        { key: 'ISCDM_GIT_TOKEN', label: 'Access token', secret: true, hint: 'A token for this one repository' },
      ],
    },
    {
      id: 'evidence', label: 'Evidence storage', fields: [
        { key: 'EVIDENCE_AZURE_SAS_URL', label: 'Azure container SAS address', secret: true },
        { key: 'AWS_ACCESS_KEY_ID', label: 'AWS access key ID', secret: false },
        { key: 'AWS_SECRET_ACCESS_KEY', label: 'AWS secret access key', secret: true },
        { key: 'AWS_SESSION_TOKEN', label: 'AWS session token', secret: true, hint: 'Only for temporary credentials' },
        { key: 'AWS_REGION', label: 'AWS region', secret: false },
        { key: 'EVIDENCE_S3_ENDPOINT', label: 'S3-compatible endpoint', secret: false, hint: 'Only for storage other than AWS' },
      ],
    },
    {
      id: 'siem-splunk', label: 'Security log: Splunk', hint: 'Who planned, approved, deployed and changed settings is sent on within five minutes, through the HTTP Event Collector.', fields: [
        { key: 'SIEM_SPLUNK_URL', label: 'Address', secret: false, hint: 'e.g. https://http-inputs-acme.splunkcloud.com or https://splunk.acme.com:8088' },
        { key: 'SIEM_SPLUNK_TOKEN', label: 'Collector token', secret: true },
        { key: 'SIEM_SPLUNK_INDEX', label: 'Index', secret: false, hint: 'Empty: the index the token is set to' },
      ],
    },
    {
      id: 'siem-sentinel', label: 'Security log: Microsoft Sentinel', hint: 'The same records, through a data collection rule of your Log Analytics workspace. The app registration needs the role Monitoring Metrics Publisher on the rule.', fields: [
        { key: 'SIEM_SENTINEL_ENDPOINT', label: 'Logs ingestion address', secret: false, hint: 'e.g. https://acme-logs-abcd.eastus-1.ingest.monitor.azure.com' },
        { key: 'SIEM_SENTINEL_RULE', label: 'Rule ID', secret: false, hint: 'The immutable ID of the data collection rule, dcr-...' },
        { key: 'SIEM_SENTINEL_STREAM', label: 'Stream', secret: false, hint: 'e.g. Custom-IscDeployments_CL' },
        { key: 'SIEM_SENTINEL_TENANT', label: 'Entra tenant ID', secret: false },
        { key: 'SIEM_SENTINEL_CLIENT_ID', label: 'Client ID', secret: false },
        { key: 'SIEM_SENTINEL_CLIENT_SECRET', label: 'Client secret', secret: true },
      ],
    },
    {
      id: 'siem-syslog', label: 'Security log: syslog', hint: 'The same records for any other product that takes syslog (RFC 5424).', fields: [
        { key: 'SIEM_SYSLOG_HOST', label: 'Server', secret: false, hint: 'e.g. logs.acme.com:6514' },
        { key: 'SIEM_SYSLOG_PROTOCOL', label: 'Sent over', secret: false, choices: ['tls', 'tcp', 'udp'], hint: 'tls unless chosen otherwise. With tcp and udp the records travel unencrypted' },
      ],
    },
  );
  return groups;
}

export interface FieldState {
  key: string;
  /** Set anywhere (on the screen or in the server's environment). */
  set: boolean;
  /** Where the value in use comes from. */
  source: 'screen' | 'server' | null;
  /** Non-secret fields only: the value in use. Never present for secrets. */
  value?: string;
  setAt?: string;
  setBy?: string;
}

interface Stored { iv: string; tag: string; data: string; at: string; by: string }
type Store = Record<string, Stored>;

/** The process environment as it was before any stored value was applied (the .env fallback). */
const original: Record<string, string | undefined> = {};
let appliedFrom: { path: string; mtime: number } | null = null;

const storePath = (dataDir: string) => join(dataDir, 'connections.enc.json');
const auditPath = (dataDir: string) => join(dataDir, 'settings-audit.jsonl');

/** The data folder's secret key: encrypts saved connections and signs tenant observations. */
export function secretsKey(dataDir: string): Buffer {
  const fromEnv = process.env.ISCDM_SECRETS_KEY;
  if (fromEnv) {
    const k = Buffer.from(fromEnv, 'base64');
    if (k.length !== 32) throw new Error('ISCDM_SECRETS_KEY must be 32 bytes, base64-encoded.');
    return k;
  }
  const file = join(dataDir, 'connections.key');
  if (!existsSync(file)) {
    makeDir(dataDir);
    writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
  }
  try { chmodSync(file, 0o600); } catch { /* Windows: permissions come from the folder */ }
  const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
  if (key.length !== 32) {
    throw Object.assign(new Error(`The key file ${file} is damaged. Without it the saved connections and the exports of earlier deployments can't be read. Put the file back from a backup of this folder. Nothing in a tenant was changed by this.`), { status: 503 });
  }
  return key;
}

function readStore(dataDir: string): Store {
  const p = storePath(dataDir);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {};
}

function writeStore(dataDir: string, s: Store): void {
  makeDir(dataDir);
  const p = storePath(dataDir);
  writeFileSync(`${p}.saving`, JSON.stringify(s, null, 2), { mode: 0o600 });
  renameSync(`${p}.saving`, p);
}

export function encrypt(k: Buffer, value: string, bytes: Buffer = Buffer.from(value, 'utf8')): Pick<Stored, 'iv' | 'tag' | 'data'> {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  const data = Buffer.concat([c.update(bytes), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function decrypt(k: Buffer, s: Pick<Stored, 'iv' | 'tag' | 'data'>): string {
  const d = createDecipheriv('aes-256-gcm', k, Buffer.from(s.iv, 'base64'));
  d.setAuthTag(Buffer.from(s.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8');
}

function remember(name: string): void {
  if (!(name in original)) original[name] = process.env[name];
}

/**
 * Puts the stored values into this process's environment (where the app reads them). Cheap to call often:
 * it only rereads the store when the file changed.
 */
export function applyConnections(dataDir: string, force = false): void {
  const p = storePath(dataDir);
  const mtime = existsSync(p) ? statSync(p).mtimeMs : 0;
  if (!force && appliedFrom && appliedFrom.path === p && appliedFrom.mtime === mtime) return;
  const s = readStore(dataDir);
  // Names set earlier but no longer stored go back to their environment values.
  for (const name of Object.keys(original)) {
    if (s[name]) continue;
    if (original[name] === undefined) delete process.env[name];
    else process.env[name] = original[name];
  }
  if (Object.keys(s).length) {
    const k = secretsKey(dataDir);
    for (const [name, v] of Object.entries(s)) {
      remember(name);
      try {
        process.env[name] = decrypt(k, v);
      } catch {
        // A store made with another key can't be read; the environment value stays in use.
      }
    }
  }
  appliedFrom = { path: p, mtime };
}

/** What the screen may show: for each field, whether it's set and where from; values only for non-secrets. */
export function connectionStates(dataDir: string, groups: ConnectionGroup[]): Record<string, FieldState> {
  applyConnections(dataDir);
  const s = readStore(dataDir);
  const out: Record<string, FieldState> = {};
  for (const g of groups) {
    for (const f of g.fields) {
      const onScreen = !!s[f.key];
      // Before a name is first stored, the process environment is still its server value.
      const serverValue = f.key in original ? original[f.key] : process.env[f.key];
      const inServer = !onScreen && !!serverValue;
      const st: FieldState = { key: f.key, set: onScreen || inServer, source: onScreen ? 'screen' : inServer ? 'server' : null };
      if (onScreen) {
        st.setAt = s[f.key].at;
        st.setBy = s[f.key].by;
      }
      if (!f.secret && st.set) st.value = process.env[f.key] ?? '';
      out[f.key] = st;
    }
  }
  return out;
}

export interface ConnectionChange {
  key: string;
  /** A new value; empty string or null removes the value entered on the screen. */
  value: string | null;
}

/** Validates, encrypts and stores changes; returns the names changed. Values never reach the audit. */
export function saveConnections(dataDir: string, groups: ConnectionGroup[], changes: ConnectionChange[], by: string): { changed: string[]; problems: string[] } {
  const fields = new Map(groups.flatMap((g) => g.fields.map((f) => [f.key, f] as const)));
  const problems: string[] = [];
  for (const c of changes) {
    const f = fields.get(c.key);
    if (!f) { problems.push(`"${c.key}" isn't a connection setting.`); continue; }
    const v = c.value ?? '';
    if (v.length > 4096) problems.push(`${f.label} is too long.`);
    if (/[\r\n]/.test(v)) problems.push(`${f.label} can't contain line breaks.`);
    if (f.choices && v && !f.choices.includes(v)) problems.push(`${f.label} must be one of: ${f.choices.join(', ')}.`);
    if (/(_URL|_INSTANCE)$/.test(f.key) && v && !/^https:\/\/[^\s]+$/i.test(v)) problems.push(`${f.label} must start with https://.`);
    if (f.key === 'SMTP_PORT' && v && !/^\d{1,5}$/.test(v)) problems.push('Port must be a number.');
  }
  if (problems.length) return { changed: [], problems };
  const s = readStore(dataDir);
  const k = secretsKey(dataDir);
  const at = new Date().toISOString();
  const changed: string[] = [];
  const audit: { key: string; change: 'set' | 'removed'; secret: boolean }[] = [];
  for (const c of changes) {
    const f = fields.get(c.key)!;
    const v = (c.value ?? '').trim();
    if (!v) {
      if (!s[c.key]) continue;
      delete s[c.key];
      audit.push({ key: c.key, change: 'removed', secret: f.secret });
    } else {
      if (s[c.key] && decrypt(k, s[c.key]) === v) continue;
      remember(c.key);
      s[c.key] = { ...encrypt(k, v), at, by };
      audit.push({ key: c.key, change: 'set', secret: f.secret });
    }
    changed.push(c.key);
  }
  if (!changed.length) return { changed, problems };
  writeStore(dataDir, s);
  applyConnections(dataDir, true);
  makeDir(dirname(auditPath(dataDir)));
  appendFileSync(auditPath(dataDir), JSON.stringify({ at, by, sections: ['connections'], changes: { connections: audit } }) + '\n');
  return { changed, problems };
}
