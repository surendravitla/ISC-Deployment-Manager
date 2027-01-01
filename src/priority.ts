/**
 * What somebody who reads a plan has to know first. Everything the checks said is still there; this decides the order: what has to be fixed,
 * what could break something in the target or take something away from people, and the smaller points.
 */
import type { Plan } from './pipeline';
import { deletedKeys } from './pipeline';
import { movedPeople } from './impact';
import { OWNER_PATH } from './owners';

export type Weight = 'fix' | 'break' | 'look';
export interface Point { weight: Weight; from: 'blocker' | 'fact' | 'caution' | 'review' | 'warning' | 'rights' | 'source'; text: string; /** Of a caution: its id. */ id?: string; key?: string; keys?: string[] }

/** Cautions that name something that stops working, goes missing or ends up twice, the worst first. Every other one is a smaller point. */
const BREAKS = [
  'retire:', 'named:', 'own-values:', 'takes-back:', 'credential', 'secret:', 'values-exception', 'cluster:', 'license:', 'correlation:', 'long-number:', 'connector-version:', 'no-create-policy:', 'same-values:',
  'plain-secret:', 'code-password:', 'sandbox-address:', 'test-address:', 'profile-direct:', 'rule-waiting:', 'rule-tls:', 'rule-runs:', 'wf-stays-off:', 'wf-calls:', 'wf-unknown:', 'wf-credentials:', 'owner-missing:', 'owner-inactive:', 'members:', 'not-there-yet:', 'renamed:', 'nearly-there:', 'odd-name:', 'http:', 'logo:',
];
/** Points of the impact analysis that are only worth a look: a guess, or how a workflow works. */
const SMALLER = /looks like the name of a rule|^Steps of this workflow that change|^Some people could get or lose a role/;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function points(p: Plan, blockers: string[] = p.blockers ?? []): Point[] {
  // A missing owner blocks each object and is named by a caution as well, which has the button to choose another: said once, there.
  const missing = new Map((p.cautions ?? []).flatMap((c) => (c.id.startsWith('owner-missing:') ? [[c.id.slice(14), c] as const] : [])));
  const nobody = (text: string): string | undefined => { const who = /: Needs identity "(.+?)" \(([^)]*)\), who doesn't exist/.exec(text); return who && OWNER_PATH.test(who[2]) && missing.has(who[1]) ? who[1] : undefined; };
  const fixes = new Set(blockers.map(nobody).filter((x): x is string => !!x));
  const out: Point[] = blockers.filter((b) => !nobody(b)).map((text) => ({ weight: 'fix', from: 'blocker', text }));
  for (const who of fixes) { const c = missing.get(who)!; out.push({ weight: 'fix', from: 'caution', text: c.text.replace(/ SailPoint may refuse .*$/, ' Choose another owner or create the identity first.'), id: c.id, key: c.key, ...(c.keys ? { keys: c.keys } : {}) }); }
  const facts: string[] = [], dels = deletedKeys(p).length, access = p.analysis?.access ?? [];
  if (dels) facts.push(`${count(dels, 'object')} ${dels === 1 ? 'is' : 'are'} deleted from ${p.target}.`);
  const lost = access.reduce((n, r) => n + (r.lost ?? 0), 0), gained = access.reduce((n, r) => n + (r.gained ?? 0), 0);
  if (lost) facts.push(`${count(lost, 'person loses', 'people lose')} a role or access profile.`);
  for (const [name, v] of Object.entries(p.impact?.profiles ?? {})) {
    const n = movedPeople(v.sample), about = v.sample && v.sample.people > v.sample.looked ? 'About ' : '';
    if (n) facts.push(`${about}${count(n, 'person', 'people')} of the identity profile "${name}" ${n === 1 ? 'gets' : 'get'} a new lifecycle state.`);
  }
  if (gained >= 100) facts.push(`${count(gained, 'person gains', 'people gain')} a role or access profile.`);
  out.push(...facts.map((text): Point => ({ weight: 'break', from: 'fact', text })));

  const rest: (Point & { rank: number })[] = [];
  for (const c of p.cautions ?? []) {
    if (c.id.startsWith('owner-missing:') && fixes.has(c.id.slice(14))) continue;
    const at = BREAKS.findIndex((id) => c.id.startsWith(id));
    rest.push({ weight: at < 0 ? 'look' : 'break', from: 'caution', text: c.text, id: c.id, key: c.key, ...(c.keys ? { keys: c.keys } : {}), rank: at < 0 ? 200 : at });
  }
  for (const f of (p.analysis?.findings ?? []).filter((x) => x.level === 'high')) {
    const small = SMALLER.test(f.message);
    rest.push({ weight: small ? 'look' : 'break', from: 'review', text: f.message, key: f.key, rank: small ? 201 : 2.5 });
  }
  for (const s of (p.sourcesBefore ?? []).filter((x) => !x.ok && !rest.some((r) => r.key === `SOURCE::${x.name}` && r.text.includes('already fails')))) rest.push({ weight: 'look', from: 'source', text: `${s.name} was already failing before this change: ${String(s.detail).replace(/\.+$/, '')}. It won't count against this deploy.`, rank: 202 });
  for (const w of (p.warnings ?? []).filter((x) => !blockers.some((b) => b.startsWith(x)))) rest.push({ weight: 'look', from: 'warning', text: w, rank: 203 });
  for (const v of p.visibility ?? []) for (const w of v.warnings ?? []) rest.push({ weight: 'look', from: 'rights', text: w, rank: 204 });
  // Sorting keeps the order within a rank.
  out.push(...rest.sort((a, b) => a.rank - b.rank).map(({ rank: _, ...x }) => x));
  return out;
}

/** The key in front only where the text doesn't name the object itself. */
export const said = (x: Point): string => (x.from === 'review' && x.key ? `${x.key}: ${x.text}` : x.text);
