/**
 * A new key for the data folder. The app's own credentials (connections, the sign-in client) and the copies of tenants are encrypted
 * with one key: ISCDM_SECRETS_KEY, or `connections.key` in the data folder. To change it, the app is started once with the new key in
 * ISCDM_SECRETS_KEY and the old one still there: in ISCDM_SECRETS_KEY_OLD, or as the file. Everything is written again with the new one
 * before anything is read. Stopped in between, the next start goes on: a file is replaced whole, or not at all.
 */
import { createDecipheriv, createHmac } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { encrypt } from './connections';
import { isSealedName } from './sealed';
import { writeAtomic } from './shared';

const keyOf = (text: string | undefined): Buffer | null => { const k = Buffer.from(String(text ?? '').trim(), 'base64'); return k.length === 32 ? k : null; };
type Box = { iv: string; tag: string; data: string };
const opens = (k: Buffer, b: Box): Buffer | null => {
  try {
    const d = createDecipheriv('aes-256-gcm', k, Buffer.from(b.iv, 'base64'));
    d.setAuthTag(Buffer.from(b.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(b.data, 'base64')), d.final()]);
  } catch { return null; }
};

export interface NewKey { files: number; /** Files neither key opens: they were made with yet another one. */ left: string[] }

/** Returns what was written again, or null when there is no change of key. */
export function changeKey(dataDir: string, env: NodeJS.ProcessEnv = process.env): NewKey | null {
  const now = keyOf(env.ISCDM_SECRETS_KEY), file = join(dataDir, 'connections.key');
  if (!now) {
    if (env.ISCDM_SECRETS_KEY_OLD) throw new Error('ISCDM_SECRETS_KEY_OLD is set without a new key. Put the new one (32 random bytes, base64) in ISCDM_SECRETS_KEY.');
    return null;
  }
  if (env.ISCDM_SECRETS_KEY_OLD && !keyOf(env.ISCDM_SECRETS_KEY_OLD)) throw new Error('ISCDM_SECRETS_KEY_OLD must be the key that was used until now: 32 bytes, base64-encoded.');
  const was = keyOf(env.ISCDM_SECRETS_KEY_OLD) ?? (existsSync(file) ? keyOf(readFileSync(file, 'utf8')) : null);
  if (!was || was.equals(now)) return null;
  const out: NewKey = { files: 0, left: [] };
  const each = (dir: string, depth: number, does: (path: string, name: string) => void): void => {
    if (depth < 0 || !existsSync(dir)) return;
    for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) each(p, depth - 1, does); else does(p, n); }
  };
  const again = (p: string, change: (v: any) => unknown | null): void => {
    let v: any;
    try { v = JSON.parse(readFileSync(p, 'utf8')); } catch { return; /* not JSON: nothing of the app's own */ }
    const to = change(v);
    if (to) { writeAtomic(p, `${JSON.stringify(to)}\n`); out.files++; }
  };
  const box = <T extends Box>(b: T, p: string): T | null => {
    if (opens(now, b)) return null;
    const inside = opens(was, b);
    if (!inside) { if (!out.left.includes(p)) out.left.push(p); return null; }
    return { ...b, ...encryptBytes(now, inside) };
  };
  const store = join(dataDir, 'connections.enc.json'), signIn = join(dataDir, 'sign-in.enc.json');
  // The connections last: while they are the old ones, a start that was cut off is seen to be unfinished.
  if (existsSync(signIn)) again(signIn, (v) => box(v, signIn));
  for (const sub of ['runs', 'drift', 'scan', 'cache', 'evidence-test']) each(join(dataDir, sub), 5, (p, n) => { if (isSealedName(n)) again(p, (v) => (v?.sealed === 'aes-256-gcm' ? box(v, p) : null)); });
  const sign = (k: Buffer, body: string) => createHmac('sha256', k).update(body).digest('base64');
  each(join(dataDir, 'observations'), 0, (p) => again(p, (v) => (typeof v?.body === 'string' && v.sig === sign(was, v.body) ? { ...v, sig: sign(now, v.body) } : null)));
  if (existsSync(store)) again(store, (v) => {
    const next = Object.fromEntries(Object.entries(v as Record<string, Box>).map(([k, b]) => [k, box(b, store) ?? b]));
    return JSON.stringify(next) === JSON.stringify(v) ? null : next;
  });
  // The old key is no longer read. It is kept under another name until somebody deletes it: a backup made before today still needs it.
  if (existsSync(file)) renameSync(file, join(dataDir, 'connections.key.replaced'));
  return out;
}

/** AES-256-GCM of bytes, in the form `encrypt` gives text. */
function encryptBytes(k: Buffer, value: Buffer): Box {
  const b = encrypt(k, '', value);
  return { iv: b.iv, tag: b.tag, data: b.data };
}
