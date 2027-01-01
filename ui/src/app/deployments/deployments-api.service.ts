import { localTimes } from './deployments.utils';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { SessionService } from '../session.service';
import { NamePairs, NamePreview, NameRule, ObjectVersion, TenantComparison, Credential, PipelineKey, CredentialRequest, Capabilities, Checks, DependencyResult, Digest, DriftStage, OutsideChange, Estimate, EvidenceRecord, JobRecord, ApprovalItem, DeployProgress, DeploymentDetail, DeploymentSummary, ObjectHit, ScanResult, PlatformView, Settings, SettingsView, Template, Attachment, DeployInputs, SafetyView, GitPreview, GitResult, OwnerChoice, OwnerSearch, RollbackObject, SecretEnv, TenantValue, ValueRow, ValueTable, PeopleGroup } from './deployments.models';

/** Talks to the deployment engine through the app's own server. */
/** The browser's time zone: the times in messages about this person's deployments are written in it. */
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Who is in a group in the source tenant, and whom the target knows by the address (null: can't be said). */
export interface GroupInSource { group: string; tenant: string; target: string; total: number; members: { name: string; email?: string; there: boolean | null }[] }

@Injectable({ providedIn: 'root' })
export class DeploymentsApiService {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionService);

  list(quiet = false): Promise<DeploymentSummary[]> {
    return this.get<DeploymentSummary[]>('deployments', quiet);
  }

  /** Deployments that hold an object with these words in its name. */
  findObjects(q: string): Promise<ObjectHit[]> {
    return this.post<ObjectHit[]>('deployments/find', { q });
  }

  capabilities(): Promise<Capabilities> {
    return this.get<Capabilities>('deployments/capabilities');
  }

  detail(id: string, quiet = false): Promise<DeploymentDetail> {
    return this.get<DeploymentDetail>(`deployments/${encodeURIComponent(id)}`, quiet);
  }

  approvals(quiet = false): Promise<ApprovalItem[]> {
    return this.get<ApprovalItem[]>('deployments/approvals', quiet);
  }

  progress(id: string): Promise<DeployProgress> {
    return this.get<DeployProgress>(`deployments/${encodeURIComponent(id)}/progress`);
  }

  /** When each comparison was made. */
  compared(): Promise<{ sandbox: string | null; git: string | null; tenants: string | null }> { return this.get('deployments/compared'); }

  scan(git = false): Promise<ScanResult | null> {
    return this.get<ScanResult | null>(git ? 'deployments/scan/git' : 'deployments/scan');
  }

  startScan(gitRef?: string): Promise<JobRecord> {
    return this.post<JobRecord>('deployments/scan', gitRef === undefined ? {} : { from: 'git', ref: gitRef });
  }

  renameObjects(q: string, stage: string): Promise<{ count: number; known: number; keys: string[] }> { return this.post('deployments/rename/objects', { q, stage }); }

  create(req: { rename?: { key: string; to: string }; nameAnswers?: Record<string, 'yes' | 'no'>; restore?: { run: string; side: 'before' | 'after' }; exception?: string; replaceOwn?: boolean; gitRef?: string; replaceSecrets?: boolean; workflowState?: '' | 'follow' | 'off'; ticket: string; title: string; keys: string[]; canaries: string[]; checks?: Partial<Checks>; stage?: string; includeDependencies?: 'required' | 'all' | false; replace?: string; attachments?: Attachment[]; deletes?: string[]; owners?: OwnerChoice[]; rememberOwners?: boolean; rememberFor?: string[]; leftForLater?: { key: string; why: string }[] }): Promise<JobRecord> {
    return this.post<JobRecord>('deployments', req);
  }

  estimate(checks: Partial<Checks>, objects: number, canaries: number): Promise<Estimate> {
    return this.post<Estimate>('deployments/estimate', { checks, objects, canaries });
  }

  deployToNextStage(id: string, canaries: string[]): Promise<JobRecord> {
    return this.post<JobRecord>(`deployments/${encodeURIComponent(id)}/next-stage`, { canaries });
  }

  overlaps(keys: string[], stage?: string): Promise<{ id: string; ticket: string; keys: string[] }[]> {
    return this.post('deployments/overlaps', { keys, stage: stage ?? '' });
  }

  dependencies(keys: string[], git = false): Promise<DependencyResult> {
    return this.post<DependencyResult>('deployments/dependencies', { keys, from: git ? 'git' : 'sandbox' });
  }

  outsideHistory(): Promise<{ changes: OutsideChange[]; keptDays: number; everyHours: number }> {
    return this.get('deployments/drift/history');
  }

  drift(): Promise<DriftStage[]> {
    return this.get<DriftStage[]>('deployments/drift');
  }

  checkDrift(stage: string): Promise<JobRecord> {
    return this.post<JobRecord>('deployments/drift/check', { stage });
  }

  acceptDrift(stage: string, reason = ''): Promise<unknown> {
    return this.post<unknown>('deployments/drift/accept', { stage, reason });
  }

  /** Plans what was changed by hand back to how it was. */
  bringBack(stage: string, ticket: string): Promise<{ deploymentId: string; left: string[] }> {
    return this.post('deployments/drift/bring-back', { stage, ticket });
  }

  /** Prepares the files of what was changed by hand. */
  recordInGit(stage: string): Promise<JobRecord> {
    return this.post<JobRecord>('deployments/drift/record', { stage });
  }

  /** The table of values: with other rows, or read from a file. Nothing is saved. */
  valueTable(req: { tenant_values: TenantValue[]; secret_env: SecretEnv[]; rows?: ValueRow[]; csv?: string; properties?: string; tenant?: string; xlsx?: string; tenant_names?: Record<string, string>; make?: 'table' | 'xlsx' | 'csv' | 'properties' | 'json' }): Promise<ValueTable> {
    return this.post<ValueTable>('deployments/values/table', req);
  }

  findValues(): Promise<JobRecord> {
    return this.post<JobRecord>('deployments/values/find', {});
  }

  digest(): Promise<Digest> {
    return this.get<Digest>('deployments/digest');
  }

  templates(): Promise<Template[]> {
    return this.get<Template[]>('deployments/templates');
  }

  saveTemplate(t: Partial<Template>): Promise<Template> {
    return this.post<Template>('deployments/templates', t);
  }

  async deleteTemplate(id: string): Promise<void> {
    await this.send('DELETE', `deployments/templates/${encodeURIComponent(id)}`);
  }

  templateFrom(id: string, name: string): Promise<Template> {
    return this.post<Template>(`deployments/${encodeURIComponent(id)}/template`, { name });
  }

  settings(): Promise<SettingsView> {
    return this.get<SettingsView>('deployments/settings');
  }

  /** The second admin's answer to a change of the approval rules. */
  answerRules(id: string, yes: boolean): Promise<SettingsView> { return this.post(`deployments/settings/rules/${encodeURIComponent(id)}/${yes ? 'confirm' : 'refuse'}`, {}); }

  saveSettings(settings: Settings, version: string): Promise<SettingsView> {
    return this.send<SettingsView>('PUT', 'deployments/settings', { settings, version });
  }

  platform(): Promise<PlatformView> {
    return this.get<PlatformView>('deployments/platform');
  }

  changePlatform(change: { tenant: string; action: 'mark-fixed' | 'restore-limit' | 'dismiss'; feature?: string; call?: string; notice?: string }): Promise<PlatformView> {
    return this.post<PlatformView>('deployments/platform', change);
  }

  saveConnections(changes: { key: string; value: string | null }[]): Promise<SettingsView> {
    return this.send<SettingsView>('PUT', 'deployments/settings/connections', { changes });
  }

  /** Says what could be removed to free space, or removes it. */
  freeSpace(body: { from?: string; to: string; records: boolean; live: boolean; remove: boolean }): Promise<{ copies: number; deployments: string[]; kept: number; live: number; leftovers: number; bytes: number; removed: boolean }> {
    return this.post('deployments/settings/free-space', body);
  }

  /** When the tokens of the connections end, read from SailPoint now. */
  lookAtCredentials(): Promise<Credential[]> {
    return this.post<Credential[]>('deployments/settings/connections/look', {});
  }

  testConnection(prefix: string): Promise<{ ok: boolean; message: string }> {
    return this.post<{ ok: boolean; message: string }>('deployments/settings/connections/test', { prefix });
  }

  /** The evidence of one deployment as a .zip (base64), to save. */
  /** The change request for the change advisory board, as a PDF (base64). */
  changeRequest(id: string): Promise<{ name: string; base64: string }> {
    return this.get(`deployments/${encodeURIComponent(id)}/change-request`);
  }

  tenantsToCompare(): Promise<{ prefix: string; tenant: string }[]> { return this.get('deployments/tenants'); }
  comparison(): Promise<TenantComparison | null> { return this.get('deployments/compare'); }
  startComparison(left: string, right: string): Promise<JobRecord> { return this.post('deployments/compare', { left, right }); }
  /** The objects that deployments to a tenant changed. */
  versionNames(stage: string): Promise<string[]> { return this.post('deployments/versions/names', { stage }); }
  /** The earlier versions of one object that the deployments of a tenant hold. */
  versions(key: string, stage: string): Promise<{ tenant: string; versions: ObjectVersion[]; cannot: string | null }> { return this.post('deployments/versions', { key, stage }); }

  evidenceZip(id: string): Promise<{ name: string; base64: string; files: number; manifestHash: string }> {
    return this.get(`deployments/${encodeURIComponent(id)}/evidence-zip`);
  }

  /** A problem report with names, addresses and secrets taken out, as a .zip (base64). */
  supportBundle(id?: string): Promise<{ name: string; base64: string }> {
    return this.get(id ? `deployments/${encodeURIComponent(id)}/support-bundle` : 'deployments/support-bundle');
  }

  /** What an issue about a problem would say, with names taken out, and the link that opens it on GitHub. */
  problemText(said: string, id?: string): Promise<{ title: string; body: string; url: string | null }> {
    return this.post('deployments/problem-text', { said, id: id ?? '' });
  }

  exportEvidence(id: string): Promise<EvidenceRecord> {
    return this.post<EvidenceRecord>(`deployments/${encodeURIComponent(id)}/evidence`, {});
  }

  /** The plan of a deployment that has no page yet. */
  people(id: string): Promise<PeopleGroup[]> { return this.get<PeopleGroup[]>(`deployments/${encodeURIComponent(id)}/people`); }
  planning(id: string): Promise<JobRecord | null> { return this.get<JobRecord | null>(`deployments/${encodeURIComponent(id)}/planning`); }
  job(id: string): Promise<JobRecord> {
    return this.get<JobRecord>(`deployments/jobs/${encodeURIComponent(id)}`);
  }

  sendForApproval(id: string, seen: string, notes: Record<string, string>, steps: { ref: string; person: string; people?: string[] }[]): Promise<DeploymentDetail> { return this.post(`deployments/${encodeURIComponent(id)}/checked`, { seen, notes, steps }); }
  groupInSource(id: string, ref: string): Promise<GroupInSource> { return this.get(`deployments/${encodeURIComponent(id)}/members/${encodeURIComponent(ref)}`); }
  plannedFor(id: string, at: string): Promise<DeploymentDetail> { return this.post(`deployments/${encodeURIComponent(id)}/planned-for`, { at }); }
  stepDone(id: string, ref: string): Promise<DeploymentDetail> { return this.post(`deployments/${encodeURIComponent(id)}/steps/${encodeURIComponent(ref)}/done`, {}); }
  decide(id: string, decision: 'approve' | 'reject' | 'changes', comment: string, seen = '', read = false): Promise<DeploymentDetail> {
    return this.post<DeploymentDetail>(`deployments/${encodeURIComponent(id)}/decision`, { decision, comment, seen, read });
  }

  /** Typed secrets go with this one request only; nothing here keeps them. */
  deploy(id: string, inputs: DeployInputs = {}): Promise<JobRecord> {
    return this.post<JobRecord>(`deployments/${encodeURIComponent(id)}/deploy`, inputs);
  }

  /** Sends a connector file or custom connector package; returns its name, size and checksum. */
  async attach(file: File, kind = ''): Promise<{ name: string; bytes: number; sha256: string; built?: boolean; notes?: string[]; spec?: string }> {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return this.post('deployments/attachments', { name: file.name, content: btoa(bin), kind });
  }

  pipelineKeys(): Promise<PipelineKey[]> { return this.get('deployments/pipeline-keys'); }
  addPipelineKey(name: string, approve: boolean): Promise<{ key: string; keys: PipelineKey[] }> { return this.post('deployments/pipeline-keys', { name, approve }); }
  changePipelineKey(id: string, change: { approve?: boolean; reviewed?: boolean; remove?: boolean }): Promise<PipelineKey[]> { return this.post(`deployments/pipeline-keys/${encodeURIComponent(id)}`, change); }
  evidenceOf(ids: string[]): Promise<{ name: string; base64: string; deployments: number }> { return this.post('deployments/evidence-zip', { ids }); }
  credentials(): Promise<{ on: boolean; stages: string[]; tenants?: { name: string; tenant: string | null }[]; requests: CredentialRequest[] }> { return this.get('deployments/credentials'); }
  findCredential(stage: string, query: string): Promise<JobRecord> { return this.post('deployments/credentials/find', { stage, query }); }
  askCredential(b: { stage: string; query: string; ticket: string; title: string; places: string[] }): Promise<CredentialRequest> { return this.post('deployments/credentials', b); }
  decideCredential(id: string, decision: 'approve' | 'reject', comment: string): Promise<CredentialRequest> { return this.post(`deployments/credentials/${encodeURIComponent(id)}/decision`, { decision, comment }); }
  withdrawCredential(id: string): Promise<CredentialRequest> { return this.post(`deployments/credentials/${encodeURIComponent(id)}/withdraw`, {}); }
  /** The new value goes with this one request only; nothing here keeps it. */
  replaceCredential(id: string, value: string, only: string[]): Promise<JobRecord> { return this.post(`deployments/credentials/${encodeURIComponent(id)}/replace`, { value, only }); }
  checkCredential(id: string): Promise<JobRecord> { return this.post(`deployments/credentials/${encodeURIComponent(id)}/check`, {}); }
  undoCredential(id: string): Promise<JobRecord> { return this.post(`deployments/credentials/${encodeURIComponent(id)}/undo`, {}); }

  safety(): Promise<SafetyView> {
    return this.get<SafetyView>('deployments/safety');
  }

  runSafetyCheck(source: string): Promise<JobRecord> {
    return this.post<JobRecord>('deployments/safety-check', { source });
  }

  gitPreview(keys: string[], side = 'source'): Promise<JobRecord> {
    return this.post<JobRecord>('deployments/git/preview', { keys, side });
  }

  preparedExport(id: string): Promise<GitPreview> {
    return this.get<GitPreview>(`deployments/git/${encodeURIComponent(id)}`);
  }

  gitZip(id: string): Promise<{ name: string; base64: string; files: number }> {
    return this.get(`deployments/git/${encodeURIComponent(id)}/zip`);
  }

  findOwners(q: string, stage?: string): Promise<OwnerSearch> {
    return this.post<OwnerSearch>('deployments/owners/find', { q, stage });
  }

  previewName(rule: NameRule): Promise<NamePreview> { return this.post<NamePreview>('deployments/names/preview', rule); }
  namePairs(q = ''): Promise<NamePairs[]> { return this.post<NamePairs[]>('deployments/names/pairs', { q }); }
  forgetNamePair(tenant: string, toId: string): Promise<NamePairs[]> { return this.post<NamePairs[]>('deployments/names/forget', { tenant, toId }); }
  rememberedOwners(): Promise<Record<string, OwnerChoice[]>> {
    return this.get<Record<string, OwnerChoice[]>>('deployments/owners/remembered');
  }

  forgetOwner(tenant: string, from: string): Promise<Record<string, OwnerChoice[]>> {
    return this.post<Record<string, OwnerChoice[]>>('deployments/owners/forget', { tenant, from });
  }

  gitSave(id: string, confirmRemote: string, branch: string): Promise<GitResult> {
    return this.post<GitResult>('deployments/git/save', { id, confirmRemote, branch });
  }

  /** Deploys what the deploy held back (a feature SailPoint had switched off), under the same approval. */
  deployHeldBack(id: string): Promise<JobRecord> {
    return this.post<JobRecord>(`deployments/${encodeURIComponent(id)}/held-back`, {});
  }

  /** The author or an admin cancels a deployment that hasn't been deployed. */
  withdraw(id: string, reason: string): Promise<DeploymentDetail> {
    return this.post<DeploymentDetail>(`deployments/${encodeURIComponent(id)}/withdraw`, { reason });
  }

  /** The checks after a deploy, once more. */
  verify(id: string): Promise<JobRecord> { return this.post<JobRecord>(`deployments/${encodeURIComponent(id)}/verify`, {}); }

  rollback(id: string, reason: string, deleteAdded = false, undoLater = false, only?: string[]): Promise<JobRecord> {
    return this.post<JobRecord>(`deployments/${encodeURIComponent(id)}/rollback`, { reason, deleteAdded, undoLater, ...(only ? { only } : {}) });
  }

  /** The objects of a deployment that are still deployed, to choose some for a rollback. */
  rollbackObjects(id: string): Promise<{ objects: RollbackObject[]; cutOff: string[] | null }> {
    return this.get(`deployments/${encodeURIComponent(id)}/rollback-objects`);
  }

  /** Asks SailPoint again whether this deployment's connector rules are approved. */
  checkRuleApprovals(id: string): Promise<{ rules: number; notLive: number }> {
    return this.post(`deployments/${encodeURIComponent(id)}/rule-approvals`, {});
  }

  /** After a rollback: tries again to delete the objects this deployment added that are still there. */
  retryCleanup(id: string): Promise<JobRecord> {
    return this.post<JobRecord>(`deployments/${encodeURIComponent(id)}/cleanup`, {});
  }

  /** The change report as HTML text (opened by the caller in a new tab or saved). */
  report(id: string): Promise<string> {
    return this.send<string>('GET', `deployments/${encodeURIComponent(id)}/report`, undefined, 'text');
  }

  /** Polls a background job until it finishes, reporting each step. */
  // Work on the server goes on when its page is left. The page it belongs to finds it again here, also after a reload.
  /** Remembers the running step of a page, and returns it. */
  keep(page: string, job: JobRecord): JobRecord {
    try { sessionStorage.setItem(`iscdm.job.${page}`, job.id); } catch { /* the page works without */ }
    return job;
  }
  forget(page: string): void { try { sessionStorage.removeItem(`iscdm.job.${page}`); } catch { /* nothing kept */ } }
  /** The step a page started before it was left, if the server still knows it. */
  async kept(page: string): Promise<JobRecord | null> {
    let id: string | null = null;
    try { id = sessionStorage.getItem(`iscdm.job.${page}`); } catch { /* nothing kept */ }
    if (!id) return null;
    const job = await this.job(id).catch(() => null);
    if (!job) this.forget(page);
    return job;
  }

  async waitForJob(id: string, onStep: (job: JobRecord) => void, everyMs = 1500): Promise<JobRecord> {
    for (;;) {
      const j = await this.job(id);
      onStep(j);
      if (j.status !== 'running') return j;
      await new Promise((r) => setTimeout(r, everyMs));
    }
  }

  /** quiet: the page asks automatically, which doesn't count as somebody using the app. */
  private get<T>(path: string, quiet = false): Promise<T> {
    return this.send<T>('GET', path, undefined, 'json', true, quiet);
  }

  private post<T>(path: string, body: unknown): Promise<T> {
    return this.send<T>('POST', path, body);
  }

  /**
   * Every request goes through here. The browser sends the session cookie automatically; a request that changes
   * something also carries the page's own token, which another site can't know.
   */
  private async send<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, responseType: 'json' | 'text' = 'json', again = true, quiet = false): Promise<T> {
    const headers: Record<string, string> = { ...(HERE ? { 'x-time-zone': HERE } : {}), ...(quiet ? { 'x-page-refresh': '1' } : method === 'GET' ? {} : { 'x-csrf-token': this.session.csrfToken() }) };
    try {
      return (await firstValueFrom(this.http.request(method, `/api/${path}`, { body, headers, responseType }))) as T;
    } catch (e) {
      const err = e as HttpErrorResponse;
      let answer: { error?: unknown } | null = null;
      try { answer = typeof err.error === 'string' ? JSON.parse(err.error) : err.error; } catch { /* not the app's own answer */ }
      const said = typeof answer?.error === 'string' ? localTimes(answer.error) : '';
      if (err.status === 401) this.session.ended.set(true);
      // Signed in again in another tab: take the new token and send it once more, as long as it is the same person.
      if (err.status === 403 && again && /\(csrf\)/.test(said) && (await this.session.sameStill())) return this.send<T>(method, path, body, responseType, false);
      if (err.status === 0) throw new Error("The app's server can't be reached. Check the connection and try again.");
      throw new Error(said || `Request failed (${err.status})`);
    }
  }
}
