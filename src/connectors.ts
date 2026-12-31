/**
 * The connector a source is made with. SailPoint's own connectors have the same id in every tenant. A custom SaaS connector gets
 * another one in each, so it is found by its name, like every other object.
 */
import { IscClient } from './client';
import { callNamed, getNamed, listNamed } from './endpoints';

export interface ListedConnector { name: string; scriptName: string; type?: string; connectorMetadata?: { licenseEnabled?: string | boolean; platform?: string } | null }

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** SailPoint's own cluster in front of the connectors that run in its cloud. It gives it to a source by itself. */
export const CLOUD_CLUSTER = 'sp_connect_proxy_cluster';

export async function connectorsThere(client: IscClient): Promise<ListedConnector[] | null> {
  const list = await listNamed<ListedConnector>(client, 'List connectors', 'connector_list').catch(() => null);
  const there = list?.length ? list.filter((c) => c?.scriptName) : null;
  if (there) lately.set(client, { at: Date.now(), there });
  return there;
}
/** The whole list takes SailPoint some 20 seconds: for source after source of one deployment, the one read lately serves. */
const lately = new WeakMap<IscClient, { at: number; there: ListedConnector[] }>();
/** The target's connector for a source. One the list read lately doesn't have is looked up again. */
export async function connectorFor(client: IscClient, source: any): Promise<ListedConnector | undefined> {
  const known = lately.get(client);
  return (known && Date.now() - known.at < 10 * 60_000 ? connectorIn(known.there, source) : undefined) ?? connectorIn((await connectorsThere(client)) ?? [], source);
}

const scriptOf = (s: any): string => String(s?.connector ?? s?.connectorScriptName ?? '');
const namesOf = (s: any): string[] => [s?.connectorName, s?.connectorAttributes?.connectorName, s?.connectorAttributes?.templateApplication, s?.type]
  .filter((x): x is string => typeof x === 'string' && !!x && !UUID.test(x));

/** SailPoint lists a custom connector once for each of its tags: "Acme CRM (tag: latest)". */
const withoutTag = (n: string): string => n.replace(/ \(tag: [^)]*\)$/, '');
const tagged = (n: string): boolean => n !== withoutTag(n);

/** Whether the source is made with the connector of this name. */
export const namesMatch = (s: any, name: string): boolean => namesOf(s).some((n) => withoutTag(n) === withoutTag(name));

/** The name a person knows the connector by. */
export const connectorNameOf = (s: any): string => withoutTag(namesOf(s)[0] ?? scriptOf(s));

/**
 * SailPoint lists a connector of your own under the name inside its connector-spec.json, which can be another one than it was uploaded
 * with. So: the entry of the connector that was uploaded as the source calls it, found by its id; then the usual way; then by the name in its file.
 */
export function ownConnectorIn(list: ListedConnector[], source: any, uploaded: { id?: string; alias?: string }[], specs: string[] = []): ListedConnector | undefined {
  const ids = uploaded.filter((u) => u.id && u.alias && namesMatch(source, u.alias)).map((u) => String(u.id));
  const byId = list.find((c) => c.scriptName === scriptOf(source)) ?? list.find((c) => ids.some((id) => c.scriptName === id)) ?? list.find((c) => ids.some((id) => JSON.stringify(c).includes(id)));
  if (byId) return byId;
  const usual = connectorIn(list, source);
  if (usual) return usual;
  const named = specs.flatMap((n) => list.filter((c) => c.name === `${withoutTag(n)} (tag: latest)` || c.name === n));
  // Two connectors with one name inside can't be told apart: better none than the wrong one.
  return named.length === 1 ? named[0] : undefined;
}

/** The same connector in the target: by its id where that is the same in every tenant, else by its name. */
export function connectorIn(list: ListedConnector[], source: any): ListedConnector | undefined {
  const names = namesOf(source);
  return list.find((c) => c.scriptName === scriptOf(source)) ?? names.map((n) => list.find((c) => c.name === n)
    // Without a tag, or with one the target doesn't have: the version in use there.
    ?? list.find((c) => tagged(c.name) && c.name === `${withoutTag(n)} (tag: latest)`) ?? list.find((c) => !tagged(c.name) && c.name === withoutTag(n))).find(Boolean);
}

/** True for a connector that runs in SailPoint's cloud, also one of your own. */
export const isSaas = (source: any, there?: ListedConnector): boolean => there?.connectorMetadata?.platform === 'sp-connect'
  || !!source?.connectorAttributes?.spConnectorSpecId || source?.cluster?.name === CLOUD_CLUSTER || UUID.test(scriptOf(source)) || UUID.test(String(source?.type ?? ''));

/** False only where SailPoint says the tenant has no license for it. */
export const licensed = (c: ListedConnector): boolean => String(c.connectorMetadata?.licenseEnabled ?? '') !== 'false';

