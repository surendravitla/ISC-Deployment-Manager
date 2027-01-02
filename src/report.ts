/** Self-contained HTML change report for the change board and auditors. */
import { fewInWords } from './named';
import { effectsOf } from './reach';
import { textDiff } from './textdiff';
import { Proof, kindOf } from './proof';
import { Weight, notesOf, points, said } from './priority';
import { movedPeople } from './impact';
import { partsInWords, rolledBackKeys } from './rollbackpart';
import { fieldList, plainKeys, rollbackLines, verifyFailure } from './words';
import { rulesNotLive } from './ruleapproval';
import { coverageSections } from './coverage';
import { accessLabel } from './analysis';
import { Plan, rollbackOf, addedKeys, deletedKeys, VerifyResult, DeployRecord, WatchState } from './pipeline';
import { EvidenceRecord } from './evidence';
import { recordNote, Approval } from './policy';
import { requirementStates } from './governance';
import { Run } from './run';
import { moment } from './ratelimit';
import { offPlan } from './approver';
import { rulesLine } from './ruleschange';
import { RECHECK_FILE, Recheck, recheckLine } from './recheck';

export type Tone = 'ok' | 'bad' | 'warn' | 'info' | 'off';

const CSS = `body{font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;max-width:980px;margin:32px auto;padding:0 16px;color:#1d2433}
h1{font-size:24px;margin-bottom:4px}h2{font-size:18px;margin-top:32px;border-bottom:1px solid #e3e6ec;padding-bottom:4px}
.meta{color:#5b6475}.pill{display:inline-block;padding:2px 10px;border-radius:12px;font-weight:600;font-size:13px}
.ok{background:#e3f6ea;color:#17663a}.info{background:#e8eefc;color:#163c9e}.bad{background:#fde7e7;color:#a01d1d}.warn{background:#fff4dc;color:#7a5600}.off{background:#eef0f3;color:#4b5565}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{border:1px solid #e3e6ec;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f6f7f9}code{background:#f1f3f6;padding:1px 4px;border-radius:4px;font-size:12.5px}ul{padding-left:20px}`;

const e = (x: unknown): string =>
  String(typeof x === 'string' ? x : JSON.stringify(x ?? null))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

/** Both values, or for long texts only the lines that differ. */
function changeCells(now: unknown, after: unknown): string {
  const d = textDiff(now, after);
  if (!d) return `<td>${e(now)}</td><td>${e(after)}</td>`;
  if (d.note) return `<td colspan="2">${e(d.note)}</td>`;
  const lines = d.lines.map((l) => (l.op === '~' ? `(${e(l.text)})` : `<span class="${l.op === '-' ? 'bad' : l.op === '+' ? 'ok' : ''}">${l.op} ${e(l.text)}</span>`)).join('\n');
  return `<td colspan="2">Lines with - are there now, lines with + after the deploy.<pre style="white-space:pre-wrap;overflow-wrap:anywhere">${lines}${d.more ? `\nAnd ${d.more} more lines.` : ''}</pre></td>`;
}

/** Audit events in plain words (the same as on the deployment page). */
const EVENTS: Record<string, string> = {
  'evidence-downloaded': 'Evidence exported', 'approved-in-app': 'Approval read from the app', 'approval-given-out': 'Approval given to the pipeline',
  requested: 'Plan requested', 'checked-again': 'Checked again before the deployment', 'priority-moved': 'An identity profile got the next free priority', 'approval-lapsed': 'An approval no longer counts', 'cleanup-retried': 'Deleting what was left tried again', 'confighub-backup': 'Backup in Configuration Hub', 'confighub-backup-before': 'Backup in Configuration Hub before the deployment', 'confighub-record': 'Recorded in Configuration Hub', 'connector-version': 'New version of a connector', 'draft-ready': 'Draft in Configuration Hub ready', 'earlier-version': 'Brings back an earlier version', 'fields-kept': "The tenant's own values kept", 'found-after-stop': 'Found in the tenant after a stop', 'import-in-parts': 'Imported in parts', 'left-for-later': 'Left for later', 'notified': 'Notified', 'owners-chosen': 'Owners chosen', 'plan-failed': 'Plan stopped', 'plan-waiting': 'Plan waits for the limits of SailPoint', 'rename-asked': 'Rename asked for', 'resume-skipped': 'Not resumed by itself', 'resumed-automatically': 'Resumed by itself', 'rollback-not-read-back': 'Rollback could not be read back', 'secret-lost': 'A secret has to be entered again', 'secrets-typed': 'Secrets entered for this deployment', 'step-reminder': 'Reminder of a step still to do', 'uploaded': 'Uploaded', 'watch-failed': 'Later check could not run', 'watched': 'Later check', 'planned-for': 'Planned time set', 'started-off-plan': 'Not started at the planned time', 'step-not-done': 'Step marked done, but not done in the tenant', 'waits-for-check': 'Waits for the developer\'s check', checked: 'Checked and sent for approval', 'approval-reminder': 'Approvers reminded', 'step-done': 'Step after the deployment done', planned: 'Planned', 'needs-fixing': 'Plan needs fixing (not sent for approval)',
  're-planned': 'Fixed and planned again', approve: 'Approved', reject: 'Rejected', 'sent-back': 'Sent back for changes', withdrawn: 'Withdrawn',
  'apply-blocked': 'Deploy stopped by a check', 'tasks-running': 'SailPoint tasks were running', imported: 'Imported',
  deployed: 'Deployed', 'deploy-failed': 'Deploy failed', 'deploy-waiting': 'Deploy waiting for ISC rate limit',
  'deploy-paused': 'Deploy paused part-way', 'deploy-resumed': 'Deploy resumed', 'resume-scheduled': 'Goes on by itself later', 'resume-refused': 'Resume refused (too late)',
  'paused-reminder': 'Reminder: deploy still paused', 'still-running': 'Still running at SailPoint',
  'held-back': 'Held back (refused by the target)', 'ticket-checked': 'Change ticket checked', 'ticket-refused': 'Deploy stopped by the change ticket', 'ticket-updated': 'Change ticket updated', 'ticket-update-failed': 'Change ticket not updated', 'held-back-deployed': 'Held-back objects deployed', 'held-back-still-refused': 'Held-back objects tried again (still refused)', 'app-closed-while-running': 'App closed while a step was running',
  'held-back-refused': 'Held-back objects not deployed (changed since the plan)', verified: 'Verified', 'verify-could-not-run': 'The checks could not run', 'found-after-error': 'In the tenant, although SailPoint answered with an error', 'rule-approval': 'Connector rule approval in SailPoint',
  'rolled-back': 'Rolled back', 'rolled-back-part': 'Some objects rolled back', 'rollback-asked': 'Rollback held: objects were changed since the deploy', 'rollback-waiting': 'Rollback waiting for ISC rate limit', 'restored-objects': 'Objects restored',
  'evidence-exported': 'Evidence copied', 'draft-waiting': 'Waiting for a Configuration Hub draft',
};

