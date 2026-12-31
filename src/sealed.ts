/**
 * Raw tenant exports kept on disk (the rollback point, the bundle, comparisons, drift baselines) are sealed with the
 * data folder's key (AES-256-GCM). SailPoint returns some credentials in plain text, such as those typed into a
 * workflow's HTTP step, and these files must not carry them readable to anyone who can open the folder.
 *
 * A sealed file is still JSON: {"sealed":"aes-256-gcm","zip":"gzip","iv":...,"tag":...,"data":...}. What is in it is packed
 * first: a tenant's export is a tenth of its size then. Files of older versions, plain or not packed, are read as they
 * are and packed by sealExisting.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { secretsKey } from './connections';
import { looksSecret, hideInText } from './secrets';
import { writeAtomic } from './shared';
import { readText } from './text';

/** Files holding raw tenant exports, or people by name. */
export const SEALED_FILES = new Set(['bundle.json', 'bundle-source.json', 'target-before.json', 'target-after.json', 'before-rollback.json',
  'people.json', 'sandbox.json', 'target.json', 'baseline.json', 'current.json']);
export const isSealedName = (name: string): boolean => SEALED_FILES.has(basename(name));

interface Box { sealed: 'aes-256-gcm'; zip?: 'gzip'; iv: string; tag: string; data: string }
const isBox = (v: unknown): v is Box => !!v && typeof v === 'object' && (v as Box).sealed === 'aes-256-gcm';

export function seal(dataDir: string, value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secretsKey(dataDir), iv);
  const data = Buffer.concat([c.update(gzipSync(JSON.stringify(value))), c.final()]);
  const box: Box = { sealed: 'aes-256-gcm', zip: 'gzip', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  return `${JSON.stringify(box)}\n`;
}

/** The value in a sealed or plain JSON text. */
export function open<T = any>(dataDir: string, text: string): T {
  const v = JSON.parse(text);
  if (!isBox(v)) return v as T;
  const d = createDecipheriv('aes-256-gcm', secretsKey(dataDir), Buffer.from(v.iv, 'base64'));
  d.setAuthTag(Buffer.from(v.tag, 'base64'));
  try {
    const inside = Buffer.concat([d.update(Buffer.from(v.data, 'base64')), d.final()]);
    return JSON.parse((v.zip === 'gzip' ? gunzipSync(inside) : inside).toString('utf8')) as T;
  } catch {
    throw Object.assign(new Error('This file was sealed with another key. Use the data folder it was made in, or the same ISCDM_SECRETS_KEY. In a pipeline, every job needs that variable with the same value.'), { status: 422 });
  }
}

export const writeSealed = (dataDir: string, path: string, value: unknown): void => writeFileSync(path, seal(dataDir, value));
export const readSealed = <T = any>(dataDir: string, path: string, fallback?: T): T =>
  (existsSync(path) ? open<T>(dataDir, readText(path)) : (fallback as T));

/** Text that looks like a credential is blanked, for copies that leave the app (evidence). */
export function blankCredentials(v: unknown, key = ''): unknown {
  if (typeof v === 'string') return looksSecret(key, v) ? '' : hideInText(v, '');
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

const pause = () => new Promise<void>((r) => setTimeout(r, 20));

/**
 * Packs the sealed files an older version kept unpacked, one at a time so that the app stays quick meanwhile. A file is
 * read, checked and put in place of the old one in one go: stopping in between leaves the old one whole.
 */
export async function packExisting(dataDir: string): Promise<{ files: number; saved: number }> {
  const done = { files: 0, saved: 0 };
  const list: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || !existsSync(dir)) return;
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      try { if (statSync(p).isDirectory()) walk(p, depth + 1); else if (isSealedName(f)) list.push(p); } catch { /* gone meanwhile */ }
    }
  };
  for (const sub of ['runs', 'drift', 'scan']) walk(join(dataDir, sub), 0);
  for (const p of list) {
    try {
      const text = readFileSync(p, 'utf8');
      if (!text.startsWith('{"sealed":') || text.startsWith('{"sealed":"aes-256-gcm","zip"')) continue;
      const value = open(dataDir, text), packed = seal(dataDir, value);
      if (JSON.stringify(open(dataDir, packed)) !== JSON.stringify(value)) continue;
      writeAtomic(p, packed);
      done.files += 1; done.saved += text.length - packed.length;
      await pause();
    } catch { /* another key, damaged or in use: left as it is */ }
  }
  return done;
}
