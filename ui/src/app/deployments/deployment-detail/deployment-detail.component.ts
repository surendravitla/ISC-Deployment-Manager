import { CommonModule } from '@angular/common';
import { Component, OnInit, OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { Checks, DeploymentDetail, OwnerChoice, OwnerSearch, Person } from '../deployments.models';
import { DeploymentsApiService } from '../deployments-api.service';
import { CHECK_LABELS, CHECK_VALUES, EVENT_LABELS, impactRows, saveBase64, scopeRows, splitKey, typeLabel, when } from '../deployments.utils';

/** Plan review and approval for one deployment. */
@Component({
  selector: 'app-deployment-detail',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  templateUrl: './deployment-detail.component.html',
  styleUrl: './deployment-detail.component.scss',
})
export class DeploymentDetailComponent implements OnInit, OnDestroy {
  private readonly api = inject(DeploymentsApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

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
  readonly deleteAdded = signal(false);
  readonly splitKey = splitKey;
  readonly deleteNames = signal<Record<string, string>>({});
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
    return adds.filter((k) => (what === 'delete' ? k.startsWith('DELETE::') : !/^(DELETE|CONNECTOR_FILE|CUSTOM_CONNECTOR)::/.test(k))).length;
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

  readonly typedFields = computed(() => (this.data()?.plan.coverage?.secrets ?? []).filter((x) => x.state === 'enter' && this.typedAllowed(x.key)));

  typedValue(key: string, field: string): string {
    this.typedVersion();
    return this.typed[key]?.[field] ?? '';
  }

  setTyped(key: string, field: string, value: string): void {
    (this.typed[key] ??= {})[field] = value;
    this.typedVersion.update((n) => n + 1);
  }

  setDeleteName(key: string, value: string): void {
    this.deleteNames.update((m) => ({ ...m, [key]: value }));
  }

  toggleLeaveOut(key: string): void {
    this.leaveOut.update((l) => (l.includes(key) ? l.filter((k) => k !== key) : [...l, key]));
  }

  /** The engine writes times in its own computer's clock; show them in this person's. */
  localTimes(message: string, until?: string): string {
    if (!until || Number.isNaN(Date.parse(until))) return message;
    const t = new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    return message.replace(/\b\d\d:\d\d\b/, t);
  }
  /** A date and time in this person's own clock, e.g. "16 Dec, 09:30". */
  localDateTime(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  }

  agreeingTypes(v: { counts: { type: string; agrees: boolean | null }[] }): string {
    return v.counts.filter((c) => c.agrees).map((c) => c.type.toLowerCase().replace(/_/g, ' ')).join(', ') || 'none compared';
  }

  /** Workflows this deployment could leave out: ones with an HTTP action the target may refuse. */
  readonly leaveOutable = computed(() => {
    const d = this.data();
    if (!d || d.deploy) return [] as string[];
    const fromBlockers = d.approval.planBlockers.map((b) => /^(WORKFLOW::[^:]+): SailPoint has switched off/.exec(b)?.[1]).filter((k): k is string => !!k);
    const fromCautions = (d.plan.cautions ?? []).filter((c) => c.id.startsWith('http:')).map((c) => c.key);
    return [...new Set([...fromBlockers, ...fromCautions])];
  });

  async planWithout(key: string): Promise<void> {
    const d = this.data();
    if (!d) return;
    const keys = [...new Set([...d.plan.adds, ...Object.keys(d.plan.modifies)])].filter((k) => k !== key);
    await this.router.navigate(['/deployment-new'], { state: { replan: { keys, ticket: d.plan.ticket, title: d.plan.title ?? '', without: [key] } } });
  }

  readonly withdrawOpen = signal(false);
  readonly withdrawReason = signal('');

  /** Fix and plan again: the same deployment and ticket, the form filled in with what was planned. */
  async fixAndPlanAgain(): Promise<void> {
    const d = this.data();
    if (!d) return;
    const keys = [...new Set([...d.plan.adds, ...Object.keys(d.plan.modifies)])];
    await this.router.navigate(['/deployment-new'], { state: { replan: {
      replace: this.id, keys, ticket: d.plan.ticket, title: d.plan.title ?? '', canaries: d.plan.requestedTestIdentities ?? [], checks: d.plan.checks,
    } } });
  }

  /** Plans the same objects again under the same ticket, without leaving this page. */
  /** Missing owners named in the plan's cautions (sandbox owners the target doesn't have). */
  readonly missingOwners = computed(() => [...new Set((this.data()?.plan.cautions ?? [])
    .map((c) => /^owner-missing:(.+)$/.exec(c.id)?.[1]).filter((n): n is string => !!n))]);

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
  objectName(key: string): string {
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
    await this.router.navigate(['/deployment-new'], { state: { replan: { keys, ticket: '', title: `${d.plan.title ?? d.plan.ticket}: next wave` } } });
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

  async planAgainNow(owners: OwnerChoice[] = [], rememberOwners = false, onlyKeys?: string[], leftForLater?: { key: string; why: string }[]): Promise<void> {
    const d = this.data();
    if (!d) return;
    const kept = this.ownerFeature() ? (d.plan.ownerChoices ?? []).filter((c) => !owners.some((n) => n.from === c.from)) : [];
    this.actionError.set(null);
    const keys = (onlyKeys ?? [...new Set([...(d.plan.requested ?? []), ...d.plan.adds, ...Object.keys(d.plan.modifies)])]).filter((k) => !/^(DELETE|CONNECTOR_FILE|CUSTOM_CONNECTOR)::/.test(k));
    const deletes = d.plan.adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice('DELETE::'.length));
    try {
      this.working.set(true);
      const job = await this.api.create({
        ticket: d.plan.ticket, title: d.plan.title ?? '', keys, canaries: d.plan.requestedTestIdentities ?? [], checks: d.plan.checks ?? undefined,
        stage: d.plan.stage, replace: this.id, deletes,
        ...(kept.length || owners.length ? { owners: [...kept, ...owners], rememberOwners } : {}),
        ...(leftForLater ? { leftForLater } : {}),
      });
      const done = await this.api.waitForJob(job.id, (j) => this.jobStep.set(j.step));
      if (done.status === 'failed') { this.actionError.set(done.error || 'Planning failed.'); return; }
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
        : "SailPoint didn't answer";
  }

  /** "Roll back now" beside "Resume": opens the rollback form further down and moves to it. */
  rollBackPaused(): void {
    this.rollbackReason.set(this.rollbackReason() || 'Deploy paused part-way; undoing what it wrote.');
    this.rollbackOpen.set(true);
    setTimeout(() => document.getElementById('pa-deploy')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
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
  readonly configCheck = computed(() => (this.data()?.verify as { configCheck?: { mismatched: Record<string, string[]>; missing: string[]; otherChanges: string[] } } | null)?.configCheck ?? null);
  readonly mismatched = computed(() => Object.entries(this.configCheck()?.mismatched ?? {}));
  readonly onFailure = computed(() => (this.data()?.verify as { onFailure?: string } | null)?.onFailure ?? null);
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

  /** Saves the problem report file for this deployment. */
  async reportProblem(): Promise<void> {
    this.actionError.set(null);
    try {
      const f = await this.api.supportBundle(this.id);
      saveBase64(f.name, f.base64);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Could not make the problem report.');
    }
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
  readonly impact = computed(() => (this.data() ? impactRows(this.data()!.plan) : []));
  readonly profiles = computed(() => Object.entries(this.data()?.plan.impact?.profiles ?? {}));
  readonly changedPeople = computed(() =>
    this.profiles().reduce((n, [, p]) => n + Object.keys(p.identities).length, 0));
  readonly canariesChecked = computed(() =>
    this.profiles().reduce((n, [, p]) => n + p.canariesInProfile, 0));
  readonly notPreviewable = computed(() => this.profiles().flatMap(([, p]) => p.notPreviewable));
  readonly failingSources = computed(() => (this.data()?.plan.sourcesBefore ?? []).filter((s) => !s.ok));
  readonly shortHash = computed(() => (this.data()?.plan.bundleHash ?? '').slice(0, 12));
  readonly verify = computed(() => this.data()?.verify as {
    passed: boolean; newlyFailingSources: { name: string; detail: string }[];
    waitingForSecrets?: { name: string; detail: string }[];
    expectedChanges: Record<string, string[]>; unexpectedChanges: Record<string, string[]>;
  } | null);
  readonly unexpected = computed(() => Object.entries(this.verify()?.unexpectedChanges ?? {}));
  readonly expectedCount = computed(() => Object.keys(this.verify()?.expectedChanges ?? {}).length);
  readonly rollbackInfo = computed(() => this.data()?.rollback as {
    restored: string[]; manualCleanup: string[]; reason: string; deleted?: string[]; deleteFailed?: { key: string; reason: string }[];
  } | null);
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

  private id = '';

  async ngOnInit(): Promise<void> {
    this.id = this.route.snapshot.queryParamMap.get('id') ?? '';
    this.api.capabilities().then((c) => this.ownerFeature.set(!!c.features?.['owner_choice'])).catch(() => this.ownerFeature.set(null));
    // A link to another deployment while this page is open (an "Open in the app" link) shows that one.
    this.paramsSub = this.route.queryParamMap.subscribe((q) => {
      const next = q.get('id') ?? '';
      if (!next || next === this.id) return;
      this.id = next;
      // A step still running for the deployment shown before carries on; this page stops following it.
      this.view++;
      this.working.set(false);
      this.jobStep.set('');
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
    this.actionError.set(null);
    this.typed = {};
    this.typedVersion.update((v) => v + 1);
    this.comment.set('');
    this.rollbackOpen.set(false);
    this.cleanupOpen.set(false);
    this.rollbackReason.set('');
    this.deleteAdded.set(false);
    this.deleteNames.set({});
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
    this.evidenceNote.set(null);
    this.templateOpen.set(false);
    this.templateName.set('');
    this.templateNote.set(null);
  }

  private async follow(jobId: string): Promise<void> {
    const view = this.view;
    this.working.set(true);
    try {
      const done = await this.api.waitForJob(jobId, (j) => { if (view === this.view) this.jobStep.set(j.step); });
      // A wait for SailPoint's rate limit is not an error: the page shows it from the deployment itself after reloading.
      if (view === this.view && done.status === 'failed') this.actionError.set(done.error || 'That step failed.');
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
    try {
      const typed = this.typed;
      this.typed = {};
      this.typedVersion.update((n) => n + 1);
      const job = await this.api.deploy(this.id, {
        typed, confirmAddress: this.confirmAddress(), signInAck: this.signInAck().trim() || undefined, leaveOut: this.leaveOut(),
      });
      await this.follow(job.id);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Deploy could not start.');
    }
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

  async rollback(): Promise<void> {
    this.actionError.set(null);
    if (!this.rollbackReason().trim()) {
      this.actionError.set('Say why you are rolling back.');
      return;
    }
    try {
      const job = await this.api.rollback(this.id, this.rollbackReason().trim(), this.deleteAdded());
      this.rollbackOpen.set(false);
      await this.follow(job.id);
    } catch (e) {
      this.actionError.set(e instanceof Error ? e.message : 'Rollback could not start.');
    }
  }

  readonly leftToDelete = computed(() => this.data()?.actions.leftToDelete ?? []);
  readonly canRetryCleanup = computed(() => !!this.data()?.actions.canRetryCleanup);
  readonly cannotRetryCleanupReason = computed(() => this.data()?.actions.cannotRetryCleanupReason ?? null);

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

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.data.set(await this.api.detail(this.id));
      this.watchResume();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not load this deployment.');
    } finally {
      this.loading.set(false);
    }
  }

  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  /** When a waiting step starts again by itself, looks again just after its time and follows it. */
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
    this.paramsSub?.unsubscribe();
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
  }

  async decide(decision: 'approve' | 'reject'): Promise<void> {
    if (decision === 'reject' && !this.comment().trim()) {
      this.decisionError.set('Say why you are rejecting it, so the author knows what to fix.');
      return;
    }
    this.saving.set(true);
    this.decisionError.set(null);
    try {
      this.data.set(await this.api.decide(this.id, decision, this.comment().trim(), decision === 'approve' ? this.deleteNames() : {}));
      this.comment.set('');
    } catch (e) {
      this.decisionError.set(e instanceof Error ? e.message : 'That did not work. Try again.');
    } finally {
      this.saving.set(false);
    }
  }
}
