/**
 * Who may author, approve and deploy. Each role lists ISC governance groups and/or user names in
 * policy.json. An empty role means anyone signed in (for approvers: anyone except the author, which
 * the policy enforces separately). Group membership is read from the target tenant and cached briefly.
 */
import { AuthUsersApi, GovernanceGroupsApi } from 'sailpoint-api-client';
import { IscClient, IscError } from './client';
import { listAll } from './visibility';
import { personFinder } from './pipelinerecords';
import { Policy, RoleName, levelPeople } from './policy';

export interface Viewer {
  /** ISC user name from the sign-in token (user_name). */
  name: string;
  /** ISC identity id from the sign-in token (identity_id), when known. */
  identityId?: string | null;
  email?: string | null;
  /**
   * SailPoint rights from the sign-in token (e.g. ORG_ADMIN). Undefined when the token doesn't carry them;
   * then the app asks SailPoint (see tenantAdminStatus).
   */
  authorities?: string[];
}

export interface Member {
  id?: string;
  name?: string;
  email?: string;
}

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; members: Member[] }>();
export const clearGroupCache = (): void => cache.clear();

export async function groupMembers(client: IscClient, groupName: string): Promise<Member[]> {
  const key = `${client.tenant.baseUrl}|${groupName.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.members;
  const api = client.api(GovernanceGroupsApi);
  const groups = ((await client.call(`Find governance group ${groupName}`, () =>
    api.listWorkgroupsV1({ filters: `name eq "${groupName.replace(/"/g, '\\"')}"`, limit: 2 }))) ?? []) as any[];
  if (!groups.length) throw new IscError(`Governance group "${groupName}" not found in ${client.tenantName}.`);
  const members = await listAll<Member>(`Members of ${groupName}`, (limit, offset) =>
    client.callResponse(`Members of ${groupName}`, () => api.listWorkgroupMembersV1({ workgroupId: groups[0].id, limit, offset, count: true })) as any);
  cache.set(key, { at: Date.now(), members });
  return members;
}

const same = (a?: string | null, b?: string | null): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export function matchesMember(viewer: Viewer, m: Member): boolean {
  return same(m.id, viewer.identityId) || same(m.name, viewer.name) || same(m.email, viewer.email) || same(m.email, viewer.name);
}

/**
 * Whether this person is in a group of `client`'s tenant. People sign in with one tenant and the group is read from the target,
 * where the same person has another id, and members are listed by display name: then the person is looked up there by user name.
 */
async function inGroup(client: IscClient, groupName: string, viewer: Viewer): Promise<boolean> {
  const members = await groupMembers(client, groupName);
  if (members.some((m) => matchesMember(viewer, m))) return true;
  if (!members.length) return false;
  const there = await personFinder(client, [])([viewer.name]).catch(() => null);
  return !!there?.id && members.some((m) => same(m.id, there.id));
}

/** How many different people these groups and names are, without those in `except`. Null: anyone, or it can't be read. */
export async function peopleIn(rule: { groups: string[]; users: string[] }, except: Iterable<string>, client: IscClient | null): Promise<number | null> {
  if (!rule.groups.length && !rule.users.length) return null;
  if (rule.groups.length && !client) return null;
  const left = new Set([...except].map((x) => x.toLowerCase())), users = new Set(rule.users.map((u) => u.toLowerCase()));
  try {
    const members = new Map<string, Member>();
    for (const g of rule.groups) for (const m of await groupMembers(client!, g)) members.set((m.id ?? m.name ?? '').toLowerCase(), m);
    const inside = async (name: string): Promise<boolean> => {
      for (const g of rule.groups) if (await inGroup(client!, g, { name })) return true;
      return false;
    };
    let n = members.size;
    // Somebody both named and in a group is one person.
    for (const u of users) if (!left.has(u) && !(await inside(u))) n++;
    for (const x of left) if (await inside(x)) n--;
    return n;
  } catch { return null; }
}

export interface TenantAdminStatus {
  isTenantAdmin: boolean;
  /** Where the answer came from: the person's sign-in, SailPoint's user API, or nowhere (not known). */
  source: 'sign-in' | 'SailPoint' | 'unknown';
}

const adminCache = new Map<string, { at: number; status: TenantAdminStatus }>();

/**
 * Whether the person is a SailPoint tenant admin (ORG_ADMIN). Read from their own sign-in token; when the
 * token doesn't carry their rights, asked of SailPoint through the target connection (cached 5 minutes).
 */
