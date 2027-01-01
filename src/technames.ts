/**
 * The second name of a source. SailPoint gives a source a technical name when it is created, the name it had then with something behind it:
 * "HR [source]", or "HR [source-1798759537125]" for the newer ones. It never changes, and it is another one in every tenant. Code of rules
 * names a source that way, so the same code can be wrong in another tenant although the source is called the same.
 *
 * SailPoint gives it only in the activity log, not with the source: the number is the time at which the source was made.
 */
import { IscClient } from './client';
import { NameQuestion, Names, questionId, textsOf } from './names';
import { AppliedSubstitution } from './governance';
import { ExportDoc, SpItem, keyOf } from './spconfig';

const MARK = / \[source(?:-[A-Za-z0-9]+)?\]/gi;
const CODE = new Set(['RULE', 'CONNECTOR_RULE']);
export const VALUE = 'Technical name in the target';
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const nameOf = (full: string): string => full.replace(/ \[source(?:-[A-Za-z0-9]+)?\]$/i, '');

const changeTexts = (v: any, fn: (text: string, path: string) => string, path = ''): any => (typeof v === 'string' ? fn(v, path)
  : Array.isArray(v) ? v.map((x, i) => changeTexts(x, fn, `${path}[${i}]`))
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, changeTexts(x, fn, path ? `${path}.${k}` : k)])) : v);

