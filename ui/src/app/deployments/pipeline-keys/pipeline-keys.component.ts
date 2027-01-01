import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IconComponent } from '../../ui/icon.component';
import { DeploymentsApiService } from '../deployments-api.service';
import { PipelineKey, Settings } from '../deployments.models';
import { when } from '../deployments.utils';

/** Settings, Pipelines: a key for each pipeline that shows its deployments here, and who its people are in SailPoint. */
@Component({
  selector: 'app-pipeline-keys',
  imports: [CommonModule, FormsModule, IconComponent],
  templateUrl: './pipeline-keys.component.html',
  styleUrl: '../deployment-settings/deployment-settings.component.scss',
})
export class PipelineKeysComponent implements OnInit {
  private readonly api = inject(DeploymentsApiService);
  readonly settings = input.required<Settings>();
  readonly canEdit = input(false);
  /** Switched on in the settings as they are saved, not only ticked. */
  readonly on = input(false);
  readonly changed = output<void>();

  readonly levels = computed(() => this.settings().people.levels.levels.length > 1);
  readonly when = when;
  readonly keys = signal<PipelineKey[]>([]);
  readonly name = signal('');
  readonly approve = signal(false);
  readonly made = signal<{ name: string; key: string; approve: boolean } | null>(null);
  readonly copied = signal(false);
  readonly removing = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly address = window.location.origin;

  ngOnInit(): void { if (this.canEdit()) void this.run(async () => this.keys.set(await this.api.pipelineKeys())); }

  private async run(what: () => Promise<void>): Promise<void> {
    this.busy.set(true); this.error.set('');
    try { await what(); } catch (e) { this.error.set((e as Error).message); } finally { this.busy.set(false); }
  }

  add(): void {
    void this.run(async () => {
      const name = this.name().trim(), approve = this.approve();
      const r = await this.api.addPipelineKey(name, approve);
      this.keys.set(r.keys); this.made.set({ name, key: r.key, approve }); this.copied.set(false); this.name.set(''); this.approve.set(false);
    });
  }
  setApprove(k: PipelineKey, approve: boolean): void { void this.run(async () => this.keys.set(await this.api.changePipelineKey(k.id, { approve }))); }
  setReviewed(k: PipelineKey, reviewed: boolean): void { void this.run(async () => this.keys.set(await this.api.changePipelineKey(k.id, { reviewed }))); }
  remove(k: PipelineKey): void { void this.run(async () => { this.keys.set(await this.api.changePipelineKey(k.id, { remove: true })); this.removing.set(''); }); }
  async copy(): Promise<void> {
    try { await navigator.clipboard.writeText(this.made()!.key); this.copied.set(true); } catch { this.error.set('The browser did not allow copying. Select the key and copy it.'); }
  }

  addPerson(): void { this.settings().extras.pipeline_people.push({ pipeline: '', person: '' }); this.changed.emit(); }
  removePerson(i: number): void { this.settings().extras.pipeline_people.splice(i, 1); this.changed.emit(); }
}
