/** The change request for a change advisory board: what, why, when, who, the risk, what is affected, how it is checked and how it is undone. */
import { moment } from './ratelimit';
import { Approval, Policy, recordNote } from './policy';
import { requirementStates } from './governance';
import { Pdf } from './pdf';
import { DeployRecord, Plan, VerifyResult, addedKeys, deletedKeys, rollbackOf } from './pipeline';
import { kindOf } from './proof';
import { notesOf, points, said } from './priority';
import { requirementsNow } from './policy';
import { status } from './report';
import { Run } from './run';
import { partsInWords } from './rollbackpart';
import { fromDifference } from './textdiff';
import { fieldWords, plainKeys, rollbackLines } from './words';

const show = (v: unknown): string => (v === null || v === undefined || v === '' ? '(empty)' : typeof v === 'string' ? v : JSON.stringify(v));
/** Both sides of a change, each from where they begin to differ. */
const sides = (now: unknown, after: unknown): [string, string] => fromDifference(show(now), show(after), 300);
const count = (n: number, one: string): string => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

export function changeRequestPdf(run: Run, policy: Policy): Buffer {
  const p = run.load<Plan>('plan.json'), all = run.load<Approval[]>('approvals.json', []), [label] = status(run);
  const x = p.ticket || run.id, where = `${p.target}${p.stage && p.stage !== 'target' ? ` (${p.stage})` : ''}`;
  const d = new Pdf(`${x}, ${where}. Made ${moment(new Date())} from the plan with checksum ${p.bundleHash.slice(0, 16)}.`);
  const full = run.load<Record<string, string>>('names.json', {}), who = (u: string): string => (full[u.toLowerCase()] ? `${full[u.toLowerCase()]} (${u})` : u);
  const adds = addedKeys(p), dels = deletedKeys(p), mods = Object.entries(p.modifies);
  d.title(`Change request ${x}`);
  d.text(p.title && p.title !== x ? p.title : 'SailPoint Identity Security Cloud configuration change', 0.25);
  const windows = (policy.change_windows ?? []).filter((w) => !w.stages?.length || w.stages.includes(p.stage ?? 'target'));
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  d.table(['', ''], [
    ['Tenant', where], ['Requested by', `${who(p.author)}, ${moment(p.created)}`], ['Status', label], ['Risk', p.risk ? `${p.risk.level}${p.risk.reasons.length ? `: ${p.risk.reasons.map(plainKeys).join('; ')}` : ''}` : 'Not rated'],
    ['Changes', `${count(adds.length, 'object')} created, ${mods.length.toLocaleString('en-US')} changed, ${dels.length.toLocaleString('en-US')} deleted`],
    ['Deploy window', windows.length ? windows.map((w) => `${w.days?.length ? `${w.days.map((n) => names[n - 1]).join(', ')} ` : ''}${w.start} to ${w.end} ${w.time_zone || 'UTC'}`).join('; ') : 'Any time after approval'],
    ...(p.git ? [['Source', `${p.git.repository}, commit ${p.git.commit.slice(0, 12)}`]] : []),
  ], [1, 4]);

  const rules = (p.rulesChanged ?? []).map((c) => `Approval rules changed by ${who(c.by)} on ${moment(c.at)}${c.confirmedBy ? `, confirmed by ${who(c.confirmedBy)}` : ''}.`);
  const notes = notesOf(p), every = points(p), told = (w: string) => every.filter((x) => x.weight === w).map((x) => `${x.weight === 'break' ? `${kindOf(x.proof)}: ` : ''}${plainKeys(said(x))}${x.weight === 'break' && x.proof?.checked ? ` ${x.proof.checked}` : ''}${x.ref && notes.get(x.ref) ? ` Note from ${who(notes.get(x.ref)!.by)}: ${notes.get(x.ref)!.text}` : ''}${x.fact ? ` When this deploys: ${x.fact}` : ''}`), breaks = told('break'), smaller = told('look');
  if (p.blockers?.length) { d.heading('To be fixed before approval'); d.list(p.blockers.map(plainKeys)); }
  d.heading(`Needs attention in ${p.target}`);
  if (breaks.length) d.list(breaks.slice(0, 30)); else d.text(`Nothing in ${p.target} needs attention.`);
  if (rules.length) d.list(rules);
  if (breaks.length > 30) d.text(`And ${breaks.length - 30} more, on the deployment's page.`);
  if (smaller.length) d.text(`${count(smaller.length, 'more point')} that ${smaller.length === 1 ? 'is' : 'are'} good to know ${smaller.length === 1 ? 'is' : 'are'} listed at the end.`);

  d.heading('Who is affected');
  const access = (p.analysis?.access ?? []).filter((a) => a.gained || a.lost || a.holders);
  const people = Object.entries((p.impact as { profiles?: Record<string, { sample?: { people: number; stateChanges: number; looked: number } }> } | undefined)?.profiles ?? {}).filter(([, v]) => v.sample);
  d.list([
    ...access.slice(0, 40).map((a) => plainKeys(`${a.key}: ${count(a.gained ?? 0, 'person').replace('persons', 'people')} gain it, ${(a.lost ?? 0).toLocaleString('en-US')} lose it, ${(a.holders ?? 0).toLocaleString('en-US')} have it now.`)),
    ...people.map(([n, v]) => `Identity profile ${n}: ${v.sample!.people.toLocaleString('en-US')} people. Of ${v.sample!.looked} looked at, ${v.sample!.stateChanges} would get another lifecycle state.`),
    ...(!access.length && !people.length ? ['No role, access profile or identity profile changes who has access.'] : []),
  ]);

  d.heading('What changes');
  if (adds.length) { d.text('Created'); d.list(adds.slice(0, 200).map(plainKeys)); if (adds.length > 200) d.text(`And ${adds.length - 200} more.`); }
  if (dels.length) { d.text('Deleted'); d.list(dels.slice(0, 200).map((k) => plainKeys(k.replace(/^DELETE::/, '')))); }
  const lines = mods.flatMap(([k, cs]) => cs.slice(0, 25).map((c) => [plainKeys(k), fieldWords(c.path), ...sides(c.target, c.bundle)]));
  if (lines.length) { d.table(['Object', 'Field', 'Now', 'After'], lines.slice(0, 400), [3, 3, 4, 4]); if (lines.length > 400) d.text(`And ${lines.length - 400} more fields, in the report of the deployment.`); }

  d.heading('How it is checked');
  d.list(['Before writing: the tenant is compared with the plan again. If somebody changed one of these objects since, nothing is written.', 'After writing: every object is read back from the tenant and compared with the plan.',
    ...(p.checks?.source_checks && p.checks.source_checks !== 'none' ? ['The connections of the sources concerned are tested before and after.'] : []),
    ...((p.requestedTestIdentities?.length ?? 0) + (p.autoTestIdentities?.length ?? 0) ? [`${count((p.requestedTestIdentities?.length ?? 0) + (p.autoTestIdentities?.length ?? 0), 'test identity').replace('identitys', 'identities')} compared before and after.`] : []),
    ...(policy.smoke_checks ?? []).filter((c) => !c.stages?.length || c.stages.includes(p.stage ?? 'target')).map((c) => `Own check: ${c.name}.`)]);
  d.heading('How it is undone');
  d.list([p.checks?.on_verify_failure === 'rollback' ? 'A failed check rolls the deployment back by itself.' : 'If a check fails, a deployer decides whether to roll back.',
    'A rollback puts the changed objects back as they were in the copy of the tenant taken before the deploy, and deletes what was created.', ...(dels.length ? ['Deleted objects are created again from that copy, without accounts, passwords and who had the access.'] : [])]);

  if (smaller.length) { d.heading('Good to know'); d.list(smaller.slice(0, 60)); if (smaller.length > 60) d.text(`And ${smaller.length - 60} more, on the deployment's page.`); }

  d.heading('Approvals');
  const yes = all.filter((a) => a.decision === 'approve' && !a.lapsed && a.bundleHash === p.bundleHash);
  const need = requirementStates(requirementsNow(policy, p), new Set(yes.map((a) => a.approver.toLowerCase())), yes);
  if (need.length) d.list(need.map((r) => `${r.name}: ${r.have.length} of ${r.count}${r.have.length ? ` (${r.have.join(', ')})` : ''}`));
  if (all.length) d.table(['Who', 'Decision', 'When', 'Comment'], all.map((a) => [who(a.approver), a.lapsed ? 'Approved, no longer counts' : a.decision === 'approve' ? 'Approved' : a.sendBack ? 'Asked for changes' : 'Rejected', moment(a.at), a.comment || '']), [2, 2, 2, 4]);

  const done = run.load<DeployRecord | null>('deploy.json', null), checked = run.load<VerifyResult | null>('verify.json', null);
  if (done) { d.heading('What happened'); d.list([`Deployed by ${done.actor}, ${moment(done.at)}.`, ...(checked ? [`Verification: ${checked.passed ? 'passed' : 'failed'}.`] : []), ...(run.has('rollback.json') ? ['Rolled back.'] : [])]);
    // Every object by name: whoever reads this months later has no other place to look.
    const all = run.has('rollback.json') && !partsInWords(run) ? [{ ...rollbackOf(run)!, lines: rollbackLines(rollbackOf(run)!, p.adds) }] : partsInWords(run)?.parts ?? [];
    for (const x of all) { d.heading(`Rolled back by ${x.actor}, ${moment(x.at)}`); d.list([`Reason: ${x.reason}`, ...x.lines.flatMap((l) => [l.text, ...l.keys.map((k) => `  ${plainKeys(k)}`)])]); }
    const stays = partsInWords(run)?.stays ?? [];
    if (stays.length) { d.heading('Still deployed'); d.list(stays.map(plainKeys)); } }
  if (recordNote()) d.text(recordNote()!, 0.35);
  if (d.lost) d.text(`${count(d.lost, 'letter')} of another script can't be shown in this file and ${d.lost === 1 ? 'stands' : 'stand'} as "?". The report of the deployment shows them.`, 0.35);
  return d.build(`Change request ${x}`);
}
