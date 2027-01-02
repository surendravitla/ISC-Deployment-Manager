/** Object names the way people say them, for messages. Files, settings and commands keep TYPE::name. */
export const TYPE_LABELS: Record<string, string> = {
  SOURCE: 'Source', TRANSFORM: 'Transform', RULE: 'Cloud rule', CONNECTOR_RULE: 'Connector rule',
  IDENTITY_PROFILE: 'Identity profile', IDENTITY_OBJECT_CONFIG: 'Identity attributes', ROLE: 'Role',
  ACCESS_PROFILE: 'Access profile', WORKFLOW: 'Workflow', LIFECYCLE_STATE: 'Lifecycle state',
  GOVERNANCE_GROUP: 'Governance group', SOD_POLICY: 'SoD policy', FORM_DEFINITION: 'Form',
  NOTIFICATION_TEMPLATE: 'Notification template', PASSWORD_POLICY: 'Password policy',
  TRIGGER_SUBSCRIPTION: 'Event trigger subscription', ORG_CONFIG: 'Organization settings', BRANDING_CONFIG: 'Branding',
  ACCESS_REQUEST_CONFIG: 'Access request settings', PASSWORD_INSTRUCTION: 'Password instructions',
  SERVICE_DESK_INTEGRATION: 'Service desk integration', CONNECTOR_FILE: 'Connector file', CUSTOM_CONNECTOR: 'Custom connector', BRANDING_LOGO: 'Branding logo',
  SOURCE_SCHEDULE: 'Source schedule', SOURCE_ATTR_SYNC: 'Attribute sync', SOURCE_NCD: 'Native change detection',
  MACHINE_CLASSIFICATION: 'Machine classification', MACHINE_SUBTYPE: 'Machine account subtype', MACHINE_MAPPING: 'Machine account mappings', LAUNCHER: 'Launcher', APPLICATION: 'Application',
};

/** "Transform Email Lower is used" for "TRANSFORM::Email Lower is used". Words that aren't an object type stay as they are. */
export function plainKeys(text: string): string {
  return text.replace(/\b(DELETE::)?([A-Z][A-Z_]{2,})::/g, (all, del, type) => (TYPE_LABELS[type] ? `${del ? 'Delete of ' : ''}${TYPE_LABELS[type]} ` : all));
}

/** "Transforms (500): a, b, c and 497 more; Role: d". Names a reader can take in at a glance: the page has all of them. */
export function namesByType(keys: string[], few = 3): string {
  const by = new Map<string, string[]>();
  for (const k of keys) { const [type, ...name] = k.replace(/^DELETE::/, '').split('::'); by.set(type, [...(by.get(type) ?? []), name.join('::')]); }
  return [...by].map(([type, names]) => {
    const one = TYPE_LABELS[type] ?? type, many = /y$/.test(one) ? `${one.slice(0, -1)}ies` : /s$|ing$|tion$|sync$/.test(one) && type !== 'SERVICE_DESK_INTEGRATION' && type !== 'TRIGGER_SUBSCRIPTION' ? one : `${one}s`;
    return names.length === 1 ? `${one}: ${names[0]}` : `${many} (${names.length.toLocaleString('en-US')}): ${names.length <= few + 1 ? names.join(', ') : `${names.slice(0, few).join(', ')} and ${(names.length - few).toLocaleString('en-US')} more`}`;
  }).join('; ');
}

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

/** When SailPoint runs a connector rule of this type, for which accounts. Deploying it runs nothing. */
export function ruleRuns(type: unknown): string {
  const t = String(type ?? ''), native = /^Connector(?:Before|After)(Create|Modify|Delete)$/.exec(t);
  if (native) return `It runs only for an account that SailPoint ${({ Create: 'creates', Modify: 'changes', Delete: 'deletes' } as Record<string, string>)[native[1]]}.`;
  if (/Provision/.test(t)) return 'It runs only for an account that SailPoint creates, changes or removes.';
  if (/BuildMap|Iterate|MergeMaps|Transformation|Correlation|Customization|Selector|Refresh/i.test(t)) return 'It runs for every account the next time the source is aggregated, so read the change first.';
  return 'It runs the next time the source loads or changes accounts.';
}

export interface RollbackLine { what: 'changed' | 'brought back' | 'deleted' | 'cancelled'; text: string; keys: string[] }

