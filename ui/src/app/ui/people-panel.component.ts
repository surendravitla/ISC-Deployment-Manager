import { AfterViewInit, ChangeDetectionStrategy, Component, computed, ElementRef, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { PeopleGroup } from '../deployments/deployments.models';
import { splitKey } from '../deployments/deployments.utils';
import { IconComponent } from './icon.component';
import { ListView } from './list-view';
import { PagerComponent } from './pager.component';

interface Row { id: string; name: string; user?: string; email?: string; object: string }

/** The people behind the numbers of a plan, in a panel at the side: one object or all, one thing that happens to them, 20 a page. */
@Component({
  selector: 'app-people-panel',
  imports: [DecimalPipe, IconComponent, PagerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #box aria-labelledby="people-title" (close)="closed.emit()" (click)="beside($event)">
      <div class="inside">
        <header><h2 id="people-title">People affected</h2><button class="btn icon" type="button" aria-label="Close" (click)="box.close()"><app-icon name="x" /></button></header>
        @if (error()) { <p class="bad-text" role="alert">{{ error() }}</p> }
        @else if (!groups()) { <p role="status"><span class="spin"></span> Loading the names</p> }
        @else {
          <label class="field"><span>Object</span>
            <select (change)="pick($any($event.target).value)">
              @if (objects().length > 1) { <option value="" [selected]="!chosen()">All objects ({{ objects().length }})</option> }
              @for (o of objects(); track o.key) { <option [value]="o.key" [selected]="chosen() === o.key">{{ o.name }} ({{ o.type }})</option> }
            </select></label>
          <div class="kinds" role="group" aria-label="What happens to them">
            @for (k of kinds(); track k.what) { <button class="btn" type="button" [class.on]="k.what === kind()" [attr.aria-pressed]="k.what === kind()" (click)="turn(k.what)">{{ k.what }} ({{ k.total | number }})</button> }</div>
          <div class="tools"><label class="field"><span class="sr">Search people</span><input type="search" placeholder="Search by name, user name or email" [value]="list.query()" (input)="list.search($any($event.target).value)"></label>
            <button class="btn" type="button" (click)="csv()" [disabled]="!rows().length">Download as CSV</button></div>
          @if (looked(); as l) { <p class="quiet small">Found among {{ l.some | number }} of {{ l.all | number }} people, picked at random.</p> }
          @else if (rows().length < total()) { <p class="quiet small">{{ rows().length | number }} of {{ total() | number }} are listed.@if (query()) { The search under "Check it in SailPoint" finds all of them. }</p> }
          <div class="scroll" tabindex="0" role="region" aria-label="People"><table class="table"><thead><tr><th scope="col">Name</th><th scope="col">User name</th><th scope="col">Email</th>@if (!chosen()) { <th scope="col">Object</th> }</tr></thead>
            <tbody>@for (p of list.shown(); track p.object + p.id) { <tr><td class="break"><strong>{{ p.name }}</strong></td><td class="break">{{ p.user }}</td><td class="break">{{ p.email }}</td>@if (!chosen()) { <td class="break">{{ p.object }}</td> }</tr> } @empty { <tr><td colspan="4" class="quiet">{{ rows().length ? 'Nobody matches.' : 'The names were not read.' }}</td></tr> }</tbody></table>
            @if (query(); as q) {
              <details><summary>Check it in SailPoint</summary><p class="quiet small">Paste this into Search in SailPoint. It finds the same people, as long as nothing has changed since the plan.</p>
                <pre class="mono">{{ q }}</pre><button class="btn small" type="button" (click)="copy(q)">{{ copied() ? 'Copied' : 'Copy' }}</button></details>
            }</div>
          <app-pager [list]="list" label="people" />
        }
      </div>
    </dialog>`,
  styles: `:host { display: contents; } dialog { position: fixed; inset: 0 0 0 auto; width: min(680px, 100vw); max-width: none; height: 100dvh; max-height: none; margin: 0; padding: 0; border: 0; background: var(--surface); color: var(--ink); box-shadow: -8px 0 24px rgb(20 35 60 / .25); }
    dialog::backdrop { background: rgb(20 35 60 / .4); }
    .inside { --list-edge: 0px; box-sizing: border-box; height: 100%; display: flex; flex-direction: column; gap: 12px; padding: 16px 24px 8px; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 12px; } h2 { margin: 0; font-size: 20px; line-height: 28px; } p { margin: 0; }
    .icon { min-width: 44px; padding: 0; justify-content: center; } .field, .field select, .field input { width: 100%; max-width: none; margin: 0; box-sizing: border-box; }
    .kinds { display: flex; flex-wrap: wrap; gap: 8px; } .kinds .on { background: var(--head); border-color: var(--head); color: var(--on-head); }
    .tools { display: flex; gap: 12px; } .tools .field { flex: 1; min-width: 0; } .tools .btn { flex: none; }
    .scroll { flex: 1 1 0; min-height: 120px; overflow: auto; border-top: 1px solid var(--line); } thead th { position: sticky; top: 0; background: var(--shade); z-index: 1; } td, th { padding: 6px 12px; }
    details { margin: 12px 0; } pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 8px 0; padding: 10px 12px; background: var(--shade); border: 1px solid var(--line); border-radius: 4px; font-size: 13px; }
    @media (max-width: 600px) { .inside { padding: 12px 16px 4px; gap: 8px; } .tools { flex-wrap: wrap; } .tools .field { flex-basis: 100%; } td, th { padding: 6px 8px; } }`,
})
export class PeoplePanelComponent implements AfterViewInit {
  /** Null while they are read. */
  readonly groups = input.required<PeopleGroup[] | null>();
  readonly error = input('');
  /** The object to start with, or nothing for all of them, and what happens to the people. */
  readonly object = input('');
  readonly what = input('');
  readonly file = input('people');
  readonly closed = output<void>();
  readonly copied = signal(false);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  readonly objects = computed(() => [...new Set((this.groups() ?? []).map((g) => g.key))].map((key) => ({ key, ...splitKey(key) })));
  private readonly picked = linkedSignal(() => this.object());
  readonly chosen = computed(() => this.picked() || (this.objects().length === 1 ? this.objects()[0].key : ''));
  private readonly inIt = computed(() => (this.groups() ?? []).filter((g) => !this.chosen() || g.key === this.chosen()));
  /** People of several objects: each counts once. When not all are named, no fewer than the largest group. */
  private howMany(groups: PeopleGroup[]): number {
    if (groups.length < 2) return groups[0]?.total ?? 0;
    return Math.max(new Set(groups.flatMap((g) => g.people.map((p) => p.id))).size, ...groups.map((g) => g.total));
  }
  readonly kinds = computed(() => {
    const by = new Map<string, PeopleGroup[]>();
    for (const g of this.inIt()) by.set(g.what, [...(by.get(g.what) ?? []), g]);
    return [...by].map(([what, groups]) => ({ what, total: this.howMany(groups) }));
  });
  private readonly turned = linkedSignal(() => this.what());
  readonly kind = computed(() => (this.kinds().some((k) => k.what === this.turned()) ? this.turned() : this.kinds()[0]?.what ?? ''));
  private readonly shown = computed(() => this.inIt().filter((g) => g.what === this.kind()));
  readonly rows = computed<Row[]>(() => {
    const by = new Map<string, Row>();
    for (const g of this.shown()) for (const p of g.people) {
      const had = by.get(p.id), name = splitKey(g.key).name;
      if (!had) by.set(p.id, { ...p, object: name }); else if (!had.object.split(', ').includes(name)) had.object += `, ${name}`;
    }
    return [...by.values()];
  });
  readonly total = computed(() => this.howMany(this.shown()));
  readonly query = computed(() => (this.shown().length === 1 ? this.shown()[0].query ?? '' : ''));
  readonly looked = computed(() => (this.shown().length === 1 ? this.shown()[0].lookedAt : undefined));
  readonly list = new ListView<Row>(() => this.rows(), (p) => `${p.name} ${p.user ?? ''} ${p.email ?? ''}`, undefined, 20);

  ngAfterViewInit(): void { this.box().nativeElement.showModal(); }
  /** A press beside the panel closes it. No value is given back: false would stop the press from doing anything inside the panel. */
  beside(e: Event): void { const box = this.box().nativeElement; if (e.target === box) box.close(); }
  pick(key: string): void { this.picked.set(key); this.list.search(''); }
  turn(what: string): void { this.turned.set(what); this.list.search(''); }

  async copy(q: string): Promise<void> {
    try { await navigator.clipboard.writeText(q); this.copied.set(true); setTimeout(() => this.copied.set(false), 2000); } catch { /* a browser that forbids it: the text can be selected */ }
  }

  csv(): void {
    // A name that starts like a formula stays text in Excel.
    const cell = (v = '') => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const lines = [['Object', 'What happens', 'Name', 'User name', 'Email'], ...this.rows().map((p) => [p.object, this.kind(), p.name, p.user, p.email])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`\ufeff${lines.map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`], { type: 'text/csv' }));
    a.download = `${this.file()}-${this.chosen() ? splitKey(this.chosen()).name : 'all'}-${this.kind()}.csv`.replace(/[^A-Za-z0-9._-]+/g, '-');
    a.click();
    URL.revokeObjectURL(a.href);
  }
}
