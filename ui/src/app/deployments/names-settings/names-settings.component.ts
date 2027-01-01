import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IconComponent } from '../../ui/icon.component';
import { NamePairs, NamePreview, NameRule, Settings } from '../deployments.models';
import { DeploymentsApiService } from '../deployments-api.service';
import { typeLabel } from '../deployments.utils';

/** Kinds whose objects have a name people choose. Cloud rules keep theirs: with another name SailPoint has to review them again. */
const KINDS = ['SOURCE', 'TRANSFORM', 'CONNECTOR_RULE', 'IDENTITY_PROFILE', 'ROLE', 'ACCESS_PROFILE', 'APPLICATION', 'WORKFLOW', 'FORM_DEFINITION', 'GOVERNANCE_GROUP', 'SOD_POLICY', 'PASSWORD_POLICY', 'SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION', 'CUSTOM_CONNECTOR'];

/** Objects that have another name in a tenant: the rules, and the objects known by their ids. */
@Component({
  selector: 'app-names-settings',
  imports: [FormsModule, IconComponent],
  templateUrl: './names-settings.component.html',
  styleUrl: '../deployment-settings/deployment-settings.component.scss',
})
export class NamesSettingsComponent implements OnInit {
  private readonly api = inject(DeploymentsApiService);
  readonly settings = input.required<Settings>();
  readonly stages = input.required<string[]>();
  readonly canEdit = input(true);
  readonly changed = output<void>();
  readonly kinds = KINDS;
  readonly typeLabel = typeLabel;
  readonly editing = signal<number | null>(null);
  readonly preview = signal<NamePreview | null>(null);
  readonly pairs = signal<NamePairs[]>([]);
  readonly search = signal('');
  readonly error = signal('');
  readonly known = computed(() => this.pairs().reduce((n, p) => n + p.count, 0));
  readonly gone = computed(() => this.pairs().reduce((n, p) => n + (p.gone ?? 0), 0));
  private asked = 0;
  private timer?: ReturnType<typeof setTimeout>;

  ngOnInit(): void { void this.load(); }

  rules(): NameRule[] { return (this.settings().extras.object_names ??= []); }
  get on(): boolean { return !!this.settings().extras.features['object_names']; }
  set on(v: boolean) { this.settings().extras.features['object_names'] = v; this.changed.emit(); }
  named(r: NameRule): string { return this.stages().map((s) => r.names[s]).filter(Boolean).join(', ') || 'Not set'; }
  add(): void { this.rules().push({ type: 'SOURCE', from: '', names: {} }); this.edit(this.rules().length - 1); this.changed.emit(); }
  edit(i: number): void { this.editing.set(i); this.preview.set(null); this.look(this.rules()[i]); }
  remove(i: number): void { this.rules().splice(i, 1); this.editing.set(null); this.changed.emit(); }
  touched(r: NameRule): void { this.changed.emit(); this.look(r); }

  /** What the rule does to the objects of the last comparison, a moment after the last key. */
  private look(r: NameRule): void {
    clearTimeout(this.timer);
    const mine = ++this.asked;
    if (!r.from.trim() || !Object.values(r.names).some((x) => x?.trim())) { this.preview.set(null); return; }
    this.timer = setTimeout(async () => {
      const p = await this.api.previewName(r).catch(() => null);
      if (mine === this.asked) this.preview.set(p);
    }, 300);
  }

  async load(q = this.search()): Promise<void> {
    this.search.set(q);
    try { this.pairs.set(await this.api.namePairs(q)); this.error.set(''); } catch (e) { this.error.set(e instanceof Error ? e.message : 'The list could not be read.'); }
  }
  async forget(tenant: string, toId: string): Promise<void> {
    try { await this.api.forgetNamePair(tenant, toId); await this.load(); } catch (e) { this.error.set(e instanceof Error ? e.message : 'It could not be forgotten.'); }
  }
}
