/** Shapes returned by the ISC Deployment Manager engine (isc-deployment-manager). */

import type { TextDiff } from '../../../../src/textdiff';

export type Tone = 'ok' | 'bad' | 'warn' | 'info' | 'off';

/** What a check said: to fix, needs attention (found, or can't be checked), or good to know. */
export interface Point { weight: 'fix' | 'break' | 'look'; from?: string; text: string; /** Where it stands in each object. */ each?: string[]; proof?: { kind: 'found' | 'cant'; checked: string; call?: string; answer?: string }; ask?: string; fact?: string; /** What its note is kept under. */ ref?: string; id?: string; key?: string; keys?: string[] }

export interface DeploymentSummary {
  /** Who asked for it first, when somebody else planned it again. */
  requestedBy?: string;
  requestedByName?: string;
  /** It goes to Production. */
  production?: boolean;
  /** Connector rules that aren't live yet, and who has to do what in SailPoint. */
  rulesWaiting?: string[];
  /** What exactly failed, when it stopped or its verification failed. */
  why?: string | null;
  id: string;
  ticket: string;
  title: string;
  author: string;
  target: string;
  adds: number;
  deletes?: number;
  modifies: number;
  warnings: number;
  status: string;
  tone: Tone;
  updated: string;
  busy?: boolean;
  stage?: string;
  risk?: string | null;
  /** A plan, deploy or rollback waiting for the tenant's SailPoint allowance: why, and from when it can start. */
  waiting?: { step: 'plan' | 'deploy' | 'rollback'; message: string; until: string; resumes?: boolean } | null;
  planned?: string;
  approvedBy?: string[];
  deployedAt?: string | null;
  deployedBy?: string | null;
  rolledBackAt?: string | null;
  rolledBackBy?: string | null;
  problems?: number;
  doing?: string | null;
  /** Another deployment changes the same objects: why this one can't be deployed yet. */
  held?: string | null;
  /** Set for a deployment a pipeline makes: which tool, the page of its run, and where it is approved. */
  pipeline?: { tool: string; name: string; url: string; approveIn: 'pipeline' | 'app'; goesAround?: boolean } | null;
}

/** A key for one pipeline, as an admin sees it. */
export interface PipelineKey { id: string; name: string; createdAt: string; by: string; approve: boolean; reviewed?: boolean; lastUsed?: string }

/** One deployment waiting for approval, with what an approver reads before deciding. */
export interface InBrief {
  headline: string;
  /** What needs attention, in plain words, with what was read, the developer's note and the step planned for it. */
  attention: { ref: string; kind: string; text: string; checked: string; call: string | null; answer: string | null; note: string | null; by: string | null; fact?: string | null; step: string | null; parts?: InBrief['attention'] }[];
  lines: { kind: 'ok' | 'warn' | 'bad'; label: string; text: string }[];
  people: { what: string; total: number; names: string[] }[];
  facts: [string, string][];
  production: boolean;
}
/** A step somebody does in SailPoint after the deployment. */
export interface AfterStep { ref: string; text: string; by: string; person?: string; at: string; /** Said to be done, and the tenant says it isn't. */ claimed?: { by: string; at: string }; seen?: { at: string; text: string }; done?: { by: string; at: string; checked?: string } }
/** The checks once more right before the deployment. */
export interface Recheck { at: string; line: string; solved: { ref: string; text: string }[]; changed: { ref: string; before: string; now: string; checked: string }[]; worse?: { before: string; now: string; checked: string; why?: string }[]; added: { text: string; checked: string }[] }

export interface ApprovalItem {
  /** The tool that makes it, for a deployment of a pipeline. */
  tool?: string | null;
  production?: boolean;
  names?: Record<string, string>;
  id: string; ticket: string; title: string; author: string; target: string; stage: string; planned: string;
  risk: { score: number; level: 'low' | 'medium' | 'high'; reasons: string[] } | null;
  adds: string[];
  modifies: { key: string; fields: string[] }[];
  deletes: string[];
  /** Another deployment changes the same objects: why this one can't be deployed yet. */
  held: string | null;
  gained: number;
  lost: number;
  points: Point[];
  /** The plan in a few plain sentences, for somebody who decides and need not be technical. */
  inBrief?: InBrief;
  requirements: { name: string; have: number; count: number; level?: number }[];
  /** Null when this person may decide it now; otherwise why not. */
  notYours: string | null;
  /** Set when it can only be decided on its own page, and why. */
  openFirst: string | null;
}

/** How far a deploy is, counted by the server from its own journal. */
export interface DeployProgress {
  steps: { step: number; label: string; total: number; done: number }[];
  total: number;
  done: number;
  heldBack: number;
  job: { id: string; kind: string; status: string; step: string; startedAt: string; actor: string; log: { at: string; text: string }[]; slow: { until: string; tenant: string; what: string } | null } | null;
}

export interface FieldChange {
  path: string;
  target: unknown;
  bundle: unknown;
}

