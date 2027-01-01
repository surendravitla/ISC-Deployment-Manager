/**
 * Calls whose paths come from the rules file: each name has one or more paths, tried in order, so a version
 * SailPoint moves or a tenant that answers on another version is a rules file change, not a new release.
 */
import { AxiosResponse } from 'axios';
import { IscClient, IscError } from './client';
import { loadRules, noteNotice } from './platform';
import { changeObservations } from './gate';
import { retiredPathOf } from './deprecations';

const working = new Map<string, number>();
const olderNoted = new Set<string>();

/** The tenant answered only on a path further down the list: recorded once, when that path is one SailPoint is retiring. */
async function noteOlderPath(tenant: string, name: string, used: string, first: string, dataDir?: string | null): Promise<void> {
  try {
    const rule = retiredPathOf(used, dataDir);
    if (!rule || olderNoted.has(`${tenant}|${name}`)) return;
    olderNoted.add(`${tenant}|${name}`);
    await changeObservations(tenant, (o) => {
      noteNotice(o, {
        id: `older-path:${name}`, kind: 'deprecated',
        plain: `${tenant} doesn't answer ${first} yet, so the app used ${used}. ${rule.note}`,
        next: 'Nothing to do now. If this is still shown close to the date, ask SailPoint when the tenant gets the new path.',
      });
    });
  } catch { /* a note only */ }
}

export function paths(name: string, dataDir?: string | null): string[] {
  const e = (loadRules(dataDir) as any).endpoints?.[name];
  if (!Array.isArray(e) || !e.length) throw new IscError(`The rules file has no path for "${name}".`);
  return e.map(String);
}

function fill(path: string, vars: Record<string, string>): string {
  return path.replace(/\{(\w+)\}/g, (_, k) => {
    if (vars[k] === undefined) throw new IscError(`Missing ${k} for ${path}`);
    return encodeURIComponent(vars[k]);
  });
}

/**
 * One call by name. Tries the paths in order and remembers, per tenant, the first that answers anything but 404.
 * Headers the rules file lists for the name (for example an experimental-API header) are added.
 */
export async function callNamed<T = any>(client: IscClient, what: string, method: string, name: string, vars: Record<string, string> = {},
  o: { params?: Record<string, unknown>; data?: unknown; headers?: Record<string, string>; dataDir?: string | null } = {}): Promise<AxiosResponse<T>> {
  const all = paths(name, o.dataDir);
  const key = `${client.tenantName}|${name}`;
  const start = working.get(key) ?? 0;
  const order = [...all.slice(start), ...all.slice(0, start)];
  const extra = ((loadRules(o.dataDir) as any).endpoint_headers?.[name] ?? {}) as Record<string, string>;
  let last: unknown, firewall = false;
  for (const p of order) {
    try {
      const r = await client.request<T>(what, method, fill(p, vars), { params: o.params, data: o.data, headers: { ...extra, ...(o.headers ?? {}) } });
      if (firewall) return r;
      working.set(key, all.indexOf(p));
      // One object that isn't found at the new address can be one that was made a moment ago: no proof that the tenant lacks the address.
      if (all.indexOf(p) > 0 && !all[0].includes('{')) void noteOlderPath(client.tenantName, name, p, all[0], o.dataDir);
      return r;
    } catch (e) {
      last = e;
      // What the firewall in front of SailPoint refuses at one address (a real driver file, say) it can let through at the other. Nothing was done.
      if ((e as IscError).edgeRefusal) firewall = true;
      if (!((e as IscError).edgeRefusal || [404, 410].includes((e as IscError).status ?? 0)) || order.indexOf(p) === order.length - 1) throw e;
    }
  }
  throw last;
}

export async function getNamed<T = any>(client: IscClient, what: string, name: string, vars: Record<string, string> = {}, params?: Record<string, unknown>): Promise<T> {
  return (await callNamed<T>(client, what, 'GET', name, vars, { params })).data;
}

/** Every page of a list call by name (offset and limit). */
export async function listNamed<T = any>(client: IscClient, what: string, name: string, vars: Record<string, string> = {}, params: Record<string, unknown> = {}): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; offset < 100_000; offset += 250) {
    const page = (await callNamed<T[] | { items?: T[] }>(client, what, 'GET', name, vars, { params: { ...params, limit: 250, offset } })).data;
    const items = Array.isArray(page) ? page : (page?.items ?? []);
    out.push(...items);
    if (items.length < 250) break;
  }
  return out;
}

export const JSON_PATCH = { 'Content-Type': 'application/json-patch+json' };

/** A multipart body with one file (and optional text fields), for uploads. */
export function multipart(fileField: string, fileName: string, bytes: Buffer, fields: Record<string, string> = {}, type = 'application/octet-stream'): { data: Buffer; headers: Record<string, string> } {
  const boundary = `iscdm${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (fileField) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName.replace(/"/g, '')}"\r\nContent-Type: ${type}\r\n\r\n`));
    parts.push(bytes, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { data: Buffer.concat(parts), headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } };
}
