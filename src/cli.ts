#!/usr/bin/env node
/**
 * iscdm - ISC Deployment Manager.
 *
 * Deployment lifecycle (one folder per change under runs/):
 *   export    --prefix ISC_SRC --out bundle.json [--select objects.txt] [--types A,B] [--normalized] [--with-dependencies required|all]
 *   files     --out config [--select objects.txt] [--types A,B]          write the sandbox's objects as files for Git
 *   bundle    --folder config --commit SHA --out bundle.json [--select objects.txt | --changed paths.txt] [--repository URL] [--ref main]
 *             [--replace-secrets] [--workflow-state follow|off]                 a bundle from those files, for plan
 *   build     --folder config --tenant "Production" --out built           the files as that tenant would get them, no tenant contacted
 *   plan      --bundle bundle.json --run runs/CHG1 --ticket CHG1 --author test-author [--title "..."] [--canaries ids.txt] [--skip-sources | --all-sources] [--skip-analysis] [--owners owners.json]
            [--checks "sod=tenant,test_identities=auto"] [--stage prod --previous runs/CHG1-qa]
 *             [--checks "sod=tenant,test_identities=auto"] [--stage prod --previous runs/CHG1-qa]
 *   approve   --run runs/CHG1 --approver test-approver [--reject] [--comment "..."] [--left FILE]
 *   apply     --run runs/CHG1 --actor test-deployer [--draft-id ID]
 *   verify    --run runs/CHG1 --actor test-deployer [--wait 120]
 *   rollback  --run runs/CHG1 --actor test-deployer [--reason "..."] [--draft-id ID] [--delete-added] [--undo-later]
            [--only TYPE::name,TYPE::name]   only these objects; the rest stays deployed
 *             [--only TYPE::name,TYPE::name]   only these objects; the rest stays deployed
 *   report    --run runs/CHG1 [--out report.html]
  watch     --run runs/CHG1                         re-check sources and test identities now
  evidence  --run runs/CHG1                         export the evidence with its SHA-256 manifest
 *   watch     --run runs/CHG1                         re-check sources and test identities now
 *   evidence  --run runs/CHG1                         export the evidence with its SHA-256 manifest
 * Operations:
 *   drift     LEFT.json RIGHT.json [--report drift.md]   (inputs from `export --normalized`)
 *   sources   [--prefix ISC_DST] [--out sources.json]
 *   notify-test                                          send a test message to every configured channel
  ticket-check --ticket CHG1                           show the change ticket's status in ServiceNow or Jira
 * Global: --policy policy.json (or ISCDM_POLICY). Target tenant defaults to ISC_DST_*, source to ISC_SRC_*.
 * Exit codes: 0 ok · 1 error/blocked · 2 drift found · 3 verification failed.
 */
import { SlowDown, hearingWaits, waitText } from './slowdown';
import { configureExtras, keepAttachmentsWithRun, neverDeployFilter, withFilesOf, withRepoFiles } from './coverage';
import { readText } from './text';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { featureOffText, rulesAreAFile } from './extras';
import { pipelineMayDeploy } from './oneway';
import { OwnerChoice, peopleNamed } from './owners';
import { exportExtras, exportable, saveExport, stageExport } from './gitexport';
import { FILE_FOLDERS, GitItem, fillPlaceholders, fromFile, originOf, readFolder } from './gitfiles';
import { applyTenantValues, sameKey } from './tenantvalues';
import { ValueRow, columnFor, fromCsv, fromProperties, rowsOf, withProperties, withRows, wordOf } from './valuetable';
import { loadSecretBundles } from './secretvars';
import { secretNames } from './sourceroute';
import { IscClient, IscError } from './client';
import { compare, hasDrift, toMarkdown } from './drift';
import { configuredChannels, notify, ticketStatus } from './integrations';
import { deployRun, planRun, recordDecision, rollbackRun, verifyRun, watchRun } from './lifecycle';
import { Approval, CHECK_KEYS, Checks, Policy, asLevels, checkPlan, loadPolicy, openApprovals, requirementsNow, resolveChecks, stagesOf, writersOf } from './policy';
import { exportEvidence } from './evidence';
import { withDependencies } from './dependencies';
import { ruleStateText, rulesNotLive } from './ruleapproval';
import { Plan, VerifyResult, changedSinceDeploy, foundBack, retryCleanup } from './pipeline';
import { keysOf, namesGiven, partsInWords, planLeft, rollbackParts, withParts } from './rollbackpart';
import { fieldList } from './words';
import { canonicalHash } from './run';
import { render } from './report';
import { readCredential, warningOf } from './expiry';
import { parseBig, plainBig } from './bignumbers';
import { Run } from './run';
import { checkSources } from './sanity';
import { applyNetwork, configureGate } from './gate';
import { useRulesFrom } from './platform';
import { NotApprovedYet, approvalsFromApp, pairsFromApp, sendRecords } from './applink';
import { tenantWord } from './tenantname';
import { NamePair, Names, applyNames, pairsFor, rememberPairs } from './names';
import { dataDirOfRun } from './pipeline';
import { configureRateLimits, isRateLimitWait } from './ratelimit';
import { exportConfig, keyOf, normalize, select } from './spconfig';

export interface Args {
  _: string[];
  [k: string]: string | boolean | string[];
}

const HELP = String.raw`iscdm - ISC Deployment Manager.

Deployment lifecycle (one folder per change under runs/):
  deploy    --ticket CHG1 --folder config | --select objects.txt [--title "..."] [--yes] [--stage prod]    all of it in one go: plan, show, ask, deploy, check
            It stops where the policy asks for an approval; after it: deploy --run CHG1. Its records are kept in ~/.iscdm/runs (or ISCDM_RUNS)
  export    --prefix ISC_SRC --out bundle.json [--select objects.txt] [--types A,B] [--normalized] [--with-dependencies required|all]
  files     --out config [--select objects.txt] [--types A,B]          write the sandbox's objects as files for Git
  bundle    --folder config --commit SHA --out bundle.json [--select objects.txt | --changed paths.txt] [--repository URL] [--ref main]
            [--replace-secrets] [--workflow-state follow|off]                 a bundle from those files, for plan
  build     --folder config --tenant "Production" --out built           the files as that tenant would get them, no tenant contacted
  plan      --bundle bundle.json --run runs/CHG1 --ticket CHG1 --author test-author [--title "..."] [--canaries ids.txt] [--skip-sources | --all-sources] [--skip-analysis] [--owners owners.json]
  approve   --run runs/CHG1 --approver test-approver [--reject] [--comment "..."] [--left FILE]
  apply     --run runs/CHG1 --actor test-deployer [--draft-id ID]
  verify    --run runs/CHG1 --actor test-deployer [--wait 120]
  rollback  --run runs/CHG1 --actor test-deployer [--reason "..."] [--draft-id ID] [--delete-added] [--undo-later]
  report    --run runs/CHG1 [--out report.html]
  send      --run runs/CHG1 [--people people.txt] [--repository URL] [--approve-in app] [--doing deploying]   a pipeline's records to the app (ISCDM_APP_URL, ISCDM_APP_KEY)
  app-approvals --run runs/CHG1 --deployer test-deployer [--wait MINUTES]                 the approvals given there
Operations:
  drift     LEFT.json RIGHT.json [--report drift.md]   (inputs from 'export --normalized')
  sources   [--prefix ISC_DST] [--out sources.json]
  notify-test                                          send a test message to every configured channel
  ticket-check --ticket CHG1                           show the change ticket's status in ServiceNow or Jira
Global: --policy policy.json (or ISCDM_POLICY). Target tenant defaults to ISC_DST_*, source to ISC_SRC_*.
Exit codes: 0 ok · 1 error/blocked · 2 drift found · 3 verification failed · 75 waiting, run it again · 76 not approved yet.`;