export interface AttributeChange {
  from: unknown;
  to: unknown;
}

export interface ProfileImpact {
  canariesInProfile: number;
  sample?: { people: number; looked: number; stateChanges: number; moves: Record<string, number>; attributes: Record<string, number> };
  identities: Record<string, { name?: string; changes: Record<string, AttributeChange> }>;
  notPreviewable: string[];
}

export interface SourceCheck {
  name: string;
  ok: boolean;
  detail: string;
  testable?: boolean;
  config?: { ok: boolean; detail: string };
  cluster?: { ok: boolean; detail: string };
}

/** Optional checks: the admin sets defaults and may lock any; authors change the rest per deployment. */
export interface Checks {
  source_checks: 'related' | 'all' | 'none';
  source_check_depth: 'connection' | 'deep';
  sod: 'test_identities' | 'tenant';
  access_impact: boolean;
  test_identities: 'manual' | 'auto';
  auto_test_identities_per_group: number;
  import_preview: boolean;
  config_check_after_deploy: boolean;
  verify_wait_seconds: number;
  on_verify_failure: 'report' | 'rollback' | 'rollback_delete';
  watch_after_hours: number;
}
export type ChoiceSource = 'default' | 'author' | 'locked';

export interface Estimate {
  checks: Checks;
  locked: (keyof Checks)[];
  refused: string[];
  planSeconds: number;
  deploySeconds: number;
}

export interface Risk {
  score: number;
  level: 'low' | 'medium' | 'high';
  reasons: string[];
}

export interface ApprovalRequirement {
  name: string;
  /** Asked in this order. */
  level?: number;
  count: number;
  groups: string[];
  users: string[];
  /** Why this deployment needs it. */
  why?: string;
  have?: string[];
  met?: boolean;
}

export interface EvidenceRecord {
  at: string;
  reason: string;
  manifestHash: string;
  files: number;
  results: { destination: string; ok: boolean; location?: string; error?: string }[];
}

export interface WatchState {
  dueAt: string;
  status: 'scheduled' | 'passed' | 'failed' | 'error';
  checkedAt?: string;
  newlyFailingSources?: SourceCheck[];
  driftedIdentities?: Record<string, string[]>;
  error?: string;
}

export interface GitOrigin { repository: string; ref: string; commit: string; folder: string }

export interface Plan {
  /** When it is to be deployed, as its author said. */
  plannedFor?: string;
  suggest?: string;
  /** The developer's notes of the plan this one replaces. */
  notesBefore?: Record<string, string>;
  /** The commit the objects came from, when not from the sandbox. */
  git?: GitOrigin;
  replaceSecrets?: boolean;
  workflowState?: '' | 'follow' | 'off';
  valuesNeeded?: boolean;
  valuesException?: { reason: string; by: string };
  runId: string;
  /** Set on the earlier plan while the deployment is planned again; `failed` when the new plan didn't finish. */
  replanning?: { at: string; by: string; failed?: string };
  created: string;
  ticket: string;
  title?: string;
  author: string;
  target: string;
  bundleHash: string;
  objectCount: number;
  adds: string[];
  modifies: Record<string, FieldChange[]>;
  notInBundle: number;
  warnings: string[];
  kept?: string[];
  impact: { profiles: Record<string, ProfileImpact>; expected: Record<string, Record<string, unknown>> };
  sourcesBefore: SourceCheck[];
  blockers?: string[];
  /** Approvers acknowledge these by approving. */
  cautions?: { id: string; key: string; text: string; keys?: string[] }[];
  /** Addresses and accounts the target keeps although the sandbox has others; replaceOwn: the author asked for the sandbox's. */
  keptOwn?: number;
  replaceOwn?: boolean;
  /** Whether the sign-ins could see all of each tenant. */
  visibility?: VisibilityCheck[];
  analysis?: Analysis;
  importCheck?: { jobId: string; status: string; errors: string[]; warnings: string[] };
  deprecations?: { items: { key: string; where: string; what: string; note: string; by?: string }[]; notChecked: string[] };
  checks?: Checks;
  checksChosen?: Record<keyof Checks, ChoiceSource>;
  requestedTestIdentities?: string[];
  checksChosenBy?: string;
  checksRefused?: string[];
  stage?: string;
  previousRun?: string;
  sourceBundleHash?: string;
  renamed?: { key: string; to: string; why: 'rule' | 'pair'; guess?: boolean }[];
  rename?: { type: string; from: string; to: string; byId?: Record<string, number>; feeds?: { name: string; people?: number }[] };
  /** What only a person can answer about names; see src/names.ts. */
  nameQuestions?: NameQuestion[];
  substitutions?: { key: string; path: string; from: string; to: string; value?: string }[];
  /** Owners chosen in the target in place of sandbox owners it doesn't have. */
  ownerChoices?: OwnerChoice[];
  /** The objects chosen for this deployment, before any were left out. */
  requested?: string[];
  /** Secret fields the deployed objects need in the target. Values are never handled by the app. */
  secrets?: { key: string; field: string; state: 'kept' | 'enter' }[];
  autoTestIdentities?: { id: string; name: string; reason: string }[];
  risk?: Risk;
  approvalRequirements?: ApprovalRequirement[];
  tookSeconds?: number;
  includedDependencies?: { key: string; reason: 'missing' | 'differs'; neededBy: { key: string; path: string }[] }[];
  /** How each object is written, secrets, deletes, files and tenant settings (null on older plans). */
  coverage?: PlanCoverage | null;
}