export async function tenantAdminStatus(viewer: Viewer, client: IscClient | null): Promise<TenantAdminStatus> {
  if (viewer.authorities !== undefined) {
    return { isTenantAdmin: viewer.authorities.some((a) => a.toUpperCase() === 'ORG_ADMIN'), source: 'sign-in' };
  }
  if (!client || !viewer.identityId) return { isTenantAdmin: false, source: 'unknown' };
  const key = `${client.tenantName}|${viewer.identityId}`;
  const hit = adminCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.status;
  try {
    const u = (await client.call('SailPoint user rights', () => client.api(AuthUsersApi).getAuthUserV1({ id: viewer.identityId! }))) as any;
    const status: TenantAdminStatus = { isTenantAdmin: (u?.capabilities ?? []).includes('ORG_ADMIN'), source: 'SailPoint' };
    adminCache.set(key, { at: Date.now(), status });
    return status;
  } catch {
    return { isTenantAdmin: false, source: 'unknown' };
  }
}

export interface RoleCheck {
  allowed: boolean;
  open: boolean; // no restriction configured
  reason?: string;
}

/** With two levels, whoever reviews or approves at one of them is an approver for everything but the decision itself: the menu, the list, the records. */
export function withLevels(policy: Policy): Policy {
  const l = policy.approval_levels, a = policy.roles.approvers;
  if (!l.two || (!a.groups.length && !a.users.length)) return policy;
  return { ...policy, roles: { ...policy.roles, approvers: { groups: [...new Set([...a.groups, ...l.peer.groups, ...l.manager.groups, ...l.peer_deputy.groups, ...l.manager_deputy.groups])], users: [...new Set([...a.users, ...l.peer.users, ...l.manager.users, ...l.peer_deputy.users, ...l.manager_deputy.users])] } } };
}

export async function checkRole(policy: Policy, role: RoleName, viewer: Viewer | null, client: IscClient | null): Promise<RoleCheck> {
  if (!viewer) return { allowed: false, open: false, reason: 'Sign in first.' };
  const rule = policy.roles[role] ?? { groups: [], users: [] };
  if (role === 'admins') {
    // SailPoint tenant admins are always admins of the app; the admin list adds others (e.g. a governance group).
    if ((await tenantAdminStatus(viewer, client)).isTenantAdmin) return { allowed: true, open: false };
    if (!rule.groups.length && !rule.users.length) {
      return { allowed: false, open: false, reason: 'Only SailPoint tenant admins can change settings.' };
    }
  } else if (!rule.groups.length && !rule.users.length) {
    return { allowed: true, open: true };
  }
  if (rule.users.some((u) => same(u, viewer.name) || same(u, viewer.email))) return { allowed: true, open: false };
  for (const g of rule.groups) {
    if (!client) break;
    try {
      if (await inGroup(client, g, viewer)) return { allowed: true, open: false };
    } catch (e) {
      return { allowed: false, open: false, reason: (e as Error).message };
    }
  }
  const label = { authors: 'create deployments', approvers: 'approve deployments', deployers: 'deploy deployments', admins: 'change settings', viewers: 'open Deployments' }[role];
  const where = [...rule.groups.map((g) => `the "${g}" governance group`), ...(rule.users.length ? ['the people named in Settings'] : [])].join(' or ');
  if (role === 'admins') return { allowed: false, open: false, reason: `Only SailPoint tenant admins and members of ${where} can ${label}.` };
  return { allowed: false, open: false, reason: `Only members of ${where} can ${label}.` };
}

/** The addresses of the admins, from their groups and the people listed by name. */
export async function adminEmails(policy: Policy, client: IscClient | null): Promise<string[]> {
  const { groups = [], users = [] } = policy.roles?.admins ?? ({} as any);
  return approverEmails({ ...policy, roles: { ...policy.roles, approvers: { groups, users } } } as Policy, client);
}

/** Email addresses of everyone who may approve, for notifications. */
export async function approverEmails(policy: Policy, client: IscClient | null): Promise<string[]> {
  const out = new Set<string>();
  // Named by the name they sign in with, or by their address.
  for (const u of policy.roles.approvers.users) for (const e of await emailOf(u, client)) out.add(e);
  for (const g of policy.roles.approvers.groups) {
    if (!client) break;
    try {
      for (const m of await groupMembers(client, g)) if (m.email) out.add(m.email);
    } catch {
      /* a missing group is reported where roles are checked */
    }
  }
  return [...out];
}

/** The email address SailPoint has for a user name, when exactly one person has that name. */
export async function emailOf(name: string, client: IscClient | null): Promise<string[]> {
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name)) return [name];
  if (!client) return [];
  try {
    const { peopleNamed } = await import('./owners');
    const found = await peopleNamed(client, name);
    return found.length === 1 && found[0].email ? [found[0].email] : [];
  } catch { return []; }
}

