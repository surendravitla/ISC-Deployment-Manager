/** The deployment lifecycle: plan -> approve -> apply -> verify -> (rollback) -> report. */
import { fieldWords } from './words';
import { NAMES_FILE, NameAnswer, NameQuestion, Names, answeredThere, applyNames, clashes, forgetPairs, codeBlocker, nameNotes, textBlocker, pairsFor, pairsOf, rememberPairs, settingsNamed, thereOf } from './names';
import { addressCautions, ownAddress } from './tenantaddress';
import { Rename, asRenamed, nameBack, namesOf as renameNames, renameCautions, renameNow } from './rename';
import { askTechnical, asThere, oldTechnicalNames, technicalBlocker } from './technames';
import { Explained, explainDifference } from './whydiffers';
import { requestBackup } from './confighub';
import { SmokeResult, runSmoke } from './smoke';
import { mailsThere } from './owners';
import { moment } from './ratelimit';
import { Member, groupMembers, groupsAtDeploy, noLongerApprovers, peopleWhoLeft } from './roles';
import { Proof, ProofContext, counted, kindOf, proofOf } from './proof';
import { ConnectorMove, useVersion } from './connectors';
import { sameTenant } from './tenantname';
import { GitItem, GitOrigin, fillPlaceholders, originOf } from './gitfiles';
import { IscClient, IscError, RateLimited, isStillRunning, sleep } from './client';
import * as hub from './confighub';
import * as rl from './ratelimit';
import { PROFILE_PATHS, Change, compare, compareForDeploy } from './drift';
import { fewInWords, PEOPLE_FILE } from './named';
import { Analysis, PickedIdentity, accessLabel, analyze, EXPORT_REF_TYPES, Ref, collectRefs, emptyAnalysis, looksRenamed, nearlyThere, pickTestIdentities, sourcesRunning } from './analysis';
import type { Dependency } from './dependencies';
import { AppliedSubstitution, ApprovalRequirement, Risk, needsWindow, requirementGroups, riskOf, substitute } from './governance';
import { CleanupResult, deleteAdded } from './cleanup';
import { callNamed, listNamed } from './endpoints';
import type { RulesChange } from './ruleschange';
import { Impact, movedPeople, peopleRange, preview, scaledTo } from './impact';
import { ImportOutcome, SPCONFIG_IMPORTABLE, importConfig, isOtherImport, waitForOtherImport } from './spimport';
import { ImportPhase, importPhaseOf, notThereYet, DEPLOY_ORDER, HeldBack, OBJECT_ROUTE_ORDER, OBJECT_ROUTE_TYPES, ObjectChange, applyObjects, needing, preflightObjects, preflightPeople, refsTo, typesNeeded } from './objectapi';
import { justMade, leftOut, whole, wholeStates } from './leftout';
import { plainIds } from './plainids';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Approval, Checks, ChoiceSource, DEFAULT_CHECKS, Policy, Substitution, blocksMissingValues, checkApply, checkConfigHubApproval, policyChecks, requirementsNow } from './policy';
import { Run, canonicalHash, now } from './run';
import { folderTrouble } from './shared';
import { TYPE_LABELS, fieldList, ruleRuns } from './words';
import { Coverage, PSEUDO_TYPES, checkFilesKept, clearDeployInputs, sandboxSource, configureExtras, coverageSections, deployChecks, deployHandlers, logosFor, deployInputsOf, neverDeployFilter, planCoverage, preHoldOf } from './coverage';
import { featureOn } from './extras';
import { EXTRA_TYPES, asWritten } from './extratypes';
import { applyTenantValues, stillFromSource } from './tenantvalues';
import { likelyFields, withoutValue } from './valuetable';
import { addressesInside, leftFromSandbox, ownLines, ownValues } from './ownvalues';
import { type TenantValue } from './extras';
import { pathText } from './secrets';
import { Matched, apart, matchReferences, namesOf, twins } from './matchrefs';
import { keysOf, planLeft, planOf, rollbackParts, savePart, stillNeeded, together, withParts } from './rollbackpart';
import { deleteAttribute, missingAttributes, withTargetsAttributes } from './idattributes';
import { keepSourceParts } from './sourcekeeps';
import { withKeptAttributes } from './schemakept';
import { INSIDE_TYPES, nameInside } from './plainids';
import { practiceCautions } from './practices';
import { OwnerChoice, applyOwners, peopleBehind } from './owners';
import { PROFILE_FIELDS, SecretLost, connectorSent, detachFiles, prepareImportItem, readSource, secretNames, patchKeptLists, withClusters } from './sourceroute';
import { looksSecret, shownValue, secretPaths } from './secrets';
import { TextDiff, textDiff } from './textdiff';
import { alreadyWaiting, cancelRequests, checkRules, checkRunRules } from './ruleapproval';
import { SourceCheck, Snapshot, checkSources, classify, notYet, processIdentities, snapshotIdentities } from './sanity';
import { DEFAULT_TYPES, ExportDoc, SpItem, exportConfig, idByName, keyOf, normalize, withoutAddedLater, stable } from './spconfig';
import { VisibilityCheck, checkVisibility, countByType, namesByType } from './visibility';
import { Point, Weight, notesIn, notesOf, points, riskNow, said } from './priority';
import { Caution, TRANSFORM_NAME, httpSteps, isTold, linesOnce, nameProblem, oddNames, planChecks, saidOnce, sharedNames } from './planchecks';
import { classify as classifyAnswer } from './platform';
import { DeprecationNotes, deprecationLines, deprecationNotes } from './deprecations';

export interface FieldChange {
  path: string;
  target: unknown;
  bundle: unknown;
}

/** follow: on or off as they are where they come from. off: all of them off, to be switched on later. */
/** Kinds that are on or off in each tenant for its own reasons. */
const HAS_STATE = new Set(['WORKFLOW', 'ROLE']);
export type WorkflowState = 'follow' | 'off';

export interface Plan {
  /** An earlier version, read from the target itself. */
  fromTarget?: boolean;
  /** Objects that have another name in the target than where they come from. */
  renamed?: { key: string; to: string; why: 'rule' | 'pair'; guess?: boolean }[];
  nameQuestions?: NameQuestion[];
  /** Technical points the developer checks before somebody is asked to approve. The code changes when the points do. */
  toCheck?: { code: string; count: number };
  /** Who checked them. */
  checked?: { code: string; by: string; at: string; notes?: Record<string, string> };
  /** Notes of the plan this one replaces, for the points that are still there. */
  notesBefore?: Record<string, string>;
  /** A pipeline's plan: the developer's notes, from the pull request or the commit messages. Empty: none were written. */
  notes?: Record<string, string>;
  /** A pipeline's plan: points that need attention and have no note yet. Nobody is asked to approve it before they have. */
  notesMissing?: { ref: string; text: string }[];
  /** How the numbers of people were counted. */
  counted?: Proof;
  readAt?: { object: Proof };
  /** When it is to be deployed, as its author said. Nothing starts by itself. */
  /** It was approved before and stopped right before the deployment: what was different. */
  sinceApproved?: { at: string; lines: string[] };
  /** Advice that asks for nothing. */
  suggest?: string;
  rulesChanged?: RulesChange[];
  plannedFor?: string;
  /** Where it comes from: the source tenant, or the repository. */
  from?: string;
  /** Set by the app for a pipeline's plan, whose tenant it knows by another stage name. */
  production?: boolean;
  /** This deployment gives one object of the tenant another name. */
  rename?: Rename;
  runId: string;
  /** Set on the earlier plan while the deployment is planned again; `failed` when the new plan didn't finish. */
  replanning?: { at: string; by: string; failed?: string };
  created: string;
  ticket: string;
  title: string;
  author: string;
  /** Others who wrote it, first the one who asked for it: planned again by somebody else, or started for a later stage. */
  writers?: string[];
  target: string;
  bundleHash: string;
  objectCount: number;
  adds: string[];
  modifies: Record<string, FieldChange[]>;
  notInBundle: number;
  warnings: string[];
  /** What a deployment leaves as the target has it. Information, never something to resolve. */
  kept?: string[];
  /** Problems that stop the deploy whatever the policy says (missing dependencies). */
  blockers: string[];
  impact: Impact;
  sourcesBefore: SourceCheck[];
  /** SailPoint's own preview of the import, run at planning time (changes nothing). */
  importCheck?: { jobId: string; status: string; errors: string[]; warnings: string[] };
  /** Sources whose connections are tested before and after: a list of names, 'all' or 'none'. */
  sourceCheckScope?: string[] | 'all' | 'none';
  analysis: Analysis;
  /** The checks this deployment ran, and who chose each one (admin default, author, or locked by the admin). */
  checks?: Checks;
  checksChosen?: Record<keyof Checks, ChoiceSource>;
  checksChosenBy?: string;
  /** Changes the author asked for that the admin has locked (ignored). */
  checksRefused?: string[];
  /** Stage of the deployment path this plan deploys to. */
  stage?: string;
  /** The earlier-stage deployment this one continues, whose verified bundle it reuses. */
  previousRun?: string;
  /** Hash of the bundle before environment-specific values were replaced (the same in every stage). */
  sourceBundleHash?: string;
  substitutions?: AppliedSubstitution[];
  /** Owners chosen in the target in place of sandbox owners it does not have. */
  ownerChoices?: OwnerChoice[];
  /** The objects chosen for this deployment, before any were left out (for planning again). */
  requested?: string[];
  autoTestIdentities?: PickedIdentity[];
  /** Test identities as the author typed them (ids or names), for fixing and planning again. */
  requestedTestIdentities?: string[];
  risk?: Risk;
  approvalRequirements?: ApprovalRequirement[];
  /** How long making this plan took. */
  tookSeconds?: number;
  /** Objects added because the chosen ones need them. */
  includedDependencies?: Dependency[];
  /** Whether the sign-ins could see all of each tenant (user level, scopes, and counts from two sources). */
  visibility?: VisibilityCheck[];
  /** Things approvers acknowledge by approving (HTTP actions, owners, secrets the export leaves out, size). */
  cautions?: Caution[];
  /** New objects need values and passwords of their own in this stage. */
  valuesNeeded?: boolean;
  valuesException?: { reason: string; by: string };
  /** How many addresses and accounts the target keeps although the sandbox has others. */
  keptOwn?: number;
  /** The author asked for the sandbox's instead. */
  replaceOwn?: boolean;
  /** Things SailPoint is retiring that this deployment or the app's own calls use. Information only. */
  deprecations?: DeprecationNotes;
  /** Routes, secrets, deploy order, connector files, tenant settings and deletes (see coverage.ts). */
  coverage?: Coverage;
  /** Objects left out because Settings says never to deploy them to this tenant. */
  neverDeployed?: string[];
  /** The repository and commit the objects came from, when not from the sandbox. */
  git?: GitOrigin;
  /** The author asked to replace secrets the target already has. */
  replaceSecrets?: boolean;
  /** What the author asked for about workflows being on or off; without it those in the target keep their own state. */
  workflowState?: WorkflowState;
}

export function bundleWarnings(bundle: ExportDoc): string[] {
  const warnings: string[] = [];
  for (const item of bundle.objects) {
    const key = keyOf(item);
    const obj = item.object ?? {};
    const type = key.split('::')[0];
    if (type === 'SOURCE') {
      const blob = `${obj.type ?? ''} ${obj.connector ?? ''} ${obj.connectorName ?? ''}`.toLowerCase();
      if (blob.includes('non-employee') || blob.replace(/\s/g, '').includes('nonemployee')) {
        warnings.push(`${key}: this is a source for non-employees. SailPoint would create an ordinary source instead. Take it out of this deployment and create it by hand.`);
      }
    }
    if (type === 'RULE' && !(obj.jwsSignature || item.jwsSignature)) {
      warnings.push(`${key}: cloud rule without a SailPoint signature - it needs rule review first.`);
    }
  }
  return warnings;
}

export interface PlanOptions {
  plannedFor?: string;
  /** Changes of the approval rules since the last deployment to this target. */
  rulesChanged?: RulesChange[];
  /** The same, as it is kept for the checks right before the deployment. */
  keepOptions?: object;
  /** A pipeline: what the pull request and the commits say, with the developer's notes in it. */
  notes?: string;
  /** A point without a note stops the plan: nobody is asked to approve it. */
  needNotes?: boolean;
  /** What is known about the end of the token in use. */
  credential?: { blocker?: string; caution?: string };
  /** Objects that were in the Git folder at the last deployment from it and are not any more. */
  removedFromGit?: { commit: string; keys: string[] };
  ticket: string;
  author: string;
  title?: string;
  canaryIds: string[];
  checkSourceHealth?: boolean;
  /** Which source connections to test: those the deployment touches or refers to (default), all, or none. */
  sourceChecks?: 'related' | 'all' | 'none';
  /** Dependency, access, SoD, workflow, lifecycle and source analysis (default on). */
  analyze?: boolean;
  /** Called with a short description of each stage, for progress display. */
  progress?: (step: string) => void;
  /** Ask SailPoint to preview the import (changes nothing) and report its reference problems (default on). */
  importPreview?: boolean;
  /** The deploy route the policy will use; the import preview runs for spconfig and auto. */
  deployVia?: 'auto' | 'spconfig' | 'confighub';
  /** Sandbox client, to name governance groups that approval steps reference by id (auto route). */
  source?: IscClient | null;
  /** The checks to run (resolved from policy defaults and the author's choices). Overrides the flags above. */
  checks?: Checks;
  checksChosen?: Record<keyof Checks, ChoiceSource>;
  checksRefused?: string[];
  /** Policy, for the risk score's approval rules. */
  policy?: Policy;
  /** Owners chosen in the target for sandbox owners it doesn't have (this deployment's and remembered ones). */
  owners?: OwnerChoice[];
  /** The app's data folder (attachments, Secret safety check results). */
  dataDir?: string;
  /** The tenant is put back as it was: what was added by hand and is gone again needs no delete. */
  bringsBack?: boolean;
  /** The objects were read from the target itself (an earlier version): they have its names already. */
  fromTarget?: boolean;
  stage?: string;
  /** Environment-specific values to replace for this stage. */
  substitutions?: Substitution[];
  /** The earlier-stage deployment this continues, and whether it may be continued. */
  previous?: { runId: string; sourceBundleHash: string; problem: string | null };
  /** When the work for this plan began (reading the sandbox comes before it). */
  startedAt?: number;
  includedDependencies?: Dependency[];
  /** Others who wrote this change: who planned it before it was planned again, or for the stage before. */
  writers?: string[];
  /** Why this deployment should go without values or passwords the stage asks for. The approvers read it. */
  exception?: string;
  /** Put the sandbox's addresses and accounts in place of the ones the target has. Without it the target keeps its own. */
  replaceOwn?: boolean;
  /** The other tenants the app knows: their address has no place in what is deployed here. */
  otherTenants?: string[];
  /** A pipeline: values per tenant come from files beside the objects, not from the Settings page. */
  valuesInFiles?: boolean;
  /** Count of each type in the full export of the sandbox the bundle was chosen from (null: not read this time). */
  sourceCounts?: Record<string, number> | null;
  /** Names of each type in that export, to compare with SailPoint's lists when the counts differ. */
  sourceNames?: Record<string, string[]> | null;
  /** Names of all objects there, also of kinds this deployment has none of: from the last comparison, or from Git. A text can name one of them. */
  allNames?: Record<string, string[]> | null;
  /** The same as the target calls them (names.ts). */
  namedThere?: Record<string, string[]>;
  /** What somebody answered about names, by the id of the question. */
  nameAnswers?: Record<string, NameAnswer>;
  /** A plan made in the app: its developer checks the technical points before anybody is asked to approve. */
  developerChecks?: boolean;
  rename?: Rename;
  /** The sandbox, when the objects come from Git and nothing is read from it. */
  sandbox?: { name: string; baseUrl?: string } | null;
  /** A pipeline that has no memory of earlier deployments: neither the app nor a file of the repository gave it one. */
  noPairs?: boolean;
}

/** Rough plan time in seconds, so authors can see what each check costs. Measured: 46 s for 100 objects, 55 s for 3,000. */
export function estimateSeconds(c: Checks, objects: number, testIdentities: number, relatedSources = 2): number {
  let t = 30 + objects * 0.01;
  const sources = c.source_checks === 'none' ? 0 : c.source_checks === 'all' ? 80 : relatedSources;
  t += Math.ceil(sources / 6) * (c.source_check_depth === 'deep' ? 12 : 5);
  if (c.import_preview) t += 10;
  if (c.access_impact) t += Math.min(objects, 50) * 0.5;
  if (c.sod === 'tenant') t += 15;
  const ids = testIdentities + (c.test_identities === 'auto' ? c.auto_test_identities_per_group * 3 : 0);
  t += ids * 0.5;
  return Math.round(t);
}

/** Rough deploy-and-verify time in seconds. Measured: 100 s for 100 objects, 270 s for 3,000. The wait is for test identities only. */
export function estimateDeploySeconds(c: Checks, objects: number, testIdentities = 0): number {
  return Math.round(80 + objects * 0.07 + (testIdentities || c.test_identities === 'auto' ? c.verify_wait_seconds : 0) + (c.config_check_after_deploy ? 30 : 0) + (c.source_checks === 'none' ? 0 : 10));
}

/** Names of sources a set of deployed objects are, or point to (owner sources, authoritative sources...). */
export function relatedSources(bundle: ExportDoc, keys: Iterable<string>): string[] {
  const want = new Set(keys);
  const out = new Set<string>();
  const walk = (n: any): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    if (n.type === 'SOURCE' && typeof n.name === 'string') out.add(n.name);
    if (typeof n.sourceName === 'string') out.add(n.sourceName);
    for (const v of Object.values(n)) walk(v);
  };
  for (const it of bundle.objects) {
    const k = keyOf(it);
    if (!want.has(k)) continue;
    if (k.startsWith('SOURCE::')) out.add(k.slice(8));
    // A password policy and the list of identity attributes name a hundred sources at times, and change nothing about how they connect.
    if (!/^(PASSWORD_POLICY|IDENTITY_OBJECT_CONFIG)::/.test(k)) walk(it.object ?? {});
  }
  return [...out].sort();
}

/** Stand-in owners are deployed, but someone has to put the real owner in afterwards. */
/** Objects that neither SailPoint's import nor this app's own routes would write when the deploy method is the import alone. */
const notImportable = (bundle: ExportDoc, cov: Coverage | null): string[] => bundle.objects.map(keyOf)
  .filter((k) => { const t = k.split('::')[0]; return !SPCONFIG_IMPORTABLE.has(t) && !PSEUDO_TYPES.has(t) && cov?.routes[k] !== 'object'; });
const importOnlyText = (k: string): string => `${k}: SailPoint's import API can't import ${k.split('::')[0].toLowerCase().replace(/_/g, ' ')} objects, and the deploy method is "SailPoint import API only". Choose "Automatic" or "Configuration Hub" under Settings, Deploying, and plan again.`;

/** A new object's password has to be given in this stage, and nobody agreed to go without. */
export const secretsNeeded = (p: Plan): boolean => !!p.valuesNeeded && !p.valuesException;

/**
 * A new object that still has the sandbox's address or account: right for a service both tenants share, and the mistake
 * that hurts most when it isn't. Said for each object, with the fields; refused where the stage asks for it.
 */
function stillTheSame(bundle: ExportDoc, there: ExportDoc, applied: AppliedSubstitution[], values: TenantValue[], tenants: string[], blocks: boolean, files: boolean): Caution[] {
  const where = files ? 'in config/values.csv or a properties file' : 'under Settings, Values per tenant';
  const have = new Set(there.objects.map((o) => keyOf(o).toLowerCase()));
  const tenant = tenants[tenants.length - 1];
  return bundle.objects.filter((o) => !have.has(keyOf(o).toLowerCase())).flatMap((o) => {
    const key = keyOf(o);
    const left = withoutValue(o, values, tenants, new Set(applied.filter((x) => x.key === key).map((x) => x.path)));
    if (!left.length) return [];
    const shown = left.slice(0, 4).map((f) => `${pathText(f.path).replace(/^connectorAttributes\./, '')} (${f.value.length > 60 ? `${f.value.slice(0, 57)}...` : f.value})`);
    return [{ id: `same-values:${key}`, key, text: `${key} is new in ${tenant}. It still has the sandbox value for ${shown.join(', ')}${left.length > 4 ? ` and ${left.length - 4} more` : ''}. ${blocks
      ? `Enter the value for ${tenant} ${where}, then plan again. If both tenants use the same value, select "Use everywhere". You can also ask for an exception, with your reason.`
      : `If ${tenant} needs a different value, enter it ${where}, then plan again.`}` }];
  });
}

/** SailPoint's own approval, which is no level of this app. */
export const ruleApproval = (rules: string[], tenant: string): string => `SailPoint will also ask for approval of ${rules.length === 1 ? `the connector rule ${rules[0]}` : `${rules.length} connector rules`} in the tenant ${tenant}, under Approvals, Connector Rules. That is not one of the approvals here.`;
/** "Kim Park, Noor Haddad and 3 more" */
const fewPeople = (l: string[]): string => (l.length < 2 ? l.join('') : l.length <= 4 ? `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}` : `${l.slice(0, 3).join(', ')} and ${l.length - 3} more`);

/** A new group has nobody in it. Who is in it where it comes from, and which of them the target has, by email address. */
async function newGroup(it: SpItem, name: string, source: IscClient | null, target: IscClient): Promise<Caution> {
  const key = keyOf(it), fact = 'The group has 0 members.', here = String(it.self?.name), t = target.tenantName, base = `${here} starts empty in ${t}, because SailPoint doesn't copy the members of a group.`, then = ' Until members are added, nobody can approve requests that go to this group.';
  const members = source ? await groupMembers(source, name).catch(() => null) : null;
  if (!members) return { id: `members:${key}`, key, fact, text: `${base}${then}`, saw: `${here} is not there yet, so it has no members.` };
  if (!members.length) return { id: `members:${key}`, key, fact, text: `${base} It has no members in ${source!.tenantName} either.${then}`, saw: `${here} is not there yet, so it has no members.` };
  let known: Set<string>;
  try { known = await mailsThere(target, members.map((m) => m.email)); } catch { return { id: `members:${key}`, key, fact, text: `${base}${then}` }; }
  const name2 = (m: Member) => m.name || m.email || m.id || '', gone = members.filter((m) => !m.email || !known.has(m.email.toLowerCase())), all = members.length;
  const saw = members.map((m) => `${name2(m)} (${m.email || 'no email address'}): ${m.email && known.has(m.email.toLowerCase()) ? 'found' : 'not found'}`).join('\n');
  return { id: `members:${key}`, key, fact, saw, text: `${base} ${gone.length ? `${all === 1 ? 'Its 1 member is' : gone.length === all ? `None of its ${all} members is` : `${gone.length} of its ${all} members ${gone.length === 1 ? 'is' : 'are'} not`} ${all === 1 ? 'not ' : ''}in ${t} yet: ${fewPeople(gone.map(name2))}.` : `${all === 1 ? 'Its 1 member is' : `All ${all} members are`} in ${t} already.`}${then}`,
    ...(gone.length ? { ask: `Say how ${gone.length === 1 ? 'this person is' : 'they are'} created in ${t}, and when the members are added.` } : {}) };
}

function standInCautions(used: OwnerChoice[], tenant: string): { id: string; key: string; text: string }[] {
  return used.filter((c) => c.standIn).map((c) => ({ id: `owner-stand-in:${c.from}`, key: '',
    text: `${c.to} is a stand-in owner in ${tenant} for "${c.from}". Change the owner to the right person after the deploy.` }));
}

/** A copy with each sandbox source id replaced by the id the source of that name has in the target. */
export function withSourceIdsOf(it: SpItem, targetIds: Record<string, string>): SpItem {
  const ids = new Map<string, string>();
  const named: { id: string; type: string; name: string }[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    const r = n as { type?: unknown; id?: unknown; name?: unknown };
    if (r.type === 'SOURCE' && typeof r.id === 'string' && typeof r.name === 'string') {
      const to = targetIds[r.name];
      if (to && to !== r.id) { ids.set(r.id, to); named.push({ id: to, type: 'SOURCE', name: r.name }); }
    }
    Object.values(n).forEach(walk);
  };
  walk(it.object);
  walk((it as GitItem).references);
  if (!ids.size) return it;
  let text = JSON.stringify(it.object);
  for (const [from, to] of ids) text = text.split(from).join(to);
  // The names go along, so an id written as plain text reads the same as the target's.
  return { ...it, object: JSON.parse(text), references: [...((it as GitItem).references ?? []), ...named] } as SpItem;
}

/** What SailPoint never changes on an object that is there. Its import preview doesn't say so; the write is refused. */
const NEVER_CHANGES: Record<string, [string, string]> = {
  // Taken without a word, and only half done: the settings of the new connector on the old one.
  SOURCE: ['connectorClass', 'the connector of an existing source'],
  TRANSFORM: ['type', 'the type of an existing transform'], CONNECTOR_RULE: ['type', 'the type of an existing connector rule'], TRIGGER_SUBSCRIPTION: ['triggerId', 'the trigger of an existing subscription'],
};

/** What SailPoint's import check found wrong, in plain words, and not what the app said better already. */
export function importSaid(errors: string[], said: string[], objects: SpItem[] = []): string[] {
  const usedBy = (name: string): string => {
    const l = objects.filter((o) => String(o.self?.name) !== name && JSON.stringify(o.object ?? {}).includes(`"name":${JSON.stringify(name)}`)).map(keyOf);
    return l.length ? `${l.slice(0, 5).join(', ')}${l.length > 5 ? ` and ${l.length - 5} more` : ''} ${l.length === 1 ? 'uses' : 'use'}` : 'Something in this deployment uses';
  };
  return errors.flatMap((m) => {
    const ref = /Unable to resolve reference for object \[type: (\w+), id: [^,\]]*, name: (.+?)\]/.exec(m);
    if (!ref) return [`SailPoint import check: ${m}`];
    // It comes with this deployment: another step makes it first, which SailPoint's check of the file can't know.
    if (objects.some((o) => keyOf(o).toLowerCase() === `${ref[1]}::${ref[2]}`.toLowerCase())) return [];
    const what = `${ref[1]} "${ref[2]}"`;
    return said.some((x) => x.includes(what) || (ref[1] === 'IDENTITY' && x.includes(`"${ref[2]}"`))) ? [] : [`The ${(TYPE_LABELS[ref[1]] ?? ref[1].replace(/_/g, ' ')).toLowerCase()} "${ref[2]}" isn't in the target. ${usedBy(ref[2])} it. Add it to this deployment, or create it there first. SailPoint's import check found this.`];
  });
}

/** What a rollback deleted is no longer the other half of anything: deployed again, it is new and nobody has to be told that it was there. */
function forgetDeleted(run: Run, tenant: string, keys: string[]): void {
  if (!keys.length) return;
  const gone = new Set(keys.map((k) => k.toLowerCase())), after = run.load<ExportDoc | null>('target-after.json', null)?.objects ?? [];
  forgetPairs(dataDirOfRun(run), tenant, [...after.filter((x) => gone.has(keyOf(x).toLowerCase()) && x.self?.id).map((x) => String(x.self!.id)),
    ...pairsFor(dataDirOfRun(run), tenant).filter((p) => gone.has(`${p.type}::${p.to}`.toLowerCase())).map((p) => p.toId)]);
}

/** Names of entitlements that two or more of one source have in the target; see apart(). */
const sameNames = (run: Run): string[] => run.load<string[]>('same-names.json', []);

