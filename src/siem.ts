/**
 * The records of who did what, sent on to a security log: Splunk, Microsoft Sentinel or a syslog server (Settings, Connections).
 * Every line of a deployment's activity and of the settings history is sent once, in order, from the moment the connection is set.
 * Each record carries the SHA-256 of its line, that of the line before it, and a running number, so a line that is changed, taken out
 * or never sent shows on the other side, where nobody who runs the app can change it.
 */
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { connect as plain } from 'node:net';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { connect as secure } from 'node:tls';
import { makeDir, writeAtomic } from './shared';
import { readText } from './text';
import { web } from './web';

export type SiemKind = 'splunk' | 'sentinel' | 'syslog';
export const SIEM_NAMES: Record<SiemKind, string> = { splunk: 'Splunk', sentinel: 'Microsoft Sentinel', syslog: 'the syslog server' };

export interface SiemRecord { at: string; event: string; actor: string; deployment: string; number: number; hash: string; before: string; details: Record<string, unknown> }
interface Cursor { from: string; number: number; chain: string; files: Record<string, number>; sentAt?: string; error?: string }

const env = (k: string): string => (process.env[k] ?? '').trim();
const APP = 'isc-deployment-manager';
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Which of them have everything they need. */
export function siemsSet(): SiemKind[] {
  return [
    ...(env('SIEM_SPLUNK_URL') && env('SIEM_SPLUNK_TOKEN') ? ['splunk' as const] : []),
    ...(['SIEM_SENTINEL_ENDPOINT', 'SIEM_SENTINEL_RULE', 'SIEM_SENTINEL_STREAM', 'SIEM_SENTINEL_TENANT', 'SIEM_SENTINEL_CLIENT_ID', 'SIEM_SENTINEL_CLIENT_SECRET'].every(env) ? ['sentinel' as const] : []),
    ...(env('SIEM_SYSLOG_HOST') ? ['syslog' as const] : []),
  ];
}

async function answered(r: Response, who: string): Promise<void> {
  if (r.ok) return;
  throw new Error(`${who} answered HTTP ${r.status}${r.status === 401 || r.status === 403 ? ': it doesn\'t accept the token or client' : ''}: ${(await r.text().catch(() => '')).slice(0, 200)}`);
}

async function toSplunk(records: SiemRecord[]): Promise<void> {
  const url = `${env('SIEM_SPLUNK_URL').replace(/\/+$/, '').replace(/\/services\/collector.*$/, '')}/services/collector/event`;
  const body = records.map((r) => JSON.stringify({ time: Date.parse(r.at) / 1000, host: hostname(), source: APP, sourcetype: 'isc:deployment:audit', ...(env('SIEM_SPLUNK_INDEX') ? { index: env('SIEM_SPLUNK_INDEX') } : {}), event: r })).join('\n');
  await answered(await web(url, { method: 'POST', redirect: 'error', headers: { Authorization: `Splunk ${env('SIEM_SPLUNK_TOKEN')}`, 'Content-Type': 'application/json' }, body }), 'Splunk');
}

async function toSentinel(records: SiemRecord[]): Promise<void> {
  const login = env('SIEM_SENTINEL_LOGIN') || 'https://login.microsoftonline.com';
  const t = await web(`${login}/${encodeURIComponent(env('SIEM_SENTINEL_TENANT'))}/oauth2/v2.0/token`, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env('SIEM_SENTINEL_CLIENT_ID'), client_secret: env('SIEM_SENTINEL_CLIENT_SECRET'), scope: 'https://monitor.azure.com/.default' }).toString() });
  await answered(t, 'Microsoft Entra');
  const token = ((await t.json()) as { access_token?: string }).access_token;
  const url = `${env('SIEM_SENTINEL_ENDPOINT').replace(/\/+$/, '')}/dataCollectionRules/${encodeURIComponent(env('SIEM_SENTINEL_RULE'))}/streams/${encodeURIComponent(env('SIEM_SENTINEL_STREAM'))}?api-version=2023-01-01`;
  await answered(await web(url, { method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(records.map((r) => ({ TimeGenerated: r.at, EventName: r.event, Actor: r.actor, Deployment: r.deployment, RecordNumber: r.number, RecordHash: r.hash, HashBefore: r.before, Details: JSON.stringify(r.details) }))) }), 'Microsoft Sentinel');
}

/** RFC 5424, one record a message. Over TCP and TLS each one says its length first (RFC 6587 and 5425). */
export const syslogLine = (r: SiemRecord): string => `<${13 * 8 + (/fail|refused|blocked|lapsed|changed-outside/.test(r.event) ? 4 : 6)}>1 ${r.at} ${hostname().replace(/[^\x21-\x7e]/g, '-') || '-'} ${APP} - ${r.event.replace(/[^\x21-\x7e]/g, '-').slice(0, 32) || '-'} - \ufeff${JSON.stringify(r)}`;

