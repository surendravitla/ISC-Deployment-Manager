/**
 * The admin's settings screen: reads the editable part of policy.json and saves changes back.
 *
 * - Only admins (roles.admins) may save; everyone signed in may read.
 * - A save names the version it was based on, so two admins can't overwrite each other unknowingly.
 * - Keys the screen doesn't edit (notifications, tickets, stages, templates, ...) are kept as they are.
 * - The previous file is kept as policy.previous.json, and every save is written to settings-audit.jsonl.
 */
import { PRACTICES } from './practices';
import { Extras, validateExtras } from './extras';
import { createHash } from 'node:crypto';
import { evidenceFolderProblem } from './evidence';
import { madeFrom } from './run';
import { writeAtomic, makeDir } from './shared';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_RATE_LIMITS, LimitKind, RateLimits } from './ratelimit';

const RATE_LABELS: Record<LimitKind, string> = {
  confighub_deploys: 'Configuration Hub deploys per tenant',
  confighub_uploads: 'Configuration Hub uploads per tenant',
  connector_rule_deletes: 'Connector rule deletions per tenant',
};
import {
  ApprovalRule, ChangeWindow, CHECK_KEYS, Checks, DEFAULT_POLICY, DeployRight, DigestSettings, EvidenceSettings, FreezePeriod, SmokeCheck,
  NotificationSettings, NotifyEvent, Policy, RoleRule, Stage, Substitution, TicketSettings, loadPolicy, policyChecks,
} from './policy';

export interface Settings {
  checks: Checks;
  locked_checks: (keyof Checks)[];
  deploy: {
    deploy_via: Policy['deploy_via'];
    respect_confighub_approvals: boolean;
    backup_after_deploy: boolean;
    backup_before_deploy: boolean;
    record_in_confighub: boolean;
    confighub_records_keep: number;
    confighub_record_prefix: string;
    confighub_backup_prefix: string;
    allow_warnings: boolean;
    read_only: boolean;
    check_updates: boolean;
    public_reports: boolean;
  };
  people: {
    admins: RoleRule;
    authors: RoleRule;
    approvers: RoleRule;
    deployers: RoleRule;
    /** Who may open Deployments at all. Empty: anyone signed in. */
    viewers: RoleRule;
    min_approvals: number;
    forbid_self_approval: boolean;
    forbid_approver_as_deployer: boolean;
    levels: Policy['approval_levels'];
    /** Hours without an answer before a reminder, and days an approval counts. 0: none, and no end. */
    reminder_hours: number;
    valid_days: number;
    guard_identity_profiles: boolean;
    /** Tenant admins also need to be listed to open Deployments. */
    open_listed_only: boolean;
    /** Kept in the target tenant, not in the file: the settings as saved are locked there (engine.lockState). */
    lock_in_tenant?: boolean;
    require_ticket: boolean;
  };
  approval_rules: ApprovalRule[];
  change_windows: ChangeWindow[];
  freeze_periods: FreezePeriod[];
  smoke_checks: SmokeCheck[];
  practices: { on: string[]; names: { type: string; pattern: string }[] };
  deploy_rights: DeployRight[];
  environments: Record<string, { substitutions: Substitution[] }>;
  evidence: EvidenceSettings;
  compare: { every_hours: number };
  drift: { every_hours: number; keep_days: number; only_deployments: string[] };
  digest: DigestSettings;
  notifications: NotificationSettings;
  ticket: TicketSettings;
  stages: Stage[];
  limits: { blocked_types: string[]; max_objects: number; max_searches_per_plan: number; people_looked_at: number; keep_earlier_plans: number; rate_limits: RateLimits; resume_after_wait: boolean; network: Policy['network'] };
  app_url: string;
  links: Policy['links'];
  default_canaries: string[];
  extras: Extras;
}

export const NOTIFY_EVENTS: NotifyEvent[] = [
  'planned', 'approved', 'rejected', 'deployed', 'verify_passed', 'verify_failed', 'rolled_back', 'failed',
  'watch_passed', 'watch_failed', 'drift_found', 'digest',
];

