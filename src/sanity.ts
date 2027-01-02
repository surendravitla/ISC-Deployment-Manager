/**
 * Before/after checks around a deploy: source connections, and a fixed sample of
 * "canary" identities whose attributes, lifecycle state and access are compared.
 */
import { IdentitiesApi, SearchApi, SourcesApi } from 'sailpoint-api-client';
import { IscClient, IscError } from './client';
import { NOT_LINKED, unlinked } from './connectors';
import { listAll } from './visibility';

export interface SourceCheck {
  name: string;
  id: string;
  connector: string;
  ok: boolean;
  detail: string;
  /** False when ISC can't test this source's connection (delimited files, some flat-file sources). */
  testable?: boolean;
  /** Deep check: SailPoint's configuration test and the virtual appliance cluster ping. */
  config?: { ok: boolean; detail: string };
  cluster?: { ok: boolean; detail: string };
}

/** A connector's error as one readable line: an HTML error page in it is reduced to its text. */
function plain(text: string): string {
  return text.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** A readable one-line detail from a connection test answer, whatever shape it has. */
export function describe(body: any): string {
  const d = body?.details;
  if (d === undefined || d === null || d === '') return String(body?.status ?? '');
  if (typeof d === 'string') return plain(d);
  const msg = d.error ?? d.message ?? d.detailedError ?? d.exceptionMessage;
  return plain(String(msg ?? JSON.stringify(d)));
}

export interface CanarySnapshot {
  name?: string;
  identityProfile?: string;
  attributes?: Record<string, unknown>;
  lifecycleState?: string | null;
  access?: string[];
  missing?: boolean;
}
export type Snapshot = Record<string, CanarySnapshot>;

export async function listSources(client: IscClient): Promise<any[]> {
  const api = client.api(SourcesApi);
  return listAll<any>('List sources', (limit, offset) => client.callResponse('List sources', () => api.listSourcesV1({ limit, offset, count: true })) as any);
}

let againAfterMs = 2000;
export const useCheckAgainAfter = (ms: number): void => { againAfterMs = ms; };
/** A test that never reached SailPoint, or that it answered with an error of its own, says nothing about the source: it is sent again. */
async function again<T>(test: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await test(); } catch (e) {
      const status = (e as { status?: number }).status;
      if (n > (status === undefined ? 2 : 1) || !(status === undefined || status >= 500)) throw e;
      await new Promise((r) => setTimeout(r, againAfterMs * n));
    }
  }
}

/**
 * Tests source connections, a few at a time. With names, only those sources; without, all of them.
 * Each test makes the source's connector contact its system, so plans test only related sources.
 */
export async function checkSources(client: IscClient, names?: string[], concurrency = 12, deep = false, told?: (done: number, all: number) => void): Promise<SourceCheck[]> {
  if (names && names.length === 0) return [];
  const api = client.api(SourcesApi);
  const sources = (await listSources(client)).filter((src) => !names || names.includes(src.name));
  const results: SourceCheck[] = new Array(sources.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < sources.length) {
      const i = next++;
      const src = sources[i];
      const row: SourceCheck = { name: src.name, id: src.id, connector: src.connectorName ?? src.type ?? '', ok: false, detail: '' };
      try {
        const test = async (): Promise<any> => (await again(() => client.call(`Check connection ${src.name}`, () => api.testSourceConnectionV1({ sourceId: src.id })))) ?? {};
        const good = (b: any): boolean => ['SUCCESS', 'OK'].includes(String(b.status ?? '').toUpperCase()) || b.success === true;
        let body = await test();
        // A connector in the cloud that slept can take longer to wake up than SailPoint waits. That says nothing about the source.
        if (!good(body) && /invocation expired|timed? ?out/i.test(describe(body))) { await new Promise((r) => setTimeout(r, againAfterMs)); body = await test(); }
        row.ok = good(body);
        row.detail = row.ok ? '' : describe(body);
      } catch (e) {
        const msg = (e as Error).message;
        // ISC answers 400 for sources it has no connection to test (delimited files and the like).
        if (unlinked(src)) {
          row.detail = `${NOT_LINKED}. If this deployment made the source, roll it back and deploy it again.`;
        } else if (/status code 400\b|\(400\)|HTTP 400/.test(msg)) {
          row.ok = true;
          row.testable = false;
          row.detail = "Can't be tested (no live connection, e.g. a delimited file)";
        } else {
          row.detail = msg.slice(0, 200);
        }
      }
      if (deep && row.testable !== false) {
        const probe = async (label: string, fn: () => Promise<any>): Promise<{ ok: boolean; detail: string }> => {
          try {
            const body: any = (await client.call(`${label} ${src.name}`, fn)) ?? {};
            const ok = ['SUCCESS', 'OK'].includes(String(body.status ?? '').toUpperCase()) || body.success === true;
            return { ok, detail: ok ? '' : describe(body) };
          } catch (e) {
            const msg = (e as Error).message;
            if (/status code 400\b|\(400\)|HTTP 400/.test(msg)) return { ok: true, detail: 'Not supported for this connector' };
            return { ok: false, detail: msg.slice(0, 200) };
          }
        };
        row.config = await probe('Test configuration', () => api.testSourceConfigurationV1({ sourceId: src.id }));
        row.cluster = await probe('Ping cluster', () => api.pingClusterV1({ sourceId: src.id }));
        if (!row.config.ok || !row.cluster.ok) {
          row.ok = false;
          row.detail = [row.detail, !row.config.ok ? `Configuration test: ${row.config.detail}` : '', !row.cluster.ok ? `Cluster ping: ${row.cluster.detail}` : ''].filter(Boolean).join(' · ');
        }
      }
      results[i] = row;
      if (++done % 10 === 0 && done < sources.length) told?.(done, sources.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, worker));
  return results;
}