export async function plan(run: Run, sourceBundle: ExportDoc, target: IscClient, o: PlanOptions): Promise<Plan> {
  const say = o.progress ?? (() => undefined);
  if (o.policy) configureExtras(o.policy);
  const asked: Checks = o.checks ?? {
    ...DEFAULT_CHECKS,
    source_checks: o.checkSourceHealth === false ? 'none' : (o.sourceChecks ?? 'related'),
    import_preview: o.importPreview !== false,
    access_impact: true,
  };
  // Read-only mode: the two checks that need rights to change the target are left out, and the plan says so.
  const readOnly = !!o.policy?.read_only;
  const checks: Checks = readOnly ? { ...asked, source_checks: 'none', import_preview: false } : asked;
  run.save('bundle-source.json', sourceBundle);
  if (o.keepOptions) run.save('plan-options.json', o.keepOptions);
  const tenantNames = [o.stage ?? '', target.tenantName].filter(Boolean);
  const nd = o.policy ? neverDeployFilter(sourceBundle, o.policy.extras, tenantNames) : { bundle: sourceBundle, left: [] as string[] };
  nd.bundle = logosFor(nd.bundle, tenantNames);
  // Who is in a governance group belongs to each tenant. Left out here, nobody has to exist in the target for a group to be deployed.
  const withMembers = new Set<string>();
  nd.bundle = { ...nd.bundle, objects: nd.bundle.objects.map((x) => {
    if (x.self?.type !== 'GOVERNANCE_GROUP' || !x.object || !('members' in x.object)) return x;
    const { members, ...object } = x.object as Record<string, unknown>;
    if (Array.isArray(members) && members.length) withMembers.add(keyOf(x));
    return { ...x, object };
  }) };
  if (o.source) {
    nd.bundle = { ...nd.bundle, objects: nd.bundle.objects.map((x) => (INSIDE_TYPES.has(String(x.self?.type)) ? { ...x } : x)) };
    await nameInside(o.source, nd.bundle.objects);
  }
  const added = o.source && o.policy && featureOn(o.policy.extras, 'identity_attributes') ? await missingAttributes(nd.bundle, o.source, target) : null;
  if (added) {
    say(`Added the identity attribute${added.names.length === 1 ? '' : 's'} ${added.names.join(', ')}, which ${target.tenantName} lacks`);
    nd.bundle = { ...nd.bundle, objects: [...nd.bundle.objects, added.item] };
    o = { ...o, includedDependencies: [...(o.includedDependencies ?? []), added.dependency] };
  }
  const began = o.startedAt ?? Date.now();
  const origin = originOf(sourceBundle);
  const filled = origin ? fillPlaceholders(nd.bundle, o.policy && featureOn(o.policy.extras, 'tenant_values') ? o.policy.extras.tenant_values : [], tenantNames, !!o.policy && featureOn(o.policy.extras, 'tenant_values'))
    : { bundle: nd.bundle, applied: [], missing: [] as string[] };
  const sub0 = substitute(filled.bundle, o.substitutions ?? []);
  const tv = o.policy && featureOn(o.policy.extras, 'tenant_values') && o.policy.extras.tenant_values.length
    ? applyTenantValues(sub0.bundle, o.policy.extras.tenant_values, tenantNames) : { bundle: sub0.bundle, applied: [], missing: [] as string[] };
  const ow = applyOwners(tv.bundle, o.owners ?? []);
  // The address of the sandbox itself, in a workflow or an email, becomes the one of this tenant. A value from Settings counts first.
  const restores = !!o.bringsBack || !!o.fromTarget, home = restores ? null : ownAddress(ow.bundle, o.sandbox ?? (o.source ? { name: o.source.tenantName, baseUrl: o.source.tenant.baseUrl } : null), { name: target.tenantName, baseUrl: target.tenant.baseUrl }, [...filled.applied, ...sub0.applied, ...tv.applied]);
  if (home) { ow.bundle = home.bundle; ow.applied.push(...home.applied); }
  // After the values of the tenant, which are kept under the sandbox's names, and before anything is looked for in the target.
  const pairs = o.policy && featureOn(o.policy.extras, 'object_names') && !o.bringsBack && !o.fromTarget ? pairsFor(o.dataDir ?? dataDirOfRun(run), target.tenantName) : [];
  const nameRules = o.policy && featureOn(o.policy.extras, 'object_names') && !o.bringsBack && !o.fromTarget ? o.policy.extras.object_names : [];
  const keyBefore = ow.bundle;
  const cloudHere = new Set(ow.bundle.objects.filter((x) => x.self?.type === 'RULE').map((x) => String(x.self!.name).toLowerCase())), answers = { ...(o.policy?.extras.name_answers ?? {}), ...(o.nameAnswers ?? {}) };
  const byRename = o.rename ? renameNames(o.rename, sourceBundle) : null;
  let naming = byRename ?? new Names(nameRules, pairs, tenantNames, undefined, cloudHere);
  if (!byRename) naming.all = o.allNames ?? o.sourceNames ?? null;
  let called = applyNames(ow.bundle, naming, answers);
  const sub = { bundle: called.bundle, applied: [...filled.applied, ...sub0.applied, ...tv.applied, ...ow.applied, ...called.applied] };
  let bundle = sub.bundle;
  if (nd.left.length) say(`Left out ${nd.left.length} object${nd.left.length === 1 ? '' : 's'}: Settings never deploy ${nd.left.length === 1 ? 'it' : 'them'} to ${target.tenantName}`);
  if (sub.applied.length) say(`Replaced ${sub.applied.length} environment-specific value${sub.applied.length === 1 ? '' : 's'} for ${o.stage ?? target.tenantName}`);
  run.save('bundle.json', bundle);
  say(`Reading the current configuration of ${target.tenantName}`);
  // A planned delete names the type it deletes (DELETE::TRANSFORM::name): that type is read from the target.
  const typeOf = (k: string) => (k.startsWith('DELETE::') ? k.split('::')[1] : k.split('::')[0]);
  const types = [...new Set([...bundle.objects.map((x) => typeOf(keyOf(x))), ...DEFAULT_TYPES])].filter((t) => !PSEUDO_TYPES.has(t)).sort();
  const targetExport = await exportConfig(target, types, `iscdm rollback point ${run.id}`, undefined, undefined, [...bundle.objects.map(keyOf), ...(o.rename ? [`${o.rename.type}::${o.rename.from}`] : [])]);
  await wholeStates(target, targetExport, bundle.objects.map(keyOf));
  // The object gets its name first, so everything else is planned against the tenant as it is then.
  if (o.rename) {
    targetExport.objects = asRenamed(targetExport, o.rename).objects;
    const known = answeredThere(called, targetExport);
    for (const q of called.questions) if (known[q.id] === 'yes') answers[q.id] = 'yes';
  }
  if (pairs.length || nameRules.length) {
    // The names the remembered objects have there today, and which rules are cloud rules there.
    const today: Names = new Names(nameRules, pairs, tenantNames, thereOf(targetExport, types), cloudHere); today.all = o.allNames ?? o.sourceNames ?? null;
    const first = applyNames(keyBefore, today, answers), before = answeredThere(first, targetExport);
    for (const [id, a] of Object.entries(before)) answers[id] = a;
    const again = Object.keys(before).length ? applyNames(keyBefore, today, answers) : first;
    const was = new Set(bundle.objects.map(keyOf)), late = again.bundle.objects.map(keyOf).filter((k) => !was.has(k));
    called = again; naming = today;
    if (late.length || JSON.stringify(again.bundle) !== JSON.stringify(bundle)) {
      bundle = again.bundle; sub.bundle = bundle;
      sub.applied.splice(0, sub.applied.length, ...filled.applied, ...sub0.applied, ...tv.applied, ...ow.applied, ...again.applied);
      run.save('bundle.json', bundle);
      // Settings of a source are read by its name.
      if (late.some((k) => k.startsWith('SOURCE::'))) targetExport.objects = (await exportConfig(target, types, `iscdm rollback point ${run.id}`, undefined, undefined, bundle.objects.map(keyOf))).objects;
    }
  }
  // What was filled in before the names is said of the object under the name it has there.
  const nameThere = new Map(called.renamed.map((x) => [x.key, x.to]));
  for (const a of sub.applied) { const k = nameThere.get(a.key); if (k) a.key = k; }
  if (called.renamed.length) say(`${called.renamed.length} object${called.renamed.length === 1 ? ' has' : 's have'} another name in ${target.tenantName}`);
  if (called.renamed.length || called.applied.length) {
    run.save(NAMES_FILE, { map: naming.changes(), renamed: called.renamed });
    o = { ...o, policy: { ...o.policy!, extras: settingsNamed(o.policy!.extras, called.renamed) } };
  }
  // Technical names of sources: the ones the target has at the same place are taken, the others are looked up and asked about.
  const sourcesHere = [...new Set([...(o.sourceNames?.SOURCE ?? []), ...keyBefore.objects.filter((x) => x.self?.type === 'SOURCE').map((x) => String(x.self!.name)), ...pairs.filter((p) => p.type === 'SOURCE').map((p) => p.from)])];
  let technical: NameQuestion[] = [];
  if (!restores) {
    const known = asThere(bundle, targetExport, naming, sourcesHere), same = compare(normalize(known.bundle), normalize(targetExport));
    const asked = await askTechnical(known.bundle, { source: o.source ?? null, target, names: naming, known: sourcesHere, now: targetExport, touched: (k) => same.onlyLeft.includes(k) || !!same.changed[k], answers });
    technical = asked.questions;
    if (known.applied.length || asked.applied.length) { bundle = asked.bundle; sub.bundle = bundle; sub.applied.push(...known.applied, ...asked.applied); run.save('bundle.json', bundle); }
  }
  // A source is shown in each tenant under the name people chose there: an existing one keeps it.
  const shownThere = o.rename ? new Map<string, unknown>() : new Map(targetExport.objects.filter((x) => x.self?.type === 'SOURCE').map((x) => [keyOf(x).toLowerCase(), (x.object as any)?.connectorAttributes?.cloudDisplayName]));
  bundle.objects = bundle.objects.map((x) => {
    const shown = x.self?.type === 'SOURCE' ? shownThere.get(keyOf(x).toLowerCase()) : undefined, c = (x.object as any)?.connectorAttributes;
    return typeof shown === 'string' && shown && c && 'cloudDisplayName' in c && c.cloudDisplayName !== shown ? { ...x, object: { ...x.object, connectorAttributes: { ...c, cloudDisplayName: shown } } } : x;
  });
  // Counted in the sandbox under its own names: compared with what the target calls them.
  if (o.sourceNames && naming.any) o = { ...o, sourceCounts: o.sourceCounts, namedThere: Object.fromEntries(Object.entries(o.sourceNames).map(([t, l]) => [t, l.map((n) => naming.key(`${t}::${n}`).split('::').slice(1).join('::'))])) };
  say('Checking that the sign-ins can see all of each tenant');
  const bundleTypes = [...new Set(bundle.objects.map((x) => typeOf(keyOf(x))))].filter((t) => !PSEUDO_TYPES.has(t)).sort();
  // Counts cover every type read from the target; scopes only the types this deployment changes.
  const seesTarget = () => checkVisibility(target, 'target', types, countByType(targetExport, types), { names: namesByType(targetExport, types), scopeTypes: bundleTypes, readOnly });
  let targetSeen = await seesTarget();
  if (targetSeen.missing?.length) {
    // Added after the export was taken, by another deployment for example: those types are read once more before anybody is told.
    say(`Something was added to ${target.tenantName} meanwhile: reading it again`);
    const late = targetSeen.missing;
    const again = await exportConfig(target, late, `iscdm rollback point ${run.id}`, undefined, undefined, bundle.objects.map(keyOf));
    targetExport.objects = [...targetExport.objects.filter((x) => !late.includes(String(x.self?.type))), ...again.objects.filter((x) => late.includes(String(x.self?.type)))];
    targetSeen = await seesTarget();
  }
  // A logo that didn't change in Git stays as the target has it, once its branding is there.
  const brands = new Set(targetExport.objects.map(keyOf).filter((k) => k.startsWith('BRANDING_CONFIG::')).map((k) => k.toLowerCase()));
  bundle = { ...bundle, objects: bundle.objects.filter((x) => !(x.object?.unchanged && brands.has(`branding_config::${String((x.object as any).source).toLowerCase()}`))) };
  const attributes = targetExport.objects.find((x) => x.self?.type === 'IDENTITY_OBJECT_CONFIG');
  bundle = { ...bundle, objects: bundle.objects.map((x) => (x.self?.type === 'IDENTITY_OBJECT_CONFIG' ? withTargetsAttributes(x, attributes) : x)) };
  if (o.bringsBack) {
    const there = new Set(targetExport.objects.map((x) => `delete::${keyOf(x)}`.toLowerCase())), gone = bundle.objects.map(keyOf).filter((k) => k.startsWith('DELETE::') && !there.has(k.toLowerCase()));
    if (gone.length) {
      say(`${gone.length} object${gone.length === 1 ? '' : 's'} added by hand ${gone.length === 1 ? 'is' : 'are'} gone again: nothing to delete`);
      bundle = { ...bundle, objects: bundle.objects.filter((x) => !gone.includes(keyOf(x))) };
    }
  }
  run.save('bundle.json', bundle);
  run.save('target-before.json', targetExport);
  const matchOn = { alias: !!o.policy && featureOn(o.policy.extras, 'owner_alias'), value: !!o.policy && featureOn(o.policy.extras, 'entitlement_values') };
  let matched: Matched | null = null;
  // Two entitlements of one name on one source: which of them is meant is known by its attribute and value.
  const several = o.source && !matchOn.value ? await twins(bundle, target) : new Set<string>();
  const twinNames = namesOf(bundle.objects, several);
  if (twinNames.length) run.save('same-names.json', twinNames);
  if (o.source && several.size) matchOn.value = true;
  if (o.source && (matchOn.alias || matchOn.value)) {
    say(`Matching ${[matchOn.alias ? 'people by alias' : '', matchOn.value ? 'entitlements by value' : ''].filter(Boolean).join(' and ')} in ${target.tenantName}`);
    // An owner the author or an admin chose stays the chosen one.
    matched = await matchReferences(bundle, o.source, target, targetExport, { ...matchOn, skipNames: ow.used.map((c) => c.to), ...(several.size ? { only: several } : {}) });
    bundle = matched.bundle;
    sub.applied.push(...matched.applied);
    run.save('bundle.json', bundle);
    run.save('matched-ids.json', matched.ids);
  }

  // Production's own addresses and accounts stay: an object from the sandbox would bring the sandbox's. A file in Git is what somebody
  // wrote for this tenant, so there it is only said.
  const tenantValues = o.policy && featureOn(o.policy.extras, 'tenant_values') ? o.policy.extras.tenant_values : [];
  const keepsOwn = !origin && !o.replaceOwn;
  const mineThere = ownValues(bundle, targetExport, { keep: keepsOwn, values: tenantValues, tenants: tenantNames, applied: sub.applied });
  if (keepsOwn && mineThere.own.length) {
    bundle = mineThere.bundle;
    say(`Kept ${mineThere.own.length} address${mineThere.own.length === 1 ? '' : 'es'} or account${mineThere.own.length === 1 ? '' : 's'} as ${target.tenantName} has them`);
    run.save('bundle.json', bundle);
  }
  const ownSaid = ownLines(mineThere.own, target.tenantName, keepsOwn);
  const partsKept = keepSourceParts(bundle, targetExport, o.policy?.extras.source_keeps, target.tenantName, sub.applied);
  if (partsKept.lines.length) {
    bundle = partsKept.bundle;
    run.save('bundle.json', bundle);
  }
  const attributesKept = withKeptAttributes(bundle, targetExport, o.dataDir ?? dataDirOfRun(run), target.tenantName);
  if (attributesKept.lines.length) {
    bundle = attributesKept.bundle;
    run.save('bundle.json', bundle);
    partsKept.lines.push(...attributesKept.lines);
  }

  const order = freePriorities(bundle, targetExport, target.tenantName);
  if (order.applied.length) {
    bundle = order.bundle;
    sub.applied.push(...order.applied);
    run.save('bundle.json', bundle);
  }

  const visibility: VisibilityCheck[] = [];
  if (o.source) visibility.push(await checkVisibility(o.source, 'source', bundleTypes, o.sourceCounts ?? null, { names: o.sourceNames ?? undefined }));
  visibility.push(targetSeen);
  say('Checking workflows and owners');
  const pc = await planChecks(target, bundle, { matched: matched?.ids, alias: matchOn.alias, attributes: targetExport.objects.filter((x) => x.self?.type === 'IDENTITY_PROFILE').flatMap((x) => ((x.object as any)?.identityAttributeConfig?.attributeTransforms ?? []).map((t: any) => String(t?.identityAttributeName ?? ''))) });
  pc.cautions.push(...order.cautions);
  // The same number under another name can be somebody else: said, so that the developer looks.
  const byNumber = new Map<string, string[]>();
  for (const x of matched?.applied ?? []) if (x.value === 'Matched by employee number') byNumber.set(`${x.from}|${x.to}`, [...new Set([...(byNumber.get(`${x.from}|${x.to}`) ?? []), x.key])]);
  for (const [who, keys] of byNumber) { const [from, to] = who.split('|'); pc.cautions.push({ id: `same-number:${from}`, key: keys[0], text: `${from} from the sandbox becomes ${to} in ${target.tenantName}, because both have the same employee number (${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ` and ${keys.length - 3} more` : ''}). If they are two different people, choose the right person.` }); }
  const thereNow = new Set(targetExport.objects.map((x) => keyOf(x).toLowerCase()));
  for (const it of bundle.objects.filter((x) => x.self?.type === 'CONNECTOR_RULE' && thereNow.has(keyOf(x).toLowerCase()))) {
    const runs = sourcesRunning(String(it.self?.name), targetExport.objects);
    pc.cautions.push({ id: `${runs.length ? 'rule-runs' : 'rule-unused'}:${keyOf(it)}`, key: keyOf(it), text: runs.length
      ? `${runs.length === 1 ? `Source ${runs[0]} has this rule in its settings` : `${runs.length} sources have this rule in their settings: ${runs.slice(0, 5).join(', ')}${runs.length > 5 ? ` and ${runs.length - 5} more` : ''}`}. ${ruleRuns((it.object as any)?.type)} The rule's code runs in SailPoint; the app can't test what it does. Test it in another tenant first.`
      : `No source in ${target.tenantName} has this rule in its settings.` });
  }
  // Scripts of Active Directory and its like run in IQService, which refuses them without TLS. SailPoint gives no error for that.
  const after = [...bundle.objects, ...targetExport.objects.filter((x) => !bundle.objects.some((b) => keyOf(b).toLowerCase() === keyOf(x).toLowerCase()))];
  for (const it of after.filter((x) => x.self?.type === 'CONNECTOR_RULE' && /^Connector(?:Before|After)(?:Create|Modify|Delete)$/.test(String((x.object as any)?.type)))) {
    const moves = (x: SpItem) => bundle.objects.includes(x), name = String(it.self?.name);
    const plain = sourcesRunning(name, after.filter((x) => (moves(x) || moves(it)) && String((x.object as any)?.connectorAttributes?.useTLSForIQService) !== 'true'));
    if (plain.length) pc.cautions.push({ id: `rule-tls:${keyOf(it)}`, key: keyOf(it), saw: plain.map((x) => `${x}: useTLSForIQService is not true`).join('\n'), text: `${keyOf(it)} will not run on ${plain.join(', ')}: TLS for IQService is off there (useTLSForIQService). SailPoint then skips the script and shows no error. Switch on TLS, and the ScriptExecutor service on the IQService computer.` });
  }
  for (const key of await alreadyWaiting(target, bundle.objects.map(keyOf), dirname(run.dir))) {
    pc.cautions.push({ id: `rule-waiting:${key}`, key, text: `${key} already has a change that waits for approval in ${target.tenantName}. SailPoint takes one change at a time, so this deployment stops at it. Approve or reject that one first in SailPoint, under Approvals, Connector Rules.` });
  }
  for (const it of bundle.objects) {
    if (it.self?.type === 'GOVERNANCE_GROUP' && !thereNow.has(keyOf(it).toLowerCase())) pc.cautions.push(await newGroup(it, called.renamed.find((x) => x.to === keyOf(it))?.key.split('::').slice(1).join('::') ?? String(it.self.name), o.source ?? null, target));
    if (it.self?.type === 'SOD_POLICY' && (it.object as any)?.scheduled === true) pc.cautions.push({ id: `sod-schedule:${keyOf(it)}`, key: keyOf(it), text: `${keyOf(it)} runs on a schedule. SailPoint does not export the schedule, so set it in ${target.tenantName} after the deployment.` });
    if (it.self?.type === 'SOURCE') {
      const cur = targetExport.objects.find((x) => keyOf(x).toLowerCase() === keyOf(it).toLowerCase());
      const named = (o: any) => (Array.isArray(o?.passwordPolicies) ? o.passwordPolicies : []).map((x: any) => String(x?.name ?? '')).sort();
      if (cur && named(it.object).join('|') !== named(cur.object).join('|')) pc.cautions.push({ id: `password-policies:${keyOf(it)}`, key: keyOf(it), text: `${keyOf(it)} has ${named(it.object).length ? `the password ${named(it.object).length === 1 ? 'policy' : 'policies'} ${named(it.object).join(', ')}` : 'no password policy'} in the sandbox. In ${target.tenantName} it is different and stays as it is, because SailPoint does not allow a deployment to change this on an existing source. If you want it to be the same, make it by hand in SailPoint.` });
    }
    if (it.self?.type === 'ROLE') {
      const people = (x: any): string[] => (x?.membership?.type === 'IDENTITY_LIST' ? (x.membership.identities ?? []).map((p: any) => String(p?.name ?? '').toLowerCase()) : []);
      const had = targetExport.objects.find((x) => keyOf(x).toLowerCase() === keyOf(it).toLowerCase()), now = new Set(people(it.object)), was = new Set(people(had?.object));
      const moved = had ? [...now].filter((p) => !was.has(p)).length + [...was].filter((p) => !now.has(p)).length : 0;
      if (moved > 500) pc.cautions.push({ id: `members:${keyOf(it)}`, key: keyOf(it), text: `${keyOf(it)} adds or removes ${moved.toLocaleString('en-US')} people named one by one, and SailPoint takes only 500 at a time. Deploy it in smaller steps, or use a membership rule instead of names.` });
    }
    if (it.self?.type === 'ROLE' && (it.object as any)?.dimensional === true) pc.cautions.push({ id: `dimensions:${keyOf(it)}`, key: keyOf(it), text: `${keyOf(it)} has dimensions. SailPoint exports only their names, so the app can't copy them. Add them in ${target.tenantName} after the deployment.` });
  }

  // Whether a workflow is on is decided in the tenant it runs in: someone may have switched it off there for a reason, or it is
  // off in the sandbox only for a test. It is changed when the author asks for it, and said each time.
  const workflowState = (sourceBundle as { workflowState?: WorkflowState }).workflowState;
  const stateKept: { key: string; on: boolean }[] = [];
  const roleThere = new Map(targetExport.objects.filter((x) => x.self?.type === 'ROLE').map((x) => [keyOf(x).toLowerCase(), x.object?.enabled !== false]));
  if (workflowState === 'off') {
    bundle.objects = bundle.objects.map((it) => (it.object?.enabled && (it.self?.type === 'WORKFLOW' || (it.self?.type === 'ROLE' && !roleThere.has(keyOf(it).toLowerCase()))) ? { ...it, object: { ...it.object, enabled: false } } : it));
    const n = bundle.objects.filter((it) => it.self?.type === 'WORKFLOW').length;
    if (n) pc.cautions.push({ id: 'workflow-state:none', key: '', text: `${n === 1 ? 'The workflow is' : `All ${n} workflows are`} off in ${target.tenantName} after the deployment, as requested. Switch ${n === 1 ? 'it' : 'them'} on in SailPoint, or plan again with "On or off as here".` });
  }
  // A role that is there is never switched off with the workflows: people would lose what it gives.
  if (!workflowState || workflowState === 'off') {
    const there = new Map(targetExport.objects.filter((x) => HAS_STATE.has(String(x.self?.type)) && typeof x.object?.enabled === 'boolean').map((x) => [keyOf(x), !!x.object?.enabled]));
    bundle.objects = bundle.objects.map((it) => {
      const on = HAS_STATE.has(String(it.self?.type)) && !(workflowState === 'off' && it.self?.type !== 'ROLE') && !(restores && it.self?.type === 'ROLE') ? there.get(keyOf(it)) : undefined;
      if (on === undefined || on === !!it.object?.enabled) return it;
      stateKept.push({ key: keyOf(it), on });
      return { ...it, object: { ...it.object, enabled: on } };
    });
    for (const on of [true, false]) {
      const them = stateKept.filter((x) => x.on === on).map((x) => x.key);
      if (them.length) pc.cautions.push({ id: `workflow-state:${on ? 'on' : 'off'}`, key: them.length === 1 ? them[0] : '', text: `${them.slice(0, 10).join(', ')}${them.length > 10 ? ` and ${them.length - 10} more` : ''} ${them.length === 1 ? 'is' : 'are'} switched ${on ? 'on' : 'off'} in ${target.tenantName} and ${on ? 'off' : 'on'} where ${them.length === 1 ? 'it comes' : 'they come'} from. ${them.length === 1 ? 'It stays' : 'They stay'} ${on ? 'on' : 'off'}. To switch ${them.length === 1 ? 'it' : 'them'} ${on ? 'off' : 'on'} as well, plan again with "On or off as here".` });
    }
  }
  // A role that is off is given to nobody, and people who need it only notice later.
  const offThere = new Set(targetExport.objects.filter((x) => x.self?.type === 'ROLE').map((x) => keyOf(x).toLowerCase()));
  const newOff = restores ? [] : bundle.objects.filter((x) => x.self?.type === 'ROLE' && x.object?.enabled === false && !offThere.has(keyOf(x).toLowerCase())).map(keyOf);
  if (newOff.length) pc.cautions.push({ id: 'role-off', key: newOff.length === 1 ? newOff[0] : '', text: `${newOff.slice(0, 10).join(', ')}${newOff.length > 10 ? ` and ${newOff.length - 10} more` : ''} ${newOff.length === 1 ? 'is' : 'are'} created switched off, ${workflowState === 'off' ? 'as requested' : `as where ${newOff.length === 1 ? 'it comes' : 'they come'} from`}. Nobody gets ${newOff.length === 1 ? 'it' : 'them'} until somebody switches ${newOff.length === 1 ? 'it' : 'them'} on.` });
  // What is approved is what is written: the changed copy is the one that is kept.
  if (workflowState === 'off' || stateKept.length) run.save('bundle.json', bundle);
  if (o.removedFromGit?.keys.length) {
    const goes = new Set(bundle.objects.filter((x) => x.self?.type === 'DELETE').map((x) => String(x.self?.name))), there = new Set(targetExport.objects.map(keyOf));
    const left = o.removedFromGit.keys.map((k) => naming.key(k)).filter((k) => there.has(k));
    if (left.length) {
      // Kept with the plan, so that they are said again next time, until they are gone.
      run.save('git-removed.json', left);
      const open = left.filter((k) => !goes.has(k));
      if (open.length) pc.cautions.push({ id: 'removed-from-git', key: '', text: `${open.length === 1 ? 'An object is' : `${open.length.toLocaleString('en-US')} objects are`} still in ${target.tenantName}, but no longer in Git: ${open.slice(0, 10).join(', ')}${open.length > 10 ? ` and ${open.length - 10} more` : ''}. The app does not delete ${open.length === 1 ? 'it' : 'them'} automatically. To delete ${open.length === 1 ? 'it' : 'them'}, open New deployment and select ${open.length === 1 ? 'it' : 'them'} under "Only in ${target.tenantName}".` });
    }
  }
  pc.cautions.push(...notThereYet(bundle, targetExport, target.tenantName));
  // A service desk integration names its sources by id inside its settings: compared with the target's ids.
  const targetSourceIds = idByName(targetExport, 'SOURCE');
  const compared = { ...bundle, objects: bundle.objects.map((it) => (keyOf(it).startsWith('SERVICE_DESK_INTEGRATION::') ? withSourceIdsOf(it, targetSourceIds) : it)) };
  // Fields that belong to a tenant are never written, so they are no change either.
  compared.objects = asWritten(compared.objects, targetExport.objects, o.policy?.extras.never_copy ?? {}, o.dataDir ?? dataDirOfRun(run));
  const res = compareForDeploy(normalize({ ...compared, objects: apart(compared.objects, twinNames) }, [...apart(compared.objects, twinNames), ...apart(targetExport.objects, twinNames)], targetExport.objects), normalize({ ...targetExport, objects: apart(await withClusters(target, compared.objects, targetExport.objects), twinNames) }, undefined, targetExport.objects));
  const modifies: Record<string, FieldChange[]> = {};
  for (const [k, changes] of Object.entries(res.changed)) {
    modifies[k] = changes.map((c: Change) => ({ path: c.path, target: c.right, bundle: c.left }));
  }
  if (o.rename) { const k = `${o.rename.type}::${o.rename.to}`; modifies[k] = [{ path: 'name', target: o.rename.from, bundle: o.rename.to }, ...(modifies[k] ?? [])]; }
  const replaceSecrets = !!(sourceBundle as { replaceSecrets?: boolean }).replaceSecrets;
  if (replaceSecrets) {
    // A secret to replace is a change of its own, also when nothing else in the source differs.
    for (const it of bundle.objects) {
      const k = keyOf(it);
      const given = k.startsWith('SOURCE::') && (Object.keys((it as GitItem).secretVars ?? {}).length || o.policy?.extras.secret_env.some((e) => e.key === k && tenantNames.some((n) => n.toLowerCase() === e.tenant.toLowerCase())));
      if (given && !modifies[k] && !res.onlyLeft.includes(k)) modifies[k] = [{ path: 'secrets', target: '(set)', bundle: '(replaced on deploy)' }];
    }
  }
  const touched = new Set([...res.onlyLeft, ...Object.keys(modifies)]);
  let autoPicked: PickedIdentity[] = [];
  if (checks.test_identities === 'auto' && o.analyze !== false) {
    say('Picking test identities from each affected group');
    autoPicked = (await pickTestIdentities(target, bundle, targetExport, touched, checks.auto_test_identities_per_group))
      .filter((x) => !o.canaryIds.includes(x.id));
  }
  // Test identities can be typed as ids or as names: names are looked up; any not found exactly once blocks the plan.
  const named = await resolveIdentities(target, o.canaryIds);
  const canaryIds = [...named.ids, ...autoPicked.map((x) => x.id).filter((id) => !named.ids.includes(id))];
  if (canaryIds.length) say(`Reading ${canaryIds.length} test identities`);
  const canaries: Snapshot = canaryIds.length ? await snapshotIdentities(target, canaryIds) : {};
  run.save('canaries-before.json', canaries);
  const impact = Object.keys(canaries).length || (checks.access_impact && o.analyze !== false)
    ? await preview(target, bundle, targetExport, touched, canaries, checks.access_impact, say, o.policy?.people_looked_at)
    : { profiles: {}, expected: {} };
  const scope = checks.source_checks;
  const deep = checks.source_check_depth === 'deep';
  const related = relatedSources(bundle, touched);
  if (scope === 'all') say('Testing every source connection');
  else if (scope === 'related' && related.length) say(`Testing ${related.length === 1 ? 'the connection of 1 related source' : `connections of ${related.length} related sources`}`);
  const sourcesBefore = scope === 'none' ? [] : await checkSources(target, scope === 'all' ? undefined : related, 6, deep, (done, all) => say(`Testing the connections of sources: ${done} of ${all}`));
  let importCheck: Plan['importCheck'];
  const via = o.deployVia ?? 'auto';
  say('Working out routes, secrets and the deploy order');
  const cv = o.policy ? await planCoverage({
    run, bundle, targetExport, target, source: o.source ?? null, policy: o.policy, dataDir: o.dataDir ?? dataDirOfRun(run),
    names: tenantNames, touched: new Set([...touched, ...bundle.objects.map(keyOf).filter((k) => PSEUDO_TYPES.has(k.split('::')[0]))]), sourceNames: o.namedThere ?? o.sourceNames,
    modified: Object.fromEntries(Object.entries(modifies).map(([k, f]) => [k, f.map((c) => c.path)])),
  }) : null;
  if (cv?.same.size) res.onlyLeft = res.onlyLeft.filter((k) => !cv.same.has(k));
  const shown = new Set(sub.applied.map((a) => `${a.key}|${a.path}`));
  // Fields only a source's own API returns are filled in there, so the plan says those too.
  sub.applied.push(...(cv?.replaced ?? []).filter((a) => !shown.has(`${a.key}|${a.path}`)));
  const blocksMissing = !!o.policy && blocksMissingValues(o.policy, o.stage ?? '');
  const exception = blocksMissing ? (o.exception ?? '').trim().slice(0, 500) : '';
  const unfilled = stillTheSame(bundle, targetExport, sub.applied, o.policy && featureOn(o.policy.extras, 'tenant_values') ? o.policy.extras.tenant_values : [], tenantNames, blocksMissing && !exception, !!o.valuesInFiles);
  const routeOf = (k: string) => cv?.coverage.routes[k] ?? (SPCONFIG_IMPORTABLE.has(k.split('::')[0]) ? 'import' : 'object');
  const keptAsIs = Object.entries(modifies).flatMap(([k, f]) => {
    const [field, word] = NEVER_CHANGES[k.split('::')[0]] ?? [];
    const c = field && f.find((x) => x.path === field && x.target && x.bundle);
    return c ? [`${k}: SailPoint doesn't let ${word} be changed (it is "${c.target}" in ${target.tenantName}, and "${c.bundle}" here). Give the changed one a new name${k.startsWith('TRANSFORM::') ? ' and use that name where it is used' : ''}, or delete it in the target and plan again.`] : [];
  });
  // Two objects that would get one name are named by what they are called in the sandbox, and only once.
  const twoAsOne = clashes(called.bundle).map((c) => c.key);
  const nameSaid = nameNotes(called, targetExport, target.tenantName, touched, answers, !!o.rename);
  if (o.rename) nameSaid.cautions = nameSaid.cautions.filter((c) => !c.id.startsWith('name-links:'));
  nameSaid.questions.push(...technical.filter((q) => touched.has(q.key)));
  nameSaid.blockers.push(...technical.filter((q) => touched.has(q.key) && !q.answer).map((q) => technicalBlocker(q, target.tenantName)));
  pc.cautions.push(...nameSaid.cautions, ...addressCautions((home?.other ?? []).map((x) => ({ ...x, key: naming.key(x.key) })).filter((x) => touched.has(x.key)), target.tenantName));
  if (o.rename) {
    const inIt = new Set(bundle.objects.map(keyOf));
    nameSaid.questions.push(...called.questions.filter((q) => inIt.has(q.key) && !nameSaid.questions.includes(q)));
    for (const q of called.questions) if (q.kind === 'code' && inIt.has(q.key) && !touched.has(q.key) && q.answer !== 'yes') nameSaid.blockers.push(codeBlocker(q, target.tenantName));
    for (const q of called.questions) if (q.kind === 'text' && !q.answer && inIt.has(q.key) && !touched.has(q.key)) nameSaid.blockers.push(textBlocker(q, target.tenantName));
    pc.cautions.push(...renameCautions(o.rename, target.tenantName, o.policy?.extras.object_names ?? []));
  }
  // Switched off after it was used: what was deployed under another name is not found, and would be there twice.
  if (!restores && o.policy && !featureOn(o.policy.extras, 'object_names')) {
    const ids = thereOf(targetExport, types).ids, twice = bundle.objects.filter((x) => res.onlyLeft.includes(keyOf(x))).flatMap((x) => {
      const pair = pairsFor(o.dataDir ?? dataDirOfRun(run), target.tenantName).find((q) => q.type === x.self?.type && (!q.fromId ? q.from === x.self?.name : !!x.self?.id && q.fromId.replace(/-/g, '').toLowerCase() === x.self.id.replace(/-/g, '').toLowerCase())), now = pair && ids.get(pair.toId.replace(/-/g, '').toLowerCase());
      return now && now !== x.self!.name ? [{ key: keyOf(x), now }] : [];
    });
    for (const t of twice.slice(0, 20)) pc.cautions.push({ id: `name-off:${t.key}`, key: t.key, text: `${t.key} is already in ${target.tenantName} under the name ${t.now}. Names per tenant is switched off, so this deployment creates it a second time. Switch it on under Settings, Names per tenant, and plan again.` });
  }
  // Who answered is kept with the plan, and what was answered is part of what is approved.
  const given = o.nameAnswers ?? {}, fromFile = o.policy?.extras.name_answers ?? {};
  for (const q of nameSaid.questions) if (q.answer) q.by = given[q.id] === q.answer ? o.author : fromFile[q.id] === q.answer ? 'policy.json' : 'target';
  const decided = nameSaid.questions.filter((q) => q.answer && q.by !== 'target').map((q) => [q.id, q.answer]);
  if (decided.length) { bundle = { ...bundle, nameAnswers: Object.fromEntries(decided) } as ExportDoc; run.save('bundle.json', bundle); }
  const routeBlockers: string[] = [...nameSaid.blockers, ...(o.noPairs && called.renamed.length ? [`This pipeline does not know what was deployed to ${target.tenantName} before. An object that somebody renamed there would be created a second time. Connect the pipeline to the app, or keep the file name-pairs.json of the last run in the repository. For the very first deployment, add that file with {} in it.`] : []), ...keptAsIs, ...sharedNames(bundle, targetExport, target.tenantName).filter((b) => !twoAsOne.some((k) => b.startsWith(`${k}: `))), ...(cv?.blockers ?? []), ...new Set([...filled.missing, ...tv.missing, ...(cv?.missing ?? [])]), ...(matched?.problems ?? [])];
  if (via === 'auto') {
    const other = bundle.objects.map(keyOf).filter((k) => !SPCONFIG_IMPORTABLE.has(k.split('::')[0]) && !OBJECT_ROUTE_TYPES.has(k.split('::')[0])
      && !PSEUDO_TYPES.has(k.split('::')[0]) && !EXTRA_TYPES[k.split('::')[0]]);
    for (const k of other) routeBlockers.push(`${k}: this app doesn't deploy objects of the type ${k.split('::')[0].toLowerCase().replace(/_/g, ' ')}. Take it out of this deployment and create it in SailPoint by hand.`);
    // The built-in object route checks its own types; the types this app writes with its own rules are checked by the coverage plan.
    const objs = bundle.objects.filter((it) => OBJECT_ROUTE_ORDER.includes(keyOf(it).split('::')[0]));
    if (objs.length) {
      say(`Checking that ${objs.length} object${objs.length === 1 ? '' : 's'} can be written through SailPoint's APIs (references found in ${target.tenantName})`);
      for (const p of await preflightObjects(target, objs, targetExport, o.source ?? null, bundle.objects.map(keyOf), matched?.ids)) routeBlockers.push(`Deploy check: ${p}`);
    }
    const sources = bundle.objects.filter((it) => keyOf(it).startsWith('SOURCE::'));
    if (sources.length) for (const p of await preflightPeople(target, sources, targetExport, matched?.ids)) routeBlockers.push(`Deploy check: ${p}`);
  }
  // With SailPoint's import alone, a type it can't import would be approved, "deployed" and never written.
  if (via === 'spconfig') for (const k of notImportable(bundle, cv?.coverage ?? null)) routeBlockers.push(importOnlyText(k));
  const importable: ExportDoc = { ...bundle, objects: bundle.objects.filter((it) => !PSEUDO_TYPES.has(keyOf(it).split('::')[0]) && routeOf(keyOf(it)) !== 'object'
    && (via !== 'auto' || SPCONFIG_IMPORTABLE.has(keyOf(it).split('::')[0]))) };
  if (checks.import_preview && via !== 'confighub' && importable.objects.length) {
    say(`Asking ${target.tenantName} to check the import (preview, changes nothing)`);
    try {
      // A new source goes in through its own API before the import, so the preview has to be told of it: an identity
      // profile that uses it would be reported as pointing to nothing.
      const inImport = new Set(importable.objects.map(keyOf));
      const before = bundle.objects.filter((it) => keyOf(it).startsWith('SOURCE::') && !inImport.has(keyOf(it)) && res.onlyLeft.includes(keyOf(it)));
      const pv = await importConfig(target, { ...importable, objects: [...before, ...importable.objects] }, { preview: true, name: `iscdm-preview-${run.id}` });
      const errors = pv.errors.map((m) => `${m.type}: ${m.text}`);
      const warnings = pv.warnings.map((m) => `${m.type}: ${m.text}`);
      const would = new Set(pv.wouldImport.map((k) => k.toLowerCase()));
      let unconfirmed = false;
      for (const k of importable.objects.map(keyOf)) {
        const [type, ...rest] = k.split('::');
        const name = rest.join('::');
        if (!SPCONFIG_IMPORTABLE.has(type)) {
          errors.push(`${k}: SailPoint's import API can't import ${type.toLowerCase().replace(/_/g, ' ')} objects (only ${[...SPCONFIG_IMPORTABLE].map((t) => t.toLowerCase().replace(/_/g, ' ')).join(', ')}). Deploy it with "deploy_via": "confighub".`);
          continue;
        }
        if (pv.errors.some((m) => m.text.includes(name)) || would.has(k.toLowerCase())) continue;
        // Importable, but the preview didn't name it: usually an update (the preview lists new objects only),
        // or another error in the preview stops it (shown above).
        if (res.onlyLeft.includes(k)) unconfirmed = true;
      }
      if (unconfirmed && pv.status === 'COMPLETE') warnings.push("SailPoint's preview didn't name every object it would import, so coverage couldn't be fully confirmed.");
      importCheck = { jobId: pv.jobId, status: pv.status, errors, warnings };
    } catch (e) {
      importCheck = { jobId: '', status: 'UNAVAILABLE', errors: [], warnings: [`The import preview could not run: ${(e as Error).message.slice(0, 300)}`] };
    }
  }
  if (o.analyze !== false) say('Working out the impact (dependencies, access, SoD, workflows, lifecycle)');
  const analysis = o.analyze === false ? emptyAnalysis() : await analyze(target, {
    bundle: { ...bundle, objects: asWritten(bundle.objects, targetExport.objects, o.policy?.extras.never_copy ?? {}, o.dataDir ?? dataDirOfRun(run)) }, target: targetExport, adds: res.onlyLeft, modifies, canaries, sourcesBefore,
    secretsPassedOn: [...new Set((cv?.coverage.secrets ?? []).map((x) => x.key))].filter((k) => cv!.coverage.secrets.every((x) => x.key !== k || x.state !== 'enter')),
    say, samples: Object.fromEntries(Object.entries(impact.profiles).map(([k, x]) => [k, x.sample])), onPeople: (g) => { if (g.length) run.save(PEOPLE_FILE, g); }, lost: cv?.coverage.deletes ?? [],
    matched: matched?.ids, previewedProfiles: Object.keys(impact.profiles).filter((k) => impact.profiles[k].canariesInProfile || impact.profiles[k].sample?.looked),
    options: { counts: checks.access_impact, sodTenant: checks.sod === 'tenant', maxSearches: o.policy?.max_searches_per_plan ?? 200 },
  });
  // The names have a file of their own; the plan keeps the numbers.
  for (const x of Object.values(impact.profiles)) delete x.sample?.who;
  for (const [profile, x] of Object.entries(impact.profiles)) {
    const s = x.sample, moved = movedPeople(s), n = (v: number): string => v.toLocaleString('en-US');
    if (!s?.looked) continue;
    if (moved) (analysis.stateMoves ??= []).push({ profile, people: moved, ...(s.people > s.looked ? { most: peopleRange(s.stateChanges, s)[1] } : {}) });
    const all = s.people <= s.looked;
    // Roles that aren't in the deployment as well: other values alone take or give them.
    const about = (v: number): string => { const x = scaledTo(v, s), [lo, hi] = peopleRange(v, s); return `${all ? '' : 'about '}${n(x)} ${x === 1 ? 'person' : 'people'}${all ? '' : ` (between ${n(lo)} and ${n(hi)})`}`; };
    const byRole = Object.entries(s.roles ?? {}).sort((a, b) => b[1].lose - a[1].lose || b[1].gain - a[1].gain), few = byRole.slice(0, 5).map(([k, r]) => `${k}: ${[...(r.lose ? [`${about(r.lose)} lose${r.lose === 1 && all ? 's' : ''} this role`] : []), ...(r.gain ? [`${about(r.gain)} get${r.gain === 1 && all ? 's' : ''} this role`] : [])].join(' and ')}`);
    if (byRole.length) (analysis.roleMoves ??= []).push(...byRole.slice(0, 50).map(([role, r]) => ({ role, lose: scaledTo(r.lose, s), gain: scaledTo(r.gain, s), about: !all })));
    if (byRole.length) analysis.findings.push({ id: 'f-roles-move', level: 'high', key: `IDENTITY_PROFILE::${profile}`, message: `This deployment changes values of people in the identity profile "${profile}", and some roles depend on those values. ${few.join('. ')}.${byRole.length > 5 ? ` The same happens with ${n(byRole.length - 5)} more ${byRole.length === 6 ? 'role' : 'roles'}.` : ''} This happens when SailPoint next processes these people.` });
    if (s.mayMove?.length) analysis.findings.push({ id: 's-sample', level: 'high', key: `IDENTITY_PROFILE::${profile}`, message: `Values in the identity profile "${profile}" change, and ${s.mayMove.slice(0, 5).map((x) => `the role ${x.role} depends on ${x.by}`).join(', ')}${s.mayMove.length > 5 ? ` and ${n(s.mayMove.length - 5)} more` : ''}. The app checked ${n(s.looked)} of ${n(s.people)} people, and none of them gets or loses it. To check more people, change the number under Settings, Limits and links.` });
    if (s.stateChanges) {
      const moves = Object.entries(s.moves).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k}: ${n(v)}`).join(', ');
      const text = `${all ? n(moved) : `About ${n(moved)}`} of the ${n(s.people)} people in the identity profile "${profile}" ${moved === 1 && all ? 'gets' : 'get'} a new lifecycle state (${all ? 'everybody was looked at' : `${n(s.stateChanges)} of ${n(s.looked)} picked at random, so between ${n(peopleRange(s.stateChanges, s)[0])} and ${n(peopleRange(s.stateChanges, s)[1])}`}: ${moves}). Their accounts and access then change as that state says. This happens when SailPoint next processes these people, which can be right after the deployment. The app can't delay it.`;
      analysis.findings.push({ id: 'f-state-move', level: 'high', key: `IDENTITY_PROFILE::${profile}`, message: text });
    } else if (!all && !s.notTried?.cloudLifecycleState) {
      analysis.findings.push({ level: 'info', key: `IDENTITY_PROFILE::${profile}`, message: `The app checked ${n(s.looked)} people picked at random in the identity profile "${profile}", and none of them gets a new lifecycle state. The profile has ${n(s.people)} people; the other ${n(s.people - s.looked)} were not looked at. To check more people, change the number under Settings, Limits and links, or add test identities.` });
    }
  }
  // A value of the source tenant that would go along unseen, inside a longer text or somewhere its path doesn't name.
  if (!origin && o.policy && featureOn(o.policy.extras, 'tenant_values')) for (const it of bundle.objects.filter((x) => touched.has(keyOf(x)))) {
    for (const l of stillFromSource(it, o.policy.extras.tenant_values, tenantNames)) {
      analysis.findings.push({ id: 'f-old-value', level: 'high', key: keyOf(it), message: `${l.path} still holds the value ${l.name} has in the tenant this comes from. ${target.tenantName} has another one. Under Settings, Values per tenant, tick "Also inside longer text" for ${l.name} or correct its path, then plan again. If this text is meant to stay, nothing is needed.` });
    }
  }
  for (const [id, acc] of Object.entries(analysis.expectedAccess)) impact.expected[id] = { ...(impact.expected[id] ?? {}), [ACCESS_KEY]: acc };

  let deprecations: DeprecationNotes | undefined;
  if (o.policy && featureOn(o.policy.extras, 'deprecation_notes')) {
    say('Looking for anything SailPoint is retiring');
    // Never a reason for a plan to fail.
    deprecations = await deprecationNotes(target, bundle, { dataDir: dataDirOfRun(run), source: o.source?.tenantName ?? null })
      .catch((e) => ({ items: [], notChecked: [`Deprecation notes could not be worked out: ${(e as Error).message.slice(0, 200)}`] }));
  }
  // An entitlement that stops the plan, with the source it is missing from, isn't also one that somebody has to look up by its name.
  const stopped = [...routeBlockers, ...pc.blockers].filter((b) => /entitlement/i.test(b));
  analysis.findings = analysis.findings.filter((f) => f.id !== 'f-namesakes-any' || !stopped.some((b) => b.startsWith(`${f.key}: `) && b.includes(`"${/ are named "(.+?)", and this object/.exec(f.message)?.[1]}"`)));
  const keys = [...touched];
  const risk = riskOf(keys, analysis);
  if (!keepsOwn && mineThere.own.length) {
    risk.level = 'high';
    risk.reasons.push(`${mineThere.own.length} address${mineThere.own.length === 1 ? '' : 'es'} or account${mineThere.own.length === 1 ? '' : 's'} of ${target.tenantName} replaced`);
  }
  if (cv?.highRisk.length) {
    risk.level = 'high';
    risk.reasons.push(...cv.highRisk.map((r) => r.replace(/\.$/, '')));
  }
  const stage = o.stage ?? 'target';
  const stageBlockers: string[] = [o.credential?.blocker, o.policy ? needsWindow(o.policy, [...res.onlyLeft, ...Object.keys(modifies)], stage) : null].filter((x): x is string => !!x);
  const sourceBundleHash = canonicalHash(sourceBundle);
  if (o.previous) {
    if (o.previous.problem) stageBlockers.push(`Deployment path: ${o.previous.problem}`);
    else if (o.previous.sourceBundleHash !== sourceBundleHash) stageBlockers.push(`Deployment path: this bundle isn't the one verified in ${o.previous.runId}.`);
  }
  // Fields with an address of their own are spoken of field by field.
  const toldPlaces = new Set(bundle.objects.flatMap((x) => likelyFields(x).map((f) => `${keyOf(x)}|${pathText(f.path)}`)));
  const changedKeys = [...res.onlyLeft, ...Object.keys(modifies)];
  const movesPeople = changedKeys.filter((k) => k.startsWith('IDENTITY_PROFILE::'));
  // SailPoint's import preview knows a few kinds only: what it didn't look at is said, so nobody takes "no problems found" for all of them.
  const previewed = new Set(importCheck && importCheck.status !== 'UNAVAILABLE' ? importable.objects.map(keyOf) : []);
  const notPreviewed = importCheck ? [...new Set(changedKeys.filter((k) => !previewed.has(k) && !PSEUDO_TYPES.has(k.split('::')[0])).map((k) => (TYPE_LABELS[k.split('::')[0]] ?? k.split('::')[0]).toLowerCase()))] : [];
  const p: Plan = {
    runId: run.id, created: now(), ticket: o.ticket, title: o.title || o.ticket, author: o.author, ...(o.writers?.length ? { writers: o.writers } : {}),
    target: target.tenantName, bundleHash: canonicalHash(bundle), objectCount: bundle.objects.length,
    adds: res.onlyLeft, modifies: Object.fromEntries(Object.entries(modifies).map(([k, cs]) => [k, cs.map((c) => ({ ...c, target: shownValue(c.path, c.target), bundle: shownValue(c.path, c.bundle) }))])), notInBundle: res.onlyRight.length,
    warnings: [...bundleWarnings(bundle), ...res.warnings.filter((w) => !w.includes('Non-Employee') && !w.includes('cloud rule'))],
    // How it is written and what stays as the target has it: worth reading, nothing to resolve or acknowledge.
    kept: linesOnce([...(movesPeople.length ? [`${movesPeople.join(', ')}: SailPoint works the change out for everybody in the profile by itself, at the latest with its daily processing. The app can't hold that back, so look at the numbers of people above first.`] : []),
      ...(changedKeys.some((k) => k.startsWith('CONNECTOR_RULE::')) ? [ruleApproval(changedKeys.filter((k) => k.startsWith('CONNECTOR_RULE::')).map((k) => k.split('::').slice(1).join('::')), target.tenantName)] : []),
      ...(notPreviewed.length ? [`SailPoint's import preview doesn't look at these kinds of objects: ${notPreviewed.join(', ')}. The app checked them itself.`] : []),
      ...partsKept.lines, ...(keepsOwn ? ownSaid.map((x) => x.text) : []), ...[...pc.cautions, ...(cv?.cautions ?? [])].filter(isTold).map((c) => c.text), ...(cv?.notes ?? []),
      ...Object.entries(res.fixed).map(([k, f]) => `${k}: ${fieldList(f)} ${f.length === 1 ? 'is' : 'are'} different in ${target.tenantName}. SailPoint sets ${f.length === 1 ? 'it' : 'them'} when a source is made and doesn't let anybody change ${f.length === 1 ? 'it' : 'them'}, so ${target.tenantName} keeps its own.`),
      ...[...withMembers].filter((k) => thereNow.has(k.toLowerCase())).map((k) => `${k}: ${target.tenantName} keeps its own members. People aren't copied between tenants.`),
      ...Object.entries(res.stays).filter(([k]) => touched.has(k)).map(([k, f]) => `${k}: only ${target.tenantName} has ${f.slice(0, 5).join(', ')}${f.length > 5 ? ` and ${f.length - 5} more` : ''}. ${f.length === 1 ? 'It stays' : 'They stay'} as set there.`)], bundle.objects.map(keyOf)),
    blockers: sayOnce([
      ...analysis.findings.filter((f) => f.level === 'blocker').map((f) => `${f.key}: ${f.message}`),
      ...importSaid(importCheck?.errors ?? [], [...analysis.findings.filter((f) => f.level === 'blocker').map((f) => f.message), ...pc.cautions.filter((c) => c.id.startsWith('owner-missing:')).map((c) => c.text)], bundle.objects),
      ...stageBlockers,
      ...(blocksMissing && !exception ? unfilled.map((c) => c.text) : []),
      ...routeBlockers,
      ...visibility.flatMap((v) => v.problems.map((m) => `Visibility: ${m}`)),
      ...pc.blockers,
      ...named.problems,
    ], new Set(res.onlyLeft)),
    visibility,
    ...(called.renamed.length ? { renamed: called.renamed } : {}), ...(o.rename ? { rename: o.rename } : {}), ...(nameSaid.questions.length ? { nameQuestions: nameSaid.questions } : {}), ...(o.fromTarget || o.bringsBack ? { fromTarget: true } : {}),
    cautions: saidOnce([...(o.credential?.caution ? [{ id: 'credential', key: '', text: o.credential.caution }] : []), ...takesBack(run, target.tenantName, modifies), ...oldTechnicalNames(targetExport, res.onlyLeft.filter((k) => k.startsWith('SOURCE::')).map((k) => k.slice(8)), target.tenantName), ...nearlyThere(res.onlyLeft, targetExport), ...looksRenamed(res.onlyLeft, bundle, targetExport), ...oddNames(bundle.objects.filter((x) => res.onlyLeft.includes(keyOf(x)))), ...(o.policy ? practiceCautions(o.policy, bundle, touched) : []),
      ...(keepsOwn ? [] : ownSaid.map((x) => ({ id: `own-values:${x.key}`, key: x.key, text: x.text }))),
      ...leftFromSandbox(bundle.objects.filter((x) => touched.has(keyOf(x))), [o.source?.tenantName ?? '', ...(o.otherTenants ?? [])], target.tenantName),
      ...addressesInside(bundle.objects.filter((x) => touched.has(keyOf(x))), targetExport, target.tenantName, stage, toldPlaces), ...(readOnly ? [{ id: 'read-only', key: '', text: 'Read-only mode: this plan can be read and approved but not deployed. Source connection tests and SailPoint\'s import preview were left out, because they need rights to change the target.' }] : []), ...pc.cautions.filter((c) => !isTold(c)), ...standInCautions(ow.used, target.tenantName), ...(blocksMissing && !exception ? [] : unfilled), ...(exception ? [{ id: 'values-exception', key: '', text: `Exception asked for by ${o.author}: deploy without some values or passwords of ${target.tenantName}. Reason: ${exception}. Such a source can't connect until they are entered.` }] : []), ...(cv?.cautions ?? []).filter((c) => !isTold(c)), ...visibility.flatMap((v) => v.cautions.map((c) => ({ ...c, key: '' })))]),
    importCheck,
    ...(deprecations ? { deprecations } : {}),
    impact, sourcesBefore, sourceCheckScope: scope === 'related' ? related : scope, analysis,
    checks, checksChosen: o.checksChosen, checksChosenBy: o.author, checksRefused: o.checksRefused ?? [],
    stage, previousRun: o.previous?.runId, sourceBundleHash,
    substitutions: sub.applied, ownerChoices: ow.used, requested: sourceBundle.objects.map(keyOf).filter((k) => !/^(DELETE|CONNECTOR_FILE|BRANDING_LOGO|CUSTOM_CONNECTOR)::/.test(k)), autoTestIdentities: autoPicked, requestedTestIdentities: o.canaryIds, risk, includedDependencies: o.includedDependencies ?? [],
    coverage: cv?.coverage ? { ...cv.coverage, neverDeployed: nd.left } : undefined, neverDeployed: nd.left, ...(origin ? { git: origin } : {}), ...(replaceSecrets ? { replaceSecrets } : {}), ...(workflowState ? { workflowState } : {}), ...(blocksMissing ? { valuesNeeded: true } : {}), ...(keepsOwn && mineThere.own.length ? { keptOwn: mineThere.own.length } : {}), ...(o.replaceOwn ? { replaceOwn: true } : {}), ...(exception ? { valuesException: { reason: exception, by: o.author } } : {}),
    tookSeconds: Math.max(1, Math.round((Date.now() - began) / 1000)),
    ...(o.plannedFor ? { plannedFor: o.plannedFor } : {}), ...(o.rulesChanged?.length ? { rulesChanged: o.rulesChanged } : {}),
    ...(origin ? { from: `${origin.repository.replace(/^https?:\/\//, '')} (Git)` } : o.source && !o.rename && !o.fromTarget && !o.bringsBack ? { from: o.source.tenantName } : {}),
  };
  const ctx: ProofContext = { target, source: o.source?.tenantName ?? (origin ? 'Git' : target.tenantName), there: targetExport, bundle, at: p.created };
  p.cautions = p.cautions?.map((c) => ({ ...c, ...(c.proof ? {} : { proof: proofOf(c, ctx) }) }));
  for (const f of analysis.findings) { const proof = f.id ? proofOf({ id: f.id, key: f.key }, ctx) : undefined; if (proof) f.proof = proof; }
  p.counted = counted(ctx, analysis.access.filter((a) => a.gained || a.lost).map((a) => `${a.key}: ${a.gained ?? 0} gain it, ${a.lost ?? 0} lose it`).join('\n') || 'No access changes.');
  p.readAt = { object: proofOf({ id: 'retire:', key: '' }, ctx)! };
  if (o.notes !== undefined) {
    p.notes = notesIn(o.notes);
    // Nobody is asked to approve something its developer hasn't said a word about.
    const wrote = notesOf(p), without = points(p).filter((x) => x.weight === 'break' && !wrote.has(x.ref!));
    if (o.needNotes && without.length) p.notesMissing = without.map((x) => ({ ref: x.ref!, text: said(x) }));
  }
  const raised = riskNow(p);
  if (raised && raised !== p.risk) {
    p.risk = raised;
  }
  if (o.policy) p.approvalRequirements = requirementsNow(o.policy, p);
  run.save('plan.json', p);
  run.save('plan.md', planMarkdown(p));
  run.audit('planned', o.author, {
    ticket: o.ticket, bundleHash: p.bundleHash, adds: p.adds.length, modifies: Object.keys(modifies).length,
    stage, risk: p.risk?.level ?? risk.level, checks, checksChosen: o.checksChosen ?? null, substitutions: sub.applied.length, ...(origin ? { git: origin } : {}),
  });
  return p;
}

