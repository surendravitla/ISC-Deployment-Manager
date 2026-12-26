/**
 * One switch for the app and a pipeline: "Deployments may come from" in the app's Settings, Git. A pipeline that is told
 * where the app is (ISCDM_APP_URL) asks it before it plans and again before it deploys. No answer means no deployment.
 */
import { IscError } from './client';

export async function askApp(url: string | undefined = process.env.ISCDM_APP_URL): Promise<void> {
  if (!url) return;
  let u: URL;
  try { u = new URL('/api/config', url); } catch { throw new IscError(`ISCDM_APP_URL "${url.slice(0, 80)}" isn't an address.`); }
  if (u.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(u.hostname)) throw new IscError('ISCDM_APP_URL must start with https://.');
  let from: unknown;
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`it answered ${r.status}`);
      from = ((await r.json()) as { deployFrom?: unknown }).deployFrom;
      break;
    } catch (e) {
      if (i >= 2) throw new IscError(`The app at ${u.host} couldn't be asked whether the pipeline may deploy (${(e as Error).message}), so nothing is planned or deployed.`);
      await new Promise((ok) => setTimeout(ok, 1000));
    }
  }
  if (from === 'either' || from === 'pipeline') return;
  if (from === 'sandbox' || from === 'git') throw new IscError(`Settings in the app at ${u.host} say deployments are made in the app only, so the pipeline plans and deploys nothing. An admin changes it under Settings, Git, "Deployments may come from".`);
  throw new IscError(`The app at ${u.host} didn't say where deployments may come from, so nothing is planned or deployed. It needs version 1.2.0-rc.11 or later and settings it can read.`);
}
