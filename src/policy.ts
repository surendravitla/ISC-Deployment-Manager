/**
 * Deployment policy (separation of duties and safety rails). policy.json, every key optional:
 * {
 *   "forbid_self_approval": true,          author can't approve their own change
 *   "forbid_approver_as_deployer": true,   an approver can't deploy it
 *   "require_ticket": true,
 *   "confighub_approval": "auto",          "required" | "auto" (respect it if switched on) | "ignore"
 *   "blocked_types": [],
 *   "max_objects": 5000,                   Config Hub's documented draft-deploy limit
 *   "rate_limits": { "confighub_deploys": { "per": 5, "minutes": 10 }, ... }   SailPoint's per-tenant limits (ratelimit.ts)
 *   "allow_warnings": false,               plan warnings block apply
 *   "auto_rollback": false,                roll back when verify finds unexpected changes
 *   "rollback_delete_added": false,        automatic rollbacks also delete objects the deployment added
 *   "verify_wait_seconds": 120,            time for identity processing before the after-checks
 *   "roles": {                             empty = anyone signed in (approvers: anyone but the author)
 *     "authors":   { "groups": [], "users": [] },
 *     "approvers": { "groups": ["Deployment Approvers"], "users": [] },
 *     "deployers": { "groups": ["Deployment Operators"], "users": [] },
 *     "viewers":   { "groups": [], "users": [] }      who may open Deployments at all; empty = anyone signed in
 *   },
 *   "notifications": { "events": [...], "email": { "to": [], "approver_group": true } },
 *   "ticket": { "system": "none" | "servicenow" | "jira", "require_approved": false, "post_updates": true,
 *               "approved_values": ["approved"] },
 *   "app_url": "https://deployments.example.com",  the web version's address, for "Open in the browser" links
 *   "links": { "desktop": true, "port": 47613, "page": "" },  "Open in the app" links (see integrations.ts)
 *   "default_canaries": []
 * }
 * Secrets for notifications and tickets come from environment variables, never this file.
 */
import { readText } from './text';
import { existsSync, readFileSync } from 'node:fs';
import { Job } from './confighub';
import type { ApprovalRequirement } from './governance';
import { DEFAULT_RATE_LIMITS, RateLimits } from './ratelimit';
import { DEFAULT_EXTRAS, Extras, validateExtras } from './extras';
import type { Analysis } from './analysis';
import { needsWindow, peopleAffected, requirementStates, windowProblem } from './governance';

