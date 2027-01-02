import { textDiff } from '../../../../src/textdiff';
import { ImpactRow, Plan, ScopeRow } from './deployments.models';

const TYPE_LABELS: Record<string, string> = {
  SOURCE: 'Source', TRANSFORM: 'Transform', RULE: 'Cloud rule', CONNECTOR_RULE: 'Connector rule',
  IDENTITY_PROFILE: 'Identity profile', IDENTITY_OBJECT_CONFIG: 'Identity attributes', ROLE: 'Role',
  ACCESS_PROFILE: 'Access profile', WORKFLOW: 'Workflow', LIFECYCLE_STATE: 'Lifecycle state',
  GOVERNANCE_GROUP: 'Governance group', SOD_POLICY: 'SoD policy', FORM_DEFINITION: 'Form',
  NOTIFICATION_TEMPLATE: 'Notification template', PASSWORD_POLICY: 'Password policy',
  TRIGGER_SUBSCRIPTION: 'Event trigger subscription', ORG_CONFIG: 'Organization settings', BRANDING_CONFIG: 'Branding',
  ACCESS_REQUEST_CONFIG: 'Access request settings', PASSWORD_INSTRUCTION: 'Password instructions',
  SERVICE_DESK_INTEGRATION: 'Service desk integration', CONNECTOR_FILE: 'Connector file', CUSTOM_CONNECTOR: 'Custom connector', BRANDING_LOGO: 'Branding logo',
  SOURCE_SCHEDULE: 'Source schedule', SOURCE_ATTR_SYNC: 'Attribute sync', SOURCE_NCD: 'Native change detection',
  MACHINE_CLASSIFICATION: 'Machine classification', MACHINE_SUBTYPE: 'Machine account subtype', MACHINE_MAPPING: 'Machine account mappings', DELETE: 'Delete', LAUNCHER: 'Launcher', APPLICATION: 'Application',
};

/** "Transform Email Lower is used" for "TRANSFORM::Email Lower is used". Words that aren't an object type stay as they are. */
export function plainKeys(text: string | null | undefined): string {
  return (text ?? '').replace(/\b(DELETE::)?([A-Z][A-Z_]{2,})::/g, (all, del, type) => (TYPE_LABELS[type] ? `${del ? 'Delete of ' : ''}${TYPE_LABELS[type]} ` : all));
}

/** The company's time zone from Settings, as the server says it. Until then the one of this browser. */
let zone: string | undefined;
export function useZone(z: string | null | undefined): void { try { if (z) { new Intl.DateTimeFormat('en', { timeZone: z }); zone = z; } else zone = undefined; } catch { zone = undefined; } }
/** Day, month and year of a moment there. */
export const dateParts = (d: Date): { day: number; month: number; year: number } => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(d).map((x) => [x.type, Number(x.value)])); return { day: p['day'], month: p['month'], year: p['year'] }; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "EST", "IST": the short name people use. English has one for a zone in the countries it is used in only, hence the list. */
export function zoneName(d: Date): string {
  let first = '';
  for (const l of ['en-US', 'en-GB', 'en-IN', 'en-AU', 'en-NZ', 'en-ZA']) {
    const n = new Intl.DateTimeFormat(l, { timeZone: zone, timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value ?? '';
    if (/^[A-Z]{2,5}$/.test(n)) return n;
    first ||= n;
  }
  return first;
}
/** "1:00 PM EST", in the company's time zone. */
export const timeWords = (d: Date): string => `${d.toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s+/g, ' ')} ${zoneName(d)}`;
/** Times the app writes with UTC, in the time zone of this browser: "30 Dec 2026, 1:00 PM EST". */
export function localTimes(text: string): string {
  const say = (d: Date) => { const p = dateParts(d); return `${p.day} ${MONTHS[p.month - 1]} ${p.year}, ${timeWords(d)}`; };
  return text
    .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z\b/g, (all) => (Number.isNaN(Date.parse(all)) ? all : say(new Date(all))))
    .replace(/\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec) (\d{4}), (\d\d):(\d\d) UTC\b/g, (_, d, m, y, h, min) => say(new Date(Date.UTC(+y, MONTHS.indexOf(m.slice(0, 3)), +d, +h, +min))))
    .replace(/\b([01]\d|2[0-3]):([0-5]\d) UTC\b/g, (_, h, min) => { const d = new Date(); d.setUTCHours(+h, +min, 0, 0); return timeWords(d); });
}

export function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