/** Why this person may not deploy these objects although a deployer, or null: some types can be kept to a few people (Settings, Deploy rights). */
export async function typeRightProblem(policy: Policy, keys: string[], viewer: Viewer, client: IscClient | null): Promise<string | null> {
  if (!policy.deploy_rights?.length) return null;
  const types = new Set(keys.map((k) => (k.startsWith('DELETE::') ? k.split('::')[1] : k.split('::')[0])));
  for (const r of policy.deploy_rights) {
    const mine = r.types.filter((t) => types.has(t));
    if (!mine.length || r.users.some((u) => same(u, viewer.name) || same(u, viewer.email))) continue;
    if ((await viewerGroups(r.groups, viewer, client)).length) continue;
    const who = [...r.groups.map((g) => `the "${g}" governance group`), ...(r.users.length ? [r.users.join(', ')] : [])].join(' or ');
    return `This deployment holds ${mine.map((t) => t.toLowerCase().replace(/_/g, ' ')).join(' and ')} objects, which only ${who} may deploy or roll back (Settings, Deploy rights).`;
  }
  return null;
}

/**
 * Those of these people whose account in the tenant is disabled by now: somebody who left can't answer for a change any more. People the
 * tenant doesn't know, and a search that fails, say nothing.
 */
export async function peopleWhoLeft(client: IscClient, names: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const name of new Set(names)) {
    try {
      const q = `name.exact:${JSON.stringify(name)}`;
      const r = await client.request<any[]>('Look up whether an approver is still active', 'POST', '/search/v1', { params: { limit: 10 }, data: { indices: ['identities'], query: { query: q } } });
      const hits = (r.data ?? []).filter((h) => String(h?.name ?? '').toLowerCase() === name.toLowerCase());
      if (hits.length && hits.every((h) => h.inactive === true || h.disabled === true || /^(DISABLED|DEACTIVATED|TERMINATED)$/i.test(String(h.status ?? '')))) out.push(name);
    } catch { /* decided without it */ }
  }
  return out;
}

/** Of the people who approved in the app, those who are no longer approvers: taken off the list, or out of the group. What can't be read changes nothing. */
export async function noLongerApprovers(policy: Policy, client: IscClient, approvals: { approver: string; approverId?: string; byRule?: boolean; inGroups?: string[]; level?: number; pullRequest?: boolean }[]): Promise<string[]> {
  const out: string[] = [], all = policy.roles.approvers;
  // Asked of the tenant now: what was true five minutes ago isn't enough for a deploy.
  clearGroupCache();
  for (const a of approvals) {
    if (a.pullRequest) continue;
    // Each level has people of its own.
    const own = a.level ? levelPeople(policy, a.level).all : all, rule = own.groups.length || own.users.length ? own : all;
    const groups = a.byRule ? a.inGroups ?? [] : rule.groups, users = a.byRule ? [] : rule.users;
    if (!groups.length && (a.byRule || !users.length)) continue;
    // An address in the list can be anybody's of that name: not decided here.
    if (users.some((u) => same(u, a.approver) || u.includes('@'))) continue;
    let still = false;
    for (const g of groups) {
      try { if (await inGroup(client, g, { name: a.approver, identityId: a.approverId })) { still = true; break; } } catch { still = true; break; }
    }
    if (!still) out.push(a.approver);
  }
  return out;
}

/** Approvals with the groups their people are in now, and what is different from when they approved. A group that can't be read just now stays as it was. */
export async function groupsAtDeploy<T extends { approver: string; approverId?: string; inGroups?: string[]; decision: string }>(client: IscClient, approvals: T[], groups: string[]): Promise<{ approvals: T[]; left: string[] }> {
  const left: string[] = [], asked = new Set(groups);
  const now = await Promise.all(approvals.map(async (a) => {
    if (a.decision !== 'approve' || !a.inGroups?.some((g) => asked.has(g))) return a;
    const inGroups: string[] = [];
    for (const g of a.inGroups) {
      let still = true;
      if (asked.has(g)) {
        try { still = await inGroup(client, g, { name: a.approver, identityId: a.approverId }); } catch (e) { still = !/^Governance group .* not found in /.test((e as Error).message); }
      }
      if (still) inGroups.push(g); else left.push(`${a.approver} is no longer in the group ${g}`);
    }
    return { ...a, inGroups };
  }));
  return { approvals: now, left };
}

/** Which of these governance groups the viewer belongs to (groups that can't be read are skipped). */
export async function viewerGroups(groups: string[], viewer: Viewer, client: IscClient | null): Promise<string[]> {
  const out: string[] = [];
  if (!client) return out;
  for (const g of groups) {
    try {
      if (await inGroup(client, g, viewer)) out.push(g);
    } catch {
      /* reported where roles are checked */
    }
  }
  return out;
}
