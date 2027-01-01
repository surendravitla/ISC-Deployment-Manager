/**
 * The app's requests as one table. The web server (server/) passes each screen request (method, path, body) here
 * unchanged. Every engine function checks who may do what; this only maps requests to calls.
 */
import { mustBeThere } from './shared';
import * as E from './engine';
import type { EngineOptions } from './engine';
import type { Viewer } from './roles';

export interface Reply { status: number; body: unknown }

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const deps = (v: unknown): 'all' | 'required' | false => (v === 'all' ? 'all' : v === 'required' ? 'required' : false);

type Handler = (o: EngineOptions, v: Viewer, p: Record<string, string>, b: Record<string, unknown>) => unknown;
interface Route { method: string; pattern: RegExp; names: string[]; status?: number; handle: Handler }

function route(method: string, path: string, handle: Handler, status?: number): Route {
  const names: string[] = [];
  const pattern = new RegExp(`^${path.replace(/:([a-zA-Z]+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`);
  return { method, pattern, names, handle, status };
}

const ROUTES: Route[] = [
  route('GET', '/deployments', (o) => E.shownDeployments(o)),
  route('POST', '/deployments/find', (o, _v, _p, b) => E.findInDeployments(o, text(b.q))),
  route('POST', '/deployments', (o, v, _p, b) => E.startPlan(o, v, {
    ticket: text(b.ticket), title: text(b.title), keys: strings(b.keys), canaries: strings(b.canaries),
    checks: obj(b.checks) as any, stage: text(b.stage) || undefined, includeDependencies: deps(b.includeDependencies),
    replace: text(b.replace) || undefined, restore: obj(b.restore) ? { run: text(obj(b.restore)!.run), side: obj(b.restore)!.side === 'after' ? 'after' : 'before' } : undefined, gitRef: typeof b.gitRef === 'string' ? b.gitRef : undefined, nameAnswers: obj(b.nameAnswers) ? Object.fromEntries(Object.entries(obj(b.nameAnswers)!).filter(([, x]) => x === 'yes' || x === 'no')) as Record<string, 'yes' | 'no'> : undefined, exception: text(b.exception) || undefined, replaceSecrets: typeof b.replaceSecrets === 'boolean' ? b.replaceSecrets : undefined,
    rename: obj(b.rename) ? { key: text(obj(b.rename)!.key), to: text(obj(b.rename)!.to) } : undefined,
    workflowState: ['', 'follow', 'off'].includes(b.workflowState as string) ? b.workflowState as '' | 'follow' | 'off' : undefined,
    attachments: Array.isArray(b.attachments) ? b.attachments : undefined, deletes: strings(b.deletes),
    owners: Array.isArray(b.owners) ? b.owners : undefined, rememberOwners: b.rememberOwners === true, replaceOwn: b.replaceOwn === true, rememberFor: strings(b.rememberFor),
    leftForLater: Array.isArray(b.leftForLater) ? b.leftForLater : undefined,
  }), 202),
  route('GET', '/deployments/tenants', (o, v) => E.tenantsToCompare(o, v)),
  route('GET', '/deployments/compare', (o, v) => E.lastTenantCompare(o, v)),
  route('POST', '/deployments/compare', (o, v, _p, b) => E.startTenantCompare(o, v, text(b.left), text(b.right)), 202),
  route('POST', '/deployments/rename/objects', (o, v, _p, b) => E.renameObjects(o, v, { q: text(b.q), stage: text(b.stage) })),
  route('POST', '/deployments/versions/names', (o, v, _p, b) => E.objectsWithVersions(o, v, text(b.stage) || undefined)),
  route('POST', '/deployments/versions', (o, v, _p, b) => E.objectVersions(o, v, text(b.key), text(b.stage) || undefined)),
  route('POST', '/deployments/owners/find', (o, v, _p, b) => E.findOwners(o, v, { q: text(b.q), stage: text(b.stage) || undefined })),
  route('POST', '/deployments/names/preview', (o, v, _p, b) => E.previewName(o, v, { type: text(b.type), from: text(b.from), names: obj(b.names) as Record<string, string> | undefined })),
  route('POST', '/deployments/names/pairs', (o, v, _p, b) => E.namePairs(o, v, text(b.q))),
  route('POST', '/deployments/names/forget', (o, v, _p, b) => E.forgetNamePair(o, v, { tenant: text(b.tenant), toId: text(b.toId) })),
  route('GET', '/deployments/owners/remembered', (o, v) => E.rememberedOwners(o, v)),
  route('POST', '/deployments/owners/forget', (o, v, _p, b) => E.forgetOwner(o, v, { tenant: text(b.tenant), from: text(b.from) })),
  route('GET', '/deployments/capabilities', (o, v) => E.capabilities(o, v)),
  route('GET', '/deployments/compared', (o, v) => E.comparedWhen(o, v)),
  route('GET', '/deployments/scan', (o) => E.getScan(o)),
  route('GET', '/deployments/scan/git', (o) => E.getScan(o, true)),
  route('POST', '/deployments/scan', (o, v, _p, b) => E.startScan(o, v, { git: b.from === 'git', ref: text(b.ref) || undefined }), 202),
  route('POST', '/deployments/estimate', (o, _v, _p, b) => E.estimate(o, { checks: obj(b.checks) as any, objects: Number(b.objects) || 1, canaries: Number(b.canaries) || 0 })),
  route('POST', '/deployments/overlaps', (o, _v, _p, b) => E.overlapsForKeys(o, strings(b.keys), text(b.stage) || undefined)),
  route('POST', '/deployments/dependencies', (o, v, _p, b) => E.dependencies(o, v, strings(b.keys), b.from === 'git')),
  route('GET', '/deployments/drift', (o, v) => E.driftStatus(o, v)),
  route('GET', '/deployments/drift/history', (o, v) => E.outsideHistory(o, v)),
  route('POST', '/deployments/drift/check', (o, v, _p, b) => E.startDriftCheck(o, v, text(b.stage) || undefined), 202),
  route('POST', '/deployments/drift/accept', (o, v, _p, b) => E.acceptDriftNow(o, v, text(b.stage) || undefined, text(b.reason))),
  route('POST', '/deployments/drift/bring-back', (o, v, _p, b) => E.bringBack(o, v, { stage: text(b.stage) || undefined, ticket: text(b.ticket) }), 202),
  route('POST', '/deployments/drift/record', (o, v, _p, b) => E.recordInGit(o, v, { stage: text(b.stage) || undefined }), 202),
  route('GET', '/deployments/approvals', (o, v) => E.approvalQueue(o, v)),
  route('GET', '/deployments/digest', (o) => E.buildDigest(o)),
  route('GET', '/deployments/settings', (o, v) => E.getSettings(o, v)),
  route('PUT', '/deployments/settings', (o, v, _p, b) => E.saveSettings(o, v, obj(b.settings) ?? {}, text(b.version))),
  route('POST', '/deployments/settings/rules/:id/confirm', (o, v, p) => E.confirmRules(o, v, p.id)),
  route('POST', '/deployments/settings/rules/:id/refuse', (o, v, p) => E.refuseRules(o, v, p.id)),
  route('PUT', '/deployments/settings/connections', (o, v, _p, b) => E.saveConnectionSettings(o, v, Array.isArray(b.changes) ? b.changes : [])),
  route('POST', '/deployments/settings/connections/test', (o, v, _p, b) => E.testConnection(o, v, text(b.prefix))),
  route('POST', '/deployments/settings/free-space', (o, v, _p, b) => E.freeUpSpace(o, v, b as any)),
  route('POST', '/deployments/settings/connections/look', (o, v) => E.lookAtCredentials(o, v)),
  route('GET', '/deployments/platform', (o, v) => E.getPlatform(o, v)),
  route('POST', '/deployments/attachments', (o, v, _p, b) => E.attachFile(o, v, { name: text(b.name), content: text(b.content), kind: text(b.kind) })),
  route('POST', '/deployments/values/table', (o, v, _p, b) => E.valueTable(o, v, { tenant_values: b.tenant_values, secret_env: b.secret_env, rows: b.rows, csv: text(b.csv), properties: text(b.properties), tenant: text(b.tenant), xlsx: text(b.xlsx), make: text(b.make), tenant_names: b.tenant_names })),
  route('POST', '/deployments/values/find', (o, v, _p, b) => E.startFindValues(o, v, strings(b.keys)), 202),
  route('GET', '/deployments/credentials', (o, v) => E.listCredentials(o, v)),
  route('POST', '/deployments/credentials', (o, v, _p, b) => E.requestCredential(o, v, { stage: text(b.stage), query: text(b.query), ticket: text(b.ticket), title: text(b.title), places: strings(b.places) })),
  route('POST', '/deployments/credentials/find', (o, v, _p, b) => E.startFindCredential(o, v, { stage: text(b.stage), query: text(b.query) }), 202),
  route('GET', '/deployments/credentials/:id', (o, v, p) => E.getCredential(o, v, p.id)),
  route('POST', '/deployments/credentials/:id/decision', (o, v, p, b) => E.decideCredential(o, v, p.id, text(b.decision), text(b.comment))),
  route('POST', '/deployments/credentials/:id/withdraw', (o, v, p) => E.withdrawCredential(o, v, p.id)),
  route('POST', '/deployments/credentials/:id/replace', (o, v, p, b) => E.startReplaceCredential(o, v, p.id, { value: typeof b.value === 'string' ? b.value : '', only: strings(b.only) }), 202),
  route('POST', '/deployments/credentials/:id/check', (o, v, p) => E.startCheckCredential(o, v, p.id), 202),
  route('POST', '/deployments/credentials/:id/undo', (o, v, p) => E.startUndoCredential(o, v, p.id), 202),
  route('POST', '/deployments/evidence-zip', (o, v, _p, b) => E.evidenceOfDeployments(o, v, strings(b.ids))),
  route('GET', '/deployments/pipeline-keys', (o, v) => E.pipelineKeys(o, v)),
  route('POST', '/deployments/pipeline-keys', (o, v, _p, b) => E.addPipelineKey(o, v, text(b.name), b.approve === true)),
  route('POST', '/deployments/pipeline-keys/:id', (o, v, p, b) => E.changePipelineKey(o, v, p.id, { approve: typeof b.approve === 'boolean' ? b.approve : undefined, reviewed: typeof b.reviewed === 'boolean' ? b.reviewed : undefined, remove: b.remove === true })),
  route('GET', '/deployments/safety', (o, v) => E.safetyResults(o, v)),
  route('POST', '/deployments/safety-check', (o, v, _p, b) => E.safetyCheck(o, v, text(b.source)), 202),
  route('POST', '/deployments/git/preview', (o, v, _p, b) => E.startGitPreview(o, v, { keys: strings(b.keys), side: text(b.side) }), 202),
  route('GET', '/deployments/git/:id', (o, v, p) => E.preparedExport(o, v, p.id)),
  route('GET', '/deployments/git/:id/zip', (o, v, p) => E.gitZip(o, v, p.id)),
  route('POST', '/deployments/git/save', (o, v, _p, b) => E.gitSave(o, v, { id: text(b.id), confirmRemote: text(b.confirmRemote), branch: text(b.branch) })),
  route('POST', '/deployments/platform', (o, v, _p, b) => E.changePlatform(o, v, {
    tenant: text(b.tenant), action: text(b.action) as 'mark-fixed' | 'restore-limit' | 'dismiss',
    feature: text(b.feature) || undefined, call: text(b.call) || undefined, notice: text(b.notice) || undefined,
  })),
  route('GET', '/deployments/templates', (o, v) => E.listTemplates(o, v)),
  route('POST', '/deployments/templates', (o, v, _p, b) => E.saveTemplate(o, v, {
    name: text(b.name), description: text(b.description), title: text(b.title), keys: strings(b.keys), canaries: strings(b.canaries),
    checks: obj(b.checks) as any, includeDependencies: deps(b.includeDependencies),
  })),
  route('DELETE', '/deployments/templates/:templateId', (o, v, p) => E.deleteTemplate(o, v, p.templateId)),
  route('GET', '/deployments/jobs/:jobId', (o, _v, p) => E.jobStatus(o, p.jobId)),
  route('GET', '/deployments/support-bundle', (o, v) => E.supportBundle(o, v)),
  route('POST', '/deployments/problem-text', (o, v, _p, b) => E.problemText(o, v, text(b.said) ?? '', text(b.id) || undefined)),
  route('GET', '/deployments/:id/support-bundle', (o, v, p) => E.supportBundle(o, v, p.id)),
  route('GET', '/deployments/:id/change-request', (o, v, p) => E.changeRequest(o, p.id, v)),
  route('GET', '/deployments/:id/evidence-zip', (o, v, p) => E.evidenceZipNow(o, p.id, v)),
  route('GET', '/deployments/:id', (o, v, p) => E.getDeployment(o, p.id, v)),
  route('GET', '/deployments/:id/planning', (o, v, p) => E.planningOf(o, v, p.id)),
  route('GET', '/deployments/:id/people', (o, v, p) => E.peopleOf(o, v, p.id)),
  route('GET', '/deployments/:id/progress', (o, _v, p) => E.deployProgress(o, p.id)),
  route('GET', '/deployments/:id/report', (o, _v, p) => E.reportHtml(o, p.id)),
  route('POST', '/deployments/:id/checked', (o, v, p, b) => E.sendForApproval(o, p.id, v, b)),
  route('GET', '/deployments/:id/members/:ref', (o, v, p) => E.groupInSource(o, p.id, v, p.ref)),
  route('POST', '/deployments/:id/planned-for', (o, v, p, b) => E.setPlannedFor(o, p.id, v, text(b.at))),
  route('POST', '/deployments/:id/steps/:ref/done', (o, v, p) => E.stepDone(o, p.id, v, p.ref)),
  route('POST', '/deployments/:id/decision', (o, v, p, b) => E.decide(o, p.id, v, text(b.decision), text(b.comment), text(b.seen), b.read === true)),
  route('POST', '/deployments/:id/deploy', (o, v, p, b) => E.startDeploy(o, p.id, v, obj(b) as any), 202),
  route('POST', '/deployments/:id/verify', (o, v, p) => E.startVerify(o, p.id, v), 202),
  route('POST', '/deployments/:id/held-back', (o, v, p) => E.startDeployHeldBack(o, p.id, v), 202),
  route('POST', '/deployments/:id/withdraw', (o, v, p, b) => E.withdraw(o, p.id, v, text(b.reason))),
  route('POST', '/deployments/:id/rollback', (o, v, p, b) => E.startRollback(o, p.id, v, text(b.reason), b.deleteAdded !== false, b.undoLater === true, Array.isArray(b.only) ? strings(b.only) : undefined), 202),
  route('GET', '/deployments/:id/rollback-objects', (o, v, p) => E.rollbackObjects(o, p.id, v)),
  route('POST', '/deployments/:id/rule-approvals', (o, v, p) => E.checkRuleApprovals(o, p.id, v)),
  route('POST', '/deployments/:id/cleanup', (o, v, p) => E.startRetryCleanup(o, p.id, v), 202),
  route('POST', '/deployments/:id/next-stage', (o, v, p, b) => E.startNextStage(o, p.id, v, { canaries: strings(b.canaries) }), 202),
  route('POST', '/deployments/:id/evidence', (o, v, p) => E.exportEvidenceNow(o, p.id, v)),
  route('POST', '/deployments/:id/template', (o, v, p, b) => E.templateFromDeployment(o, p.id, v, text(b.name))),
];

