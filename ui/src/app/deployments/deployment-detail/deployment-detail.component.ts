import { CommonModule } from '@angular/common';
import { Component, OnInit, OnDestroy, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FrameService } from '../../frame.service';
import { PlainPipe } from '../plain.pipe';
import { IconComponent } from '../../ui/icon.component';
import { ListTypesComponent } from '../../ui/list-types.component';
import { ListView } from '../../ui/list-view';
import { ReportProblemComponent } from '../report-problem/report-problem.component';
import { NamesComponent } from '../../ui/names.component';
import { TextDiff, textDiff } from '../../../../../src/textdiff';
import { TextDiffComponent } from '../../ui/text-diff.component';
import { PeoplePanelComponent } from '../../ui/people-panel.component';
import { PagerComponent } from '../../ui/pager.component';
import { NameQuestion, Checks, Point, DeployProgress, DeploymentDetail, JobRecord, OwnerChoice, OwnerSearch, PeopleGroup, Person, RollbackObject } from '../deployments.models';
import { DeploymentsApiService, GroupInSource } from '../deployments-api.service';
import { keepFresh } from '../keep-fresh';
import { CHECK_LABELS, CHECK_VALUES, EVENT_LABELS, fieldWords, impactRows, plural, saveBase64, scopeRows, shownStatus, splitKey, statusText, localTimes as inMyTime, fromLocalBox, toLocalBox, zoneName, dateParts, timeWords, typeLabel, typeWords, when } from '../deployments.utils';

/** Plan review and approval for one deployment. */
/** The names and values of a secrets file: a JSON object, lines of NAME=value, or CSV with the columns name and value. */
function secretsIn(text: string): Map<string, string> | null {
  try {
    const o = JSON.parse(text.replace(/^\ufeff/, ''));
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    return new Map(Object.entries(o).filter((e): e is [string, string] => typeof e[1] === 'string').map(([n, v]) => [n.toUpperCase(), v]));
  } catch { /* not JSON */ }
  const rows = text.replace(/^\ufeff/, '').split(/\r?\n/);
  // A table saved as CSV: a name and its value in the first two columns.
  if (/^"?name"?\s*[,;]\s*"?value"?/i.test(rows[0] ?? '')) {
    const cells = rows.slice(1).map((l) => /^\s*"?(?:%%)?([A-Za-z_][A-Za-z0-9_]*)(?:%%)?"?\s*[,;](?:"((?:[^"]|"")*)"|([^,;]*))/.exec(l)).filter((m): m is RegExpExecArray => !!m);
    return new Map(cells.map((m) => [m[1].toUpperCase(), m[2] !== undefined ? m[2].replace(/""/g, '"') : m[3]]));
  }
  const lines = rows.map((l) => /^\s*(?:%%)?([A-Za-z_][A-Za-z0-9_]*)(?:%%)?\s*=(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m);
  return lines.length ? new Map(lines.map((m) => [m[1].toUpperCase(), m[2]])) : null;
}

