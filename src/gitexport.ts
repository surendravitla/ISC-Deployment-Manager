/**
 * Export to Git: a tenant's configuration as one file per object, with values per tenant as %%NAME%% placeholders
 * and the fields SailPoint changes by itself left out. Before anything is saved or pushed, the files are scanned
 * for secret-looking text and for sandbox values that weren't replaced, and the person confirms the remote.
 *
 * Git runs with the computer's (or server's) own sign-in; the app holds no Git token. A pull request is opened
 * by the host's compare page in the browser, by a GitLab push option, or by GitHub's own command line tool when
 * it is installed and signed in.
 */
import { TenantValue, matcher } from './extras';
import { execFile } from 'node:child_process';
import { plainBig } from './bignumbers';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { IscClient, IscError } from './client';
import { getNamed } from './endpoints';
import { Reference, SECRET_PREFIX, idIndex, isSecretToken, mustBlank, referencesIn, tokenize, withoutVolatile } from './gitfiles';
import { RepoAccess, gitWith, workingCopy } from './gitsource';
import { canon, pathText, SECRET_REMOVED, hideInText, secretInText } from './secrets';
import { secretNames } from './sourceroute';
import { SpItem, keyOf } from './spconfig';
import { parameters } from './workflowroute';
import { leftoverValues, toPlaceholders } from './tenantvalues';
import { zip } from './zip';

const run = promisify(execFile);

export interface ExportFile {
  path: string; key: string;
  /** Against the file of the same name in the Git folder; null when there is no folder to compare with. */
  since: 'new' | 'changed' | 'same' | null;
  replaced: { name: string; value: string; path: string }[];
}
export interface Finding { file: string; path: string; kind: 'secret' | 'sandbox value'; text: string }
export interface ExportPreview { id: string; files: ExportFile[]; findings: Finding[]; folder: string; staged: string }

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'unnamed';

function scan(obj: unknown, file: string, values: TenantValue[], key?: string): Finding[] {
  const out: Finding[] = [];
  const walk = (v: unknown, p: (string | number)[]) => {
    if (typeof v === 'string') {
      if (isSecretToken(v)) out.push({ file, path: pathText(p), kind: 'secret', text: `Not written. A deploy from Git reads it from the variable ${SECRET_PREFIX}${v.slice(9, -1)}.` });
      else if (mustBlank(String(p[p.length - 1] ?? ''), v)) out.push({ file, path: pathText(p), kind: 'secret', text: 'Looks like a secret: removed from the file.' });
      else if (secretInText(v)) out.push({ file, path: pathText(p), kind: 'secret', text: `Holds a secret inside longer text. It is taken out, and ${SECRET_REMOVED} stands in its place, so this file can't be deployed as it is. In SailPoint, keep the secret in a workflow parameter and use that here.` }); }
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...p, i]));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, [...p, k]);
  };
  walk(obj, []);
  for (const l of leftoverValues(obj, values, key)) out.push({ file, path: l.path, kind: 'sandbox value', text: `Still holds the sandbox value of ${l.name} (inside longer text or outside its path). Tick "Also inside longer text" for it, or correct its path.` });
  return out;
}

/** The objects an export may write: all but those Settings keeps out of Git. */
export function exportable(items: SpItem[], never: string[]): SpItem[] {
  const skip = matcher(never);
  return items.filter((it) => !skip(keyOf(it)));
}

/** Blanks secret-looking values, so nothing that looks like a secret ever reaches a file. */
function blankSecrets(v: unknown, key = ''): unknown {
  if (typeof v === 'string') return mustBlank(key, v) ? '' : hideInText(v, SECRET_REMOVED);
  if (Array.isArray(v)) return v.map((x) => blankSecrets(x, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blankSecrets(x, k)]));
  return v;
}

/** Whether the Git folder has this file already, and with the same text (a checkout may have changed its line ends). */
function sinceLast(folder: string, rel: string, text: string): ExportFile['since'] {
  if (!folder || !existsSync(folder)) return null;
  const at = join(folder, rel);
  if (!existsSync(at)) return 'new';
  return readFileSync(at, 'utf8').replace(/\r\n/g, '\n') === text ? 'same' : 'changed';
}

/** The staged files as one .zip, under the same rule as saving: nothing leaves while a sandbox value is still in it. */
export function zipExport(preview: ExportPreview): Buffer {
  mustBeClean(preview);
  return zip(preview.files.map((f) => ({ name: f.path, data: readFileSync(join(preview.staged, f.path)) })));
}

