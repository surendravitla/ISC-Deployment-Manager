import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { FrameService } from '../../frame.service';
import { PlainPipe } from '../plain.pipe';
import { IconComponent } from '../../ui/icon.component';
import { ListTypesComponent } from '../../ui/list-types.component';
import { ListView } from '../../ui/list-view';
import { PagerComponent } from '../../ui/pager.component';
import { Checks, DependencyResult, Estimate, JobRecord, ScanObject, ScanResult, Template, Attachment } from '../deployments.models';
import { DeploymentsApiService } from '../deployments-api.service';
import { keepFresh } from '../keep-fresh';
import { DraftService } from './draft.service';
import { fromLocalBox, zoneName, TENANT_SETTING_TYPES, TYPE_KINDS, plural, splitKey, timeWords, typeCounts, typeWords, when } from '../deployments.utils';

type Filter = 'changes' | 'new' | 'changed' | 'all' | 'chosen';

/** New deployment: compare sandbox with the target, choose objects, enter the ticket, plan. */
@Component({
  selector: 'app-deployment-new',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, ListTypesComponent, PagerComponent, PlainPipe],
  templateUrl: './deployment-new.component.html',
  styleUrl: './deployment-new.component.scss',
})
export class DeploymentNewComponent implements OnInit, OnDestroy {
  private readonly api = inject(DeploymentsApiService);
  private readonly router = inject(Router);
  private readonly frame = inject(FrameService);
  private readonly draft = inject(DraftService);

  readonly caps = this.frame.caps;
  readonly scan = signal<ScanResult | null>(null);
  /** One the app made by itself while objects were being chosen here: shown when asked for. */
  readonly newer = signal<ScanResult | null>(null);
  /** Where the objects come from: the sandbox, or one commit of the Git repository. */
  readonly from = signal<'sandbox' | 'git'>('sandbox');
  readonly gitRef = signal('');
  readonly replaceSecrets = signal(false);
  readonly workflowState = signal<'' | 'follow' | 'off'>('');
  /** The list below is of another branch or commit than the one typed: a plan would deploy what the list was read from. */
  readonly otherRef = computed(() => {
    const g = this.from() === 'git' ? this.scan()?.git : undefined, typed = this.gitRef().trim();
    return g && typed && typed !== g.ref && !(typed.length >= 7 && g.commit.startsWith(typed)) ? g.ref : '';
  });
  readonly sourceName = computed(() => (this.from() === 'git' ? 'Git' : this.caps()?.tenants?.source || 'the sandbox'));

  async chooseFrom(from: 'sandbox' | 'git'): Promise<void> {
    if (from === this.from()) return;
    const began = this.startAt();
    this.from.set(from);
    if (this.stage() === began) this.stage.set(this.startAt());
    this.newer.set(null);
    this.selected.set(new Set());
    this.deletes.set(new Set());
    this.error.set(null);
    if (from === 'git' && !this.gitRef()) this.gitRef.set(this.caps()?.git?.ref ?? 'main');
    this.scan.set(await this.api.scan(from === 'git').catch(() => null));
    this.refreshEstimate();
  }

  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly scanning = signal(false);
  readonly scanStep = signal('');
  readonly filter = signal<Filter>('changes');
  /** Which kind of object is shown: all, or one of TYPE_KINDS. */
  readonly kind = signal('all');
  readonly isTenantSetting = (t: string) => TENANT_SETTING_TYPES.has(t);
  readonly kinds = computed(() => {
    const objs = (this.scan()?.objects ?? []).filter((o) => o.status !== 'same');
    return TYPE_KINDS.map((k) => ({ ...k, count: objs.filter((o) => k.types.includes(o.type)).length })).filter((k) => k.count > 0);
  });
  private kindTypes(): string[] | null {
    const k = TYPE_KINDS.find((x) => x.id === this.kind());
    return k ? k.types : null;
  }
  readonly selected = signal<Set<string>>(new Set());
  readonly features = computed(() => this.caps()?.features ?? {});
  readonly deletes = signal<Set<string>>(new Set());
  readonly attachments = signal<Attachment[]>([]);
  readonly connectorName = signal('');
  readonly attachNote = signal('');
  readonly selectedSources = computed(() => [...this.selected()].filter((k) => k.startsWith('SOURCE::')).map((k) => k.slice('SOURCE::'.length)));

