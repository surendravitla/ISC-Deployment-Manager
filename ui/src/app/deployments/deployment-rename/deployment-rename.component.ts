import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { FrameService } from '../../frame.service';
import { IconComponent } from '../../ui/icon.component';
import { PlainPipe } from '../plain.pipe';
import { DeploymentsApiService } from '../deployments-api.service';
import { splitKey } from '../deployments.utils';

/** One object of a tenant gets another name: which one, and what it is called then. The plan shows what uses it. */
@Component({
  selector: 'app-deployment-rename',
  imports: [FormsModule, RouterModule, IconComponent, PlainPipe],
  templateUrl: './deployment-rename.component.html',
})
export class DeploymentRenameComponent implements OnInit, OnDestroy {
  private readonly api = inject(DeploymentsApiService);
  private readonly router = inject(Router);
  private readonly frame = inject(FrameService);
  readonly caps = this.frame.caps;
  readonly splitKey = splitKey;
  readonly stage = signal('');
  readonly query = signal('');
  readonly found = signal<string[]>([]);
  readonly more = signal(0);
  readonly looked = signal(false);
  readonly known = signal(0);
  readonly key = signal('');
  readonly to = signal('');
  readonly ticket = signal('');
  readonly title = signal('');
  readonly busy = signal(false);
  readonly step = signal('');
  readonly error = signal<string | null>(null);
  readonly replacing = signal<string | undefined>(undefined);
  readonly stages = computed(() => (this.caps()?.stages ?? []).filter((s) => s.tenant));
  readonly tenant = computed(() => this.stages().find((s) => s.name === this.stage())?.tenant ?? 'the tenant');
  readonly on = computed(() => !!this.caps()?.features?.['rename_objects']);
  private asked = 0;
  private timer?: ReturnType<typeof setTimeout>;

  async ngOnInit(): Promise<void> {
    await this.frame.load();
    const was = (typeof history !== 'undefined' ? history.state?.rename : null) as { key: string; to: string; stage?: string; ticket?: string; title?: string; replace?: string } | null;
    this.stage.set(was?.stage ?? this.stages()[this.stages().length - 1]?.name ?? '');
    this.about();
    if (was) { this.key.set(was.key); this.to.set(was.to); this.ticket.set(was.ticket ?? ''); this.title.set(was.title ?? ''); this.replacing.set(was.replace); }
  }

  ngOnDestroy(): void { this.frame.showSource(); }
  chooseStage(s: string): void { this.stage.set(s); this.about(); this.key.set(''); this.look(this.query()); }
  private about(): void { const t = this.stages().find((s) => s.name === this.stage())?.tenant; if (t) this.frame.showTarget(this.stage(), t); }
  choose(k: string): void { this.key.set(k); this.to.set(splitKey(k).name); this.found.set([]); this.looked.set(false); this.query.set(''); }
  /** A moment after the last letter: the objects whose name or kind has it. */
  look(q: string): void {
    this.query.set(q);
    this.error.set(null);
    clearTimeout(this.timer);
    const mine = ++this.asked;
    if (q.trim().length < 2) { this.found.set([]); this.looked.set(false); return; }
    this.timer = setTimeout(async () => {
      try {
        const r = await this.api.renameObjects(q.trim(), this.stage());
        if (mine !== this.asked) return;
        this.found.set(r.keys); this.more.set(r.count - r.keys.length); this.known.set(r.known); this.looked.set(true);
      } catch (e) { this.error.set(e instanceof Error ? e.message : 'The objects could not be read.'); }
    }, 250);
  }

  async plan(): Promise<void> {
    this.error.set(null);
    if (!this.key()) return this.error.set('Choose the object first.');
    if (!this.to().trim()) return this.error.set('Enter the new name.');
    if (this.caps()?.requireTicket && !this.ticket().trim()) return this.error.set('Enter the change ticket.');
    this.busy.set(true);
    try {
      const was = splitKey(this.key()).name;
      const job = await this.api.create({ ticket: this.ticket().trim(), title: this.title().trim() || `Rename ${was} to ${this.to().trim()}`, keys: [], canaries: [], stage: this.stage(), replace: this.replacing(), rename: { key: this.key(), to: this.to().trim() } });
      const done = await this.api.waitForJob(job.id, (j) => this.step.set(j.step));
      if (done.status !== 'succeeded') throw new Error(done.error || done.wait?.message || 'Planning failed.');
      await this.router.navigate(['/deployment'], { queryParams: { id: job.deploymentId ?? done.runId } });
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Planning failed.');
    } finally { this.busy.set(false); }
  }
}
