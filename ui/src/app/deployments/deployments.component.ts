import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { FrameService, stageKind } from '../frame.service';
import { PlainPipe } from './plain.pipe';
import { IconComponent } from '../ui/icon.component';
import { ListTypesComponent } from '../ui/list-types.component';
import { ListView } from '../ui/list-view';
import { OutsideHistoryComponent } from './outside-history/outside-history.component';
import { ReportProblemComponent } from './report-problem/report-problem.component';
import { PagerComponent } from '../ui/pager.component';
import { Digest, DriftStage, DeploymentSummary, JobRecord, ObjectHit, ScanResult } from './deployments.models';
import { DeploymentsApiService } from './deployments-api.service';
import { keepFresh } from './keep-fresh';
import { plural, saveBase64, shownStatus, splitKey, statusText, when } from './deployments.utils';

/** Deployments dashboard: every sandbox-to-production change with its status. */
@Component({
  selector: 'app-deployments',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, ListTypesComponent, PagerComponent, PlainPipe, ReportProblemComponent, OutsideHistoryComponent],
  templateUrl: './deployments.component.html',
  styleUrl: './deployments.component.scss',
})
export class DeploymentsComponent implements OnInit {
  private readonly api = inject(DeploymentsApiService);
  readonly frame = inject(FrameService);
  private readonly router = inject(Router);

  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  /** "Report a problem" is open. */
  readonly reporting = signal(false);
  reportProblem(): void {
    this.reporting.set(true);
  }
  /** A check says how the tenant was then: after half a day that is said. */
  oldCheck(at: string): boolean { return Date.now() - Date.parse(at) > 12 * 3600_000; }
  readonly rows = signal<DeploymentSummary[]>([]);
  readonly caps = this.frame.caps;
  /** Looking for changes made outside the app, and accepting them, is for approvers and deployers. */
  readonly mayDrift = computed(() => !!(this.caps()?.canDeploy || this.caps()?.canApprove));
  readonly scan = signal<ScanResult | null>(null);
  readonly drift = signal<DriftStage[]>([]);
  readonly digest = signal<Digest | null>(null);
  readonly historyOpen = signal(false);
  readonly driftOpen = signal<string | null>(null);
  readonly driftBusy = signal<string | null>(null);
  readonly driftError = signal<string | null>(null);
  readonly splitKey = splitKey;
  readonly statusText = statusText;
  readonly shownStatus = shownStatus;
  readonly when = when;

  changedList(d: DriftStage): [string, string[]][] {
    return Object.entries(d.latest?.changed ?? {});
  }

  /** Changes the server left out of the list, to keep it readable. */
  driftHidden(d: DriftStage): number {
    const l = d.latest;
    return l ? Math.max(0, d.count - l.added.length - l.removed.length - Object.keys(l.changed).length) : 0;
  }
  kinds(types: string[]): string {
    return types.map((t) => splitKey(`${t}::`).type.toLowerCase()).join(', ');
  }

  async checkDrift(stage: string, before?: JobRecord): Promise<void> {
    this.driftError.set(null);
    this.driftBusy.set(stage);
    try {
      const job = before ?? this.api.keep(`drift.${stage}`, await this.api.checkDrift(stage));
      const done = await this.api.waitForJob(job.id, () => undefined);
      if (done.status === 'failed') throw new Error(done.error || 'The check failed.');
      this.drift.set(await this.api.drift());
    } catch (e) {
      this.driftError.set(e instanceof Error ? e.message : 'The check failed.');
    } finally {
      this.driftBusy.set(null);
    }
  }

  /** The change ticket for bringing back, or the reason for accepting, typed under the list of changes. */
  readonly driftText = signal('');
  readonly broughtLess = signal<{ id: string; left: string[] } | null>(null);
  async bringBack(d: DriftStage): Promise<void> {
    this.driftError.set(null); this.driftBusy.set(d.stage);
    try {
      const r = await this.api.bringBack(d.stage, this.driftText().trim());
      this.driftText.set('');
      if (r.left.length) this.broughtLess.set({ id: r.deploymentId, left: r.left });
      else await this.router.navigate(['/deployment'], { queryParams: { id: r.deploymentId } });
    } catch (e) {
      this.driftError.set(e instanceof Error ? e.message : 'It could not be planned.');
    } finally { this.driftBusy.set(null); }
  }
  async recordInGit(stage: string): Promise<void> {
    this.driftError.set(null); this.driftBusy.set(stage);
    try {
      this.api.keep('export', await this.api.recordInGit(stage));
      await this.router.navigate(['/deployment-export']);
    } catch (e) {
      this.driftError.set(e instanceof Error ? e.message : 'The files could not be prepared.');
    } finally { this.driftBusy.set(null); }
  }