export interface SourceRoute {
  key: string; name: string; create: boolean; connectorType: string; route: 'import' | 'object'; routeReason: string;
  changes: string[]; keptLists: string[]; problems: string[]; notes: string[];
  needed: { path: string; env?: string }[];
  files: { name: string; bytes: number; sha256: string; inTarget: boolean; upload: boolean; note: string }[];
}

export interface WorkflowRoute {
  key: string; name: string; create: boolean; enabledInTarget: boolean; switchOff: boolean; staysOff: boolean; enabledInSandbox?: boolean; needsCredentials?: boolean;
  kept: string[]; enterAfter: string[]; newSecretWhileOn: boolean; missingParameters: string[];
}

export interface PlanCoverage {
  order: { step: number; label: string; keys: string[] }[];
  routes: Record<string, 'import' | 'object' | 'confighub'>;
  shownRoutes?: Record<string, 'import' | 'object' | 'confighub'>;
  sources: SourceRoute[];
  workflows: WorkflowRoute[];
  secrets: { key: string; field: string; state: 'kept' | 'supplied' | 'replaced' | 'enter'; how?: string; env?: string; names?: string[] }[];
  deletes: { key: string; usedBy: string[]; limits: string; effect?: string }[];
  targetOnly: { key: string; deletable: boolean; reason: string }[];
  network?: { address: string; ranges: string[]; allowed: boolean };
  signIn?: boolean;
  files: { source: string; files: SourceRoute['files'] }[];
  connectors: { name: string; bytes: number; sha256: string; built?: boolean }[];
  settings: { key: string; field: string; before: unknown; after: unknown; neverCopied: boolean }[];
  neverDeployed: string[];
  mayLeaveOut: string[];
  safety: { connectorType: string; status: 'checked' | 'failed' | 'not checked' }[];
  features: { id: string; label: string; on: boolean; keys: string[] }[];
}

/** What the deployer gives on the deploy screen. Secrets are sent with the deploy request only. */
export interface DeployInputs {
  typed?: Record<string, Record<string, string>>;
  confirmAddress?: boolean;
  signInAck?: string;
  leaveOut?: string[];
}

export interface Attachment {
  kind: 'connector-file' | 'custom-connector';
  source?: string;
  connector?: string;
  name: string;
  bytes: number;
  sha256: string;
  reupload?: boolean;
  built?: boolean;
  notes?: string[];
  spec?: string;
}

export interface FeatureInfo { id: string; label: string; detail: string }
export interface SafetyResult { status: 'checked' | 'failed' | 'not checked'; at: string; source: string; survived: string[]; lost: string[]; detail: string }
export interface CredentialPlace { id: string; how: 'parameter' | 'step' | 'source'; objectId: string; name: string; where: string; kind: string; account: string; address: string; usedBy?: string[]; enabled?: boolean; byHand?: string; readable?: boolean }
export interface CredentialFound { places: CredentialPlace[]; read: { workflows: number; sources: number; parameters: number }; storage: 'yes' | 'no'; readable: number; tenant: string; query: string }
export interface CredentialRequest {
  id: string; ticket: string; title: string; stage: string; tenant: string; query: string; author: string; created: string; places: CredentialPlace[];
  results: Record<string, { ok: boolean; text: string; at: string; by: string }>; events: { at: string; by: string; event: string; text?: string }[];
  status: 'Waiting for approval' | 'Approved' | 'Rejected' | 'Withdrawn' | 'Partly replaced' | 'Replaced' | 'Put back';
  approvalsNeeded: number; canDecide: boolean; cannotDecide: string | null; canReplace: boolean; cannotReplace: string | null; canUndo: boolean; link: string;
}
export interface SafetyView { results: Record<string, Record<string, SafetyResult>>; features: FeatureInfo[] }

export interface GitPreview {
  id: string; tenant?: string; folder: string; remote: string; defaultBranch: string; branch: string; isRepo: boolean; push: boolean;
  files: { path: string; key: string; since: 'new' | 'changed' | 'same' | 'gone' | null; replaced: { name: string; value: string; path: string }[] }[];
  findings: { file: string; path: string; kind: 'secret' | 'sandbox value'; text: string }[];
}
export interface GitResult { saved: number; branch?: string; commit?: string; pushed: boolean; pullRequest?: { how: 'compare page' | 'gitlab' | 'gh'; url?: string } }