const quoted = (l: string[]): string => `${l.slice(0, 5).map((y) => `"${y}"`).join(', ')}${l.length > 5 ? ` and ${l.length - 5} more` : ''}`;
/** Entitlements that come with the first aggregation of a source: one line for each object, with all it needs from that source. */
function entitlementsTogether(list: string[], creates: Set<string>): string[] {
  const of = (b: string): { key: string; name: string; source: string; where: string } | null => {
    const a = /^(.+?): Needs entitlement "(.+?)" from source "(.+?)", which this deployment creates\./.exec(b), m = a ? null : /^(.+?): the entitlement "(.+?)" \([^()]+?\) wasn't matched: source "(.+?)" isn't in (\S+) yet\./.exec(b);
    return a ? { key: a[1], name: a[2], source: a[3], where: '' } : m ? { key: m[1], name: m[2], source: m[3], where: m[4] } : null;
  };
  const all = new Map<string, { names: Set<string>; where: string }>(), id = (x: { key: string; source: string }) => `${x.key}|${x.source}`;
  for (const b of list) { const x = of(b); if (!x) continue; const g = all.get(id(x)) ?? { names: new Set<string>(), where: '' }; g.names.add(x.name); g.where ||= x.where; all.set(id(x), g); }
  // And those that a source which is there doesn't have: several of one object in one line.
  const lacks = new Map<string, string[]>(), lack = (b: string) => /^(.+?): the entitlement "(.+?)" \([^()]+?\) wasn't matched: no entitlement on "(.+?)" in (\S+) with /.exec(b);
  for (const b of list) { const m = lack(b); if (m) lacks.set(`${m[1]}|${m[3]}`, [...new Set([...(lacks.get(`${m[1]}|${m[3]}`) ?? []), m[2]])]); }
  // Something missing that several objects use: said once, with the objects.
  const uses = new Map<string, string[]>(), use = (b: string) => /^Deploy check: (.+?): uses ([a-z ]+ ".+?"), which wasn't found in the target\.$/.exec(b);
  for (const b of list) { const m = use(b); if (m && !(m[2].startsWith('source ') && all.has(`${m[1]}|${m[2].slice(8, -1)}`))) uses.set(m[2], [...new Set([...(uses.get(m[2]) ?? []), m[1]])]); }
  // The same again in the words of another check: that the source is missing, and each of these entitlements by its name.
  const groups = [...[...all].map(([k, g]): [string, Set<string>] => [k, g.names]), ...[...lacks].map(([k, v]): [string, Set<string>] => [k, new Set(v)])].map(([k, names]) => ({ key: k.slice(0, k.lastIndexOf('|')), source: k.slice(k.lastIndexOf('|') + 1), names }));
  const saidAbove = (b: string): boolean => groups.some((g) => {
    const t = b.replace(/^Deploy check: /, '');
    if (!t.startsWith(`${g.key}: `)) return false;
    const rest = t.slice(g.key.length + 2), e = /^(?:Needs|\S+ needs) entitlement "(.+?)"/.exec(rest), s2 = /^(?:Needs the|\S+ needs|uses) source "(.+?)"/.exec(rest);
    return e ? g.names.has(e[1]) : s2 ? s2[1] === g.source : false;
  });
  const said = new Set<string>();
  return list.flatMap((b) => {
    const x = of(b);
    const l = lack(b), mine = l ? lacks.get(`${l[1]}|${l[3]}`)! : [];
    if (l && mine.length > 1) { if (mine[0] !== l[2] || said.has(`${l[1]}|${l[3]}`)) return []; said.add(`${l[1]}|${l[3]}`); return [`${l[1]}: Needs the entitlements ${quoted(mine)} from source "${l[3]}", which doesn't have them in ${l[4]}. Aggregate this source there, or take the entitlements off.`]; }
    if (l) return [b];
    const u = use(b), by = u ? uses.get(u[2]) ?? [] : [];
    if (by.length > 1) { if (said.has(u![2])) return []; said.add(u![2]); return [`The ${u![2]} isn't in the target. ${by.slice(0, 5).join(', ')}${by.length > 5 ? ` and ${by.length - 5} more` : ''} use it. Add it to this deployment, or create it there first.`]; }
    if (!x) return saidAbove(b) ? [] : [b];
    if (said.has(id(x))) return [];
    said.add(id(x));
    const { names, where } = all.get(id(x))!, n = [...names], what = `${n.length === 1 ? 'the entitlement' : 'the entitlements'} ${quoted(n)}`;
    return [`${x.key}: Needs ${what} from source "${x.source}", which ${creates.has(`SOURCE::${x.source}`) || !where ? 'this deployment creates' : `isn't in ${where} yet`}. Entitlements exist only after the first aggregation of their source: deploy the source first, aggregate it, then deploy this.`];
  });
}
/**
 * The checks overlap: something missing at one place of an object is said once. The search by alias or value knows
 * why nothing was found, so its answer goes before "it doesn't exist".
 */
export function sayOnce(given: string[], creates: Set<string> = new Set()): string[] {
  const blockers = entitlementsTogether(given, creates);
  const about = (b: string): { sig: string; why: boolean } | null => {
    const m = /^(.+?): the (?:person|entitlement) "(.+?)" \(([^()]+?)\) wasn't matched/.exec(b);
    if (m) return { sig: JSON.stringify(m.slice(1, 4)), why: true };
    const n = /^(.+?): Needs [\w ]+ "(.+?)" \(([^()]+?)\)/.exec(b);
    if (n) return { sig: JSON.stringify(n.slice(1, 4)), why: false };
    const d = /^Deploy check: (.+?): (\S+) needs [\w ]+ "(.+?)", which wasn't found/.exec(b);
    return d ? { sig: JSON.stringify([d[1], d[3], d[2]]), why: false } : null;
  };
  const cluster = (b: string, how: 'Needs' | 'needs') => new RegExp(`^(.+?): ${how} virtual appliance cluster "(.+?)"`).exec(b)?.slice(1, 3).join('|');
  const clusters = new Set(blockers.map((b) => cluster(b, 'needs')).filter(Boolean));
  const unfilled = blockers.some((b) => b.includes(' holds the placeholder '));
  // A placeholder without a value is the one thing to put right; what can't be found under its name is no second one.
  // Of two lines about a cluster, the one that lists the clusters there stays.
  const list = blockers.filter((b) => !(unfilled && /"%%[^"%]+%%"/.test(b)) && !clusters.has(cluster(b, 'Needs')));
  const known = list.map(about);
  const explained = new Set(known.filter((k) => k?.why).map((k) => k!.sig));
  const said = new Set<string>();
  return list.filter((_, i) => {
    const k = known[i];
    if (!k) return true;
    if (said.has(k.sig) || (!k.why && explained.has(k.sig))) return false;
    said.add(k.sig);
    return true;
  });
}

/** Key under impact.expected[id] holding predicted access changes ("gained:ROLE:Sales"). */
export const ACCESS_KEY = '__access';

const show = (v: unknown): string => (typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v ?? null));

export function planMarkdown(p: Plan): string {
  const L = [`# Deployment plan ${p.runId} → ${p.target}`, '',
    `Ticket **${p.ticket || '-'}** · author **${p.author}** · bundle \`${p.bundleHash.slice(0, 12)}\``, '',
    `**Adds:** ${addedKeys(p).length}${deletedKeys(p).length ? ` · **Deletes:** ${deletedKeys(p).length}` : ''} · **Modifies:** ${Object.keys(p.modifies).length} · **Left untouched in target:** ${p.notInBundle}`, ''];
  if (p.stage && p.stage !== 'target') L.push(`Stage **${p.stage}**${p.previousRun ? ` · continues ${p.previousRun}` : ''}`, '');
  if (p.git) L.push(`From Git: \`${p.git.repository}\`, ${p.git.ref}, commit \`${p.git.commit}\`${p.git.folder ? `, folder ${p.git.folder}` : ''}`, '');
  if (p.risk) L.push(`Risk **${p.risk.level}** (score ${p.risk.score})${p.risk.reasons.length ? `: ${p.risk.reasons.join('; ')}` : ''}`, '');
  const wrote = notesOf(p), note = (x: Point): string => {
    const n = x.ref ? wrote.get(x.ref) : undefined;
    return x.weight !== 'break' ? '' : (x.fact ? `\n  - When this deploys: ${x.fact}` : '') + (n ? `\n  - Note from ${n.by}: ${n.text.replace(/[<>`|\[\]*_\\]/g, (c) => `\\${c}`)}` : p.notes ? `\n  - No note yet. Say what you do about it on a line of its own in a commit message, on GitHub also in the description: \`Note ${x.ref}: your note\`` : '');
  };
  const told = points(p), of = (w: Weight) => told.filter((x) => x.weight === w).map((x) => `- ${w === 'break' ? `**${kindOf(x.proof)}:** ` : ''}${said(x)}${w === 'break' && x.proof?.checked ? `\n  - ${x.proof.checked}` : ''}${note(x)}`), smaller = of('look');
  if (of('fix').length) L.push('## Has to be fixed first', '', ...of('fix'), '');
  L.push(`## Needs attention in ${p.target}`, '', ...(of('break').length ? of('break') : ['- Nothing needs attention.']), '');
  if (p.approvalRequirements?.length) {
    L.push('## Approvals needed', '', ...p.approvalRequirements.map((r, i) => `${i + 1}. ${r.name}: ${r.count} from ${[...r.groups.map((g) => `group "${g}"`), ...r.users].join(', ') || 'anyone but the author'}.${r.why ? ` ${r.why}` : ''}`), '');
  }
  if (p.checks) {
    L.push('## Checks chosen', '', '| Check | Setting | Chosen by |', '|---|---|---|');
    for (const [k, v] of Object.entries(p.checks)) {
      const by = p.checksChosen?.[k as keyof Checks] ?? 'default';
      L.push(`| ${k} | ${v} | ${by === 'author' ? `author (${p.checksChosenBy})` : by === 'locked' ? 'admin (locked)' : 'admin default'} |`);
    }
    if (p.checksRefused?.length) L.push('', `Locked by the admin, so the author's change was ignored: ${p.checksRefused.join(', ')}.`);
    L.push('');
  }
  if (p.substitutions?.length) {
    L.push('## Environment-specific values replaced', '', ...p.substitutions.map((x) => `- \`${x.key}\` ${x.path}: ${show(x.from)} → ${show(x.to)}`), '');
  }
  if (p.includedDependencies?.length) {
    L.push('## Added because the chosen objects need them', '', ...p.includedDependencies.map((d) => `- \`${d.key}\` (${d.reason === 'missing' ? 'not in the target' : 'differs in the target'}), needed by ${d.neededBy.map((n) => `\`${n.key}\``).join(', ')}`), '');
  }
  if (p.autoTestIdentities?.length) L.push('## Test identities picked automatically', '', ...p.autoTestIdentities.map((x) => `- ${x.name}: ${x.reason}`), '');
  if (p.importCheck) L.push(`SailPoint import check (preview, nothing changed): **${p.importCheck.status}**, ${p.importCheck.errors.length} errors, ${p.importCheck.warnings.length} warnings.`, '');
  if (p.deprecations && (p.deprecations.items.length || p.deprecations.notChecked.length)) {
    L.push('## Deprecation notes (information only)', '', ...deprecationLines(p.deprecations), '');
  }
  if (p.visibility?.length) {
    L.push('## What the sign-ins can see', '');
    for (const v of p.visibility) {
      L.push(`- ${v.tenant} (${v.side}): user level ${v.level?.join(', ') ?? 'not given'}${v.counts.length ? `; counts ${v.counts.map((c) => `${c.type.toLowerCase()} ${c.exported}${c.second === null ? '' : c.agrees ? ' (agrees)' : ` vs ${c.second}`}`).join(', ')}` : ''}`);
      for (const w of v.warnings) L.push(`  - Warning: ${w}`);
      for (const n of v.notes) L.push(`  - Not checked: ${n}`);
    }
    L.push('');
  }
  for (const sec of coverageSections(p.coverage)) L.push(`## ${sec.title}`, '', ...sec.lines.map((l) => (/^\d+\. /.test(l) ? l : `- ${l}`)), '');
  if (smaller.length) L.push('## Good to know, point by point', '', ...smaller, '');
  if (p.kept?.length) L.push('## Good to know', '', ...p.kept.map((w) => `- ${w}`), '');
  const realAdds = p.adds.filter((k) => !PSEUDO_TYPES.has(k.split('::')[0]));
  if (realAdds.length) L.push('## Adds', '', ...realAdds.map((k) => `- \`${k}\``), '');
  const mods = Object.entries(p.modifies);
  if (mods.length) {
    L.push('## Modifies', '');
    for (const [k, ch] of mods) {
      L.push(`- \`${k}\`: ${ch.slice(0, 8).map((c) => `\`${c.path}\``).join(', ')}${ch.length > 8 ? ` +${ch.length - 8} more` : ''}`);
    }
    L.push('');
  }
  const profiles = Object.entries(p.impact.profiles);
  if (profiles.length) {
    L.push('## Identity impact', '');
    for (const [name, e] of profiles) {
      if (e.sample?.looked) L.push(`**${name}** - ${e.sample.people} people, ${e.sample.looked} looked at: ${movedPeople(e.sample) ? `about ${movedPeople(e.sample)} get` : 'nobody gets'} another lifecycle state`);
      L.push(`**${name}** - ${Object.keys(e.identities).length} of ${e.canariesInProfile} test identities change`);
      for (const [id, info] of Object.entries(e.identities)) {
        L.push(`- ${info.name ?? id}: ${Object.entries(info.changes).map(([a, v]) => `${a}: ${show(v.from)} → ${show(v.to)}`).join('; ')}`);
      }
      L.push(...e.notPreviewable.map((x) => `- not previewable: ${x}`), '');
    }
  }
  const a = p.analysis;
  if (a?.access.length) {
    L.push('## Who gains or loses access', '');
    for (const r of a.access) {
      const parts: string[] = [];
      if (r.gained !== undefined) parts.push(`${r.gained} gain`);
      if (r.lost !== undefined) parts.push(`${r.lost} lose`);
      if (r.holders !== undefined) parts.push(`${r.holders} have it now`);
      L.push(`- \`${r.key}\` (${r.change}): ${parts.join(', ') || (r.note ?? 'no change in who has it')}`);
      if (r.accessAdded.length) L.push(`  - adds: ${r.accessAdded.map((x) => accessLabel(x, r.sources)).join(', ')}`);
      if (r.accessRemoved.length) L.push(`  - removes: ${r.accessRemoved.map((x) => accessLabel(x, r.sources)).join(', ')}`);
      if (r.sample.gained.length) L.push(`  - e.g. ${r.sample.gained.join(', ')}`);
      if (r.canaries.gained.length || r.canaries.lost.length) L.push(`  - test identities: gain ${r.canaries.gained.join(', ') || 'none'}; lose ${r.canaries.lost.join(', ') || 'none'}`);
      if (r.note && parts.length) L.push(`  - ${r.note}`);
    }
    L.push('');
  }
  if (a?.sod.length) {
    L.push('## Separation of duties', '');
    for (const r of a.sod) L.push(`- ${r.policy} (${r.change}): ${r.newlyViolating !== undefined ? `${r.estimated ? 'about ' : ''}${r.newlyViolating} newly violating in ${p.target}; ` : ''}test identities: ${r.canaries.join(', ') || 'none'}`);
    L.push('');
  }
  if (a?.sodPredictions?.length) {
    L.push("## SailPoint's SoD prediction for test identities", '');
    for (const r of a.sodPredictions) L.push(`- ${r.identity}: ${r.policies.length ? `would violate ${r.policies.join(', ')}` : 'no violations predicted'}${r.skipped.length ? ` (not predicted: ${r.skipped.join(', ')})` : ''}`);
    L.push('');
  }
  if (a?.workflows.length) {
    L.push('## Workflows', '');
    for (const w of a.workflows) {
      L.push(`- \`${w.key}\` (${w.change}, ${w.enabledAfter ? 'on' : 'off'}): ${w.trigger}`);
      for (const st of w.steps) L.push(`  - ${st.risky ? '⚠️ ' : ''}${st.name}: ${st.action}`);
    }
    L.push('');
  }
  if (p.renamed?.length) {
    L.push(`## Objects with another name in ${p.target}`, '');
    for (const x of p.renamed) L.push(`- \`${x.key}\` is deployed as \`${x.to}\` (${x.why === 'pair' ? 'known by its id' : 'by a name in Settings'})`);
    L.push('');
  }
  if (p.nameQuestions?.length) {
    L.push('## Questions about names', '', 'Answered on the page of the plan in the app. A pipeline finds the answers under `extras.name_answers` in policy.json: the text in front, with "yes" or "no".', '');
    for (const q of p.nameQuestions) L.push(`- \`${q.id}\`: ${q.answer ? `${q.answer}${q.by ? `, by ${q.by === 'target' ? `${p.target}, which has it that way already` : q.by}` : ''}` : 'not answered'}`);
    L.push('');
  }
  if (a?.reach?.length) {
    L.push('## People affected by each object', '');
    for (const r of a.reach) L.push(`- \`${r.key}\` (${r.change}): ${[r.what, ...(r.who ?? []).map((w) => fewInWords(w))].join(' ')}`);
    L.push('');
  }
  if (a?.lifecycle.length) {
    L.push('## Lifecycle states', '');
    for (const r of a.lifecycle) L.push(`- ${r.state} (${r.change}, ${r.peopleInState ?? '?'} people in it): ${r.changes.join('; ') || 'no change in what it does'}`);
    L.push('');
  }
  if (a?.sources.length) {
    L.push('## Sources', '');
    for (const r of a.sources) {
      L.push(`- \`${r.key}\` (${r.change}, connection before: ${r.connectionBefore}): ${r.areas.join(', ') || 'new source'}`);
      for (const n of r.notes) L.push(`  - ${n}`);
    }
    L.push('');
  }
  if (a?.coverage.length) {
    L.push('## What was checked', '', '| Object | Checked | Not checked |', '|---|---|---|');
    for (const c of a.coverage) L.push(`| \`${c.key}\` | ${c.checks.join('; ')} | ${c.gaps.join('; ') || '-'} |`);
    L.push('');
  }
  const bad = p.sourcesBefore.filter((s) => !s.ok);
  if (bad.length) L.push('## Sources already failing before deploy', '', ...bad.map((s) => `- ${s.name}: ${s.detail}`), '');
  return `${L.join('\n')}\n`;
}

