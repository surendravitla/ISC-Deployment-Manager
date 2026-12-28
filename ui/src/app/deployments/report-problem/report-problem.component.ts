import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { FrameService } from '../../frame.service';
import { IconComponent } from '../../ui/icon.component';
import { DeploymentsApiService } from '../deployments-api.service';
import { saveBase64 } from '../deployments.utils';

/** "Report a problem": what happened in the person's words, what would be posted, and then GitHub or a file. */
@Component({
  selector: 'app-report-problem',
  imports: [FormsModule, IconComponent],
  templateUrl: './report-problem.component.html',
  styles: `.report { display: grid; gap: 14px; padding: 20px; } pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 320px; overflow: auto; margin: 0; } p { margin: 0; } a.btn { text-decoration: none; }`,
})
export class ReportProblemComponent {
  private readonly api = inject(DeploymentsApiService);
  private readonly frame = inject(FrameService);
  /** The deployment it is about, if it is about one. */
  readonly id = input<string>();
  readonly closed = output<void>();
  readonly discussions = computed(() => this.frame.caps()?.discussions ?? null);

  readonly said = signal('');
  readonly draft = signal<{ title: string; body: string; url: string | null } | null>(null);
  readonly saved = signal('');
  readonly opened = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');

  type(text: string): void { this.said.set(text); this.draft.set(null); this.opened.set(false); }

  async show(): Promise<void> { await this.run(async () => this.draft.set(await this.api.problemText(this.said(), this.id()))); }

  async save(): Promise<void> {
    await this.run(async () => { const f = await this.api.supportBundle(this.id()); saveBase64(f.name, f.base64); this.saved.set(f.name); });
  }

  private async run(what: () => Promise<void>): Promise<void> {
    this.busy.set(true); this.error.set('');
    try { await what(); } catch (e) { this.error.set(e instanceof Error ? e.message : 'Could not make the problem report.'); } finally { this.busy.set(false); }
  }
}
