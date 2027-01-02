/**
 * What somebody who reads a plan has to know first, in this order: what has to be fixed, what needs attention (found in a tenant, or something
 * the app can't check, see proof.ts), and what is only good to know.
 */
import { whyFails } from './words';
import { createHash } from 'crypto';
import type { Plan } from './pipeline';
import { Proof, needsAttention } from './proof';
import { deletedKeys } from './pipeline';
import { movedPeople } from './impact';
import { OWNER_PATH } from './owners';

export type Weight = 'fix' | 'break' | 'look';
export interface Point { weight: Weight; from: 'blocker' | 'fact' | 'caution' | 'review' | 'warning' | 'rights' | 'source'; text: string; /** Needs attention: what was found and how, or why it can't be checked. */ proof?: Proof; /** What its note has to say. */ ask?: string; /** How it is when this deploys: said beside the note. */ fact?: string; /** What its note is kept under. */ ref?: string; /** Of a caution: its id. */ id?: string; key?: string; keys?: string[]; /** Where it stands in each of them. */ each?: string[] }

/** What needs attention, the worst first: what stops working, goes missing or ends up twice. What a caution is, proof.ts says. */
const BREAKS = [
  'rename-feeds', 'retire:', 'source-shown:', 'old-technical:', 'name-off:', 'name-links:', 'name-gone:', 'name-twice:', 'named:', 'own-values:', 'takes-back:', 'credential', 'secret:', 'values-exception', 'cluster:', 'license:', 'correlation:', 'long-number:', 'connector-version:', 'no-create-policy:', 'same-values:',
  'plain-secret:', 'code-password:', 'sandbox-address:', 'test-address:', 'profile-direct:', 'rule-waiting:', 'rule-tls:', 'rule-runs:', 'wf-stays-off:', 'wf-calls:', 'wf-unknown:', 'wf-credentials:', 'owner-missing:', 'owner-inactive:', 'members:', 'role-off', 'name-text:', 'tenant-address:', 'name-pairs', 'not-there-yet:', 'renamed:', 'nearly-there:', 'odd-name:', 'http:', 'logo:',
];
/** Points of the impact analysis that are only worth a look: a guess, or how a workflow works. */
const SMALLER = /looks like the name of a rule|^Steps of this workflow that change|^Some people could get or lose a role/;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** What an approval confirms about names, one line for each that can take something away or change something that is there, the worst first. */
export function namesConfirmed(p: Pick<Plan, 'nameQuestions' | 'target'>): string[] {
  const all = (p.nameQuestions ?? []).filter((q) => q.answer && q.by !== 'target'), yes = (q: (typeof all)[number]) => q.answer === 'yes';
  const rule = all.filter((q) => q.kind === 'text' && q.key.startsWith('ROLE::') && /^membership\b/.test(q.path ?? '')), texts = all.filter((q) => q.kind === 'text' && !rule.includes(q)), changed = texts.filter(yes), left = texts.filter((q) => !yes(q));
  const few = (l: typeof all) => [...new Set(l.map((q) => q.key))].slice(0, 3).join(', ') + (new Set(l.map((q) => q.key)).size > 3 ? ' and more' : '');
  return [
    ...all.filter((q) => q.kind === 'link' && yes(q)).map((q) => `${q.key} already exists in ${p.target}, and this app did not create it. The developer says that it is the same object as "${q.from}" in the sandbox. If you approve, it will be changed.`),
    ...rule.map((q) => (yes(q) ? `The rule that gives people ${q.key} changes: "${q.from}" becomes "${q.to}" in ${p.target}. This decides who gets the role.` : `The rule that gives people ${q.key} keeps the sandbox name "${q.from}". In ${p.target} the name is "${q.to}", so people can lose the role.`)),
    ...all.filter((q) => q.kind === 'technical').map((q) => (yes(q) ? `${q.key} will use the source "${q.to}" in ${p.target} instead of "${q.from}".` : `${q.key} still uses the source name "${q.from}".${q.to && q.why === 'other' ? ` In ${p.target} it is "${q.to}".` : ''} The developer says that this is right.`)),
    ...all.filter((q) => q.kind === 'code' && yes(q)).map((q) => `The code of ${q.key} still uses the sandbox name "${q.from}". In ${p.target} the name is "${q.to}". The developer says that the code is right as it is.`),
    ...(changed.length ? [`${count(changed.length, 'text')} ${changed.length === 1 ? 'changes' : 'change'} to the name used in ${p.target}, in ${few(changed)}.`] : []),
    ...(left.length ? [`${count(left.length, 'text')} ${left.length === 1 ? 'keeps' : 'keep'} the sandbox name, in ${few(left)}. The developer says that this is right.`] : []),
  ];
}

