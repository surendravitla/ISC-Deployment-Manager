/**
 * Reads a deployment's objects from a Git repository: one commit of a branch, a tag or a commit id. Only https
 * addresses, no redirects, no hooks and no symbolic links; the access token is handed to git in its environment, never
 * on a command line or in a file.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { IscError } from './client';
import { GitOrigin, readFolder } from './gitfiles';
import { ExportDoc } from './spconfig';

const run = promisify(execFile);

export interface RepoAccess { url: string; token?: string }

/** The repository and token from Settings, Connections. */
export function repoAccess(env: NodeJS.ProcessEnv = process.env): RepoAccess | null {
  const url = String(env.ISCDM_GIT_URL ?? '').trim();
  return url ? { url, token: env.ISCDM_GIT_TOKEN || undefined } : null;
}

const isLocal = (url: string): boolean => /^(\/|[A-Za-z]:[\\/])/.test(url);

/** The address, checked. A sign-in inside it is refused, so a token can't end up in a plan or a log. */
export function checkUrl(url: string): string {
  // Local folders are for this app's own tests and never set on a server.
  if (process.env.ISCDM_GIT_LOCAL === 'yes' && isLocal(url)) return url;
  let u: URL;
  try { u = new URL(url); } catch { throw new IscError(`The repository address "${url.slice(0, 100)}" isn't an address. Use https, for example https://github.com/acme/isc-config.`); }
  if (u.protocol !== 'https:') throw new IscError('The repository address must start with https://.');
  if (u.username || u.password) throw new IscError('Leave the user name and token out of the repository address. The access token has its own field.');
  return u.href.replace(/\/+$/, '');
}

export function checkRef(ref: string): string {
  const r = ref.trim();
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/@+-]{0,199}$/.test(r) || r.includes('..') || r.includes('@{') || r.endsWith('/') || r.endsWith('.lock')) {
    throw new IscError(`"${r.slice(0, 60)}" isn't a branch, tag or commit.`);
  }
  return r;
}

/** Git's own environment: nothing from this process but the path and proxy, and the token when there is one. */
export function gitEnv(a: RepoAccess): NodeJS.ProcessEnv {
  const local = isLocal(a.url);
  const cfg: [string, string][] = [
    ['core.hooksPath', '/dev/null'], ['core.symlinks', 'false'], ['protocol.allow', 'never'], [local ? 'protocol.file.allow' : 'protocol.https.allow', 'always'],
    ['http.followRedirects', 'false'], ['credential.helper', ''], ['advice.detachedHead', 'false'],
    ...(local ? [['safe.directory', '*'] as [string, string]] : []),
  ];
  // The same form is accepted by GitHub, GitLab, Azure DevOps and Bitbucket for a personal or project token.
  if (a.token && !local) cfg.push([`http.${new URL(a.url).origin}/.extraHeader`, `Authorization: Basic ${Buffer.from(`x-access-token:${a.token}`).toString('base64')}`]);
  const keep: NodeJS.ProcessEnv = {};
  for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'GIT_SSL_CAINFO', 'GIT_EXEC_PATH']) if (process.env[k]) keep[k] = process.env[k];
  return {
    ...keep, HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', GIT_LFS_SKIP_SMUDGE: '1',
    GIT_CONFIG_COUNT: String(cfg.length), ...Object.fromEntries(cfg.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])),
  };
}