export interface Policy {
  forbid_approver_as_deployer: boolean;
  /** Who looks at a plan, and in which order. */
  approval_levels: ApprovalLevels;
  /** Hours without an answer after which the people who are asked get a reminder. 0: none. */
  approval_reminder_hours: number;
  /** Days an approval counts. 0: until the plan changes. */
  approval_valid_days: number;
  /** The same for Production, where it always has an end. */
  approval_valid_days_production: number;
  /** The same in hours, for a rule like "deployed within a day of the approval". It counts instead of the days; 0: the days count. */
  approval_valid_hours_production: number;
  /** Approval rules of an older version, as they were carried over. */
  carried?: string[];
  /** A changed or new identity profile is only deployed in a change window. */
  guard_identity_profiles?: boolean;
  /** With people listed under roles.viewers: SailPoint tenant admins need to be listed too. */
  open_listed_only: boolean;
  require_ticket: boolean;
  confighub_approval: 'required' | 'auto' | 'ignore';
  blocked_types: string[];
  max_objects: number;
  /** Most searches one plan makes in the target for impact counts and owner and entitlement checks. */
  max_searches_per_plan: number;
  /** People looked at for each identity profile whose values change: more take longer and miss less. */
  people_looked_at: number;
  /** Earlier plans of one deployment whose tenant exports are kept; older ones keep their plan, approvals and report only. */
  keep_earlier_plans?: number;
  /**
   * SailPoint's per-tenant limits on the rate-limited write calls the app makes (Configuration Hub deploys and
   * uploads, connector rule deletions). Shared by everyone writing to the tenant. See ratelimit.ts.
   */
  rate_limits: RateLimits;
  /** After a wait for a rate limit, start the same deploy, rollback or delete again at the given time (while the app is open). */
  resume_after_wait: boolean;
  /** A company proxy and an extra trusted certificate for reaching SailPoint (empty: none). No passwords here. */
  network: { proxy: string; no_proxy: string; ca_file: string };
  allow_warnings: boolean;
  /** Plan, impact and drift only: nothing is written to a tenant, so read-only connections are enough. */
  read_only: boolean;
  /** Look for a newer release on GitHub (version number only). */
  check_updates: boolean;
  /** "Report a problem" offers to open an issue on the project's public GitHub page. The file can be saved either way. */
  public_reports: boolean;
  auto_rollback: boolean;
  rollback_delete_added: boolean;
  /** Source connections tested by plan and verify: related (touched or referenced), all, or none. */
  source_checks: 'related' | 'all' | 'none';
  /**
   * How changes are applied: "spconfig" (default) imports with SailPoint's SP-Config import API, no
   * draft needed; "confighub" uploads to Configuration Hub, prepares a draft and deploys it.
   */
  /** auto (default): SP-Config import for the types it supports, each type's own API for the rest. */
  deploy_via: 'auto' | 'spconfig' | 'confighub';
  /**
   * The tenants use Configuration Hub's own approvals: every deploy goes through a Configuration Hub draft
   * and waits for that approval, so nothing gets around it. Overrides deploy_via and confighub_approval.
   */
  respect_confighub_approvals: boolean;
  /** After each deploy, ask Configuration Hub for a backup of the target named after the ticket. */
  backup_after_deploy: boolean;
  /** Before each deploy, take such a backup and wait for it. Without it nothing is written. */
  backup_before_deploy: boolean;
  /** After each deploy, upload exactly what was deployed to Configuration Hub's Uploads, named after the ticket. */
  record_in_confighub: boolean;
  /**
   * How many of the app's own records to keep in Configuration Hub's Uploads (0 = all). Older ones are deleted
   * after each new record; only uploads whose names start with RECORD_PREFIX are ever touched.
   */
  confighub_records_keep: number;
  /** Start of every record's name in Uploads; pruning only touches uploads that start with it. */
  confighub_record_prefix: string;
  /** Start of the name of each backup after a deploy; the ticket follows. */
  confighub_backup_prefix: string;
  verify_wait_seconds: number;
  roles: Record<RoleName, RoleRule>;
  notifications: NotificationSettings;
  ticket: TicketSettings;
  app_url: string;
  /**
   * Links in notifications that open the desktop app: on or off, the port the open app answers on (this computer
   * only), and an optional link page (a static page, for example on GitHub Pages) that also starts a closed app.
   */
  links: { desktop: boolean; port: number; page: string };
  default_canaries: string[];
  /** Default checks for every deployment. Authors may change any check not listed in locked_checks. */
  checks: Partial<Checks>;
  locked_checks: (keyof Checks)[];
  /** Deployment path, in order. Without it there is one stage: the ISC_DST tenant. */
  stages: Stage[];
  /** Values that differ between environments, replaced in the bundle per stage (or tenant name). */
  environments: Record<string, { substitutions: Substitution[] }>;
  /** When deploys may happen. Empty = any time. */
  change_windows: ChangeWindow[];
  freeze_periods: FreezePeriod[];
  /** Checks of your own after each deploy. */
  smoke_checks: SmokeCheck[];
  /** Good practice: the checks that are on, and how objects are to be named (* stands for anything). */
  practices?: { on: string[]; names: { type: string; pattern: string }[] };
  /** Who may deploy which object types, for those that not every deployer may. */
  deploy_rights: DeployRight[];
  /** Copies of the evidence (plan, approvals, deploy, verification, report) kept outside the app. */
  evidence: EvidenceSettings;
  /** Regular check for changes made directly in the target tenants (not through this app). */
  compare: CompareSettings;
  drift: DriftSettings;
  /** A regular summary for approvers and deployers of what is waiting for them. */
  digest: DigestSettings;
  /** Templates the admin provides to every author (authors can also save their own in the app). */
  templates: TemplateSpec[];
  /** Feature switches, values per tenant, secrets by environment variable, Git, network address (see extras.ts). */
  extras: Extras;
}

export interface TemplateSpec {
  name: string;
  description?: string;
  /** Objects as TYPE::name. */
  keys: string[];
  canaries?: string[];
  checks?: Partial<Checks>;
  include_dependencies?: 'required' | 'all' | false;
  title?: string;
}

export interface CompareSettings {
  /** Hours after which the last comparison of two tenants is made again by itself (0 = only when someone asks for it). */
  every_hours: number;
}

export interface DriftSettings {
  /** Hours between checks (0 = only when someone presses "Check now"). */
  every_hours: number;
  /** Days the changes made outside the app are kept, for whoever has to account for them. */
  keep_days: number;
  /** Stages that are changed only through deployments: a change made by hand is a violation, told to the admins. */
  only_deployments?: string[];
  /** Stages to watch; empty = all. */
  stages?: string[];
  /** Object types to compare; empty = the app's usual types. */
  types?: string[];
}

export interface DigestSettings {
  /** "HH:MM" each day it is due; empty = off. */
  at?: string;
  time_zone?: string;
  /** ISO weekdays (1 = Monday); empty = Monday to Friday. */
  days?: number[];
  /** Send even when nothing is waiting (default false). */
  send_when_empty?: boolean;
}

export interface Checks {
  /** Source connections tested before and after: related to the change, all, or none. */
  source_checks: 'related' | 'all' | 'none';
  /** connection: credential check; deep: also SailPoint's configuration test and a cluster ping. */
  source_check_depth: 'connection' | 'deep';
  /** test_identities: SoD on the test identities; tenant: also estimate new violations across everyone. */
  sod: 'test_identities' | 'tenant';
  /** Count who gains or loses roles and access profiles. */
  access_impact: boolean;
  /** manual: the identities the author lists; auto: also pick a few from each affected group. */
  test_identities: 'manual' | 'auto';
  auto_test_identities_per_group: number;
  /** Have SailPoint preview the import while planning (changes nothing). */
  import_preview: boolean;
  /** After deploy, export the target again: deployed objects must match the plan; other changes are reported. */
  config_check_after_deploy: boolean;
  verify_wait_seconds: number;
  /** When verification fails: report only, roll back, or roll back and delete added objects. */
  on_verify_failure: 'report' | 'rollback' | 'rollback_delete';
  /** Re-check sources and test identities this many hours after a verified deploy (0 = off). */
  watch_after_hours: number;
}

