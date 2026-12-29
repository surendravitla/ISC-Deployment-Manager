import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FrameService } from '../../frame.service';
import { IconComponent } from '../../ui/icon.component';
import { ListTypesComponent } from '../../ui/list-types.component';
import { ListView } from '../../ui/list-view';
import { PagerComponent } from '../../ui/pager.component';
import { DeploymentsApiService } from '../deployments-api.service';
import { ObjectVersion, TenantComparison } from '../deployments.models';
import { typeLabel, when } from '../deployments.utils';

interface Row { key: string; type: string; name: string; how: 'left' | 'right' | 'changed' }

/** Two tenants side by side, and the earlier versions of one object. Nothing here writes to a tenant. */
@Component({
  selector: 'app-compare',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, ListTypesComponent, PagerComponent],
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
  readonly types = ['ROLE', 'ACCESS_PROFILE', 'WORKFLOW', 'TRANSFORM', 'IDENTITY_PROFILE', 'LIFECYCLE_STATE', 'FORM_DEFINITION', 'GOVERNANCE_GROUP', 'SOD_POLICY', 'CONNECTOR_RULE', 'NOTIFICATION_TEMPLATE', 'PASSWORD_POLICY', 'SERVICE_DESK_INTEGRATION', 'TRIGGER_SUBSCRIPTION', 'SOURCE'];
  readonly stages = computed(() => this.frame.caps()?.stages ?? []);
  readonly stage = signal('');
  readonly type = signal('ROLE');
  readonly name = signal('');
  readonly known = signal<string[]>([]);
  readonly names = computed(() => this.known().filter((k) => k.startsWith(`${this.type()}::`)).map((k) => k.slice(this.type().length + 2)).slice(0, 500));
  readonly versions = signal<{ tenant: string; key: string; versions: ObjectVersion[]; cannot: string | null } | null>(null);
  readonly planning = signal<ObjectVersion | null>(null);
  readonly ticket = signal('');

  async ngOnInit(): Promise<void> {
    try {
      const [tenants, last, scan] = await Promise.all([this.api.tenantsToCompare(), this.api.comparison(), this.api.scan().catch(() => null)]);
      this.tenants.set(tenants);
      this.left.set(tenants[0]?.prefix ?? ''); this.right.set(tenants[1]?.prefix ?? '');
      this.result.set(last);
      this.known.set((scan?.objects ?? []).map((x) => x.key));
    } catch (e) { this.error.set((e as Error).message); }
    const key = this.route.snapshot.queryParamMap.get('object');
    if (key?.includes('::')) { this.type.set(key.split('::')[0]); this.name.set(key.split('::').slice(1).join('::')); await this.find(); }
  }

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