export function status(run: Run): [string, Tone] {
  if (run.has('rollback.json')) return ['Rolled back', 'warn'];
  if (run.load<{ at: string } | null>('rolling-back.json', null)) return ['Rollback stopped part-way', 'bad'];
  if (run.has('withdrawn.json') && !run.has('deploy.json')) return ['Withdrawn', 'off'];
  const w = run.load<WatchState | null>('watch.json', null);
  if (w && (w.status === 'failed' || w.status === 'error')) return ['Needs attention after deploy', 'bad'];
  const held = (run.load<{ heldBack?: { deployedAt?: string }[] } | null>('deploy.json', null)?.heldBack ?? []).filter((h) => !h.deployedAt).length;
  const back = rolledBackKeys(run).size;
  const heldText = `${held ? `, ${held} held back` : ''}${back ? `, ${back.toLocaleString('en-US')} rolled back` : ''}`;
  const rules = run.has('deploy.json') ? rulesNotLive(run) : [];
  if (rules.length && (!run.has('verify.json') || run.load<VerifyResult>('verify.json').passed)) {
    return rules.some((r) => r.state !== 'waiting') ? ['Deployed, but a connector rule is not live', 'bad'] : ['Deployed, connector rule waits for approval in SailPoint', 'warn'];
  }
  const steps = run.load<{ done?: unknown }[]>('after.json', []).filter((x) => !x.done).length;
  // Somebody still has something to do in SailPoint: not finished before that.
  if (steps && run.has('verify.json') && run.load<VerifyResult>('verify.json').passed) return [`Deployed, ${steps === 1 ? '1 step' : `${steps} steps`} still to do`, 'warn'];
  if (run.has('verify.json')) return run.load<VerifyResult>('verify.json').passed ? [`Deployed and verified${heldText}`, held || back ? 'warn' : 'ok'] : ['Post-deployment verification failed', 'bad'];
  if (run.has('deploy.json')) {
    const st = run.load<{ deploy: { status: string } }>('deploy.json').deploy.status;
    // One that goes on by itself when SailPoint's limit allows it needs nobody.
    if (st === 'PAUSED') return ['Deploy paused part-way', run.load<{ pause?: { reason?: string; until?: string } } | null>('deploy-journal.json', null)?.pause?.until ? 'warn' : 'bad'];
    if (st === 'PARTIAL') return ['Deploy stopped part-way', 'bad'];
    return [`Deployed, not verified${heldText}`, 'warn'];
  }
  // The app stopped while deploying and left no record: something of the deploy may be in the target.
  const jr = run.load<{ written?: unknown[]; importDone?: unknown; attributesDone?: unknown; import2Done?: unknown; writing?: unknown; importing?: { stillRunning?: boolean } } | null>('deploy-journal.json', null);
  if (jr && ((jr.written ?? []).length || jr.importDone || jr.attributesDone || jr.import2Done || jr.writing || (jr.importing && !jr.importing.stillRunning))) return ['Deploy stopped part-way', 'bad'];
  const replanning = run.load<{ replanning?: { failed?: string } } | null>('plan.json', null)?.replanning;
  if (replanning) return replanning.failed ? ['Planning again failed', 'bad'] : ['Being planned again', 'info'];
  const all = run.load<Approval[]>('approvals.json', []);
  const decisions = new Set(all.map((a) => a.decision));
  if (decisions.has('reject')) return all.filter((a) => a.decision === 'reject').pop()!.sendBack ? ['Changes requested', 'warn'] : ['Rejected', 'bad'];
  if (!decisions.has('approve') && run.has('plan.json')) {
    const p = run.load<{ blockers?: string[]; adds?: string[]; modifies?: Record<string, unknown> }>('plan.json');
    if ((p.blockers ?? []).length) return ['Needs fixing', 'bad'];
    if (!((p.adds ?? []).length + Object.keys(p.modifies ?? {}).length)) return ['Nothing to deploy', 'off'];
  }
  if (decisions.has('approve')) {
    // One of two approvals is not approved yet: it still waits, and the next approver has to find it.
    const p = run.load<Plan | null>('plan.json', null);
    const yes = run.load<Approval[]>('approvals.json', []).filter((a) => a.decision === 'approve' && !a.lapsed && (!p?.bundleHash || a.bundleHash === p.bundleHash));
    const open = requirementStates(p?.approvalRequirements ?? [], new Set(yes.map((a) => a.approver.toLowerCase())), yes).some((x) => !x.met);
    if (!open) return ['Approved, not deployed', 'info'];
  }
  return ['Waiting for approval', 'warn'];
}

