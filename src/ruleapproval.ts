/**
 * SailPoint holds a connector rule created or changed through its API until an admin of the tenant approves it
 * (Approvals, Connector Rules). Until then a new rule isn't in the tenant at all, and a changed one still runs its old
 * code. So a rule this app wrote counts as deployed only once SailPoint has put it live.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { IscClient, IscError } from './client';
import { callNamed, getNamed, listNamed } from './endpoints';
import type { Run } from './run';

export interface RuleState {
  key: string;
  id: string | null;
  state: 'live' | 'waiting' | 'refused' | 'missing';
  /** SailPoint's own word for it, such as PENDING_APPROVAL or APPROVAL_EXPIRED. */
  status?: string;
  by?: string;
  comment?: string;
  /** SailPoint's request for the approval, when it was made, and who has it. */
  requestId?: string;
  requested?: string;
  assignedTo?: string[];
  /** When the request of this deployment itself was made: another time is a later change by somebody else. */
  own?: string;
  checkedAt: string;
}

export const RULES_FILE = 'rule-approvals.json';
export const rulesNotLive = (run: Run): RuleState[] => run.load<RuleState[] | null>(RULES_FILE, null)?.filter((r) => r.state !== 'live') ?? [];

/** What one rule is waiting for, in a sentence. */
export function ruleStateText(r: RuleState, tenant: string): string {
  const name = r.key.split('::').slice(1).join('::');
  if (r.state === 'waiting') return `Connector rule ${name} waits for approval in ${tenant}. ${r.assignedTo?.length ? `SailPoint gave the request to ${r.assignedTo.slice(0, 5).join(', ')}${r.assignedTo.length > 5 ? ` and ${r.assignedTo.length - 5} more` : ''}. ${r.assignedTo.length === 1 ? 'Only this person can approve it' : 'One of them has to approve it'}, in SailPoint` : 'Approve it in SailPoint'} under Approvals, Connector Rules. Until then the rule isn't live.`;
  if (r.state === 'refused') {
    const why = { APPROVAL_EXPIRED: 'was not approved in time', APPROVAL_CANCELLED: 'was cancelled', REVIEW_REJECTED: "was refused by SailPoint's own review" }[r.status ?? ''] ?? `was refused${r.by ? ` by ${r.by}` : ''}`;
    return `Connector rule ${name} ${why} in ${tenant}, so it isn't live.${r.comment ? ` Comment: ${r.comment}` : ''} Correct it and deploy it again.`;
  }
  return `Connector rule ${name} was accepted by ${tenant} but isn't there. Look under Approvals, Connector Rules in ${tenant}.`;
}

async function draftOf(client: IscClient, id: string): Promise<any | null> {
  try { return await getNamed<any>(client, 'Read the approval of a connector rule', 'connector_rule_draft', { id }); }
  catch (e) { if ([400, 403, 404].includes((e as IscError).status ?? 0)) return null; throw e; }
}

/** SailPoint's open requests for these rules, by the rule's id. Never throws: without them the app says less. */
async function requestsOf(client: IscClient, rules: { id: string; name: string }[]): Promise<Map<string, { id: string; assignedTo: string[] }>> {
  const out = new Map<string, { id: string; assignedTo: string[] }>();
  const list = await listNamed<any>(client, 'List the open approval requests', 'approvals', {}, { mine: false, includeApprovers: true, filters: 'status eq "PENDING"' }).catch(() => [] as any[]);
  const open = list.filter((a) => /^PENDING$/i.test(String(a?.status ?? '')));
  const titles = (a: any): string[] => (Array.isArray(a?.name) ? a.name.map((n: any) => String(n?.value ?? '')) : [String(a?.name ?? '')]);
  for (const r of rules) {
    const byId = open.filter((a) => (a.referenceData ?? []).some((x: any) => String(x?.id ?? '') === r.id));
    const hits = byId.length ? byId : open.filter((a) => titles(a).some((t) => [r.name, `Create: ${r.name}`, `Update: ${r.name}`].includes(t)));
    if (hits.length !== 1) continue;
    const people = (hits[0].assignedTo ?? hits[0].approvers ?? []).map((x: any) => String(x?.name ?? '')).filter(Boolean) as string[];
    out.set(r.id, { id: String(hits[0].approvalId ?? hits[0].id ?? ''), assignedTo: [...new Set(people)] });
  }
  return out;
}

