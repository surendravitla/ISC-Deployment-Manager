/**
 * Rules around a deployment that don't need the tenants: risk score, which approvals it needs,
 * change windows and freezes, and environment-specific values.
 */
import type { Analysis } from './analysis';
import type { Approval, ApprovalRule, ChangeWindow, FreezePeriod, Policy, Substitution } from './policy';
import { ExportDoc, keyOf } from './spconfig';

// ---------------------------------------------------------------- risk

export interface Risk {
  score: number;
  level: 'low' | 'medium' | 'high';
  reasons: string[];
}

const TYPE_WEIGHT: Record<string, number> = {
  RULE: 3, CONNECTOR_RULE: 3, WORKFLOW: 3, SOD_POLICY: 3, LIFECYCLE_STATE: 3, SOURCE: 3, IDENTITY_PROFILE: 3,
  ROLE: 2, TRANSFORM: 2, TRIGGER_SUBSCRIPTION: 2, PASSWORD_POLICY: 2, ACCESS_PROFILE: 1,
};

export function riskOf(keys: string[], analysis: Analysis | undefined): Risk {
  const reasons: string[] = [];
  let score = 0;
  const byType = new Map<string, number>();
  for (const k of keys) byType.set(k.split('::')[0], (byType.get(k.split('::')[0]) ?? 0) + 1);
  for (const [t, n] of byType) {
    const w = TYPE_WEIGHT[t] ?? 1;
    const add = Math.min(w * n, w * 3);
    score += add;
    if (w >= 3) reasons.push(`${n} ${t.toLowerCase().replace(/_/g, ' ')} change${n === 1 ? '' : 's'}`);
  }
  const people = peopleAffected(analysis);
  if (people) {
    const add = Math.min(5, Math.ceil(people / 100));
    score += add;
    reasons.push(`${people} people gain or lose access`);
  }
  const high = (analysis?.findings ?? []).filter((f) => f.level === 'high').length;
  if (high) {
    score += Math.min(6, high * 2);
    reasons.push(`${high} point${high === 1 ? '' : 's'} to review`);
  }
  const level = score >= 10 ? 'high' : score >= 5 ? 'medium' : 'low';
  return { score, level, reasons };
}

// ---------------------------------------------------------------- approvals

export interface ApprovalRequirement {
  name: string;
  /** With two levels: 1 is asked first, 2 after it. */
  level?: number;
  count: number;
  groups: string[];
  users: string[];
  /** Of the manager's approval: why this deployment needs it. */
  why?: string;
}

export interface RequirementState extends ApprovalRequirement {
  have: string[];
  met: boolean;
}

/**
 * People whose access changes: those who gain or lose a role, those who hold something whose contents change, those in a lifecycle
 * state that does something else from now on, and those who get another state (the highest number it can be, where only some were looked at). Somebody can be counted under several objects.
 */
export function peopleAffected(analysis: Analysis | undefined): number {
  if (!analysis) return 0;
  const access = (analysis.access ?? []).reduce((sum, r) => sum + (r.gained ?? 0) + (r.lost ?? 0) + (r.accessAdded.length || r.accessRemoved.length ? r.holders ?? 0 : 0), 0);
  const states = (analysis.lifecycle ?? []).reduce((sum, r) => sum + (r.change === 'changed' && r.changes.length ? r.peopleInState ?? 0 : 0), 0);
  return access + states + (analysis.stateMoves ?? []).reduce((sum, r) => sum + (r.most ?? r.people), 0);
}

const LEVELS = { low: 0, medium: 1, high: 2 };

function ruleApplies(rule: ApprovalRule, keys: string[], risk: Risk, analysis: Analysis | undefined, stage: string): boolean {
  const w = rule.when ?? {};
  if (w.stages?.length && !w.stages.includes(stage)) return false;
  const checks: boolean[] = [];
  if (w.types?.length) checks.push(keys.some((k) => w.types!.includes(k.split('::')[0])));
  if (w.risk_at_least) checks.push(LEVELS[risk.level] >= LEVELS[w.risk_at_least]);
  if (w.people_over !== undefined) {
    const people = peopleAffected(analysis);
    checks.push(people > w.people_over);
  }
  if (w.high_findings) checks.push((analysis?.findings ?? []).some((f) => f.level === 'high'));
  // A rule for a stage alone applies to every deployment there. With several other conditions it applies when any of them is true.
  return checks.length ? checks.some(Boolean) : !!w.stages?.length;
}

