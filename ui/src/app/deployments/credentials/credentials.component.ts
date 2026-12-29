import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FrameService } from '../../frame.service';
import { IconComponent } from '../../ui/icon.component';
import { ListTypesComponent } from '../../ui/list-types.component';
import { ListView } from '../../ui/list-view';
import { PagerComponent } from '../../ui/pager.component';
import { DeploymentsApiService } from '../deployments-api.service';
import { CredentialFound, CredentialPlace, CredentialRequest, JobRecord } from '../deployments.models';
import { when } from '../deployments.utils';
import { PlainPipe } from '../plain.pipe';

/** One token or password that many workflows and sources use, replaced everywhere after an approval. */
@Component({
  selector: 'app-credentials',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, ListTypesComponent, PagerComponent, PlainPipe],
  templateUrl: './credentials.component.html',
  styleUrl: './credentials.component.scss',
})
export class CredentialsComponent implements OnInit, OnDestroy {
  private readonly api = inject(DeploymentsApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly frame = inject(FrameService);
  readonly when = when;

  readonly loading = signal(true);
  readonly on = signal(true);
  readonly error = signal<string | null>(null);
  readonly busy = signal('');
  /** Every connected tenant: those of the deployment path, the sandbox and the one people sign in with. */
  readonly tenants = signal<{ name: string; tenant: string | null }[]>([]);
  readonly requests = signal<CredentialRequest[]>([]);
  readonly open = signal<CredentialRequest | null>(null);

  // Finding it
  readonly stage = signal('');
  readonly query = signal('');
  readonly found = signal<CredentialFound | null>(null);
  readonly chosen = signal<Set<string>>(new Set());
  readonly ticket = signal('');
  readonly title = signal('');
  // The approval and the new value
  readonly comment = signal('');
  readonly value = signal('');
  readonly again = signal('');
  readonly firstOnly = signal(true);

  readonly list = new ListView(() => this.found()?.places ?? [], (p) => `${p.name} ${p.where} ${p.account} ${p.address}`, (p) => (p.how === 'parameter' ? 'Parameter' : p.how === 'step' ? 'Workflow' : 'Source'));
  readonly shown = this.list.rows;
  readonly picked = computed(() => (this.found()?.places ?? []).filter((p) => this.chosen().has(p.id)));
  readonly moves = computed(() => this.picked().filter((p) => p.how === 'step' && !p.byHand).length);
  readonly byHand = computed(() => this.picked().filter((p) => p.byHand).length);
  /** What the page is at: 1 find, 2 choose, 3 approve, 4 replace. */
  readonly at = computed(() => { const r = this.open(); return !r ? (this.found() ? 2 : 1) : r.status === 'Waiting for approval' || r.status === 'Rejected' || r.status === 'Withdrawn' ? 3 : 4; });
  readonly left = computed(() => (this.open()?.places ?? []).filter((p) => !p.byHand && !this.open()!.results[p.id]?.ok));
  readonly handLeft = computed(() => (this.open()?.places ?? []).filter((p) => p.byHand && !this.open()!.results[p.id]?.ok));
  readonly undoable = computed(() => (this.open()?.places ?? []).filter((p) => p.how === 'step' && !p.byHand && this.open()!.results[p.id]?.ok).length);
  private stopped = false;

  ngOnInit(): void { this.route.queryParamMap.subscribe((q) => { void this.load(q.get('id') ?? ''); }); }
  ngOnDestroy(): void { this.stopped = true; this.forget(); }

  /** The new value never stays on the page. */
  forget(): void { this.value.set(''); this.again.set(''); }

  async load(id = this.open()?.id ?? ''): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [l] = await Promise.all([this.api.credentials(), this.frame.load()]);
      this.on.set(l.on);
      this.tenants.set(l.tenants ?? l.stages.map((name) => ({ name, tenant: null })));
      if (!this.stage()) this.stage.set(l.stages[l.stages.length - 1] ?? '');
      this.requests.set(l.requests);
      const r = id ? l.requests.find((x) => x.id === id) ?? null : null;
      if (id && !r) this.error.set(`There is no request ${id}.`);
      this.open.set(r);
      if (!id && !this.found()) void this.lookAgain();
      if (r && r.stage !== 'sandbox') this.frame.showTarget(r.stage, r.tenant); else this.frame.showSource();
    } catch (e) { this.error.set(this.text(e)); } finally { this.loading.set(false); }
  }

  private async lookAgain(): Promise<void> {
    const job = await this.api.kept('credential');
    if (!job || this.busy() || this.open()) return;
    if (job.status === 'failed' || job.status === 'waiting') return this.api.forget('credential');
    await this.look(async () => job, false);
    const f = this.found();
    if (f) { this.query.set(f.query); const at = this.tenants().find((t) => t.tenant === f.tenant); if (at) this.stage.set(at.name); else { this.found.set(null); return; } if (!f.query) this.chosen.set(new Set()); }
  }

  async search(readable = false): Promise<void> {
    if (readable) this.query.set('');
    this.found.set(null);
    await this.look(async () => this.api.keep('credential', await this.api.findCredential(this.stage(), readable ? '' : this.query().trim())), readable);
  }

  /** Follows a search to its end, also one that was started before the page was left. */
  private async look(start: () => Promise<JobRecord>, readable: boolean): Promise<void> {
    await this.run('Searching', start, (job) => {
      const f = job.result as unknown as CredentialFound;
      this.found.set(f);
      // What is switched off, or belongs to more than one account, is for a person to tick.
      const accounts = new Set(f.places.map((p) => p.account).filter(Boolean));
      this.chosen.set(new Set(f.places.filter((p) => p.enabled !== false && accounts.size < 2 && !readable).map((p) => p.id)));
    });
  }

  toggle(id: string, on: boolean): void { this.chosen.update((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; }); }
  allShown(): boolean { return this.shown().length > 0 && this.shown().every((p) => this.chosen().has(p.id)); }
  toggleAll(): void { const on = !this.allShown(); for (const p of this.shown()) this.toggle(p.id, on); }

  async ask(): Promise<void> {
    await this.act('Asking for approval', async () => {
      const r = await this.api.askCredential({ stage: this.stage(), query: this.found()!.query, ticket: this.ticket().trim(), title: this.title().trim(), places: [...this.chosen()] });
      this.found.set(null); this.api.forget('credential'); this.ticket.set(''); this.title.set('');
      await this.router.navigate([], { queryParams: { id: r.id } });
    });
  }

  async decide(decision: 'approve' | 'reject'): Promise<void> {
    if (decision === 'reject' && !this.comment().trim()) { this.error.set('Say why you are rejecting it.'); return; }
    await this.act('Saving', async () => { this.open.set(await this.api.decideCredential(this.open()!.id, decision, this.comment().trim())); this.comment.set(''); void this.frame.countApprovals(); });
  }

  async withdraw(): Promise<void> { await this.act('Withdrawing', async () => { this.open.set(await this.api.withdrawCredential(this.open()!.id)); }); }

  async replace(): Promise<void> {
    if (this.value() !== this.again()) { this.error.set('The two are not the same. Type the new one twice.'); return; }
    const first = this.firstOnly() && this.left().length > 1 && !this.left().some((p) => this.open()!.results[p.id]);
    const only = first ? [this.left()[0].id] : [];
    const value = this.value();
    this.forget();
    await this.run('Replacing', () => this.api.replaceCredential(this.open()!.id, value, only), () => { if (first) this.firstOnly.set(false); });
    await this.load();
  }

  async check(): Promise<void> { await this.run('Looking', () => this.api.checkCredential(this.open()!.id)); await this.load(); }
  async undo(): Promise<void> { await this.run('Putting back', () => this.api.undoCredential(this.open()!.id)); await this.load(); }

  how(p: CredentialPlace): string { return p.how === 'parameter' ? 'Parameter Storage' : p.how === 'step' ? 'In the workflow' : 'In the source'; }
  /** In words that say what it means for the secret. */
  statusText(status: string): string { return status === 'Put back' ? 'Undone, old secret in use' : status; }
  kind(p: CredentialPlace): string { return p.how === 'parameter' ? `Parameter, used by ${p.usedBy?.length ?? 0} workflow${p.usedBy?.length === 1 ? '' : 's'}` : p.how === 'step' ? `Workflow, ${p.enabled ? 'on' : 'off'}` : 'Source'; }
  linkOf(r: CredentialRequest, p: CredentialPlace): string { return p.how === 'step' ? `${r.link}/ui/wf/edit/${p.objectId}` : p.how === 'source' ? `${r.link}/ui/a/admin/connections/sources` : `${r.link}/ui/parameter-storage/admin`; }
  tone(r: CredentialRequest): string { return r.status === 'Replaced' ? 'ok' : r.status === 'Rejected' || r.status === 'Partly replaced' ? 'bad' : r.status === 'Waiting for approval' || r.status === 'Approved' ? 'warn' : ''; }

  private text(e: unknown): string { return e instanceof Error ? e.message : 'That did not work. Try again.'; }
  private async act(what: string, f: () => Promise<void>): Promise<void> {
    this.error.set(null);
    this.busy.set(`${what}...`);
    try { await f(); } catch (e) { this.error.set(this.text(e)); } finally { this.busy.set(''); }
  }
  private async run(what: string, start: () => Promise<JobRecord>, done: (j: JobRecord) => void = () => undefined): Promise<void> {
    await this.act(what, async () => {
      let job = await start();
      while (job.status === 'running') {
        if (this.stopped) return;
        this.busy.set(job.slow ? `${job.slow.tenant} asked the app to slow down. It carries on automatically.` : `${job.step}...`);
        await new Promise((r) => setTimeout(r, 700));
        job = await this.api.job(job.id);
      }
      if (job.status === 'failed' || job.status === 'waiting') throw new Error(job.error ?? job.wait?.message ?? 'That did not work.');
      done(job);
    });
  }
}
