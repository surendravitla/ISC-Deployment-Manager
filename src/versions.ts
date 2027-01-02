/**
 * Earlier versions of one object in a tenant, from what the app has kept: each deployment holds the tenant as it was when it was planned, and
 * what it wrote. One of them can be planned again like any other change, with the same approvals, checks and rollback.
 */
import { Run } from './run';
import { ExportDoc, SpItem, keyOf, normalize, stable } from './spconfig';

export interface ObjectVersion {
  /** When the tenant held it. */
  at: string;
  run: string;
  /** The tenant before that deployment, or what it wrote. */
  side: 'before' | 'after';
  ticket: string;
  by: string;
  /** Not there at that time. */
  absent?: boolean;
  /** Changes when the content does: two versions with one mark are the same. */
  mark: string;
}

const inDoc = (doc: ExportDoc | null, key: string): SpItem | undefined => doc?.objects?.find((x) => keyOf(x).toLowerCase() === key.toLowerCase());
const markOf = (it: SpItem | undefined, doc: ExportDoc | null): string => (it ? stable(Object.values(normalize({ version: 1, objects: [it] } as unknown as ExportDoc, doc?.objects ?? [it]))[0] ?? null) : '');

/** The versions of an object the app knows, the newest first. Those that say the same as the one after them are left out. */
export async function versionsOf(runs: { run: Run; ticket: string; planned: string; author: string; target: string }[], key: string, tenant: string): Promise<ObjectVersion[]> {
  const all: ObjectVersion[] = [];
  for (const r of runs) {
    if (r.target.toLowerCase() !== tenant.toLowerCase()) continue;
    // A copy of a whole tenant takes a while to read, and there can be hundreds: everybody else is answered in between.
    await new Promise((next) => setImmediate(next));
    const before = r.run.load<ExportDoc | null>('target-before.json', null);
    const type = key.split('::')[0];
    const it = inDoc(before, key);
    // A copy that holds nothing of this kind says nothing about it.
    if (it || (before && before.objects.some((x) => x.self?.type === type))) all.push({ at: r.planned, run: r.run.id, side: 'before', ticket: r.ticket, by: r.author, mark: markOf(it, before), ...(it ? {} : { absent: true }) });
    const d = r.run.load<{ at?: string; actor?: string; deploy?: { status?: string } } | null>('deploy.json', null);
    const p = r.run.load<{ adds: string[]; modifies: Record<string, unknown> } | null>('plan.json', null);
    if (d?.deploy?.status === 'COMPLETE' && p && [...p.adds, ...Object.keys(p.modifies)].some((k) => k.toLowerCase() === key.toLowerCase())) {
      const doc = r.run.load<ExportDoc | null>('bundle.json', null), sent = inDoc(doc, key);
      if (sent) all.push({ at: String(d.at ?? r.planned), run: r.run.id, side: 'after', ticket: r.ticket, by: String(d.actor ?? ''), mark: markOf(sent, doc) });
    }
  }
  all.sort((a, b) => b.at.localeCompare(a.at));
  return all.filter((v, i) => i === all.length - 1 || v.mark !== all[i + 1].mark);
}

/** The object of one version, as it is planned. */
export function objectOf(run: Run, side: 'before' | 'after', key: string): SpItem | null {
  const doc = run.load<ExportDoc | null>(side === 'before' ? 'target-before.json' : 'bundle.json', null), it = inDoc(doc, key);
  if (!it) return null;
  // What its ids mean is in the copy it comes from.
  const refs = (doc!.objects ?? []).filter((x) => x.self?.id && x !== it && JSON.stringify(it.object).includes(String(x.self.id))).map((x) => ({ id: String(x.self!.id), type: String(x.self!.type), name: String(x.self!.name) }));
  return { ...it, ...(refs.length ? { references: refs } : {}) } as SpItem;
}

/** Kinds of objects a copy doesn't hold whole: a source lacks its passwords and files. */
export const NOT_RESTORED: Record<string, string> = {
  SOURCE: 'A source is put back by rolling back the deployment that changed it, or by deploying its file from Git: a single copy lacks its passwords and uploaded files.',
  IDENTITY_OBJECT_CONFIG: 'The identity attributes are shared by every identity profile, so an earlier version isn\'t put back by itself.',
  CONNECTOR_FILE: 'Uploaded files are in no copy.', CUSTOM_CONNECTOR: 'Uploaded files are in no copy.', BRANDING_LOGO: 'Uploaded files are in no copy.',
};
