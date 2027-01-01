/**
 * Deletes objects a deployment added, so a rollback can return production to exactly its previous
 * state. Configuration Hub never deletes, so this uses each object type's own API. Only objects the
 * plan recorded as new are touched, matched by type and name in a fresh export of production, in an
 * order that removes users of an object before the object itself. Anything that can't be deleted is
 * returned with the reason, for manual cleanup.
 */
import {
  AccessProfilesApi, ConnectorRuleManagementApi, CustomFormsApi, GovernanceGroupsApi, IdentityProfilesApi,
  LifecycleStatesApi, NotificationsApi, PasswordPoliciesApi, RolesApi, SODPoliciesApi, SourcesApi, TaskManagementApi,
  TransformsApi, TriggersApi, WorkflowsApi,
} from 'sailpoint-api-client';
import { IscClient, IscError, sleep } from './client';
import { plainError } from './words';
import { stillThere } from './leftout';
import { deleteObject } from './deletes';
import { JSON_PATCH, callNamed, listNamed } from './endpoints';
import { readExtras } from './extratypes';
import { isRateLimitWait, limitedCall } from './ratelimit';
import { ExportDoc, SpItem, exportConfig, keyOf } from './spconfig';

/** Users first, then what they use. */
export const DELETE_ORDER = [
  'APPLICATION', 'WORKFLOW', 'TRIGGER_SUBSCRIPTION', 'SERVICE_DESK_INTEGRATION', 'PASSWORD_INSTRUCTION', 'BRANDING_CONFIG', 'SOD_POLICY', 'LIFECYCLE_STATE', 'ROLE', 'ACCESS_PROFILE', 'IDENTITY_PROFILE',
  'FORM_DEFINITION', 'NOTIFICATION_TEMPLATE', 'PASSWORD_POLICY', 'TRANSFORM', 'SOURCE', 'GOVERNANCE_GROUP', 'CONNECTOR_RULE', 'RULE',
];

/** Short, plain notes shown before someone confirms deleting. */
export function deleteWarning(key: string): string | null {
  const t = key.split('::')[0];
  if (t === 'SOURCE') return 'Deleting a source also removes its accounts and entitlements from ISC.';
  if (t === 'IDENTITY_PROFILE') return 'ISC refuses to delete an identity profile that has identities.';
  if (t === 'RULE') return 'Cloud rules can only be removed by SailPoint: this one is left for a support request.';
  return null;
}

/** Types that can be added by a deployment but are read through their own APIs, not the export. */
const OWN_READER = new Set(['PASSWORD_INSTRUCTION', 'BRANDING_CONFIG', 'SERVICE_DESK_INTEGRATION', 'APPLICATION']);

/** When a delete that SailPoint refuses for the moment is tried again. */
const LATER_MS = 10 * 60_000;

export interface CleanupResult {
  deleted: string[];
  failed: { key: string; reason: string }[];
  /** The tenant's allowance for some of these deletes is used up: when the first of them can go on. */
  waitUntil?: string;
}

/** Seconds between tries when SailPoint is still busy with an identity profile or the source it used. */
let sourceRetrySeconds = 10;
export const useSourceRetrySeconds = (n: number): void => { sourceRetrySeconds = n; };

/** Identity profile ids in the target by name, for lifecycle states whose export names their profile only. */
let profileIds = new Map<string, string>();

/** Launchers deleted along with their workflows during the current cleanup. */
let launchersGone: string[] = [];

/** The tenant's launchers, read once for one clean-up. */
let launchers: any[] | null = null;

/** Kinds SailPoint deletes 50 at a time. One by one it takes about 100 of them in ten minutes, so many go this way. */
const IN_BULK: Record<string, (client: IscClient, ids: string[]) => Promise<string | undefined>> = {
  ROLE: async (client, roleIds) => ((await client.call('Delete roles', () => client.api(RolesApi).deleteBulkRolesV1({ roleBulkDeleteRequest: { roleIds } }))) as { id?: string }).id,
  ACCESS_PROFILE: async (client, accessProfileIds) => ((await client.call('Delete access profiles', () => client.api(AccessProfilesApi).deleteAccessProfilesInBulkV1({ accessProfileBulkDeleteRequest: { accessProfileIds, bestEffortOnly: true } }))) as { taskId?: string }).taskId,
};
const BULK_SIZE = 50;

/**
 * Deletes many roles or access profiles through SailPoint's bulk call and says which are gone afterwards, read from the
 * tenant again rather than taken from the task's word. What is left, for whatever reason, is deleted one by one.
 */