export const CHECK_KEYS: (keyof Checks)[] = [
  'source_checks', 'source_check_depth', 'sod', 'access_impact', 'test_identities', 'auto_test_identities_per_group',
  'import_preview', 'config_check_after_deploy', 'verify_wait_seconds', 'on_verify_failure', 'watch_after_hours',
];

export interface Stage {
  name: string;
  /** Environment variable prefix of this stage's API client (e.g. ISC_DST, ISC_PRD). */
  target_prefix: string;
  /** Only bundles already deployed and verified in the previous stage may be deployed here. */
  requires_previous?: boolean;
}

export interface Substitution {
  find: string;
  replace: string;
  /** exact: the whole value must equal find; contains (default): replace inside values. */
  mode?: 'exact' | 'contains';
  /** Limit to these object types. */
  types?: string[];
  /** Limit to values under this field path, e.g. "connectorAttributes.url". */
  path?: string;
}

export interface ChangeWindow {
  /** ISO weekdays, 1 = Monday ... 7 = Sunday. Empty = every day. */
  days?: number[];
  /** "HH:MM" in time_zone; a window may cross midnight (22:00 to 02:00). */
  start: string;
  end: string;
  time_zone?: string;
  /** Limit to these stages; empty = all. */
  stages?: string[];
}

export interface FreezePeriod {
  from: string;
  to: string;
  /** Whose days they are; UTC when it isn't said. */
  time_zone?: string;
  reason?: string;
  stages?: string[];
}

/** A check of your own after each deploy. One that fails counts like any other failed check. */
export interface SmokeCheck {
  name: string;
  kind: 'url' | 'search';
  /** url: the address, the status it has to answer with (200), and a text that has to be in the answer. */
  url?: string;
  status?: number;
  contains?: string;
  /** search: SailPoint's own search language, and how many have to be found. */
  index?: 'identities' | 'accessprofiles' | 'roles' | 'entitlements';
  query?: string;
  compare?: 'at_least' | 'at_most' | 'exactly';
  count?: number;
  stages?: string[];
}

/** Only these people deploy and roll back deployments with objects of these types. */
export interface DeployRight { types: string[]; groups: string[]; users: string[] }

/** One level of approval: who answers, how many of them, and for which deployments. */
export interface ApprovalLevel {
  name: string;
  groups: string[];
  /** Nobody named, and no group: anyone who is signed in, except the author. */
  users: string[];
  count: number;
  /** risk: something is deleted, people's access changes, or the risk is medium or high. */
  when: 'always' | 'production' | 'risk';
}
export interface ApprovalLevels {
  /** The developer writes a note about each point that needs attention, and nobody is asked before that. */
  check: boolean;
  /** One to three, in their order. None: nobody approves, for somebody who works alone. */
  levels: ApprovalLevel[];
  /** For deployments that don't go to Production. Null: the same levels. */
  other_levels: ApprovalLevel[] | null;
}
export const MOST_LEVELS = 3;

export interface EvidenceSettings {
  /** A folder (a network share or a synced SharePoint/OneDrive folder) to copy each deployment's evidence to. */
  folder?: string;
  /** Upload to Azure Blob Storage using the container SAS URL in EVIDENCE_AZURE_SAS_URL. */
  azure_blob?: boolean;
  /** Upload to S3 (bucket and prefix; credentials from the usual AWS environment variables). */
  s3?: { bucket: string; prefix?: string; region?: string };
  /** Days after its last step that a finished deployment keeps its full copies of the tenant, which a rollback needs. 0 or absent: always. */
  keep_copies_days?: number;
  /** Days after its last step that a finished deployment is kept at all. 0 or absent: always. */
  keep_deployments_days?: number;
  /** The days count for a deployment that can still be rolled back as well. Off: those stay. */
  clean_live?: boolean;
}

/** admins change the settings; nobody can while it is empty. */
export type RoleName = 'authors' | 'approvers' | 'deployers' | 'admins' | 'viewers';
export interface RoleRule {
  groups: string[];
  users: string[];
}
export type NotifyEvent = 'planned' | 'approved' | 'rejected' | 'deployed' | 'verify_passed' | 'verify_failed' | 'rolled_back' | 'failed' | 'watch_passed' | 'watch_failed' | 'drift_found' | 'credential_ends' | 'digest';
export interface NotificationSettings {
  events: NotifyEvent[];
  email: { to: string[]; approver_group: boolean; /** Whoever asked for a deployment hears what becomes of it. */ requester: boolean };
  /** The time zone of the times in messages. Empty: that of the person a message is about. */
  time_zone?: string;
}
export interface TicketSettings {
  system: 'none' | 'servicenow' | 'jira';
  require_approved: boolean;
  post_updates: boolean;
  approved_values: string[];
  /** After the checks and after a rollback, put the evidence (.zip) on the ticket. */
  attach_evidence?: boolean;
  /** Once everything passed in the last stage: the Jira transition, or the state ServiceNow gets. Empty: the ticket stays open. */
  close_as?: string;
}