/** Object types grouped the way people look for them when choosing what to deploy. */
export const TYPE_KINDS: { id: string; label: string; types: string[] }[] = [
  { id: 'access', label: 'Identities and access', types: ['ROLE', 'ACCESS_PROFILE', 'APPLICATION', 'IDENTITY_PROFILE', 'IDENTITY_OBJECT_CONFIG', 'LIFECYCLE_STATE', 'GOVERNANCE_GROUP', 'SOD_POLICY'] },
  { id: 'sources', label: 'Sources and connectors', types: ['SOURCE', 'SOURCE_SCHEDULE', 'SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_SUBTYPE', 'MACHINE_CLASSIFICATION', 'MACHINE_MAPPING', 'TRANSFORM', 'RULE', 'CONNECTOR_RULE', 'SERVICE_DESK_INTEGRATION'] },
  { id: 'automation', label: 'Workflows and forms', types: ['WORKFLOW', 'FORM_DEFINITION', 'NOTIFICATION_TEMPLATE', 'TRIGGER_SUBSCRIPTION'] },
  { id: 'tenant', label: 'Tenant settings', types: ['ORG_CONFIG', 'BRANDING_CONFIG', 'ACCESS_REQUEST_CONFIG', 'PASSWORD_POLICY', 'PASSWORD_INSTRUCTION'] },
];
/** Types that exist once per tenant: deploying one replaces the target's setting. */
export const TENANT_SETTING_TYPES = new Set(['ORG_CONFIG', 'BRANDING_CONFIG', 'ACCESS_REQUEST_CONFIG', 'PASSWORD_INSTRUCTION']);

export function splitKey(key: string): { type: string; name: string } {
  const i = key.indexOf('::');
  const type = i >= 0 ? key.slice(0, i) : 'UNKNOWN';
  return { type: TYPE_LABELS[type] ?? type, name: i >= 0 ? key.slice(i + 2) : key };
}

export function show(value: unknown, max = 80): string {
  if (value === null || value === undefined) return '-';
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > max ? `${s.slice(0, max - 1)}...` : s;
}

export function scopeRows(plan: Plan, maxFieldsPerObject = 200): ScopeRow[] {
  const rows: ScopeRow[] = [];
  for (const key of plan.adds) {
    if (key.startsWith('DELETE::')) {
      const inner = splitKey(key.slice('DELETE::'.length));
      rows.push({ objectName: inner.name, objectType: inner.type, change: 'Delete', field: 'whole object', now: `in ${plan.target}`, after: 'deleted (saved first)' });
      continue;
    }
    const { type, name } = splitKey(key);
    if (key.startsWith('CONNECTOR_FILE::') || key.startsWith('BRANDING_LOGO::') || key.startsWith('CUSTOM_CONNECTOR::')) {
      rows.push({ objectName: name, objectType: type, change: 'Upload', field: 'file', now: '', after: 'uploaded if new or changed' });
      continue;
    }
    rows.push({ objectName: name, objectType: type, change: 'Add', field: 'whole object', now: `not in ${plan.target}`, after: 'added' });
  }
  for (const [key, changes] of Object.entries(plan.modifies)) {
    const { type, name } = splitKey(key);
    changes.slice(0, maxFieldsPerObject).forEach((c) => {
      const diff = textDiff(c.target, c.bundle);
      rows.push({ objectName: name, objectType: type, change: 'Modify', field: c.path, now: show(c.target), after: show(c.bundle), ...(diff ? { diff } : {}) });
    });
    if (changes.length > maxFieldsPerObject) {
      rows.push({ objectName: name, objectType: type, change: 'Modify', field: `+${changes.length - maxFieldsPerObject} more fields`, now: '', after: '' });
    }
  }
  return rows;
}

export function impactRows(plan: Plan): ImpactRow[] {
  const rows: ImpactRow[] = [];
  for (const [profile, entry] of Object.entries(plan.impact?.profiles ?? {})) {
    for (const [id, info] of Object.entries(entry.identities)) {
      for (const [attr, ch] of Object.entries(info.changes)) {
        rows.push({ profile, identity: info.name || id, attribute: attr, now: show(ch.from), after: show(ch.to) });
      }
    }
  }
  return rows;
}

/** "Today, 8:12 AM", "Yesterday, 4:31 PM" or "Dec 23, 11:05 AM", in this person's own clock. */
export function when(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const now = new Date(), p = dateParts(d), t = dateParts(now), dayNumber = (x: { day: number; month: number; year: number }) => Date.UTC(x.year, x.month - 1, x.day) / 86_400_000;
  const days = dayNumber(t) - dayNumber(p), time = timeWords(d);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return `${MONTHS[p.month - 1]} ${p.day}${p.year === t.year ? '' : `, ${p.year}`}, ${time}`;
}