export interface SettingsView {
  /** The tenants of the path, and which of them is Production. */
  approvalPath: { stage: string; tenant: string; production: boolean }[];
  /** With two levels: how many people can answer at each, deputies too. Null: anyone, or it can't be read. */
  levelPeople: { peer: number | null; manager: number | null };
  settings: Settings;
  /** Hash of the policy file this view was read from; send it back when saving. */
  version: string;
  canEdit: boolean;
  /** Why this person can't edit, when they can't. */
  editReason?: string;
  /** The good practice checks there are. */
  practices: { id: string; label: string; detail: string }[];
  sourceParts: { id: string; label: string; detail: string }[];
  /** The copies kept in Git at set times, by tenant. */
  gitCopies: Record<string, { at: string; tenant: string; branch: string; changed: number; commit: string | null; error?: string }>;
  /** Stage names, for the "stages" choices of windows, freezes, rules and environment values. */
  stages: string[];
  /** Settings kept in policy.json that this screen doesn't change (none now; kept for older screens). */
  fileOnly: string[];
  /** Connections and secrets: the groups, and per field whether it's set (values for non-secrets only). */
  connections?: { groups: import('./connections').ConnectionGroup[]; states: Record<string, import('./connections').FieldState>; credentials?: import('./expiry').Credential[] };
  /** What a new install still needs. */
  setup?: { complete: boolean; missing: string[] };
  /** Where this server keeps its records (admins only). */
  storage?: import('./engine').StorageView;
  /** The settings lock kept in the target tenant. */
  lock?: { on: boolean; matches: boolean; by: string; at: string; tenant: string | null };
  /** The signed-in person, and whether SailPoint says they're a tenant admin (and where that came from). */
  /** The tenant governance groups for roles are read from: the one people sign in with. */
  groupsFrom?: string | null;
  /** One person on their own computer: nothing about other people applies. */
  alone?: boolean;
  you?: { name: string; isTenantAdmin: boolean; source: 'sign-in' | 'SailPoint' | 'unknown' };
  lastChange?: { at: string; by: string; sections: string[] };
}

const FILE_ONLY: string[] = [];
const LEGACY = ['source_checks', 'verify_wait_seconds', 'auto_rollback', 'rollback_delete_added'];

const readRaw = (path: string | null): Record<string, any> => (path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')) : {});
export const versionOf = (path: string | null): string =>
  createHash('sha256').update(path && existsSync(path) ? readFileSync(path) : Buffer.alloc(0)).digest('hex').slice(0, 16);
const auditPath = (path: string) => join(dirname(path), 'settings-audit.jsonl');

const sealPath = (path: string) => join(dirname(path), 'settings.seal.json');

/**
 * Notes the settings file as the app last saw it saved. A later difference means the file was edited outside the
 * app. This shows such an edit; it can't stop one, or one by somebody who also edits this note: the folder's
 * own permissions do that.
 */
export function confirmSettings(path: string, by: string): void {
  writeAtomic(sealPath(path), JSON.stringify({ hash: versionOf(path), at: new Date().toISOString(), by }, null, 2) + '\n');
}

/** Before a save: an edit made outside the app is noted as accepted by who saves. Asked before the save, which is no such edit. */
export function acceptOutsideChange(path: string, by: string): void {
  if (settingsChangedOutside(path)) appendFileSync(auditPath(path), JSON.stringify({ at: new Date().toISOString(), by, sections: ['accepted-outside-change'], changes: {}, ...madeFrom() }) + '\n');
}

/** A line in the settings history for something that isn't a change to a section. */
export function noteSettings(path: string, by: string, what: string): void {
  appendFileSync(auditPath(path), JSON.stringify({ at: new Date().toISOString(), by, sections: [what], changes: {}, ...madeFrom() }) + '\n');
}

const noticed = new Set<string>();

/** Whether the settings file differs from what the app last saved, and since when it has been noticed. */
export function settingsChangedOutside(path: string | null | undefined): { noticed: string } | null {
  if (!path || !existsSync(path)) return null;
  let rec: { hash?: string; at?: string; noticed?: string } | null = null;
  try { rec = existsSync(sealPath(path)) ? JSON.parse(readFileSync(sealPath(path), 'utf8')) : null; } catch { rec = { hash: '' }; }
  const now = versionOf(path);
  if (!rec) {
    // First run with this version: how the file stands now is the starting point.
    try { writeAtomic(sealPath(path), JSON.stringify({ hash: now, at: new Date().toISOString(), by: 'first seen' }, null, 2) + '\n'); } catch { /* a read-only folder */ }
    return null;
  }
  if (rec.hash === now) return null;
  const key = `${path}|${now}`;
  const when = rec.noticed && (rec as any).noticedHash === now ? rec.noticed : new Date().toISOString();
  if (!noticed.has(key) && (rec as any).noticedHash !== now) {
    try {
      appendFileSync(auditPath(path), JSON.stringify({ at: when, by: 'outside the app', sections: ['changed-outside'], changes: {}, ...madeFrom() }) + '\n');
      writeAtomic(sealPath(path), JSON.stringify({ ...rec, noticed: when, noticedHash: now }, null, 2) + '\n');
    } catch { /* a read-only folder */ }
  }
  noticed.add(key);
  return { noticed: when };
}

/** The editable settings as they stand (defaults filled in). */
export function readSettings(path: string | null): Settings {
  const raw = readRaw(path);
  const p = loadPolicy(path);
  const role = (r: keyof Policy['roles']): RoleRule => ({ groups: [...p.roles[r].groups], users: [...p.roles[r].users] });
  return {
    checks: policyChecks(p),
    locked_checks: [...p.locked_checks],
    deploy: {
      // loadPolicy turns deploy_via into "confighub" when Configuration Hub approvals are respected; show what was chosen.
      deploy_via: raw.deploy_via ?? DEFAULT_POLICY.deploy_via,
      respect_confighub_approvals: !!raw.respect_confighub_approvals,
      backup_after_deploy: !!raw.backup_after_deploy,
      backup_before_deploy: !!raw.backup_before_deploy,
      record_in_confighub: !!raw.record_in_confighub,
      confighub_records_keep: p.confighub_records_keep,
      confighub_record_prefix: p.confighub_record_prefix,
      confighub_backup_prefix: p.confighub_backup_prefix,
      allow_warnings: p.allow_warnings,
      read_only: !!p.read_only,
      check_updates: p.check_updates !== false,
      public_reports: p.public_reports !== false,
    },
    people: {
      admins: role('admins'), authors: role('authors'), approvers: role('approvers'), deployers: role('deployers'), viewers: role('viewers'),
      min_approvals: p.min_approvals,
      forbid_self_approval: p.forbid_self_approval,
      forbid_approver_as_deployer: p.forbid_approver_as_deployer,
      levels: structuredClone(p.approval_levels), reminder_hours: p.approval_reminder_hours, valid_days: p.approval_valid_days,
      guard_identity_profiles: !!p.guard_identity_profiles,
      open_listed_only: !!p.open_listed_only,
      require_ticket: p.require_ticket,
    },
    approval_rules: p.approval_rules,
    change_windows: p.change_windows,
    freeze_periods: p.freeze_periods,
    smoke_checks: p.smoke_checks ?? [],
    practices: { on: [...(p.practices?.on ?? [])], names: (p.practices?.names ?? []).map((n) => ({ ...n })) },
    deploy_rights: p.deploy_rights ?? [],
    environments: p.environments,
    evidence: p.evidence,
    compare: { every_hours: p.compare.every_hours },
    drift: { every_hours: p.drift.every_hours, keep_days: p.drift.keep_days ?? 365, only_deployments: [...(p.drift.only_deployments ?? [])] },
    digest: p.digest,
    notifications: { events: [...p.notifications.events], email: { to: [...p.notifications.email.to], approver_group: p.notifications.email.approver_group, requester: p.notifications.email.requester !== false }, ...(p.notifications.time_zone ? { time_zone: p.notifications.time_zone } : {}) },
    ticket: { ...p.ticket, approved_values: [...p.ticket.approved_values] },
    stages: p.stages.map((x) => ({ ...x })),
    limits: { blocked_types: [...p.blocked_types], max_objects: p.max_objects, max_searches_per_plan: p.max_searches_per_plan ?? 200, people_looked_at: p.people_looked_at ?? 300, keep_earlier_plans: p.keep_earlier_plans ?? 3, rate_limits: structuredClone(p.rate_limits), resume_after_wait: p.resume_after_wait !== false, network: { ...p.network } },
    app_url: p.app_url,
    links: { ...p.links },
    default_canaries: [...p.default_canaries],
    extras: structuredClone(p.extras),
  };
}

export function lastSettingsChange(path: string | null): SettingsView['lastChange'] {
  if (!path || !existsSync(auditPath(path))) return undefined;
  const lines = readFileSync(auditPath(path), 'utf8').trim().split('\n').filter(Boolean);
  if (!lines.length) return undefined;
  const e = JSON.parse(lines[lines.length - 1]);
  return { at: e.at, by: e.by, sections: e.sections };
}

// ------------------------------------------------------------------------------------ validation

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
const days = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7) : []);
const validZone = (z: string): boolean => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

