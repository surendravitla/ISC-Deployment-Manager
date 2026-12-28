import { Component, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ListTypesComponent } from '../../ui/list-types.component';
import { ListView } from '../../ui/list-view';
import { PagerComponent } from '../../ui/pager.component';
import { splitKey } from '../deployments.utils';

interface Row { key: string; change: 'Deleted' | 'Changed' | 'New'; fields: string[] }

/** The objects of a plan that waits for an approval: deletions first, then changes, then new ones. */
@Component({
  selector: 'app-approval-objects',
  imports: [FormsModule, ListTypesComponent, PagerComponent],
  template: `
    @if (list.foundCount() > 25 || list.query()) { <label class="field"><span>Search the objects</span><input type="search" [ngModel]="list.query()" (ngModelChange)="list.search($event)"></label> }
    <app-list-types [list]="list" [label]="'objects of ' + name()" />
    <ul class="plain small">
      @for (r of list.shown(); track r.change + r.key) {
        <li><strong [class.bad-text]="r.change === 'Deleted'" [class.warn-text]="r.change === 'Changed'" [class.ok-text]="r.change === 'New'">{{ r.change }}</strong> {{ splitKey(r.key).name }} <span class="quiet">({{ splitKey(r.key).type }}){{ r.fields.length ? ': ' + r.fields.slice(0, 6).join(', ') + (r.fields.length > 6 ? ' and ' + (r.fields.length - 6) + ' more' : '') : '' }}</span></li>
      }
    </ul>
    <app-pager [list]="list" [label]="'objects of ' + name()" />`,
})
export class ApprovalObjectsComponent {
  readonly name = input('');
  readonly deletes = input<string[]>([]);
  readonly modifies = input<{ key: string; fields: string[] }[]>([]);
  readonly adds = input<string[]>([]);
  readonly splitKey = splitKey;
  readonly list = new ListView<Row>(() => [
    ...this.deletes().map((key): Row => ({ key, change: 'Deleted', fields: [] })),
    ...this.modifies().map((m): Row => ({ key: m.key, change: 'Changed', fields: m.fields })),
    ...this.adds().map((key): Row => ({ key, change: 'New', fields: [] })),
  ], (r) => `${splitKey(r.key).name} ${r.change} ${r.fields.join(' ')}`, (r) => splitKey(r.key).type);
}