/** --workflow-state follow | off; without it a workflow or a role in the target stays on or off as it is there. */
function workflowStateOf(a: Args): 'follow' | 'off' | undefined {
  const v = str(a, 'workflow-state');
  if (v && v !== 'follow' && v !== 'off') throw new IscError('--workflow-state is follow or off.');
  return (v || undefined) as 'follow' | 'off' | undefined;
}
const BOOLEAN_FLAGS = new Set(['all-sources', 'delete-added', 'undo-later', 'replace-own', 'pull-request', 'skip-analysis', 'normalized', 'reject', 'skip-sources', 'replace-secrets', 'yes', 'help']);

export function parseArgs(argv: string[]): Args {
  const out: Args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2);
      if (inline !== undefined) out[k] = inline;
      else if (BOOLEAN_FLAGS.has(k)) out[k] = true;
      else {
        const v = argv[i + 1];
        if (v === undefined || v.startsWith('--')) throw new IscError(`--${k} needs a value`);
        out[k] = v;
        i++;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

const str = (a: Args, k: string, d = ''): string => (typeof a[k] === 'string' ? (a[k] as string) : d);

function need(a: Args, k: string): string {
  const v = str(a, k);
  if (!v) throw new IscError(`--${k} is required`);
  return v;
}

function lines(path: string): string[] {
  if (!path) return [];
  return readText(path).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

function write(path: string, data: unknown): void {
  mkdirSync(dirname(path) || '.', { recursive: true });
  writeFileSync(path, typeof data === 'string' ? data : `${plainBig(JSON.stringify(data, null, 2))}\n`);
}

function actor(a: Args, k: string): string {
  const who = str(a, k) || process.env.ISCDM_ACTOR || process.env.GITHUB_ACTOR;
  if (!who) throw new IscError(`Say who is acting: --${k}, or set ISCDM_ACTOR.`);
  return who;
}

const fileFolder = (name: string): string => name.replace(/[\\/:*?"<>|]+/g, '_').trim();

/** Where "deploy" keeps its records: one place on this computer, whatever folder it is started in, so a rollback finds them. */
const runsFolder = (): string => process.env.ISCDM_RUNS || join(process.env.ISCDM_DATA_DIR || join(homedir(), '.iscdm'), 'runs');
/** A name alone, such as CHG1, is a deployment kept there; anything else is a folder. */
const runFolder = (v: string): string => (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v) && !existsSync(v) && existsSync(join(runsFolder(), v)) ? join(runsFolder(), v) : v);

async function askYes(question: string): Promise<boolean> {
  const io = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await new Promise<string>((r) => { io.question(question, r); io.once('close', () => r('')); })).trim()); } finally { io.close(); }
}

/** Plan, show, ask, deploy and check in one go, each through the command that a pipeline would call. */
async function deployInOneGo(a: Args, policy: Policy, log: (s: string) => void, err: (s: string) => void, ask = askYes): Promise<number> {
  const shared = str(a, 'policy') ? ['--policy', str(a, 'policy')] : [];
  const step = (...argv: string[]): Promise<number> => command([...argv, ...shared], log, err);
  const who = str(a, 'actor') || process.env.ISCDM_ACTOR || process.env.GITHUB_ACTOR || userInfo().username;
  let dir = str(a, 'run') ? runFolder(str(a, 'run')) : '';
  if (!dir) {
    const ticket = need(a, 'ticket');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(ticket)) throw new IscError('--ticket may hold letters, digits, dots, dashes and underscores only.');
    dir = join(runsFolder(), ticket);
    if (existsSync(join(dir, 'deploy.json')) || existsSync(join(dir, 'deploy-journal.json'))) throw new IscError(`${ticket} was deployed already, or began to be. To go on with it or check it: iscdm deploy --run ${ticket}. To take it back: iscdm rollback --run ${ticket} --actor ${who}. A new change needs a ticket of its own.`);
    mkdirSync(runsFolder(), { recursive: true });
    const work = mkdtempSync(join(tmpdir(), 'iscdm-deploy-')), bundle = join(work, 'bundle.json');
    try {
      const folder = str(a, 'folder');
      const read = folder ? await step('bundle', '--folder', folder, '--commit', str(a, 'commit') || commitOf(folder), '--out', bundle, ...(str(a, 'select') ? ['--select', str(a, 'select')] : [])) : await step('export', '--select', need(a, 'select'), '--out', bundle);
      if (read) return read;
      const planned = await step('plan', '--bundle', bundle, '--run', dir, '--ticket', ticket, '--title', str(a, 'title') || ticket, '--author', who, ...['stage', 'canaries', 'owners', 'checks'].flatMap((k) => (str(a, k) ? [`--${k}`, str(a, k)] : [])));
      if (planned) {
        const p = existsSync(join(dir, 'plan.json')) ? readJson(join(dir, 'plan.json')) as Plan : null;
        return p && !p.adds.length && !Object.keys(p.modifies).length && !p.blockers?.length ? 0 : planned;
      }
    } finally { rmSync(work, { recursive: true, force: true }); }
  }
  const run = new Run(dir), p = run.load<Plan>('plan.json'), id = run.id;
  const changes = p.adds.length + Object.keys(p.modifies).length;
  if (!run.has('deploy.json')) {
    const open = openApprovals(policy, p, run.load<Approval[]>('approvals.json', []), p.bundleHash);
    if (open.length) {
      open.forEach((x) => log(`Still needed: ${x.text}`));
      log(`Nothing has been deployed. After the approval (iscdm approve --run ${id} --approver NAME), go on with: iscdm deploy --run ${id}`);
      return 76;
    }
    const question = `Deploy ${changes} object${changes === 1 ? '' : 's'} to ${p.target}? (yes or no) `;
    if (!a.yes && !(process.stdin.isTTY || ask !== askYes)) throw new IscError(`Nobody can answer "${question.trim()}" here. Read the plan above, then run it again with --run ${id} --yes.`);
    if (!a.yes && !await ask(question)) { log(`Nothing has been deployed. The plan is kept: iscdm deploy --run ${id}`); return 0; }
    const done = await step('apply', '--run', dir, '--actor', who);
    if (done) { log(`To go on: iscdm deploy --run ${id}. To take back what was written: iscdm rollback --run ${id} --actor ${who}`); return done; }
  }
  const good = await step('verify', '--run', dir, '--actor', who);
  log(`${good ? 'Deployed, but the check found something: see above' : 'Deployed and checked'}. To take it back: iscdm rollback --run ${id} --actor ${who}`);
  return good;
}