/** Cleans what the screen sent and lists every problem in plain words. */
export function validateSettings(input: any, stages: string[]): { settings: Settings; problems: string[] } {
  const problems: string[] = [];
  const s = input ?? {};
  const num = (v: unknown, label: string, min: number, max: number): number => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) problems.push(`${label} must be a number from ${min} to ${max}.`);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : min;
  };
  const oneOf = <T extends string>(v: unknown, allowed: readonly T[], label: string, fallback: T): T => {
    if (allowed.includes(v as T)) return v as T;
    problems.push(`${label} must be one of: ${allowed.join(', ')}.`);
    return fallback;
  };
  const stageList = (v: unknown, label: string): string[] | undefined => {
    const l = strList(v);
    for (const x of l) if (stages.length && !stages.includes(x)) problems.push(`${label}: there is no stage called "${x}".`);
    return l.length ? l : undefined;
  };
  const zone = (v: unknown, label: string): string | undefined => {
    const z = String(v ?? '').trim();
    if (z && !validZone(z)) problems.push(`${label}: "${z}" isn't a time zone (use a name like America/New_York).`);
    return z || undefined;
  };

  const c = s.checks ?? {};
  const checks: Checks = {
    source_checks: oneOf(c.source_checks, ['related', 'all', 'none'] as const, 'Source checks', 'related'),
    source_check_depth: oneOf(c.source_check_depth, ['connection', 'deep'] as const, 'Source check depth', 'connection'),
    sod: oneOf(c.sod, ['test_identities', 'tenant'] as const, 'SoD check', 'test_identities'),
    access_impact: !!c.access_impact,
    test_identities: oneOf(c.test_identities, ['manual', 'auto'] as const, 'Test identities', 'manual'),
    auto_test_identities_per_group: num(c.auto_test_identities_per_group, 'People per group', 1, 20),
    import_preview: !!c.import_preview,
    config_check_after_deploy: !!c.config_check_after_deploy,
    verify_wait_seconds: num(c.verify_wait_seconds, 'Wait before verifying', 0, 3600),
    on_verify_failure: oneOf(c.on_verify_failure, ['report', 'rollback', 'rollback_delete'] as const, 'When verification fails', 'report'),
    watch_after_hours: num(c.watch_after_hours, 'Re-check after', 0, 168),
  };
  const locked_checks = strList(s.locked_checks).filter((k): k is keyof Checks => {
    if ((CHECK_KEYS as string[]).includes(k)) return true;
    problems.push(`"${k}" isn't a check that can be locked.`);
    return false;
  });

  const d = s.deploy ?? {};
  const deploy: Settings['deploy'] = {
    deploy_via: oneOf(d.deploy_via, ['auto', 'spconfig', 'confighub'] as const, 'Deploy method', 'auto'),
    respect_confighub_approvals: !!d.respect_confighub_approvals,
    backup_after_deploy: !!d.backup_after_deploy,
    backup_before_deploy: !!d.backup_before_deploy,
    record_in_confighub: !!d.record_in_confighub,
    confighub_records_keep: num(d.confighub_records_keep ?? 5, 'Records to keep in Configuration Hub', 0, 50),
    confighub_record_prefix: String(d.confighub_record_prefix ?? DEFAULT_POLICY.confighub_record_prefix),
    confighub_backup_prefix: String(d.confighub_backup_prefix ?? DEFAULT_POLICY.confighub_backup_prefix),
    allow_warnings: !!d.allow_warnings,
    read_only: !!d.read_only,
    check_updates: d.check_updates !== false,
    public_reports: d.public_reports !== false,
  };

  const pe = s.people ?? {};
  const role = (v: any): RoleRule => ({ groups: strList(v?.groups), users: strList(v?.users) });
  const people: Settings['people'] = {
    admins: role(pe.admins), authors: role(pe.authors), approvers: role(pe.approvers), deployers: role(pe.deployers), viewers: role(pe.viewers),
    min_approvals: num(pe.min_approvals, 'Approvals needed', 0, 10),
    forbid_self_approval: !!pe.forbid_self_approval,
    forbid_approver_as_deployer: !!pe.forbid_approver_as_deployer,
    levels: { check: pe.levels?.check !== false, two: !!pe.levels?.two, peer: role(pe.levels?.peer), manager: role(pe.levels?.manager), peer_deputy: role(pe.levels?.peer_deputy), manager_deputy: role(pe.levels?.manager_deputy),
      apply_to: oneOf(pe.levels?.apply_to ?? 'production', ['production', 'all'] as const, 'Two levels: which deployments', 'production'), manager_when: oneOf(pe.levels?.manager_when ?? 'risk', ['always', 'production', 'risk'] as const, 'Two levels: when a manager approves', 'risk') },
    reminder_hours: num(pe.reminder_hours ?? 24, 'Remind after hours', 0, 720), valid_days: num(pe.valid_days ?? 30, 'An approval counts for days', 0, 365),
    guard_identity_profiles: !!pe.guard_identity_profiles,
    open_listed_only: !!pe.open_listed_only,
    require_ticket: !!pe.require_ticket,
  };
  // Two levels are two people besides the author.
  if (people.levels.two) people.forbid_self_approval = true;
  if (people.levels.two && !people.levels.manager.groups.length && !people.levels.manager.users.length) problems.push('Two levels of approval: name the group or the people who give the manager approval.');

  const approval_rules: ApprovalRule[] = (Array.isArray(s.approval_rules) ? s.approval_rules : []).map((r: any, i: number) => {
    const label = `Approval rule ${i + 1}`;
    const name = String(r?.name ?? '').trim();
    if (!name) problems.push(`${label} needs a name.`);
    const w = r?.when ?? {};
    const when: ApprovalRule['when'] = {};
    const types = strList(w.types);
    if (types.length) when.types = types.map((t) => t.toUpperCase());
    if (w.risk_at_least) when.risk_at_least = oneOf(w.risk_at_least, ['medium', 'high'] as const, `${label}: risk`, 'high');
    if (w.people_over !== undefined && w.people_over !== null && w.people_over !== '') when.people_over = num(w.people_over, `${label}: people affected`, 0, 10_000_000);
    if (w.high_findings) when.high_findings = true;
    const st = stageList(w.stages, label);
    if (st) when.stages = st;
    if (!Object.keys(when).length) problems.push(`${label} ("${name}") needs at least one condition, or it would apply to every deployment.`);
    const q = r?.require ?? {};
    const require = { count: num(q.count ?? 1, `${label}: approvals`, 1, 10), groups: strList(q.groups), users: strList(q.users) };
    if (!require.groups.length && !require.users.length) problems.push(`${label} ("${name}") needs a group or person who approves.`);
    return { name, when, require };
  });

  const change_windows: ChangeWindow[] = (Array.isArray(s.change_windows) ? s.change_windows : []).map((w: any, i: number) => {
    const label = `Change window ${i + 1}`;
    if (!HHMM.test(String(w?.start ?? ''))) problems.push(`${label}: the start must be a time like 22:00.`);
    if (!HHMM.test(String(w?.end ?? ''))) problems.push(`${label}: the end must be a time like 02:00.`);
    const out: ChangeWindow = { start: String(w?.start ?? ''), end: String(w?.end ?? '') };
    const dd = days(w?.days);
    if (dd.length) out.days = dd;
    const z = zone(w?.time_zone, label);
    if (z) out.time_zone = z;
    const st = stageList(w?.stages, label);
    if (st) out.stages = st;
    return out;
  });

  const freeze_periods: FreezePeriod[] = (Array.isArray(s.freeze_periods) ? s.freeze_periods : []).map((f: any, i: number) => {
    const label = `Freeze ${i + 1}`;
    const from = String(f?.from ?? '').trim();
    const to = String(f?.to ?? '').trim();
    if (!DATE.test(from) || !DATE.test(to)) problems.push(`${label}: from and to must be dates like 2026-12-20.`);
    else if (to < from) problems.push(`${label}: it ends before it starts.`);
    const out: FreezePeriod = { from, to };
    const z = zone(f?.time_zone, label);
    if (z) out.time_zone = z;
    if (String(f?.reason ?? '').trim()) out.reason = String(f.reason).trim();
    const st = stageList(f?.stages, label);
    if (st) out.stages = st;
    return out;
  });

  const practices = {
    on: strList(s.practices?.on).filter((id) => { if (PRACTICES.some((x) => x.id === id)) return true; problems.push(`Good practice has no check called "${id}".`); return false; }),
    names: (Array.isArray(s.practices?.names) ? s.practices.names : []).map((n: any) => ({ type: String(n?.type ?? '').trim(), pattern: String(n?.pattern ?? '').trim() })).filter((n: { type: string; pattern: string }) => n.type || n.pattern),
  };
  for (const n of practices.names) if (!/^[A-Z][A-Z_]+$/.test(n.type) || !n.pattern || n.pattern.length > 100) problems.push('Good practice: each naming rule needs a kind of object and a name with * for the part that varies, for example APP-*.');
  const smoke_checks: SmokeCheck[] = (Array.isArray(s.smoke_checks) ? s.smoke_checks : []).map((c: any, i: number) => {
    const name = String(c?.name ?? '').trim(), label = `Your own check ${i + 1}${name ? ` ("${name}")` : ''}`;
    if (!name) problems.push(`${label} needs a name.`);
    const out: SmokeCheck = { name, kind: oneOf(c?.kind, ['url', 'search'] as const, `${label}: kind`, 'url') };
    if (out.kind === 'url') {
      out.url = String(c?.url ?? '').trim();
      let u: URL | null = null;
      try { u = new URL(out.url); } catch { /* said below */ }
      if (!u || !/^https?:$/.test(u.protocol)) problems.push(`${label}: give the whole address, starting with https://.`);
      else if (u.username || u.password || /[?&](token|key|secret|password|sig)=/i.test(u.search)) problems.push(`${label}: the address may not hold a password or token. It is shown to everybody who sees the results.`);
      out.status = num(c?.status || 200, `${label}: expected answer`, 100, 599);
      if (String(c?.contains ?? '').trim()) out.contains = String(c.contains).trim().slice(0, 500);
    } else {
      out.query = String(c?.query ?? '').trim();
      if (!out.query) problems.push(`${label} needs a search, for example attributes.department:Finance.`);
      out.index = oneOf(c?.index, ['identities', 'accessprofiles', 'roles', 'entitlements'] as const, `${label}: what to search`, 'identities');
      out.compare = oneOf(c?.compare, ['at_least', 'at_most', 'exactly'] as const, `${label}: compare`, 'at_least');
      out.count = num(c?.count ?? 1, `${label}: number`, 0, 10_000_000);
    }
    const st = stageList(c?.stages, label);
    if (st) out.stages = st;
    return out;
  });
  if (new Set(smoke_checks.map((c) => c.name.toLowerCase())).size < smoke_checks.length) problems.push('Two of your own checks have the same name.');

  const deploy_rights: DeployRight[] = (Array.isArray(s.deploy_rights) ? s.deploy_rights : []).map((r: any, i: number) => {
    const out = { types: strList(r?.types).map((t) => t.toUpperCase().replace(/ /g, '_')), groups: strList(r?.groups), users: strList(r?.users) };
    if (!out.types.length) problems.push(`Deploy right ${i + 1} needs at least one object type.`);
    if (!out.groups.length && !out.users.length) problems.push(`Deploy right ${i + 1} needs a group or a person. Without one, nobody could deploy those types.`);
    return out;
  });

  const environments: Settings['environments'] = {};
  for (const [env, v] of Object.entries((s.environments ?? {}) as Record<string, any>)) {
    const name = env.trim();
    if (!name) continue;
    if (stages.length && !stages.includes(name)) problems.push(`Environment values: there is no stage called "${name}".`);
    environments[name] = {
      substitutions: (Array.isArray(v?.substitutions) ? v.substitutions : []).map((x: any, i: number) => {
        const label = `Environment values for ${name}, row ${i + 1}`;
        const find = String(x?.find ?? '');
        if (!find) problems.push(`${label}: "find" can't be empty.`);
        const out: Substitution = { find, replace: String(x?.replace ?? '') };
        if (x?.mode) out.mode = oneOf(x.mode, ['exact', 'contains'] as const, `${label}: match`, 'contains');
        const t = strList(x?.types);
        if (t.length) out.types = t.map((y) => y.toUpperCase());
        if (String(x?.path ?? '').trim()) out.path = String(x.path).trim();
        return out;
      }),
    };
  }

  const e = s.evidence ?? {};
  const evidence: EvidenceSettings = {};
  if (String(e.folder ?? '').trim()) evidence.folder = String(e.folder).trim();
  const wrongFolder = evidence.folder ? evidenceFolderProblem(evidence.folder) : null;
  if (wrongFolder) problems.push(wrongFolder);
  if (e.azure_blob) evidence.azure_blob = true;
  const copies = num(e.keep_copies_days ?? 0, 'Rollback copies older than', 0, 3650), whole = num(e.keep_deployments_days ?? 0, 'Deployment records older than', 0, 3650);
  if (copies) evidence.keep_copies_days = copies;
  if (whole) evidence.keep_deployments_days = whole;
  if ((copies || whole) && e.clean_live === true) evidence.clean_live = true;
  if (String(e.s3?.bucket ?? '').trim()) {
    evidence.s3 = { bucket: String(e.s3.bucket).trim() };
    if (String(e.s3.prefix ?? '').trim()) evidence.s3.prefix = String(e.s3.prefix).trim();
    if (String(e.s3.region ?? '').trim()) evidence.s3.region = String(e.s3.region).trim();
  }

  const compare = { every_hours: num(s.compare?.every_hours ?? 1, 'Compare tenants again by itself every', 0, 168) };
  const drift = { every_hours: num(s.drift?.every_hours ?? 0, 'Drift check every', 0, 168), keep_days: num(s.drift?.keep_days ?? 365, 'Keep changes made outside the app for', 7, 2555), only_deployments: strList(s.drift?.only_deployments) };
  const g = s.digest ?? {};
  const digest: DigestSettings = {};
  if (String(g.at ?? '').trim()) {
    if (!HHMM.test(String(g.at).trim())) problems.push('Daily summary: the time must be like 08:30.');
    digest.at = String(g.at).trim();
    const z = zone(g.time_zone, 'Daily summary');
    if (z) digest.time_zone = z;
    const dd = days(g.days);
    if (dd.length) digest.days = dd;
    if (g.send_when_empty) digest.send_when_empty = true;
  }

  if (deploy.confighub_record_prefix.trim().length < 8) problems.push('Record name start must be at least 8 characters, so tidying never touches anyone else\'s uploads.');
  if (deploy.confighub_record_prefix.length > 60 || deploy.confighub_backup_prefix.length > 60) problems.push('Configuration Hub name starts can be at most 60 characters.');
  if (!deploy.confighub_backup_prefix.trim()) problems.push('Backup name start can\'t be empty.');

  const n = s.notifications ?? {};
  const notifications: NotificationSettings = {
    events: strList(n.events).filter((e): e is NotifyEvent => {
      if ((NOTIFY_EVENTS as string[]).includes(e)) return true;
      problems.push(`Notifications: "${e}" isn't an event.`);
      return false;
    }),
    email: { to: strList(n.email?.to), approver_group: !!n.email?.approver_group, requester: n.email?.requester !== false },
  };
  const nz = zone(n.time_zone, 'Notifications');
  if (nz) notifications.time_zone = nz;
  for (const a of notifications.email.to) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) problems.push(`Notifications: "${a}" isn't an email address.`);

  const t = s.ticket ?? {};
  const ticket: TicketSettings = {
    system: oneOf(t.system ?? 'none', ['none', 'servicenow', 'jira'] as const, 'Change tickets', 'none'),
    require_approved: !!t.require_approved,
    post_updates: !!t.post_updates,
    approved_values: strList(t.approved_values),
    ...(t.attach_evidence ? { attach_evidence: true } : {}),
    ...(String(t.close_as ?? '').trim() ? { close_as: String(t.close_as).trim().slice(0, 80) } : {}),
  };

  const stageList2: Stage[] = (Array.isArray(s.stages) ? s.stages : []).map((x: any, i: number) => {
    const label = `Stage ${i + 1}`;
    const name = String(x?.name ?? '').trim();
    const target_prefix = String(x?.target_prefix ?? '').trim().toUpperCase();
    if (!/^[A-Za-z0-9 _-]{1,40}$/.test(name)) problems.push(`${label} needs a name (letters, digits, spaces, - and _).`);
    if (!/^ISC_[A-Z0-9_]{1,30}$/.test(target_prefix) || target_prefix === 'ISC_SRC') problems.push(`${label}: the connection name must look like ISC_DST or ISC_PRD, and can't be the sandbox's.`);
    const st: Stage = { name, target_prefix };
    // The first stage has none before it; a later one asks for it unless that was switched off.
    if (i > 0 && x?.requires_previous === false) st.requires_previous = false; else if (x?.requires_previous) st.requires_previous = true;
    return st;
  });
  const names = stageList2.map((x) => x.name.toLowerCase());
  if (new Set(names).size !== names.length) problems.push('Two stages have the same name.');
  for (const n of names.filter((x) => ['sandbox', 'source', 'sign-in tenant'].includes(x))) problems.push(`A stage can't be called "${n}": the app uses this word for the tenant changes come from.`);
  const twice = stageList2.find((x, i) => stageList2.findIndex((y) => y.target_prefix === x.target_prefix) < i);
  if (twice) problems.push(`Two stages use the connection ${twice.target_prefix}. Each stage needs a tenant of its own.`);

  const l = s.limits ?? {};
  const limits = {
    blocked_types: strList(l.blocked_types).map((x) => x.toUpperCase()),
    max_objects: num(l.max_objects ?? 5000, 'Most objects in one deployment', 1, 5000),
    max_searches_per_plan: num(l.max_searches_per_plan ?? 200, 'Most searches in one plan', 10, 2000),
    people_looked_at: num(l.people_looked_at ?? 300, 'People looked at for each identity profile', 40, 100000),
    keep_earlier_plans: num(l.keep_earlier_plans ?? 3, 'Earlier plans kept in full', 1, 50),
    rate_limits: Object.fromEntries((Object.keys(DEFAULT_RATE_LIMITS) as LimitKind[]).map((k) => {
      const r = (l.rate_limits ?? {})[k] ?? DEFAULT_RATE_LIMITS[k];
      const label = RATE_LABELS[k];
      return [k, { per: num(r.per ?? DEFAULT_RATE_LIMITS[k].per, `${label}: calls`, 1, 1000), minutes: num(r.minutes ?? DEFAULT_RATE_LIMITS[k].minutes, `${label}: minutes`, 1, 1440) }];
    })) as RateLimits,
    resume_after_wait: l.resume_after_wait !== false,
    network: {
      proxy: String(l.network?.proxy ?? '').trim(),
      no_proxy: String(l.network?.no_proxy ?? '').trim(),
      ca_file: String(l.network?.ca_file ?? '').trim(),
    },
  };
  const net = limits.network;
  if (net.proxy) {
    let u: URL | null = null;
    try { u = new URL(net.proxy); } catch { /* reported below */ }
    if (!u || !/^https?:$/.test(u.protocol)) problems.push('Proxy must look like http://proxy.example.com:8080.');
    else if (u.username || u.password) problems.push("Proxy: leave the user name and password out of the address; they'd be kept in plain text.");
  }
  if (net.ca_file) {
    let pem = '';
    try { pem = readFileSync(net.ca_file, 'utf8'); } catch { /* reported below */ }
    if (!/-----BEGIN CERTIFICATE-----/.test(pem)) problems.push(`Trusted certificate: ${net.ca_file} isn't a readable certificate file (PEM).`);
  }
  const app_url = String(s.app_url ?? '').trim();
  if (app_url && !/^https?:\/\/\S+$/i.test(app_url)) problems.push('App address must start with https:// (or http:// for a test machine).');
  const links = {
    desktop: s.links?.desktop !== false,
    port: Number(s.links?.port ?? 47613),
    page: String(s.links?.page ?? '').trim(),
  };
  if (!Number.isInteger(links.port) || links.port < 1024 || links.port > 65535) problems.push('Port for links to the app: a number from 1024 to 65535.');
  if (links.page && !/^https:\/\/[^\s#]+$/i.test(links.page)) problems.push('Link page: an https:// address without a # part, for example https://acme.github.io/isc-deployment-manager/open.html.');
  const default_canaries = strList(s.default_canaries);
  const ex = validateExtras(s.extras);
  problems.push(...ex.problems);

  return {
    settings: {
      checks, locked_checks, deploy, people, approval_rules, change_windows, freeze_periods, smoke_checks, practices, deploy_rights, environments, evidence, compare, drift, digest,
      notifications, ticket, stages: stageList2, limits, app_url, links, default_canaries, extras: ex.extras,
    },
    problems,
  };
}

// ------------------------------------------------------------------------------------ saving

const SECTION_KEYS: Record<string, (s: Settings) => Record<string, unknown>> = {
  checks: (s) => ({ checks: s.checks, locked_checks: s.locked_checks }),
  deploy: (s) => ({ ...s.deploy }),
  people: (s) => ({
    min_approvals: s.people.min_approvals, forbid_self_approval: s.people.forbid_self_approval,
    forbid_approver_as_deployer: s.people.forbid_approver_as_deployer, approval_levels: s.people.levels, approval_reminder_hours: s.people.reminder_hours, approval_valid_days: s.people.valid_days, guard_identity_profiles: s.people.guard_identity_profiles, open_listed_only: s.people.open_listed_only, require_ticket: s.people.require_ticket,
  }),
  approval_rules: (s) => ({ approval_rules: s.approval_rules }),
  change_windows: (s) => ({ change_windows: s.change_windows }),
  freeze_periods: (s) => ({ freeze_periods: s.freeze_periods }),
  smoke_checks: (s) => ({ smoke_checks: s.smoke_checks }),
  practices: (s) => ({ practices: s.practices }),
  deploy_rights: (s) => ({ deploy_rights: s.deploy_rights }),
  environments: (s) => ({ environments: s.environments }),
  evidence: (s) => ({ evidence: s.evidence }),
  schedules: (s) => ({ compare: s.compare, drift: s.drift, digest: s.digest }),
  notifications: (s) => ({ notifications: s.notifications }),
  ticket: (s) => ({ ticket: s.ticket }),
  stages: (s) => ({ stages: s.stages }),
  extras: (s) => ({ extras: s.extras }),
  limits: (s) => ({ blocked_types: s.limits.blocked_types, max_objects: s.limits.max_objects, max_searches_per_plan: s.limits.max_searches_per_plan, people_looked_at: s.limits.people_looked_at, keep_earlier_plans: s.limits.keep_earlier_plans, rate_limits: s.limits.rate_limits, resume_after_wait: s.limits.resume_after_wait, network: s.limits.network, app_url: s.app_url, links: s.links, default_canaries: s.default_canaries }),
};

/** Writes valid settings into the policy file, keeping everything else in it. Returns the sections that changed. */
export function writeSettings(path: string, next: Settings, by: string): string[] {
  const raw = readRaw(path);
  const before = readSettings(path);
  const changed = Object.keys(SECTION_KEYS).filter((k) => JSON.stringify(SECTION_KEYS[k](before)) !== JSON.stringify(SECTION_KEYS[k](next)));
  if (JSON.stringify(before.people) !== JSON.stringify(next.people) && !changed.includes('people')) changed.push('people');
  if (!changed.length) return [];

  const out: Record<string, any> = { ...raw };
  for (const k of LEGACY) delete out[k]; // the checks below replace these older top-level settings
  Object.assign(out, SECTION_KEYS.checks(next), SECTION_KEYS.deploy(next), SECTION_KEYS.people(next),
    SECTION_KEYS.approval_rules(next), SECTION_KEYS.change_windows(next), SECTION_KEYS.freeze_periods(next),
    SECTION_KEYS.smoke_checks(next), SECTION_KEYS.practices(next), SECTION_KEYS.deploy_rights(next),
    SECTION_KEYS.environments(next), SECTION_KEYS.evidence(next), SECTION_KEYS.notifications(next), SECTION_KEYS.ticket(next),
    SECTION_KEYS.stages(next), SECTION_KEYS.limits(next), SECTION_KEYS.extras(next));
  if (raw.compare || next.compare.every_hours !== 1) out.compare = { ...(raw.compare ?? {}), every_hours: next.compare.every_hours };
  out.drift = { ...(raw.drift ?? {}), every_hours: next.drift.every_hours, keep_days: next.drift.keep_days, ...(next.drift.only_deployments.length || raw.drift?.only_deployments ? { only_deployments: next.drift.only_deployments } : {}) };
  if (Object.keys(next.digest).length) out.digest = next.digest;
  else delete out.digest;
  out.roles = { ...(raw.roles ?? {}), admins: next.people.admins, authors: next.people.authors, approvers: next.people.approvers, deployers: next.people.deployers, viewers: next.people.viewers };

  makeDir(dirname(path));
  if (existsSync(path)) writeFileSync(join(dirname(path), 'policy.previous.json'), readFileSync(path));
  const tmp = `${path}.saving`;
  writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n');
  renameSync(tmp, path);
  const diff: Record<string, { before: unknown; after: unknown }> = {};
  for (const k of changed) {
    const pick = k === 'people' ? (s: Settings) => s.people : SECTION_KEYS[k];
    diff[k] = { before: pick(before), after: pick(next) };
  }
  appendFileSync(auditPath(path), JSON.stringify({ at: new Date().toISOString(), by, sections: changed, changes: diff, ...madeFrom() }) + '\n');
  return changed;
}

export { FILE_ONLY };
