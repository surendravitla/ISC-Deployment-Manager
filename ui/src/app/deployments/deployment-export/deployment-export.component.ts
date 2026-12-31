import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { FrameService } from '../../frame.service';
import { PlainPipe } from '../plain.pipe';
import { IconComponent } from '../../ui/icon.component';
import { ListTypesComponent } from '../../ui/list-types.component';
import { ListView } from '../../ui/list-view';
import { PagerComponent } from '../../ui/pager.component';
import { splitKey, saveBase64 } from '../deployments.utils';
import { GitPreview, GitResult, JobRecord, ScanResult } from '../deployments.models';
import { DeploymentsApiService } from '../deployments-api.service';

/** Saves a tenant's configuration as files, with values per tenant as placeholders, and optionally pushes them. */
@Component({
  selector: 'app-deployment-export',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, ListTypesComponent, PagerComponent, PlainPipe],
  templateUrl: './deployment-export.component.html',
  styleUrl: './deployment-export.component.scss',
})
export class DeploymentExportComponent implements OnInit {
  private readonly api = inject(DeploymentsApiService);

  private readonly frame = inject(FrameService);
  readonly caps = this.frame.caps;
  readonly splitKey = splitKey;
  readonly scan = signal<ScanResult | null>(null);
  readonly side = signal('source');
  /** Every connected tenant: the sandbox and each stage of the deployment path. */
  readonly tenants = computed(() => {
    const c = this.caps();
    return [{ id: 'source', name: c?.tenants.source || 'The sandbox' }, ...(c?.stages ?? []).filter((s) => s.tenant).map((s) => ({ id: s.name, name: s.name === 'target' ? s.tenant! : `${s.tenant} (${s.name})` }))];
  });
  choose(id: string): void { this.side.set(id); if (id !== 'source') this.which.set('all'); }
  readonly which = signal<'changed' | 'all'>('changed');
  readonly busy = signal(false);
  readonly step = signal('');
  readonly error = signal<string | null>(null);
  readonly preview = signal<GitPreview | null>(null);
  readonly shown = signal(0);
  readonly list = new ListView(() => (this.preview()?.files ?? []).map((f, i) => ({ ...f, i })), (f) => f.path, (f) => splitKey(f.key).type);
  readonly file = computed(() => this.preview()?.files[this.shown()] ?? null);
  readonly branch = signal('');
  readonly remoteConfirmed = signal(false);
  readonly result = signal<GitResult | null>(null);
  readonly enabled = computed(() => !!this.caps()?.features?.['git_export']);
  readonly changedKeys = computed(() => (this.scan()?.objects ?? []).filter((o) => o.status !== 'same').map((o) => o.key));
  readonly blockedFiles = computed(() => new Set(this.blocking().map((f) => f.file)).size);
  readonly blocking = computed(() => (this.preview()?.findings ?? []).filter((f) => f.kind === 'sandbox value'));
  readonly blanked = computed(() => (this.preview()?.findings ?? []).filter((f) => f.kind === 'secret'));

  readonly since = computed(() => {
    const f = this.preview()?.files ?? [];
    const n = (x: string) => f.filter((y) => y.since === x).length;
    return f.some((x) => x.since) ? { new: n('new'), changed: n('changed'), same: n('same') } : null;
  });

  async download(): Promise<void> {
    const p = this.preview();
    if (!p) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const z = await this.api.gitZip(p.id);
      saveBase64(z.name, z.base64);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'The files could not be downloaded.');
    } finally {
      this.busy.set(false);
    }
  }

  async ngOnInit(): Promise<void> {
    try {
      await this.frame.load();
      this.scan.set(await this.api.scan());
      // Prepared, or still being prepared, before the page was left.
      const job = await this.api.kept('export');
      if (job) await this.follow(job, job.status !== 'running');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not load.');
    }
  }

  async makePreview(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.result.set(null);
    this.remoteConfirmed.set(false);
    try {
      const keys = this.which() === 'changed' ? this.changedKeys() : [];
      await this.follow(this.api.keep('export', await this.api.gitPreview(keys, this.side())));
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'The export could not be prepared.');
    } finally {
      this.busy.set(false);
    }
  }

  /** Follows the preparation to its end and shows the files. One from before that failed or is gone says nothing. */
  private async follow(job: JobRecord, before = false): Promise<void> {
    this.busy.set(true);
    try {
      const done = await this.api.waitForJob(job.id, (j) => this.step.set(j.step));
      if (done.status !== 'succeeded') throw new Error(done.error || 'The export could not be prepared.');
      const p = await this.api.preparedExport(String(done.result?.['id'] ?? ''));
      this.preview.set(p);
      this.branch.set(p.branch);
      this.shown.set(0);
      this.list.page.set(0);
    } catch (e) {
      this.api.forget('export');
      if (!before) throw e;
    } finally {
      this.busy.set(false);
      this.step.set('');
    }
  }

  async save(): Promise<void> {
    const p = this.preview();
    if (!p) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.result.set(await this.api.gitSave(p.id, this.remoteConfirmed() ? p.remote : '', this.branch().trim()));
      this.preview.set(null);
      this.api.forget('export');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'The export could not be saved.');
    } finally {
      this.busy.set(false);
    }
  }
}
