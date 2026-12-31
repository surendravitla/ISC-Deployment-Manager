import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { TextDiff } from '../../../../src/textdiff';

/** The lines of two long texts that differ, one under the other, so they can be read on a phone too. */
@Component({
  selector: 'app-text-diff',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (diff().note) { <p class="quiet">{{ diff().note }}</p> }
    @if (diff().lines.length) {
      <p class="key"><span class="was">- {{ left() }}</span> <span class="will">+ {{ right() }}</span></p>
      <div class="lines-of" role="group" [attr.aria-label]="'Lines that differ between ' + left() + ' and ' + right()">
        @for (l of diff().lines; track $index) {
          <div [class.gone]="l.op === '-'" [class.come]="l.op === '+'" [class.skip]="l.op === '~'"><span class="op" aria-hidden="true">{{ l.op === '~' || l.op === ' ' ? '' : l.op }}</span><span class="sr">{{ l.op === '-' ? left() + ': ' : l.op === '+' ? right() + ': ' : '' }}</span><span class="tx">{{ l.text }}</span></div>
        }
      </div>
      @if (diff().more) { <p class="quiet">And {{ diff().more!.toLocaleString('en-US') }} more lines.</p> }
    }`,
  styles: `
    .key { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 8px; }
    .lines-of { border: 1px solid var(--line); border-radius: 6px; overflow: hidden; font: 13px/20px var(--mono); }
    .lines-of > div { display: grid; grid-template-columns: 20px minmax(0, 1fr); padding: 1px 8px 1px 4px; } .tx { grid-column: 2; white-space: pre-wrap; overflow-wrap: anywhere; } .op { grid-column: 1; text-align: center; }
    .gone { background: var(--bad-soft); color: var(--bad-text); } .come { background: var(--ok-soft); color: var(--ok-text); } .skip { color: var(--quiet); background: var(--shade); font-family: inherit; }`,
})
export class TextDiffComponent {
  readonly diff = input.required<TextDiff>();
  readonly left = input.required<string>();
  readonly right = input.required<string>();
}
