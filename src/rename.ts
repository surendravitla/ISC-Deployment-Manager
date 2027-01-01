/**
 * One object of a tenant gets another name, with everything in that tenant that names it. SailPoint keeps what refers to it by its id; a text,
 * such as the source in a transform or in a search, still has the old name afterwards, and stops working without a word. The plan lists
 * both, the texts are written like any other change, and a rollback gives the old name back.
 */
import { IscClient, IscError } from './client';
import { JSON_PATCH, callNamed, getNamed } from './endpoints';
import { NameRule, Names, OF_SOURCE, applyNames, renameInPairs } from './names';
import { compare } from './drift';
import { Run, now } from './run';
import { ExportDoc, SpItem, keyOf, normalize } from './spconfig';

export interface Rename { type: string; id: string; from: string; to: string; /** Kinds that refer to it by its id, with how many of each. */ byId?: Record<string, number>; /** Identity profiles this source feeds, with their people. */ feeds?: { name: string; people?: number }[] }
/** What was done of it, kept with the deployment. */
export interface RenameDone extends Rename { at: string; back?: string }
export const RENAMED = 'object-renamed.json';

/** How SailPoint takes a new name for each kind. */
const CALLS: Record<string, { name: string; how: 'patch' | 'put' }> = {
  SOURCE: { name: 'source', how: 'patch' }, ROLE: { name: 'role', how: 'patch' }, ACCESS_PROFILE: { name: 'access_profile', how: 'patch' }, IDENTITY_PROFILE: { name: 'identity_profile', how: 'patch' },
  APPLICATION: { name: 'application', how: 'patch' }, WORKFLOW: { name: 'workflow', how: 'patch' }, FORM_DEFINITION: { name: 'form', how: 'patch' }, GOVERNANCE_GROUP: { name: 'workgroup', how: 'patch' },
  SOD_POLICY: { name: 'sod_policy', how: 'patch' }, SERVICE_DESK_INTEGRATION: { name: 'service_desk', how: 'patch' }, TRIGGER_SUBSCRIPTION: { name: 'trigger_subscription', how: 'patch' },
  PASSWORD_POLICY: { name: 'password_policy', how: 'put' }, CONNECTOR_RULE: { name: 'connector_rule', how: 'put' },
};
export const RENAMABLE = Object.keys(CALLS);

/** Why an object of this kind keeps its name, or null. */
export function notRenamed(type: string): string | null {
  if (CALLS[type]) return null;
  if (type === 'TRANSFORM') return "SailPoint doesn't let the name of a transform be changed. Create one with the new name and use that.";
  if (type === 'RULE') return 'A cloud rule with another name is a new rule, which SailPoint has to review again.';
  if (type === 'CUSTOM_CONNECTOR') return "SailPoint doesn't let the name of a connector be changed.";
  return 'SailPoint finds objects of this kind by their name, so it can not be changed.';
}

const plain = (id: unknown): string => String(id ?? '').replace(/-/g, '').toLowerCase();
/** Whether something in an object refers to this one by its id. */
function refersTo(v: any, r: Rename): boolean {
  if (!v || typeof v !== 'object') return false;
  if ((v.type === r.type && plain(v.id) === plain(r.id)) || (r.type === 'SOURCE' && typeof v.sourceId === 'string' && plain(v.sourceId) === plain(r.id))) return true;
  return Object.values(v).some((x) => refersTo(x, r));
}

/** The tenant as SailPoint shows it once the object has the new name: what refers to it by id shows the new one. */
export function asRenamed(doc: ExportDoc, r: Rename): ExportDoc {
  const id = r.id.replace(/-/g, '').toLowerCase(), is = (v: any): boolean => typeof v.id === 'string' && v.id.replace(/-/g, '').toLowerCase() === id;
  const walk = (v: any): any => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    if (v.type === r.type && typeof v.name === 'string' && is(v)) out.name = r.to;
    // SailPoint writes the profile's name into its source by itself.
    if (r.type === 'IDENTITY_PROFILE' && v.cloudIdentityProfileName === r.from) out.cloudIdentityProfileName = r.to;
    if (r.type === 'SOURCE' && typeof v.sourceName === 'string' && typeof v.sourceId === 'string' && is({ id: v.sourceId })) out.sourceName = r.to;
    return out;
  };
  return { ...doc, objects: doc.objects.map((it): SpItem => {
    const me = it.self?.type === r.type && !!it.self.id && is(it.self), object = walk(it.object);
    if (me && object && 'name' in object) object.name = r.to;
    if (me && object?.connectorAttributes?.cloudDisplayName === r.from) object.connectorAttributes.cloudDisplayName = r.to;
    // What belongs to it carries its name in front: "Employees / Active", "HR / ACCOUNT_AGGREGATION".
    const has = String(it.self?.name ?? ''), child = !me && (r.type === 'IDENTITY_PROFILE' ? it.self?.type === 'LIFECYCLE_STATE' && has.startsWith(`${r.from} / `) : r.type === 'SOURCE' && OF_SOURCE.has(String(it.self?.type)) && (has === r.from || has.startsWith(`${r.from} / `)));
    // Its source stands there by name only.
    if (child && object?.source?.type === 'SOURCE' && object.source.name === r.from) object.source.name = r.to;
    if (child && typeof object?.name === 'string' && (object.name === r.from || object.name.startsWith(`${r.from} / `))) object.name = r.to + object.name.slice(r.from.length);
    return { ...it, object, self: me ? { ...it.self, name: r.to } : child ? { ...it.self, name: r.to + has.slice(r.from.length) } : it.self } as SpItem;
  }) };
}