/** The status of an answer to a failed request. An IscError is written for people (what the app refuses in its own words, or what SailPoint answered): it is always shown. */
export function statusFor(err: unknown): number {
  const own = (err as { status?: unknown }).status, ours = (err as Error).name === 'IscError';
  if (typeof own !== 'number') return ours ? 422 : 500;
  // SailPoint refusing a connection of the app is not the end of the person's own sign-in, which is what 401 means to the screens.
  return ours && (own === 401 || own === 500) ? 502 : own;
}

/**
 * Answers one request. `viewer` is null when nobody is signed in. Errors come back as { status, body: { error } }
 * with the engine's plain-language message; unexpected ones as 500 with a generic message (logged by the host).
 */
export async function handleRequest(o: EngineOptions, viewer: Viewer | null, method: string, path: string, body: unknown, log: (e: unknown) => void = () => undefined): Promise<Reply> {
  if (!viewer) return { status: 401, body: { error: 'Sign in first.' } };
  const clean = path.replace(/^\/?(api\/)?/, '/').replace(/\?.*$/, '').replace(/\/+$/, '');
  const m = method.toUpperCase();
  for (const r of ROUTES) {
    if (r.method !== m) continue;
    const hit = r.pattern.exec(clean);
    if (!hit) continue;
    const params: Record<string, string> = {};
    try { r.names.forEach((n, i) => { params[n] = decodeURIComponent(hit[i + 1]); }); } catch { return { status: 400, body: { error: 'This address is not written correctly.' } }; }
    try {
      mustBeThere(o.dataDir ?? '');
      await E.mustOpen(o, viewer);
      // With a settings lock in the target tenant, nothing but reading and an admin's save happens on other settings.
      if (m !== 'GET' && clean !== '/deployments/settings') await E.mustMatchLock(o);
      return { status: r.status ?? 200, body: await r.handle(o, viewer, params, obj(body) ?? {}) };
    } catch (err) {
      const code = statusFor(err);
      if (code === 500) log(err);
      return { status: code, body: { error: code === 500 ? 'The deployment engine hit an error. Check the app\'s log.' : (err as Error).message } };
    }
  }
  return { status: 404, body: { error: 'Not found' } };
}

/** The way in for pipelines, with a key instead of a sign-in (server/app.ts). */
export { pipelineKey, handlePipeline } from './engine';

/** Every request the app answers, for the tests that go through all of them. */
export const requestList = (): string[] => ROUTES.map((r) => `${r.method} ${r.pattern.source.replace(/^\^|\$$/g, '').replace(/\\\//g, '/').replace(/\(\[\^\/\]\+\)/g, ':x')}`);
