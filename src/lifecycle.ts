/**
 * The deployment steps with everything around them: change-ticket checks and updates, notifications,
 * and the report. Used by the app and by the command line, so both behave the same.
 */
import { fieldList, namesByType, plainError, rollbackLines, verifyFailure, plainKeys, fieldWords } from './words';
import { checkRunRules, ruleStateText } from './ruleapproval';
import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { onlyWhat, RECHECK_FILE, Recheck, checkAgain, optionsKept, recheckLine, stopsIt, WAS, stillSo } from './recheck';
import { checkPlan, isProduction, levelToFill, openApprovals, requirementsNow, stagesOf, stillToCheck, validApprovers, writersOf } from './policy';
import { ApprovalRequirement, requirementStates } from './governance';
import { checkCode } from './priority';
import { IscClient, IscError } from './client';
import { attachToTicket, closeTicket, NoticeContext, notify, postTicketUpdate, ticketStatus } from './integrations';
import { RECORD_PREFIX, pruneRecords, recordUpload, requestBackup } from './confighub';
import { isRateLimitWait, moment } from './ratelimit';
import * as pipeline from './pipeline';
import { Plan } from './pipeline';
import { Approval, NotifyEvent, Policy } from './policy';
import { render } from './report';
import { evidenceZip, exportEvidence } from './evidence';
import { forPlan, readCredential } from './expiry';
import { AfterStep, BriefOptions, inBrief } from './approver';
import { called, fullNames } from './fullnames';
import { partsInWords } from './rollbackpart';
import { Run } from './run';
import { ExportDoc } from './spconfig';

export async function announce(run: Run, policy: Policy, client: IscClient | null, event: NotifyEvent, actor: string, summary: string, details: string[] = [], more: Partial<NoticeContext> = {},
  record: (entry: () => void) => Promise<void> | void = (entry) => entry()): Promise<void> {
  const p = run.load<Plan>('plan.json');
  const ctx: NoticeContext = { event, runId: run.id, ticket: p.ticket, title: p.title, target: p.target, stage: p.stage, actor, summary, details, requester: p.writers?.[0] ?? p.author, production: !!p.target && isProduction(policy, p), names: await namesInRun(run, client, [actor]), ...more };
  const results = await notify(policy, ctx, client);
  if (results.length) await record(() => run.audit('notified', actor, { notice: event, results }));
  try {
    const posted = await postTicketUpdate(policy, p.ticket, `[ISC Deployment Manager] ${summary}${details.length ? `\n${details.join('\n')}` : ''}`);
    if (posted) await record(() => run.audit('ticket-updated', actor, { system: policy.ticket.system, notice: event }));
  } catch (e) {
    await record(() => run.audit('ticket-update-failed', actor, { error: (e as Error).message }));
  }
}

/** A step after the deployment that nobody has marked as done: asked of the person who does it. */
export async function remindStep(run: Run, policy: Policy, client: IscClient | null, s: AfterStep): Promise<void> {
  const p = run.load<Plan>('plan.json'), x = p.ticket || run.id;
  await announce(run, policy, client, 'deployed', 'reminder', `A step of ${x} is still to do: ${s.text}`, [], { heading: 'Reminder: a step is still to do', tone: 'todo', requester: s.person || s.by,
    lead: s.text, todo: 'Do it in SailPoint. Then open the deployment and press "Mark as done". The app then checks it in the tenant. Until then the deployment is not finished.', facts: [['To be done by', s.person || s.by], ...(s.seen ? [['In the tenant', s.seen.text] as [string, string]] : []), ['Deployed', moment(run.load<pipeline.DeployRecord>('deploy.json').at)]] });
}

/** The full names of everybody in a deployment. Kept with it, so that its report can say them without asking a tenant. */
export async function namesInRun(run: Run, client: IscClient | null, more: string[] = []): Promise<Record<string, string>> {
  const p = run.load<Plan>('plan.json'), had = run.load<Record<string, string>>(NAMES_FILE, {});
  const now = { ...had, ...await fullNames(client, [p.author, ...(p.writers ?? []), p.checked?.by, ...run.load<Approval[]>('approvals.json', []).map((a) => a.approver), ...stepsAfter(run).map((x) => x.person), ...more]) };
  if (JSON.stringify(now) !== JSON.stringify(had)) run.save(NAMES_FILE, now);
  return now;
}
export const stepsAfter = (run: Run): AfterStep[] => run.load<AfterStep[]>(AFTER_FILE, []);

