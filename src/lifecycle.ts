/**
 * The deployment steps with everything around them: change-ticket checks and updates, notifications,
 * and the report. Used by the app and by the command line, so both behave the same.
 */
import { checkRunRules, ruleStateText } from './ruleapproval';
import { checkPlan } from './policy';
import { IscClient, IscError } from './client';
import { NoticeContext, notify, postTicketUpdate, ticketStatus } from './integrations';
import { RECORD_PREFIX, pruneRecords, recordUpload, requestBackup } from './confighub';
import { isRateLimitWait, moment } from './ratelimit';
import * as pipeline from './pipeline';
import { Plan } from './pipeline';
import { NotifyEvent, Policy } from './policy';
import { render } from './report';
import { exportEvidence } from './evidence';
import { Run } from './run';
import { ExportDoc } from './spconfig';

export async function announce(run: Run, policy: Policy, client: IscClient | null, event: NotifyEvent, actor: string, summary: string, details: string[] = [], heading?: string): Promise<void> {
  const p = run.load<Plan>('plan.json');
  const ctx: NoticeContext = { event, runId: run.id, ticket: p.ticket, title: p.title, target: p.target, actor, summary, details, ...(heading ? { heading } : {}) };
  const results = await notify(policy, ctx, client);
  if (results.length) run.audit('notified', actor, { notice: event, results });
  try {
    const posted = await postTicketUpdate(policy, p.ticket, `[ISC Deployment Manager] ${summary}${details.length ? `\n${details.join('\n')}` : ''}`);
    if (posted) run.audit('ticket-updated', actor, { system: policy.ticket.system, notice: event });
  } catch (e) {
    run.audit('ticket-update-failed', actor, { error: (e as Error).message });
  }
}

const objects = (n: number): string => `${n.toLocaleString('en-US')} object${n === 1 ? '' : 's'}`;
/** Names for a message: all of a few, the first ten of many. */
const some = (keys: string[]): string => (keys.length <= 20 ? keys.join(', ') : `${keys.slice(0, 10).join(', ')} and ${(keys.length - 10).toLocaleString('en-US')} more`);

export async function planRun(run: Run, bundle: ExportDoc, target: IscClient, o: pipeline.PlanOptions, policy: Policy): Promise<Plan> {
  const p = await pipeline.plan(run, bundle, target, o);
  run.save('report.html', render(run));
  const problems = checkPlan(policy, p);
  if (problems.length) {
    // Not sent for approval: the author fixes it first.
    run.audit('needs-fixing', o.author, { problems: problems.slice(0, 20) });
    return p;
  }
  await announce(run, policy, target, 'planned', o.author,
    `Planned: ${pipeline.planCounts(p)}. Waiting for approval.`,
    [...p.warnings.slice(0, 20).map((w) => `Warning: ${w}`), ...(p.warnings.length > 20 ? [`And ${p.warnings.length - 20} more warnings, on the deployment's page.`] : [])]);
  return p;
}

export async function recordDecision(run: Run, policy: Policy, client: IscClient | null, who: string, decision: 'approve' | 'reject', comment: string, inGroups: string[] = []) {
  const rec = pipeline.approve(run, who, decision, comment, inGroups);
  run.save('report.html', render(run));
  await announce(run, policy, client, decision === 'approve' ? 'approved' : 'rejected', who,
    decision === 'approve' ? `Approved by ${who}.` : `Rejected by ${who}.`, comment ? [`Comment: ${comment}`] : []);
  return rec;
}

export interface DeployOutcome {
  deploy: pipeline.DeployRecord;
  verify?: pipeline.VerifyResult;
}

