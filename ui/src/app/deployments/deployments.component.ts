import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { RouterModule } from '@angular/router';
import { Capabilities, Digest, DriftStage, DeploymentSummary } from './deployments.models';
import { DeploymentsApiService } from './deployments-api.service';
import { saveBase64, splitKey, when } from './deployments.utils';

/** Deployments dashboard: every sandbox-to-production change with its status. */
@Component({
  selector: 'app-deployments',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, MatButtonModule, MatIconModule, MatProgressSpinnerModule],
  templateUrl: './deployments.component.html',
  styleUrl: './deployments.component.scss',
})
export class DeploymentsComponent implements OnInit {
  private readonly api = inject(DeploymentsApiService);

  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  /** Saves the problem report file. */
  async reportProblem(): Promise<void> {
    try {
      const f = await this.api.supportBundle();
      saveBase64(f.name, f.base64);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not make the problem report.');
    }
  }
  readonly rows = signal<DeploymentSummary[]>([]);
  readonly caps = signal<Capabilities | null>(null);
  readonly query = signal('');
  readonly drift = signal<DriftStage[]>([]);
  readonly digest = signal<Digest | null>(null);
  readonly driftOpen = signal<string | null>(null);
  readonly driftBusy = signal<string | null>(null);
  readonly driftError = signal<string | null>(null);
  readonly splitKey = splitKey;
  readonly when = when;

  changedList(d: DriftStage): [string, string[]][] {
    return Object.entries(d.latest?.changed ?? {});
  }

  async checkDrift(stage: string): Promise<void> {
    this.driftError.set(null);
    this.driftBusy.set(stage);
    try {
      const job = await this.api.checkDrift(stage);
      const done = await this.api.waitForJob(job.id, () => undefined);
      if (done.status === 'failed') throw new Error(done.error || 'The check failed.');
      this.drift.set(await this.api.drift());
    } catch (e) {
      this.driftError.set(e instanceof Error ? e.message : 'The check failed.');
    } finally {
      this.driftBusy.set(null);
    }
  }

  async acceptDrift(stage: string): Promise<void> {
    this.driftError.set(null);
    this.driftBusy.set(stage);
    try {
      await this.api.acceptDrift(stage);
      this.drift.set(await this.api.drift());
    } catch (e) {
      this.driftError.set(e instanceof Error ? e.message : 'Could not accept the changes.');
    } finally {
      this.driftBusy.set(null);
    }
  }
  readonly filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    if (!q) return this.rows();
    return this.rows().filter((r) =>
      [r.ticket, r.title, r.author, r.status].some((v) => (v || '').toLowerCase().includes(q)));
  });

  readonly waiting = computed(() => this.rows().filter((r) => r.status === 'Waiting for approval'));
  readonly deployed = computed(() => this.rows().filter((r) => r.status === 'Deployed and verified').length);
  readonly rolledBack = computed(() => this.rows().filter((r) => r.status === 'Rolled back').length);
  readonly needsAttention = computed(() =>
    this.rows().filter((r) => r.tone === 'bad' || r.status === 'Deployed, not verified').length);

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [rows, caps] = await Promise.all([this.api.list(), this.api.capabilities()]);
      this.rows.set(rows);
      this.caps.set(caps);
      // Optional parts: an older engine without them still shows the list.
      this.drift.set(await this.api.drift().catch(() => []));
      this.digest.set(await this.api.digest().catch(() => null));
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not load deployments.');
    } finally {
      this.loading.set(false);
    }
  }
}