  readonly hasWorkflows = computed(() => [...this.selected()].some((k) => /^(WORKFLOW|ROLE)::/.test(k)));

  toggleDelete(key: string, on: boolean): void {
    const s = new Set(this.deletes());
    if (on) s.add(key);
    else s.delete(key);
    this.deletes.set(s);
    this.refreshEstimate();
  }

  async attach(input: HTMLInputElement, kind: Attachment['kind'], owner: string): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.attachNote.set(kind === 'custom-connector' ? `Sending ${file.name}. A connector's source is built now, which can take a minute` : `Sending ${file.name}`);
    try {
      const r = await this.api.attach(file, kind);
      const a: Attachment = { kind, name: r.name, bytes: r.bytes, sha256: r.sha256, ...(r.built ? { built: true } : {}), ...(r.notes?.length ? { notes: r.notes } : {}), ...(r.spec ? { spec: r.spec } : {}), ...(kind === 'connector-file' ? { source: owner } : { connector: owner }) };
      this.attachments.update((l) => [...l.filter((x) => !(x.name === a.name && (x.source ?? x.connector) === owner)), a]);
      this.attachNote.set('');
    } catch (e) {
      this.attachNote.set(e instanceof Error ? e.message : 'The file could not be attached.');
    }
  }

  removeAttachment(i: number): void {
    this.attachments.update((l) => l.filter((_, j) => j !== i));
  }
  readonly ticket = signal('');
  readonly title = signal('');
  readonly plannedFor = signal('');
  zoneNow(): string { return zoneName(new Date()); }
  readonly canaries = signal('');
  /** Fixing an existing deployment: it is planned again under its own ticket. */
  readonly replacing = signal<string | null>(null);
  readonly planning = signal(false);
  readonly planStep = signal('');
  readonly formError = signal<string | null>(null);
  readonly planWaiting = signal<string | null>(null);
  readonly when = when;
  readonly typeLabel = (t: string) => splitKey(`${t}::x`).type;
  readonly splitKey = splitKey;

  /** Checks for this deployment: the admin's defaults, changed here where not locked. */
  readonly checks = signal<Checks | null>(null);
  readonly changed = signal<Partial<Checks>>({});
  readonly estimate = signal<Estimate | null>(null);
  readonly showChecks = signal(false);
  readonly stage = signal<string>('');
  private estimateTimer: ReturnType<typeof setTimeout> | null = null;

  /** Templates, and objects the chosen ones need. */
  readonly templates = signal<Template[]>([]);
  /** The template last chosen, when it is one people saved (an admin's are changed in the settings file). */
  readonly usedTemplate = signal<Template | null>(null);
  readonly templateNote = signal<string | null>(null);
  readonly saveOpen = signal(false);
  readonly templateName = signal('');
  readonly deps = signal<DependencyResult | null>(null);
  readonly includeDeps = signal<'required' | 'all' | false>(false);
  readonly depsMissing = computed(() => (this.deps()?.required ?? []).filter((d) => !this.selected().has(d.key)));
  readonly depsDiffer = computed(() => (this.deps()?.optional ?? []).filter((d) => !this.selected().has(d.key)));

  applyTemplate(id: string): void {
    const t = this.templates().find((x) => x.id === id);
    if (!t) return;
    this.usedTemplate.set(t.readOnly ? null : t);
    const inScan = new Set((this.scan()?.objects ?? []).map((o) => o.key));
    const found = t.keys.filter((k) => inScan.has(k));
    const missing = t.keys.filter((k) => !inScan.has(k));
    this.selected.set(new Set(found));
    if (t.canaries.length) this.canaries.set(t.canaries.join('\n'));
    if (t.title && !this.title()) this.title.set(t.title);
    this.includeDeps.set(t.includeDependencies);
    this.resetChecks();
    for (const [k, v] of Object.entries(t.checks)) this.setCheck(k as keyof Checks, v as never);
    this.templateNote.set(
      `Applied "${t.name}": ${found.length} object${found.length === 1 ? '' : 's'} selected` +
      (missing.length ? `; not in the sandbox comparison: ${missing.join(', ')}` : '') + '.');
    this.refreshEstimate();
  }

  async saveTemplate(): Promise<void> {
    this.formError.set(null);
    try {
      const t = await this.api.saveTemplate({
        name: this.templateName().trim(), keys: [...this.selected()], canaries: this.canaryList(),
        checks: this.changed(), includeDependencies: this.includeDeps(), title: this.title().trim(),
      });
      this.templates.set(await this.api.templates());
      this.saveOpen.set(false);
      this.templateNote.set(`Saved template "${t.name}".`);
    } catch (e) {
      this.formError.set(e instanceof Error ? e.message : 'Could not save the template.');
    }
  }

  async deleteTemplate(id: string): Promise<void> {
    try {
      await this.api.deleteTemplate(id);
      this.templates.set(await this.api.templates());
      this.templateNote.set(`Deleted template "${this.usedTemplate()?.name}".`);
      this.usedTemplate.set(null);
    } catch (e) {
      this.formError.set(e instanceof Error ? e.message : 'Could not delete the template.');
    }
  }

  addDependencies(keys: string[]): void {
    const s = new Set(this.selected());
    keys.forEach((k) => s.add(k));
    this.selected.set(s);
    this.refreshEstimate();
  }

  readonly depKeys = (list: { key: string }[]) => list.map((d) => d.key);

  /** Stages a new deployment can start at (later ones take only deployments verified in the stage before). */
  readonly startStages = computed(() => (this.caps()?.stages ?? []).filter((s) => !s.requiresPrevious));
  /** What is chosen, one line per kind of object. */
  readonly chosen = computed(() => typeCounts([...this.selected()]));
  readonly needed = computed(() => typeWords(this.depsMissing().map((d) => d.key)));
  readonly plural = plural;
  /** Another deployment writing to the same tenant right now, or null when none is, or undefined when that is not known. */
  /** Deployments that already hold some of the chosen objects. */
  readonly overlaps = signal<{ id: string; ticket: string; keys: string[] }[]>([]);
  readonly other = signal<string | null | undefined>(undefined);
  /** The tenant the list is compared with: where a deployment from here starts. */
  readonly compareTarget = computed(() => this.tenantOf(this.startAt()) || this.caps()?.tenants?.target);
  private readonly startAt = computed(() => this.caps()?.startAt?.[this.from()] ?? this.caps()?.stages?.[0]?.name ?? '');
  private tenantOf(stage: string): string | undefined { return (this.caps()?.stages ?? []).find((x) => x.name === stage)?.tenant ?? undefined; }
  readonly targetName = computed(() => {
    const st = (this.caps()?.stages ?? []).find((x) => x.name === this.stage());
    return st?.tenant || this.caps()?.tenants?.target || 'the target tenant';
  });
  readonly changedCount = computed(() => Object.keys(this.changed()).length);

  locked(k: keyof Checks): boolean {
    return (this.caps()?.checks?.locked ?? []).includes(k);
  }

  /** The checks of the plan being fixed (locked ones stay as the admin set them). */
  private applyChecks(checks: Partial<Checks>): void {
    for (const [k, v] of Object.entries(checks)) this.setCheck(k as keyof Checks, v as never);
  }

  setCheck<K extends keyof Checks>(k: K, v: Checks[K]): void {
    if (this.locked(k) || !this.checks()) return;
    const defaults = this.caps()?.checks?.defaults;
    this.checks.set({ ...this.checks()!, [k]: v });
    const c = { ...this.changed() };
    if (defaults && defaults[k] === v) delete c[k];
    else c[k] = v;
    this.changed.set(c);
    this.refreshEstimate();
  }

  resetChecks(): void {
    const d = this.caps()?.checks?.defaults;
    if (d) this.checks.set({ ...d });
    this.changed.set({});
    this.refreshEstimate();
  }

  refreshEstimate(): void {
    if (this.estimateTimer) clearTimeout(this.estimateTimer);
    this.estimateTimer = setTimeout(async () => {
      try {
        this.estimate.set(await this.api.estimate(this.changed(), Math.max(1, this.selected().size), this.canaryList().length));
      } catch {
        this.estimate.set(null);
      }
      try {
        this.deps.set(this.selected().size ? await this.api.dependencies([...this.selected()], this.from() === 'git') : null);
      } catch {
        this.deps.set(null);
      }
      const keys = [...this.selected(), ...this.deletes()];
      this.overlaps.set(keys.length ? (await this.api.overlaps(keys, this.stage() || undefined).catch(() => [])).filter((x) => x.id !== this.replacing()) : []);
    }, 300);
  }

  minutes(seconds: number | undefined): string {
    if (seconds === undefined) return '';
    if (seconds < 90) return `about ${Math.max(10, Math.round(seconds / 10) * 10)} seconds`;
    return `about ${Math.round(seconds / 60)} minutes`;
  }

  private canaryList(): string[] {
    // One per line (or separated by commas): a person's name has spaces in it.
    return this.canaries().split(/[\n,;]+/).map((c) => c.trim()).filter(Boolean);
  }

  /** The objects of the comparison: narrowed by status and kind here, by search, type and page in the list. */
  readonly list = new ListView<ScanObject>(() => {
    const f = this.filter(), types = this.kindTypes(), chosen = this.selected();
    return (this.scan()?.objects ?? []).filter((o) => (!types || types.includes(o.type)) &&
      (f === 'all' || (f === 'chosen' ? chosen.has(o.key) : f === 'changes' ? o.status !== 'same' : o.status === f)));
  }, (o) => o.name, (o) => this.typeLabel(o.type));
  readonly visible = this.list.rows;
  /** Objects only in the target, with a search, types and pages of their own; deletable ones first. */
  readonly targetOnly = new ListView<NonNullable<ScanResult['targetOnly']>[number]>(
    () => [...(this.scan()?.targetOnly ?? [])].sort((a, b) => Number(b.deletable) - Number(a.deletable)),
    (t) => t.name, (t) => this.typeLabel(t.type));
  /** The names of what is chosen to delete: they may be on different pages. */
  readonly deleteNames = computed(() => {
    const names = [...this.deletes()].map((k) => splitKey(k).name);
    return names.slice(0, 10).join(', ') + (names.length > 10 ? ` and ${names.length - 10} more` : '');
  });
  readonly counts = computed(() => {
    const objs = this.scan()?.objects ?? [];
    return { new: objs.filter((o) => o.status === 'new').length, changed: objs.filter((o) => o.status === 'changed').length, all: objs.length };
  });
  readonly allVisibleSelected = computed(() => this.visible().some((o) => !o.shared) && this.visible().every((o) => o.shared || this.selected().has(o.key)));

  constructor() { keepFresh(() => this.seeNewer(), 60_000); }

  async ngOnInit(): Promise<void> {
    try {
      const [caps, scan] = await Promise.all([this.frame.load(), this.api.scan()]);
      this.scan.set(scan);
      if (caps.deployFrom === 'git') await this.chooseFrom('git');
      this.canaries.set((caps.defaultCanaries ?? []).join('\n'));
      if (caps.checks) this.checks.set({ ...caps.checks.defaults });
      this.stage.set(this.startAt());
      this.templates.set(await this.api.templates().catch(() => []));
      // "Plan again without it" on a deployment: the same objects, ticket and title, less what was left out.
      const replan = (typeof history !== 'undefined' ? history.state?.replan : null) as {
        keys?: string[]; ticket?: string; title?: string; without?: string[]; replace?: string; canaries?: string[]; checks?: Partial<Checks>; git?: string; replaceSecrets?: boolean; workflowState?: '' | 'follow' | 'off';
      } | null;
      if (replan?.keys?.length) {
        this.workflowState.set(replan.workflowState ?? '');
        let scan = this.scan();
        if (replan.git) {
          this.from.set('git');
          this.gitRef.set(replan.git);
          this.replaceSecrets.set(!!replan.replaceSecrets);
          scan = await this.api.scan(true);
          this.scan.set(scan);
        }
        const known = new Set((scan?.objects ?? []).map((o) => o.key));
        this.selected.set(new Set(replan.keys.filter((k) => known.has(k))));
        this.ticket.set(replan.ticket ?? '');
        this.title.set(replan.title ?? '');
        if (replan.canaries) this.canaries.set(replan.canaries.join('\n'));
        if (replan.checks) this.applyChecks(replan.checks);
        this.replacing.set(replan.replace ?? null);
        this.templateNote.set(replan.replace
          ? `Fixing ${replan.ticket}: change what needs changing, then plan again. It will need approving again.`
          : (replan.without ?? []).length ? `Planning again without ${(replan.without ?? []).map((k) => splitKey(k).name).join(', ')}.`
            : `The next wave: ${replan.keys.length} objects that waited. Plan them once what they waited for is there.`);
      }
      else if (this.draft.kept) await this.restore();
      this.refreshEstimate();
      void this.followKept();
      void this.seeOther();
      this.watching = setInterval(() => { if (!document.hidden) void this.seeOther(); }, 20_000);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not load.');
    } finally {
      this.loading.set(false);
    }
  }

  private watching?: ReturnType<typeof setInterval>;
  /** The page was left; what it started goes on, and it takes nobody away from another page when it ends. */
  private left = false;
  private planned = false;
  ngOnDestroy(): void {
    this.left = true;
    clearInterval(this.watching);
    const typed = this.selected().size || this.deletes().size || this.ticket().trim() || this.title().trim();
    // Fixing an existing deployment starts from its own page again.
    this.draft.kept = this.planned || !typed || this.replacing() ? null : {
      from: this.from(), gitRef: this.gitRef(), replaceSecrets: this.replaceSecrets(), workflowState: this.workflowState(), selected: [...this.selected()], deletes: [...this.deletes()], attachments: this.attachments(),
      ticket: this.ticket(), title: this.title(), canaries: this.canaries(), checks: this.changed(), stage: this.stage(), includeDeps: this.includeDeps(),
    };
  }

  /** What was chosen and typed before the page was left. An object the comparison no longer has is dropped. */
  private async restore(): Promise<void> {
    const d = this.draft.kept!;
    if (d.from !== this.from()) await this.chooseFrom(d.from);
    this.gitRef.set(d.gitRef || this.gitRef());
    const known = new Set((this.scan()?.objects ?? []).map((o) => o.key));
    const there = new Set((this.scan()?.targetOnly ?? []).map((o) => o.key));
    this.selected.set(new Set(d.selected.filter((k) => known.has(k))));
    this.deletes.set(new Set(d.deletes.filter((k) => there.has(k))));
    this.attachments.set(d.attachments);
    this.replaceSecrets.set(d.replaceSecrets);
    this.workflowState.set(d.workflowState ?? '');
    this.ticket.set(d.ticket);
    this.title.set(d.title);
    this.canaries.set(d.canaries);
    this.applyChecks(d.checks);
    if (this.caps()?.stages?.some((s) => s.name === d.stage)) this.stage.set(d.stage);
    this.includeDeps.set(d.includeDeps);
    this.restored.set(true);
  }
  readonly restored = signal(false);
  /** An empty page again, with the defaults of Settings. */
  startOver(): void {
    this.restored.set(false);
    this.draft.clear();
    this.selected.set(new Set()); this.deletes.set(new Set()); this.attachments.set([]); this.ticket.set(''); this.title.set(''); this.replaceSecrets.set(false); this.workflowState.set(''); this.includeDeps.set(false);
    this.canaries.set((this.caps()?.defaultCanaries ?? []).join('\n'));
    this.changed.set({});
    const defaults = this.caps()?.checks?.defaults;
    if (defaults) this.checks.set({ ...defaults });
    this.refreshEstimate();
  }

  /** A comparison or a plan this page started before it was left. */
  private async followKept(): Promise<void> {
    const scan = await this.api.kept('scan');
    if (scan?.status === 'running') void this.compare(scan); else if (scan) this.api.forget('scan');
    const plan = await this.api.kept('plan');
    if (plan?.status === 'running') await this.followPlan(plan).catch((e) => this.formError.set(e instanceof Error ? e.message : 'Planning failed.'));
    else if (plan) this.api.forget('plan');
  }
  /** The app repeats a comparison by itself. Nothing chosen: the page takes it. Otherwise it offers it, so the list doesn't change under somebody's hands. */
  private async seeNewer(): Promise<void> {
    const git = this.from() === 'git', was = this.scan();
    if (!was || this.scanning() || this.planning() || this.newer()) return;
    const at = (await this.api.compared())[git ? 'git' : 'sandbox'];
    if (!at || at <= was.at) return;
    const s = await this.api.scan(git);
    if (!s || this.scanning() || this.scan() !== was || (this.from() === 'git') !== git) return;
    if (this.selected().size || this.deletes().size) this.newer.set(s); else this.scan.set(s);
  }

  useNewer(s: ScanResult): void {
    this.newer.set(null);
    this.scan.set(s);
    this.selected.set(new Set([...this.selected()].filter((k) => s.objects.some((o) => o.key === k))));
    this.refreshEstimate();
  }

  /** Another deployment being written to the same tenant: looked at again while the page is open. */
  private async seeOther(): Promise<void> {
    const rows = await this.api.list().catch(() => null);
    if (!rows) return;
    const busy = rows.find((r) => r.busy && r.target === this.targetName());
    this.other.set(busy ? busy.ticket || busy.id : null);
  }

  async compare(before?: JobRecord): Promise<void> {
    this.scanning.set(true);
    this.newer.set(null);
    this.error.set(null);
    try {
      const job = before ?? this.api.keep('scan', await this.api.startScan(this.from() === 'git' ? this.gitRef().trim() : undefined));
      const done = await this.api.waitForJob(job.id, (j) => this.scanStep.set(j.step));
      if (done.status === 'failed') throw new Error(done.error || 'The comparison failed.');
      this.scan.set(await this.api.scan(this.from() === 'git'));
      const keep = new Set([...this.selected()].filter((k) => this.scan()?.objects.some((o) => o.key === k)));
      this.selected.set(keep);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'The comparison failed.');
    } finally {
      this.api.forget('scan');
      this.scanning.set(false);
    }
  }

  toggle(key: string, on: boolean): void {
    const s = new Set(this.selected());
    if (on) s.add(key);
    else s.delete(key);
    this.selected.set(s);
    this.refreshEstimate();
  }

  toggleAllVisible(on: boolean): void {
    const s = new Set(this.selected());
    this.visible().filter((o) => !o.shared).forEach((o) => (on ? s.add(o.key) : s.delete(o.key)));
    this.selected.set(s);
    this.refreshEstimate();
  }

  async plan(): Promise<void> {
    this.formError.set(null);
    if (!this.selected().size && !this.deletes().size && !this.attachments().length) return this.formError.set('Choose at least one object to deploy or delete.');
    if (this.otherRef()) return this.formError.set(`The list is of ${this.otherRef()}, not ${this.gitRef().trim()}. Press "Read Git again" first.`);
    if (this.caps()?.requireTicket && !this.ticket().trim()) return this.formError.set('Enter the change ticket.');
    const canaries = this.canaryList();
    if (canaries.length > 250) return this.formError.set('Use at most 250 test identities.');
    this.planning.set(true);
    this.planWaiting.set(null);
    try {
      const job = this.api.keep('plan', await this.api.create({
        ...(this.plannedFor() ? { plannedFor: fromLocalBox(this.plannedFor()) } : {}),
        ticket: this.ticket().trim(), title: this.title().trim(), keys: [...this.selected()], canaries, replace: this.replacing() ?? undefined,
        checks: this.changed(), stage: this.stage() || undefined, includeDependencies: this.includeDeps(),
        attachments: this.attachments().filter((a) => a.kind === 'custom-connector' || this.selectedSources().includes(a.source ?? '')),
        deletes: [...this.deletes()],
        // The commit that was compared, not the branch, which may have moved since.
        gitRef: this.from() === 'git' ? this.scan()?.git?.commit ?? this.gitRef().trim() : '',
        replaceSecrets: this.replaceSecrets() && !!this.features()['secret_replace'],
        workflowState: this.hasWorkflows() ? this.workflowState() : '',
      }));
      await this.followPlan(job);
    } catch (e) {
      this.formError.set(e instanceof Error ? e.message : 'Planning failed.');
    } finally {
      this.planning.set(false);
    }
  }

  /** To the end of making the plan, and then to its page. */
  private async followPlan(job: JobRecord): Promise<void> {
    this.planning.set(true);
    try {
      const done = await this.api.waitForJob(job.id, (j) => this.planStep.set(j.step));
      if (done.status === 'failed') throw new Error(done.error || 'Planning failed.');
      if (done.status === 'waiting') {
        // Stopped by a SailPoint rate limit before anything was planned: there is no plan to open yet.
        const at = done.wait?.until ? timeWords(new Date(done.wait.until)) : '';
        this.planWaiting.set(`Plan waiting${at ? ` until ${at}` : ''}. ${done.wait?.message ?? ''} `
          + (this.caps()?.resumeAfterWait !== false
            ? 'It starts again automatically then, while the app is open; the deployment appears in the list once it is planned.'
            : `Choose "Make the plan" again${at ? ` after ${at}` : ' later'}.`));
        return;
      }
      this.draft.clear();
      this.planned = true;
      if (!this.left) await this.router.navigate(['/deployment'], { queryParams: { id: job.deploymentId ?? done.runId } });
    } finally {
      this.api.forget('plan');
      this.planning.set(false);
    }
  }
}