export interface TenantValue { name: string; types: string[]; path: string; inside?: boolean; any?: boolean; values: Record<string, string> }
export interface NameRule { type: string; from: string; names: Record<string, string> }
export interface NameQuestion { id: string; kind: 'link' | 'text' | 'code' | 'technical'; key: string; path?: string; from: string; to: string; by?: string; why?: 'other' | 'new' | 'not-in-log' | 'taken'; mayChange?: boolean; answer?: 'yes' | 'no' }
export interface NamePreview { comparedAt: string | null; target: string; count: number; there: number; examples: { type: string; from: string; to: string; there: boolean }[]; problems: string[] }
export interface NamePairs { tenant: string; count: number; gone: number; list: { type: string; from: string; to: string; toId: string; at: string; gone?: boolean }[] }
export interface Extras {
  features: Record<string, boolean>;
  tenant_values: TenantValue[];
  object_names?: NameRule[];
  never_deploy: { key: string; tenants: string[] }[];
  secret_env: SecretEnv[];
  missing_values?: Record<string, 'block' | 'warn'>;
  tenant_names?: Record<string, string>;
  git: { folder: string; push: boolean; branch: string; pull_request: boolean; read_branch: string; subfolder: string; deploy_from: 'either' | 'sandbox' | 'git' | 'pipeline'; never_export: string[]; copy_every_hours: number; copy_of: string[] };
  network_address: string;
  owner_match: 'name' | 'alias';
  never_copy: Record<string, string[]>;
  source_keeps: { parts: string[]; sources: string[] };
  pipeline_people: { pipeline: string; person: string }[];
}

export interface Finding {
  level: 'blocker' | 'high' | 'info';
  key: string;
  message: string;
}

export interface AccessImpact {
  key: string;
  kind: 'ROLE' | 'ACCESS_PROFILE';
  change: 'new' | 'changed';
  predictable: boolean;
  note?: string;
  gained?: number;
  lost?: number;
  holders?: number;
  sample: { gained: string[]; lost: string[] };
  canaries: { gained: string[]; lost: string[]; holders: string[] };
  accessAdded: string[];
  accessRemoved: string[];
  sources?: Record<string, string>;
}

export interface Analysis {
  findings: Finding[];
  dependencies: { checked: number; missing: number; idOnly: number; ambiguous: number };
  access: AccessImpact[];
  sod: { policy: string; change: string; violatorsAfter?: number; newlyViolating?: number; estimated?: boolean; sample: string[]; canaries: string[] }[];
  sodPredictions?: { identity: string; policies: string[]; skipped: string[] }[];
  workflows: { key: string; change: string; enabledBefore: boolean | null; enabledAfter: boolean; trigger: string; steps: { name: string; action: string; risky: boolean }[]; notes: string[] }[];
  stateMoves?: { profile: string; people: number }[];
  roleMoves?: { role: string; lose: number; gain: number; about: boolean }[];
  reach?: { key: string; change: 'new' | 'changed' | 'deleted'; people: number | null; what: string; later?: boolean; says?: { people: string; does: string; what: string }[]; who?: { what: string; total: number; few: string[]; of?: { some: number; all: number } }[] }[];
  lifecycle: { key: string; change: string; state: string; peopleInState: number | null; does: string[]; changes: string[] }[];
  sources: { key: string; change: string; connectionBefore: string; detail: string; areas: string[]; notes: string[] }[];
  coverage: { key: string; checks: string[]; gaps: string[] }[];
}

export interface ApprovalRecord {
  approver: string;
  decision: 'approve' | 'reject';
  comment: string;
  at: string;
  bundleHash: string;
}

export interface ApprovalState {
  needed: number;
  have: number;
  approvers: string[];
  rejected: boolean;
  sentBack?: boolean;
  planBlockers: string[];
  /** The blockers sorted by what unlocks them, and the objects that are ready now (null without blockers). */
  blockerSummary?: { ready: string[]; blocked: string[]; groups: { kind: string; label: string; next: string; count: number; objects: string[] }[] } | null;
  author: string;
  forbidSelfApproval: boolean;
  forbidApproverAsDeployer: boolean;
  confighubApproval: string;
  approverRule: string;
  canDecide: boolean;
  cannotDecideReason: string | null;
  approvalNotNeeded?: string | null;
  /** The technical points the developer checks before anybody is asked to approve. */
  check?: { count: number; open: boolean; by: string | null; mine: boolean } | null;
  /** The person who looks made the change. */
  wrote?: boolean;
  /** With two levels: the one this person's approval would fill (1 technical, 2 manager), and what the technical review said. */
  level?: number;
  review?: { name: string; text: string }[];
  production?: boolean;
  valid?: { days: number; until: string | null };
  why?: string | null;
  technical?: boolean;
  levels?: { name: string; level: number; applies: boolean }[];
  tooFew?: string | null;
  requirements?: ApprovalRequirement[];
}