export function points(p: Plan, blockers: string[] = p.blockers ?? []): Point[] {
  // A missing owner blocks each object and is named by a caution as well, which has the button to choose another: said once, there.
  const missing = new Map((p.cautions ?? []).flatMap((c) => (c.id.startsWith('owner-missing:') ? [[c.id.slice(14), c] as const] : [])));
  const nobody = (text: string): string | undefined => { const who = /: Needs identity "(.+?)" \(([^)]*)\), who doesn't exist/.exec(text) ?? /: the person "(.+?)" \(([^)]*)\) wasn't matched: (?:nobody|\d+ people) in /.exec(text); return who && OWNER_PATH.test(who[2]) && missing.has(who[1]) ? who[1] : undefined; };
  // Several people fit: that is not the same as nobody.
  const several = (who: string) => blockers.filter((b) => nobody(b) === who).map((b) => /wasn't matched: (\d+ people in .+? have .+?")\. /.exec(b)?.[1]).find(Boolean);
  const fixes = new Set(blockers.map(nobody).filter((x): x is string => !!x));
  const out: Point[] = fixesTogether(blockers.filter((b) => !nobody(b))).map((text) => ({ weight: 'fix', from: 'blocker', text }));
  for (const who of fixes) { const c = missing.get(who)!; out.push({ weight: 'fix', from: 'caution', text: several(who) ? c.text.replace(/ isn't in .*$/, ` can't be matched, because ${several(who)}. Choose the right person.`) : c.text.replace(/ SailPoint takes no object .*$/, ' Choose another owner or create the identity first.'), id: c.id, key: c.key, ...(c.keys ? { keys: c.keys } : {}) }); }
  const facts: string[] = [], dels = deletedKeys(p).length, access = p.analysis?.access ?? [];
  // Each of them has a point of its own already: how many there are says nothing new.
  const told = (p.cautions ?? []).filter((c) => /deleted from /.test(c.text)).map((c) => c.text).join('\n'), eachTold = dels > 0 && deletedKeys(p).every((k) => told.includes(k.slice('DELETE::'.length).split('::').slice(1).join('::')));
  if (dels && !eachTold) facts.push(`${count(dels, 'object')} ${dels === 1 ? 'is' : 'are'} deleted from ${p.target}.`);
  facts.push(...namesConfirmed(p));
  // A role with many people has a point of its own, with its name: they are not counted a second time here.
  const named = new Set((p.analysis?.findings ?? []).filter((f) => f.id === 'f-access').map((f) => f.key)), rest0 = access.filter((r) => !named.has(r.key));
  const lost = rest0.reduce((n, r) => n + (r.lost ?? 0), 0), gained = rest0.reduce((n, r) => n + (r.gained ?? 0), 0);
  if (lost) facts.push(`${count(lost, 'person loses', 'people lose')} a role or access profile.`);
  for (const [name, v] of Object.entries(p.impact?.profiles ?? {})) {
    if ((p.analysis?.findings ?? []).some((f) => f.id === 'f-state-move' && f.key === `IDENTITY_PROFILE::${name}`)) continue;
    const n = movedPeople(v.sample), about = v.sample && v.sample.people > v.sample.looked ? 'About ' : '';
    if (n) facts.push(`${about}${count(n, 'person', 'people')} of the identity profile "${name}" ${n === 1 ? 'gets' : 'get'} a new lifecycle state.`);
  }
  if (gained >= 100) facts.push(`${count(gained, 'person gains', 'people gain')} a role or access profile.`);
  const read: Proof = p.counted ?? { kind: 'found', checked: `Read in ${p.target} when this was planned.` }, what = p.readAt?.object ?? read;
  out.push(...facts.map((text): Point => ({ weight: 'break', from: 'fact', text, proof: /person|people/.test(text) ? read : what })));

  const rest: (Point & { rank: number })[] = [];
  for (const c of p.cautions ?? []) {
    if (c.id.startsWith('owner-missing:') && fixes.has(c.id.slice(14))) continue;
    const at = BREAKS.findIndex((id) => c.id.startsWith(id)), on = needsAttention(c.id);
    rest.push({ weight: on ? 'break' : 'look', from: 'caution', text: c.text, id: c.id, key: c.key, ...(c.proof ? { proof: c.proof } : {}), ...(c.ask ? { ask: c.ask } : {}), ...(c.fact ? { fact: c.fact } : {}), ...(c.keys ? { keys: c.keys } : {}), ...(c.each ? { each: c.each } : {}), rank: !on ? 200 : c.proof?.kind === 'cant' ? 150 + Math.max(0, at) / 100 : at < 0 ? 140 : at });
  }
  for (const f of (p.analysis?.findings ?? []).filter((x) => x.level === 'high')) {
    // Its source is named in what has to be fixed first: then it isn't open which one is meant.
    const same = f.id === 'f-namesakes-any' ? /named "(.+?)"/.exec(f.message)?.[1] : undefined;
    if (same && blockers.some((b) => b.includes(f.key) && b.includes(`"${same}"`) && / from source "/.test(b))) continue;
    const small = f.id ? f.id.startsWith('s-') : SMALLER.test(f.message);
    rest.push({ weight: small ? 'look' : 'break', from: 'review', text: f.message, key: f.key, ...(f.proof ? { proof: f.proof } : {}), rank: small ? 201 : 2.5 });
  }
  // Many sources of a tenant can be down for the same reason: one line for each reason.
  const down = new Map<string, string[]>();
  for (const x of p.sourcesBefore ?? []) if (!x.ok && !rest.some((r) => r.key === `SOURCE::${x.name}` && r.text.includes('already fails'))) { const why = whyFails(x.detail); down.set(why, [...(down.get(why) ?? []), x.name]); }
  for (const [why, names] of down) {
    const one = names.length === 1, who = names.length > 9 ? `${names.slice(0, 8).join(', ')} and ${names.length - 8} more` : one ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    rest.push({ weight: 'look', from: 'source', text: `${who} ${one ? 'was' : 'were'} already failing before this change: ${one ? why : why.replace(/^its virtual appliance/, 'the virtual appliance')}. ${one ? 'It' : 'They'} won't count against this deployment.`, rank: 202 });
  }
  for (const w of (p.warnings ?? []).filter((x) => !blockers.some((b) => b.startsWith(x)))) rest.push({ weight: 'look', from: 'warning', text: w, rank: 203 });
  for (const v of p.visibility ?? []) for (const w of v.warnings ?? []) rest.push({ weight: 'look', from: 'rights', text: w, rank: 204 });
  // Sorting keeps the order within a rank.
  out.push(...rest.sort((a, b) => a.rank - b.rank).map(({ rank: _, ...x }) => x));
  return out.map((x) => (x.weight === 'break' ? { ...x, ref: refOf(x) } : x));
}

/** The same point in the next plan has the same one, whatever the numbers in it. */
const sameOne = (x: Point): string => `${x.key ?? ''}|${x.id ?? x.text.replace(/\d[\d.,]*/g, '#')}`;
const refOf = (x: Point): string => createHash('sha256').update(sameOne(x)).digest('hex').slice(0, 8);

/** What the developer wrote about each point that could break something: with the check in the app, or in the pull request. */
export function notesOf(p: Pick<Plan, 'checked' | 'notes' | 'author'>): Map<string, { text: string; by: string }> {
  const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 500) : '');
  const of = (n: unknown, by: string) => Object.entries(n && typeof n === 'object' ? n as Record<string, unknown> : {}).flatMap(([k, v]) => (clean(v) ? [[k, { text: clean(v), by }] as const] : []));
  return new Map([...of(p.notes, p.author), ...of(p.checked?.notes, p.checked?.by ?? p.author)]);
}

/** Lines "Note 1a2b3c4d: the note" of a pull request or a commit message. */
export function notesIn(text: string): Record<string, string> {
  return Object.fromEntries([...text.matchAll(/^[ \t>*-]*Note[ \t]+`?([0-9a-f]{8})`?[ \t]*:[ \t]*(\S[^\r\n]*)$/gim)].slice(0, 500).map((m) => [m[1].toLowerCase(), m[2].trim().slice(0, 500)]));
}

/** The risk as it is said: never low while something was found that needs attention. What can't be checked doesn't raise it. */
export function riskNow(p: Plan): Plan['risk'] {
  const n = points(p, []).filter((x) => x.weight === 'break' && x.proof?.kind !== 'cant').length;
  if (!p.risk) return p.risk;
  // As many as the page lists, and not how many raised the risk.
  const reasons = [...p.risk.reasons.filter((x) => !/that needs? attention$/.test(x)), ...(n ? [`${n === 1 ? '1 point that needs' : `${n} points that need`} attention`] : [])];
  return { ...p.risk, level: p.risk.level === 'low' && n ? 'medium' : p.risk.level, reasons };
}

/** The key in front only where the text doesn't name the object itself. */
export const said = (x: Point): string => (x.from === 'review' && x.key && !new RegExp(`^[A-Z][a-z]+ "${nameOfKey(x.key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" `).test(x.text) ? `${x.key}: ${x.text}` : x.text);
const nameOfKey = (key: string): string => key.slice(key.indexOf('::') + 2);

/** What has to be fixed, and is the same for several objects: one line with their names. `key` is the object a line is about. */
export function fixesTogether(lines: string[]): string[] {
  const part = (b: string): { key: string; why: string; text: (keys: string) => string } | null => {
    const needs = /^(WORKFLOW::.+?) (uses the workflow parameter ".+?", which isn't in .+)$/s.exec(b);
    if (needs) return { key: needs[1], why: needs[2], text: (l) => `${l}. Each of them ${needs[2]}` };
    const m = /^([A-Z_]+::.+?): (.+)$/s.exec(b);
    if (!m) return null;
    const from = /^Needs the entitlements? .+ from source "(.+?)", (which .+)$/s.exec(m[2]);
    // The same source missing in many transforms, each with the field where it stands.
    const lack = /^Needs (the [a-z ]+ ".+?") \([^()]*\), (which is not in .+)$/s.exec(m[2]) ?? /^Needs (the [a-z ]+ ".+?"), (which is not in .+)$/s.exec(m[2]);
    return lack ? { key: m[1], why: `lack|${lack[1]}|${lack[2]}`, text: (l) => `${l}. Each of them needs ${lack[1]}, ${lack[2]}` } : from ? { key: m[1], why: `entitlements|${from[1]}|${from[2]}`, text: (l) => `${l}. Each of them needs entitlements from the source "${from[1]}", ${from[2].replace('then deploy this.', 'then deploy these.')}` }
      : { key: m[1], why: m[2], text: (l) => `${l}. For each of them: ${m[2]}` };
  };
  const all = new Map<string, Set<string>>();
  for (const b of lines) { const x = part(b); if (x) all.set(x.why, (all.get(x.why) ?? new Set()).add(x.key)); }
  const done = new Set<string>();
  return lines.flatMap((b) => {
    const x = part(b), keys = x ? [...all.get(x.why)!] : [];
    if (!x || keys.length < 2) return [b];
    if (done.has(x.why)) return [];
    done.add(x.why);
    return [x.text(`${keys.length.toLocaleString('en-US')} objects (${keys.slice(0, 5).join(', ')}${keys.length > 5 ? ` and ${keys.length - 5} more` : ''})`)];
  });
}

/** What the developer has to check, as one short code: it stays the same while the points do, whatever the numbers in them. */
export function checkCode(p: Plan): { code: string; count: number } | undefined {
  const l = points(p, []).filter((x) => x.weight === 'break');
  if (!l.length) return undefined;
  const said = l.map(sameOne).sort();
  return { count: l.length, code: createHash('sha256').update(said.join('\n')).digest('hex').slice(0, 10) };
}