async function deleteInBulk(client: IscClient, kind: string, items: SpItem[], say?: (s: string) => void): Promise<Set<string>> {
  try {
    const ids = items.map((it) => String(it.self!.id ?? it.object?.id ?? '')).filter(Boolean);
    const tasks: string[] = [];
    for (let i = 0; i < ids.length; i += BULK_SIZE) {
      const task = await IN_BULK[kind](client, ids.slice(i, i + BULK_SIZE));
      if (task) tasks.push(task);
    }
    say?.(`SailPoint deletes ${ids.length.toLocaleString('en-US')} ${kind === 'ROLE' ? 'roles' : 'access profiles'} in ${Math.ceil(ids.length / BULK_SIZE)} parts; waiting for it`);
    const until = Date.now() + 15 * 60_000;
    for (const id of tasks) {
      while (Date.now() < until) {
        const t = await client.call('Task status', () => client.api(TaskManagementApi).getTaskStatusV1({ id })) as { completed?: string | null; completionStatus?: string | null };
        if (t.completed || t.completionStatus) break;
        await sleep(Math.min(5, sourceRetrySeconds));
      }
    }
  } catch { /* what isn't gone is tried one by one, which says why it can't be deleted */ }
  const left = new Set((await exportConfig(client, [kind], 'iscdm rollback cleanup')).objects.map(keyOf));
  return new Set(items.map(keyOf).filter((k) => !left.has(k)));
}

/** Retires many roles or access profiles at once. Returns the ones that are gone; the others are left to retireOne. */
export async function retireMany(client: IscClient, type: string, items: SpItem[], say?: (s: string) => void): Promise<Set<string>> {
  return IN_BULK[type] && items.length > BULK_SIZE ? deleteInBulk(client, type, items, say) : new Set();
}

/**
 * SailPoint can answer a delete with "done" and keep the object, one in a thousand or so. So it is asked for afterwards, and deleted
 * again when it is still there. A source and an identity profile go in the background: they are waited for where they are deleted.
 */
export async function deleteForSure(client: IscClient, it: SpItem, del: () => Promise<void>): Promise<void> {
  await del();
  if (['SOURCE', 'IDENTITY_PROFILE'].includes(String(it.self?.type))) return;
  for (let n = 0; await stillThere(client, it) === true; n++) {
    if (n >= 5) throw new IscError(`SailPoint accepted the delete of ${keyOf(it)} ${n + 1} times and still has it. Delete it in SailPoint, or try again later.`);
    await sleep(Math.min(n ? 5 : 1, sourceRetrySeconds));
    try { await del(); } catch (e) { if ((e as IscError).status === 404) return; throw e; }
  }
}

/**
 * A create profile that reads a value of its own source makes SailPoint say that the source is in use, by itself. That profile goes first.
 * Refused even then, the source gets it back.
 */
async function deleteSource(client: IscClient, it: SpItem, id: string, what: string): Promise<void> {
  const del = () => client.call(what, () => client.api(SourcesApi).deleteSourceV1({ id }));
  try { await del(); return; } catch (e) { if (!/in use by \[\s*provisioningPolicies\s*\]/i.test((e as Error).message)) throw e; }
  const name = String(it.self!.name).toLowerCase(), own = (v: any): boolean => (typeof v === 'string' ? v.toLowerCase() === name || v.replace(/-/g, '') === id.replace(/-/g, '') : !!v && typeof v === 'object' && Object.values(v).some(own));
  const policies = (await callNamed<any[]>(client, `Create profiles of ${it.self!.name}`, 'GET', 'source_policies', { id })).data ?? [], taken: any[] = [];
  try {
    for (const p of policies.filter((x) => x?.usageType && own(x.fields))) { await callNamed(client, `Remove a create profile of ${it.self!.name}`, 'DELETE', 'source_policy', { id, usageType: String(p.usageType) }); taken.push(p); }
    await del();
  } catch (e) {
    for (const p of taken) await callNamed(client, `Put back a create profile of ${it.self!.name}`, 'POST', 'source_policies', { id }, { data: p });
    throw e;
  }
}