export async function gitWith(a: RepoAccess, cwd: string, args: string[]): Promise<string> {
  try {
    return (await run('git', args, { cwd, env: gitEnv(a), timeout: 180_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true })).stdout.trim();
  } catch (e) {
    const err = e as { code?: string; stderr?: string; message: string };
    if (err.code === 'ENOENT') throw new IscError('Git is not installed on the computer that runs the app.');
    let said = (err.stderr || err.message).trim().split('\n').slice(-3).join(' ');
    if (a.token) said = said.split(a.token).join('(token)').split(Buffer.from(`x-access-token:${a.token}`).toString('base64')).join('(token)');
    // Reading works, writing doesn't: another cure than a wrong address.
    if (/Write access to repository not granted|not allowed to push|protected branch|pre-receive hook declined/i.test(said)) {
      throw new IscError(`The repository can be read, but the access token may not write to it. Give the token the right to write the contents of this repository (on GitHub "Contents: Read and write"). Git said: ${said.slice(0, 200)}`);
    }
    if (/could not read Username|Authentication failed|403|401|Repository not found|not found/i.test(said)) {
      throw new IscError(`The repository couldn't be read: the address is wrong, or the access token is missing, out of date or not allowed to read it. Git said: ${said.slice(0, 200)}`);
    }
    if (/couldn't find remote ref|not our ref|no such ref/i.test(said)) throw new IscError(`There is no such branch, tag or commit in the repository.${args.some((x) => /^[0-9a-f]{7,39}$/.test(x)) ? ' A commit needs its whole id, 40 characters.' : ''}`);
    throw new IscError(`git ${args[0]} failed: ${said.slice(0, 300)}`);
  }
}

/** The part of the repository that holds the object files: a plain relative path. */
export function checkFolder(folder: string): string {
  const f = folder.trim().replace(/^\/+|\/+$/g, '');
  if (f && (!/^[A-Za-z0-9._ /-]+$/.test(f) || f.split('/').some((x) => x === '..' || x === '.' || x === '' || x.toLowerCase() === '.git'))) throw new IscError(`"${f.slice(0, 80)}" isn't a folder in the repository.`);
  return f;
}

/** The object files of one commit, as a bundle that names its repository and commit. */
export async function readRepository(a: RepoAccess, ref: string, folder: string, workRoot: string, extraNames?: Set<string>, more?: (folder: string, doc: ExportDoc) => ExportDoc | Promise<ExportDoc>): Promise<ExportDoc> {
  const access = { ...a, url: checkUrl(a.url) };
  const wanted = checkRef(ref);
  const sub = checkFolder(folder);
  mkdirSync(workRoot, { recursive: true });
  const dir = mkdtempSync(join(resolve(workRoot), 'read-'));
  try {
    await gitWith(access, dir, ['init', '--quiet']);
    await gitWith(access, dir, ['fetch', '--quiet', '--depth=1', '--no-tags', '--', access.url, wanted]);
    const commit = await gitWith(access, dir, ['rev-parse', 'FETCH_HEAD^{commit}']);
    await gitWith(access, dir, ['checkout', '--quiet', '--detach', commit]);
    const at = resolve(dir, sub);
    if (at !== dir && !at.startsWith(dir + sep)) throw new IscError('That folder is outside the repository.');
    if (!existsSync(at)) throw new IscError(`The folder "${sub}" isn't in the repository at ${wanted}.`);
    const read = readFolder(at, extraNames);
    const doc = more ? await more(at, read) : read;
    const git: GitOrigin = { repository: access.url, ref: wanted, commit, folder: sub };
    return { ...doc, git } as unknown as ExportDoc;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The commit a branch or tag is at, read without copying anything. */
export async function branchCommit(a: RepoAccess, ref: string): Promise<string> {
  const url = checkUrl(a.url);
  const out = await gitWith({ ...a, url }, '.', ['ls-remote', '--', url, checkRef(ref)]);
  const commit = /^([0-9a-f]{40,64})\s/.exec(out)?.[1];
  if (!commit) throw new IscError(`The repository can be read, but it has no branch or tag named ${ref}.`);
  return commit;
}

/** A fresh working copy to put an export in and push from. */
export async function workingCopy(a: RepoAccess, dir: string): Promise<string> {
  const url = checkUrl(a.url);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await gitWith({ ...a, url }, dir, ['clone', '--quiet', '--depth=1', '--', url, '.']);
  return url;
}