export function approvalRequirements(policy: Policy, keys: string[], risk: Risk, analysis: Analysis | undefined, stage: string): ApprovalRequirement[] {
  const out: ApprovalRequirement[] = [{
    name: 'Independent approval', count: policy.min_approvals,
    groups: policy.roles.approvers.groups, users: policy.roles.approvers.users,
  }];
  if (policy.guard_identity_profiles && keys.some((k) => k.startsWith('IDENTITY_PROFILE::'))) {
    out.push({ name: 'Identity profile', count: policy.min_approvals + 1, groups: policy.roles.approvers.groups, users: policy.roles.approvers.users });
  }
  for (const r of policy.approval_rules ?? []) {
    if (!ruleApplies(r, keys, risk, analysis, stage)) continue;
    out.push({ name: r.name, count: r.require.count ?? 1, groups: r.require.groups ?? [], users: r.require.users ?? [] });
  }
  return out;
}

/** Groups named by any approval requirement, so approvals can record membership when they're made. */
export function requirementGroups(policy: Policy): string[] {
  const l = policy.approval_levels;
  return [...new Set([...(l.two ? [...l.peer.groups, ...l.manager.groups, ...l.peer_deputy.groups, ...l.manager_deputy.groups] : []), ...policy.roles.approvers.groups, ...(policy.approval_rules ?? []).flatMap((r) => r.require.groups ?? [])])];
}

/** Which requirements the valid approvers meet. Group membership is what was recorded at approval time. */
export function requirementStates(reqs: ApprovalRequirement[], valid: Set<string>, approvals: Approval[]): RequirementState[] {
  return reqs.map((r) => {
    const have = [...valid].filter((name) => {
      const a = approvals.filter((x) => x.approver.toLowerCase() === name && x.decision === 'approve').pop();
      // A level is filled by who approved at that level: nobody fills both.
      if (r.level) { if ((a?.level ?? 1) !== r.level) return false; if (a?.pullRequest || (!r.groups.length && !r.users.length)) return true; }
      // Somebody only a rule names is no approver of every deployment.
      if (!r.groups.length && !r.users.length) return !a?.byRule;
      if (r.users.some((u) => u.toLowerCase() === name)) return true;
      return (a?.inGroups ?? []).some((g) => r.groups.includes(g));
    });
    // The pull request was reviewed as its own tool asks for: that is the whole technical review.
    return { ...r, have, met: have.length >= r.count || (r.level === 1 && have.some((n) => approvals.some((a) => a.pullRequest && a.approver.toLowerCase() === n))) };
  });
}

// ---------------------------------------------------------------- change windows and freezes

export function partsIn(at: Date, timeZone: string): { day: number; minutes: number; date: string } {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1;
  return { day, minutes: Number(p.hour) * 60 + Number(p.minute), date: `${p.year}-${p.month}-${p.day}` };
}

const toMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
};

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export function inWindow(w: ChangeWindow, at: Date): boolean {
  const tz = w.time_zone || 'UTC';
  const now = partsIn(at, tz);
  const start = toMinutes(w.start);
  // Nobody can enter 24:00, so 23:59 is the end of the day, its last minute too.
  const end = w.end === '23:59' ? 24 * 60 : toMinutes(w.end);
  const days = w.days?.length ? w.days : [1, 2, 3, 4, 5, 6, 7];
  // The same time twice is the whole day.
  if (start === end) return days.includes(now.day);
  if (start < end) return days.includes(now.day) && now.minutes >= start && now.minutes < end;
  // Crosses midnight: the part after midnight belongs to the previous day's window.
  if (now.minutes >= start) return days.includes(now.day);
  const prev = now.day === 1 ? 7 : now.day - 1;
  return now.minutes < end && days.includes(prev);
}

