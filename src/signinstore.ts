/**
 * The sign-in client of a copy that runs on one person's own computer, entered on the page that opens the first time. Kept in
 * `sign-in.enc.json` in the data folder, encrypted with the same key as the saved connections. A server takes it from its environment.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { decrypt, encrypt, secretsKey } from './connections';
import { syncedFolderProblem } from './shared';

export interface StoredSignIn { tenantUrl: string; clientId: string; clientSecret: string }
const fileOf = (dataDir: string) => join(dataDir, 'sign-in.enc.json');

export function readSignInClient(dataDir: string): StoredSignIn | null {
  const f = fileOf(dataDir);
  if (!existsSync(f)) return null;
  try {
    const v = JSON.parse(decrypt(secretsKey(dataDir), JSON.parse(readFileSync(f, 'utf8'))));
    return v?.tenantUrl && v.clientId && v.clientSecret ? v : null;
  } catch { return null; /* damaged, or made with another key: it is entered again */ }
}

export function saveSignInClient(dataDir: string, v: StoredSignIn): void {
  const f = fileOf(dataDir);
  writeFileSync(`${f}.saving`, JSON.stringify(encrypt(secretsKey(dataDir), JSON.stringify(v))), { mode: 0o600 });
  renameSync(`${f}.saving`, f);
}

/** Why a folder can't be the one a team shares, in words for the person who entered it; null when it can. It is made when it isn't there. */
export function teamFolderProblem(folder: string): string | null {
  if (!isAbsolute(folder)) return 'Enter the whole path of the folder, for example \\\\server\\share\\deployments or S:\\deployments.';
  const synced = syncedFolderProblem(folder);
  if (synced) return synced;
  const probe = join(folder, `.write-test-${process.pid}`);
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(probe, 'x');
    rmSync(probe);
    return null;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    return ['EACCES', 'EPERM', 'EROFS'].includes(code) ? 'You may not write to that folder. Ask whoever looks after it for write access.' : 'That folder can\'t be reached. Check the path, and that this computer is connected to the network it is on.';
  }
}
