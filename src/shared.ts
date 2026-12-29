/**
 * Working safely when several computers use the same data folder (the desktop app's shared-folder mode, or
 * more than one server process).
 *
 * - Locks are small files created with "create only if it doesn't exist", which network shares honour. Each
 *   holds who has it and when it was last renewed; a lock nobody has renewed for `staleMs` is taken over, so a
 *   computer that crashed or went offline can't block the others for good.
 * - A lease is a lock that is meant to be renewed: the scheduler holds one so drift checks, daily summaries and
 *   re-checks run on one computer at a time.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/** This process, as other computers see it. */
export const HOST = process.env.ISCDM_HOST_ID || hostname();
export const OWNER = `${HOST}#${process.pid}`;

/** The folder this program keeps everything in, known again by a mark in it. */
let home: { dir: string; mark: string } | null = null;
const markOf = (dir: string): string => { try { return readFileSync(join(dir, 'folder.id'), 'utf8').trim(); } catch { return ''; } };

/** Called once at the start: marks the folder, or reads the mark somebody's computer made before. */
export function rememberHome(dir: string): void {
  if (!markOf(dir)) { try { writeFileSync(join(dir, 'folder.id'), `${randomUUID()}\n`, { flag: 'wx' }); } catch { /* another computer was first */ } }
  const mark = markOf(dir);
  home = mark ? { dir, mark } : null;
}

export class FolderAway extends Error {
  readonly status = 503;
  constructor(dir: string) {
    super(`The folder with the deployments can't be reached: ${dir}. Connect this computer to the network it is on, or start the program that brings it. Nothing is lost, and this goes on when the folder is back.`);
    this.name = 'FolderAway';
  }
}

/** A team's folder on a network goes away with the network. An empty one made in its place would look as if everything were gone. */
export function mustBeThere(dir: string): void {
  if (home && home.dir === dir && markOf(dir) !== home.mark) throw new FolderAway(dir);
}

/**
 * Makes a folder and what is above it, but never the folder everything is kept in: Windows still knows a network folder for
 * some seconds after it is gone, and an empty one in its place would look as if everything were lost.
 */
export function makeDir(dir: string): void {
  const base = home?.dir, below = base ? relative(base, dir) : '..';
  if (!base || below.startsWith('..') || isAbsolute(below)) { mkdirSync(dir, { recursive: true }); return; }
  let at = base;
  for (const part of below.split(/[\\/]/).filter(Boolean)) {
    at = join(at, part);
    try { mkdirSync(at); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      if (code === 'ENOENT') throw new FolderAway(base);
      throw e;
    }
  }
}

interface LockFile { owner: string; host: string; at: string; what?: string }

const lockPath = (dataDir: string, name: string) => join(dataDir, 'locks', `${name.replace(/[^A-Za-z0-9._-]/g, '_')}.lock`);

function readLock(p: string): LockFile | null {
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as LockFile;
  } catch {
    return null;
  }
}

export class LockBusy extends Error {
  readonly status = 409;
  constructor(readonly holder: LockFile, what: string) {
    super(`${what} is in use on ${holder.host === HOST ? 'this computer' : holder.host} (since ${new Date(holder.at).toLocaleTimeString()}). Try again in a moment.`);
  }
}

/** Takes a lock or throws LockBusy. Returns a function that renews it and one that releases it. */
export function acquire(dataDir: string, name: string, what = 'This', staleMs = 3 * 60_000): { renew: () => void; release: () => void } {
  const p = lockPath(dataDir, name);
  mustBeThere(dataDir);
  makeDir(join(dataDir, 'locks'));
  const body = (): string => JSON.stringify({ owner: OWNER, host: HOST, at: new Date().toISOString(), what } satisfies LockFile);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(p, 'wx');
      try { writeSync(fd, body()); } finally { closeSync(fd); }
      return {
        renew: () => {
          const cur = readLock(p);
          if (cur && cur.owner === OWNER) writeAtomic(p, body());
        },
        release: () => {
          const cur = readLock(p);
          if (!cur || cur.owner === OWNER) { try { unlinkSync(p); } catch { /* already gone */ } }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const cur = readLock(p);
      const age = cur ? Date.now() - Date.parse(cur.at) : Infinity;
      const deadHere = !!cur && cur.host === HOST && cur.owner !== OWNER && !processAlive(Number(cur.owner.split('#')[1]));
      if (cur && cur.owner !== OWNER && age < staleMs && !deadHere) throw new LockBusy(cur, what);
      // Stale (its holder stopped renewing it), left by a program on this computer that has stopped,
      // unreadable, or left by this same process: take it over.
      try { unlinkSync(p); } catch { /* someone else took it over first; the retry decides */ }
    }
  }
  const cur = readLock(p);
  throw new LockBusy(cur ?? { owner: '?', host: 'another computer', at: new Date().toISOString() }, what);
}

