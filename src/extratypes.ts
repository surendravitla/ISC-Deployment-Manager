/**
 * Object types read and written through their own APIs, outside SailPoint's SP-Config export and import: tenant
 * settings, branding, access request settings, password instructions, notification templates, password policies,
 * service desk integrations, event trigger subscriptions, and a source's schedules, attribute sync, native change
 * detection, machine classification, machine account subtypes and mappings, and the applications of the Request Center.
 *
 * Each type can be read from a tenant (as export items, so the plan compares them like any other object) and
 * written with a handler. Settings are changed field by field; types that can hold a secret are changed with
 * partial updates only, never send a secret, and are read back after every write.
 */
import { IscClient, IscError } from './client';
import { ipAllowed } from './extras';
import { JSON_PATCH, callNamed, getNamed, listNamed, multipart } from './endpoints';
import { ObjectHandler } from './objectapi';
import { loadRules } from './platform';
import { canon, declaredSecretNames, diffPatch, lostSecrets, pathText, secretPaths, setAt, suppliedSecretOps, withoutSecrets } from './secrets';
import { secretNames } from './sourceroute';
import { SpItem } from './spconfig';

const item = (type: string, name: string, obj: any, id?: string): SpItem => ({ version: 1, self: { type, id: String(id ?? obj?.id ?? name), name }, object: obj });

/** Types with their own reader, the feature that switches them on, and whether they can hold a secret. */
export const EXTRA_TYPES: Record<string, { feature: string; secret: boolean; label: string }> = {
  ORG_CONFIG: { feature: 'org_settings', secret: false, label: 'Tenant setting' },
  BRANDING_CONFIG: { feature: 'branding', secret: false, label: 'Branding' },
  ACCESS_REQUEST_CONFIG: { feature: 'access_request_settings', secret: false, label: 'Access request settings' },
  PASSWORD_INSTRUCTION: { feature: 'password_instructions', secret: false, label: 'Password instructions' },
  NOTIFICATION_TEMPLATE: { feature: 'notification_templates', secret: false, label: 'Notification template' },
  PASSWORD_POLICY: { feature: 'password_policies', secret: false, label: 'Password policy' },
  SERVICE_DESK_INTEGRATION: { feature: 'service_desk', secret: true, label: 'Service desk integration' },
  TRIGGER_SUBSCRIPTION: { feature: 'trigger_subscriptions', secret: true, label: 'Event trigger subscription' },
  SOURCE_SCHEDULE: { feature: 'source_details', secret: false, label: 'Source schedule' },
  SOURCE_ATTR_SYNC: { feature: 'source_details', secret: false, label: 'Source attribute sync' },
  SOURCE_NCD: { feature: 'source_details', secret: false, label: 'Native change detection' },
  MACHINE_CLASSIFICATION: { feature: 'machine_classification', secret: false, label: 'Machine classification' },
  MACHINE_SUBTYPE: { feature: 'machine_classification', secret: false, label: 'Machine account subtype' },
  MACHINE_MAPPING: { feature: 'machine_classification', secret: false, label: 'Machine account mappings' },
  APPLICATION: { feature: 'applications', secret: false, label: 'Application' },
};

/** The six tenant-wide settings read as ORG_CONFIG objects, by name. */
export const ORG_SETTINGS: { name: string; endpoint: string; patch: boolean; feature: string }[] = [
  { name: 'Network', endpoint: 'network_config', patch: true, feature: 'org_network' },
  { name: 'Session', endpoint: 'session_config', patch: true, feature: 'org_settings' },
  { name: 'Lockout', endpoint: 'lockout_config', patch: true, feature: 'org_settings' },
  { name: 'Sign-in provider', endpoint: 'sign_in_config', patch: true, feature: 'org_sign_in' },
  { name: 'Password settings', endpoint: 'password_org_config', patch: false, feature: 'org_settings' },
  { name: 'Public identities', endpoint: 'public_identities_config', patch: false, feature: 'org_settings' },
];

export function featureOfKey(key: string): string | null {
  const [type, name] = [key.split('::')[0], key.split('::').slice(1).join('::')];
  if (type === 'ORG_CONFIG') return ORG_SETTINGS.find((s) => s.name === name)?.feature ?? 'org_settings';
  return EXTRA_TYPES[type]?.feature ?? null;
}

/** Fields never copied for a key: the rules file's defaults plus the admin's list. Paths as a.b or a[*].b. */
export function neverCopy(key: string, extra: Record<string, string[]> = {}, dataDir?: string | null): string[] {
  const rules = (loadRules(dataDir) as any).never_copy ?? {};
  return [...(rules[key] ?? rules[key.split('::')[0]] ?? []), ...(extra[key] ?? extra[key.split('::')[0]] ?? [])];
}

const blocked = (path: (string | number)[], never: string[]) => {
  const t = pathText(path).replace(/\[\d+\]/g, '[*]');
  return never.some((n) => t === n || t.startsWith(`${n}.`) || t.startsWith(`${n}[`));
};

