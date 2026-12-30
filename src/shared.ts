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
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/** This process, as other computers see it. */
export const HOST = process.env.ISCDM_HOST_ID || hostname();
export const OWNER = `${HOST}#${process.pid}`;

/** The folder this program keeps everything in, known again by a mark in it. */
let home: { dir: string; mark: string } | null = null;
/** Raised when a version keeps something in a way that the versions before it would read wrongly. 1 was version 1.1. */
export const DATA_FORMAT = 2;
/** Not copied before an update: the deployments themselves are only ever added to, and the others are made again. */
const NOT_BACKED_UP = /^(runs|jobs|locks|logs|cache|scans?|exports?|git-exports|backup-.*|folder\.id)$/i;

/**
 * Called at the start, before anything is read. A folder that a newer version has written is refused, and says which one and where
 * the copy from before that update is. The first start of a newer version makes that copy: settings, connections and keys.
 */
export function openData(dir: string, version: string): string | null {
  const p = join(dir, 'data-format.json');
  let kept: { format: number; version: string; backup?: string } | null = null;
  try { kept = JSON.parse(readFileSync(p, 'utf8')); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') kept = null;
  }
  if (kept && Number(kept.format) > DATA_FORMAT) {
    throw new Error(`the folder ${dir} was last used by version ${kept.version}, which keeps its data in a newer way than this version (${version}). Nothing was changed. Install version ${kept.version} or later`
      + `${kept.backup ? `, or go back: put the files of ${join(dir, kept.backup)} back into ${dir}. That is the copy from before the update` : ', or go back to the backup of the folder from before the update'}.`);
  }
  if (kept && Number(kept.format) === DATA_FORMAT) return null;
  let backup: string | undefined;
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => !NOT_BACKED_UP.test(n) && n !== 'data-format.json') : [];
  if (names.length) {
    backup = `backup-before-${version.replace(/[^A-Za-z0-9._-]/g, '_')}`;
    if (!existsSync(join(dir, backup))) {
      // Two laptops may start the new version at the same moment: each makes a copy of its own, and the first one that is complete stays.
      const making = join(dir, `${backup}.${randomUUID().slice(0, 8)}.tmp`);
      mkdirSync(making, { recursive: true });
      for (const n of names) cpSync(join(dir, n), join(making, n), { recursive: true });
      try { renameSync(making, join(dir, backup)); } catch (e) {
        rmSync(making, { recursive: true, force: true });
        if (!existsSync(join(dir, backup))) throw e;
      }
    }
  }
  writeAtomic(p, `${JSON.stringify({ format: DATA_FORMAT, version, at: new Date().toISOString(), ...(backup ? { backup } : {}) }, null, 2)}\n`);
  return backup ?? null;
}

const markOf = (dir: string): string => { try { return readFileSync(join(dir, 'folder.id'), 'utf8').trim(); } catch { return ''; } };

/** Called once at the start: marks the folder, or reads the mark somebody's computer made before. */
export function rememberHome(dir: string): void {
  if (!markOf(dir)) { try { writeFileSync(join(dir, 'folder.id'), `${randomUUID()}\n`, { flag: 'wx' }); } catch { /* another computer was first */ } }
  const mark = markOf(dir);
  home = mark ? { dir, mark } : null;
}

/** Nobody can renew a lock in a folder that is away: how long one was left alone counts from its return. */
let seenAwayAt = 0;

export class FolderAway extends Error {
  readonly status = 503;
  constructor(dir: string) {
    seenAwayAt = Date.now();
    super(`The folder with the deployments can't be reached: ${dir}. Connect this computer to the network it is on, or start the program that brings it. Nothing is lost, and this goes on when the folder is back.`);
    this.name = 'FolderAway';
  }
}

/** A team's folder on a network goes away with the network. An empty one made in its place would look as if everything were gone. */
export function mustBeThere(dir: string): void {
  if (home && home.dir === dir && markOf(dir) !== home.mark) throw new FolderAway(dir);
  mustNotBeNewer(dir);
}

/** Longest a running step waits for a folder that has gone away: then it stops, and says why. */
const AWAY_MS = Number(process.env.ISCDM_FOLDER_WAIT_MS) || 30 * 60_000;
let seenAt = 0;
/** What Windows and Linux say when a network folder can't be reached. A right that is missing or a full disk is something else. */
const GONE = /^(ENOENT|UNKNOWN|EIO|ENXIO|ENODEV|ENOTCONN|ESTALE|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EHOSTDOWN|ENETDOWN|ECONNRESET|ECONNABORTED|EPIPE|EBADF|ENOTDIR)$/;
const within = (p: string): boolean => { if (!home) return false; const b = relative(home.dir, p); return !b.startsWith('..') && !isAbsolute(b); };

