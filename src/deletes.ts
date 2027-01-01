/**
 * Planned deletes in the target: off by default, switched on by an admin. Each delete is a high-risk change that is
 * approved by itself, is refused while anything in the target still uses the object, and the object is saved first so a
 * rollback can create it again. Sources, roles, profiles and the like have a feature of their own, because a rollback
 * can't bring back what hung on them.
 */
import { SearchApi } from 'sailpoint-api-client';
import { IscClient, IscError } from './client';
import { JSON_PATCH, callNamed } from './endpoints';
import { SpItem, keyOf } from './spconfig';

export const DELETABLE = new Set(['TRANSFORM', 'CONNECTOR_RULE', 'WORKFLOW', 'FORM_DEFINITION', 'NOTIFICATION_TEMPLATE', 'PASSWORD_INSTRUCTION']);

/** Retired with its own feature: the object can be created again from the saved copy, what hung on it can't. */
export const RETIRABLE = new Set(['SOURCE', 'ACCESS_PROFILE', 'ROLE', 'IDENTITY_PROFILE', 'LIFECYCLE_STATE', 'GOVERNANCE_GROUP', 'SOD_POLICY', 'PASSWORD_POLICY', 'TRIGGER_SUBSCRIPTION', 'SERVICE_DESK_INTEGRATION', 'BRANDING_CONFIG', 'APPLICATION']);
/** The feature that allows deleting a type, or null when the app never deletes it. */
export const deleteFeature = (type: string): 'deletes' | 'retire' | null => (DELETABLE.has(type) ? 'deletes' : RETIRABLE.has(type) ? 'retire' : null);

/** Users first, then what they use: a role before its access profiles, those before their source. */
const RETIRE_ORDER = ['APPLICATION', 'WORKFLOW', 'TRIGGER_SUBSCRIPTION', 'SERVICE_DESK_INTEGRATION', 'SOD_POLICY', 'LIFECYCLE_STATE', 'ROLE', 'ACCESS_PROFILE', 'IDENTITY_PROFILE'];
export const deletesInOrder = (keys: string[]): string[] => {
  const at = (k: string) => { const i = RETIRE_ORDER.indexOf(k.split('::')[0]); return i >= 0 ? i : k.startsWith('SOURCE::') ? 50 : k.startsWith('CONNECTOR_RULE::') || k.startsWith('PASSWORD_POLICY::') || k.startsWith('GOVERNANCE_GROUP::') ? 60 : 40; };
  return [...keys].sort((a, b) => at(a) - at(b));
};

/** What a rollback can't bring back, said before anybody approves. */
export const NOT_BROUGHT_BACK: Record<string, string> = {
  SOURCE: 'its accounts, entitlements, passwords and uploaded files',
  ACCESS_PROFILE: 'the access people had through it',
  ROLE: 'who had it by request or by hand',
  IDENTITY_PROFILE: 'its identities',
};
export const notDeletedReason = (type: string): string => (type === 'RULE' ? 'Only SailPoint can delete a cloud rule. Ask SailPoint Support.'
  : 'Not deleted by this app: it can\'t be created again from a saved copy. Delete it in SailPoint if you are sure.');

export interface InUse {
  key: string;
  usedBy: string[];
  /** What names it without SailPoint refusing the delete: it may stop working. */
  namedBy?: string[];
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
  SOURCE: 'Workflows and rule code that name this source in text can\'t be checked.',
  ACCESS_PROFILE: 'Access requests that are still open for it can\'t be seen.',
  ROLE: 'Access requests that are still open for it can\'t be seen.',
};

/** Every string value in an object, with the key it sits under. */
function strings(v: unknown, out: { key: string; value: string }[] = [], key = ''): { key: string; value: string }[] {
  if (typeof v === 'string') out.push({ key, value: v });
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out, key));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) strings(x, out, k);
  return out;
}

