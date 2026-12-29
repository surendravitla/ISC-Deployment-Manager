import { Injectable } from '@angular/core';
import { Attachment, Checks } from '../deployments.models';

/** What somebody chose and typed on New deployment. */
export interface Draft {
  from: 'sandbox' | 'git'; gitRef: string; replaceSecrets: boolean; workflowState?: '' | 'follow' | 'off'; selected: string[]; deletes: string[]; attachments: Attachment[];
  ticket: string; title: string; canaries: string; checks: Partial<Checks>; stage: string; includeDeps: 'required' | 'all' | false;
}

/** Keeps it while other pages are looked at, until the plan is made or the app is closed or loaded again. */
@Injectable({ providedIn: 'root' })
export class DraftService {
  kept: Draft | null = null;
  clear(): void { this.kept = null; }
}