const commitOf = (folder: string): string => { try { return execFileSync('git', ['-C', folder, 'rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'local-files'; } catch { return 'local-files'; } };

const readJson = (p: string): any => parseBig(readText(p));

/** --checks "key=value,key=value" into check choices. */
function parseChecks(spec: string): Partial<Checks> {
  const out: Partial<Checks> = {};
  for (const part of spec.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [k, v] = part.split('=');
    if (!CHECK_KEYS.includes(k as keyof Checks)) throw new IscError(`Unknown check "${k}". Checks: ${CHECK_KEYS.join(', ')}`);
    (out as any)[k] = v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v ?? '') ? Number(v) : v;
  }
  return out;
}

/** A client when its environment variables are set, otherwise null. */
function optionalClient(prefix: string): IscClient | null {
  try {
    return IscClient.fromEnv(prefix);
  } catch {
    return null;
  }
}

/** The target client of a run: its stage's prefix, or --target. Without a stage it is the first one of the rules, whatever its connection is called. */
function targetOf(a: Args, policy: ReturnType<typeof loadPolicy>, run?: Run): IscClient {
  if (str(a, 'target')) return IscClient.fromEnv(str(a, 'target'));
  const stage = str(a, 'stage') || (run?.has('plan.json') ? run.load<Plan>('plan.json').stage : '') || '';
  const known = stagesOf(policy);
  const st = stage ? known.find((x) => x.name === stage) : known[0];
  const client = IscClient.fromEnv(st?.target_prefix ?? 'ISC_DST');
  if (stage && !st) {
    // Never another tenant in its place: a stage the rules don't have would be written to the first one.
    const planned = run?.has('plan.json') ? run.load<Plan>('plan.json').target : '';
    if (!planned || planned.toLowerCase() !== client.tenantName.toLowerCase()) {
      throw new IscError(`The rules have no stage named "${stage}"; they have ${known.map((x) => x.name).join(', ')}. Nothing was written. `
        + 'In a pipeline the rules are those from before the change that is deployed: add the stage to policy.json first, merge it, and then deploy.');
    }
  }
  return client;
}

/** The table of values beside the objects in Git: config/values.csv. */
const VALUES_FILE = 'values.csv';

/** The rows of a table in a file. A line that can't be used stops the deployment: a value left out unseen would be the sandbox's. */
function readValues(path: string): ValueRow[] {
  const { rows, problems } = fromCsv(readText(path));
  if (problems.length) throw new IscError(`${path}: ${problems.join(' ')}`);
  return rows;
}

/** The properties files beside the objects in Git, one for each tenant: prod.target.properties holds %%NAME%%=value. */
function readProperties(folder: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const f of existsSync(folder) ? readdirSync(folder).filter((x) => /\.properties$/i.test(x)).sort() : []) {
    const { values, problems } = fromProperties(readText(join(folder, f)));
    if (problems.length) throw new IscError(`${f}: ${problems.join(' ')}`);
    out[wordOf(f)] = values;
  }
  return out;
}

type FromGit = { values?: ValueRow[]; properties?: Record<string, Record<string, string>> };

/**
 * The policy with the values a bundle brought from Git laid over its own: the table, and the properties file of this
 * tenant. Which file that is: the one ISCDM_PROPERTIES names, the one whose name means this stage or tenant.
 */
function withBundleValues<P extends ReturnType<typeof loadPolicy>>(policy: P, bundle: unknown, stage = '', tenant = ''): P {
  const b = (bundle ?? {}) as FromGit;
  const files = Object.keys(b.properties ?? {});
  if (!b.values?.length && !files.length) return policy;
  if (!policy.extras.features.tenant_values) throw new IscError(featureOffText('tenant_values'));
  let extras = policy.extras;
  if (b.values?.length) {
    const id = (r: ValueRow) => `${r.key}|${r.field}`.toLowerCase();
    const mine = new Set(b.values.map(id));
    extras = withRows(extras, [...rowsOf(extras).filter((r) => !mine.has(id(r))), ...b.values]);
  }
  if (files.length) {
    const here = stage || stagesOf(policy)[0].name;
    // A later tenant of the path has a variable of its own: the first one's file is never used for it.
    const asked = (process.env[`ISCDM_PROPERTIES_${here.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`] ?? (here === stagesOf(policy)[0].name ? process.env.ISCDM_PROPERTIES : ''))?.trim();
    const hits = asked ? files.filter((f) => f.toLowerCase() === wordOf(asked).toLowerCase())
      : files.filter((f) => columnFor(f, [{ name: here, tenant }], extras.tenant_names) === here);
    if (hits.length !== 1) throw new IscError(`${hits.length ? 'More than one' : 'None'} of the properties files (${files.map((f) => `${f}.target.properties`).join(', ')}) is for ${tenant || here}. Set ISCDM_PROPERTIES to the one to use, for example ${files[0]}.`);
    extras = { ...extras, tenant_values: withProperties(extras.tenant_values, here, b.properties![hits[0]]) };
  }
  return { ...policy, extras };
}

/** The end of the token of the connection this command uses, said from 30 days before. True when one no longer works. */
async function warnAboutTokens(client: IscClient | null, say: (s: string) => void): Promise<boolean> {
  if (!client) return false;
  const c = await readCredential(client, '');
  const text = warningOf(c);
  if (!text) return false;
  // GitHub and Azure DevOps show such a line at the top of the run.
  const level = c.works ? 'warning' : 'error';
  say(`${process.env.GITHUB_ACTIONS ? `::${level}::` : process.env.TF_BUILD ? `##vso[task.logissue type=${level}]` : `${level.toUpperCase()}: `}${text}`);
  return !c.works;
}

/** The connection a command writes to or reads from, or null when that is said later in its own words. */
function tokenOf(a: Args, policy: ReturnType<typeof loadPolicy>): IscClient | null {
  try { return targetOf(a, policy, str(a, 'run') ? new Run(str(a, 'run')) : undefined); } catch { return null; }
}

/** Which tenant the objects of Git come from, known without a sign-in to it. */
function tenantOnly(prefix: string): { name: string; baseUrl?: string } | null {
  const baseUrl = process.env[`${prefix}_BASE_URL`], name = tenantWord(process.env[`${prefix}_TENANT`] || baseUrl || '');
  return name ? { name: name.replace(/^https?:\/\//, '').split('.')[0], ...(baseUrl ? { baseUrl } : {}) } : null;
}

export async function main(argv: string[], log: (s: string) => void = console.log, err: (s: string) => void = console.error): Promise<number> {
  rulesAreAFile(true);
  // A wait is said in the log, or a pipeline looks as if it hung. The same one, over and over, is said twice a minute.
  let said = '', at = 0;
  const wait = (w: SlowDown): void => {
    if (w.seconds < 5 || (said === w.what && Date.now() - at < 30_000)) return;
    said = w.what; at = Date.now(); log(`${waitText(w)}.`);
  };
  try { return await hearingWaits(wait, () => command(argv, log, err)); } finally { rulesAreAFile(false); }
}

async function command(argv: string[], log: (s: string) => void, err: (s: string) => void): Promise<number> {
  let a: Args;
  try {
    a = parseArgs(argv);
  } catch (e) {
    err(`ERROR: ${(e as Error).message}`);
    return 1;
  }
  const [cmd, ...rest] = a._;
  if (!cmd || a.help) {
    log(HELP);
    return a.help ? 0 : 1;
  }
  if (cmd !== 'plan' && cmd !== 'deploy' && str(a, 'run')) a.run = runFolder(str(a, 'run'));
  let policy = loadPolicy(str(a, 'policy', process.env.ISCDM_POLICY || 'policy.json'));
  // The developer's notes are asked for by the plan itself. Nobody presses a button here.
  const needNotes = policy.approval_levels.check;
  policy.approval_levels = { ...policy.approval_levels, check: false };
  // ISCDM_DATA_DIR shares the per-tenant rate-limit record with the app (and other runs) on this machine or share.
  configureRateLimits({ dir: process.env.ISCDM_DATA_DIR || null, limits: policy.rate_limits });
  useRulesFrom(process.env.ISCDM_DATA_DIR || null);
  configureGate();
  configureExtras(policy);
  try { applyNetwork(policy.network); } catch { /* a missing certificate file is reported by Settings */ }
  try {
    if (['apply', 'verify', 'watch', 'rollback'].includes(cmd) && str(a, 'run')) {
      const r = new Run(str(a, 'run'));
      if (r.has('bundle-source.json')) policy = withBundleValues(policy, r.load('bundle-source.json'), r.has('plan.json') ? String(r.load<Plan>('plan.json').stage ?? '') : '', r.has('plan.json') ? String(r.load<Plan>('plan.json').target ?? '') : '');
    }
    if (['export', 'plan', 'apply', 'verify', 'watch', 'rollback', 'drift'].includes(cmd)) {
      const ends = await warnAboutTokens(cmd === 'export' ? optionalClient(str(a, 'prefix', 'ISC_SRC')) : tokenOf(a, policy), err);
      if (ends) return 1;
    }
    switch (cmd) {
      case 'deploy': return await deployInOneGo(a, policy, log, err);
      case 'export': {
        let doc = await exportConfig(IscClient.fromEnv(str(a, 'prefix', 'ISC_SRC')), str(a, 'types') ? str(a, 'types').split(',') : undefined);
        if (str(a, 'select') && a['with-dependencies']) {
          // Compare with the target to add what the chosen objects need (objects it's missing; with "all", also ones that differ).
          const target = await exportConfig(IscClient.fromEnv(str(a, 'target', 'ISC_DST')), str(a, 'types') ? str(a, 'types').split(',') : undefined);
          const mode = a['with-dependencies'] === 'all' ? 'all' : 'required';
          const r = withDependencies(doc, target, lines(str(a, 'select')), mode);
          r.added.forEach((d) => log(`  + ${d.key} (${d.reason === 'missing' ? 'not in the target' : 'differs in the target'}; needed by ${d.neededBy.map((n) => n.key).join(', ')})`));
          doc = select(doc, r.keys);
        } else if (str(a, 'select')) doc = select(doc, lines(str(a, 'select')));
        const out = need(a, 'out');
        write(out, a.normalized ? normalize(doc) : doc);
        log(`Exported ${doc.objects.length} objects -> ${out}`);
        return 0;
      }
      case 'files': {
        // Writes a tenant's objects as the files Export to Git makes, into a folder of a repository.
        const client = IscClient.fromEnv(str(a, 'prefix', 'ISC_SRC'));
        const doc = await exportConfig(client, str(a, 'types') ? str(a, 'types').split(',') : undefined);
        const items = exportable(str(a, 'select') ? select(doc, lines(str(a, 'select'))).objects : doc.objects, policy.extras.git.never_export);
        const values = policy.extras.features.tenant_values ? policy.extras.tenant_values : [];
        const out = need(a, 'out');
        mkdirSync(out, { recursive: true });
        const staging = mkdtempSync(join(tmpdir(), 'iscdm-files-'));
        try {
          const pv = stageExport(items, values, staging, out, await exportExtras(client, doc.objects, items, process.env.ISCDM_DATA_DIR || null));
          const r = await saveExport({ ...pv, folder: out }, { push: false, branch: '', pullRequest: false, confirmRemote: '', message: '' });
          const n = (s: string) => pv.files.filter((f) => f.since === s).length;
          log(`${r.saved} files -> ${out} (${n('new')} new, ${n('changed')} changed, ${n('same')} the same)`);
        } finally { rmSync(staging, { recursive: true, force: true }); }
        return 0;
      }
      case 'bundle': {
        // The other way: a bundle from the files of one commit, for plan.
        const folder = need(a, 'folder');
        // Connector files and logos travel beside the bundle until plan keeps them with the deployment.
        const picked = str(a, 'changed') ? lines(str(a, 'changed')).map((f) => f.replace(/\\/g, '/').split(`/${FILE_FOLDERS.connector}/`)[1]?.split('/')[0]) : str(a, 'select') ? lines(str(a, 'select')).map((k) => k.replace(/^CUSTOM_CONNECTOR::/i, '')) : null;
        const doc = await withRepoFiles(folder, dirname(need(a, 'out')), readFolder(folder, secretNames(process.env.ISCDM_DATA_DIR || null)),
          { say: log, ...(process.env.ISCDM_DATA_DIR ? { cacheDir: process.env.ISCDM_DATA_DIR } : {}), ...(picked ? { connectors: (n: string) => picked.some((p) => p?.toLowerCase() === n.toLowerCase()) } : {}) });
        let keys = str(a, 'select') ? lines(str(a, 'select')) : [];
        if (str(a, 'changed')) {
          // Paths of changed files, one per line, as "git diff --name-only" prints them.
          const root = `${need(a, 'folder').replace(/^\.\//, '').replace(/\/+$/, '')}/`;
          for (const f of lines(str(a, 'changed'))) {
            if (!f.startsWith(root)) continue;
            const top = f.slice(root.length);
            // Values changed: that is a change of the objects they are for. --before is a folder with the files as they were.
            const old = str(a, 'before') ? join(str(a, 'before'), top) : '';
            const was = old && existsSync(old) && readText(old).trim() ? readText(old) : '';
            if (top === VALUES_FILE) {
              const before = new Map((was ? fromCsv(was).rows : []).map((r) => [`${r.key}|${r.field}`, canonicalHash(r)]));
              const now = existsSync(f) ? readValues(f) : [];
              const differs = [...now.filter((r) => before.get(`${r.key}|${r.field}`) !== canonicalHash(r)).map((r) => r.key), ...[...before.keys()].filter((k) => !now.some((r) => `${r.key}|${r.field}` === k)).map((k) => k.split('|')[0])];
              for (const k of new Set(differs)) if (doc.objects.some((o) => keyOf(o) === k)) keys.push(k);
              continue;
            }
            if (!top.includes('/') && /\.properties$/i.test(top)) {
              const [x, y] = [was ? fromProperties(was).values : {}, existsSync(f) ? fromProperties(readText(f)).values : {}];
              const names = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((n) => x[n] !== y[n]);
              const rows = existsSync(join(folder, VALUES_FILE)) ? withRows({ ...policy.extras }, readValues(join(folder, VALUES_FILE))).tenant_values : policy.extras.tenant_values;
              for (const o of doc.objects) if (names.some((n) => JSON.stringify(o.object).includes(`%%${n}%%`) || JSON.stringify(o.object).includes(`%%${n}:`) || rows.some((v) => v.name === n && v.types.length === 1 && v.types[0].toLowerCase() === keyOf(o).toLowerCase()))) keys.push(keyOf(o));
              continue;
            }
            const [dir, owner] = f.slice(root.length).split('/');
            if (Object.values(FILE_FOLDERS).includes(dir as never)) {
              const type = dir === FILE_FOLDERS.connector ? 'CUSTOM_CONNECTOR' : dir === FILE_FOLDERS.logo ? 'BRANDING_LOGO' : 'CONNECTOR_FILE';
              const mine = doc.objects.filter((o) => o.self?.type === type && [f.split('/').pop(), undefined].includes(type === 'CUSTOM_CONNECTOR' ? undefined : String((o.object as any).name))
                && fileFolder(String((o.object as any).connector ?? (o.object as any).source)) === owner);
              if (!existsSync(f) && !(type === 'CUSTOM_CONNECTOR' && mine.length)) log(`NOTE: ${f} was deleted. A file already uploaded to the target stays there.`);
              for (const o of mine) {
                keys.push(keyOf(o));
                const of = `${type === 'BRANDING_LOGO' ? 'BRANDING_CONFIG' : 'SOURCE'}::${(o.object as any).source}`;
                if (type !== 'CUSTOM_CONNECTOR' && doc.objects.some((x) => keyOf(x) === of)) keys.push(of);
              }
              continue;
            }
            // A rule's code is in a file of its own: the rule it belongs to is what changed.
            if (/\.(?:bsh|ps1)$/.test(f)) {
              const at = f.replace(/\.(?:bsh|ps1)$/, '.json');
              if (existsSync(at)) keys.push(keyOf(fromFile(readText(at), at, undefined, () => '')));
              continue;
            }
            if (!f.endsWith('.json')) continue;
            if (existsSync(f)) keys.push(keyOf(fromFile(readText(f), f, undefined, () => '')));
            else log(`NOTE: ${f} was deleted. Deployments from Git don't delete objects in the target.`);
          }
          if (!keys.length) throw new IscError('No object file was changed, so there is nothing to deploy.');
        }
        const commit = need(a, 'commit');
        const git = { repository: str(a, 'repository') || 'local folder', ref: str(a, 'ref') || commit, commit, folder: need(a, 'folder') };
        const chosen = keys.length ? select(doc, withFilesOf(doc, keys)) : doc;
        // A logo that didn't change goes along only for a branding the target doesn't have yet: no tenant says which logo it has.
        if (str(a, 'changed')) chosen.objects = chosen.objects.map((o) => (o.self?.type === 'BRANDING_LOGO' && !keys.includes(keyOf(o)) ? { ...o, object: { ...o.object, unchanged: true } } : o));
        // A connector file that did change replaces the target's: a pipeline remembers nothing of what it sent earlier.
        if (str(a, 'changed')) chosen.objects = chosen.objects.map((o) => (o.self?.type === 'CONNECTOR_FILE' && keys.includes(keyOf(o)) ? { ...o, object: { ...o.object, reupload: true } } : o));
        if (a['replace-secrets'] && !policy.extras.features.secret_replace) throw new IscError(featureOffText('secret_replace'));
        const table = join(folder, VALUES_FILE);
        const values = existsSync(table) ? readValues(table).filter((r) => chosen.objects.some((o) => sameKey(keyOf(o), r.key))) : [];
        if (values.length && !policy.extras.features.tenant_values) throw new IscError(featureOffText('tenant_values'));
        const properties = readProperties(folder);
        write(need(a, 'out'), { ...chosen, ...(values.length ? { values } : {}), ...(Object.keys(properties).length ? { properties } : {}), git, ...(a['replace-secrets'] ? { replaceSecrets: true } : {}), ...(workflowStateOf(a) ? { workflowState: workflowStateOf(a) } : {}) });
        log(`${chosen.objects.length} object${chosen.objects.length === 1 ? '' : 's'} from ${git.commit.slice(0, 12)} -> ${need(a, 'out')}`);
        return 0;
      }
      case 'build': {
        // What a deploy from these files would hold for one tenant, written as files. No tenant is contacted.
        const names = need(a, 'tenant').split(',').map((x) => x.trim()).filter(Boolean);
        const doc = readFolder(need(a, 'folder'), secretNames(process.env.ISCDM_DATA_DIR || null));
        policy = withBundleValues(policy, { values: existsSync(join(need(a, 'folder'), VALUES_FILE)) ? readValues(join(need(a, 'folder'), VALUES_FILE)) : [], properties: readProperties(need(a, 'folder')) }, names[0], names[1] ?? names[0]);
        const nd = neverDeployFilter(str(a, 'select') ? select(doc, lines(str(a, 'select'))) : doc, policy.extras, names);
        const values = policy.extras.features.tenant_values ? policy.extras.tenant_values : [];
        const filled = fillPlaceholders(nd.bundle, values, names);
        const done = applyTenantValues(filled.bundle, values, names);
        const missing = [...filled.missing, ...done.missing];
        const named = applyNames(done.bundle, new Names(policy.extras.features.object_names ? policy.extras.object_names : [], [], names, undefined, new Set(done.bundle.objects.filter((x) => x.self?.type === 'RULE').map((x) => String(x.self!.name).toLowerCase()))), policy.extras.name_answers);
        const out = need(a, 'out');
        for (const it of named.bundle.objects as GitItem[]) {
          const [type, ...rest] = keyOf(it).split('::');
          write(join(out, type.toLowerCase().replace(/_/g, '-'), `${fileFolder(rest.join('::'))}.json`), {
            type, name: rest.join('::'), object: it.object, ...(it.api ? { api: it.api } : {}),
            ...(it.secretVars && Object.keys(it.secretVars).length ? { secretsFrom: it.secretVars } : {}),
          });
        }
        nd.left.forEach((k) => log(`Left out: ${k} is never deployed to ${names[0]}`));
        missing.forEach((m) => log(`MISSING: ${m}`));
        named.renamed.forEach((x) => log(`${x.key} is called ${x.to.split('::').slice(1).join('::')} for ${names[0]}`));
        log(`${done.bundle.objects.length} objects for ${names[0]} -> ${out} (${filled.applied.length + done.applied.length} values filled in)`);
        return missing.length ? 1 : 0;
      }
      case 'plan': {
        const run = new Run(need(a, 'run'));
        const requested = parseChecks(str(a, 'checks'));
        if (a['all-sources']) requested.source_checks = 'all';
        if (a['skip-sources']) requested.source_checks = 'none';
        const chosen = resolveChecks(policy, requested);
        chosen.refused.forEach((k) => log(`NOTE: check "${k}" is locked by the policy; using the policy's setting.`));
        const stageName = str(a, 'stage') || stagesOf(policy)[0].name;
        const target = targetOf(a, policy);
        let previous: { runId: string; sourceBundleHash: string; problem: string | null } | undefined;
        let bundle = str(a, 'bundle') ? readJson(str(a, 'bundle')) : undefined;
        if (bundle && workflowStateOf(a)) bundle = { ...bundle, workflowState: workflowStateOf(a) };
        if (str(a, 'previous')) {
          const prev = new Run(str(a, 'previous'));
          const pp = prev.load<Plan>('plan.json');
          const v = prev.load<VerifyResult | null>('verify.json', null);
          const problem = !v ? `${prev.id} hasn't been verified.` : !v.passed ? `${prev.id} failed verification.` : prev.has('rollback.json') ? `${prev.id} was rolled back.` : rollbackParts(prev).length ? `some objects of ${prev.id} were rolled back. Deploy the corrected ones there first, as a change of its own.` : null;
          previous = { runId: prev.id, sourceBundleHash: pp.sourceBundleHash ?? canonicalHash(prev.load('bundle.json')), problem };
          bundle = bundle ?? (prev.has('bundle-source.json') ? prev.load('bundle-source.json') : prev.load('bundle.json'));
        }
        policy = withBundleValues(policy, bundle, stageName, target.tenantName);
        if (originOf(bundle) && !policy.extras.features.git_deploy) throw new IscError(featureOffText('git_deploy'));
        if (!bundle) throw new IscError('--bundle is required (or --previous to continue a verified deployment).');
        const subs = policy.environments?.[stageName]?.substitutions ?? policy.environments?.[target.tenantName]?.substitutions ?? [];
        // Owners the sandbox has and the target doesn't: { "sandbox name": "name in the target" }.
        const owners: OwnerChoice[] = [];
        if (str(a, 'owners') && existsSync(str(a, 'owners'))) {
          if (!policy.extras.features.owner_choice) throw new IscError(featureOffText('owner_choice'));
          for (const [from, to] of Object.entries(readJson(str(a, 'owners')) as Record<string, string>)) {
            const found = await peopleNamed(target, String(to));
            if (found.length !== 1) throw new IscError(`${str(a, 'owners')}: ${found.length ? 'more than one person' : 'nobody'} in ${target.tenantName} has the user name "${to}".`);
            owners.push({ from, to: found[0].name, id: found[0].id });
          }
        }
        await pipelineMayDeploy(target);
        keepAttachmentsWithRun(run, str(a, 'bundle') ? dirname(str(a, 'bundle')) : dirname(str(a, 'previous')), bundle, str(a, 'previous') ? new Run(str(a, 'previous')) : null);
        // Which object of the sandbox is which one there, from earlier deployments: the app knows, or a file the repository keeps.
        let noPairs = false;
        if (policy.extras.features.object_names) {
          const kept = process.env.ISCDM_NAME_PAIRS || 'name-pairs.json', had = pairsFor(dataDirOfRun(run), target.tenantName), known = await pairsFromApp(target.tenantName) ?? (existsSync(kept) ? (readJson(kept) as Record<string, NamePair[]>)[target.tenantName] ?? [] : null);
          if (known) rememberPairs(dataDirOfRun(run), target.tenantName, known.filter((k) => !had.some((h) => h.toId === k.toId && h.at >= k.at)));
          else noPairs = !had.length;
        }
        const p = await planRun(run, bundle, target, {
          noPairs, owners, ...(process.env.ISC_SRC_TENANT || process.env.ISC_SRC_BASE_URL ? { sandbox: tenantOnly('ISC_SRC') } : {}),
          ticket: str(a, 'ticket'), title: str(a, 'title'), author: actor(a, 'author'),
          canaryIds: lines(str(a, 'canaries')), analyze: !a['skip-analysis'], deployVia: policy.deploy_via,
          checks: chosen.checks, checksChosen: chosen.chosen, checksRefused: chosen.refused,
          exception: str(a, 'exception'), ...(a.notes !== undefined ? { notes: str(a, 'notes') && existsSync(str(a, 'notes')) ? readText(str(a, 'notes')) : '', needNotes } : {}), replaceOwn: !!a['replace-own'], otherTenants: [String(process.env.ISC_SRC_TENANT ?? '')].filter(Boolean), valuesInFiles: !!originOf(bundle), policy, stage: stageName, substitutions: subs, previous, source: originOf(bundle) ? null : optionalClient('ISC_SRC'),
        }, policy);
        log(readText(`${run.dir}/plan.md`));
        const problems = checkPlan(policy, p);
        problems.forEach((x) => log(`BLOCKER: ${x}`));
        return problems.length ? 1 : 0;
      }
      case 'approve': {
        if (a['pull-request']) {
          // Who approved the pull request did the first of several levels. Where there is one level only, the tool asks for it.
          const r = new Run(need(a, 'run')), p = r.load<Plan>('plan.json'), who = actor(a, 'approver'), all = r.load<Approval[]>('approvals.json', []), first = requirementsNow(policy, p).find((x) => x.level === 1);
          if (!first || requirementsNow(policy, p).length < 2 || writersOf(p).has(who.toLowerCase()) || all.some((x) => x.approver.toLowerCase() === who.toLowerCase())) return 0;
          r.save('approvals.json', [...all, { approver: who, decision: 'approve', level: 1, levelName: first.name, pullRequest: true, at: new Date().toISOString(), bundleHash: p.bundleHash, comment: `Pull request approved by ${who}.` }]);
          r.audit('approve', who, { comment: 'Pull request' });
          log(`${first.name}: the pull request was approved by ${who}`);
          return 0;
        }
        const rec = await recordDecision(new Run(need(a, 'run')), policy, null, actor(a, 'approver'), a.reject ? 'reject' : 'approve', str(a, 'comment'));
        log(`${rec.decision}d by ${rec.approver} for bundle ${rec.bundleHash.slice(0, 12)}`);
        const left = (() => { const r = new Run(need(a, 'run')); const p = r.load<Plan>('plan.json'); return openApprovals(policy, p, r.load<Approval[]>('approvals.json', []), p.bundleHash); })();
        left.forEach((x) => log(`Still needed: ${x.text}`));
        // For a pipeline that asks again until there are enough.
        if (str(a, 'left')) writeFileSync(str(a, 'left'), String(Math.max(0, ...left.filter((x) => !x.groupsOnly).map((x) => x.count))));
        return 0;
      }
      case 'apply': {
        const run = new Run(need(a, 'run'));
        const target = targetOf(a, policy, run);
        await pipelineMayDeploy(target);
        const { deploy: rec } = await deployRun(run, target, policy, actor(a, 'actor'),
          { draftId: str(a, 'draft-id') || undefined, verify: false, source: run.load<Plan>('plan.json').git ? null : optionalClient('ISC_SRC') });
        if (rec.method === 'auto') {
          log(`Deployed: ${rec.imported?.length ?? 0} imported${rec.deploy.jobId ? ` (SP-Config job ${rec.deploy.jobId})` : ''}, ${(rec.objects ?? []).filter((c) => c.action !== 'unchanged').length} written through SailPoint's APIs`);
          for (const c of rec.objects ?? []) log(`  ${c.action} ${c.key}${c.fields?.length ? ` (${c.fields.join(', ')})` : ''}`);
        } else log(rec.method === 'spconfig' ? `Imported (SP-Config job ${rec.deploy.jobId}): ${rec.deploy.status}` : `Deployed draft ${rec.draftId}: ${rec.deploy.status}`);
        for (const w of rec.warnings ?? []) log(`  warning: ${w}`);
        return 0;
      }
      case 'send': {
        // Pipelines: this run's records to the app, where ISCDM_APP_URL names one.
        const sent = await sendRecords(new Run(need(a, 'run')), policy, { people: str(a, 'people'), reviewers: str(a, 'reviewers'), repository: str(a, 'repository'), approveIn: str(a, 'approve-in'), doing: str(a, 'doing'), pairs: pairsFor(dataDirOfRun(new Run(need(a, 'run'))), new Run(need(a, 'run')).load<Plan>('plan.json').target) });
        if (sent) log(`In the app: ${sent.url || sent.id}${sent.approveIn === 'app' && !['deploy.json', 'deploy-journal.json', 'approvals.json'].some((f) => new Run(need(a, 'run')).has(f)) ? '\nIt has to be approved there.' : ''}`);
        if (sent?.note) log(`NOTE from the app: ${sent.note}`);
        return 0;
      }
      case 'app-approvals': {
        const run = new Run(need(a, 'run'));
        const list = await approvalsFromApp(run, need(a, 'deployer'), Number(str(a, 'wait', '0')) || 0, log);
        run.save('approvals.json', asLevels(policy, run.load<Plan>('plan.json'), list));
        run.audit('approved-in-app', str(a, 'deployer'), { approvers: list.map((x) => x.approver) });
        log(list.length ? `Approved in the app by ${list.map((x) => x.approver).join(', ')}.` : 'No approval is needed.');
        return 0;
      }
      case 'verify': {
        const run = new Run(need(a, 'run'));
        const v = await verifyRun(run, targetOf(a, policy, run), policy, actor(a, 'actor'), str(a, 'wait') ? Number(str(a, 'wait')) : undefined);
        log(`Verification ${v.passed ? 'PASSED' : 'FAILED'}: ${Object.keys(v.unexpectedChanges).length} identities with unexpected changes, ${v.newlyFailingSources.length} newly failing sources`);
        for (const r of rulesNotLive(run)) log(`Not live yet: ${ruleStateText(r, targetOf(a, policy, run).tenantName)}`);
        if (v.configCheck) log(`Config check: ${Object.keys(v.configCheck.mismatched).length} deployed objects differ from the plan, ${v.configCheck.missing.length} missing, ${v.configCheck.otherChanges.length} other objects changed since planning.`);
        for (const [k, f] of Object.entries(v.configCheck?.mismatched ?? {})) log(`  differs: ${k} (${f.join(', ')})`);
        for (const k of v.configCheck?.missing ?? []) log(`  missing: ${k}`);
        for (const k of v.configCheck?.otherChanges ?? []) log(`  also changed since planning: ${k}`);
        for (const s of v.newlyFailingSources) log(`  source failing: ${s.name}: ${s.detail}`);
        for (const k of Object.keys(v.unexpectedChanges)) log(`  unexpected changes: ${k}`);
        if (v.watch) log(`Re-check scheduled for ${v.watch.dueAt} (run "iscdm watch" then, or keep the app running).`);
        if (v.rollback) log(`Rolled back automatically (${v.rollback.restored.length} objects restored).`);
        return v.passed ? 0 : 3;
      }
      case 'rollback': {
        const rbRun = new Run(need(a, 'run'));
        const del = a['delete-added'] === true || a['delete-added'] === 'true';
        // One name on each line, or commas between them; a name with a comma in it is one of the deployment's and is found whole.
        // Rolled back before, and some deletes had to wait for SailPoint's allowance: only those are left to do.
        const waited = del && !!rbRun.load<{ deleteWaitsUntil?: string } | null>('rollback.json', null)?.deleteWaitsUntil;
        // As in the app: somebody's newer change of the same object is not undone without a word.
        const seen = waited || rbRun.has('rollback.json') ? [] : await changedSinceDeploy(rbRun, targetOf(a, policy, rbRun)).catch((e) => { if (a['undo-later']) return []; throw e; });
        const back = new Set(foundBack(rbRun, actor(a, 'actor'), seen));
        if (back.size) log(`Rolled back already, by an earlier run: ${[...back].join(', ')}`);
        const only = str(a, 'only') ? namesGiven(str(a, 'only'), keysOf(planLeft(rbRun))) : undefined;
        const chosen = only && new Set(withParts(planLeft(rbRun), only));
        const later = a['undo-later'] ? [] : seen.filter((x) => !back.has(x.key) && (!chosen || chosen.has(x.key)));
        if (later.length) {
          rbRun.audit('rollback-asked', actor(a, 'actor'), { changedSince: later.map((x) => x.key) });
          err(`ERROR: The rollback has not started. ${later.length === 1 ? 'An object' : `${later.length} objects`} of this deployment ${later.length === 1 ? 'was' : 'were'} changed after it, and a rollback would undo that too:`);
          for (const x of later.slice(0, 50)) err(`  ${x.key}${x.gone ? ' (deleted or renamed)' : x.fields.length ? ` (${fieldList(x.fields)})` : ''}`);
          err('To roll back anyway: --undo-later, or UNDO_LATER=true in a pipeline.');
          return 1;
        }
        const r = waited ? await retryCleanup(rbRun, targetOf(a, policy, rbRun), actor(a, 'actor'), log)
          : await rollbackRun(rbRun, targetOf(a, policy, rbRun), policy, actor(a, 'actor'), str(a, 'reason', 'manual'), str(a, 'draft-id') || undefined, del, undefined, only);
        log(`Restored ${r.restored.length} objects.`);
        r.restored.forEach((k) => log(`  ${k}`));
        const some = partsInWords(rbRun);
        if (only && some?.stays.length) { log(`Still deployed: ${some.stays.length} object${some.stays.length === 1 ? '' : 's'}.`); some.stays.slice(0, 200).forEach((k) => log(`  ${k}`)); }
        if (r.deleted.length) log(`No longer in the target, of what this deployment added: ${r.deleted.join(', ')}`);
        for (const f of r.notPutBack ?? []) log(`Not put back: ${f.key}: ${f.reason}`);
        for (const f of r.deleteFailed) log(`Couldn't delete ${f.key}: ${f.reason}`);
        if (r.manualCleanup.length) {
          log(`Added by this deployment and still in the target${a['delete-added'] ? '' : ' (delete them by hand, or use --delete-added when rolling back)'}:`);
          r.manualCleanup.forEach((k) => log(`  ${k}`));
        }
        // A pipeline must not show a rollback as done while something it was asked to delete is still there.
        if (r.requestsWaiting?.length) {
          log('Never live, but SailPoint still holds the requests. Reject them there (Approvals, Connector Rules), or they go live once approved:');
          r.requestsWaiting.forEach((k) => log(`  ${k}`));
        }
        if (r.restoreWaiting?.length) log(`The earlier version of these connector rules waits for approval in SailPoint (Approvals, Connector Rules). Until then the deployed one stays live: ${r.restoreWaiting.join(', ')}`);
        if (r.deleteFailed.length && r.deleteFailed.every((f) => f.reason.startsWith('Not deleted yet')) && !r.restoreWaiting?.length && !r.notPutBack?.length && !r.requestsWaiting?.length) {
          log('The rest can be deleted later: run the same command again (exit code 75).');
          return 75;
        }
        return r.deleteFailed.length || r.restoreWaiting?.length || r.notPutBack?.length || r.requestsWaiting?.length ? 1 : 0;
      }
      case 'report': {
        const run = new Run(need(a, 'run'));
        const out = str(a, 'out', `${run.dir}/report.html`);
        write(out, render(run));
        log(`Report -> ${out}`);
        return 0;
      }
      case 'watch': {
        const run = new Run(need(a, 'run'));
        if (!run.has('watch.json')) run.save('watch.json', { dueAt: new Date().toISOString(), status: 'scheduled' });
        const st = await watchRun(run, targetOf(a, policy, run), policy, str(a, 'actor') || 'watch');
        log(`Re-check ${st.status.toUpperCase()}${st.error ? `: ${st.error}` : ''}: ${st.newlyFailingSources?.length ?? 0} sources newly failing, ${Object.keys(st.driftedIdentities ?? {}).length} test identities changed.`);
        return st.status === 'passed' ? 0 : 3;
      }
      case 'evidence': {
        const run = new Run(need(a, 'run'));
        write(`${run.dir}/report.html`, render(run));
        const rec = await exportEvidence(run, policy, str(a, 'actor') || 'cli', 'exported from the command line');
        if (!rec) throw new IscError('Evidence storage isn\'t set up. An admin can set it up under Settings › Evidence, or in policy.json ("evidence").');
        log(`Evidence manifest ${rec.manifestHash.slice(0, 16)} (${rec.files} files)`);
        for (const r of rec.results) log(`  ${r.destination}: ${r.ok ? `ok -> ${r.location}` : `FAILED ${r.error}`}`);
        return rec.results.every((r) => r.ok) ? 0 : 1;
      }
      case 'drift': {
        const [left, right] = rest;
        if (!left || !right) throw new IscError('drift needs LEFT.json RIGHT.json');
        const res = compare(readJson(left), readJson(right));
        const l = str(a, 'left-name', 'sandbox');
        const r = str(a, 'right-name', 'production');
        const out = str(a, 'report', 'drift.md');
        write(out, toMarkdown(res, l, r));
        log(`only-${l}=${res.onlyLeft.length} only-${r}=${res.onlyRight.length} changed=${Object.keys(res.changed).length} -> ${out}`);
        return hasDrift(res) ? 2 : 0;
      }
      case 'sources': {
        const rows = await checkSources(IscClient.fromEnv(str(a, 'prefix', 'ISC_DST')));
        rows.forEach((r) => log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  ${r.detail}`));
        if (str(a, 'out')) write(str(a, 'out'), rows);
        return rows.every((r) => r.ok) ? 0 : 1;
      }
      case 'notify-test': {
        const channels = configuredChannels();
        if (!channels.length) {
          log('No notification channels are configured (SMTP_HOST, SLACK_WEBHOOK_URL, TEAMS_WEBHOOK_URL, WEBHOOK_URL).');
          return 1;
        }
        const results = await notify({ ...policy, notifications: { ...policy.notifications, events: ['planned'] } }, {
          event: 'planned', runId: 'TEST', ticket: 'TEST', title: 'Test message from ISC Deployment Manager', target: 'test',
          actor: process.env.ISCDM_ACTOR || 'iscdm', summary: 'If you can read this, notifications work.',
          heading: 'Test message', tone: 'plain', lead: 'If you can read this, notifications work.', todo: 'Nothing. This is only a test.',
        }, null);
        results.forEach((r) => log(`${r.ok ? 'SENT' : 'FAIL'}  ${r.channel}${r.error ? `  ${r.error}` : ''}`));
        return results.every((r) => r.ok) ? 0 : 1;
      }
      case 'ticket-check': {
        const st = await ticketStatus(policy, need(a, 'ticket'));
        if (!st) {
          log('No ticket system is set in the policy (ticket.system).');
          return 1;
        }
        log(`${st.system} ${need(a, 'ticket')}: ${st.found ? st.status : 'not found'}${st.approved ? ' (approved)' : ''}${st.url ? `  ${st.url}` : ''}`);
        return st.found && st.approved ? 0 : 1;
      }
      default:
        err(`Unknown command: ${cmd}. Run iscdm --help.`);
        return 1;
    }
  } catch (e) {
    if (isRateLimitWait(e)) {
      // Exit code 75 ("try again later"), so pipelines can tell a wait from a failure.
      err(`WAITING: ${e.message}`);
      return 75;
    }
    if (e instanceof NotApprovedYet) {
      // Exit code 76 ("not approved yet"): the same files can go on after the approval.
      err(`NOT APPROVED YET: ${e.message}`);
      return 76;
    }
    if ((e as Error).name === 'StillRunning') {
      err(`STILL RUNNING: ${(e as Error).message}`);
      return 75;
    }
    if ((e as Error).name === 'DeployPaused') {
      // Part of the deploy is written; running apply again resumes it (or roll back).
      err(`PAUSED: ${(e as Error).message}`);
      return 75;
    }
    if (e instanceof IscError || (e as Error).message?.includes('not found - run the earlier step')) {
      // The pull request shows plan.md, so the reason is there as well and not only in the log.
      const dir = cmd === 'plan' ? str(a, 'run') : '';
      if (dir && existsSync(dir) && !existsSync(join(dir, 'plan.json'))) writeFileSync(join(dir, 'plan.md'), `# No plan\n\nNothing was planned, so there is nothing to approve: ${(e as Error).message}\n`);
      err(`ERROR: ${(e as Error).message}`);
      return 1;
    }
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      err(`ERROR: ${(e as Error).message}`);
      return 1;
    }
    throw e;
  }
}

if (require.main === module) {
  try { loadSecretBundles(); } catch (e) { console.error(`ERROR: ${(e as Error).message}`); process.exit(1); }
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    // What is said for people comes alone; only what nobody foresaw comes with the place in the code.
    console.error(Number((e as { status?: number })?.status) ? `ERROR: ${(e as Error).message}` : e);
    process.exit(1);
  });
}