/** The technical names in a text. `known`: names of sources, so that "the source HR [source]" is not read as one long name. */
export function technicalNames(text: string, known: string[]): string[] {
  if (!text.includes('[')) return [];
  const out = new Set<string>();
  for (const m of text.matchAll(MARK)) {
    const before = text.slice(0, m.index), low = before.toLowerCase();
    const name = known.filter((n) => n && low.endsWith(n.toLowerCase()) && !/[\p{L}\p{N}]/u.test(before[before.length - n.length - 1] ?? '')).sort((a, b) => b.length - a.length)[0]
      ?? /["'`>]([^"'`<>\r\n]{1,128})$/.exec(before)?.[1]
      // Neither a known name nor in quotes: what stands there since the last sign. Too much of it is asked about, and never passed over.
      ?? /(?:^|[\r\n\t:;,=|()[\]{}]\s*)([^\r\n\t:;,=|()[\]{}"'`<>]{1,128})$/.exec(before)?.[1]?.trim();
    if (name) out.add(before.slice(before.length - name.length) + m[0]);
  }
  return [...out];
}

/** Names that stand in the target's object already, at the same place, are taken from there: somebody answered that before. */
export function asThere(bundle: ExportDoc, target: ExportDoc, names: Names, known: string[]): { bundle: ExportDoc; applied: AppliedSubstitution[] } {
  const there = new Map(target.objects.map((x) => [keyOf(x).toLowerCase(), x])), applied: AppliedSubstitution[] = [];
  const objects = bundle.objects.map((it): SpItem => {
    const key = keyOf(it), cur = there.get(key.toLowerCase());
    if (!cur || !JSON.stringify(it.object ?? {}).toLowerCase().includes('[source')) return it;
    const has = textsOf(cur.object);
    return { ...it, object: changeTexts(it.object, (text, path) => {
      const mine = technicalNames(text, known), old = mine.length ? has.get(path) : undefined;
      if (!old) return text;
      let out = text;
      for (const full of mine) {
        const to = names.of('SOURCE', nameOf(full))?.to ?? nameOf(full), now = technicalNames(old, [to, ...known]).find((x) => same(nameOf(x), to));
        if (now && now !== full && !old.includes(full)) { out = out.split(full).join(now); applied.push({ key, path, from: full, to: now, value: VALUE }); }
      }
      return out;
    }) };
  });
  return { bundle: { ...bundle, objects }, applied };
}

interface Listed { id: string; name: string; created?: string }
const near = (full: string, created: string | undefined): number => { const t = Number(/-(\d{13})\]$/.exec(full)?.[1]), c = Date.parse(created ?? ''); return t && c ? Math.abs(t - c) : Infinity; };
const MADE_WITHIN = 10 * 60_000;
const lucene = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

async function list(client: IscClient): Promise<Listed[]> {
  const out: Listed[] = [];
  for (let offset = 0; ; offset += 250) {
    const part = (await client.request<Listed[]>('List sources', 'GET', '/sources/v1', { params: { limit: 250, offset } })).data ?? [];
    out.push(...part);
    if (part.length < 250) return out;
  }
}
async function log(client: IscClient, query: string): Promise<string[]> {
  const hits = (await client.request<any[]>('Search audit events', 'POST', '/search/v1', { params: { limit: 250 }, data: { indices: ['events'], query: { query }, sort: ['-created'] } })).data ?? [];
  return [...new Set(hits.map((e) => String(e?.target?.name ?? '')).filter((n) => n.search(MARK) > 0))];
}

/** The technical name of a source of this tenant, from its activity log, or null when the log doesn't say. */
export async function technicalName(client: IscClient, source: Listed): Promise<string | null> {
  const mine = (await log(client, `target.name:${lucene(source.name)} AND target.name:source`)).filter((n) => same(nameOf(n), source.name));
  const sure = mine.map((n) => ({ n, d: near(n, source.created) })).sort((a, b) => a.d - b.d);
  // A source that was deleted and made again left its old name in the log: the one made at that time is meant.
  if (sure[0] && sure[0].d < MADE_WITHIN) return sure[0].n;
  const at = Date.parse(source.created ?? '');
  if (at) {
    // Renamed since: the technical name still has the first name in it.
    const around = await log(client, `technicalName:SOURCE_CREATE* AND created:[${new Date(at - MADE_WITHIN).toISOString()} TO ${new Date(at + MADE_WITHIN).toISOString()}]`);
    const hit = around.map((n) => ({ n, d: near(n, source.created) })).filter((x) => x.d < 5000).sort((a, b) => a.d - b.d)[0];
    if (hit) return hit.n;
  }
  const plain = mine.filter((n) => near(n, source.created) === Infinity);
  return plain.length === 1 ? plain[0] : null;
}

/**
 * Technical names of the sandbox's sources in these objects, each with the one the target has. What is asked is answered under its id:
 * "yes" writes the target's name, "no" leaves the text as it is.
 */
export async function askTechnical(bundle: ExportDoc, o: { source: IscClient | null; target: IscClient; names: Names; known: string[]; touched: (key: string) => boolean; answers: Record<string, 'yes' | 'no'>; now?: ExportDoc }): Promise<{ bundle: ExportDoc; applied: AppliedSubstitution[]; questions: NameQuestion[] }> {
  const known = [...new Set([...o.known, ...(o.now?.objects ?? []).filter((x) => x.self?.type === 'SOURCE' && x.self.name).map((x) => String(x.self!.name))])];
  const found: { key: string; path: string; full: string }[] = [];
  for (const it of bundle.objects) {
    if (!o.touched(keyOf(it)) || !JSON.stringify(it.object ?? {}).toLowerCase().includes('[source')) continue;
    for (const [path, text] of textsOf(it.object)) for (const full of technicalNames(text, known)) found.push({ key: keyOf(it), path, full });
  }
  if (!found.length) return { bundle, applied: [], questions: [] };
  const there = await list(o.target), here = o.source ? await list(o.source).catch(() => []) : [];
  const inTarget = new Map<string, { to: string; why: NonNullable<NameQuestion['why']> | 'right' }>();
  for (const full of new Set(found.map((f) => f.full))) {
    // The target's own, also of a source that was renamed there since.
    const its0 = there.find((s) => near(full, s.created) < 5000);
    if (its0) { const t = await technicalName(o.target, its0); if (t && same(t, full)) { inTarget.set(full, { to: t, why: 'right' }); continue; } }
    // By the time in it, when the source was renamed after it was made.
    const byTime = here.find((s) => near(full, s.created) < 5000), byName = byTime ? undefined : here.find((s) => same(s.name, nameOf(full)));
    // Without a time in it: another source can have taken that name since. Which one is meant is asked of the sandbox's log, and never guessed.
    const its = byName && o.source ? await technicalName(o.source, byName).catch(() => null) : null;
    if (its && !same(its, full)) { inTarget.set(full, { to: nameOf(full), why: 'taken' }); continue; }
    const own = byTime?.name ?? nameOf(full), called = o.names.of('SOURCE', own, (byTime ?? byName)?.id)?.to ?? own;
    const s = there.find((x) => same(x.name, called));
    const tech = s ? await technicalName(o.target, s) : null;
    inTarget.set(full, tech ? { to: tech, why: same(tech, full) ? 'right' : 'other' } : { to: called, why: s ? 'not-in-log' : 'new' });
  }
  const applied: AppliedSubstitution[] = [], questions: NameQuestion[] = [], swap = new Map<string, [string, string][]>();
  const has = new Map((o.now?.objects ?? []).map((x) => [keyOf(x).toLowerCase(), textsOf(x.object)]));
  for (const f of found) {
    const t = inTarget.get(f.full)!;
    if (t.why === 'right') continue;
    // The right one stands there already, also when the source was renamed since: somebody answered this before.
    const cur = t.why === 'other' ? has.get(f.key.toLowerCase())?.get(f.path) : undefined;
    if (cur?.includes(t.to) && !cur.includes(f.full)) { const k = `${f.key}|${f.path}`; swap.set(k, [...(swap.get(k) ?? []), [f.full, t.to]]); applied.push({ key: f.key, path: f.path, from: f.full, to: t.to, value: VALUE }); continue; }
    const id = questionId('technical', f.key, f.path, f.full), mayChange = t.why === 'other' && f.key.split('::')[0] !== 'RULE', answer = o.answers[id] === 'yes' && !mayChange ? undefined : o.answers[id];
    questions.push({ id, kind: 'technical', key: f.key, path: f.path, from: f.full, to: t.to, why: t.why, ...(mayChange ? { mayChange } : {}), ...(answer ? { answer } : {}) });
    if (answer === 'yes') { const k = `${f.key}|${f.path}`; swap.set(k, [...(swap.get(k) ?? []), [f.full, t.to]]); applied.push({ key: f.key, path: f.path, from: f.full, to: t.to, value: VALUE }); }
  }
  if (!swap.size) return { bundle, applied, questions };
  return { applied, questions, bundle: { ...bundle, objects: bundle.objects.map((it) => ({ ...it, object: changeTexts(it.object, (text, path) => (swap.get(`${keyOf(it)}|${path}`) ?? []).reduce((t, [a, b]) => t.split(a).join(b), text)) })) } };
}

/** What a question about a technical name says in the plan, until somebody answers it. */
export function technicalBlocker(q: NameQuestion, tenant: string): string {
  const where = `${q.key} uses the source name "${q.from}" ${CODE.has(q.key.split('::')[0]) ? 'in its code' : `in ${q.path}`}. SailPoint makes such a name by itself, and it is different in every tenant.`;
  if (q.why === 'new') return `${where} The source ${q.to} is not in ${tenant} yet, so it has no such name there. Deploy the source first and plan this again, or confirm that it is right as it is.`;
  if (q.why === 'taken') return `${where} In the sandbox, another source is called ${q.to} now, so the app can't tell which source is meant. Look it up in SailPoint and correct the text, or confirm that it is right as it is.`;
  if (q.why === 'not-in-log') return `${where} The app could not find the one of ${q.to}: the activity log in ${tenant} doesn't show it. Look it up in SailPoint, or confirm that it is right as it is.`;
  return `${where} In ${tenant} it is "${q.to}". ${q.mayChange ? 'Change it, or' : 'The app does not change the code of a cloud rule. Correct the code, or'} confirm that it is right as it is.`;
}

/**
 * A new source gets a technical name of its own. What is in the tenant already and still has the one of an earlier source of that name, which was
 * deleted, goes on looking for a source that is gone: said for each new source.
 */
export function oldTechnicalNames(target: ExportDoc, created: string[], tenant: string): { id: string; key: string; text: string }[] {
  const out: { id: string; key: string; text: string }[] = [];
  for (const name of created) {
    const uses = target.objects.filter((x) => x.self?.type !== 'SOURCE' && JSON.stringify(x.object ?? {}).toLowerCase().includes(`${JSON.stringify(name).slice(1, -1).toLowerCase()} [source`)
      && [...textsOf(x.object).values()].some((t) => technicalNames(t, [name]).some((f) => same(nameOf(f), name)))).map(keyOf);
    if (uses.length) out.push({ id: `old-technical:SOURCE::${name}`, key: `SOURCE::${name}`, text: `${uses.slice(0, 5).join(', ')}${uses.length > 5 ? ` and ${uses.length - 5} more` : ''} in ${tenant} ${uses.length === 1 ? 'uses' : 'use'} the technical name of an earlier source called ${name}. SailPoint gives the new source another one. After the deployment, correct it there, or ${uses.length === 1 ? 'it finds' : 'they find'} no source.` });
  }
  return out;
}