  async acceptDrift(stage: string): Promise<void> {
    this.driftError.set(null);
    this.driftBusy.set(stage);
    try {
      await this.api.acceptDrift(stage, this.driftText().trim());
      this.driftText.set('');
      this.drift.set(await this.api.drift());
    } catch (e) {
      this.driftError.set(e instanceof Error ? e.message : 'Could not accept the changes.');
    } finally {
      this.driftBusy.set(null);
    }
  }
  /** The deployments: by where they were made, then by search, status and page. */
  readonly list: ListView<DeploymentSummary> = new ListView<DeploymentSummary>(
    () => { const by = this.madeBy(); return this.rows().filter((r) => !by || !!r.pipeline === (by === 'pipeline')); },
    (r) => [r.ticket, r.id, r.title, r.author, r.requestedBy, ...(r.approvedBy ?? []), r.deployedBy, r.rolledBackBy, r.target, r.stage, r.pipeline?.tool, r.pipeline?.name, this.hits().has(r.id) ? this.hitWords() : ''].filter(Boolean).join(' '), (r) => r.status);

  /** Deployments that hold an object the search names, for the words they were searched with. */
  private readonly found = signal<{ words: string; hits: Map<string, ObjectHit> }>({ words: '', hits: new Map() });
  readonly looking = signal(false);
  readonly hitWords = computed<string>(() => this.list.query().trim());
  readonly hits = computed(() => (this.found().words === this.hitWords() ? this.found().hits : new Map<string, ObjectHit>()));
  private timer?: ReturnType<typeof setTimeout>;

  /** The page searches what it shows at once; the objects of each deployment are on the server and follow a moment later. */
  search(q: string): void {
    this.list.search(q);
    clearTimeout(this.timer);
    const words = q.trim();
    this.looking.set(words.length > 2);
    if (words.length < 3) return;
    this.timer = setTimeout(async () => {
      const hits = await this.api.findObjects(words).catch(() => []);
      if (this.hitWords() !== words) return;
      this.found.set({ words, hits: new Map(hits.map((h) => [h.id, h])) });
      this.looking.set(false);
    }, 300);
  }

  /** "Transform Email Lower (changed), Role Clerk (new) and 3 more: deployed Dec 4, rolled back Dec 5" */
  hitText(h: ObjectHit, r: DeploymentSummary): string {
    const more = h.count - h.objects.length;
    return h.objects.map((x) => { const k = splitKey(x.key); return `${k.type} ${k.name} (${x.does})`; }).join(', ') + (more ? ` and ${more.toLocaleString('en-US')} more` : '')
      + (r.deployedAt ? `: deployed ${when(r.deployedAt)}${r.rolledBackAt ? `, rolled back ${when(r.rolledBackAt)}` : ''}` : ': not deployed');
  }
  readonly filtered = this.list.rows;

  /** Where the deployments shown were made: anywhere, in the app, or by a pipeline. */
  readonly madeBy = signal<'' | 'app' | 'pipeline'>('');
  readonly anyPipeline = computed(() => this.rows().some((r) => !!r.pipeline));
  readonly exporting = signal(false);

  /** One .zip with the evidence of every deployment the list shows now. */
  async exportEvidence(): Promise<void> {
    this.exporting.set(true);
    try {
      const f = await this.api.evidenceOf(this.filtered().map((r) => r.id));
      saveBase64(f.name, f.base64);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not export the evidence.');
    } finally { this.exporting.set(false); }
  }