/** What a new source is made with in the target: its own connector, and nothing SailPoint gives a source by itself. */
export function withConnectorOf(body: any, there: ListedConnector | undefined): any {
  if (!isSaas(body, there)) return body;
  const attrs = { ...(body.connectorAttributes ?? {}) };
  for (const k of ['spConnectorInstanceId', 'spConnectorSpecId', 'spConnectorInstanceName']) delete attrs[k];
  const out = { ...body, connectorAttributes: attrs, ...(there ? { connector: there.scriptName } : {}) };
  delete out.type;
  if (out.cluster?.name === CLOUD_CLUSTER) delete out.cluster;
  return out;
}

let linkWaitMs = 5000;
export const useLinkWait = (ms: number): void => { linkWaitMs = ms; };
export const NOT_LINKED = "SailPoint has not linked this source to its connector, so it can't be tested and an aggregation would fail";
/** A source of a connector that runs in SailPoint's cloud, without the cluster that SailPoint puts in front of it. */
export const unlinked = (s: any): boolean => !s?.cluster?.id && (!!s?.connectorAttributes?.spConnectorInstanceId || !!s?.connectorAttributes?.spConnectorSpecId || UUID.test(scriptOf(s)) || UUID.test(String(s?.type ?? '')));

/**
 * SailPoint links a new source to a connector in its cloud when it is made with only its name, owner and connector; its settings
 * come afterwards. A source made with its settings in one piece looks complete, but every aggregation of it fails.
 * Waits a moment for the link, and returns whether it is there.
 */
export async function waitForLink(client: IscClient, id: string, name: string, say?: (s: string) => void): Promise<boolean> {
  for (let n = 0; n < 5; n++) {
    if ((await getNamed<any>(client, `Read back source ${name}`, 'source', { id }))?.cluster?.id) return true;
    if (!n) say?.(`Waiting until SailPoint has linked source ${name} to its connector`);
    await new Promise((r) => setTimeout(r, linkWaitMs));
  }
  return false;
}

/** A source as it is in one tenant, seen from another that has it already: the same custom connector has another id there. */
export function asIn(source: any, target: any): any {
  if (!source?.connectorAttributes?.spConnectorSpecId || !target?.connectorAttributes?.spConnectorSpecId) return source;
  const same = scriptOf(source) !== scriptOf(target) && connectorNameOf(source) === connectorNameOf(target);
  const cloud = source.cluster?.name === CLOUD_CLUSTER;
  return { ...source, ...(same ? { connector: target.connector } : {}), ...(cloud ? { cluster: target.cluster ?? source.cluster } : {}) };
}

/** Which version of a custom connector its sources run on: the one SailPoint's own tag "latest" points to. Null when it can't be read. */
export async function currentVersion(client: IscClient, id: string): Promise<number | null> {
  const r = await getNamed<any>(client, 'Read the version in use of a connector', 'custom_connector_tags', { id }).catch(() => null);
  const list = Array.isArray(r) ? r : r?.items ?? [];
  const v = Number(list.find((t: any) => t?.tagName === 'latest')?.activeVersion);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** What SailPoint's list can call a connector uploaded with one of the source's names: its own id, or that of its tag "latest", which a source is made with. */
export async function uploadedAs(client: IscClient, source: any, all: { id?: string; alias?: string }[]): Promise<{ id?: string; alias?: string }[]> {
  const out: { id?: string; alias?: string }[] = [];
  for (const c of all.filter((x) => x.id && x.alias && namesMatch(source, x.alias))) {
    const r = await getNamed<any>(client, 'Read the tags of a connector', 'custom_connector_tags', { id: String(c.id) }).catch(() => null);
    const latest = (Array.isArray(r) ? r : r?.items ?? []).find((t: any) => t?.tagName === 'latest');
    out.push(...(latest?.id ? [{ id: String(latest.id), alias: c.alias }] : []), { id: c.id, alias: c.alias });
  }
  return out;
}

/** Tags the customer made for the connector, besides SailPoint's own "latest". */
export async function ownTags(client: IscClient, id: string): Promise<string[]> {
  const r = await getNamed<any>(client, 'Read the tags of a connector', 'custom_connector_tags', { id }).catch(() => null);
  return (Array.isArray(r) ? r : r?.items ?? []).filter((t: any) => t?.tagName && t.tagName !== 'latest').map((t: any) => `${t.tagName}: version ${t.activeVersion}`);
}

/** Makes a version the one in use, and reads back whether it is. */
export async function useVersion(client: IscClient, id: string, name: string, version: number): Promise<void> {
  await callNamed(client, `Make version ${version} of ${name} the one in use`, 'PUT', 'custom_connector_tag', { id, tag: 'latest' }, { data: { activeVersion: version } });
  const now = await currentVersion(client, id);
  if (now !== null && now !== version) throw new Error(`SailPoint still uses version ${now} of ${name}, not ${version}.`);
}

/** A version this deployment uploaded to a connector that was there: the one before it, and whether a rollback went back to it. */
export interface ConnectorMove { id: string; alias: string; from: number | null; to: number | null; back?: boolean }