const turns = new Map<string, Promise<void>>();

/**
 * Runs `fn` while holding a lock, one after the other: two people who press a button of the same server at once wait for each
 * other, and one on another computer is waited for a moment before it is said who is busy.
 */
export async function withLock<T>(dataDir: string, name: string, what: string, fn: () => Promise<T> | T, waitMs = 8_000): Promise<T> {
  const key = lockPath(dataDir, name), before = turns.get(key) ?? Promise.resolve();
  let done!: () => void;
  const turn = before.then(() => new Promise<void>((r) => { done = r; }));
  turns.set(key, turn);
  await before;
  await Promise.resolve();
  try {
    const until = Date.now() + waitMs;
    let l: ReturnType<typeof acquire>;
    for (;;) {
      try { l = acquire(dataDir, name, what); break; } catch (e) {
        if (!(e instanceof LockBusy) || Date.now() >= until) throw e;
        await new Promise((r) => { setTimeout(r, 100); });
      }
    }
    try { return await fn(); } finally { l.release(); }
  } finally {
    done();
    if (turns.get(key) === turn) turns.delete(key);
  }
}

/** Whether someone (on any computer) currently holds a lock: not stale, and not left by a stopped program here. Reads only. */
export function lockHeld(dataDir: string, name: string, staleMs = 3 * 60_000): boolean {
  const cur = readLock(lockPath(dataDir, name));
  if (!cur || Date.now() - Date.parse(cur.at) >= staleMs) return false;
  if (cur.host === HOST && cur.owner !== OWNER && !processAlive(Number(cur.owner.split('#')[1]))) return false;
  return true;
}

/**
 * Holds or takes a lease for `ttlMs`. Returns true when this process holds it (and has renewed it), false when
 * another process holds a live one.
 */
export function holdLease(dataDir: string, name: string, ttlMs: number): boolean {
  mustBeThere(dataDir);
  const p = lockPath(dataDir, name);
  const cur = readLock(p);
  if (cur && cur.owner === OWNER) {
    writeAtomic(p, JSON.stringify({ ...cur, at: new Date().toISOString() }));
    return true;
  }
  try {
    acquire(dataDir, name, 'Scheduled checks', ttlMs);
    return true;
  } catch (e) {
    if (e instanceof LockBusy) return false;
    throw e;
  }
}

/** Whether a process on this computer is still running. */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Writes a whole file under a temporary name first, so readers never see half of it. */
export function writeAtomic(path: string, content: string | Buffer): void {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content);
  // On Windows a virus scanner or a reader can hold the file for a moment: try again, then write it directly.
  for (let attempt = 0; ; attempt++) {
    try { renameSync(tmp, path); return; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') || attempt >= 5) {
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') { try { unlinkSync(tmp); } catch { /* gone */ } throw e; }
        writeFileSync(path, content);
        try { unlinkSync(tmp); } catch { /* gone */ }
        return;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
}

/**
 * Why a folder is unsuitable for sharing between computers, or null. Folders kept in step by OneDrive,
 * SharePoint, Dropbox, Google Drive or iCloud copy files between computers after the fact, so two people's
 * changes can end up as conflicting copies instead of one being refused; a network share doesn't.
 */
export function syncedFolderProblem(folder: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const full = resolve(folder);
  const roots = [env.OneDrive, env.OneDriveCommercial, env.OneDriveConsumer].filter(Boolean).map((r) => resolve(r!));
  const under = roots.find((r) => full === r || full.startsWith(r + sep));
  const named = /[\\/](OneDrive( - [^\\/]+)?|SharePoint|Dropbox|Google Drive|My Drive|iCloud Drive|iCloudDrive)([\\/]|$)/i.exec(full);
  if (!under && !named) return null;
  return 'This folder is kept in step by a sync service (OneDrive, SharePoint, Dropbox, Google Drive or iCloud). Those copy files after the fact, so two people\'s changes can turn into conflicting copies. Use a network share (for example \\\\server\\share\\deployments) instead.';
}

export function exists(p: string): boolean {
  return existsSync(p);
}