export function render(run: Run): string {
  const p = run.load<Plan>('plan.json');
  const [label, tone] = status(run);
  const names = run.load<Record<string, string>>('names.json', {}), who = (u: string): string => (names[u.toLowerCase()] ? `${names[u.toLowerCase()]} (${u})` : u), notes = notesOf(p);
  const after = run.load<{ ref: string; text: string; by: string; person?: string; claimed?: { by: string; at: string }; seen?: { at: string; text: string }; done?: { by: string; at: string; checked?: string } }[]>('after.json', []);
  const shownProof = (q?: Proof): string => (q?.checked ? `<br><span class="meta">${e(q.checked)}</span>${q.call || q.answer ? `<details><summary>How this was checked</summary>${q.call ? `<p><code>${e(q.call)}</code></p>` : ''}${q.answer ? `<pre>${e(q.answer)}</pre>` : ''}</details>` : ''}` : '');
  const noted = (ref?: string): string => { const n = ref ? notes.get(ref) : undefined; return n ? `<br>Note from ${e(who(n.by))}: ${e(n.text)}` : ''; };
  const o: string[] = [
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Change report ${e(run.id)}</title><style>${CSS}</style></head><body>`,
    '<h1>Configuration change report</h1>',
    `<div class="meta">Run <code>${e(run.id)}</code>${p.stage && p.stage !== 'target' ? ` · stage <b>${e(p.stage)}</b>` : ''}${p.previousRun ? ` · continues <code>${e(p.previousRun)}</code>` : ''} · target <b>${e(p.target)}</b> · ticket <b>${e(p.ticket || '-')}</b> · author <b>${e(who(p.author))}</b> · bundle <code>${e(p.bundleHash.slice(0, 16))}</code></div>`,
    `<p><span class="pill ${tone}">${e(label)}</span></p>`,
    ...(p.risk ? [`<p>Risk <span class="pill ${p.risk.level === 'high' ? 'bad' : p.risk.level === 'medium' ? 'warn' : 'ok'}">${e(p.risk.level)}</span> score ${p.risk.score}${p.risk.reasons.length ? ` - ${e(p.risk.reasons.join('; '))}` : ''}</p>`] : []),
    ...(recordNote() ? [`<p class="meta">${e(recordNote())}</p>`] : []),
    '<h2>Scope</h2>',
    `<p>${addedKeys(p).length} added · ${Object.keys(p.modifies).length} modified · ${deletedKeys(p).length ? `${deletedKeys(p).length} deleted · ` : ''}${p.notInBundle} target objects untouched.${(run.load<{ method?: string } | null>('deploy.json', null)?.method ?? (p as { route?: string }).route) === 'confighub' ? ' Configuration Hub never deletes objects.' : ''}</p>`,
  ];
  const told = points(p), of = (w: Weight) => told.filter((x) => x.weight === w).map((x) => `<li${w === 'fix' ? ' class="bad"' : ''}>${w === 'break' ? `<b>${e(kindOf(x.proof))}:</b> ` : ''}${e(said(x))}${w === 'break' ? shownProof(x.proof) : ''}${noted(x.ref)}${x.fact ? `<br>When this deploys: ${e(x.fact)}` : ''}</li>`);
  if (of('fix').length) o.push('<h2>Had to be fixed first</h2><ul>', ...of('fix'), '</ul>');
  o.push(`<h2>Needs attention in ${e(p.target)}</h2><ul>`, ...(of('break').length ? of('break') : ['<li>Nothing needs attention.</li>']), '</ul>');
  const again = run.load<Recheck | null>(RECHECK_FILE, null);
  if (again) o.push('<h2>Checked again right before the deployment</h2>', `<p>At ${e(moment(again.at))}. ${e(recheckLine(again))}</p>`, ...(again.added.length + again.worse.length + again.solved.length + again.changed.length ? ['<ul>', ...again.added.map((x) => `<li class="bad"><b>New, so nothing was written:</b> ${e(x.text)}${x.checked ? `<br><span class="meta">${e(x.checked)}</span>` : ''}</li>`),
    ...again.worse.map((x) => `<li class="bad"><b>Worse than in the plan, so nothing was written:</b> ${e(x.now)}<br><span class="meta">In the plan: ${e(x.before)}${x.why ? `<br>Why: ${e(x.why)}` : ''}${x.checked ? `<br>${e(x.checked)}` : ''}</span></li>`), ...again.solved.map((x) => `<li><b>Solved:</b> ${e(x.text)}</li>`), ...again.changed.map((x) => `<li><b>Changed:</b> ${e(x.now)}<br><span class="meta">In the plan: ${e(x.before)}${x.checked ? `<br>${e(x.checked)}` : ''}</span></li>`), '</ul>'] : []));
  const started = run.load<{ at?: string; actor?: string } | null>('deploy.json', null), off = started?.at ? offPlan(p.plannedFor, run.events().find((x) => x.event === 'started-off-plan')?.at ?? started.at) : null;
  if (off) o.push(`<p><b>Not at the planned time:</b> ${e(who(started!.actor ?? ''))} started the deployment ${e(off)}.</p>`);
  if (p.rulesChanged?.length) o.push('<h2>Approval rules changed</h2><ul>', ...p.rulesChanged.map((c) => `<li>${e(rulesLine(c, who, moment))}${c.lines?.length ? `<br><span class="meta">${c.lines.slice(0, 10).map(([k, a, b]) => `${e(k)}. Before: ${e(a)} ${c.outcome ? 'Asked for' : 'Now'}: ${e(b)}`).join('<br>')}</span>` : ''}</li>`), '</ul>');
  if (p.sinceApproved?.lines.length) o.push(`<h2>Changed since the plan that was approved before</h2><ul>`, ...p.sinceApproved.lines.map((l) => `<li>${e(l).replace(/\n/g, '<br>')}</li>`), '</ul>');
  if (p.suggest) o.push(`<p>${e(p.suggest)}</p>`);
  if (p.checks) {
    const by = (k: string) => {
      const c = p.checksChosen?.[k as keyof typeof p.checks] ?? 'default';
      return c === 'author' ? `author (${e(p.checksChosenBy ?? '')})` : c === 'locked' ? 'admin, locked' : 'admin default';
    };
    o.push('<h2>Checks chosen</h2><table><tr><th>Check</th><th>Setting</th><th>Chosen by</th></tr>',
      ...Object.entries(p.checks).map(([k, v]) => `<tr><td>${e(k)}</td><td>${e(v)}</td><td>${by(k)}</td></tr>`), '</table>');
    if (p.checksRefused?.length) o.push(`<p class="meta">Locked by the admin, so the author's change was ignored: ${e(p.checksRefused.join(', '))}.</p>`);
  }
  if (p.approvalRequirements?.length) {
    o.push('<h2>Approvals needed</h2><ul>', ...p.approvalRequirements.map((r) => `<li>${e(r.name)}: ${r.count} from ${e([...r.groups.map((g) => `group "${g}"`), ...r.users].join(', ') || 'any approver')}</li>`), '</ul>');
  }
  if (p.substitutions?.length) {
    o.push('<h2>Environment-specific values replaced</h2><table><tr><th>Object</th><th>Field</th><th>Sandbox value</th><th>Deployed value</th></tr>',
      ...p.substitutions.map((x) => `<tr><td><code>${e(x.key)}</code></td><td><code>${e(x.path)}</code></td><td>${e(x.from)}</td><td>${e(x.to)}</td></tr>`), '</table>');
  }
  if (p.autoTestIdentities?.length) o.push('<h2>Test identities picked automatically</h2><ul>', ...p.autoTestIdentities.map((x) => `<li>${e(x.name)}: ${e(x.reason)}</li>`), '</ul>');
  if (p.importCheck) {
    o.push(`<p>SailPoint import check (preview, nothing changed): <b>${e(p.importCheck.status)}</b>, ${p.importCheck.errors.length} errors, ${p.importCheck.warnings.length} warnings.</p>`);
    if (p.importCheck.warnings.length) o.push('<ul>', ...p.importCheck.warnings.map((w) => `<li>${e(w)}</li>`), '</ul>');
  }
  for (const sec of coverageSections(p.coverage)) o.push(`<h2>${e(sec.title)}</h2><ul>`, ...sec.lines.map((l) => `<li>${e(l)}</li>`), '</ul>');
  if (of('look').length) o.push('<h2>Good to know</h2><ul>', ...of('look'), '</ul>');
  if (p.visibility?.length) {
    o.push('<h2>What the sign-ins could see</h2><ul>');
    for (const v of p.visibility) {
      const counts = v.counts.map((c) => `${e(c.type.toLowerCase())} ${c.exported}${c.second === null ? '' : c.agrees ? ' (agrees)' : ` vs ${c.second}`}`).join(', ');
      o.push(`<li>${e(v.tenant)} (${v.side}): user level ${e(v.level?.join(', ') ?? 'not given')}${counts ? `; counts ${counts}` : ''}`
        + (v.warnings.length || v.notes.length ? `<ul>${v.warnings.map((w) => `<li>Warning: ${e(w)}</li>`).join('')}${v.notes.map((n) => `<li>Not checked: ${e(n)}</li>`).join('')}</ul>` : '') + '</li>');
    }
    o.push('</ul>');
  }
  if (p.kept?.length) o.push('<h2>Good to know</h2><ul>', ...p.kept.map((w) => `<li>${e(w)}</li>`), '</ul>');
  const realAdds = p.adds.filter((k) => !['DELETE', 'CONNECTOR_FILE', 'BRANDING_LOGO', 'CUSTOM_CONNECTOR'].includes(k.split('::')[0]));
  if (realAdds.length) o.push('<h3>Added</h3><ul>', ...realAdds.map((k) => `<li><code>${e(k)}</code></li>`), '</ul>');
  if (after.length) o.push('<h2>To do after the deployment</h2><ul>', ...after.map((x) => `<li>${e(x.text)} ${x.done ? `Done by ${e(who(x.done.by))}, ${e(x.done.at)}.${x.done.checked ? ` ${e(x.done.checked)}` : ''}` : `Not done yet. ${e(who(x.person || x.by))} does it.${x.claimed ? ` Marked done by ${e(who(x.claimed.by))}, but it isn't: ${e(x.seen?.text ?? '')}` : x.seen ? ` ${e(x.seen.text)}` : ''}`}</li>`), '</ul>');
  const mods = Object.entries(p.modifies);
  if (mods.length) {
    o.push('<h3>Modified</h3><table><tr><th>Object</th><th>Field</th><th>Production now</th><th>After deploy</th></tr>');
    for (const [k, ch] of mods) {
      for (const c of ch.slice(0, 25)) o.push(`<tr><td><code>${e(k)}</code></td><td><code>${e(c.path)}</code></td>${changeCells(c.target, c.bundle)}</tr>`);
      if (ch.length > 25) o.push(`<tr><td></td><td colspan="3">And ${ch.length - 25} more fields, on the deployment's page.</td></tr>`);
    }
    o.push('</table>');
  }
  o.push('<h2>Predicted identity impact</h2>');
  const profiles = Object.entries(p.impact.profiles);
  if (!profiles.length) o.push('<p>No identity profile changes in this deployment.</p>');
  for (const [name, entry] of profiles) {
    const s = entry.sample;
    if (s?.looked) o.push(`<p><b>${e(name)}</b>: ${s.people} people, ${s.people <= s.looked ? 'all looked at' : `${s.looked} looked at, picked at random`}. Another lifecycle state: ${s.people <= s.looked ? '' : 'about '}${movedPeople(s)}${Object.keys(s.moves).length ? ` (${e(Object.entries(s.moves).map(([k, v]) => `${k}: ${v}`).join(', '))})` : ''}.</p>`);
    if (entry.canariesInProfile || !s?.looked) o.push(`<p><b>${e(name)}</b>: ${Object.keys(entry.identities).length} of ${entry.canariesInProfile} test identities change.</p>`);
    o.push('<ul>');
    for (const [id, info] of Object.entries(entry.identities)) {
      for (const [a, v] of Object.entries(info.changes)) o.push(`<li>${e(info.name ?? id)} · <code>${e(a)}</code>: ${e(v.from)} → ${e(v.to)}</li>`);
    }
    o.push(...entry.notPreviewable.map((x) => `<li class="meta">Not previewable: ${e(x)}</li>`), '</ul>');
  }
  const a = p.analysis;
  if (a?.access.length) {
    o.push('<h2>Who gains or loses access</h2><table><tr><th>Role or access profile</th><th>Gain</th><th>Lose</th><th>Has it now</th><th>What it gives</th><th>Test identities</th></tr>');
    for (const r of a.access) {
      const n = (x?: number) => (x === undefined ? 'not counted' : String(x));
      const nobody = r.change === 'new' && r.gained === 0 && r.lost === 0 ? '<br><span class="meta">nobody yet</span>' : '';
      const access = [...r.accessAdded.map((x) => `+ ${accessLabel(x, r.sources)}`), ...r.accessRemoved.map((x) => `- ${accessLabel(x, r.sources)}`)];
      o.push(`<tr><td><b>${e(nameOf(r.key))}</b><br><span class="meta">${e(typeLabel(r.key))} (${e(r.change)})</span></td><td>${n(r.gained)}${nobody}${r.sample.gained.length ? `<br><span class="meta">e.g. ${e(r.sample.gained.join(', '))}</span>` : ''}</td><td>${n(r.lost)}${r.sample.lost.length ? `<br><span class="meta">e.g. ${e(r.sample.lost.join(', '))}</span>` : ''}</td><td>${n(r.holders)}</td><td>${access.map(e).join('<br>') || 'No change'}</td><td>${e([r.canaries.gained.length ? `gain: ${r.canaries.gained.join(', ')}` : '', r.canaries.lost.length ? `lose: ${r.canaries.lost.join(', ')}` : ''].filter(Boolean).join('; ') || 'None affected')}</td></tr>`);
      if (r.note) o.push(`<tr><td colspan="6" class="meta">${e(r.note)}</td></tr>`);
    }
    o.push('</table>');
  }
  if (p.renamed?.length) o.push(`<h2>Objects with another name in ${e(p.target)}</h2><table><tr><th>Where it comes from</th><th>In ${e(p.target)}</th></tr>`, ...p.renamed.map((x) => `<tr><td><b>${e(nameOf(x.key))}</b><br><span class="meta">${e(typeLabel(x.key))}</span></td><td><b>${e(nameOf(x.to))}</b><br><span class="meta">${x.why === 'pair' ? 'Known by its id' : 'By a name in Settings'}</span></td></tr>`), '</table>');
  if (a?.reach?.length) {
    o.push('<h2>People affected by each object</h2><table><tr><th>Object</th><th>People</th><th>How</th></tr>',
      ...a.reach.map((r) => `<tr><td><b>${e(nameOf(r.key))}</b><br><span class="meta">${e(typeLabel(r.key))} (${e(r.change)})</span></td><td>${r.people === null ? 'not known' : r.people.toLocaleString('en-US')}</td><td>${r.who?.length ? `${effectsOf(r).map((x) => `<div><b>${e(x.what)}</b>: ${e(x.people)}</div>`).join('')}${r.who.map((w) => `<div class="meta">${e(fewInWords(w))}</div>`).join('')}<div class="meta">${e(r.what)}</div>` : e(r.what)}</td></tr>`), '</table>');
  }
  if (a?.sod.length) {
    o.push('<h2>Separation of duties</h2><ul>', ...a.sod.map((r) => `<li><b>${e(r.policy)}</b> (${e(r.change)})${r.newlyViolating !== undefined ? `: ${r.estimated ? 'about ' : ''}${r.newlyViolating} newly violating in ${e(p.target)}` : ''}${r.canaries.length ? `; test identities: ${e(r.canaries.join(', '))}` : ''}</li>`), '</ul>');
  }
  if (a?.sodPredictions?.length) {
    o.push("<h2>SailPoint's SoD prediction for test identities</h2><ul>", ...a.sodPredictions.map((r) => `<li>${e(r.identity)}: ${r.policies.length ? `<b>would violate</b> ${e(r.policies.join(', '))}` : 'no violations predicted'}${r.skipped.length ? ` <span class="meta">(not predicted: ${e(r.skipped.join(', '))})</span>` : ''}</li>`), '</ul>');
  }
  if (a?.workflows.length) {
    o.push('<h2>Workflows</h2>');
    for (const w of a.workflows) {
      o.push(`<p><code>${e(w.key)}</code> (${e(w.change)}, ${w.enabledAfter ? 'on' : 'off'} after deploy): ${e(w.trigger)}</p><ol>`,
        ...w.steps.map((st) => `<li>${st.risky ? '<span class="pill warn">changes production</span> ' : ''}${e(st.name)}: ${e(st.action)}</li>`), '</ol>');
    }
  }
  if (a?.lifecycle.length) {
    o.push('<h2>Lifecycle states</h2><ul>', ...a.lifecycle.map((r) => `<li><b>${e(r.state)}</b> (${e(r.change)}, ${r.peopleInState ?? '?'} people in it): ${e(r.changes.join('; ') || 'no change in what it does')}</li>`), '</ul>');
  }
  if (a?.sources.length) {
    o.push('<h2>Sources</h2><ul>', ...a.sources.map((r) => `<li><code>${e(r.key)}</code> (${e(r.change)}, connection before deploy: ${e(r.connectionBefore)}): ${e(r.areas.join(', ') || 'new source')}${r.notes.length ? `<ul>${r.notes.map((n) => `<li>${e(n)}</li>`).join('')}</ul>` : ''}</li>`), '</ul>');
  }
  if (a?.coverage.length) {
    o.push('<h2>What was checked</h2><table><tr><th>Object</th><th>Checked</th><th>Not checked</th></tr>',
      ...a.coverage.map((c) => `<tr><td><code>${e(c.key)}</code></td><td>${e(c.checks.join('; '))}</td><td>${e(c.gaps.join('; ') || '-')}</td></tr>`), '</table>');
  }
  const approvals = run.load<Approval[]>('approvals.json', []);
  const tested = run.events().filter((x: any) => x.event === 'source-tested');
  if (tested.length) o.push('<h2>Source connection tests after deploy</h2><ul>', ...tested.map((x: any) => `<li><code>${e(String(x.key))}</code>: ${e(String(x.status))}</li>`), '</ul>');
  o.push('<h2>Approvals</h2>');
  if (approvals.length) {
    o.push('<table><tr><th>When</th><th>Who</th><th>Decision</th><th>Comment</th><th>Bundle</th></tr>');
    for (const a of approvals) {
      o.push(`<tr><td>${e(a.at)}</td><td>${e(who(a.approver))}</td><td>${e(a.decision)}</td><td>${e(a.comment ?? '')}</td><td>${a.bundleHash === p.bundleHash ? 'matches' : 'DIFFERENT'}</td></tr>`);
    }
    o.push('</table>');
  } else {
    o.push('<p>None recorded.</p>');
  }
  if (run.has('deploy.json')) {
    const d = run.load<DeployRecord>('deploy.json');
    if (d.method === 'auto') {
      o.push(`<h2>Deployment</h2><p>By <b>${e(d.actor)}</b> at ${e(d.at)} · status <b>${e(d.deploy.status)}</b>${d.deploy.jobId ? ` · SP-Config import job <code>${e(d.deploy.jobId)}</code>` : ''}${d.backupJobId ? ` · SailPoint backup before import: export job <code>${e(d.backupJobId)}</code>` : ''}</p>`);
      if (d.imported?.length) o.push(`<p>Imported: ${e(d.imported.join(', '))}</p>`);
      if (d.objects?.length) o.push('<p>Written through SailPoint\'s APIs:</p><ul>', ...d.objects.map((c) => `<li>${e(c.action)} <code>${e(c.key)}</code>${c.fields?.length ? ` (${e(c.fields.join(', '))})` : ''}</li>`), '</ul>');
      if (d.warnings?.length) o.push(`<ul>${d.warnings.map((w) => `<li>${e(w)}</li>`).join('')}</ul>`);
    } else o.push(d.method === 'spconfig'
      ? `<h2>Deployment</h2><p>By <b>${e(d.actor)}</b> at ${e(d.at)} · SP-Config import job <code>${e(d.deploy.jobId)}</code> · status <b>${e(d.deploy.status)}</b>${d.backupJobId ? ` · SailPoint backup before import: export job <code>${e(d.backupJobId)}</code>` : ''}</p>`
        + (d.warnings?.length ? `<ul>${d.warnings.map((w) => `<li>${e(w)}</li>`).join('')}</ul>` : '')
      : `<h2>Deployment</h2><p>By <b>${e(d.actor)}</b> at ${e(d.at)} · draft <code>${e(d.draftId ?? '')}</code> · Config Hub job <code>${e(d.deploy.jobId)}</code> · status <b>${e(d.deploy.status)}</b></p>`);
    const hubLines: string[] = [];
    if (d.confighubRecord) {
      hubLines.push(d.confighubRecord.status === 'COMPLETE'
        ? `<li>Recorded in Uploads as "${e(d.confighubRecord.name)}" (<code>${e(d.confighubRecord.id ?? '')}</code>)${d.confighubRecord.removedOlder?.length ? `; older records removed: ${e(d.confighubRecord.removedOlder.join(', '))}` : ''}${d.confighubRecord.message ? ` (${e(d.confighubRecord.message)})` : ''}</li>`
        : d.confighubRecord.status === 'SKIPPED'
          ? `<li>Not recorded in Uploads (waiting for ISC's allowance, not an error): ${e(d.confighubRecord.message ?? '')}</li>`
          : `<li>Recording in Uploads failed: ${e(d.confighubRecord.message ?? '')}</li>`);
    }
    if (d.confighubBackup) {
      hubLines.push(d.confighubBackup.status === 'COMPLETE'
        ? `<li>Backup after deploy: "${e(d.confighubBackup.name)}" (<code>${e(d.confighubBackup.id ?? '')}</code>)</li>`
        : `<li>Backup after deploy "${e(d.confighubBackup.name)}": ${e(d.confighubBackup.status.toLowerCase())}${d.confighubBackup.message ? ` (${e(d.confighubBackup.message)})` : ''}</li>`);
    }
    if (hubLines.length) o.push('<p>In Configuration Hub:</p><ul>', ...hubLines, '</ul>');
  }
  if (run.has('verify.json')) {
    const v = run.load<VerifyResult>('verify.json');
    o.push(`<h2>Post-deployment verification</h2><p><span class="pill ${v.passed ? 'ok' : 'bad'}">${v.passed ? 'Passed' : 'Failed'}</span></p>${v.passed ? '' : `<p><b>What failed:</b> ${e(verifyFailure(v))}</p>`}`);
    const before = (v.sourcesAfter ?? []).filter((s) => s.ok === false && ![...v.newlyFailingSources, ...(v.waitingForSecrets ?? [])].some((x) => x.name === s.name));
    if (before.length) o.push('<p>Failing before the deploy and still failing:</p><ul>', ...before.map((s) => `<li>${e(s.name)}: ${e(s.detail)}</li>`), '</ul>');
    if (v.ownChecks?.length) o.push('<p>Your own checks:</p><ul>', ...v.ownChecks.map((x) => `<li>${e(x.name)}: ${x.ok ? 'passed' : 'failed'}. ${e(x.detail)}</li>`), '</ul>');
    if (v.newlyFailingSources.length) o.push('<p>Sources failing after the deploy:</p><ul>', ...v.newlyFailingSources.map((s) => `<li>${e(s.name)}: ${e(s.detail)}</li>`), '</ul>');
    if (v.waitingForSecrets?.length) o.push('<p>New sources waiting for their secrets (their connection test fails until the secrets are entered in SailPoint):</p><ul>', ...v.waitingForSecrets.map((s) => `<li>${e(s.name)}</li>`), '</ul>');
    if (v.configCheck) {
      const c = v.configCheck;
      const bad = Object.entries(c.mismatched);
      o.push(`<h3>Configuration check after deploy</h3><p>${bad.length || c.missing.length ? '' : 'Every deployed object matches the plan. '}${c.otherChanges.length} other object${c.otherChanges.length === 1 ? '' : 's'} changed in the target since planning.</p>`);
      if (c.filledIn) o.push('<p>SailPoint filled in values by itself. Everything planned is there:</p><ul>', ...Object.entries(c.filledIn).map(([k, w]) => `<li><code>${e(k)}</code>: ${w.map(e).join('<br>')}</li>`), '</ul>');
      if (c.missing.length) o.push('<p>Missing after deploy:</p><ul>', ...c.missing.map((k) => `<li><code>${e(k)}</code></li>`), '</ul>');
      if (bad.length) o.push('<p>These do not match the plan:</p><ul>', ...bad.map(([k, f]) => `<li><code>${e(k)}</code>: ${c.explained?.[k] ? `<br>${c.explained[k].what.map(e).join('<br>')}<br><b>Why:</b> ${e(c.explained[k].why)}<br><b>What to do:</b> ${e(c.explained[k].todo)}` : e(fieldList(f, 1000))}</li>`), '</ul>');
      if (c.otherChanges.length) o.push('<p class="meta">Changed by someone else:</p><ul>', ...c.otherChanges.map((k) => `<li><code>${e(k)}</code></li>`), '</ul>');
    }
    if (!v.passed && v.onFailure) o.push(`<p>On failure the checks said: <b>${e({ report: 'report only', rollback: 'roll back', rollback_delete: 'roll back and delete added objects' }[v.onFailure])}</b>.</p>`);
    for (const [title, group] of [['Unexpected changes', v.unexpectedChanges], ['Expected changes (predicted by plan)', v.expectedChanges]] as const) {
      const rows = Object.entries(group);
      if (!rows.length) continue;
      o.push(`<h3>${title}</h3><ul>`);
      for (const [who, diffs] of rows) o.push(`<li><b>${e(who)}</b><ul>${diffs.map((d) => `<li>${e(d)}</li>`).join('')}</ul></li>`);
      o.push('</ul>');
    }
  }
  if (run.has('rollback.json')) {
    const r = rollbackOf(run)!;
    o.push(`<h2>Rollback</h2><p>By <b>${e(r.actor)}</b> at ${e(r.at)} - ${e(r.reason)}.</p>`);
    for (const x of rollbackLines(r, p.adds)) o.push(`<p>${e(x.text)}</p><ul>`, ...x.keys.map((k) => `<li><code>${e(k)}</code></li>`), '</ul>');
    if (r.deleteFailed?.length) o.push("<p>These objects could not be deleted:</p><ul>", ...r.deleteFailed.map((f) => `<li><code>${e(f.key)}</code>: ${e(f.reason)}</li>`), '</ul>');
    if (r.notPutBack?.length) o.push('<p>These objects could not be set back completely:</p><ul>', ...r.notPutBack.map((f) => `<li><code>${e(f.key)}</code>: ${e(f.reason)}</li>`), '</ul>');
    if (r.requestsWaiting?.length) o.push('<p>These connector rules were never live, and SailPoint still holds their requests. Reject them there under Approvals, Connector Rules. If somebody approves them, they go live.</p><ul>', ...r.requestsWaiting.map((k) => `<li><code>${e(k)}</code></li>`), '</ul>');
    if (r.restoreWaiting?.length) o.push('<p>The earlier version of these connector rules waits for approval in SailPoint (Approvals, Connector Rules). Until then the deployed one stays live.</p><ul>', ...r.restoreWaiting.map((k) => `<li><code>${e(k)}</code></li>`), '</ul>');
    if (r.manualCleanup.length) {
      o.push("<p><b>Still in the target:</b> created by the deployment and not deleted by the rollback.</p><ul>",
        ...r.manualCleanup.map((k) => `<li><code>${e(k)}</code></li>`), '</ul>');
    }
  }
  const some = partsInWords(run);
  if (some) {
    o.push('<h2>Objects rolled back on their own</h2>');
    for (const x of some.parts) {
      o.push(`<p>By <b>${e(x.actor)}</b> at ${e(x.at)} - ${e(x.reason)}.</p>`);
      for (const l of x.lines) o.push(`<p>${e(l.text)}</p><ul>`, ...l.keys.map((k) => `<li>${e(plainKeys(k))} <code>${e(k)}</code></li>`), '</ul>');
      if (x.deleteFailed?.length) o.push('<p>These objects could not be deleted and are still there:</p><ul>', ...x.deleteFailed.map((f) => `<li><code>${e(f.key)}</code>: ${e(f.reason)}</li>`), '</ul>');
      if (x.notPutBack?.length) o.push('<p>These objects could not be set back completely:</p><ul>', ...x.notPutBack.map((f) => `<li><code>${e(f.key)}</code>: ${e(f.reason)}</li>`), '</ul>');
    }
    if (some.stays.length) o.push(`<p>Still deployed (${some.stays.length.toLocaleString('en-US')}):</p><ul>`, ...some.stays.map((k) => `<li>${e(plainKeys(k))} <code>${e(k)}</code></li>`), '</ul>');
  }
  const w = run.load<WatchState | null>('watch.json', null);
  if (w) {
    o.push(`<h2>Re-check after deploy</h2><p><span class="pill ${w.status === 'passed' ? 'ok' : w.status === 'scheduled' ? 'info' : 'bad'}">${e(w.status)}</span> ${w.checkedAt ? `checked ${e(w.checkedAt)}` : `due ${e(w.dueAt)}`}${w.error ? ` - ${e(w.error)}` : ''}</p>`);
    if (w.newlyFailingSources?.length) o.push('<ul>', ...w.newlyFailingSources.map((s) => `<li>Source failing: ${e(s.name)}: ${e(s.detail)}</li>`), '</ul>');
    const drift = Object.entries(w.driftedIdentities ?? {});
    if (drift.length) o.push('<ul>', ...drift.map(([who, d]) => `<li>${e(who)} changed since verification: ${e(d.join('; '))}</li>`), '</ul>');
  }
  const ev = run.load<EvidenceRecord[]>('evidence.json', []);
  if (ev.length) {
    o.push('<h2>Evidence copies</h2><table><tr><th>When</th><th>Why</th><th>Manifest SHA-256</th><th>Where</th></tr>',
      ...ev.map((r) => `<tr><td>${e(r.at)}</td><td>${e(r.reason)}</td><td><code>${e(r.manifestHash.slice(0, 16))}...</code></td><td>${r.results.map((x) => `${e(x.destination)}: ${x.ok ? e(x.location ?? 'ok') : `<span class="bad">${e(x.error ?? 'failed')}</span>`}`).join('<br>')}</td></tr>`), '</table>');
  }
  const waits = run.events().filter((x) => /-waiting$/.test(x.event)) as unknown as { at: string; event: string; actor: string; message: string; until: string }[];
  if (waits.length) {
    // Rate-limit waits are part of the record, and are not errors: nothing was sent for the step that waited.
    o.push('<h2>Waits for the rate limits of SailPoint</h2><table><tr><th>When</th><th>Step</th><th>Who</th><th>What SailPoint allows, and when it could start</th></tr>',
      ...waits.map((w) => `<tr><td>${e(w.at)}</td><td>${e(w.event === 'deploy-waiting' ? 'Deploy' : 'Rollback')}</td><td>${e(w.actor)}</td><td>${e(w.message)} (${e(w.until)})</td></tr>`), '</table>');
  }
  o.push('<h2>Audit trail</h2><table><tr><th>When</th><th>Event</th><th>Who</th></tr>');
  for (const ev of run.events()) o.push(`<tr><td>${e(ev.at)}</td><td>${e(EVENTS[ev.event] ?? ev.event)}</td><td>${e(ev.actor)}</td></tr>`);
  o.push('</table></body></html>');
  return o.join('\n');
}

const nameOf = (key: string): string => key.split('::').slice(1).join('::');
const typeLabel = (key: string): string => (key.startsWith('ACCESS_PROFILE::') ? 'Access profile' : key.startsWith('ROLE::') ? 'Role' : key.split('::')[0]);