/** Where each written connector rule stands. `ids`: the ids SailPoint gave them, for rules that aren't listed yet. */
export async function checkRules(client: IscClient, keys: string[], ids: Record<string, string | undefined>): Promise<RuleState[]> {
  const rules = keys.filter((k) => k.startsWith('CONNECTOR_RULE::'));
  if (!rules.length) return [];
  const list = await listNamed<any>(client, 'List connector rules', 'connector_rules');
  const checkedAt = new Date().toISOString();
  const out: RuleState[] = [];
  for (const key of rules) {
    const there = list.find((r) => String(r.name) === key.slice('CONNECTOR_RULE::'.length));
    const id = there ? String(there.id) : ids[key] ?? null;
    const draft = id ? await draftOf(client, id) : null;
    const status = String(draft?.status ?? draft?.draft?.status ?? '');
    const approval = draft?.draft?.approval ?? draft?.approval;
    const comment = (approval?.comments ?? []).map((c: any) => String(c?.comment ?? '')).filter(Boolean).pop();
    const state = !status ? (there ? 'live' : 'missing') : /^PENDING/.test(status) ? 'waiting' : 'refused';
    out.push({ key, id, state, ...(status ? { status } : {}), ...(approval?.decidedBy ? { by: String(approval.decidedBy) } : {}), ...(comment ? { comment: comment.slice(0, 300) } : {}), ...(draft?.draft?.created ? { requested: String(draft.draft.created) } : {}), checkedAt });
  }
  const open = out.filter((r) => r.state === 'waiting' && r.id).map((r) => ({ id: r.id!, name: r.key.slice('CONNECTOR_RULE::'.length) }));
  const requests = open.length ? await requestsOf(client, open) : new Map();
  for (const r of out) {
    const q = r.id ? requests.get(r.id) : undefined;
    if (q?.id) r.requestId = q.id;
    if (q?.assignedTo.length) r.assignedTo = q.assignedTo;
  }
  return out;
}

/**
 * Rules whose earlier change still waits in SailPoint, before a plan is approved: SailPoint takes one change at a time, so the deployment would
 * stop. A new rule isn't in its list while it waits, so its id comes from the deployments made here (`runs`, their folder). Never throws.
 */
export async function alreadyWaiting(client: IscClient, keys: string[], runs?: string): Promise<string[]> {
  const rules = keys.filter((k) => k.startsWith('CONNECTOR_RULE::'));
  if (!rules.length) return [];
  const ids = new Map<string, Set<string>>();
  for (const d of runs && existsSync(runs) ? readdirSync(runs) : []) {
    try {
      const said = JSON.parse(readFileSync(join(runs!, d, RULES_FILE), 'utf8')) as RuleState[];
      for (const r of said) if (r.id && r.state === 'waiting' && rules.includes(r.key)) ids.set(r.key, (ids.get(r.key) ?? new Set()).add(r.id));
    } catch { /* no rules in that one */ }
  }
  const list = await listNamed<any>(client, 'List connector rules', 'connector_rules').catch(() => [] as any[]);
  const out: string[] = [];
  for (const key of rules) {
    const there = list.find((r) => String(r.name) === key.slice('CONNECTOR_RULE::'.length));
    for (const id of new Set([...(there ? [String(there.id)] : []), ...(ids.get(key) ?? [])])) {
      const draft = await draftOf(client, id).catch(() => null);
      if (/^PENDING/.test(String(draft?.status ?? draft?.draft?.status ?? ''))) { out.push(key); break; }
    }
  }
  return out;
}

