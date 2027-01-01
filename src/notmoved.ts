/**
 * What SailPoint has and this app doesn't move. Somebody who prepares a tenant should not find out later that something is
 * missing there, so the comparison names what the sandbox has and the target lacks, to be made in SailPoint by hand.
 */
import { IscClient } from './client';

export interface NotMoved { type: string; label: string; many: string; names: string[] }

const KINDS: { type: string; label: string; many: string; path: string; name?: string }[] = [
  { type: 'SEGMENT', label: 'segment', many: 'segments', path: '/segments/v1' },
  { type: 'CAMPAIGN_FILTER', label: 'campaign filter', many: 'campaign filters', path: '/campaign-filters/v1' },
  { type: 'PASSWORD_SYNC_GROUP', label: 'password sync group', many: 'password sync groups', path: '/password-sync-groups/v1' },
  { type: 'APPLICATION', label: 'application', many: 'applications', path: '/source-apps/v1/all' },
];

async function namesIn(client: IscClient, k: (typeof KINDS)[number]): Promise<string[]> {
  const out: string[] = [];
  // SailPoint calls the list of applications experimental and refuses it without this header. The others take no notice of it.
  for (let offset = 0; offset < 5000; offset += 250) {
    const r = await client.request<any>(`List ${k.many}`, 'GET', k.path, { params: { limit: 250, offset }, headers: { 'X-SailPoint-Experimental': 'true' } });
    const page: any[] = Array.isArray(r.data) ? r.data : r.data?.items ?? [];
    out.push(...page.map((x) => String(x?.name ?? '')).filter(Boolean));
    if (page.length < 250) break;
  }
  return out;
}

/** What only the sandbox has. A kind that one of the tenants doesn't answer for is left out: the comparison never fails for it. */
export async function notMoved(source: IscClient, target: IscClient, moves: string[] = []): Promise<NotMoved[]> {
  const found = await Promise.all(KINDS.filter((k) => !moves.includes(k.type)).map(async (k): Promise<NotMoved | null> => {
    try {
      const [here, there] = await Promise.all([namesIn(source, k), namesIn(target, k)]);
      const has = new Set(there.map((x) => x.toLowerCase()));
      const names = [...new Set(here)].filter((x) => !has.has(x.toLowerCase())).sort();
      return names.length ? { type: k.type, label: k.label, many: k.many, names } : null;
    } catch { return null; }
  }));
  return found.filter((x): x is NotMoved => !!x);
}