export const DEFAULT_POLICY: Policy = {
  forbid_approver_as_deployer: true,
approval_levels: { check: true, levels: [{ name: 'Technical review', groups: [], users: [], count: 1, when: 'always' }, { name: 'Manager approval', groups: [], users: [], count: 1, when: 'risk' }], other_levels: [{ name: 'Approval', groups: [], users: [], count: 1, when: 'always' }] },
  approval_reminder_hours: 24,
  approval_valid_days: 30,
  approval_valid_days_production: 7,
  approval_valid_hours_production: 0,
  open_listed_only: false,
  read_only: false,
  check_updates: true,
  public_reports: true,
  require_ticket: true,
  confighub_approval: 'auto',
  blocked_types: [],
  max_objects: 5000,
  max_searches_per_plan: 200,
  people_looked_at: 300,
  keep_earlier_plans: 3,
  rate_limits: structuredClone(DEFAULT_RATE_LIMITS),
  resume_after_wait: true,
  network: { proxy: '', no_proxy: '', ca_file: '' },
  allow_warnings: false,
  auto_rollback: false,
  rollback_delete_added: false,
  source_checks: 'related',
  deploy_via: 'auto',
  respect_confighub_approvals: false,
  backup_after_deploy: false,
  backup_before_deploy: false,
  record_in_confighub: false,
  confighub_records_keep: 5,
  confighub_record_prefix: 'RECORD ONLY - do not deploy: ',
  confighub_backup_prefix: 'After deployment ',
  verify_wait_seconds: 120,
  roles: {
    authors: { groups: [], users: [] }, approvers: { groups: [], users: [] }, deployers: { groups: [], users: [] },
    admins: { groups: [], users: [] }, viewers: { groups: [], users: [] },
  },
  notifications: {
    events: ['planned', 'approved', 'rejected', 'deployed', 'verify_passed', 'verify_failed', 'rolled_back', 'failed', 'watch_failed', 'drift_found', 'digest'],
    email: { to: [], approver_group: true, requester: true },
  },
  ticket: { system: 'none', require_approved: false, post_updates: true, approved_values: [] },
  app_url: '',
  links: { desktop: true, port: 47613, page: '' },
  default_canaries: [],
  checks: {},
  locked_checks: [],
  stages: [],
  environments: {},
  change_windows: [],
  freeze_periods: [],
  smoke_checks: [],
  deploy_rights: [],
  evidence: {},
  compare: { every_hours: 1 },
  drift: { every_hours: 0, keep_days: 365 },
  digest: {},
  templates: [],
  extras: structuredClone(DEFAULT_EXTRAS),
};

export const DEFAULT_CHECKS: Checks = {
  source_checks: 'related',
  source_check_depth: 'connection',
  sod: 'test_identities',
  access_impact: true,
  test_identities: 'manual',
  auto_test_identities_per_group: 2,
  import_preview: true,
  config_check_after_deploy: true,
  verify_wait_seconds: 120,
  on_verify_failure: 'report',
  watch_after_hours: 0,
};

/** The admin's default checks: policy.checks, with older top-level settings still honoured. */
export function policyChecks(policy: Policy): Checks {
  const legacy: Partial<Checks> = {
    source_checks: policy.source_checks,
    verify_wait_seconds: policy.verify_wait_seconds,
    on_verify_failure: policy.auto_rollback ? (policy.rollback_delete_added ? 'rollback_delete' : 'rollback') : 'report',
  };
  return { ...DEFAULT_CHECKS, ...legacy, ...policy.checks };
}

export type ChoiceSource = 'default' | 'author' | 'locked';

/** Checks for one deployment: the admin's defaults, changed by the author where not locked. */
export function resolveChecks(policy: Policy, requested: Partial<Checks> = {}): { checks: Checks; chosen: Record<keyof Checks, ChoiceSource>; refused: string[] } {
  const base = policyChecks(policy);
  const locked = new Set(policy.locked_checks);
  const checks = { ...base };
  const chosen = {} as Record<keyof Checks, ChoiceSource>;
  const refused: string[] = [];
  for (const k of CHECK_KEYS) {
    chosen[k] = locked.has(k) ? 'locked' : 'default';
    if (!(k in requested) || requested[k] === undefined || requested[k] === base[k]) continue;
    if (locked.has(k)) {
      refused.push(k);
      continue;
    }
    (checks as any)[k] = requested[k];
    chosen[k] = 'author';
  }
  return { checks, chosen, refused };
}

/** Whether a new object without values of its own is refused in this stage. Only where the values can be given at all. */
export const blocksMissingValues = (policy: Policy, stage: string): boolean => {
  if (!policy.extras.features.tenant_values) return false;
  const all = stagesOf(policy).map((s) => s.name);
  return (policy.extras.missing_values[stage] ?? (all.length > 1 && all[all.length - 1] === stage ? 'block' : 'warn')) === 'block';
};

/** The stages of the deployment path (one default stage when none are configured). */
export function stagesOf(policy: Policy): Stage[] {
  return policy.stages.length ? policy.stages : [{ name: 'target', target_prefix: 'ISC_DST' }];
}

const days = (v: unknown, usual: number, most: number): number => { const n = Math.floor(Number(v ?? usual)); return Number.isFinite(n) && n >= 0 ? Math.min(most, n) : usual; };

const rule = (x: any): { groups: string[]; users: string[] } => ({ groups: Array.isArray(x?.groups) ? x.groups.map(String) : [], users: Array.isArray(x?.users) ? x.users.map(String) : [] });
const level = (x: any, i: number): ApprovalLevel => ({ name: String(x?.name ?? '').trim() || `Level ${i + 1}`, ...rule(x), count: Math.min(10, Math.max(1, Math.floor(Number(x?.count ?? 1)) || 1)),
  // Anything else asks more often, never less.
  when: ['always', 'production', 'risk'].includes(x?.when) ? x.when : 'always' });