export interface SettingsLock {
  on: boolean;
  matches: boolean;
  by: string;
  at: string;
  tenant: string | null;
  tenants?: string[];
  elsewhere?: string;
}

export interface AuditEvent {
  at: string;
  event: string;
  actor: string;
  /** The computer and the account signed in to it, when the action was made on the command line. */
  from?: string;
  /** Of a message: each way it was sent, and whether that worked. */
  results?: { channel: string; ok: boolean; to?: string[]; error?: string }[];
}

export interface DeploymentDetail extends DeploymentSummary {
  /** Full names, by user name in small letters. */
  names?: Record<string, string>;
  after?: AfterStep[];
  recheck?: Recheck | null;
  points: Point[];
  /** The plan in a few plain sentences, for somebody who decides and need not be technical. */
  inBrief?: InBrief;
  plan: Plan;
  /** Where evidence is copied; empty when no storage is set up. */
  evidenceStores?: string[];
  approvals: ApprovalRecord[];
  approval: ApprovalState;
  actions: ActionState;
  /** Objects taken out of this deployment to wait for a later one (first deployment in waves). */
  leftForLater?: { key: string; why: string }[];
  rulesNotLive?: { key: string; state: string; text: string; checkedAt: string }[];
  ticketStatus: TicketStatus | null;
  ticketError: string | null;
  lastJob: JobRecord | null;
  deploy: Record<string, any> | null;
  verify: Record<string, any> | null;
  rollback: Record<string, any> | null;
  /** Objects that were rolled back on their own, and those that stay deployed. */
  rolledBackParts?: { parts: { at: string; actor: string; reason: string; lines: { what: string; text: string; keys: string[] }[]; notPutBack?: { key: string; reason: string }[]; deleteFailed?: { key: string; reason: string }[] }[]; stays: string[] } | null;
  events: AuditEvent[];
  /** What is wrong with the chain of activity entries, or null. */
  activityProblem?: string | null;
  rollbackPoint?: { takenAt: string } | null;
  watch?: WatchState | null;
  evidence?: EvidenceRecord[];
  evidenceChanged?: string[];
  nextStage?: { name: string; tenant: string | null; canDeployNext: boolean; waits?: boolean; reason: string | null } | null;
  laterStages?: { id: string; stage: string; status: string }[];
}


/** One row of the "What changes" table: an object, or one field of a modified object. */
export interface ScopeRow {
  objectName: string;
  objectType: string;
  change: 'Add' | 'Modify' | 'Delete' | 'Upload';
  field: string;
  now: string;
  after: string;
  /** Long texts: only the lines that differ. */
  diff?: TextDiff;
}

export interface ImpactRow {
  profile: string;
  identity: string;
  attribute: string;
  now: string;
  after: string;
}

export interface Capabilities {
  git?: { repository: string; ref: string } | null;
  deployFrom?: 'either' | 'sandbox' | 'git' | 'pipeline';
  viewer: string | null;
  viewerName?: string | null;
  timeZone?: string | null;
  canAuthor: boolean;
  cannotAuthorReason: string | null;
  /** Feature switches from Settings, Features (older engines leave it out). */
  features?: Record<string, boolean>;
  openToEveryone?: 'open' | 'approve' | null;
  canDeploy: boolean;
  roles: { authors: string; approvers: string; deployers: string };
  notifications: string[];
  ticket: { system: string; connected: boolean; requireApproved: boolean; postUpdates: boolean };
  tenants: { source: string | null; target: string | null };
  /** The stage a new deployment starts at, by where its objects come from. */
  startAt?: { sandbox: string; git: string };
  defaultCanaries: string[];
  requireTicket: boolean;
  resumeAfterWait?: boolean;
  checks?: { defaults: Checks; locked: (keyof Checks)[] };
  stages?: { name: string; tenant: string | null; requiresPrevious: boolean }[];
  evidence?: string[];
  deployWindow?: string | null;
  /** When the app noticed its settings file had been edited outside the app. */
  settingsChangedOutside?: string | null;
  /** The settings lock kept in the target tenant. */
  settingsLock?: SettingsLock;
  /** The product's public discussions page. */
  discussions?: string | null;
  /** Plan, impact and drift only: deploy and rollback are off. */
  readOnly?: boolean;
  canApprove?: boolean;
  canAdmin?: boolean;
  /** May look at deployments and nothing else. */
  viewOnly?: boolean;
  spaceLow?: string | null;
  credentials?: string[];
  update?: { current: string; latest: string; url: string } | null;
  setup?: SetupState;
}
export interface GuideStep { id: string; done: boolean; where: 'settings' | 'new'; title: string; text: string }
export interface SetupState { complete: boolean; missing: string[]; guide?: GuideStep[]; started?: boolean }