export function approve(run: Run, approver: string, decision: 'approve' | 'reject' = 'approve', comment = '', inGroups: string[] = [], sendBack = false, approverId = '', level: { level?: number; name: string } | null = null): Approval {
  const p = run.load<Plan>('plan.json');
  if (decision === 'approve' && p.blockers?.length) {
    throw new IscError(`This plan needs fixing before anyone can approve it:\n  - ${p.blockers.join('\n  - ')}`);
  }
  if (decision === 'approve' && run.has('withdrawn.json')) throw new IscError('This deployment was withdrawn.');
  const approvals = run.load<Approval[]>('approvals.json', []);
  const acknowledged = decision === 'approve' ? (p.cautions ?? []).map((c) => c.id) : [];
  const rec: Approval = { approver, decision, ...(sendBack && decision === 'reject' ? { sendBack: true } : {}), comment, at: now(), bundleHash: p.bundleHash, ...(level ? { level: level.level, levelName: level.name } : {}), ...(inGroups.length ? { inGroups } : {}), ...(approverId ? { approverId } : {}), ...(acknowledged.length ? { acknowledged } : {}) };
  approvals.push(rec);
  run.save('approvals.json', approvals);
  run.audit(rec.sendBack ? 'sent-back' : decision, approver, { comment });
  return rec;
}

export interface DeployRecord {
  at: string;
  actor: string;
  /** auto: SP-Config import + per-object APIs. spconfig: SP-Config import. confighub: Configuration Hub draft and deploy. */
  method?: 'auto' | 'spconfig' | 'confighub';
  /** Objects written through their own APIs (auto route). */
  objects?: ObjectChange[];
  /** Held-back objects deployed later: what the target holds of them now is remembered at the next check, so a rollback doesn't take them for someone else's work. */
  lookAgain?: string[];
  /** Objects the target refused for a reason outside them (a switched-off feature), and what needed them. */
  heldBack?: HeldBack[];
  draftId?: string;
  /** The job that applied the change: the Configuration Hub deploy, or the SP-Config import. */
  deploy: hub.Job;
  /** SP-Config only: SailPoint's own backup of the target, made just before the import. */
  backupJobId?: string;
  imported?: string[];
  warnings?: string[];
  /** The Configuration Hub backup asked for after the deploy (backup_after_deploy). */
  confighubBackup?: { name: string; status: 'COMPLETE' | 'REQUESTED' | 'FAILED'; id?: string; message?: string };
  /** The record of this deploy in Configuration Hub's Uploads (record_in_confighub). */
  confighubRecord?: { name: string; status: 'COMPLETE' | 'FAILED' | 'SKIPPED'; id?: string; message?: string; until?: string; removedOlder?: string[] };
}

/**
 * The SailPoint job a step started, saved as soon as it starts. If the app stops following it (slower than the hard
 * limit, or the app was closed), the next attempt of the same step follows that job instead of starting another.
 */
interface SailPointJob { step: string; jobId: string; startedAt: string }
function sailpointJob(run: Run, step: string, say?: (s: string) => void) {
  const saved = run.load<SailPointJob | null>('sailpoint-job.json', null);
  const followJobId = saved?.step === step ? saved.jobId : undefined;
  if (followJobId) say?.(`Following SailPoint job ${followJobId}, started by an earlier attempt`);
  return {
    followJobId,
    say,
    onStarted: (jobId: string) => run.save('sailpoint-job.json', { step, jobId, startedAt: now() } satisfies SailPointJob),
    /** The job finished (well or not), or following it failed for another reason: the next attempt starts afresh. */
    done: () => { if (run.has('sailpoint-job.json')) run.save('sailpoint-job.json', null); },
  };
}
async function following<T>(job: ReturnType<typeof sailpointJob>, run: Run, actor: string, fn: () => Promise<T>): Promise<T> {
  try {
    const out = await fn();
    job.done();
    return out;
  } catch (e) {
    if (isStillRunning(e)) {
      run.audit('still-running', actor, { step: run.load<SailPointJob | null>('sailpoint-job.json', null)?.step ?? null, jobId: e.jobId, startedAt: e.startedAt.toISOString() });
    } else {
      job.done();
    }
    throw e;
  }
}

/**
 * An SP-Config import that ended FAILED, or COMPLETE with errors, may have imported part of the bundle. Anything
 * it may have changed is recorded as a part-way deploy, so the page offers rollback instead of another deploy.
 */
/** Most extra import jobs one failed import may start to find the objects SailPoint refuses. */
const MAX_PART_IMPORTS = 16;

/**
 * SailPoint fails a whole import job (or a whole type in it) when it refuses one object, without saying which.
 * This finds out what did land, imports the rest again in halves until the refused objects stand alone, and
 * returns them to be held back with SailPoint's reason. Everything else is imported.
 */
async function importInParts(target: IscClient, bundle: ExportDoc, file: SpItem[], first: ImportOutcome, name: string,
  say: (s: string) => void): Promise<{ imported: string[]; held: HeldBack[]; jobs: number; backupJobIds: string[] }> {
  const types = [...new Set(file.map((it) => keyOf(it).split('::')[0]))];
  const before = new Set(first.imported.map((k) => k.toLowerCase()));
  // What the failed job did write: read the target instead of trusting a failed job's report.
  const after = await exportConfig(target, types, `${name} check`, undefined, undefined, file.map(keyOf));
  const there = new Map(after.objects.map((it) => [keyOf(it).toLowerCase(), it]));
  const same = (it: SpItem): boolean => {
    const t = there.get(keyOf(it).toLowerCase());
    if (!t) return false;
    const a = normalize({ ...bundle, objects: [it] }, bundle.objects, after.objects);
    const b = normalize({ ...after, objects: [t] }, after.objects);
    return canonicalHash(Object.values(a)[0]) === canonicalHash(Object.values(b)[0]);
  };
  const failedTypes = new Set(first.errors.map((e) => e.type));
  const landed: string[] = [];
  const left: SpItem[] = [];
  for (const it of file) {
    const key = keyOf(it);
    const type = key.split('::')[0];
    // A type the job reported no error for, and whose object is in the target, went in. A failed type is checked object by object.
    if (before.has(key.toLowerCase()) || (!failedTypes.has(type) && there.has(key.toLowerCase())) || same(it)) landed.push(key);
    else left.push(it);
  }
  const imported = [...landed];
  const held: HeldBack[] = [];
  const backupJobIds: string[] = [];
  let jobs = 0;
  const reasonOf = (res: ImportOutcome, it: SpItem): string => {
    const text = res.errors.map((m) => m.text).join(' ').replace(/ ?\(\{"exceptionMessage":null\}\)/g, '').slice(0, 400);
    const name = nameProblem(it);
    return `SailPoint's import refused it${text ? `: ${text}` : ` (the import ended with ${res.status}).`}${name ? ` ${name}` : ''}`;
  };
  const tryPart = async (part: SpItem[], why: ImportOutcome): Promise<void> => {
    if (!part.length) return;
    if (part.length === 1 && why !== first) {
      held.push({ key: keyOf(part[0]), reason: reasonOf(why, part[0]), via: 'import' });
      return;
    }
    const halves = part.length === 1 ? [part] : [part.slice(0, Math.ceil(part.length / 2)), part.slice(Math.ceil(part.length / 2))];
    for (const half of halves) {
      if (jobs >= MAX_PART_IMPORTS) {
        for (const it of half) held.push({ key: keyOf(it), reason: `Not imported: SailPoint's import failed for a group that holds this object, and the app stopped after ${MAX_PART_IMPORTS} more tries to find which one it refuses. Deploy it again with "Deploy held-back objects", or alone.`, via: 'import' });
        continue;
      }
      jobs += 1;
      say(`Importing ${half.length === 1 ? keyOf(half[0]) : `${half.length} objects`} again to find what SailPoint refuses (try ${jobs})`);
      let res: ImportOutcome;
      try { res = await importConfig(target, { ...bundle, objects: half }, { name: `${name}-part-${jobs}` }); } catch (e) {
        if (!rl.isRateLimitWait(e)) throw e;
        // SailPoint's allowance is used up while looking for the refused object: the rest waits instead of stopping the deploy.
        for (const it of half) held.push({ key: keyOf(it), reason: `Not imported yet: ${e.message} Deploy the held-back objects after that.`, via: 'import' });
        continue;
      }
      if (res.backupJobId) backupJobIds.push(res.backupJobId);
      if (res.status === 'COMPLETE' && !res.errors.length) imported.push(...half.map(keyOf));
      else if (half.length === 1) held.push({ key: keyOf(half[0]), reason: reasonOf(res, half[0]), via: 'import' });
      else await tryPart(half, res);
    }
  };
  // Names that SailPoint is known to refuse are tried last and one by one, so the others are in with one import.
  const odd = left.filter((it) => nameProblem(it));
  // What needs one of those waits until it is known whether that went in.
  const waits = needing(left, odd.map(keyOf)), fine = left.filter((it) => !nameProblem(it) && !waits.has(keyOf(it)));
  if (odd.length && fine.length) {
    jobs += 1;
    say(`Importing ${fine.length} object${fine.length === 1 ? '' : 's'} again, without the ${odd.length} whose name SailPoint may refuse`);
    const res = await importConfig(target, { ...bundle, objects: fine }, { name: `${name}-part-${jobs}` });
    if (res.backupJobId) backupJobIds.push(res.backupJobId);
    if (res.status === 'COMPLETE' && !res.errors.length) imported.push(...fine.map(keyOf)); else await tryPart(fine, res);
  } else await tryPart(fine, first);
  // Then those names and what waited for them, a round at a time: what needs one that was refused stays out.
  let open = left.filter((it) => nameProblem(it) || waits.has(keyOf(it)));
  while (open.length) {
    const out = needing(open, held.map((h) => h.key));
    for (const [key, because] of out) held.push({ key, reason: `It needs ${because}, which was held back.`, because, via: 'import' });
    open = open.filter((it) => !out.has(keyOf(it)));
    const names = new Set(open.map((it) => keyOf(it).toLowerCase()));
    const ready = open.filter((it) => !refsTo(it).some((k) => names.has(k.toLowerCase())));
    // Some that need each other go together.
    const round = ready.length ? ready : open, plain = round.filter((it) => !nameProblem(it));
    if (plain.length) {
      jobs += 1;
      say(`Importing ${plain.length} object${plain.length === 1 ? '' : 's'} that waited for the others`);
      const res = await importConfig(target, { ...bundle, objects: plain }, { name: `${name}-part-${jobs}` });
      if (res.backupJobId) backupJobIds.push(res.backupJobId);
      if (res.status === 'COMPLETE' && !res.errors.length) imported.push(...plain.map(keyOf)); else await tryPart(plain, res);
    }
    for (const it of round.filter((x) => nameProblem(x))) {
      // Longer than SailPoint documents: there is nothing to try.
      if (jobs >= MAX_PART_IMPORTS || (keyOf(it).startsWith('TRANSFORM::') && String(it.self?.name).length > TRANSFORM_NAME)) { held.push({ key: keyOf(it), reason: `Not imported. ${nameProblem(it)}`, via: 'import' }); continue; }
      jobs += 1;
      say(`Importing ${keyOf(it)} again to find what SailPoint refuses (try ${jobs})`);
      const res = await importConfig(target, { ...bundle, objects: [it] }, { name: `${name}-part-${jobs}` });
      if (res.backupJobId) backupJobIds.push(res.backupJobId);
      if (res.status === 'COMPLETE' && !res.errors.length) imported.push(keyOf(it)); else held.push({ key: keyOf(it), reason: reasonOf(res, it), via: 'import' });
    }
    open = open.filter((it) => !round.includes(it));
  }
  return { imported, held, jobs, backupJobIds };
}

function importStoppedPartWay(run: Run, actor: string, res: ImportOutcome, record: DeployRecord): never {
  const changedSome = res.imported.length > 0 || res.status !== 'COMPLETE';
  const errors = res.errors.map((m) => `${m.type}: ${m.text}`);
  if (changedSome) {
    record.deploy = { jobId: res.jobId, status: 'PARTIAL' };
    record.imported = res.imported;
    record.backupJobId = res.backupJobId;
    record.warnings = [...(record.warnings ?? []), ...res.warnings.map((m) => `${m.type}: ${m.text}`)];
    run.save('deploy.json', record);
  }
  run.audit('deploy-failed', actor, { method: record.method, importJob: res.jobId, status: res.status, imported: res.imported, errors: errors.slice(0, 50) });
  throw new IscError(`SP-Config import ${res.jobId} ended with ${res.status}${errors.length ? `:\n  - ${errors.join('\n  - ')}` : ''}`
    + (changedSome
      ? `\n${res.imported.length ? `Imported before it stopped: ${res.imported.join(', ')}. ` : 'SailPoint may have imported part of it. '}Roll back to undo it, then plan again.`
      : '\nNothing was imported.'));
}

/** Events that say how an attempt to deploy ended. */
const ENDED = new Set(['deployed', 'deploy-failed', 'deploy-paused', 'apply-blocked', 'resume-refused']);

export async function apply(run: Run, target: IscClient, policy: Policy, actor: string, draftId?: string,
  progress?: (step: string) => void, source: IscClient | null = null, first?: () => Promise<void>): Promise<DeployRecord> {
  const ends = () => run.events().filter((x) => ENDED.has(x.event)).length;
  const before = ends();
  try { return await applyNow(run, target, policy, actor, draftId, progress, source, first); } catch (e) {
    // The record says why, also when SailPoint refused the first call and nothing was written: the app shows it for a pipeline's deployment.
    if (ends() === before && !rl.isRateLimitWait(e) && !isStillRunning(e)) run.audit('deploy-failed', actor, { written: [], error: (e as Error).message.slice(0, 1000) });
    throw e;
  }
}

/** Groups for roles live in the tenant people sign in with, which is the target connection of the app, not always the stage's. */
const groupsClient = (target: IscClient): IscClient => { try { return IscClient.fromEnv('ISC_DST'); } catch { return target; } };

async function applyNow(run: Run, target: IscClient, policy: Policy, actor: string, draftId?: string,
  progress?: (step: string) => void, source: IscClient | null = null, first?: () => Promise<void>): Promise<DeployRecord> {
  const say = progress ?? (() => undefined);
  const p = run.load<Plan>('plan.json');
  const bundle = run.load<ExportDoc>('bundle.json');
  const given = run.load<Approval[]>('approvals.json', []);
  const problems = checkApply(policy, p, given, actor, canonicalHash(bundle));
  if (!problems.length && given.length) {
    // An approval counts as long as the person does: whoever has left meanwhile is taken out, and what is left has to be enough.
    // So does the right to approve: somebody taken off the list or out of the group since is no approver any more.
    const gone = await peopleWhoLeft(target, given.filter((x) => x.decision === 'approve' && !x.pullRequest).map((x) => x.approver));
    const noRight = (await noLongerApprovers(policy, groupsClient(target), given.filter((x) => x.decision === 'approve' && x.approverId && !gone.includes(x.approver)))), left = [...gone, ...noRight];
    const without = left.length ? checkApply(policy, p, given.filter((x) => !left.includes(x.approver)), actor, canonicalHash(bundle)) : [];
    if (without.length) {
      // Kept in the record, and no longer counted, so that somebody else can approve.
      run.save('approvals.json', given.map((x) => (left.includes(x.approver) && x.decision === 'approve' ? { ...x, lapsed: gone.includes(x.approver) ? `The account of ${x.approver} is disabled in ${target.tenantName}.` : `${x.approver} may no longer approve deployments.` } : x)));
      for (const name of left) run.audit('approval-lapsed', actor, { approver: name });
    }
    if (without.length) problems.push([gone.length ? `The approval of ${gone.join(', ')} no longer counts: ${gone.length === 1 ? 'the account is' : 'their accounts are'} disabled in ${target.tenantName}.` : '',
      noRight.length ? `The approval of ${noRight.join(', ')} no longer counts: ${noRight.length === 1 ? 'this person is' : 'these people are'} no longer among the approvers in Settings.` : '', 'Somebody else has to approve.'].filter(Boolean).join(' '), ...without);
    // A rule can ask for a group of its own: its approval counts while that person is in it.
    if (!problems.length) {
      const wanted = requirementGroups(policy);
      const today = await groupsAtDeploy(groupsClient(target), given, wanted);
      const short = today.left.length ? checkApply(policy, p, today.approvals, actor, canonicalHash(bundle)) : [];
      if (short.length) {
        run.save('approvals.json', today.approvals);
        run.audit('approval-lapsed', actor, { reason: today.left });
        problems.push(`${today.left.join(', and ')}. Somebody who is in it has to approve.`, ...short);
      }
    }
  }
  if (problems.length) {
    run.audit('apply-blocked', actor, { problems });
    throw new IscError(`Apply blocked by policy:\n  - ${problems.join('\n  - ')}`);
  }
  if (run.has('withdrawn.json')) throw new IscError('This deployment was withdrawn.');
  if (run.load<DeployRecord | null>('deploy.json', null)?.deploy.status === 'PARTIAL') {
    throw new IscError('This deploy stopped part-way. Roll back what it changed, then plan again.');
  }
  const done = run.load<DeployRecord | null>('deploy.json', null);
  if (done?.deploy.status === 'COMPLETE' && !run.has('rollback.json')) {
    say('This deployment is in the tenant already: nothing is written again');
    return done;
  }
  // Nothing is written yet: what the plan found is looked at once more.
  if (first && !draftId && !run.has('deploy-journal.json') && !run.has('deploy.json')) await first();
  if (policy.backup_before_deploy && !run.has('deploy-journal.json') && !run.has('hub-backup-before.json')) {
    say(`Taking a Configuration Hub backup of ${target.tenantName} first`);
    const name = `Before deployment ${p.ticket || run.id}`.slice(0, 120);
    const b = await requestBackup(target, name, Number(process.env.ISCDM_BACKUP_BEFORE_WAIT_SECONDS ?? '900'));
    run.audit('confighub-backup-before', actor, b);
    if (b.status !== 'COMPLETE') throw new IscError(`Nothing was written: the Configuration Hub backup that has to come first ${b.status === 'FAILED' ? 'failed' : 'was not finished in time'}${b.message ? ` (${b.message})` : ''}. Press Deploy again, or switch "Back up to Configuration Hub before each deploy" off under Settings, Deploying.`);
    run.save('hub-backup-before.json', b);
  }
  const running = await runningTasks(target);
  if (running.length) {
    say(`SailPoint is running ${running.length} task${running.length === 1 ? '' : 's'} on ${target.tenantName} (${[...new Set(running)].join(', ')}). The deploy goes ahead; checks after it may see their effects.`);
    run.audit('tasks-running', actor, { tasks: running });
  }
  if (p.rename) await renameNow(run, target, p.rename, actor, dataDirOfRun(run), say, { rules: policy?.extras.object_names ?? [], tenants: [p.stage ?? '', target.tenantName] });
  const unnamed = async (): Promise<void> => { if (p.rename && !run.has('deploy-journal.json') && !run.has('deploy.json')) await nameBack(run, target, actor, dataDirOfRun(run), say); };
  if (!draftId && (policy.deploy_via ?? 'auto') === 'auto') {
    // Another import runs on the tenant: this deploy starts over when that is done, so it also sees what that one changed.
    for (let i = 0; ; i++) {
      try { return await applyAuto(run, target, actor, bundle, say, source, policy); } catch (e) {
        if (!isOtherImport(e) || i >= 180) { if (!rl.isRateLimitWait(e)) await unnamed(); throw e; }
        await waitForOtherImport(target, say);
      }
    }
  }
  // Objects that can hold a secret (and attachments, deletes) go through their own API after SailPoint's import or draft.
  const cov = run.load<Coverage | null>('coverage.json', null);
  checkFilesKept(run, dataDirOfRun(run), bundle);
  const confirm = deployChecks(cov, target.tenantName, deployInputsOf(run.id), String(run.load<Plan>('plan.json').stage ?? ''), secretsNeeded(run.load<Plan>('plan.json')));
  if (confirm.length) throw new IscError(`Deploy needs your confirmation first:\n  - ${confirm.join('\n  - ')}`);
  const routed = bundle.objects.filter((it) => PSEUDO_TYPES.has(keyOf(it).split('::')[0]) || cov?.routes[keyOf(it)] === 'object');
  const sailpointPart: ExportDoc = { ...bundle, objects: bundle.objects.filter((it) => !routed.includes(it)) };
  if (!draftId && policy.deploy_via === 'spconfig') {
    const never = notImportable(bundle, cov);
    if (never.length) throw new IscError(never.map(importOnlyText).join(' '));
    say(`Importing into ${target.tenantName} (SP-Config import)`);
    const job = sailpointJob(run, 'deploy-import', say);
    const res: ImportOutcome = sailpointPart.objects.length
      ? await following(job, run, actor, () => importConfig(target, sailpointPart, { name: `iscdm-${run.id}`, ...job }))
      : { jobId: '', status: 'COMPLETE', errors: [], warnings: [], imported: [], wouldImport: [] } as unknown as ImportOutcome;
    run.audit('imported', actor, { importJob: res.jobId, status: res.status, backupJob: res.backupJobId ?? null, errors: res.errors.length, warnings: res.warnings.length });
    if (res.status !== 'COMPLETE' || res.errors.length) {
      importStoppedPartWay(run, actor, res, { at: now(), actor, method: 'spconfig', deploy: { jobId: res.jobId, status: res.status } });
    }
    const record: DeployRecord = {
      at: now(), actor, method: 'spconfig', deploy: { jobId: res.jobId, status: res.status },
      backupJobId: res.backupJobId, imported: res.imported, warnings: res.warnings.map((m) => `${m.type}: ${m.text}`),
    };
    run.save('deploy.json', record);
    if (routed.length) record.objects = await writeRouted(run, target, policy, actor, routed, source, say, record);
    run.audit('deployed', actor, { method: 'spconfig', importJob: res.jobId, status: res.status });
    return record;
  }
  let draft: hub.Job;
  // A draft prepared by an earlier attempt that had to wait for the deploy allowance is used again, which saves
  // an upload; it is dropped if it no longer exists or belongs to a different bundle.
  const saved = run.load<{ draftId: string; bundleHash: string } | null>('hub-draft.json', null);
  if (!draftId && saved && saved.bundleHash === canonicalHash(bundle)) {
    try {
      await hub.getDraft(target, saved.draftId);
      draftId = saved.draftId;
      say('Using the draft prepared earlier');
    } catch { /* gone: prepare a new one */ }
  }
  // Each deploy here costs one upload and one deploy from the tenant's allowance (two deploys when a failed
  // verification rolls back by itself). Check there is room for all of it before changing anything.
  const deploysNeeded = checksOf(p, policy).on_verify_failure === 'report' ? 1 : 2;
  await rl.checkRoom(target.tenantName, 'confighub_deploys', deploysNeeded);
  if (!draftId) {
    const backupId = await hub.uploadBundle(target, sailpointPart, `iscdm-${run.id}`);
    run.audit('uploaded', actor, { backupId });
    say('Asking Configuration Hub to prepare a draft');
    draft = await hub.createDraft(target, backupId, `iscdm-${run.id}`, undefined, 1800, (why) => {
      run.audit('draft-waiting', actor, { backupId, upload: `iscdm-${run.id}`, ...(why ? { why } : {}) });
      say(hub.draftByHand(target.tenantName, `iscdm-${run.id}`, why, 'deploy'));
    }).catch(async (e) => {
      // No draft, so nothing was deployed and the upload serves nobody.
      await hub.removeUpload(target, backupId);
      throw e;
    });
    say('Deploying the draft');
    draftId = hub.jobIdOf(draft);
  } else {
    draft = await hub.getDraft(target, draftId);
  }
  run.audit('draft-ready', actor, { draftId, approvalStatus: draft.approvalStatus ?? null });
  const issues = hub.draftIssues(draft);
  if (issues.length) {
    run.audit('apply-blocked', actor, { problems: issues });
    throw new IscError(`Configuration Hub found problems in draft ${draftId}:\n  - ${issues.join('\n  - ')}\nFix them (or remove those objects) and plan again.`);
  }
  const hubProblem = checkConfigHubApproval(policy, draft);
  if (hubProblem) {
    run.audit('apply-blocked', actor, { problems: [hubProblem] });
    throw new IscError(`${hubProblem} Approve draft ${draftId} in Configuration Hub, then re-run apply --draft-id ${draftId}.`);
  }
  let result: hub.Job;
  const job = sailpointJob(run, 'deploy-confighub', say);
  try {
    result = await following(job, run, actor, () => hub.deploy(target, draftId!, 3600, deploysNeeded, job));
  } catch (e) {
    // Keep the draft so the next attempt deploys it without another upload.
    if (rl.isRateLimitWait(e) || isStillRunning(e)) run.save('hub-draft.json', { draftId, bundleHash: canonicalHash(bundle) });
    if (e instanceof hub.HubJobFailed) {
      // Configuration Hub may have written part of the draft before it stopped: offer rollback, not another deploy.
      const partial: DeployRecord = { at: now(), actor, method: 'confighub', draftId, deploy: { ...e.job, status: 'PARTIAL' } };
      // A switched-off feature (HTTP actions in workflows): name the workflows it applies to.
      const c = classifyAnswer({ status: 400, data: e.message, method: 'POST', url: '/configuration-hub/v1/deploys', tenant: target.tenantName });
      if (c.category === 'feature_disabled') {
        partial.heldBack = bundle.objects.filter((it) => keyOf(it).startsWith('WORKFLOW::') && httpSteps(it).length)
          .map((it) => ({ key: keyOf(it), reason: `${c.plain} Configuration Hub deploys a draft as one job, so roll back, then plan again without this workflow.` }));
      }
      run.save('deploy.json', partial);
      run.audit('deploy-failed', actor, { method: 'confighub', draftId, deployJob: e.job.jobId ?? null, status: e.state, error: e.message.slice(0, 500) });
      throw new IscError(`${e.message}\nConfiguration Hub may have deployed part of the draft. Roll back to undo it, then plan again.`);
    }
    throw e;
  }
  if (run.has('hub-draft.json')) run.save('hub-draft.json', null);
  const record: DeployRecord = { at: now(), actor, method: 'confighub', draftId, deploy: result };
  run.save('deploy.json', record);
  if (routed.length) record.objects = await writeRouted(run, target, policy, actor, routed, source, say, record);
  run.audit('deployed', actor, { draftId, deployJob: result.jobId, status: result.status });
  return record;
}