async function deleteOne(client: IscClient, it: SpItem): Promise<void> {
  const type = it.self!.type!;
  const id = String(it.self!.id ?? it.object?.id ?? '');
  const o = it.object ?? {};
  const what = `Delete ${keyOf(it)}`;
  switch (type) {
    case 'TRANSFORM': await client.call(what, () => client.api(TransformsApi).deleteTransformV1({ id })); return;
    case 'ROLE': await client.call(what, () => client.api(RolesApi).deleteRoleV1({ id })); return;
    case 'ACCESS_PROFILE': await client.call(what, () => client.api(AccessProfilesApi).deleteAccessProfileV1({ id })); return;
    case 'WORKFLOW': {
      // This deployment added the workflow, so launchers that start it are newer than it: they go first.
      // Not to be read by this connection is no reason to stop; an error on the way is, or a launcher that starts nothing stays behind.
      launchers ??= await listNamed<any>(client, 'List launchers', 'launchers').catch((e) => { if ([400, 403, 404].includes((e as IscError).status ?? 0)) return [] as any[]; throw e; });
      for (const l of launchers) {
        if (String(l?.reference?.id ?? '') !== id) continue;
        try { await callNamed(client, `Delete launcher ${l.name}`, 'DELETE', 'launcher', { id: String(l.id) }); } catch (e) { if ((e as IscError).status !== 404) throw e; }
        launchersGone.push(`LAUNCHER::${l.name}`);
      }
      // SailPoint refuses to delete a workflow that is on.
      if (o.enabled !== false) {
        await callNamed(client, `Switch ${it.self!.name} off`, 'PATCH', 'workflow', { id }, { data: [{ op: 'replace', path: '/enabled', value: false }], headers: JSON_PATCH });
      }
      await client.call(what, () => client.api(WorkflowsApi).deleteWorkflowV1({ id }));
      return;
    }
    case 'SOD_POLICY': await client.call(what, () => client.api(SODPoliciesApi).deleteSodPolicyV1({ id })); return;
    case 'FORM_DEFINITION': await client.call(what, () => client.api(CustomFormsApi).deleteFormDefinitionV1({ formDefinitionID: id })); return;
    case 'CONNECTOR_RULE': await limitedCall(client, 'connector_rule_deletes', what, () => client.api(ConnectorRuleManagementApi).deleteConnectorRuleV1({ id })); return;
    case 'PASSWORD_POLICY': await client.call(what, () => client.api(PasswordPoliciesApi).deletePasswordPolicyV1({ id })); return;
    case 'IDENTITY_PROFILE': await client.call(what, () => client.api(IdentityProfilesApi).deleteIdentityProfileV1({ identityProfileId: id })); return;
    case 'GOVERNANCE_GROUP': await client.call(what, () => client.api(GovernanceGroupsApi).deleteWorkgroupV1({ id })); return;
    case 'SOURCE': await deleteSource(client, it, id, what); return;
    case 'TRIGGER_SUBSCRIPTION': await client.call(what, () => client.api(TriggersApi).deleteSubscriptionV1({ id })); return;
    case 'NOTIFICATION_TEMPLATE':
      await client.call(what, () => client.api(NotificationsApi).deleteNotificationTemplatesInBulkV1({
        templateBulkDeleteDto: [{ key: o.key, medium: o.medium, locale: o.locale } as any],
      }));
      return;
    case 'LIFECYCLE_STATE': {
      const profileId = o.identityProfileId ?? o.identityProfile?.id ?? o.identityProfileRef?.id ?? profileIds.get(String(o.identityProfileRef?.name ?? ''));
      if (!profileId) throw new Error('the export does not say which identity profile it belongs to');
      await client.call(what, () => client.api(LifecycleStatesApi).deleteLifecycleStateV1({ identityProfileId: profileId, lifecycleStateId: id }));
      return;
    }
    case 'PASSWORD_INSTRUCTION': await deleteObject(client, keyOf(it), it); return;
    case 'BRANDING_CONFIG': await callNamed(client, what, 'DELETE', 'branding', { name: String(o.name ?? it.self!.name) }); return;
    case 'SERVICE_DESK_INTEGRATION': await callNamed(client, what, 'DELETE', 'service_desk', { id }); return;
    case 'APPLICATION': await callNamed(client, what, 'DELETE', 'application', { id }); return;
    case 'RULE':
      throw new Error('cloud rules can only be removed by SailPoint (support request)');
    default:
      throw new Error(`no delete API for type ${type}`);
  }
}

