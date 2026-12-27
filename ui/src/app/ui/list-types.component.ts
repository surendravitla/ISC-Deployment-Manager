import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { ListView } from './list-view';

/** The types in a long list, each with its number: press one to see only that type. */
@Component({
  selector: 'app-list-types',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (list().types().length > 1) {
      <div class="types" role="group" [attr.aria-label]="'Show only: ' + label()">
        <button type="button" [attr.aria-pressed]="!list().chosenType()" (click)="list().choose('')">{{ all() }} <span>{{ list().foundCount().toLocaleString('en-US') }}</span></button>
        @for (t of list().types(); track t.label) {
          <button type="button" [attr.aria-pressed]="list().chosenType() === t.label" (click)="list().choose(t.label)">{{ t.label }} <span>{{ t.count.toLocaleString('en-US') }}</span></button>
        }
      </div>
    }`,
  styles: `
    .types { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 20px; border-bottom: 1px solid var(--line); }
    button { font: 600 13px/18px var(--font); color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: 999px; padding: 0 14px; min-height: 44px; cursor: pointer; }
    button span { color: var(--quiet); font-weight: 500; margin-left: 4px; }
    button:hover { border-color: var(--blue); }
    button[aria-pressed='true'] { background: var(--blue-soft); border-color: var(--blue); color: var(--blue-dark); }
    button[aria-pressed='true'] span { color: inherit; }`,
})
export class ListTypesComponent {
  readonly list = input.required<ListView<any>>();
  readonly label = input('');
  readonly all = input('All types');
}
