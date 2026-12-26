/**
 * Raw tenant exports kept on disk (the rollback point, the bundle, comparisons, drift baselines) are sealed with the
 * data folder's key (AES-256-GCM). SailPoint returns some credentials in plain text, such as those typed into a
 * workflow's HTTP step, and these files must not carry them readable to anyone who can open the folder.
 *
 * A sealed file is still JSON: {"sealed":"aes-256-gcm","iv":...,"tag":...,"data":...}. Plain files written by older
 * versions are read as they are and sealed by sealExisting.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { secretsKey } from './connections';
import { looksSecret } from './secrets';
import { readText } from './text';

/** Files holding raw tenant exports. */
export const SEALED_FILES = new Set(['bundle.json', 'bundle-source.json', 'target-before.json', 'target-after.json',
  'sandbox.json', 'target.json', 'baseline.json', 'current.json']);
export const isSealedName = (name: string): boolean => SEALED_FILES.has(basename(name));

interface Box { sealed: 'aes-256-gcm'; iv: string; tag: string; data: string }
const isBox = (v: unknown): v is Box => !!v && typeof v === 'object' && (v as Box).sealed === 'aes-256-gcm';

export function seal(dataDir: string, value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secretsKey(dataDir), iv);
  const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  const box: Box = { sealed: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  return `${JSON.stringify(box)}\n`;
}

/** The value in a sealed or plain JSON text. */
export function open<T = any>(dataDir: string, text: string): T {
  const v = JSON.parse(text);
  if (!isBox(v)) return v as T;
  const d = createDecipheriv('aes-256-gcm', secretsKey(dataDir), Buffer.from(v.iv, 'base64'));
  d.setAuthTag(Buffer.from(v.tag, 'base64'));
  try {
    return JSON.parse(Buffer.concat([d.update(Buffer.from(v.data, 'base64')), d.final()]).toString('utf8')) as T;
  } catch {
    throw new Error('This file was sealed with another key. Use the data folder it was made in, or the same ISCDM_SECRETS_KEY. In a pipeline, every job needs that variable with the same value.');
  }
}

export const writeSealed = (dataDir: string, path: string, value: unknown): void => writeFileSync(path, seal(dataDir, value));
export const readSealed = <T = any>(dataDir: string, path: string, fallback?: T): T =>
  (existsSync(path) ? open<T>(dataDir, readText(path)) : (fallback as T));

/** Text that looks like a credential is blanked, for copies that leave the app (evidence). */
export function blankCredentials(v: unknown, key = ''): unknown {
  if (typeof v === 'string') return looksSecret(key, v) ? '' : v;
  if (Array.isArray(v)) return v.map((x) => blankCredentials(x, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blankCredentials(x, k)]));
  return v;
}

/** Seals the raw exports an older version left in plain text. Returns how many it sealed. */
export function sealExisting(dataDir: string): number {
  let n = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || !existsSync(dir)) return;
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { walk(p, depth + 1); continue; }
      if (!isSealedName(f)) continue;
      try {
        const text = readFileSync(p, 'utf8');
        if (text.startsWith('{"sealed":')) continue;
        writeFileSync(p, seal(dataDir, JSON.parse(text)));
        n++;
      } catch { /* not JSON, or in use: left as it is */ }
    }
  };
  for (const sub of ['runs', 'drift', 'scan', 'evidence-test']) walk(join(dataDir, sub), 0);
  return n;
}