export const namesOf = (r: Rename, doc: ExportDoc): Names => new Names([{ type: r.type, from: r.from, names: { target: r.to } }], [], ['target'], undefined,
  new Set(doc.objects.filter((x) => x.self?.type === 'RULE').map((x) => String(x.self!.name).toLowerCase())));

/** The object, and every object that has its name as a text. The others need no change, and are counted. */
export async function usesOf(client: IscClient, doc: ExportDoc, key: string, to: string): Promise<{ rename: Rename; objects: SpItem[] }> {
  const it = doc.objects.find((x) => keyOf(x) === key) ?? doc.objects.find((x) => keyOf(x).toLowerCase() === key.toLowerCase()), type = key.split('::')[0];
  const why = notRenamed(type);
  if (why) throw new IscError(why);
  if (!it?.self?.id) throw new IscError(`${key} isn't in ${client.tenantName}.`);
  const from = String(it.self.name), name = to.trim();
  if (!name) throw new IscError('Enter the new name.');
  if (name.length > 128) throw new IscError('The new name can have at most 128 characters.');
  if (name === from) throw new IscError(`It is called ${from} already.`);
  const taken = doc.objects.find((x) => x !== it && x.self?.type === type && String(x.self.name).toLowerCase() === name.toLowerCase())
    ?? (type === 'SOURCE' ? doc.objects.find((x) => x !== it && x.self?.type === type && String((x.object as any)?.connectorAttributes?.cloudDisplayName ?? '').toLowerCase() === name.toLowerCase()) : undefined);
  if (taken) throw new IscError(`${client.tenantName} already has ${keyOf(taken)}${String(taken.self!.name).toLowerCase() === name.toLowerCase() ? '' : `, which is shown as ${name}`}. Choose another name.`);
  const r: Rename = { type, id: String(it.self.id), from, to: name };
  const after = asRenamed(doc, r), said = applyNames(doc, namesOf(r, doc)), differ = compare(normalize(said.bundle), normalize(after));
  const asked = new Set(said.questions.map((q) => q.key)), text = (k: string): boolean => !!differ.changed[k] || asked.has(k);
  const byId: Record<string, number> = {};
  doc.objects.forEach((x, i) => {
    const k = keyOf(said.bundle.objects[i]);
    if (x !== it && !text(k) && refersTo(x.object, r)) byId[String(x.self?.type)] = (byId[String(x.self?.type)] ?? 0) + 1;
  });
  r.byId = byId;
  if (type === 'SOURCE') {
    const fed = doc.objects.filter((x) => x.self?.type === 'IDENTITY_PROFILE' && String((x.object as any)?.authoritativeSource?.id ?? '').replace(/-/g, '') === r.id.replace(/-/g, ''));
    if (fed.length) {
      r.feeds = await Promise.all(fed.map(async (x) => {
        const people = (await getNamed<any>(client, `Read identity profile ${x.self!.name}`, 'identity_profile', { id: String(x.self!.id) }).catch(() => null))?.identityCount;
        return { name: String(x.self!.name), ...(typeof people === 'number' ? { people } : {}) };
      }));
    }
  }
  return { rename: r, objects: doc.objects.filter((x, i) => x === it || text(keyOf(said.bundle.objects[i]))) };
}