/** The entry of the target's list that stands for the same thing: by role, type, key, name or alias, else by its place. */
function counterpart(entry: any, i: number, mine: any[], theirs: any[]): any {
  for (const k of ['role', 'type', 'key', 'name']) {
    const v = entry?.[k];
    if (typeof v !== 'string' || !v || mine.filter((x) => x?.[k] === v).length !== 1) continue;
    const hit = theirs.filter((x) => x?.[k] === v);
    if (hit.length === 1) return hit[0];
    if (theirs.every((x) => typeof x?.[k] === 'string')) return undefined; // the target has no such entry
  }
  return mine.length === theirs.length ? theirs[i] : undefined;
}

/**
 * The sandbox's setting with every never-copied field, however deep, as the target has it. Where the target has none,
 * the field is left out: a value of the sandbox's own is never written.
 */
export function withTargetsOwn(sandbox: any, target: any, never: string[]): any {
  if (!never.length) return sandbox;
  const out = structuredClone(sandbox ?? {});
  const put = (mine: any, theirs: any, path: string[]): void => {
    if (!mine || typeof mine !== 'object') return;
    const [head, ...rest] = path;
    if (head === '[*]') {
      if (Array.isArray(mine)) { const all = structuredClone(mine); mine.forEach((x, i) => put(x, Array.isArray(theirs) ? counterpart(all[i], i, all, theirs) : undefined, rest)); }
      return;
    }
    if (rest.length) { put(mine[head], theirs?.[head], rest); return; }
    if (theirs && typeof theirs === 'object' && theirs[head] !== undefined) mine[head] = structuredClone(theirs[head]);
    else delete mine[head];
  };
  for (const n of never) put(out, target, n.replace(/\[\*\]/g, '.[*]').split('.').filter(Boolean));
  return out;
}

const OWN_FIELDS = new Set(['ORG_CONFIG', 'ACCESS_REQUEST_CONFIG', 'BRANDING_CONFIG', 'PASSWORD_POLICY']);

/** A deployment's settings and branding as they would be written: the fields that belong to a tenant are the target's. */
export function asWritten(items: SpItem[], target: SpItem[], extra: Record<string, string[]>, dataDir?: string | null): SpItem[] {
  if (!items.some((it) => OWN_FIELDS.has(String(it.self?.type)) || ['SOURCE', 'MACHINE_MAPPING'].includes(String(it.self?.type)))) return items;
  const there = new Map(target.map((o) => [`${o.self?.type}::${o.self?.name}`.toLowerCase(), o]));
  return items.map((it) => {
    // SailPoint adds a mapping for the account's own name by itself. One the plan doesn't set stays as the target has it.
    if (it.self?.type === 'MACHINE_MAPPING') {
      const own = (m: any): boolean => m?.target?.attributeName === 'nativeIdentity', mine: any[] = (it.object as any)?.mappings ?? [];
      const theirs = ((there.get(`machine_mapping::${it.self.name}`.toLowerCase())?.object as any)?.mappings ?? []).find(own);
      return theirs && !mine.some(own) ? { ...it, object: { ...it.object, mappings: [...mine, theirs] } } : it;
    }
    if (it.self?.type === 'SOURCE') {
      // SailPoint takes the password policies of a source only when it is created.
      const cur = there.get(`source::${it.self.name}`.toLowerCase());
      return cur && it.object && 'passwordPolicies' in it.object ? { ...it, object: { ...it.object, passwordPolicies: (cur.object as any)?.passwordPolicies ?? null } } : it;
    }
    if (!OWN_FIELDS.has(String(it.self?.type))) return it;
    const key = `${it.self?.type}::${it.self?.name}`;
    const cur = there.get(key.toLowerCase());
    return cur ? { ...it, object: withTargetsOwn(it.object, cur.object, neverCopy(key, extra, dataDir)) } : it;
  });
}

// ------------------------------------------------------------------------------------------------- reading

async function safe<T>(f: () => Promise<T>, fallback: T): Promise<T> {
  try { return await f(); } catch (e) { if ((e as IscError).status === 404 || (e as IscError).status === 403) return fallback; throw e; }
}

async function safeDetail<T>(f: () => Promise<T>, fallback: T): Promise<T> {
  try { return await f(); } catch (e) { const st = (e as IscError).status ?? 0; if (st >= 400 && st < 500 && st !== 401 && st !== 429) return fallback; throw e; }
}

/**
 * Reads the given extra types from a tenant as export items. Per-source details are read for the named sources
 * only (sources: name to id), to keep the number of calls down.
 */