/** Ticket gate, deploy, then (by default) verify, with notifications and ticket updates. */
export async function deployRun(run: Run, target: IscClient, policy: Policy, actor: string,
  o: { draftId?: string; verify?: boolean; waitSeconds?: number; progress?: (step: string) => void; source?: IscClient | null } = {}): Promise<DeployOutcome> {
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
    deploy = await pipeline.apply(run, target, policy, actor, o.draftId, o.progress, o.source ?? null);
  } catch (e) {
    if (isRateLimitWait(e)) {
      // Not an error: nothing was deployed, and the deploy can start again from the time given.
      run.audit('deploy-waiting', actor, e.record);
    } else if ((e as Error).name === 'StillRunning') {
      // Not a failure: SailPoint is still working on it, and deploying again follows the same job.
    } else if (pipeline.isDeployPaused(e)) {
      await announce(run, policy, target, 'failed', actor, `${(e as Error).message.split('\n')[0].slice(0, 400)}${e.until && policy.resume_after_wait !== false ? ' If the app is running then, it goes on by itself.' : ''}`, [], 'Deployment paused');
    } else if (!(e as Error).message.startsWith('Apply blocked by policy')) {
      await announce(run, policy, target, 'failed', actor, `Deploy failed: ${(e as Error).message.slice(0, 300)}`);
    }
    run.save('report.html', render(run));
    throw e;
  }
  run.save('report.html', render(run));
  await announce(run, policy, target, 'deployed', actor, deploy.method === 'auto'
    ? whatWasDeployed(p, deploy)
    : deploy.method === 'spconfig'
      ? `Deployed with SP-Config import (job ${deploy.deploy.jobId}).`
      : `Deployed through Configuration Hub (job ${deploy.deploy.jobId}).`);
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
  const verify = await verifyRun(run, target, policy, actor, o.waitSeconds);
  return { deploy, verify };
}

/** "12 objects deployed: 10 new, 2 changed." for the message people get. */
export function whatWasDeployed(p: Pick<Plan, 'adds'>, d: pipeline.DeployRecord): string {
  const keys = [...new Set([...(d.imported ?? []), ...(d.objects ?? []).filter((c) => c.action !== 'unchanged').map((c) => c.key)])];
  const adds = new Set(p.adds);
  const deleted = keys.filter((k) => k.startsWith('DELETE::')).length;
  const added = keys.filter((k) => adds.has(k) && !k.startsWith('DELETE::')).length;
  const changed = keys.length - deleted - added;
  const held = d.heldBack?.length ?? 0;
  const n = (x: number) => x.toLocaleString('en-US');
  return `${n(keys.length)} object${keys.length === 1 ? '' : 's'} deployed: ${n(added)} new, ${n(changed)} changed${deleted ? `, ${n(deleted)} deleted` : ''}.${held ? ` ${n(held)} held back.` : ''}`;
}

/** A reminder that a deploy is still paused part-way (sent after 15 minutes, 1 hour and 4 hours). */
export async function remindPaused(run: Run, policy: Policy, client: IscClient | null, after: string, summary: string): Promise<void> {
  await announce(run, policy, client, 'failed', 'reminder', summary, [], 'Deployment still paused');
  run.audit('paused-reminder', 'reminder', { after });
}

/** Report, then evidence (the evidence includes the report). */
async function close(run: Run, policy: Policy, actor: string, reason: string): Promise<void> {
  run.save('report.html', render(run));
  const ev = await exportEvidence(run, policy, actor, reason);
  if (ev) run.save('report.html', render(run));
}

