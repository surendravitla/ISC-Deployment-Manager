/**
 * The tenant's own address, written into an object: a workflow that calls SailPoint's API at https://acme-sb.api.identitynow.com, or an
 * email with a link to acme-sb.identitynow.com. In another tenant it is the address of that one.
 */
import { AppliedSubstitution } from './governance';
import { ExportDoc, keyOf } from './spconfig';

export interface Tenant { name: string; baseUrl?: string }
/** The address people sign in at is the same kind everywhere. */
const SIGN_IN = '.login.sailpoint.com';
const ZONES = ['identitynow.com', 'identitynow-demo.com', 'saas.sailpoint.com', 'saas.sailpointfedramp.com'];
const ANY = new RegExp(`(?<![A-Za-z0-9.-])([a-z0-9][a-z0-9-]*)((?:\\.api)?\\.(?:${ZONES.map((z) => z.replace(/[.]/g, '\\.')).join('|')})|\\.login\\.sailpoint\\.com)(?![A-Za-z0-9-]|\\.[A-Za-z0-9])`, 'gi');
const zoneOf = (t: Tenant): string => ZONES.find((z) => String(t.baseUrl ?? '').toLowerCase().includes(`.${z}`)) ?? ZONES[0];
/** Code is never changed by the app. */
const CODE = new Set(['RULE', 'CONNECTOR_RULE']);
export const VALUE = 'Address of the tenant';
/** What stands there in an address that names no tenant. */
const NO_TENANT = new Set(['api', 'www', 'login', 'tenant', 'your-tenant', 'yourtenant', 'tenantname', 'tenant-name']);

/**
 * Writes the target's address where the sandbox's own one stands. `skip`: places where Settings gave a value, which counts. `other`: objects
 * that hold the address of a tenant that stays, with the reason to say it.
 */
export function ownAddress(bundle: ExportDoc, from: Tenant | null, to: Tenant, skip: { key: string; path: string }[] = []): { bundle: ExportDoc; applied: AppliedSubstitution[]; other: { key: string; path: string; tenant: string; code: boolean }[] } {
  const applied: AppliedSubstitution[] = [], other: { key: string; path: string; tenant: string; code: boolean }[] = [], set = new Set(skip.map((s) => `${s.key}|${s.path}`));
  const target = to.name.toLowerCase(), mine = from?.name.toLowerCase(), zone = zoneOf(to);
  const objects = bundle.objects.map((it) => {
    const key = keyOf(it), code = CODE.has(key.split('::')[0]);
    if (key.startsWith('DELETE::') || !/identitynow|\.sailpoint/i.test(JSON.stringify(it.object ?? null))) return it;
    const text = (v: string, path: string): string => v.replace(ANY, (all, name: string, rest: string) => {
      const who = name.toLowerCase();
      if (who === target || NO_TENANT.has(who) || set.has(`${key}|${path}`)) return all;
      if (who !== mine || code) { if (!other.some((x) => x.key === key && x.tenant === who)) other.push({ key, path, tenant: who, code: code && who === mine }); return all; }
      const now = rest.toLowerCase() === SIGN_IN ? `${to.name}${rest}` : `${to.name}${/^\.api\./i.test(rest) ? '.api' : ''}.${zone}`;
      applied.push({ key, path, from: all, to: now, value: VALUE });
      return now;
    });
    const walk = (v: any, path: string): any => (typeof v === 'string' ? text(v, path) : Array.isArray(v) ? v.map((x, i) => walk(x, `${path}[${i}]`))
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, path ? `${path}.${k}` : k)])) : v);
    const object = walk(it.object, '');
    return { ...it, object, ...(it.api ? { api: walk(it.api, '') } : {}) };
  });
  return { bundle: { ...bundle, objects }, applied, other };
}

export const addressCautions = (other: ReturnType<typeof ownAddress>['other'], target: string): { id: string; key: string; text: string }[] => other.map((x) => ({ id: `tenant-address:${x.key}:${x.tenant}`, key: x.key,
  text: `${x.key} has the web address of another tenant in it, ${x.tenant} (${x.path}). ${x.code ? `The app does not change code, so in ${target} it will still call ${x.tenant}. Correct the code if that is wrong.` : `It is not changed, so in ${target} it will still go to ${x.tenant}. Correct it if that is wrong.`}` }));
