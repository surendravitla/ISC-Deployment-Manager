/**
 * The desktop app: where deployments are kept, chosen per computer.
 *
 * - "This computer": a folder in the app's own data folder. For one admin, without separate approvers.
 * - "A shared folder": a network share that a team's desktop apps all use, so they see the same deployments,
 *   approvals and evidence. Folders kept in step by OneDrive, SharePoint, Dropbox, Google Drive or iCloud are
 *   refused (they make conflicting copies instead of refusing a second change).
 *
 * The choice is stored on this computer (it can't live in the shared folder, which it points to).
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { EngineOptions } from './engine';
import { HOST, syncedFolderProblem, writeAtomic } from './shared';

export interface DataLocation {
  mode: 'local' | 'shared';
  /** The shared folder (shared mode only). */
  folder?: string;
  /** When and by whom it was chosen on this computer. */
  setAt?: string;
}

export interface LocationView extends DataLocation {
  /** The folder in use. */
  dataDir: string;
  /** Whether the folder can be reached right now. */
  reachable: boolean;
  problem?: string;
}

const configFile = (userData: string) => join(userData, 'deployments-location.json');
const localDir = (userData: string) => join(userData, 'deployments-data');

export function readLocation(userData: string): DataLocation {
  try {
    const l = JSON.parse(readFileSync(configFile(userData), 'utf8')) as DataLocation;
    if (l.mode === 'shared' && l.folder) return l;
  } catch { /* not chosen yet: this computer */ }
  return { mode: 'local' };
}

export function dataDirFor(userData: string, l: DataLocation): string {
  return l.mode === 'shared' && l.folder ? resolve(l.folder) : localDir(userData);
}

/** The engine's options for this computer's choice. */
export function desktopOptions(userData: string): EngineOptions {
  const l = readLocation(userData);
  const dataDir = dataDirFor(userData, l);
  if (l.mode === 'local') mkdirSync(dataDir, { recursive: true });
  // Demo mode: the screens show sample deployments kept apart from the real ones (engine.setDemo).
  if (existsSync(join(dataDir, 'demo-mode.json'))) {
    const demo = join(dataDir, 'demo');
    return { dataDir: demo, runsDir: join(demo, 'runs'), policyPath: join(demo, 'policy.json'), demoOf: dataDir };
  }
  return { dataDir, runsDir: join(dataDir, 'runs'), policyPath: join(dataDir, 'policy.json') };
}

/** Whether a folder can be used: it exists, this computer can write to it, and it isn't a synced folder. */
export function folderProblem(folder: string): string | null {
  const full = resolve(folder);
  if (!existsSync(full)) return "That folder can't be reached from this computer. Check the network share is connected.";
  const synced = syncedFolderProblem(full);
  if (synced) return synced;
  const probe = join(full, `.iscdm-write-test-${HOST}-${process.pid}`);
  try {
    writeFileSync(probe, 'ok');
    unlinkSync(probe);
  } catch {
    return "This computer can't write to that folder. Ask for write access to it, or choose another.";
  }
  return null;
}

export function locationView(userData: string): LocationView {
  const l = readLocation(userData);
  const dataDir = dataDirFor(userData, l);
  if (l.mode === 'local') {
    mkdirSync(dataDir, { recursive: true });
    return { ...l, dataDir, reachable: true };
  }
  const problem = folderProblem(dataDir);
  return { ...l, dataDir, reachable: !problem, problem: problem ?? undefined };
}

/** Saves this computer's choice after checking the folder. Returns the new view, or throws a plain message. */
export function setLocation(userData: string, mode: 'local' | 'shared', folder?: string): LocationView {
  if (mode === 'shared') {
    if (!folder?.trim()) throw Object.assign(new Error('Choose the shared folder.'), { status: 400 });
    const problem = folderProblem(folder);
    if (problem) throw Object.assign(new Error(problem), { status: 400 });
  }
  mkdirSync(userData, { recursive: true });
  const l: DataLocation = mode === 'shared' ? { mode, folder: resolve(folder!), setAt: new Date().toISOString() } : { mode: 'local', setAt: new Date().toISOString() };
  writeAtomic(configFile(userData), JSON.stringify(l, null, 2));
  return locationView(userData);
}