export async function readExtras(client: IscClient, types: string[], sources: Map<string, string> = new Map()): Promise<SpItem[]> {
  const out: SpItem[] = [];
  const want = new Set(types);
  if (want.has('ORG_CONFIG')) {
    for (const s of ORG_SETTINGS) {
      const v = await safe(() => getNamed(client, `Read ${s.name} settings`, s.endpoint), null);
      if (v) out.push(item('ORG_CONFIG', s.name, { name: s.name, ...v }, `org-${s.endpoint}`));
    }
  }
  if (want.has('ACCESS_REQUEST_CONFIG')) {
    const v = await safe(() => getNamed(client, 'Read access request settings', 'access_request_config'), null);
    if (v) out.push(item('ACCESS_REQUEST_CONFIG', 'Access request settings', { name: 'Access request settings', ...v }, 'access-request-config'));
  }
  if (want.has('BRANDING_CONFIG')) for (const b of await safe(() => listNamed<any>(client, 'List branding', 'brandings'), [])) out.push(item('BRANDING_CONFIG', String(b.name), b, b.name));
  if (want.has('PASSWORD_INSTRUCTION')) {
    // There is no list call: each password page is read on its own, by its page id from the rules file.
    const pages: string[] = (loadRules() as any).password_instruction_pages ?? [];
    const found: any[] = [];
    for (const pageId of pages) {
      const got = await safeDetail<any>(() => getNamed(client, `Read password instructions ${pageId}`, 'password_instruction', { id: pageId }), null);
      for (const one of Array.isArray(got) ? got : got ? [got] : []) if (one?.pageId && (one?.pageContent ?? one?.pageInstructions)) found.push(one);
    }
    for (const p of found) {
      const name = `${p.pageId}${p.locale ? ` (${p.locale})` : ''}`;
      out.push(item('PASSWORD_INSTRUCTION', name, { name, ...p }, p.pageId));
    }
  }
  if (want.has('NOTIFICATION_TEMPLATE')) {
    // Fields SailPoint fills in itself and does not keep from a save are left out, so they are never offered as a change.
    const fixed = neverCopy('NOTIFICATION_TEMPLATE');
    for (const t of await safe(() => listNamed<any>(client, 'List notification templates', 'notification_templates'), [])) {
      const name = `${t.key} (${t.medium}, ${t.locale})`;
      const kept = Object.fromEntries(Object.entries(t).filter(([k]) => !fixed.includes(k)));
      // The template's own name is kept beside the name the app shows, so a save sends it back.
      out.push(item('NOTIFICATION_TEMPLATE', name, { ...kept, name, ...(t.name ? { templateName: String(t.name) } : {}) }, t.id));
    }
  }
  if (want.has('PASSWORD_POLICY')) for (const p of await safe(() => listNamed<any>(client, 'List password policies', 'password_policies'), [])) out.push(item('PASSWORD_POLICY', String(p.name), p, p.id));
  if (want.has('SERVICE_DESK_INTEGRATION')) for (const s of await safe(() => listNamed<any>(client, 'List service desk integrations', 'service_desks'), [])) out.push(item('SERVICE_DESK_INTEGRATION', String(s.name), s, s.id));
  if (want.has('TRIGGER_SUBSCRIPTION')) for (const s of await safe(() => listNamed<any>(client, 'List event trigger subscriptions', 'trigger_subscriptions'), [])) out.push(item('TRIGGER_SUBSCRIPTION', String(s.name), s, s.id));
  if (want.has('APPLICATION')) out.push(...await applications(client));
  // A few sources at a time: with eight, SailPoint answered some reads of schedules with an internal error.
  const todo = [...sources];
  const found: SpItem[][] = todo.map(() => []);
  let next = 0;
  const reader = async (): Promise<void> => {
    for (let n = next++; n < todo.length; n = next++) await details(todo[n], found[n]);
  };
  const details = async ([name, id]: [string, string], out: SpItem[]): Promise<void> => {
    if (want.has('SOURCE_SCHEDULE')) {
      for (const s of await safe(() => getNamed<any[]>(client, `Read schedules of ${name}`, 'source_schedules', { id }), [])) {
        out.push(item('SOURCE_SCHEDULE', `${name} / ${s.type}`, { ...s, name: `${name} / ${s.type}`, source: { type: 'SOURCE', name } }, `${id}-${s.type}`));
      }
    }
    if (want.has('MACHINE_MAPPING')) {
      const list = await safeDetail(() => getNamed<any[]>(client, `Read machine account mappings of ${name}`, 'source_machine_mappings', { id }), []);
      if (Array.isArray(list) && list.length) out.push(item('MACHINE_MAPPING', name, { name, mappings: list.map((m) => byName(mappingByName(m, id, sources))), source: { type: 'SOURCE', name } }, `${id}-MACHINE_MAPPING`));
    }
    for (const [type, endpoint] of [['SOURCE_ATTR_SYNC', 'source_attr_sync'], ['SOURCE_NCD', 'source_ncd'], ['MACHINE_CLASSIFICATION', 'source_machine_classification']] as const) {
      if (!want.has(type)) continue;
      // A detail SailPoint won't give for one source (not offered for its connector, or not on this tenant) is left out;
      // it doesn't stop reading the rest.
      const v = await safeDetail(() => getNamed<any>(client, `Read ${EXTRA_TYPES[type].label.toLowerCase()} of ${name}`, endpoint, { id }), null);
      // An attribute sync with no attributes is nothing set (SailPoint also refuses to save one).
      const empty = type === 'SOURCE_ATTR_SYNC' && Array.isArray(v?.attributes) && v.attributes.length === 0;
      if (v && Object.keys(v).length && !empty) out.push(item(type, name, { ...stripSourceRef(v), name, source: { type: 'SOURCE', name } }, `${id}-${type}`));
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, todo.length) }, reader));
  if (want.has('MACHINE_SUBTYPE') && todo.length) {
    const names = new Map(todo.map(([name, id]) => [id, name]));
    for (const s of await safeDetail(() => listNamed<any>(client, 'List machine account subtypes', 'machine_subtypes'), [])) {
      const name = names.get(String(s?.sourceId ?? s?.source?.id ?? ''));
      // SailPoint makes some by itself, in every tenant.
      if (name && s.technicalName && !s.systemManaged) out.push(item('MACHINE_SUBTYPE', `${name} / ${s.technicalName}`, { technicalName: s.technicalName, displayName: s.displayName, description: s.description ?? '', ...(s.type ? { type: s.type } : {}), source: { type: 'SOURCE', name } }, String(s.id)));
    }
  }
  for (const f of found) out.push(...f);
  return out;
}