/** "2 roles, 1 transform" for a list of object keys. */
export function typeCounts(keys: string[]): { type: string; label: string; count: number }[] {
  const n = new Map<string, number>();
  for (const k of keys) n.set(k.split('::')[0], (n.get(k.split('::')[0]) ?? 0) + 1);
  return [...n].map(([type, count]) => ({ type, count, label: plural(typeLabel(type).toLowerCase(), count) })).sort((a, b) => b.count - a.count);
}
export function plural(word: string, n: number): string {
  if (n === 1) return word;
  return /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|ch|sh)$/.test(word) ? word : `${word}s`;
}
export const typeWords = (keys: string[]): string => typeCounts(keys).map((t) => `${t.count} ${t.label}`).join(', ');

export const EVENT_LABELS: Record<string, string> = {
  'evidence-downloaded': 'Evidence exported', 'approved-in-app': 'Approval read from the app', 'approval-given-out': 'Approval given to the pipeline',
  planned: 'Planned', approve: 'Approved', reject: 'Rejected', 'sent-back': 'Sent back for changes', uploaded: 'Uploaded to Config Hub',
  'draft-ready': 'Draft created', deployed: 'Deployed', verified: 'Verified', 'verify-could-not-run': 'The checks could not run', 'found-after-error': 'In the tenant, although SailPoint answered with an error', 'rolled-back': 'Rolled back', 'rolled-back-part': 'Some objects rolled back', 'rollback-asked': 'Rollback held: objects were changed since the deploy', 'cleanup-retried': 'Deletes tried again',
  'apply-blocked': 'Deploy stopped by a check', requested: 'Plan requested', 'checked-again': 'Checked again before the deployment', 'priority-moved': 'An identity profile got the next free priority', 'earlier-version': 'Brings back an earlier version', 'found-after-stop': 'Found in the tenant after a stop', 'import-in-parts': 'Imported in parts', 'left-for-later': 'Left for later', 'plan-failed': 'Plan stopped', 'plan-waiting': 'Plan waits for the limits of SailPoint', 'rename-asked': 'Rename asked for', 'resume-skipped': 'Not resumed by itself', 'resumed-automatically': 'Resumed by itself', 'rollback-not-read-back': 'Rollback could not be read back', 'step-reminder': 'Reminder of a step still to do', 'planned-for': 'Planned time set', 'started-off-plan': 'Not started at the planned time', 'step-not-done': 'Step marked done, but not done in the tenant', 'waits-for-check': 'Waits for the developer\'s check', checked: 'Checked and sent for approval', 'approval-reminder': 'Approvers reminded', 'step-done': 'Step after the deployment done', imported: 'Imported', 'draft-waiting': 'Waiting for a draft',
  'deploy-waiting': 'Deploy waiting for ISC rate limit', 'rollback-waiting': 'Rollback waiting for ISC rate limit',
  'deploy-paused': 'Deploy paused part-way', 'resume-scheduled': 'Goes on by itself later', 'withdrawn': 'Withdrawn', 're-planned': 'Fixed and planned again', 'owners-chosen': 'Owner chosen in the target', 'needs-fixing': 'Plan needs fixing (not sent for approval)',
  'still-running': 'Still running at SailPoint', 'held-back': 'Held back (refused by the target)',
  'app-closed-while-running': 'App closed while a step was running', 'held-back-deployed': 'Held-back objects deployed', 'held-back-still-refused': 'Held-back objects tried again (still refused)', 'held-back-refused': 'Held-back objects not deployed (changed since the plan)', 'deploy-resumed': 'Deploy resumed', 'resume-refused': 'Resume refused (too late)',
  'paused-reminder': 'Reminder: deploy still paused', 'tasks-running': 'SailPoint tasks were running',
  watched: 'Re-checked after deploy', 'watch-failed': 'Re-check could not run', 'evidence-exported': 'Evidence exported',
  notified: 'Notified', 'ticket-evidence': 'Evidence put on the change ticket', 'ticket-closed': 'Change ticket closed', 'ticket-checked': 'Change ticket checked', 'ticket-update-failed': 'Change ticket not updated', 'ticket-refused': 'Deploy stopped by the change ticket', 'ticket-updated': 'Change ticket updated',
  'deploy-failed': 'Deploy failed', deleted: 'Deleted', 'restored-objects': 'Objects restored',
  'secrets-to-enter': 'Secrets to enter in SailPoint', 'secret-supplied': 'Secret supplied (not saved)', 'secrets-typed': 'Secrets typed on the deploy screen (not saved)',
  'secret-lost': 'Secret lost in a write (stopped)', 'source-tested': 'Source connection tested', 'connector-uploaded': 'Connector uploaded', 'approval-lapsed': 'An approval no longer counts: the account is disabled', 'connector-created': 'Custom connector created', 'connector-version': 'Version of a custom connector put into use', 'connector-deleted': 'Empty custom connector deleted again',
  'workflow-left-off': 'Workflow left switched off', 'fields-kept': 'Fields SailPoint lets nobody change', 'schema-attributes-kept': 'Attributes SailPoint keeps in the schema', 'confighub-backup': 'Config Hub backup taken', 'confighub-backup-before': 'Config Hub backup before the deploy', 'confighub-record': 'Config Hub record kept',
};