/**
 * Writes objects through their own API after an SP-Config import or a Configuration Hub deploy: objects that can
 * hold a secret, attached files and planned deletes. A failure marks the deploy part-way, with rollback offered.
 */
async function writeRouted(run: Run, target: IscClient, policy: Policy, actor: string, items: SpItem[], source: IscClient | null,
  say: (s: string) => void, record: DeployRecord): Promise<ObjectChange[]> {
  const inputs = deployInputsOf(run.id);
  const current = await exportConfig(target, [...new Set(['SOURCE', 'IDENTITY_PROFILE', 'RULE', 'GOVERNANCE_GROUP', ...typesNeeded(items), ...items.map((it) => keyOf(it).split('::')[0]).filter((t) => !PSEUDO_TYPES.has(t))])], `iscdm deploy ${run.id}`, undefined, undefined, items.map(keyOf));
  const handlers = deployHandlers({
    run, target, source, policy, dataDir: dataDirOfRun(run), bundle: run.load<ExportDoc>('bundle.json'), before: run.load<ExportDoc>('target-before.json', { objects: [] } as any),
    inputs, audit: (event, data) => run.audit(event, actor, data),
  });
  say(`Writing ${items.length} object${items.length === 1 ? '' : 's'} through their own API (they can hold a secret, or are files or deletes)`);
  const out = await applyObjects(target, items, current, source, say, { handlers, preHold: preHoldOf(inputs), matched: run.load<string[]>('matched-ids.json', []) });
  clearDeployInputs(run.id);
  if (out.error) {
    record.deploy = { ...record.deploy, status: 'PARTIAL' };
    record.objects = out.changes;
    run.save('deploy.json', record);
    run.audit('deploy-failed', actor, { method: record.method, written: out.changes.map((c) => `${c.action} ${c.key}`), error: out.error.slice(0, 1000) });
    throw new IscError(`${out.error}\nSailPoint's part was deployed. Roll back to undo it.`);
  }
  run.save('deploy.json', record);
  return out.changes;
}

/** Test identities typed as ids or names, resolved to ids in the target. */
export async function resolveIdentities(target: IscClient, entries: string[]): Promise<{ ids: string[]; problems: string[] }> {
  const quote = (e: string) => `"${e.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const search = async (query: string, limit: number) =>
    ((await target.request<{ id: string; name?: string; displayName?: string; identityProfile?: { name?: string } }[]>('Find test identities', 'POST', '/search/v1',
      { params: { limit }, data: { indices: ['identities'], query: { query } } })).data ?? []);
  const problems: string[] = [];
  const found = new Set<string>();
  // Ids first, a hundred to a search.
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    try {
      for (const h of await search(chunk.map((e) => `id:${quote(e)}`).join(' OR '), 250)) found.add(h.id);
    } catch (err) {
      problems.push(`Test identities couldn't be looked up in ${target.tenantName} (${(err as Error).message.slice(0, 120)}).`);
      return { ids: [], problems };
    }
  }
  const ids = entries.filter((e) => found.has(e));
  // The rest are names.
  for (const e of entries.filter((x) => !found.has(x))) {
    let hits: { id: string; name?: string; displayName?: string; identityProfile?: { name?: string } }[];
    try {
      hits = await search(`name.exact:${quote(e)} OR displayName.exact:${quote(e)}`, 6);
      if (!hits.length) hits = await search(`name:${quote(e)} OR displayName:${quote(e)}`, 6);
    } catch (err) {
      problems.push(`Test identity "${e}" couldn't be looked up in ${target.tenantName} (${(err as Error).message.slice(0, 120)}).`);
      continue;
    }
    if (hits.length === 1) ids.push(hits[0].id);
    else if (!hits.length) problems.push(`Test identity "${e}" isn't in ${target.tenantName}. Enter an identity ID or the person's name exactly, one per line.`);
    else {
      const shown = hits.slice(0, 5).map((h) => `${h.displayName ?? h.name ?? '?'}${h.name && h.displayName && h.name !== h.displayName ? ` (${h.name})` : ''}`
        + `${h.identityProfile?.name ? `, ${h.identityProfile.name}` : ''}: ${h.id}`);
      problems.push(`More than one identity in ${target.tenantName} matches "${e}". Enter the ID of the right one: ${shown.join('; ')}${hits.length > 5 ? '; ...' : ''}.`);
    }
  }
  return { ids: [...new Set(ids)], problems };
}

/** Tasks SailPoint is running on the tenant (refreshes, aggregations), by kind. Empty when they can't be listed. */
export async function runningTasks(target: IscClient): Promise<string[]> {
  try {
    const r = await target.request<{ type?: string; uniqueName?: string }[]>('Running tasks', 'GET', '/task-status/v1', { params: { filters: 'completionStatus isnull', limit: 50 } });
    return (r.data ?? []).map((t) => String(t.type ?? t.uniqueName ?? 'task').toLowerCase().replace(/^cloud_/, '').replace(/_/g, ' '));
  } catch {
    return [];
  }
}

/** Whether SailPoint made something before a moment of ours: by SailPoint's own clock, or with two minutes to spare when that isn't known. */
export function madeBefore(created: unknown, at: string, tenantAt?: string): boolean {
  return Date.parse(String(created ?? '')) < (tenantAt ? Date.parse(tenantAt) - 3000 : Date.parse(at) - 120_000);
}

/**
 * What a deploy through the automatic route has written so far, saved after every object. A deploy that has to
 * stop part-way for a reason that passes (the tenant's allowance, an expired sign-in, SailPoint unavailable) is
 * paused, not failed: it can be resumed within RESUME_LIMIT_HOURS, inside the change window, after the same checks
 * as the first attempt; or rolled back.
 */
export interface DeployJournal {
  startedAt: string;
  actor: string;
  bundleHash: string;
  importDone?: { jobId: string; status: string; backupJobId?: string; imported: string[]; warnings: string[] };
  /** The identity attributes, by themselves: a profile that fills a new one is taken only once it is there. */
  attributesDone?: { jobId: string; status: string; backupJobId?: string; imported: string[]; warnings: string[] };
  /** The last import (identity profiles), after the sources written one by one. */
  import2Done?: { jobId: string; status: string; backupJobId?: string; imported: string[]; warnings: string[] };
  written: ObjectChange[];
  /** When this deploy began, by SailPoint's clock. */
  startedTenantAt?: string;
  /** Objects whose change was begun when the app stopped: what they hold now may be this deploy's own work, half done. */
  begun?: string[];
  /** The object being written when the journal was last saved: if the app stopped then, it may or may not be in the target. */
  writing?: { key: string; action: 'created' | 'updated'; at: string; /** The same moment by SailPoint's clock. */ tenantAt?: string };
  /**
   * An import was sent and its outcome isn't recorded yet: if the app stopped then, some or all of these objects may be
   * in the target. stillRunning: SailPoint is still working on it and the next attempt follows the same job.
   */
  importing?: { keys: string[]; at: string; stillRunning?: boolean };
  heldBack?: HeldBack[];
  /** When the deploy first paused: the resume limit counts from here. */
  firstPausedAt?: string;
  pause?: { at: string; reason: PauseReason; message: string; until?: string; key?: string };
  resumes: { at: string; actor: string }[];
  /** Reminders already sent while paused ("15m", "1h", "4h"). */
  alerts: string[];
  finishedAt?: string;
}
/** stopped: the app or the computer stopped mid-deploy (closed, switched off), so nothing recorded why. */
export type PauseReason = 'rate' | 'sign-in' | 'unavailable' | 'busy' | 'stopped';

export const resumeLimitHours = (): number => Number(process.env.ISCDM_RESUME_LIMIT_HOURS ?? '24');

/** The deploy stopped part-way and can be resumed (or rolled back). */
export class DeployPaused extends IscError {
  constructor(message: string, readonly reason: PauseReason, readonly until?: string, /** The folder with the records was away: the step goes on by itself when it is back. */ readonly folder = false) {
    super(message, 409);
    this.name = 'DeployPaused';
  }
}
export const isDeployPaused = (e: unknown): e is DeployPaused => e instanceof DeployPaused;

/** Why a write failed, if it is the kind of reason that passes by itself. */
export function pauseReasonOf(e: unknown): PauseReason | null {
  if (folderTrouble(e)) return 'unavailable';
  if (rl.isRateLimitWait(e)) return 'rate';
  const status = (e as { status?: number })?.status;
  if (status === 429) return 'rate';
  if (status === 401 || (e as IscError)?.credentials) return 'sign-in';
  // "Another job of this kind is running": it passes once that job ends.
  if ((e as IscError)?.plain?.category === 'busy') return 'busy';
  if (status !== undefined && status >= 500) return 'unavailable';
  const code = String((e as { code?: string })?.code ?? '');
  if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNABORTED|ERR_NETWORK/.test(code)) return 'unavailable';
  if (/HTTP (ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNABORTED|ERR_NETWORK)/.test(String((e as Error)?.message ?? ''))) return 'unavailable';
  return null;
}

/** Refusals that hold an object back instead of stopping the deploy: a feature SailPoint has switched off on the tenant. */
export function holdBackReason(key: string, e: unknown): string | null {
  // One file of many: the rest of the deployment doesn't wait for it.
  if (key.startsWith('CONNECTOR_FILE::') && (e as IscError)?.edgeRefusal) return (e as IscError).message;
  const p = (e as IscError)?.plain;
  return p?.category === 'feature_disabled' ? p.text : null;
}

/** SailPoint refuses what was there before, for good: a person who is gone, a value it no longer takes. Anything that passes stops the rollback as usual, and it goes on later. */
export function notTakenBack(key: string, e: unknown): string | null {
  const x = e as IscError;
  if (!(x instanceof IscError) || x.credentials || x.edgeRefusal || ![400, 404, 409, 422].includes(x.status ?? 0) || pauseReasonOf(e)) return null;
  return (x.plain?.text ?? x.message).replace(new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `), '');
}

/** A paused deploy's journal, or null. */
/** What a deploy had written when it stopped: its imports and the objects written one by one. */
export const writtenBefore = (j: DeployJournal): string[] => [
  ...[...(j.importDone?.imported ?? []), ...(j.attributesDone?.imported ?? []), ...(j.import2Done?.imported ?? [])].map((k) => `imported ${k}`),
  ...j.written.filter((c) => c.action !== 'unchanged').map((c) => `${c.action} ${c.key}`),
];

export function pausedJournal(run: Run): DeployJournal | null {
  if (run.has('rollback.json')) return null;
  const d = run.load<DeployRecord | null>('deploy.json', null);
  if (d?.deploy.status === 'PAUSED') return run.load<DeployJournal | null>('deploy-journal.json', null);
  // A deploy that wrote something and then left no record at all: the app or the computer stopped mid-deploy (a deploy
  // that fails part-way always records PARTIAL). It is treated as paused, so it can be resumed or rolled back.
  const j = d ? null : run.load<DeployJournal | null>('deploy-journal.json', null);
  const sent = j?.importing && !j.importing.stillRunning ? j.importing : undefined;
  if (!j || !(j.written.length || j.importDone || j.attributesDone || j.import2Done || j.writing || sent)) return null;
  const at = j.writing?.at ?? sent?.at ?? j.startedAt;
  return { ...j, firstPausedAt: j.firstPausedAt ?? at, pause: j.pause ?? {
    at, reason: 'stopped',
    message: 'The app stopped while deploying (it was closed, or the computer was switched off or lost power).',
    ...(j.writing ? { key: j.writing.key } : {}),
  } };
}

/** When a paused deploy may no longer be resumed. */
export const resumeByOf = (j: DeployJournal): Date => new Date(Date.parse(j.firstPausedAt ?? j.startedAt) + resumeLimitHours() * 3600_000);

/**
 * What in the target is not as it was when planned, for the objects of this deployment: changed or created by
 * someone else, gone, or the same name with another id (the tenant may have been refreshed). Objects this deploy
 * already wrote are only checked to still be there.
 */
export function targetChanges(tenant: string, planned: ExportDoc, current: ExportDoc, keys: string[], written: Set<string>): string[] {
  const known = [...planned.objects, ...current.objects];
  const before = normalize(planned, known);
  const now = withoutAddedLater(before, normalize(current, known));
  const lower = (n: Record<string, unknown>) => new Map(Object.entries(n).map(([k, v]) => [k.toLowerCase(), v]));
  const b = lower(before);
  const c = lower(now);
  const idOf = (doc: ExportDoc) => new Map(doc.objects.map((x) => [keyOf(x).toLowerCase(), String(x.self?.id ?? x.object?.id ?? '')]));
  const bid = idOf(planned);
  const cid = idOf(current);
  const out: string[] = [];
  for (const key of keys) {
    const k = key.toLowerCase();
    if (written.has(k)) {
      // Not in SailPoint's export however well they were written: files and logos, objects this deploy deleted, and a
      // connector rule that waits for an approval in SailPoint.
      const type = key.split('::')[0];
      if (!c.has(k) && !PSEUDO_TYPES.has(type) && type !== 'CONNECTOR_RULE') out.push(`${key} was written by this deploy but is no longer in ${tenant}.`);
      continue;
    }
    if (b.has(k) && !c.has(k)) out.push(`${key} was in ${tenant} when planned and is gone now.`);
    else if (!b.has(k) && c.has(k)) out.push(`${key} didn't exist in ${tenant} when planned and exists now.`);
    else if (b.has(k) && c.has(k)) {
      if (bid.get(k) && cid.get(k) && bid.get(k) !== cid.get(k)) out.push(`${key} has a different id in ${tenant} than when planned; the tenant may have been refreshed.`);
      else if (canonicalHash(b.get(k)) !== canonicalHash(c.get(k))) {
        const paths = [...new Set(Object.values(compare({ x: b.get(k) }, { x: c.get(k) }).changed).flat().map((d) => d.path))];
        out.push(`${key} was changed in ${tenant} after the plan${paths.length ? `: ${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}` : ''}.`);
      }
    }
  }
  return out;
}

/**
 * SailPoint wants another priority for each identity profile and refuses the import otherwise. One that is taken by a
 * profile this deployment doesn't touch becomes the target's own (the profile is there) or the next free one (it is new).
 */
export function freePriorities(bundle: ExportDoc, there: ExportDoc, tenant: string): { bundle: ExportDoc; applied: AppliedSubstitution[]; cautions: Caution[] } {
  const applied: AppliedSubstitution[] = [];
  const cautions: Caution[] = [];
  const profiles = (d: ExportDoc) => d.objects.filter((o) => o.self?.type === 'IDENTITY_PROFILE');
  const nameOf = (o: SpItem) => String(o.self?.name ?? o.object?.name ?? '').toLowerCase();
  const mine = new Set(profiles(bundle).map(nameOf));
  const taken = new Map(profiles(there).filter((o) => !mine.has(nameOf(o))).map((o) => [Number(o.object?.priority), String(o.self?.name)]));
  let last = Math.max(0, ...[...profiles(there), ...profiles(bundle)].map((o) => Number(o.object?.priority)).filter(Number.isFinite));
  const objects = bundle.objects.map((it) => {
    const p = Number(it.object?.priority);
    if (it.self?.type !== 'IDENTITY_PROFILE' || !Number.isFinite(p)) return it;
    const holder = taken.get(p);
    if (holder === undefined) { taken.set(p, String(it.self.name)); return it; }
    const now = Number(profiles(there).find((o) => nameOf(o) === nameOf(it))?.object?.priority);
    const to = Number.isFinite(now) && !taken.has(now) ? now : (last += 10);
    taken.set(to, String(it.self.name));
    const key = keyOf(it);
    applied.push({ key, path: 'priority', from: String(p), to: String(to), value: `Taken by "${holder}"` });
    if (!Number.isFinite(now)) cautions.push({ id: `priority:${key}`, key, text: `${key} gets priority ${to} in ${tenant}: "${holder}" has ${p} there, and SailPoint wants another one for each profile. Somebody who fits several profiles gets the one with the lowest number.` });
    return { ...it, object: { ...it.object, priority: to } } as SpItem;
  });
  return { bundle: { ...bundle, objects }, applied, cautions };
}

/**
 * Another deployment can have made an identity profile since the plan, with the priority this one wanted. Looked up right before the import:
 * a new profile then takes the next free one, which is kept for the check after the deployment.
 */
async function prioritiesNow(run: Run, target: IscClient, items: SpItem[], say: (s: string) => void, actor: string): Promise<SpItem[]> {
  const isNew = new Set(run.load<Plan>('plan.json').adds);
  if (!items.some((it) => it.self?.type === 'IDENTITY_PROFILE' && isNew.has(keyOf(it)))) return items;
  const now = await exportConfig(target, ['IDENTITY_PROFILE'], `iscdm priorities ${run.id}`);
  const { bundle, applied } = freePriorities({ version: 1, objects: items } as unknown as ExportDoc, now, target.tenantName);
  const moved = applied.filter((x) => isNew.has(x.key));
  if (!moved.length) return items;
  run.save(PRIORITIES, { ...run.load<Record<string, number>>(PRIORITIES, {}), ...Object.fromEntries(moved.map((x) => [x.key, Number(x.to)])) });
  for (const x of moved) { say(`${x.key} gets priority ${x.to}: ${String(x.value).toLowerCase().replace(/^taken by/, 'another profile took the one in the plan,')}`); run.audit('priority-moved', actor, { key: x.key, from: x.from, to: x.to, why: x.value }); }
  const by = new Map(bundle.objects.map((x) => [keyOf(x), x]));
  return items.map((x) => (moved.some((m) => m.key === keyOf(x)) ? by.get(keyOf(x))! : x));
}
const PRIORITIES = 'priorities.json';
/** The bundle as it was written: with the priorities that had to be others by then. */
function withPriorities(run: Run, bundle: ExportDoc): ExportDoc {
  const given = run.load<Record<string, number>>(PRIORITIES, {});
  return Object.keys(given).length ? { ...bundle, objects: bundle.objects.map((x) => (given[keyOf(x)] === undefined ? x : { ...x, object: { ...x.object, priority: given[keyOf(x)] } } as SpItem)) } : bundle;
}

/** Whether SailPoint makes this object by itself with one that was just created: details of a source, states of a profile. */
export function cameWithNew(key: string, created: string[]): boolean {
  const type = key.split('::')[0];
  const name = key.slice(type.length + 2).toLowerCase();
  const owner = type === 'LIFECYCLE_STATE' ? 'IDENTITY_PROFILE' : /^(SOURCE_|MACHINE_)/.test(type) ? 'SOURCE' : '';
  const owners = owner ? created.filter((x) => x.toUpperCase().startsWith(`${owner}::`)).map((x) => x.slice(owner.length + 2).toLowerCase()) : [];
  return owners.some((n) => name === n || name.startsWith(`${n} / `));
}

/** SP-Config import for the types it supports, then each other object through its own API. */
/** Types restored through their own API on rollback (they can hold a secret). */
const SECRET_TYPES_ROLLBACK = new Set(['IDENTITY_OBJECT_CONFIG', 'SOURCE', 'WORKFLOW', 'TRIGGER_SUBSCRIPTION', 'SERVICE_DESK_INTEGRATION']);

const MAPPED_FROM = /^objectAttributeDetails\[[^\]]+\]\.attributeSources/;

/** The app's data folder a deployment folder sits in (<data>/runs/<id>), for attachments and safety results. */
export function dataDirOfRun(run: Run): string {
  const parent = dirname(run.dir);
  return basename(parent) === 'runs' || basename(parent) === 'recheck' ? dirname(parent) : parent;
}