/** What a person sets on an application. Whether its source is used for password management, and its password policies, stay as each tenant has them. */
const APPLICATION_FLAGS = ['enabled', 'provisionRequestEnabled', 'appCenterEnabled', 'matchAllAccounts'] as const;
const refOf = (type: string, v: any) => (v?.id || v?.name ? { type, id: String(v.id ?? ''), name: String(v.name ?? '') } : null);

/** The applications people ask for access in, each with its access profiles. SailPoint lists those for one application at a time. */
async function applications(client: IscClient): Promise<SpItem[]> {
  const all = await safe(() => listNamed<any>(client, 'List applications', 'applications'), []), out: SpItem[] = new Array(all.length);
  let next = 0;
  const reader = async (): Promise<void> => {
    for (let n = next++; n < all.length; n = next++) {
      const a = all[n], access = await listNamed<any>(client, `Read access profiles of application ${a.name}`, 'application_access', { id: String(a.id) });
      out[n] = item('APPLICATION', String(a.name), {
        name: String(a.name), description: String(a.description ?? ''), ...Object.fromEntries(APPLICATION_FLAGS.map((f) => [f, a[f] === true])),
        owner: refOf('IDENTITY', a.owner), accountSource: refOf('SOURCE', a.accountSource),
        accessProfiles: access.map((x) => refOf('ACCESS_PROFILE', x)).filter(Boolean),
      }, a.id);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, all.length) }, reader));
  return out;
}

/** A mapping reads from sources by id: the name says which one it is in every tenant. */
const byName = (v: any): any => (Array.isArray(v) ? v.map(byName) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !(k === 'sourceId' && v.sourceName)).map(([k, x]) => [k, byName(x)])) : v);

/** A machine account mapping names its sources by id. The names travel instead; what it writes to is nearly always its own source, which needs none. */
function mappingByName(m: any, own: string, sources: Iterable<[string, string]>): any {
  const named = new Map([...sources].map(([n, id]) => [id, n]));
  const out = structuredClone(m ?? {});
  if (out.target?.sourceId) { if (out.target.sourceId !== own) out.target.sourceName = named.get(String(out.target.sourceId)) ?? ''; if (out.target.sourceName !== '') delete out.target.sourceId; else delete out.target.sourceName; }
  const inside = (v: any): void => { if (!v || typeof v !== 'object') return; if (typeof v.sourceName === 'string' && typeof v.name === 'string' && (named.has(v.name) || /^[0-9a-z]{32}$/i.test(v.name))) delete v.name; Object.values(v).forEach(inside); };
  inside(out.transformDefinition);
  return out;
}

const stripSourceRef = (v: any) => { const c = { ...v }; delete c.source; delete c.sourceId; return c; };

// ------------------------------------------------------------------------------------------------- writing

export interface ExtraWriteOptions {
  dataDir: string;
  neverCopy: Record<string, string[]>;
  /** Secret values typed on the deploy screen, by key then field path. Held in memory only. */
  typed?: Record<string, Record<string, string>>;
  /** Environment variable names for secrets of new objects, by key then field path. */
  envNames?: Record<string, Record<string, string>>;
  env?: NodeJS.ProcessEnv;
  onSecret?: (key: string, field: string, how: 'typed' | 'environment') => void;
  /** Source names to target ids (new sources included once created). */
  sourceId: (name: string) => Promise<string | null>;
  /** Network allow list: the address the deployer confirmed for this deploy. */
  confirmedAddress?: string;
  /** Sign-in provider: the acknowledgement typed for this deploy. */
  signInAck?: string;
  /** Putting back what was there: no confirmation is asked again, and every field is the target's own. */
  rollback?: boolean;
  /** New sources whose connection test passed (their schedules may be applied). */
  testedSources?: Set<string>;
}

/** Changed top-level fields of a setting (the never-copy fields left out), as {field: value}. */
function changedFields(sandbox: any, target: any, never: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sandbox ?? {})) {
    if (['id', 'name', 'created', 'modified', 'modifiedBy'].includes(k) || blocked([k], never)) continue;
    if (JSON.stringify(canon(v)) !== JSON.stringify(canon(target?.[k]))) out[k] = v;
  }
  return out;
}