async function toSyslog(records: SiemRecord[]): Promise<void> {
  const [, host, given] = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(env('SIEM_SYSLOG_HOST')) ?? [];
  const how = env('SIEM_SYSLOG_PROTOCOL') || 'tls', port = Number(given) || (how === 'tls' ? 6514 : 514);
  if (!host) throw new Error('The address of the syslog server looks like logs.acme.com or logs.acme.com:6514.');
  const lines = records.map((r) => Buffer.from(syslogLine(r), 'utf8'));
  if (how === 'udp') {
    const s = createSocket(host.includes(':') ? 'udp6' : 'udp4');
    try { for (const l of lines) await new Promise<void>((ok, no) => s.send(l, port, host, (e) => (e ? no(e) : ok()))); } finally { s.close(); }
    return;
  }
  await new Promise<void>((ok, no) => {
    const go = () => { sock.end(Buffer.concat(lines.flatMap((l) => [Buffer.from(`${l.length} `), l])), () => ok()); };
    const sock = how === 'tls' ? secure({ host, port, servername: host }, go) : plain({ host, port }, go);
    sock.setTimeout(20_000, () => sock.destroy(new Error('it did not answer')));
    sock.on('error', (e) => no(new Error(`The syslog server ${host}:${port} could not be reached (${e.message}).`)));
  });
}

export const sendTo = (kind: SiemKind, records: SiemRecord[]): Promise<void> => (kind === 'splunk' ? toSplunk(records) : kind === 'sentinel' ? toSentinel(records) : toSyslog(records));

const cursorPath = (dataDir: string, kind: SiemKind) => join(dataDir, 'cache', `siem-${kind}.json`);
export function siemState(dataDir: string, kind: SiemKind): Cursor | null {
  try { return JSON.parse(readText(cursorPath(dataDir, kind))); } catch { return null; }
}

/** The files that say who did what, by a short name that stays the same. */
function files(runsDir: string, dataDir: string, policyPath?: string | null): [string, string][] {
  const out: [string, string][] = [];
  for (const id of existsSync(runsDir) ? readdirSync(runsDir).sort() : []) for (const f of ['audit.jsonl', 'pipeline-audit.jsonl']) if (existsSync(join(runsDir, id, f))) out.push([`${id}/${f}`, join(runsDir, id, f)]);
  const places = new Set([join(dataDir, 'settings-audit.jsonl'), ...(policyPath ? [join(dirname(policyPath), 'settings-audit.jsonl')] : [])]);
  for (const p of [...places, join(dataDir, 'removed-deployments.jsonl')]) if (existsSync(p)) out.push([basename(dirname(p)) === basename(dataDir) ? basename(p) : `settings/${basename(p)}`, p]);
  return out;
}

const record = (line: string, file: string, c: Cursor): SiemRecord => {
  let e: Record<string, unknown> = {};
  try { e = JSON.parse(line); } catch { e = { unreadable: line.slice(0, 500) }; }
  const { at, event, actor, by, prev: _, ...details } = e;
  const hash = sha(line), before = c.chain;
  c.number += 1; c.chain = sha(`${before}${hash}`);
  return { at: String(at ?? new Date().toISOString()), event: String(event ?? (file.startsWith('removed') ? 'deployment-removed' : 'settings-changed')), actor: String(actor ?? by ?? ''), deployment: file.includes('/') && !file.startsWith('settings/') ? file.split('/')[0] : '', number: c.number, hash, before, details };
};

/** Sends what was written since the last time. One that fails is tried again from the same place the next time, so nothing is left out. */
export async function forwardAudit(o: { runsDir: string; dataDir: string; policyPath?: string | null }, send = sendTo): Promise<Record<string, number>> {
  const sent: Record<string, number> = {};
  for (const kind of siemsSet()) {
    const p = cursorPath(o.dataDir, kind);
    let c = siemState(o.dataDir, kind);
    makeDir(join(o.dataDir, 'cache'));
    const all = files(o.runsDir, o.dataDir, o.policyPath);
    if (!c) {
      // What was written before is not sent: the evidence of those deployments has it.
      c = { from: new Date().toISOString(), number: 0, chain: '', files: Object.fromEntries(all.map(([n, f]) => [n, statSync(f).size])) };
      writeAtomic(p, JSON.stringify(c));
    }
    sent[kind] = 0;
    for (const [name, path] of all) {
      let at = c.files[name] ?? 0;
      while (at < statSync(path).size) {
        const want = Math.min(statSync(path).size - at, 1_000_000), buf = Buffer.alloc(want), fd = openSync(path, 'r');
        try { readSync(fd, buf, 0, want, at); } finally { closeSync(fd); }
        // Only whole lines: the rest is still being written.
        let end = 0, count = 0;
        for (let i = 0; i < buf.length && count < 200; i++) if (buf[i] === 10) { end = i + 1; count += 1; }
        if (!end) { if (want < 1_000_000) break; end = want; }
        const next: Cursor = { ...c, files: { ...c.files } };
        const records = buf.subarray(0, end).toString('utf8').split('\n').filter((l) => l.trim()).map((l) => record(l, name, next));
        try { if (records.length) await send(kind, records); } catch (e) {
          writeAtomic(p, JSON.stringify({ ...c, error: (e as Error).message.slice(0, 400) }));
          throw Object.assign(new Error(`The audit records could not be sent to ${SIEM_NAMES[kind]}: ${(e as Error).message}`), { kind });
        }
        at += end; next.files[name] = at; next.sentAt = new Date().toISOString(); delete next.error;
        c = next; writeAtomic(p, JSON.stringify(c));
        sent[kind] += records.length;
      }
      // A file that got shorter was replaced: said, and read from its start.
      if (statSync(path).size < at) { c = { ...c, files: { ...c.files, [name]: 0 } }; writeAtomic(p, JSON.stringify(c)); }
    }
  }
  return sent;
}

/** One record that says it is a test. */
export const testRecord = (actor: string): SiemRecord => ({ at: new Date().toISOString(), event: 'connection-test', actor, deployment: '', number: 0, hash: '', before: '', details: { note: 'A test of the connection. Nothing was deployed.' } });