export const CHECK_LABELS: Record<string, string> = {
  source_checks: 'Source connections', source_check_depth: 'Source check depth', sod: 'Separation of duties',
  access_impact: 'Who gains or loses access', test_identities: 'Test identities', auto_test_identities_per_group: 'Picked per group',
  import_preview: 'SailPoint import preview', config_check_after_deploy: 'Configuration check after deploy',
  verify_wait_seconds: 'Wait before verifying (s)', on_verify_failure: 'If verification fails', watch_after_hours: 'Re-check after (hours)',
};

export const CHECK_VALUES: Record<string, string> = {
  related: 'Sources this change touches', all: 'All sources', none: 'None', connection: 'Connection', deep: 'Deep',
  test_identities: 'Test identities', tenant: 'Test identities and everyone', manual: 'Listed only', auto: 'Listed and picked automatically',
  report: 'Report only', rollback: 'Roll back', rollback_delete: 'Roll back and delete added', true: 'On', false: 'Off',
};

/** Saves a base64 file the engine made (a .zip) through the browser's download. */
export function saveBase64(name: string, base64: string, type = 'application/zip'): void {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const STATUS_TEXT: Record<string, string> = {
  'Waiting for the developer': 'The plan is ready. The developer reads its technical points and sends it for approval; nobody is asked to approve before that.',
  'Waiting for approval': 'The plan is ready and waits for an approver, who finds it under Approvals. Nothing has been written to the tenant yet.',
  'Nothing to deploy': 'The target already matches this plan, so there is nothing to approve or deploy. Withdraw it, or plan again with other objects.',
  'Needs fixing': 'The plan has problems that must be fixed before it can be approved. Open it to see each problem and what to do.',
  'Being planned again': 'The plan is being made again. Any earlier approval is no longer valid.',
  'Planning again failed': 'The plan could not be made again. Open it to see why.',
  'No approval needed, not deployed': 'No approval is needed, according to Settings. Nothing has been written to the tenant yet. A deployer can open it and press Deploy.',
  'Approved, not deployed': 'It is approved. Nothing has been written to the tenant yet. A deployer can open it and press Deploy.',
  'Changes requested': 'An approver sent it back and said what to change. Nothing was written to the tenant. The author opens it, presses "Change and plan again", and the new plan goes to the approvers.',
  Rejected: 'An approver rejected it and gave a reason. Nothing was written to the tenant. Correct it and plan it again.',
  Withdrawn: 'It was cancelled before it was deployed. Nothing was written to the tenant. It stays here as a record.',
  Deploying: 'It is being written to the tenant right now.',
  'Rolling back': 'The changes of this deployment are being undone in the tenant right now.',
  'Deploy paused part-way': 'Some objects were written to the tenant, and the rest follows later. Open it to see why it paused and when it continues, to resume it now, or to roll it back.',
  'Rollback stopped part-way': 'The rollback was cut off before its end, for example because the app was closed. Open it and roll back again to finish it.',
  'Deploy stopped part-way': 'Some objects were written to the tenant before a problem stopped the deployment. Open it to continue or to roll it back.',
  'Deployed, not verified': 'It was deployed, but the checks afterwards have not run yet. Open it and press "Run the checks again".',
  'Deployed and verified': 'It was deployed, and all checks afterwards passed.',
  'Post-deployment verification failed': 'It was deployed, but one of the checks afterwards did not pass. The reason is shown with it. Correct the problem and run the checks again, or roll it back.',
  'Needs attention after deploy': 'All checks passed after the deployment, but a later check found a problem, such as a source that stopped working.',
  'Deployed, connector rule waits for approval in SailPoint': 'Everything else was deployed. SailPoint keeps new and changed connector rules on hold until an admin approves them there, under Approvals, Connector Rules. That can\'t be the person whose access the app uses. Until then a new rule is missing, and a changed rule runs its old code.',
  'Deployed, but a connector rule is not live': 'Everything else was deployed, but SailPoint refused a connector rule, or its approval expired. Correct the rule and deploy it again.',
  'Rolled back': 'It was deployed, and its changes were undone afterwards. Open it to see exactly what was done and whether anything is left to do.',
};

/** The status as it is shown. A plan that a pipeline has approved automatically waits there, not here. */
export function shownStatus(status: string, pipeline?: { tool: string; approveIn: string } | null): string {
  return status === 'Waiting for approval' && pipeline?.approveIn === 'pipeline' ? `Waiting for approval in ${pipeline.tool}` : status;
}

/** What a status means and who has to do something, for whoever points at it or chooses it. */
export function statusText(status: string): string {
  const [, plain, held] = /^(.*?)(?:, (\d[\d,]*) held back)?$/.exec(status) ?? [];
  return (STATUS_TEXT[plain] ?? '') + (held ? ` ${held} of its objects ${held === '1' ? 'was' : 'were'} refused by SailPoint and left out. Open it to see why.` : '');
}

export const RISK_TEXT = 'Counted from what the plan changes: sources, people who gain or lose access, deletes and settings of the whole tenant. Open it to see the reasons.';

/** Fields whose name in SailPoint says little to somebody who doesn't write code. */
const FIELD_LABELS: Record<string, string> = {
  useTLSForIQService: 'TLS for IQService',
  managementWorkgroup: 'Management group', managerCorrelationMapping: 'Manager correlation', accountCorrelationConfig: 'Account correlation',
  managerCorrelationRule: 'Manager correlation rule', accountCorrelationRule: 'Account correlation rule', beforeProvisioningRule: 'Before provisioning rule',
  connectorAttributes: 'Connection settings', cluster: 'Virtual appliance cluster', clusterRef: 'Virtual appliance cluster', owner: 'Owner', ownerRef: 'Owner',
  accessProfileIds: 'Access profiles', deleteThreshold: 'Delete threshold', cronExpression: 'Schedule', policyQuery: 'Query', attributeSources: 'Where its value comes from', passwordPolicies: 'Password policies',
};

/** "Management group (managementWorkgroup)": the plain words, and the name SailPoint's API and the files in Git use. */
export function fieldWords(path: string): string {
  // What stands in brackets says which item of a list it is.
  const words = path.replace(/^objectAttributeDetails\[([^\]]+)\]/, (_all, name) => `Identity attribute ${name}`).replace(/\[[^\]]*\]/g, '').split('.').map((bare) => {
    if (bare.startsWith('Identity attribute ')) return bare;
    const w = FIELD_LABELS[bare] ?? bare.replace(/_/g, ' ').replace(/([a-z0-9])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$1$2 ').replace(/\bIQ Service\b/g, 'IQService').replace(/ ([A-Z])(?=[a-z]|$|\s)/g, (_all, c) => ` ${c.toLowerCase()}`);
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' / ').replace(/ \/ ([A-Z])(?=[a-z])/g, (_all, c) => ` / ${c.toLowerCase()}`);
  return words.toLowerCase() === path.toLowerCase() ? words : `${words} (${path})`;
}

/** Fields that differ, as one text. */
export const fieldList = (paths: string[], max = 10): string =>
  paths.slice(0, max).map(fieldWords).join(', ') + (paths.length > max ? ` and ${paths.length - max} more` : '');

/** A moment as the box for a date and a time shows it, in the company's time zone. */
export function toLocalBox(iso?: string | null): string {
  if (!iso) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p['year']}-${p['month']}-${p['day']}T${p['hour']}:${p['minute']}`;
}
/** And back: what was typed there, as a moment. */
export function fromLocalBox(v: string): string {
  let t = Date.parse(`${v}:00Z`);
  // Twice, because the distance to UTC can be another one on that day.
  for (let i = 0; i < 2; i++) t += Date.parse(`${v}:00Z`) - Date.parse(`${toLocalBox(new Date(t).toISOString())}:00Z`);
  return new Date(t).toISOString();
}