const none = { action: 'unchanged' as const };

export function extraHandlers(o: ExtraWriteOptions): Record<string, ObjectHandler> {
  return {
    ORG_CONFIG: async (c) => {
      const name = String(c.item.self?.name);
      const s = ORG_SETTINGS.find((x) => x.name === name);
      if (!s) throw new IscError(`Unknown tenant setting ${name}`);
      const key = `ORG_CONFIG::${name}`;
      const current = await getNamed<any>(c.client, `Read ${name} settings`, s.endpoint);
      const never = neverCopy(key, o.neverCopy, o.dataDir);
      const sbx = o.rollback ? { ...c.body } : withTargetsOwn(c.body, current, never);
      delete sbx.name;
      const fields = changedFields(sbx, current, o.rollback ? [] : never);
      if (!Object.keys(fields).length) return { ...none, id: name };
      if (!o.rollback && name === 'Sign-in provider' && o.signInAck !== c.client.tenantName) throw new IscError(`${key}: the deployer must type the target's name (${c.client.tenantName}) to change the sign-in provider.`);
      if (!o.rollback && name === 'Network') {
        if (current?.range?.length && !(c.body as any)?.range?.length) throw new IscError(`${key}: this deployment has no address list, so ${c.client.tenantName} would be open to every address. Refused.`);
        checkNetwork({ ...current, ...fields }, o.confirmedAddress);
      }
      if (s.patch) {
        await callNamed(c.client, `Update ${name} settings`, 'PATCH', s.endpoint, {}, { data: Object.entries(fields).map(([f, v]) => ({ op: 'replace', path: `/${f}`, value: v })), headers: JSON_PATCH });
      } else {
        await callNamed(c.client, `Update ${name} settings`, 'PUT', s.endpoint, {}, { data: { ...current, ...fields } });
      }
      return { action: 'updated', id: name, fields: Object.keys(fields) };
    },

    ACCESS_REQUEST_CONFIG: async (c) => {
      const key = 'ACCESS_REQUEST_CONFIG::Access request settings';
      const current = await getNamed<any>(c.client, 'Read access request settings', 'access_request_config');
      const never = neverCopy(key, o.neverCopy, o.dataDir);
      const sbx = o.rollback ? { ...c.body } : withTargetsOwn(c.body, current, never);
      delete sbx.name;
      const fields = changedFields(sbx, current, o.rollback ? [] : never);
      if (!Object.keys(fields).length) return { ...none, id: 'access-request-config' };
      await callNamed(c.client, 'Update access request settings', 'PUT', 'access_request_config', {}, { data: { ...current, ...fields } });
      return { action: 'updated', id: 'access-request-config', fields: Object.keys(fields) };
    },

    BRANDING_CONFIG: async (c) => {
      const name = String(c.item.self?.name);
      const never = neverCopy(`BRANDING_CONFIG::${name}`, o.neverCopy, o.dataDir);
      const textFields = (v: any) => Object.fromEntries(Object.entries(v ?? {}).filter(([k, x]) => typeof x === 'string' && !blocked([k], never) && !/logo|url/i.test(k) && !['id', 'name'].includes(k)) as [string, string][]);
      const fields = textFields(c.body);
      if (c.current) {
        const changed = Object.keys(fields).filter((k) => fields[k] !== (c.current!.object as any)?.[k]);
        if (!changed.length) return { ...none, id: name };
        // The request replaces all texts: the ones that stay are sent as the target has them, or they would be cleared.
        const keep = Object.fromEntries(Object.entries(c.current.object ?? {}).filter(([k, x]) => typeof x === 'string' && x !== '' && !/logo|url/i.test(k) && !['id', 'name'].includes(k)) as [string, string][]);
        const body = multipart('', '', Buffer.alloc(0), { ...keep, ...fields, name });
        await callNamed(c.client, `Update branding ${name}`, 'PUT', 'branding', { name }, { data: body.data, headers: body.headers });
        return { action: 'updated', id: name, fields: changed };
      }
      // A new branding has no values of the target's own to keep, and SailPoint requires its product name:
      // the fields left alone on an update are sent when it is created.
      const all = Object.fromEntries(Object.entries(c.body ?? {}).filter(([k, x]) => typeof x === 'string' && x !== '' && !/logo|url/i.test(k) && !['id', 'name'].includes(k)) as [string, string][]);
      const create = (v: Record<string, string>) => {
        const body = multipart('', '', Buffer.alloc(0), { ...v, name });
        return callNamed(c.client, `Create branding ${name}`, 'POST', 'brandings', {}, { data: body.data, headers: body.headers });
      };
      await create(all).catch((e) => {
        // A sender address must be verified in each tenant first. The branding is made without it, as SailPoint's own page would.
        if (!all.emailFromAddress || (e as IscError).status !== 400 || !/not been verified|verified-from/i.test((e as Error).message)) throw e;
        c.say?.(`${all.emailFromAddress} is not a verified sender in this tenant, so branding ${name} is created without it. Verify it in SailPoint and set it there.`);
        const { emailFromAddress: _left, ...rest } = all;
        return create(rest);
      });
      return { action: 'created', id: name };
    },

    PASSWORD_INSTRUCTION: async (c) => {
      const b = { ...c.body };
      delete b.name; delete b.id;
      if (c.current && JSON.stringify(canon({ ...c.current.object, name: undefined, id: undefined })) === JSON.stringify(canon({ ...b, name: undefined, id: undefined }))) return { ...none, id: String(b.pageId) };
      await callNamed(c.client, `Save password instructions ${b.pageId}`, 'POST', 'password_instructions', {}, { data: b });
      return { action: c.current ? 'updated' : 'created', id: String(b.pageId) };
    },

    NOTIFICATION_TEMPLATE: async (c) => {
      const b: any = {};
      for (const f of ['key', 'medium', 'locale', 'name', 'description', 'subject', 'header', 'body', 'footer', 'from', 'replyTo']) if (c.body[f] !== undefined) b[f] = c.body[f];
      b.name = String(c.body.templateName ?? c.body.name ?? b.key);
      if (c.current && Object.keys(changedFields(b, c.current.object, [])).filter((k) => k !== 'name').length === 0) return { ...none, id: String(c.current.self?.id) };
      const made = (await callNamed<any>(c.client, `Save notification template ${c.item.self?.name}`, 'POST', 'notification_templates', {}, { data: b })).data;
      if (made?.locale && b.locale && String(made.locale).toLowerCase() !== String(b.locale).toLowerCase()) throw new Error(`SailPoint saved ${c.item.self?.name} in the language "${made.locale}" instead, over the template that was there. Roll this deployment back, and check that template.`);
      return { action: c.current ? 'updated' : 'created', id: String(made?.id ?? c.current?.self?.id ?? '') };
    },

    PASSWORD_POLICY: async (c) => {
      const b = { ...c.body };
      // Which sources use a policy is set on the source, and the ids here are the sandbox's.
      delete b.id; delete b.dateCreated; delete b.lastUpdated;
      for (const f of neverCopy('PASSWORD_POLICY')) delete b[f];
      if (c.current) {
        const id = String(c.current.self?.id);
        const fields = changedFields(b, c.current.object, []);
        if (!Object.keys(fields).length) return { ...none, id };
        await callNamed(c.client, `Update password policy ${b.name}`, 'PUT', 'password_policy', { id }, { data: { ...c.current.object, ...fields, id } });
        return { action: 'updated', id, fields: Object.keys(fields) };
      }
      const made = (await callNamed<any>(c.client, `Create password policy ${b.name}`, 'POST', 'password_policies', {}, { data: b })).data;
      return { action: 'created', id: String(made?.id ?? '') };
    },

    SERVICE_DESK_INTEGRATION: async (c) => secretSafeWrite(c, 'service_desks', 'service_desk', o),
    // SailPoint refuses an empty filter, and gives none for a subscription without one. Null takes away the one that is there.
    TRIGGER_SUBSCRIPTION: async (c) => {
      const none = !c.body?.filter && (o.rollback || (c.body && 'filter' in c.body));
      const had = !!(c.current?.object as any)?.filter;
      return secretSafeWrite(none ? { ...c, body: { ...c.body, filter: had ? null : undefined } } : c, 'trigger_subscriptions', 'trigger_subscription', o);
    },

    // SailPoint takes only the name, description and source of a new application, and shows it in the Request Center unless it is told not to. All the rest, its access profiles too, is set with a change.
    APPLICATION: async (c) => {
      const key = `APPLICATION::${c.item.self?.name}`, b = c.body ?? {}, now = c.current?.object as any;
      const ids = (v: any): string[] => [...new Set((Array.isArray(v) ? v : []).map((x: any) => String(x?.id ?? '')).filter(Boolean))].sort();
      const ref = (type: string, v: any) => (v?.id ? { type, id: String(v.id), ...(v.name ? { name: String(v.name) } : {}) } : null);
      const ops: { op: string; path: string; value: unknown }[] = [], set = (field: string, value: unknown) => ops.push({ op: 'replace', path: `/${field}`, value });
      if ('description' in b && now && String(b.description ?? '') !== String(now.description ?? '')) set('description', String(b.description || b.name));
      for (const f of APPLICATION_FLAGS) if (f in b && (now ? (b[f] === true) !== (now[f] === true) : f !== 'matchAllAccounts')) set(f, b[f] === true);
      const owner = ref('IDENTITY', b.owner), source = ref('SOURCE', b.accountSource);
      if (owner && owner.id !== now?.owner?.id) set('owner', owner);
      if (now && source && source.id !== now.accountSource?.id) set('accountSource', source);
      if ('accessProfiles' in b && ids(b.accessProfiles).join() !== ids(now?.accessProfiles).join()) set('accessProfiles', ids(b.accessProfiles));
      const change = (id: string) => callNamed(c.client, `Update ${key}`, 'PATCH', 'application', { id }, { data: ops, headers: JSON_PATCH });
      if (now) {
        const id = String(c.current!.self?.id);
        if (!ops.length) return { ...none, id };
        await change(id);
        return { action: 'updated', id, fields: ops.map((x) => x.path.slice(1)) };
      }
      if (!source) throw new IscError(`${key}: SailPoint creates an application only with a source (accountSource), and this one has none.`);
      const made = (await callNamed<any>(c.client, `Create ${key}`, 'POST', 'applications_create', {}, { data: { name: b.name, description: String(b.description || b.name), matchAllAccounts: b.matchAllAccounts === true, accountSource: source } })).data;
      const id = String(made?.id ?? '');
      // One that was made and could not be finished is taken away again: trying once more would make a second one.
      if (ops.length) await change(id).catch(async (e) => { await callNamed(c.client, `Delete ${key}`, 'DELETE', 'application', { id }).catch(() => undefined); throw e; });
      return { action: 'created', id };
    },

    SOURCE_SCHEDULE: async (c) => {
      const [srcName, type] = String(c.item.self?.name).split(' / ');
      const sid = await o.sourceId(srcName);
      if (!sid) throw new IscError(`Source ${srcName} isn't in the target.`);
      if (o.testedSources && !c.current && o.testedSources.has(`!${srcName}`)) throw new IscError(`${srcName} is new and its connection test hasn't passed, so its ${type} schedule is held back.`);
      const b: any = { type, cronExpression: c.body.cronExpression };
      if (c.current) {
        if (c.current.object?.cronExpression === b.cronExpression) return { ...none, id: `${sid}-${type}` };
        await callNamed(c.client, `Update ${type} schedule of ${srcName}`, 'PATCH', 'source_schedule', { id: sid, type }, { data: [{ op: 'replace', path: '/cronExpression', value: b.cronExpression }], headers: JSON_PATCH });
        return { action: 'updated', id: `${sid}-${type}`, fields: ['cronExpression'] };
      }
      await callNamed(c.client, `Create ${type} schedule of ${srcName}`, 'POST', 'source_schedules', { id: sid }, { data: b });
      return { action: 'created', id: `${sid}-${type}` };
    },

    SOURCE_ATTR_SYNC: (c) => sourceDetail(c, 'source_attr_sync', o),
    SOURCE_NCD: (c) => sourceDetail(c, 'source_ncd', o),
    MACHINE_CLASSIFICATION: (c) => sourceDetail(c, 'source_machine_classification', o),

    MACHINE_SUBTYPE: async (c) => {
      const srcName = String(c.body.source?.name ?? String(c.item.self?.name).split(' / ')[0]);
      const sid = await o.sourceId(srcName);
      if (!sid) throw new IscError(`Source ${srcName} isn't in the target.`);
      const b = { technicalName: c.body.technicalName, displayName: c.body.displayName, description: c.body.description || String(c.body.displayName ?? '') };
      if (c.current) {
        const id = String(c.current.self?.id), was = c.current.object as any;
        const fields = (['displayName', 'description'] as const).filter((f) => (was?.[f] ?? '') !== (b[f] ?? ''));
        if (!fields.length) return { ...none, id };
        await callNamed(c.client, `Update machine account subtype ${b.technicalName} of ${srcName}`, 'PATCH', 'machine_subtype', { id }, { data: fields.map((f) => ({ op: 'replace', path: `/${f}`, value: b[f] })), headers: JSON_PATCH });
        return { action: 'updated', id, fields };
      }
      const made = (await callNamed<any>(c.client, `Create machine account subtype ${b.technicalName} of ${srcName}`, 'POST', 'machine_subtypes', {}, { data: { sourceId: sid, ...b, type: c.body.type ?? 'MACHINE' } })).data;
      return { action: 'created', id: String(made?.id ?? '') };
    },

    MACHINE_MAPPING: async (c) => {
      const srcName = String(c.item.self?.name);
      const sid = await o.sourceId(srcName);
      if (!sid) throw new IscError(`Source ${srcName} isn't in the target.`);
      const id = `${sid}-machine-mapping`;
      if (c.current && JSON.stringify(canon((c.current.object as any)?.mappings)) === JSON.stringify(canon(byName(c.body.mappings)))) return { ...none, id };
      const withIds = async (v: any): Promise<any> => {
        if (Array.isArray(v)) return Promise.all(v.map(withIds));
        if (!v || typeof v !== 'object') return v;
        const out = Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await withIds(x)])));
        if (typeof v.sourceName === 'string' && v.sourceName) {
          const from = await o.sourceId(v.sourceName);
          if (!from) throw new IscError(`The machine account mappings of ${srcName} read from the source ${v.sourceName}, which isn't in the target.`);
          if ('attributeName' in v && 'type' in v) out.sourceId = from; else out.name = from;
        }
        return out;
      };
      const list = [].concat(await withIds(byName(c.body.mappings ?? []))).map((m: any) => {
        const target = { ...(m.target ?? {}), sourceId: m.target?.sourceId ?? sid };
        delete target.sourceName;
        return { ...m, target };
      });
      await callNamed(c.client, `Set machine account mappings of ${srcName}`, 'PUT', 'source_machine_mappings_set', { id: sid }, { data: list }).catch(async (e) => {
        // The address SailPoint publishes for this isn't there on every tenant: then the old ones go and each is made anew.
        if (![404, 405].includes(e?.status)) throw e;
        if (c.current) await callNamed(c.client, `Delete machine account mappings of ${srcName}`, 'DELETE', 'source_machine_mappings', { id: sid });
        for (const m of Array.isArray(list) ? list : [list]) await callNamed(c.client, `Create machine account mapping of ${srcName}`, 'POST', 'source_machine_mappings', { id: sid }, { data: m });
      });
      return { action: c.current ? 'updated' : 'created', id };
    },
  };
}