async function applyAuto(run: Run, target: IscClient, actor: string, bundle: ExportDoc, say: (s: string) => void, source: IscClient | null, policy: Policy): Promise<DeployRecord> {
  configureExtras(policy);
  const p = run.load<Plan>('plan.json');
  const cov = run.load<Coverage | null>('coverage.json', null);
  const inputs = deployInputsOf(run.id);
  checkFilesKept(run, dataDirOfRun(run), bundle);
  const confirm = deployChecks(cov, target.tenantName, inputs, String(run.load<Plan>('plan.json').stage ?? ''), secretsNeeded(run.load<Plan>('plan.json')));
  if (confirm.length) throw new IscError(`Deploy needs your confirmation first:\n  - ${confirm.join('\n  - ')}`);
  const routeOf = (it: SpItem) => {
    const type = keyOf(it).split('::')[0];
    return cov?.routes[keyOf(it)] ?? (OBJECT_ROUTE_TYPES.has(type) || !SPCONFIG_IMPORTABLE.has(type) ? 'object' : 'import');
  };
  // Only what the plan lists is written: an object it calls unchanged is left alone, so nothing happens that nobody approved.
  const planned = run.load<Plan>('plan.json'), listed = new Set([...planned.adds, ...Object.keys(planned.modifies)]);
  const isListed = (it: SpItem) => listed.has(keyOf(it)) || PSEUDO_TYPES.has(keyOf(it).split('::')[0]) || (keyOf(it).startsWith('SOURCE::') && sourceHasMore(keyOf(it)));
  // A source the plan calls unchanged can still get a file, a secret or a list of its own. Without one of those it is left alone too.
  const sourceHasMore = (k: string): boolean => { const s = cov?.sources.find((x) => x.key === k); return !!s && (s.create || s.route !== 'import' || !!(s.changes.length || s.secrets.length || s.needed.length || s.files.length || s.keptLists.length || s.strippedLists.length)); };
  const importable = bundle.objects.filter((it) => SPCONFIG_IMPORTABLE.has(keyOf(it).split('::')[0]) && routeOf(it) === 'import' && isListed(it));
  // References in fields that stay the target's own aren't looked up: those fields are never written.
  const objs = asWritten(bundle.objects, run.load<ExportDoc>('target-before.json', { objects: [] } as any).objects, policy.extras.never_copy, dataDirOfRun(run)).filter((it) => (OBJECT_ROUTE_TYPES.has(keyOf(it).split('::')[0]) || cov?.routes[keyOf(it)] === 'object') && routeOf(it) !== 'import' && isListed(it));
  const paused = pausedJournal(run);
  const j: DeployJournal = paused ?? { startedAt: now(), startedTenantAt: target.tenantNow(), actor, bundleHash: canonicalHash(bundle), written: [], resumes: [], alerts: [] };
  const record: DeployRecord = (paused ? run.load<DeployRecord | null>('deploy.json', null) : null)
    ?? { at: now(), actor, method: 'auto', deploy: { jobId: '', status: 'COMPLETE' }, imported: [], objects: [], warnings: [] };

  if (p.target && !sameTenant(p.target, target.tenantName)) {
    throw new IscError(`This deployment was planned for ${p.target}, not ${target.tenantName}.`);
  }
  if (paused) {
    const by = resumeByOf(paused);
    if (Date.now() > by.getTime()) {
      run.audit('resume-refused', actor, { pausedSince: paused.firstPausedAt, limitHours: resumeLimitHours() });
      throw new IscError(`This deploy paused more than ${resumeLimitHours()} hours ago, so it can't be resumed. `
        + 'Roll back what it wrote, then plan the deployment again.');
    }
    if (paused.bundleHash !== canonicalHash(bundle)) throw new IscError('The bundle changed after this deploy paused. Roll back, then plan again.');
  }

  // Before anything is written (or written again): is the target still as it was when planned?
  say(`Checking that ${target.tenantName} hasn't changed since the plan`);
  const allTypes = [...new Set(bundle.objects.map((it) => keyOf(it).split('::')[0]))];
  // An import an earlier attempt started (and may have finished since) counts as this deploy's own writing.
  if (run.has('never-reached.json')) run.save('never-reached.json', null);
  const partOf = (phase: ImportPhase) => importable.map(keyOf).filter((k) => importPhaseOf(k) === phase);
  const notTaken = new Set((j.heldBack ?? []).map((h) => h.key));
  // What each finished import brought. The second one (identity profiles) comes after the sources: a deploy that paused
  // before it has not written those yet.
  const importedKeys = [...(j.importDone ? partOf('import1') : []), ...(j.attributesDone ? partOf('attributes') : []), ...(j.import2Done ? partOf('import2') : [])].filter((k) => !notTaken.has(k));
  const runningStep = run.load<SailPointJob | null>('sailpoint-job.json', null)?.step;
  const sentKeys = j.importing?.keys ?? (runningStep === 'deploy-import' && !j.importDone ? partOf('import1') : runningStep === 'deploy-import-attributes' && !j.attributesDone ? partOf('attributes') : runningStep === 'deploy-import-2' && !j.import2Done ? partOf('import2') : []);
  // Sent before a stop, outcome unknown: each of these may or may not be in the target, and either is this deploy's own.
  const maybeImported = new Set(sentKeys.map((k) => k.toLowerCase()));
  const inBundle = new Set(bundle.objects.map((x) => keyOf(x).toLowerCase()));
  const now0 = allTypes.length && run.has('target-before.json') ? await whole(target, run.load<ExportDoc>('target-before.json').objects.filter((x) => inBundle.has(keyOf(x).toLowerCase())),
    await exportConfig(target, allTypes, `iscdm deploy check ${run.id}`, undefined, undefined, bundle.objects.map(keyOf))) : null;
  // Stopped mid-write: the object being written may have reached the target. A create that did is this deploy's own
  // (recorded, so it isn't created twice and rollback knows it); an update is simply written again.
  const inFlight = paused ? j.writing : undefined;
  if (inFlight) {
    const found = now0?.objects.find((o) => keyOf(o).toLowerCase() === inFlight.key.toLowerCase());
    // Made well before this deploy's call: someone else's, not this deploy's (the check before writing then reports it).
    const there = found && !madeBefore(found.object?.created, inFlight.at, inFlight.tenantAt) ? found : undefined;
    // It may be there without all that follows its creation: a source's schemas, a workflow switched on. It is written once more, as a change.
    if (inFlight.action === 'created' && there) {
      j.begun = [...new Set([...(j.begun ?? []), inFlight.key])];
      say(`${inFlight.key} reached ${target.tenantName} before the stop; what is missing of it is written now`);
    }
    run.audit('found-after-stop', actor, { key: inFlight.key, action: inFlight.action, inTarget: !!there });
    // Kept, as the computer may be switched off again before that object is written once more.
    if (inFlight.action === 'updated') j.begun = [...new Set([...(j.begun ?? []), inFlight.key])];
    delete j.writing;
    run.save('deploy-journal.json', j);
  }
  const writtenKeys = new Set([...(paused ? (j.begun ?? []).map((k) => k.toLowerCase()) : []), ...j.written.map((c) => c.key.toLowerCase()), ...importedKeys.map((k) => k.toLowerCase()),
    ...(inFlight?.action === 'updated' ? [inFlight.key.toLowerCase()] : [])]);
  // SailPoint can do a write and its answer get lost, and the same call sent again be refused for another reason. An object that is as
  // planned, changed or made since this deploy started, is this deploy's own work.
  if (paused && now0) {
    const list = new Set([...planned.adds, ...Object.keys(planned.modifies)].filter((k) => !writtenKeys.has(k.toLowerCase()) && !PSEUDO_TYPES.has(k.split('::')[0]) && !k.startsWith('DELETE::')));
    const pickKeys = (d: ExportDoc): ExportDoc => ({ ...d, objects: d.objects.filter((x) => list.has(keyOf(x))) });
    const mine = pickKeys({ ...bundle, objects: asWritten(bundle.objects, now0.objects, policy.extras.never_copy, dataDirOfRun(run)) }), there = pickKeys(now0);
    const same = compareForDeploy(normalize({ ...mine, objects: apart(mine.objects, sameNames(run)) }, bundle.objects, now0.objects), normalize({ ...there, objects: apart(there.objects, sameNames(run)) }, now0.objects));
    for (const x of there.objects) {
      const key = keyOf(x), isNew = planned.adds.includes(key);
      if (same.changed[key] || (isNew && madeBefore(x.object?.created, j.startedAt, j.startedTenantAt))) continue;
      j.written.push({ key, action: isNew ? 'created' : 'updated', id: String(x.self?.id ?? x.object?.id ?? '') });
      writtenKeys.add(key.toLowerCase());
      run.audit('found-after-error', actor, { key, error: 'It was as planned already when the deployment went on.' });
    }
    run.save('deploy-journal.json', j);
  }
  // SailPoint gives a source this deploy created its own change detection and classification, before they are written.
  const createdNow = [...j.written.filter((c) => c.action === 'created').map((c) => c.key), ...(j.begun ?? []).filter((k) => planned.adds.includes(k)), ...importedKeys.filter((k) => run.load<Plan>('plan.json').adds.includes(k))];
  if (now0) {
    const changed = targetChanges(target.tenantName, run.load<ExportDoc>('target-before.json'), now0,
      bundle.objects.map(keyOf).filter((k) => !maybeImported.has(k.toLowerCase()) && (writtenKeys.has(k.toLowerCase()) || !cameWithNew(k, createdNow))), writtenKeys);
    if (changed.length) {
      run.audit('apply-blocked', actor, { problems: changed, resuming: !!paused });
      throw new IscError(`${paused ? 'Resume' : 'Deploy'} stopped before writing anything${paused ? ' more' : ''}. ${target.tenantName} has changed since the plan:
  - ${changed.join('\n  - ')}
`
        + (paused ? 'Roll back what this deploy wrote, then plan again.' : 'Plan again so the plan shows the tenant as it is now.'));
    }
  }
  if (paused) {
    j.resumes.push({ at: now(), actor });
    delete j.pause;
    run.save('deploy-journal.json', j);
    run.audit('deploy-resumed', actor, { written: j.written.length, pausedSince: j.firstPausedAt });
    say(`Resuming: ${j.written.length} object${j.written.length === 1 ? ' was' : 's were'} written before the pause`);
  }

  // What this deploy never got to is not its own: a rollback leaves an object of that name alone. The one being
  // written when it stopped may have reached the target, so it still counts.
  const noteNeverReached = (): void => {
    const sent = run.load<SailPointJob | null>('sailpoint-job.json', null)?.step === 'deploy-import';
    const reached = new Set([...j.written.map((c) => c.key), ...(j.importDone?.imported ?? []), ...(j.attributesDone?.imported ?? []), ...(j.import2Done?.imported ?? []), ...(record.imported ?? []),
      ...(j.importing?.keys ?? []), ...(j.begun ?? []), ...(sent ? importable.map(keyOf) : []), ...(j.writing ? [j.writing.key] : [])]);
    run.save('never-reached.json', bundle.objects.map(keyOf).filter((k) => !reached.has(k)));
  };

  const pause = (e: unknown, reason: PauseReason, key?: string, open = false): never => {
    if (!open) forgetAnswered(e);
    // Refused by SailPoint although the app's own count had room: it says itself when the next one is taken, and the deploy goes on then.
    const told = e instanceof RateLimited ? e.retryAt : undefined;
    const when = told && new Date(Math.ceil(told.getTime() / 60_000) * 60_000);
    const message = when ? `${e instanceof RateLimited && e.endpoint ? rl.waitMessage(`call:${e.endpoint}`, target.tenantName, when, { refused: true }) : `SailPoint refused this because the tenant's allowance is used up. It takes the next one at ${rl.clock(when)}.`} Everybody and every tool that writes to ${target.tenantName} shares this allowance.${key ? ` It stopped at ${key}.` : ''}` : (e as Error).message;
    const until = rl.isRateLimitWait(e) ? e.until.toISOString() : when?.toISOString();
    const at = now();
    j.pause = { at, reason, message: message.slice(0, 1000), until, key };
    j.firstPausedAt ??= at;
    record.deploy = { jobId: record.deploy.jobId, status: 'PAUSED' };
    record.objects = j.written;
    run.save('deploy-journal.json', j);
    run.save('deploy.json', record);
    noteNeverReached();
    run.audit('deploy-paused', actor, { reason, message: message.slice(0, 500), until: until ?? null, written: writtenBefore(j), resumeBy: resumeByOf(j).toISOString() });
    const why = folderTrouble(e) ? "the folder with the deployments couldn't be reached" : reason === 'rate' ? "the tenant's SailPoint allowance is used up" : reason === 'sign-in' ? 'SailPoint no longer accepted the sign-in'
      : reason === 'busy' ? 'SailPoint was running another job of the same kind' : "SailPoint didn't answer, or had an error of its own";
    throw new DeployPaused(`Deploy paused after ${writtenBefore(j).length} of ${objs.length + importable.length} objects because ${why}. `
      + `${until ? `It can resume from ${rl.moment(until)}. ` : ''}Resume it by ${rl.moment(resumeByOf(j))}, or roll back what was written.
${message}`, reason, until, folderTrouble(e));
  };

  // A write SailPoint answered with an error didn't happen; only one left without any answer may have.
  const forgetAnswered = (e: unknown) => {
    // A source is written in several calls: one refused for rate leaves the ones before it done.
    if (j.writing && (e as { status?: number })?.status !== undefined && !(j.writing.key.startsWith('SOURCE::') && pauseReasonOf(e))) { delete j.writing; run.save('deploy-journal.json', j); }
  };
  /**
   * SailPoint can do a create and fail to say so: the line breaks or it answers with a server error, and the same call
   * sent again is refused because the name is taken. The tenant is asked, so that the object counts as this deploy's own.
   */
  const claimLost = async (e: unknown): Promise<boolean | null> => {
    const w = j.writing;
    const status = (e as { status?: number })?.status;
    if (w?.action !== 'created' || rl.isRateLimitWait(e) || !(status === undefined || status >= 500 || status === 400 || status === 409)) return false;
    const type = w.key.split('::')[0];
    if (PSEUDO_TYPES.has(type)) return false;
    let there: SpItem | undefined;
    try {
      there = (await exportConfig(target, [...new Set(['SOURCE', 'IDENTITY_PROFILE', type])], `iscdm deploy ${run.id}`, undefined, undefined, [w.key])).objects.find((x) => keyOf(x).toLowerCase() === w.key.toLowerCase());
      // The tenant can't be asked either: it stays open whether the object is there, and the deploy pauses.
    } catch { return null; }
    if (!there || madeBefore(there.object?.created, w.at, w.tenantAt)) return false;
    // What follows a creation (a workflow switched on, a source's schemas) wasn't done: it is written once more, as a change, when the deploy goes on.
    if (type === 'CONNECTOR_RULE') j.written.push({ key: w.key, action: 'created', id: String(there.self?.id ?? there.object?.id ?? '') });
    else j.begun = [...new Set([...(j.begun ?? []), w.key])];
    delete j.writing;
    run.save('deploy-journal.json', j);
    run.audit('found-after-error', actor, { key: w.key, error: String((e as Error)?.message ?? '').slice(0, 300) });
    say(`${w.key} is in ${target.tenantName}, although SailPoint answered with an error`);
    return true;
  };
  const dataDir = dataDirOfRun(run);
  const handlers = deployHandlers({
    run, target, source, policy, dataDir, bundle, before: run.load<ExportDoc>('target-before.json', { objects: [] } as any), inputs,
    audit: (event, data) => run.audit(event, actor, data),
  });
  const names = secretNames(dataDir);
  // Known from the moment it is there, not only after the check: a plan made meanwhile, or after a stop, would ask whether it is the same object.
  const importedNow = () => new Set([...(j.importDone?.imported ?? []), ...(j.attributesDone?.imported ?? []), ...(j.import2Done?.imported ?? [])].map((k) => k.toLowerCase())), sentBy = new Map(bundle.objects.map((x) => [keyOf(x).toLowerCase(), x]));
  const knowPair = (key: string, id: string | undefined): void => {
    const x = sentBy.get(key.toLowerCase());
    if (x && id && !planned.fromTarget) rememberPairs(dataDirOfRun(run), target.tenantName, pairsOf({ objects: [x] } as ExportDoc, { objects: [{ ...x, self: { ...x.self, id } }] } as ExportDoc, now()));
  };
  for (const phase of DEPLOY_ORDER) {
    if (phase.phase === 'import1' || phase.phase === 'attributes' || phase.phase === 'import2') {
      const all = importable.filter((it) => importPhaseOf(keyOf(it)) === phase.phase);
      // The first import may have held back something these need.
      const without = phase.phase !== 'import1' && j.heldBack?.length ? needing(all, j.heldBack.map((h) => h.key)) : new Map<string, string>();
      const part = all.filter((it) => !without.has(keyOf(it)));
      const slot = phase.phase === 'import1' ? 'importDone' : phase.phase === 'attributes' ? 'attributesDone' : 'import2Done', done = j[slot];
      const suffix = phase.phase === 'import2' ? '-2' : phase.phase === 'attributes' ? '-attributes' : '';
      if (!done) for (const [key, because] of without) {
        if (j.heldBack!.some((h) => h.key === key)) continue;
        say(`Holding back ${key}: it needs ${because}, which was held back`);
        j.heldBack!.push({ key, reason: `It needs ${because}, which was held back.`, because, via: 'import' });
      }
      if (!part.length || done) continue;
      // Sources in the import: lists holding a target secret are taken out of the file; secrets are read before and after.
      const srcs = part.filter((it) => it.self?.type === 'SOURCE');
      const before = new Map<string, { full: any; paths: ReturnType<typeof secretPaths> }>();
      const file = [...await prioritiesNow(run, target, part, say, actor)];
      for (const it of srcs) {
        const full = await readSource(target, String(it.self?.name), dataDir).catch(() => null);
        if (!full) continue;
        before.set(keyOf(it), { full, paths: secretPaths(full, names) });
        const prep = prepareImportItem(it, full, names);
        file[file.indexOf(it)] = prep.item;
        if (prep.stripped.length) say(`${keyOf(it)}: ${prep.stripped.join(', ')} kept as in ${target.tenantName} (they hold secrets)`);
      }
      say(`Importing ${part.length} object${part.length === 1 ? '' : 's'} into ${target.tenantName} (SP-Config import)`);
      const job = sailpointJob(run, `deploy-import${suffix}`, say);
      let res: ImportOutcome;
      j.importing = { keys: part.map(keyOf), at: now() };
      run.save('deploy-journal.json', j);
      try {
        res = await following(job, run, actor, () => importConfig(target, { ...bundle, objects: file }, { name: `iscdm-${run.id}${suffix}`, ...job, ...(j.written.length || j.importDone || j.attributesDone ? {} : { otherImport: 'throw' as const }) }));
      } catch (e) {
        // Still running at SailPoint: the next attempt follows the same job. Any other answer: nothing was imported.
        if (isStillRunning(e)) j.importing.stillRunning = true; else delete j.importing;
        run.save('deploy-journal.json', j);
        if ((e as IscError).edgeRefusal) {
          run.audit('deploy-failed', actor, { method: 'auto', error: 'firewall refused the import file' });
          throw new IscError(`${(e as Error).message} Nothing from this import was written. Plan again: the plan sends sources with SQL through their own API, which the firewall accepts.`);
        }
        throw e;
      }
      run.audit('imported', actor, { importJob: res.jobId, status: res.status, backupJob: res.backupJobId ?? null, errors: res.errors.length, warnings: res.warnings.length, part: phase.phase });
      if (res.status !== 'COMPLETE' || res.errors.length) {
        // Anything but a plain failure (cancelled, unknown state) stops here as before.
        if (res.status !== 'FAILED' && res.status !== 'COMPLETE') importStoppedPartWay(run, actor, res, record);
        say('SailPoint failed the import; finding the objects it refuses');
        const parts = await importInParts(target, bundle, file, res, `iscdm-${run.id}${suffix}`, say);
        run.audit('import-in-parts', actor, { importJob: res.jobId, tries: parts.jobs, imported: parts.imported.length, heldBack: parts.held.map((h) => `${h.key}: ${h.reason}`.slice(0, 300)) });
        if (!parts.imported.length && !j.written.length && !j.importDone && !j.attributesDone && !(record.imported ?? []).length) {
          // Nothing of this deploy went in: it failed, with nothing to roll back.
          delete j.importing;
          run.save('deploy-journal.json', j);
          run.audit('deploy-failed', actor, { method: 'auto', importJob: res.jobId, status: res.status, imported: [], errors: res.errors.map((m) => `${m.type}: ${m.text}`).slice(0, 50) });
          throw new IscError(`SailPoint's import refused ${parts.held.length === 1 ? parts.held[0].key : `all ${parts.held.length} objects`}:\n  - ${[...new Set(parts.held.map((h) => h.reason))].slice(0, 5).join('\n  - ')}\nNothing was imported, so there is nothing to roll back. Fix ${parts.held.length === 1 ? 'the object' : 'them'} in the sandbox and plan again.`);
        }
        res.imported = parts.imported;
        res.status = 'COMPLETE';
        for (const h of parts.held) (j.heldBack ??= []).push(h);
      }
      const doneRec = { jobId: res.jobId, status: res.status, backupJobId: res.backupJobId, imported: res.imported, warnings: res.warnings.map((m) => `${m.type}: ${m.text}`) };
      j[slot] = doneRec;
      delete j.importing;
      run.save('deploy-journal.json', j);
      Object.assign(record, { deploy: { jobId: res.jobId, status: res.status }, backupJobId: res.backupJobId, imported: [...(record.imported ?? []), ...res.imported], warnings: [...(record.warnings ?? []), ...doneRec.warnings] });
      // Read back every imported source: a secret that was there before must still be there.
      for (const it of srcs) {
        const b = before.get(keyOf(it));
        if (!b) continue;
        const plan = cov?.sources.find((x) => x.key === keyOf(it));
        try {
          if (plan) await patchKeptLists(target, (source ? await sandboxSource(source, it, run, dataDir).catch(() => null) : null) ?? it.object, plan, b.paths, {
            dataDir, resolve: async () => null, say,
          });
          else {
            const after = await readSource(target, String(it.self?.name), dataDir);
            const { lostSecrets } = await import('./secrets');
            const lost = lostSecrets(b.paths, after);
            if (lost.length) throw new SecretLost(keyOf(it), lost);
          }
        } catch (e) {
          if (e instanceof SecretLost) {
            record.deploy = { jobId: res.jobId, status: 'FAILED' };
            run.save('deploy.json', record);
            run.audit('secret-lost', actor, { key: e.key, fields: e.fields });
          }
          throw e;
        }
      }
      continue;
    }
    const part = objs.filter((it) => phase.types.includes(keyOf(it).split('::')[0]));
    if (!part.length) continue;
    say(`Writing ${part.length} object${part.length === 1 ? '' : 's'} through SailPoint's APIs`);
    const types = [...new Set(['SOURCE', 'IDENTITY_PROFILE', 'RULE', 'GOVERNANCE_GROUP', 'PASSWORD_POLICY', ...typesNeeded(part), ...[...part.map(keyOf), ...importedNow()].map((k) => k.split('::')[0].toUpperCase()).filter((t) => !PSEUDO_TYPES.has(t))])];
    let current: ExportDoc;
    try {
      current = await exportConfig(target, types, `iscdm deploy ${run.id}`, undefined, undefined, part.map(keyOf));
    } catch (e) {
      const why = pauseReasonOf(e);
      if (why && (j.importDone || j.attributesDone || j.import2Done || j.written.length)) pause(e, why);
      throw e;
    }
    run.save('deploy-journal.json', j);
    const came = importedNow();
    for (const x of current.objects) if (came.has(keyOf(x).toLowerCase())) knowPair(keyOf(x), x.self?.id);
    const policy0 = policy;
    const out = await applyObjects(target, part, current, source, say, {
      skip: new Set([...j.written.map((c) => c.key.toLowerCase()), ...(j.heldBack ?? []).map((h) => h.key.toLowerCase())]),
      onWriting: (key, action) => { j.writing = { key, action, at: now(), tenantAt: target.tenantNow() }; run.save('deploy-journal.json', j); },
      // Made by this deploy before it stopped, and finished now: created, for the record and for a rollback.
      onWritten: (c) => { if (c.action !== 'created' && j.begun?.includes(c.key) && planned.adds.includes(c.key)) c.action = 'created'; j.written.push(c); delete j.writing; run.save('deploy-journal.json', j); knowPair(c.key, c.id); },
      holdBack: holdBackReason,
      heldBefore: [...(j.heldBack ?? [])],
      onHeldBack: (h) => { (j.heldBack ??= []).push(h); run.save('deploy-journal.json', j); },
      handlers,
      preHold: preHoldOf(inputs),
      matched: run.load<string[]>('matched-ids.json', []),
    });
    record.objects = j.written;
    if (j.heldBack?.length) {
      record.heldBack = j.heldBack;
      run.audit('held-back', actor, { objects: j.heldBack.map((h) => `${h.key}: ${h.reason}`) });
    }
    if (out.error) {
      const stoppedAt = j.writing?.key;
      // Known to be there, and refused for good after that: no waiting makes it better.
      const claimed = (out.cause as { partly?: boolean } | undefined)?.partly && !pauseReasonOf(out.cause) ? false : await claimLost(out.cause);
      if (claimed !== null) forgetAnswered(out.cause);
      if (out.cause instanceof SecretLost) run.audit('secret-lost', actor, { key: out.cause.key, fields: out.cause.fields });
      const why = out.cause instanceof SecretLost ? null : pauseReasonOf(out.cause) ?? (claimed !== false ? 'unavailable' : null);
      if (why) pause(out.cause, why, stoppedAt, claimed === null);
      // One object can be written in part: some of its fields were taken, one was refused.
      const partly = (out.cause as { partly?: boolean } | undefined)?.partly ? j.writing?.key ?? out.error.split(': ')[0] : '';
      const any = j.written.length || !!j.importDone || !!j.attributesDone || !!partly;
      record.deploy = { jobId: record.deploy.jobId, status: out.cause instanceof SecretLost ? 'FAILED' : any ? 'PARTIAL' : 'FAILED' };
      if (any || out.cause instanceof SecretLost) run.save('deploy.json', record);
      const imported = [...(j.importDone?.imported ?? []), ...(j.attributesDone?.imported ?? []), ...(j.import2Done?.imported ?? []), ...(record.imported ?? [])];
      // Made by this deploy: a rollback deletes it.
      if (partly && planned.adds.includes(partly)) { j.begun = [...new Set([...(j.begun ?? []), partly])]; run.save('deploy-journal.json', j); }
      noteNeverReached();
      run.audit('deploy-failed', actor, { method: 'auto', written: [...new Set(imported)].map((k) => `imported ${k}`).concat(j.written.map((c) => `${c.action} ${c.key}`)), error: out.error.slice(0, 1000) });
      throw new IscError(`${out.error}${any ? `\nAlready written: ${[...new Set([...imported, ...j.written.map((c) => c.key), ...(partly ? [`${partly} (in part)`] : [])])].join(', ')}. Roll back to undo ${imported.length + j.written.length + (partly ? 1 : 0) === 1 ? 'it' : 'them'}.` : ''}`);
    }
  }
  clearDeployInputs(run.id);
  // Objects held back by the imports alone (no object phase ran to record them).
  if (j.heldBack?.length && !record.heldBack?.length) {
    record.heldBack = j.heldBack;
    run.audit('held-back', actor, { objects: j.heldBack.map((h) => `${h.key}: ${h.reason}`.slice(0, 300)) });
  }
  record.deploy = { jobId: j.importDone?.jobId ?? record.deploy.jobId, status: 'COMPLETE' };
  if (j.resumes.length || j.firstPausedAt) {
    j.finishedAt = now();
    run.save('deploy-journal.json', j);
  }
  run.save('deploy.json', record);
  run.audit('deployed', actor, { method: 'auto', imported: record.imported?.length ?? 0, objects: (record.objects ?? []).map((c) => `${c.action} ${c.key}`), resumed: j.resumes.length, heldBack: (record.heldBack ?? []).map((h) => h.key) });
  return record;
}

/** What a plan adds and what it deletes: planned deletes are listed among the adds. */
export const addedKeys = (p: { adds: string[] }): string[] => p.adds.filter((k) => !k.startsWith('DELETE::'));
export const deletedKeys = (p: { adds: string[] }): string[] => p.adds.filter((k) => k.startsWith('DELETE::'));
/** "2 to add, 1 to change, 1 to delete" */
export function planCounts(p: { adds: string[]; modifies: Record<string, unknown> }): string {
  const n = [[addedKeys(p).length, 'to add'], [Object.keys(p.modifies).length, 'to change'], [deletedKeys(p).length, 'to delete']] as [number, string][];
  return n.filter(([c, w]) => c || w !== 'to delete').map(([c, w]) => `${c} ${w}`).join(', ');
}

/** A value for a person to compare, cut short; anything that is or may hold a secret is only named. */
/** When SailPoint says an object was last changed, for the kinds whose export has it. */
const lastChanged = (doc: ExportDoc, key: string): string | undefined => {
  const it = doc.objects.find((x) => keyOf(x).toLowerCase() === key.toLowerCase()) as any;
  return it?.object?.modified ?? it?.api?.modified ?? undefined;
};

function shortValue(path: string, v: unknown): string {
  if (v === undefined || v === null) return 'nothing';
  const last = path.split('.').pop() ?? path;
  const t = typeof v === 'string' ? v : JSON.stringify(v);
  if (/passw|secret|token|credential|private.?key|api.?key|passphrase/i.test(`${path} ${typeof v === 'object' ? t : ''}`) || looksSecret(last, v)) return '(not shown)';
  return t === '' ? 'empty' : t.length > 200 ? `${t.slice(0, 200)}, cut short` : t;
}

export interface ConfigCheck {
  /** Values SailPoint filled in by itself, in sentences: no failure. */
  filledIn?: Record<string, string[]>;
  /** Deployed objects that don't match what was planned, with the differing fields. */
  mismatched: Record<string, string[]>;
  /** What the plan had for those fields and what the target has. Nothing that looks like a secret. */
  values?: Record<string, { path: string; planned: unknown; now: unknown; diff?: TextDiff }[]>;
  /** For each of them in sentences: what is different, how that came about as far as the app can tell, and what to do. */
  explained?: Record<string, Explained>;
  /** Deployed objects missing from the target after deploy. */
  missing: string[];
  /** Objects that were held back, aren't in the target, and are used by something this deployment wrote: by what. */
  needed?: Record<string, string[]>;
  /** Objects that were to be deleted and are still there. */
  notDeleted?: string[];
  /** Objects the deployment didn't touch that changed in the target since planning (someone else's change). */
  otherChanges: string[];
  /** Connector rules SailPoint still holds for an approval: not in the target yet, which is no fault. */
  waiting?: string[];
}

export interface WatchState {
  dueAt: string;
  status: 'scheduled' | 'passed' | 'failed' | 'error';
  checkedAt?: string;
  newlyFailingSources?: SourceCheck[];
  driftedIdentities?: Record<string, string[]>;
  error?: string;
}

export interface VerifyResult {
  at: string;
  passed: boolean;
  sourcesAfter: SourceCheck[];
  newlyFailingSources: SourceCheck[];
  /** New sources created without their secrets: their connection test fails until someone enters them in SailPoint. */
  waitingForSecrets?: SourceCheck[];
  expectedChanges: Record<string, string[]>;
  unexpectedChanges: Record<string, string[]>;
  /** Test identities whose planned new values SailPoint has not applied yet. */
  notYet?: string[];
  configCheck?: ConfigCheck;
  /** The checks of Settings, "Your own checks after a deploy". */
  ownChecks?: SmokeResult[];
  /** What the checks said to do on failure, and what was done. */
  onFailure?: Checks['on_verify_failure'];
  rollback?: RollbackRecord;
  watch?: WatchState;
  /** An automatic rollback that had to wait for the tenant's deploy allowance: when it can start, and why. */
  rollbackWaiting?: rl.RateLimitWait['record'];
}

/** The checks a run uses: what was recorded in its plan, or the policy's defaults for older runs. */
export const checksOf = (p: Plan, policy: Policy): Checks => p.checks ?? policyChecks(policy);

/** Exports the target again and compares the deployed objects with the plan. */
/** Objects held back by the deploy and not deployed since. */
export function stillHeld(run: Run): HeldBack[] {
  return (run.load<DeployRecord | null>('deploy.json', null)?.heldBack ?? []).filter((h) => !h.deployedAt);
}

/**
 * Deploys what the first deploy held back, under the same approval: only if each held-back object is unchanged in
 * the sandbox since it was planned, and the target is as it was planned. SailPoint may still refuse it; then it
 * stays held back.
 */
export async function deployHeldBack(run: Run, target: IscClient, source: IscClient | null, actor: string, say: (s: string) => void = () => undefined,
  policy?: Policy): Promise<{ deployed: string[]; stillHeld: HeldBack[] }> {
  const record = run.load<DeployRecord>('deploy.json');
  const held = stillHeld(run);
  if (!held.length) throw new IscError('Nothing is held back.');
  if (run.has('rollback.json')) throw new IscError('This deployment was rolled back. Plan again instead.');
  if (record.method && record.method !== 'auto') throw new IscError('Held-back objects can only be deployed again on the default route. Roll back, then plan again without them.');
  const bundle = run.load<ExportDoc>('bundle.json');
  const keys = held.map((h) => h.key);
  const items = bundle.objects.filter((it) => keys.includes(keyOf(it)));
  const types = [...new Set(keys.map((k) => k.split('::')[0]))];
  const problems: string[] = [];
  if (source) {
    say(`Checking that the held-back objects are unchanged in ${source.tenantName}`);
    const planned = run.has('bundle-source.json') ? run.load<ExportDoc>('bundle-source.json') : bundle;
    // The sandbox knows each of them by its own name.
    const there = new Map(items.map((it) => [keyOf(it), it.was ?? keyOf(it)])), own = [...there.values()];
    const now0 = await exportConfig(source, types, `iscdm held-back check ${run.id}`, undefined, undefined, own);
    const a = normalize({ ...planned, objects: planned.objects.filter((it) => own.includes(keyOf(it))) }, planned.objects, now0.objects);
    const b = normalize({ ...now0, objects: now0.objects.filter((it) => own.includes(keyOf(it))) }, now0.objects);
    for (const k of keys.map((x) => there.get(x) ?? x)) {
      const x = Object.entries(a).find(([kk]) => kk.toLowerCase() === k.toLowerCase())?.[1];
      const y = Object.entries(b).find(([kk]) => kk.toLowerCase() === k.toLowerCase())?.[1];
      if (!y) problems.push(`${k} is no longer in ${source.tenantName}.`);
      else if (canonicalHash(x) !== canonicalHash(y)) problems.push(`${k} was changed in ${source.tenantName} after the plan.`);
    }
  }
  say(`Checking that ${target.tenantName} hasn't changed since the plan`);
  const current = await exportConfig(target, [...new Set(['SOURCE', 'IDENTITY_PROFILE', ...typesNeeded(items), ...types])], `iscdm held-back ${run.id}`, undefined, undefined, keys);
  problems.push(...targetChanges(target.tenantName, run.load<ExportDoc>('target-before.json'), current, keys, new Set()));
  if (problems.length) {
    run.audit('held-back-refused', actor, { problems });
    throw new IscError(`The held-back objects weren't deployed:\n  - ${problems.join('\n  - ')}\nPlan them again in a new deployment.`);
  }
  // Objects SailPoint's import refused are imported again, one job each; the others go through their own API.
  const viaImport = new Set(held.filter((h) => h.via === 'import').map((h) => h.key));
  const reimported: string[] = [];
  const refusedAgain: HeldBack[] = [];
  // What the others need goes first.
  const again = await prioritiesNow(run, target, items.filter((x) => viaImport.has(keyOf(x))), say, actor), all = again.map(keyOf);
  const depth = (it: SpItem, seen: string[] = []): number => {
    const up = refsTo(it).filter((k) => all.includes(k) && !seen.includes(k));
    return up.length ? 1 + Math.max(...up.map((k) => depth(again.find((x) => keyOf(x) === k)!, [...seen, keyOf(it)]))) : 0;
  };
  for (const it of again.map((x) => ({ x, d: depth(x) })).sort((a, b) => a.d - b.d).map((y) => y.x).slice(0, MAX_PART_IMPORTS)) {
    const because = needing([it], refusedAgain.map((h) => h.key)).get(keyOf(it));
    if (because) { refusedAgain.push({ key: keyOf(it), via: 'import', reason: `It needs ${because}, which was held back.`, because }); continue; }
    say(`Importing ${keyOf(it)} again`);
    const res = await importConfig(target, { ...bundle, objects: [it] }, { name: `iscdm-${run.id}-held` });
    if (res.status === 'COMPLETE' && !res.errors.length) reimported.push(keyOf(it));
    else refusedAgain.push({ key: keyOf(it), via: 'import', reason: `SailPoint's import refused it${res.errors.length ? `: ${res.errors.map((m) => m.text).join(' ').slice(0, 400)}` : ` (the import ended with ${res.status}).`}` });
  }
  const rest = items.filter((x) => !viaImport.has(keyOf(x)));
  // What was just imported is in the target now, and the others may refer to it.
  const latest = rest.length && reimported.length ? await exportConfig(target, [...new Set(['SOURCE', 'IDENTITY_PROFILE', ...typesNeeded(items), ...types])], `iscdm held-back ${run.id}`, undefined, undefined, keys) : current;
  // Written by the same rules as in the deploy: a workflow is switched off first and keeps its own secrets, a source is updated in parts.
  if (policy) configureExtras(policy);
  const handlers = policy ? deployHandlers({
    run, target, source, policy, dataDir: dataDirOfRun(run), bundle, before: run.load<ExportDoc>('target-before.json'), inputs: deployInputsOf(run.id), rollback: false,
    audit: (event, data) => run.audit(event, actor, data),
  }) : undefined;
  const out = rest.length ? await applyObjects(target, asWritten(rest, latest.objects, policy?.extras.never_copy ?? {}, dataDirOfRun(run)), latest, source, say, {
    holdBack: holdBackReason, heldBefore: refusedAgain, matched: run.load<string[]>('matched-ids.json', []), ...(handlers ? { handlers } : {}),
  }) : { changes: [], heldBack: [] as HeldBack[], error: undefined as string | undefined };
  const at = now();
  const deployed = [...reimported, ...out.changes.map((c) => c.key)];
  record.objects = [...(record.objects ?? []), ...out.changes];
  record.imported = [...(record.imported ?? []), ...reimported];
  const stillOut = [...refusedAgain, ...out.heldBack];
  record.heldBack = (record.heldBack ?? []).map((h) => (deployed.includes(h.key) ? { ...h, deployedAt: at } : h.deployedAt ? h : { ...(stillOut.find((x) => x.key === h.key) ?? h), triedAgainAt: at }));
  if (deployed.length) record.lookAgain = [...new Set([...(record.lookAgain ?? []), ...deployed])];
  run.save('deploy.json', record);
  run.audit(deployed.length ? 'held-back-deployed' : 'held-back-still-refused', actor, { deployed, stillHeld: stillOut.map((h) => h.key), error: out.error ?? null });
  if (out.error) throw new IscError(`${out.error}${deployed.length ? `\nDeployed: ${deployed.join(', ')}.` : ''}`);
  return { deployed, stillHeld: stillHeld(run) };
}

/** Objects that other deployments here wrote to, or put back in, the same tenant since a plan was made: known changes, nobody has to look into them. */
function deployedMeanwhile(run: Run, tenant: string, since: string): Set<string> {
  const out = new Set<string>();
  const all = dirname(run.dir), from = Date.parse(since);
  for (const d of existsSync(all) ? readdirSync(all) : []) {
    if (join(all, d) === run.dir) continue;
    try {
      const other = new Run(join(all, d));
      if (!other.has('deploy.json') && !other.has('deploy-journal.json')) continue;
      const q = other.load<Plan>('plan.json');
      if (!sameTenant(q.target, tenant)) continue;
      const wrote = ['deploy.json', 'deploy-journal.json', 'rollback.json', 'rollback-parts.json'].some((f) => other.has(f) && statSync(join(other.dir, f)).mtimeMs >= from);
      if (wrote) for (const k of [...q.adds, ...Object.keys(q.modifies)]) {
        out.add(k.replace(/^DELETE::/, '').toLowerCase());
        // Its logo has a new address in the branding.
        if (k.startsWith('BRANDING_LOGO::')) out.add(`branding_config::${k.slice('BRANDING_LOGO::'.length).split(' / ')[0]}`.toLowerCase());
      }
    } catch { /* one that can't be read says nothing */ }
  }
  return out;
}

/**
 * Changes of others that this plan would undo: the last deployment that wrote the same field found there what this one writes now. That
 * happens when somebody works from an older copy, a branch without a colleague's change for example.
 */
export function takesBack(run: Run, tenant: string, modifies: Plan['modifies']): Caution[] {
  const all = dirname(run.dir), keys = Object.keys(modifies);
  if (!keys.length || !existsSync(all)) return [];
  const last = new Map<string, { at: string; ticket: string; by: string; before: unknown; after: unknown }>();
  for (const d of readdirSync(all)) {
    if (join(all, d) === run.dir) continue;
    try {
      const other = new Run(join(all, d));
      if (!other.has('deploy.json') || other.has('rollback.json')) continue;
      const q = planLeft(other);
      if (!sameTenant(q.target, tenant) || !keys.some((k) => q.modifies[k])) continue;
      const at = other.load<DeployRecord>('deploy.json').at;
      for (const k of keys) for (const c of q.modifies[k] ?? []) {
        const id = `${k}|${c.path}`, had = last.get(id);
        if (!had || had.at < at) last.set(id, { at, ticket: q.ticket || other.id, by: q.author, before: c.target, after: c.bundle });
      }
    } catch { /* one that can't be read says nothing */ }
  }
  const same = (a: unknown, b: unknown) => stable(a ?? null) === stable(b ?? null);
  return keys.flatMap((k) => {
    const by = new Map<string, { at: string; by: string; paths: string[] }>();
    for (const c of modifies[k]) {
      const was = last.get(`${k}|${c.path}`);
      if (!was || !same(was.before, c.bundle) || !same(was.after, c.target)) continue;
      const g = by.get(was.ticket) ?? { at: was.at, by: was.by, paths: [] };
      g.paths.push(c.path); by.set(was.ticket, g);
    }
    return [...by].map(([ticket, g]) => ({ id: `takes-back:${k}:${ticket}`, key: k,
      text: `${k}: this takes back what ${ticket} (by ${g.by}) deployed at ${g.at.slice(0, 16).replace('T', ' ')} UTC: ${fieldList(g.paths)}. If that isn't meant, bring that change into yours and plan again.` }));
  });
}

/** Kinds where a value nobody planned can give or take somebody's access: always looked at by a person. */
const GIVES_ACCESS = new Set(['ROLE', 'ACCESS_PROFILE', 'SOD_POLICY', 'LIFECYCLE_STATE', 'IDENTITY_PROFILE', 'GOVERNANCE_GROUP', 'ACCESS_REQUEST_CONFIG']);

