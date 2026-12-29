import { Component, ElementRef, OnDestroy, OnInit, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IconComponent } from '../../ui/icon.component';
import { JobRecord, Settings, TenantValue, ValueRow } from '../deployments.models';
import { DeploymentsApiService } from '../deployments-api.service';
import { saveBase64, splitKey } from '../deployments.utils';

const TABLE_PATH = /^\$(\.[A-Za-z0-9_-]+|\[\d+\]|\['[^'\]]+'\])+$/;
/** A value for one place of one object: shown in this table and not in the list of shared values. */
export const inTable = (v: TenantValue): boolean => v.any === true && !v.inside && v.types.length === 1 && v.types[0].includes('::') && TABLE_PATH.test(v.path);

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PAGE = 25;
const id = (r: ValueRow) => `${r.key}|${r.field}`;
/** The same value under the same field name, whatever the object. Empty: a secret, or nothing known of the sandbox. */
const same = (r: ValueRow) => {
  const v = r.secret ? '' : r.now?.['Sandbox'] ?? r.values['Sandbox'] ?? '';
  return v ? `${/(?:\.([A-Za-z0-9_-]+)|\['([^'\]]+)'\])(?:\[\d+\])*$/.exec(r.field)?.slice(1).find(Boolean) ?? ''}|${v}`.toLowerCase() : '';
};

/** Values per application: a row for each address, account and secret, a column for each tenant. */
@Component({
  selector: 'app-value-table',
  imports: [FormsModule, IconComponent],
  templateUrl: './value-table.component.html',
  styleUrl: './value-table.component.scss',
})
export class ValueTableComponent implements OnInit, OnDestroy {
  private readonly api = inject(DeploymentsApiService);
  readonly settings = input.required<Settings>();
  readonly stages = input.required<string[]>();
  readonly canEdit = input(false);
  /** The settings hold other values now. */
  readonly changed = output<void>();

  readonly rows = signal<ValueRow[]>([]);
  readonly busy = signal('');
  readonly error = signal<string | null>(null);
  readonly note = signal<string | null>(null);
  readonly problems = signal<string[]>([]);
  readonly search = signal('');
  readonly onlyMissing = signal(false);
  readonly shown = signal(PAGE);
  /** Names of the variables the app looks for automatically, per secret and tenant. */
  readonly names = signal<Record<string, Record<string, string>>>({});
  private readonly file = viewChild<ElementRef<HTMLInputElement>>('file');
  private writing: Promise<void> = Promise.resolve();

  readonly groups = computed(() => {
    const q = this.search().trim().toLowerCase();
    const by = new Map<string, ValueRow[]>();
    for (const r of this.rows()) {
      if (q && !`${r.key} ${r.field} ${Object.values(r.values).join(' ')}`.toLowerCase().includes(q)) continue;
      if (this.onlyMissing() && !this.missing(r)) continue;
      by.set(r.key, [...(by.get(r.key) ?? []), r]);
    }
    return [...by].map(([key, rows]) => ({ key, ...splitKey(key), rows, newIn: rows[0].newIn ?? [] }));
  });
  readonly objects = computed(() => new Set(this.rows().map((r) => r.key)).size);
  readonly missingCount = computed(() => this.rows().filter((r) => this.missing(r)).length);
  readonly secrets = computed(() => this.rows().filter((r) => r.secret).length);

  private left = false;
  ngOnDestroy(): void { this.left = true; }
  ngOnInit(): void {
    void this.load().then(async () => {
      // Values looked for before the page was left: still running, or found meanwhile.
      const job = await this.api.kept('values');
      if (job && !this.busy()) await this.find(job);
    });
  }