async function sourceDetail(c: Parameters<ObjectHandler>[0], endpoint: string, o: ExtraWriteOptions) {
  const srcName = String(c.item.self?.name);
  const sid = await o.sourceId(srcName);
  if (!sid) throw new IscError(`Source ${srcName} isn't in the target.`);
  const b = { ...c.body };
  delete b.name; delete b.id;
  b.source = { type: 'SOURCE', id: sid, name: srcName };
  const cur = c.current ? { ...(c.current.object as any) } : null;
  if (cur) { delete cur.name; delete cur.id; cur.source = b.source; }
  if (cur && JSON.stringify(canon(cur)) === JSON.stringify(canon(b))) return { action: 'unchanged' as const, id: `${sid}-${endpoint}` };
  // Nothing to sync: SailPoint refuses an empty attribute list, and there is nothing to copy.
  if (endpoint === 'source_attr_sync' && Array.isArray(b.attributes) && b.attributes.length === 0) return { action: 'unchanged' as const, id: `${sid}-${endpoint}` };
  await callNamed(c.client, `Update ${endpoint.replace(/_/g, ' ')} of ${srcName}`, 'PUT', endpoint, { id: sid }, { data: b });
  return { action: (cur ? 'updated' : 'created') as 'updated' | 'created', id: `${sid}-${endpoint}` };
}