export async function snapshotIdentities(client: IscClient, ids: string[]): Promise<Snapshot> {
  const api = client.api(SearchApi);
  const snap: Snapshot = {};
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const query = chunk.map((x) => `id:"${x}"`).join(' OR ');
    const hits = ((await client.call('Search identities', () =>
      api.searchPostV1({ search: { indices: ['identities'], query: { query }, includeNested: true } as any, limit: 250 }))) ?? []) as any[];
    for (const h of hits) {
      const lcs = h.lifecycleState;
      snap[h.id] = {
        name: h.name,
        identityProfile: h.identityProfile?.name,
        attributes: h.attributes ?? {},
        lifecycleState: lcs && typeof lcs === 'object' ? lcs.stateName ?? null : lcs ?? null,
        access: (h.access ?? []).map((a: any) => `${a.type}:${a.name}`).sort(),
      };
    }
  }
  for (const id of ids) if (!snap[id]) snap[id] = { missing: true };
  return snap;
}

export async function processIdentities(client: IscClient, ids: string[]): Promise<unknown> {
  if (ids.length > 250) throw new IscError('Keep the sample at 250 identities or fewer (API limit per call).');
  const api = client.api(IdentitiesApi);
  return client.call('Process identities', () => api.startIdentityProcessingV1({ processIdentitiesRequest: { identityIds: ids } }));
}

const fmt = (v: unknown): string => (v === undefined || v === null ? 'None' : JSON.stringify(v));

export function compareSnapshots(before: Snapshot, after: Snapshot, ignore = new Set(['lastRefresh', 'lastModified', 'modified'])): Record<string, string[]> {
  const report: Record<string, string[]> = {};
  for (const id of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const b = before[id] ?? {};
    const a = after[id] ?? {};
    const diffs: string[] = [];
    if (!!b.missing !== !!a.missing) diffs.push(`presence: ${b.missing ? 'missing' : 'present'} → ${a.missing ? 'missing' : 'present'}`);
    const ba = b.attributes ?? {};
    const aa = a.attributes ?? {};
    for (const k of [...new Set([...Object.keys(ba), ...Object.keys(aa)])].sort()) {
      if (ignore.has(k)) continue;
      if (JSON.stringify(ba[k]) !== JSON.stringify(aa[k])) diffs.push(`attr ${k}: ${fmt(ba[k])} → ${fmt(aa[k])}`);
    }
    if ((b.lifecycleState ?? null) !== (a.lifecycleState ?? null)) diffs.push(`lifecycleState: ${fmt(b.lifecycleState)} → ${fmt(a.lifecycleState)}`);
    const bAccess = new Set(b.access ?? []);
    const aAccess = new Set(a.access ?? []);
    for (const x of [...aAccess].filter((x) => !bAccess.has(x)).sort()) diffs.push(`access gained: ${x}`);
    for (const x of [...bAccess].filter((x) => !aAccess.has(x)).sort()) diffs.push(`access lost: ${x}`);
    if (diffs.length) report[`${id} (${a.name ?? b.name})`] = diffs;
  }
  return report;
}

/** Splits differences into ones the plan predicted and ones it didn't. */
/** Test identities whose planned new values SailPoint has not applied yet: it does that when it next processes them. */
export function notYet(before: Snapshot, after: Snapshot, expected: Record<string, Record<string, unknown>>): string[] {
  return Object.entries(expected).filter(([id, want]) => before[id] && after[id] && !after[id].missing
    && Object.entries(want).some(([k, v]) => !k.startsWith('__') && fmt((before[id].attributes ?? {})[k]) === fmt((after[id].attributes ?? {})[k]) && fmt(v) !== fmt((after[id].attributes ?? {})[k])))
    .map(([id]) => String(after[id].name ?? id)).sort();
}

export function classify(before: Snapshot, after: Snapshot, expected: Record<string, Record<string, unknown>>) {
  const out: { expected: Record<string, string[]>; unexpected: Record<string, string[]> } = { expected: {}, unexpected: {} };
  for (const [label, diffs] of Object.entries(compareSnapshots(before, after))) {
    const id = label.split(' ')[0];
    const predicted = expected[id] ?? {};
    for (const d of diffs) {
      let bucket: 'expected' | 'unexpected' = 'unexpected';
      if (d.startsWith('attr ')) {
        const attr = d.slice(5).split(':')[0];
        if (attr in predicted && fmt(predicted[attr]) === d.split(' → ').pop()) bucket = 'expected';
      } else if (d.startsWith('access gained: ') || d.startsWith('access lost: ')) {
        // Access changes the plan predicted (roles and access profiles), stored as "gained:TYPE:name".
        const access = (predicted.__access as string[] | undefined) ?? [];
        const [dir, item] = d.startsWith('access gained: ') ? ['gained', d.slice(15)] : ['lost', d.slice(13)];
        // Access that follows from the planned new values: a role by its rule, or what the new lifecycle state gives and takes.
        if (access.includes(`${dir}:${item}`) || ((predicted.__follows as string[] | undefined) ?? []).includes(dir)) bucket = 'expected';
      } else if (d.startsWith('lifecycleState: ')) {
        if (String(predicted.cloudLifecycleState ?? '\u0000').toLowerCase() === String(d.split(' → ').pop() ?? '').replace(/^"|"$/g, '').toLowerCase()) bucket = 'expected';
      }
      (out[bucket][label] ??= []).push(d);
    }
  }
  return out;
}