/**
 * Whether the folder everything is kept in takes a write now. Windows goes on answering for a share from its memory for a while after the
 * network is gone, files included, so reading its mark is not enough.
 */
function takesWrites(dir: string): boolean {
  const p = join(dir, `.here-${OWNER.replace(/[^A-Za-z0-9._-]/g, '_')}`);
  try { writeFileSync(p, ''); } catch (e) { return !GONE.test(String((e as NodeJS.ErrnoException).code)); }
  try { unlinkSync(p); } catch { /* taken away with the next one */ }
  return true;
}

/** An error of the folder itself: it is away, or was when this was tried. */
export function folderTrouble(e: unknown): boolean {
  if ((e as Error)?.name === 'FolderAway') return true;
  const x = e as NodeJS.ErrnoException | undefined;
  return !!x?.path && GONE.test(String(x.code)) && within(x.path);
}

/** How long a read or write of the records is tried again on the spot: enough for a share that is just coming back. */
const SETTLE_MS = Number(process.env.ISCDM_FOLDER_SETTLE_MS) || 10_000;
/** Reads or writes something in the folder; one that is away for a moment gets that moment, and is said to be away after it. */
export function whenThere<T>(work: () => T): T {
  for (const until = Date.now() + SETTLE_MS; ;) {
    try { return work(); } catch (e) {
      if (!home || !folderTrouble(e) || (markOf(home.dir) === home.mark && takesWrites(home.dir))) throw e;
      if (Date.now() >= until) throw new FolderAway(home.dir);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    }
  }
}
/** Waits until the folder is back. `told` hears that it is away, and that it is there again. */
export async function folderBack(dir: string, told: (away: boolean) => void, sure = false, pauseMs = 2_000): Promise<void> {
  if (!home || home.dir !== dir || (!sure && Date.now() - seenAt < 1_000)) return;
  for (let until = Date.now() + AWAY_MS, waited = false; ; waited = true) {
    if (markOf(dir) === home.mark && takesWrites(dir)) { seenAt = Date.now(); if (waited) told(false); return; }
    if (Date.now() >= until) throw new FolderAway(dir);
    told(true);
    await new Promise((r) => { setTimeout(r, pauseMs); });
  }
}

