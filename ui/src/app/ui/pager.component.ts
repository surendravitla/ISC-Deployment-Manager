import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { ListView } from './list-view';

/** Under a long list: which rows are shown, and the pages before and after. Not there when one page holds them all. */
@Component({
  selector: 'app-pager',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (list().pages() > 1) {
      <nav class="pager" [attr.aria-label]="'Pages: ' + label()">
        <span role="status">{{ range() }}</span>
        <button class="btn" type="button" (click)="list().page.set(0)" [disabled]="list().at() === 0">First</button>
        <button class="btn" type="button" (click)="list().page.set(list().at() - 1)" [disabled]="list().at() === 0">Previous</button>
        <span>Page {{ list().at() + 1 }} of {{ list().pages() }}</span>
        <button class="btn" type="button" (click)="list().page.set(list().at() + 1)" [disabled]="list().at() >= list().pages() - 1">Next</button>
        <button class="btn" type="button" (click)="list().page.set(list().pages() - 1)" [disabled]="list().at() >= list().pages() - 1">Last</button>
      </nav>
    }`,
  styles: `
    .pager { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px var(--list-edge, 20px); border-top: 1px solid var(--line); color: var(--quiet); font-size: 14px; }
    .pager span:first-child { margin-right: auto; }`,
})
export class PagerComponent {
  readonly list = input.required<ListView<any>>();
  readonly label = input('');
  readonly range = computed(() => {
    const l = this.list(), n = l.rows().length, from = l.at() * l.size;
    return `${(from + 1).toLocaleString('en-US')} to ${Math.min(n, from + l.size).toLocaleString('en-US')} of ${n.toLocaleString('en-US')}`;
  });
}
