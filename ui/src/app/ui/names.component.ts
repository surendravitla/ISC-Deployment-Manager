import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PlainPipe } from '../deployments/plain.pipe';
import { ListView } from './list-view';
import { PagerComponent } from './pager.component';

const FEW = 10;

/** Names of objects in a sentence. More than a few: how many there are, and the names on request, a page at a time. */
@Component({
  selector: 'app-names',
  imports: [PagerComponent, PlainPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (keys().length <= few) { {{ keys() | plain }} } @else {
      {{ count() }} objects
      <details><summary>Show the {{ count() }} names</summary>
        <ul>@for (k of list.shown(); track k) { <li>{{ k | plain }}</li> }</ul>
        <app-pager [list]="list" label="names" />
      </details>
    }`,
  styles: `:host { display: contents; } details { margin-top: 6px; } ul { margin: 8px 0; padding-left: 20px; } li { overflow-wrap: anywhere; }`,
})
export class NamesComponent {
  readonly keys = input.required<readonly string[]>();
  readonly few = FEW;
  readonly count = computed(() => this.keys().length.toLocaleString('en-US'));
  readonly list = new ListView<string>(() => this.keys(), (k) => k);
}