/** What a rollback did, a sentence for each kind of thing: set back, brought back, deleted. `adds` is the plan's list, with its planned deletes. */
export function rollbackLines(r: { restored: string[]; deleted?: string[]; requestsCancelled?: string[] }, adds: string[]): RollbackLine[] {
  const gone = new Set(adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice('DELETE::'.length).toLowerCase()));
  const back = r.restored.filter((k) => gone.has(k.toLowerCase())), changed = r.restored.filter((k) => !gone.has(k.toLowerCase())), deleted = r.deleted ?? [];
  const n = (k: string[], what: string) => `${k.length.toLocaleString('en-US')} ${what} object${k.length === 1 ? ' was' : 's were'}`;
  return ([
    { what: 'changed', keys: changed, text: `${n(changed, 'changed')} set back to ${changed.length === 1 ? 'its' : 'their'} earlier version.` },
    { what: 'brought back', keys: back, text: `${n(back, 'deleted')} created again.` },
    { what: 'deleted', keys: deleted, text: `${deleted.length.toLocaleString('en-US')} object${deleted.length === 1 ? '' : 's'} that this deployment had created ${deleted.length === 1 ? 'was' : 'were'} deleted.` },
    { what: 'cancelled', keys: r.requestsCancelled ?? [], text: `${(r.requestsCancelled ?? []).length === 1 ? '1 connector rule was still waiting for approval in SailPoint. Its request was cancelled, so nobody can approve it later.' : `${(r.requestsCancelled ?? []).length} connector rules were still waiting for approval in SailPoint. Their requests were cancelled, so nobody can approve them later.`}` },
  ] as RollbackLine[]).filter((x) => x.keys.length);
}

const fewOf = (items: string[], max: number): string => items.slice(0, max).join(', ') + (items.length > max ? ` and ${items.length - max} more` : '');

/** What exactly failed in the checks after a deployment, in sentences; empty when they passed. */
export function verifyFailure(v: { passed: boolean; newlyFailingSources: { name: string }[]; unexpectedChanges: Record<string, unknown>; configCheck?: { mismatched: Record<string, string[]>; missing: string[]; notDeleted?: string[]; needed?: Record<string, string[]> }; ownChecks?: { name: string; ok: boolean; detail: string }[] }): string {
  if (v.passed) return '';
  const differ = Object.entries(v.configCheck?.mismatched ?? {}), gone = v.configCheck?.missing ?? [], people = Object.keys(v.unexpectedChanges ?? {}), src = v.newlyFailingSources ?? [];
  const needed = v.configCheck?.needed ?? {};
  const field = (f: string) => fieldWords(f).replace(/ \(.*$/, '');
  return [
    differ.length ? `${differ.length} object${differ.length === 1 ? ' does' : 's do'} not match the plan: ${fewOf(differ.map(([k, f]) => `${plainKeys(k)} (${fewOf(f.map(field), 3)})`), 3)}.` : '',
    gone.length ? `${gone.length} object${gone.length === 1 ? ' is' : 's are'} missing in the tenant: ${fewOf(gone.map((k) => plainKeys(k) + (needed[k] ? ` (held back, and ${fewOf(needed[k].map(plainKeys), 2)} ${needed[k].length === 1 ? 'needs' : 'need'} it)` : '')), 3)}.` : '',
    v.configCheck?.notDeleted?.length ? `${v.configCheck.notDeleted.length} object${v.configCheck.notDeleted.length === 1 ? ' was' : 's were'} to be deleted and ${v.configCheck.notDeleted.length === 1 ? 'is' : 'are'} still there: ${fewOf(v.configCheck.notDeleted.map(plainKeys), 3)}.` : '',
    src.length ? `${src.length} source${src.length === 1 ? '' : 's'} can't connect: ${fewOf(src.map((s) => s.name), 3)}.` : '',
    ...(v.ownChecks ?? []).filter((x) => !x.ok).map((x) => `Your own check "${x.name}" failed: ${x.detail}`),
    people.length ? `${people.length} test ${people.length === 1 ? 'identity' : 'identities'} changed unexpectedly: ${fewOf(people, 3)}.` : '',
  ].filter(Boolean).join(' ');
}

/** SailPoint's own sentence out of a refused call: "Create WORKFLOW::A -> HTTP 400: {json}" reads "Create Workflow A: SailPoint answered: ...". */
export function plainError(text: string): string {
  const line = text.split('\n')[0];
  const m = /^(.*?) -> HTTP (\d+): (\{.*)$/s.exec(line);
  if (!m) return plainKeys(line);
  let said = '';
  try {
    const j = JSON.parse(m[3]);
    said = String(j.detailMessage ?? j.messages?.[0]?.text ?? j.message ?? j.error ?? '');
    // "Please fix the following validation errors": what is wrong stands beside it.
    const each = j.details && typeof j.details === 'object' && !Array.isArray(j.details) ? Object.values(j.details).filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
    if (each.length) said = each.slice(0, 3).join(' ');
  } catch { said = /"(?:detailMessage|text|message)":"((?:[^"\\]|\\.)*)/.exec(m[3])?.[1] ?? ''; }
  return plainKeys(`${m[1].replace(/^(\S+::[^:]+: )?(.*)$/, '$2')}: SailPoint answered with an error (HTTP ${m[2]})${said ? `: ${said}` : '.'}`);
}

/** Why a source failed its connection test, without the connector's own stack of words where the app knows what they mean. */
export function whyFails(detail: unknown): string {
  const d = String(detail ?? '').trim(), http = /HTTP Error (\d{3})/i.exec(d);
  return /Timeout waiting for response/i.test(d) ? "its virtual appliance didn't answer in time" : http ? `the connector answered with the error HTTP ${http[1]}` : d.replace(/[.\s]+$/, '').slice(0, 300) || 'no detail';
}