function mustBeClean(preview: ExportPreview): void {
  const blocking = preview.findings.filter((f) => f.kind === 'sandbox value');
  if (blocking.length) throw new IscError(`Not saved: ${blocking.length} file${blocking.length === 1 ? ' still holds' : 's still hold'} sandbox values (${blocking.slice(0, 3).map((f) => `${f.file} ${f.path}`).join(', ')}). Add the values to Values per tenant or change their path.`);
}

/** What the files need besides the exported objects. */
export interface ExportExtras {
  /** Everything read from the tenant, to put names to the ids the files hold. */
  all?: SpItem[];
  /** More names for ids: forms, workflow parameters. */
  names?: Reference[];
  /** Sources as SailPoint's API returns them, by name. */
  sources?: Map<string, any>;
  /** Field names that hold secrets (rules file). */
  secretNames?: Set<string>;
}

/** Reads what the files hold beyond the export: each source as the API returns it, and names for parameter ids. */
export async function exportExtras(client: IscClient, all: SpItem[], items: SpItem[], dataDir: string | null): Promise<ExportExtras> {
  const sources = new Map<string, any>();
  const queue = items.filter((x) => x.self?.type === 'SOURCE' && x.self.id);
  const next = async (): Promise<void> => {
    for (let it = queue.shift(); it; it = queue.shift()) sources.set(String(it.self!.name), await getNamed(client, `Read source ${it.self!.name}`, 'source', { id: String(it.self!.id) }));
  };
  await Promise.all(Array.from({ length: 4 }, next));
  const uses = items.some((x) => x.self?.type === 'WORKFLOW' && JSON.stringify(x.object ?? {}).includes('"paramID"'));
  const names: Reference[] = uses ? [...(await parameters(client)).byId].map(([id, name]) => ({ id, type: 'WORKFLOW_PARAMETER', name })) : [];
  return { all, names, sources, secretNames: secretNames(dataDir) };
}

/** Writes the files to a staging folder (never the repository) and scans them. */
export function stageExport(items: SpItem[], values: TenantValue[], stagingRoot: string, repoFolder: string, x: ExportExtras = {}): ExportPreview {
  const index = idIndex(x.all ?? items, [...(x.names ?? []), ...(x.all ?? items).flatMap((it) => (it as { references?: Reference[] }).references ?? [])]);
  const id = `export-${new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 17)}`;
  const staged = join(stagingRoot, id);
  mkdirSync(staged, { recursive: true });
  const files: ExportFile[] = [];
  const findings: Finding[] = [];
  // Windows and macOS don't tell file names apart by case, and some characters become "_": two objects
  // could get one file. The second gets a short piece of its id, so no file overwrites another.
  const used = new Set<string>();
  for (const it of items) {
    const key = keyOf(it);
    const type = key.split('::')[0];
    const secretNames = x.secretNames ?? new Set<string>();
    const own = String(it.self?.name);
    const { object, replaced } = toPlaceholders({ ...it, object: tokenize(withoutVolatile(it.object), type, own, secretNames) as any }, values);
    const full = type === 'SOURCE' ? x.sources?.get(own) : undefined;
    const api = full ? toPlaceholders({ ...it, object: tokenize(withoutVolatile(full), type, own, secretNames) as any }, values).object : undefined;
    const references = referencesIn([object, api], String(it.self?.id ?? ''), index);
    const dir = type.toLowerCase().replace(/_/g, '-');
    const base = safeName(key.split('::').slice(1).join('::'));
    let rel = `${dir}/${base}.json`;
    for (let n = 2; used.has(rel.toLowerCase()); n++) rel = `${dir}/${base}-${String(it.self?.id ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || n}${n > 2 ? `-${n}` : ''}.json`;
    used.add(rel.toLowerCase());
    findings.push(...scan(object, rel, values, key), ...(api ? scan(api, rel, values, key) : []));
    const clean = blankSecrets(object) as any;
    mkdirSync(join(staged, rel, '..'), { recursive: true });
    // A connector rule's code goes in a file of its own, so a change to it can be read line by line in a review.
    const script = type === 'CONNECTOR_RULE' ? clean?.sourceCode?.script : undefined;
    const codeFile = typeof script === 'string' && script ? rel.replace(/\.json$/, '.bsh') : null;
    if (codeFile) {
      delete clean.sourceCode.script;
      writeFileSync(join(staged, codeFile), script);
      files.push({ path: codeFile, key, replaced: [], since: sinceLast(repoFolder, codeFile, script) });
    }
    const text = plainBig(JSON.stringify(canon({
      type, name: it.self?.name, ...(it.self?.id ? { id: it.self.id } : {}), object: clean, ...(codeFile ? { code: codeFile.split('/').pop() } : {}), ...(api ? { api: blankSecrets(api) } : {}), ...(references.length ? { references } : {}),
      ...(it.jwsHeader ? { jwsHeader: it.jwsHeader } : {}), ...(it.jwsSignature ? { jwsSignature: it.jwsSignature } : {}),
    }), null, 2)) + '\n';
    writeFileSync(join(staged, rel), text);
    files.push({ path: rel, key, replaced, since: sinceLast(repoFolder, rel, text) });
  }
  return { id, files, findings, folder: repoFolder, staged };
}

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    return (await run('git', args, { cwd, timeout: 120_000, windowsHide: true })).stdout.trim();
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new IscError(`git ${args[0]} failed: ${(err.stderr || err.message).trim().split('\n').slice(-3).join(' ')}`);
  }
}