/** What an object names, read once: thousands of deletes ask the same thousands of objects. */
interface Named { refs: Set<string>; ids: Set<string>; text: string; exact: Set<string> }
const known = new WeakMap<object, Named>();
function namedIn(obj: object): Named {
  const was = known.get(obj);
  if (was) return was;
  const r: Named = { refs: new Set(), ids: new Set(), text: '', exact: new Set() };
  const walk = (v: unknown): void => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const o = v as Record<string, any>;
    if (typeof o.type === 'string') {
      const as = o.type === 'RULE' ? ['RULE', 'CONNECTOR_RULE'] : [o.type];
      for (const t of as) { if (typeof o.name === 'string') r.refs.add(`${t}::${o.name}`); if (o.id) r.ids.add(`${t}::${o.id}`); }
      // A reference transform names the transform it uses in attributes.id.
      if (o.type === 'reference' && typeof o.attributes?.id === 'string') r.refs.add(`TRANSFORM::${o.attributes.id}`);
    }
    Object.values(o).forEach(walk);
  };
  walk(obj);
  const all = strings(obj);
  r.text = all.map((x) => x.value).join('\n');
  for (const x of all) if (/rule|transform|reference|formdefinition|workflow|sourcename|applicationname/i.test(x.key)) r.exact.add(x.value);
  known.set(obj, r);
  return r;
}

function refersTo(obj: unknown, type: string, name: string, id: string): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const n = namedIn(obj);
  return n.refs.has(`${type}::${name}`) || n.exact.has(name) || (type === 'SOURCE' && n.text.includes(`source.name:"${name}"`)) || (!!id && (n.ids.has(`${type}::${id}`) || n.text.includes(id)));
}

/**
 * What in the target still uses the object. targetObjects: the target's export (and extra types); launchers: the
 * target's interactive workflow launchers.
 */