  /** Reads the rows from the settings on the page again. After saving, rows still without a value stay on the page. */
  async load(keep = false): Promise<void> {
    await new Promise((r) => setTimeout(r)); // the settings on the page are replaced first
    const x = this.settings().extras;
    try {
      const t = x.tenant_values.some(inTable) || x.secret_env.length ? await this.api.valueTable({ tenant_values: x.tenant_values, secret_env: x.secret_env }) : null;
      const read = t?.rows ?? [];
      this.names.update((n) => ({ ...n, ...(t?.names ?? {}) }));
      const before = new Map(this.rows().map((r) => [id(r), r]));
      this.rows.set(keep ? this.join(read, this.rows()) : read.map((r) => ({ ...r, now: before.get(id(r))?.now, newIn: before.get(id(r))?.newIn })));
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  /** The new rows, with what is known of the tenants, and the older ones they don't replace. */
  private join(rows: ValueRow[], older: ValueRow[]): ValueRow[] {
    const before = new Map(older.map((o) => [id(o), o]));
    const now = new Set(rows.map(id));
    return [...rows.map((n) => ({ ...n, now: before.get(id(n))?.now ?? n.now, newIn: before.get(id(n))?.newIn ?? n.newIn })), ...older.filter((o) => !now.has(id(o)))]
      .sort((a, b) => a.key.localeCompare(b.key) || Number(a.secret) - Number(b.secret) || a.field.localeCompare(b.field));
  }

  /** Resolves once every edit has reached the settings. */
  settled(): Promise<void> {
    return this.writing;
  }

  readonly last = computed(() => this.stages()[this.stages().length - 1] ?? 'Production');
  slug(t: string): string {
    return t.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  }

  missing(r: ValueRow): boolean {
    return !r.secret && this.stages().some((s) => !r.values[s]);
  }

  field(r: ValueRow): string {
    return r.field.replace(/^\$\.(connectorAttributes\.|definition\.steps)?/, '').replace(/^\['([^']+)'\]\.attributes\./, '$1: ').replace(/^\.([^.]+)\.attributes\./, '$1: ');
  }

  autoName(r: ValueRow, stage: string): string {
    return this.names()[id(r)]?.[stage] ?? '';
  }

  set(r: ValueRow, stage: string, value: string): void {
    const v = value.trim();
    if ((r.values[stage] ?? '') === v) return;
    r.values = { ...r.values, [stage]: v };
    this.rows.update((all) => [...all]);
    this.write();
  }

  /** Rows by what the sandbox has under the same name, to fill many places at once. */
  private readonly alike = computed(() => {
    const by = new Map<string, ValueRow[]>();
    for (const r of this.rows()) { const k = same(r); if (k) by.set(k, [...(by.get(k) ?? []), r]); }
    return by;
  });
  /** How many other places hold the same in the sandbox and have nothing yet for this tenant. */
  others(r: ValueRow, stage: string): number {
    return r.values[stage] && same(r) ? (this.alike().get(same(r)) ?? []).filter((x) => x !== r && !x.values[stage]).length : 0;
  }
  fillOthers(r: ValueRow, stage: string): void {
    const v = r.values[stage];
    let n = 0;
    for (const x of this.alike().get(same(r)) ?? []) if (!x.values[stage]) { x.values = { ...x.values, [stage]: v }; n += 1; }
    this.rows.update((all) => [...all]);
    this.note.set(`Filled in ${n} more ${n === 1 ? 'place' : 'places'} for ${stage}. Save the settings to keep them.`);
    this.write();
  }

  /** The sandbox's value for every tenant that has none. */
  sameEverywhere(r: ValueRow): void {
    const v = r.now?.['Sandbox'] ?? r.values['Sandbox'] ?? '';
    if (!v) return;
    r.values = { ...r.values, ...Object.fromEntries(this.stages().filter((s) => !r.values[s]).map((s) => [s, v])) };
    this.rows.update((all) => [...all]);
    this.write();
  }

  remove(r: ValueRow): void {
    this.rows.update((all) => all.filter((x) => x !== r));
    this.write();
  }

  async find(before?: JobRecord): Promise<void> {
    await this.run('Starting', async () => {
      const job = before ?? this.api.keep('values', await this.api.findValues());
      const done = await this.api.waitForJob(job.id, (j) => this.busy.set(j.step || 'Reading'));
      if (this.left) return;
      this.api.forget('values');
      if (done.status === 'failed') throw new Error(done.error || 'The tenants could not be read.');
      const found = (done.result?.rows ?? []) as ValueRow[];
      // What was typed on this page since it was opened stays.
      const mine = new Map(this.rows().map((r) => [id(r), r]));
      const rows = found.map((r) => ({ ...r, values: { ...r.values, ...(mine.get(id(r))?.values ?? {}) } }));
      this.names.set(done.result?.names ?? {});
      this.rows.set([...rows, ...this.rows().filter((r) => !found.some((f) => id(f) === id(r)))]);
      this.shown.set(PAGE);
      this.write();
      const empty = this.missingCount();
      this.note.set(`${this.objects()} ${this.objects() === 1 ? 'object has' : 'objects have'} fields that differ or usually do. ${empty ? `${empty} ${empty === 1 ? 'row still needs' : 'rows still need'} a value.` : 'Nothing is missing.'} Save the settings to keep them.`);
    });
  }

  async download(): Promise<void> {
    await this.run('Making the file', async () => {
      const x = this.settings().extras;
      const r = await this.api.valueTable({ tenant_values: x.tenant_values, secret_env: x.secret_env, rows: this.rows(), make: 'table' });
      if (r.file) saveBase64(r.file.name, r.file.base64, XLSX);
    });
  }

  /** An empty form with an example of each line and what it means. */
  async template(make: 'xlsx' | 'csv' | 'properties' | 'json'): Promise<void> {
    await this.run('Making the file', async () => {
      const r = await this.api.valueTable({ tenant_values: [], secret_env: [], make });
      if (r.file) saveBase64(r.file.name, r.file.base64, make === 'xlsx' ? XLSX : 'text/plain');
    });
  }

  whenMissing(stage: string): 'block' | 'warn' {
    const all = this.stages();
    return this.settings().extras.missing_values?.[stage] ?? (all.length > 1 && all[all.length - 1] === stage ? 'block' : 'warn');
  }

  setWhenMissing(stage: string, to: 'block' | 'warn'): void {
    const x = this.settings().extras;
    x.missing_values = { ...(x.missing_values ?? {}), [stage]: to };
    this.changed.emit();
  }

  /** The names of all variables, as the file ISCDM_SECRETS_FILE points to. Its values are filled in by whoever has them. */
  downloadNames(): void {
    const out: Record<string, string> = {};
    for (const r of this.rows().filter((x) => x.secret)) for (const s of this.stages()) { const n = r.values[s] || this.autoName(r, s); if (n && r.now?.[s] !== 'set') out[n] = ''; }
    save('secrets-to-fill-in.json', `${JSON.stringify(out, null, 2)}\n`, 'application/json');
  }

  /** One tenant's values as <tenant>.target.properties. */
  async downloadProperties(stage: string): Promise<void> {
    await this.run('Making the file', async () => {
      const x = this.settings().extras;
      const r = await this.api.valueTable({ tenant_values: x.tenant_values, secret_env: x.secret_env });
      save(`${stage}.target.properties`, r.properties[stage] ?? '', 'text/plain');
    });
  }

  /** Files that wait for an answer: which tenant a word in the name or heading means. */
  readonly asks = signal<{ word: string; to: string }[]>([]);
  private waiting: File[] = [];

  async upload(files: FileList | null): Promise<void> {
    const list = [...(files ?? [])];
    const el = this.file()?.nativeElement;
    if (list.length) await this.read(list);
    if (el) el.value = '';
  }

  answer(word: string, to: string): void {
    this.asks.update((a) => a.map((x) => (x.word === word ? { word, to } : x)));
  }

  /** Keeps the answers with the settings, so the same names are known next time, and reads the files again. */
  async useAnswers(): Promise<void> {
    const x = this.settings().extras;
    x.tenant_names = { ...(x.tenant_names ?? {}), ...Object.fromEntries(this.asks().map((a) => [a.word, a.to === '-' ? '' : a.to])) };
    this.asks.set([]);
    await this.read(this.waiting);
  }

  /** The table as Excel saved it, or properties files: each says in its name which tenant it is for. */
  private async read(list: File[]): Promise<void> {
    await this.run('Reading the file', async () => {
      const x = this.settings().extras;
      const problems: string[] = [];
      const done: string[] = [];
      const ask = new Set<string>();
      this.waiting = [];
      for (const f of list) {
        if (!f.size) { problems.push(`${f.name} is empty.`); continue; }
        const what = /\.xls[xm]?$/i.test(f.name) ? { xlsx: await base64(f) } : /\.properties$/i.test(f.name) ? { properties: await f.text(), tenant: f.name } : { csv: await f.text() };
        const r = await this.api.valueTable({ tenant_values: x.tenant_values, secret_env: x.secret_env, tenant_names: x.tenant_names, rows: this.rows(), ...what });
        if (r.ask?.length) { r.ask.forEach((w) => ask.add(w)); this.waiting.push(f); continue; }
        this.names.update((n) => ({ ...n, ...r.names }));
        this.rows.set(this.join(r.rows, this.rows()));
        x.tenant_values = r.tenant_values;
        x.secret_env = r.secret_env;
        problems.push(...r.problems.map((p) => (list.length > 1 ? `${f.name}, ${p}` : p)));
        done.push(r.tenant ? `${f.name} (for ${r.tenant})` : f.name);
      }
      this.asks.set([...ask].map((word) => ({ word, to: '' })));
      this.problems.set(problems);
      this.changed.emit();
      if (done.length) this.note.set(`Read: ${done.join(', ')}. Look through the table, then save the settings.`);
    });
  }

  readonly allAnswered = computed(() => this.asks().every((a) => !!a.to));

  /** Puts the rows into the settings on the page. Edits made while one is on its way wait for it. */
  private write(): void {
    const rows = this.rows();
    this.writing = this.writing.then(async () => {
      if (rows !== this.rows()) return; // a later edit writes them all
      const x = this.settings().extras;
      try {
        const r = await this.api.valueTable({ tenant_values: x.tenant_values, secret_env: x.secret_env, rows });
        x.tenant_values = r.tenant_values;
        x.secret_env = r.secret_env;
        this.problems.set(r.problems);
        this.error.set(null);
        this.changed.emit();
      } catch (e) {
        this.error.set((e as Error).message);
      }
    });
  }

  private async run(step: string, work: () => Promise<void>): Promise<void> {
    this.busy.set(step);
    this.error.set(null);
    this.note.set(null);
    this.problems.set([]);
    try {
      await work();
      await this.writing;
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set('');
    }
  }
}

function save(name: string, text: string, type: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const base64 = (f: File): Promise<string> => new Promise((done, failed) => {
  const r = new FileReader();
  r.onload = () => done(String(r.result).split(',')[1] ?? '');
  r.onerror = () => failed(new Error(`${f.name} could not be read.`));
  r.readAsDataURL(f);
});