/** Checks the rules of a deployment and keeps the answer with it. */
export async function checkRunRules(run: Run, client: IscClient, actor: string): Promise<RuleState[]> {
  const plan = run.load<{ adds: string[]; modifies: Record<string, unknown> }>('plan.json');
  const keys = [...plan.adds, ...Object.keys(plan.modifies)];
  if (!keys.some((k) => k.startsWith('CONNECTOR_RULE::'))) return [];
  const before = run.load<RuleState[] | null>(RULES_FILE, null) ?? [];
  const written = run.load<{ objects?: { key: string; id?: string }[] } | null>('deploy.json', null)?.objects ?? [];
  const ids = Object.fromEntries([...before.map((r) => [r.key, r.id ?? undefined]), ...written.map((w) => [w.key, w.id])]);
  const now = await checkRules(client, keys, ids);
  for (const r of now) {
    const b = before.find((x) => x.key === r.key);
    const own = b ? b.own ?? (b.state === 'waiting' && r.requested && r.requested <= b.checkedAt ? r.requested : undefined) : r.requested;
    if (own) r.own = own;
  }
  run.save(RULES_FILE, now);
  const short = (l: RuleState[]) => JSON.stringify(l.map((r) => [r.key, r.state, r.status]));
  if (short(now) !== short(before)) run.audit('rule-approval', actor, { rules: now.map((r) => ({ key: r.key, state: r.state, status: r.status ?? null, by: r.by ?? null })) });
  return now;
}

/**
 * SailPoint added checks to connector rules late in 2026. They refuse a type that its own guide allows (BuildMap), and code that ran before
 * (a statement in a JDBC rule). SailPoint Support switches them off for one tenant, so the message says that. Null: another error.
 */
export function ruleRefused(message: string, name: string, tenant: string, exists: boolean): string | null {
  const type = /Illegal value \\*"(\w+)\\*" for field \\*"type\\*"/.exec(message)?.[1];
  const calls = [...new Set([...message.matchAll(/Remove reference to ([\w.]+)/g)].map((m) => m[1]))];
  if (!type && !calls.length) return null;
  const what = type ? `rules of the type ${type}` : `code that uses ${calls.slice(0, 5).join(', ')}`;
  return `SailPoint does not accept ${what} in ${tenant} right now, so connector rule ${name} was not saved.${exists ? ' The rule that is there now keeps working.' : ''} If it worked before, ask SailPoint Support to switch off the new rule checks for this tenant, then deploy again.`;
}

/**
 * Cancels the open requests this deployment made, so that a change that was rolled back can't be approved later. A request somebody else made
 * since is left alone. Gives the rules whose request is gone; one SailPoint doesn't cancel stays waiting. Never throws.
 */
export async function cancelRequests(run: Run, client: IscClient, actor: string, rules: RuleState[], reason: string, wait = 2000): Promise<string[]> {
  const mine = rules.filter((r) => r.state === 'waiting' && r.requestId && r.requested && r.requested === r.own);
  if (!mine.length) return [];
  const asked: string[] = [];
  for (const r of mine) {
    try { await callNamed(client, `Cancel the approval request of ${r.key}`, 'POST', 'approval_cancel', { id: r.requestId! }, { data: { comment: `Rolled back: ${reason}`.slice(0, 900) } }); asked.push(r.key); }
    catch (e) { run.audit('rule-request-not-cancelled', actor, { rule: r.key, why: (e as Error).message.slice(0, 300) }); }
  }
  let gone: string[] = [];
  for (let i = 0; asked.length && gone.length < asked.length && i < 6; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, wait));
    gone = (await checkRunRules(run, client, actor).catch(() => [])).filter((r) => asked.includes(r.key) && ['refused', 'missing'].includes(r.state)).map((r) => r.key);
  }
  if (gone.length) run.audit('rule-request-cancelled', actor, { rules: gone });
  return gone;
}

/** Writes a rule. SailPoint refuses a second change while one is waiting. */
export async function writeRule(client: IscClient, name: string, id: string | null, rule: object): Promise<{ id: string; status: string }> {
  try {
    const r = id ? await callNamed<any>(client, `Update connector rule ${name}`, 'PUT', 'connector_rule', { id }, { data: { id, ...rule } })
      : await callNamed<any>(client, `Create connector rule ${name}`, 'POST', 'connector_rules', {}, { data: rule });
    return { id: String(r.data?.id ?? id ?? ''), status: String(r.data?.status ?? '') };
  } catch (e) {
    if (e instanceof IscError && e.status === 400 && /reference[ _]conflict/i.test(e.message)) {
      throw new IscError(`Connector rule ${name} already has a change waiting for approval in ${client.tenantName}, or a rule of that name was just made. Have it approved or refused there first (Approvals, Connector Rules).`, 400);
    }
    const refused = e instanceof IscError && e.status === 400 ? ruleRefused(e.message, name, client.tenantName, !!id) : null;
    if (refused) throw new IscError(refused, 400);
    throw e;
  }
}