/**
 * The levels of the settings file. One of an older version has a number of approvals, a list of approvers and maybe rules that ask for more:
 * they become levels, so that nobody is asked less than before. What had no room is added to the last level.
 */
function levelsFrom(d: ApprovalLevels, f: Record<string, any>, carried: string[]): ApprovalLevels {
  const now = f.approval_levels ?? {}, check = now.check !== false;
  if (Array.isArray(now.levels)) return { check, levels: now.levels.slice(0, MOST_LEVELS).map(level), other_levels: Array.isArray(now.other_levels) ? now.other_levels.slice(0, MOST_LEVELS).map(level) : null };
  const n = days(f.min_approvals, d.levels.length ? 1 : 0, 10), levels: ApprovalLevel[] = n ? [{ name: 'Approval', ...rule(f.roles?.approvers), count: n, when: 'always' }] : [];
  for (const r of Array.isArray(f.approval_rules) ? f.approval_rules : []) {
    const w = r?.when ?? {}, bare = !w.types?.length && !w.high_findings && w.risk_at_least === undefined && w.people_over === undefined, lastStage = f.stages?.at?.(-1)?.name, prod = bare && w.stages?.length === 1 && w.stages[0] === lastStage, onlyRisk = !w.types?.length && !w.stages?.length && (w.risk_at_least === 'medium' || w.people_over !== undefined), name = String(r?.name ?? 'Rule');
    const made = level({ name, ...rule(r?.require), count: r?.require?.count, when: onlyRisk ? 'risk' : prod ? 'production' : 'always' }, levels.length), last = levels[levels.length - 1];
    if (levels.length < MOST_LEVELS) { levels.push(made); carried.push(name); continue; }
    const wide = [last, made].some((x) => !x.groups.length && !x.users.length);
    Object.assign(last, { name: `${last.name}, ${name}`.slice(0, 60), count: Math.max(last.count, made.count), when: last.when === made.when ? last.when : 'always', groups: wide ? [] : [...new Set([...last.groups, ...made.groups])], users: wide ? [] : [...new Set([...last.users, ...made.users])] });
    carried.push(name);
  }
  return { check, levels, other_levels: null };
}

/** Everybody who approves at some level. Nobody named somewhere: anyone signed in. */
export function allApprovers(l: ApprovalLevels): { groups: string[]; users: string[] } {
  const all = [...l.levels, ...(l.other_levels ?? [])];
  return all.some((x) => !x.groups.length && !x.users.length) ? { groups: [], users: [] } : { groups: [...new Set(all.flatMap((x) => x.groups))], users: [...new Set(all.flatMap((x) => x.users))] };
}

const TEST_NAME = /(^|[^a-z])(qa|test|uat|stag|staging|dev|sandbox|sb)([^a-z]|$)/i;

/**
 * Whether a deployment goes to Production: the last stage of the path, or the only target, unless its name says that it is a test
 * tenant. The same rule colors the strip at the top of the pages. What a pipeline deploys is found by its tenant (`production`).
 */
export function isProduction(policy: Policy, p: { stage?: string; target?: string; production?: boolean }): boolean {
  if (p.production !== undefined) return p.production;
  if (TEST_NAME.test(p.stage ?? '') || TEST_NAME.test(p.target ?? '')) return false;
  const all = stagesOf(policy), i = all.findIndex((s) => s.name === (p.stage ?? 'target'));
  return i < 0 || i === all.length - 1;
}

/** One person on their own computer ("Just me"): there is nobody else to approve. What is saved in Settings still counts. */
/** What the records are worth as proof where the app runs on people's own computers; null on a server, where people have no access to the files. */
export function recordNote(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!env.ISCDM_FOLDER_FILE) return null;
  return env.ISCDM_ALONE === '1'
    ? "Not tamper-proof: these records were made and kept on one person's own computer, and that person can change the files. The app runs there for that person alone and asks for no approval."
    : 'Not tamper-proof: these records are kept in a folder the team shares, and everybody who can write to that folder can change its files, approvals included. The app shows a changed or missing line of the activity, but not one made up with care. For records nobody can change, use the company server, or copy the evidence to storage that keeps files unchangeable.';
}
export const worksAlone = (): boolean => process.env.ISCDM_ALONE === '1';