export async function verifyRun(run: Run, target: IscClient, policy: Policy, actor: string, waitSeconds?: number): Promise<pipeline.VerifyResult> {
  const v = await pipeline.verify(run, target, policy, actor, waitSeconds);
  const rules = v.rollback ? [] : (await checkRunRules(run, target, actor).catch(() => [])).filter((r) => r.state !== 'live');
  await close(run, policy, actor, v.passed ? 'verified' : v.rollback ? 'verification failed, rolled back' : 'verification failed');
  const unexpected = Object.keys(v.unexpectedChanges).length;
  if (v.passed) {
    const waiting = v.waitingForSecrets ?? [];
    await announce(run, policy, target, 'verify_passed', actor, (rules.length ? `${rules.length === 1 ? 'A connector rule is' : `${rules.length} connector rules are`} not live yet. ` : '') + `Verification passed: ${v.configCheck ? 'every deployed object was read back as planned, ' : ''}no unexpected changes, no new source failures.`
      + (waiting.length ? ` ${waiting.length === 1 ? 'One new source waits' : `${waiting.length} new sources wait`} for secrets to be entered in SailPoint.` : ''),
      [...rules.map((r) => ruleStateText(r, target.tenantName)), ...waiting.map((s) => `Waiting for secrets: ${s.name}`)]);
  } else {
    await announce(run, policy, target, 'verify_failed', actor,
      `Verification failed: ${unexpected} identities with unexpected changes, ${v.newlyFailingSources.length} sources newly failing`
      + `${v.configCheck ? `, ${Object.keys(v.configCheck.mismatched).length + v.configCheck.missing.length} deployed objects not as planned` : ''}.`,
      v.newlyFailingSources.map((s) => `Source failing: ${s.name}`));
    if (v.rollback) await announceRollback(run, policy, target, actor, v.rollback);
  }
  return v;
}

async function announceRollback(run: Run, policy: Policy, client: IscClient, actor: string, r: pipeline.RollbackRecord): Promise<void> {
  await announce(run, policy, client, 'rolled_back', actor,
    `Rolled back: ${objects(r.restored.length)} put back as before${r.deleted?.length ? `, ${r.deleted.length.toLocaleString('en-US')} added by this deployment deleted` : ''}. Reason: ${r.reason}`,
    [...(r.manualCleanup.length ? [`Added by this deployment and still in ${client.tenantName}: ${some(r.manualCleanup)}${r.deleteWaitsUntil ? `. SailPoint takes no more deletes of this kind before ${moment(r.deleteWaitsUntil)}` : ''}`] : []),
      ...(r.notPutBack?.length ? [`Not put back, or not fully: ${some(r.notPutBack.map((x) => x.key))}`] : []),
      ...(r.requestsWaiting?.length ? [`Reject in SailPoint (Approvals, Connector Rules), or they go live once approved: ${some(r.requestsWaiting)}`] : []),
      ...(r.restoreWaiting?.length ? [`The earlier version of these connector rules waits for approval in SailPoint (Approvals, Connector Rules). Until then the deployed one stays live: ${some(r.restoreWaiting)}`] : [])]);
}

export async function rollbackRun(run: Run, target: IscClient, policy: Policy, actor: string, reason: string, draftId?: string, deleteAdded = false, say?: (s: string) => void) {
  let r: pipeline.RollbackRecord;
  try {
    r = await pipeline.rollback(run, target, actor, reason, draftId, { deleteAdded, policy, say });
  } catch (e) {
    if (isRateLimitWait(e)) {
      run.audit('rollback-waiting', actor, e.record);
      run.save('report.html', render(run));
    }
    throw e;
  }
  await close(run, policy, actor, 'rolled back');
  await announceRollback(run, policy, target, actor, r);
  return r;
}

/** The scheduled re-check some hours after a verified deploy. */
export async function watchRun(run: Run, target: IscClient, policy: Policy, actor = 'watch'): Promise<pipeline.WatchState> {
  const st = await pipeline.watch(run, target, policy, actor);
  await close(run, policy, actor, `watch ${st.status}`);
  if (st.status === 'passed') {
    await announce(run, policy, target, 'watch_passed', actor, 'Re-check after deploy passed: sources and test identities unchanged.');
  } else {
    await announce(run, policy, target, 'watch_failed', actor,
      st.status === 'error' ? `Re-check after deploy could not run: ${st.error}` : `Re-check after deploy found problems: ${st.newlyFailingSources?.length ?? 0} sources newly failing, ${Object.keys(st.driftedIdentities ?? {}).length} test identities changed since verification.`,
      (st.newlyFailingSources ?? []).map((s) => `Source failing: ${s.name}`));
  }
  return st;
}
