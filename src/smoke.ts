/** Checks of your own after a deploy: an address that has to answer, or a number of people SailPoint's search has to find. */
import type { SmokeCheck } from './policy';
import { IscClient } from './client';
import { web } from './web';

export interface SmokeResult { name: string; ok: boolean; detail: string }

const words = { at_least: 'at least', at_most: 'at most', exactly: 'exactly' } as const;

async function once(client: IscClient, c: SmokeCheck): Promise<SmokeResult> {
  if (c.kind === 'url') {
    const want = c.status || 200;
    const r = await web(c.url!, { method: 'GET', redirect: 'error' });
    const text = c.contains ? (await r.text()).slice(0, 2_000_000) : '';
    if (r.status !== want) return { name: c.name, ok: false, detail: `${new URL(c.url!).host} answered HTTP ${r.status}, not ${want}.` };
    if (c.contains && !text.includes(c.contains)) return { name: c.name, ok: false, detail: `${new URL(c.url!).host} answered, without the text "${c.contains}".` };
    return { name: c.name, ok: true, detail: `${new URL(c.url!).host} answered HTTP ${r.status}${c.contains ? ' with the expected text' : ''}.` };
  }
  const r = await client.request('Count for a check', 'POST', '/search/v1/count', { data: { indices: [c.index || 'identities'], query: { query: c.query } } });
  const n = Number((r.headers as Record<string, unknown>)['x-total-count']), want = Number(c.count ?? 0), how = c.compare ?? 'at_least';
  if (!Number.isFinite(n)) return { name: c.name, ok: false, detail: 'SailPoint gave no number.' };
  const ok = how === 'at_least' ? n >= want : how === 'at_most' ? n <= want : n === want;
  return { name: c.name, ok, detail: `${n.toLocaleString('en-US')} found, ${words[how]} ${want.toLocaleString('en-US')} expected.` };
}

/** Runs those meant for this stage. One that fails is tried again twice: search is behind for a moment after a change, and a service restarts. */
export async function runSmoke(client: IscClient, checks: SmokeCheck[], stage: string, waitMs = Number(process.env.ISCDM_SMOKE_WAIT_MS ?? '20000')): Promise<SmokeResult[]> {
  const mine = (checks ?? []).filter((c) => !c.stages?.length || c.stages.includes(stage));
  return Promise.all(mine.map(async (c) => {
    let last: SmokeResult = { name: c.name, ok: false, detail: '' };
    for (let n = 0; n < 3; n++) {
      if (n) await new Promise((r) => setTimeout(r, waitMs));
      last = await once(client, c).catch((e) => ({ name: c.name, ok: false, detail: `Could not be checked: ${(e as Error).message.slice(0, 200)}` }));
      if (last.ok) break;
    }
    return last;
  }));
}