export function inUse(key: string, current: SpItem, targetObjects: SpItem[], launchers: any[] = [], goingToo: Set<string> = new Set()): InUse {
  const type = key.split('::')[0];
  const name = String(current.self?.name ?? key.split('::')[1]);
  const id = String(current.self?.id ?? current.object?.id ?? '');
  const look: Record<string, string[]> = {
    TRANSFORM: ['IDENTITY_PROFILE', 'TRANSFORM', 'SOURCE'],
    CONNECTOR_RULE: ['SOURCE', 'SERVICE_DESK_INTEGRATION'],
    WORKFLOW: ['WORKFLOW', 'TRIGGER_SUBSCRIPTION'],
    FORM_DEFINITION: ['WORKFLOW'],
    SOURCE: ['APPLICATION', 'ACCESS_PROFILE', 'IDENTITY_PROFILE', 'SERVICE_DESK_INTEGRATION', 'LIFECYCLE_STATE', 'WORKFLOW', 'TRANSFORM', 'ROLE', 'SOD_POLICY'],
    ACCESS_PROFILE: ['APPLICATION', 'ROLE', 'LIFECYCLE_STATE', 'SOD_POLICY', 'WORKFLOW'],
    ROLE: ['SOD_POLICY', 'WORKFLOW'],
    GOVERNANCE_GROUP: ['ACCESS_PROFILE', 'ROLE', 'SOURCE', 'SOD_POLICY', 'WORKFLOW', 'ACCESS_REQUEST_CONFIG'],
    PASSWORD_POLICY: ['SOURCE'],
  };
  const types = new Set(look[type] ?? []), own = key.toLowerCase();
  const usedBy = targetObjects.filter((o) => types.has(String(o.self?.type)) && refersTo(o.object, type, name, id)).map(keyOf)
    .filter((k) => k.toLowerCase() !== own && !goingToo.has(k.toLowerCase()));
  if (type === 'WORKFLOW') for (const l of launchers) if (String(l?.reference?.id ?? '') === id) usedBy.push(`LAUNCHER::${l.name}`);
  // SailPoint deletes a source or a group that a workflow or a transform only names. That is for the approver to weigh.
  const soft = RETIRABLE.has(type) ? usedBy.filter((k) => /^(WORKFLOW|TRANSFORM|ACCESS_REQUEST_CONFIG)::/.test(k) || (type === 'SOURCE' && /^(ROLE|SOD_POLICY)::/.test(k))) : [];
  const r: InUse = { key, usedBy: usedBy.filter((k) => !soft.includes(k)), ...(soft.length ? { namedBy: soft } : {}), limits: LIMITS[type] ?? '' };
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

/** How much hangs on an object that is to be retired, counted in the tenant: for the people who approve it. */
export async function whatIsLost(client: IscClient, key: string, current: SpItem): Promise<{ effect: string; blocker?: string; nobody?: boolean }> {
  const [type, ...rest] = key.split('::');
  const name = String(current.self?.name ?? rest.join('::'));
  const quoted = JSON.stringify(name);
  const count = async (index: string, query: string): Promise<number | null> => {
    try {
      const r = await client.callResponse('Search count', () => client.api(SearchApi).searchCountV1({ search: { indices: [index], query: { query } } as any }));
      const n = Number((r.headers as any)?.['x-total-count'] ?? (r.headers as any)?.['X-Total-Count']);
      return Number.isFinite(n) ? n : null;
    } catch { return null; }
  };
  const many = (n: number | null, one: string, more: string) => (n === null ? `an unknown number of ${more}` : `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`);
  const lost = NOT_BROUGHT_BACK[type] ? ` A rollback creates it again, but can't bring back ${NOT_BROUGHT_BACK[type]}.` : '';
  if (type === 'SOURCE') {
    const people = await count('identities', `@accounts(source.name.exact:${quoted})`), ents = await count('entitlements', `source.name.exact:${quoted}`);
    // Accounts that belong to nobody are lost as well, and search counts only people.
    const accounts = await client.request('Count accounts', 'GET', '/accounts/v1', { params: { filters: `sourceId eq "${current.self?.id ?? ''}"`, limit: 1, count: true } })
      .then((r) => { const v = (r.headers as any)?.['x-total-count'] ?? (r.headers as any)?.['X-Total-Count']; return v === undefined || v === '' ? null : Number(v); }, () => null);
    return { effect: `${many(accounts, 'account', 'accounts')} (${people === 0 ? 'none belongs to a person' : `${many(people, 'person has', 'people have')} one`}) and ${many(ents, 'entitlement', 'entitlements')} go with it.${lost}`.replace(/^./, (c) => c.toUpperCase()) };
  }
  if (type === 'ROLE' || type === 'ACCESS_PROFILE') {
    const n = await count('identities', `@access(type:${type} AND name.exact:${quoted})`);
    return { ...(n === 0 ? { nobody: true } : {}), effect: `${n === 0 ? 'Nobody has it.' : `${many(n, 'person has', 'people have')} it and ${n === 1 ? 'loses' : 'lose'} it.`}${lost}`.replace(/^./, (c) => c.toUpperCase()) };
  }
  if (type === 'IDENTITY_PROFILE') {
    const n = await count('identities', `identityProfile.name.exact:${quoted}`);
    return { effect: `Its lifecycle states go with it.${n === 0 ? ' It has no identities.' : lost}`, ...(n ? { blocker: `${key} still has ${many(n, 'identity', 'identities')}. SailPoint deletes an identity profile only when it has none: move or remove them first.` } : {}) };
  }
  if (type === 'GOVERNANCE_GROUP') {
    const n = Number((current.object as any)?.memberCount ?? NaN);
    return { effect: `${Number.isFinite(n) ? `It has ${n === 0 ? 'no members' : many(n, 'member', 'members')}. ` : ''}Open approvals that wait for this group can't be decided any more.` };
  }
  if (type === 'APPLICATION') { const n = ((current.object as any)?.accessProfiles ?? []).length; return { effect: `People no longer find it in the Request Center. Its ${n === 1 ? 'access profile stays' : `${n} access profiles stay`}, and nobody loses access.` }; }
  return { effect: '' };
}
