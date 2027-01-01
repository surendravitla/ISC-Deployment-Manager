/**
 * The settings lock. A person can edit the settings file on their own computer; they can't edit the target
 * tenant without rights SailPoint gave them. So the fingerprint of the settings an admin saved is kept in the
 * target tenant, in one transform that nothing uses, and the app compares its own settings file with it before it
 * plans, approves or deploys. Whether a lock applies is read from the tenant, never from the file it protects.
 *
 * It is kept in every tenant of the deployment path. Another copy of the app, such as one a person started on their own
 * computer to deploy alone, finds it there, is refused, and says where to ask instead. That copy can't take the lock over.
 *
 * Only a SailPoint tenant admin can set, change or remove the lock (the engine checks the person's own rights).
 */
import { IscClient } from './client';
import { callNamed, listNamed } from './endpoints';
import { LOCK_NAME } from './spconfig';

export { LOCK_NAME };

export interface LockRecord {
  /** Fingerprint of the settings file as the admin saved it. */
  hash: string;
  at: string;
  by: string;
  /** Which copy of the app set it (its data folder), and where people open that one. */
  home?: string;
  address?: string;
  /** The rules were strict when it was set: a second admin confirms what changes them, whatever the file here says by now. */
  strict?: boolean;
}

interface Found { id: string; record: LockRecord | null }

async function find(client: IscClient): Promise<Found | null> {
  const all = await listNamed<any>(client, 'Read the settings lock', 'transforms', {}, { filters: `name eq "${LOCK_NAME}"` });
  const t = all.find((x) => x?.name === LOCK_NAME);
  if (!t) return null;
  try {
    const r = JSON.parse(String(t.attributes?.value ?? ''));
    return { id: String(t.id), record: typeof r?.hash === 'string' ? { hash: r.hash, at: String(r.at ?? ''), by: String(r.by ?? ''), ...(r.home ? { home: String(r.home) } : {}), ...(/^https?:\/\//.test(String(r.address ?? '')) ? { address: String(r.address) } : {}), ...(r.strict === true ? { strict: true } : {}) } : null };
  } catch {
    return { id: String(t.id), record: null };
  }
}

/** The lock in the tenant, or null when there is none. A lock that can't be read counts as one that matches nothing. */
export async function readLock(client: IscClient): Promise<LockRecord | null> {
  const f = await find(client);
  if (!f) return null;
  return f.record ?? { hash: '', at: '', by: '' };
}

export async function writeLock(client: IscClient, record: LockRecord): Promise<void> {
  const body = { name: LOCK_NAME, type: 'static', attributes: { value: JSON.stringify(record) } };
  const f = await find(client);
  if (f) await callNamed(client, 'Update the settings lock', 'PUT', 'transform', { id: f.id }, { data: body });
  else await callNamed(client, 'Create the settings lock', 'POST', 'transforms', {}, { data: body });
}

export async function removeLock(client: IscClient): Promise<boolean> {
  const f = await find(client);
  if (!f) return false;
  await callNamed(client, 'Remove the settings lock', 'DELETE', 'transform', { id: f.id });
  return true;
}
