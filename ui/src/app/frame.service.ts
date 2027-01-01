import { Injectable, computed, inject, signal } from '@angular/core';
import { DeploymentsApiService } from './deployments/deployments-api.service';
import { Capabilities } from './deployments/deployments.models';
import { useZone } from './deployments/deployments.utils';

export type StripKind = 'sandbox' | 'test' | 'production' | 'none';
export interface Strip { kind: StripKind; label: string; tenant: string }

const TEST_NAME = /(^|[^a-z])(qa|test|uat|stag|staging|dev|sandbox|sb)([^a-z]|$)/i;

/**
 * Which tenant a stage of the deployment path is, for the strip at the top. The last stage of the path is treated as
 * production, and so is a single target, unless its name says it is a test tenant: red is the safe side to be wrong on.
 */
export function stageKind(caps: Capabilities | null, stage: string | undefined, tenant: string): StripKind {
  const stages = caps?.stages ?? [];
  const i = stages.findIndex((s) => s.name === (stage ?? 'target'));
  if (TEST_NAME.test(stage ?? '') || TEST_NAME.test(tenant)) return 'test';
  return i >= 0 && i < stages.length - 1 ? 'test' : 'production';
}

/** What the frame around every page needs: what this person may do, and which tenant the page is about. */
@Injectable({ providedIn: 'root' })
export class FrameService {
  private readonly api = inject(DeploymentsApiService);
  readonly caps = signal<Capabilities | null>(null);
  /** The server's own words when this person is not on the list of people who may open Deployments. */
  readonly noAccess = signal<string | null>(null);
  private readonly target = signal<{ stage: string | undefined; tenant: string } | null>(null);

  readonly strip = computed<Strip>(() => {
    const t = this.target();
    if (t) return { kind: stageKind(this.caps(), t.stage, t.tenant), label: `Target${t.stage && t.stage !== 'target' ? `: ${t.stage}` : ''}`, tenant: t.tenant };
    const source = this.caps()?.tenants.source;
    return source ? { kind: 'sandbox', label: 'Source: Sandbox', tenant: source } : { kind: 'none', label: 'No sandbox connected yet', tenant: '' };
  });

  /** How many deployments wait for this person, for the number in the header. */
  readonly toApprove = signal(0);
  /** Of those, the credentials to replace. They are approved on their own page. */
  readonly credentialsToApprove = signal(0);
  async countApprovals(): Promise<void> {
    if (!this.caps()?.canApprove) { this.toApprove.set(0); return; }
    const all = await this.api.approvals().catch(() => []);
    const creds = this.caps()?.features?.['credential_replace'] ? (await this.api.credentials().catch(() => null))?.requests.filter((r) => r.canDecide).length ?? 0 : 0;
    this.credentialsToApprove.set(creds);
    this.toApprove.set(all.filter((a) => !a.notYours).length + creds);
  }

  /** Read again by each page as it opens, so a change of rights shows at the next page. */
  async load(): Promise<Capabilities> {
    try {
      const c = await this.api.capabilities();
      useZone(c.timeZone);
      this.caps.set(c);
      this.noAccess.set(null);
      void this.countApprovals();
      return c;
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      if (/don't have access to Deployments/.test(m)) this.noAccess.set(m);
      throw e;
    }
  }

  showTarget(stage: string | undefined, tenant: string): void { this.target.set({ stage, tenant }); }

  showSource(): void { this.target.set(null); }
}