export class NewerData extends Error {
  readonly status = 409;
  constructor(dir: string, version: string) {
    super(`Another computer has started version ${version} on ${dir}, which keeps its data in a newer way than this version. Nothing more is written from here. Close the app, install version ${version} on this computer too, and start it again.`);
    this.name = 'NewerData';
  }
}
let looked = { dir: '', at: 0, newer: '' };
/** A colleague may have updated while this one was running: looked at before each change, at most every two seconds. */
function mustNotBeNewer(dir: string): void {
  if (looked.dir !== dir || Date.now() - looked.at > 2_000) {
    let newer = '';
    try { const k = JSON.parse(readFileSync(join(dir, 'data-format.json'), 'utf8')); if (Number(k.format) > DATA_FORMAT) newer = String(k.version || 'a newer one'); } catch { /* none yet */ }
    looked = { dir, at: Date.now(), newer };
  }
  if (looked.newer) throw new NewerData(dir, looked.newer);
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

/**
 * How long ago a file in the folder was written, by the clock of the folder itself: the clocks of two laptops can differ by
 * minutes, and one that is ahead would take a lock that is in use for one left behind.
 */
export function ageOf(dataDir: string, p: string): number {
  try { return Math.min(Date.now() + clockOffset(dataDir) - statSync(p).mtimeMs, seenAwayAt ? Date.now() - seenAwayAt : Infinity); } catch { return Infinity; }
}
const offsets = new Map<string, { at: number; ms: number }>();
/** What has to be added to this computer's clock to get the time of the folder's computer. */
export function clockOffset(dataDir: string): number {
  const known = offsets.get(dataDir);
  if (known && Math.abs(Date.now() - known.at) < 60_000) return known.ms;
  const p = join(dataDir, 'locks', `clock-${HOST.replace(/[^A-Za-z0-9._-]/g, '_')}-${process.pid}.tmp`);
  let ms = known?.ms ?? 0;
  try {
    makeDir(join(dataDir, 'locks'));
    const before = Date.now();
    writeFileSync(p, String(before));
    ms = Math.round(statSync(p).mtimeMs - (before + Date.now()) / 2);
    // The times of files can be rounded to two seconds.
    if (Math.abs(ms) < 3000) ms = 0;
  } catch { /* what was known, else this computer's clock */ } finally { try { unlinkSync(p); } catch { /* nothing to remove */ } }
  offsets.set(dataDir, { at: Date.now(), ms });
  return ms;
}

/** Another computer took over what this one was doing, for example while this one was asleep. */
export class LockLost extends Error {
  constructor() {
    super('Another computer took over this deployment while this one was asleep or could not reach the shared folder. This computer wrote nothing more. Open the deployment to see how far it is.');
    this.name = 'LockLost';
  }
}

export class LockBusy extends Error {
  readonly status = 409;
  constructor(readonly holder: LockFile, what: string) {
    super(`${what} is in use on ${holder.host === HOST ? 'this computer' : holder.host} (since ${new Date(holder.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })}). Try again in a moment.`);
  }
}

/** Takes a lock or throws LockBusy. Returns a function that renews it and one that releases it. */
export function acquire(dataDir: string, name: string, what = 'This', staleMs = 3 * 60_000): { renew: () => void; release: () => void; mine: () => void } {
  const p = lockPath(dataDir, name);
  mustBeThere(dataDir);
  makeDir(join(dataDir, 'locks'));
  const body = (): string => JSON.stringify({ owner: OWNER, host: HOST, at: new Date().toISOString(), what } satisfies LockFile);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(p, 'wx');
      try { writeSync(fd, body()); } finally { closeSync(fd); }
      let renewed = Date.now();
      const renew = (): void => {
        const cur = readLock(p);
        if (cur && cur.owner === OWNER) { writeAtomic(p, body()); renewed = Date.now(); }
      };
      return {
        renew,
        // Asked before each write. After a sleep the lock is renewed first, so that nobody takes it between this look and the write.
        mine: () => {
          mustNotBeNewer(dataDir);
          if (Date.now() - renewed > staleMs / 3) renew();
          let cur = readLock(p);
          if (!cur) {
            mustBeThere(dataDir);
            try { const fd = openSync(p, 'wx'); try { writeSync(fd, body()); } finally { closeSync(fd); } } catch (e) { if (folderTrouble(e)) throw new FolderAway(dataDir); /* somebody else has it now */ }
            cur = readLock(p);
          }
          if (cur?.owner !== OWNER) throw new LockLost();
        },
        release: () => {
          const cur = readLock(p);
          if (!cur || cur.owner === OWNER) { try { unlinkSync(p); } catch { /* already gone */ } }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const cur = readLock(p);
      const age = cur ? ageOf(dataDir, p) : Infinity;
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
  const p = lockPath(dataDir, name), cur = readLock(p);
  if (!cur || ageOf(dataDir, p) >= staleMs) return false;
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

/**
 * A team server keeps its records for itself. A second server or container on the same folder would run the same checks and resume the same
 * deploys, so it isn't started. One that has just been replaced gets a moment to go. Laptops that share a folder on purpose take turns instead.
 */
export async function onlyServer(dataDir: string, lost: (why: string) => void, o: { staleMs?: number; everyMs?: number; say?: (s: string) => void } = {}): Promise<() => void> {
  const staleMs = o.staleMs ?? 45_000, everyMs = o.everyMs ?? 10_000, until = Date.now() + staleMs + 2 * everyMs;
  let held: ReturnType<typeof acquire>;
  for (let told = false; ; told = true) {
    try { held = acquire(dataDir, 'server', 'The data folder', staleMs); break; } catch (e) {
      if (!(e instanceof LockBusy)) throw e;
      if (Date.now() > until) throw new Error(`another server of this app is already running on the data folder ${dataDir} (on ${e.holder.host}). Two servers can't share one folder. Give this one a folder of its own, or stop the other one first. Run one container only: scaling out is not supported.`);
      if (!told) o.say?.(`Another server uses the data folder ${dataDir} (on ${e.holder.host}). Waiting for up to a minute, in case it is being replaced.`);
      await new Promise((r) => setTimeout(r, Math.min(everyMs, 2_000)));
    }
  }
  const t = setInterval(() => {
    try { held.renew(); held.mine(); } catch (e) { if (e instanceof LockLost) { clearInterval(t); lost(`Another server has taken over the data folder ${dataDir}. This one stops, so that nothing is done twice.`); } }
  }, everyMs);
  t.unref();
  return () => { clearInterval(t); held.release(); };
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
  try { writeFileSync(tmp, content); } catch (e) {
    try { unlinkSync(tmp); } catch { /* it was never made */ }
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOSPC' || code === 'EDQUOT') throw Object.assign(new Error('The disk the app keeps its records on is full, so it stopped before writing anything it could not record. Free some space, then open the deployment: it says what was written, and it can be rolled back.'), { code });
    throw e;
  }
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