const objects = (n: number): string => `${n.toLocaleString('en-US')} object${n === 1 ? '' : 's'}`;
const list = (parts: string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
/** What a plan creates, changes and deletes. A new version of a connector that is there already is a change of it, though the plan lists it with the new objects. */
function touches(p: Plan): { create: string[]; change: string[]; remove: string[] } {
  const there = new Set((p.coverage?.connectors ?? []).filter((c) => c.inTarget).map((c) => `CUSTOM_CONNECTOR::${c.name}`)), added = pipeline.addedKeys(p);
  return { create: added.filter((k) => !there.has(k)), change: [...Object.keys(p.modifies), ...added.filter((k) => there.has(k))], remove: pipeline.deletedKeys(p) };
}
const NAMES_FILE = 'names.json';
export const AFTER_FILE = 'after.json';
/** A message that asks for approval: who wants what, what could break something, who is touched, where and when it goes. The rest is in the plan. */
export function asksFor(p: Plan, who: string, tenant = p.target, o: BriefOptions & { /** Why this level is asked. */ why?: string } = {}): Pick<NoticeContext, 'lead' | 'todo' | 'facts' | 'attention' | 'production'> & { lead: string; facts: [string, string][]; brief: true } {
  const b = inBrief(p, who || 'Somebody', tenant, o);
  return { lead: b.headline, todo: DECIDE, brief: true, production: b.production, attention: b.attention, facts: [...b.lines.map((x): [string, string] => [x.label, x.text]), ...b.facts, ...(o.why ? [['Why you are asked', o.why] as [string, string]] : [])] };
}
const DECIDE = 'Open the deployment and sign in. Then approve it, send it back or reject it. Nothing is deployed until you approve it.';

/** For a message: "12 objects to create, 3 to change and 1 to delete", and which ones, a line for each type. A few changed objects are named with their fields. */
export function whatChanges(p: Plan): [string, string][] {
  const t = touches(p), parts = ([[t.create.length, 'create'], [t.change.length, 'change'], [t.remove.length, 'delete']] as [number, string][]).filter(([n]) => n);
  const names = (keys: string[]) => namesByType(keys, 5).replace(/; (?=[A-Z][A-Za-z ]+(?: \([\d,]+\))?: )/g, '\n');
  const field = (f: string) => fieldWords(f).replace(/ \(.*$/, '');
  const changed = t.change.length > 8 ? names(t.change) : t.change.map((k) => {
    const f = [...new Set((p.modifies[k] ?? []).map((c) => field(c.path)))];
    return `${names([k])}${f.length ? ` (${f.slice(0, 4).join(', ')}${f.length > 4 ? ` and ${f.length - 4} more` : ''})` : k.startsWith('CUSTOM_CONNECTOR::') ? ' (new version)' : ''}`;
  }).join('\n');
  return [['Changes', list(parts.map(([n, w], i) => `${i ? n.toLocaleString('en-US') : objects(n)} to ${w}`)) || 'none'],
    ['To create', names(t.create)], ['To change', changed], ['To delete', names(t.remove)],
    ...(p.renamed?.length ? [['Other names', p.renamed.slice(0, 5).map((x) => `${x.key.split('::').slice(1).join('::')} is ${x.to.split('::').slice(1).join('::')} there`).join('\n') + (p.renamed.length > 5 ? `\nand ${(p.renamed.length - 5).toLocaleString('en-US')} more` : '')] as [string, string]] : [])];
}
const deployed = (run: Run): string => whatWasDeployed(run.load<Plan>('plan.json'), run.load<pipeline.DeployRecord>('deploy.json'));
/** Names for a message: all of a few, the first three of many. */
const some = (keys: string[]): string => (keys.length <= 5 ? keys.join(', ') : `${keys.slice(0, 3).join(', ')} and ${(keys.length - 3).toLocaleString('en-US')} more, listed on the page of the deployment`);

/** How many people get or lose access. */
const people = (p: Plan): number => (Array.isArray(p.analysis?.access) ? p.analysis!.access : []).reduce((n, r) => n + (r.gained ?? 0) + (r.lost ?? 0), 0);

export async function planRun(run: Run, bundle: ExportDoc, target: IscClient, o: pipeline.PlanOptions, policy: Policy): Promise<Plan> {
  const credential = forPlan(await readCredential(target, ''), policy, o.stage ?? 'target');
  const p = await pipeline.plan(run, bundle, target, { ...o, credential, keepOptions: optionsKept(o) });
  // It was approved once, and stopped because the tenant changed: whoever approves it again reads the difference first.
  const earlier = lastNumber(run), stop = run.load<Recheck | null>(RECHECK_FILE, null) ?? (earlier ? run.load<Recheck | null>(`history/plan-${earlier}/${RECHECK_FILE}`, null) : null), passed = earlier ? run.load<Approval[]>(`history/plan-${earlier}/approvals.json`, []).some((a) => a.decision === 'approve') : false;
  const noted = stop && stopsIt(stop) ? { at: stop.at, lines: [...stop.worse.map((x) => `${WAS}${x.before}\nNow: ${x.now}${x.why ? `\nWhy: ${x.why}` : ''}`), ...stop.added.map((x) => onlyWhat(x.text))] } : passed ? undefined : lastPlan(run)?.sinceApproved;
  const left = noted ? stillSo(p, noted.lines) : [], since = noted && left.length ? { ...noted, lines: left } : undefined;
  const more = people(p);
  if (isProduction(policy, p) && more && !p.requestedTestIdentities?.length && !p.autoTestIdentities?.length) p.suggest = `The access of ${more.toLocaleString('en-US')} ${more === 1 ? 'person' : 'people'} changes, and no test identities are chosen. Choose one or two of these people as test identities, so that the check after the deployment can say whether they really got it.`;
  if (since) p.sinceApproved = since;
  if (since || p.suggest) run.save('plan.json', p);
  const check = o.developerChecks && policy.approval_levels.check ? checkCode(p) : undefined;
  if (check) {
    p.toCheck = check;
    // Checked already, in the plan that this one replaces.
    const before = lastPlan(run), notes = { ...before?.notesBefore, ...before?.checked?.notes };
    if (!since && before?.checked?.code === check.code) p.checked = before.checked;
    else if (Object.keys(notes).length) p.notesBefore = notes;
    run.save('plan.json', p);
  }
  run.save('report.html', render(run));
  const problems = checkPlan(policy, p);
  if (problems.length) {
    // Not sent for approval: the author fixes it first.
    run.audit('needs-fixing', o.author, { problems: problems.slice(0, 20) });
    return p;
  }
  const open = stillToCheck(policy, p);
  // The developer reads the technical points first: nobody is asked to approve before that.
  if (open) run.audit('waits-for-check', o.author, { points: open });
  else await askForApproval(run, policy, target, p);
  return p;
}

const lastNumber = (run: Run): number => { const at = join(run.dir, 'history'); return existsSync(at) ? Math.max(0, ...readdirSync(at).map((d) => Number(d.replace('plan-', '')) || 0)) : 0; };
/** The plan that this one replaces. */
function lastPlan(run: Run): Plan | null {
  const n = lastNumber(run);
  return n ? run.load<Plan | null>(`history/plan-${n}/plan.json`, null) : null;
}

const turnsOf = (policy: Policy, p: Plan, approvals: Approval[]): ApprovalRequirement[] => requirementStates(requirementsNow(policy, p), validApprovers(policy, p, approvals, p.bundleHash), approvals);
/** The level whose turn it is. */
export function nextLevel(policy: Policy, p: Plan, approvals: Approval[]): ApprovalRequirement | undefined {
  return requirementStates(requirementsNow(policy, p), validApprovers(policy, p, approvals, p.bundleHash), approvals).find((r) => !r.met);
}
/** Only the people of that level are asked, each in the words of their part. */
export const askedOf = (r?: ApprovalRequirement, all: ApprovalRequirement[] = [], reminder = false): Partial<NoticeContext> => {
  const first = !!r && all.length > 1 && r.level === all[0].level;
  return { ...(r ? { askedOf: { groups: r.groups, users: r.users } } : {}), heading: `${reminder ? 'Reminder: ' : ''}${r && all.length > 1 ? `${reminder ? r.name.toLowerCase() : r.name} needed` : reminder ? 'approval needed' : 'Approval needed'}`,
    todo: `${first ? 'Open the deployment and sign in. Check the technical details, then approve it or send it back.' : DECIDE}` };
};

/** Tells the approvers. Where no approval is needed there is nobody to ask: no message to people, only to the webhook and the ticket. */
export async function askForApproval(run: Run, policy: Policy, target: IscClient | null, p: Plan, reminder = false): Promise<void> {
  const names = await namesInRun(run, target, policy.roles.deployers.users.slice(0, 5));
  const asks = requirementsNow(policy, p).some((r) => r.count > 0), approvals = run.load<Approval[]>('approvals.json', []), turn = nextLevel(policy, p, approvals);
  await announce(run, policy, target, 'planned', p.author,
    `Planned: ${pipeline.planCounts(p)}. ${asks ? 'Waiting for approval.' : 'No approval is needed.'}`,
    [...p.warnings.slice(0, 20).map((w) => `Warning: ${w}`), ...(p.warnings.length > 20 ? [`And ${p.warnings.length - 20} more warnings, on the deployment's page.`] : [])],
    { ...asksFor(p, p.author, p.target, { approvals, names, policy, steps: stepsAfter(run), why: turn?.why }), details: [], machineOnly: !asks, ...askedOf(turn, turnsOf(policy, p, approvals), reminder) });
}

export async function recordDecision(run: Run, policy: Policy, client: IscClient | null, who: string, decision: 'approve' | 'reject', comment: string, inGroups: string[] = [], sendBack = false) {
  const { rec, tell } = decisionOn(run, policy, client, who, decision, comment, inGroups, sendBack, '', levelToFill(policy, run.load<Plan>('plan.json'), run.load<Approval[]>('approvals.json', []), who, inGroups, true));
  await tell();
  return rec;
}

/** Records a decision. `tell` sends the messages, which takes seconds: call it when the next approver may go on. */
export function decisionOn(run: Run, policy: Policy, client: IscClient | null, who: string, decision: 'approve' | 'reject', comment: string, inGroups: string[] = [], sendBack = false, approverId = '', level: ApprovalRequirement | null = null, known?: Approval[]) {
  const rec = pipeline.approve(run, who, decision, comment, inGroups, sendBack, approverId, level);
  const plan = run.load<Plan>('plan.json');
  // Where people may approve their own change, approving it says that they read it.
  if (decision === 'approve' && plan.toCheck && plan.checked?.code !== plan.toCheck.code && writersOf(plan).has(who.toLowerCase())) { plan.checked = { code: plan.toCheck.code, by: who, at: new Date().toISOString() }; run.save('plan.json', plan); }
  run.save('report.html', render(run));
  const yes = decision === 'approve', ticket = plan.ticket || run.id;
  const all = [...(known ?? []).filter((a) => a.pullRequest), ...run.load<Approval[]>('approvals.json', [])], next = yes ? nextLevel(policy, plan, all) : undefined;
  const missing = yes ? openApprovals(policy, plan, all, plan.bundleHash).reduce((n, r) => n + r.count, 0) : 0;
  const more = missing === 1 ? 'One more approval is needed before it can be deployed.' : `${missing} more approvals are needed before it can be deployed.`;
  const words = (names: Record<string, string>) => sendBack
    ? { heading: 'Changes requested', tone: 'todo' as const, lead: `${called(names, who)} sent ${ticket} back for changes. Nothing was changed in ${plan.target}.`, todo: 'If this is your deployment, open it, read what to change, and press "Change and plan again". The new plan goes to the approvers automatically.' }
    : missing ? { heading: `Approved, ${missing} more needed`, tone: 'todo' as const, todo: `${more} If you are an approver and have not approved it yet, open the deployment and review it.` }
    : yes && run.has('pipeline.json') ? { todo: 'You don\'t need to do anything. The pipeline deploys it now.' } : {};
  // One level is done: the people of the next one hear of it now, and nobody else gets a message about half an approval.
  if (yes && next && next.level !== level?.level) return { rec, tell: () => askForApproval(run, policy, client, plan) };
  const tell = async (alone?: (entry: () => void) => Promise<void>) => announce(run, policy, client, yes ? 'approved' : 'rejected', who,
    yes ? `Approved by ${who}.${missing ? ` ${more}` : ''}` : sendBack ? `Sent back for changes by ${who}.` : `Rejected by ${who}.`, comment ? [`Comment: ${comment}`] : [],
    { ...words(await namesInRun(run, client, [who])), facts: [['Requested by', plan.author], [yes ? 'Approved by' : sendBack ? 'Sent back by' : 'Rejected by', who], [yes ? 'Comment' : sendBack ? 'What to change' : 'Reason', comment]], ...(comment ? { details: [] } : {}) }, alone);
  return { rec, tell };
}

/** The checks of the plan once more, right before the first write. Something new sends the plan back. */
async function lookAgain(run: Run, target: IscClient, policy: Policy, actor: string, source: IscClient | null, say: (s: string) => void): Promise<void> {
  const r = await checkAgain(run, target, policy, source, say);
  if (!r) return;
  run.audit('checked-again', actor, { result: recheckLine(r), ...(r.added.length ? { added: r.added.map((x) => x.text) } : {}), ...(r.worse.length ? { worse: r.worse.map((x) => `${x.now} Before: ${x.before}${x.why ? ` Why: ${x.why}` : ''}`) } : {}), ...(r.solved.length ? { solved: r.solved.map((x) => x.text) } : {}), ...(r.changed.length ? { changed: r.changed.map((x) => x.now) } : {}) });
  say(`Checked again: ${recheckLine(r)}`);
  if (!stopsIt(r)) return;
  const lines = [...r.worse.map((x) => `Worse than in the plan: ${x.now} Before: ${x.before}${x.why ? ` Why: ${x.why}` : ''}`), ...r.added.map((x) => `New: ${x.text}`)], what = lines.join(' ');
  // The page shows each point once, under "Checked again". A pipeline has only its log.
  for (const l of lines) say(l);
  const short = recheckLine(r);
  const p = run.load<Plan>('plan.json'), gave = [...new Set(run.load<Approval[]>('approvals.json', []).filter((a) => a.decision === 'approve' && !a.pullRequest).map((a) => a.approver))];
  decisionOn(run, policy, target, 'The app', 'reject', `Something changed since the plan was approved: ${short} Nothing was written`, [], true);
  // Its developer, and those who approved it: what they approved is not how it is any more.
  await announce(run, policy, target, 'rejected', actor, `Nothing was written: something changed since the plan was approved. ${what}`.slice(0, 1500), [], { heading: 'Deployment stopped, plan sent back', tone: 'todo', askedOf: { groups: [], users: gave }, tellAsked: true,
    lead: `${p.ticket || run.id} was not deployed to ${target.tenantName}, because something changed after the approval. Nothing was written.`, todo: 'If this is your deployment, open it, read what changed and plan it again. It then needs a new approval. Everybody else has nothing to do for now.',
    attention: [], facts: [...r.worse.flatMap((x): [string, string][] => [['What you approved', x.before], ['What it is now', x.now], ...(x.why ? [['Why it changed', x.why] as [string, string]] : [])]), ...r.added.map((x): [string, string] => ['What is new', x.text]), ['Started by', actor]] });
  throw Object.assign(new IscError(`Nothing was written. Something changed since the plan was approved: ${short} Read "Checked again right before the deployment", plan again, write a note about it, and have it approved again.`), { name: 'PlanSentBack' });
}

export interface DeployOutcome {
  deploy: pipeline.DeployRecord;
  verify?: pipeline.VerifyResult;
}

/** "2 of 7 objects are written. They stay as they are until it goes on.", from the first line of a pause. */
function soFar(message: string): string {
  const [, n, all] = /paused after ([\d,]+) of ([\d,]+) objects/.exec(message) ?? [];
  return !all ? 'See the deployment' : n === '0' ? `None of the ${all} objects is written yet.` : `${n} of ${all} objects ${n === '1' ? 'is' : 'are'} written. They stay as they are until it goes on.`;
}

/** Ticket gate, deploy, then (by default) verify, with notifications and ticket updates. */
export async function deployRun(run: Run, target: IscClient, policy: Policy, actor: string,
  o: { draftId?: string; verify?: boolean; checksFollow?: boolean; waitSeconds?: number; progress?: (step: string) => void; source?: IscClient | null } = {}): Promise<DeployOutcome> {
  const p = run.load<Plan>('plan.json');
  if (policy.ticket.system !== 'none' && policy.ticket.require_approved) {
    // A deploy the ticket stops is recorded: who tried, and why it didn't go out.
    const refuse = (reason: string): never => {
      run.audit('ticket-refused', actor, { system: policy.ticket.system, reason });
      throw new IscError(reason);
    };
    let st;
    try {
      st = await ticketStatus(policy, p.ticket);
    } catch (e) {
      return refuse(`Could not check change ticket ${p.ticket}: ${(e as Error).message}`);
    }
    if (!st?.found) return refuse(`Change ticket ${p.ticket} was not found in ${policy.ticket.system}.`);
    if (!st.approved) return refuse(`Change ticket ${p.ticket} is "${st.status}" in ${st.system}, not approved yet.`);
    run.audit('ticket-checked', actor, { system: st.system, status: st.status });
  }
  let deploy: pipeline.DeployRecord;
  try {
    deploy = await pipeline.apply(run, target, policy, actor, o.draftId, o.progress, o.source ?? null, () => lookAgain(run, target, policy, actor, o.source ?? null, o.progress ?? (() => undefined)));
  } catch (e) {
    if (isRateLimitWait(e)) {
      // Not an error: nothing was deployed, and the deploy can start again from the time given.
      run.audit('deploy-waiting', actor, e.record);
    } else if ((e as Error).name === 'StillRunning') {
      // Not a failure: SailPoint is still working on it, and deploying again follows the same job.
    } else if (pipeline.isDeployPaused(e)) {
      // One that goes on by itself is said once. The next pauses are on its page, and the result follows.
      const itself = !!e.until && policy.resume_after_wait !== false;
      if (!itself || run.events().filter((x) => x.event === 'deploy-paused').length < 2) await announce(run, policy, target, 'failed', actor, `${(e as Error).message.split('\n')[0].slice(0, 400)}${e.until && policy.resume_after_wait !== false ? ' If the app is running then, it continues automatically.' : ''}`, [], {
        heading: itself ? 'Deploy waits for SailPoint' : 'Deploy paused', tone: itself ? 'plain' : 'todo', lead: itself ? `The deployment of ${p.ticket || run.id} to ${p.target} waits for SailPoint's limit and goes on by itself.` : `The deployment of ${p.ticket || run.id} to ${p.target} is paused.`,
        todo: itself ? `You don't need to do anything while the app is running. It continues at ${moment(e.until!)}, and waits again when the limit asks for it. The next message is the result.` : 'Open the deployment and press Resume, or roll back what was already written.',
        facts: [['Why', plainKeys((e as Error).message.split('\n').slice(1).join(' ')).slice(0, 600)], ['So far', soFar((e as Error).message)], ['Deployed by', actor]] });
    } else if ((e as Error).name === 'PlanSentBack') {
      // Its author has the message already.
    } else if (!(e as Error).message.startsWith('Apply blocked by policy')) {
      await announce(run, policy, target, 'failed', actor, `Deploy failed: ${(e as Error).message.slice(0, 300)}`, [], { facts: [['What went wrong', plainError((e as Error).message).slice(0, 400)], ['Started by', actor]] });
    }
    run.save('report.html', render(run));
    throw e;
  }
  run.save('report.html', render(run));
  await announce(run, policy, target, 'deployed', actor, deploy.method === 'auto'
    ? `Deployed to ${p.target}. ${whatWasDeployed(p, deploy)}`
    : deploy.method === 'spconfig'
      ? `Deployed with SP-Config import (job ${deploy.deploy.jobId}).`
      : `Deployed through Configuration Hub (job ${deploy.deploy.jobId}).`, deploy.heldBack?.length ? [`These objects were held back and not deployed: ${some(deploy.heldBack.map((x) => x.key))}`] : [],
    // The message about the checks follows within minutes and says it is deployed: one of the two is enough for people.
    { facts: [['Result', deploy.method === 'auto' ? whatWasDeployed(p, deploy) : whatChanges(p)[0][1]], ['Deployed by', actor]], machineOnly: (o.verify !== false || !!o.checksFollow) && ['verify_passed', 'verify_failed'].every((x) => policy.notifications.events.includes(x as NotifyEvent)) });
  if (policy.record_in_confighub && deploy.method !== 'confighub') {
    // Configuration Hub's own deploys are already there; others are recorded as an upload of what was deployed.
    o.progress?.('Recording the deploy in Configuration Hub');
    const prefix = policy.confighub_record_prefix || RECORD_PREFIX;
    const name = `${prefix}${p.ticket || run.id}${p.title ? ` · ${p.title}` : ''}`.slice(0, 120);
    deploy.confighubRecord = await recordUpload(target, run.load<ExportDoc>('bundle.json'), name);
    if (deploy.confighubRecord.status === 'COMPLETE') {
      const pruned = await pruneRecords(target, policy.confighub_records_keep, prefix);
      if (pruned.deleted.length) deploy.confighubRecord.removedOlder = pruned.deleted;
      if (pruned.message) deploy.confighubRecord.message = `Older records not tidied: ${pruned.message}`;
    }
    run.save('deploy.json', deploy);
    run.audit('confighub-record', actor, deploy.confighubRecord);
  }
  if (policy.backup_after_deploy) {
    o.progress?.('Asking Configuration Hub for a backup');
    const name = `${policy.confighub_backup_prefix || 'After deployment '}${p.ticket || run.id}`.slice(0, 120);
    deploy.confighubBackup = await requestBackup(target, name, Number(process.env.ISCDM_BACKUP_WAIT_SECONDS ?? '180'));
    run.save('deploy.json', deploy);
    run.audit('confighub-backup', actor, deploy.confighubBackup);
  }
  if (o.verify === false) return { deploy };
  return { deploy, verify: await verifyAfterDeploy(run, target, policy, actor, o.waitSeconds) };
}

/** The checks right after a deploy. When they can't run, people still hear that it is deployed, and what to do. */
export async function verifyAfterDeploy(run: Run, target: IscClient, policy: Policy, actor: string, waitSeconds?: number): Promise<pipeline.VerifyResult> {
  try {
    return await verifyRun(run, target, policy, actor, waitSeconds);
  } catch (e) {
    const p = run.load<Plan>('plan.json');
    const why = (e as Error).message.split('\n')[0].slice(0, 300);
    if (!run.has('verify.json')) {
      run.audit('verify-could-not-run', actor, { error: why });
      await announce(run, policy, target, 'verify_failed', actor, `Deployed, but the checks could not run: ${why}`, [], {
        heading: 'Deployed, not checked', tone: 'todo', lead: `${p.ticket || run.id} was deployed to ${p.target}, but the checks afterwards could not run.`, todo: 'Open the deployment and press "Run the checks again".',
        facts: [['Result', deployed(run)], ['Reason', why], ['Deployed by', actor]] });
    }
    throw e;
  }
}

/** "10 objects were created and 2 were changed." for the message people get. */
export function whatWasDeployed(p: Pick<Plan, 'adds'>, d: pipeline.DeployRecord): string {
  const keys = [...new Set([...(d.imported ?? []), ...(d.objects ?? []).filter((c) => c.action !== 'unchanged').map((c) => c.key)])];
  const adds = new Set(p.adds);
  const deleted = keys.filter((k) => k.startsWith('DELETE::')).length;
  const added = keys.filter((k) => adds.has(k) && !k.startsWith('DELETE::')).length;
  const changed = keys.length - deleted - added;
  const held = d.heldBack?.length ?? 0;
  const parts = ([[added, 'created'], [changed, 'changed'], [deleted, 'deleted']] as [number, string][]).filter(([n]) => n);
  // "4 objects were created and 1 was changed."
  const said = list(parts.map(([n, w], i) => `${i ? n.toLocaleString('en-US') : objects(n)} ${n === 1 ? 'was' : 'were'} ${w}`));
  return `${said ? `${said}.` : 'No object had to be changed.'}${held ? ` ${objects(held)} ${held === 1 ? 'was' : 'were'} held back and not deployed.` : ''}`;
}

/** The names of what was deployed, a few of each type. */
function whichObjects(run: Run): [string, string][] {
  const d = run.load<pipeline.DeployRecord>('deploy.json');
  const keys = [...new Set([...(d.imported ?? []), ...(d.objects ?? []).filter((c) => c.action !== 'unchanged').map((c) => c.key)])];
  // More than a few are counted, and listed on the page.
  return keys.length && keys.length <= 3 ? [[keys.length === 1 ? 'Object' : 'Objects', namesByType(keys)]] : [];
}

/** A reminder that a deploy is still paused part-way (sent after 15 minutes, 1 hour and 4 hours). */
export async function remindPaused(run: Run, policy: Policy, client: IscClient | null, after: string, summary: string): Promise<void> {
  await announce(run, policy, client, 'failed', 'reminder', summary, [], { heading: 'Deploy still paused', tone: 'todo', lead: summary.split('. ')[0] + '.', todo: summary.split('. ').slice(1).join('. '), facts: [] });
  run.audit('paused-reminder', 'reminder', { after });
}

/** Report, then evidence (the evidence includes the report). */
async function close(run: Run, policy: Policy, actor: string, reason: string): Promise<void> {
  run.save('report.html', render(run));
  const ev = await exportEvidence(run, policy, actor, reason);
  if (ev) run.save('report.html', render(run));
}

export async function verifyRun(run: Run, target: IscClient, policy: Policy, actor: string, waitSeconds?: number, again = false): Promise<pipeline.VerifyResult> {
  const v = await pipeline.verify(run, target, policy, actor, waitSeconds, again);
  const rules = v.rollback ? [] : (await checkRunRules(run, target, actor).catch(() => [])).filter((r) => r.state !== 'live');
  await close(run, policy, actor, v.passed ? 'verified' : v.rollback ? 'verification failed, rolled back' : 'verification failed');
  const unexpected = Object.keys(v.unexpectedChanges).length;
  if (v.passed) {
    const waiting = v.waitingForSecrets ?? [], after = stepsAfter(run).filter((x) => !x.done);
    await announce(run, policy, target, 'verify_passed', actor, (rules.length ? `${rules.length === 1 ? 'A connector rule is' : `${rules.length} connector rules are`} not live yet. ` : '') + `All checks passed: ${v.configCheck ? 'every deployed object matches the plan, ' : ''}nothing changed unexpectedly, and no source stopped working.`
      + (waiting.length ? ` ${waiting.length === 1 ? 'One new source waits' : `${waiting.length} new sources wait`} for secrets to be entered in SailPoint.` : ''),
      [...rules.map((r) => ruleStateText(r, target.tenantName)), ...waiting.map((s) => `Waiting for secrets: ${s.name}`), ...after.map((x) => `${x.text} ${x.person || x.by} does it.`)], {
        facts: [['Result', deployed(run)], ...whichObjects(run), ['Checks', 'Everything works as planned.'], ['Deployed by', actor]],
        ...(rules.length || waiting.length || after.length ? { todo: 'Finish what is listed below in SailPoint.', tone: 'todo' as const, detailsTitle: 'Left to do in SailPoint' } : {}),
      });
  } else {
    await announce(run, policy, target, 'verify_failed', actor,
      `Post-deployment verification failed. ${verifyFailure(v)}`,
      [...v.newlyFailingSources.map((s) => `This source stopped working: ${s.name}`), ...Object.keys(v.unexpectedChanges).slice(0, 3).map((k) => `This test identity changed unexpectedly: ${k}`),
        ...Object.entries(v.configCheck?.mismatched ?? {}).slice(0, 3).map(([k, f]) => { const x = v.configCheck?.explained?.[k]; return x ? [`${k} is not as planned.`, ...x.what.slice(0, 5), `Why: ${x.why}`, `What to do: ${x.todo}`].join('\n') : `${k} does not match the plan. Different fields: ${fieldList(f)}`; }), ...(v.configCheck?.missing ?? []).slice(0, 3).map((k) => `${k} is missing in ${target.tenantName}`),
        ...(v.configCheck && (Object.keys(v.configCheck.mismatched).length > 3 || v.configCheck.missing.length > 3) ? ['The deployment page has the full list.'] : [])],
      { facts: [['What failed', verifyFailure(v)], ['Result', deployed(run)], ['Deployed by', actor]], detailsTitle: 'Details',
        ...(v.rollback ? { todo: 'You don\'t need to do anything. The app rolled the deployment back by itself. A second message says what was undone.' } : {}) });
    if (v.rollback) await announceRollback(run, policy, target, actor, v.rollback);
  }
  await finishTicket(run, policy, actor, v.passed);
  return v;
}

/**
 * The last word on the change ticket: the evidence is put on it, and it is closed when everything passed in the last stage. A ticket
 * system that is away or refuses it is noted, and never changes how the deployment ended.
 */
export async function finishTicket(run: Run, policy: Policy, actor: string, passed: boolean): Promise<void> {
  const p = run.load<Plan>('plan.json'), open = stepsAfter(run).some((x) => !x.done);
  const step = async (event: string, work: () => Promise<Record<string, unknown> | null>): Promise<void> => {
    try { const done = await work(); if (done) run.audit(event, actor, { system: policy.ticket.system, ...done }); } catch (e) { run.audit('ticket-update-failed', actor, { what: event, error: (e as Error).message }); }
  };
  if (!p.ticket) return;
  if (policy.ticket.attach_evidence) {
    await step('ticket-evidence', async () => {
      const z = evidenceZip(run, passed ? 'attached to the ticket after the checks' : 'attached to the ticket');
      return (await attachToTicket(policy, p.ticket, z.name, z.data)) ? { file: z.name } : null;
    });
  }
  const path = stagesOf(policy), last = !path.length || path[path.length - 1].name === p.stage;
  // A step that somebody still does in SailPoint keeps the ticket open, and the last one closes it.
  if (passed && last && !open) await step('ticket-closed', async () => { const as = await closeTicket(policy, p.ticket, `Deployed and verified by ISC Deployment Manager (${run.id}).`); return as ? { as } : null; });
}

async function announceRollback(run: Run, policy: Policy, client: IscClient, actor: string, r: pipeline.RollbackRecord, ofSome = false): Promise<void> {
  const stays = ofSome ? partsInWords(run)?.stays ?? [] : [], part = stays.length > 0;
  const done = rollbackLines(r, run.load<Plan>('plan.json').adds), name = run.load<Plan>('plan.json').ticket || run.id;
  const kept = r.deleteFailed?.length || r.deleteWaitsUntil ? [] : r.manualCleanup;
  const left = [
    ...(r.manualCleanup.length ? [`Still in ${client.tenantName}: ${some(r.manualCleanup)}.${r.deleteWaitsUntil ? ` ${(r.deleteFailed ?? []).some((f) => /tasks? (is|are) in progress/i.test(f.reason)) ? 'SailPoint is busy processing people and refuses the delete until that is done. The app tries again after' : 'SailPoint allows no more deletes of this kind before'} ${moment(r.deleteWaitsUntil)}.` : ''}`] : []),
    ...(r.notPutBack?.length ? [`These objects could not be fully restored: ${some(r.notPutBack.map((x) => x.key))}. The deployment page says why.`] : []),
    ...(r.requestsWaiting?.length ? [`These connector rules still wait for approval in SailPoint: ${some(r.requestsWaiting)}. Reject them there, under Approvals, Connector Rules. If someone approves them, they become active.`] : []),
    ...(r.restoreWaiting?.length ? [`The earlier version of these connector rules waits for approval in SailPoint under Approvals, Connector Rules: ${some(r.restoreWaiting)}. Until someone approves it, the deployed version stays active.`] : [])];
  const result = done.map((x) => x.text).join(' ') || (kept.length ? `Nothing was changed. The deployment only created new objects, and deleting them was not selected.` : `Nothing had to be changed in ${client.tenantName}.`);
  const LABEL = { changed: 'Set back', 'brought back': 'Created again', deleted: 'Deleted', cancelled: 'Request cancelled' };
  await announce(run, policy, client, 'rolled_back', actor, `${part ? `Only some objects were rolled back: ${namesByType([...r.restored, ...r.deleted], 20)}. ${stays.length === 1 ? 'One object stays' : `${stays.length.toLocaleString('en-US')} objects stay`} deployed.` : 'Rolled back.'} ${result} Reason: ${r.reason}`, left, {
    ...(part ? { heading: 'Some objects rolled back', lead: `${run.load<Plan>('plan.json').ticket || run.id}: some objects were rolled back in ${client.tenantName}. The others stay deployed.`, todo: 'You don\'t need to do anything. Put the corrected objects into a new deployment.' } : {}),
    facts: [['What was done', result],
      ...done.filter((x) => x.keys.length <= 3).map((x) => [LABEL[x.what], namesByType(x.keys, 20)] as [string, string]), ...(part ? [['Still deployed', namesByType(stays, 3)] as [string, string]] : []), ['Reason', r.reason], ['Rolled back by', actor]],
    ...(left.length ? { lead: r.manualCleanup.length ? `${name} was rolled back, but ${objects(r.manualCleanup.length)} ${r.manualCleanup.length === 1 ? 'is' : 'are'} still in ${client.tenantName}.` : `${name} was rolled back in ${client.tenantName}, but it is not finished.`,
      todo: r.deleteWaitsUntil ? 'You do not have to do anything while the app is running. It deletes the remaining objects automatically.' : 'Do the steps listed below.', tone: 'todo' as const, detailsTitle: 'What is still open' } : {}),
    // Deleting what the deployment made was not asked for: that is a choice, and no fault.
    ...(kept.length && left.length === 1 ? { lead: `${name} was rolled back. ${kept.length === 1 ? '1 new object is' : `${kept.length.toLocaleString('en-US')} new objects are`} still in ${client.tenantName}.`,
      todo: `If you do not need ${kept.length === 1 ? 'it' : 'them'}, open the deployment and select "Delete these objects". If you want to keep ${kept.length === 1 ? 'it' : 'them'}, do nothing.`, detailsTitle: 'Not deleted' } : {}) });
}

export async function rollbackRun(run: Run, target: IscClient, policy: Policy, actor: string, reason: string, draftId?: string, deleteAdded = false, say?: (s: string) => void, only?: string[]) {
  let r: pipeline.RollbackRecord;
  try {
    r = await pipeline.rollback(run, target, actor, reason, draftId, { deleteAdded, policy, say, ...(only ? { only } : {}) });
  } catch (e) {
    if (isRateLimitWait(e)) {
      run.audit('rollback-waiting', actor, e.record);
      run.save('report.html', render(run));
    }
    throw e;
  }
  await close(run, policy, actor, run.has('rollback.json') ? 'rolled back' : 'some objects rolled back');
  await announceRollback(run, policy, target, actor, r, !!only);
  await finishTicket(run, policy, actor, false);
  return r;
}

/** The scheduled re-check some hours after a verified deploy. */
export async function watchRun(run: Run, target: IscClient, policy: Policy, actor = 'watch'): Promise<pipeline.WatchState> {
  const st = await pipeline.watch(run, target, policy, actor);
  await close(run, policy, actor, `watch ${st.status}`);
  if (st.status === 'passed') {
    await announce(run, policy, target, 'watch_passed', actor, 'The later check passed: all sources work and the test identities are unchanged.', [], { facts: [['Result', 'All sources work, and the test identities are unchanged since the deployment.']] });
  } else {
    const src = st.newlyFailingSources?.length ?? 0, ids = Object.keys(st.driftedIdentities ?? {}).length;
    const found = st.status === 'error' ? `The check could not run: ${st.error}` : `${list([...(src ? [`${src} source${src === 1 ? '' : 's'} stopped working`] : []), ...(ids ? [`${ids} test ${ids === 1 ? 'identity' : 'identities'} changed`] : [])])} since the deployment.`;
    await announce(run, policy, target, 'watch_failed', actor, found, (st.newlyFailingSources ?? []).map((s) => `This source stopped working: ${s.name}`), { facts: [['Result', found]], detailsTitle: 'Sources' });
  }
  return st;
}