export async function configCheck(run: Run, target: IscClient, policy?: Policy): Promise<ConfigCheck> {
  const p = planLeft(run);
  const bundle = withPriorities(run, run.load<ExportDoc>('bundle.json'));
  const before = run.load<ExportDoc>('target-before.json');
  // The kinds the target had, and those this deployment brought to it for the first time.
  const types = [...new Set([...before.objects, ...bundle.objects].map((x) => keyOf(x).split('::')[0]))].filter((t) => !PSEUDO_TYPES.has(t)).sort();
  const after = await exportConfig(target, types, `iscdm config check ${run.id}`, undefined, undefined,
    // What the rollback point holds of other sources (a plan of an earlier version) is read again as well.
    [...bundle.objects.map(keyOf), ...before.objects.map(keyOf).filter((k) => !k.startsWith('SOURCE::'))]);
  // What it deleted itself is gone; anything else the export lacks is looked for. What it wrote is read a second time.
  const own = new Set([...p.adds, ...Object.keys(p.modifies)].map((k) => k.toLowerCase()));
  const lacks = (list: ExportDoc): string[] => { const has = new Set(list.objects.map((x) => keyOf(x).toLowerCase())); return bundle.objects.map(keyOf).filter((k) => !PSEUDO_TYPES.has(k.split('::')[0]) && own.has(k.toLowerCase()) && !has.has(k.toLowerCase())); };
  const unseen = new Set(lacks(after).map((k) => k.toLowerCase()));
  if (unseen.size && run.has('deploy.json')) {
    const second = await exportConfig(target, types, `iscdm config check again ${run.id}`, undefined, undefined, [...bundle.objects.map(keyOf)]);
    after.objects.push(...second.objects.filter((x) => unseen.has(keyOf(x).toLowerCase())));
  }
  after.objects.push(...await leftOut(target, before.objects, after.objects, (k) => own.has(k.toLowerCase()) || own.has(`delete::${k.toLowerCase()}`)));
  if (lacks(after).length) {
    const made = (run.load<DeployJournal | null>('deploy-journal.json', null)?.written ?? []).filter((w) => w.action === 'created') as { key: string; id?: string }[];
    after.objects.push(...await justMade(target, bundle.objects, after.objects, before.objects, made));
  }
  // As it was right after the deploy: checks run again later leave it, so a rollback still sees what was changed since.
  if (!run.has('target-after.json')) run.save('target-after.json', after);
  // Which object of the sandbox became which one here, by their ids: still the same two when somebody renames one.
  if (run.has('deploy.json') && !run.has('rollback.json') && !p.fromTarget) rememberPairs(dataDirOfRun(run), target.tenantName, pairsOf({ ...bundle, objects: bundle.objects.filter((x) => own.has(keyOf(x).toLowerCase()) || !!x.was) }, after, new Date().toISOString()));
  const late = run.load<DeployRecord | null>('deploy.json', null);
  if (late?.lookAgain?.length) {
    const its = new Set(late.lookAgain.map((k) => k.toLowerCase())), is = (x: ExportDoc['objects'][number]) => its.has(keyOf(x).toLowerCase());
    const was = run.load<ExportDoc>('target-after.json');
    run.save('target-after.json', { ...was, objects: [...was.objects.filter((x) => !is(x)), ...after.objects.filter(is)] });
    delete late.lookAgain;
    run.save('deploy.json', late);
  }
  // Some tenants leave the cluster out of an export: read from the sources themselves.
  after.objects = await withClusters(target, bundle.objects, after.objects);
  const ruleStates = await checkRunRules(run, target, 'config check').catch(() => []);
  const waiting = ruleStates.filter((r) => r.state === 'waiting').map((r) => r.key);
  // Approved between the two reads: the rule is live now, and what was read before is its old code. It is read once more.
  const codeOf = (d: ExportDoc, k: string) => JSON.stringify((d.objects.find((x) => keyOf(x) === k)?.object as any)?.sourceCode?.script ?? null);
  const justLive = ruleStates.filter((r) => r.state === 'live' && own.has(r.key.toLowerCase()) && codeOf(after, r.key) !== codeOf(bundle, r.key)).map((r) => r.key);
  if (justLive.length) {
    const again = (await exportConfig(target, ['CONNECTOR_RULE'], `iscdm config check rules ${run.id}`, undefined, undefined, justLive)).objects.filter((x) => justLive.includes(keyOf(x)));
    const swap = (list: SpItem[]): SpItem[] => [...list.filter((x) => !again.some((y) => keyOf(y) === keyOf(x))), ...again];
    after.objects = swap(after.objects);
    const was = run.load<ExportDoc>('target-after.json');
    run.save('target-after.json', { ...was, objects: swap(was.objects) });
  }
  const held = new Set([...stillHeld(run).map((h) => h.key), ...waiting]);
  // Held-back objects weren't written: they are neither expected to match the bundle nor counted as other changes.
  const touched = new Set([...p.adds, ...Object.keys(p.modifies)].filter((k) => !held.has(k)));
  const pick = (d: ExportDoc, inSet: boolean): ExportDoc => ({ ...d, objects: d.objects.filter((o) => touched.has(keyOf(o)) === inSet) });
  // A service desk integration was written with the ids the sources have in the target.
  const desks = { ...idByName(before, 'SOURCE'), ...idByName(after, 'SOURCE') };
  const expected = pick(bundle, true).objects.map((it) => (keyOf(it).startsWith('SERVICE_DESK_INTEGRATION::') ? withSourceIdsOf(it, desks) : it));
  const seen = pick(after, true);
  // An address the target keeps as its own holds the target's ids: both sides know them, or the same value reads as two.
  // What was renamed meanwhile, or is shown under its old name for a while, is the same thing: the names are those of both readings of the tenant.
  const all = [...bundle.objects, ...after.objects], ofTenant = [...after.objects, ...before.objects];
  const against = (tenant: SpItem[]) => compareForDeploy(normalize({ ...bundle, objects: apart(asWritten(expected, after.objects, policy?.extras.never_copy ?? {}, dataDirOfRun(run)), sameNames(run)) }, all, tenant), normalize({ ...seen, objects: apart(seen.objects, sameNames(run)) }, after.objects, tenant));
  let mine = against(ofTenant);
  // A person whose name changed: SailPoint shows the old one beside the id for a while, and people are in no export. The tenant is asked who it is.
  const names = new Set(Object.values(mine.changed).flat().filter((c) => /(?:^|[.])name$/i.test(c.path) && typeof c.right === 'string').map((c) => String(c.right).toLowerCase()));
  if (names.size) { const people = await peopleBehind(target, after.objects, names).catch(() => []); if (people.length) mine = against([...people, ...ofTenant]); }
  // A workflow keeps the target's own secret where the sandbox has its own: another reference is what was meant.
  const secret = (v: unknown) => typeof v === 'string' && v.startsWith('$.secrets.');
  // One that is still to be entered by hand is listed as such, and is no difference.
  const toEnter = new Set((p.coverage?.workflows ?? []).filter((w) => w.enterAfter.length).map((w) => w.key));
  for (const [k, ch] of Object.entries(mine.changed)) {
    if (!k.startsWith('WORKFLOW::')) continue;
    const own = ch.filter((c) => !(secret(c.left) && (secret(c.right) || (toEnter.has(k) && (c.right ?? '') === ''))));
    if (own.length) mine.changed[k] = own; else delete mine.changed[k];
  }
  // Where an identity attribute gets its value from is no part of a deployment: SailPoint writes it itself when a profile comes, changes or goes.
  for (const [k, ch] of Object.entries(mine.changed)) {
    if (!k.startsWith('IDENTITY_OBJECT_CONFIG::')) continue;
    const own = ch.filter((c) => !MAPPED_FROM.test(c.path));
    if (own.length) mine.changed[k] = own; else delete mine.changed[k];
  }
  // SailPoint's export leaves access profiles that are switched off out of a lifecycle state, though the state has them.
  const off = new Set(after.objects.filter((x) => x.self?.type === 'ACCESS_PROFILE' && (x.object as any)?.enabled === false).map(keyOf));
  for (const [k, ch] of Object.entries(mine.changed)) {
    if (!k.startsWith('LIFECYCLE_STATE::')) continue;
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    const own = ch.filter((c) => !(c.path === 'accessProfileIds' && JSON.stringify(list(c.left).filter((x) => !off.has(x)).sort()) === JSON.stringify(list(c.right).sort())));
    if (own.length) mine.changed[k] = own; else delete mine.changed[k];
  }
  // Attributes SailPoint refused to take out of a schema are said in the deployment's activity, and are no fault of it.
  for (const e of run.events().filter((x) => x.event === 'schema-attributes-kept') as any[]) {
    const left = mine.changed[e.key]?.filter((c) => !(e.fields ?? []).some((f: string) => c.path === f || c.path.startsWith(`${f}.`)));
    if (left?.length) mine.changed[e.key] = left; else delete mine.changed[e.key];
  }
  // A workflow the deploy left off on purpose is on in the plan only.
  for (const e of run.events().filter((x) => x.event === 'workflow-left-off') as any[]) {
    const left = mine.changed[e.key]?.filter((c) => c.path !== 'enabled');
    if (left?.length) mine.changed[e.key] = left; else delete mine.changed[e.key];
  }
  const notHeld = (d: ExportDoc): ExportDoc => ({ ...d, objects: d.objects.filter((o) => !held.has(keyOf(o))) });
  // SailPoint gives a new source change detection and classification of its own, and a new profile its first states.
  const deleted = new Set(p.adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice('DELETE::'.length).toLowerCase()));
  const byOthers = deployedMeanwhile(run, target.tenantName, p.created);
  // What this deployment and others deployed meanwhile created or deleted, with what belongs to it.
  const written = [...[...touched].map((k) => k.replace(/^DELETE::/, '')), ...byOthers], madeOrGone = [...p.adds.map((k) => k.replace(/^DELETE::/, '')), ...byOthers];
  const profiles = written.some((t) => /^identity_profile::/i.test(t));
  const cameWith = (k: string): boolean => cameWithNew(k, madeOrGone) || deleted.has(k.toLowerCase())
    // A logo the deployment uploaded has a new address in its branding.
    || (k.startsWith('BRANDING_CONFIG::') && [...touched].some((t) => t.startsWith(`BRANDING_LOGO::${k.slice('BRANDING_CONFIG::'.length)} / `)))
    // A profile's mappings are listed as sources of the identity attributes too, and its source names it: SailPoint writes both itself.
    || (profiles && k === 'IDENTITY_OBJECT_CONFIG::Identity' && !!others.changed[k]?.every((c) => /attributeSources/.test(c.path)))
    || (profiles && k.startsWith('SOURCE::') && !!others.changed[k]?.every((c) => PROFILE_FIELDS.some((f) => c.path.endsWith(f))));
  // Both states know the same names: the two readings hold other types of objects, and an id named in one of them only would look like a change.
  const both = [...after.objects, ...before.objects];
  // SailPoint keeps the old name of a renamed object in some policies for a while. They refer to it by its id, so it is no change.
  const now0 = p.rename ? asRenamed(after, p.rename) : after;
  const others = compare(normalize(notHeld(pick(now0, false)), both), normalize(notHeld(pick(before, false)), both));
  // SailPoint takes an object that names one that isn't there. Written, it would fail only when somebody uses it.
  const needed: Record<string, string[]> = {}, there = new Set(after.objects.map((x) => keyOf(x).toLowerCase()));
  if (held.size) {
    for (const it of bundle.objects.filter((x) => touched.has(keyOf(x)))) {
      const refs: Ref[] = [];
      collectRefs(keyOf(it), it.object ?? {}, '', refs);
      for (const r of refs) {
        const k = (EXPORT_REF_TYPES[r.type] ?? []).map((t) => `${t}::${r.name}`).find((x) => held.has(x) && !waiting.includes(x) && !there.has(x.toLowerCase()));
        if (k && !needed[k]?.includes(keyOf(it))) (needed[k] ??= []).push(keyOf(it));
      }
    }
  }
  const writtenAt = [...run.events()].reverse().find((e) => e.event === 'deployed')?.at ?? run.load<{ at?: string } | null>('deploy.json', null)?.at;
  const why = new Map(Object.entries(mine.changed).map(([k, ch]) => [k, explainDifference(ch, { tenant: target.tenantName, show: shortValue, wroteAt: writtenAt, modified: lastChanged(after, k) })]));
  // What SailPoint filled in by itself is told and is no failure, except where it could give somebody access.
  const filled = [...why].filter(([k, x]) => x.filledIn && !GIVES_ACCESS.has(k.split('::')[0])), differ = Object.entries(mine.changed).filter(([k]) => !filled.some(([f]) => f === k));
  return {
    mismatched: Object.fromEntries(differ.map(([k, ch]) => [k, ch.map((c) => c.path)])),
    ...(filled.length ? { filledIn: Object.fromEntries(filled.map(([k, x]) => [k, x.what])) } : {}),
    ...(differ.length ? { values: Object.fromEntries(differ.map(([k, ch]) => [k, ch.slice(0, 50).map((c) => { const planned = shortValue(c.path, c.left), now = shortValue(c.path, c.right), diff = planned === '(not shown)' || now === '(not shown)' ? null : textDiff(shownValue(c.path, c.left), shownValue(c.path, c.right)); return { path: c.path, planned, now, ...(diff ? { diff } : {}) }; })])),
      explained: Object.fromEntries(differ.map(([k]) => [k, why.get(k)!])) } : {}),
    // Files and logos are in no export, so they can't be missing from one.
    missing: [...mine.onlyLeft.filter((k) => !PSEUDO_TYPES.has(k.split('::')[0])), ...Object.keys(needed)],
    ...(Object.keys(needed).length ? { needed } : {}),
    ...(run.has('deploy.json') && [...deleted].some((k) => after.objects.some((x) => keyOf(x).toLowerCase() === k)) ? { notDeleted: after.objects.map(keyOf).filter((k) => deleted.has(k.toLowerCase())) } : {}),
    otherChanges: [...others.onlyLeft, ...others.onlyRight, ...Object.keys(others.changed)].filter((k) => !cameWith(k) && !byOthers.has(k.toLowerCase())).sort(),
    ...(waiting.length ? { waiting } : {}),
  };
}

/**
 * Sources failing after a deploy that count against it: one that worked before, and one this deploy created or
 * changed that wasn't already failing. A new source whose secrets were left to enter in SailPoint is expected to
 * fail its connection test until they are in, so it is listed apart instead of failing the deploy.
 */
export function failingSources(run: Run, p: Plan, after: SourceCheck[]): { failing: SourceCheck[]; waitingForSecrets: SourceCheck[] } {
  const inDeploy = new Set([...p.adds, ...Object.keys(p.modifies)].filter((k) => k.startsWith('SOURCE::')).map((k) => k.slice('SOURCE::'.length)));
  const supplied = new Set(run.events().filter((e) => e.event === 'secret-supplied').map((e: any) => `${e.key}|${e.field}`));
  const waiting = new Set((p.coverage?.secrets ?? []).filter((x) => x.state === 'enter' && !supplied.has(`${x.key}|${x.field}`)).map((x) => x.key));
  const failing: SourceCheck[] = [];
  const waitingForSecrets: SourceCheck[] = [];
  for (const s of after) {
    if (s.ok) continue;
    const before = p.sourcesBefore.find((b) => b.name === s.name);
    if (before?.ok) failing.push(s);
    else if (!before && inDeploy.has(s.name)) (waiting.has(`SOURCE::${s.name}`) && p.adds.includes(`SOURCE::${s.name}`) ? waitingForSecrets : failing).push(s);
  }
  return { failing, waitingForSecrets };
}

