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