@Component({
  selector: 'app-deployment-detail',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, ListTypesComponent, NamesComponent, PagerComponent, PeoplePanelComponent, PlainPipe, ReportProblemComponent, TextDiffComponent],
  templateUrl: './deployment-detail.component.html',
  styleUrl: './deployment-detail.component.scss',
})
export class DeploymentDetailComponent implements OnInit, OnDestroy {
  readonly statusText = statusText;
  readonly inMyTime = inMyTime;
  readonly leveled = computed(() => !!this.data()?.approval.requirements?.some((r) => r.level));
  readonly shownStatus = shownStatus;
  private id = '';
  private readonly api = inject(DeploymentsApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly frame = inject(FrameService);

  readonly tabs = [
    { id: 'plan', label: 'Plan' }, { id: 'changes', label: 'What changes' }, { id: 'people', label: 'Who is affected' }, { id: 'evidence', label: 'Evidence' },
  ] as const;
  readonly tab = signal<'plan' | 'changes' | 'people' | 'evidence'>('plan');
  readonly plural = plural;
  readonly source = computed(() => (this.data()?.plan.git ? 'Git' : this.frame.caps()?.tenants.source ?? 'the sandbox'));
  /** Somebody who only decides gets the plan in a few sentences; the technical part is one click away. The people who made the change see all of it. */
  readonly technical = signal(false);
  readonly simple = computed(() => { const a = this.data()?.approval; return !!a?.canDecide && !a.approvalNotNeeded && !this.data()!.deploy && !this.running() && !a.wrote && !a.technical; });
  readonly brief = computed(() => this.simple() && !this.technical());
  /** Planned again here: never a pipeline's own. */
  readonly canReplan = computed(() => !!this.data()?.actions.canChange && !this.data()?.pipeline);
  readonly viewOnly = computed(() => !!this.frame.caps()?.viewOnly);

  /** Left and right arrow keys move between the tabs, as a screen reader's user expects. */
  moveTab(e: KeyboardEvent): void {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = this.tabs.findIndex((t) => t.id === this.tab());
    const next = this.tabs[(i + step + this.tabs.length) % this.tabs.length].id;
    this.tab.set(next);
    document.getElementById(`tab-${next}`)?.focus();
  }

  goTo(tab: 'plan' | 'changes' | 'people' | 'evidence', id: string): void {
    this.tab.set(tab);
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
  }

  /** What a running deploy has written so far, read from the server every second or so while something runs. */
  readonly progress = signal<DeployProgress | null>(null);
  readonly now = signal(Date.now());
  private ticker: ReturnType<typeof setInterval> | null = null;
  readonly running = computed(() => this.working() || !!this.data()?.busy);
  readonly slowFor = computed(() => {
    const until = this.progress()?.job?.slow?.until;
    return until ? Math.max(0, Math.round((Date.parse(until) - this.now()) / 1000)) : 0;
  });
  private readonly watching = effect(() => {
    const on = this.running() && !!this.data();
    if (on === !!this.ticker) return;
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; return; }
    const look = async () => {
      this.now.set(Date.now());
      const id = this.id;
      const p = await this.api.progress(id).catch(() => null);
      if (p && id === this.id) this.progress.set(p);
    };
    void look();
    this.ticker = setInterval(() => void look(), 1500);
  });
  readonly deploying = computed(() => this.running() && this.progress()?.job?.kind === 'deploy' && this.progress()?.job?.status === 'running');
  clock(iso: string): string { return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }); }

  /** Plan, Approve, Deploy, Verify, Close: where this deployment is, from its own records. */
  readonly steps = computed(() => {
    const d = this.data();
    if (!d) return [];
    const v = this.verify();
    const blocked = d.approval.planBlockers.length;
    const met = d.approval.requirements?.length ? d.approval.requirements.every((r) => r.met) : d.approval.have >= d.approval.needed;
    const dead = d.actions.withdrawn || d.approval.rejected;
    const p = this.progress(), c = d.approval.check, levels = (d.approval.requirements ?? []).filter((r) => r.level);
    const out: { label: string; note: string; state: '' | 'done' | 'now' | 'bad' }[] = [
      { label: 'Plan', state: blocked && !d.deploy && !this.nothing() ? 'bad' : 'done', note: blocked && !d.deploy && !this.nothing() ? 'Needs fixing' : when(d.plan.created) },
      ...(c ? [{ label: 'Developer check', state: '' as const, note: 'Not started' }] : []),
      ...levels.map((r) => ({ label: r.name, state: '' as const, note: 'Not started' })),
      ...(levels.length ? [] : [{ label: 'Approve', state: '' as const, note: 'Not started' }]), { label: 'Deploy', state: '', note: 'Not started' },
      { label: 'Verify', state: '', note: 'Not started' }, { label: 'Close', state: '', note: 'Or roll back' },
    ];
    const [deploy, verify, close] = out.slice(-3), asked = out.slice(c ? 2 : 1, -3);
    const notYet = !!c?.open && !d.deploy && !d.actions.withdrawn;
    if (c && !blocked) Object.assign(out[1], notYet ? { state: 'now', note: `Waiting for ${this.full(d.author)}` } : { state: c.by ? 'done' : '', note: c.by ? this.full(c.by) : 'Not needed' });
    // With two levels each has a step; the last of them stands for the approval as a whole.
    const approve = asked.find((_, i) => !levels[i]?.met) ?? asked[asked.length - 1];
    levels.forEach((r, i) => { if (r.met || d.deploy) Object.assign(asked[i], { state: 'done', note: (r.have ?? []).map((x) => this.full(x)).join(', ') || 'Done' }); });
    if (d.actions.withdrawn) Object.assign(approve, { state: 'bad', note: 'Withdrawn' });
    else if (d.approval.rejected) Object.assign(approve, { state: 'bad', note: d.approval.sentBack ? 'Changes requested' : 'Rejected' });
    else if (d.deploy || met && !blocked) { if (!levels.length) Object.assign(approve, { state: 'done', note: d.approval.approvers.map((x) => this.full(x)).join(', ') || 'No approval needed' }); }
    else if (!blocked && !notYet) Object.assign(approve, { state: 'now', note: this.waitsFor(levels.find((r) => !r.met)) });
    if (this.deploying()) Object.assign(deploy, { state: 'now', note: p?.total ? `${p.done} of ${p.total}` : 'Running' });
    else if (d.actions.paused) Object.assign(deploy, d.actions.paused.resumes && d.actions.paused.until ? { state: 'now', note: `Goes on ${this.localDateTime(d.actions.paused.until)}` } : { state: 'bad', note: 'Paused part-way' });
    else if (d.deployedAt) Object.assign(deploy, { state: 'done', note: when(d.deployedAt) });
    else if (d.deploy) Object.assign(deploy, { state: 'bad', note: d.status });
    else if (met && !blocked && !notYet && !dead) Object.assign(deploy, { state: 'now', note: 'Ready' });
    if (v) Object.assign(verify, v.passed ? { state: 'done', note: 'Passed' } : { state: 'bad', note: 'Failed' });
    if (v?.passed && d.rulesNotLive?.length && !d.rolledBackAt) Object.assign(verify, { state: 'now', note: this.ruleRefused() ? 'A rule is not live' : 'Waits for SailPoint' });
    else if (!v && d.deployedAt && !d.rolledBackAt) Object.assign(verify, { state: 'now', note: this.running() ? 'Running' : 'Not verified' });
    if (d.rolledBackAt) Object.assign(close, { state: 'done', note: `Rolled back ${when(d.rolledBackAt)}` });
    else if (d.laterStages?.length) Object.assign(close, { state: 'done', note: `Moved on to ${d.laterStages[0].stage}` });
    else if (v?.passed) Object.assign(close, { state: 'now', note: d.nextStage ? `After this: ${d.nextStage.name}` : 'Or roll back' });
    return out;
  });

  /** The one blue button of the page: the step this person can take next. */
  readonly primary = computed<'resume' | 'held' | 'ready' | 'replan' | 'deploy' | 'check' | 'approve' | 'next' | ''>(() => {
    const d = this.data();
    if (!d || this.running()) return '';
    const a = d.actions;
    if (a.paused) return a.canDeploy && !(a.paused.resumes && a.paused.until) ? 'resume' : '';
    if (a.heldBack?.length && a.canDeployHeldBack) return 'held';
    if (!d.deploy && !a.withdrawn && d.approval.planBlockers.length) {
      const bs = d.approval.blockerSummary;
      return !a.canChange ? '' : bs && bs.blocked.length > 1 && bs.ready.length ? 'ready' : 'replan';
    }
    return a.canDeploy ? 'deploy' : d.approval.check?.mine ? 'check' : this.sure() ? '' : d.approval.canDecide && !d.approval.approvalNotNeeded ? 'approve' : d.nextStage?.canDeployNext ? 'next' : '';
  });

  readonly blockedCount = computed(() => {
    const a = this.data()?.approval;
    return this.nothing() ? 0 : a?.blockerSummary?.blocked.length || a?.planBlockers.length || 0;
  });

  /** One row per step of the deploy order, with what the checks (or, after the deploy, the verification) said about it. */
  readonly order = computed(() => {
    const d = this.data();
    const cv = d?.plan.coverage;
    if (!d || !cv) return [];
    const adds = new Set(d.plan.adds);
    const held = new Set((d.actions.heldBack ?? []).map((h) => h.key));
    const cc = this.configCheck();
    const wrong = new Set([...(cc?.missing ?? []), ...this.mismatched().map(([k]) => k)]);
    const review = new Set(this.breaks().flatMap((x) => x.keys ?? [x.key ?? '']));
    return cv.order.map((st) => {
      const n = (test: (k: string) => boolean) => st.keys.filter(test).length;
      const heldHere = n((k) => held.has(k));
      const wrongHere = n((k) => wrong.has(k));
      const blocked = n((k) => d.approval.planBlockers.some((b) => b.startsWith(`${k}:`)) || !!d.approval.blockerSummary?.blocked.includes(k));
      const toReview = n((k) => review.has(k));
      const state = heldHere ? { tone: 'warn', text: `${heldHere} held back` }
        : d.rolledBackAt ? { tone: '', text: 'Rolled back' }
        : d.deployedAt ? wrongHere ? { tone: 'bad', text: `${wrongHere} not like the plan` } : cc ? { tone: 'ok', text: 'Read back and matched' } : { tone: '', text: 'Not read back' }
        : blocked ? { tone: 'bad', text: `${blocked} need${blocked === 1 ? 's' : ''} fixing` } : toReview ? { tone: 'warn', text: `${toReview} to review` } : { tone: 'ok', text: 'No problems found' };
      const kinds = [...new Set(st.keys.map((k) => (k.startsWith('DELETE::') ? 'Deletes' : plural(this.typeLabel(k), 2))))];
      const title = kinds.map((k, i) => (i ? k.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()) : k)).join(', ').replace(/, ([^,]*)$/, ' and $1');
      const names = st.keys.map((k) => splitKey(k.replace(/^DELETE::/, '')).name);
      return { ...st, title, about: names.length > 3 ? typeWords(st.keys) : names.join(', '), added: n((k) => adds.has(k) && !k.startsWith('DELETE::')), changed: n((k) => !adds.has(k)), deleted: n((k) => k.startsWith('DELETE::')), state };
    });
  });
  private readonly fills = effect(() => { this.data(); untracked(() => this.fillNotes()); });

  /** What the checks said, worst first: to fix, needs attention, and what is only good to know, folded. */
  private readonly weighed = (w: 'fix' | 'break' | 'look') => (this.data()?.points ?? []).filter((x) => x.weight === w);
  /** Why there is nothing to deploy: said once at the top. Then there is nothing to fix, to leave out or to approve either. */
  readonly nothing = computed(() => (this.data()?.status === 'Nothing to deploy' ? (this.data()!.approval.planBlockers.find((b) => b.startsWith('Nothing to deploy'))?.replace(/^Nothing to deploy: ?/, '') || 'The target already matches this plan.') : null));
  readonly sentence = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  readonly fixes = computed(() => this.weighed('fix').filter((x) => !this.nothing() || !x.text.startsWith('Nothing to deploy')));
  readonly breaks = computed(() => this.weighed('break'));
  readonly smaller = computed(() => this.weighed('look'));
  readonly smallerList = new ListView(() => this.smaller(), (x) => x.text, undefined, 10);
  readonly allFixes = signal(false);
  readonly allBreaks = signal(false);
  readonly secretsToEnter = computed(() => { const p = this.data()?.plan; return p ? (p.coverage?.secrets ?? []).filter((x) => x.state === 'enter').length : 0; });
  /** Roles that are not in the deployment, which people get or lose because it gives them other values. */
  private readonly otherRoles = computed(() => (this.analysis()?.roleMoves ?? []).filter((m) => !(this.analysis()?.access ?? []).some((r) => r.key === `ROLE::${m.role.replace(/^ROLE::/, '')}`)));
  private readonly gains = computed(() => [...(this.analysis()?.access ?? []).map((r) => r.gained ?? 0), ...this.otherRoles().map((m) => m.gain)].filter((n) => n > 0));
  private readonly losses = computed(() => [...(this.analysis()?.access ?? []).map((r) => r.lost ?? 0), ...this.otherRoles().map((m) => m.lose)].filter((n) => n > 0));
  readonly gained = computed(() => this.gains().reduce((n, x) => n + x, 0));
  readonly lost = computed(() => this.losses().reduce((n, x) => n + x, 0));
  /** Somebody who gets two roles is in both numbers. */
  private readonly countedFor = (n: number): string => (n > 1 ? `Added up over ${n} roles and access profiles: somebody can be counted more than once` : 'People, through roles and access profiles');
  readonly gainedHow = computed(() => this.countedFor(this.gains().length));
  readonly lostHow = computed(() => this.countedFor(this.losses().length));

  /** "Waiting for one approver" and the like, over the approval facts. */
  full(user: string | null | undefined): string { return user ? this.data()?.names?.[user.toLowerCase()] ?? user : ''; }
  /** "Jordan Lee (jordan.lee)", for the details. */
  readonly fullAndUserOf = (user: string): string => this.fullAndUser(user);
  fullAndUser(user: string): string { const n = this.full(user); return n === user ? user : `${n} (${user})`; }
  waitsFor(r?: { groups: string[]; users: string[] }): string {
    const who = r ? [...r.users.map((u) => this.full(u)), ...r.groups.map((g) => `the group ${g}`)] : [];
    return who.length && who.length <= 2 ? `Waiting for ${who.join(' or ')}` : 'Waiting';
  }
  /** One line under the step path: what follows this tenant. */
  readonly afterThis = computed(() => { const n = this.data()?.nextStage; return n ? `After this: ${n.name.charAt(0).toUpperCase()}${n.name.slice(1)}${n.tenant ? ` (${n.tenant})` : ''}, once this deployment is verified.` : ''; });

  // ---- the developer's check: a note for each point that needs attention, and a step planned for after the deployment
  readonly notes = signal<Record<string, string>>({});
  readonly stepsAfter = signal<Set<string>>(new Set());
  readonly members = signal<Record<string, GroupInSource | { error: string } | 'loading'>>({});
  readonly checking = computed(() => { const c = this.data()?.approval.check; return !!c?.open && !!c.mine; });
  readonly answers = computed(() => new Map((this.data()?.inBrief?.attention ?? []).flatMap((a) => a.parts ?? [a]).map((a) => [a.ref, a])));
  private fillNotes(): void {
    const d = this.data(), key = d ? `${d.id} ${d.plan.created}` : '';
    if (!d || key === this.notesOf) return;
    this.notesOf = key;
    this.notes.set({ ...(d.plan.notesBefore ?? {}) }); this.stepsAfter.set(new Set()); this.members.set({});
  }
  private notesOf = '';
  note(ref: string | undefined): string { return this.notes()[ref ?? ''] ?? ''; }
  setNote(ref: string, text: string): void { this.notes.update((n) => ({ ...n, [ref]: text })); }
  readonly noted = computed(() => this.breaks().filter((x) => this.note(x.ref).trim().length >= 3).length);
  readonly mayCopyNote = computed(() => this.breaks().length > 2 && this.noted() > 0 && this.noted() < this.breaks().length);
  copyNote(): void {
    const first = this.breaks().map((x) => this.note(x.ref).trim()).find((t) => t.length >= 3) ?? '';
    this.notes.update((n) => ({ ...n, ...Object.fromEntries(this.breaks().filter((x) => this.note(x.ref).trim().length < 3).map((x) => [x.ref!, first])) }));
  }
  isGroup(x: Point): boolean { return !!x.id?.startsWith('members:GOVERNANCE_GROUP::'); }
  async showMembers(ref: string): Promise<void> {
    if (this.members()[ref]) { this.members.update(({ [ref]: _, ...rest }) => rest); return; }
    this.members.update((m) => ({ ...m, [ref]: 'loading' }));
    const got = await this.api.groupInSource(this.id, ref).catch((e) => ({ error: e instanceof Error ? e.message : 'The members could not be read.' }));
    this.members.update((m) => ({ ...m, [ref]: got }));
  }
  asMembers(ref: string): GroupInSource | null { const m = this.members()[ref]; return m && m !== 'loading' && !('error' in m) ? m : null; }
  membersError(ref: string): string { const m = this.members()[ref]; return m && m !== 'loading' && 'error' in m ? m.error : ''; }
  private readonly persons = signal<Record<string, string>>({});
  personOf(ref: string): string { return this.persons()[ref] ?? this.data()?.author ?? ''; }
  setPerson(ref: string, name: string): void { this.persons.update((p) => ({ ...p, [ref]: name })); }
  /** Who the step adds: everybody in the group in the sandbox, unless the developer writes other people. */
  private readonly added = signal<Record<string, string>>({});
  joining(ref: string): string { return this.added()[ref] ?? ''; }
  setPeople(ref: string, text: string): void { this.added.update((p) => ({ ...p, [ref]: text })); }
  toggleStep(ref: string): void {
    const on = !this.stepsAfter().has(ref);
    this.stepsAfter.update((s) => { const n = new Set(s); if (on) n.add(ref); else n.delete(ref); return n; });
    if (on && !(ref in this.added())) void this.api.groupInSource(this.id, ref).then((g) => { if (!(ref in this.added())) this.setPeople(ref, g.members.map((m) => m.email || m.name).filter(Boolean).join(', ')); }, () => undefined);
    if (on && !this.note(ref).trim() && !this.breaks().find((x) => x.ref === ref)?.ask) this.setNote(ref, 'The members are added after the deployment.');
  }
  async markDone(ref: string): Promise<void> {
    this.saving.set(true); this.actionError.set(null);
    try { this.data.set(await this.api.stepDone(this.id, ref)); } catch (e) { this.actionError.set(e instanceof Error ? e.message : 'That did not work. Try again.'); } finally { this.saving.set(false); }
  }

  /** Asked once more before an approval for Production and before a rejection. */
  /** The planned day in the company's time zone, for the box, and back. */
  readonly plannedLocal = computed(() => toLocalBox(this.data()?.plan.plannedFor));
  zoneNow(): string { return zoneName(new Date()); }
  async setPlanned(v: string): Promise<void> {
    this.saving.set(true); this.decisionError.set(null);
    try { this.data.set(await this.api.plannedFor(this.id, v ? fromLocalBox(v) : '')); } catch (e) { this.decisionError.set(e instanceof Error ? e.message : 'The date could not be saved.'); } finally { this.saving.set(false); }
  }
  readonly sure = signal<'approve' | 'reject' | ''>('');

  readonly approvalTitle = computed(() => {
    const d = this.data();
    if (!d) return '';
    if (d.actions.withdrawn) return 'Withdrawn';
    if (d.approval.rejected) return d.approval.sentBack ? 'Changes requested' : 'Rejected';
    if (d.approval.planBlockers.length && !d.deploy) return 'Not sent for approval yet';
    if (d.approval.check?.open) return d.approval.check.mine ? 'Check before you send it' : 'Waiting for the developer';
    const missing = this.requirements().length ? this.requirements().reduce((n, r) => n + Math.max(0, r.count - (r.have?.length ?? 0)), 0) : d.approval.needed - d.approval.have;
    if (missing <= 0) return d.approval.approvers.length ? 'Approved' : 'No approval needed';
    const turn = this.requirements().find((r) => r.level && !r.met);
    if (turn && d.approval.canDecide && !d.approval.approvalNotNeeded) return this.requirements().length > 1 ? `You approve now: ${turn.name}` : 'Your approval is needed';
    if (turn) return `Waiting for ${turn.name}`;
    return `Waiting for ${missing === 1 ? 'one approver' : `${missing} approvers`}`;
  });

  /** The same objects in another deployment: what that means for this one. */
  readonly overlapTitle = computed(() => {
    const d = this.data();
    const kinds = new Set((d?.actions.overlaps ?? []).map((x) => x.kind));
    if (d?.deploy) return kinds.has('newer') ? 'A newer deployment changed some of the same objects.' : 'Other deployments wait for this one.';
    return kinds.has('newer') || kinds.has('first') ? 'Held: another deployment changes some of the same objects.' : 'Another deployment waits for this one.';
  });
  overlapText(kind: 'first' | 'newer' | 'later'): string {
    if (kind === 'later') return 'changes some of the same objects. It is held until this one is deployed or withdrawn, and then has to be planned again if this one was deployed.';
    if (kind === 'first') return 'changes some of the same objects and goes first. Deploy or withdraw it, then come back to this one.';
    return this.data()?.deploy ? 'changed some of the same objects after this was deployed. Roll that one back first, or rolling this one back would undo both.'
      : 'changed some of the same objects after this was planned. Plan this one again, so it starts from what is there now.';
  }

  /** "Email to ann@acme.example", or why it wasn't sent. */
  messageSent(r: { channel: string; ok: boolean; to?: string[]; error?: string }): string {
    if (!r.ok) return `${r.channel} not sent: ${r.error ?? 'no reason given'}`;
    const to = r.to ?? [];
    return to.length ? `${r.channel} to ${to.slice(0, 5).join(', ')}${to.length > 5 ? ` and ${to.length - 5} more` : ''}` : r.channel;
  }

  eventTone(e: string): string {
    return /fail|lost|blocked|refused|reject|needs-fixing/.test(e) ? 'bad' : /waiting|paused|held-back$|rolled|closed|withdrawn|running|left-off|to-enter/.test(e) ? 'warn' : '';
  }

  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly data = signal<DeploymentDetail | null>(null);
  readonly comment = signal('');
  readonly saving = signal(false);
  readonly decisionError = signal<string | null>(null);
  readonly working = signal(false);
  readonly jobStep = signal('');
  readonly actionError = signal<string | null>(null);
  readonly rollbackOpen = signal(false);
  readonly cleanupOpen = signal(false);
  readonly rollbackReason = signal('');
  /** A rollback takes away what the deployment made, unless somebody wants to keep it. */
  readonly deleteAdded = signal(true);
  /** Nothing was changed or deleted, only created: then deleting is all a rollback can do, and there is nothing to choose. */
  readonly onlyNew = computed(() => { const d = this.data(); return !!d && this.addedObjects().length > 0 && !Object.keys(d.plan.modifies).length && !this.deletedHere(); });
  readonly splitKey = splitKey;
  readonly leaveOut = signal<string[]>([]);
  readonly confirmAddress = signal(false);
  readonly signInAck = signal('');
  /** Typed secrets live only in this screen until the deploy request is sent, then are cleared. */
  private typed: Record<string, Record<string, string>> = {};
  readonly typedVersion = signal(0);
  /** Choosing an owner in the target: whose owner is being replaced, the search, and the results. */
  readonly ownerFeature = signal<boolean | null>(null);
  readonly ownerFor = signal<string | null>(null);
  readonly ownerQuery = signal('');
  readonly ownerResults = signal<OwnerSearch | null>(null);
  readonly ownerSearching = signal(false);
  readonly ownerError = signal<string | null>(null);
  readonly rememberOwner = signal(false);

  typeLabel(key: string): string {
    return typeLabel(key.split('::')[0]);
  }

  /** Planned adds, or planned deletes; attached files are counted in neither. */
  countAdds(adds: string[], what: 'add' | 'delete'): number {
    return adds.filter((k) => (what === 'delete' ? k.startsWith('DELETE::') : !/^(DELETE|CONNECTOR_FILE|BRANDING_LOGO|CUSTOM_CONNECTOR)::/.test(k))).length;
  }

  routeLabel(r: string | undefined): string {
    return r === 'import' ? "SailPoint's import" : r === 'confighub' ? 'Configuration Hub' : 'its own API';
  }

  /** One object in a deploy step: "Acme AD (Source, its own API)"; a delete reads "Old Email Format (delete transform)". */
  stepItem(key: string, route: string | undefined): string {
    if (key.startsWith('DELETE::')) {
      const inner = key.slice('DELETE::'.length);
      return `${splitKey(inner).name} (delete ${this.typeLabel(inner).toLowerCase()})`;
    }
    return `${splitKey(key).name} (${this.typeLabel(key)}, ${this.routeLabel(route)})`;
  }

  show(v: unknown): string {
    const t = v === undefined || v === null ? '(not set)' : Array.isArray(v) ? (v.length ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ') : '(none)')
      : typeof v === 'string' ? v : JSON.stringify(v);
    return t.length > 160 ? `${t.slice(0, 157)}...` : t;
  }

  /** Secrets can be typed for new sources, service desk integrations and event trigger subscriptions; workflow secrets live in SailPoint. */
  typedAllowed(key: string): boolean {
    return ['SOURCE', 'SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION'].includes(key.split('::')[0]);
  }

  /** Objects only in the target, one line per type with the reason once (a tenant can have hundreds). */
  readonly targetOnlyGroups = computed(() => {
    const groups = new Map<string, { type: string; label: string; count: number; reason: string; names: string[] }>();
    for (const t of this.data()?.plan.coverage?.targetOnly ?? []) {
      const type = t.key.split('::')[0];
      const g = groups.get(type) ?? { type, label: '', count: 0, reason: t.reason, names: [] };
      g.count += 1;
      g.names.push(splitKey(t.key).name);
      groups.set(type, g);
    }
    for (const g of groups.values()) g.label = `${typeLabel(g.type).toLowerCase()}${g.count === 1 ? '' : 's'}`;
    return [...groups.values()];
  });

  readonly typedFields = computed(() => (this.data()?.plan.coverage?.secrets ?? []).filter((x) => (x.state === 'enter' || this.needsSecret(x)) && this.typedAllowed(x.key)));
  /** One box for each name: a secret used in several places is typed once. */
  readonly typedBoxes = computed(() => {
    const boxes: { key: string; field: string; names?: string[]; fields: { key: string; field: string }[] }[] = [];
    for (const f of this.typedFields()) {
      const same = f.names?.length ? boxes.find((b) => b.names?.[0] === f.names![0]) : undefined;
      if (same) same.fields.push({ key: f.key, field: f.field });
      else boxes.push({ key: f.key, field: f.field, names: f.names, fields: [{ key: f.key, field: f.field }] });
    }
    return boxes;
  });
  boxLabel(b: { fields: { key: string; field: string }[] }): string { return b.fields.map((f) => `${this.splitKey(f.key).name}: ${f.field}`).join(', '); }
  typeInto(b: { fields: { key: string; field: string }[] }, value: string): void { for (const f of b.fields) this.setTyped(f.key, f.field, value); }
  /** Named in the files or in Settings, and not set where the app runs: the deploy can't start without it. */
  needsSecret(x: { key: string; field: string }): boolean { return !!this.data()?.actions.secretsNotSet?.includes(`${x.key}|${x.field}`); }
  readonly secretsNeeded = computed(() => this.typedFields().filter((x) => this.needsSecret(x) && !this.typedValue(x.key, x.field)).length);

  typedValue(key: string, field: string): string {
    this.typedVersion();
    return this.typed[key]?.[field] ?? '';
  }

  setTyped(key: string, field: string, value: string): void {
    (this.typed[key] ??= {})[field] = value;
    this.typedVersion.update((n) => n + 1);
  }

  readonly exceptionReason = signal('');
  /** Values or passwords the stage asks for stand in the way, and the author can ask to go without them. */
  readonly mayAskException = computed(() => {
    const d = this.data();
    return !!d?.plan.valuesNeeded && !d.plan.valuesException && !d.deploy && !d.actions.withdrawn && this.canReplan()
      && (d.approval.planBlockers.some((b) => b.includes('has no value of its own')) || (d.plan.coverage?.secrets ?? []).some((s) => s.state === 'enter' && !!s.names?.length));
  });
  readonly secretFileNote = signal('');
  /** Said while it runs: the boxes are empty because they were sent. */
  readonly sentSecrets = signal(false);

  /** Fills the secret boxes from a file the deployer has: read in the browser, sent with this deploy only, never kept. */
  async secretsFromFile(el: HTMLInputElement): Promise<void> {
    const f = el.files?.[0];
    if (!f) return;
    const given = secretsIn(await f.text());
    el.value = '';
    if (!given) { this.secretFileNote.set(`${f.name} could not be read. It has to be JSON with names and values, lines of NAME=value, or CSV with the columns name and value.`); return; }
    const wanted = (this.data()?.plan.coverage?.secrets ?? []).filter((x) => x.names?.length && this.typedAllowed(x.key));
    let filled = 0;
    const known = new Set(wanted.flatMap((x) => x.names!));
    const strangers = [...given.keys()].filter((n) => !known.has(n));
    const quoted = [...given].filter(([n, v]) => known.has(n) && /^"[^]*"$/.test(v)).map(([n]) => n);
    for (const x of wanted) {
      const v = x.names!.map((n) => given.get(n)).find((y) => !!y);
      if (v) { this.setTyped(x.key, x.field, v); filled += 1; }
    }
    this.secretFileNote.set(`${filled} of ${wanted.length} filled in from ${f.name}.${filled < wanted.length ? ' The others are still empty: check their names in the file.' : ''}`
      + `${strangers.length ? ` Not used here: ${strangers.slice(0, 5).join(', ')}${strangers.length > 5 ? ` and ${strangers.length - 5} more` : ''}.` : ''}`
      + `${quoted.length ? ` The quotes around ${quoted.slice(0, 5).join(', ')} are taken as part of the value.` : ''}`);
  }

  toggleLeaveOut(key: string): void {
    this.leaveOut.update((l) => (l.includes(key) ? l.filter((k) => k !== key) : [...l, key]));
  }

  /** The engine writes times in its own computer's clock; show them in this person's. */
  localTimes(message: string, until?: string): string {
    if (!until || Number.isNaN(Date.parse(until))) return message;
    const t = timeWords(new Date(until));
    return message.replace(/\b\d\d:\d\d( (UTC|GMT[-+\d:]*|[A-Z]{2,5}))?\b/, t);
  }
  /** A date and time in this person's own clock, e.g. "16 Dec, 9:30 AM EST". */
  localDateTime(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : `${dateParts(d).day} ${d.toLocaleDateString('en-GB', { month: 'short' })}, ${timeWords(d)}`;
  }

  agreeingTypes(v: { counts: { type: string; agrees: boolean | null }[] }): string {
    return v.counts.filter((c) => c.agrees).map((c) => c.type.toLowerCase().replace(/_/g, ' ')).join(', ') || 'none compared';
  }

  /** Workflows this deployment could leave out: ones with an HTTP action the target may refuse. */
  readonly leaveOutable = computed(() => {
    const d = this.data();
    // A later stage takes the whole verified bundle, so nothing is left out of it.
    if (!d || d.deploy || d.plan.previousRun || this.nothing()) return [] as string[];
    const fromBlockers = d.approval.planBlockers.map((b) => /^(WORKFLOW::[^:]+): SailPoint has switched off/.exec(b)?.[1]).filter((k): k is string => !!k);
    const fromCautions = (d.plan.cautions ?? []).filter((c) => c.id.startsWith('http:')).flatMap((c) => c.keys ?? [c.key]);
    const fromNotes = (d.plan.kept ?? []).map((n) => /^(WORKFLOW::.+?) has an HTTP action/.exec(n)?.[1]).filter((k): k is string => !!k);
    return [...new Set([...fromBlockers, ...fromCautions, ...fromNotes])];
  });

  async planWithout(key: string): Promise<void> {
    const d = this.data();
    if (!d) return;
    // The same deployment, corrected: a second one would be held behind this one.
    await this.planAgainNow([], false, [...new Set([...(d.plan.requested ?? []), ...d.plan.adds, ...Object.keys(d.plan.modifies)])].filter((k) => k !== key));
  }

  readonly withdrawOpen = signal(false);
  readonly withdrawReason = signal('');

  /** Fix and plan again: the same deployment and ticket, the form filled in with what was planned. */
  async fixAndPlanAgain(): Promise<void> {
    const d = this.data();
    if (!d) return;
    if (d.plan.rename) { const r = d.plan.rename; await this.router.navigate(['/deployment-rename'], { state: { rename: { key: `${r.type}::${r.from}`, to: r.to, stage: d.plan.stage, ticket: d.plan.ticket, title: d.plan.title ?? '', replace: this.id } } }); return; }
    const keys = [...new Set([...d.plan.adds, ...Object.keys(d.plan.modifies)].map((k) => this.sandboxKey(k)))];
    await this.router.navigate(['/deployment-new'], { state: { replan: {
      replace: this.id, keys, ticket: d.plan.ticket, title: d.plan.title ?? '', canaries: d.plan.requestedTestIdentities ?? [], checks: d.plan.checks,
      git: d.plan.git ? d.plan.git.ref : undefined, replaceSecrets: d.plan.replaceSecrets, workflowState: d.plan.workflowState,
    } } });
  }

  /** Missing owners named in the plan's cautions (sandbox owners the target doesn't have). */
  readonly missingOwners = computed(() => [...new Set([...(this.data()?.plan.cautions ?? []).map((c) => /^owner-missing:(.+)$/.exec(c.id)?.[1]),
    // Several people of one name: the author says which.
    ...(this.data()?.plan.blockers ?? []).map((b) => /^\d+ people in .+? are named "(.+)" \(owner of /.exec(b)?.[1])].filter((n): n is string => !!n))]);

  /** First deployment: plans only the objects with no blocker, under the same ticket. The others wait for a later deployment. */
  async planReady(): Promise<void> {
    // Taking a blocked object out can leave another without something it needs, so this repeats a few times.
    for (let pass = 0; pass < 4; pass++) {
      const d = this.data();
      const bs = d?.approval.blockerSummary;
      if (!d || !bs || !bs.ready.length || !bs.blocked.length) return;
      const why = (key: string) => bs.groups.filter((g) => g.objects.includes(key)).map((g) => g.label).join('; ');
      const later = [...(d.leftForLater ?? []), ...bs.blocked.map((key) => ({ key, why: why(key) }))];
      await this.planAgainNow([], false, bs.ready, later);
      if (this.actionError()) return;
    }
  }

  /** "Access profile: Acme Users" for an object key. */
  /** SailPoint still holds this connector rule for approval, going by the last time it was asked. */
  ruleWaits(key: string): boolean { return (this.data()?.rulesNotLive ?? []).some((r) => r.key === key); }
  names(keys: string[]): string {
    return keys.map((k) => this.splitKey(k).name).join(', ');
  }
  objectName(full: string): string {
    const key = full.replace(/^DELETE::/, '');
    const [, ...rest] = key.split('::');
    return `${this.typeLabel(key)}: ${rest.join('::')}`;
  }

  /** Objects left for a later deployment, grouped by what they wait for. */
  readonly laterGroups = computed(() => {
    const m = new Map<string, string[]>();
    for (const x of this.data()?.leftForLater ?? []) m.set(x.why || 'Other', [...(m.get(x.why || 'Other') ?? []), x.key]);
    return [...m.entries()].map(([why, keys]) => ({ why, keys }));
  });

  /** Opens a new deployment with the objects that were left for later already chosen. */
  async planNextWave(): Promise<void> {
    const d = this.data();
    const keys = (d?.leftForLater ?? []).map((x) => x.key);
    if (!d || !keys.length) return;
    await this.router.navigate(['/deployment-new'], { state: { replan: { keys: keys.map((k) => this.sandboxKey(k)), ticket: '', title: `${d.plan.title ?? d.plan.ticket}: next wave` } } });
  }

  /** First deployment: the person the app signs in as stands in for every owner the target doesn't have yet. */
  async standInForAll(): Promise<void> {
    const names = this.missingOwners();
    if (!names.length) return;
    this.actionError.set(null);
    try {
      const me = (await this.api.findOwners('', this.data()?.plan.stage)).signedIn;
      if (!me) { this.actionError.set('The person the app signs in as was not found in the target, so there is nobody to stand in.'); return; }
      await this.planAgainNow(names.map((from) => ({ from, to: me.name, id: me.id, standIn: true })));
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'That did not work. Try again.');
    }
  }

  /** Answers about names given here and not planned with yet. */
  readonly nameAnswers = signal<Record<string, 'yes' | 'no'>>({});
  readonly allNames = signal(false);
  readonly renamedList = new ListView(() => this.data()?.plan.renamed ?? [], (x) => `${x.key} ${x.to}`, undefined, 20);
  /** What the button of an answer says. */
  answerWord(q: NameQuestion, a = this.answerOf(q)): string {
    if (a === 'yes') return q.kind === 'link' ? 'Link it' : q.kind === 'code' ? 'It is right as it is' : 'Change it';
    return q.kind === 'link' ? 'Another name' : q.kind === 'technical' ? 'It is right as it is' : 'Leave it';
  }
  answerOf(q: NameQuestion): 'yes' | 'no' | undefined { return this.nameAnswers()[q.id] ?? q.answer; }
  answerName(id: string, answer: 'yes' | 'no'): void { this.nameAnswers.update((a) => ({ ...a, [id]: answer })); }
  readonly openQuestions = computed(() => (this.data()?.plan.nameQuestions ?? []).filter((q) => !(this.nameAnswers()[q.id] ?? q.answer)));
  readonly renamedWith = computed(() => { const n = Object.keys(this.data()?.plan.modifies ?? {}).length - 1; return n > 0 ? `${n.toLocaleString('en-US')} ${n === 1 ? 'object that has' : 'objects that have'} the old name as a text` : 'Nothing else has the old name as a text'; });
  /** What refers to the renamed object by its id, in words. */
  readonly byId = computed(() => Object.entries(this.data()?.plan.rename?.byId ?? {}).map(([t, n]) => `${n.toLocaleString('en-US')} ${typeLabel(t).toLowerCase()}${n === 1 ? '' : 's'}`).join(', '));
  /** Questions nobody has answered when the plan was made: the panel stays open at the top until it is planned again. */
  readonly askedNames = computed(() => (this.data()?.plan.nameQuestions ?? []).some((q) => !q.answer));
  readonly decidedNames = computed(() => (this.data()?.plan.nameQuestions ?? []).filter((q) => q.answer && q.by !== 'target').length);
  /** Near the top and open, while somebody has to answer, or has to confirm the answers by approving. */
  readonly namesFirst = computed(() => { const d = this.data(); return this.askedNames() || (!!this.decidedNames() && !d?.deployedAt); });
  readonly namesAnswered = computed(() => (this.data()?.plan.nameQuestions ?? []).some((q) => this.nameAnswers()[q.id] && this.nameAnswers()[q.id] !== q.answer));
  /** The plan names objects as the target does; the sandbox is asked for them under its own names. */
  private sandboxKey(key: string): string { return this.data()?.plan.renamed?.find((x) => x.to === key)?.key ?? key; }

  /** Plans the same objects again under the same ticket, without leaving this page. */
  async planAgainNow(owners: OwnerChoice[] = [], rememberOwners = false, onlyKeys?: string[], leftForLater?: { key: string; why: string }[], exception?: string, replaceOwn?: boolean): Promise<void> {
    const d = this.data();
    if (!d) return;
    const kept = this.ownerFeature() ? (d.plan.ownerChoices ?? []).filter((c) => !owners.some((n) => n.from === c.from)) : [];
    this.actionError.set(null);
    const keys = (onlyKeys ?? [...new Set([...(d.plan.requested ?? []), ...d.plan.adds, ...Object.keys(d.plan.modifies)])]).filter((k) => !/^(DELETE|CONNECTOR_FILE|BRANDING_LOGO)::/.test(k)
      // A finished connector from Git was chosen like any object; one attached by hand is kept with the deployment.
      && (!k.startsWith('CUSTOM_CONNECTOR::') || !!d.plan.git)).map((k) => this.sandboxKey(k)).filter((k, i, l) => l.indexOf(k) === i);
    const deletes = d.plan.adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice('DELETE::'.length));
    try {
      this.working.set(true);
      const job = await this.api.create({
        ticket: d.plan.ticket, title: d.plan.title ?? '', keys, canaries: d.plan.requestedTestIdentities ?? [], checks: d.plan.checks ?? undefined,
        stage: d.plan.stage, replace: this.id, deletes,
        ...(kept.length || owners.length ? { owners: [...kept, ...owners], rememberOwners, rememberFor: owners.map((x) => x.from) } : {}),
        ...(leftForLater ? { leftForLater } : {}), ...(exception ? { exception } : {}),
        ...(replaceOwn ?? d.plan.replaceOwn ? { replaceOwn: true } : {}),
        ...(Object.keys(this.nameAnswers()).length ? { nameAnswers: this.nameAnswers() } : {}),
      });
      const done = await this.api.waitForJob(job.id, (j) => this.jobStep.set(j.step));
      if (done.status === 'failed') { this.actionError.set(done.error || 'Planning failed.'); return; }
      this.nameAnswers.set({});
      const next = job.deploymentId ?? done.runId ?? this.id;
      if (next !== this.id) await this.router.navigate(['/deployment'], { queryParams: { id: next } });
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Planning failed.');
    } finally {
      this.working.set(false);
      await this.load();
    }
  }

  /** A source's changes, the same fields as "What changes" lists; a new source shows its own summary. */
  sourceChanges(s: { key: string; changes: string[] }): string[] {
    const m = this.data()?.plan.modifies?.[s.key];
    return m?.length ? [...new Set(m.map((c) => c.path))] : s.changes;
  }

  /** The sandbox owner a caution is about, for owner cautions that can be fixed by choosing someone. */
  ownerOf(c: { id: string }): string | null {
    const m = /^owner-(missing|inactive|ambiguous|stand-in):(.+)$/.exec(c.id);
    return m ? m[2] : null;
  }

  /** People who can't sign in or are leaving make poor owners, so they can't be picked. */
  inactive(p: Person): boolean {
    return /^(inactive|disabled|terminated|leaver|leaving)$/i.test(p.state);
  }

  openOwner(name: string): void {
    this.ownerFor.set(this.ownerFor() === name ? null : name);
    this.ownerQuery.set('');
    this.ownerResults.set(null);
    this.ownerError.set(null);
    this.rememberOwner.set(false);
    if (this.ownerFor()) void this.searchOwners();
  }

  async searchOwners(): Promise<void> {
    this.ownerSearching.set(true);
    this.ownerError.set(null);
    try {
      this.ownerResults.set(await this.api.findOwners(this.ownerQuery(), this.data()?.plan.stage));
    } catch (e) {
      this.ownerError.set(e instanceof Error ? e.message : 'The search failed.');
    } finally {
      this.ownerSearching.set(false);
    }
  }

  async chooseOwner(p: Person, standIn: boolean): Promise<void> {
    const from = this.ownerFor();
    if (!from) return;
    const choice: OwnerChoice = { from, to: p.name, id: p.id, ...(standIn ? { standIn: true } : {}) };
    const remember = this.rememberOwner();
    this.ownerFor.set(null);
    await this.planAgainNow([choice], remember);
  }

  async withdraw(): Promise<void> {
    const d = this.data();
    if (!d) return;
    this.working.set(true);
    this.error.set(null);
    try {
      this.data.set(await this.api.withdraw(this.id, this.withdrawReason().trim()));
      this.withdrawOpen.set(false);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.working.set(false);
    }
  }

  pauseWhy(reason: string): string {
    return reason === 'rate' ? "the tenant's SailPoint allowance was used up"
      : reason === 'sign-in' ? 'SailPoint stopped accepting the sign-in'
        : reason === 'busy' ? 'SailPoint was running another job of the same kind'
        : reason === 'stopped' ? 'the app stopped mid-deploy (closed, or the computer was switched off)'
        : "SailPoint didn't answer, or had an error of its own";
  }

  /** "Roll back now" beside "Resume": opens the rollback form further down and moves to it. */
  rollBackPaused(): void {
    this.rollbackReason.set(this.rollbackReason() || 'Deploy paused part-way; undoing what it wrote.');
    this.rollbackOpen.set(true);
    setTimeout(() => document.getElementById('deploy')?.scrollIntoView({ block: 'start' }));
  }
  readonly when = when;
  readonly eventLabels = EVENT_LABELS;
  readonly checkLabels = CHECK_LABELS;
  readonly nextCanaries = signal('');
  readonly nextOpen = signal(false);
  readonly evidenceBusy = signal(false);
  readonly evidenceNote = signal<string | null>(null);
  readonly templateOpen = signal(false);
  readonly templateName = signal('');
  readonly templateNote = signal<string | null>(null);

  async saveAsTemplate(): Promise<void> {
    this.actionError.set(null);
    try {
      const t = await this.api.templateFrom(this.id, this.templateName().trim());
      this.templateOpen.set(false);
      this.templateNote.set(`Saved template "${t.name}". Use it from New deployment.`);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Could not save the template.');
    }
  }

  /** The checks this deployment ran and who chose each, as table rows. */
  readonly checkRows = computed(() => {
    const p = this.data()?.plan;
    if (!p?.checks) return [];
    return (Object.keys(p.checks) as (keyof Checks)[])
      .filter((k) => k !== 'auto_test_identities_per_group' || p.checks!.test_identities === 'auto')
      .map((k) => {
        const by = p.checksChosen?.[k] ?? 'default';
        return {
          label: CHECK_LABELS[k] ?? k, value: CHECK_VALUES[String(p.checks![k])] ?? String(p.checks![k]),
          by: by === 'author' ? `${p.checksChosenBy ?? 'author'} (author)` : by === 'locked' ? 'Admin (locked)' : 'Admin default',
          changed: by === 'author',
        };
      });
  });
  readonly configCheck = computed(() => (this.data()?.verify as { configCheck?: { filledIn?: Record<string, string[]>; needed?: Record<string, string[]>; mismatched: Record<string, string[]>; explained?: Record<string, { what: string[]; why: string; todo: string }>; values?: Record<string, { path: string; planned: string; now: string; diff?: TextDiff }[]>; missing: string[]; notDeleted?: string[]; otherChanges: string[]; waiting?: string[] } } | null)?.configCheck ?? null);
  readonly fieldWords = fieldWords;
  readonly textDiff = textDiff;
  /** The button says what is deleted too, so nobody approves that unread. */
  readonly allDeletes = signal(false);
  /** Something is deleted that a rollback can't bring back whole. */
  readonly retiring = computed(() => !!this.data()?.plan.coverage?.deletes?.some((x) => x.effect));
  readonly approveLabel = computed(() => { const n = this.data()?.plan.coverage?.deletes?.length ?? 0; return n ? `Approve and delete ${n} ${plural('object', n)}` : 'Approve'; });
  planned(key: string, path: string) { return this.configCheck()?.values?.[key]?.find((x) => x.path === path); }
  readonly filledIn = computed(() => Object.entries(this.configCheck()?.filledIn ?? {}));
  readonly mismatched = computed(() => Object.entries(this.configCheck()?.mismatched ?? {}));
  readonly requirements = computed(() => this.data()?.approval.requirements ?? []);
  readonly lastEvidence = computed(() => { const e = this.data()?.evidence ?? []; return e.length ? e[e.length - 1] : null; });

  async deployToNextStage(): Promise<void> {
    this.actionError.set(null);
    const canaries = this.nextCanaries().split(/[\s,]+/).map((c) => c.trim()).filter(Boolean);
    this.working.set(true);
    try {
      const job = await this.api.deployToNextStage(this.id, canaries);
      const done = await this.api.waitForJob(job.id, (j) => this.jobStep.set(j.step));
      if (done.status === 'failed') throw new Error(done.error || 'Planning the next stage failed.');
      this.nextOpen.set(false);
      await this.router.navigate(['/deployment'], { queryParams: { id: job.deploymentId ?? done.runId } });
      this.id = job.deploymentId ?? done.runId ?? this.id;
      await this.load();
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Could not start the next stage.');
    } finally {
      this.working.set(false);
    }
  }

  /** Saves this deployment's evidence as one .zip. */
  async evidenceZip(): Promise<void> {
    this.actionError.set(null);
    this.evidenceBusy.set(true);
    try {
      const f = await this.api.evidenceZip(this.id);
      saveBase64(f.name, f.base64);
      this.evidenceNote.set(`Saved ${f.name}: ${f.files} files. Manifest ${f.manifestHash.slice(0, 12)}.`);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Could not export the evidence.');
    } finally {
      this.evidenceBusy.set(false);
    }
  }

  /** What a change advisory board asks for, as one PDF. */
  async changeRequest(): Promise<void> {
    this.actionError.set(null);
    this.evidenceBusy.set(true);
    try {
      const f = await this.api.changeRequest(this.id);
      saveBase64(f.name, f.base64);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Could not make the PDF.');
    } finally {
      this.evidenceBusy.set(false);
    }
  }

  /** "Report a problem" is open. */
  readonly reporting = signal(false);
  reportProblem(): void {
    this.reporting.set(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async exportEvidence(): Promise<void> {
    this.actionError.set(null);
    this.evidenceBusy.set(true);
    try {
      const r = await this.api.exportEvidence(this.id);
      const bad = r.results.filter((x) => !x.ok);
      this.evidenceNote.set(bad.length ? `Some copies failed: ${bad.map((x) => `${x.destination}: ${x.error}`).join('; ')}` : `Evidence copied (${r.results.map((x) => x.destination).join(', ')}).`);
      await this.load();
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Could not export the evidence.');
    } finally {
      this.evidenceBusy.set(false);
    }
  }

  readonly scope = computed(() => (this.data() ? scopeRows(this.data()!.plan) : []));
  /** Names that follow a renamed object have a place of their own; the rest are values per tenant. */
  readonly links = computed(() => (this.data()?.plan.substitutions ?? []).filter((x) => x.value === 'Name in the target'));
  readonly values = computed(() => (this.data()?.plan.substitutions ?? []).filter((x) => x.value !== 'Name in the target'));
  readonly linksList = new ListView(() => this.links(), (x) => `${x.key} ${x.path} ${x.from} ${x.to}`, undefined, 20);
  readonly valueList = new ListView(() => this.values(), (x) => `${splitKey(x.key).name} ${x.value ?? ''} ${x.path} ${x.from} ${x.to}`, (x) => splitKey(x.key).type);
  readonly secretList = new ListView(() => this.data()?.plan.coverage?.secrets ?? [], (x) => `${splitKey(x.key).name} ${x.field}`, (x) => splitKey(x.key).type);
  readonly scopeList = new ListView(() => this.scope(), (r) => `${r.objectName} ${r.field}`, (r) => r.objectType);
  // Lists that grow with the deployment are shown a page at a time: one can hold thousands of objects.
  private readonly named = (x: { key: string }) => splitKey(x.key).name;
  private readonly kindOf = (x: { key: string }) => splitKey(x.key).type;
  /** People who get another lifecycle state, over all identity profiles. */
  readonly movedPeople = computed(() => (this.analysis()?.stateMoves ?? []).reduce((n, r) => n + r.people, 0));
  /** Whose names are open in the panel, and all of them, read when somebody asks. */
  readonly peopleFor = signal<{ key: string; what: string } | null>(null);
  readonly people = signal<PeopleGroup[] | null>(null);
  readonly peopleError = signal('');
  private peopleOf = '';
  /** Whether the plan holds names of people this happens to. */
  hasNames(what: string): boolean { return (this.analysis()?.reach ?? []).some((r) => r.who?.some((w) => w.what === what)); }
  readonly loses = (what: string): boolean => /^Lose/.test(what);
  async showPeople(key: string, what = ''): Promise<void> {
    this.peopleFor.set({ key, what });
    const plan = `${this.id} ${this.data()?.plan.created}`;
    if (this.people() && this.peopleOf === plan) return;
    this.people.set(null); this.peopleError.set('');
    try { this.people.set(await this.api.people(this.id)); this.peopleOf = plan; } catch (e) { this.peopleError.set(e instanceof Error ? e.message : 'The names could not be read.'); }
  }
  /** Objects that touch people, or where nobody can say; the others are folded away. */
  readonly touching = computed(() => (this.analysis()?.reach ?? []).filter((r) => r.people !== 0 || r.later));
  /** SailPoint saves these at once, and works out who gets or loses access when it processes identities. */
  readonly takesEffectLater = computed(() => this.touching().some((r) => /^(ROLE|ACCESS_PROFILE|IDENTITY_PROFILE|LIFECYCLE_STATE|TRANSFORM)::/.test(r.key)));
  /** Changed roles have a time of their own; what gives people other values goes with the two daily runs. */
  readonly whenItApplies = computed(() => {
    const has = (re: RegExp) => this.touching().some((r) => re.test(r.key)), roles = has(/^(ROLE|ACCESS_PROFILE)::/), values = has(/^(IDENTITY_PROFILE|LIFECYCLE_STATE|TRANSFORM)::/);
    const at = [...(roles ? ['changed roles once a day at 6:00 PM'] : []), ...(values ? ['changed values at 8:00 AM and 8:00 PM'] : [])].join(', ');
    return `SailPoint applies this at its next identity processing: ${at}, in the time zone of the tenant. To have it sooner, select the people under Identities in SailPoint and choose Actions, Process Identities. Apply Changes on the ${roles ? 'Roles page processes every identity in the tenant' : 'identity profile processes everybody in it'}.`;
  });
  readonly timesFrom = computed(() => { const t = this.whenItApplies(); return [...(t.includes('6:00 PM') ? [{ label: 'Managing Roles', url: 'https://documentation.sailpoint.com/saas/help/access/roles.html' }] : []), ...(t.includes('8:00 AM') ? [{ label: 'Processing Identity Data', url: 'https://documentation.sailpoint.com/saas/help/setup/identity_processing.html' }] : [])]; });
  readonly untouching = computed(() => (this.analysis()?.reach ?? []).filter((r) => r.people === 0 && !r.later));
  /** A profile and the transforms it uses change the same people in the same way: said once, and the others point to it. */
  readonly sameAs = computed(() => {
    const first = new Map<string, string>(), out = new Map<string, string>();
    for (const r of this.touching()) { if (!r.says?.length) continue; const all = JSON.stringify(r.says), had = first.get(all); if (had) out.set(r.key, had); else first.set(all, r.key); }
    return out;
  });
  readonly reachList = new ListView(() => this.touching(), this.named, this.kindOf);
  readonly accessList = new ListView(() => this.analysis()?.access ?? [], this.named, this.kindOf);
  readonly coverageList = new ListView(() => this.analysis()?.coverage ?? [], this.named, this.kindOf);
  readonly workflowImpactList = new ListView(() => this.analysis()?.workflows ?? [], this.named, undefined, 10);
  readonly stateList = new ListView(() => this.analysis()?.lifecycle ?? [], this.named, undefined, 10);
  readonly sourceImpactList = new ListView(() => this.analysis()?.sources ?? [], this.named, undefined, 10);
  readonly workflowList = new ListView(() => this.data()?.plan.coverage?.workflows ?? [], this.named, undefined, 10);
  readonly sourceList = new ListView(() => this.data()?.plan.coverage?.sources ?? [], this.named, undefined, 10);
  readonly missingList = new ListView(() => this.configCheck()?.missing ?? [], (k) => k, undefined, 10);
  readonly mismatchList = new ListView(() => this.mismatched(), (m) => m[0], undefined, 10);
  readonly notPutBackList = new ListView(() => this.rollbackInfo()?.notPutBack ?? [], this.named, undefined, 10);
  /** The ones with something to know before deleting come first. */
  readonly addedList = new ListView(() => [...this.addedObjects()].sort((a, b) => Number(!!b.warning) - Number(!!a.warning)), this.named);
  readonly impact = computed(() => (this.data() ? impactRows(this.data()!.plan) : []));
  readonly profiles = computed(() => Object.entries(this.data()?.plan.impact?.profiles ?? {}));
  /** Numbers for everybody in a profile, from the people looked at. */
  readonly samples = computed(() => this.profiles().flatMap(([profile, p]) => {
    const s = p.sample;
    if (!s?.looked) return [];
    const all = s.people <= s.looked, of = (n: number) => (all || !n ? n : Math.round((n / s.looked) * s.people)).toLocaleString();
    const top = (r: Record<string, number>) => Object.entries(r).sort((a, b) => b[1] - a[1]).slice(0, 5);
    return [{ profile, people: s.people, looked: s.looked, moved: `${all || !s.stateChanges ? '' : 'about '}${of(s.stateChanges)}`, moves: top(s.moves).map(([k, n]) => `${k}: ${of(n)}`),
      attributes: top(s.attributes).map(([k, n]) => `${k} (${all ? '' : 'about '}${of(n)})`).join(', ') }];
  }));
  readonly changedPeople = computed(() =>
    this.profiles().reduce((n, [, p]) => n + Object.keys(p.identities).length, 0));
  readonly canariesChecked = computed(() =>
    this.profiles().reduce((n, [, p]) => n + p.canariesInProfile, 0));
  readonly notPreviewable = computed(() => this.profiles().flatMap(([, p]) => p.notPreviewable));
  readonly shortHash = computed(() => (this.data()?.plan.bundleHash ?? '').slice(0, 12));
  readonly verify = computed(() => this.data()?.verify as {
    passed: boolean; newlyFailingSources: { name: string; detail: string }[]; sourcesAfter?: { name: string; ok: boolean | null }[]
    waitingForSecrets?: { name: string; detail: string }[]; ownChecks?: { name: string; ok: boolean; detail: string }[];
    notYet?: string[]; expectedChanges: Record<string, string[]>; unexpectedChanges: Record<string, string[]>;
  } | null);
  readonly unexpected = computed(() => Object.entries(this.verify()?.unexpectedChanges ?? {}));
  /** Sources whose connection test failed before the deploy too: no fault of it, but not working either. */
  readonly failedBefore = computed(() => {
    const v = this.verify();
    const said = new Set([...(v?.newlyFailingSources ?? []), ...(v?.waitingForSecrets ?? [])].map((x) => x.name));
    return (v?.sourcesAfter ?? []).filter((x) => x.ok === false && !said.has(x.name)).map((x) => x.name);
  });
  /** How many test identities were looked at before and after. */
  readonly testPeople = computed(() => { const p = this.data()?.plan; return Math.max((p?.requestedTestIdentities?.length ?? 0) + (p?.autoTestIdentities?.length ?? 0), this.expectedCount()); });
  /** What the check of the deployed objects found, in words. */
  readonly objectsFailed = computed(() => {
    const cc = this.configCheck(), gone = cc?.missing.length ?? 0, left = cc?.notDeleted?.length ?? 0, other = this.mismatched().length;
    return [other ? `${other} ${plural('object', other)} ${other === 1 ? 'does' : 'do'} not match the plan.` : '', gone ? `${gone} ${plural('object', gone)} ${gone === 1 ? 'is' : 'are'} missing.` : '', left ? `${left} ${plural('object', left)} ${left === 1 ? 'was' : 'were'} to be deleted and ${left === 1 ? 'is' : 'are'} still there.` : ''].filter(Boolean).join(' ');
  });
  /** Which checks failed, in one or a few sentences: the server's words, or what this page can count for a record of an earlier version. */
  readonly whatFailed = computed(() => (this.verify() as { why?: string } | null)?.why || this.objectsFailed() || 'See below.');
  readonly expectedCount = computed(() => Object.keys(this.verify()?.expectedChanges ?? {}).length);
  readonly deletedHere = computed(() => (this.data()?.plan.adds ?? []).some((k) => k.startsWith('DELETE::')));
  readonly rollbackInfo = computed(() => this.data()?.rollback as {
    restored: string[]; lines: { what: string; text: string; keys: string[] }[]; manualCleanup: string[]; reason: string; requestsWaiting?: string[]; restoreWaiting?: string[]; notPutBack?: { key: string; reason: string; fields?: string[] }[]; deleted?: string[]; deleteFailed?: { key: string; reason: string }[]; deleteWaitsUntil?: string;
  } | null);
  /** What could not be deleted, by reason: hundreds can wait for the same allowance. */
  readonly notDeleted = computed(() => {
    const by = new Map<string, string[]>();
    for (const f of this.rollbackInfo()?.deleteFailed ?? []) by.set(f.reason, [...(by.get(f.reason) ?? []), f.key]);
    return [...by].map(([reason, keys]) => ({ reason: reason.replace(/^Not deleted yet: /, ''), keys, waits: reason.startsWith('Not deleted yet') }));
  });
  readonly analysis = computed(() => this.data()?.plan.analysis ?? null);
  readonly reviewItems = computed(() => (this.analysis()?.findings ?? []).filter((f) => f.level === 'high'));
  readonly infoItems = computed(() => (this.analysis()?.findings ?? []).filter((f) => f.level === 'info'));
  readonly addedObjects = computed(() => this.data()?.actions.addedObjects ?? []);
  readonly hasImpact = computed(() => {
    const a = this.analysis();
    return !!a && (a.access.length + a.sod.length + a.workflows.length + a.lifecycle.length + a.sources.length) > 0;
  });
  count(n: number | undefined): string {
    return n === undefined ? '-' : String(n);
  }
  shortAccess(x: string, sources?: Record<string, string>): string {
    const [t, ...rest] = x.split(':');
    const src = sources?.[x];
    return `${rest.join(':')} (${t === 'ACCESS_PROFILE' ? 'access profile' : t.toLowerCase()}${src ? `, ${src}` : ''})`;
  }


  async ngOnInit(): Promise<void> {
    this.id = this.route.snapshot.queryParamMap.get('id') ?? '';
    this.frame.load().then((c) => this.ownerFeature.set(!!c.features?.['owner_choice'])).catch(() => this.ownerFeature.set(null));
    // A link to another deployment while this page is open (an "Open in the app" link) shows that one.
    this.paramsSub = this.route.queryParamMap.subscribe((q) => {
      const next = q.get('id') ?? '';
      if (!next || next === this.id) return;
      this.id = next;
      // A step still running for the deployment shown before carries on; this page stops following it.
      this.view++;
      this.working.set(false);
      this.jobStep.set('');
      this.data.set(null);
      this.progress.set(null);
      this.tab.set('plan');
      this.clearForms();
      void this.load().then(() => {
        const job = this.data()?.lastJob;
        if (job && job.status === 'running') void this.follow(job.id);
      });
    });
    await this.load();
    const j = this.data()?.lastJob;
    if (j && j.status === 'running') await this.follow(j.id);
  }

  private paramsSub: { unsubscribe(): void } | null = null;
  /** Goes up each time the page switches to another deployment. */
  private view = 0;

  /** Nothing typed or opened for one deployment carries over to the next one shown. */
  private clearForms(): void {
    this.madeAgain.set(false);
    this.allDeletes.set(false);
    this.actionError.set(null);
    this.typed = {};
    this.typedVersion.update((v) => v + 1);
    this.comment.set('');
    this.rollbackOpen.set(false);
    this.cleanupOpen.set(false);
    this.rollbackReason.set('');
    this.deleteAdded.set(true);
    this.leaveOut.set([]);
    this.confirmAddress.set(false);
    this.signInAck.set('');
    this.ownerFor.set(null);
    this.ownerQuery.set('');
    this.ownerResults.set(null);
    this.ownerError.set(null);
    this.rememberOwner.set(false);
    this.withdrawOpen.set(false);
    this.withdrawReason.set('');
    this.nextCanaries.set('');
    this.nextOpen.set(false);
    this.laterChanges.set([]);
    this.onlySome.set(false); this.someObjects.set(null); this.chosen.set(new Set());
    this.evidenceNote.set(null);
    this.templateOpen.set(false);
    this.templateName.set('');
    this.templateNote.set(null);
  }

  private async follow(jobId: string): Promise<JobRecord | null> {
    const view = this.view;
    this.working.set(true);
    try {
      const done = await this.api.waitForJob(jobId, (j) => { if (view === this.view) this.jobStep.set(j.step); });
      // A wait for SailPoint's rate limit is not an error: the page shows it from the deployment itself after reloading.
      if (view === this.view && done.status === 'failed') this.actionError.set(done.error || 'That step failed.');
      return done;
    } finally {
      // Only if the page still shows the deployment this step belongs to.
      if (view === this.view) {
        this.working.set(false);
        await this.load();
      }
    }
  }

  async deploy(): Promise<void> {
    this.actionError.set(null);
    const typed = this.typed;
    this.typed = {};
    this.typedVersion.update((n) => n + 1);
    let started = false;
    try {
      const job = await this.api.deploy(this.id, {
        typed, confirmAddress: this.confirmAddress(), signInAck: this.signInAck().trim() || undefined, leaveOut: this.leaveOut(),
      });
      started = true;
      this.sentSecrets.set(Object.keys(typed).length > 0);
      await this.follow(job.id);
    } catch (e) {
      // Nothing was started: what was typed stays in its boxes for the next try.
      if (!started) { this.typed = typed; this.typedVersion.update((n) => n + 1); }
      this.actionError.set(e instanceof Error ? e.message : 'Deploy could not start.');
    }
  }

  async checkAgain(): Promise<void> {
    this.actionError.set(null);
    try { await this.follow((await this.api.verify(this.id)).id); } catch (e) { this.actionError.set(e instanceof Error ? e.message : 'The checks could not start.'); }
  }

  async deployHeldBack(): Promise<void> {
    this.actionError.set(null);
    try {
      const job = await this.api.deployHeldBack(this.id);
      await this.follow(job.id);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Could not start.');
    }
  }

  /** Objects of this deployment that somebody changed after it: a rollback undoes that too, so it asks first. */
  readonly laterChanges = signal<{ key: string; fields: string[]; gone?: boolean }[]>([]);
  cancelRollback(): void { this.rollbackOpen.set(false); this.laterChanges.set([]); this.onlySome.set(false); this.chosen.set(new Set()); }

  /** Rolling back only some objects: which there are, and which are ticked. */
  readonly onlySome = signal(false);
  readonly someObjects = signal<RollbackObject[] | null>(null);
  readonly chosen = signal<ReadonlySet<string>>(new Set());
  readonly someList = new ListView(() => this.someObjects() ?? [], (x) => x.key, (x) => splitKey(x.key).type, 15);
  readonly chosenNew = computed(() => (this.someObjects() ?? []).filter((x) => x.does === 'new' && this.chosen().has(x.key)).map((x) => x.key));
  /** New objects that are ticked while one that stays uses them: SailPoint would refuse the delete. */
  readonly stillUsed = computed(() => (this.someObjects() ?? []).filter((x) => x.does === 'new' && this.chosen().has(x.key))
    .map((x) => ({ key: x.key, by: x.usedBy.filter((k) => !this.chosen().has(k) && (this.someObjects() ?? []).find((y) => y.key === k)?.partOf !== x.key) })).filter((x) => x.by.length));
  async openRollback(some = false): Promise<void> {
    this.rollbackOpen.set(true);
    this.onlySome.set(some);
    if (!some || this.someObjects()) return;
    try {
      const r = await this.api.rollbackObjects(this.id);
      this.someObjects.set(r.objects);
      if (r.cutOff?.length) this.chosen.set(new Set(r.cutOff));
    } catch (e) { this.actionError.set(e instanceof Error ? e.message : 'The objects could not be read.'); }
  }
  choose(x: RollbackObject, on: boolean): void {
    this.chosen.update((s) => { const n = new Set(s); if (on) n.add(x.key); else n.delete(x.key); return n; });
    this.laterChanges.set([]);
  }
  /** Everything the search and the type show, on all pages. */
  chooseShown(on: boolean): void {
    this.chosen.update((s) => { const n = new Set(s); for (const x of this.someList.rows()) if (!x.heldBy) { if (on) n.add(x.key); else n.delete(x.key); } return n; });
  }
  takeUsersToo(): void {
    // One that uses another may be used itself.
    while (this.stillUsed().length) this.chosen.update((s) => new Set([...s, ...this.stillUsed().flatMap((x) => x.by)]));
  }

  async rollback(): Promise<void> {
    this.actionError.set(null);
    if (!this.rollbackReason().trim()) {
      this.actionError.set('Say why you are rolling back.');
      return;
    }
    try {
      const only = this.onlySome() ? [...this.chosen()] : undefined;
      const job = await this.api.rollback(this.id, this.rollbackReason().trim(), only ? this.chosenNew().length > 0 : this.deleteAdded() || this.onlyNew(), !!this.laterChanges().length, only);
      this.rollbackOpen.set(false);
      this.laterChanges.set([]);
      const done = await this.follow(job.id);
      const later = (done?.result?.laterChanges ?? []) as { key: string; fields: string[]; gone?: boolean }[];
      if (later.length && !this.data()?.rolledBackAt) { this.laterChanges.set(later); this.rollbackOpen.set(true); }
      else { this.onlySome.set(false); this.someObjects.set(null); this.chosen.set(new Set()); }
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Rollback could not start.');
    }
  }

  readonly leftToDelete = computed(() => this.data()?.actions.leftToDelete ?? []);
  readonly canRetryCleanup = computed(() => !!this.data()?.actions.canRetryCleanup);
  readonly cannotRetryCleanupReason = computed(() => this.data()?.actions.cannotRetryCleanupReason ?? null);

  /** Warnings that don't stop the plan: one that does is already listed as a blocker. */
  readonly rulesBusy = signal(false);
  readonly ruleRefused = computed(() => (this.data()?.rulesNotLive ?? []).some((r) => r.state !== 'waiting'));
  async checkRules(): Promise<void> {
    this.actionError.set(null);
    this.rulesBusy.set(true);
    try {
      await this.api.checkRuleApprovals(this.id);
      await this.load();
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'SailPoint could not be asked.');
    }
    this.rulesBusy.set(false);
  }

  async retryCleanup(): Promise<void> {
    this.actionError.set(null);
    try {
      const job = await this.api.retryCleanup(this.id);
      this.cleanupOpen.set(false);
      await this.follow(job.id);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'The deletes could not start.');
    }
  }

  async openReport(): Promise<void> {
    this.actionError.set(null);
    try {
      const html = await this.api.report(this.id);
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `change-report-${this.id}.html`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Could not get the report.');
    }
  }

  /** The plan was made again while somebody was reading it. */
  readonly madeAgain = signal(false);
  /** Somebody else approved it, sent it back or started a step: shown without loading the page again. Nothing typed is lost. */
  private readonly fresh = keepFresh(async () => {
    const was = this.data(), id = this.id;
    if (!was || this.loading() || this.working() || this.saving() || this.error()) return;
    const d = await this.api.detail(id, true);
    if (id !== this.id || this.working() || this.saving() || JSON.stringify(d) === JSON.stringify(was)) return;
    if (d.plan.created !== was.plan.created) this.madeAgain.set(true);
    this.data.set(d);
    this.watchResume();
    if (d.lastJob?.status === 'running') void this.follow(d.lastJob.id);
  });

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const d = await this.api.detail(this.id);
      this.data.set(d);
      this.frame.showTarget(d.plan.stage, d.target);
      this.watchResume();
    } catch (e) {
      if (!this.data() && await this.stillPlanned()) return this.load();
      if (!this.error()) this.error.set(e instanceof Error ? e.message : 'Could not load this deployment.');
    } finally {
      this.loading.set(false);
    }
  }

  /** What the plan is doing, while the deployment has no page yet. */
  readonly planStep = signal('');
  private gone = false;
  /** Opened before its plan was ready: waits for it. True: it is there now. */
  private async stillPlanned(): Promise<boolean> {
    const id = this.id, view = this.view;
    const there = () => !this.gone && view === this.view && id === this.id;
    try {
      const job = await this.api.planning(id).catch(() => null);
      if (!job) return false;
      const done = job.status === 'running' ? await this.api.waitForJob(job.id, (j) => { if (there()) this.planStep.set(j.step || 'Planning'); }) : job;
      if (!there()) return false;
      if (done.status === 'succeeded') return done !== job;
      this.error.set(`The plan could not be made: ${done.error || done.wait?.message || 'it stopped before it was ready.'}`);
      return false;
    } finally { this.planStep.set(''); }
  }

  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  /** When a waiting step starts again automatically, looks again just after its time and follows it. */
  private watchResume(): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    const w = this.data()?.waiting;
    if (!w?.resumes) return;
    const delay = Math.min(Math.max(Date.parse(w.until) + 10_000 - Date.now(), 2000), 6 * 3600_000);
    this.resumeTimer = setTimeout(async () => {
      this.resumeTimer = null;
      if (this.working()) return;
      await this.load();
      const j = this.data()?.lastJob;
      if (j && j.status === 'running') await this.follow(j.id);
    }, delay);
  }

  ngOnDestroy(): void {
    this.gone = true;
    this.paramsSub?.unsubscribe();
    if (this.ticker) clearInterval(this.ticker);
    this.frame.showSource();
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
  }

  /** The technical points are read: now the approvers are asked. */
  async sendForApproval(): Promise<void> {
    this.saving.set(true); this.decisionError.set(null);
    try { this.data.set(await this.api.sendForApproval(this.id, this.data()!.plan.created, this.notes(), [...this.stepsAfter()].map((ref) => ({ ref, person: this.personOf(ref).trim(), ...(this.joining(ref).trim() ? { people: this.joining(ref).split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean) } : {}) })))); } catch (e) {
      const said = e instanceof Error ? e.message : 'That did not work. Try again.';
      await this.load().catch(() => undefined);
      this.decisionError.set(said);
    } finally { this.saving.set(false); }
  }

  async decide(decision: 'approve' | 'reject' | 'changes'): Promise<void> {
    if (decision === 'changes' && !this.comment().trim()) {
      this.decisionError.set('Say what has to be changed, so the author can do it.');
      return;
    }
    if (decision === 'reject' && !this.comment().trim()) {
      this.decisionError.set('Say why you are rejecting it, so the author knows what to fix.');
      return;
    }
    if (this.sure() !== decision && (decision === 'reject' || (decision === 'approve' && this.data()?.production))) { this.decisionError.set(null); this.sure.set(decision); return; }
    this.saving.set(true);
    this.decisionError.set(null);
    try {
      this.data.set(await this.api.decide(this.id, decision, this.comment().trim(), this.data()?.plan.created));
      this.comment.set('');
      void this.frame.countApprovals();
    } catch (e) {
      const said = e instanceof Error ? e.message : 'That did not work. Try again.';
      // Somebody else may have decided a moment earlier: show how it stands now.
      await this.load().catch(() => undefined);
      this.decisionError.set(said);
    } finally {
      this.saving.set(false); this.sure.set('');
    }
  }
}
