import { keepFresh } from '../keep-fresh';
import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FrameService } from '../../frame.service';
import { IconComponent } from '../../ui/icon.component';
import { ListTypesComponent } from '../../ui/list-types.component';
import { ListView } from '../../ui/list-view';
import { TextDiffComponent } from '../../ui/text-diff.component';
import { PagerComponent } from '../../ui/pager.component';
import { DeploymentsApiService } from '../deployments-api.service';
import { ObjectVersion, TenantComparison } from '../deployments.models';
import { typeLabel, when } from '../deployments.utils';

interface Row { key: string; type: string; name: string; how: 'left' | 'right' | 'changed' }

/** Two tenants side by side, and the earlier versions of one object. Nothing here writes to a tenant. */
@Component({
  selector: 'app-compare',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, ListTypesComponent, PagerComponent, TextDiffComponent],
  templateUrl: './compare.component.html',
  styleUrl: './compare.component.scss',
})
export class CompareComponent implements OnInit {
  private readonly api = inject(DeploymentsApiService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly frame = inject(FrameService);
  readonly when = when;
  readonly typeLabel = typeLabel;

  readonly error = signal('');
  readonly busy = signal('');
  /** The tenants have been read: before that nobody knows how many there are. */
  readonly read = signal(false);
  readonly tenants = signal<{ prefix: string; tenant: string }[]>([]);
  readonly left = signal('');
  readonly right = signal('');
  readonly result = signal<TenantComparison | null>(null);
  readonly openRow = signal('');
  readonly show = signal<'' | Row['how']>('');

  readonly rows = computed<Row[]>(() => {
    const r = this.result();
    if (!r) return [];
    const of = (keys: string[], how: Row['how']) => keys.map((key) => ({ key, how, type: key.split('::')[0], name: key.split('::').slice(1).join('::') }));
    return [...of(Object.keys(r.changed), 'changed'), ...of(r.onlyLeft, 'left'), ...of(r.onlyRight, 'right')];
  });
  readonly list = new ListView<Row>(() => this.rows().filter((r) => !this.show() || r.how === this.show()), (r) => r.name, (r) => typeLabel(r.type));

  // Earlier versions
  private readonly allTypes = ['ROLE', 'ACCESS_PROFILE', 'APPLICATION', 'WORKFLOW', 'TRANSFORM', 'IDENTITY_PROFILE', 'LIFECYCLE_STATE', 'FORM_DEFINITION', 'GOVERNANCE_GROUP', 'SOD_POLICY', 'CONNECTOR_RULE', 'NOTIFICATION_TEMPLATE', 'PASSWORD_POLICY', 'SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION', 'SOURCE'];
  /** The kinds the app has versions of come first, with how many objects. */
  readonly types = computed(() => {
    const n = new Map<string, number>();
    for (const k of this.known()) n.set(k.split('::')[0], (n.get(k.split('::')[0]) ?? 0) + 1);
    const all = this.typed() ? [...new Set([...n.keys(), ...this.allTypes, this.type()])] : [...n.keys()];
    return all.map((type) => ({ type, count: n.get(type) ?? 0 })).sort((a, b) => typeLabel(a.type).localeCompare(typeLabel(b.type)));
  });
  readonly stages = computed(() => this.frame.caps()?.stages ?? []);
  readonly stage = signal('');
  readonly type = signal('ROLE');
  readonly name = signal('');
  readonly known = signal<string[]>([]);
  /** The name is typed instead of chosen: an object no deployment changed. */
  readonly typed = signal(false);
  readonly narrow = signal('');
  readonly allNames = computed(() => this.known().filter((k) => k.startsWith(`${this.type()}::`)).map((k) => k.slice(this.type().length + 2)));
  readonly names = computed(() => this.allNames().filter((n) => n.toLowerCase().includes(this.narrow().trim().toLowerCase())));
  readonly versions = signal<{ tenant: string; key: string; versions: ObjectVersion[]; cannot: string | null } | null>(null);
  readonly planning = signal<ObjectVersion | null>(null);
  readonly ticket = signal('');

  constructor() {
    // One the app made by itself meanwhile, unless somebody is reading a difference.
    keepFresh(async () => {
      const was = this.result();
      if (!was || this.busy() || this.openRow()) return;
      const at = (await this.api.compared()).tenants;
      if (at && at > was.at && this.result() === was && !this.busy() && !this.openRow()) this.result.set(await this.api.comparison());
    }, 60_000);
  }

  async ngOnInit(): Promise<void> {
    try {
      // The names of every object the app has a copy of take longer: the two tenants don't wait for them.
      const names = this.readNames(), [tenants, last] = await Promise.all([this.api.tenantsToCompare(), this.api.comparison()]);
      this.tenants.set(tenants); this.read.set(true);
      this.left.set(tenants[0]?.prefix ?? ''); this.right.set(tenants[1]?.prefix ?? '');
      this.result.set(last);
      await names;
    } catch (e) { this.error.set((e as Error).message); }
    const key = this.route.snapshot.queryParamMap.get('object');
    if (key?.includes('::')) { this.typed.set(!this.known().includes(key)); this.type.set(key.split('::')[0]); this.name.set(key.split('::').slice(1).join('::')); await this.find(); }
  }

  private async readNames(): Promise<void> {
    this.known.set(await this.api.versionNames(this.stage()).catch(() => []));
    if (!this.known().length) this.typed.set(true); else this.chooseType(this.types().find((t) => t.type === 'ROLE')?.type ?? this.types()[0].type);
  }

  async chooseStage(stage: string): Promise<void> { this.stage.set(stage); this.typed.set(false); await this.readNames(); }

  chooseType(type: string): void { this.type.set(type); this.narrow.set(''); this.chooseName(''); }

  chooseName(name: string): void { this.versions.set(null); this.name.set(name); }

  search(text: string): void { this.narrow.set(text); if (!this.names().includes(this.name())) this.chooseName(this.names().length === 1 ? this.names()[0] : ''); }

  byHand(typed: boolean): void { this.typed.set(typed); if (!typed) this.chooseType(this.types()[0].type); else this.chooseName(''); }

  async compare(): Promise<void> {
    await this.doing('Reading both tenants. On a large tenant this takes a few minutes.', async () => {
      const job = await this.api.startComparison(this.left(), this.right());
      const end = await this.api.waitForJob(job.id, (j) => this.busy.set(j.step || 'Working'));
      if (end.status !== 'succeeded') throw new Error(end.error || 'The comparison failed.');
      this.result.set(await this.api.comparison());
      this.show.set(''); this.list.choose('');
    });
  }

  csv(): void {
    const r = this.result()!;
    const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const lines = [['Kind', 'Name', 'Result', 'Field', r.left, r.right], ...this.rows().flatMap((x) => (x.how === 'changed' ? r.changed[x.key].map((c) => [typeLabel(x.type), x.name, 'Different', c.path, c.left, c.right])
      : [[typeLabel(x.type), x.name, `Only in ${x.how === 'left' ? r.left : r.right}`, '', '', '']]))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`\ufeff${lines.map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`], { type: 'text/csv' }));
    a.download = `compare-${r.left}-${r.right}-${r.at.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async find(): Promise<void> {
    const key = `${this.type()}::${this.name().trim()}`;
    this.planning.set(null);
    await this.doing('Looking through the deployments', async () => this.versions.set({ key, ...(await this.api.versions(key, this.stage())) }));
  }

  async plan(): Promise<void> {
    const v = this.planning()!, found = this.versions()!;
    await this.doing('Starting the plan', async () => {
      const r = await this.api.create({ ticket: this.ticket().trim(), title: `${found.key.split('::').slice(1).join('::')} as of ${v.at.slice(0, 10)}`, keys: [found.key], canaries: [], stage: this.stage() || undefined, restore: { run: v.run, side: v.side } });
      await this.router.navigate(['/deployment'], { queryParams: { id: (r as unknown as { deploymentId: string }).deploymentId } });
    });
  }

  private async doing(what: string, work: () => Promise<void>): Promise<void> {
    this.error.set(''); this.busy.set(what);
    try { await work(); } catch (e) { this.error.set((e as Error).message); } finally { this.busy.set(''); }
  }
}
