/**
 * One switch for the app and a pipeline: "Deployments may come from" in the app's Settings, Git. The pipeline often can't
 * reach the app (a firewall, a private network), but both reach the target tenant. So when deployments are made in the app
 * only, the app keeps a marker there: one transform that nothing uses. A pipeline looks for it before it plans and again
 * before it deploys. Rolling back never looks.
 */
import { IscClient, IscError } from './client';
import { callNamed, listNamed } from './endpoints';
import { APP_ONLY_NAME } from './spconfig';

async function find(client: IscClient): Promise<{ id: string; by: string } | null> {
  const all = await listNamed<any>(client, 'Read where deployments may come from', 'transforms', {}, { filters: `name eq "${APP_ONLY_NAME}"` });
  const t = all.find((x) => x?.name === APP_ONLY_NAME);
  if (!t) return null;
  let by = '';
  try { by = String(JSON.parse(String(t.attributes?.value ?? '')).by ?? ''); } catch { /* the marker counts, whatever it holds */ }
  return { id: String(t.id), by };
}

/** Puts the marker in the tenant, or takes it away. */
export async function markAppOnly(client: IscClient, on: boolean, by: string): Promise<void> {
  const f = await find(client);
  if (on && !f) {
    await callNamed(client, 'Note that only the app deploys', 'POST', 'transforms', {}, { data: { name: APP_ONLY_NAME, type: 'static', attributes: { value: JSON.stringify({ by, at: new Date().toISOString() }) } } });
  } else if (!on && f) await callNamed(client, 'Let a pipeline deploy again', 'DELETE', 'transform', { id: f.id });
}

/** Stops a pipeline when the target says that only the app deploys to it. */
export async function pipelineMayDeploy(client: IscClient): Promise<void> {
  let f: Awaited<ReturnType<typeof find>>;
  try { f = await find(client); } catch (e) {
    throw new IscError(`${client.tenantName} couldn't be asked whether a pipeline may deploy to it, so nothing is planned or deployed: ${(e as Error).message}`);
  }
  if (f) throw new IscError(`Deployments to ${client.tenantName} are made in the app only${f.by ? ` (set by ${f.by})` : ''}, so the pipeline plans and deploys nothing. An admin changes it in the app under Settings, Git, "Deployments may come from".`);
}
