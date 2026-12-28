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
  MACHINE_CLASSIFICATION: 'Machine classification', LAUNCHER: 'Launcher',
};

/** "Transform Email Lower is used" for "TRANSFORM::Email Lower is used". Words that aren't an object type stay as they are. */
export function plainKeys(text: string): string {
  return text.replace(/\b(DELETE::)?([A-Z][A-Z_]{2,})::/g, (all, del, type) => (TYPE_LABELS[type] ? `${del ? 'Delete of ' : ''}${TYPE_LABELS[type]} ` : all));
}

/** Fields whose name in SailPoint says little to somebody who doesn't write code. */
const FIELD_LABELS: Record<string, string> = {
  managementWorkgroup: 'Management group', managerCorrelationMapping: 'Manager correlation', accountCorrelationConfig: 'Account correlation',
  managerCorrelationRule: 'Manager correlation rule', accountCorrelationRule: 'Account correlation rule', beforeProvisioningRule: 'Before provisioning rule',
  connectorAttributes: 'Connection settings', cluster: 'Virtual appliance cluster', clusterRef: 'Virtual appliance cluster', owner: 'Owner', ownerRef: 'Owner',
  accessProfileIds: 'Access profiles', deleteThreshold: 'Delete threshold', cronExpression: 'Schedule', policyQuery: 'Query', passwordPolicies: 'Password policies',
};

/** "Management group (managementWorkgroup)": the plain words, and the name SailPoint's API and the files in Git use. */
export function fieldWords(path: string): string {
  // What stands in brackets says which item of a list it is.
  const words = path.replace(/\[[^\]]*\]/g, '').split('.').map((bare) => {
    const w = FIELD_LABELS[bare] ?? bare.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, (_all, a, b) => `${a} ${b.toLowerCase()}`);
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(', ').replace(/, ([A-Z])(?=[a-z])/g, (_all, c) => `, ${c.toLowerCase()}`);
  return words.toLowerCase() === path.toLowerCase() ? words : `${words} (${path})`;
}

/** Fields that differ, as one text. */
export const fieldList = (paths: string[], max = 10): string =>
  paths.slice(0, max).map(fieldWords).join(', ') + (paths.length > max ? ` and ${paths.length - max} more` : '');

export interface RollbackLine { what: 'changed' | 'brought back' | 'deleted'; text: string; keys: string[] }

/** What a rollback did, a sentence for each kind of thing: set back, brought back, deleted. `adds` is the plan's list, with its planned deletes. */
export function rollbackLines(r: { restored: string[]; deleted?: string[] }, adds: string[]): RollbackLine[] {
  const gone = new Set(adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice('DELETE::'.length).toLowerCase()));
  const back = r.restored.filter((k) => gone.has(k.toLowerCase())), changed = r.restored.filter((k) => !gone.has(k.toLowerCase())), deleted = r.deleted ?? [];
  const those = (n: number) => `${n.toLocaleString('en-US')} object${n === 1 ? '' : 's'} that this deployment had`;
  const was = (n: number) => (n === 1 ? 'was' : 'were');
  return ([
    { what: 'changed', keys: changed, text: `${those(changed.length)} changed ${was(changed.length)} set back to ${changed.length === 1 ? 'its' : 'their'} earlier version.` },
    { what: 'brought back', keys: back, text: `${those(back.length)} deleted ${was(back.length)} brought back.` },
    { what: 'deleted', keys: deleted, text: `${those(deleted.length)} created ${was(deleted.length)} deleted.` },
  ] as RollbackLine[]).filter((x) => x.keys.length);
}