export async function deleteAdded(client: IscClient, keys: string[], say?: (s: string) => void): Promise<CleanupResult> {
  const out: CleanupResult = { deleted: [], failed: [] };
  if (!keys.length) return out;
  // A source's own settings (schedules, attribute sync, change detection, classification) go with their source, or by themselves
  // where SailPoint has a call for it (not for attribute sync).
  const settings = keys.filter((k) => SOURCE_SETTINGS.has(k.split('::')[0]));
  keys = keys.filter((k) => !SOURCE_SETTINGS.has(k.split('::')[0]));
  const types = [...new Set([...keys.map((k) => k.split('::')[0]), ...(settings.length ? ['SOURCE'] : [])])];
  // These are not in Configuration Hub exports, so they are read through their own APIs.
  const own = types.filter((t) => OWN_READER.has(t));
  const spTypes = types.filter((t) => !OWN_READER.has(t));
  // A lifecycle state is deleted through its identity profile, so the profiles are read too.
  if (spTypes.includes('LIFECYCLE_STATE') && !spTypes.includes('IDENTITY_PROFILE')) spTypes.push('IDENTITY_PROFILE');
  const live: ExportDoc = spTypes.length ? await exportConfig(client, spTypes, 'iscdm rollback cleanup', undefined, undefined, keys) : { objects: [] } as any;
  const extra = own.length ? await readExtras(client, own) : [];
  const byKey = new Map([...live.objects, ...extra].map((o) => [keyOf(o), o]));
  profileIds = new Map(live.objects.filter((o) => o.self?.type === 'IDENTITY_PROFILE').map((o) => [String(o.self?.name), String(o.self?.id ?? o.object?.id ?? '')]));
  const order = (k: string) => {
    const i = DELETE_ORDER.indexOf(k.split('::')[0]);
    return i < 0 ? DELETE_ORDER.length : i;
  };
  /** Kinds whose allowance is used up, and until when: the rest of a kind waits, other kinds go on. */
  const waits = new Map<string, { reason: string; until: string }>();
  // SailPoint deletes one object per call: with thousands of them, people want to see how far it is.
  let tried = 0;
  launchers = null;
  const gone = new Set<string>();
  const askedInBulk = new Set<string>();
  const total = keys.length.toLocaleString('en-US');
  if (keys.length) say?.(`Deleting ${total} added object${keys.length === 1 ? '' : 's'}`);
  for (const key of [...keys].sort((a, b) => order(a) - order(b) || a.localeCompare(b))) {
    if (tried && tried % 100 === 0) say?.(`Deleting added objects: ${tried.toLocaleString('en-US')} of ${total} done`);
    tried++;
    const it = byKey.get(key);
    if (!it) {
      out.deleted.push(key); // already gone
      continue;
    }
    // Once the tenant's allowance for this kind of deletion is used up, later ones of that kind wait too.
    const kind = key.split('::')[0];
    const wait = waits.get(kind);
    if (wait) {
      out.failed.push({ key, reason: wait.reason });
      continue;
    }
    if (IN_BULK[kind] && !askedInBulk.has(kind)) {
      askedInBulk.add(kind);
      const all = keys.filter((k) => k.startsWith(`${kind}::`)).map((k) => byKey.get(k)).filter((x): x is SpItem => !!x);
      if (all.length > BULK_SIZE) for (const k of await deleteInBulk(client, kind, all, say)) gone.add(k);
    }
    if (gone.has(key)) { out.deleted.push(key); continue; }
    try {
      launchersGone = [];
      // Two refusals pass by themselves. SailPoint won't delete an identity profile while it is still processing
      // identities for it (a profile made moments ago), and it removes a profile in the background, for a short
      // while still counting it as using its source. Both are tried again; anything else is reported at once.
      const profileJustDeleted = key.startsWith('SOURCE::') && out.deleted.some((k) => k.startsWith('IDENTITY_PROFILE::'));
      // An access profile goes on counting as used for a moment after the lifecycle state or role that had it is gone.
      const userJustDeleted = key.startsWith('ACCESS_PROFILE::') && out.deleted.some((k) => /^(LIFECYCLE_STATE|ROLE)::/.test(k));
      // SailPoint removes a source in the background, and its governance group counts as used until then.
      const sourceJustDeleted = key.startsWith('GOVERNANCE_GROUP::') && out.deleted.some((k) => k.startsWith('SOURCE::'));
      const passes = (m: string) => (sourceJustDeleted && /in use/i.test(m)) || (userJustDeleted && /referenced by|in use by/i.test(m)) || (key.startsWith('IDENTITY_PROFILE::') && /tasks? (is|are) in progress/i.test(m)) || (profileJustDeleted && /in use by/i.test(m) && !/in use by \[\s*provisioningPolicies\s*\]/i.test(m));
      for (let attempt = 0; ; attempt++) {
        try {
          await deleteForSure(client, it, () => deleteOne(client, it));
          break;
        } catch (e) {
          if (attempt >= 12 || !passes((e as Error).message)) throw e;
          await sleep(sourceRetrySeconds);
        }
      }
      out.deleted.push(...launchersGone, key);
    } catch (e) {
      const reason = (isRateLimitWait(e) ? `Not deleted yet: ${e.message}` : plainError((e as Error).message)).slice(0, 400);
      if (isRateLimitWait(e)) {
        waits.set(kind, { reason, until: e.until.toISOString() });
        out.waitUntil = [...waits.values()].map((w) => w.until).sort()[0];
      }
      // SailPoint works through its people, which can take longer than anybody waits here: the profile, and the source it uses, are tried later.
      const later = !isRateLimitWait(e) && ((kind === 'IDENTITY_PROFILE' && /tasks? (is|are) in progress/i.test(reason)) || (kind === 'SOURCE' && /in use by/i.test(reason) && out.failed.some((f) => f.key.startsWith('IDENTITY_PROFILE::'))));
      if (later) {
        const until = new Date(Date.now() + LATER_MS).toISOString();
        if (!out.waitUntil || until < out.waitUntil) out.waitUntil = until;
      }
      out.failed.push({ key, reason });
    }
  }
  const sourceIds = new Map(live.objects.filter((o) => o.self?.type === 'SOURCE').map((o) => [String(o.self?.name), String(o.self?.id ?? o.object?.id ?? '')]));
  if (settings.length) {
    const sourcesLeft = new Set(live.objects.filter((o) => o.self?.type === 'SOURCE').map((o) => String(o.self?.name)));
    const gone = async (src: string) => out.deleted.includes(`SOURCE::${src}`) || !sourcesLeft.has(src);
    for (const key of settings) {
      const src = key.split('::').slice(1).join('::').split(' / ')[0];
      if (await gone(src)) { out.deleted.push(key); continue; }
      const call = DETAIL_DELETES[key.split('::')[0]];
      if (call) {
        // Left behind, a schedule would go on running and a classification go on being applied.
        try {
          const id = call === 'machine_subtype' ? (await listNamed<any>(client, 'List machine account subtypes', 'machine_subtypes')).find((s) => String(s.sourceId ?? s.source?.id) === sourceIds.get(src) && s.technicalName === key.split(' / ').pop())?.id : sourceIds.get(src);
          if (!id) { out.deleted.push(key); continue; }
          await callNamed(client, `Delete ${key}`, 'DELETE', call, { id, ...(call === 'source_schedule' ? { type: key.split(' / ').pop()! } : {}) });
          out.deleted.push(key);
        } catch (e) {
          if ((e as IscError).status === 404) out.deleted.push(key); else out.failed.push({ key, reason: (e as Error).message.slice(0, 300) });
        }
      }
      else out.failed.push({ key, reason: `SailPoint has no call that removes this setting of source ${src}. Change it in SailPoint if it shouldn't stay.` });
    }
  }
  return out;
}