export interface ScanObject {
  key: string;
  type: string;
  name: string;
  /** Its name in the target, when that is another one. */
  as?: string;
  status: 'new' | 'changed' | 'same';
  changedFields: number;
  /** This many objects share the type and name, so none can be chosen. */
  shared?: number;
}

export interface ScanResult {
  git?: GitOrigin;
  at: string;
  by: string;
  source: string;
  target: string;
  objects: ScanObject[];
  notMoved?: { type: string; label: string; many: string; names: string[] }[];
  onlyInTarget: number;
  targetOnly?: { key: string; type: string; name: string; deletable: boolean; needs?: 'deletes' | 'retire'; reason: string }[];
}

export interface JobRecord {
  id: string;
  kind: 'credential-find' | 'credential' | 'scan' | 'plan' | 'deploy' | 'rollback' | 'cleanup' | 'drift' | 'safety-check' | 'export' | 'find-values' | 'verify';
  runId: string | null;
  actor: string;
  /** waiting: stopped by a SailPoint rate limit before changing anything; `wait` says until when. */
  status: 'running' | 'succeeded' | 'failed' | 'waiting';
  step: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  wait?: { message: string; until: string };
  result?: any;
  /** The tenant asked the app to slow down; it carries on automatically. */
  slow?: { until: string; tenant: string; what: string };
  deploymentId?: string;
}

/** An object of a deployment that can be rolled back on its own. */
export interface RollbackObject { key: string; does: 'new' | 'changed' | 'deleted'; usedBy: string[]; heldBy?: string; partOf?: string; warning?: string }

export interface ActionState {
  /** Other deployments that change the same objects in the same tenant. */
  overlaps?: { id: string; ticket: string; kind: 'first' | 'newer' | 'later'; keys: string[] }[];
  offPlan?: string | null;
  canDeploy: boolean;
  cannotDeployReason: string | null;
  canRollback: boolean;
  /** Some objects of it can be rolled back on their own. */
  canRollbackSome?: boolean;
  canVerify?: boolean;
  cannotRollbackReason: string | null;
  /** After a rollback: objects this deployment added that are still in the target. */
  leftToDelete?: string[];
  /** The rest is deleted automatically once SailPoint's allowance is there again. */
  goesOnDeleting?: boolean;
  canRetryCleanup?: boolean;
  cannotRetryCleanupReason?: string | null;
  busy: boolean;
  addedObjects?: { key: string; warning: string | null }[];
  /** A deploy that stopped part-way for a reason that passes: resume it, or roll back what was written. */
  paused?: { since: string; reason: 'rate' | 'sign-in' | 'unavailable' | 'busy' | 'stopped' | string; message: string; until: string | null; resumeBy: string; written: string[]; partly?: string; resumes?: boolean; importing?: number } | null;
  /** Objects the deploy held back (the target refused them for a switched-off feature). */
  secretsNotSet?: string[];
  heldBack?: { key: string; reason: string; because?: string; triedAgainAt?: string }[];
  canDeployHeldBack?: boolean;
  cannotDeployHeldBackReason?: string | null;
  /** Fix and plan again, or withdraw: the author or an admin, before anything is deployed. */
  canChange?: boolean;
  cannotChangeReason?: string | null;
  withdrawn?: { by: string; at: string; reason: string } | null;
}

export interface TicketStatus {
  system: string;
  found: boolean;
  approved: boolean;
  status: string;
  url?: string;
}

export interface Dependency {
  key: string;
  reason: 'missing' | 'differs';
  neededBy: { key: string; path: string }[];
}

export interface DependencyResult {
  required: Dependency[];
  optional: Dependency[];
  unresolved: { key: string; path: string; type: string; name: string }[];
  comparedAt: string | null;
}

export interface DriftReport {
  stage: string;
  tenant: string;
  at: string;
  by: string;
  baselineCreated?: boolean;
  baselineAt: string;
  added: string[];
  removed: string[];
  changed: Record<string, string[]>;
  adopted: string[];
  started?: string[];
  accepted?: { by: string; at: string; reason?: string };
}

export interface DriftStage {
  /** Changed only through deployments: a change by hand is a violation. */
  onlyDeployments?: boolean;
  stage: string;
  tenant: string | null;
  latest: DriftReport | null;
  count: number;
  everyHours: number;
  running: boolean;
  lastJob: JobRecord | null;
}

export interface Digest {
  summary: string;
  lines: string[];
  waitingApproval: number;
  readyToDeploy: number;
  needsAttention: number;
  drift: number;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  keys: string[];
  canaries: string[];
  checks: Partial<Checks>;
  includeDependencies: 'required' | 'all' | false;
  title: string;
  createdBy: string;
  createdAt: string;
  readOnly: boolean;
}

// ------------------------------------------------------------------------------------ settings

