import { computed, signal } from '@angular/core';

/** How many rows of a long list are on one page. */
export const PAGE_SIZE = 25;

/** A long list made short: searched, narrowed to one type, and shown a page at a time. */
export class ListView<T> {
  readonly query = signal('');
  readonly type = signal('');
  readonly page = signal(0);

  constructor(private readonly all: () => readonly T[], private readonly words: (x: T) => string, private readonly typeOf: (x: T) => string = () => '', readonly size = PAGE_SIZE) {}

  private readonly found = computed(() => {
    const q = this.query().trim().toLowerCase();
    return this.all().filter((x) => !q || `${this.words(x)} ${this.typeOf(x)}`.toLowerCase().includes(q));
  });
  /** Every type in the list with how many of it there are, whatever type is chosen. */
  readonly types = computed(() => {
    const n = new Map<string, number>();
    for (const x of this.found()) n.set(this.typeOf(x), (n.get(this.typeOf(x)) ?? 0) + 1);
    return [...n].map(([label, count]) => ({ label, count })).sort((a, b) => a.label.localeCompare(b.label));
  });
  readonly foundCount = computed(() => this.found().length);
  /** The chosen type, or none once the list no longer holds it. */
  readonly chosenType = computed(() => (this.types().some((t) => t.label === this.type()) ? this.type() : ''));
  /** Everything that matches, on all pages. */
  readonly rows = computed(() => { const t = this.chosenType(); return t ? this.found().filter((x) => this.typeOf(x) === t) : this.found(); });
  readonly pages = computed(() => Math.max(1, Math.ceil(this.rows().length / this.size)));
  readonly at = computed(() => Math.min(this.page(), this.pages() - 1));
  readonly shown = computed(() => this.rows().slice(this.at() * this.size, (this.at() + 1) * this.size));

  search(q: string): void { this.query.set(q); this.page.set(0); }
  choose(type: string): void { this.type.set(type); this.page.set(0); }
}
