/**
 * Attributes of a source's schema that SailPoint doesn't let go. A new Active Directory source, for one, gets displayName, manager, sn and a
 * few more, and an update without them is refused ("Unable to delete attributes"), though nothing in the tenant uses them. They stay. The
 * refusal is remembered per tenant and source, so the next plan doesn't offer the same removal again.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomic } from './shared';
import { ExportDoc } from './spconfig';

type Known = Record<string, Record<string, string[]>>;
const file = (dataDir: string): string => join(dataDir, 'schema-kept.json');
const idOf = (source: string, schema: string): string => `${source.toLowerCase()}|${schema.toLowerCase()}`;

function read(dataDir: string): Known {
  try { return existsSync(file(dataDir)) ? JSON.parse(readFileSync(file(dataDir), 'utf8')) : {}; } catch { return {}; }
}

export function rememberKept(dataDir: string, tenant: string, source: string, schema: string, names: string[]): void {
  const all = read(dataDir), t = (all[tenant] ??= {}), id = idOf(source, schema), now = [...new Set([...(t[id] ?? []), ...names])].sort();
  if (JSON.stringify(now) === JSON.stringify(t[id])) return;
  t[id] = now;
  writeAtomic(file(dataDir), `${JSON.stringify(all, null, 2)}\n`);
}

/** The plan with those attributes as the target has them, and a line for each source that says so. */
export function withKeptAttributes(bundle: ExportDoc, there: ExportDoc, dataDir: string, tenant: string): { bundle: ExportDoc; lines: string[] } {
  const known = read(dataDir)[tenant];
  if (!known) return { bundle, lines: [] };
  const lines: string[] = [];
  const objects = bundle.objects.map((it) => {
    if (it.self?.type !== 'SOURCE' || !Array.isArray((it.object as any)?.schemas)) return it;
    const name = String(it.self.name), cur = there.objects.find((x) => x.self?.type === 'SOURCE' && String(x.self?.name).toLowerCase() === name.toLowerCase());
    if (!cur) return it;
    const o = structuredClone(it.object) as any;
    let any = false;
    for (const s of o.schemas) {
      const names = known[idOf(name, String(s?.name))], has = new Set((s?.attributes ?? []).map((a: any) => String(a?.name).toLowerCase()));
      const stay = names ? ((cur.object as any)?.schemas ?? []).filter((x: any) => x?.name === s.name).flatMap((x: any) => x.attributes ?? []).filter((a: any) => names.includes(a?.name) && !has.has(String(a?.name).toLowerCase())) : [];
      if (!stay.length) continue;
      s.attributes = [...(s.attributes ?? []), ...structuredClone(stay)];
      any = true;
      lines.push(`SOURCE::${name}: ${stay.map((a: any) => a.name).join(', ')} stay${stay.length === 1 ? 's' : ''} in schema ${s.name}, because SailPoint refused to take ${stay.length === 1 ? 'it' : 'them'} out.`);
    }
    return any ? { ...it, object: o } : it;
  });
  return lines.length ? { bundle: { ...bundle, objects }, lines } : { bundle, lines };
}
