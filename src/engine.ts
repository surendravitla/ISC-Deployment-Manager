/**
 * What the app needs, as functions over the data folder. The web server calls these in-process for
 * signed-in users and passes who they are from its own session (never from the browser).
 *
 * Data folder (default: the parent of runsDir):
 *   runs/<id>/        one deployment each (see run.ts)
 *   scan/             latest sandbox-vs-target comparison used by "New deployment"
 *   jobs/             background job records
 */
import { PEOPLE_FILE, PeopleGroup } from './named';
import { applyRetention, bytesIn, copiesRemoved, leftovers, retentionDue } from './retention';
import { checkRunRules, ruleStateText, rulesNotLive } from './ruleapproval';
import { web } from './web';
import axios from 'axios';
import { GitOrigin, fillPlaceholders, originOf } from './gitfiles';
import { markAppOnly } from './oneway';
import { branchCommit, checkFolder, checkRef, checkUrl, readRepository, repoAccess } from './gitsource';
import { EXTRA_TYPES, asWritten } from './extratypes';
import { type NotMoved, notMoved } from './notmoved';
import { secretNames, uploadedFiles, withClusters } from './sourceroute';
import { randomUUID } from 'node:crypto';
import { readText } from './text';
import { packExisting, readSealed, sealExisting, writeSealed } from './sealed';
import { appendFileSync, renameSync, statfsSync, rmSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, copyFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Attachment, DeployInputs, configureExtras, deployChecks, keepAttachmentsWithRun, saveAttachment, secretsNotSet, setDeployInputs, withFilesOf, withPseudoItems, withRepoFiles } from './coverage';
import { type DeployFrom, type SecretEnv, type TenantValue, validateExtras, featureList, featureOffText, featureOn } from './extras';
import { deleteFeature, notDeletedReason } from './deletes';
import { readSafety, runSafetyCheck } from './sourceroute';
import { importConfig } from './spimport';
import { ExportPreview, PushResult, branchName, repoInfo, saveExport, zipExport, stageExport, keepCopy, exportExtras, exportable } from './gitexport';
import { SourcesApi } from 'sailpoint-api-client';
import { IscClient, IscError } from './client';
import { shownValue } from './secrets';
import { fromDifference, TextDiff, textDiff } from './textdiff';
import { compare, compareForDeploy } from './drift';
import { configuredChannels, ticketStatus, ticketSystemReady, TicketStatus } from './integrations';
import { readLock, removeLock, writeLock } from './settingslock';
import { RECHECK_FILE, Recheck, recheckLine } from './recheck';
import { levelProblems } from './levelcheck';
import { PendingRules, Rules, dropPending, isStrict, keepPending, noteRules, pendingRules, rulesChangedSince, rulesDiff, rulesHash } from './ruleschange';
import { JobRecord, getJob, isBusy, startJob, stepsRunningHere } from './jobs';
import { deleteWarning } from './cleanup';
import { AfterStep, InBrief, inBrief, offPlan, reviewed } from './approver';
import { AFTER_FILE, announce, askForApproval, namesInRun, stepsAfter, finishTicket, remindStep, askedOf, asksFor, nextLevel, deployRun, planRun, decisionOn, remindPaused, rollbackRun, verifyAfterDeploy, verifyRun, watchRun, whatChanges } from './lifecycle';
import { plainError, plainKeys, rollbackLines, verifyFailure } from './words';
import { applyTenantValues, valueFor } from './tenantvalues';
import { PIPELINE_AUDIT, PIPELINE_FILE, PipelineKey, PipelineMeta, RECORD_JSON, RECORD_TEXT, keyFor, makeKey, namesOf, personFinder, pipelineOf, readKeys, recordId, saveKeys, wroteIt } from './pipelinerecords';
import { Credential, day, dueWarning, ended, knownFor, lookAgain, warningOf } from './expiry';
import { ApiView, apiView, checkApis } from './apis';
import { SIEM_NAMES, SiemKind, forwardAudit, sendTo, siemState, siemsSet, testRecord } from './siem';
import { SOURCE_PARTS } from './sourcekeeps';
import { Point, Weight, notesOf, points, riskNow, said } from './priority';
import { called, fullNames, namesKnown, nobodyHas } from './fullnames';
import { companyZone } from './zone';
import { NOT_RESTORED, ObjectVersion, objectOf, versionsOf } from './versions';
import { changeRequestPdf } from './cab';
import { PRACTICES } from './practices';
import { DeployJournal, Plan, VerifyResult, WatchState, deployHeldBack as deployHeldBackRun, estimateDeploySeconds, estimateSeconds, pausedJournal, writtenBefore, resumeByOf, resumeLimitHours, retryCleanup as retryCleanupRun, changedSinceDeploy, freePriorities, stillHeld, connectorFilesSent, rollbackOf, rollbackCutOff, checkPart, checkRequestsWaiting, addedKeys, deletedKeys, secretsNeeded } from './pipeline';
import {
  Approval, PlanLike, CHECK_KEYS, Checks, Policy, Stage, checkApply, checkPlan, loadPolicy, policyChecks, resolveChecks, stagesOf, validApprovers, requirementsNow, stillToCheck, writersOf, worksAlone, approvalEnded, isProduction, levelsOf, allApprovers, validDays, validUntil } from './policy';
import { type ApprovalRequirement, RequirementState, partsIn, requirementGroups, requirementStates, substitute, windowProblem } from './governance';
import { DriftReport, acceptDrift, baselineObjects, checkDrift, driftCount, driftDue, latestDrift, markDeployed, outsideChanges, shownDrift, OutsideChange } from './tenantdrift';
import { notify } from './integrations';
import { BlockerSummary, blockerSummary } from './waves';
import { sameTenant, tenantWord } from './tenantname';
import { Rename, notRenamed, usesOf } from './rename';
import { ownAddress } from './tenantaddress';
import { asThere } from './technames';
import { answeredThere, NAMEABLE, NameAnswer, NamePair, rememberPairs, Names, applyNames, backNames, byRule, forgetPairs, pairsFor, readPairs, thereOf } from './names';
import { ownValues } from './ownvalues';
import { OpenPlan, Overlap, heldReason as overlapHold, overlapsOf, rollbackHeldReason, sharedKeys, sharedWith } from './overlaps';
import { EvidenceRecord, checkManifest, evidenceConfigured, evidenceOfMany, evidenceZip, exportEvidence } from './evidence';
import { zip } from './zip';
import { builtConnector, connectorInZip, nameInside, problemsInside } from './connectorbuild';
import { Dependency, DependencyResult, findDependencies, withDependencies } from './dependencies';
import { render, status, Tone } from './report';
import { Member, Viewer, checkRole, clearGroupCache, typeRightProblem, groupMembers, peopleIn, tenantAdminStatus, viewerGroups } from './roles';
import { HOST, holdLease, withLock, writeAtomic, makeDir, mustBeThere } from './shared';
import { applyConnections, connectionGroups, connectionStates, saveConnections } from './connections';
import { listNamed } from './endpoints';
import { ValueRow, automaticName, columnFor, findRows, fromCsv, fromProperties, fromXlsx, placeholderName, rowsOf, templates, toCsv, toXlsx, toProperties, withProperties, withRows, wordOf } from './valuetable';
import { OwnerChoice, Person, applyOwners, cleanOwnerChoices, forget, mergeChoices, readRemembered, remember, searchPeople, mailsThere, signedInPerson } from './owners';
import { PSEUDO_TYPES } from './coverage';
import { Found, Place, PlaceResult, ReplaceState, checkByHand, findPlaces, replaceIn, undoMoves } from './credentials';
import { FILE_ONLY, SettingsView, lastSettingsChange, readSettings, validateSettings, versionOf, writeSettings, acceptOutsideChange, confirmSettings, settingsChangedOutside, noteSettings } from './settings';
import { AuditEvent, Run, canonicalHash, now } from './run';
import { allowanceOf, applyNetwork, changeObservations, configureGate, observationsOf, publishedUse, restoreAllowance } from './gate';
import { isReserve, loadRules, markFeatureFixed, useRulesFrom } from './platform';
import { countByType, namesByType } from './visibility';
import { configureRateLimits, moment } from './ratelimit';
import { refsTo } from './objectapi';
import { keysOf, partOf, partsInWords, planLeft, rollbackParts } from './rollbackpart';
import { DEFAULT_TYPES, ExportDoc, SpItem, exportConfig, keyOf, normalize, select } from './spconfig';

export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export class EngineError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface EngineOptions {
  runsDir: string;
  policyPath?: string | null;
  dataDir?: string;
  sourcePrefix?: string;
  targetPrefix?: string;
}

const dataDirOf = (o: EngineOptions) => o.dataDir ?? dirname(o.runsDir);

/**
 * The app is closing while steps are running: each deployment's activity records who closed it and what was
 * running, so the stop is not a mystery to the next person who opens the deployment.
 */
export function noteClosedWhileRunning(o: EngineOptions, closedBy: string | null): string[] {
  const noted: string[] = [];
  for (const j of stepsRunningHere()) {
    if (!j.runId || !/^[A-Za-z0-9._-]+$/.test(j.runId)) continue;
    const dir = join(o.runsDir, j.runId);
    if (!existsSync(dir)) continue;
    try {
      new Run(dir).audit('app-closed-while-running', closedBy ?? 'unknown', { step: j.kind, doing: j.step, startedBy: j.actor });
      noted.push(j.runId);
    } catch { /* closing is never held up by a note that can't be written */ }
  }
  return noted;
}

/** Raw exports an older version left in plain text are sealed once per data folder and run of the app. */
const sealedDirs = new Set<string>();
function sealOnce(dataDir: string): void {
  if (sealedDirs.has(dataDir)) return;
  sealedDirs.add(dataDir);
  try { sealExisting(dataDir); } catch { /* tried again at the next start */ }
  void packExisting(dataDir).catch(() => undefined);
}
const policyOf = (o: EngineOptions): Policy => {
  applyConnections(dataDirOf(o));
  const p = loadPolicy(o.policyPath);
  // The per-tenant rate-limit record lives in the data folder, so everyone sharing it counts together.
  configureRateLimits({ dir: dataDirOf(o), limits: p.rate_limits });
  useRulesFrom(dataDirOf(o));
  sealOnce(dataDirOf(o));
  configureGate();
  configureExtras(p);
  try { applyNetwork(p.network); } catch { /* a missing certificate file is reported by Settings */ }
  return p;
};

function client(o: EngineOptions, which: 'source' | 'target'): IscClient | null {
  applyConnections(dataDirOf(o));
  try {
    return IscClient.fromEnv(which === 'source' ? o.sourcePrefix ?? 'ISC_SRC' : o.targetPrefix ?? 'ISC_DST');
  } catch {
    return null;
  }
}

function needClient(o: EngineOptions, which: 'source' | 'target'): IscClient {
  const c = client(o, which);
  if (!c) throw new EngineError(`The ${which === 'source' ? 'sandbox' : 'target'} connection isn't set up yet. An admin can add it under Deployments › Settings › Connections.`, 503);
  return c;
}

// ----------------------------------------------------------------------------------- stages

/** The deployment path. Without stages in the policy, one stage: the target tenant. */
export function stages(o: EngineOptions): Stage[] {
  const list = stagesOf(policyOf(o));
  return list.length === 1 && !policyOf(o).stages.length ? [{ name: 'target', target_prefix: o.targetPrefix ?? 'ISC_DST' }] : list;
}

function stageNamed(o: EngineOptions, name?: string | null): Stage {
  const list = stages(o);
  if (!name) return list[0];
  const st = list.find((x) => x.name === name);
  if (!st) throw new EngineError(`Unknown stage "${name}". Stages: ${list.map((x) => x.name).join(', ')}.`, 400);
  return st;
}

/**
 * Where a new deployment starts. The sandbox can be a tenant of the path as well, when files of Git go there first: nothing is moved from a
 * tenant to itself, so the next stage a deployment may start at is meant.
 */
function firstStage(o: EngineOptions, git = false): Stage {
  const list = stages(o), from = git ? undefined : client(o, 'source')?.tenantName;
  return (from && list.find((st, i) => { const to = i === 0 || st.requires_previous === false ? stageClient(st)?.tenantName : undefined; return !!to && !sameTenant(to, from); })) || list[0];
}

function stageClient(st: Stage): IscClient | null {
  try {
    return IscClient.fromEnv(st.target_prefix);
  } catch {
    return null;
  }
}

function needStageClient(st: Stage): IscClient {
  const c = stageClient(st);
  if (!c) throw new EngineError(`The connection for stage "${st.name}" isn't set up yet. An admin can add it under Deployments › Settings › Connections.`, 503);
  return c;
}

/** The tenant a deployment goes to. */
function runTarget(o: EngineOptions, p: Plan): IscClient {
  const list = stages(o);
  const st = list.find((x) => x.name === (p.stage ?? 'target')) ?? list[0];
  return needStageClient(st);
}

/** Whether a deployment may be continued in the next stage, and the bundle hash it was verified with. */
function previousState(o: EngineOptions, prevId: string): { runId: string; sourceBundleHash: string; problem: string | null; stage: string } {
  const prev = openRun(o, prevId);
  if (!prev) return { runId: prevId, sourceBundleHash: '', problem: `deployment ${prevId} was not found.`, stage: '' };
  const pp = prev.load<Plan>('plan.json');
  const hash = pp.sourceBundleHash ?? bundleHashOf(prev);
  const v = prev.load<VerifyResult | null>('verify.json', null);
  const w = prev.load<WatchState | null>('watch.json', null);
  let problem: string | null = null;
  if (!prev.has('deploy.json')) problem = `${prevId} hasn't been deployed to ${pp.stage ?? pp.target} yet.`;
  else if (!v) problem = `${prevId} hasn't been verified yet.`;
  else if (!v.passed) problem = `${prevId} failed verification in ${pp.stage ?? pp.target}.`;
  else if (stepsAfter(prev).some((x) => !x.done)) problem = `A step of ${prevId} in ${pp.stage ?? pp.target} is still to do: ${stepsAfter(prev).find((x) => !x.done)!.text}`;
  else if (prev.has('rollback.json')) problem = `${prevId} was rolled back in ${pp.stage ?? pp.target}.`;
  else if (rollbackParts(prev).length) problem = `Some objects of ${prevId} were rolled back in ${pp.stage ?? pp.target}. Deploy what is correct, and the corrected objects, as a new deployment.`;
  else if (w && (w.status === 'failed' || w.status === 'error')) problem = `${prevId}'s re-check after deploy ${w.status === 'failed' ? 'found problems' : 'could not run'}.`;
  else if (rulesNotLive(prev).length) problem = `${prevId} has a connector rule that isn't live in ${pp.target} yet: SailPoint holds it for an approval there.`;
  return { runId: prevId, sourceBundleHash: hash, problem, stage: pp.stage ?? 'target' };
}

function openRun(o: EngineOptions, id: string): Run | null {
  if (!RUN_ID.test(id || '')) return null;
  const dir = join(o.runsDir, id);
  return existsSync(join(dir, 'plan.json')) ? new Run(dir) : null;
}

function mustRun(o: EngineOptions, id: string): Run {
  const r = openRun(o, id);
  if (!r) mustBeThere(dataDirOf(o));
  if (!r) throw new EngineError('This deployment is not in this app\'s list. It may have been made on another computer or on the team server: open it there, or use the link from that app.', 404);
  return r;
}

/** What was planned, as a hash. A pipeline keeps the bundle itself: here it is a copy without credentials. */
const bundleHashOf = (run: Run): string => (run.has(PIPELINE_FILE) ? run.load<Plan>('plan.json').bundleHash : canonicalHash(run.load('bundle.json')));

/** What stops a plan: the rules here, or for a plan of a pipeline the ones it was made with. */
const planProblems = (policy: Policy, run: Run, p: Plan): string[] => pipelineOf(run)?.problems ?? checkPlan(policy, p);

/** Deploying, rolling back and planning again are the pipeline's own: the app has no access to it. */
function mustBeOurs(run: Run): void {
  const l = pipelineOf(run);
  if (l) throw new EngineError(pipelineRuns(l), 409);
}
const pipelineRuns = (l: PipelineMeta): string => `${l.tool} runs this deployment. Deploy it or roll it back there.`;

/** Everything a deployment writes or deletes. */
const keysOfPlan = (run: Run): string[] => { const p = run.load<Plan>('plan.json'); return [...p.adds, ...Object.keys(p.modifies)]; };

async function mustHaveRole(o: EngineOptions, role: 'authors' | 'approvers' | 'deployers' | 'admins', viewer: Viewer | null): Promise<Viewer> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const r = await checkRole(policyOf(o), role, viewer, client(o, 'target'));
  if (!r.allowed) throw new EngineError(r.reason ?? 'Not allowed.', 403);
  return viewer;
}

const openChecks = new Map<string, { until: number; allowed: boolean }>();
const NO_ACCESS = "You don't have access to Deployments. An admin of the app can add you under Settings, People and approvals.";

/**
 * Whether the person may open Deployments under these settings. With nobody listed, anyone signed in may.
 * Otherwise: the people listed, anyone named in another role, and admins. A SailPoint tenant admin counts as an
 * admin unless the settings say tenant admins need to be listed too.
 */
async function canOpen(p: Policy, viewer: Viewer, target: IscClient | null): Promise<boolean> {
  const rule = p.roles.viewers ?? { groups: [], users: [] };
  if (!rule.groups.length && !rule.users.length) return true;
  // Without the person's tenant rights, only the lists decide.
  const who: Viewer = p.open_listed_only ? { ...viewer, authorities: [] } : viewer;
  for (const r of ['viewers', 'admins', 'authors', 'approvers', 'deployers'] as const) {
    const c = await checkRole(p, r, who, target);
    if (c.allowed && !c.open) return true;
  }
  return false;
}

// ----------------------------------------------------------------------------------- settings lock

export interface LockState {
  /** A lock is kept in the target tenant. */
  on: boolean;
  /** The settings file here is the one that was locked. */
  matches: boolean;
  by: string;
  at: string;
  tenant: string | null;
  /** Every tenant it is, or would be, kept in. */
  tenants?: string[];
  /** Set by another copy of the app: its address, or empty when it didn't say. */
  elsewhere?: string;
  /** Set with strict rules: changing them takes a second admin. */
  strict?: boolean;
}

const lockSeen = new Map<string, { until: number; state: LockState }>();

/** The tenants a lock is kept in: every one of the deployment path, and the one people sign in with. */
function lockTenants(o: EngineOptions): IscClient[] {
  const out: IscClient[] = [];
  for (const c of [...stages(o).map(stageClient), client(o, 'target')]) if (c && !out.some((x) => sameTenant(x.tenantName, c.tenantName))) out.push(c);
  return out;
}

/** This copy of the app: the same for everybody who shares its data folder. Made when a lock is set; before that, any lock is another copy's. */
function homeOf(o: EngineOptions, make = false): string {
  const p = join(dataDirOf(o), 'home-id');
  if (!existsSync(p)) {
    if (!make) return '';
    writeAtomic(p, randomUUID());
  }
  return readText(p).trim();
}

/** The settings lock as the target tenants have it, compared with the settings file here (read again every 30 seconds). */
export async function lockState(o: EngineOptions, fresh = false): Promise<LockState> {
  const all = o.policyPath ? lockTenants(o) : [];
  const none: LockState = { on: false, matches: true, by: '', at: '', tenant: all[0]?.tenantName ?? null, tenants: all.map((c) => c.tenantName) };
  if (!all.length) return none;
  const hash = versionOf(o.policyPath!), home = homeOf(o);
  const states = await Promise.all(all.map(async (c): Promise<LockState> => {
    const key = `${c.tenantName}|${hash}|${home}`;
    const known = lockSeen.get(key);
    if (!fresh && known && known.until > Date.now()) return known.state;
    let state = none;
    try {
      const rec = await readLock(c);
      if (rec) {
        const other = !!rec.home && rec.home !== home;
        state = { ...none, on: true, matches: !other && rec.hash === hash, by: rec.by, at: rec.at, tenant: c.tenantName, ...(rec.strict && !other ? { strict: true } : {}), ...(other ? { elsewhere: rec.address ?? '' } : {}) };
      }
    } catch {
      // The tenant can't be asked (no connection, or this sign-in may not read transforms): nothing to compare with.
      state = none;
    }
    lockSeen.set(key, { until: Date.now() + 30_000, state });
    return state;
  }));
  return states.find((x) => x.elsewhere !== undefined) ?? states.find((x) => x.on && !x.matches) ?? states.find((x) => x.on) ?? none;
}

/** What somebody reads whose copy of the app may not deploy to a tenant. */
const notFromHere = (l: LockState): string => `${l.tenant} accepts deployments only from ${l.elsewhere ? `your company's app at ${l.elsewhere}` : "another copy of this app, your company's"}${l.by ? `. ${l.by} set this` : ''}. Plan your change there, so that it is approved. Nothing can be planned or deployed from this copy.`;

/** Refuses to plan, approve or deploy with settings that aren't the ones locked in the target tenant. */
export async function mustMatchLock(o: EngineOptions): Promise<void> {
  const l = await lockState(o);
  if (!l.on || l.matches) return;
  if (l.elsewhere !== undefined) throw new EngineError(notFromHere(l), 409);
  throw new EngineError(`The settings on this computer are not the ones locked in ${l.tenant}${l.by ? ` by ${l.by}` : ''}: the settings file was changed outside the app. Nothing can be planned, approved or deployed from here until the file is put back, or a SailPoint tenant admin checks Settings and saves, which locks them as they are.`, 409);
}

/** Stops a request from someone who may not open Deployments (Settings, People and approvals). */
export async function mustOpen(o: EngineOptions, viewer: Viewer | null): Promise<void> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const p = policyOf(o);
  const key = `${viewer.identityId ?? ''}|${viewer.name}|${(viewer.authorities ?? []).join(',')}|${p.open_listed_only}|${JSON.stringify(p.roles)}`;
  let known = openChecks.get(key);
  if (!known || known.until <= Date.now()) {
    known = { until: Date.now() + 60_000, allowed: await canOpen(p, viewer, client(o, 'target')) };
    openChecks.set(key, known);
  }
  if (!known.allowed) throw new EngineError(NO_ACCESS, 403);
}

// --------------------------------------------------------------------------------------- listing

export interface DeploymentSummary {
  id: string;
  ticket: string;
  title: string;
  author: string;
  /** Who asked for it first, when somebody else planned it again or for the next stage. */
  requestedBy: string;
  /** The full name of who asked for it, where SailPoint has one. */
  requestedByName: string;
  target: string;
  production: boolean;
  adds: number;
  /** Objects this deployment deletes in the target. */
  deletes: number;
  modifies: number;
  warnings: number;
  status: string;
  tone: Tone;
  updated: string;
  busy: boolean;
  /** A deploy or rollback that is waiting for the tenant's SailPoint allowance: why, and from when it can start. */
  waiting: { step: 'plan' | 'deploy' | 'rollback'; message: string; until: string; resumes: boolean } | null;
  stage: string;
  risk: string | null;
  planned: string;
  /** The current plan's approvers, and who deployed or rolled back and when, from the deployment's activity. */
  approvedBy: string[];
  deployedAt: string | null;
  deployedBy: string | null;
  rolledBackAt: string | null;
  rolledBackBy: string | null;
  /** Problems that stop the plan from being approved. */
  problems: number;
  /** What exactly failed, for a deployment that stopped or whose verification failed. */
  why: string | null;
  /** A step running right now, in its own words. */
  doing: string | null;
  /** Another deployment changes the same objects: why this one can't be deployed yet. */
  held: string | null;
  /** Connector rules it wrote that aren't live in the tenant yet: which, and who has to do what in SailPoint. */
  rulesWaiting: string[];
  /** Set for a deployment a pipeline makes: where it runs, and where it is approved. */
  pipeline: { tool: string; name: string; url: string; approveIn: 'pipeline' | 'app'; goesAround: boolean } | null;
}

const PIPELINE_BUSY_MS = 6 * 3_600_000;

/** The approvals of a deployment. With two levels, the review of its pull request is the technical review: nobody is asked for it again. */
function approvalsOf(run: Run, policy: Policy, dataDir?: string): Approval[] {
  const l = run.load<Approval[]>('approvals.json', []), link = pipelineOf(run);
  const p = run.load<Plan>('plan.json');
  const first = requirementsNow(policy, p).find((r) => r.level === 1);
  if (link?.approveIn !== 'app' || !first || requirementsNow(policy, p).length < 2) return l;
  if (l.some((a) => a.level === 1 && a.decision === 'approve' && !a.lapsed && a.bundleHash === p.bundleHash)) return l;
  // Whoever wrote part of it can't have reviewed it.
  const wrote = new Set(link.writers.flatMap((w) => namesOf(w))), who = (link.reviewers ?? []).filter((r) => r.length && !namesOf(r).some((n) => wrote.has(n))).map((r) => r[0]);
  const word = who.length ? who.join(' and ') : dataDir && readKeys(dataDir).find((k) => k.id === link.keyId)?.reviewed ? 'the pull request' : '';
  return word ? [...l, { approver: word, decision: 'approve', level: 1, levelName: first.name, pullRequest: true, at: link.receivedAt, bundleHash: p.bundleHash, comment: who.length ? `Pull request approved by ${who.join(' and ')}.` : `Done in the pull request, as ${link.keyName} asks for.` }] : l;
}

function summary(run: Run, dataDir?: string, policy?: Policy): DeploymentSummary {
  const p = run.load<Plan>('plan.json');
  const busy = isBusy(run.id, dataDir);
  let [label, tone] = status(run);
  // Stopped by the settings (a warning, a blocked type, too many objects) rather than by the plan itself.
  const link = pipelineOf(run);
  if (policy && link?.approveIn !== 'pipeline' && OPEN_LABELS.has(label)) {
    // As Settings ask for it now, which can be more than when it was approved, or none at all.
    const approvals = approvalsOf(run, policy, dataDir);
    const reqs = requirementStates(requirementsNow(policy, p), validApprovers(policy, p, approvals, p.bundleHash), approvals);
    if (reqs.some((r) => !r.met)) [label, tone] = ['Waiting for approval', 'warn'];
    else if (!approvals.some((a) => a.decision === 'approve' && !a.lapsed)) [label, tone] = ['No approval needed, not deployed', 'info'];
    else if (label === 'Waiting for approval') [label, tone] = ['Approved, not deployed', 'info'];
    if (label === 'Waiting for approval' && stillToCheck(policy, p, true)) [label, tone] = ['Waiting for the developer', 'warn'];
  }
  const stopped = policy && (label === 'Waiting for approval' || label === 'Waiting for the developer' || label === 'No approval needed, not deployed') ? planProblems(policy, run, p) : [];
  if (stopped.length) [label, tone] = ['Needs fixing', 'bad'];
  // While a step is still writing, its unfinished record reads like a stopped one, or like the state before it.
  const running = busy && dataDir ? stepsRunningHere().find((j) => j.runId === run.id) : undefined;
  if (running?.kind === 'rollback' || running?.kind === 'cleanup') [label, tone] = ['Rolling back', 'info'];
  // On another computer that shares the folder.
  else if (busy && label === 'Rollback stopped part-way') [label, tone] = ['Rolling back', 'info'];
  else if (running?.kind === 'deploy' || (busy && label === 'Deploy stopped part-way')) [label, tone] = ['Deploying', 'info'];
  // Said by the pipeline when it starts. One that never came back with the outcome doesn't look busy for ever.
  if (link?.doing && Date.now() - Date.parse(link.receivedAt) < PIPELINE_BUSY_MS) [label, tone] = [link.doing === 'deploying' ? 'Deploying' : 'Rolling back', 'info'];
  const events = run.events();
  return {
    id: run.id, ticket: p.ticket, title: p.title || p.ticket || run.id, author: p.author, requestedBy: p.writers?.[0] ?? p.author, requestedByName: called(namesKnown([p.writers?.[0] ?? p.author]), p.writers?.[0] ?? p.author), target: tenantWord(p.target), production: !policy || isProduction(policy, p),
    adds: addedKeys(p).length, deletes: deletedKeys(p).length, modifies: Object.keys(p.modifies).length, warnings: p.warnings.length,
    status: label, tone, updated: events.length ? events[events.length - 1].at : p.created, busy,
    stage: p.stage ?? 'target', risk: p.risk?.level ?? null, waiting: waitingOf(run.id, events),
    planned: p.created, problems: Math.max((p.blockers ?? []).length, stopped.length),
    approvedBy: [...new Set(run.load<Approval[]>('approvals.json', []).filter((a) => a.decision === 'approve' && !a.lapsed).map((a) => a.approver))],
    ...lastDone(events), held: null,
    rulesWaiting: run.has('deploy.json') && !run.has('rollback.json') ? rulesNotLive(run).map((r) => ruleStateText(r, tenantWord(p.target))) : [],
    pipeline: link ? { tool: link.tool, name: link.keyName, url: link.url, approveIn: link.approveIn, goesAround: !!link.goesAround } : null,
    doing: running?.step ?? null, why: whyOf(run, label, events),
  };
}

const withWhy = (v: VerifyResult | null): unknown => (v ? { ...v, why: verifyFailure(v) } : null);

function whyOf(run: Run, label: string, events: ReturnType<Run['events']>): string | null {
  if (label === 'Post-deployment verification failed') return verifyFailure(run.load<VerifyResult>('verify.json')) || null;
  if (label === 'Rejected' || label === 'Changes requested') {
    const no = run.load<Approval[]>('approvals.json', []).filter((a) => a.decision === 'reject').pop();
    return no?.comment ? `${no.approver}: ${no.comment}` : null;
  }
  // An attempt that wrote nothing leaves it approved. The app says why it isn't deployed, until something else happens to it.
  if (label === 'Approved, not deployed') {
    const last = [...events].reverse().find((x) => ['deploy-failed', 'apply-blocked', 'planned', 'approve', 'deploy-resumed'].includes(x.event)) as { event: string; error?: string; errors?: string[]; problems?: string[] } | undefined;
    const said = last?.event === 'deploy-failed' || last?.event === 'apply-blocked' ? last.error || last.errors?.[0] || last.problems?.[0] : undefined;
    return said ? `The last attempt to deploy stopped, and nothing was written: ${plainError(said).slice(0, 400)}` : null;
  }
  if (label === 'Rolled back') {
    const r = rollbackOf(run), left = (r?.deleteFailed ?? []).map((f) => f.key);
    if (!left.length) return null;
    return `${left.length === 1 ? '1 object' : `${left.length} objects`} this deployment added ${left.length === 1 ? 'is' : 'are'} still there: ${left.slice(0, 3).map(plainKeys).join(', ')}${left.length > 3 ? ` and ${left.length - 3} more` : ''}.${r!.deleteWaitsUntil && resumeTimers.has(`${run.id}:cleanup`) ? ' The app tries again by itself.' : ''}`;
  }
  if (label === 'Rollback stopped part-way') {
    const last = [...events].reverse().find((x) => ['restored-objects', 'rollback-stopped'].includes(x.event)) as { error?: string } | undefined;
    return last?.error ? `The rollback stopped: ${plainError(last.error).slice(0, 400)}${/[.!?]$/.test(last.error) ? '' : '.'} Roll back again once that is solved: it goes on with what is left.` : 'The rollback was cut off before its end. Roll back again: it goes on with what is left.';
  }
  if (label !== 'Deploy stopped part-way') return null;
  const e = [...events].reverse().find((x) => x.event === 'deploy-failed') as { error?: string; errors?: string[] } | undefined;
  const said = e?.error || e?.errors?.[0];
  return said ? plainError(said).slice(0, 400) : null;
}

/** Who deployed and rolled back last, and when. */
function lastDone(events: ReturnType<Run['events']>): Pick<DeploymentSummary, 'deployedAt' | 'deployedBy' | 'rolledBackAt' | 'rolledBackBy'> {
  const last = (name: string) => [...events].reverse().find((e) => e.event === name);
  const d = last('deployed');
  const r = last('rolled-back');
  return { deployedAt: d?.at ?? null, deployedBy: d?.actor ?? null, rolledBackAt: r?.at ?? null, rolledBackBy: r?.actor ?? null };
}

export interface DeployProgress {
  /** One line per step of the plan's deploy order: how many of its objects are in the target. */
  steps: { step: number; label: string; total: number; done: number }[];
  total: number;
  done: number;
  heldBack: number;
  job: Pick<JobRecord, 'id' | 'kind' | 'status' | 'step' | 'startedAt' | 'actor'> & { log: NonNullable<JobRecord['log']>; slow: JobRecord['slow'] | null } | null;
}

/** How far a deploy is, counted from its own journal. Null values are never filled in with estimates. */
export function deployProgress(o: EngineOptions, id: string): DeployProgress {
  const run = mustRun(o, id);
  const p = run.load<Plan>('plan.json');
  const j = run.load<Partial<DeployJournal> | null>('deploy-journal.json', null);
  const d = run.load<{ objects?: { key: string }[]; imported?: string[]; heldBack?: { key: string; deployedAt?: string }[] } | null>('deploy.json', null);
  const done = new Set<string>([...(j?.written ?? []).map((c) => c.key), ...(j?.importDone?.imported ?? []), ...(j?.attributesDone?.imported ?? []), ...(j?.import2Done?.imported ?? []),
    ...(d?.objects ?? []).map((c) => c.key), ...(d?.imported ?? [])]);
  const held = new Set((d?.heldBack ?? j?.heldBack ?? []).filter((h) => !(h as { deployedAt?: string }).deployedAt).map((h) => h.key));
  for (const k of held) done.delete(k);
  const order = p.coverage?.order?.length ? p.coverage.order : [{ step: 1, label: 'Objects', keys: [...p.adds, ...Object.keys(p.modifies ?? {})] }];
  const steps = order.map((s) => ({ step: s.step, label: s.label, total: s.keys.length, done: s.keys.filter((k) => done.has(k)).length }));
  const job = lastJobFor(o, run.id);
  return {
    steps, total: steps.reduce((n, s) => n + s.total, 0), done: steps.reduce((n, s) => n + s.done, 0), heldBack: held.size,
    job: job ? { id: job.id, kind: job.kind, status: job.status, step: job.step, startedAt: job.startedAt, actor: job.actor, log: job.log ?? [], slow: job.status === 'running' ? job.slow ?? null : null } : null,
  };
}

/** The latest wait for a rate limit, unless the step it was waiting for has happened since or its time has passed. */
function waitingOf(id: string, events: ReturnType<Run['events']>): DeploymentSummary['waiting'] {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as unknown as { event: string; message?: string; until?: string };
    if (MOVED_ON.has(e.event)) return null;
    if (e.event === 'deploy-waiting' || e.event === 'rollback-waiting' || e.event === 'plan-waiting') {
      if (!e.until || Date.parse(e.until) <= Date.now()) return null;
      const step = e.event === 'deploy-waiting' ? 'deploy' : e.event === 'plan-waiting' ? 'plan' : 'rollback';
      // Only this running app starts it again: after a restart a person does.
      return { step, message: e.message ?? '', until: e.until, resumes: resumeTimers.has(`${id}:${step}`) };
    }
  }
  return null;
}
/** Events that show the step went ahead after a wait, so the wait is no longer shown. */
const MOVED_ON = new Set(['deployed', 'rolled-back', 'uploaded', 'imported', 'draft-ready', 'deploy-failed', 'deploy-paused',
  'deploy-resumed', 'restored-objects', 'cleanup-retried', 'resumed-automatically', 'planned', 'needs-fixing', 'plan-failed']);

const OPEN_LABELS = new Set(['Waiting for approval', 'Waiting for the developer', 'Approved, not deployed', 'No approval needed, not deployed']);
const WRITING_LABELS = new Set(['Deploying', 'Rolling back', 'Deploy paused part-way', 'Deploy stopped part-way', 'Rollback stopped part-way']);

/** What a deployment writes and where it stands, for comparing it with the others (see overlaps.ts). */
function openPlan(run: Run, s: DeploymentSummary): OpenPlan {
  const p = planLeft(run);
  const state = OPEN_LABELS.has(s.status) ? 'open' : WRITING_LABELS.has(s.status) ? 'writing' : run.has('deploy.json') && !run.has('rollback.json') ? 'deployed' : 'closed';
  return { id: s.id, ticket: s.ticket, target: s.target, planned: p.created, state, deployedAt: s.deployedAt, keys: [...p.adds, ...Object.keys(p.modifies)] };
}

function openPlans(o: EngineOptions): OpenPlan[] {
  if (!existsSync(o.runsDir)) return [];
  const policy = policyOf(o);
  return readdirSync(o.runsDir).flatMap((d) => {
    try {
      const r = openRun(o, d);
      return r ? [openPlan(r, summary(r, dataDirOf(o), policy))] : [];
    } catch { return []; }
  });
}

function overlapsWith(o: EngineOptions, run: Run): Overlap[] {
  const all = openPlans(o);
  const me = all.find((x) => x.id === run.id);
  return me ? overlapsOf(me, all) : [];
}

/** Before planning: which of these objects are already in a deployment that has not finished. */
export function overlapsForKeys(o: EngineOptions, keys: string[], stage?: string): { id: string; ticket: string; keys: string[] }[] {
  const at = stageNamed(o, stage), target = stageClient(at)?.tenantName;
  if (!target || !keys.length) return [];
  const names = namesFor(o, policyOf(o), at.name, target);
  keys = keys.map((k) => names.key(k));
  return openPlans(o).filter((x) => x.state === 'open' || x.state === 'writing')
    .map((x) => ({ id: x.id, ticket: x.ticket || x.id, keys: sharedKeys({ target, keys }, x) })).filter((x) => x.keys.length);
}

/** The list of the page, with full names: those not known yet are asked of SailPoint first, for a moment at most. */
export async function shownDeployments(o: EngineOptions): Promise<DeploymentSummary[]> {
  const l = listDeployments(o), who = l.slice(0, 300).map((x) => x.requestedBy);
  const names = await fullNames(client(o, 'target'), who, 1500);
  return l.map((x) => ({ ...x, requestedByName: called(names, x.requestedBy) }));
}

export function listDeployments(o: EngineOptions): DeploymentSummary[] {
  if (!existsSync(o.runsDir)) return [];
  const policy = policyOf(o);
  const all = readdirSync(o.runsDir)
    .filter((d) => statSync(join(o.runsDir, d)).isDirectory())
    .map((d) => openRun(o, d))
    .filter((r): r is Run => r !== null)
    // One deployment whose files can't be read never hides the others; opening it says what is wrong.
    .flatMap((r) => { try { return [{ r, s: summary(r, dataDirOf(o), policy) }]; } catch { return []; } });
  // Plans are only compared when there is one that could be held, each with those that share an object with it.
  const open = all.some((x) => OPEN_LABELS.has(x.s.status));
  const plans = open ? all.map((x) => openPlan(x.r, x.s)) : [];
  const sharing = sharedWith(plans);
  return all
    .map(({ s }, i) => (OPEN_LABELS.has(s.status) ? { ...s, held: overlapHold(overlapsOf(plans[i], sharing(plans[i]))) } : s))
    .sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
}

export interface ObjectHit {
  /** The deployment. */
  id: string;
  /** The first few of its objects that match, and what it does to each. */
  objects: { key: string; does: 'new' | 'changed' | 'deleted' }[];
  /** How many match in all. */
  count: number;
}

/** The objects of a plan never change while its file stays the same, so each plan is read for them once. */
const objectsOfPlans = new Map<string, { stamp: string; objects: ObjectHit['objects'] }>();

/** Deployments that hold an object with these words in its name or type: which ones, and what they do to it. */
export function findInDeployments(o: EngineOptions, q: string): ObjectHit[] {
  const words = q.trim().toLowerCase().slice(0, 200);
  if (words.length < 3 || !existsSync(o.runsDir)) return [];
  return readdirSync(o.runsDir).flatMap((id) => {
    const file = join(o.runsDir, id, 'plan.json');
    try {
      const st = statSync(file);
      const stamp = `${st.mtimeMs}:${st.size}`;
      let known = objectsOfPlans.get(file);
      if (known?.stamp !== stamp) {
        const p = openRun(o, id)?.load<Plan>('plan.json');
        if (!p) return [];
        known = { stamp, objects: [...addedKeys(p).map((key) => ({ key, does: 'new' as const })), ...Object.keys(p.modifies).map((key) => ({ key, does: 'changed' as const })),
          ...deletedKeys(p).map((key) => ({ key: key.slice('DELETE::'.length), does: 'deleted' as const }))] };
        objectsOfPlans.set(file, known);
      }
      const found = known.objects.filter((x) => plainKeys(x.key).toLowerCase().includes(words) || x.key.toLowerCase().includes(words));
      return found.length ? [{ id, objects: found.slice(0, 3), count: found.length }] : [];
    } catch { return []; }
  });
}

// --------------------------------------------------------------------------------- capabilities

export interface Capabilities {
  /** The company's time zone: every time on the pages is in it. */
  timeZone: string | null;
  /** The full name of who is signed in. */
  viewerName: string | null;
  viewer: string | null;
  canAuthor: boolean;
  cannotAuthorReason: string | null;
  /** Feature switches from Settings, Features (all off by default). */
  features: Record<string, boolean>;
  /** Deploy from Git, when on: the repository in Settings (empty when none is set) and the branch offered first. */
  git: { repository: string; ref: string } | null;
  /** Where Settings let deployments come from. */
  deployFrom: DeployFrom;
  canDeploy: boolean;
  roles: { authors: string; approvers: string; deployers: string };
  notifications: string[];
  ticket: { system: string; connected: boolean; requireApproved: boolean; postUpdates: boolean };
  /** The stage a new deployment starts at, by where its objects come from. */
  startAt: { sandbox: string; git: string };
  tenants: { source: string | null; target: string | null };
  defaultCanaries: string[];
  requireTicket: boolean;
  /** A step stopped by a rate limit starts again by itself at the given time (Settings › Limits and links). */
  resumeAfterWait: boolean;
  /** Default checks and which ones authors may change. */
  checks: { defaults: Checks; locked: (keyof Checks)[] };
  stages: { name: string; tenant: string | null; requiresPrevious: boolean }[];
  evidence: string[];
  /** Why a deploy to the first stage couldn't happen right now (change window or freeze), or null. */
  deployWindow: string | null;
  /** When the app noticed its settings file had been edited outside the app, or null. An admin's save accepts it. */
  settingsChangedOutside: string | null;
  /** The settings lock kept in the target tenant, and whether the settings here are the locked ones. */
  settingsLock: LockState;
  /** Plan, impact and drift only: deploy and rollback are off. */
  readOnly: boolean;
  canApprove: boolean;
  /** May change the settings of the app. */
  canAdmin: boolean;
  /** May look at deployments and nothing else: no Settings, Export to Git or New deployment. */
  viewOnly: boolean;
  /** The desktop app or the command line: one person's copy, where the app's rules guide and the person's own SailPoint rights decide. */
  singleUser: boolean;
  /** The product's public discussions page, or null when links to GitHub are off. */
  discussions: string | null;
  /** Tokens that end soon or have ended, and connections that no longer work, for the people who plan, approve or run the app. */
  credentials: string[];
  /** How much space is left where the records are kept, once it gets short. */
  spaceLow: string | null;
  /** A newer release, when there is one and the check is on. */
  update: { current: string; latest: string; url: string } | null;
  /** For an admin of a server: nobody is listed, so everyone who can sign in to the tenant may open the app ('open') or also approve ('approve'). */
  openToEveryone: 'open' | 'approve' | null;
  /** What a new install still needs. */
  setup: SetupState;
}

const describeRole = (p: Policy, r: 'authors' | 'approvers' | 'deployers'): string => {
  const rule = p.roles[r];
  const parts = [...rule.groups.map((g) => `group "${g}"`), ...rule.users];
  return parts.join(', ') || (r === 'approvers' ? 'anyone signed in except the author' : 'anyone signed in');
};

export async function capabilities(o: EngineOptions, viewer: Viewer | null): Promise<Capabilities> {
  const p = policyOf(o);
  const target = client(o, 'target');
  const author = await checkRole(p, 'authors', viewer, target);
  const deployer = await checkRole(p, 'deployers', viewer, target);
  const approver = await checkRole(p, 'approvers', viewer, target);
  const admin = await checkRole(p, 'admins', viewer, target);
  return {
    timeZone: companyZone(p.notifications.time_zone, dataDirOf(o)),
    viewer: viewer?.name ?? null, viewerName: viewer ? called(await fullNames(target, [viewer.name], 1500), viewer.name) : null,
    canAuthor: author.allowed && p.extras.git.deploy_from !== 'pipeline',
    cannotAuthorReason: !author.allowed ? author.reason ?? null : p.extras.git.deploy_from === 'pipeline' ? sourceRefused(p, false) : null,
    canDeploy: deployer.allowed,
    roles: { authors: describeRole(p, 'authors'), approvers: describeRole(p, 'approvers'), deployers: describeRole(p, 'deployers') },
    notifications: configuredChannels(),
    ticket: { system: p.ticket.system, connected: ticketSystemReady(p), requireApproved: p.ticket.require_approved, postUpdates: p.ticket.post_updates },
    tenants: { source: client(o, 'source')?.tenantName ?? null, // The first tenant of the path is what is compared and deployed to; the connection people sign in with can be another one.
      target: (stages(o)[0] ? stageClient(stages(o)[0])?.tenantName : undefined) ?? target?.tenantName ?? null },
    startAt: { sandbox: firstStage(o).name, git: firstStage(o, true).name },
    defaultCanaries: p.default_canaries,
    requireTicket: p.require_ticket,
    resumeAfterWait: p.resume_after_wait !== false,
    checks: { defaults: policyChecks(p), locked: p.locked_checks },
    stages: stages(o).map((st, i) => ({ name: st.name, tenant: stageClient(st)?.tenantName ?? null, requiresPrevious: i > 0 && st.requires_previous !== false })),
    evidence: evidenceConfigured(p),
    deployWindow: windowProblem(p, stages(o)[0].name),
    settingsChangedOutside: settingsChangedOutside(o.policyPath)?.noticed ?? null,
    settingsLock: await lockState(o),
    readOnly: !!p.read_only,
    canApprove: approver.allowed, canAdmin: admin.allowed,
    viewOnly: !author.allowed && !deployer.allowed && !approver.allowed && !admin.allowed,
    singleUser: process.env.ISCDM_WEB !== '1',
    credentials: [...(admin.allowed ? siemsSet().flatMap((k) => { const e = siemState(dataDirOf(o), k)?.error; return e ? [`The audit records are not reaching ${SIEM_NAMES[k]}: ${e} They are kept and sent when it works again.`] : []; }) : []), ...(author.allowed || deployer.allowed || approver.allowed || admin.allowed ? credentialsKnown(o).flatMap((c) => warningOf(c) ?? []) : [])],
    spaceLow: ((free) => (free !== null && free < SPACE_LOW ? megabytes(free) : null))(freeSpace(dataDirOf(o))),
    discussions: ((r) => (r ? `https://github.com/${r}/discussions` : null))(publicPage(o)),
    update: await updateCheck(o).catch(() => null),
    openToEveryone: admin.allowed && process.env.ISCDM_WEB === '1' && !worksAlone() && !listed(p.roles.viewers) ? (listed(p.roles.approvers) ? 'open' : 'approve') : null,
    setup: setupState(o, p),
    features: { ...p.extras.features },
    deployFrom: p.extras.git.deploy_from,
    git: p.extras.features.git_deploy && !['sandbox', 'pipeline'].includes(p.extras.git.deploy_from) ? { repository: (repoAccess()?.url ?? '').replace(/^https:\/\/([^@/]*@)?/, ''), ref: p.extras.git.read_branch } : null,
  };
}

/** Whether anyone is named for a role. */
const listed = (r?: { groups: string[]; users: string[] }) => !!(r?.groups.length || r?.users.length);

/** What a new install still needs, in plain words. */
function setupState(o: EngineOptions, p: Policy): SetupState {
  const missing: string[] = [];
  if (!client(o, 'source')) missing.push('the SailPoint sandbox connection');
  if (!client(o, 'target')) missing.push('the SailPoint target connection');
  for (const st of p.stages) {
    if (['ISC_SRC', 'ISC_DST'].includes(st.target_prefix)) continue;
    if (!stageClient(st)) missing.push(`the connection for stage "${st.name}"`);
  }
  // The first-run guide: the same few steps for everyone, each marked done from what is on disk.
  const hasSource = !!client(o, 'source');
  const hasTarget = !!client(o, 'target');
  const compared = existsSync(join(dataDirOf(o), 'scan', 'result.json'));
  const planned = existsSync(o.runsDir) && readdirSync(o.runsDir).some((d) => existsSync(join(o.runsDir, d, 'plan.json')));
  const guide: GuideStep[] = [
    { id: 'sandbox', done: hasSource, where: 'settings', title: 'Connect the sandbox', text: 'Settings, Connections: the sandbox tenant, with a connection that may read its configuration.' },
    { id: 'target', done: hasTarget, where: 'settings', title: 'Connect the target', text: 'Settings, Connections: the tenant you deploy to. Read rights are enough to start; switch on Read-only mode under Settings, Deploying.' },
    { id: 'test', done: hasSource && hasTarget && compared, where: 'settings', title: 'Test both connections', text: 'Use Test beside each connection. The first plan then shows the user level and scopes of each sign-in, and says what they can\'t see or change.' },
    { id: 'compare', done: compared, where: 'new', title: 'Compare the tenants', text: 'New deployment reads both tenants and lists what is new or changed. Nothing is written.' },
    { id: 'plan', done: planned, where: 'new', title: 'Plan a first deployment', text: 'Choose one small object, give it a ticket and a title, and create the plan. Read it, approve it, and deploy when you are ready.' },
  ];
  return { complete: !missing.length, missing, guide, started: planned };
}

export interface GuideStep { id: string; done: boolean; where: 'settings' | 'new'; title: string; text: string }
export interface SetupState { complete: boolean; missing: string[]; guide: GuideStep[]; started: boolean }

// -------------------------------------------------------------------------------------- detail

export interface ApprovalState {
  /** The technical points the developer checks before anybody is asked to approve. Null where there are none. */
  check: { count: number; open: boolean; by: string | null; mine: boolean } | null;
  /** The person who looks made the change. */
  wrote: boolean;
  /** With two levels: the one this person's approval would fill, and what the technical review said. */
  level: number;
  /** It is the first of several levels: the technical details are for this person. */
  technical: boolean;
  review: { name: string; text: string }[];
  needed: number;
  have: number;
  /** How many days an approval counts (0: no end), and until when the ones given do. */
  valid: { days: number; until: string | null };
  /** It goes to Production: approving is asked once more. */
  production: boolean;
  /** Why this person is asked. */
  why: string | null;
  /** The last approval for Production while something was found: this person says that they read it. */
  /** All levels of this target, and which apply to this deployment. */
  levels: { name: string; level: number; applies: boolean }[];
  approvers: string[];
  rejected: boolean;
  /** Rejected with the wish for changes. */
  sentBack: boolean;
  planBlockers: string[];
  /** The blockers sorted by what unlocks them, and the objects that are ready now (null without blockers). */
  blockerSummary: BlockerSummary | null;
  author: string;
  forbidApproverAsDeployer: boolean;
  confighubApproval: string;
  approverRule: string;
  canDecide: boolean;
  cannotDecideReason: string | null;
  /** Why an approval of this person would add nothing (enough have approved, or somebody else's is missing). They can still reject. */
  approvalNotNeeded: string | null;
  /** Fewer people may approve this than it needs, so it would wait for ever. */
  tooFew: string | null;
  /** Each approval this deployment needs (risk rules add more) and who has given it. */
  requirements: RequirementState[];
}

export interface ActionState {
  /** It would start well before or after the planned time: said before the button is pressed. */
  offPlan: string | null;
  /** Other deployments that change the same objects in the same tenant. */
  overlaps: Overlap[];
  canDeploy: boolean;
  cannotDeployReason: string | null;
  canRollback: boolean;
  /** The checks after the deploy can be run once more by this person. */
  canVerify: boolean;
  cannotRollbackReason: string | null;
  /** Some objects of it can be rolled back on their own. */
  canRollbackSome: boolean;
  /** After a rollback: objects this deployment added that are still there, and whether a deployer may try again. */
  leftToDelete: string[];
  /** The rest is deleted by itself once SailPoint's allowance is there again. */
  goesOnDeleting: boolean;
  canRetryCleanup: boolean;
  cannotRetryCleanupReason: string | null;
  busy: boolean;
  /** Objects the deployment added, which a rollback can delete when the deployer confirms. */
  addedObjects: { key: string; warning: string | null }[];
  /** A deploy that stopped part-way for a reason that passes: resume it (deploy again) or roll back. */
  paused: { since: string; reason: string; message: string; until: string | null; resumeBy: string; written: string[]; partly?: string; resumes?: boolean; importing?: number } | null;
  /** Objects the deploy held back (the target refused them for a switched-off feature), not deployed since. */
  heldBack: { key: string; reason: string; because?: string; triedAgainAt?: string }[];
  canDeployHeldBack: boolean;
  /** Secrets a variable should hold and doesn't, as TYPE::name|field: asked for on the deploy screen. */
  secretsNotSet: string[];
  cannotDeployHeldBackReason: string | null;
  /** Fix and plan again, or withdraw: the author or an admin, before anything is deployed. */
  canChange: boolean;
  cannotChangeReason: string | null;
  withdrawn: Withdrawal | null;
}

export interface Withdrawal { by: string; at: string; reason: string }

async function isAuthorOrAdmin(o: EngineOptions, run: Run, viewer: Viewer): Promise<boolean> {
  if (writersOf(run.load<Plan>('plan.json')).has(viewer.name.toLowerCase())) return true;
  return (await checkRole(policyOf(o), 'admins', viewer, client(o, 'target'))).allowed;
}

const PLAN_FILES = ['plan.json', 'plan.md', 'bundle.json', 'bundle-source.json', 'approvals.json', 'canaries-before.json', 'target-before.json', 'report.html', 'hub-draft.json', PEOPLE_FILE, RECHECK_FILE];

/** The tenant exports of a plan: large, and only needed while the plan can still be deployed or rolled back. */
const PLAN_EXPORTS = ['bundle.json', 'bundle-source.json', 'target-before.json', 'canaries-before.json', 'hub-draft.json', PEOPLE_FILE];

/** Moves the current plan's files to history/plan-N and returns N. Plans older than the last `keep` lose their exports. */
function archivePlan(run: Run, keep = 3): number {
  const hist = join(run.dir, 'history');
  makeDir(hist);
  let n = 1;
  while (existsSync(join(hist, `plan-${n}`))) n++;
  const to = join(hist, `plan-${n}`);
  mkdirSync(to);
  for (const f of PLAN_FILES) if (existsSync(join(run.dir, f))) renameSync(join(run.dir, f), join(to, f));
  for (let old = n - Math.max(1, keep); old >= 1; old--) {
    for (const f of PLAN_EXPORTS) rmSync(join(hist, `plan-${old}`, f), { force: true });
  }
  return n;
}

/**
 * While a deployment is planned again, its earlier plan stays readable (without its approvals), marked as being
 * planned again, so the deployment stays in the list and its page while the new plan runs, waits or fails.
 * The new plan replaces these files when it is done.
 */
const KEPT_WHILE_PLANNING = ['plan.json', 'plan.md', 'bundle.json', 'bundle-source.json', 'canaries-before.json', 'target-before.json', 'report.html', PEOPLE_FILE];
function keepVisibleWhilePlanning(run: Run, n: number, by: string): void {
  const from = join(run.dir, 'history', `plan-${n}`);
  for (const f of KEPT_WHILE_PLANNING) if (existsSync(join(from, f))) copyFileSync(join(from, f), join(run.dir, f));
  if (!run.has('plan.json')) return;
  const p = run.load<Plan>('plan.json');
  p.replanning = { at: new Date().toISOString(), by };
  run.save('plan.json', p);
}

/** Why approving or deploying waits while a deployment is planned again, or null. */
function replanningReason(p: Plan): string | null {
  if (!p.replanning) return null;
  return p.replanning.failed
    ? `Planning again failed: ${p.replanning.failed} Choose "Plan again".`
    : 'Being planned again. The new plan replaces this one when it is done.';
}

/** The author or an admin cancels a deployment that hasn't been deployed. It stays in the history, marked withdrawn. */
export async function withdraw(o: EngineOptions, id: string, viewer: Viewer | null, reason = ''): Promise<DeploymentDetail> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const run = mustRun(o, id);
  // One at a time with the decisions, and never while a step has just started.
  await withLock(dataDirOf(o), `decide-${run.id}`, `Deployment ${run.id}`, async () => {
    const a = await actionState(o, run, viewer);
    if (!a.canChange) throw new EngineError(a.cannotChangeReason ?? "This deployment can't be withdrawn.", 409);
    if (isBusy(run.id, dataDirOf(o))) throw new EngineError('Another step has just started for this deployment. Wait for it to finish.', 409);
    const rec: Withdrawal = { by: viewer.name, at: new Date().toISOString(), reason: String(reason ?? '').trim().slice(0, 1000) };
    run.save('withdrawn.json', rec);
    run.audit('withdrawn', viewer.name, { reason: rec.reason });
    run.save('report.html', render(run));
  });
  return getDeployment(o, id, viewer);
}

export interface DeploymentDetail extends DeploymentSummary {
  plan: Plan;
  /** What to know first, worst first. */
  points: Point[];
  /** Full names of the people on this page, by user name in small letters. */
  names: Record<string, string>;
  /** What somebody does in SailPoint after the deployment, as the developer wrote it down. */
  after: AfterStep[];
  /** The checks once more right before the deployment, and what was different. */
  recheck: (Recheck & { line: string }) | null;
  /** The same plan for somebody who decides and need not be technical. */
  inBrief: InBrief;
  approvals: Approval[];
  approval: ApprovalState;
  actions: ActionState;
  /** Objects taken out of this deployment to wait for a later one (first deployment in waves). */
  leftForLater: LeftForLater[];
  /** Connector rules written but not live: SailPoint holds them for an approval of its own, or it was refused. */
  rulesNotLive: { key: string; state: string; text: string; checkedAt: string }[];
  ticketStatus: TicketStatus | null;
  ticketError: string | null;
  deploy: unknown;
  verify: unknown;
  rollback: unknown;
  /** Objects rolled back on their own, by name, and those that stay deployed. */
  rolledBackParts?: ReturnType<typeof partsInWords>;
  events: AuditEvent[];
  /** What is wrong with the chain of activity entries, or null (run.ts). */
  activityProblem: string | null;
  /** The copy of the target taken when this was planned, which a rollback restores. Kept as long as the deployment's files are. */
  rollbackPoint: { takenAt: string } | null;
  lastJob: JobRecord | null;
  watch: WatchState | null;
  evidence: EvidenceRecord[];
  /** Files changed since the last evidence export (empty when nothing changed or nothing was exported). */
  evidenceChanged: string[];
  /** Where evidence is copied; empty when no storage is set up. */
  evidenceStores: string[];
  /** The next stage of the deployment path, and whether this deployment can go there now. */
  nextStage: { name: string; tenant: string | null; canDeployNext: boolean; /** Nothing is wrong: this deployment only isn't deployed and verified yet. */ waits?: boolean; reason: string | null } | null;
  /** Deployments that continued this one in later stages. */
  laterStages: { id: string; stage: string; status: string }[];
}

/** What each object of a deployment refers to. A pipeline's record has no bundle to read it from. */
function needsOf(run: Run): Map<string, string[]> {
  if (!run.has('bundle.json')) return new Map();
  return new Map(run.load<ExportDoc>('bundle.json').objects.map((x) => [keyOf(x), refsTo(x)]));
}

/** The user names of those who wrote a pipeline's change, as far as SailPoint knows them. */
async function pipelineWriters(o: EngineOptions, policy: Policy, link: PipelineMeta): Promise<string[]> {
  const find = personFinder(client(o, 'target'), policy.extras.pipeline_people);
  return (await Promise.all(link.writers.map((w) => find(w).catch(() => null)))).flatMap((p) => (p ? [p.name] : []));
}

/** Why this person can't approve a pipeline's change here, or null. Without knowing who wrote it, nobody can. */
async function pipelineApprover(o: EngineOptions, policy: Policy, link: PipelineMeta, viewer: Viewer): Promise<string | null> {
  if (!featureOn(policy.extras, 'pipeline_records')) return featureOffText('pipeline_records');
  if (!readKeys(dataDirOf(o)).some((k) => k.id === link.keyId && k.approve)) return `The key of ${link.keyName} was removed, or its approvals are no longer given here.`;
  const w = await wroteIt(link.writers, viewer, personFinder(client(o, 'target'), policy.extras.pipeline_people));
  if (w.wrote) return "You wrote part of this change, so you can't approve it.";
  if (!link.writers.length) return `${link.tool} didn't say who wrote this change, so nobody can approve it here.`;
  return w.unknown.length ? `Nobody in SailPoint was found for ${w.unknown.join(', ')}, who wrote part of this change, so the app can't tell whether that is you. An admin adds the person under Settings, Pipelines.` : null;
}

/** Whether it is this person's turn: the levels go in their order, and nobody fills two. */
async function levelFor(o: EngineOptions, policy: Policy, p: Plan, approvals: Approval[], valid: Set<string>, viewer: Viewer, link: PipelineMeta | null): Promise<{ reason: string | null; level: RequirementState | null }> {
  const c = client(o, 'target'), states = requirementStates(requirementsNow(policy, p), valid, approvals), turn = states.find((r) => !r.met);
  let broken = '';
  const isIn = async (r: { groups: string[]; users: string[] }) => {
    if (!r.groups.length && !r.users.length) return true;
    const x = await checkRole({ ...policy, roles: { ...policy.roles, approvers: r } }, 'approvers', viewer, c);
    // A group that isn't there, or can't be read: said as it is, or the deployment waits and nobody knows why.
    if (!x.allowed && !/^Only (members of|the people named)/.test(x.reason ?? '')) broken ||= x.reason ?? '';
    return x.allowed;
  };
  if (!turn) return { reason: null, level: null };
  if (await isIn(turn)) {
    const by = (link?.reviewers ?? []);
    if (turn.level !== 1 && by.length && (await wroteIt(by, viewer, personFinder(c, policy.extras.pipeline_people))).wrote) return { reason: `You reviewed the pull request of this change, so somebody else gives this approval: ${turn.name}.`, level: null };
    return { reason: null, level: turn };
  }
  for (const r of states.filter((x) => x !== turn && !x.met)) if (await isIn(r)) return { reason: `${turn.name} comes first. You are asked after it.`, level: null };
  if (broken) return { reason: broken, level: null };
  return { reason: `Waiting for ${turn.name}, from ${[...turn.groups.map((g) => `the group ${g}`), ...turn.users].join(' or ')}.`, level: null };
}

const untilOf = (policy: Policy, p: Plan, l: Approval[]): string | null => l.map((a) => validUntil(policy, a.at, p)?.toISOString()).filter((x): x is string => !!x).sort()[0] ?? null;

async function approvalState(o: EngineOptions, run: Run, viewer: Viewer | null): Promise<ApprovalState> {
  const policy = policyOf(o);
  const p = run.load<Plan>('plan.json'), full = (u: string) => called(namesKnown([u]), u);
  const link = pipelineOf(run);
  const bundleHash = bundleHashOf(run);
  const approvals = approvalsOf(run, policy, dataDirOf(o));
  const valid = validApprovers(policy, p, approvals, bundleHash);
  const writers = writersOf(p);
  let reason: string | null = null, level: RequirementState | null = null;
  const open = stillToCheck(policy, p, requirementsNow(policy, p).some((r) => r.count > 0)), problems = planProblems(policy, run, p);
  if (run.has('deploy.json')) reason = 'Already deployed.';
  else if (run.has('withdrawn.json')) reason = 'This deployment was withdrawn. Plan it again as a new one.';
  else if (replanningReason(p)) reason = replanningReason(p);
  else if (problems.length) reason = 'This plan needs fixing before anyone can approve it. The author can fix it and plan again.';
  else if (bundleHash !== p.bundleHash) reason = 'The bundle changed after planning. Re-run the plan.';
  else if (approvals.some((a) => a.decision === 'reject' && a.bundleHash === bundleHash)) {
    const no = approvals.filter((a) => a.decision === 'reject' && a.bundleHash === bundleHash).pop()!;
    reason = `${full(no.approver)} ${no.sendBack ? 'sent this back for changes' : 'rejected this'}: "${no.comment.replace(/\.$/, '')}". It can be approved only after the author has changed it and planned it again.`;
  }
  else if (!viewer) reason = 'Sign in to approve.';
  else if (!requirementsNow(policy, p).length) reason = 'No approval is needed.';
  else if (open) reason = `${full(p.author)} has to write a note about ${open === 1 ? 'a point that needs' : `${open} points that need`} attention first. This can be approved after that.`;
  else if (writers.has(viewer.name.toLowerCase())) reason = "You wrote this change, so you can't approve it.";
  else if (p.toCheck && p.checked?.code === p.toCheck.code && p.checked.by.toLowerCase() === viewer.name.toLowerCase()) reason = "You wrote the notes of this plan, so somebody else has to approve it.";
  else if (valid.has(viewer.name.toLowerCase())) reason = "You've already approved this change.";
  else if (link && link.approveIn !== 'app') reason = `Approved in ${link.tool}, not here.`;
  else if (link && (reason = await pipelineApprover(o, policy, link, viewer))) { /* said */ }
  else ({ reason, level } = await levelFor(o, policy, p, approvals, valid, viewer, link));
  const reqs = requirementsNow(policy, p);
  const states = requirementStates(reqs, valid, approvals), named = (l: string) => approvals.find((x) => x.approver.toLowerCase() === l)?.approver ?? l;
  const notNeeded = viewer && reason === null && states.every((r) => r.met) ? (valid.size ? `Already approved by ${[...valid].map(named).map(full).join(' and ')}. No further approval is needed.` : 'No approval is needed.') : null;
  // A level that too few people can answer waits for good, and nobody would know why.
  let tooFew: string | null = null;
  const waiting = link && link.approveIn !== 'app' ? [] : states.filter((x) => !x.met), wrote = link && waiting.length ? await pipelineWriters(o, policy, link) : writers;
  for (const r of waiting) {
    // Who approved another level can't approve this one too.
    const n = await peopleIn(r, [...wrote, ...[...valid].filter((x) => !r.have.some((h) => h.toLowerCase() === x))], client(o, 'target'));
    if (n === null || n >= r.count) continue;
    tooFew = `"${r.name}" needs ${r.count === 1 ? '1 approval' : `${r.count} approvals`} from ${[...r.groups.map((g) => `the group ${g}`), ...r.users].join(' or ')}, but ${n ? `only ${n} of them ${n === 1 ? 'is' : 'are'}` : 'nobody there is'} able to give one (whoever wrote the change or approved another level doesn't count). An admin adds people to it, or changes the level under Settings, People and approvals.`;
    break;
  }
  return {
    // Names as the approvers signed in, not lower-cased.
    needed: states.reduce((n, r) => n + r.count, 0), have: states.reduce((n, r) => n + (r.met ? r.count : r.have.length), 0),
    valid: { days: validDays(policy, p), until: untilOf(policy, p, approvals.filter((a) => a.decision === 'approve' && valid.has(a.approver.toLowerCase()))) },
    production: isProduction(policy, p), why: level?.why ?? null,
    levels: levelsOf(policy, p).map((l, i) => ({ name: l.name, level: i + 1, applies: states.some((r) => r.level === i + 1) })),
    approvers: [...valid].map(named).sort(),
    rejected: approvals.some((a) => a.decision === 'reject' && a.bundleHash === bundleHash),
    sentBack: approvals.some((a) => a.decision === 'reject' && !!a.sendBack && a.bundleHash === bundleHash),
    planBlockers: problems, blockerSummary: problems.length ? blockerSummary([...p.adds, ...Object.keys(p.modifies)], problems, needsOf(run)) : null, author: p.author,
    forbidApproverAsDeployer: policy.forbid_approver_as_deployer,
    confighubApproval: policy.confighub_approval, approverRule: describeRole(policy, 'approvers'),
    canDecide: reason === null, cannotDecideReason: reason,
    approvalNotNeeded: notNeeded, tooFew, level: level?.level ?? 0, technical: states.length > 1 && !!level && level.level === states[0].level, review: reviewed(approvals, bundleHash, namesKnown(approvals.map((a) => a.approver))), requirements: states,
    wrote: !!viewer && writers.has(viewer.name.toLowerCase()),
    check: p.toCheck ? { count: p.toCheck.count, open: open > 0, by: open ? null : p.checked?.by ?? null, mine: open > 0 && !problems.length && !run.has('deploy.json') && !run.has('withdrawn.json') && !replanningReason(p) && !!viewer && await isAuthorOrAdmin(o, run, viewer) } : null,
  };
}

const READ_ONLY = 'Read-only mode is on (Settings, Deploying): nothing is written to a tenant. An admin switches it off to deploy or roll back.';

async function actionState(o: EngineOptions, run: Run, viewer: Viewer | null): Promise<ActionState> {
  const policy = policyOf(o);
  const busy = isBusy(run.id, dataDirOf(o));
  // Say who and where, so a team sharing a folder knows whom to wait for.
  const runningJob = busy ? lastJobFor(o, run.id) : null;
  const busyText = runningJob && runningJob.status === 'running'
    ? `${runningJob.actor} is ${runningJob.step.charAt(0).toLowerCase()}${runningJob.step.slice(1)}${runningJob.host && runningJob.host !== HOST ? ` on ${runningJob.host}` : ''}. Wait for it to finish.`
    : 'Another step is running. Wait for it to finish.';
  const overlaps = overlapsWith(o, run);
  let deployReason: string | null = null;
  // While it runs, its record looks like that of a deploy that stopped.
  const pausedJ = busy && runningJob?.status === 'running' ? null : pausedJournal(run);
  if (busy) deployReason = busyText;
  else if (run.has('deploy.json') && !pausedJ) {
    deployReason = run.has('rollback.json') ? 'This deployment is finished. To deploy the same objects again, make a new one.'
      : run.load<{ deploy: { status: string } }>('deploy.json').deploy.status === 'PARTIAL' ? 'This deploy stopped part-way. Roll back what it changed, then plan again.' : 'Already deployed.';
  }
  else if (run.has('withdrawn.json')) deployReason = 'This deployment was withdrawn. Plan it again as a new one.';
  else if (pausedJ && Date.now() > resumeByOf(pausedJ).getTime()) deployReason = `Paused more than ${resumeLimitHours()} hours ago. Roll back, then plan again.`;
  else if (!viewer) deployReason = 'Sign in first.';
  else if (replanningReason(run.load<Plan>('plan.json'))) deployReason = replanningReason(run.load<Plan>('plan.json'));
  // One already part-way goes on: what waits for it is held, not the other way round.
  else if (!pausedJ && overlapHold(overlaps)) deployReason = overlapHold(overlaps);
  else {
    const plan = run.load<Plan>('plan.json');
    const problems = checkApply(policy, plan, run.load<Approval[]>('approvals.json', []), viewer.name, bundleHashOf(run));
    if (plan.previousRun) {
      const prev = previousState(o, plan.previousRun);
      if (prev.problem) problems.unshift(`Deployment path: ${prev.problem}`);
    }
    if (problems.length) deployReason = problems[0];
    else {
      const r = await checkRole(policy, 'deployers', viewer, client(o, 'target'));
      if (!r.allowed) deployReason = r.reason ?? 'You are not a deployer.';
      else deployReason = await typeRightProblem(policy, keysOfPlan(run), viewer, client(o, 'target'));
    }
  }
  let rollbackReason: string | null = null, some = false;
  if (busy) rollbackReason = busyText;
  // A deploy that failed part-way has a journal but no deploy record: what it wrote can still be rolled back.
  else if (!run.has('deploy.json') && !run.has('deploy-journal.json')) rollbackReason = 'Nothing deployed yet.';
  else if (run.has('rollback.json')) rollbackReason = 'Already rolled back.';
  else if (copiesRemoved(run.dir)) rollbackReason = copiesRemoved(run.dir);
  else if (!viewer) rollbackReason = 'Sign in first.';
  else {
    const r = await checkRole(policy, 'deployers', viewer, client(o, 'target'));
    if (!r.allowed) rollbackReason = r.reason ?? 'You are not a deployer.';
    else rollbackReason = await typeRightProblem(policy, keysOfPlan(run), viewer, client(o, 'target'));
    // A newer deployment of one object holds a rollback of all of them, not that of the others.
    some = !rollbackReason && !pausedJ && run.load<{ deploy: { status: string } } | null>('deploy.json', null)?.deploy.status === 'COMPLETE' && keysOf(planLeft(run)).length > 1;
    rollbackReason ??= rollbackHeldReason(overlaps);
  }
  // Planned deletes and attached files sit in adds too, but the deployment didn't add them: rollback can't remove them.
  // Nor is a connector rule there that SailPoint still holds, or refused, nor what a deploy that stopped never got to.
  const notWritten = new Set(run.has('deploy.json') ? [...(run.load<string[] | null>('never-reached.json', null) ?? []), ...stillHeld(run).map((h) => h.key), ...rulesNotLive(run).filter((r) => r.state !== 'missing').map((r) => r.key)] : []);
  const addedObjects = [
    ...(planLeft(run).adds ?? []).filter((k) => !PSEUDO_TYPES.has(k.split('::')[0]) && !notWritten.has(k)).map((key) => ({ key, warning: deleteWarning(key) })),
    // Connector files it put on sources that were there: taken off again.
    ...(run.has('deploy.json') || run.has('deploy-journal.json') ? connectorFilesSent(run) : []).filter((f) => !f.replaced).map((f) => ({ key: f.key, warning: null })),
    // Custom connectors the deploy created: deleting one also removes its versions.
    ...run.load<{ alias: string }[]>('connectors-created.json', []).map((c) => ({ key: `CUSTOM_CONNECTOR::${c.alias}`, warning: 'Deleting a custom connector also removes its versions; sources that use it stop working.' })),
    // Launchers the deploy created for new interactive workflows.
    ...run.load<{ name: string }[]>('launchers-created.json', []).map((l) => ({ key: `LAUNCHER::${l.name}`, warning: null })),
    ...run.load<string[]>('attributes-created.json', []).map((n) => ({ key: `IDENTITY_OBJECT_CONFIG::${n}`, warning: 'SailPoint deletes an identity attribute only when no identity profile fills it.' })),
  ];
  const paused = pausedJ ? {
    since: pausedJ.firstPausedAt ?? pausedJ.startedAt, reason: pausedJ.pause?.reason ?? 'unavailable', message: pausedJ.pause?.message ?? '',
    until: pausedJ.pause?.until ?? null, resumeBy: resumeByOf(pausedJ).toISOString(),
    written: writtenBefore(pausedJ), ...(pausedJ.writing ? { partly: pausedJ.writing.key } : {}),
    resumes: resumeTimers.has(`${run.id}:deploy`),
    ...(pausedJ.importing && !pausedJ.importing.stillRunning ? { importing: pausedJ.importing.keys.length } : {}),
  } : null;
  // Fixing and withdrawing: for the author or an admin, until something has been deployed.
  let changeReason: string | null = null;
  if (busy) changeReason = busyText;
  else if (run.has('deploy.json')) changeReason = 'Already deployed: roll back instead.';
  else if (run.has('withdrawn.json')) changeReason = 'This deployment was withdrawn. Plan it again as a new one.';
  else if (!viewer) changeReason = 'Sign in first.';
  else if (!(await isAuthorOrAdmin(o, run, viewer))) changeReason = 'Only the author or an admin can change this deployment.';
  const held = run.has('deploy.json') ? stillHeld(run) : [];
  let heldReason: string | null = null;
  if (!held.length) heldReason = 'Nothing is held back.';
  else if (busy) heldReason = busyText;
  else if (run.has('rollback.json')) heldReason = 'Rolled back. Plan again instead.';
  else if (!viewer) heldReason = 'Sign in first.';
  else {
    const r = await checkRole(policy, 'deployers', viewer, client(o, 'target'));
    if (!r.allowed) heldReason = r.reason ?? 'You are not a deployer.';
    else {
      const problems = checkApply(policy, run.load<Plan>('plan.json'), run.load<Approval[]>('approvals.json', []), viewer.name, bundleHashOf(run));
      if (problems.length) heldReason = problems[0];
    }
  }
  const leftToDelete = rollbackOf(run)?.manualCleanup ?? [];
  let cleanupReason: string | null = null;
  if (!leftToDelete.length) cleanupReason = 'Nothing is left to delete.';
  else if (busy) cleanupReason = busyText;
  else if (!viewer) cleanupReason = 'Sign in first.';
  else {
    const r = await checkRole(policy, 'deployers', viewer, client(o, 'target'));
    if (!r.allowed) cleanupReason = r.reason ?? 'You are not a deployer.';
  }
  // One place only: also for a plan made before the setting. A deploy that stopped part-way may still be finished.
  if (!deployReason && !paused) deployReason = sourceRefused(policy, !!run.load<Plan>('plan.json').git);
  const link = pipelineOf(run);
  if (link) {
    // Its own state, or that another deployment goes first, is still worth saying.
    if (!run.has('deploy.json') && !run.has('withdrawn.json') && !(overlaps.length && deployReason?.startsWith('Held'))) deployReason = pipelineRuns(link);
    deployReason ??= pipelineRuns(link);
    rollbackReason = run.has('rollback.json') ? 'Already rolled back.' : pipelineRuns(link);
    cleanupReason = pipelineRuns(link);
    heldReason = pipelineRuns(link);
  }
  // Read-only mode: nothing is written to a tenant, whoever asks.
  if (policy.read_only && !link) {
    deployReason = READ_ONLY;
    rollbackReason = READ_ONLY;
    cleanupReason = READ_ONLY;
    heldReason = READ_ONLY;
  }
  return {
    offPlan: deployReason === null && !run.has('deploy.json') && !run.has('deploy-journal.json') ? offPlan(run.load<Plan>('plan.json').plannedFor, new Date()) : null,
    canDeploy: deployReason === null, cannotDeployReason: deployReason, canRollback: rollbackReason === null, canRollbackSome: some && !run.has(PIPELINE_FILE), canVerify: !cannotVerify(o, run) && !run.has(PIPELINE_FILE) && !!viewer && (await checkRole(policy, 'deployers', viewer, client(o, 'target'))).allowed, cannotRollbackReason: rollbackReason, busy, addedObjects, paused, overlaps,
    leftToDelete, goesOnDeleting: resumeTimers.has(`${run.id}:cleanup`), canRetryCleanup: cleanupReason === null, cannotRetryCleanupReason: leftToDelete.length ? cleanupReason : null,
    secretsNotSet: pipelineOf(run) || run.has('deploy.json') && !pausedJournal(run) ? [] : ((q) => secretsNotSet(q.coverage, q.target, q.stage ?? ''))(run.load<Plan>('plan.json')), heldBack: held, canDeployHeldBack: heldReason === null, cannotDeployHeldBackReason: held.length ? heldReason : null,
    canChange: changeReason === null, cannotChangeReason: changeReason,
    withdrawn: run.has('withdrawn.json') ? run.load<Withdrawal>('withdrawn.json') : null,
  };
}

function lastJobFor(o: EngineOptions, runId: string): JobRecord | null {
  const dir = join(dataDirOf(o), 'jobs');
  if (!existsSync(dir)) return null;
  let best: JobRecord | null = null;
  for (const f of readdirSync(dir)) {
    try {
      const j = JSON.parse(readText(join(dir, f))) as JobRecord;
      if (j.runId === runId && (!best || j.startedAt > best.startedAt)) best = getJob(dataDirOf(o), j.id) ?? j;
    } catch {
      /* skip unreadable job files */
    }
  }
  return best;
}

/** The plan of a deployment that has no page yet: still being made, or it failed. Null: nobody ever planned it here. */
export function planningOf(o: EngineOptions, viewer: Viewer | null, id: string): JobRecord | null {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const dir = join(dataDirOf(o), 'jobs');
  if (openRun(o, id) || !existsSync(dir)) return null;
  const its = readdirSync(dir).flatMap((f) => { try { const j = JSON.parse(readText(join(dir, f))) as JobRecord; return j.kind === 'plan' && j.runId === id ? [j] : []; } catch { return []; } });
  const last = its.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  // Through the usual reading, which notices a computer that stopped in the middle.
  return last ? getJob(dataDirOf(o), last.id) ?? last : null;
}

/** The people behind the plan's numbers, by name, as they were when it was made. */
export function peopleOf(o: EngineOptions, viewer: Viewer | null, id: string): PeopleGroup[] {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const all = mustRun(o, id).load<PeopleGroup[]>(PEOPLE_FILE, []);
  return (Array.isArray(all) ? all : []).filter((g) => typeof g?.key === 'string' && Array.isArray(g.people));
}

export async function getDeployment(o: EngineOptions, id: string, viewer: Viewer | null): Promise<DeploymentDetail> {
  const run = mustRun(o, id);
  const p = run.load<Plan>('plan.json');
  let ts: TicketStatus | null = null;
  let ticketError: string | null = null;
  try {
    if (!run.has(PIPELINE_FILE)) ts = await ticketStatus(policyOf(o), p.ticket);
  } catch (e) {
    ticketError = (e as Error).message;
  }
  const policy = policyOf(o), tool = pipelineOf(run)?.tool, events = run.events();
  const names = await fullNames(client(o, 'target'), [viewer?.name, p.author, ...(p.writers ?? []), p.checked?.by, ...run.load<Approval[]>('approvals.json', []).map((a) => a.approver), ...events.map((e) => e.actor), ...stepsAfter(run).flatMap((x) => [x.by, x.person, x.done?.by]),
    ...levelsOf(policy, p).flatMap((l) => l.users), ...policy.roles.deployers.users.slice(0, 5)]);
  const approval = await approvalState(o, run, viewer);
  return {
    names, after: stepsNow(run, p), recheck: ((r) => (r && r.bundleHash === p.bundleHash && r.planned === p.created ? { ...r, line: recheckLine(r) } : null))(run.load<Recheck | null>(RECHECK_FILE, null)),
    ...summary(run, dataDirOf(o), policyOf(o)),
    plan: p,
    points: points(p, approval.planBlockers),
    inBrief: inBrief(p, p.author, tenantWord(p.target), { approvals: approvalsOf(run, policy, dataDirOf(o)), names, policy, tool, steps: stepsNow(run, p) }),
    approvals: run.load<Approval[]>('approvals.json', []),
    approval,
    actions: await actionState(o, run, viewer),
    leftForLater: run.load<LeftForLater[]>('left-for-later.json', []),
    rulesNotLive: run.has('deploy.json') && !run.has('rollback.json') ? rulesNotLive(run).map((r) => ({ key: r.key, state: r.state, text: ruleStateText(r, p.target), checkedAt: r.checkedAt })) : [],
    ticketStatus: ts, ticketError,
    deploy: run.load('deploy.json', null as unknown),
    verify: withWhy(run.load<VerifyResult | null>('verify.json', null)),
    rollback: withLines(rollbackOf(run), p.adds) as unknown,
    rolledBackParts: partsInWords(run),
    events,
    activityProblem: run.activityProblem(),
    rollbackPoint: run.has('target-before.json') && !run.has(PIPELINE_FILE) ? { takenAt: statSync(join(run.dir, 'target-before.json')).mtime.toISOString() } : null,
    lastJob: lastJobFor(o, run.id),
    watch: run.load<WatchState | null>('watch.json', null),
    evidence: run.load<EvidenceRecord[]>('evidence.json', []),
    evidenceStores: evidenceConfigured(policyOf(o)),
    evidenceChanged: run.has('evidence-manifest.json') ? checkManifest(run).filter((f) => !f.startsWith('audit.jsonl') && !f.startsWith('report.html')) : [],
    nextStage: nextStageOf(o, run, p),
    laterStages: listDeployments(o).filter((x) => openRun(o, x.id)?.load<Plan>('plan.json').previousRun === run.id).map((x) => ({ id: x.id, stage: x.stage, status: x.status })),
  };
}

function nextStageOf(o: EngineOptions, run: Run, p: Plan): DeploymentDetail['nextStage'] {
  // A new name is for one tenant.
  if (p.rename) return null;
  if (run.has(PIPELINE_FILE)) return null;
  const list = stages(o);
  const i = list.findIndex((x) => x.name === (p.stage ?? 'target'));
  if (i < 0 || i === list.length - 1) return null;
  const next = list[i + 1];
  const st = previousState(o, run.id);
  // One live continuation per stage: a rejected or rolled-back one can be replaced.
  const live = existsSync(o.runsDir) ? readdirSync(o.runsDir).map((d) => openRun(o, d)).find((r) => {
    if (!r || r.id === run.id || r.load<Plan>('plan.json').previousRun !== run.id || r.has('rollback.json')) return false;
    return !r.load<Approval[]>('approvals.json', []).some((a) => a.decision === 'reject');
  }) : undefined;
  const problem = live ? `Already continued in ${next.name} as ${live.id}.` : st.problem;
  return { name: next.name, tenant: stageClient(next)?.tenantName ?? null, canDeployNext: problem === null, ...(problem && !live && !run.has('rollback.json') && (!run.has('deploy.json') || !run.has('verify.json')) ? { waits: true } : {}), reason: problem };
}

/** One deployment waiting for approval, with what an approver reads before deciding. */
export interface ApprovalItem {
  /** The tool that makes it, for a deployment of a pipeline. */
  tool: string | null;
  /** Another deployment changes the same objects: why this one can't be deployed yet. */
  held: string | null;
  id: string;
  ticket: string;
  title: string;
  author: string;
  target: string;
  production: boolean;
  names: Record<string, string>;
  stage: string;
  /** When it was planned. Sent back with the decision, so a plan made again since can't be decided unread. */
  planned: string;
  risk: Plan['risk'] | null;
  adds: string[];
  modifies: { key: string; fields: string[] }[];
  deletes: string[];
  gained: number;
  lost: number;
  /** What the approver acknowledges, worst first. */
  points: { weight: Weight; text: string }[];
  inBrief: InBrief;
  requirements: { name: string; have: number; count: number }[];
  /** Null when this person may decide it now; otherwise why not. */
  notYours: string | null;
  /** Set when it can only be decided on its own page, and why. */
  openFirst: string | null;
}

/** Everything waiting for approval: what this person can decide first, oldest first. */
export async function approvalQueue(o: EngineOptions, viewer: Viewer | null): Promise<ApprovalItem[]> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const out: ApprovalItem[] = [], policy = policyOf(o), waiting = listDeployments(o);
  const names = await fullNames(client(o, 'target'), [viewer.name, ...waiting.slice(0, 300).flatMap((s) => [s.author, ...s.approvedBy])]);
  for (const s of waiting.filter((x) => x.status === 'Waiting for approval' && x.pipeline?.approveIn !== 'pipeline')) {
    const run = openRun(o, s.id);
    if (!run) continue;
    const p = run.load<Plan>('plan.json');
    const state = await approvalState(o, run, viewer);
    const deletes = p.adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice('DELETE::'.length));
    const access = p.analysis?.access ?? [];
    out.push({
      id: s.id, ticket: p.ticket, title: p.title || p.ticket || s.id, author: p.author, target: tenantWord(p.target), stage: s.stage, planned: p.created,
      risk: p.risk ?? null, adds: p.adds.filter((k) => !k.startsWith('DELETE::')), deletes,
      modifies: Object.entries(p.modifies).map(([key, changes]) => ({ key, fields: [...new Set(changes.map((c) => c.path))] })),
      gained: access.reduce((n, r) => n + (r.gained ?? 0), 0), lost: access.reduce((n, r) => n + (r.lost ?? 0), 0),
      points: points(p, []).map((x) => ({ weight: x.weight, text: said(x) })), inBrief: inBrief(p, p.author, tenantWord(p.target), { approvals: approvalsOf(run, policy, dataDirOf(o)), names, policy, tool: s.pipeline?.tool, steps: stepsNow(run, p) }), production: isProduction(policy, p), names,
      requirements: (state.requirements ?? []).map((r) => ({ name: r.name, have: r.have?.length ?? 0, count: r.count, ...(r.level ? { level: r.level } : {}) })),
      held: s.held,
      tool: s.pipeline?.tool ?? null,
      notYours: state.cannotDecideReason ?? state.approvalNotNeeded,
      openFirst: deletes.length ? `This deployment deletes ${deletes.length} object${deletes.length === 1 ? '' : 's'}, so it can't be approved together with others. Open it to see what is deleted, and approve it there.` : null,
    });
  }
  return out.sort((a, b) => Number(!!a.notYours) - Number(!!b.notYours) || a.planned.localeCompare(b.planned));
}

/** When the last deployment to this target was made. */
const lastDeployedAt = (o: EngineOptions, stage: string): string | null => listDeployments(o).filter((x) => x.deployedAt && (x.stage || 'target') === stage).map((x) => x.deployedAt!).sort().at(-1) ?? null;

/** What the tenant says about a step: done, or not yet. Null: the app can't read it, so whoever did it is believed. */
async function stepSeen(o: EngineOptions, run: Run, ref: string): Promise<{ done: boolean | null; text: string }> {
  const p = run.load<Plan>('plan.json'), x = points(p, []).find((y) => y.ref === ref && GROUP.test(y.id ?? '')), c = runTarget(o, p);
  if (!x) return { done: null, text: '' };
  const name = x.key!.split('::').slice(1).join('::'), at = () => moment(now());
  clearGroupCache();
  try {
    const now2 = await groupMembers(c, name), n = now2.length, people = stepsAfter(run).find((y) => y.ref === ref)?.people ?? [];
    if (people.length) {
      const has = (v: string) => !!v && now2.some((m) => [m.email, m.name].some((z) => z?.toLowerCase() === v.toLowerCase())), gone = people.filter((m) => !(m.email ? has(m.email) : has(m.name)));
      const few = (l: typeof people) => `${l.slice(0, 5).map((m) => m.name || m.email).join(', ')}${l.length > 5 ? ` and ${l.length - 5} more` : ''}`;
      return { done: !gone.length, text: gone.length ? `Still missing in ${name}: ${few(gone)}. ${people.length - gone.length} of ${people.length} ${people.length === 1 ? 'is' : 'are'} there, found by email address. Read ${at()}.` : `${people.length === 1 ? `${few(people)} is` : `All ${people.length} people are`} in ${name}, found by email address. Read ${at()}.` };
    }
    return { done: n > 0, text: `${name} has ${n} ${n === 1 ? 'member' : 'members'} in ${c.tenantName}. Read ${at()}.` };
  } catch (e) {
    if (/^Governance group .* not found in /.test((e as Error).message)) return { done: false, text: `${name} is not in ${c.tenantName}. Read ${at()}.` };
    return { done: null, text: `The app could not read ${name} in ${c.tenantName}: ${(e as Error).message.slice(0, 200)}` };
  }
}

/** Steps the app can see for itself are looked at every quarter of an hour, and closed when the tenant says so. */
async function lookAtSteps(o: EngineOptions, run: Run, at: Date): Promise<void> {
  for (const s of stepsAfter(run).filter((x) => !x.done && (!x.seen || at.getTime() - Date.parse(x.seen.at) >= 15 * 60_000))) await keepStep(o, run, s.ref, null, await stepSeen(o, run, s.ref));
}

async function keepStep(o: EngineOptions, run: Run, ref: string, who: string | null, seen: { done: boolean | null; text: string }): Promise<void> {
  let last = false;
  await withLock(dataDirOf(o), `decide-${run.id}`, `Deployment ${run.id}`, async () => {
    const l = stepsAfter(run), x = l.find((y) => y.ref === ref);
    if (!x) throw new EngineError('This step is no longer there.', 404);
    if (x.done) return;
    if (seen.text) x.seen = { at: now(), text: seen.text };
    if (who) x.claimed = { by: who, at: now() };
    if (seen.done || (who && seen.done === null)) { x.done = { by: x.claimed?.by ?? 'The app', at: now(), ...(seen.text ? { checked: seen.text } : {}) }; run.audit('step-done', x.done.by, { step: x.text, ...(seen.text ? { checked: seen.text } : {}) }); }
    else if (who) run.audit('step-not-done', who, { step: x.text, checked: seen.text });
    run.save(AFTER_FILE, l);
    last = l.every((y) => y.done);
    run.save('report.html', render(run));
  });
  if (last && run.load<VerifyResult | null>('verify.json', null)?.passed && !run.has('rollback.json')) await finishTicket(run, policyOf(o), who ?? 'The app', true);
}

/** Steps whose point is gone from a plan made again are left out; once deployed they all stay. */
function stepsNow(run: Run, p: Plan): AfterStep[] {
  const l = stepsAfter(run);
  if (!l.length || run.has('deploy.json')) return l;
  const refs = new Set(points(p, []).map((x) => x.ref));
  return l.filter((x) => refs.has(x.ref));
}

/** A date as it was typed, or nothing. */
const dayOf = (v: unknown): string | undefined => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };

/** Sets, changes or takes away the day a deployment is planned for. Its plan and its approvals stay as they are. */
export async function setPlannedFor(o: EngineOptions, id: string, viewer: Viewer | null, at: string): Promise<DeploymentDetail> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const run = mustRun(o, id);
  if (!(await isAuthorOrAdmin(o, run, viewer)) && !(await checkRole(policyOf(o), 'deployers', viewer, client(o, 'target'))).allowed) throw new EngineError('The person who made this change or a deployer sets the date.', 403);
  if (at && !dayOf(at)) throw new EngineError("This isn't a date.", 400);
  await withLock(dataDirOf(o), `decide-${run.id}`, `Deployment ${run.id}`, async () => {
    if (run.has('deploy.json')) throw new EngineError('It is deployed already.', 409);
    const p = run.load<Plan>('plan.json');
    if (at) p.plannedFor = dayOf(at); else delete p.plannedFor;
    run.save('plan.json', p);
    run.audit('planned-for', viewer.name, { at: p.plannedFor ?? 'no date' });
  });
  return getDeployment(o, id, viewer);
}

/** What the developer sends with the check: a note for each point that needs attention, and the steps planned for after the deployment. */
export interface Checked { seen?: string; notes?: Record<string, unknown>; steps?: unknown[] }

/** Who belongs in each new group: as the developer wrote it, or everybody who is in it in the sandbox. */
async function stepPeople(o: EngineOptions, run: Run, steps: unknown[]): Promise<Map<string, { name: string; email: string }[]>> {
  const out = new Map<string, { name: string; email: string }[]>(), p = run.load<Plan>('plan.json'), source = client(o, 'source');
  for (const s of steps.slice(0, 50)) {
    const ref = typeof s === 'string' ? s : String((s as any)?.ref ?? ''), given = Array.isArray((s as any)?.people) ? (s as any).people.map((x: unknown) => String(x ?? '').trim().slice(0, 200)).filter(Boolean).slice(0, 500) as string[] : null;
    const x = points(p, []).find((y) => y.ref === ref && GROUP.test(y.id ?? ''));
    if (!x) continue;
    const group = (p.renamed?.find((r) => r.to === x.key)?.key ?? x.key!).split('::').slice(1).join('::'), members = source ? await groupMembers(source, group).catch(() => [] as Member[]) : [];
    const all = members.map((m) => ({ name: m.name ?? '', email: m.email ?? '' })).filter((m) => m.name || m.email);
    out.set(ref, given ? [...new Set(given.map((g) => g.toLowerCase()))].map((g) => all.find((m) => m.email.toLowerCase() === g || m.name.toLowerCase() === g) ?? { name: '', email: given.find((y) => y.toLowerCase() === g)! }) : all.slice(0, 500));
  }
  return out;
}

/** "I checked these, send for approval": only now do the approvers hear of it. */
export async function sendForApproval(o: EngineOptions, id: string, viewer: Viewer | null, body: Checked = {}): Promise<DeploymentDetail> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const run = mustRun(o, id), policy = policyOf(o), seen = String(body.seen ?? '');
  if (!(await isAuthorOrAdmin(o, run, viewer))) throw new EngineError('The person who made this change has to check it.', 403);
  const who = await stepPeople(o, run, Array.isArray(body.steps) ? body.steps : []);
  const p = await withLock(dataDirOf(o), `decide-${run.id}`, `Deployment ${run.id}`, async () => {
    const plan = mustRun(o, id).load<Plan>('plan.json'), state = await approvalState(o, run, viewer);
    if (seen && plan.created !== seen) throw new EngineError('This was planned again after you opened the page. Read the new plan, then send it.', 409);
    if (!state.check?.open) throw new EngineError('There is nothing left to check here.', 409);
    if (!state.check.mine) throw new EngineError('This plan needs fixing first.', 409);
    const breaks = points(plan, []).filter((x) => x.weight === 'break'), given = notesOf({ author: viewer.name, notes: (body.notes && typeof body.notes === 'object' ? body.notes : {}) as Record<string, string> });
    const without = breaks.filter((x) => (given.get(x.ref!)?.text.length ?? 0) < 3);
    if (without.length) throw new EngineError(`Write a short note for ${without.length === breaks.length ? 'each point' : without.length === 1 ? 'the point that has none yet' : `the ${without.length} points that have none yet`}: what you did about it, or why it is fine. The approvers read it.`, 400);
    plan.checked = { code: plan.toCheck!.code, by: viewer.name, at: now(), notes: Object.fromEntries(breaks.map((x) => [x.ref!, given.get(x.ref!)!.text])) };
    const wanted = new Map((Array.isArray(body.steps) ? body.steps : []).map((x: any) => (typeof x === 'string' ? [x, ''] as const : [String(x?.ref ?? ''), String(x?.person ?? '').trim().slice(0, 200)] as const))), steps = breaks.filter((x) => wanted.has(x.ref!) && stepFor(x, plan.target));
    run.save(AFTER_FILE, steps.map((x): AfterStep => { const people = who.get(x.ref!) ?? []; return { ref: x.ref!, text: `${stepFor(x, plan.target)!.slice(0, -1)}${people.length ? `: ${people.length > 6 ? `${people.length} people` : people.map((m) => m.name || m.email).join(', ')}` : ''}.`, by: viewer.name, person: wanted.get(x.ref!) || viewer.name, at: now(), ...(people.length ? { people } : {}) }; }));
    run.save('plan.json', plan);
    run.audit('checked', viewer.name, { points: plan.toCheck!.count, notes: plan.checked.notes, ...(steps.length ? { stepsAfter: steps.length } : {}) });
    return plan;
  });
  await askForApproval(run, policy, client(o, 'target'), p);
  run.save('report.html', render(run));
  return getDeployment(o, id, viewer);
}

const GROUP = /^members:GOVERNANCE_GROUP::/;
/** What can be done about a point only after the deployment. */
const stepFor = (x: Point, tenant: string): string | null => (GROUP.test(x.id ?? '') ? `Add the members to the governance group ${x.key!.split('::').slice(1).join('::')} in ${tenant}.` : null);

/** Who is in a new governance group in the source tenant, and which of them the target knows: for whoever adds the members there. */
export async function groupInSource(o: EngineOptions, id: string, viewer: Viewer | null, ref: string): Promise<{ group: string; tenant: string; target: string; total: number; members: { name: string; email: string; there: boolean | null }[] }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const run = mustRun(o, id), p = run.load<Plan>('plan.json'), x = points(p, []).find((y) => y.ref === ref && GROUP.test(y.id ?? ''));
  const may = await isAuthorOrAdmin(o, run, viewer) || (await checkRole(policyOf(o), 'deployers', viewer, client(o, 'target'))).allowed;
  if (!may) throw new EngineError('The members are shown to the person who made this change and to deployers.', 403);
  if (!x) throw new EngineError('This point is not in the plan any more.', 404);
  const source = client(o, 'source'), there = runTarget(o, p);
  if (!source) throw new EngineError('No source tenant is connected, so its members can not be read.', 409);
  const group = (p.renamed?.find((r) => r.to === x.key)?.key ?? x.key!).split('::').slice(1).join('::');
  let members: Member[];
  try { members = await groupMembers(source, group); } catch (e) { throw new EngineError((e as Error).message, 409); }
  const shown = members.slice(0, 200), known = await mailsThere(there, shown.map((m) => m.email)).catch(() => null);
  return { group, tenant: source.tenantName, target: p.target, total: members.length, members: shown.map((m) => ({ email: m.email ?? '', name: m.name || m.email || '', there: known && m.email ? known.has(m.email.toLowerCase()) : null })) };
}

/** A step after the deployment is done. */
export async function stepDone(o: EngineOptions, id: string, viewer: Viewer | null, ref: string): Promise<DeploymentDetail> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const run = mustRun(o, id);
  if (!(await isAuthorOrAdmin(o, run, viewer)) && !(await checkRole(policyOf(o), 'deployers', viewer, client(o, 'target'))).allowed) throw new EngineError('The person who made this change or a deployer marks a step as done.', 403);
  if (!run.has('deploy.json')) throw new EngineError('This step comes after the deployment.', 409);
  if (!stepsAfter(run).some((x) => x.ref === ref)) throw new EngineError('This step is no longer there.', 404);
  await keepStep(o, run, ref, viewer.name, await stepSeen(o, run, ref));
  return getDeployment(o, id, viewer);
}

export async function decide(o: EngineOptions, id: string, viewer: Viewer | null, decision: string, comment = '', seen = ''): Promise<DeploymentDetail> {
  const run = mustRun(o, id);
  // What was read is what is decided: a plan made again since then has to be read again.
  const asSeen = () => {
    if (seen && mustRun(o, id).load<Plan>('plan.json').created !== seen) throw new EngineError('This was planned again after you opened the page. Read the new plan, then decide.', 409);
  };
  if (!viewer) throw new EngineError('Sign in to approve.', 401);
  if (decision !== 'approve' && decision !== 'reject' && decision !== 'changes') throw new EngineError('decision must be approve, reject or changes', 400);
  asSeen();
  if (decision === 'changes' && !comment.trim()) throw new EngineError('Say what has to be changed, so the author can do it.', 400);
  if (decision === 'reject' && !comment.trim()) throw new EngineError('Say why you are rejecting it, so the author knows what to fix.', 400);
  const state = await approvalState(o, run, viewer);
  if (!state.canDecide) throw new EngineError(state.cannotDecideReason ?? 'Not allowed.', 409);
  const policy = policyOf(o);
  const inGroups = await viewerGroups(requirementGroups(policy), viewer, client(o, 'target'));
  // One decision at a time per deployment, across computers sharing the data folder.
  const alone = <T>(fn: () => Promise<T> | T) => withLock(dataDirOf(o), `decide-${run.id}`, `Deployment ${run.id}`, fn);
  const tell = await alone(async () => {
    asSeen();
    const fresh = await approvalState(o, mustRun(o, id), viewer);
    if (!fresh.canDecide) throw new EngineError(fresh.cannotDecideReason ?? 'Not allowed.', 409);
    if (decision === 'approve' && fresh.approvalNotNeeded) throw new EngineError(fresh.approvalNotNeeded, 409);
    return decisionOn(run, policy, client(o, 'target'), viewer.name, decision === 'approve' ? 'approve' : 'reject', comment.slice(0, 2000), inGroups, decision === 'changes', viewer.identityId ?? '', fresh.requirements.find((r) => r.level === fresh.level) ?? null, approvalsOf(run, policy, dataDirOf(o))).tell;
  });
  // Only what is written to the activity takes a turn again, never the sending.
  await tell((entry) => alone(entry).catch(() => entry()));
  return getDeployment(o, id, viewer);
}

export function reportHtml(o: EngineOptions, id: string): string {
  return render(mustRun(o, id));
}

export function jobStatus(o: EngineOptions, id: string): JobRecord {
  const j = getJob(dataDirOf(o), id);
  if (!j) throw new EngineError('Not found', 404);
  return j;
}

// -------------------------------------------------------------------- new deployment: compare

export interface ScanObject {
  key: string;
  type: string;
  name: string;
  /** Its name in the target, when that is another one. */
  as?: string;
  status: 'new' | 'changed' | 'same';
  changedFields: number;
  /** This many objects share the type and name, so none of them can be chosen (see sharedNames). */
  shared?: number;
}
export interface ScanResult {
  at: string;
  by: string;
  source: string;
  /** Set when the comparison is with files in Git. */
  git?: GitOrigin;
  target: string;
  objects: ScanObject[];
  /** What the sandbox has, the target lacks and this app doesn't move. */
  notMoved?: NotMoved[];
  onlyInTarget: number;
  /** Objects only in the target: whether this app can delete one as a planned change, and why not. */
  targetOnly?: { key: string; type: string; name: string; deletable: boolean; needs?: 'deletes' | 'retire'; reason: string }[];
}

/** The last comparison with the sandbox, and beside it the last one with Git. */
const scanDir = (o: EngineOptions, git = false) => join(dataDirOf(o), git ? 'scan-git' : 'scan');

export function getScan(o: EngineOptions, git = false): ScanResult | null {
  const f = join(scanDir(o, git), 'result.json');
  const s = existsSync(f) ? (JSON.parse(readText(f)) as ScanResult) : null;
  if (!s) return null;
  // Made before the connections or the deployment path were changed: a list of other tenants says nothing about these.
  const source = client(o, 'source')?.tenantName;
  const target = stageClient(firstStage(o, git))?.tenantName;
  const other = (was: string, now?: string) => !!was && !!now && !sameTenant(was, now);
  return other(s.target, target) || (!git && other(s.source, source)) ? null : s;
}

/** The object files of the repository in Settings, at one branch, tag or commit. */
async function fromGit(o: EngineOptions, ref: string): Promise<ExportDoc> {
  const x = policyOf(o).extras;
  if (!featureOn(x, 'git_deploy')) throw new EngineError(featureOffText('git_deploy'), 409);
  const access = repoAccess();
  if (!access) throw new EngineError('No Git repository is set. An admin adds its address and access token under Settings, Connections.', 409);
  return readRepository(access, ref || x.git.read_branch, x.git.subfolder, join(dataDirOf(o), 'git-work'), secretNames(dataDirOf(o)),
    (folder, doc) => withRepoFiles(folder, dataDirOf(o), doc));
}

const short = (g: GitOrigin) => `${g.repository.replace(/^https:\/\//, '')} at ${g.commit.slice(0, 8)}`;

export async function startScan(o: EngineOptions, viewer: Viewer | null, from: { git?: boolean; ref?: string } = {}): Promise<JobRecord> {
  const who = await mustHaveRole(o, 'authors', viewer);
  if (from.git) {
    if (!featureOn(policyOf(o).extras, 'git_deploy')) throw new EngineError(featureOffText('git_deploy'), 409);
    if (from.ref) checkRef(from.ref);
  }
  const work = scanWork(o, who.name, from);
  return startJob(dataDirOf(o), 'scan', null, who.name, work);
}

const sandboxOf = (o: EngineOptions): { name: string; baseUrl: string } | null => { const c = client(o, 'source'); return c ? { name: c.tenantName, baseUrl: c.tenant.baseUrl } : null; };
const placeOf = (c: IscClient): { name: string; baseUrl: string } => ({ name: c.tenantName, baseUrl: c.tenant.baseUrl });
/** What the objects are called in a tenant: the rules in Settings, and what was deployed there before. `there`: that tenant, when it has been read. */
function namesFor(o: EngineOptions, policy: Policy, stage: string, tenant: string, there?: ExportDoc): Names {
  if (!featureOn(policy.extras, 'object_names')) return new Names([], [], []);
  return new Names(policy.extras.object_names, pairsFor(dataDirOf(o), tenant), [stage, tenant], there && thereOf(there));
}
/** The same objects under the names of a tenant, and the way from either name to the other. */
function namedFor(from: ExportDoc, names: Names, there?: ExportDoc): { doc: ExportDoc; to: (key: string) => string; back: (key: string) => string } {
  const sources = there ? from.objects.filter((x) => x.self?.type === 'SOURCE').map((x) => String(x.self!.name)) : [];
  // What somebody answered when it was deployed is no difference.
  const technical = (d: ExportDoc): ExportDoc => (there ? asThere(d, there, names, sources).bundle : d);
  if (!names.any) return { doc: technical(from), to: (k) => k, back: (k) => k };
  let applied = applyNames(from, names);
  const known = there ? answeredThere(applied, there) : {};
  if (Object.values(known).includes('yes')) applied = applyNames(from, names, known);
  const out = applied.bundle, to = new Map<string, string>(), back = new Map<string, string>();
  from.objects.forEach((it, i) => { const a = keyOf(it), b = keyOf(out.objects[i]); if (a !== b) { to.set(a, b); back.set(b, a); } });
  return { doc: technical(out), to: (k) => to.get(k) ?? k, back: (k) => back.get(k) ?? k };
}
/** What the chosen objects need, looked for under the names of the target. `keys` are the sandbox's; `added` has the target's. */
function neededBy(doc: ExportDoc, target: ExportDoc, keys: string[], mode: 'required' | 'all', names: Names): { keys: string[]; added: Dependency[] } {
  const n = namedFor(doc, names), r = withDependencies(n.doc, target, keys.map(n.to), mode);
  return { keys: r.keys.map(n.back), added: r.added };
}

/** What a comparison for New deployment does. The checks come at once, the reading when it is started. */
function scanWork(o: EngineOptions, actor: string, from: { git?: boolean; ref?: string }): (step: (s: string) => void) => Promise<object> {
  const src = from.git ? null : needClient(o, 'source');
  // What a deployment would go to: the first tenant of the path, whichever connection that is.
  const st0 = firstStage(o, !!from.git), dst = needStageClient(st0);
  // Reading the policy applies Features, so the types an admin switched on are compared too.
  const policy = policyOf(o);
  const types = undefined;
  // Owners chosen for this target earlier are not differences: the compare uses them as a plan would.
  const owners = featureOn(policy.extras, 'owner_choice') ? readRemembered(dataDirOf(o))[dst.tenantName] ?? [] : [];
  return async (step) => {
    step(src ? `Reading ${src.tenantName}` : 'Reading the Git repository');
    const raw = src ? await exportConfig(src, types, 'iscdm compare (sandbox)') : await fromGit(o, from.ref ?? '');
    const git = originOf(raw);
    // Placeholders become the target's values, as a plan would fill them, so they don't count as differences.
    const sandbox = git ? fillPlaceholders(raw, featureOn(policy.extras, 'tenant_values') ? policy.extras.tenant_values : [], [st0.name, dst.tenantName]).bundle : raw;
    // A source's files and a branding's logos go with it; a finished connector is chosen by itself.
    sandbox.objects = sandbox.objects.filter((it) => !['CONNECTOR_FILE', 'BRANDING_LOGO'].includes(String(it.self?.type)));
    step(`Reading ${dst.tenantName}`);
    // Details of a source that is only in the target go with that source: reading them all takes minutes on a big tenant.
    const first = namesFor(o, policy, st0.name, dst.tenantName), target = await exportConfig(dst, types, 'iscdm compare (target)', undefined, undefined, sandbox.objects.map((x) => first.key(keyOf(x), x.self?.id)));
    step('Comparing');
    // As a plan would write it: this tenant's own values and a free priority are no differences.
    const own = git ? sandbox : applyTenantValues(substitute(sandbox, policy.environments?.[st0.name]?.substitutions ?? policy.environments?.[dst.tenantName]?.substitutions ?? []).bundle, featureOn(policy.extras, 'tenant_values') ? policy.extras.tenant_values : [], [st0.name, dst.tenantName]).bundle;
    const called = namedFor(ownAddress(owners.length ? applyOwners(own, owners).bundle : own, sandboxOf(o), placeOf(dst)).bundle, namesFor(o, policy, st0.name, dst.tenantName, target), target), chosen = called.doc;
    const kept = git ? chosen : ownValues(chosen, target, { keep: true, values: featureOn(policy.extras, 'tenant_values') ? policy.extras.tenant_values : [], tenants: [st0.name, dst.tenantName], applied: [] }).bundle;
    const mine = freePriorities(kept, target, dst.tenantName).bundle;
    const res = compareForDeploy(normalize({ ...mine, objects: asWritten(mine.objects, target.objects, policy.extras.never_copy, dataDirOf(o)) }, undefined, target.objects), normalize({ ...target, objects: await withClusters(dst, mine.objects, target.objects) }, undefined, target.objects));
    const many = new Map<string, number>();
    for (const it of sandbox.objects) many.set(keyOf(it), (many.get(keyOf(it)) ?? 0) + 1);
    const inTarget = new Map<string, number>();
    for (const it of target.objects) inTarget.set(keyOf(it), (inTarget.get(keyOf(it)) ?? 0) + 1);
    const objects: ScanObject[] = [...many.keys()].map((key) => {
      const there = called.to(key), shared = Math.max(many.get(key)!, inTarget.get(there) ?? 0);
      const [type, ...rest] = key.split('::');
      const changed = res.changed[there];
      const sent = type === 'CUSTOM_CONNECTOR' && uploadedFiles(dataDirOf(o), dst.tenantName, `connector ${rest.join('::')}`).connector === sandbox.objects.find((it) => keyOf(it) === key)!.self!.id;
      const st: ScanObject['status'] = sent ? 'same' : res.onlyLeft.includes(there) ? 'new' : changed ? 'changed' : 'same';
      return { ...(there !== key ? { as: there.split('::').slice(1).join('::') } : {}), key, type, name: rest.join('::'), status: st, changedFields: changed?.length ?? 0, ...(shared > 1 ? { shared } : {}) };
    }).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
    const targetOnly = res.onlyRight.map((key) => {
      const [type, ...rest] = key.split('::');
      return { key, type, name: rest.join('::'), deletable: !!deleteFeature(type), ...(deleteFeature(type) ? { needs: deleteFeature(type)! } : {}), reason: deleteFeature(type) ? '' : notDeletedReason(type) };
    });
    const byHand = src ? await notMoved(src, dst, featureOn(policy.extras, 'applications') ? ['APPLICATION'] : []) : [];
    const result: ScanResult = { ...(byHand.length ? { notMoved: byHand } : {}), at: now(), by: actor, source: src ? src.tenantName : short(git!), ...(git ? { git } : {}), target: dst.tenantName, objects, onlyInTarget: res.onlyRight.length, targetOnly };
    const dir = scanDir(o, !!git);
    makeDir(dir);
    // Kept so dependency suggestions on the New deployment page need no further tenant reads.
    writeSealed(dataDirOf(o), join(dir, 'sandbox.json'), sandbox);
    writeSealed(dataDirOf(o), join(dir, 'target.json'), target);
    writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2));
    return { objects: objects.length, new: objects.filter((x) => x.status === 'new').length, changed: objects.filter((x) => x.status === 'changed').length };
  };
}

// ---------------------------------------------------------------------- new deployment: plan

export interface NewDeployment {
  /** What the author answered about names, by the id of the question on the plan. */
  nameAnswers?: Record<string, NameAnswer>;
  /** One object of the stage's tenant gets this name; `keys` is that object. */
  rename?: { key: string; to: string };
  ticket: string;
  title: string;
  keys: string[];
  canaries: string[];
  /** The author's choices for checks the admin hasn't locked. */
  checks?: Partial<Checks>;
  /** Stage to deploy to (default: the first). */
  stage?: string;
  /** Continue a deployment verified in the previous stage, reusing its bundle. */
  previousRun?: string;
  /** When it is to be deployed. Nothing starts by itself. */
  plannedFor?: string;
  /** Add what the chosen objects need: missing ones (required) or also those that differ in the target (all). */
  includeDependencies?: 'required' | 'all' | false;
  /** Fix this existing deployment (not yet deployed) and plan it again under the same ticket. */
  replace?: string;
  /** Connector files and custom connector packages attached for this deployment (see attachFile). */
  attachments?: Attachment[];
  /** Objects to delete in the target (TYPE::name), as planned changes. */
  deletes?: string[];
  /** One earlier version of an object of this tenant, planned again; `run` "baseline": objects changed by hand, as they were before. */
  restore?: { run: string; side: 'before' | 'after' };
  /** People in the target chosen as owners in place of sandbox owners it doesn't have. */
  owners?: OwnerChoice[];
  /** Remember these owner choices for the target tenant (admins only). */
  rememberOwners?: boolean;
  /** The sandbox names of the choices to remember; all of them when not said. */
  rememberFor?: string[];
  /**
   * First deployment in waves: objects taken out of this plan because they wait for something, with what each
   * waits for. Kept with the deployment so the next wave can be planned from the list.
   */
  leftForLater?: LeftForLater[];
  /** Take the objects from the Git repository at this commit, branch or tag; empty: from the sandbox. Left out when planning again: as before. */
  gitRef?: string;
  /** Replace secrets the target's sources already have with the ones the deploy is given. */
  replaceSecrets?: boolean;
  /** Switch workflows the target has on or off, as they are where the objects come from. */
  workflowState?: 'follow' | 'off' | '';
  /** Go without values or passwords the stage asks for, and why. */
  exception?: string;
  /** The sandbox's addresses and accounts in place of the target's own. */
  replaceOwn?: boolean;
}

export interface LeftForLater {
  key: string;
  why: string;
}

function cleanLeftForLater(v: unknown): LeftForLater[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<string>();
  const out: LeftForLater[] = [];
  for (const x of v.slice(0, 20_000)) {
    const key = String((x as LeftForLater)?.key ?? '');
    if (!key.includes('::') || key.length > 300 || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, why: String((x as LeftForLater)?.why ?? '').slice(0, 200) });
  }
  return out;
}

/** Objects the chosen ones need, from the last comparison (no tenant reads). */
export async function dependencies(o: EngineOptions, viewer: Viewer | null, keys: string[], git = false): Promise<DependencyResult & { comparedAt: string | null }> {
  await mustHaveRole(o, 'authors', viewer);
  const sb = join(scanDir(o, git), 'sandbox.json');
  const tg = join(scanDir(o, git), 'target.json');
  if (!existsSync(sb) || !existsSync(tg)) return { required: [], optional: [], unresolved: [], comparedAt: null };
  const clean = [...new Set((keys || []).filter((k) => typeof k === 'string' && k.includes('::')))].slice(0, 20_000);
  const st = firstStage(o, git), target = readSealed<ExportDoc>(dataDirOf(o), tg), n = namedFor(readSealed<ExportDoc>(dataDirOf(o), sb), namesFor(o, policyOf(o), st.name, stageClient(st)?.tenantName ?? '', target));
  const r = findDependencies(n.doc, target, clean.map(n.to)), named = (d: Dependency): Dependency => ({ ...d, key: n.back(d.key), neededBy: d.neededBy.map((x) => ({ ...x, key: n.back(x.key) })) });
  return { ...r, required: r.required.map(named), optional: r.optional.map(named), comparedAt: getScan(o, git)?.at ?? null };
}

/** Keeps only known check names with values of the right kind. */
function cleanChecks(c: unknown): Partial<Checks> {
  const out: Partial<Checks> = {};
  if (!c || typeof c !== 'object') return out;
  const d = policyChecks({ ...loadPolicy(null) });
  for (const k of CHECK_KEYS) {
    const v = (c as any)[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== typeof d[k]) throw new EngineError(`Check ${k} has the wrong kind of value.`, 400);
    (out as any)[k] = typeof v === 'number' ? Math.max(0, Math.min(v, k === 'verify_wait_seconds' ? 3600 : k === 'watch_after_hours' ? 168 : 20)) : v;
  }
  const allowed: Record<string, string[]> = {
    source_checks: ['related', 'all', 'none'], source_check_depth: ['connection', 'deep'], sod: ['test_identities', 'tenant'],
    test_identities: ['manual', 'auto'], on_verify_failure: ['report', 'rollback', 'rollback_delete'],
  };
  for (const [k, vals] of Object.entries(allowed)) {
    const v = (out as any)[k];
    if (v !== undefined && !vals.includes(v)) throw new EngineError(`Check ${k} must be one of: ${vals.join(', ')}.`, 400);
  }
  return out;
}

export interface Estimate {
  checks: Checks;
  locked: (keyof Checks)[];
  refused: string[];
  planSeconds: number;
  deploySeconds: number;
}

/** What the chosen checks would cost, for the New deployment page. */
export function estimate(o: EngineOptions, req: { checks?: Partial<Checks>; objects?: number; canaries?: number }): Estimate {
  const policy = policyOf(o);
  const r = resolveChecks(policy, cleanChecks(req.checks));
  const n = Math.max(1, Number(req.objects) || 1);
  // How long SailPoint takes to hand out a tenant's configuration differs a lot, so the last plans for it say more than a formula.
  const tenant = (() => { try { return stageClient(stages(o)[0])?.tenantName; } catch { return undefined; } })();
  const last = listDeployments(o).filter((d) => d.target === tenant && !d.pipeline).slice(0, 3)
    .map((d) => { try { return Number(openRun(o, d.id)!.load<Plan>('plan.json').tookSeconds) || 0; } catch { return 0; } }).filter((t) => t > 0).sort((a, b) => a - b);
  return {
    checks: r.checks, locked: policy.locked_checks, refused: r.refused,
    planSeconds: Math.max(estimateSeconds(r.checks, n, Math.max(0, Number(req.canaries) || 0)), last[Math.floor(last.length / 2)] ?? 0),
    deploySeconds: estimateDeploySeconds(r.checks, n, Math.max(0, Number(req.canaries) || 0)),
  };
}

function newRunId(o: EngineOptions, ticket: string): string {
  const base = (ticket || 'deployment').replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60) || 'deployment';
  // A folder with no plan.json is a plan that never finished (stopped or failed): reuse its name.
  // Taken by making its folder (which only one computer can do), or by reusing an unfinished one nobody is busy with.
  const take = (id: string): boolean => {
    const dir = join(o.runsDir, id);
    makeDir(o.runsDir);
    try {
      mkdirSync(dir);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      return !existsSync(join(dir, 'plan.json')) && !isBusy(id, dataDirOf(o));
    }
  };
  if (take(base)) return base;
  for (let i = 2; ; i++) if (take(`${base}-${i}`)) return `${base}-${i}`;
}

/** Why Settings doesn't allow a deployment from this place, or null. */
function sourceRefused(policy: Policy, git: boolean): string | null {
  switch (policy.extras.git.deploy_from) {
    case 'pipeline': return 'Settings say deployments are made by the Git pipeline only, so nothing is planned or deployed in this app.';
    case 'git': return git ? null : 'Settings say deployments come from Git only. Choose Git, not the sandbox.';
    case 'sandbox': return git ? 'Settings say deployments come from the sandbox only.' : null;
    default: return null;
  }
}

export async function startPlan(o: EngineOptions, viewer: Viewer | null, req: NewDeployment): Promise<JobRecord & { deploymentId: string }> {
  const who = await mustHaveRole(o, 'authors', viewer);
  mustHaveSpace(o);
  const fixing = req.replace ? mustRun(o, String(req.replace)) : null;
  const dayBefore = fixing?.load<Plan>('plan.json').plannedFor;
  // Whoever wrote it before still did: planned again by a colleague, it isn't theirs to approve.
  const wrote = [fixing, req.previousRun ? mustRun(o, String(req.previousRun)) : null].flatMap((r) => { const p = r?.load<Plan>('plan.json'); return p ? [...(p.writers ?? []), p.author] : []; });
  const writers = [...new Map(wrote.filter((n) => n && n.toLowerCase() !== who.name.toLowerCase()).map((n) => [n.toLowerCase(), n])).values()];
  if (fixing) {
    mustBeOurs(fixing);
    const a = await actionState(o, fixing, viewer);
    if (!a.canChange) throw new EngineError(a.cannotChangeReason ?? "This deployment can't be planned again.", 409);
    req.ticket = fixing.load<Plan>('plan.json').ticket;
    req.stage = req.stage ?? fixing.load<Plan>('plan.json').stage;
    const before = fixing.load<Plan>('plan.json');
    req.gitRef = req.gitRef ?? before.git?.commit;
    // The plan's page names objects as the target does.
    const back = new Map((before.renamed ?? []).map((x) => [x.to, x.key]));
    req.keys = [...new Set((req.keys ?? []).map((k) => back.get(k) ?? k))];
    req.nameAnswers = { ...Object.fromEntries((before.nameQuestions ?? []).flatMap((q) => (q.answer ? [[q.id, q.answer]] : []))), ...(req.nameAnswers ?? {}) };
    req.replaceSecrets = req.replaceSecrets ?? before.replaceSecrets;
    req.workflowState = req.workflowState ?? before.workflowState;
    req.restore = req.restore ?? fixing.load<NewDeployment['restore'] | null>('restore.json', null) ?? undefined;
    req.rename = req.rename ?? fixing.load<NewDeployment['rename'] | null>('rename.json', null) ?? undefined;
    // Planning a later stage again (another owner, say) goes on from the same verified deployment.
    if (before.previousRun && (req.stage ?? '') === (before.stage ?? '')) {
      if (req.keys?.length && (before.requested ?? []).some((k) => !req.keys.includes(k))) {
        throw new EngineError(`${before.stage} takes everything that was verified in the stage before it. To leave an object out, start a new deployment without it.`, 400);
      }
      req.previousRun = req.previousRun ?? before.previousRun;
    }
  }
  const policy = policyOf(o);
  const ticket = (req.ticket || '').trim();
  if (policy.require_ticket && !ticket) throw new EngineError('Enter the change ticket.', 400);
  if (req.rename) { const why = featureOn(policy.extras, 'rename_objects') ? notRenamed(req.rename.key.split('::')[0]) : featureOffText('rename_objects'); if (why) throw new EngineError(why, 409); req.keys = [req.rename.key]; req.gitRef = undefined; req.restore = undefined; }
  const stage = req.rename || req.stage || req.gitRef || req.previousRun || req.restore ? stageNamed(o, req.stage) : firstStage(o);
  const list = stages(o);
  const idx = list.findIndex((x) => x.name === stage.name);
  let previous: ReturnType<typeof previousState> | undefined;
  let prevBundle: ExportDoc | undefined;
  if (req.previousRun) {
    const before = openRun(o, String(req.previousRun));
    if (before) mustBeOurs(before);
    previous = previousState(o, String(req.previousRun));
    if (idx === 0 || previous.stage !== list[idx - 1].name) throw new EngineError(`${req.previousRun} isn't a ${idx > 0 ? list[idx - 1].name : 'previous'}-stage deployment.`, 400);
    const prev = openRun(o, String(req.previousRun))!;
    prevBundle = prev.has('bundle-source.json') ? prev.load<ExportDoc>('bundle-source.json') : prev.load<ExportDoc>('bundle.json');
  } else if (idx > 0 && stage.requires_previous !== false && !req.restore && !req.rename) {
    throw new EngineError(`${stage.name} only accepts deployments verified in ${list[idx - 1].name}. Open that deployment and choose "Deploy to ${stage.name}".`, 400);
  }
  const keys = prevBundle ? prevBundle.objects.map(keyOf) : [...new Set((req.keys || []).filter((k) => typeof k === 'string' && k.includes('::')))];
  if (!keys.length && !cleanDeletes(req.deletes).length && !cleanAttachments(req.attachments).length) throw new EngineError('Choose at least one object to deploy or delete.', 400);
  const chosenCount = keys.length + cleanDeletes(req.deletes).length;
  if (chosenCount > policy.max_objects) throw new EngineError(`Choose at most ${policy.max_objects.toLocaleString('en-US')} objects. ${chosenCount.toLocaleString('en-US')} are chosen.`, 400);
  // Never cut short in silence: what was asked for is planned, or refused with the reason.
  const canaries = [...new Set((req.canaries || []).map((c) => String(c).trim()).filter(Boolean))];
  if (canaries.length > 250) throw new EngineError(`Enter at most 250 test identities. ${canaries.length.toLocaleString('en-US')} are entered.`, 400);
  if ((req.attachments ?? []).length > 50) throw new EngineError(`Attach at most 50 files to a deployment. ${req.attachments!.length} are attached.`, 400);
  const chosen = resolveChecks(policy, cleanChecks(req.checks));
  const inc = req.includeDependencies === 'all' ? 'all' : req.includeDependencies === 'required' ? 'required' : false;
  const again = !req.restore || prevBundle ? null : req.restore.run === BASELINE ? asBefore(o, stage.name, keys) : [earlierVersion(o, req.restore, req.keys?.[0] ?? '', needStageClient(stage).tenantName)];
  const gitRef = prevBundle || again ? '' : String(req.gitRef ?? '').trim();
  if (gitRef) {
    checkRef(gitRef);
    if (!featureOn(policy.extras, 'git_deploy')) throw new EngineError(featureOffText('git_deploy'), 409);
  }
  const refused = sourceRefused(policy, prevBundle ? !!originOf(prevBundle) : !!gitRef);
  if (refused && !again && !req.rename) throw new EngineError(refused, 409);
  if (req.replaceSecrets && !featureOn(policy.extras, 'secret_replace')) throw new EngineError(featureOffText('secret_replace'), 409);
  const src = prevBundle || gitRef || again || req.rename ? null : needClient(o, 'source');
  const dst = needStageClient(stage);
  const subs = policy.environments?.[stage.name]?.substitutions ?? policy.environments?.[dst.tenantName]?.substitutions ?? [];
  const given = cleanOwnerChoices(req.owners);
  if (given.length && !featureOn(policy.extras, 'owner_choice')) throw new EngineError('Choosing owners in the target is switched off. An admin can switch on "Choose owners in the target" under Settings, Features.', 400);
  if (given.length && req.rememberOwners) {
    await mustHaveRole(o, 'admins', viewer);
    // Only the ones chosen now: earlier choices of this deployment were not all meant to be kept.
    const keep = req.rememberFor?.length ? given.filter((c) => req.rememberFor!.includes(c.from)) : given;
    remember(dataDirOf(o), dst.tenantName, keep);
    appendFileSync(join(dataDirOf(o), 'owner-choices.log.jsonl'), JSON.stringify({ at: new Date().toISOString(), by: who.name, remembered: keep, tenant: dst.tenantName }) + '\n');
  }
  const owners = featureOn(policy.extras, 'owner_choice') ? mergeChoices(readRemembered(dataDirOf(o))[dst.tenantName] ?? [], given) : [];
  // Planning again without new files keeps the files attached to the earlier plan.
  const attachments = req.attachments === undefined && fixing ? attachmentsOfRun(fixing) : cleanAttachments(req.attachments);
  const id = fixing ? fixing.id : newRunId(o, list.length > 1 ? `${ticket || 'deployment'}-${stage.name}` : ticket);
  const run = new Run(join(o.runsDir, id));
  if (fixing) {
    // The earlier plan and its approvals are kept in history; approvals don't carry over to the corrected plan.
    const n = archivePlan(run, policyOf(o).keep_earlier_plans ?? 3);
    keepVisibleWhilePlanning(run, n, who.name);
    run.audit('re-planned', who.name, { replaces: `plan ${n}` });
  }
  const later = cleanLeftForLater(req.leftForLater);
  if (later) {
    // Objects planned now are no longer waiting.
    const waiting = later.filter((x) => !keys.includes(x.key));
    run.save('left-for-later.json', waiting);
    if (waiting.length) run.audit('left-for-later', who.name, { objects: waiting.length });
  }
  if (given.length) run.audit('owners-chosen', who.name, { owners: given.map((c) => ({ from: c.from, to: c.to, standIn: !!c.standIn })), remembered: !!req.rememberOwners });
  if (again) { run.save('restore.json', req.restore); run.audit('earlier-version', who.name, { from: req.restore!.run, side: req.restore!.side, object: keys[0] ?? '', objects: keys.length }); }
  run.audit('requested', who.name, { objects: keys.length, stage: stage.name, previousRun: previous?.runId ?? null, checksChanged: Object.keys(cleanChecks(req.checks)) });
  if (req.rename) { run.save('rename.json', req.rename); run.audit('rename-asked', who.name, { ...req.rename }); }
  const work = async (step: (s: string) => void) => {
    let rename: Rename | undefined;
    const startedAt = Date.now();
    let bundle: ExportDoc;
    let removedFromGit: { commit: string; keys: string[] } | undefined;
    let included: Dependency[] = [];
    let sourceCounts: Record<string, number> | null = null;
    let sourceNames: Record<string, string[]> | null = null, allNames: Record<string, string[]> = {};
    for (const x of getScan(o)?.objects ?? []) (allNames[x.type] ??= []).push(x.name);
    // The kinds that are always read, and those of the chosen objects: a schedule or a branding is of a kind an admin switched on.
    const withDeps = [...new Set([...DEFAULT_TYPES, ...keys.map((k) => k.split('::')[0]).filter((t) => !PSEUDO_TYPES.has(t))])];
    if (prevBundle) {
      step(`Reusing the bundle verified in ${previous!.stage} (${previous!.runId})`);
      bundle = prevBundle;
    } else if (req.rename) {
      step(`Reading ${dst.tenantName} to find what uses ${req.rename.key.split('::').slice(1).join('::')}`);
      const all = await exportConfig(dst, undefined, `iscdm rename ${id}`, undefined, undefined, keys), found = await usesOf(dst, all, req.rename.key, req.rename.to);
      rename = found.rename;
      if (found.objects.length > policy.max_objects) throw new EngineError(`${found.objects.length.toLocaleString('en-US')} objects have that name in a text, and at most ${policy.max_objects.toLocaleString('en-US')} can be changed at once (Settings, Limits and links).`, 409);
      bundle = { ...all, objects: found.objects };
    } else if (again) {
      step(req.restore!.run === BASELINE ? `Taking ${keys.length} object${keys.length === 1 ? '' : 's'} as ${dst.tenantName} had them before they were changed by hand` : `Taking ${keys[0]} as it was in ${req.restore!.run}`);
      bundle = { version: 1, timestamp: new Date().toISOString(), tenant: dst.tenantName, description: `iscdm bundle ${id}`, options: {}, objects: again } as unknown as ExportDoc;
    } else if (gitRef) {
      step('Reading the chosen objects from Git');
      const files = await fromGit(o, gitRef);
      allNames = namesByType(files);
      const wanted = keys;
      // What was here at the last deployment from Git and is gone now is said in the plan.
      const here = files.objects.map(keyOf), set = new Set(here), was = gitObjectsOf(o, dst.tenantName);
      run.save('git-objects.json', { commit: originOf(files)?.commit ?? gitRef, keys: here });
      if (was) removedFromGit = { commit: was.commit, keys: was.keys.filter((k) => !set.has(k)) };
      if (inc && keys.length) {
        const target = await exportConfig(dst, withDeps, `iscdm dependencies ${id}`, undefined, undefined, keys);
        const r = neededBy(files, target, wanted, inc, namesFor(o, policy, stage.name, dst.tenantName, target));
        included = r.added;
        if (included.length) step(`Added ${included.length} object${included.length === 1 ? '' : 's'} the chosen ones need`);
        bundle = select(files, withFilesOf(files, r.keys));
      } else bundle = select(files, withFilesOf(files, wanted));
    } else if (inc) {
      step(`Reading ${src!.tenantName} and ${dst.tenantName} to find what the chosen objects need`);
      const sandbox = await exportConfig(src!, withDeps, `iscdm bundle ${id}`, undefined, undefined, keys);
      sourceCounts = countByType(sandbox, withDeps);
      sourceNames = namesByType(sandbox, withDeps);
      const target = await exportConfig(dst, withDeps, `iscdm dependencies ${id}`, undefined, undefined, keys);
      const r = neededBy(sandbox, target, keys, inc, namesFor(o, policy, stage.name, dst.tenantName, target));
      included = r.added;
      if (included.length) step(`Added ${included.length} object${included.length === 1 ? '' : 's'} the chosen ones need`);
      bundle = select(sandbox, r.keys);
    } else if (!keys.length) {
      // Only deletes or attached files: nothing to read from the sandbox.
      bundle = { version: 1, timestamp: new Date().toISOString(), tenant: src!.tenantName, description: `iscdm bundle ${id}`, options: {}, objects: [] } as unknown as ExportDoc;
    } else {
      step(`Reading the chosen objects from ${src!.tenantName}`);
      const types = [...new Set(keys.map((k) => k.split('::')[0]))];
      const sandbox = await exportConfig(src!, types, `iscdm bundle ${id}`, undefined, undefined, keys);
      sourceCounts = countByType(sandbox, types);
      sourceNames = namesByType(sandbox, types);
      bundle = select(sandbox, keys);
    }
    if (!prevBundle) {
      // Files in the repository win over a file of the same name attached on the screen.
      const repo = bundle.objects.filter((it) => (it.object as any)?.repo === true && PSEUDO_TYPES.has(String(it.self?.type))).map((it) => it.object as unknown as Attachment);
      const same = (a: Attachment, b: Attachment) => a.kind === b.kind && (a.connector ?? a.source) === (b.connector ?? b.source) && (a.kind === 'custom-connector' || a.name === b.name);
      bundle = withPseudoItems(bundle, [...repo, ...attachments.filter((a) => !repo.some((x) => same(a, x)))], cleanDeletes(req.deletes));
    }
    if (!prevBundle && req.replaceSecrets) bundle = { ...bundle, replaceSecrets: true };
    if (!prevBundle && req.workflowState) bundle = { ...bundle, workflowState: req.workflowState };
    keepAttachmentsWithRun(run, dataDirOf(o), bundle, req.previousRun ? openRun(o, String(req.previousRun)) : null);
    step(`Planning against ${dst.tenantName}`);
    const p = await planRun(run, bundle, dst, {
      developerChecks: true,      dataDir: dataDirOf(o), bringsBack: req.restore?.run === BASELINE,
      ticket, title: (req.title || '').trim() || ticket, author: who.name, writers, plannedFor: dayOf(req.plannedFor ?? dayBefore), rulesChanged: [...rulesChangedSince(o.policyPath, lastDeployedAt(o, stage.name) ?? new Date(Date.now() - 30 * 86_400_000).toISOString()), ...((w) => (w ? [{ at: w.at, by: w.by, outcome: 'waiting' as const, lines: w.lines }] : []))(pendingRules(o.policyPath))], canaryIds: canaries,
      progress: step, deployVia: policy.deploy_via,
      checks: chosen.checks, checksChosen: chosen.chosen, checksRefused: chosen.refused,
      policy, stage: stage.name, substitutions: subs, owners, exception: req.exception, replaceOwn: req.replaceOwn === true || !!again, fromTarget: !!again || !!rename, rename, sandbox: sandboxOf(o), nameAnswers: req.nameAnswers, otherTenants: tenantsKnown(o, dst.tenantName), previous: previous ? { runId: previous.runId, sourceBundleHash: previous.sourceBundleHash, problem: previous.problem } : undefined,
      startedAt, removedFromGit, includedDependencies: included, source: originOf(bundle) || again || rename ? null : src ?? client(o, 'source'), sourceCounts, sourceNames, allNames: { ...allNames, ...(sourceNames ?? {}) },
    }, policy);
    return { deploymentId: id, adds: p.adds.length, modifies: Object.keys(p.modifies).length };
  };
  // A plan stopped by a rate limit (nothing planned yet) starts again by itself at the given time, as deploys do.
  const go = (): JobRecord => startJob(dataDirOf(o), 'plan', id, who.name, work, (j) => {
    if (j.status === 'waiting') run.audit('plan-waiting', who.name, { message: j.wait?.message ?? '', until: j.wait?.until ?? null });
    if (j.status === 'failed' && run.has('plan.json')) {
      const kept = run.load<Plan>('plan.json');
      if (kept.replanning) {
        kept.replanning.failed = String(j.error ?? 'Planning failed.').slice(0, 300);
        run.save('plan.json', kept);
        run.audit('plan-failed', who.name, { error: kept.replanning.failed });
      }
    }
    resumeLater(o, run, who.name, 'plan', j, async () => go());
  });
  const job = go();
  return { ...job, deploymentId: id };
}

const BASELINE = 'baseline';
/** Objects somebody changed by hand, as they were before; never cut short in silence. */
function asBefore(o: EngineOptions, stage: string, keys: string[]): SpItem[] {
  const found = baselineObjects(dataDirOf(o), stage, keys), have = new Set(found.map(keyOf)), gone = keys.filter((k) => !have.has(k));
  if (gone.length) throw new EngineError(`The app has no earlier copy of ${gone.slice(0, 5).join(', ')}. Check for changes again.`, 409);
  return found;
}

function earlierVersion(o: EngineOptions, r: { run: string; side: 'before' | 'after' }, key: string, tenant: string): SpItem {
  const run = openRun(o, String(r.run)), why = NOT_RESTORED[key.split('::')[0]];
  if (why) throw new EngineError(why, 400);
  if (!run || run.load<Plan | null>('plan.json', null)?.target.toLowerCase() !== tenant.toLowerCase()) throw new EngineError('That deployment is not one of this tenant.', 404);
  const it = objectOf(run, r.side === 'after' ? 'after' : 'before', key);
  if (!it) throw new EngineError(copiesRemoved(run.dir) ?? `${key} wasn't in ${tenant} at that time.`, 409);
  return it;
}

/** The earlier versions of one object in a stage's tenant that the app has a copy of. */
export async function objectVersions(o: EngineOptions, viewer: Viewer | null, key: string, stageName?: string): Promise<{ tenant: string; versions: (Omit<ObjectVersion, 'mark'> & { fields?: string[] })[]; cannot: string | null }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  if (!/^[A-Z][A-Z_]+::./.test(key)) throw new EngineError('Choose an object first.', 400);
  const tenant = needStageClient(stageNamed(o, stageName)).tenantName;
  const runs = listDeployments(o).flatMap((d) => { const run = openRun(o, d.id), p = run?.load<Plan | null>('plan.json', null); return run && p ? [{ run, ticket: p.ticket, planned: p.created, author: p.author, target: p.target }] : []; });
  const all = await versionsOf(runs, key, tenant);
  return { tenant, cannot: NOT_RESTORED[key.split('::')[0]] ?? null, versions: all.slice(0, 200).map(({ mark: _, ...v }, i) => {
    const older = all[i + 1];
    if (!older || v.absent || older.absent) return v;
    const one = (x: ObjectVersion) => ({ X: JSON.parse(x.mark) }) as any;
    return { ...v, fields: Object.values(compare(one(older), one(all[i])).changed).flat().slice(0, 12).map((c) => c.path) };
  }) };
}

/** What the copy of a plan holds, by its folder and when it was made: a copy never changes, and a large one takes a while to read. */
const namesInCopy = new Map<string, string[]>();
const NEVER_VERSIONED = /^(CONNECTOR_FILE|CUSTOM_CONNECTOR|BRANDING_LOGO)::/;

/** The objects of a stage's tenant that the app has a copy of: the names to choose from. Every deployment names what it changed, and the newest copies of the tenant name the rest. */
export function objectsWithVersions(o: EngineOptions, viewer: Viewer | null, stageName?: string): string[] {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const tenant = needStageClient(stageNamed(o, stageName)).tenantName.toLowerCase(), keys = new Set<string>();
  const runs = listDeployments(o).flatMap((d) => { const run = openRun(o, d.id), p = run?.load<Plan | null>('plan.json', null); return run && p?.target.toLowerCase() === tenant ? [{ run, p }] : []; });
  for (const { p } of runs) for (const k of [...(p.adds ?? []).map((x) => x.replace(/^DELETE::/, '')), ...Object.keys(p.modifies ?? {})]) if (!NEVER_VERSIONED.test(k)) keys.add(k);
  const kindOf = (k: string) => k.split('::')[0], missing = new Set([...keys].map(kindOf));
  let read = 0;
  for (const { run, p } of runs.sort((a, b) => b.p.created.localeCompare(a.p.created))) {
    // Some kinds are in a copy only when the deployment is about them: the newest of those is read too.
    if (read >= 3 && ![...(p.adds ?? []).map((x) => x.replace(/^DELETE::/, '')), ...Object.keys(p.modifies ?? {})].some((k) => missing.has(kindOf(k)))) continue;
    const at = `${run.dir} ${p.created}`;
    if (!namesInCopy.has(at)) {
      if (namesInCopy.size >= 50) namesInCopy.delete(namesInCopy.keys().next().value!);
      namesInCopy.set(at, (run.load<ExportDoc | null>('target-before.json', null)?.objects ?? []).map(keyOf).filter((k) => !NEVER_VERSIONED.test(k)));
    }
    const names = namesInCopy.get(at)!;
    if (names.length) read++;
    for (const k of names) { keys.add(k); missing.delete(kindOf(k)); }
    if (read >= 3 && !missing.size) break;
    if (read >= 12) break;
  }
  return [...keys].sort((a, b) => a.localeCompare(b));
}

// ------------------------------------------------------------------------------- compare two tenants

export interface TenantComparison { at: string; by: string; left: string; right: string; onlyLeft: string[]; onlyRight: string[]; changed: Record<string, { path: string; left: string; right: string; diff?: TextDiff }[]>; more?: Record<string, number>; same: number;
  /** Objects with another name on the two sides, by the key they are listed under. */
  named?: Record<string, { left: string; right: string }> }
const comparisonFile = (o: EngineOptions) => join(dataDirOf(o), 'cache', 'comparison.json');

/** The tenants the app has a connection to, for the choice on the page. */
export function tenantsToCompare(o: EngineOptions, viewer: Viewer | null): { prefix: string; tenant: string }[] {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  // One tenant can have two connections, as the sandbox and as the first stage: it is still one to compare.
  const seen = new Set<string>();
  return sailpointConnections(o).filter((c) => !seen.has(c.client.tenant.baseUrl) && !!seen.add(c.client.tenant.baseUrl)).map((c) => ({ prefix: c.prefix, tenant: c.client.tenantName }));
}

/** Reads two tenants and compares every object. Nothing is planned or written. */
export async function startTenantCompare(o: EngineOptions, viewer: Viewer | null, left: string, right: string): Promise<JobRecord> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const roles = await Promise.all((['authors', 'approvers', 'deployers', 'admins'] as const).map((r) => checkRole(policyOf(o), r, viewer, client(o, 'target'))));
  if (!roles.some((r) => r.allowed)) throw new EngineError('You can look at deployments. Comparing tenants is for the people who plan, approve or deploy.', 403);
  const all = sailpointConnections(o), a = all.find((c) => c.prefix === left)?.client, b = all.find((c) => c.prefix === right)?.client;
  if (!a || !b) throw new EngineError('Choose two tenants the app has a connection to.', 400);
  if (left === right || a.tenant.baseUrl === b.tenant.baseUrl) throw new EngineError('Choose two different tenants.', 400);
  policyOf(o);
  return startJob(dataDirOf(o), 'compare', null, viewer.name, compareWork(o, viewer.name, a, b));
}

function compareWork(o: EngineOptions, actor: string, a: IscClient, b: IscClient): (step: (s: string) => void) => Promise<object> {
  return async (step) => {
    step(`Reading ${a.tenantName} and ${b.tenantName}`);
    const [x, y] = await Promise.all([exportConfig(a, undefined, 'iscdm compare tenants'), exportConfig(b, undefined, 'iscdm compare tenants')]);
    step('Comparing');
    // The sandbox on either side is compared under the names of the other tenant.
    const box = client(o, 'source')?.tenantName ?? '', policy = policyOf(o), stageOf = (t: string) => stages(o).find((s) => { const c = stageClient(s); return !!c && sameTenant(c.tenantName, t); })?.name ?? t;
    const named: Record<string, { left: string; right: string }> = {};
    const other = (from: ExportDoc, to: ExportDoc, me: string, them: string): ExportDoc => {
      if (!box || !sameTenant(me, box)) return from;
      const n = namedFor(ownAddress(from, sandboxOf(o), placeOf(me === a.tenantName ? b : a)).bundle, namesFor(o, policy, stageOf(them), them, to), to);
      for (const it of from.objects) { const k = keyOf(it), t = n.to(k); if (t !== k) named[t] = me === a.tenantName ? { left: k, right: t } : { left: t, right: k }; }
      return n.doc;
    };
    const l = normalize({ ...x, objects: other(x, y, a.tenantName, b.tenantName).objects }), r = normalize({ ...y, objects: other(y, x, b.tenantName, a.tenantName).objects });
    const res = compare(l, r);
    const kind = (v: unknown) => (typeof v === 'boolean' ? 'a yes or no value' : typeof v === 'number' ? 'a number' : 'another kind of value');
    const side = (c: { path: string; left?: unknown; right?: unknown }) => {
      const a = shownValue(c.path, c.left), b = shownValue(c.path, c.right), diff = textDiff(a, b), one = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v ?? null));
      const [left, right] = fromDifference(one(a), one(b), 500);
      return { path: c.path, left, right, ...(diff ? { diff } : left !== right ? {} : { diff: { lines: [], note: typeof a !== typeof b ? `Both say ${left}. One tenant keeps it as text, the other as ${typeof a === 'string' ? kind(b) : kind(a)}.` : 'The difference is in a part that is not shown, such as a password or a key.' } }) };
    };
    const out: TenantComparison = { at: now(), by: actor, left: a.tenantName, right: b.tenantName, onlyLeft: res.onlyLeft, onlyRight: res.onlyRight,
      same: Object.keys(l).filter((k) => k in r && !res.changed[k]).length, ...(Object.keys(named).length ? { named } : {}),
      changed: Object.fromEntries(Object.entries(res.changed).map(([k, cs]) => [k, cs.slice(0, 50).map(side)])),
      more: Object.fromEntries(Object.entries(res.changed).filter(([, cs]) => cs.length > 50).map(([k, cs]) => [k, cs.length - 50])) };
    makeDir(join(dataDirOf(o), 'cache'));
    writeSealed(dataDirOf(o), comparisonFile(o), out);
    return { onlyLeft: out.onlyLeft.length, onlyRight: out.onlyRight.length, changed: Object.keys(out.changed).length };
  };
}

/** Who made a comparison that nobody asked for. */
export const BY_ITSELF = 'automatic';
const comparedLast = new Map<string, number>();

/**
 * Makes the last comparisons again once they are older than the hours in Settings, so a page opens with a list that is up to date. Only
 * what somebody compared before; not while something is deployed or rolled back; and one that fails is tried again an interval later.
 */
export async function runDueCompares(o: EngineOptions, at = new Date()): Promise<string[]> {
  const policy = policyOf(o), every = policy.compare.every_hours * 3600_000, done: string[] = [];
  if (!every || listDeployments(o).some((x) => x.busy)) return done;
  const due = (what: string, was?: string | null): boolean => {
    const key = `${dataDirOf(o)}|${what}`, tried = comparedLast.get(key) ?? 0;
    if (!was || at.getTime() - Date.parse(was) < every || at.getTime() - tried < every) return false;
    comparedLast.set(key, at.getTime());
    return true;
  };
  const quiet = () => undefined;
  const one = async (what: string, work: () => (step: (s: string) => void) => Promise<object>) => {
    try { await work()(quiet); done.push(what); } catch (e) { console.error(`The automatic comparison (${what}) failed: ${(e as Error).message}`); }
  };
  const box = getScan(o), git = getScan(o, true), two = readComparison(o);
  if (box && client(o, 'source') && due('sandbox', box.at)) await one('sandbox', () => scanWork(o, BY_ITSELF, {}));
  if (git?.git && featureOn(policy.extras, 'git_deploy') && due('git', git.at)) await one('git', () => scanWork(o, BY_ITSELF, { git: true, ref: git.git!.ref }));
  if (two && due('tenants', two.at)) {
    const of = (name: string) => sailpointConnections(o).find((c) => sameTenant(c.client.tenantName, name))?.client, a = of(two.left), b = of(two.right);
    if (a && b) await one('tenants', () => compareWork(o, BY_ITSELF, a, b));
  }
  return done;
}

/** When each comparison was made, for a page that is open: small enough to ask for every minute. */
export function comparedWhen(o: EngineOptions, viewer: Viewer | null): { sandbox: string | null; git: string | null; tenants: string | null } {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  return { sandbox: getScan(o)?.at ?? null, git: getScan(o, true)?.at ?? null, tenants: readComparison(o)?.at ?? null };
}

const readComparison = (o: EngineOptions): TenantComparison | null => { try { return readSealed<TenantComparison>(dataDirOf(o), comparisonFile(o)); } catch { return null; } };

export function lastTenantCompare(o: EngineOptions, viewer: Viewer | null): TenantComparison | null {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  return readComparison(o);
}

/** Starts the plan for the next stage, reusing this deployment's verified bundle and the author's checks. */
export async function startNextStage(o: EngineOptions, id: string, viewer: Viewer | null, req: { canaries?: string[]; ticket?: string; title?: string } = {}): Promise<JobRecord & { deploymentId: string }> {
  const run = mustRun(o, id);
  mustBeOurs(run);
  const p = run.load<Plan>('plan.json');
  const next = nextStageOf(o, run, p);
  if (!next) throw new EngineError('This deployment is already at the last stage.', 409);
  if (!next.canDeployNext) throw new EngineError(next.reason ?? 'Not ready for the next stage.', 409);
  const authorChecks: Partial<Checks> = {};
  for (const k of CHECK_KEYS) if (p.checksChosen?.[k] === 'author' && p.checks) (authorChecks as any)[k] = p.checks[k];
  return startPlan(o, viewer, {
    ticket: req.ticket ?? p.ticket, title: req.title ?? p.title, keys: [], canaries: req.canaries ?? [],
    checks: authorChecks, stage: next.name, previousRun: run.id,
  });
}

// ---------------------------------------------------------------------------- deploy, rollback

/** The sandbox a deployment reads from while deploying; none for one made from Git, which has all it needs in its files. */
const sourceOf = (o: EngineOptions, run: Run): IscClient | null => (run.load<Plan>('plan.json').git ? null : client(o, 'source'));

export async function startDeploy(o: EngineOptions, id: string, viewer: Viewer | null, given: DeployInputs = {}): Promise<JobRecord> {
  // In turn with decisions and a withdrawal, so what was looked at is still so when it starts.
  return withLock(dataDirOf(o), `decide-${mustRun(o, id).id}`, `Deployment ${id}`, () => beginDeploy(o, id, viewer, given));
}

const gitObjectsFile = (o: EngineOptions, tenant: string): string => join(dataDirOf(o), 'git-objects', `${tenant.toLowerCase().replace(/[^a-z0-9.-]+/g, '_')}.json`);
/** The objects the Git folder held at the last deployment from it to this tenant. */
function gitObjectsOf(o: EngineOptions, tenant: string): { commit: string; keys: string[] } | null {
  try { return JSON.parse(readFileSync(gitObjectsFile(o, tenant), 'utf8')); } catch { return null; }
}
function keepGitObjects(o: EngineOptions, run: Run, tenant: string): void {
  const now = run.load<{ commit: string; keys: string[] } | null>('git-objects.json', null);
  if (!now) return;
  makeDir(join(dataDirOf(o), 'git-objects'));
  // Those removed from Git and still in the tenant stay on the list, so that every plan says it until they are deleted.
  const deleted = new Set(run.load<Plan>('plan.json').adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice('DELETE::'.length)));
  writeAtomic(gitObjectsFile(o, tenant), JSON.stringify({ commit: now.commit, keys: [...new Set([...now.keys, ...run.load<string[]>('git-removed.json', []).filter((k) => !deleted.has(k))])] }));
}

async function beginDeploy(o: EngineOptions, id: string, viewer: Viewer | null, given: DeployInputs): Promise<JobRecord> {
  const run = mustRun(o, id);
  mustBeOurs(run);
  const who = await mustHaveRole(o, 'deployers', viewer);
  mustHaveSpace(o);
  const a = await actionState(o, run, who);
  if (!a.canDeploy) throw new EngineError(a.cannotDeployReason ?? 'Not allowed.', 409);
  // Secrets typed on the deploy screen stay in memory for this deploy only.
  const inputs = cleanInputs(given);
  const confirm = deployChecks(run.load<Plan>('plan.json').coverage ?? null, runTarget(o, run.load<Plan>('plan.json')).tenantName, inputs, String(run.load<Plan>('plan.json').stage ?? ''), secretsNeeded(run.load<Plan>('plan.json')));
  if (confirm.length) throw new EngineError(confirm.join(' '), 400);
  setDeployInputs(run.id, inputs);
  if (Object.keys(inputs.typed ?? {}).length) run.audit('secrets-typed', who.name, { objects: Object.keys(inputs.typed ?? {}), fields: Object.values(inputs.typed ?? {}).reduce((n: number, f) => n + Object.keys(f as object).length, 0) });
  if (a.offPlan) run.audit('started-off-plan', who.name, { when: a.offPlan });
  const dst = runTarget(o, run.load<Plan>('plan.json'));
  const policy = policyOf(o);
  return startJob(dataDirOf(o), 'deploy', run.id, who.name, async (step) => {
    step(policy.deploy_via === 'confighub' ? 'Deploying through Configuration Hub' : `Deploying to ${dst.tenantName}`);
    const out = await deployRun(run, dst, policy, who.name, { verify: false, checksFollow: true, progress: step, source: sourceOf(o, run) });
    const planned = run.load<Plan>('plan.json');
    markDeployed(dataDirOf(o), planned.stage ?? 'target', [...planned.adds, ...Object.keys(planned.modifies)]);
    keepGitObjects(o, run, dst.tenantName);
    step('Verifying (sources, test identities and the chosen checks)');
    const v = await verifyAfterDeploy(run, dst, policy, who.name);
    return {
      deployJob: out.deploy.deploy.jobId, verified: v.passed, rolledBack: !!v.rollback,
      rollbackWaiting: v.rollbackWaiting ? { until: v.rollbackWaiting.until, deleteAdded: v.onFailure === 'rollback_delete' } : undefined,
    };
  }, (job) => {
    resumeLater(o, run, who.name, 'deploy', job, () => startDeploy(o, id, viewer, given));
    const rw = (job.result as { rollbackWaiting?: { until: string; deleteAdded: boolean } } | undefined)?.rollbackWaiting;
    if (job.status === 'succeeded' && rw) {
      resumeLater(o, run, who.name, 'rollback', { ...job, status: 'waiting', wait: { message: '', until: rw.until } },
        () => startRollback(o, id, viewer, 'automatic: verify failed', rw.deleteAdded));
    }
  }, dst.tenantName);
}

/** The checks after a deploy once more: they could not run, or what they found was put right since. */
export async function startVerify(o: EngineOptions, id: string, viewer: Viewer | null): Promise<JobRecord> {
  const run = mustRun(o, id);
  mustBeOurs(run);
  const who = await mustHaveRole(o, 'deployers', viewer);
  const why = cannotVerify(o, run);
  if (why) throw new EngineError(why, 409);
  const dst = runTarget(o, run.load<Plan>('plan.json'));
  return startJob(dataDirOf(o), 'verify', run.id, who.name, async (step) => {
    step('Verifying (sources, test identities and the chosen checks)');
    const v = await verifyRun(run, dst, policyOf(o), who.name, undefined, true);
    return { verified: v.passed };
  });
}

function cannotVerify(o: EngineOptions, run: Run): string | null {
  if (isBusy(run.id, dataDirOf(o))) return 'Another step is running. Wait for it to finish.';
  if (!run.has('deploy.json')) return 'Nothing deployed yet.';
  if (run.has('rollback.json')) return 'Already rolled back.';
  const st = run.load<{ deploy: { status: string } }>('deploy.json').deploy.status;
  return st === 'PAUSED' || st === 'PARTIAL' || st === 'FAILED' ? 'The deploy has not finished.' : null;
}

const resumeTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Automatic starts in a row of one step that keeps waiting. */
const resumeTries = new Map<string, number>();
const MAX_AUTOMATIC_STARTS = 3;
/** Deletes SailPoint refuses while it works through its people: tried for about three hours. */
const MAX_CLEANUP_STARTS = 18;
/** Objects written when a deploy last waited: one that gets further each time isn't going round in circles. */
const resumeAt = new Map<string, number>();
/** Something else is being written to the tenant just then: tried again this often, for up to an hour. */
const busyRetry = () => Number(process.env.ISCDM_BUSY_RETRY_SECONDS ?? '30') * 1000;
const BUSY_RETRY_FOR_MS = 3600_000;
/** The longest wait the app keeps a timer for; a longer one is left for a person to start again. */
const RESUME_WITHIN_MS = 6 * 3600_000;

/**
 * A deploy, rollback or delete that stopped for a rate limit is started again by itself at the time SailPoint (or the
 * app's own count) gave, when Settings allow it and the app is still open. Nothing is sent before then.
 */
function resumeLater(o: EngineOptions, run: Run, actor: string, step: 'plan' | 'deploy' | 'rollback' | 'cleanup', job: JobRecord,
  again: () => Promise<JobRecord>): void {
  const until = job.status === 'waiting' ? job.wait?.until : undefined;
  if (!until) resumeTries.delete(`${run.id}:${step}`);
  if (!until || policyOf(o).resume_after_wait === false) return;
  const delay = Math.max(1000, Date.parse(until) + 5000 - Date.now());
  if (!Number.isFinite(delay) || delay > RESUME_WITHIN_MS) return;
  const key = `${run.id}:${step}`;
  const old = resumeTimers.get(key);
  if (old) clearTimeout(old);
  // A step that keeps running into the limit (it needs more than one allowance holds) is left for a person after a few tries.
  const reached = step === 'deploy' ? run.load<{ written?: unknown[] } | null>('deploy-journal.json', null)?.written?.length ?? 0 : step === 'cleanup' ? rollbackOf(run)?.deleted.length ?? 0 : 0;
  if (reached > (resumeAt.get(key) ?? 0)) { resumeAt.set(key, reached); resumeTries.delete(key); }
  const tries = (resumeTries.get(key) ?? 0) + 1;
  const most = step === 'cleanup' ? MAX_CLEANUP_STARTS : MAX_AUTOMATIC_STARTS;
  if (tries > most) {
    resumeTries.delete(key);
    run.audit('resume-skipped', actor, { step, reason: `Started again automatically ${most} times and still waiting; start it again yourself after ${until}.` });
    return;
  }
  resumeTries.set(key, tries);
  run.audit('resume-scheduled', actor, { step, until });
  const giveUp = Date.now() + delay + BUSY_RETRY_FOR_MS;
  const arm = (ms: number) => {
    const t = setTimeout(() => {
      resumeTimers.delete(key);
      again().then((j) => run.audit('resumed-automatically', actor, { step, job: j.id })).catch((e) => {
        // Another deployment is being written to the same tenant: this one goes on when that is done.
        if ((e as { busy?: boolean }).busy && Date.now() < giveUp && !resumeTimers.has(key)) return arm(busyRetry());
        run.audit('resume-skipped', actor, { step, reason: String((e as Error).message ?? e).slice(0, 300) });
      });
    }, ms);
    t.unref?.();
    resumeTimers.set(key, t);
  };
  arm(delay);
}

/** Deploys what the deploy held back (a feature SailPoint had switched off), under the same approval. */
export async function startDeployHeldBack(o: EngineOptions, id: string, viewer: Viewer | null): Promise<JobRecord> {
  const run = mustRun(o, id);
  mustBeOurs(run);
  const who = await mustHaveRole(o, 'deployers', viewer);
  mustHaveSpace(o);
  const a = await actionState(o, run, who);
  if (!a.canDeployHeldBack) throw new EngineError(a.cannotDeployHeldBackReason ?? 'Not allowed.', 409);
  const dst = runTarget(o, run.load<Plan>('plan.json'));
  return startJob(dataDirOf(o), 'deploy', run.id, who.name, async (step) => {
    step(`Deploying the held-back objects to ${dst.tenantName}`);
    const r = await deployHeldBackRun(run, dst, sourceOf(o, run), who.name, step, policyOf(o));
    // What came later is checked like the rest, where the rest was checked.
    if (r.deployed.length && run.has('verify.json')) { step('Verifying'); await verifyRun(run, dst, policyOf(o), who.name, undefined, true); }
    run.save('report.html', render(run));
    return { deployed: r.deployed.length, stillHeld: r.stillHeld.length };
  }, undefined, dst.tenantName);
}

export interface RollbackObject {
  key: string;
  does: 'new' | 'changed' | 'deleted';
  /** Objects of this deployment that use it, so that a new one can't be deleted while they stay. */
  usedBy: string[];
  /** A newer deployment changed it since: that one is rolled back first. */
  heldBy?: string;
  /** Goes with this one, when that is new and rolled back. */
  partOf?: string;
  warning?: string;
}

/** The objects of a deployment that are still deployed, to choose some of them for a rollback. */
export async function rollbackObjects(o: EngineOptions, id: string, viewer: Viewer | null): Promise<{ objects: RollbackObject[]; cutOff: string[] | null }> {
  await mustHaveRole(o, 'deployers', viewer);
  const run = mustRun(o, id), p = planLeft(run), used = new Map<string, string[]>();
  const held = new Map(overlapsWith(o, run).filter((x) => x.kind === 'newer').flatMap((x) => x.keys.map((k) => [k.toLowerCase(), x.id] as const)));
  const notWritten = new Set([...(run.load<string[] | null>('never-reached.json', null) ?? []), ...(run.has('deploy.json') ? stillHeld(run).map((h) => h.key) : [])]);
  const keys = keysOf(p).filter((k) => !notWritten.has(k)), known = new Set(keys.map((k) => k.toLowerCase())), added = new Set(p.adds.map((k) => k.toLowerCase()));
  for (const it of run.load<ExportDoc>('bundle.json').objects) {
    const key = keyOf(it);
    if (known.has(key.toLowerCase())) for (const r of refsTo(it)) if (added.has(r.toLowerCase())) used.set(r.toLowerCase(), [...new Set([...(used.get(r.toLowerCase()) ?? []), key])]);
  }
  return {
    cutOff: rollbackCutOff(run)?.only ?? null,
    objects: keys.map((key) => {
      const of = partOf(key), warning = added.has(key.toLowerCase()) && !key.startsWith('DELETE::') ? deleteWarning(key) : null, heldBy = held.get(key.toLowerCase());
      return { key, does: key.startsWith('DELETE::') ? 'deleted' as const : added.has(key.toLowerCase()) ? 'new' as const : 'changed' as const, usedBy: used.get(key.toLowerCase()) ?? [],
        ...(heldBy ? { heldBy } : {}), ...(of && added.has(of.toLowerCase()) ? { partOf: of } : {}), ...(warning ? { warning } : {}) };
    }).sort((a, b) => a.key.localeCompare(b.key)),
  };
}

export async function startRollback(o: EngineOptions, id: string, viewer: Viewer | null, reason: string, deleteAdded = false, undoLater = false, only?: string[]): Promise<JobRecord> {
  const run = mustRun(o, id);
  mustBeOurs(run);
  const who = await mustHaveRole(o, 'deployers', viewer);
  if (!reason.trim()) throw new EngineError('Say why you are rolling back.', 400);
  const a = await actionState(o, run, who);
  if (!a.canRollback && !(only && a.canRollbackSome)) throw new EngineError(a.cannotRollbackReason ?? 'Not allowed.', 409);
  // The rest of a rollback of some objects that was cut off is finished before anything else of it is.
  const cut = rollbackCutOff(run)?.only;
  if (cut && !only) only = cut;
  if (only) {
    const list = (await rollbackObjects(o, id, viewer)).objects, by = new Map(list.map((x) => [x.key.toLowerCase(), x]));
    const held = only.map((k) => by.get(k.toLowerCase())).find((x) => x?.heldBy);
    if (held) throw new EngineError(`${plainKeys(held.key)} was changed by ${held.heldBy} after this was deployed. Roll back ${held.heldBy} first.`, 409);
    checkPart(run, only, deleteAdded);
  }
  const dst = runTarget(o, run.load<Plan>('plan.json'));
  return startJob(dataDirOf(o), 'rollback', run.id, who.name, async (step) => {
    if (!undoLater) {
      // Somebody may have worked on these objects since. That is said first, and undone only if it is meant.
      step(`Looking for changes made in ${dst.tenantName} since the deploy`);
      const laterChanges = await changedSinceDeploy(run, dst, only);
      if (laterChanges.length) {
        run.audit('rollback-asked', who.name, { changedSince: laterChanges.map((x) => x.key) });
        return { laterChanges };
      }
    }
    step(only ? `Rolling back ${only.length === 1 ? 'one object' : `${only.length.toLocaleString('en-US')} objects`}; the rest stays as it is` : deleteAdded ? 'Restoring changed objects and deleting added ones' : 'Restoring the objects this deployment changed');
    const r = await rollbackRun(run, dst, policyOf(o), who.name, reason.slice(0, 500), undefined, deleteAdded === true, step, only);
    const planned = run.load<Plan>('plan.json');
    // What failed the checks may be exactly what was taken back: the rest is checked again, so that the page says how it stands.
    if (only && !run.has('rollback.json') && run.load<VerifyResult | null>('verify.json', null)?.passed === false) {
      step('Checking the objects that stay');
      await verifyRun(run, dst, { ...policyOf(o), checks: { ...policyOf(o).checks, on_verify_failure: 'report' } }, who.name).catch((e: Error) => run.audit('verify-could-not-run', who.name, { error: e.message }));
    }
    markDeployed(dataDirOf(o), planned.stage ?? 'target', [...planned.adds, ...Object.keys(planned.modifies)]);
    return { restored: r.restored.length, deleted: r.deleted, deleteFailed: r.deleteFailed, manualCleanup: r.manualCleanup };
  }, (job) => { resumeLater(o, run, who.name, 'rollback', job, () => startRollback(o, id, viewer, reason, deleteAdded, true, only)); deleteTheRestLater(o, run, who.name, job, viewer); }, dst.tenantName);
}

/** After a rollback, tries again to delete the objects this deployment added that are still in the target. */
/** Asks SailPoint again whether the connector rules of a deployment are approved. */
export async function checkRuleApprovals(o: EngineOptions, id: string, viewer: Viewer | null): Promise<{ rules: number; notLive: number }> {
  const run = mustRun(o, id);
  mustBeOurs(run);
  const who = await mustApproveOrDeploy(o, viewer);
  if (!run.has('deploy.json') && !run.has('rollback.json')) throw new EngineError('This deployment is not deployed.', 409);
  if (run.has('rollback.json')) {
    const back = await checkRequestsWaiting(run, runTarget(o, run.load<Plan>('plan.json')), who.name);
    run.save('report.html', render(run));
    return { rules: back.requestsWaiting?.length ?? 0, notLive: back.requestsWaiting?.length ?? 0 };
  }
  const r = await checkRunRules(run, runTarget(o, run.load<Plan>('plan.json')), who.name);
  run.save('report.html', render(run));
  return { rules: r.length, notLive: r.filter((x) => x.state !== 'live').length };
}

export async function startRetryCleanup(o: EngineOptions, id: string, viewer: Viewer | null): Promise<JobRecord> {
  const run = mustRun(o, id);
  mustBeOurs(run);
  const who = await mustHaveRole(o, 'deployers', viewer);
  const a = await actionState(o, run, who);
  if (!a.leftToDelete.length) throw new EngineError('Nothing is left to delete.', 409);
  if (!a.canRetryCleanup) throw new EngineError(a.cannotRetryCleanupReason ?? 'Not allowed.', 409);
  const dst = runTarget(o, run.load<Plan>('plan.json'));
  return startJob(dataDirOf(o), 'cleanup', run.id, who.name, async (step) => {
    step(`Deleting what is left in ${dst.tenantName}`);
    const r = await retryCleanupRun(run, dst, who.name, step);
    run.save('report.html', render(run));
    return { deleted: r.deleted, deleteFailed: r.deleteFailed, manualCleanup: r.manualCleanup };
  }, (job) => { resumeLater(o, run, who.name, 'cleanup', job, () => startRetryCleanup(o, id, viewer)); deleteTheRestLater(o, run, who.name, job, viewer); }, dst.tenantName);
}

/** A rollback that deleted what the tenant's allowance let it goes on with the rest by itself, as a deploy does. */
function deleteTheRestLater(o: EngineOptions, run: Run, actor: string, job: JobRecord, viewer: Viewer | null): void {
  const until = job.status === 'succeeded' ? rollbackOf(run)?.deleteWaitsUntil : undefined;
  if (until) resumeLater(o, run, actor, 'cleanup', { ...job, status: 'waiting', wait: { message: '', until } }, () => startRetryCleanup(o, run.id, viewer));
}

// ------------------------------------------------------------------------ watch and evidence

/** Runs every re-check that is due. Returns the deployments checked. */
export async function runDueWatches(o: EngineOptions, at = new Date()): Promise<{ id: string; status: string }[]> {
  const out: { id: string; status: string }[] = [];
  if (!existsSync(o.runsDir)) return out;
  const policy = policyOf(o);
  for (const d of readdirSync(o.runsDir)) {
    const run = openRun(o, d);
    if (!run || run.has(PIPELINE_FILE) || run.has('rollback.json') || isBusy(run.id, dataDirOf(o))) continue;
    const w = run.load<WatchState | null>('watch.json', null);
    if (!w || w.status !== 'scheduled' || new Date(w.dueAt) > at) continue;
    try {
      const st = await watchRun(run, runTarget(o, run.load<Plan>('plan.json')), policy, 'watch');
      out.push({ id: run.id, status: st.status });
    } catch (e) {
      run.audit('watch-failed', 'watch', { error: (e as Error).message.slice(0, 300) });
      out.push({ id: run.id, status: 'error' });
    }
  }
  return out;
}

const REMINDERS: [string, number][] = [['15m', 15 * 60_000], ['1h', 3600_000], ['4h', 4 * 3600_000]];

/** Reminds deployers of deploys still paused part-way: after 15 minutes, 1 hour and 4 hours. */
export async function runPausedReminders(o: EngineOptions, at = new Date()): Promise<{ id: string; after: string }[]> {
  const out: { id: string; after: string }[] = [];
  if (!existsSync(o.runsDir)) return out;
  const policy = policyOf(o);
  for (const d of readdirSync(o.runsDir)) {
    const run = openRun(o, d);
    if (!run || run.has(PIPELINE_FILE) || isBusy(run.id, dataDirOf(o))) continue;
    const j = pausedJournal(run);
    if (!j?.firstPausedAt) continue;
    const since = at.getTime() - Date.parse(j.firstPausedAt);
    const due = REMINDERS.filter(([name, ms]) => since >= ms && !j.alerts.includes(name)).pop();
    if (!due) continue;
    // It continues by itself at a time already set: nobody has to do anything.
    if (resumeTimers.has(`${run.id}:deploy`)) continue;
    // Only the latest reminder that is due: a computer that was off doesn't send three at once.
    for (const [name, ms] of REMINDERS) if (ms <= due[1] && !j.alerts.includes(name)) j.alerts.push(name);
    run.save('deploy-journal.json', j);
    const by = resumeByOf(j);
    const ago = due[0] === '15m' ? '15 minutes' : due[0] === '1h' ? 'an hour' : '4 hours';
    await remindPaused(run, policy, null, due[0], `${run.load<Plan>('plan.json').ticket || run.id} has been paused for ${ago}, after ${writtenBefore(j).length} object${writtenBefore(j).length === 1 ? ' was' : 's were'} written. `
      + `Open the deployment and press Resume before ${moment(by)}, or roll back what was already written.`);
    out.push({ id: run.id, after: due[0] });
  }
  return out;
}

const MOST_REMINDERS = 3, OLDEST_ASKED = 30 * 86_400_000;
/** Asks again where nobody answered for the hours in Settings: three times at most. */
export async function runApprovalReminders(o: EngineOptions, at = new Date()): Promise<string[]> {
  const policy = policyOf(o), every = policy.approval_reminder_hours * 3600_000, out: string[] = [];
  if (!every || !existsSync(o.runsDir)) return out;
  for (const s of listDeployments(o).filter((x) => x.status === 'Waiting for approval' && x.pipeline?.approveIn !== 'pipeline' && !x.busy)) {
    const run = openRun(o, s.id);
    if (!run) continue;
    const ev = run.events(), last = (names: string[]) => ev.map((e) => names.includes(e.event)).lastIndexOf(true);
    // Counted from the last time somebody was asked: the plan, the developer's check, or an approval that made it the next one's turn.
    const since = last(['planned', 'checked', 'approve']), asked = ev[Math.max(since, last(['approval-reminder']))], sent = ev.slice(since + 1).filter((e) => e.event === 'approval-reminder').length;
    const planned = run.load<Plan>('plan.json'), from = Date.parse(asked?.at ?? planned.created), first = Date.parse(ev[since]?.at ?? planned.created);
    if (sent >= MOST_REMINDERS || at.getTime() - from < every || at.getTime() - first > OLDEST_ASKED + every * MOST_REMINDERS) continue;
    const link = pipelineOf(run);
    run.audit('approval-reminder', 'reminder', { number: sent + 1 });
    if (link) await tellApprovers(policy, run, planned, link, client(o, 'target'), approvalsOf(run, policy, dataDirOf(o)), true);
    else await askForApproval(run, policy, client(o, 'target'), planned, true);
    out.push(s.id);
  }
  return out;
}

/** Reminds whoever does a step after a deployment, as often as approvers are reminded. */
export async function runStepReminders(o: EngineOptions, at = new Date()): Promise<string[]> {
  const policy = policyOf(o), every = policy.approval_reminder_hours * 3600_000, out: string[] = [];
  if (!existsSync(o.runsDir)) return out;
  for (const d of readdirSync(o.runsDir)) {
    const run = openRun(o, d), left = run?.has('deploy.json') && !run.has('rollback.json') ? stepsAfter(run).filter((x) => !x.done) : [];
    if (!run || !left.length) continue;
    await lookAtSteps(o, run, at).catch(() => undefined);
    const open = stepsAfter(run).filter((x) => !x.done);
    if (!every || !open.length) continue;
    const ev = run.events(), sent = ev.filter((e) => e.event === 'step-reminder'), from = Date.parse(sent.at(-1)?.at ?? run.load<{ at: string }>('deploy.json').at);
    // Until it is done: nothing else says that the deployment is not finished.
    if (at.getTime() - from < every) continue;
    run.audit('step-reminder', 'reminder', { number: sent.length + 1 });
    for (const s of open) await remindStep(run, policy, client(o, 'target'), s);
    out.push(run.id);
  }
  return out;
}

/** Once a day: removes what Settings say isn't kept any longer. */
export async function runDueRetention(o: EngineOptions, at = new Date()): Promise<ReturnType<typeof applyRetention> | null> {
  const policy = policyOf(o);
  if (!policy.evidence.keep_copies_days && !policy.evidence.keep_deployments_days) return null;
  if (!retentionDue(dataDirOf(o), at)) return null;
  const r = applyRetention(o.runsDir, dataDirOf(o), policy, finishedOnes(o), at);
  if (!stepsRunningHere().length) leftovers(dataDirOf(o), at, true);
  return r;
}

const finishedOnes = (o: EngineOptions): any[] => listDeployments(o).map((d) => {
  const run = openRun(o, d.id), p = run?.load<Plan | null>('plan.json', null);
  return { ...d, evidenceCopied: !!run?.events().some((e) => e.event === 'evidence-exported'), objects: p ? [...p.adds, ...Object.keys(p.modifies)] : undefined };
});

/** What an admin asks to be freed now: deployments whose last activity was between two moments. records: the whole deployment too. remove: false says only what would go. */
export interface FreeUp { from?: string; to?: string; records?: boolean; live?: boolean; remove?: boolean }
export interface FreedUp { copies: number; deployments: string[]; kept: number; live: number; leftovers: number; bytes: number; removed: boolean }

/** Frees space in the data folder now, by the same rules as the daily one. Admins only. */
export async function freeUpSpace(o: EngineOptions, viewer: Viewer | null, body: FreeUp): Promise<FreedUp> {
  const who = await mustHaveRole(o, 'admins', viewer);
  const moment = (v: unknown, what: string): number => { const t = Date.parse(String(v)); if (!Number.isFinite(t)) throw new EngineError(`${what} isn't a date.`, 400); return t; };
  if (!body?.to) throw new EngineError('Choose the date up to which old data is deleted.', 400);
  const to = moment(body.to, 'The last date'), from = body.from ? moment(body.from, 'The first date') : undefined;
  if (from !== undefined && from >= to) throw new EngineError('The first date must be before the last one.', 400);
  const remove = body.remove === true, policy = policyOf(o);
  if (remove && stepsRunningHere().length) throw new EngineError('Something is running right now. Free the space when it has finished.', 409);
  const work = (): FreedUp => {
    const r = applyRetention(o.runsDir, dataDirOf(o), policy, finishedOnes(o), new Date(), { by: who.name, look: !remove, from, to, records: body.records === true, live: body.live === true });
    const left = leftovers(dataDirOf(o), new Date(), remove);
    return { copies: r.copies.length, deployments: r.deployments, kept: r.kept.length, live: r.live.length, leftovers: left.count, bytes: (r.bytes ?? 0) + left.bytes, removed: remove };
  };
  return remove ? withLock(dataDirOf(o), 'free-space', 'Freeing space', async () => work()) : work();
}

/** Sends new activity to the security log. A failure is written to the server's log once, and tried again at the next turn. */
let siemFailed = '';
async function forwardDue(o: EngineOptions): Promise<void> {
  applyConnections(dataDirOf(o));
  try { await forwardAudit({ runsDir: o.runsDir, dataDir: dataDirOf(o), policyPath: o.policyPath }); siemFailed = ''; } catch (e) {
    if (siemFailed !== (e as Error).message) console.error((siemFailed = (e as Error).message));
  }
}

/** Checks for due re-checks, drift checks and the digest every few minutes while the app runs. Returns a function that stops it. */
export function startWatchScheduler(o: EngineOptions, everyMs = 5 * 60_000): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    // Computers sharing a data folder take turns: only the one holding the lease runs the checks.
    try {
      if (!holdLease(dataDirOf(o), 'scheduler', everyMs * 3)) return;
    } catch {
      return;
    }
    running = true;
    for (const step of [() => waitingRules(o), () => runPausedReminders(o), () => runApprovalReminders(o), () => runStepReminders(o), () => runDueWatches(o), () => runDueDrift(o), () => runDueCopies(o), () => runDueCompares(o), () => runDueCredentials(o), () => runDueApis(o), () => runDueDigest(o), () => forgetOldExports(join(dataDirOf(o), 'git-exports')), () => runDueRetention(o), () => forwardDue(o)]) {
      try {
        await step();
      } catch {
        /* next tick tries again */
      }
    }
    running = false;
  };
  const t = setInterval(tick, everyMs);
  t.unref?.();
  return () => clearInterval(t);
}

/** Exports a deployment's evidence now (deployers and approvers). */
export async function exportEvidenceNow(o: EngineOptions, id: string, viewer: Viewer | null): Promise<EvidenceRecord> {
  const run = mustRun(o, id);
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const policy = policyOf(o);
  const dep = await checkRole(policy, 'deployers', viewer, client(o, 'target'));
  const app = await checkRole(policy, 'approvers', viewer, client(o, 'target'));
  if (!dep.allowed && !app.allowed) throw new EngineError('Only approvers and deployers can export evidence.', 403);
  run.save('report.html', render(run));
  const rec = await exportEvidence(run, policy, viewer.name, 'exported on request');
  if (!rec) throw new EngineError('Evidence storage isn\'t set up. An admin can set it up under Settings › Evidence.', 409);
  return rec;
}

/** The evidence of one deployment as a .zip to save (base64), for approvers, deployers and admins. Nothing is stored. */
export function changeRequest(o: EngineOptions, id: string, viewer: Viewer | null): { name: string; base64: string } {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const run = mustRun(o, id), x = run.load<Plan>('plan.json').ticket || run.id;
  return { name: `change-request-${x.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`, base64: changeRequestPdf(run, policyOf(o)).toString('base64') };
}

export async function evidenceZipNow(o: EngineOptions, id: string, viewer: Viewer | null): Promise<{ name: string; base64: string; files: number; manifestHash: string }> {
  const run = mustRun(o, id);
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const policy = policyOf(o);
  const target = client(o, 'target');
  const allowed = (await Promise.all((['deployers', 'approvers', 'admins'] as const).map((r) => checkRole(policy, r, viewer, target)))).some((r) => r.allowed);
  if (!allowed) throw new EngineError('Only approvers, deployers and admins can export evidence.', 403);
  run.save('report.html', render(run));
  run.audit('evidence-downloaded', viewer.name);
  const z = evidenceZip(run, `downloaded by ${viewer.name}`);
  return { name: z.name, base64: z.data.toString('base64'), files: z.files, manifestHash: z.manifestHash };
}

/** The evidence of several deployments as one .zip, with a list of them: who asked, approved and deployed, when, and how it ended. */
export async function evidenceOfDeployments(o: EngineOptions, viewer: Viewer | null, ids: string[]): Promise<{ name: string; base64: string; deployments: number }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const policy = policyOf(o);
  const target = client(o, 'target');
  if (!(await Promise.all((['deployers', 'approvers', 'admins'] as const).map((r) => checkRole(policy, r, viewer, target)))).some((r) => r.allowed)) throw new EngineError('Only approvers, deployers and admins can export evidence.', 403);
  const want = [...new Set(ids)];
  if (!want.length) throw new EngineError('Choose at least one deployment.', 400);
  if (want.length > 100) throw new EngineError('At most 100 deployments go in one file. Search for a part of them first.', 400);
  const list = listDeployments(o).filter((s) => want.includes(s.id));
  if (!list.length) throw new EngineError('Not found', 404);
  const rows = [['Deployment', 'Ticket', 'Title', 'Made by', 'Author', 'Target', 'Planned', 'Approved by', 'Approved', 'Deployed by', 'Deployed', 'Rolled back by', 'Rolled back', 'Status', 'New', 'Changed', 'Deleted', 'Risk']];
  const runs: Run[] = [];
  for (const s of list) {
    const run = mustRun(o, s.id);
    const yes = run.load<Approval[]>('approvals.json', []).filter((a) => a.decision === 'approve' && !a.lapsed);
    rows.push([s.id, s.ticket, s.title, s.pipeline ? `${s.pipeline.tool} (${s.pipeline.name})` : 'App', s.author, s.target, s.planned, yes.map((a) => a.approver).join('; '), yes.map((a) => a.at).join('; '),
      s.deployedBy ?? '', s.deployedAt ?? '', s.rolledBackBy ?? '', s.rolledBackAt ?? '', s.status, String(s.adds), String(s.modifies), String(s.deletes), s.risk ?? '']);
    run.save('report.html', render(run));
    run.audit('evidence-downloaded', viewer.name);
    runs.push(run);
  }
  const z = evidenceOfMany(runs, rows, `downloaded by ${viewer.name}`);
  return { name: `evidence-${new Date().toISOString().slice(0, 10)}-${runs.length}-deployments.zip`, base64: z.data.toString('base64'), deployments: runs.length };
}

// ------------------------------------------------------------------------------- deployments of pipelines

export type PipelineKeyView = Omit<PipelineKey, 'hash'>;
const shownKeys = (o: EngineOptions): PipelineKeyView[] => readKeys(dataDirOf(o)).map(({ hash: _hash, ...k }) => k);

export async function pipelineKeys(o: EngineOptions, viewer: Viewer | null): Promise<PipelineKeyView[]> {
  await mustHaveRole(o, 'admins', viewer);
  return shownKeys(o);
}

/** Makes a key for one pipeline. The answer is the only time the key is shown. */
export async function addPipelineKey(o: EngineOptions, viewer: Viewer | null, name: string, approve: boolean): Promise<{ key: string; keys: PipelineKeyView[] }> {
  const who = await mustHaveRole(o, 'admins', viewer);
  if (!featureOn(policyOf(o).extras, 'pipeline_records')) throw new EngineError(featureOffText('pipeline_records'), 409);
  const n = name.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(n)) throw new EngineError('Give the pipeline a name of letters, digits, spaces, dots and dashes, at most 40.', 400);
  return withLock(dataDirOf(o), 'pipeline-keys', 'The pipeline keys', () => {
    const keys = readKeys(dataDirOf(o));
    if (keys.some((k) => recordId(k.name, '') === recordId(n, ''))) throw new EngineError(`There is a key named "${n}" already.`, 409);
    const k = makeKey(n, approve, who.name);
    saveKeys(dataDirOf(o), [...keys, k.record]);
    noteKeys(o, who.name, `key-made`, n, { approve });
    return { key: k.key, keys: shownKeys(o) };
  });
}

/** Changes where a pipeline's approvals are given, or removes its key. Its deployments stay in the list. */
export async function changePipelineKey(o: EngineOptions, viewer: Viewer | null, id: string, change: { approve?: boolean; reviewed?: boolean; remove?: boolean }): Promise<PipelineKeyView[]> {
  const who = await mustHaveRole(o, 'admins', viewer);
  return withLock(dataDirOf(o), 'pipeline-keys', 'The pipeline keys', () => {
    const keys = readKeys(dataDirOf(o));
    const k = keys.find((x) => x.id === id);
    if (!k) throw new EngineError('This key is no longer there.', 404);
    saveKeys(dataDirOf(o), change.remove ? keys.filter((x) => x !== k) : keys.map((x) => (x === k ? { ...x, approve: change.approve ?? x.approve, reviewed: change.reviewed ?? x.reviewed ?? false } : x)));
    noteKeys(o, who.name, change.remove ? 'key-removed' : 'key-changed', k.name, change.remove ? {} : { approve: change.approve, reviewed: change.reviewed });
    return shownKeys(o);
  });
}

/** Who made, changed and removed keys. Never the key. */
function noteKeys(o: EngineOptions, by: string, event: string, name: string, more: object): void {
  appendFileSync(join(dataDirOf(o), 'pipeline-keys.log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), by, event, name, ...more })}\n`);
}

/** The key a pipeline showed, or null. Checked before anything it sends is read. */
export function pipelineKey(o: EngineOptions, given: string): PipelineKey | null { return keyFor(dataDirOf(o), given); }

const plainText = (v: unknown, max = 300): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

const UNREADABLE = "The plan in this message can't be read. The pipeline and the app should use the same version.";

/** Takes the records of a pipeline's deployment. The same plan sent again only adds what happened since. */
async function takeRecords(o: EngineOptions, key: PipelineKey, b: Record<string, any>): Promise<{ id: string; url: string; approveIn: 'app' | 'pipeline'; note: string | null }> {
  const ticket = String(b.ticket ?? '');
  if (!RUN_ID.test(ticket)) throw new EngineError('The deployment has no name the app can use.', 400);
  const files = (b.files && typeof b.files === 'object' ? b.files : {}) as Record<string, any>;
  const plan = files['plan.json'];
  const texts = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (!plan || typeof plan !== 'object' || !texts(plan.adds) || !texts(plan.warnings) || !plan.modifies || typeof plan.modifies !== 'object' || !Object.values(plan.modifies).every(Array.isArray) || typeof plan.target !== 'string' || !plan.target
    || !/^[0-9a-f]{64}$/.test(String(plan.bundleHash)) || Number.isNaN(Date.parse(plan.created)) || (plan.blockers !== undefined && !texts(plan.blockers))) throw new EngineError(UNREADABLE, 400);
  for (const f of RECORD_TEXT) if (files[f] !== undefined && typeof files[f] !== 'string') throw new EngineError(`${f} can't be read.`, 400);
  if (files['approvals.json'] !== undefined && !Array.isArray(files['approvals.json'])) throw new EngineError("approvals.json can't be read.", 400);
  if (files[PEOPLE_FILE] !== undefined && !Array.isArray(files[PEOPLE_FILE])) throw new EngineError(`${PEOPLE_FILE} can't be read.`, 400);
  const policy = policyOf(o);
  // Which stage it is for the app goes by the tenant. What the developer checked is said with the notes; a check in the app can't come from outside.
  const at = stages(o).find((s) => sameTenant(stageClient(s)?.tenantName ?? '', plan.target));
  plan.production = isProduction(policy, { stage: at?.name ?? (typeof plan.stage === 'string' ? plan.stage : undefined), target: plan.target });
  for (const f of ['checked', 'toCheck', 'notesBefore', 'plannedFor']) delete plan[f];
  try { plan.risk = riskNow(plan as Plan); } catch { /* said as the pipeline rated it */ }
  if (typeof plan.from !== 'string') delete plan.from; else plan.from = plainText(plan.from, 200);
  if (b.approveIn === 'app' && !key.approve) throw new EngineError(`The pipeline takes its approvals from the app, but that is off for the key "${key.name}". An admin switches it on under Settings, Pipelines.`, 409);
  const id = recordId(key.name, ticket);
  const link: PipelineMeta = {
    tool: plainText(b.tool, 40) || 'Pipeline', url: /^https?:\/\/[^\s"'<>\\]+$/i.test(String(b.url ?? '')) ? String(b.url).slice(0, 500) : '', repository: plainText(b.repository),
    keyId: key.id, keyName: key.name, ticket, approveIn: b.approveIn === 'app' ? 'app' : 'pipeline', ...(key.approve && b.approveIn !== 'app' ? { goesAround: true } : {}),
    reviewers: (Array.isArray(b.reviewers) ? b.reviewers : []).filter(texts).slice(0, 50).map((w: string[]) => w.map((x) => plainText(x, 200)).filter(Boolean).slice(0, 6)),
    writers: (Array.isArray(b.writers) ? b.writers : []).filter(texts).slice(0, 200).map((w: string[]) => w.map((x) => plainText(x, 200)).filter(Boolean).slice(0, 6)),
    problems: (texts(b.problems) ? (b.problems as string[]) : []).slice(0, 100).map((x) => plainText(x, 1000)), receivedAt: new Date().toISOString(),
    ...(b.doing === 'deploying' || b.doing === 'rolling back' ? { doing: b.doing } : {}),
  };
  let reviewedNow = false;
  const isNew = await withLock(dataDirOf(o), `pipeline-${id}`, `Deployment ${id}`, async () => {
    const had = openRun(o, id);
    if (had && pipelineOf(had)?.keyId !== key.id) throw new EngineError(`There is another deployment named ${id}. Remove or rename one of the two pipelines' keys.`, 409);
    const before = had?.load<Plan>('plan.json');
    const fresh = before?.created !== plan.created;
    if (had && fresh) {
      if (Date.parse(plan.created) < Date.parse(before!.created)) throw new EngineError('The app has a later plan of this deployment.', 409);
      if (had.has('deploy.json')) throw new EngineError(`${ticket} was deployed already. A new change needs a name of its own.`, 409);
      archivePlan(had, policy.keep_earlier_plans ?? 3);
      for (const f of ['withdrawn.json', 'deploy-journal.json', 'never-reached.json']) rmSync(join(had.dir, f), { force: true });
    } else if (had && before!.bundleHash !== plan.bundleHash) throw new EngineError('This plan is not the one the app has.', 409);
    const run = new Run(join(o.runsDir, id));
    const first = had && !fresh ? pipelineOf(had) : null;
    // Who wrote a plan is said once, with the plan: a later message can't leave somebody out.
    if (first) Object.assign(link, { writers: first.writers, reviewers: link.reviewers?.length ? link.reviewers : first.reviewers, problems: first.problems, approveIn: first.approveIn, repository: link.repository || first.repository });
    run.save(PIPELINE_FILE, link);
    // Which objects became which, so that every later deployment knows them, whoever makes it.
    const word = (v: unknown, most: number): boolean => typeof v === 'string' && !!v && v.length <= most;
    const pairs = (Array.isArray(b.pairs) ? b.pairs as NamePair[] : []).slice(0, 50_000).filter((x) => x && NAMEABLE.has(x.type) && word(x.from, 1000) && word(x.fromId, 100) && word(x.to, 1000) && word(x.toId, 100) && !Number.isNaN(Date.parse(x.at)))
      .map(({ type, from, fromId, to, toId, at }) => ({ type, from, fromId, to, toId, at }));
    if (pairs.length && typeof plan.target === 'string') rememberPairs(dataDirOf(o), plan.target, pairs);
    // What the pipeline's rollback deleted is no longer there, and nobody deleted it by hand.
    const undone = files['rollback.json'] as { at?: string; deleted?: unknown } | undefined, gone = new Set((texts(undone?.deleted) ? (undone!.deleted as string[]) : []).map((k) => k.toLowerCase()));
    if (gone.size && typeof plan.target === 'string') forgetPairs(dataDirOf(o), plan.target, pairsFor(dataDirOf(o), plan.target).filter((x) => gone.has(`${x.type}::${x.to}`.toLowerCase()) && !(Date.parse(x.at) > Date.parse(String(undone!.at)))).map((x) => x.toId));
    for (const f of RECORD_JSON) {
      // Approvals given here are the app's to keep, whatever the pipeline has.
      if (files[f] === undefined || (f === 'approvals.json' && link.approveIn === 'app')) continue;
      run.save(f, files[f]);
    }
    reviewedNow = !fresh && !first?.reviewers?.length && !!link.reviewers?.length;
    if (typeof files['plan.md'] === 'string') run.save('plan.md', files['plan.md']);
    if (typeof files['audit.jsonl'] === 'string') run.save(PIPELINE_AUDIT, files['audit.jsonl']);
    try { run.save('report.html', render(run)); summary(run, dataDirOf(o), policy); } catch {
      // Something its pages need isn't there: nothing of it is kept, rather than a deployment nobody can open.
      if (!had) rmSync(run.dir, { recursive: true, force: true });
      throw new EngineError(UNREADABLE, 400);
    }
    return fresh;
  });
  const run = mustRun(o, id);
  const stage = stages(o).find((s) => sameTenant(stageClient(s)?.tenantName ?? '', plan.target));
  const wrote = !!(files['deploy.json'] || files['deploy-journal.json'] || files['rollback.json']);
  if (wrote && stage) markDeployed(dataDirOf(o), stage.name, [...plan.adds, ...Object.keys(plan.modifies)]);
  // A review that came after the plan: now it is the manager's turn.
  // A point without a note: the pipeline stops, and nobody is asked before the note is there.
  if ((isNew || reviewedNow) && link.approveIn === 'app' && !link.problems.length && !plan.notesMissing?.length && !wrote) {
    await tellApprovers(policy, run, plan, link, client(o, 'target'), approvalsOf(run, policy, dataDirOf(o)));
  }
  if (files['verify.json'] || files['rollback.json']) await exportEvidence(run, policy, link.keyName, files['rollback.json'] ? 'rolled back by a pipeline' : 'deployed by a pipeline').catch(() => null);
  const held = listDeployments(o).find((s) => s.id === id)?.held ?? null;
  return { id, url: pageAddress(policy, id), approveIn: link.approveIn, note: held };
}

/** A plan of a pipeline, said to its approvers. What another computer sent is plain text here. */
async function tellApprovers(policy: Policy, run: Run, plan: Plan, link: PipelineMeta, c: IscClient | null, approvals: Approval[] = [], reminder = false): Promise<void> {
  const asks = requirementsNow(policy, plan).some((r) => r.count > 0);
  const names = await namesInRun(run, c, policy.roles.deployers.users.slice(0, 5));
  const ask = asksFor({ ...plan, analysis: { ...(plan.analysis ?? {}), reach: (Array.isArray(plan.analysis?.reach) ? plan.analysis.reach : []).filter((r: any) => typeof r?.key === 'string' && typeof r.what === 'string') } } as Plan, `${called(names, plainText(plan.author))}, in ${link.tool},`, tenantWord(plan.target), { approvals, names, policy, tool: link.tool, why: nextLevel(policy, plan, approvals)?.why });
  ask.lead = plainText(ask.lead, 600); ask.attention = ask.attention?.map((a) => ({ ...a, text: plainText(a.text, 1000) })); ask.facts = ask.facts.map(([a, b]) => [a, b.split('\n').map((x) => plainText(x)).join('\n')]);
  await notify(policy, { event: 'planned', machineOnly: !asks, runId: run.id, ticket: plan.ticket, title: plainText(plan.title), target: tenantWord(plan.target), actor: plainText(plan.author),
    summary: `Planned in ${link.tool}${asks ? ' and waiting for approval here' : ', no approval is needed'}: ${plan.adds.length} new, ${Object.keys(plan.modifies).length} changed.`, 
    ...ask, details: [], names, production: !!plan.production, ...askedOf(nextLevel(policy, plan, approvals), requirementsNow(policy, plan), reminder) }, c).catch(() => []);
}

const pageAddress = (policy: Policy, id: string): string => {
  const base = String(policy.app_url || process.env.WEBSITE_URL || '').trim().replace(/\/+$/, '');
  return base ? `${base}/#/deployment?id=${encodeURIComponent(id)}` : '';
};

/** Whether a pipeline may deploy a plan: approved here, by whom, and nothing in its way. */
async function pipelineApprovals(o: EngineOptions, key: PipelineKey, ticket: string, q: Record<string, string>): Promise<Record<string, unknown>> {
  const policy = policyOf(o);
  const id = recordId(key.name, ticket);
  const run = openRun(o, id);
  const url = pageAddress(policy, id);
  const no = (state: 'waiting' | 'refused', text: string) => ({ state, text, url });
  const link = run && pipelineOf(run);
  if (!run || !link || link.keyId !== key.id) return no('refused', 'The app has no plan of this deployment, so nobody could approve it. Plan it again.');
  if (!key.approve || link.approveIn !== 'app') return no('refused', `Approvals in the app are off for "${key.name}".`);
  const p = run.load<Plan>('plan.json');
  if (p.created !== q.planned || p.bundleHash !== q.bundle) return no('refused', 'The plan in the app is another one than the one to be deployed. Plan it again.');
  if (run.has('withdrawn.json')) return no('refused', `Withdrawn in the app by ${run.load<Withdrawal>('withdrawn.json').by}.`);
  if (link.problems.length) return no('refused', `This plan needs fixing: ${link.problems[0]}`);
  const approvals = approvalsOf(run, policy, dataDirOf(o));
  const rejected = approvals.find((a) => a.decision === 'reject' && a.bundleHash === p.bundleHash);
  if (rejected) return no('refused', `${rejected.sendBack ? 'Sent back for changes' : 'Rejected'} in the app by ${rejected.approver}: ${rejected.comment}`);
  const yes = approvals.filter((a) => a.decision === 'approve' && !a.lapsed && !approvalEnded(policy, a, p) && a.bundleHash === p.bundleHash);
  const open = requirementStates(requirementsNow(policy, p), new Set(yes.map((a) => a.approver.toLowerCase())), yes).filter((r) => !r.met);
  if (open.length) return no('waiting', `Not approved in the app yet: ${open.map((r) => `${r.name} ${r.have.length} of ${r.count}`).join(', ')}.`);
  const held = listDeployments(o).find((s) => s.id === id)?.held;
  if (held) return no('waiting', held);
  // Who deploys, under the name SailPoint has: an approver may go by another one in the pipeline.
  const deployer = plainText(q.deployer, 200);
  const find = personFinder(client(o, 'target'), policy.extras.pipeline_people);
  if (policy.forbid_approver_as_deployer && yes.some((a) => !a.pullRequest)) {
    const names = namesOf([deployer]);
    const who = names.length ? await find([deployer]) : null;
    const same = yes.filter((a) => !a.pullRequest).find((a) => names.includes(a.approver.toLowerCase()) || (who && a.approver.toLowerCase() === who.name.toLowerCase()));
    if (same) return no('refused', `${same.approver} approved this change and so can't deploy it. Somebody else has to start the deploy.`);
    if (!who) return no('refused', `Nobody in SailPoint was found for ${deployer || 'the person who deploys'}, so the app can't tell whether they approved it. An admin adds the person under Settings, Pipelines.`);
  }
  run.audit('approval-given-out', key.name, { deployer });
  return { state: 'approved', text: yes.length ? `Approved in the app by ${yes.map((a) => a.approver).join(', ')}.` : 'The settings of the app ask for no approval.', url, approvals: yes.map((a) => ({ ...a,
    alsoKnownAs: policy.extras.pipeline_people.filter((x) => x.person.toLowerCase() === a.approver.toLowerCase()).map((x) => x.pipeline) })) };
}

/** What a pipeline may ask with its key: hand in its records, and read whether its plan is approved. Nothing else. */
export async function handlePipeline(o: EngineOptions, key: PipelineKey, method: string, path: string, query: Record<string, string>, body: unknown, log: (e: unknown) => void = () => undefined): Promise<{ status: number; body: unknown }> {
  try {
    if (!featureOn(policyOf(o).extras, 'pipeline_records')) throw new EngineError(featureOffText('pipeline_records'), 409);
    await mustMatchLock(o);
    if (!key.lastUsed || Date.now() - Date.parse(key.lastUsed) > 60_000) {
      await withLock(dataDirOf(o), 'pipeline-keys', 'The pipeline keys', () => saveKeys(dataDirOf(o), readKeys(dataDirOf(o)).map((k) => (k.id === key.id ? { ...k, lastUsed: new Date().toISOString() } : k)))).catch(() => undefined);
    }
    if (method === 'POST' && path === '/deployments') return { status: 200, body: await takeRecords(o, key, (body ?? {}) as Record<string, any>) };
    const hit = /^\/deployments\/([^/]+)\/approvals$/.exec(path);
    if (method === 'GET' && hit) return { status: 200, body: await pipelineApprovals(o, key, decodeURIComponent(hit[1]), query) };
    if (method === 'GET' && path === '/names') return { status: 200, body: { pairs: pairsFor(dataDirOf(o), String(query.tenant ?? '')) } };
    return { status: 404, body: { error: 'Not found' } };
  } catch (e) {
    const status = typeof (e as { status?: unknown }).status === 'number' && e instanceof EngineError ? (e as EngineError).status : 500;
    if (status === 500) log(e);
    return { status, body: { error: status === 500 ? 'The app hit an error. Check its log.' : (e as Error).message } };
  }
}

// ------------------------------------------------------------------------------- report a problem

const APP_VERSION = (() => {
  try { return String(JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).version); } catch { return 'unknown'; }
})();

/**
 * A bundle to attach to a problem report. It holds what helps find a fault and nothing that names a tenant, a
 * person or an object: versions, which settings are switched on (not their values), counts, the steps that ran
 * and their error messages with names, addresses and quoted text taken out.
 */
export async function supportBundle(o: EngineOptions, viewer: Viewer | null, id?: string): Promise<{ name: string; base64: string }> {
  const { info } = aboutTheApp(o, viewer, id);
  const data = zip([{ name: 'support.json', data: Buffer.from(`${JSON.stringify(info, null, 2)}\n`) }, { name: 'READ-ME-FIRST.txt', data: Buffer.from(README_LINE) }]);
  return { name: `iscdm-problem-report-${new Date().toISOString().slice(0, 10)}.zip`, base64: data.toString('base64') };
}

const README_LINE = 'This file was made by "Report a problem" in ISC Deployment Manager. It was saved on your computer and sent to nobody.\nAttach it when you ask for help, and write what you did and what you expected.\n\nIt holds versions, which settings are set (not their values), counts, step names and error messages with names,\naddresses, ids and quoted text taken out. Read support.json before you attach it: it is plain text.\n';

/** GitHub refuses a longer address, and what is posted is in it. */
const LONGEST_LINK = 7000;

/** The product's own repository on GitHub, or '' when an admin switched links to it off. */
const publicPage = (o: EngineOptions): string => {
  const r = String((loadRules(dataDirOf(o)) as { product?: { repository?: string } }).product?.repository ?? '');
  return policyOf(o).public_reports !== false && /^[\w.-]+\/[\w.-]+$/.test(r) ? r : '';
};

/**
 * The text of an issue on the project's GitHub page: what the person typed and the facts of the problem report that
 * help most, with names taken out of both. The app posts nothing: the person opens the link and submits it, from
 * their own GitHub account. No link when an admin switched it off or no repository is named.
 */
export async function problemText(o: EngineOptions, viewer: Viewer | null, said: string, id?: string): Promise<{ title: string; body: string; url: string | null }> {
  const { info, plain } = aboutTheApp(o, viewer, id);
  // GitHub reads <name> as HTML and shows nothing.
  const shown = (t: string) => t.replace(/<([a-z]+)>/g, '[$1]');
  const words = shown(plain(said)).trim().slice(0, 3000);
  if (words.length < 10) throw new EngineError('Write what happened first: a sentence or two is enough.', 400);
  const first = words.split('\n')[0];
  const title = first.length > 90 ? `${first.slice(0, 87)}...` : first;
  const facts = [
    `- Version ${info.version}, Node.js ${info.node}, ${info.platform} ${info.arch}, ${info.desktop ? 'on one computer' : 'team server'}`,
    `- Features on: ${info.features.join(', ') || 'none'}`,
    ...(info.deployment ? [`- Deployment: ${info.deployment.status}, ${info.deployment.adds} new, ${info.deployment.modifies} changed (${info.deployment.types.join(', ')}), ${info.deployment.blockers} to fix, ${info.deployment.warnings} warnings`] : []),
  ];
  const errors = info.jobs.filter((j) => j.error).slice(0, 5).map((j) => `- ${j.kind}, ${j.status}: ${shown(String(j.error)).slice(0, 400)}`);
  const text = () => `### What happened\n\n${words}\n\n### About the app\n\n${facts.join('\n')}\n${errors.length ? `\n### Last errors\n\n${errors.join('\n')}\n` : ''}\nMade with "Report a problem". Names of people, tenants and objects, addresses and secrets the app knows were taken out.\n`;
  const repository = publicPage(o);
  const link = () => `https://github.com/${repository}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(text())}`;
  while (link().length > LONGEST_LINK && errors.length) errors.pop();
  const on = !!repository;
  if (on && link().length > LONGEST_LINK) throw new EngineError('That is too long for GitHub. Shorten it, or save the file instead and attach it.', 400);
  return { title, body: text(), url: on ? link() : null };
}

/** What a problem report holds, and how names are taken out of a text. */
function aboutTheApp(o: EngineOptions, viewer: Viewer | null, id?: string) {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const p = policyOf(o);
  const all = listDeployments(o);
  const tenants = [...new Set([client(o, 'source')?.tenantName, client(o, 'target')?.tenantName, ...stages(o).map((s) => { try { return IscClient.fromEnv(s.target_prefix).tenantName; } catch { return undefined; } }), ...all.map((d) => d.target)].filter((t): t is string => !!t))];
  // Every name this app has written down: deployments with their people, titles and objects, stages, and people in Settings.
  const names = new Map<string, string>();
  const add = (word: string, ...list: unknown[]) => { for (const n of list) if (typeof n === 'string' && n.trim().length > 2) names.set(n.trim(), word); };
  add('<stage>', ...stages(o).map((s) => s.name).filter((n) => n !== 'target'));
  for (const d of all) {
    let keys: string[] = [];
    try { const q = openRun(o, d.id)!.load<Plan>('plan.json'); keys = [...q.adds, ...Object.keys(q.modifies ?? {})]; } catch { /* a run that can't be read names nothing */ }
    for (const k of keys) add('<name>', k.split('::').slice(1).join('::'));
    add('<title>', d.title); add('<deployment>', d.id, d.ticket);
    add('<person>', d.author, d.deployedBy, d.rolledBackBy, ...(d.approvedBy ?? []));
  }
  add('<person>', viewer.name, ...Object.values(p.roles).flatMap((r) => r.users));
  tenants.forEach((n, i) => names.set(n, `tenant-${i + 1}`));
  const known = [...names].sort((a, b) => b[0].length - a[0].length);
  /** Names, addresses and ids out of what a person typed: their own quotes stay. */
  const plain = (text: unknown): string => {
    let t = String(text ?? '');
    for (const [n, word] of known) t = t.split(n).join(word);
    return t.replace(/https?:\/\/[^\s"')]+/g, '<address>').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
      .replace(/\b[0-9a-f]{32}\b/gi, '<id>').replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>');
  };
  const scrub = (text: unknown): string => {
    let t = String(text ?? '');
    for (const [n, word] of known) t = t.split(n).join(word);
    // An object as the app writes it: TYPE::name, up to what can't be part of the sentence's name.
    t = t.replace(/\b([A-Z][A-Z_]+)::[^:;,()\n]+/g, '$1::<name>');
    return t.replace(/https?:\/\/[^\s"')]+/g, '<address>').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
      .replace(/"[^"]{1,200}"/g, '"<text>"').replace(/\b[0-9a-f]{32}\b/gi, '<id>').replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>');
  };
  const shape = (v: unknown): unknown => {
    if (Array.isArray(v)) return `list of ${v.length}`;
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [scrub(k), shape(x)]));
    if (typeof v === 'string') return v === '' ? 'empty' : 'set';
    return v;
  };
  const jobsDir = join(dataDirOf(o), 'jobs');
  const jobs = existsSync(jobsDir)
    ? readdirSync(jobsDir).map((f) => { try { return getJob(dataDirOf(o), f.replace(/\.json$/, '')) ?? (JSON.parse(readText(join(jobsDir, f))) as JobRecord); } catch { return null; } })
      .filter((j): j is JobRecord => !!j && (!id || j.runId === id)).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 40)
      .map((j) => ({ kind: j.kind, status: j.status, step: scrub(j.step), startedAt: j.startedAt, finishedAt: j.finishedAt ?? null, error: j.error ? scrub(j.error) : null }))
    : [];
  const one = id ? openRun(o, id) : null;
  const deployment = one ? (() => {
    const plan = one.load<Plan>('plan.json');
    return {
      status: summary(one, dataDirOf(o)).status, adds: plan.adds.length, modifies: Object.keys(plan.modifies ?? {}).length,
      blockers: plan.blockers.length, warnings: plan.warnings.length, risk: plan.risk?.level ?? null,
      types: [...new Set([...plan.adds, ...Object.keys(plan.modifies ?? {})].map((k) => k.split('::')[0]))].sort(),
      events: one.events().map((e) => ({ at: e.at, event: e.event })),
      activityProblem: one.activityProblem() ? 'the activity record does not join up' : null,
    };
  })() : null;
  const info = {
    about: 'ISC Deployment Manager problem report. No tenant, person or object names, no addresses, no secrets.',
    made: new Date().toISOString(), version: APP_VERSION, rules: (loadRules(dataDirOf(o)) as { version?: string }).version ?? null,
    node: process.version, platform: process.platform, arch: process.arch, desktop: process.env.ISCDM_WEB === '1' ? false : true,
    tenantsConnected: tenants.length, deployments: all.length,
    features: Object.entries(p.extras.features).filter(([, on]) => on).map(([k]) => k), readOnly: !!p.read_only,
    settings: shape({ ...p, extras: { ...p.extras, features: undefined } }),
    deployment, jobs,
  };
  return { info, plain };
}

// ------------------------------------------------------------------------------- newer release

type LatestRelease = { tag: string; url: string } | null;
let fetchLatest = async (repository: string): Promise<LatestRelease> => {
  if (process.env.ISCDM_UPDATE_CHECK === 'off') return null;
  const r = await web(`https://api.github.com/repos/${repository}/releases/latest`, { headers: { accept: 'application/vnd.github+json' } });
  if (!r.ok) return null;
  const j = (await r.json()) as { tag_name?: string; html_url?: string };
  return j.tag_name ? { tag: j.tag_name, url: String(j.html_url ?? '') } : null;
};
/** For tests: where the latest release is read from. */
export function useReleaseLookup(fn: typeof fetchLatest): void { fetchLatest = fn; }

const newer = (a: string, b: string): boolean => {
  const n = (v: string) => v.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

/**
 * Whether a newer release exists (asked of GitHub at most twice a day; the answer is kept in the data folder).
 * Off when Settings says so, or when the rules file names no repository. Only the version number is compared:
 * nothing is downloaded or installed.
 */
export async function updateCheck(o: EngineOptions): Promise<{ current: string; latest: string; url: string } | null> {
  const p = policyOf(o);
  const repository = String((loadRules(dataDirOf(o)) as { product?: { repository?: string } }).product?.repository ?? '');
  if (p.check_updates === false || !/^[\w.-]+\/[\w.-]+$/.test(repository)) return null;
  const file = join(dataDirOf(o), 'update-check.json');
  let seen: { at: string; tag: string; url: string } | null = null;
  try { seen = existsSync(file) ? JSON.parse(readText(file)) : null; } catch { seen = null; }
  if (!seen || Date.now() - Date.parse(seen.at) > 12 * 3600 * 1000) {
    try {
      const l = await fetchLatest(repository);
      if (l) { seen = { at: new Date().toISOString(), tag: l.tag, url: l.url }; writeFileSync(file, JSON.stringify(seen)); }
    } catch { /* offline: no banner */ }
  }
  return seen && newer(seen.tag, APP_VERSION) ? { current: APP_VERSION, latest: seen.tag.replace(/^v/i, ''), url: seen.url } : null;
}

// ------------------------------------------------------------------------------- drift alerts

export interface DriftStage {
  stage: string;
  tenant: string | null;
  latest: DriftReport | null;
  count: number;
  everyHours: number;
  /** Changed only through deployments (Settings): a change by hand is a violation. */
  onlyDeployments: boolean;
  running: boolean;
  lastJob: JobRecord | null;
}

const onlyByDeployment = (policy: Policy, stage: string): boolean => !!policy.drift.only_deployments?.includes(stage);
/** A tenant that is changed only through deployments is always watched. */
const hoursBetween = (policy: Policy, stage: string): number => policy.drift.every_hours || (onlyByDeployment(policy, stage) ? 6 : 0);

/** The last check per watched stage (lists capped for the screen). */
export async function driftStatus(o: EngineOptions, viewer: Viewer | null): Promise<DriftStage[]> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const policy = policyOf(o);
  return stages(o).filter((st) => !policy.drift.stages?.length || policy.drift.stages.includes(st.name) || onlyByDeployment(policy, st.name)).map((st) => {
    const latest = shownDrift(dataDirOf(o), st.name);
    const trimmed = latest ? { ...latest, added: latest.added.slice(0, 50), removed: latest.removed.slice(0, 50), changed: Object.fromEntries(Object.entries(latest.changed).slice(0, 50)) } : null;
    return { stage: st.name, tenant: stageClient(st)?.tenantName ?? null, latest: trimmed, count: driftCount(latest), everyHours: hoursBetween(policy, st.name), onlyDeployments: onlyByDeployment(policy, st.name), running: isBusy(`drift:${st.name}`, dataDirOf(o)), lastJob: lastJobFor(o, `drift:${st.name}`) };
  });
}

/** What was changed in every tenant without a deployment, for as long as Settings keeps it. */
export async function outsideHistory(o: EngineOptions, viewer: Viewer | null): Promise<{ changes: OutsideChange[]; keptDays: number; everyHours: number }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const { drift } = policyOf(o);
  const changes = stages(o).flatMap((st) => outsideChanges(dataDirOf(o), st.name)).sort((a, b) => b.foundAt.localeCompare(a.foundAt));
  return { changes: changes.slice(0, 20_000), keptDays: drift.keep_days ?? 365, everyHours: drift.every_hours };
}

async function mustApproveOrDeploy(o: EngineOptions, viewer: Viewer | null): Promise<Viewer> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const policy = policyOf(o);
  const dep = await checkRole(policy, 'deployers', viewer, client(o, 'target'));
  const app = await checkRole(policy, 'approvers', viewer, client(o, 'target'));
  if (!dep.allowed && !app.allowed) throw new EngineError('Only approvers and deployers can do this.', 403);
  return viewer;
}

async function runDrift(o: EngineOptions, st: Stage, actor: string, step: (s: string) => void = () => undefined): Promise<DriftReport> {
  const policy = policyOf(o);
  const before = latestDrift(dataDirOf(o), st.name);
  const r = await checkDrift(needStageClient(st), dataDirOf(o), st.name, actor, policy.drift.types, step, policy.drift.keep_days ?? 365);
  const n = driftCount(r);
  // Alert when something changed outside the app, once per distinct set of changes.
  const sig = (x: DriftReport | null) => (x ? JSON.stringify([x.added, x.removed, Object.keys(x.changed)]) : '');
  if (n && (sig(r) !== sig(before) || before?.accepted)) {
    const items = [...r.added.map((k) => `Created: ${k}`), ...r.removed.map((k) => `Deleted: ${k}`), ...Object.entries(r.changed).map(([k, f]) => `Changed: ${k} (${f.slice(0, 3).join(', ')}${f.length > 3 ? ', ...' : ''})`)];
    const rule = onlyByDeployment(policy, st.name);
    await notify(policy, {
      event: 'drift_found', runId: '', ticket: '', title: '', target: r.tenant, actor: '', ...(rule ? { alarm: true, heading: 'Changed by hand, against the rule' } : {}),
      summary: `${n} object${n === 1 ? '' : 's'} in ${r.tenant} (${st.name}) changed since ${r.baselineAt.slice(0, 10)} without a deployment. Somebody changed them directly in SailPoint, or SailPoint did.`,
      stage: st.name, detailsTitle: 'What changed', todo: rule ? 'Open the app: bring the objects back as they were, or record the change in Git and deploy it like any other.' : 'Open the app and review the changes. Accept them, or plan a deployment that sets them back.',
      lead: `${n} object${n === 1 ? ' was' : 's were'} changed in ${r.tenant} since ${r.baselineAt.slice(0, 10)} without a deployment.${rule ? ' This tenant is changed only through deployments.' : ''}`, facts: [['Tenant', `${r.tenant} (${st.name})`], ['Changed by', 'Somebody working directly in SailPoint, or SailPoint itself']],
      // An object SailPoint holds without a name is known by its id only.
      details: [...items.map((x) => x.replace(/::[0-9a-f]{32}(?= |$)/, (id) => `${id} (it has no name)`)).slice(0, 15), ...(items.length > 15 ? [`and ${items.length - 15} more`] : [])],
      home: true,
    }, needStageClient(st)).catch(() => []);
  }
  return r;
}

/** Starts a drift check for one stage now. */
export async function startDriftCheck(o: EngineOptions, viewer: Viewer | null, stageName?: string): Promise<JobRecord> {
  const who = await mustApproveOrDeploy(o, viewer);
  const st = stageNamed(o, stageName);
  needStageClient(st);
  return startJob(dataDirOf(o), 'drift', `drift:${st.name}`, who.name, async (step) => {
    const r = await runDrift(o, st, who.name, step);
    return { stage: st.name, changes: driftCount(r), baselineCreated: !!r.baselineCreated };
  });
}

/** Makes the tenant as last checked the new baseline. */
export async function acceptDriftNow(o: EngineOptions, viewer: Viewer | null, stageName?: string, reason = ''): Promise<DriftReport> {
  const who = await mustApproveOrDeploy(o, viewer);
  const st = stageNamed(o, stageName);
  if (onlyByDeployment(policyOf(o), st.name) && reason.trim().length < 5) throw new EngineError('This tenant is changed only through deployments. Say why the change is accepted; it is kept with the history.', 400);
  try {
    return acceptDrift(dataDirOf(o), st.name, who.name, reason.trim().slice(0, 500));
  } catch (e) {
    throw new EngineError((e as Error).message, 409);
  }
}

/** What was changed by hand in this tenant, as last checked. */
function byHand(o: EngineOptions, stage: string): { latest: DriftReport; changed: string[] } {
  const latest = latestDrift(dataDirOf(o), stage);
  if (!latest || latest.accepted || !driftCount(latest)) throw new EngineError('Nothing was changed by hand since the last check.', 409);
  return { latest, changed: Object.keys(latest.changed) };
}

/** Plans everything that was changed by hand back to how it was: an ordinary deployment, with its checks and approvals. */
export async function bringBack(o: EngineOptions, viewer: Viewer | null, body: { stage?: string; ticket?: string }): Promise<JobRecord & { deploymentId: string; left: string[] }> {
  await mustHaveRole(o, 'authors', viewer);
  const policy = policyOf(o), st = stageNamed(o, body.stage), { latest, changed } = byHand(o, st.name), left: string[] = [];
  const typeOf = (k: string) => k.split('::')[0];
  // A source that is there keeps its passwords, as only its other fields are written. One that is gone can't come back from a copy without them.
  const keys = [...changed, ...latest.removed].filter((k) => { const why = typeOf(k) === 'SOURCE' && k in latest.changed ? null : NOT_RESTORED[typeOf(k)]; if (why) left.push(`${k}: ${why}`); return !why; });
  const may = cleanDeletes(latest.added), deletes = featureOn(policy.extras, 'deletes') ? may : [];
  for (const k of latest.added.filter((x) => !deletes.includes(x))) left.push(`${k}: it was added by hand. ${may.includes(k) ? 'An admin can switch on "Delete in the target" under Settings, Features; then it is deleted with the rest.' : 'Delete it in SailPoint.'}`);
  if (!keys.length && !deletes.length) throw new EngineError(`None of it can be brought back by the app. ${left.slice(0, 5).join(' ')}`, 409);
  const job = await startPlan(o, viewer, { ticket: String(body.ticket ?? ''), title: `Bring ${latest.tenant} back to how it was before changes by hand`, keys, deletes, canaries: [], stage: st.name, restore: { run: BASELINE, side: 'before' } });
  return { ...job, left };
}

/** Prepares the files of what was changed by hand, to record it in Git. Confirmed and pushed on the Export to Git page. */
export async function recordInGit(o: EngineOptions, viewer: Viewer | null, body: { stage?: string }): Promise<JobRecord> {
  const who = await mustHaveRole(o, 'authors', viewer);
  if (!policyOf(o).extras.features.git_export) throw new EngineError(featureOffText('git_export'), 409);
  const st = stageNamed(o, body.stage), { latest, changed } = byHand(o, st.name);
  return startJob(dataDirOf(o), 'export', `git-export-${Date.now().toString(36)}`, who.name, async (step) => ({ id: (await gitPreview(o, viewer, { keys: [...latest.added, ...changed], side: st.name, gone: latest.removed }, step)).id }));
}

/** Keeps a copy of whole tenants in Git at set times, each on a branch of its own: configuration/<tenant>. */
export async function runDueCopies(o: EngineOptions, at = new Date()): Promise<{ tenant: string; changed: number; error?: string }[]> {
  const policy = policyOf(o), g = policy.extras.git, access = repoAccess();
  if (!g.copy_every_hours || !g.push || !featureOn(policy.extras, 'git_export')) return [];
  const file = join(dataDirOf(o), 'cache', 'git-copies.json');
  const known: Record<string, CopyState> = existsSync(file) ? JSON.parse(readText(file)) : {};
  const out: { tenant: string; changed: number; error?: string }[] = [];
  for (const name of g.copy_of) {
    if (known[name] && at.getTime() - Date.parse(known[name].at) < g.copy_every_hours * 3600_000) continue;
    const c = name === 'sandbox' ? client(o, 'source') : stageClient(stages(o).find((x) => x.name === name) ?? ({} as Stage));
    if (!c) continue;
    const state: CopyState = { at: at.toISOString(), tenant: c.tenantName, branch: `configuration/${branchName(c.tenantName)}`, changed: 0, commit: known[name]?.commit ?? null };
    try {
      if (!access) throw new EngineError('No repository is connected (Settings, Connections).', 409);
      const doc = await exportConfig(c, undefined, 'iscdm copy for Git'), items = exportable(doc.objects, g.never_export);
      const pv = stageExport(items, [], join(dataDirOf(o), 'git-exports'), '', await exportExtras(c, doc.objects, items, dataDirOf(o)));
      const r = await keepCopy(pv, { access: { ...access, url: checkUrl(access.url) }, workDir: join(dataDirOf(o), 'git-work', 'copy'), subfolder: checkFolder(g.subfolder), branch: state.branch, message: `Configuration of ${c.tenantName}, ${at.toISOString().slice(0, 16).replace('T', ' ')} UTC` });
      state.changed = r.changed; if (r.commit) state.commit = r.commit;
    } catch (e) { state.error = (e as Error).message.slice(0, 400); }
    known[name] = state;
    makeDir(join(dataDirOf(o), 'cache'));
    writeFileSync(file, JSON.stringify(known));
    out.push({ tenant: c.tenantName, changed: state.changed, ...(state.error ? { error: state.error } : {}) });
  }
  return out;
}
interface CopyState { at: string; tenant: string; branch: string; changed: number; commit: string | null; error?: string }
export function gitCopies(o: EngineOptions): Record<string, CopyState> { const f = join(dataDirOf(o), 'cache', 'git-copies.json'); return existsSync(f) ? JSON.parse(readText(f)) : {}; }

export async function runDueDrift(o: EngineOptions, at = new Date()): Promise<{ stage: string; changes: number }[]> {
  const policy = policyOf(o);
  const out: { stage: string; changes: number }[] = [];
  for (const st of stages(o)) {
    if (policy.drift.stages?.length && !policy.drift.stages.includes(st.name) && !onlyByDeployment(policy, st.name)) continue;
    if (!driftDue(dataDirOf(o), st.name, hoursBetween(policy, st.name), at) || !stageClient(st)) continue;
    const r = await runDrift(o, st, 'drift check');
    out.push({ stage: st.name, changes: driftCount(r) });
  }
  return out;
}

// ------------------------------------------------------------------------------ approver digest

export interface Digest {
  summary: string;
  lines: string[];
  waitingApproval: number;
  readyToDeploy: number;
  needsAttention: number;
  drift: number;
}

/** A rollback with a sentence for each thing it did, for the page. */
const withLines = (r: ReturnType<typeof rollbackOf>, adds: string[]) => (r ? { ...r, lines: rollbackLines(r, adds) } : null);

/** What is waiting for approvers and deployers. */
export function buildDigest(o: EngineOptions, at = new Date()): Digest {
  const policy = policyOf(o);
  const lines: string[] = [];
  let waitingApproval = 0;
  let readyToDeploy = 0;
  let needsAttention = 0;
  const age = (iso: string) => {
    const d = Math.floor((at.getTime() - new Date(iso).getTime()) / 86_400_000);
    return d <= 0 ? 'today' : d === 1 ? '1 day' : `${d} days`;
  };
  for (const s of listDeployments(o)) {
    const run = openRun(o, s.id);
    if (!run) continue;
    const p = run.load<Plan>('plan.json');
    const approvals = approvalsOf(run, policy, dataDirOf(o));
    const target = `${s.target}${s.stage && s.stage !== 'target' ? ` (${s.stage})` : ''}`;
    if (OPEN_LABELS.has(s.status)) {
      const valid = validApprovers(policy, p, approvals, bundleHashOf(run));
      const reqs = requirementStates(requirementsNow(policy, p), valid, approvals);
      const unmet = reqs.filter((r) => !r.met);
      if (unmet.length) {
        waitingApproval++;
        lines.push(`Needs approval: ${p.ticket || s.id} "${p.title}" to ${target}, ${unmet.map((r) => `${r.name}: ${r.have.length} of ${r.count}`).join(', ')}, waiting ${age(p.created)}${p.risk ? `, risk ${p.risk.level}` : ''}`);
      } else {
        readyToDeploy++;
        const win = windowProblem(policy, p.stage ?? 'target', at);
        lines.push(`Ready to deploy: ${p.ticket || s.id} "${p.title}" to ${target}${win ? ` (${win})` : ''}`);
      }
    } else if (s.tone === 'bad') {
      needsAttention++;
      lines.push(`Needs attention: ${p.ticket || s.id} "${p.title}" to ${target}: ${s.status}`);
    }
  }
  let drift = 0;
  for (const st of stages(o)) {
    const r = shownDrift(dataDirOf(o), st.name);
    const n = r && !r.accepted ? driftCount(r) : 0;
    if (n) {
      drift += n;
      lines.push(`${onlyByDeployment(policy, st.name) ? 'Changed by hand, against the rule' : 'Changed outside the app'}: ${n} object${n === 1 ? '' : 's'} in ${r!.tenant} (${st.name}), checked ${r!.at.slice(0, 16).replace('T', ' ')} UTC`);
    }
  }
  lines.push(...credentialsKnown(o).flatMap((c) => warningOf(c, at) ?? []));
  const parts = [
    waitingApproval && `${waitingApproval} deployment${waitingApproval === 1 ? ' waits' : 's wait'} for approval.`, readyToDeploy && `${readyToDeploy} ${readyToDeploy === 1 ? 'is' : 'are'} ready to deploy.`,
    needsAttention && `${needsAttention} need${needsAttention === 1 ? 's' : ''} attention.`, drift && `${drift} object${drift === 1 ? ' was' : 's were'} changed outside the app.`,
  ].filter(Boolean);
  return { summary: parts.length ? parts.join(' ') : 'Nothing is waiting.', lines, waitingApproval, readyToDeploy, needsAttention, drift };
}

/** Sends the digest when it is due (once per day at the set time). */
export async function runDueDigest(o: EngineOptions, at = new Date()): Promise<Digest | null> {
  const policy = policyOf(o);
  const d = policy.digest;
  if (!d?.at) return null;
  const tz = d.time_zone || 'UTC';
  const local = partsIn(at, tz);
  const [h, m] = d.at.split(':').map(Number);
  const days = d.days?.length ? d.days : [1, 2, 3, 4, 5];
  if (!days.includes(local.day) || local.minutes < h * 60 + (m || 0)) return null;
  const f = join(dataDirOf(o), 'digest.json');
  const last = existsSync(f) ? (JSON.parse(readText(f)) as { date: string }) : null;
  if (last?.date === local.date) return null;
  const dg = buildDigest(o, at);
  writeFileSync(f, JSON.stringify({ date: local.date, at: at.toISOString(), summary: dg.summary }));
  if (!dg.lines.length && !d.send_when_empty) return dg;
  await notify(policy, {
    event: 'digest', runId: '', ticket: '', title: '', target: '', actor: '',
    summary: dg.summary, details: dg.lines.slice(0, 30), detailsTitle: 'Details', todo: 'Open the app to see what waits for you.', facts: [], home: true,
  }, client(o, 'target')).catch(() => []);
  return dg;
}

// ------------------------------------------------------------------------------------ templates

export interface Template {
  id: string;
  name: string;
  description: string;
  keys: string[];
  canaries: string[];
  checks: Partial<Checks>;
  includeDependencies: 'required' | 'all' | false;
  title: string;
  /** "policy" for the admin's templates (read-only here), otherwise who saved it. */
  createdBy: string;
  createdAt: string;
  readOnly: boolean;
}

const templatesFile = (o: EngineOptions) => join(dataDirOf(o), 'templates.json');
const readTemplates = (o: EngineOptions): Template[] => (existsSync(templatesFile(o)) ? JSON.parse(readText(templatesFile(o))) : []);
const writeTemplates = (o: EngineOptions, list: Template[]) => {
  makeDir(dataDirOf(o));
  writeFileSync(templatesFile(o), JSON.stringify(list, null, 2));
};
const cleanKeys = (keys: unknown): string[] => [...new Set((Array.isArray(keys) ? keys : []).map(String).filter((k) => k.includes('::')))].slice(0, 20_000);

export async function listTemplates(o: EngineOptions, viewer: Viewer | null): Promise<Template[]> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const fromPolicy: Template[] = (policyOf(o).templates ?? []).map((t, i) => ({
    id: `policy-${i}`, name: t.name, description: t.description ?? '', keys: cleanKeys(t.keys), canaries: (t.canaries ?? []).map(String),
    checks: cleanChecks(t.checks ?? {}), includeDependencies: t.include_dependencies ?? false, title: t.title ?? '',
    createdBy: 'policy', createdAt: '', readOnly: true,
  }));
  const mine = readTemplates(o).map((t) => ({ ...t, readOnly: false }));
  return [...fromPolicy, ...mine].sort((a, b) => a.name.localeCompare(b.name));
}

/** Saves (or replaces, by name) an author's template. */
export async function saveTemplate(o: EngineOptions, viewer: Viewer | null, t: Partial<Template>): Promise<Template> {
  const who = await mustHaveRole(o, 'authors', viewer);
  const name = String(t.name ?? '').trim().slice(0, 120);
  if (!name) throw new EngineError('Name the template.', 400);
  const keys = cleanKeys(t.keys);
  if (!keys.length) throw new EngineError('A template needs at least one object.', 400);
  if ((policyOf(o).templates ?? []).some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new EngineError('Your admin already has a template with that name.', 409);
  const list = readTemplates(o);
  const existing = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (existing && existing.createdBy !== who.name) throw new EngineError(`${existing.createdBy} already has a template with that name.`, 409);
  const rec: Template = {
    id: existing?.id ?? `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name, description: String(t.description ?? '').slice(0, 500), keys,
    canaries: (Array.isArray(t.canaries) ? t.canaries : []).map(String).filter(Boolean).slice(0, 250),
    checks: cleanChecks(t.checks ?? {}),
    includeDependencies: t.includeDependencies === 'all' ? 'all' : t.includeDependencies === 'required' ? 'required' : false,
    title: String(t.title ?? '').slice(0, 200), createdBy: who.name, createdAt: now(), readOnly: false,
  };
  writeTemplates(o, [...list.filter((x) => x.id !== rec.id), rec]);
  return rec;
}

/** A template from an existing deployment: its chosen objects, test identities and the author's checks. */
export async function templateFromDeployment(o: EngineOptions, id: string, viewer: Viewer | null, name: string): Promise<Template> {
  const run = mustRun(o, id);
  const p = run.load<Plan>('plan.json');
  const included = new Set((p.includedDependencies ?? []).map((d) => d.key));
  const keys = run.load<ExportDoc>(run.has('bundle-source.json') ? 'bundle-source.json' : 'bundle.json').objects.map(keyOf).filter((k) => !included.has(k));
  const checks: Partial<Checks> = {};
  for (const k of CHECK_KEYS) if (p.checksChosen?.[k] === 'author' && p.checks) (checks as any)[k] = p.checks[k];
  const manual = Object.keys(run.load<Record<string, unknown>>('canaries-before.json', {})).filter((x) => !(p.autoTestIdentities ?? []).some((a) => a.id === x));
  return saveTemplate(o, viewer, {
    name, description: `From ${p.ticket || id}: ${p.title}`, keys, canaries: manual, checks,
    includeDependencies: included.size ? 'required' : false, title: p.title,
  });
}

export async function deleteTemplate(o: EngineOptions, viewer: Viewer | null, templateId: string): Promise<void> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const list = readTemplates(o);
  const t = list.find((x) => x.id === templateId);
  if (!t) throw new EngineError(templateId.startsWith('policy-') ? "Your admin's templates are changed in the policy." : 'Template not found.', 404);
  if (t.createdBy !== viewer.name) {
    const app = await checkRole(policyOf(o), 'approvers', viewer, client(o, 'target'));
    if (!app.allowed) throw new EngineError('Only the person who saved it or an approver can delete this template.', 403);
  }
  writeTemplates(o, list.filter((x) => x.id !== templateId));
}

// --------------------------------------------------------------------------------------- settings

/** The settings screen: everyone signed in may read; only admins may save. */
export async function getSettings(o: EngineOptions, viewer: Viewer | null): Promise<SettingsView> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const policy = policyOf(o);
  const target = client(o, 'target');
  const r = await checkRole(policy, 'admins', viewer, target);
  if (!r.allowed && !(await Promise.all((['authors', 'approvers', 'deployers'] as const).map((x) => checkRole(policy, x, viewer, target)))).some((x) => x.allowed)) {
    throw new EngineError('You can look at deployments. Settings are for the people who plan, approve, deploy or run this app.', 403);
  }
  const lock = await lockState(o, true);
  const current = readSettings(o.policyPath ?? null), status = await tenantAdminStatus(viewer, target);
  // Locked settings are read only for an admin of the app who is no admin of the SailPoint tenant: no button that can't work.
  const lockedOut = r.allowed && lock.on && lock.elsewhere === undefined && !status.isTenantAdmin;
  const counted = (l: { groups: string[]; users: string[] }[] | null) => Promise.all((l ?? []).map((x) => peopleIn(x, [], target)));
  return {
    levelProblems: await levelProblems(current.people, target).catch(() => ({ production: null, others: null })),
    strictRules: !!lock.strict || isStrict({ ...current.people, lock_in_tenant: lock.on }),
    pendingRules: ((p) => (p ? { id: p.id, at: p.at, by: p.by, lines: p.lines, mine: !!viewer && samePerson(p, viewer), until: new Date(Date.parse(p.at) + policy.approval_valid_days_production * 86_400_000).toISOString() } : null))(r.allowed ? await waitingRules(o) : null),
    approvalPath: stages(o).map((s) => { const tenant = stageClient(s)?.tenantName ?? ''; return { stage: s.name, tenant, production: isProduction(policy, { stage: s.name, target: tenant }) }; }),
    unknownPeople: r.allowed ? await nobodyHas(target, everyoneNamed(policy)) : [],
    levelPeople: { levels: await counted(policy.approval_levels.levels), other_levels: await counted(policy.approval_levels.other_levels) },
    carriedRules: policy.carried ?? [],
    settings: { ...current, people: { ...current.people, lock_in_tenant: lock.on } },
    version: versionOf(o.policyPath ?? null),
    canEdit: r.allowed && !lockedOut,
    editReason: lockedOut ? `They are locked ("Only this copy of the app may deploy"), so only an admin of the SailPoint tenant ${target?.tenantName ?? ''} can change them.` : r.allowed ? undefined : r.reason,
    stages: stagesOf(policy).map((s) => s.name),
    fileOnly: FILE_ONLY,
    gitCopies: gitCopies(o),
    sourceParts: SOURCE_PARTS.map(({ id, label, detail }) => ({ id, label, detail })),
    practices: PRACTICES.map(({ id, label, detail }) => ({ id, label, detail })),
    lastChange: lastSettingsChange(o.policyPath ?? null),
    connections: connectionsView(o, policy),
    setup: setupState(o, policy),
    groupsFrom: target?.tenantName ?? null, alone: worksAlone(),
    you: viewer ? { name: viewer.name, ...status } : undefined,
    lock,
    ...(r.allowed ? { storage: storageOf(o) } : {}),
  };
}

/** Where this server keeps its records, for admins: facts only, nothing here can be changed on the screen. */
export interface StorageView { folder: string; settingsFile: string | null; deployments: number; freeBytes: number | null; keyFrom: 'environment' | 'file'; usedBytes: number; largest: { id: string; bytes: number }[] }

/** Free space where the records are kept, for tests as well. Null: this file system doesn't tell. */
let freeSpace = (folder: string): number | null => { try { const f = statfsSync(folder); return f.bavail * f.bsize; } catch { return null; } };
export function useFreeSpace(fn: typeof freeSpace): void { freeSpace = fn; }
/** Below this nothing new is started: a deployment has to be able to keep its rollback point and what it wrote. */
const SPACE_NEEDED = 200 * 1024 * 1024;
const SPACE_LOW = 2 * 1024 * 1024 * 1024;
const megabytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.floor(n / 1024 ** 2)} MB`);
function mustHaveSpace(o: EngineOptions): void {
  const free = freeSpace(dataDirOf(o));
  if (free !== null && free < SPACE_NEEDED) throw new EngineError(`The disk this app keeps its records on has only ${megabytes(free)} left, so nothing new is started: a deployment has to keep its rollback point. Free some space (Settings, Where deployments are kept) or make the disk larger, then try again.`, 507);
}

function storageOf(o: EngineOptions): StorageView {
  const folder = dataDirOf(o);
  const freeBytes = freeSpace(folder);
  const runs = existsSync(o.runsDir) ? readdirSync(o.runsDir).map((id) => ({ id, bytes: bytesIn(join(o.runsDir, id)) })) : [];
  return { usedBytes: bytesIn(folder), largest: runs.sort((a, b) => b.bytes - a.bytes).slice(0, 5), folder, settingsFile: o.policyPath ?? null, deployments: listDeployments(o).length, freeBytes, keyFrom: process.env.ISCDM_SECRETS_KEY ? 'environment' : 'file' };
}

function connectionsView(o: EngineOptions, policy: Policy) {
  const groups = connectionGroups(policy.stages);
  return { groups, states: connectionStates(dataDirOf(o), groups), credentials: credentialsKnown(o) };
}

/** The SailPoint connections that are set, each once. */
function sailpointConnections(o: EngineOptions): { prefix: string; client: IscClient }[] {
  applyConnections(dataDirOf(o));
  const prefixes = new Set([o.sourcePrefix ?? 'ISC_SRC', o.targetPrefix ?? 'ISC_DST', ...policyOf(o).stages.map((s) => s.target_prefix)]);
  return [...prefixes].flatMap((prefix) => { try { return [{ prefix, client: IscClient.fromEnv(prefix) }]; } catch { return []; } });
}

/** What was last read about each connection's token or client. */
const credentialsKnown = (o: EngineOptions): Credential[] => sailpointConnections(o).flatMap(({ prefix, client: c }) => knownFor(dataDirOf(o), prefix, c.tenant.clientId) ?? []);

/** Reads the end date, the owner and the last use of every connection's token again. */
export async function lookAtCredentials(o: EngineOptions, viewer: Viewer | null): Promise<Credential[]> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  await mustHaveRole(o, 'admins', viewer);
  return Promise.all(sailpointConnections(o).map(({ prefix, client: c }) => lookAgain(dataDirOf(o), prefix, c)));
}

/** Once a day: looks at every connection, and tells the admins at 30, 14, 7 and 1 days before a token ends, when it has ended, and when a connection stops working. */
export async function runDueCredentials(o: EngineOptions, at = new Date()): Promise<string[]> {
  const policy = policyOf(o), said: string[] = [];
  for (const { prefix, client: c } of sailpointConnections(o)) {
    const was = knownFor(dataDirOf(o), prefix, c.tenant.clientId);
    if (was && at.getTime() - Date.parse(was.checkedAt) < 23 * 3600_000) continue;
    const now = await lookAgain(dataDirOf(o), prefix, c, at);
    const text = dueWarning(dataDirOf(o), now, at);
    if (!text) continue;
    said.push(text);
    await notify(policy, {
      event: 'credential_ends', runId: '', ticket: '', title: '', target: now.tenant, actor: '', summary: text, lead: text.split('. ')[0] + '.',
      todo: now.works && !ended(now, at) ? 'Set a later date for it in SailPoint, or enter a new client under Settings, Connections. Until then everything goes on as before.' : 'Set a later date for it in SailPoint, or enter a new client under Settings, Connections. Until then nothing can be planned, deployed or rolled back there.',
      facts: [['Name', now.name ?? ''], ['Owner', now.owner ?? ''], ['Ends', now.expires ? day(now.expires) : ''], ['Last used', now.lastUsed ? moment(now.lastUsed) : '']],
      details: [text], home: true,
    }, client(o, 'target')).catch(() => []);
  }
  return said;
}

/** Once a day: asks whether the SailPoint APIs the app uses still answer, and tells the admins what changed before a deployment needs it. */
export async function runDueApis(o: EngineOptions, at = new Date()): Promise<string[]> {
  const news = await checkApis(dataDirOf(o), [...new Map(sailpointConnections(o).map(({ client: c }) => [c.tenantName.toLowerCase(), c])).values()], at);
  for (const n of news) await notify(policyOf(o), {
    event: 'credential_ends', alarm: true, runId: '', ticket: '', title: '', target: n.tenant, actor: '', summary: n.lines.join(' '), heading: 'SailPoint changed an API',
    lead: `SailPoint changed ${n.lines.length === 1 ? 'an API' : `${n.lines.length} APIs`} that this app uses on ${n.tenant}.`,
    todo: 'Look at the list under Settings, SailPoint platform, and check whether a newer version of the app is there. Deployments that don\'t use this API go on as before.',
    facts: [], details: n.lines, detailsTitle: 'What changed', home: true,
  }, client(o, 'target')).catch(() => []);
  return news.flatMap((n) => n.lines);
}

/**
 * Saves connection settings entered on the screen (admins only). Secrets are stored encrypted and never
 * returned; the result shows only whether each is set.
 */
export async function saveConnectionSettings(o: EngineOptions, viewer: Viewer | null, changes: unknown): Promise<SettingsView & { changed: string[] }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  await mustHaveRole(o, 'admins', viewer);
  const list = (Array.isArray(changes) ? changes : []).map((c: any) => ({ key: String(c?.key ?? ''), value: c?.value === null || c?.value === undefined ? null : String(c.value) }));
  const policy = policyOf(o);
  const r = await withLock(dataDirOf(o), 'connections', 'Connections', () => saveConnections(dataDirOf(o), connectionGroups(policy.stages), list, viewer.name));
  if (r.problems.length) throw new EngineError(`Not saved:\n- ${r.problems.join('\n- ')}`, 400);
  // The security log starts here, not at the next round: what is done in the minutes between belongs to it.
  if (r.changed.some((k) => k.startsWith('SIEM_'))) { applyConnections(dataDirOf(o)); if (siemsSet().some((k) => !siemState(dataDirOf(o), k))) await forwardDue(o); }
  return { ...(await getSettings(o, viewer)), changed: r.changed.length ? ['connections'] : [] };
}

/** Checks a SailPoint connection (sandbox, target or a stage) by getting a token and reading one source. */
export async function testConnection(o: EngineOptions, viewer: Viewer | null, prefix: string): Promise<{ ok: boolean; message: string }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  await mustHaveRole(o, 'admins', viewer);
  if (prefix === 'ISCDM_GIT') {
    const access = repoAccess();
    if (!access) return { ok: false, message: 'Enter the address of the repository and save it first.' };
    const g = policyOf(o).extras.git;
    try {
      const commit = await branchCommit(access, g.read_branch);
      return { ok: true, message: `Read ${g.read_branch} at commit ${commit.slice(0, 12)}.` };
    } catch (e) { return { ok: false, message: (e as Error).message.slice(0, 300) }; }
  }
  if (/^siem-(splunk|sentinel|syslog)$/.test(prefix)) {
    const kind = prefix.slice(5) as SiemKind;
    applyConnections(dataDirOf(o));
    if (!siemsSet().includes(kind)) return { ok: false, message: 'Fill in and save the fields first.' };
    try { await sendTo(kind, [testRecord(viewer.name)]); } catch (e) { return { ok: false, message: (e as Error).message.slice(0, 300) }; }
    const st = siemState(dataDirOf(o), kind);
    return { ok: true, message: `A test record was sent to ${SIEM_NAMES[kind]}.${kind === 'syslog' ? ' Syslog gives no answer, so look there whether it arrived.' : ''}${st?.sentAt ? ` ${st.number.toLocaleString('en-US')} records sent so far, the last on ${moment(st.sentAt)}.` : ' New activity is sent from now on.'}` };
  }
  const policy = policyOf(o);
  const known = connectionGroups(policy.stages).some((g) => g.fields.some((f) => f.key === `${prefix}_CLIENT_ID`));
  if (!known) throw new EngineError('Unknown connection.', 400);
  let c: IscClient;
  try {
    c = IscClient.fromEnv(prefix);
  } catch (e) {
    return { ok: false, message: (e as Error).message.replace(/environment variable /i, '') };
  }
  try {
    await c.call('Connection test', () => c.api(SourcesApi).listSourcesV1({ limit: 1 } as any));
    const known = await lookAgain(dataDirOf(o), prefix, c);
    const ends = warningOf(known) ?? (known.expires ? `Its token ends on ${day(known.expires)}.` : '');
    return { ok: true, message: `Connected to ${c.tenantName}.${ends ? ` ${ends}` : ''}` };
  } catch (e) {
    return { ok: false, message: `Couldn't connect to ${c.tenantName}: ${(e as Error).message.slice(0, 200)}` };
  }
}

/** Null: SailPoint is reached through this proxy. */
export async function proxyProblem(net: { proxy: string; no_proxy: string; ca_file: string }, c: IscClient | null): Promise<string | null> {
  if (!c) return null;
  const host = new URL(c.tenant.baseUrl).hostname;
  if (net.no_proxy.split(/[\s,]+/).filter(Boolean).some((x) => x === '*' || host === x || host.endsWith(`.${x.replace(/^\*?\./, '')}`))) return null;
  const u = new URL(net.proxy);
  try {
    const r = await axios.get(`${c.tenant.baseUrl}/oauth/info`, { proxy: { protocol: u.protocol.slice(0, -1), host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) }, timeout: 15_000, validateStatus: () => true });
    if (r.status < 400) return null;
    return `through the proxy ${net.proxy} the app gets HTTP ${r.status} for ${host}. The proxy may not allow that address.`;
  } catch (e) {
    const { code, message } = e as Error & { code?: string };
    if (/CERT|SELF_SIGNED|UNABLE_TO/.test(String(code))) return net.ca_file ? null : `the proxy ${net.proxy} answers with a certificate the app doesn't know. Enter your company's certificate under "Extra trusted certificate".`;
    return `the app doesn't reach ${host} through the proxy ${net.proxy} (${message || code}). Check the address and the port.`;
  }
}

/** The rules for approvals as they stand: the people, the levels, the path, and whether only this copy deploys. */
const rulesNow = (o: EngineOptions, lockOn: boolean): Rules => { const s = readSettings(o.policyPath ?? null); return { people: { ...s.people, lock_in_tenant: lockOn }, stages: s.stages }; };

/** Every approver and admin hears of it at once, whatever is chosen under Notifications. */
async function tellRules(o: EngineOptions, heading: string, lead: string, todo: string, lines: PendingRules['lines'], done = false): Promise<void> {
  const policy = policyOf(o), c = client(o, 'target'), full = await fullNames(c, [...Object.values(policy.roles), ...policy.approval_levels.levels, ...(policy.approval_levels.other_levels ?? [])].flatMap((r) => r.users ?? []));
  // Full names, longest user name first, so that one name inside another stays whole.
  const named = (t: string): string => Object.entries(full).sort(([x], [y]) => y.length - x.length).reduce((s, [u, n]) => s.replace(new RegExp(`(?<![\\w.@-])${u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w@-]|\\.\\w)`, 'gi'), () => n), t);
  await notify(policy, { event: 'credential_ends', alarm: true, askedOf: policy.roles.approvers, home: true, runId: '', ticket: '', title: '', target: '', actor: '', summary: lead, heading, tone: 'todo', lead: named(lead), todo: named(todo), facts: lines.slice(0, 25).flatMap(([k, a, b]): [string, string][] => [[`${k}, ${done ? 'before' : 'today'}`, named(a)], [`${k}, ${done ? 'now' : 'after the change'}`, named(b)]]) }, c).catch(() => []);
}

/** A change that waits, or null. Nobody confirmed it for as long as an approval for Production is valid: it lapses. */
async function waitingRules(o: EngineOptions, at = new Date()): Promise<PendingRules | null> {
  const p = pendingRules(o.policyPath), days = policyOf(o).approval_valid_days_production;
  if (!p || at.getTime() - Date.parse(p.at) < days * 86_400_000) return p;
  dropPending(o.policyPath!);
  noteSettings(o.policyPath!, p.by, 'rules-lapsed');
  noteRules(o.policyPath!, { at: p.at, by: p.by, outcome: 'lapsed', lines: p.lines });
  await tellRules(o, 'The approval rules stay as they are', `${p.by} asked to change the approval rules, and nobody confirmed it within ${days} ${days === 1 ? 'day' : 'days'}. The rules stay as they are.`, 'You have nothing to do. An admin who still wants the change asks for it again.', p.lines);
  return null;
}

/** A second admin confirms what another one asked for. */
export async function confirmRules(o: EngineOptions, viewer: Viewer | null, id: string): Promise<SettingsView & { changed: string[] }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  await mustHaveRole(o, 'admins', viewer);
  const p = await waitingRules(o);
  if (!p || p.id !== id) throw new EngineError('This change is no longer waiting. Load the page again.', 409);
  if (samePerson(p, viewer)) throw new EngineError('You asked for this change, so another admin confirms it.', 403);
  const lock = await lockState(o, true), now = rulesNow(o, lock.on);
  if (rulesHash(now) !== p.base) { dropPending(o.policyPath!); throw new EngineError('The rules changed since this was asked for, so it no longer fits. Ask for it again.', 409); }
  return saveSettings(o, viewer, { ...readSettings(o.policyPath!), ...p.rules }, versionOf(o.policyPath!), p);
}

/** Another admin refuses it, or the one who asked takes it back. */
export async function refuseRules(o: EngineOptions, viewer: Viewer | null, id: string): Promise<SettingsView> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  await mustHaveRole(o, 'admins', viewer);
  const p = await waitingRules(o);
  if (!p || p.id !== id) throw new EngineError('This change is no longer waiting. Load the page again.', 409);
  dropPending(o.policyPath!);
  const own = samePerson(p, viewer);
  noteSettings(o.policyPath!, viewer.name, own ? 'rules-taken-back' : 'rules-refused');
  noteRules(o.policyPath!, { at: p.at, by: p.by, outcome: own ? 'taken back' : 'refused', ...(own ? {} : { refusedBy: viewer.name }), lines: p.lines });
  await tellRules(o, 'The approval rules stay as they are', own ? `${viewer.name} no longer wants to change the approval rules. They stay as they are.` : `${p.by} asked to change the approval rules, and ${viewer.name} refused. The rules stay as they are.`, 'You have nothing to do.', p.lines);
  return getSettings(o, viewer);
}
const samePerson = (p: PendingRules, v: Viewer): boolean => p.by.toLowerCase() === v.name.toLowerCase() || (!!p.byId && p.byId === v.identityId);

/** Everybody who is named in the lists of the settings and in the levels. */
const everyoneNamed = (p: Policy): string[] => [...Object.values(p.roles).flatMap((x) => x.users ?? []), ...[...p.approval_levels.levels, ...(p.approval_levels.other_levels ?? [])].flatMap((x) => x.users)];

/** Somebody added by email address, display name or uid is written as the user name SailPoint gives the app. What was there before stays as it is. */
async function asUserNames(c: IscClient | null, p: ReturnType<typeof validateSettings>['settings']['people'], before: string[]): Promise<{ given: string; is: string; full?: string }[]> {
  const lists = [p.admins, p.authors, p.deployers, p.viewers, ...p.levels.levels, ...(p.levels.other_levels ?? [])], had = new Set(before.map((u) => u.toLowerCase()));
  const found = (await nobodyHas(c, lists.flatMap((l) => l.users).filter((u) => !had.has(u.toLowerCase())))).filter((x) => x.is), by = new Map(found.map((x) => [x.given, x.is!]));
  for (const l of lists) if (l.users.some((u) => by.has(u))) l.users = l.users.map((u) => by.get(u) ?? u).filter((u, i, all) => all.findIndex((v) => v.toLowerCase() === u.toLowerCase()) === i);
  return found.map((x) => ({ given: x.given, is: x.is!, ...(x.full ? { full: x.full } : {}) }));
}

export async function saveSettings(o: EngineOptions, viewer: Viewer | null, input: unknown, version: string, confirms?: PendingRules): Promise<SettingsView & { changed: string[]; meant?: { given: string; is: string; full?: string }[] }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  if (!o.policyPath) throw new EngineError('This server has no policy file to save to (set ISCDM_POLICY).', 400);
  await mustHaveRole(o, 'admins', viewer);
  if (version !== versionOf(o.policyPath)) {
    throw new EngineError('Someone changed the settings since you opened them. Reload to see their changes, then make yours again.', 409);
  }
  const { settings, problems } = validateSettings(input, stagesOf(policyOf(o)).map((s) => s.name));
  if (problems.length) throw new EngineError(`Not saved:\n- ${problems.join('\n- ')}`, 400);
  const meant = confirms ? [] : await asUserNames(client(o, 'target'), settings.people, everyoneNamed(policyOf(o)));
  // An admin can't remove their own admin access by accident.
  const after = { ...policyOf(o), roles: { ...policyOf(o).roles, admins: settings.people.admins } };
  if (!(await checkRole(after, 'admins', viewer, client(o, 'target'))).allowed) {
    throw new EngineError('Not saved: you would no longer be an admin. Keep yourself in the admin list, or ask another admin to remove you.', 400);
  }
  // Nor shut themselves out of Deployments.
  const opens = { ...after, open_listed_only: settings.people.open_listed_only, roles: { ...after.roles, viewers: settings.people.viewers, authors: settings.people.authors, approvers: allApprovers(settings.people.levels), deployers: settings.people.deployers } };
  if (settings.people.open_listed_only && !settings.people.viewers.groups.length && !settings.people.viewers.users.length) {
    throw new EngineError('Not saved: "Tenant admins need to be listed too" needs at least one person or group under "Who can view the Deployments page".', 400);
  }
  if (!(await canOpen(opens, viewer, client(o, 'target')))) {
    throw new EngineError('Not saved: you would no longer be able to open Deployments. Add yourself (or a group you are in) under "Who can view the Deployments page" or the admin list first.', 400);
  }
  // Nor name a group that isn't there: a wrong name would leave nobody able to approve or deploy.
  const before = policyOf(o), groupsOf = (roles: Policy['roles']) => Object.values(roles).flatMap((r) => r.groups ?? []);
  const known = new Set(groupsOf(before.roles).map((g) => g.toLowerCase())), signIn = client(o, 'target');
  for (const g of new Set(groupsOf(opens.roles))) {
    if (known.has(g.toLowerCase()) || !signIn) continue;
    const why = await groupMembers(signIn, g).then(() => null, (e: Error) => (/^Governance group .* not found in /.test(e.message) ? e.message : null));
    if (why) throw new EngineError(`Not saved: ${why} Governance groups are read from ${signIn.tenantName}. Create the group there first, or correct the name.`, 400);
  }
  // Nor cut the app off from SailPoint: with a wrong proxy nobody could sign in to put it right.
  const net = settings.limits.network;
  if (net.proxy && net.proxy !== policyOf(o).network?.proxy) {
    const why = await proxyProblem(net, client(o, 'target') ?? client(o, 'source'));
    if (why) throw new EngineError(`Not saved: ${why}`, 400);
  }
  // Locked settings: only a SailPoint tenant admin changes them, or sets or removes the lock.
  const lock = await lockState(o, true);
  const wantLock = (input as { people?: { lock_in_tenant?: unknown } } | null)?.people?.lock_in_tenant === true;
  const target = client(o, 'target');
  // A lock of another copy of the app is not this one's to change, whoever asks: that would take the company's rules away.
  const ours = lock.elsewhere === undefined;
  const was0 = rulesNow(o, lock.on), next: Rules = { people: { ...settings.people, lock_in_tenant: ours ? wantLock : lock.on }, stages: settings.stages }, rulesChange = rulesHash(was0) !== rulesHash(next);
  // Levels that can't be finished would only show when a deployment waits for good.
  if (rulesChange) {
    const wrong = await levelProblems(settings.people, signIn);
    if (wrong.production) throw new EngineError(`Not saved. For Production: ${wrong.production}`, 400);
  }
  if (ours && (lock.on || wantLock)) {
    if (!target) throw new EngineError('Not saved: the settings lock needs the target tenant connection.', 400);
    // A change that waits was asked for by a tenant admin. The second person is any other admin of the app: no company needs two tenant admins.
    if (!confirms && !(await tenantAdminStatus(viewer, target)).isTenantAdmin) {
      throw new EngineError(`Not saved: the settings are locked in ${target.tenantName}. Only a SailPoint tenant admin can change them or the lock.`, 403);
    }
  }
  // The marker for pipelines goes in before the settings change and comes out after, so a pipeline is never let in too early.
  const appOnly = (from: DeployFrom) => from === 'sandbox' || from === 'git';
  const was = appOnly(policyOf(o).extras.git.deploy_from);
  const wanted = appOnly(settings.extras.git.deploy_from);
  const mark = async (on: boolean): Promise<void> => {
    for (const st of stages(o)) {
      const c = stageClient(st);
      if (!c) continue;
      try { await markAppOnly(c, on, viewer.name); } catch (e) {
        throw new EngineError(on
          ? `Not saved: a pipeline is told through ${c.tenantName} that only the app deploys, and that couldn't be written there: ${(e as Error).message}`
          : `The settings were saved here, but ${c.tenantName} still tells pipelines that only the app deploys: ${(e as Error).message}`, 502);
      }
    }
  };
  const policyPath = o.policyPath;
  // With strict rules one admin alone doesn't change them: the rest is saved, and this waits for another admin.
  if (rulesChange && !confirms && (lock.strict || isStrict(was0.people))) {
    const lines = rulesDiff(was0, next), rest = { ...settings, people: { ...settings.people, ...was0.people }, stages: was0.stages };
    // A file that was edited outside the app is not taken over by one admin either.
    if (!lock.matches) throw new EngineError(`Not saved: the settings file was changed outside the app, and the rules are strict. Put the file back as it was (policy.previous.json beside it is the one before the last save), then make your change here.`, 409);
    const saved = JSON.stringify(rest) === JSON.stringify(readSettings(policyPath)) ? [] : (await saveSettings(o, viewer, rest, version)).changed;
    keepPending(policyPath, { id: randomUUID(), at: new Date().toISOString(), by: viewer.name, byId: viewer.identityId ?? '', base: rulesHash(was0), rules: next, lines });
    noteSettings(policyPath, viewer.name, 'rules-asked');
    await tellRules(o, 'Please confirm new approval rules', `${viewer.name} wants to change the approval rules. A second admin has to confirm it first.`, `If you are an admin, open Settings, People and approvals, and press Confirm or Refuse. Until then the rules stay as they are. Everybody else has nothing to do.`, lines);
    return { ...(await getSettings(o, viewer)), changed: saved, meant };
  }
  if (wanted) await mark(true);
  const changed = await withLock(dataDirOf(o), 'settings', 'Settings', () => {
    // Checked again under the lock: another computer may have saved in between.
    if (version !== versionOf(policyPath)) {
      throw new EngineError('Someone changed the settings since you opened them. Reload to see their changes, then make yours again.', 409);
    }
    // A save by an admin in the app also accepts the file as it stands, after an edit made outside the app.
    acceptOutsideChange(policyPath, viewer.name);
    const sections = writeSettings(policyPath, settings, viewer.name);
    confirmSettings(policyPath, viewer.name);
    return sections;
  });
  if (was && !wanted) await mark(false);
  if (ours && (lock.on || wantLock)) {
    const site = process.env.WEBSITE_URL ?? '';
    for (const c of lockTenants(o)) {
      try {
        if (wantLock) await writeLock(c, { hash: versionOf(policyPath), at: new Date().toISOString(), by: viewer.name, home: homeOf(o, true), ...(site && !/\/\/(localhost|127\.)/.test(site) ? { address: site } : {}), ...(isStrict({ ...settings.people, lock_in_tenant: true }) ? { strict: true } : {}) });
        else await removeLock(c);
      } catch (e) {
        lockSeen.clear();
        throw new EngineError(`The settings were saved here, but the lock in ${c.tenantName} could not be ${wantLock ? 'updated' : 'removed'}: ${(e as Error).message}`, 502);
      }
    }
    lockSeen.clear();
    if (wantLock !== lock.on) noteSettings(policyPath, viewer.name, wantLock ? 'settings-lock-on' : 'settings-lock-off');
  }
  if (rulesChange) {
    const lines = rulesDiff(was0, next);
    noteRules(policyPath, { at: new Date().toISOString(), by: confirms?.by ?? viewer.name, ...(confirms ? { confirmedBy: viewer.name } : {}), lines });
    dropPending(policyPath);
    if (confirms) {
      noteSettings(policyPath, viewer.name, 'rules-confirmed');
      await tellRules(o, 'The approval rules changed', `${confirms.by} changed the approval rules, and ${viewer.name} confirmed it. They apply now.`, 'You have nothing to do. If this surprises you, ask one of the two.', lines, true);
    }
  }
  return { ...(await getSettings(o, viewer)), changed, meant };
}

// ------------------------------------------------------------------------------ platform observations

export interface PlatformView {
  tenants: {
    tenant: string;
    editedOutside: string | null;
    features: { feature: string; status: 'off' | 'fixed'; plain: string; next: string; firstSeen: string; lastSeen: string; count: number; fixedBy: string | null }[];
    limits: { call: string; source: 'published' | 'learned'; published: string | null; keptTo: string; refusalDays: string[]; lasting: boolean; lastSeen: string }[];
    notices: { id: string; kind: string; plain: string; next: string; firstSeen: string; lastSeen: string; count: number }[];
  }[];
  /** SailPoint's published allowances and what this app has used of them on each connected target. */
  published: { tenant: string; calls: { call: string; per: number; minutes: number; keptTo: number; used: number }[] }[];
  rulesVersion: string;
  canChange: boolean;
  /** The SailPoint APIs the app uses, and what the daily look at them found. */
  apis: ApiView;
}

/** What the app has learned about each tenant from SailPoint's answers (Settings › Platform). Everyone signed in may read. */
export async function getPlatform(o: EngineOptions, viewer: Viewer | null): Promise<PlatformView> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const policy = policyOf(o);
  const dir = join(dataDirOf(o), 'observations');
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.')).map((f) => f.slice(0, -5)) : [];
  // A tenant the app talked to once and isn't connected to any more keeps its file, and is not shown.
  const connected = new Set(sailpointConnections(o).map((c) => c.client.tenantName.toLowerCase()));
  const tenants = names.filter((n) => connected.has((observationsOf(n).tenant || n).toLowerCase())).sort().map((name) => {
    const obs = observationsOf(name);
    const t = obs.tenant || name;
    return {
      tenant: t,
      editedOutside: obs.editedOutside?.at ?? null,
      features: Object.entries(obs.features).map(([feature, f]) => ({
        feature, status: f.status, plain: f.plain, next: f.next, firstSeen: f.firstSeen, lastSeen: f.lastSeen, count: f.count, fixedBy: f.fixed?.by ?? null,
      })),
      limits: Object.entries(obs.limits).map(([call, l]) => {
        const key = (call in GATE_KINDS ? GATE_KINDS[call] : `call:${call}`) as Parameters<typeof allowanceOf>[1];
        const published = l.source === 'published' ? `${l.per} per ${l.minutes} minutes` : null;
        const kept = allowanceOf(t, key, call in GATE_KINDS ? policy.rate_limits[GATE_KINDS[call]] : null);
        return {
          call, source: l.source, published, keptTo: kept ? `${kept.per} per ${kept.minutes} minutes` : 'no limit kept',
          refusalDays: l.surpriseDays, lasting: !!l.lasting, lastSeen: l.lastSeen,
        };
      }),
      notices: Object.values(obs.notices).filter((n) => !n.id.startsWith('feature:') && !n.id.startsWith('limit:')
        && !(n.id.startsWith('deprecated:') && isReserve(n.id.slice(n.id.indexOf(' ') + 1), dataDirOf(o)))
        && !(n.id.startsWith('older-path:') && /answer \S*\{/.test(n.plain)))
        .map((n) => ({ id: n.id, kind: n.kind, plain: n.plain, next: n.next, firstSeen: n.firstSeen, lastSeen: n.lastSeen, count: n.count })),
    };
  });
  const r = await checkRole(policy, 'admins', viewer, client(o, 'target'));
  const targets = [...new Set(stages(o).map((s) => stageClient(s)?.tenantName).filter((t): t is string => !!t))];
  const published = await Promise.all(targets.map(async (tenant) => ({ tenant, calls: await publishedUse(tenant) })));
  return { tenants, published, rulesVersion: loadRules(dataDirOf(o)).version, canChange: r.allowed, apis: apiView(dataDirOf(o)) };
}

const GATE_KINDS: Record<string, 'confighub_deploys' | 'confighub_uploads' | 'connector_rule_deletes'> = {
  'POST /configuration-hub/v1/deploys': 'confighub_deploys',
  'POST /configuration-hub/v1/backups/uploads': 'confighub_uploads',
  'DELETE /connector-rules/v1/{id}': 'connector_rule_deletes',
};

/**
 * Admins: SailPoint has switched a feature back on (mark fixed), the allowance is confirmed (restore it), or a
 * notice has been dealt with (dismiss it). Each change is kept in the data folder's platform log.
 */
export async function changePlatform(o: EngineOptions, viewer: Viewer | null,
  req: { tenant: string; action: 'mark-fixed' | 'restore-limit' | 'dismiss'; feature?: string; call?: string; notice?: string }): Promise<PlatformView> {
  const who = await mustHaveRole(o, 'admins', viewer);
  const tenant = String(req.tenant ?? '');
  if (!tenant) throw new EngineError('Which tenant?', 400);
  if (req.action === 'mark-fixed') {
    if (!req.feature) throw new EngineError('Which feature?', 400);
    await changeObservations(tenant, (obs) => markFeatureFixed(obs, req.feature!, who.name));
  } else if (req.action === 'restore-limit') {
    if (!req.call) throw new EngineError('Which call?', 400);
    await restoreAllowance(tenant, req.call);
  } else if (req.action === 'dismiss') {
    if (!req.notice) throw new EngineError('Which notice?', 400);
    await changeObservations(tenant, (obs) => {
      delete obs.notices[req.notice!];
      if (req.notice === 'edited-outside') delete obs.editedOutside;
    });
  } else {
    throw new EngineError('Unknown change.', 400);
  }
  const log = join(dataDirOf(o), 'observations', 'changes.jsonl');
  makeDir(dirname(log));
  appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), by: who.name, ...req }) + '\n');
  return getPlatform(o, viewer);
}

// -------------------------------------------------------------------- attachments, deploy inputs

/** The other tenants the app is connected to: their addresses don't belong in what goes to this one. */
function tenantsKnown(o: EngineOptions, target: string): string[] {
  const all = ['ISC_SRC', ...stages(o).map((s) => s.target_prefix)].map((p) => String(process.env[`${p}_TENANT`] ?? '').trim());
  return [...new Set(all.filter((t) => t && !sameTenant(t, target)))];
}

function cleanAttachments(v: unknown): Attachment[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 50).map((a: any) => ({
    kind: a?.kind === 'custom-connector' ? 'custom-connector' : 'connector-file',
    source: a?.source ? String(a.source) : undefined, connector: a?.connector ? String(a.connector) : undefined,
    name: String(a?.name ?? ''), bytes: Number(a?.bytes ?? 0), sha256: String(a?.sha256 ?? ''), reupload: a?.reupload === true, ...(a?.built === true ? { built: true } : {}), ...(a?.spec ? { spec: String(a.spec).slice(0, 200) } : {}), ...(Array.isArray(a?.notes) && a.notes.length ? { notes: a.notes.slice(0, 5).map((x: unknown) => String(x).slice(0, 1000)) } : {}),
  } as Attachment)).filter((a) => a.name && /^[0-9a-f]{64}$/.test(a.sha256) && (a.kind === 'custom-connector' ? !!a.connector : !!a.source));
}

/** The files attached to a run's plan (connector files and custom connector versions). */
function attachmentsOfRun(run: Run): Attachment[] {
  const b = run.has('bundle-source.json') ? run.load<ExportDoc>('bundle-source.json') : run.has('bundle.json') ? run.load<ExportDoc>('bundle.json') : null;
  return cleanAttachments((b?.objects ?? []).filter((it) => (it.object as any)?.repo !== true && ['CONNECTOR_FILE', 'CUSTOM_CONNECTOR'].includes(String(it.self?.type))).map((it) => it.object));
}

function cleanDeletes(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.map(String).filter((k) => /^[A-Z_]+::.+/.test(k)))] : [];
}

function cleanInputs(v: DeployInputs | undefined): DeployInputs {
  const typed: Record<string, Record<string, string>> = {};
  for (const [k, f] of Object.entries(v?.typed ?? {})) {
    for (const [field, value] of Object.entries(f ?? {})) if (typeof value === 'string' && value) (typed[k] ??= {})[field] = value;
  }
  return {
    typed, confirmAddress: v?.confirmAddress === true, signInAck: typeof v?.signInAck === 'string' ? v.signInAck.trim() : undefined,
    leaveOut: Array.isArray(v?.leaveOut) ? v!.leaveOut!.map(String) : [],
  };
}

/** Keeps an attached file (base64) for a plan to refer to. Authors only. */
export async function attachFile(o: EngineOptions, viewer: Viewer | null, body: { name?: string; content?: string; kind?: string }): Promise<{ name: string; bytes: number; sha256: string; built?: boolean; notes?: string[]; spec?: string }> {
  await mustHaveRole(o, 'authors', viewer);
  const content = String(body?.content ?? '');
  if (!content) throw new EngineError('No file content.', 400);
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length > 200 * 1024 * 1024) throw new EngineError('Files over 200 MB are refused.', 400);
  // A connector's source instead of a finished connector: it is built here, and the finished one is what is kept.
  const source = body?.kind === 'custom-connector' ? connectorInZip(bytes) : null;
  if (source) {
    const made = await builtConnector(dataDirOf(o), String(body?.name ?? '').replace(/\.zip$/i, ''), source);
    return { ...saveAttachment(dataDirOf(o), String(body?.name ?? ''), made.zip), built: true, spec: nameInside(made.zip), ...(made.notes.length ? { notes: made.notes } : {}) };
  }
  return { ...saveAttachment(dataDirOf(o), String(body?.name ?? ''), bytes), ...(body?.kind === 'custom-connector' ? { spec: nameInside(bytes), ...(problemsInside(bytes).length ? { notes: problemsInside(bytes) } : {}) } : {}) };
}

/** Runs the Secret safety check for one source on the sandbox. Admins only. */
export async function safetyCheck(o: EngineOptions, viewer: Viewer | null, sourceName: string): Promise<JobRecord> {
  const who = await mustHaveRole(o, 'admins', viewer);
  const policy = policyOf(o);
  if (!policy.extras.features.safety_check) throw new EngineError(featureOffText('safety_check'), 409);
  const src = needClient(o, 'source');
  return startJob(dataDirOf(o), 'safety-check', `safety-${Date.now().toString(36)}`, who.name, async (step) => {
    step(`Checking which secrets survive for the connector type of ${sourceName} on ${src.tenantName}`);
    const r = await runSafetyCheck(src, sourceName, dataDirOf(o),
      async (doc) => { const res = await importConfig(src, doc as ExportDoc, { name: `iscdm-safety-${Date.now()}` }); if (res.status !== 'COMPLETE') throw new EngineError(`Import ended ${res.status}`, 500); },
      async (name) => (await exportConfig(src, ['SOURCE'], 'iscdm safety check', 1800, { SOURCE: { includedNames: [name] } })).objects.find((x) => x.self?.name === name) ?? null);
    return r as unknown as Record<string, unknown>;
  });
}

/** The variable's name for each secret of the table, by tenant. */
const automaticNames = (rows: ValueRow[], columns: string[]) => Object.fromEntries(rows.filter((r) => r.secret).map((r) => [`${r.key}|${r.field}`, Object.fromEntries(columns.map((c) => [c, automaticName(r.key, r.field, c)]))]));

/** Admins, who can save them, and authors, who want to see what is missing. */
async function mayEditValues(o: EngineOptions, viewer: Viewer | null): Promise<Viewer> {
  if (viewer && (await checkRole(policyOf(o), 'admins', viewer, client(o, 'target'))).allowed) return viewer;
  return mustHaveRole(o, 'authors', viewer);
}

/** The table of values as text for Excel and back, or with other rows: what the settings would hold. Nothing is saved here. */
export async function valueTable(o: EngineOptions, viewer: Viewer | null, b: { tenant_values?: unknown; secret_env?: unknown; rows?: unknown; csv?: string; properties?: string; tenant?: string; xlsx?: string; make?: string; tenant_names?: unknown }): Promise<{ ask?: string[]; tenant?: string; file?: { name: string; base64: string };  names: Record<string, Record<string, string>>; properties: Record<string, string>; rows: ValueRow[]; problems: string[]; tenant_values: TenantValue[]; secret_env: SecretEnv[]; csv: string }> {
  await mayEditValues(o, viewer);
  const columns = stages(o).map((s) => s.name);
  const id = (r: ValueRow) => `${r.key.trim()}|${r.field}`.toLowerCase();
  let { extras } = validateExtras({ tenant_values: b.tenant_values, secret_env: b.secret_env, tenant_names: b.tenant_names });
  const known = stages(o).map((st) => ({ name: st.name, tenant: stageClient(st)?.tenantName }));
  const find = (word: string) => columnFor(word, known, extras.tenant_names);
  let ask: string[] = [];
  let tenant = '';
  let problems: string[] = [];
  let shown: ValueRow[] | null = null;
  if (Array.isArray(b.rows)) {
    const rows = b.rows.filter((r: any) => typeof r?.key === 'string' && typeof r?.field === 'string').map((r: any): ValueRow => ({ key: r.key, field: r.field, secret: r.secret === true,
      // Whoever fills in the file has to see what the sandbox has.
      values: Object.fromEntries(Object.entries({ ...(b.make === 'table' && r.secret !== true ? { Sandbox: r.now?.Sandbox } : {}), ...(r.values ?? {}) }).filter(([, v]) => typeof v === 'string' && v !== '')) as Record<string, string> }));
    // Rows still without a value are in the file, so that they can be filled in there.
    shown = rows;
    extras = withRows(extras, rows);
  }
  if (b.csv || b.xlsx) {
    const read = b.xlsx ? fromXlsx(Buffer.from(b.xlsx, 'base64'), find) : fromCsv(b.csv!, find);
    problems = read.problems;
    ask = read.ask ?? [];
    // Rows the file leaves without a value stay in the table, so that they can be filled in there.
    if (!ask.length) shown = [...(shown ?? rowsOf(extras)).filter((r) => !read.rows.some((x) => id(x) === id(r))), ...read.rows];
    const mine = new Set(read.rows.map(id));
    extras = withRows(extras, [...rowsOf(extras).filter((r) => !mine.has(id(r))), ...read.rows]);
  }
  if (typeof b.properties === 'string' && b.properties) {
    // target.properties: "target" is the usual ending, and also the name of a path's first stage unless it was given another.
    const word = wordOf(b.tenant ?? '') || (b.tenant ?? '').replace(/^.*[\\/]/, '').replace(/\.properties$/i, '');
    const to = find(word);
    if (to === null) ask = [word || 'this file'];
    else if (to) {
      tenant = to;
      const read = fromProperties(b.properties);
      problems.push(...read.problems);
      // A row without a value has no placeholder yet: the name it would get stands for it.
      const has = new Set(extras.tenant_values.map((v) => v.name));
      const filled = (shown ?? []).filter((r) => !r.secret).map((r) => ({ r, name: placeholderName(r.key, r.field, new Set()) })).filter((x) => read.values[x.name] && !has.has(x.name) && !rowsOf(extras).some((y) => id(y) === id(x.r)));
      if (filled.length) extras = withRows(extras, [...rowsOf(extras), ...filled.map((x) => ({ ...x.r, values: { ...x.r.values, [to]: read.values[x.name] } }))]);
      extras = { ...extras, tenant_values: withProperties(extras.tenant_values, to, read.values) };
    }
  }
  const checked = validateExtras({ tenant_values: extras.tenant_values, secret_env: extras.secret_env });
  const saved = rowsOf(checked.extras);
  const rows = [...saved, ...(shown ?? []).filter((r) => !saved.some((x) => id(x) === id(r)))].sort((a, b) => a.key.localeCompare(b.key) || Number(a.secret) - Number(b.secret) || a.field.localeCompare(b.field));
  // Files to download: the table for Excel, or an empty form with examples and what the lines mean.
  const form = b.make && b.make !== 'table' ? templates(columns).find((t) => t.name.endsWith(`.${b.make}`)) : undefined;
  const made = b.make === 'table' ? { name: 'values.xlsx', data: toXlsx(rows, columns) } : form;
  return { ...(ask.length ? { ask } : {}), ...(tenant ? { tenant } : {}), ...(made ? { file: { name: made.name, base64: made.data.toString('base64') } } : {}), rows, problems: [...problems, ...checked.problems], tenant_values: checked.extras.tenant_values, secret_env: checked.extras.secret_env, csv: toCsv(rows, columns), names: automaticNames(rows, columns),
    properties: Object.fromEntries(columns.map((c) => [c, toProperties(checked.extras.tenant_values, c)])) };
}

/** Reads the sandbox and every stage and lists the fields that usually differ between tenants. Writes nothing. */
export async function startFindValues(o: EngineOptions, viewer: Viewer | null, keys: string[] = []): Promise<JobRecord> {
  const who = await mayEditValues(o, viewer);
  const policy = policyOf(o);
  const src = needClient(o, 'source');
  const list = stages(o).map((st) => ({ st, client: stageClient(st) })).filter((x): x is { st: Stage; client: IscClient } => !!x.client);
  const types = ['WORKFLOW', ...(['SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION'] as const).filter((t) => featureOn(policy.extras, EXTRA_TYPES[t].feature as never))];
  return startJob(dataDirOf(o), 'find-values', `values-${Date.now().toString(36)}`, who.name, async (step) => {
    const read = async (c: IscClient): Promise<SpItem[]> => {
      step(`Reading sources and workflows of ${c.tenantName}`);
      const sources = await listNamed<any>(c, 'Read all sources', 'sources');
      const others = (await exportConfig(c, types, 'iscdm values per tenant')).objects;
      return [...sources.map((s): SpItem => ({ version: 1, self: { type: 'SOURCE', id: String(s.id), name: String(s.name) }, object: s })), ...others];
    };
    const want = new Set(keys.map((k) => k.toLowerCase()));
    const sandbox = (await read(src)).filter((i) => !want.size || want.has(keyOf(i).toLowerCase()));
    const there: { name: string; items: SpItem[] }[] = [];
    for (const x of list) {
      const items = await read(x.client), named = namedFor({ objects: sandbox }, namesFor(o, policy, x.st.name, x.client.tenantName, { objects: items }));
      // A value is kept under the name its object has in the sandbox, whatever it is called there.
      there.push({ name: x.st.name, items: items.map((it) => { const k = named.back(keyOf(it)); return k === keyOf(it) ? it : { ...it, self: { ...it.self, name: k.split('::').slice(1).join('::') } }; }) });
    }
    const rows = findRows(sandbox, there, rowsOf(policy.extras), secretNames(dataDirOf(o)));
    const names = automaticNames(rows, there.map((s) => s.name));
    return { rows, names, objects: new Set(rows.map((r) => r.key)).size } as unknown as Record<string, unknown>;
  });
}

export async function safetyResults(o: EngineOptions, viewer: Viewer | null): Promise<{ results: ReturnType<typeof readSafety>; features: (ReturnType<typeof featureList>[number])[] }> {
  await mustHaveRole(o, 'authors', viewer);
  return { results: readSafety(dataDirOf(o)), features: featureList(dataDirOf(o)) };
}

/** Export to Git, step 1: writes the files to a staging folder, scans them and shows the remote. Authors only. */
export type GitPreviewView = ExportPreview & { tenant: string; remote: string; defaultBranch: string; branch: string; isRepo: boolean; push: boolean };

/** The tenant an export reads: the sandbox, or a stage of the deployment path by its name ("target": the first one). */
function exportFrom(o: EngineOptions, side?: string): { client: IscClient; stage: string | null } {
  if (!side || side === 'source') return { client: needClient(o, 'source'), stage: null };
  const list = stages(o);
  const st = list.find((x) => x.name === side) ?? (side === 'target' ? list[0] : undefined);
  if (!st) throw new EngineError(`There is no tenant "${side}" in the deployment path. Reload the page.`, 400);
  return { client: needStageClient(st), stage: st.name };
}

/** The same as a job: reading a big tenant takes minutes, and the person may look at other pages meanwhile. */
export async function startGitPreview(o: EngineOptions, viewer: Viewer | null, body: { keys?: string[]; side?: string }): Promise<JobRecord> {
  const who = await mustHaveRole(o, 'authors', viewer);
  if (!policyOf(o).extras.features.git_export) throw new EngineError(featureOffText('git_export'), 409);
  return startJob(dataDirOf(o), 'export', `git-export-${Date.now().toString(36)}`, who.name, async (step) => ({ id: (await gitPreview(o, viewer, body, step)).id }));
}

/** An export prepared earlier, while its files are still staged. */
export async function preparedExport(o: EngineOptions, viewer: Viewer | null, exportId: string): Promise<GitPreviewView> {
  await mustHaveRole(o, 'authors', viewer);
  return stagedExport(o, exportId) as GitPreviewView;
}

export async function gitPreview(o: EngineOptions, viewer: Viewer | null, body: { keys?: string[]; side?: string; gone?: string[] }, step: (s: string) => void = () => undefined): Promise<GitPreviewView> {
  await mustHaveRole(o, 'authors', viewer);
  const policy = policyOf(o);
  if (!policy.extras.features.git_export) throw new EngineError(featureOffText('git_export'), 409);
  const g = policy.extras.git;
  const from = exportFrom(o, body?.side);
  const c = from.client;
  const keys = Array.isArray(body?.keys) ? body.keys.map(String) : [];
  // Everything is read, also for a few objects: the files name the ids they hold, which can point at any of them.
  step(`Reading ${c.tenantName}`);
  const doc = await exportConfig(c, undefined, 'iscdm git export');
  step('Writing the files');
  // Git holds the objects under the sandbox's names. One that is called something else in this tenant goes into the file it has already.
  const back = from.stage && featureOn(policy.extras, 'object_names') ? backNames(policy.extras.object_names, pairsFor(dataDirOf(o), c.tenantName), [from.stage, c.tenantName], doc, body.gone) : new Names([], [], []);
  const home = from.stage ? sandboxOf(o) : null, own = applyNames(home ? ownAddress(doc, placeOf(c), home).bundle : doc, back).bundle.objects, chosen = new Set(keys);
  const items = exportable(keys.length || body.gone?.length ? own.filter((_, i) => chosen.has(keyOf(doc.objects[i]))) : [...own], g.never_export);
  const extras = await exportExtras(c, own, items, dataDirOf(o));
  for (const [name, object] of extras.sources ?? []) if (back.any) extras.sources!.set(name, { ...applyNames({ objects: [{ self: { type: 'SOURCE', name: object.name, id: object.id }, object }] } as unknown as ExportDoc, back).bundle.objects[0].object as object, name });
  // The placeholders stand for what this tenant has: of a stage, its own values rather than the sandbox's.
  const values = !policy.extras.features.tenant_values ? [] : !from.stage ? policy.extras.tenant_values : policy.extras.tenant_values.flatMap((v) => {
    const own = valueFor(v, [from.stage!, c.tenantName]);
    return own === undefined ? [] : [{ ...v, values: { ...v.values, Sandbox: own } }];
  });
  const pv = stageExport(items, values, join(dataDirOf(o), 'git-exports'), g.folder, { ...extras, gone: body.gone?.map((k) => back.key(k)) });
  const access = g.folder ? null : repoAccess();
  const info = g.folder ? await repoInfo(g.folder) : access ? { isRepo: true, remote: checkUrl(access.url), defaultBranch: g.read_branch } : { isRepo: false, remote: '', defaultBranch: '' };
  const all = { ...pv, tenant: c.tenantName, remote: info.remote, defaultBranch: info.defaultBranch, isRepo: info.isRepo, branch: branchName(g.branch), push: g.push };
  writeFileSync(join(pv.staged, '..', `${pv.id}.json`), JSON.stringify(all));
  return all;
}

/** A prepared export that nobody saved within a day is removed: it is a plain copy of the tenant's configuration. */
function forgetOldExports(dir: string, at = Date.now()): void {
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    const m = /^export-(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)/.exec(f);
    if (m && at - Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) > 24 * 3600_000) rmSync(join(dir, f), { recursive: true, force: true });
  }
}

function stagedExport(o: EngineOptions, exportId: unknown): ExportPreview {
  const id = String(exportId ?? '');
  if (!/^export-\d{14,17}$/.test(id)) throw new EngineError('Unknown export.', 404);
  forgetOldExports(join(dataDirOf(o), 'git-exports'));
  const f = join(dataDirOf(o), 'git-exports', `${id}.json`);
  if (!existsSync(f)) throw new EngineError('This export is no longer staged. Preview it again.', 404);
  return JSON.parse(readText(f)) as ExportPreview;
}

/** Export to Git, step 2 for people who commit from their own computer: the staged files as one .zip. */
export async function gitZip(o: EngineOptions, viewer: Viewer | null, exportId: string): Promise<{ name: string; base64: string; files: number }> {
  await mustHaveRole(o, 'authors', viewer);
  if (!policyOf(o).extras.features.git_export) throw new EngineError(featureOffText('git_export'), 409);
  const pv = stagedExport(o, exportId);
  if (!existsSync(pv.staged)) throw new EngineError('This export is no longer staged. Preview it again.', 404);
  return { name: `${pv.id}.zip`, base64: zipExport(pv).toString('base64'), files: pv.files.length };
}

/** Export to Git, step 2: saves the staged files and, if set, pushes a new branch. The remote must be confirmed. */
export async function gitSave(o: EngineOptions, viewer: Viewer | null, body: { id?: string; confirmRemote?: string; branch?: string }): Promise<PushResult> {
  const who = await mustHaveRole(o, 'authors', viewer);
  const policy = policyOf(o);
  const pv = stagedExport(o, body?.id);
  const access = policy.extras.git.folder ? null : repoAccess();
  if (access && !policy.extras.git.push) throw new EngineError('Pushing is switched off. An admin switches it on under Settings, Git. Or download the files as a zip.', 409);
  const r = await saveExport(pv, {
    repository: access ? { access: { ...access, url: checkUrl(access.url) }, workDir: join(dataDirOf(o), 'git-work', 'push'), subfolder: checkFolder(policy.extras.git.subfolder), author: who.name } : null,
    push: policy.extras.git.push, branch: String(body?.branch || branchName(policy.extras.git.branch)), pullRequest: policy.extras.git.pull_request, confirmRemote: String(body?.confirmRemote ?? ''), message: `Export of ${(pv as GitPreviewView).tenant || 'a tenant'} from ISC Deployment Manager by ${who.name}` });
  return r;
}

// --------------------------------------------------------------------------------------- owners

function ownerStage(o: EngineOptions, stage?: string): IscClient {
  return needStageClient(stageNamed(o, stage));
}

/** People in a target tenant, for choosing an owner. Reads only. */
export async function findOwners(o: EngineOptions, viewer: Viewer | null, body: { q?: string; stage?: string }): Promise<{ people: Person[]; signedIn: Person | null; tenant: string }> {
  await mustHaveRole(o, 'authors', viewer);
  const t = ownerStage(o, body.stage);
  const text = String(body.q ?? '').slice(0, 100);
  const [people, signedIn] = await Promise.all([
    text.trim() ? searchPeople(t, text) : Promise.resolve([]),
    signedInPerson(t).catch(() => null),
  ]);
  return { people, signedIn, tenant: t.tenantName };
}

/** Objects of a stage's tenant that can get another name, from the copies the app has of it: those with these letters in the name or the kind. */
export async function renameObjects(o: EngineOptions, viewer: Viewer | null, body: { q?: string; stage?: string }): Promise<{ count: number; known: number; keys: string[] }> {
  await mustHaveRole(o, 'authors', viewer);
  const st = stageNamed(o, body.stage || undefined), tenant = needStageClient(st).tenantName, file = join(scanDir(o), 'target.json'), scan = getScan(o), q = String(body.q ?? '').trim().toLowerCase();
  const compared = scan && existsSync(file) && sameTenant(scan.target, tenant) ? readSealed<ExportDoc>(dataDirOf(o), file).objects.map(keyOf) : [];
  // Of a tenant that was compared, what is there today; of another one, what the copies of its deployments have.
  const known = [...new Set(compared.length ? compared : objectsWithVersions(o, viewer, st.name))], all = known.filter((k) => !notRenamed(k.split('::')[0]) && (!q || k.toLowerCase().replace(/_/g, ' ').includes(q)));
  const starts = (k: string): number => (k.split('::').slice(1).join('::').toLowerCase().startsWith(q) ? 0 : 1);
  return { count: all.length, known: known.length, keys: all.sort((a, b) => starts(a) - starts(b) || a.localeCompare(b)).slice(0, 20) };
}

/** What a name in Settings does to the objects of the last comparison, before it is saved. `there`: how many of the new names a tenant has already. */
export async function previewName(o: EngineOptions, viewer: Viewer | null, body: { type?: string; from?: string; names?: Record<string, string> }): Promise<{ comparedAt: string | null; target: string; count: number; there: number; examples: { type: string; from: string; to: string; there: boolean }[]; problems: string[] }> {
  await mayEditValues(o, viewer);
  const checked = validateExtras({ object_names: [body] }), rule = checked.extras.object_names[0], scan = getScan(o) ?? getScan(o, true), none = { comparedAt: scan?.at ?? null, target: scan?.target ?? '', count: 0, there: 0, examples: [] };
  if (!rule || checked.problems.length) return { ...none, problems: checked.problems };
  const has = new Set([...(scan?.targetOnly ?? []).map((x) => x.key), ...(scan?.objects ?? []).filter((x) => x.status !== 'new').map((x) => `${x.type}::${x.as ?? x.name}`)].map((k) => k.toLowerCase()));
  const tenants = Object.keys(rule.names), hits = (scan?.objects ?? []).flatMap((x) => { const to = tenants.length ? byRule(rule, x.type, x.name, tenants) : null; return NAMEABLE.has(x.type) && to && to !== x.name ? [{ type: x.type, from: x.name, to, there: has.has(`${x.type}::${to}`.toLowerCase()) }] : []; });
  return { ...none, count: hits.length, there: hits.filter((x) => x.there).length, examples: [...hits.filter((x) => x.there), ...hits.filter((x) => !x.there)].slice(0, 6), problems: [] };
}

/** Objects deployed before, known by their ids, for each tenant: how many, and the ones that match a search. `gone`: not in that tenant at the last comparison. */
export async function namePairs(o: EngineOptions, viewer: Viewer | null, q = ''): Promise<{ tenant: string; count: number; gone: number; list: (NamePair & { gone?: boolean })[] }[]> {
  await mayEditValues(o, viewer);
  const low = q.trim().toLowerCase(), scan = getScan(o), file = join(scanDir(o), 'target.json');
  const there = scan && existsSync(file) ? thereOf(readSealed<ExportDoc>(dataDirOf(o), file)) : null;
  return Object.entries(readPairs(dataDirOf(o))).map(([tenant, all]) => {
    const look = !!there && !!scan && sameTenant(scan.target, tenant), gone = (p: NamePair) => look && p.at < scan!.at && there!.types.has(p.type) && !there!.ids.has(p.toId.replace(/-/g, '').toLowerCase());
    const weight = (p: NamePair & { gone?: boolean }) => (p.gone ? 2 : p.from !== p.to ? 1 : 0), marked = all.map((p) => ({ ...p, ...(gone(p) ? { gone: true } : {}) }));
    return { tenant, count: all.length, gone: marked.filter((p) => p.gone).length,
      list: marked.filter((p) => !low || `${p.type} ${p.from} ${p.to}`.toLowerCase().includes(low)).sort((a, b) => weight(b) - weight(a) || a.from.localeCompare(b.from)).slice(0, 50) };
  });
}
export async function forgetNamePair(o: EngineOptions, viewer: Viewer | null, body: { tenant?: string; toId?: string }): ReturnType<typeof namePairs> {
  const who = await mustHaveRole(o, 'admins', viewer), tenant = String(body.tenant ?? ''), toId = String(body.toId ?? '');
  if (!tenant || !toId) throw new EngineError('Say which tenant and object to forget.', 400);
  forgetPairs(dataDirOf(o), tenant, [toId]);
  appendFileSync(join(dataDirOf(o), 'owner-choices.log.jsonl'), JSON.stringify({ at: new Date().toISOString(), by: who.name, forgotName: toId, tenant }) + '\n');
  return namePairs(o, viewer);
}

/** Owner choices remembered for each tenant. */
export async function rememberedOwners(o: EngineOptions, viewer: Viewer | null): Promise<Record<string, OwnerChoice[]>> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  // Authors use them on a plan; admins see and forget them under Settings.
  if (!(await checkRole(policyOf(o), 'admins', viewer, client(o, 'target'))).allowed) await mustHaveRole(o, 'authors', viewer);
  return readRemembered(dataDirOf(o));
}

/** Forgets a remembered owner choice (admins only). */
export async function forgetOwner(o: EngineOptions, viewer: Viewer | null, body: { tenant?: string; from?: string }): Promise<Record<string, OwnerChoice[]>> {
  const who = await mustHaveRole(o, 'admins', viewer);
  const tenant = String(body.tenant ?? ''), from = String(body.from ?? '');
  if (!tenant || !from) throw new EngineError('Say which tenant and owner to forget.', 400);
  forget(dataDirOf(o), tenant, from);
  const log = join(dataDirOf(o), 'owner-choices.log.jsonl');
  appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), by: who.name, forgot: from, tenant }) + '\n');
  return readRemembered(dataDirOf(o));
}

// ----------------------------------------------------------------------------- replace a credential

export interface CredentialRequest {
  id: string;
  ticket: string;
  title: string;
  stage: string;
  tenant: string;
  /** What was searched for: an address, an account or a name. Never the secret. */
  query: string;
  author: string;
  created: string;
  places: Place[];
  approvals: { by: string; at: string; decision: 'approve' | 'reject'; comment: string; level?: number; levelName?: string; inGroups?: string[] }[];
  results: Record<string, PlaceResult & { at: string; by: string }>;
  state: ReplaceState;
  events: { at: string; by: string; event: string; text?: string }[];
  withdrawn?: boolean;
  undone?: boolean;
}
export interface CredentialView extends Omit<CredentialRequest, 'state'> {
  status: 'Waiting for approval' | 'Approved' | 'Rejected' | 'Withdrawn' | 'Partly replaced' | 'Replaced' | 'Put back';
  approvalsNeeded: number;
  canDecide: boolean; cannotDecide: string | null;
  canReplace: boolean; cannotReplace: string | null;
  canUndo: boolean;
  link: string;
}

const credentialDir = (o: EngineOptions) => join(dataDirOf(o), 'credentials');
const credentialFile = (o: EngineOptions, id: string) => join(credentialDir(o), `${id}.json`);
function needCredentials(o: EngineOptions): Policy {
  const p = policyOf(o);
  if (!featureOn(p.extras, 'credential_replace')) throw new EngineError(featureOffText('credential_replace'), 409);
  return p;
}
function readCredential(o: EngineOptions, id: string): CredentialRequest {
  const r = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id) ? readSealed<CredentialRequest | null>(dataDirOf(o), credentialFile(o, id), null) : null;
  if (!r) throw new EngineError('There is no such request.', 404);
  return r;
}
function writeCredential(o: EngineOptions, r: CredentialRequest): void {
  makeDir(credentialDir(o));
  writeSealed(dataDirOf(o), credentialFile(o, r.id), r);
}
/** Every connected tenant, for a credential to replace there: the deployment path, then the sandbox and the tenant people sign in with. */
function credentialTenants(o: EngineOptions): { name: string; tenant: string | null; client: IscClient | null }[] {
  const out = stages(o).map((s) => { const c = stageClient(s); return { name: s.name, tenant: c?.tenantName ?? null, client: c }; });
  for (const [name, which] of [['sandbox', 'source'], ['sign-in tenant', 'target']] as const) {
    const c = client(o, which);
    if (c && !out.some((x) => x.name === name || (x.tenant && sameTenant(x.tenant, c.tenantName)))) out.push({ name, tenant: c.tenantName, client: c });
  }
  return out;
}
/** By the name it is listed under; a request made earlier finds its own tenant, also after the path was changed. */
function credentialTenant(o: EngineOptions, name: string, tenant?: string): { name: string; client: IscClient } {
  const all = credentialTenants(o);
  const t = tenant ? all.find((x) => x.tenant && sameTenant(x.tenant, tenant)) : name ? all.find((x) => x.name === name) : all[0];
  if (!t) throw new EngineError(tenant ? `The app is no longer connected to ${tenant}.` : 'Choose the tenant.', 400);
  if (!t.client) throw new EngineError('The connection to this tenant isn\'t set up.', 503);
  return { name: t.name, client: t.client };
}

/** Where people sign in to this tenant, from the address of its API. */
function credentialAddress(o: EngineOptions, tenant: string): string {
  try { return credentialTenant(o, '', tenant).client.tenant.baseUrl.replace('.api.', '.'); } catch { return ''; }
}

const credentialPlan = (r: CredentialRequest): PlanLike => ({ stage: r.stage, target: r.tenant, author: r.author, bundleHash: 'x', adds: [], modifies: {}, warnings: [], risk: { level: 'medium' } });
const credentialApprovals = (r: CredentialRequest): Approval[] => r.approvals.map((a) => ({ approver: a.by, decision: a.decision, comment: a.comment, at: a.at, bundleHash: 'x', ...(a.level ? { level: a.level, levelName: a.levelName } : {}), ...(a.inGroups ? { inGroups: a.inGroups } : {}) }));

async function credentialView(o: EngineOptions, r: CredentialRequest, viewer: Viewer | null): Promise<CredentialView> {
  const p = policyOf(o);
  const me = (viewer?.name ?? '').toLowerCase();
  // The same levels as for a deployment there. Somebody's access to a system is at stake, so it counts as a riskier change.
  const as = credentialPlan(r), given = credentialApprovals(r), states = requirementStates(requirementsNow(p, as), validApprovers(p, as, given, 'x'), given);
  const yes = new Set(r.approvals.filter((a) => a.decision === 'approve').map((a) => a.by.toLowerCase()));
  const rejected = r.approvals.some((a) => a.decision === 'reject');
  const needed = states.reduce((n, x) => n + (x.met ? 0 : x.count - x.have.length), 0), turn = viewer && needed ? await levelFor(o, p, as as Plan, given, validApprovers(p, as, given, 'x'), viewer, null) : null;
  const mine = r.places.filter((x) => !x.byHand);
  const ok = r.places.filter((x) => r.results[x.id]?.ok).length;
  const status = r.withdrawn ? 'Withdrawn' : rejected ? 'Rejected' : r.undone ? 'Put back' : ok === r.places.length ? 'Replaced' : Object.keys(r.results).length ? 'Partly replaced' : needed ? 'Waiting for approval' : 'Approved';
  const role = async (which: 'approvers' | 'deployers') => (viewer ? (await checkRole(p, which, viewer, client(o, 'target'))) : { allowed: false, reason: 'Sign in first.' });
  const cannotDecide = status === 'Approved' && yes.size ? `Already approved by ${[...yes].map((n) => r.approvals.find((x) => x.by.toLowerCase() === n)!.by).join(' and ')}. No further approval is needed.`
    : status !== 'Waiting for approval' ? 'Nothing waits for an approval here.' : me === r.author.toLowerCase() ? 'You asked for this, so somebody else has to approve it.'
    : yes.has(me) ? 'You approved this already.' : turn?.reason ?? null;
  const d = await role('deployers');
  const win = windowProblem(p, r.stage, new Date());
  const cannotReplace = needed || rejected || r.withdrawn ? 'It has to be approved first.' : r.undone ? 'It was put back. Search again to start over.' : p.read_only ? READ_ONLY
    : p.forbid_approver_as_deployer && yes.has(me) ? 'You approved this, so somebody else has to replace it.' : !mine.length ? 'Every place has to be changed in SailPoint.' : win ? win : d.allowed ? null : d.reason ?? 'You are not a deployer.';
  const { state, ...rest } = r;
  return { ...rest, status, approvalsNeeded: needed, canDecide: !cannotDecide, cannotDecide, canReplace: !cannotReplace, cannotReplace,
    canUndo: !r.undone && !p.read_only && d.allowed && state.undo.length > 0, link: (credentialAddress(o, r.tenant) || `https://${r.tenant}.identitynow.com`) };
}

export async function listCredentials(o: EngineOptions, viewer: Viewer | null): Promise<{ on: boolean; stages: string[]; tenants: { name: string; tenant: string | null }[]; requests: CredentialView[] }> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  const on = featureOn(policyOf(o).extras, 'credential_replace');
  const ids = existsSync(credentialDir(o)) ? readdirSync(credentialDir(o)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [];
  const all = await Promise.all(ids.map((id) => credentialView(o, readCredential(o, id), viewer)));
  return { on, stages: stages(o).map((s) => s.name), tenants: credentialTenants(o).map(({ name, tenant }) => ({ name, tenant })), requests: all.sort((x, y) => y.created.localeCompare(x.created)) };
}

export async function getCredential(o: EngineOptions, viewer: Viewer | null, id: string): Promise<CredentialView> {
  if (!viewer) throw new EngineError('Sign in first.', 401);
  return credentialView(o, readCredential(o, id), viewer);
}

/** Looks for the places. With nothing typed: only the secrets that stand in a workflow as readable text. */
export async function startFindCredential(o: EngineOptions, viewer: Viewer | null, b: { stage: string; query: string }): Promise<JobRecord> {
  const who = await mustHaveRole(o, 'authors', viewer);
  needCredentials(o);
  const q = b.query.trim().slice(0, 200);
  if (q && q.length < 4) throw new EngineError('Type at least 4 characters of the address, the account or the name.', 400);
  const c = credentialTenant(o, b.stage).client;
  return startJob(dataDirOf(o), 'credential-find', `credential-${Date.now().toString(36)}`, who.name, async (step) => {
    const found: Found = await findPlaces(c, q, secretNames(dataDirOf(o)), step);
    return { ...found, tenant: c.tenantName, query: q } as unknown as Record<string, unknown>;
  });
}

/** Asks for the approval of the chosen places. They are read again, so nothing the browser sends is taken for what is there. */
export async function requestCredential(o: EngineOptions, viewer: Viewer | null, b: { stage: string; query: string; ticket: string; title: string; places: string[] }): Promise<CredentialView> {
  const who = await mustHaveRole(o, 'authors', viewer);
  const p = needCredentials(o);
  const ticket = b.ticket.trim();
  if (!RUN_ID.test(ticket)) throw new EngineError('Give a ticket: letters, digits, dots, dashes and underscores.', 400);
  if (existsSync(credentialFile(o, ticket))) throw new EngineError(`There is a request ${ticket} already.`, 409);
  if (!b.title.trim()) throw new EngineError('Say which credential this is.', 400);
  const st = credentialTenant(o, b.stage);
  const c = st.client;
  const found = await findPlaces(c, b.query.trim().slice(0, 200), secretNames(dataDirOf(o)));
  const want = new Set(b.places);
  const places = found.places.filter((x) => want.has(x.id));
  if (!places.length || places.length !== want.size) throw new EngineError('The tenant changed since the search. Search again.', 409);
  const at = now();
  const r: CredentialRequest = { id: ticket, ticket, title: b.title.trim().slice(0, 200), stage: st.name, tenant: c.tenantName, query: b.query.trim().slice(0, 200), author: who.name, created: at, places, approvals: [], results: {}, state: { made: {}, undo: [] },
    events: [{ at, by: who.name, event: 'asked', text: `${places.length} place${places.length === 1 ? '' : 's'}` }] };
  writeCredential(o, r);
  if (requirementsNow(p, credentialPlan(r)).length) tell(p, r, who.name, 'planned', 'Credential to replace, waiting for approval', `${places.length} place${places.length === 1 ? '' : 's'} in ${r.tenant}. The new value is typed after the approval.`);
  return credentialView(o, r, viewer);
}

function tell(p: Policy, r: CredentialRequest, actor: string, event: 'planned' | 'approved' | 'rejected' | 'deployed' | 'failed', heading: string, summary: string): void {
  const n = `${r.places.length} place${r.places.length === 1 ? '' : 's'}`;
  const [lead, todo] = {
    planned: [`${actor} asks for approval to replace a credential in ${r.tenant}.`, 'Open the request, review the places it would change, and approve or reject it. The new value is typed only after the approval.'],
    approved: [`${actor} approved the request to replace a credential in ${r.tenant}.`, 'If this is your request, open it and type the new value.'],
    rejected: [`${actor} rejected the request to replace a credential in ${r.tenant}. Nothing was changed.`, 'If this is your request, read the reason.'],
    deployed: [`The credential was replaced in ${r.tenant}.`, 'You don\'t need to do anything. This message is for your information.'],
    failed: [`The credential was not replaced everywhere in ${r.tenant}.`, 'Open the request to see which places are left and why.'],
  }[event];
  void notify(p, { event, runId: '', ticket: r.ticket, title: r.title, target: r.tenant, stage: r.stage, actor, heading, summary, lead, todo,
    facts: [['Places', n], ['Requested by', r.author], [event === 'rejected' ? 'Reason' : 'Result', event === 'planned' ? '' : summary]], home: true }, null).catch(() => undefined);
}

async function changeCredential(o: EngineOptions, id: string, change: (r: CredentialRequest) => void | Promise<void>): Promise<CredentialRequest> {
  return withLock(dataDirOf(o), `credential-${id}`, `Request ${id}`, async () => { const r = readCredential(o, id); await change(r); writeCredential(o, r); return r; });
}

export async function decideCredential(o: EngineOptions, viewer: Viewer | null, id: string, decision: string, comment: string): Promise<CredentialView> {
  await mustHaveRole(o, 'approvers', viewer);
  needCredentials(o);
  if (decision !== 'approve' && decision !== 'reject') throw new EngineError('decision must be approve or reject', 400);
  if (decision === 'reject' && !comment.trim()) throw new EngineError('Say why you are rejecting it.', 400);
  const r = await changeCredential(o, id, async (x) => {
    const v = await credentialView(o, x, viewer);
    if (!v.canDecide) throw new EngineError(v.cannotDecide ?? 'Not allowed.', 409);
    const as = credentialPlan(x), given = credentialApprovals(x), at = decision === 'approve' ? (await levelFor(o, policyOf(o), as as Plan, given, validApprovers(policyOf(o), as, given, 'x'), viewer!, null)).level : null;
    x.approvals.push({ by: viewer!.name, at: now(), decision, comment: comment.slice(0, 1000), ...(at ? { level: at.level, levelName: at.name, inGroups: await viewerGroups(at.groups, viewer!, client(o, 'target')) } : {}) });
    x.events.push({ at: now(), by: viewer!.name, event: decision === 'approve' ? 'approved' : 'rejected', ...(comment.trim() ? { text: comment.slice(0, 1000) } : {}) });
  });
  tell(policyOf(o), r, viewer!.name, decision === 'approve' ? 'approved' : 'rejected', decision === 'approve' ? 'Replacing a credential was approved' : 'Replacing a credential was rejected', comment.trim() || `${r.places.length} places in ${r.tenant}.`);
  return credentialView(o, r, viewer);
}

export async function withdrawCredential(o: EngineOptions, viewer: Viewer | null, id: string): Promise<CredentialView> {
  const who = await mustHaveRole(o, 'authors', viewer);
  const r = await changeCredential(o, id, (x) => {
    if (isBusy(`credential-${id}`, dataDirOf(o))) throw new EngineError('It is being replaced right now, so it can\'t be withdrawn. Wait for it to finish.', 409);
    if (Object.keys(x.results).length) throw new EngineError('Something was replaced already, so it can\'t be withdrawn.', 409);
    x.withdrawn = true; x.events.push({ at: now(), by: who.name, event: 'withdrawn' });
  });
  return credentialView(o, r, viewer);
}

/** The new value is held by this run only: it is in no file, log or record. */
export async function startReplaceCredential(o: EngineOptions, viewer: Viewer | null, id: string, b: { value: string; only: string[] }): Promise<JobRecord> {
  await mustHaveRole(o, 'deployers', viewer);
  needCredentials(o);
  const r0 = readCredential(o, id);
  const v = await credentialView(o, r0, viewer);
  if (!v.canReplace) throw new EngineError(v.cannotReplace ?? 'Not allowed.', 409);
  if (!b.value.trim()) throw new EngineError('Type the new one.', 400);
  const c = credentialTenant(o, r0.stage, r0.tenant).client;
  if (c.tenantName !== r0.tenant) throw new EngineError(`This was approved for ${r0.tenant}, and the connection is to ${c.tenantName} now. Search and ask again.`, 409);
  const places = r0.places.filter((x) => !x.byHand && !r0.results[x.id]?.ok && (!b.only.length || b.only.includes(x.id)));
  if (!places.length) throw new EngineError('Nothing is left to replace.', 409);
  const who = viewer!;
  return startJob(dataDirOf(o), 'credential', `credential-${id}`, who.name, async (step) => {
    // A parameter needs an owner of its own tenant: the person this tenant's connection belongs to.
    const owner = (await signedInPerson(c))?.id || who.identityId || '';
    if (!owner && places.some((x) => x.how === 'step')) throw new IscError(`The app could not find out who its connection to ${c.tenantName} belongs to, and a parameter needs an owner there.`);
    const r = readCredential(o, id);
    // Withdrawn or put back between the click and now.
    if (r.withdrawn || r.undone) throw new EngineError(`This request was ${r.withdrawn ? 'withdrawn' : 'put back'} in the meantime. Nothing was replaced.`, 409);
    const results = await replaceIn(c, places, b.value, { owner, label: r.title, state: r.state, save: () => writeCredential(o, r), step });
    const at = now();
    for (const x of results) r.results[x.id] = { ...x, text: x.text.split(b.value).join('***'), at, by: who.name };
    const done = results.filter((x) => x.ok).length;
    r.events.push({ at, by: who.name, event: 'replaced', text: `${done} of ${results.length}` });
    writeCredential(o, r);
    tell(policyOf(o), r, who.name, done === results.length ? 'deployed' : 'failed', done === results.length ? 'Credential replaced' : 'Credential not replaced everywhere', `${done} of ${results.length} places in ${r.tenant}.`);
    return { done, failed: results.length - done };
  }, undefined, c.tenantName);
}

export async function startCheckCredential(o: EngineOptions, viewer: Viewer | null, id: string): Promise<JobRecord> {
  const who = await mustHaveRole(o, 'authors', viewer);
  needCredentials(o);
  const c = credentialTenant(o, '', readCredential(o, id).tenant).client;
  return startJob(dataDirOf(o), 'credential', `credential-${id}`, who.name, async (step) => {
    step('Looking at the workflows that are changed by hand');
    const r = readCredential(o, id);
    const results = await checkByHand(c, r.places);
    for (const x of results) r.results[x.id] = { ...x, at: now(), by: who.name };
    r.events.push({ at: now(), by: who.name, event: 'checked', text: `${results.filter((x) => x.ok).length} of ${results.length} changed by hand` });
    writeCredential(o, r);
    return { done: results.filter((x) => x.ok).length, left: results.filter((x) => !x.ok).length };
  });
}

export async function startUndoCredential(o: EngineOptions, viewer: Viewer | null, id: string): Promise<JobRecord> {
  await mustHaveRole(o, 'deployers', viewer);
  needCredentials(o);
  const r0 = readCredential(o, id);
  if (!(await credentialView(o, r0, viewer)).canUndo) throw new EngineError('There is nothing to put back.', 409);
  const c = credentialTenant(o, r0.stage, r0.tenant).client;
  const who = viewer!;
  return startJob(dataDirOf(o), 'credential', `credential-${id}`, who.name, async (step) => {
    const r = readCredential(o, id);
    const results = await undoMoves(c, r.state, step);
    for (const x of results) r.results[x.id] = { ...x, ok: false, text: x.ok ? `${x.text} It uses the old secret again.` : x.text, at: now(), by: who.name };
    r.undone = results.every((x) => x.ok);
    r.events.push({ at: now(), by: who.name, event: 'put back', text: `${results.filter((x) => x.ok).length} of ${results.length}.${r.undone && Object.keys(r.state.made).length ? ` ${Object.values(r.state.made).map((m) => `"${m.name}"`).join(', ')} ${Object.keys(r.state.made).length === 1 ? "stays in Parameter Storage and is used by nothing now. Delete it there if you don't need it." : "stay in Parameter Storage and are used by nothing now. Delete them there if you don't need them."}` : ''}` });
    writeCredential(o, r);
    return { done: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length };
  }, undefined, c.tenantName);
}