/** The settings of a source that can be deleted by themselves, and the call that does it. */
const DETAIL_DELETES: Record<string, string> = { SOURCE_SCHEDULE: 'source_schedule', SOURCE_NCD: 'source_ncd', MACHINE_CLASSIFICATION: 'source_machine_classification', MACHINE_SUBTYPE: 'machine_subtype', MACHINE_MAPPING: 'source_machine_mappings' };

const SOURCE_SETTINGS = new Set(['SOURCE_SCHEDULE', 'SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_SUBTYPE', 'MACHINE_MAPPING']);

/**
 * Retires one object: deletes it and waits until it is gone. SailPoint goes on counting what used it for a moment after that was
 * deleted, so a refusal for that reason is tried again.
 */
export async function retireOne(client: IscClient, it: SpItem, states: SpItem[], say?: (s: string) => void): Promise<void> {
  launchers = null;
  launchersGone = [];
  profileIds = new Map(states.filter((o) => o.self?.type === 'IDENTITY_PROFILE').map((o) => [String(o.self?.name), String(o.self?.id ?? o.object?.id ?? '')]));
  for (let attempt = 0; ; attempt++) {
    try { await deleteForSure(client, it, () => deleteOne(client, it)); break; } catch (e) {
      if ((e as IscError).status === 404) return;
      if (attempt >= 12 || !/referenced by|in use|tasks? (is|are) in progress/i.test((e as Error).message)) throw e;
      say?.(`${keyOf(it)} still counts as used in ${client.tenantName}: trying again shortly`);
      await sleep(sourceRetrySeconds);
    }
  }
  // A source goes with every account it has: with many thousands that takes SailPoint a good while. The checks say if it is still there.
  const until = Date.now() + 60 * 60_000;
  for (let i = 0; i < 720 && Date.now() < until && await stillThere(client, it); i++) {
    if (i % 60 === 0) say?.(i ? `Still waiting: SailPoint is removing ${keyOf(it)} with everything that belongs to it (${i * 5 / 60} minutes so far)` : `Waiting until SailPoint has removed ${keyOf(it)}`);
    await sleep(Math.min(5, sourceRetrySeconds));
  }
}