/** What the person has to know first. */
export function renameCautions(r: Rename, tenant: string, rules: NameRule[] = []): { id: string; key: string; text: string }[] {
  const key = `${r.type}::${r.to}`, out: { id: string; key: string; text: string }[] = [], people = (r.feeds ?? []).reduce((n, f) => n + (f.people ?? 0), 0);
  if (r.feeds?.length) {
    out.push({ id: 'rename-feeds', key, text: `${people ? `${people.toLocaleString('en-US')} ${people === 1 ? 'person comes' : 'people come'}` : 'People come'} from the source ${r.from}, through the identity ${r.feeds.length === 1 ? 'profile' : 'profiles'} ${r.feeds.map((f) => f.name).join(', ')}. If a cloud rule or a script outside SailPoint still uses the old name, all of them can get an error. Do this at a quiet time, and check some people afterwards.` });
  }
  if (r.type === 'SOURCE') out.push({ id: 'rename-technical', key, text: `SailPoint also has a hidden name for this source, such as ${r.from} [source]. That one does not change, so rules that use it keep working.` });
  const rule = rules.find((x) => x.from === r.from && (!x.type || x.type === r.type));
  if (rule) out.push({ id: 'rename-rule', key, text: `Settings, Names per tenant has a line for ${r.from}. If ${tenant} is your sandbox, change that line to ${r.to}.` });
  out.push({ id: 'rename-outside', key, text: `The app can't see scripts, tickets or pipelines outside ${tenant}. If they use the name ${r.from}, change them by hand.` });
  return out;
}

async function rename(client: IscClient, r: Rename, to: string): Promise<void> {
  const c = CALLS[r.type], what = `Rename ${r.type} ${r.from}`;
  if (c.how === 'patch' && !(r.type === 'SOD_POLICY' && (await getNamed<any>(client, `Read ${r.type} ${r.from}`, c.name, { id: r.id }))?.type === 'GENERAL')) {
    const ops = [{ op: 'replace', path: '/name', value: to }];
    await callNamed(client, what, 'PATCH', c.name, { id: r.id }, { data: ops, headers: JSON_PATCH });
    // A source has a second name that people see: both are the new one.
    const shown = r.type === 'SOURCE' ? (await getNamed<any>(client, `Read ${r.type} ${to}`, c.name, { id: r.id }))?.connectorAttributes?.cloudDisplayName : undefined;
    if (shown && shown !== to && [r.from, r.to].includes(shown)) await callNamed(client, what, 'PATCH', c.name, { id: r.id }, { data: [{ op: 'replace', path: '/connectorAttributes/cloudDisplayName', value: to }], headers: JSON_PATCH });
    return;
  }
  const now = await getNamed<any>(client, `Read ${r.type} ${r.from}`, c.name, { id: r.id });
  await callNamed(client, what, 'PUT', c.name, { id: r.id }, { data: { ...now, id: r.id, name: to } });
}
const nameNow = async (client: IscClient, r: Rename): Promise<string> => String((await getNamed<any>(client, `Read ${r.type} ${r.from}`, CALLS[r.type].name, { id: r.id }))?.name ?? '');

/** Gives the object its new name, once. Somebody else's change since the plan is never written over. */
export async function renameNow(run: Run, client: IscClient, r: Rename, actor: string, dataDir: string | null, say: (s: string) => void, known: { rules: NameRule[]; tenants: string[] } = { rules: [], tenants: [] }): Promise<void> {
  const done = run.load<RenameDone | null>(RENAMED, null);
  if (done && !done.back) return;
  const has = await nameNow(client, r);
  if (has !== r.to) {
    if (has !== r.from) throw new IscError(`Deploy stopped before writing anything. ${r.type}::${r.from} is called ${has} in ${client.tenantName} since the plan. Plan again.`);
    say(`Renaming ${r.from} to ${r.to}`);
    await rename(client, r, r.to);
  }
  run.save(RENAMED, { ...r, at: now() } satisfies RenameDone);
  run.audit('renamed', actor, { key: `${r.type}::${r.from}`, to: r.to });
  if (dataDir) renameInPairs(dataDir, client.tenantName, r.id, r.to, { ...known, type: r.type, name: r.from, at: now() });
}

/** The old name again. Returns why not, when somebody gave it yet another one. */
export async function nameBack(run: Run, client: IscClient, actor: string, dataDir: string | null, say: (s: string) => void = () => undefined): Promise<string | null> {
  const r = run.load<RenameDone | null>(RENAMED, null);
  if (!r || r.back) return null;
  const has = await nameNow(client, r);
  if (has !== r.from) {
    if (has !== r.to) return `Somebody has called it ${has} since. It keeps that name.`;
    say(`Renaming ${r.to} back to ${r.from}`);
    await rename(client, r, r.from);
  }
  run.save(RENAMED, { ...r, back: now() });
  run.audit('renamed', actor, { key: `${r.type}::${r.to}`, to: r.from });
  if (dataDir) renameInPairs(dataDir, client.tenantName, r.id, r.from);
  return null;
}