  readonly waiting = computed(() => this.rows().filter((r) => r.status === 'Waiting for approval')
    .sort((a, b) => (a.planned ?? '').localeCompare(b.planned ?? '')));
  readonly working = computed(() => this.rows().filter((r) => r.status === 'Deploying'));
  readonly thisMonth = computed(() => {
    // The month of whoever reads it, not of Greenwich.
    const now = new Date();
    return this.rows().filter((r) => { const d = new Date(r.deployedAt ?? NaN); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); });
  });
  readonly monthNote = computed(() => {
    const all = this.thisMonth();
    const back = all.filter((r) => r.rolledBackAt).length;
    const ok = all.filter((r) => r.status === 'Deployed and verified').length;
    const left = all.length - back;
    return !all.length ? 'None yet this month' : [left ? (ok === left ? (back ? `${ok} verified` : 'All verified') : `${ok} of ${left} verified`) : '', back ? `${back} rolled back since` : ''].filter(Boolean).join(', ');
  });
  readonly rolledBack = computed(() => this.rows().filter((r) => r.rolledBackAt)
    .sort((a, b) => b.rolledBackAt!.localeCompare(a.rolledBackAt!)));
  readonly tenants = computed(() => {
    const c = this.caps();
    return new Set([c?.tenants.source, c?.tenants.target, ...(c?.stages ?? []).map((s) => s.tenant)].filter(Boolean)).size;
  });

  readonly tenantPath = computed(() => {
    const c = this.caps();
    return c?.stages?.length ? c.stages.map((s) => s.tenant || s.name).join(', then ') : c?.tenants.target;
  });

  kindOf(r: { stage?: string; target: string }): string { return stageKind(this.caps(), r.stage, r.target); }

  /** One line on who did what last. */
  readonly anyDeletes = computed(() => this.rows().some((r) => !!r.deletes));
  /** "2 new, 1 changed, 1 deleted" */
  counts(r: DeploymentSummary): string {
    return `${r.adds} new, ${r.modifies} changed${r.deletes ? `, ${r.deletes} deleted` : ''}`;
  }
  about(r: DeploymentSummary): string {
    if (r.busy) return r.doing || 'Working...';
    if (r.held) return r.held;
    if (r.waiting) return r.waiting.message;
    if (r.rolledBackAt) return `Rolled back by ${r.rolledBackBy}`;
    if (r.deployedAt) return `Deployed by ${r.deployedBy}`;
    if (r.problems) return `${r.problems} thing${r.problems === 1 ? '' : 's'} to fix in the plan`;
    if (r.approvedBy?.length) return `Approved by ${r.approvedBy.join(', ')}`;
    return `Planned by ${r.author}`;
  }

  ago(iso?: string): string {
    const h = iso ? Math.floor((Date.now() - Date.parse(iso)) / 3_600_000) : NaN;
    if (isNaN(h)) return '';
    return h < 1 ? 'less than 1 hour' : h < 48 ? `${h} ${plural('hour', h)}` : `${Math.floor(h / 24)} days`;
  }

  /** The sandbox and each stage after it, with what the last comparison counted. */
  readonly path = computed(() => {
    const c = this.caps();
    if (!c) return [];
    const scan = this.scan();
    const differ = scan ? scan.objects.filter((o) => o.status !== 'same').length : 0;
    const stages = c.stages?.length ? c.stages : [{ name: 'target', tenant: c.tenants.target, requiresPrevious: false }];
    return [
      { kind: 'sandbox', label: 'Sandbox', tenant: c.tenants.source, count: scan && scan.source === c.tenants.source ? scan.objects.length : null, word: 'objects' },
      ...stages.map((s) => ({
        kind: stageKind(c, s.name, s.tenant ?? ''), label: s.name === 'target' ? 'Target' : s.name, tenant: s.tenant,
        count: scan && scan.target === s.tenant ? differ : null, word: 'differ from the sandbox',
      })),
    ];
  });

  /** What someone should look at next, only ever from the deployments and tenant checks shown on this page. */
  readonly attention = computed(() => {
    const out: { icon: string; tone: string; title: string; text: string; link?: string; id?: string; go?: string; page?: string }[] = [];
    const w = this.waiting();
    if (w.length) out.push({ icon: 'person', tone: 'warn', title: w.length === 1 ? '1 deployment waits for an approver' : `${w.length} deployments wait for an approver`,
      text: `${w.slice(0, 3).map((r) => r.ticket || r.id).join(', ')}${w.length > 3 ? ' and more' : ''}`, ...(this.frame.toApprove() ? { link: 'Open Approvals', page: '/approvals' } : { link: 'Open the oldest', id: w[0].id }) });
    for (const r of this.rows().filter((x) => x.held)) out.push({ icon: 'pause', tone: 'warn', title: `${r.ticket || r.id} is held`, text: r.held!.replace(/^Held: /, ''), link: 'Open it', id: r.id });
    for (const r of this.rows().filter((x) => !x.busy && (x.tone === 'bad' || x.status === 'Deployed, not verified')).slice(0, 5)) {
      out.push({ icon: 'alert', tone: 'bad', title: `${r.title || r.ticket || r.id}`, text: r.problems && !r.deployedAt ? `${r.status}. ${this.about(r)}.` : `${r.status}.`, link: 'Open it', id: r.id });
    }
    for (const d of this.drift().filter((x) => x.count && !x.latest?.accepted)) {
      out.push({ icon: d.onlyDeployments ? 'alert' : 'clock', tone: d.onlyDeployments ? 'bad' : 'info', title: d.onlyDeployments ? `${d.tenant || d.stage} was changed by hand, against the rule` : `${d.tenant || d.stage} changed outside the app`,
        text: `${d.count} ${plural('object', d.count)} changed since ${when(d.latest?.baselineAt)}.`, link: 'See what changed', go: d.stage });
    }
    return out;
  });

  openDrift(stage: string): void {
    this.driftOpen.set(stage);
    setTimeout(() => document.getElementById('drift')?.scrollIntoView({ block: 'start' }));
  }

  private readonly fresh = keepFresh(async () => {
    if (this.loading() || this.error()) return;
    const rows = await this.api.list(true);
    if (JSON.stringify(rows) !== JSON.stringify(this.rows())) this.rows.set(rows);
  });

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [rows] = await Promise.all([this.api.list(), this.frame.load()]);
      this.rows.set(rows);
      // The list shows without these.
      this.drift.set(await this.api.drift().catch(() => []));
      // A check still running, started here or by somebody else: its result comes in without loading the page again.
      for (const d of this.drift()) if (d.running && !this.driftBusy()) { const job = await this.api.kept(`drift.${d.stage}`); if (job?.status === 'running') void this.checkDrift(d.stage, job); }
      this.digest.set(await this.api.digest().catch(() => null));
      this.scan.set(await this.api.scan().catch(() => null));
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not load deployments.');
    } finally {
      this.loading.set(false);
    }
  }
}