export interface RoleRule { groups: string[]; users: string[]; }
/** One level of approval. */
export interface ApprovalLevel { name: string; groups: string[]; users: string[]; count: number; when: 'always' | 'production' | 'risk' }
export interface ChangeWindow { days?: number[]; start: string; end: string; time_zone?: string; stages?: string[]; }
export interface FreezePeriod { from: string; to: string; time_zone?: string; reason?: string; stages?: string[]; }
export interface Substitution { find: string; replace: string; mode?: 'exact' | 'contains'; types?: string[]; path?: string; }
export interface SmokeCheck { name: string; kind: 'url' | 'search'; url?: string; status?: number; contains?: string; index?: string; query?: string; compare?: string; count?: number; stages?: string[] }
export interface Settings {
  checks: Checks;
  locked_checks: (keyof Checks)[];
  deploy: { deploy_via: 'auto' | 'spconfig' | 'confighub'; respect_confighub_approvals: boolean; backup_after_deploy: boolean; backup_before_deploy: boolean; record_in_confighub: boolean; confighub_records_keep: number;
    confighub_record_prefix: string; confighub_backup_prefix: string; allow_warnings: boolean; read_only?: boolean; check_updates?: boolean; public_reports?: boolean };
  people: {
    admins: RoleRule; authors: RoleRule; deployers: RoleRule; viewers: RoleRule;
    forbid_approver_as_deployer: boolean; reminder_hours: number; valid_days: number; valid_days_production: number;
    levels: { check: boolean; levels: ApprovalLevel[]; other_levels: ApprovalLevel[] | null }; guard_identity_profiles?: boolean; open_listed_only: boolean; lock_in_tenant?: boolean; require_ticket: boolean;
  };
  change_windows: ChangeWindow[];
  freeze_periods: FreezePeriod[];
  smoke_checks: SmokeCheck[];
  practices: { on: string[]; names: { type: string; pattern: string }[] };
  deploy_rights: { types: string[]; groups: string[]; users: string[] }[];
  environments: Record<string, { substitutions: Substitution[] }>;
  evidence: { folder?: string; azure_blob?: boolean; s3?: { bucket: string; prefix?: string; region?: string }; keep_copies_days?: number; keep_deployments_days?: number; clean_live?: boolean };
  compare: { every_hours: number };
  drift: { every_hours: number; keep_days: number; only_deployments: string[] };
  digest: { at?: string; time_zone?: string; days?: number[]; send_when_empty?: boolean };
  notifications: { events: string[]; email: { to: string[]; approver_group: boolean; requester: boolean }; time_zone?: string };
  ticket: { system: 'none' | 'servicenow' | 'jira'; require_approved: boolean; post_updates: boolean; approved_values: string[]; attach_evidence?: boolean; close_as?: string };
  stages: { name: string; target_prefix: string; requires_previous?: boolean }[];
  limits: { blocked_types: string[]; max_objects: number; max_searches_per_plan?: number; people_looked_at?: number; keep_earlier_plans?: number; rate_limits: RateLimits; resume_after_wait?: boolean; network: NetworkSettings };
  app_url: string;
  /** "Open in the app" links in notifications: on or off, the port the open app answers on, an optional link page. */
  links?: { desktop: boolean; port: number; page: string };
  default_canaries: string[];
  extras: Extras;
}
export interface ConnectionField { key: string; label: string; secret: boolean; hint?: string; choices?: string[]; }
export interface ConnectionGroup { id: string; label: string; hint?: string; fields: ConnectionField[]; }
export interface ConnectionState { key: string; set: boolean; source: 'screen' | 'server' | null; value?: string; setAt?: string; setBy?: string; }
export interface TenantComparison {
  /** Objects with another name on the two sides. */
  named?: Record<string, { left: string; right: string }>;
 at: string; by: string; left: string; right: string; onlyLeft: string[]; onlyRight: string[]; changed: Record<string, { path: string; left: string; right: string; diff?: TextDiff }[]>; more?: Record<string, number>; same: number }
/** An object as a deployment found it or wrote it. */
export interface ObjectVersion { at: string; run: string; side: 'before' | 'after'; ticket: string; by: string; absent?: boolean; fields?: string[] }

/** What SailPoint says about the token or client of a connection. */
export interface Credential {
  prefix: string; tenant: string; works: boolean; problem?: string; kind: 'token' | 'client' | 'unknown'; name?: string; owner?: string; ownerActive?: boolean;
  expires?: string; never?: boolean; lastUsed?: string; timeZone?: string; checkedAt: string; note?: string;
}

