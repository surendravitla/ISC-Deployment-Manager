import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { FrameService, stageKind } from '../../frame.service';
import { PlainPipe } from '../plain.pipe';
import { ApprovalObjectsComponent } from './approval-objects.component';
import { keepFresh } from '../keep-fresh';
import { IconComponent } from '../../ui/icon.component';
import { DeploymentsApiService } from '../deployments-api.service';
import { ApprovalItem, Point } from '../deployments.models';
import { RISK_TEXT, plural, splitKey, typeWords, when } from '../deployments.utils';

/** Every deployment waiting for approval on one page. Each one ticked is still decided, and recorded, on its own. */
@Component({
  selector: 'app-approvals',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, PlainPipe, ApprovalObjectsComponent],
  templateUrl: './approvals.component.html',
  styleUrl: './approvals.component.scss',
})
export class ApprovalsComponent implements OnInit {
  readonly riskText = RISK_TEXT;
  private readonly api = inject(DeploymentsApiService);
  readonly frame = inject(FrameService);
  readonly when = when;
  readonly plural = plural;
  readonly splitKey = splitKey;
  readonly typeWords = typeWords;

  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly items = signal<ApprovalItem[]>([]);
  readonly mine = computed(() => this.items().filter((a) => !a.notYours));
  readonly others = computed(() => this.items().filter((a) => a.notYours));
  readonly chosen = signal<Set<string>>(new Set());
  readonly comment = signal('');
  /** The deployment being decided right now, by its ticket. */
  readonly deciding = signal<string | null>(null);
  readonly formError = signal<string | null>(null);
  readonly done = signal<{ decision: 'approve' | 'reject' | 'changes'; names: string[] } | null>(null);
  /** Why a decision was refused, by deployment. */
  readonly refused = signal<Record<string, string>>({});
  /** The same for a deployment that no longer waits for this person, so there is no row to say it in. */
  readonly gone = signal<{ id: string; name: string; why: string }[]>([]);

  readonly picked = computed(() => this.mine().filter((a) => this.chosen().has(a.id)));
  /** High-risk and held ones are left out of "Select all": they are ticked one by one. */
  readonly tickable = computed(() => this.mine().filter((a) => !a.openFirst));
  readonly leftOut = computed(() => {
    const rest = this.tickable().filter((a) => !this.easy().includes(a));
    const high = rest.some((a) => a.risk?.level === 'high'), held = rest.some((a) => a.held);
    return high && held ? 'high risk or held' : high ? 'high risk' : 'held';
  });
  readonly easy = computed(() => this.mine().filter((a) => !a.openFirst && !a.held && a.risk?.level !== 'high'));
  readonly allEasy = computed(() => this.easy().length > 0 && this.easy().every((a) => this.chosen().has(a.id)));
  readonly breaks = (a: { points: Point[] }): Point[] => a.points.filter((x) => x.weight === 'break');
  readonly smaller = (a: { points: Point[] }): Point[] => a.points.filter((x) => x.weight === 'look');

  keys(a: ApprovalItem): string[] { return a.modifies.map((m) => m.key); }
  kindOf(a: ApprovalItem): string { return stageKind(this.frame.caps(), a.stage, a.target); }

  /** What is ticked stays ticked, unless somebody else decided it meanwhile. */
  private readonly fresh = keepFresh(async () => {
    if (this.loading() || this.error() || this.deciding()) return;
    const items = await this.api.approvals(true);
    if (!this.deciding() && JSON.stringify(items) !== JSON.stringify(this.items())) this.show(items);
  });
  private show(items: ApprovalItem[]): void {
    // One that was planned again is not the one that was ticked.
    const was = new Map(this.items().map((a) => [a.id, a.planned]));
    const left = this.picked().filter((a) => !items.some((b) => b.id === a.id && !b.notYours));
    if (left.length) this.gone.update((g) => [...g, ...left.map((a) => ({ id: a.id, name: a.ticket || a.id,
      why: items.find((b) => b.id === a.id)?.notYours ?? 'You had selected it, but somebody else decided it or withdrew it in the meantime. Nothing is recorded for you.' }))]);
    this.items.set(items);
    this.chosen.update((s) => new Set([...s].filter((id) => items.some((a) => a.id === id && !a.notYours && !a.openFirst && was.get(id) === a.planned))));
  }

  ngOnInit(): void { void this.load(); }

  /** Pressed by hand: what was said about the last decision goes as well. */
  refresh(): void { this.done.set(null); this.gone.set([]); this.formError.set(null); void this.load(); }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [items] = await Promise.all([this.api.approvals(), this.frame.load()]);
      this.show(items);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not load the approvals.');
    } finally {
      this.loading.set(false);
    }
  }

  toggle(id: string, on: boolean): void {
    this.sure.set('');
    this.chosen.update((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  }

  toggleAll(): void {
    const on = !this.allEasy();
    for (const a of this.easy()) this.toggle(a.id, on);
  }

  /** Asked once more before approving for Production and before rejecting. */
  readonly sure = signal<'approve' | 'reject' | ''>('');
  readonly inProduction = computed(() => this.picked().filter((a) => a.production));
  /** What needs attention in those that go to Production: said in the question, so that no box has to be ticked. */
  readonly openPoints = computed(() => this.inProduction().reduce((n, a) => n + (a.inBrief?.attention.length ?? 0), 0));
  readonly nameOf = (a: ApprovalItem): string => a.ticket || a.id;

  async decide(decision: 'approve' | 'reject' | 'changes'): Promise<void> {
    const list = this.picked();
    this.formError.set(null);
    this.done.set(null);
    this.gone.set([]);
    if (!list.length) return;
    if (decision === 'changes' && !this.comment().trim()) {
      this.formError.set('Say what has to be changed, so the author can do it.');
      return;
    }
    if (decision === 'reject' && !this.comment().trim()) {
      this.formError.set('Say why you are rejecting, so the author knows what to fix.');
      return;
    }
    if (this.sure() !== decision && (decision === 'reject' || (decision === 'approve' && this.inProduction().length))) { this.sure.set(decision); return; }
    this.sure.set('');
    const names: string[] = [];
    const refused: Record<string, string> = {};
    for (const a of list) {
      this.deciding.set(a.ticket || a.id);
      try {
        const d = await this.api.decide(a.id, decision, this.comment().trim(), a.planned);
        const reqs = d.approval?.requirements ?? [], need = reqs.reduce((n, r) => n + r.count, 0), have = reqs.reduce((n, r) => n + Math.min(r.count, r.have?.length ?? 0), 0);
        names.push((a.ticket || a.id) + (decision === 'approve' && need > 1 ? ` (${have} of ${need} approvals${have < need ? `, ${need - have} more needed` : ''})` : ''));
      } catch (e) {
        refused[a.id] = e instanceof Error ? e.message : 'That did not work. Try again.';
      }
      // Also when refused: what it says now has to be read before it is ticked again.
      this.toggle(a.id, false);
    }
    this.deciding.set(null);
    this.refused.set(refused);
    if (names.length) this.done.set({ decision, names });
    // A comment never carries over to the next decision.
    this.comment.set('');
    await this.load();
    // Each one that didn't go through is named at the top, beside those that did.
    this.gone.set(list.filter((a) => refused[a.id]).map((a) => ({ id: a.id, name: a.ticket || a.id, why: refused[a.id] })));
  }
}
