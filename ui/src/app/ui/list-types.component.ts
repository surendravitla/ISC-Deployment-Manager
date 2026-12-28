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
          <button type="button" [attr.aria-pressed]="list().chosenType() === t.label" [title]="explain()(t.label)" (click)="list().choose(t.label)">{{ t.label }} <span>{{ t.count.toLocaleString('en-US') }}</span></button>
        }
      </div>
      @if (explain()(list().chosenType()); as text) { <p class="means" role="status"><strong>{{ list().chosenType() }}:</strong> {{ text }}</p> }
    }`,
  styles: `
    .types { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); gap: 8px; padding: 14px var(--list-edge, 20px); border-bottom: 1px solid var(--line); }
    @media (max-width: 640px) { .types { grid-template-columns: 1fr 1fr; } }
    .means { margin: 0; padding: 12px var(--list-edge, 20px); border-bottom: 1px solid var(--line); background: var(--blue-soft); color: var(--blue-dark); }
    button { font: 600 13px/18px var(--font); color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 0 12px; min-height: 44px; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 8px; text-align: left; min-width: 0; }
    button span { color: var(--quiet); font-weight: 500; font-variant-numeric: tabular-nums; }
    button:hover { border-color: var(--blue); }
    button[aria-pressed='true'] { background: var(--blue-soft); border-color: var(--blue); color: var(--blue-dark); }
    button[aria-pressed='true'] span { color: inherit; }`,
})
export class ListTypesComponent {
  readonly list = input.required<ListView<any>>();
  readonly label = input('');
  readonly all = input('All types');
  /** What a type or status means, shown to whoever points at it or chooses it. */
  readonly explain = input<(label: string) => string>(() => '');
}
