/**
 * Planned deletes in the target: off by default, switched on by an admin, allowed only for object types whose
 * removal can be undone from the saved copy. Each delete is its own high-risk change with its own approval, the
 * approver types the object's name, it is refused while anything in the target still uses it, and the object is
 * saved first so a rollback can create it again.
 */
import { IscClient, IscError } from './client';
import { JSON_PATCH, callNamed } from './endpoints';
import { SpItem, keyOf } from './spconfig';

export const DELETABLE = new Set(['TRANSFORM', 'CONNECTOR_RULE', 'WORKFLOW', 'FORM_DEFINITION', 'NOTIFICATION_TEMPLATE', 'PASSWORD_INSTRUCTION']);

/** Why a type is never deleted by this app, shown where deleting isn't offered. */
export const NOT_DELETED: Record<string, string> = {
  SOURCE: 'Not deleted by this app. Deleting a source removes its accounts and entitlements, and a rollback cannot bring them back. Delete it in ISC if you are sure.',
  IDENTITY_PROFILE: 'Not deleted by this app. Deleting an identity profile affects every identity in it, and a rollback cannot bring that back. Delete it in ISC if you are sure.',
  ROLE: 'Not deleted by this app. Deleting a role removes the access it gave, and a rollback cannot give it back to the same people. Delete it in ISC if you are sure.',
  ACCESS_PROFILE: 'Not deleted by this app. Deleting an access profile removes the access it gave, and a rollback cannot give it back to the same people. Delete it in ISC if you are sure.',
  GOVERNANCE_GROUP: 'Not deleted by this app. Deleting a governance group removes it from every approval and review it is part of. Delete it in ISC if you are sure.',
};
export const notDeletedReason = (type: string): string =>
  NOT_DELETED[type] ?? 'Not deleted by this app: deleting this kind of object can\'t be undone from a saved copy. Delete it in ISC if you are sure.';

export interface InUse {
  key: string;
  usedBy: string[];
  /** Where the check can't see everything, said once per type. */
  limits: string;
  /** What SailPoint does instead once it is gone (templates, instructions). */
  effect?: string;
}

const LIMITS: Record<string, string> = {
  TRANSFORM: 'Rule code that names this transform in text can\'t be checked.',
  CONNECTOR_RULE: 'Another rule that calls this one from its code can\'t be checked.',
  WORKFLOW: 'External systems that call this workflow\'s trigger address can\'t be seen.',
  FORM_DEFINITION: 'Forms already sent to people and not yet answered are checked only where SailPoint lists them.',
  NOTIFICATION_TEMPLATE: '',
  PASSWORD_INSTRUCTION: '',
};

/** Every string value in an object, with the key it sits under. */
function strings(v: unknown, out: { key: string; value: string }[] = [], key = ''): { key: string; value: string }[] {
  if (typeof v === 'string') out.push({ key, value: v });
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out, key));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) strings(x, out, k);
  return out;
}

function refersTo(obj: unknown, type: string, name: string, id: string): boolean {
  let hit = false;
  const walk = (v: unknown) => {
    if (hit || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const o = v as Record<string, any>;
    if ((o.type === type || (type === 'CONNECTOR_RULE' && o.type === 'RULE')) && (o.name === name || (id && o.id === id))) { hit = true; return; }
    // A reference transform names the transform it uses in attributes.id.
    if (type === 'TRANSFORM' && o.type === 'reference' && o.attributes?.id === name) { hit = true; return; }
    Object.values(o).forEach(walk);
  };
  walk(obj);
  if (hit) return true;
  return strings(obj).some((s) => (id && s.value.includes(id)) || s.value === name && /rule|transform|reference|formdefinition|workflow/i.test(s.key));
}

/**
 * What in the target still uses the object. targetObjects: the target's export (and extra types); launchers: the
 * target's interactive workflow launchers.
 */
export function inUse(key: string, current: SpItem, targetObjects: SpItem[], launchers: any[] = []): InUse {
  const type = key.split('::')[0];
  const name = String(current.self?.name ?? key.split('::')[1]);
  const id = String(current.self?.id ?? current.object?.id ?? '');
  const others = targetObjects.filter((o) => keyOf(o).toLowerCase() !== key.toLowerCase());
  const look: Record<string, string[]> = {
    TRANSFORM: ['IDENTITY_PROFILE', 'TRANSFORM', 'SOURCE'],
    CONNECTOR_RULE: ['SOURCE', 'SERVICE_DESK_INTEGRATION'],
    WORKFLOW: ['WORKFLOW', 'TRIGGER_SUBSCRIPTION'],
    FORM_DEFINITION: ['WORKFLOW'],
  };
  const usedBy = others.filter((o) => (look[type] ?? []).includes(String(o.self?.type)) && refersTo(o.object, type, name, id)).map(keyOf);
  if (type === 'WORKFLOW') for (const l of launchers) if (String(l?.reference?.id ?? '') === id) usedBy.push(`LAUNCHER::${l.name}`);
  const r: InUse = { key, usedBy, limits: LIMITS[type] ?? '' };
  if (type === 'NOTIFICATION_TEMPLATE') r.effect = 'SailPoint still sends this notification after the delete, with its own default text instead of this one.';
  if (type === 'PASSWORD_INSTRUCTION') r.effect = 'The password page shows no custom instructions after the delete.';
  return r;
}

/** Deletes one object in the target (its copy is already saved in the deployment's "before" snapshot). */
export async function deleteObject(client: IscClient, key: string, current: SpItem): Promise<void> {
  const type = key.split('::')[0];
  if (!DELETABLE.has(type)) throw new IscError(notDeletedReason(type));
  const id = String(current.self?.id ?? current.object?.id ?? '');
  const o = current.object as any;
  switch (type) {
    case 'TRANSFORM': await callNamed(client, `Delete ${key}`, 'DELETE', 'transform', { id }); break;
    case 'CONNECTOR_RULE': await callNamed(client, `Delete ${key}`, 'DELETE', 'connector_rule', { id }); break;
    case 'WORKFLOW':
      // SailPoint refuses to delete a workflow that is on; the saved copy keeps it on for a rollback.
      if (o?.enabled !== false) await callNamed(client, `Switch ${key} off`, 'PATCH', 'workflow', { id }, { data: [{ op: 'replace', path: '/enabled', value: false }], headers: JSON_PATCH });
      await callNamed(client, `Delete ${key}`, 'DELETE', 'workflow', { id });
      break;
    case 'FORM_DEFINITION': await callNamed(client, `Delete ${key}`, 'DELETE', 'form', { id }); break;
    case 'PASSWORD_INSTRUCTION': await callNamed(client, `Delete ${key}`, 'DELETE', 'password_instruction', { id: String(o?.pageId ?? id) }); break;
    case 'NOTIFICATION_TEMPLATE': await callNamed(client, `Delete ${key}`, 'POST', 'notification_templates_delete', {}, { data: [{ key: o?.key, medium: o?.medium, locale: o?.locale }] }); break;
    default: throw new IscError(notDeletedReason(type));
  }
}