export async function verify(run: Run, target: IscClient, policy: Policy, actor: string, waitSeconds?: number, again = false): Promise<VerifyResult> {
  const p = run.load<Plan>('plan.json');
  // Asked for by a person later on: it says what it finds, and never rolls back by itself.
  const checks: Checks = again ? { ...checksOf(p, policy), on_verify_failure: 'report' } : checksOf(p, policy);
  const wait = waitSeconds ?? checks.verify_wait_seconds;
  const before = run.load<Snapshot>('canaries-before.json', {});
  const ids = Object.keys(before);
  const scope = p.sourceCheckScope ?? 'all';
  const sourcesAfter = scope === 'none' ? [] : await checkSources(target, scope === 'all' ? undefined : scope, 6, checks.source_check_depth === 'deep');
  const { failing: newlyFailing, waitingForSecrets } = failingSources(run, p, sourcesAfter);
  if (ids.length) {
    for (let i = 0; i < ids.length; i += 250) await processIdentities(target, ids.slice(i, i + 250));
    await sleep(wait);
  }
  const after = ids.length ? await snapshotIdentities(target, ids) : {};
  run.save('canaries-after.json', after);
  const cls = classify(before, after, p.impact.expected ?? {}), waits = notYet(before, after, p.impact.expected ?? {});
  let cfg = checks.config_check_after_deploy ? await configCheck(run, target, policy) : undefined;
  // A field this deployment empties and SailPoint kept filled is a difference, also without the full check.
  for (const c of run.load<DeployRecord | null>('deploy.json', null)?.objects ?? []) {
    if (!c.notCleared?.length) continue;
    cfg = cfg ?? { mismatched: {}, missing: [], otherChanges: [] };
    cfg.mismatched[c.key] = [...new Set([...(cfg.mismatched[c.key] ?? []), ...c.notCleared])];
    // Said like every other difference: what, why and what to do.
    const told = cfg.explained?.[c.key];
    if (!told) (cfg.explained ??= {})[c.key] = { what: c.notCleared.map((f) => `${fieldWords(f).replace(/ \(.*$/, '')}: the plan leaves it empty, and ${target.tenantName} still has a value.`),
      why: 'SailPoint accepted the change but kept its own value. It does that with fields it does not allow to be empty.',
      todo: `Open the object in ${target.tenantName} and check the value. If it is right, set the same value in the sandbox or Git, and the next plan will match.` };
  }
  // What SailPoint lets nobody change stays as it made it, and is no fault of the deployment.
  for (const c of run.load<DeployRecord | null>('deploy.json', null)?.objects ?? []) {
    if (!c.kept?.length || !cfg) continue;
    // Read back under the name SailPoint gave it, it only looks as if it weren't there.
    if (c.kept.includes('name')) cfg.missing = cfg.missing.filter((k) => k !== c.key);
    if (!cfg.mismatched[c.key]) continue;
    const left = cfg.mismatched[c.key].filter((f) => !c.kept!.includes(f));
    if (left.length) cfg.mismatched[c.key] = left; else { delete cfg.mismatched[c.key]; delete cfg.values?.[c.key]; delete cfg.explained?.[c.key]; }
    run.audit('fields-kept', actor, { key: c.key, fields: c.kept, reason: 'SailPoint made this object itself and lets nobody change them' });
  }
  const cfgOk = !cfg || (cfg.missing.length === 0 && !cfg.notDeleted?.length && Object.keys(cfg.mismatched).length === 0);
  const own = await runSmoke(target, policy.smoke_checks, String(p.stage ?? ''));
  const passed = newlyFailing.length === 0 && Object.keys(cls.unexpected).length === 0 && cfgOk && own.every((x) => x.ok);
  const out: VerifyResult = {
    at: now(), passed, sourcesAfter, newlyFailingSources: newlyFailing,
    ...(waitingForSecrets.length ? { waitingForSecrets } : {}),
    expectedChanges: cls.expected, unexpectedChanges: cls.unexpected, ...(waits.length ? { notYet: waits } : {}), configCheck: cfg, ...(own.length ? { ownChecks: own } : {}),
    onFailure: passed ? undefined : checks.on_verify_failure,
  };
  if (passed && checks.watch_after_hours > 0) {
    out.watch = { dueAt: new Date(Date.now() + checks.watch_after_hours * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'), status: 'scheduled' };
    run.save('watch.json', out.watch);
  }
  run.save('verify.json', out);
  run.audit('verified', actor, {
    passed, unexpected: Object.keys(cls.unexpected).length, newlyFailing: newlyFailing.length,
    ...(own.length ? { ownChecksFailed: own.filter((x) => !x.ok).map((x) => x.name) } : {}),
    configMismatched: cfg ? Object.keys(cfg.mismatched).length + cfg.missing.length : null, otherChanges: cfg?.otherChanges.length ?? null,
    watchDue: out.watch?.dueAt ?? null,
  });
  if (!passed && checks.on_verify_failure !== 'report') {
    try {
      out.rollback = await rollback(run, target, actor, 'automatic: verify failed', undefined, {
        deleteAdded: checks.on_verify_failure === 'rollback_delete', method: policy.deploy_via, policy,
      });
    } catch (e) {
      if (!rl.isRateLimitWait(e)) throw e;
      // Recorded as a wait: the rollback can be started from the deployment once the allowance frees up.
      out.rollbackWaiting = e.record;
      run.audit('rollback-waiting', actor, { automatic: true, ...e.record });
    }
    run.save('verify.json', out);
  }
  return out;
}

/** Re-checks a verified deployment some hours later: its sources, and its test identities against the post-deploy state. */
export async function watch(run: Run, target: IscClient, policy: Policy, actor = 'watch'): Promise<WatchState> {
  const p = run.load<Plan>('plan.json');
  const checks = checksOf(p, policy);
  const st = run.load<WatchState>('watch.json');
  try {
    const scope = p.sourceCheckScope ?? 'all';
    const sources = scope === 'none' ? [] : await checkSources(target, scope === 'all' ? undefined : scope, 6, checks.source_check_depth === 'deep');
    const v = run.load<VerifyResult>('verify.json');
    const newly = sources.filter((s) => !s.ok && v.sourcesAfter.some((b) => b.name === s.name && b.ok));
    const after = run.load<Snapshot>('canaries-after.json', {});
    const ids = Object.keys(after);
    const nowSnap = ids.length ? await snapshotIdentities(target, ids) : {};
    run.save('canaries-watch.json', nowSnap);
    const drift = classify(after, nowSnap, {}).unexpected;
    Object.assign(st, { status: newly.length || Object.keys(drift).length ? 'failed' : 'passed', checkedAt: now(), newlyFailingSources: newly, driftedIdentities: drift });
  } catch (e) {
    Object.assign(st, { status: 'error', checkedAt: now(), error: (e as Error).message.slice(0, 300) });
  }
  run.save('watch.json', st);
  run.audit('watched', actor, { status: st.status, newlyFailing: st.newlyFailingSources?.length ?? 0, drifted: Object.keys(st.driftedIdentities ?? {}).length });
  return st;
}

export interface RollbackRecord {
  at: string;
  actor: string;
  reason: string;
  restored: string[];
  deploy: hub.Job | null;
  /** Objects the deployment added that were deleted again (only when asked). */
  deleted: string[];
  deleteFailed: CleanupResult['failed'];
  /** Some deletes wait for the tenant's allowance: from when they can go on. */
  deleteWaitsUntil?: string;
  manualCleanup: string[];
  /** What could not be put back as it was, and why (a replaced connector file). */
  notPutBack?: { key: string; reason: string; fields?: string[] }[];
  /** Connector rules this deployment added or changed that never were live: SailPoint still holds the requests, which only an admin there can reject. */
  requestsWaiting?: string[];
  /** Connector rules that waited for an approval, and whose request the app cancelled. */
  requestsCancelled?: string[];
  /** Connector rules whose earlier version SailPoint holds for an approval: until then the deployed one stays live. */
  restoreWaiting?: string[];
}

/** What a rollback did. Records of earlier versions listed a rule that was still waiting as one that couldn't be deleted. */
export function rollbackOf(run: Run): RollbackRecord | null {
  const r = run.load<RollbackRecord | null>('rollback.json', null);
  if (!r) return null;
  const waiting = (r.deleteFailed ?? []).filter((f) => f.key.startsWith('CONNECTOR_RULE::') && /still waits for approval/.test(f.reason)).map((f) => f.key);
  if (!waiting.length) return r;
  return { ...r, requestsWaiting: [...new Set([...(r.requestsWaiting ?? []), ...waiting])], deleteFailed: r.deleteFailed.filter((f) => !waiting.includes(f.key)), manualCleanup: r.manualCleanup.filter((k) => !waiting.includes(k)) };
}

/** After a rollback: asks SailPoint again about rules whose requests it still held. One approved meanwhile is in the tenant and has to be deleted. */
export async function checkRequestsWaiting(run: Run, target: IscClient, actor: string): Promise<RollbackRecord> {
  const rec = rollbackOf(run);
  if (!rec) throw new IscError("This deployment hasn't been rolled back.");
  const asked = rec.requestsWaiting ?? [], states = await checkRunRules(run, target, actor);
  const cancelled = await cancelRequests(run, target, actor, states.filter((r) => asked.includes(r.key)), rec.reason);
  const now = new Map(states.map((r) => [r.key, cancelled.includes(r.key) ? 'refused' : r.state]));
  const p = run.load<Plan>('plan.json');
  const live = asked.filter((k) => now.get(k) === 'live');
  const restoring = rec.restoreWaiting ?? [];
  // A change approved after the rollback is live now, unless what is there is what was there before.
  const code = new Map<string, unknown>();
  if (live.some((k) => !p.adds.includes(k))) for (const r of await listNamed<any>(target, 'List connector rules', 'connector_rules')) code.set(`CONNECTOR_RULE::${r.name}`, r.sourceCode?.script ?? null);
  const earlier = new Map(run.load<ExportDoc>('target-before.json').objects.map((o) => [keyOf(o), (o.object as any)?.sourceCode?.script ?? null]));
  const changedAfter = live.filter((k) => !p.adds.includes(k) && code.get(k) !== earlier.get(k));
  const refused = restoring.filter((k) => now.get(k) === 'refused');
  const notPutBack = [...(rec.notPutBack ?? []),
    ...changedAfter.map((key) => ({ key, reason: "SailPoint's request for this change was approved after the rollback, so the change is live now. Put the earlier version back with a new deployment." })),
    ...refused.map((key) => ({ key, reason: "The earlier version was refused in SailPoint, so the deployed one is still live. Put it back with a new deployment." }))];
  const next: RollbackRecord = {
    ...rec, ...(cancelled.length ? { requestsCancelled: [...new Set([...(rec.requestsCancelled ?? []), ...cancelled])] } : {}), requestsWaiting: asked.filter((k) => now.get(k) === 'waiting'), restoreWaiting: restoring.filter((k) => ['waiting', 'missing'].includes(now.get(k) ?? 'missing')),
    manualCleanup: [...new Set([...rec.manualCleanup, ...live.filter((k) => p.adds.includes(k))])], ...(notPutBack.length ? { notPutBack } : {}),
  };
  run.save('rollback.json', next);
  return next;
}

export interface RollbackOptions {
  /** Also delete the objects this deployment added (Configuration Hub can't). */
  deleteAdded?: boolean;
  /** Where to say what it is doing or waiting for. */
  say?: (s: string) => void;
  /** Settings, for restoring objects the app writes itself. */
  policy?: Policy;
  /** Only these objects of the deployment; the rest stays as it was deployed. Without it, everything that is left. */
  only?: string[];
  /** How to restore changed objects; defaults to the route the deploy used. */
  method?: 'auto' | 'spconfig' | 'confighub';
}

/** A rollback under way, or one that was cut off: the app closed, the computer switched off, the network gone. */
const ROLLING = 'rolling-back.json';
export const rollbackCutOff = (run: Run): { at: string; actor: string; only?: string[] } | null => (run.has('rollback.json') ? null : run.load<{ at: string; actor: string; only?: string[] } | null>(ROLLING, null));

/** Whether these objects can be rolled back on their own: the ones that go, with the parts of each, or undefined when that is all there is. */
export function checkPart(run: Run, wanted: string[], deleteAdded: boolean): string[] | undefined {
  const p = planLeft(run), there = new Set(keysOf(p).map((k) => k.toLowerCase())), unknown = wanted.filter((k) => !there.has(k.toLowerCase()));
  if (!wanted.length) throw new IscError('Choose at least one object to roll back.');
  if (run.load<Plan>('plan.json').rename) throw new IscError('A new name is rolled back with everything that uses it. Roll back the whole deployment.');
  if (unknown.length) throw new IscError(`This deployment has no object ${unknown.slice(0, 5).join(', ')}, or it was rolled back already.`);
  if (run.load<DeployRecord | null>('deploy.json', null)?.deploy.status !== 'COMPLETE') throw new IscError('Only a finished deployment can be rolled back in parts. Roll back all of it, or resume it first.');
  const only = withParts(p, wanted), isNew = p.adds.filter((k) => only.includes(k) && !k.startsWith('DELETE::'));
  if (isNew.length && !deleteAdded) throw new IscError(`${isNew.length === 1 ? `${isNew[0]} is new, so rolling it back deletes it` : `${isNew.length} of these objects are new, so rolling them back deletes them`}. Confirm that first (--delete-added on the command line).`);
  const needed = stillNeeded(p, run.load<ExportDoc>('bundle.json'), only);
  if (needed.length) {
    throw new IscError(`${needed.slice(0, 5).map((n) => `${n.key} can't be deleted while ${n.by.slice(0, 3).join(', ')}${n.by.length > 3 ? ` and ${n.by.length - 3} more` : ''} of this deployment ${n.by.length === 1 ? 'uses' : 'use'} it.`).join(' ')} Choose both, or keep both.`);
  }
  return only.length === there.size && !rollbackParts(run).length ? undefined : only;
}

export async function rollback(run: Run, target: IscClient, actor: string, reason = '', draftId?: string, o: RollbackOptions = {}): Promise<RollbackRecord> {
  const before = rollbackCutOff(run), touch = { wrote: !!before };
  if (o.only) o = { ...o, only: checkPart(run, o.only, o.deleteAdded === true) };
  try {
    const rec = await rollbackNow(run, target, actor, reason, draftId, o, touch, () => { if (!run.load(ROLLING, null)) run.save(ROLLING, { at: now(), actor, ...(o.only ? { only: o.only } : {}) }); });
    const why = o.only ? null : await nameBack(run, target, actor, dataDirOfRun(run), o.say);
    if (why) { const p = run.load<Plan>('plan.json'); rec.notPutBack = [...(rec.notPutBack ?? []), { key: `${p.rename!.type}::${p.rename!.to}`, reason: why, fields: ['name'] }]; run.save('rollback.json', rec); }
    if (run.has(ROLLING)) run.save(ROLLING, null);
    return rec;
  } catch (e) {
    // Refused before anything was written: it stands as it was deployed.
    if (!touch.wrote && run.has(ROLLING)) run.save(ROLLING, null);
    throw e;
  }
}

async function rollbackNow(run: Run, target: IscClient, actor: string, reason: string, draftId: string | undefined, o: RollbackOptions,
  touch: { wrote: boolean }, writing: () => void): Promise<RollbackRecord> {
  if (o.policy) configureExtras(o.policy);
  // What an earlier rollback of some objects took back is done with; of the rest, all or only the chosen ones.
  const chosen = o.only ? new Set(o.only.map((k) => k.toLowerCase())) : null, left = planLeft(run);
  const p = chosen ? planOf(left, (k) => chosen.has(k.toLowerCase())) : left;
  const inIt = new Set(keysOf(p).map((k) => k.toLowerCase())), whole = !chosen && !rollbackParts(run).length;
  const within = (key: string) => whole || inIt.has(key.toLowerCase());
  const snapshot = run.load<ExportDoc>('target-before.json');
  const touched = new Set([...p.adds, ...Object.keys(p.modifies)]);
  // Objects a planned delete removed: created again from the saved copy.
  const deletedKeys = new Set(p.adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice('DELETE::'.length).toLowerCase()));
  // A changed connector rule that SailPoint still holds, or refused, never went live: the earlier one is still there, and
  // SailPoint takes no second change while one waits.
  const rulesBefore = (await checkRunRules(run, target, actor).catch(() => [])).filter((r) => within(r.key));
  const requestsCancelled = await cancelRequests(run, target, actor, rulesBefore, reason);
  for (const r of rulesBefore) if (requestsCancelled.includes(r.key)) r.state = 'refused';
  const neverChanged = new Set(rulesBefore.filter((r) => r.key in p.modifies && ['waiting', 'refused'].includes(r.state)).map((r) => r.key));
  // Restore only what this deployment touched, so unrelated production changes made since aren't reverted.
  const all: ExportDoc = { ...snapshot, objects: snapshot.objects.filter((o) => !neverChanged.has(keyOf(o)) && (touched.has(keyOf(o)) || deletedKeys.has(keyOf(o).toLowerCase()))) };
  // Objects that can hold a secret, and types the app writes itself, are restored with the same rules as a deploy:
  // partial updates, never an import that carries a secret-holding list, the target's own workflow secrets.
  // What belonged to a retired source or profile went with it, and comes back with it.
  const retired = [...deletedKeys].map((k) => k.split('::')), of = (t: string) => retired.filter(([x]) => x === t).map(([, ...n]) => n.join('::'));
  const goneSources = new Set(of('source')), goneProfiles = of('identity_profile');
  for (const x of snapshot.objects) {
    const [type, ...n] = keyOf(x).toLowerCase().split('::'), name = n.join('::');
    const withSource = ['source_schedule', 'source_attr_sync', 'source_ncd', 'machine_classification', 'machine_subtype', 'machine_mapping'].includes(type) && [...goneSources].some((g) => name === g || name.startsWith(`${g} / `));
    if ((withSource || (type === 'lifecycle_state' && goneProfiles.some((g) => name.startsWith(`${g} / `)))) && !all.objects.includes(x)) all.objects.push(x);
  }
  const nobodyHad = new Set((run.load<Coverage | null>('coverage.json', null)?.deletes ?? []).filter((d) => d.effect?.startsWith('Nobody has it')).map((d) => d.key.toLowerCase()));
  const notWhole: { key: string; reason: string; fields?: string[] }[] = [];
  const entitled = (x: SpItem) => /"type":"ENTITLEMENT"/.test(JSON.stringify(x.object ?? {}));
  all.objects = all.objects.flatMap((x) => {
    const key = keyOf(x), low = key.toLowerCase(), type = key.split('::')[0];
    if (!deletedKeys.has(low)) return [x];
    if (type === 'SOURCE') notWhole.push({ key, reason: 'Created again from the saved copy. Its accounts, entitlements, passwords and uploaded files are in no copy: enter the passwords in SailPoint, upload the files, and aggregate it.' });
    if (type === 'ROLE' && !nobodyHad.has(low)) notWhole.push({ key, reason: 'Created again from the saved copy. People who had it by request or by hand don\'t get it back by themselves.' });
    if (type === 'IDENTITY_PROFILE') notWhole.push({ key, reason: 'Created again from the saved copy, without identities. They come with the next aggregation of its source.' });
    // An entitlement exists only after its source was aggregated again.
    if (!goneSources.size || !entitled(x)) return [x];
    const mine = String((x.object as any)?.source?.name ?? '').toLowerCase();
    if (type === 'ACCESS_PROFILE' && goneSources.has(mine)) {
      notWhole.push({ key, reason: 'Created again switched off and without its entitlements, because its source was deleted too. Aggregate the source, add the entitlements and switch it on.' });
      return [{ ...x, object: { ...x.object, entitlements: [], enabled: false } }];
    }
    if (type === 'ROLE') { notWhole.push({ key, reason: 'Created again without its own entitlements, because a source was deleted too. Aggregate the source and add them.' }); return [{ ...x, object: { ...x.object, entitlements: [] } }]; }
    if (type === 'SOD_POLICY') { notWhole.push({ key, fields: ['everything'], reason: 'Not created again: it names entitlements of a source that was deleted too. Aggregate the source and create the policy again.' }); return []; }
    return [x];
  });
  // Ids the saved copy holds are the target's own already, except those of what was deleted: it gets new ones.
  const goneIds = new Set(all.objects.filter((x) => deletedKeys.has(keyOf(x).toLowerCase())).map((x) => String(x.self?.id ?? '')));
  const ownIds = all.objects.flatMap((x) => plainIds(x).map((r) => r.id)).filter((id) => !goneIds.has(String(id)));
  const own = (k: string) => SECRET_TYPES_ROLLBACK.has(k.split('::')[0]) || !!EXTRA_TYPES[k.split('::')[0]];
  const ownItems = all.objects.filter((o) => own(keyOf(o)));
  const restore: ExportDoc = { ...all, objects: all.objects.filter((o) => !own(keyOf(o))) };
  let result: hub.Job | null = null;
  const method = draftId ? 'confighub' : (o.method ?? run.load<DeployRecord | null>('deploy.json', null)?.method ?? (run.has('deploy-journal.json') ? 'auto' : 'confighub'));
  // With hundreds of objects, people want to see how far it is.
  let soFar = 0;
  const putBackSoFar = () => { writing(); touch.wrote = true; soFar++; if (soFar % 25 === 0) o.say?.(`Put back ${soFar.toLocaleString('en-US')} of ${all.objects.length.toLocaleString('en-US')} objects`); };
  /** What SailPoint refused is written once more with the owner it has now, if it had another: people leave. The rest is said, and nothing else waits for it. */
  const refusedBack = async (held: HeldBack[], list: SpItem[], current: ExportDoc, handlers?: Parameters<typeof applyObjects>[5] extends infer T ? T extends { handlers?: infer H } ? H : never : never): Promise<void> => {
    for (const h of held) {
      const it = list.find((x) => keyOf(x) === h.key)!, now = current.objects.find((x) => keyOf(x).toLowerCase() === h.key.toLowerCase())?.object as any, was = it.object as any;
      const field = ['owner', 'ownerRef'].find((f) => was?.[f]?.name && now?.[f]?.name && String(was[f].name).toLowerCase() !== String(now[f].name).toLowerCase());
      if (field) {
        const again = await applyObjects(target, [{ ...it, object: { ...was, [field]: now[field] } } as SpItem], current, null, () => undefined, { ...(handlers ? { handlers } : {}), matched: [...ownIds, String(now[field].id ?? '')], alone: true, holdBack: notTakenBack, onWriting: writing, onWritten: putBackSoFar });
        if (again.error) throw new IscError(`Rollback: ${again.error}`);
        if (!again.heldBack.length) { notWhole.push({ key: h.key, fields: ['owner'], reason: `Everything is as before, but the owner stays ${now[field].name}. SailPoint doesn't accept the earlier owner, ${was[field].name}, any more.` }); continue; }
      }
      notWhole.push({ key: h.key, fields: ['everything'], reason: `It stays as this deployment left it. SailPoint refused the earlier version: ${h.reason}` });
    }
  };
  const restoreOwn = async (list: SpItem[]): Promise<void> => {
    if (!list.length) return;
    const policy = o.policy;
    if (!policy) throw new IscError('Rollback needs the settings to restore sources, workflows and other objects that can hold a secret.');
    const types = [...new Set(['SOURCE', 'IDENTITY_PROFILE', 'RULE', 'GOVERNANCE_GROUP', ...typesNeeded(list), ...list.map((it) => keyOf(it).split('::')[0])])];
    const current = await exportConfig(target, types, `iscdm rollback ${run.id}`, undefined, undefined, list.map(keyOf));
    const handlers = deployHandlers({
      run, target, source: null, policy, dataDir: dataDirOfRun(run), bundle: snapshot, before: snapshot, inputs: {}, rollback: true,
      audit: (event, data) => run.audit(event, actor, { ...data, rollback: true }),
    });
    const out = await applyObjects(target, list, current, null, () => undefined, { handlers, matched: ownIds, alone: true, holdBack: notTakenBack, onWriting: writing, onWritten: putBackSoFar });
    run.audit('restored-objects', actor, { objects: out.changes.map(changeLine), error: out.error ?? null, own: true, ...(out.heldBack.length ? { refused: out.heldBack.map((h) => `${h.key}: ${h.reason}`) } : {}) });
    if (out.error) {
      const lost = /secret/i.test(out.error);
      throw new IscError(`Rollback: ${out.error}${lost ? ' A secret SailPoint dropped during the deploy can\'t be brought back by a rollback: enter it again in SailPoint.' : ''}`);
    }
    await refusedBack(out.heldBack, list, current, handlers);
    result = result ?? { jobId: '', status: 'COMPLETE' };
  };
  /** One object SailPoint refuses fails its whole import: the others go in without it, and it is said. False when none of them went in. */
  const importedBack = async (list: SpItem[], first: ImportOutcome): Promise<boolean> => {
    const parts = await importInParts(target, restore, list, first, `iscdm-rollback-${run.id}`, o.say ?? (() => undefined));
    run.audit('restored-objects', actor, { objects: parts.imported.map((k) => `imported ${k}`), refused: parts.held.map((h) => `${h.key}: ${h.reason}`) });
    if (!parts.imported.length && list.length > 1) return false;
    for (const h of parts.held) notWhole.push({ key: h.key, fields: ['everything'], reason: `It stays as this deployment left it. ${h.reason}` });
    return true;
  };
  // Sources first: an identity profile can't be put back on a source the deployment left unusable.
  await restoreOwn(ownItems.filter((it) => keyOf(it).startsWith('SOURCE::')));
  if (restore.objects.length && method === 'auto') {
    const imp = restore.objects.filter((it) => SPCONFIG_IMPORTABLE.has(keyOf(it).split('::')[0]));
    const objs = restore.objects.filter((it) => OBJECT_ROUTE_TYPES.has(keyOf(it).split('::')[0]));
    if (imp.length) {
      const job = sailpointJob(run, 'rollback-import');
      writing();
      const res = await following(job, run, actor, () => importConfig(target, { ...restore, objects: imp }, { name: `iscdm-rollback-${run.id}`, ...job }));
      touch.wrote = true;
      run.audit('imported', actor, { rollback: true, importJob: res.jobId, status: res.status, errors: res.errors.length });
      if ((res.status !== 'COMPLETE' || res.errors.length) && !(await importedBack(imp, res))) {
        throw new IscError(`Rollback import ${res.jobId} ended with ${res.status}${res.errors.length ? `:\n  - ${res.errors.map((m) => `${m.type}: ${m.text}`).join('\n  - ')}` : ''}`);
      }
      result = { jobId: res.jobId, status: res.status };
    }
    if (objs.length) {
      const types = [...new Set(['SOURCE', 'IDENTITY_PROFILE', ...typesNeeded(objs), ...objs.map((it) => keyOf(it).split('::')[0])])];
      const current = await exportConfig(target, types, `iscdm rollback ${run.id}`, undefined, undefined, objs.map(keyOf));
      const out = await applyObjects(target, objs, current, null, undefined, { matched: ownIds, alone: true, holdBack: notTakenBack, onWriting: writing, onWritten: putBackSoFar });
      run.audit('restored-objects', actor, { objects: out.changes.map(changeLine), error: out.error ?? null, ...(out.heldBack.length ? { refused: out.heldBack.map((h) => `${h.key}: ${h.reason}`) } : {}) });
      if (out.error) throw new IscError(`Rollback: ${out.error}`);
      await refusedBack(out.heldBack, objs, current);
      result = result ?? { jobId: '', status: 'COMPLETE' };
    }
  } else if (restore.objects.length && method === 'spconfig') {
    const job = sailpointJob(run, 'rollback-import');
    writing();
    const res = await following(job, run, actor, () => importConfig(target, restore, { name: `iscdm-rollback-${run.id}`, ...job }));
    touch.wrote = true;
    run.audit('imported', actor, { rollback: true, importJob: res.jobId, status: res.status, errors: res.errors.length });
    if ((res.status !== 'COMPLETE' || res.errors.length) && !(await importedBack(restore.objects, res))) {
      throw new IscError(`Rollback import ${res.jobId} ended with ${res.status}${res.errors.length ? `:\n  - ${res.errors.map((m) => `${m.type}: ${m.text}`).join('\n  - ')}` : ''}`);
    }
    result = { jobId: res.jobId, status: res.status };
  } else if (restore.objects.length) {
    // Room for the rollback's deploy is checked before its upload, so a waiting rollback leaves nothing half done.
    await rl.checkRoom(target.tenantName, 'confighub_deploys', 1);
    if (!draftId) {
      const backupId = await hub.uploadBundle(target, restore, `iscdm-rollback-${run.id}`);
      draftId = hub.jobIdOf(await hub.createDraft(target, backupId, `iscdm-rollback-${run.id}`, undefined, 1800, (why) => {
        run.audit('draft-waiting', actor, { backupId, upload: `iscdm-rollback-${run.id}` });
        (o.say ?? console.warn)(hub.draftByHand(target.tenantName, `iscdm-rollback-${run.id}`, why, 'rollback'));
      }));
    }
    const job = sailpointJob(run, 'rollback-confighub');
    result = await following(job, run, actor, () => hub.deploy(target, draftId!, 3600, 1, job));
  }
  await restoreOwn(ownItems.filter((it) => !keyOf(it).startsWith('SOURCE::')));
  if (o.deleteAdded) { writing(); touch.wrote = true; }
  // Launchers the deploy created point at their workflows, so they go first.
  const madeLaunchers = run.load<{ id: string; name: string; of?: string }[]>('launchers-created.json', []).filter((l) => within(l.of ?? `WORKFLOW::${l.name}`));
  const launchersDeleted: string[] = [];
  const launchersFailed: CleanupResult['failed'] = [];
  const launchersLeft: string[] = [];
  for (const l of madeLaunchers) {
    const key = `LAUNCHER::${l.name}`;
    if (!o.deleteAdded) { launchersLeft.push(key); continue; }
    const r = await deleteLauncher(target, l);
    if (r === true) launchersDeleted.push(key);
    else { launchersFailed.push({ key, reason: r }); launchersLeft.push(key); }
  }
  // Config Hub never deletes, so objects the deployment added stay unless deleting them was confirmed.
  // Objects still held back were never written, so there is nothing of them to delete or to list.
  const neverWritten = new Set([...(run.has('deploy.json') ? stillHeld(run).map((h) => h.key) : []), ...(run.load<string[] | null>('never-reached.json', null) ?? [])]);
  // A rule still waiting for approval isn't in the tenant yet and can't be deleted: approved later, it would appear.
  const rulesNow = rulesBefore.filter((r) => p.adds.includes(r.key));
  // An earlier version put back is a change like any other: SailPoint may hold it for an approval too.
  const putBack = all.objects.map(keyOf).filter((k) => k.startsWith('CONNECTOR_RULE::'));
  const restoreWaiting = putBack.length ? (await checkRules(target, putBack, {}).catch(() => [])).filter((r) => r.state !== 'live').map((r) => r.key) : [];
  const waitingRules = rulesNow.filter((r) => r.state === 'waiting');
  // Refused, or gone: never in the tenant, so nothing of it is deleted or left.
  for (const r of rulesNow) if (r.state === 'refused') neverWritten.add(r.key);
  const addedHere = p.adds.filter((k) => !PSEUDO_TYPES.has(k.split('::')[0]) && !neverWritten.has(k));
  const held = new Set(waitingRules.map((r) => r.key));
  const cleanup: CleanupResult = o.deleteAdded ? await deleteAdded(target, addedHere.filter((k) => !held.has(k)), o.say) : { deleted: [], failed: [] };
  cleanup.deleted.unshift(...launchersDeleted);
  cleanup.failed.unshift(...launchersFailed);
  // The identity attributes it added to the tenant's list, once the profiles that fill them are gone. The list was there before, so it is put
  // back in any case; while a profile of this deployment stays, SailPoint keeps the attribute it fills.
  const attributesLeft: string[] = [];
  for (const name of within('IDENTITY_OBJECT_CONFIG::Identity') || [...inIt].some((k) => k.startsWith('identity_object_config::')) ? run.load<string[]>('attributes-created.json', []) : []) {
    const key = `IDENTITY_OBJECT_CONFIG::${name}`, r = await deleteAttribute(target, name);
    if (r === true) cleanup.deleted.push(key);
    else { if (o.deleteAdded) cleanup.failed.push({ key, reason: r }); attributesLeft.push(key); }
  }
  // Custom connectors this deployment created (a version uploaded to an existing one can't be taken back).
  const madeConnectors = run.load<{ id: string; alias: string }[]>('connectors-created.json', []).filter((k) => within(`CUSTOM_CONNECTOR::${k.alias}`));
  const connectorsLeft: string[] = [];
  for (const k of madeConnectors) {
    const key = `CUSTOM_CONNECTOR::${k.alias}`;
    if (!o.deleteAdded) { connectorsLeft.push(key); continue; }
    try {
      await callNamed(target, `Delete connector ${k.alias}`, 'DELETE', 'custom_connector', { id: k.id });
      cleanup.deleted.push(key);
    } catch (e) {
      cleanup.failed.push({ key, reason: (e as Error).message });
      connectorsLeft.push(key);
    }
  }
  // A version uploaded to a connector that was there: the one before it is the one in use again.
  const moves = run.load<ConnectorMove[]>('connectors-updated.json', []);
  for (const m of moves.filter((x) => x.from && x.from !== x.to && !x.back && within(`CUSTOM_CONNECTOR::${x.alias}`))) {
    try {
      o.say?.(`Making version ${m.from} of ${m.alias} the one in use again`);
      await useVersion(target, m.id, m.alias, m.from!);
      m.back = true;
      connectorSent(dataDirOfRun(run), target.tenantName, m.alias, m.id, m.from!);
      run.audit('connector-version', actor, { connector: m.alias, version: m.from, before: m.to });
    } catch { m.back = false; }
  }
  if (moves.length) run.save('connectors-updated.json', moves);
  const sentFiles = connectorFilesSent(run).filter((f) => within(f.key) || inIt.has(`source::${f.source}`.toLowerCase()));
  const filesOff = o.deleteAdded ? await takeFilesOff(run, target, sentFiles.filter((f) => !f.replaced)) : { deleted: [], failed: [] };
  cleanup.deleted.push(...filesOff.deleted);
  cleanup.failed.push(...filesOff.failed);
  const notPutBack: NonNullable<RollbackRecord['notPutBack']> = sentFiles.filter((f) => f.replaced).map((f) => ({ key: f.key, reason: 'This deployment replaced a file of the same name and SailPoint keeps no earlier copy. Upload the earlier one again on the source.' }));
  notPutBack.push(...cannotPutBack(run, p).filter((n) => within(n.key)), ...notWhole);
  const changedOnes = all.objects.filter((x) => keyOf(x) in p.modifies && !restoreWaiting.includes(keyOf(x)) && !notPutBack.some((n) => n.key === keyOf(x)));
  let differs = await stillDifferent(run, target, actor, changedOnes);
  // SailPoint can accept a write and keep the old value. Written once more, it usually takes it.
  const again = changedOnes.filter((x) => OBJECT_ROUTE_TYPES.has(keyOf(x).split('::')[0]) && !own(keyOf(x)) && differs.some((d) => d.key === keyOf(x)));
  if (again.length) {
    o.say?.(`Writing ${again.length === 1 ? keyOf(again[0]) : `${again.length} objects`} once more: SailPoint still has the values from the deployment`);
    const current = await exportConfig(target, [...new Set(['SOURCE', 'IDENTITY_PROFILE', ...typesNeeded(again), ...again.map((it) => keyOf(it).split('::')[0])])], `iscdm rollback again ${run.id}`, undefined, undefined, again.map(keyOf));
    const out = await applyObjects(target, again, current, null, undefined, { matched: ownIds });
    run.audit('restored-objects', actor, { objects: out.changes.map(changeLine), error: out.error ?? null, again: true });
    differs = [...differs.filter((d) => !again.some((x) => keyOf(x) === d.key)), ...await stillDifferent(run, target, actor, again)];
  }
  // The address of a logo follows the picture, which has a line of its own.
  const logos = new Set(notPutBack.filter((n) => n.key.startsWith('BRANDING_LOGO::')).map((n) => `BRANDING_CONFIG::${n.key.slice('BRANDING_LOGO::'.length).replace(/ \/ [^/]*$/, '')}`));
  notPutBack.push(...differs.filter((d) => !(logos.has(d.key) && d.fields?.length === 1 && d.fields[0] === 'standardLogoURL')));
  const filesLeft = sentFiles.filter((f) => !f.replaced && !filesOff.deleted.includes(f.key)).map((f) => f.key);
  const rec: RollbackRecord = {
    at: now(), actor, reason,
    restored: [...all.objects.map(keyOf).filter((k) => !restoreWaiting.includes(k) && !notPutBack.some((n) => n.key === k && n.fields)), ...moves.filter((m) => m.back && within(`CUSTOM_CONNECTOR::${m.alias}`)).map((m) => `CUSTOM_CONNECTOR::${m.alias}`)].sort(),
    deploy: result,
    deleted: cleanup.deleted,
    deleteFailed: cleanup.failed,
    ...(cleanup.waitUntil ? { deleteWaitsUntil: cleanup.waitUntil } : {}),
    manualCleanup: [...launchersLeft, ...addedHere.filter((k) => !cleanup.deleted.includes(k) && !held.has(k)), ...attributesLeft, ...connectorsLeft, ...filesLeft],
    ...(notPutBack.length ? { notPutBack } : {}),
    ...(held.size || neverChanged.size ? { requestsWaiting: [...held, ...rulesBefore.filter((r) => r.state === 'waiting' && neverChanged.has(r.key)).map((r) => r.key)].sort() } : {}),
    ...(requestsCancelled.length ? { requestsCancelled } : {}),
    ...(restoreWaiting.length ? { restoreWaiting } : {}),
  };
  if (chosen) {
    // One that could not be deleted is still there as it was deployed: it can be chosen again.
    const stay = new Set(rec.manualCleanup.map((k) => k.toLowerCase())), keys = keysOf(p).filter((k) => !stay.has(k.toLowerCase()));
    savePart(run, { ...rec, keys });
    forgetDeleted(run, target.tenantName, rec.deleted);
    run.audit('rolled-back-part', actor, { reason, objects: keys, restored: rec.restored.length, deleted: rec.deleted.length, manualCleanup: rec.manualCleanup.length });
    if (keysOf(planLeft(run)).length) return rec;
    const all = together(rollbackParts(run));
    run.save('rollback.json', all);
    run.audit('rolled-back', actor, { reason, restored: all.restored.length, deleted: all.deleted.length, manualCleanup: 0 });
    return all;
  }
  run.save('rollback.json', rec);
  forgetDeleted(run, target.tenantName, rec.deleted);
  run.audit('rolled-back', actor, { reason, restored: rec.restored.length, deleted: rec.deleted.length, manualCleanup: rec.manualCleanup.length });
  return rec;
}

/**
 * Tries again to delete what a rollback left for manual cleanup: only objects this deployment added, and only
 * after someone confirmed it. A delete can fail for a reason that has passed (an object still in use by another one
 * that has since been deleted, a rate limit), so this is safe to run more than once.
 */
export async function retryCleanup(run: Run, target: IscClient, actor: string, say?: (s: string) => void): Promise<RollbackRecord> {
  const rec = rollbackOf(run);
  if (!rec) throw new IscError('This deployment hasn\'t been rolled back.');
  const p = run.load<Plan>('plan.json');
  const added = new Set(p.adds);
  const made = run.load<{ id: string; alias: string }[]>('connectors-created.json', []);
  const launchers = run.load<{ id: string; name: string }[]>('launchers-created.json', []);
  const ofAttributes = new Set(run.load<string[]>('attributes-created.json', []).map((n) => `IDENTITY_OBJECT_CONFIG::${n}`));
  const left = rec.manualCleanup.filter((k) => added.has(k) || ofAttributes.has(k) || made.some((m) => `CUSTOM_CONNECTOR::${m.alias}` === k) || launchers.some((l) => `LAUNCHER::${l.name}` === k));
  if (!left.length) throw new IscError('Nothing is left to delete.');
  const first: CleanupResult = { deleted: [], failed: [] };
  for (const k of left.filter((x) => x.startsWith('LAUNCHER::'))) {
    const r = await deleteLauncher(target, launchers.find((l) => `LAUNCHER::${l.name}` === k)!);
    if (r === true) first.deleted.push(k); else first.failed.push({ key: k, reason: r });
  }
  const off = await takeFilesOff(run, target, connectorFilesSent(run).filter((f) => left.includes(f.key)));
  first.deleted.push(...off.deleted);
  first.failed.push(...off.failed);
  const objects = left.filter((k) => !/^(CUSTOM_CONNECTOR|LAUNCHER|CONNECTOR_FILE)::/.test(k) && !ofAttributes.has(k));
  const cleanup: CleanupResult = objects.length ? await deleteAdded(target, objects, say) : { deleted: [], failed: [] };
  cleanup.deleted.unshift(...first.deleted);
  cleanup.failed.unshift(...first.failed);
  for (const k of left.filter((x) => ofAttributes.has(x))) {
    const r = await deleteAttribute(target, k.split('::').slice(1).join('::'));
    if (r === true) cleanup.deleted.push(k); else cleanup.failed.push({ key: k, reason: r });
  }
  for (const k of left.filter((x) => x.startsWith('CUSTOM_CONNECTOR::'))) {
    const m = made.find((c) => `CUSTOM_CONNECTOR::${c.alias}` === k)!;
    try {
      await callNamed(target, `Delete connector ${m.alias}`, 'DELETE', 'custom_connector', { id: m.id });
      cleanup.deleted.push(k);
    } catch (e) {
      if ((e as IscError).status === 404) cleanup.deleted.push(k);
      else cleanup.failed.push({ key: k, reason: (e as Error).message });
    }
  }
  const next: RollbackRecord = {
    ...rec,
    deleted: [...rec.deleted, ...cleanup.deleted],
    deleteFailed: cleanup.failed,
    deleteWaitsUntil: cleanup.waitUntil,
    manualCleanup: rec.manualCleanup.filter((k) => !cleanup.deleted.includes(k)),
  };
  run.save('rollback.json', next);
  forgetDeleted(run, target.tenantName, cleanup.deleted);
  run.audit('cleanup-retried', actor, { deleted: cleanup.deleted, failed: cleanup.failed.map((f) => f.key), left: next.manualCleanup.length });
  return next;
}

/** Connector files this deployment sent to sources that were there before; `replaced` when the source had one of that name. */
export function connectorFilesSent(run: Run): { key: string; source: string; name: string; replaced: boolean }[] {
  const written = run.load<DeployJournal | null>('deploy-journal.json', null)?.written ?? run.load<DeployRecord | null>('deploy.json', null)?.objects ?? [];
  const keys = new Set(written.filter((c) => c.action === 'created' && c.key.startsWith('CONNECTOR_FILE::')).map((c) => c.key));
  if (!keys.size) return [];
  const before = run.load<ExportDoc>('target-before.json', { objects: [] } as any).objects.filter((x) => x.self?.type === 'SOURCE');
  return run.load<ExportDoc>('bundle.json').objects.filter((x) => keys.has(keyOf(x))).flatMap((x) => {
    const a = x.object as unknown as { source: string; name: string };
    const src = before.find((s) => s.self?.name === a.source);
    if (!src) return [];
    const had = String((src.object as any)?.connectorAttributes?.connector_files ?? '').split(',').map((s) => s.trim());
    return [{ key: keyOf(x), source: a.source, name: a.name, replaced: had.includes(a.name) }];
  });
}

/** Reads what a rollback put back and names what still isn't as it was: SailPoint can accept an update and keep a value. */
async function stillDifferent(run: Run, target: IscClient, actor: string, objects: SpItem[]): Promise<{ key: string; reason: string; fields?: string[] }[]> {
  if (!objects.length) return [];
  let now: ExportDoc;
  try {
    now = await exportConfig(target, [...new Set(['SOURCE', 'IDENTITY_PROFILE', ...objects.map((x) => keyOf(x).split('::')[0])])].filter((t) => !PSEUDO_TYPES.has(t)).sort(), `iscdm rollback check ${run.id}`, undefined, undefined, objects.map(keyOf));
  } catch (e) {
    run.audit('rollback-not-read-back', actor, { reason: (e as Error).message });
    return [];
  }
  const keys = new Set(objects.map(keyOf));
  // An empty text is as good as none, and SailPoint keeps an emptied correlation as one without rules.
  const read = (d: ExportDoc) => Object.fromEntries(Object.entries(normalize(d)).map(([k, v]) => [k, Object.fromEntries(Object.entries(v as Record<string, any>).map(([f, x]) =>
    [f, x === '' || (f === 'correlationConfigDetails' && x && !x.attributeAssignments?.length) ? null : x]))]));
  const was = read({ objects } as ExportDoc);
  const is = read({ ...now, objects: now.objects.filter((x) => keys.has(keyOf(x))) });
  return Object.entries(compare(was, withoutAddedLater(was, is)).changed).flatMap(([key, ch]) => {
    // Files of a source have lines of their own.
    const fields = [...new Set(ch.map((c) => c.path).filter((f) => !/connector_files/.test(f) && !(key.startsWith('IDENTITY_OBJECT_CONFIG::') && MAPPED_FROM.test(f))))];
    return fields.length ? [{ key, fields, reason: `It still differs from before the deployment in ${fields.slice(0, 5).join(', ')}${fields.length > 5 ? ` and ${fields.length - 5} more` : ''}. SailPoint kept the value: set it there by hand.` }] : [];
  });
}

/** "updated ROLE::X (description, owner)" */
const changeLine = (c: { action: string; key: string; fields?: string[] }): string => `${c.action} ${c.key}${c.fields?.length ? ` (${c.fields.join(', ')})` : ''}`;

export interface LaterChange { key: string; fields: string[]; gone?: boolean }

/**
 * What somebody changed in the objects of this deployment after it: a rollback would undo that too. Compared with what
 * the checks after the deploy read; without them nothing can be said. What is there now is kept with the deployment.
 */
export async function changedSinceDeploy(run: Run, target: IscClient, only?: string[]): Promise<LaterChange[]> {
  // A rollback that was cut off changed them itself.
  if (rollbackCutOff(run)) return [];
  if (!run.has('target-after.json') || run.events().some((e) => (e.event === 'restored-objects' || e.event === 'imported') && (e as { rollback?: boolean }).rollback) && !rollbackParts(run).length) return [];
  const left = planLeft(run), want = only && new Set(withParts(left, only)), p = want ? planOf(left, (k) => want.has(k)) : left;
  const held = new Set(stillHeld(run).map((h) => h.key));
  const mine = new Set([...p.adds, ...Object.keys(p.modifies)].filter((k) => !held.has(k) && !PSEUDO_TYPES.has(k.split('::')[0])));
  if (!mine.size) return [];
  const pick = (d: ExportDoc): ExportDoc => ({ ...d, objects: d.objects.filter((x) => mine.has(keyOf(x))) });
  const after = pick(run.load<ExportDoc>('target-after.json'));
  const all = await exportConfig(target, [...new Set(['SOURCE', 'IDENTITY_PROFILE', ...[...mine].map((k) => k.split('::')[0])])].sort(), `iscdm changed since ${run.id}`, undefined, undefined, mine);
  const now = await whole(target, after.objects, pick({ ...all, objects: await withClusters(target, after.objects, all.objects) }));
  run.save('before-rollback.json', now);
  const both = [...after.objects, ...now.objects], was = normalize(after, both), c = compare(was, withoutAddedLater(was, normalize(now, both)));
  // Which identity profile a source feeds is written into the source by SailPoint itself, when the profile comes and goes.
  // A changed connector rule goes live only once it is approved in SailPoint, after the checks read the tenant: that is this deployment's own code.
  const sent = new Map(run.load<ExportDoc>('bundle.json').objects.filter((x) => x.self?.type === 'CONNECTOR_RULE').map((x) => [keyOf(x), x]));
  const wentLive = (key: string): boolean => {
    const code = (x: SpItem | undefined) => String((x?.object as any)?.sourceCode?.script ?? '').replace(/\r\n/g, '\n').trim();
    const mineIs = sent.get(key), there = now.objects.find((x) => keyOf(x) === key);
    return !!mineIs && !!there && code(mineIs) !== '' && code(mineIs) === code(there);
  };
  const others = Object.entries(c.changed).filter(([key]) => !wentLive(key)).map(([key, ch]) => [key, key.startsWith('SOURCE::') ? ch.filter((x) => !PROFILE_PATHS.has(x.path)) : key.startsWith('IDENTITY_OBJECT_CONFIG::') ? ch.filter((x) => !MAPPED_FROM.test(x.path)) : ch] as const).filter(([, ch]) => ch.length);
  return [...others.map(([key, ch]) => ({ key, fields: [...new Set(ch.map((x) => x.path))] })), ...c.onlyLeft.map((key) => ({ key, fields: [], gone: true }))]
    .sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * A pipeline keeps the deployment as its own run left it, so a later run doesn't know what another one rolled back. Seen in the
 * tenant instead: new objects that are gone, and changed ones that are as they were before. Right after changedSinceDeploy.
 */
export function foundBack(run: Run, actor: string, later: LaterChange[]): string[] {
  if (!run.has('before-rollback.json') || !run.has('target-before.json')) return [];
  const p = planLeft(run), gone = new Set(later.filter((x) => x.gone).map((x) => x.key)), changed = new Set(later.filter((x) => !x.gone).map((x) => x.key));
  const mine = (d: ExportDoc): ExportDoc => ({ ...d, objects: d.objects.filter((x) => changed.has(keyOf(x)) && keyOf(x) in p.modifies) });
  const was = mine(run.load<ExportDoc>('target-before.json')), now = mine(run.load<ExportDoc>('before-rollback.json')), both = [...was.objects, ...now.objects];
  const differs = new Set(Object.keys(compare(normalize(was, both), normalize(now, both)).changed));
  const deleted = p.adds.filter((k) => gone.has(k)), restored = now.objects.map(keyOf).filter((k) => !differs.has(k) && was.objects.some((x) => keyOf(x) === k));
  const keys = withParts(p, [...deleted, ...restored]);
  if (keys.length) savePart(run, { at: new Date().toISOString(), actor, reason: 'Found rolled back already, by another run', restored, deleted, deploy: null, deleteFailed: [], manualCleanup: [], keys });
  return keys;
}

/** What this deployment replaced and SailPoint gives nobody back: secrets, logos, and versions of a custom connector that was there. */
export function cannotPutBack(run: Run, p: Plan): { key: string; reason: string }[] {
  const written = run.load<DeployJournal | null>('deploy-journal.json', null)?.written ?? run.load<DeployRecord | null>('deploy.json', null)?.objects ?? [];
  const did = (type: string) => written.filter((c) => c.key.startsWith(`${type}::`) && c.action !== 'unchanged').map((c) => c.key);
  const out: { key: string; reason: string }[] = [];
  const fields = new Map<string, string[]>();
  for (const e of run.events().filter((x) => x.event === 'secret-supplied') as unknown as { key: string; field: string }[]) {
    if (e.key in p.modifies) fields.set(e.key, [...new Set([...(fields.get(e.key) ?? []), String(e.field)])]);
  }
  for (const [key, f] of fields) out.push({ key, reason: `This deployment set ${f.join(', ')}. SailPoint never gives a secret out, so an earlier value can't be put back. Enter it again in SailPoint if you need it.` });
  const added = new Set(p.adds);
  for (const key of did('BRANDING_LOGO')) {
    const brand = key.slice('BRANDING_LOGO::'.length).replace(/ \/ [^/]*$/, '');
    if (!added.has(`BRANDING_CONFIG::${brand}`)) out.push({ key, reason: 'This deployment replaced the logo and the earlier picture was not kept. Upload it again in SailPoint.' });
  }
  const made = new Set(run.load<{ alias: string }[]>('connectors-created.json', []).map((c) => c.alias));
  for (const key of did('CUSTOM_CONNECTOR')) {
    const m = run.load<ConnectorMove[]>('connectors-updated.json', []).find((x) => `CUSTOM_CONNECTOR::${x.alias}` === key);
    if (!made.has(key.slice('CUSTOM_CONNECTOR::'.length)) && !m?.back) out.push({ key, reason: `This deployment uploaded a new version, and the one before it could not be made the one in use again${m?.from ? ` (version ${m.from})` : ''}. Upload the earlier .zip again, or point the connector's tag "latest" to it.` });
  }
  return out;
}

async function takeFilesOff(run: Run, target: IscClient, files: { key: string; source: string; name: string }[]): Promise<CleanupResult> {
  const out: CleanupResult = { deleted: [], failed: [] };
  for (const source of new Set(files.map((f) => f.source))) {
    const mine = files.filter((f) => f.source === source);
    try {
      await detachFiles(target, source, mine.map((f) => f.name), dataDirOfRun(run));
      out.deleted.push(...mine.map((f) => f.key));
    } catch (e) {
      out.failed.push(...mine.map((f) => ({ key: f.key, reason: (e as Error).message.slice(0, 300) })));
    }
  }
  return out;
}

/** Deletes a launcher the deploy created: true when it is gone (already gone counts), or why not. */
async function deleteLauncher(target: IscClient, l: { id: string; name: string }): Promise<true | string> {
  try {
    await callNamed(target, `Delete launcher ${l.name}`, 'DELETE', 'launcher', { id: l.id });
    return true;
  } catch (e) {
    return (e as IscError).status === 404 ? true : (e as Error).message.slice(0, 300);
  }
}