export function loadPolicy(path?: string | null): Policy {
  const d = structuredClone(DEFAULT_POLICY);
  if (worksAlone()) Object.assign(d, { approval_levels: { check: true, levels: [], other_levels: null }, forbid_approver_as_deployer: false });
  if (!path || !existsSync(path)) return d;
  let f: Partial<Policy>;
  try {
    f = JSON.parse(readText(path)) as Partial<Policy>;
    if (!f || typeof f !== 'object' || Array.isArray(f)) throw new SyntaxError('no settings in it');
  } catch {
    // Never run on defaults when the settings can't be read: the rules a team set would silently stop applying.
    throw Object.assign(new Error(`The settings file can't be read: ${path} is damaged. Nothing can be planned or deployed until it is fixed. The settings as they were before the last save are in policy.previous.json beside it: check that file, then copy it over policy.json.`), { status: 503 });
  }
  const roles = { ...d.roles };
  for (const r of ['authors', 'approvers', 'deployers', 'admins', 'viewers'] as RoleName[]) {
    roles[r] = { groups: f.roles?.[r]?.groups ?? [], users: f.roles?.[r]?.users ?? [] };
  }
  const carried: string[] = [], levels = levelsFrom(d.approval_levels, f as Record<string, any>, carried);
  roles.approvers = allApprovers(levels);
  const { min_approvals: _n, approval_rules: _r, forbid_self_approval: _s, ...rest } = f as Record<string, any>;
  const p: Policy = {
    ...d, ...rest, roles, ...(carried.length ? { carried } : {}),
    notifications: { ...d.notifications, ...f.notifications, email: { ...d.notifications.email, ...f.notifications?.email } },
    ticket: { ...d.ticket, ...f.ticket },
    checks: { ...(f.checks ?? {}) },
    evidence: { ...(f.evidence ?? {}) },
    compare: { every_hours: Math.min(168, Math.max(0, Math.floor(Number(f.compare?.every_hours ?? d.compare.every_hours) || 0))) },
    drift: { ...d.drift, ...(f.drift ?? {}) },
    digest: { ...(f.digest ?? {}) },
    rate_limits: {
      confighub_deploys: { ...d.rate_limits.confighub_deploys, ...f.rate_limits?.confighub_deploys },
      confighub_uploads: { ...d.rate_limits.confighub_uploads, ...f.rate_limits?.confighub_uploads },
      connector_rule_deletes: { ...d.rate_limits.connector_rule_deletes, ...f.rate_limits?.connector_rule_deletes },
    },
    approval_levels: levels,
    approval_reminder_hours: days(f.approval_reminder_hours, d.approval_reminder_hours, 720), approval_valid_days: days(f.approval_valid_days, d.approval_valid_days, 365),
    approval_valid_days_production: Math.max(1, days(f.approval_valid_days_production, d.approval_valid_days_production, 90)), approval_valid_hours_production: days(f.approval_valid_hours_production, d.approval_valid_hours_production, 2160),
    network: { ...d.network, ...(f.network ?? {}) },
    links: { ...d.links, ...((f as any).links ?? {}) },
    extras: validateExtras((f as any).extras).extras,
  };
  if (p.respect_confighub_approvals) {
    p.deploy_via = 'confighub';
    p.confighub_approval = 'required';
  }
  return p;
}

export interface Approval {
  approver: string;
  decision: 'approve' | 'reject';
  /** A reject that asks the author for changes: the deployment is wanted, but not like this. */
  sendBack?: boolean;
  comment: string;
  at: string;
  bundleHash: string;
  /** Approval-rule groups the approver belonged to when approving. */
  inGroups?: string[];
  /** At which level it was given, and what that level was called: renamed or moved in Settings, it has to be given again. */
  level?: number;
  levelName?: string;
  /** In a pipeline: given in the app, which checked who may. */
  fromApp?: boolean;
  /** The review of the pull request, which a pipeline told of. */
  pullRequest?: boolean;
  /** The plan's cautions this approval acknowledged (approving acknowledges every caution shown). */
  acknowledged?: string[];
  /** Given in the app for a pipeline: the other names the pipeline may know this approver by. */
  alsoKnownAs?: string[];
  /** Given in the app, where the person's rights were checked: they are checked again when the deploy starts. */
  approverId?: string;
  /** Why it no longer counts, although it was given. */
  lapsed?: string;
}

export interface PlanLike {
  cautions?: { id: string }[];
  nameQuestions?: { answer?: string; by?: string }[];
  ticket?: string;
  author?: string;
  writers?: string[];
  bundleHash?: string;
  adds: string[];
  modifies: Record<string, unknown[]>;
  warnings: string[];
  blockers?: string[];
  approvalRequirements?: ApprovalRequirement[];
  stage?: string;
  /** Objects left out because Settings says never to deploy them to this tenant. */
  neverDeployed?: string[];
  risk?: { level: string };
  target?: string;
  production?: boolean;
  analysis?: Analysis;
  notesMissing?: { ref: string; text: string }[];
  toCheck?: { code: string; count: number };
  checked?: { code: string; by: string; at: string; notes?: Record<string, string> };
}

/** How many technical points the developer still has to check before anybody is asked to approve. 0 where nobody has to approve. */
export function stillToCheck(policy: Policy, plan: PlanLike, asks = requirementsNow(policy, plan).some((r) => r.count > 0)): number {
  return policy.approval_levels.check && plan.toCheck && plan.checked?.code !== plan.toCheck.code && asks ? plan.toCheck.count : 0;
}

export function checkPlan(policy: Policy, plan: PlanLike): string[] {
  const problems: string[] = [];
  if (policy.require_ticket && !plan.ticket) problems.push('A change ticket is required (--ticket).');
  const n = plan.adds.length + Object.keys(plan.modifies).length;
  if (n === 0) {
    const left = plan.neverDeployed ?? [];
    problems.push(left.length
      ? `Nothing to deploy: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ', ...' : ''} ${left.length === 1 ? 'is' : 'are'} listed under Never deploy to a tenant for this target, and the rest already matches.`
      : plan.cautions?.some((c) => c.id.startsWith('workflow-state:')) ? 'Nothing to deploy: only "on or off" is different, and that stays as it is in the target. To change it, plan again with "On or off as here".'
        : 'Nothing to deploy: the bundle already matches the target.');
  }
  if (n > policy.max_objects) problems.push(`${n} objects exceeds max_objects=${policy.max_objects}.`);
  const blocked = new Set(policy.blocked_types);
  for (const k of [...plan.adds, ...Object.keys(plan.modifies)]) {
    if (blocked.has(k.split('::')[0])) problems.push(`${k}: type is blocked by policy.`);
  }
  for (const b of plan.blockers ?? []) problems.push(b);
  for (const m of plan.notesMissing ?? []) problems.push(`No note yet about this point that needs attention: ${m.text} Write a line "Note ${m.ref}: your note" in a commit message, on GitHub also in the description of the pull request.`);
  if (plan.warnings.length && !policy.allow_warnings) problems.push(...plan.warnings.map((w) => `${w} (A warning blocks the plan unless an admin allows warnings under Settings, Deploying.)`));
  return problems;
}

