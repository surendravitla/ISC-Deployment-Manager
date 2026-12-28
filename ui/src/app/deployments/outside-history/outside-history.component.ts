import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IconComponent } from '../../ui/icon.component';
import { ListTypesComponent } from '../../ui/list-types.component';
import { ListView } from '../../ui/list-view';
import { PagerComponent } from '../../ui/pager.component';
import { DeploymentsApiService } from '../deployments-api.service';
import { OutsideChange } from '../deployments.models';
import { saveBase64, splitKey, when } from '../deployments.utils';

const PERIODS = [7, 30, 90, 365, 0];
/** A cell that starts like a formula gets a quote in front, so that Excel shows it and doesn't run it. */
const cell = (v: string) => { const t = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; return /[",\r\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

/** The history of changes made outside the app, for a period, to read or to take into a review. */
@Component({
  selector: 'app-outside-history',
  imports: [FormsModule, IconComponent, ListTypesComponent, PagerComponent],
  templateUrl: './outside-history.component.html',
  styles: `.bar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; padding: 12px 20px; } .bar .field { flex: 1 1 180px; }`,
})
export class OutsideHistoryComponent implements OnInit {
  private readonly api = inject(DeploymentsApiService);
  readonly periods = PERIODS;
  readonly days = signal(7);
  readonly all = signal<OutsideChange[] | null>(null);
  readonly keptDays = signal(365);
  readonly everyHours = signal(0);
  readonly error = signal('');
  readonly splitKey = splitKey;
  readonly when = when;

  readonly inPeriod = computed(() => {
    const from = this.days() ? Date.now() - this.days() * 24 * 3600_000 : 0;
    // One found earlier and still so belongs in it as well.
    return (this.all() ?? []).filter((x) => Date.parse(x.foundAt) >= from || !x.end || (x.endAt && Date.parse(x.endAt) >= from));
  });
  readonly list = new ListView<OutsideChange>(() => this.inPeriod(), (x) => `${splitKey(x.key).name} ${x.tenant} ${x.change} ${x.fields.join(' ')} ${this.end(x)} ${this.who(x)}`, (x) => splitKey(x.key).type);

  async ngOnInit(): Promise<void> {
    try {
      const r = await this.api.outsideHistory();
      this.all.set(r.changes); this.keptDays.set(r.keptDays); this.everyHours.set(r.everyHours);
    } catch (e) { this.error.set(e instanceof Error ? e.message : 'The history could not be read.'); }
  }

  period(d: number): string { return d ? (d === 365 ? 'Last year' : `Last ${d} days`) : 'Everything kept'; }
  word(x: OutsideChange): string { return { added: 'Added', deleted: 'Deleted', changed: 'Changed' }[x.change]; }
  /** "System" is SailPoint's own word where a change came through an import. */
  who(x: OutsideChange): string {
    if (!x.who) return "SailPoint's audit wasn't read";
    const names = [...new Set(x.who.map((w) => (w.actor === 'System' ? "SailPoint's import, no person named" : w.actor)).filter(Boolean))];
    return names.join(', ') || "SailPoint's audit names nobody";
  }
  end(x: OutsideChange): string {
    return x.end === 'accepted' ? `Accepted by ${x.by ?? 'somebody'}` : x.end === 'deployment' ? 'A deployment has written it since' : x.end === 'undone' ? 'Undone, or changed again' : 'Still so at the last check';
  }

  download(): void {
    const iso = (t: string | null) => (t ? t.slice(0, 16).replace('T', ' ') : '');
    const rows = [['Tenant', 'Stage', 'Type', 'Object', 'Change', 'Fields', 'Happened after (UTC)', 'Found (UTC)', 'By, in SailPoint\'s audit', 'Audit events (UTC)', 'Now', 'Since (UTC)'],
      ...this.list.rows().map((x) => [x.tenant, x.stage, splitKey(x.key).type, splitKey(x.key).name, this.word(x), x.fields.join(', '), iso(x.after), iso(x.foundAt), this.who(x), (x.who ?? []).map((w) => `${iso(w.at)} ${w.action} ${w.actor}`).join('; '), this.end(x), iso(x.endAt)])];
    const bytes = new TextEncoder().encode(`\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`);
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    saveBase64(`changes-outside-the-app-${new Date().toISOString().slice(0, 10)}.csv`, btoa(s), 'text/csv');
  }
}