export interface SettingsView {
  /** The tenants of the path, and which of them is Production. */
  approvalPath?: { stage: string; tenant: string; production: boolean }[];
  unknownPeople?: { given: string; is: string | null; by?: 'display' | 'email'; full?: string; choose?: string[] }[];
  levelPeople?: { levels: (number | null)[]; other_levels: (number | null)[] };
  /** Approval rules of an older version that became levels. */
  carriedRules?: string[];
  levelProblems?: { production: string | null; others: string | null };
  strictRules?: boolean;
  pendingRules?: { id: string; at: string; by: string; lines: [string, string, string][]; mine: boolean; until: string } | null;
  /** The settings lock kept in the target tenant. */
  lock?: SettingsLock;
  settings: Settings;
  version: string;
  canEdit: boolean;
  editReason?: string;
  stages: string[];
  fileOnly: string[];
  lastChange?: { at: string; by: string; sections: string[] };
  changed?: string[];
  /** People given by email address, display name or uid, with the user name that was saved. */
  meant?: { given: string; is: string; full?: string }[];
  practices?: { id: string; label: string; detail: string }[];
  gitCopies?: Record<string, { at: string; tenant: string; branch: string; changed: number; commit: string | null; error?: string }>;
  sourceParts?: { id: string; label: string; detail: string }[];
  connections?: { groups: ConnectionGroup[]; states: Record<string, ConnectionState>; credentials?: Credential[] };
  setup?: SetupState;
  /** Where the server keeps its records (admins only). */
  storage?: { folder: string; settingsFile: string | null; deployments: number; freeBytes: number | null; keyFrom: 'environment' | 'file'; usedBytes?: number; largest?: { id: string; bytes: number }[] };
  groupsFrom?: string | null;
  alone?: boolean;
  you?: { name: string; isTenantAdmin: boolean; source: 'sign-in' | 'SailPoint' | 'unknown' };
}

/** SailPoint's per-tenant limits on the rate-limited write calls the app makes. */
export interface RateLimit { per: number; minutes: number }
export interface RateLimits { confighub_deploys: RateLimit; confighub_uploads: RateLimit; connector_rule_deletes: RateLimit }

export interface NetworkSettings { proxy: string; no_proxy: string; ca_file: string }

export interface VisibilityCheck {
  tenant: string;
  side: 'source' | 'target';
  level: string[] | null;
  scopes: string[] | null;
  counts: { type: string; exported: number; second: number | null; via: string; agrees: boolean | null }[];
  problems: string[];
  warnings?: string[];
  cautions?: { id: string; text: string }[];
  notes: string[];
}

/** What the app has learned about each tenant from SailPoint's answers (Settings › Platform). */
export interface PlatformView {
  tenants: {
    tenant: string;
    editedOutside: string | null;
    features: { feature: string; status: 'off' | 'fixed'; plain: string; next: string; firstSeen: string; lastSeen: string; count: number; fixedBy: string | null }[];
    limits: { call: string; source: 'published' | 'learned'; published: string | null; keptTo: string; refusalDays: string[]; lasting: boolean; lastSeen: string }[];
    notices: { id: string; kind: string; plain: string; next: string; firstSeen: string; lastSeen: string; count: number }[];
  }[];
  published?: { tenant: string; calls: { call: string; per: number; minutes: number; keptTo: number; used: number }[] }[];
  rulesVersion: string;
  canChange: boolean;
  apis?: { olderEnd?: string; calls: { method: string; path: string; about: string; older?: string[]; experimental?: boolean; deprecated?: boolean; used?: string[]; ends?: string; troubles: { tenant: string; state: 'older' | 'gone' }[] }[]; checked: { tenant: string; at: string }[] };
}

/** A person in the target chosen as owner in place of a sandbox owner the target doesn't have. */
export interface OwnerChoice { from: string; to: string; id: string; standIn?: boolean }

export interface Person { id: string; name: string; displayName: string; email: string; state: string }

export interface OwnerSearch { people: Person[]; signedIn: Person | null; tenant: string }

export interface SecretEnv { key: string; field: string; tenant: string; env: string }

/** One field of one object, with a value for each tenant. A secret holds the name of a variable. */
export interface ValueRow { key: string; field: string; secret: boolean; values: Record<string, string>; now?: Record<string, string>; newIn?: string[] }
export interface ValueTable { ask?: string[]; tenant?: string; file?: { name: string; base64: string }; rows: ValueRow[]; problems: string[]; tenant_values: TenantValue[]; secret_env: SecretEnv[]; csv: string; properties: Record<string, string>; names: Record<string, Record<string, string>> }

/** A change nobody made through a deployment. */
export interface OutsideChange {
  stage: string; tenant: string; key: string; change: 'added' | 'deleted' | 'changed'; fields: string[];
  who: { at: string; actor: string; action: string }[] | null;
  after: string; foundAt: string; end: '' | 'accepted' | 'deployment' | 'undone'; endAt: string | null; by: string | null;
}

/** A deployment that holds an object somebody searched for. */
export interface ObjectHit { id: string; objects: { key: string; does: 'new' | 'changed' | 'deleted' }[]; count: number }

/** The people behind the numbers of a plan, by name, for one object and one thing that happens to them. */
export interface PeopleGroup {
  key: string;
  what: string;
  total: number;
  query?: string;
  lookedAt?: { some: number; all: number };
  people: { id: string; name: string; user?: string; email?: string }[];
}