/** Everybody who wrote a change, in lower case: whoever planned it now, before, or for an earlier stage. */
export const writersOf = (plan: Pick<PlanLike, 'author' | 'writers'>): Set<string> => new Set([plan.author ?? '', ...(plan.writers ?? [])].map((n) => n.toLowerCase()).filter(Boolean));

/** Until when an approval counts, or null: as long as the plan stays the same. For Production there is always an end. */
/** How long an approval counts, in hours. 0: until the plan changes. */
export const validHours = (policy: Policy, plan: LevelPlan): number => (!isProduction(policy, plan) ? policy.approval_valid_days * 24 : policy.approval_valid_hours_production || policy.approval_valid_days_production * 24);
/** "7 days" or "24 hours", as it was set. */
export function validFor(policy: Policy, plan: LevelPlan): string {
  const prod = isProduction(policy, plan), h = prod ? policy.approval_valid_hours_production : 0, d = prod ? policy.approval_valid_days_production : policy.approval_valid_days;
  return h ? `${h} ${h === 1 ? 'hour' : 'hours'}` : `${d} ${d === 1 ? 'day' : 'days'}`;
}
export function validUntil(policy: Policy, at: string | Date, plan: LevelPlan): Date | null {
  const n = validHours(policy, plan), t = new Date(at).getTime();
  return n && Number.isFinite(t) ? new Date(t + n * 3_600_000) : null;
}
export const approvalEnded = (policy: Policy, a: Pick<Approval, 'at'>, plan: LevelPlan): boolean => { const t = validUntil(policy, a.at, plan); return !!t && t.getTime() < Date.now(); };

/** Approvers that count: approvals of this exact bundle, minus whoever wrote it. */
export function validApprovers(policy: Policy, plan: PlanLike, approvals: Approval[], bundleHash: string): Set<string> {
  const valid = new Set(approvals.filter((a) => a.decision === 'approve' && !a.lapsed && !approvalEnded(policy, a, plan) && a.bundleHash === bundleHash).map((a) => a.approver.toLowerCase()));
  for (const w of writersOf(plan)) valid.delete(w);
  return valid;
}

type LevelPlan = Pick<PlanLike, 'stage' | 'target' | 'production' | 'analysis' | 'approvalRequirements'> & { adds?: string[]; risk?: { level: string } };

/** What a pipeline sent may be incomplete. */
const safely = (f: () => number): number | null => { try { return f(); } catch { return null; } };

/** What makes a change a riskier one, in words, or null. */
export function riskier(plan: LevelPlan): string | null {
  const dels = (plan.adds ?? []).filter((k) => k.startsWith('DELETE::')).length, people = safely(() => peopleAffected(plan.analysis)), risk = plan.risk?.level ?? 'high';
  // Access that can't be worked out before counts as access that changes.
  const unsure = people === null || (Array.isArray(plan.analysis?.access) ? plan.analysis.access : []).some((r) => r?.predictable === false && !people);
  const why = [dels ? `${dels === 1 ? 'an object is' : `${dels} objects are`} deleted` : '', people ? `the access of ${people.toLocaleString('en-US')} ${people === 1 ? 'person' : 'people'} changes` : unsure ? "the app can't count whose access changes" : '', risk !== 'low' ? `the risk is ${risk}` : ''].filter(Boolean);
  return why.length ? (why.length < 2 ? why[0] : `${why.slice(0, -1).join(', ')} and ${why[why.length - 1]}`) : null;
}

/** The levels that a deployment to this target can have, before it is known which of them apply. */
export const levelsOf = (policy: Policy, plan: LevelPlan): ApprovalLevel[] => (isProduction(policy, plan) ? policy.approval_levels.levels : policy.approval_levels.other_levels ?? policy.approval_levels.levels);

/** The approvals a plan needs, from Settings as they are now and from nowhere else: which levels apply to it, and why. */
export function requirementsNow(policy: Policy, plan: LevelPlan): ApprovalRequirement[] {
  const production = isProduction(policy, plan);
  const own = levelsOf(policy, plan).flatMap((l, i): ApprovalRequirement[] => {
    const risk = l.when === 'risk' ? riskier(plan) : null, why = l.when === 'always' ? 'every deployment needs it' : l.when === 'production' ? (production ? 'it goes to Production' : null) : risk;
    return why ? [{ name: l.name, level: i + 1, count: l.count, groups: l.groups, users: l.users, why: `${l.name} is needed, because ${why}.` }] : [];
  });
  // A pipeline's plan, where the app asks for nobody: its own policy.json may ask for somebody, and then the app does too.
  return own.length || plan.production === undefined ? own : (Array.isArray(plan.approvalRequirements) ? plan.approvalRequirements : []).filter((x) => x && typeof x.name === 'string' && x.count > 0).slice(0, MOST_LEVELS).map((x, i) => ({ name: x.name.slice(0, 60), level: i + 1, count: Math.min(10, Number(x.count) || 1), groups: [], users: [], why: `${x.name.slice(0, 60)} is needed, because policy.json of the pipeline asks for it.` }));
}