function frozen(f: FreezePeriod, at: Date): boolean {
  // The day where the team is, not in Greenwich.
  const day = partsIn(at, f.time_zone || 'UTC').date;
  return day >= f.from && day <= f.to;
}

/** Identity profiles that are only deployed in a change window, where none is set up for this stage. */
export function needsWindow(policy: Policy, keys: string[], stage: string): string | null {
  if (!policy.guard_identity_profiles || !keys.some((k) => k.startsWith('IDENTITY_PROFILE::'))) return null;
  if ((policy.change_windows ?? []).some((w) => !w.stages?.length || w.stages.includes(stage))) return null;
  return `Identity profiles are only deployed in a change window, and there is none for ${stage}. An admin adds one under Settings, Deploy windows.`;
}

/** Why a deploy may not happen now, or null. */
export function windowProblem(policy: Policy, stage: string, at = new Date(), ticketWindow?: { start?: string; end?: string }): string | null {
  for (const f of policy.freeze_periods ?? []) {
    if (f.stages?.length && !f.stages.includes(stage)) continue;
    if (frozen(f, at)) return `Deploys are frozen from ${f.from} to ${f.to} (${f.time_zone || 'UTC'})${f.reason ? ` (${f.reason})` : ''}.`;
  }
  const windows = (policy.change_windows ?? []).filter((w) => !w.stages?.length || w.stages.includes(stage));
  if (windows.length && !windows.some((w) => inWindow(w, at))) {
    return `Outside the change window (${windows.map((w) => `${w.days?.length ? `${w.days.map((d) => DAY_NAMES[d - 1]).join(', ')} ` : ''}${w.start}-${w.end} ${w.time_zone || 'UTC'}`).join('; ')}).`;
  }
  if (ticketWindow?.start && at < new Date(ticketWindow.start)) return `The change ticket's window starts at ${ticketWindow.start}.`;
  if (ticketWindow?.end && at > new Date(ticketWindow.end)) return `The change ticket's window ended at ${ticketWindow.end}.`;
  return null;
}

// ---------------------------------------------------------------- environment-specific values

export interface AppliedSubstitution {
  key: string;
  path: string;
  from: string;
  to: string;
  /** The placeholder name, for values per tenant. */
  value?: string;
}

/** Replaces environment-specific values for one stage. Returns the new bundle and what was replaced. */
export function substitute(bundle: ExportDoc, rules: Substitution[]): { bundle: ExportDoc; applied: AppliedSubstitution[] } {
  if (!rules?.length) return { bundle, applied: [] };
  const out: ExportDoc = structuredClone(bundle);
  const applied: AppliedSubstitution[] = [];
  for (const it of out.objects) {
    const key = keyOf(it);
    const type = key.split('::')[0];
    const active = rules.filter((r) => !r.types?.length || r.types.includes(type));
    if (!active.length) continue;
    const walk = (node: any, path: string): any => {
      if (typeof node === 'string') {
        let v = node;
        for (const r of active) {
          if (r.path && !(path === r.path || path.startsWith(`${r.path}.`) || path.startsWith(`${r.path}[`))) continue;
          if ((r.mode ?? 'contains') === 'exact' ? v === r.find : v.includes(r.find)) {
            const next = (r.mode ?? 'contains') === 'exact' ? r.replace : v.split(r.find).join(r.replace);
            if (next !== v) {
              applied.push({ key, path, from: v, to: next });
              v = next;
            }
          }
        }
        return v;
      }
      if (Array.isArray(node)) return node.map((x, i) => walk(x, `${path}[${i}]`));
      if (node && typeof node === 'object') {
        for (const k of Object.keys(node)) if (k !== 'self') node[k] = walk(node[k], path ? `${path}.${k}` : k);
        return node;
      }
      return node;
    };
    it.object = walk(it.object ?? {}, '');
  }
  return { bundle: out, applied };
}
