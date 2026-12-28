/**
 * A tenant has one name in the app, however it was typed: acme, acme.identitynow.com and https://acme.api.identitynow.com are
 * the same. Otherwise a pipeline and the app would not see that they change the same tenant, and what an admin set for
 * "acme" would not hold for a pipeline that calls it by its address.
 */
const ADDRESS = /^(?:https?:\/\/)?([^./\s]+)(?:\.api|\.login)?\.(identitynow(?:-[a-z]+)?\.com|saas\.sailpoint\.com)(?:[/:].*)?$/i;

export function tenantWord(name: string): string {
  return ADDRESS.exec(name.trim())?.[1] ?? name.trim();
}

/** The API address that goes with what was typed, when no other is given. */
export function apiAddress(name: string): string {
  const m = ADDRESS.exec(name.trim());
  return `https://${m?.[1] ?? name.trim()}.api.${m && !/saas/i.test(m[2]) ? m[2].toLowerCase() : 'identitynow.com'}`;
}

export const sameTenant = (a: string, b: string): boolean => tenantWord(a).toLowerCase() === tenantWord(b).toLowerCase();