/** Approvals given in the app, for the levels of a pipeline's own policy.json: the app decided who may answer, here only their number counts. */
export function asLevels(policy: Policy, plan: PlanLike, given: Approval[]): Approval[] {
  const open = requirementsNow(policy, plan).flatMap((r) => Array.from({ length: r.count }, () => r));
  return given.map((a, i) => { const { level: _l, levelName: _n, ...x } = a, r = open[Math.min(i, open.length - 1)]; return { ...x, fromApp: true, ...(r ? { level: r.level, levelName: r.name } : {}) }; });
}

/** The level an approval of this person fills: the next open one, when they belong to it. Null: it is somebody else's turn, or nothing is open. */
export function levelToFill(policy: Policy, plan: PlanLike, approvals: Approval[], who: string, inGroups: string[] = [], anyOrder = false): ApprovalRequirement | null {
  const valid = validApprovers(policy, plan, approvals, plan.bundleHash ?? ''), open = requirementStates(requirementsNow(policy, plan), valid, approvals).filter((r) => !r.met);
  if (valid.has(who.toLowerCase())) return null;
  const fits = (r: ApprovalRequirement) => (!r.groups.length && !r.users.length) || r.users.some((u) => u.toLowerCase() === who.toLowerCase()) || r.groups.some((g) => inGroups.includes(g));
  return (anyOrder ? open : open.slice(0, 1)).find(fits) ?? null;
}

/** What the approvals so far leave open, one line for each requirement. */
export function openApprovals(policy: Policy, plan: PlanLike, approvals: Approval[], bundleHash: string): { count: number; text: string; groupsOnly: boolean }[] {
  const reqs = requirementsNow(policy, plan);
  return requirementStates(reqs, validApprovers(policy, plan, approvals, bundleHash), approvals).filter((r) => !r.met)
    .map((r) => ({ count: r.count - r.have.length, text: `${r.count - r.have.length} more for "${r.name}"${r.groups.length ? ` (from ${r.groups.join(' or ')})` : ''}`, groupsOnly: r.groups.length > 0 && !r.users.length }));
}

export function checkApply(policy: Policy, plan: PlanLike, approvals: Approval[], actor: string, bundleHash: string, at = new Date()): string[] {
  const problems = checkPlan(policy, plan);
  if (plan.bundleHash !== bundleHash) problems.push('The bundle changed after it was planned. Re-run plan and get it approved again.');
  if (approvals.some((a) => a.decision === 'reject' && a.bundleHash === bundleHash)) problems.push('The change was rejected.');
  const approvers = validApprovers(policy, plan, approvals, bundleHash);
  const me = actor.toLowerCase();
  if (policy.forbid_approver_as_deployer && ((approvers.has(me) && !approvals.some((a) => a.pullRequest && a.approver.toLowerCase() === me)) || approvals.some((a) => !a.pullRequest && approvers.has(a.approver.toLowerCase()) && a.alsoKnownAs?.some((n) => n.toLowerCase() === me)))) {
    problems.push(`${actor} approved this change and so can't deploy it. Somebody else has to start the deploy.`);
  }
  for (const r of requirementStates(requirementsNow(policy, plan), approvers, approvals)) {
    if (r.met) continue;
    const who = [...r.groups.map((g) => `group "${g}"`), ...r.users].join(', ');
    problems.push(`${r.name}: needs ${r.count} approval${r.count === 1 ? '' : 's'}${who ? ` from ${who}` : ''}; has ${r.have.length}.`);
  }
  const old = approvals.filter((a) => a.decision === 'approve' && !a.lapsed && a.bundleHash === bundleHash && approvalEnded(policy, a, plan));
  if (old.length && problems.length) problems.unshift(`The approval of ${old.map((a) => a.approver).join(' and ')} has ended. An approval counts for ${validFor(policy, plan)}. Ask for it again.`);
  const open = stillToCheck(policy, plan);
  if (open) problems.unshift(`The developer still has to write a note about ${open === 1 ? 'a point that needs' : `${open} points that need`} attention and send this plan for approval.`);
  const win = windowProblem(policy, plan.stage ?? 'target', at);
  if (win) problems.push(win);
  else { const none = needsWindow(policy, [...plan.adds, ...Object.keys(plan.modifies)], plan.stage ?? 'target'); if (none) problems.push(none); }
  return problems;
}

export function checkConfigHubApproval(policy: Policy, draft: Job): string | null {
  const status = String(draft.approvalStatus ?? '').toUpperCase();
  if (policy.confighub_approval === 'ignore') return null;
  if (policy.confighub_approval === 'required' && status !== 'APPROVED') {
    return `Config Hub draft approval is required but status is ${status || 'not set'}.`;
  }
  if (policy.confighub_approval === 'auto' && (status === 'PENDING_APPROVAL' || status === 'REJECTED')) {
    return `Config Hub draft approval status is ${status}.`;
  }
  return null;
}