/**
 * Create with secrets passed through (typed or from an environment variable, never stored), or update with a partial
 * update that never sends a secret; read back after the write and stop if a secret that was there is gone.
 */
async function secretSafeWrite(c: Parameters<ObjectHandler>[0], listName: string, oneName: string, o: ExtraWriteOptions) {
  const key = `${c.item.self?.type}::${c.item.self?.name}`;
  const names = new Set([...secretNames(o.dataDir), ...declaredSecretNames(c.body)]);
  if (!c.current) {
    const body: any = withoutSecrets(c.body, names);
    delete body.id;
    const needed = secretPaths(c.item.object ?? {}, names);
    const sup = suppliedSecretOps(needed, o.typed?.[key], o.envNames?.[key] ?? {}, o.env);
    for (const op of sup.ops) setAt(body, op.path.split('/').slice(1).map((x) => (/^\d+$/.test(x) ? Number(x) : x)), op.value);
    const made = (await callNamed<any>(c.client, `Create ${key}`, 'POST', listName, {}, { data: body })).data;
    for (const s of sup.supplied) o.onSecret?.(key, s.path, s.how);
    return { action: 'created' as const, id: String(made?.id ?? '') };
  }
  const id = String(c.current.self?.id);
  const fresh = await getNamed<any>(c.client, `Read ${key}`, oneName, { id });
  const before = secretPaths(fresh, names);
  const plan = diffPatch(c.body, fresh, { names });
  if (plan.problems.length) throw new IscError(`${key}: ${plan.problems.join(' ')}`);
  if (!plan.ops.length) return { action: 'unchanged' as const, id };
  await callNamed(c.client, `Update ${key}`, 'PATCH', oneName, { id }, { data: plan.ops, headers: JSON_PATCH });
  const after = await getNamed<any>(c.client, `Read back ${key}`, oneName, { id });
  const lost = lostSecrets(before, after);
  if (lost.length) throw new IscError(`${key}: SailPoint no longer has the secret ${lost.join(', ')} after the update. The deploy stopped. Enter it again in SailPoint; rollback can't restore it.`);
  return { action: 'updated' as const, id, fields: plan.changes };
}

/** The network allow list must still let this computer in: refuse otherwise. */
export function checkNetwork(config: any, confirmedAddress?: string): void {
  const ranges: string[] = Array.isArray(config?.range) ? config.range.map(String) : [];
  if (!ranges.length || config?.whitelisted === false) return;
  if (!confirmedAddress) throw new IscError("Network settings: the deployer hasn't confirmed this computer's address, so the allow list can't be checked.");
  if (!ipAllowed(confirmedAddress, ranges)) throw new IscError(`Network settings: the new allow list (${ranges.join(', ')}) doesn't include ${confirmedAddress}, this computer's address. Deploying it would lock this app, and maybe you, out. Refused.`);
}