export interface RepoInfo { isRepo: boolean; remote: string; defaultBranch: string }

export async function repoInfo(folder: string): Promise<RepoInfo> {
  if (!existsSync(folder)) return { isRepo: false, remote: '', defaultBranch: '' };
  try {
    await git(folder, ['rev-parse', '--is-inside-work-tree']);
  } catch { return { isRepo: false, remote: '', defaultBranch: '' }; }
  const remote = await git(folder, ['remote', 'get-url', 'origin']).catch(() => '');
  let defaultBranch = await git(folder, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => '');
  defaultBranch = defaultBranch.replace(/^origin\//, '') || 'main';
  return { isRepo: true, remote, defaultBranch };
}

export function branchName(pattern: string, ticket = ''): string {
  const date = new Date().toISOString().slice(0, 10);
  return pattern.replace(/\{date\}/g, date).replace(/\{ticket\}/g, ticket || 'export').replace(/[^A-Za-z0-9._/-]+/g, '-');
}

/** Where to open a pull request without a token: the host's compare page (or nothing for GitLab, which uses a push option). */
export function compareUrl(remote: string, base: string, branch: string): string | null {
  const m = remote.match(/^(?:https?:\/\/(?:[^@/]+@)?|git@)([^/:]+)[/:](.+?)(?:\.git)?$/);
  if (!m) return null;
  const [, host, path] = m;
  if (/github/i.test(host)) return `https://${host}/${path}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1`;
  if (/bitbucket/i.test(host)) return `https://${host}/${path}/pull-requests/new?source=${encodeURIComponent(branch)}&dest=${encodeURIComponent(base)}`;
  if (/dev\.azure\.com|visualstudio\.com/i.test(host)) return `https://${host}/${path}/pullrequestcreate?sourceRef=${encodeURIComponent(branch)}&targetRef=${encodeURIComponent(base)}`;
  return null;
}

/** Git on Windows changes line ends unless told not to; a rule's code would then look changed. A file that is there already stays. */
function keepLineEnds(folder: string): boolean {
  const p = join(folder, '.gitattributes');
  if (existsSync(p)) return false;
  writeFileSync(p, '# Written by ISC Deployment Manager: the same line ends on every computer.\n*.json text eol=lf\n*.bsh text eol=lf\n*.csv text eol=lf\n*.zip binary\n*.jar binary\n');
  return true;
}

export interface PushResult { saved: number; branch?: string; commit?: string; pushed: boolean; pullRequest?: { how: 'compare page' | 'gitlab' | 'gh'; url?: string } }

/**
 * Copies the staged files into the repository folder and, when asked, commits them to a new branch and pushes it.
 * confirmRemote must equal the repository's remote address, as shown to the person. Never the default branch.
 */
export async function saveExport(preview: ExportPreview, o: {
  push: boolean; branch: string; pullRequest: boolean; confirmRemote: string; message: string;
  /** The repository from Settings, Connections, used when no folder is set: a fresh copy is made in workDir and pushed. */
  repository?: { access: RepoAccess; workDir: string; subfolder: string; author: string } | null;
}): Promise<PushResult> {
  mustBeClean(preview);
  if (!preview.folder && o.repository) return pushToRepository(preview, o, o.repository);
  if (!preview.folder) throw new IscError('Set the Git folder under Settings, Git, first. Or download the files as a zip.');
  const folder = resolve(preview.folder);
  if (!folder || !existsSync(folder)) throw new IscError(`The Git folder ${preview.folder} doesn't exist.`);
  const info = await repoInfo(folder);
  if (o.push) {
    if (!info.isRepo) throw new IscError(`${folder} isn't a Git working copy, so nothing can be pushed.`);
    if (!info.remote || o.confirmRemote !== info.remote) throw new IscError(`Confirm the remote address first: this folder pushes to ${info.remote || '(no remote)'}.`);
    if (!o.branch || o.branch === info.defaultBranch) throw new IscError(`Pushing to ${info.defaultBranch}, the default branch, isn't allowed. Use a new branch.`);
    await git(folder, ['fetch', 'origin', info.defaultBranch]).catch(() => '');
    await git(folder, ['switch', '-c', o.branch, `origin/${info.defaultBranch}`]).catch(async () => git(folder, ['switch', '-c', o.branch]));
  }
  for (const entry of readdirSync(preview.staged)) cpSync(join(preview.staged, entry), join(folder, entry), { recursive: true });
  const rules = keepLineEnds(folder);
  const r: PushResult = { saved: preview.files.length, pushed: false };
  if (!o.push) return r;
  await git(folder, ['add', '--', ...new Set([...preview.files.map((f) => f.path.split('/')[0]), ...(rules ? ['.gitattributes'] : [])])]);
  await git(folder, ['commit', '-m', o.message]);
  r.commit = await git(folder, ['rev-parse', 'HEAD']);
  r.branch = o.branch;
  const gitlab = /gitlab/i.test(info.remote);
  await git(folder, ['push', '-u', 'origin', o.branch, ...(o.pullRequest && gitlab ? ['-o', 'merge_request.create', '-o', `merge_request.target=${info.defaultBranch}`] : [])]);
  r.pushed = true;
  if (o.pullRequest) {
    if (gitlab) r.pullRequest = { how: 'gitlab' };
    else if (/github/i.test(info.remote) && await run('gh', ['--version'], { timeout: 10_000 }).then(() => true, () => false)) {
      const url = await run('gh', ['pr', 'create', '--fill', '--head', o.branch, '--base', info.defaultBranch], { cwd: folder, timeout: 60_000 }).then((x) => x.stdout.trim(), () => '');
      r.pullRequest = url ? { how: 'gh', url } : { how: 'compare page', url: compareUrl(info.remote, info.defaultBranch, o.branch) ?? undefined };
    } else r.pullRequest = { how: 'compare page', url: compareUrl(info.remote, info.defaultBranch, o.branch) ?? undefined };
  }
  rmSync(preview.staged, { recursive: true, force: true });
  return r;
}

/** Commits the staged files to a new branch of the repository in Settings, and pushes it. */
async function pushToRepository(preview: ExportPreview, o: { branch: string; confirmRemote: string; message: string; pullRequest: boolean },
  r: { access: RepoAccess; workDir: string; subfolder: string; author: string }): Promise<PushResult> {
  const say = (args: string[]) => gitWith(r.access, r.workDir, args);
  try {
    if (o.confirmRemote !== r.access.url) throw new IscError(`Confirm the remote address first: this pushes to ${r.access.url}.`);
    await workingCopy(r.access, r.workDir);
    const base = (await say(['symbolic-ref', '--short', 'HEAD']).catch(() => 'main')) || 'main';
    if (!o.branch || o.branch.startsWith('-') || o.branch === base) throw new IscError(`Pushing to ${base}, the default branch, isn't allowed. Use a new branch.`);
    if (await say(['ls-remote', '--heads', 'origin', `refs/heads/${o.branch}`])) throw new IscError(`The branch ${o.branch} is already in the repository. Choose another name.`);
    await say(['switch', '--quiet', '-c', o.branch]);
    const to = join(r.workDir, r.subfolder);
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(preview.staged)) cpSync(join(preview.staged, entry), join(to, entry), { recursive: true });
    keepLineEnds(to);
    await say(['add', '--all']);
    if (!await say(['status', '--porcelain'])) throw new IscError(`Nothing to save: every file is the same as in ${base}.`);
    const name = r.author.replace(/[<>\n\r]/g, '').slice(0, 80) || 'ISC Deployment Manager';
    await say(['-c', `user.name=${name}`, '-c', 'user.email=isc-deployment-manager@localhost', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', o.message]);
    const commit = await say(['rev-parse', 'HEAD']);
    await say(['push', '--quiet', 'origin', `HEAD:refs/heads/${o.branch}`]);
    const url = o.pullRequest ? compareUrl(r.access.url, base, o.branch) ?? undefined : undefined;
    rmSync(preview.staged, { recursive: true, force: true });
    return { saved: preview.files.length, branch: o.branch, commit, pushed: true, ...(url ? { pullRequest: { how: 'compare page' as const, url } } : {}) };
  } finally {
    rmSync(r.workDir, { recursive: true, force: true });
  }
}
