/**
 * Who each object of a deployment touches, one line for every object of any kind: how many people, and how. Only read
 * from the target. What can't be counted before a deploy says so instead of showing nothing.
 */
import type { Analysis, AnalysisInput, Searcher } from './analysis';
import { collectRefs, lifecycleDoes, Ref } from './analysis';
import type { FewNamed } from './named';
import type { Newcomers } from './newcomers';
import { movedPeople, peopleRange, PeopleSample, scaledTo } from './impact';
import { ExportDoc, keyOf, SpItem } from './spconfig';
import { ruleRuns, TYPE_LABELS } from './words';

export interface Reach {
  key: string;
  change: 'new' | 'changed' | 'deleted';
  /** People it touches; null: SailPoint has no way to count them before. */
  people: number | null;
  /** The same in words. */
  what: string;
  /** The first few of them by name. */
  who?: FewNamed[];
  /** What happens, a sentence for each: how many people, and what. */
  says?: { people: string; does: string; what: string }[];
  /** People who belong to it and are in none of the numbers, because SailPoint's search doesn't give them. */
  unseen?: number;
  /** Nobody changes when it is deployed: it only applies to accounts SailPoint loads or changes later. */
  later?: boolean;
}

/** An account on the source is not a person who changes: on a big source that number would only frighten the reader. */
const LATER = 'No one changes when this is deployed.';

/** "Lose the role X" for one person: "loses the role X". */
const forOne = (what: string): string => what.replace(/^(get|lose|move|break|newly break|have|are)\b/, (v) => ({ get: 'gets', lose: 'loses', move: 'moves', break: 'breaks', 'newly break': 'newly breaks', have: 'has', are: 'is' })[v] ?? v).replace(/ and get\b/, ' and gets');
/** What happens, one plain sentence for each: how many people, what, and why. Without names. */
export const effectsOf = (r: Reach): { people: string; does: string; what: string }[] => [
  ...(r.who ?? []).map((w) => {
    const does = w.what.charAt(0).toLowerCase() + w.what.slice(1), why = /^lose the role /.test(does) ? ', because they no longer match its membership rule' : /^get the role /.test(does) ? ', because they now match its membership rule' : '';
    return { people: `${num(w.total)} ${w.of ? `of the ${num(w.of.some)} people we checked` : w.total === 1 ? 'person' : 'people'}`, does: `${w.total === 1 ? forOne(does) : does}${why}.`, what: w.what };
  }),
  ...(r.unseen && r.who?.length ? [{ people: `${num(r.unseen)} more ${r.unseen === 1 ? 'person' : 'people'}`, does: `could not be checked, because SailPoint has a processing error for ${r.unseen === 1 ? 'this person' : 'them'}.`, what: '' }] : []),
];

/** Settings of one source, named "<source> / <what>" or like the source itself. */
const OF_SOURCE = new Set(['SOURCE_SCHEDULE', 'SOURCE_ATTR_SYNC', 'SOURCE_NCD', 'MACHINE_CLASSIFICATION', 'MACHINE_SUBTYPE', 'MACHINE_MAPPING', 'CONNECTOR_FILE', 'BRANDING_LOGO']);
/** Settings that hold for the whole tenant. */
const EVERYONE = new Set(['IDENTITY_OBJECT_CONFIG', 'NOTIFICATION_TEMPLATE', 'BRANDING_CONFIG', 'ORG_CONFIG', 'ACCESS_REQUEST_CONFIG', 'PASSWORD_INSTRUCTION']);
/** Kinds that reach people only through what uses them, and what can use them. */
const THROUGH: Record<string, string[]> = {
  TRANSFORM: ['TRANSFORM', 'IDENTITY_PROFILE', 'SOURCE'], RULE: ['TRANSFORM', 'IDENTITY_PROFILE', 'SOURCE', 'ROLE'], CONNECTOR_RULE: ['SOURCE', 'TRANSFORM'],
  PASSWORD_POLICY: ['SOURCE'], CUSTOM_CONNECTOR: ['SOURCE'], FORM_DEFINITION: ['WORKFLOW'], GOVERNANCE_GROUP: ['ROLE', 'ACCESS_PROFILE', 'SOURCE', 'WORKFLOW'],
};
const NAMES_A_SOURCE = ['TRANSFORM', 'IDENTITY_PROFILE', 'ROLE', 'ACCESS_PROFILE'];
const MOST = 20;

const typeOf = (k: string): string => k.split('::')[0];
const nameOf = (k: string): string => k.split('::').slice(1).join('::');
const q = (s: string): string => JSON.stringify(s);
const num = (n: number): string => n.toLocaleString('en-US');
const persons = (n: number, one: string, many: string): string => `${num(n)} ${n === 1 ? `person ${one}` : `people ${many}`}`;
const some = (list: string[], few = 3): string => (list.length <= few + 1 ? list.join(', ') : `${list.slice(0, few).join(', ')} and ${num(list.length - few)} more`);

/** What uses each object of the target, by TYPE::name in lower case. */
function usersIn(target: ExportDoc): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const it of target.objects) {
    const refs: Ref[] = [], me = keyOf(it);
    collectRefs(me, it.object ?? {}, '', refs);
    for (const r of refs) {
      if (!r.name) continue;
      for (const t of r.type === 'RULE' || r.type === 'CONNECTOR_RULE' ? ['RULE', 'CONNECTOR_RULE'] : [r.type]) {
        const k = `${t}::${r.name}`.toLowerCase();
        if (k !== me.toLowerCase()) out.set(k, (out.get(k) ?? new Set()).add(me));
      }
    }
    // A source names the connector it runs on, the uploaded ones with their tag behind it.
    if (it.self?.type === 'SOURCE') {
      const runsOn = String(it.object?.connectorName ?? '').replace(/ \(tag: [^)]*\)$/, '');
      if (runsOn) { const k = `CUSTOM_CONNECTOR::${runsOn}`.toLowerCase(); out.set(k, (out.get(k) ?? new Set()).add(me)); }
    }
  }
  return out;
}

/** The sources, identity profiles, roles and so on that use the object, also through a transform inside another one. */
function endsOf(key: string, users: Map<string, Set<string>>, by = THROUGH[typeOf(key)]): string[] {
  const may = new Set(by ?? []), out = new Set<string>(), seen = new Set([key.toLowerCase()]), todo = [key];
  for (let k = todo.pop(); k; k = todo.pop()) {
    for (const u of users.get(k.toLowerCase()) ?? []) {
      if (seen.has(u.toLowerCase()) || !may.has(typeOf(u))) continue;
      seen.add(u.toLowerCase());
      if (typeOf(u) === 'TRANSFORM') todo.push(u); else out.add(u);
    }
  }
  return [...out].sort();
}

const label = (k: string): string => `${(TYPE_LABELS[typeOf(k)] ?? typeOf(k)).toLowerCase()} ${nameOf(k)}`;
const inWords = (keys: string[]): string => some(keys.map(label));

/** Everybody the ends reach, in one search. Null when there are too many of them for one. */
function queryFor(ends: string[]): string | null {
  const parts = ends.flatMap((k) => (typeOf(k) === 'SOURCE' ? [`@accounts(source.name.exact:${q(nameOf(k))})`] : typeOf(k) === 'IDENTITY_PROFILE' ? [`identityProfile.name.exact:${q(nameOf(k))}`]
    : ['ROLE', 'ACCESS_PROFILE'].includes(typeOf(k)) ? [`@access(type:${typeOf(k)} AND name.exact:${q(nameOf(k))})`] : []));
  return !parts.length || parts.length > MOST ? null : parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

export interface ReachInput extends AnalysisInput {
  /** People of each identity profile whose values change, picked at random. */
  samples?: Record<string, PeopleSample | undefined>;
  /** What is lost with each object that is deleted. */
  lost?: { key: string; effect?: string }[];
  /** People new identity profiles make of accounts that are there already. */
  made?: number;
  /** Roles that give themselves to those people. */
  newcomers?: Newcomers[];
  /** Accounts of a new profile's source: whose people stay where they are, who moves, and who is new. */
  taken?: Map<string, { accounts: number; stay: number; move: number; fresh: number }>;
}

const found = (doc: ExportDoc): Map<string, SpItem> => new Map(doc.objects.map((o) => [keyOf(o), o]));

/** What happens to the people of a profile whose values change: their state, what that state does, and roles given by those values. */
export function sampleWords(profile: string, s: PeopleSample, inp: AnalysisInput): string {
  const about = s.people > s.looked, scaled = (n: number): number => scaledTo(n, s), a = about ? 'About ' : '';
  // Only some were looked at: an approver reads from how many to how many it can be, never a bare guess.
  const span = (n: number): string => { if (!about) return ''; const [lo, hi] = peopleRange(n, s); return ` (between ${num(lo)} and ${num(hi)})`; };
  const out: string[] = [], moved = movedPeople(s);
  if (moved) {
    const moves = Object.entries(s.moves).sort((x, y) => y[1] - x[1]).slice(0, 4);
    out.push(`${a}${persons(moved, 'gets', 'get')} a new lifecycle state${span(s.stateChanges)}: ${moves.map(([k, n]) => `${k}: ${num(scaled(n))}`).join(', ')}.`);
    for (const to of new Set(moves.map(([k]) => k.split(' to ').pop()!))) {
      const of = (doc: ExportDoc) => doc.objects.find((o) => o.self?.type === 'LIFECYCLE_STATE' && String(o.object?.technicalName ?? o.object?.name ?? '').toLowerCase() === to.toLowerCase()
        && (!o.object?.identityProfileRef?.name || o.object.identityProfileRef.name === profile));
      const does = lifecycleDoes((of(inp.bundle) ?? of(inp.target))?.object, inp);
      if (does.length) out.push(`People in the state "${to}" then get this: ${does.map((d) => d.charAt(0).toLowerCase() + d.slice(1)).join('; ')}.`);
    }
  }
  // What doesn't happen comes after what does.
  const stays = moved || s.notTried?.cloudLifecycleState ? '' : about ? `We checked ${num(s.looked)} people, and none of them gets a new lifecycle state. The other ${num(s.people - s.looked)} were not checked.` : 'No one gets a new lifecycle state.';
  const roles = Object.entries(s.roles ?? {});
  const lose = roles.filter(([, r]) => r.lose), gain = roles.filter(([, r]) => r.gain);
  if (lose.length) out.push(`${a}${some(lose.map(([k, r]) => `${persons(scaled(r.lose), 'loses', 'lose')} the role ${k}${span(r.lose)}`))}, because they no longer match its membership rule.`);
  if (gain.length) out.push(`${a}${some(gain.map(([k, r]) => `${persons(scaled(r.gain), 'gets', 'get')} the role ${k}${span(r.gain)}`))}, because they now match its membership rule.`);
  if (s.mayMove?.length) out.push(`The rule of ${s.mayMove.length === 1 ? 'the role' : 'the roles'} ${some(s.mayMove.map((x) => `${x.role} (${x.by})`))} uses a value that changes. None of the people we checked gets or loses ${s.mayMove.length === 1 ? 'it' : 'them'}. The others were not checked.`);
  const values = Object.entries(s.attributes).filter(([k]) => k !== 'cloudLifecycleState').sort((x, y) => y[1] - x[1]);
  if (values.length) out.push(`${a}${some(values.map(([k, n]) => `${num(scaled(n))} ${scaled(n) === 1 ? 'person gets' : 'people get'} a new value for ${k}`))}.`);
  if (stays) out.push(stays);
  const not = Object.entries(s.notTried ?? {});
  if (not.length) out.push(`We could not work out: ${some(not.map(([k, why]) => `${k} (${why.replace(/\.$/, '')})`))}.`);
  if (s.failed) out.push(`SailPoint could not tell us about ${persons(s.failed, '', '').trim()}.`);
  if (s.unseen) out.push(`${num(s.unseen)} more ${s.unseen === 1 ? 'person' : 'people'} in this profile could not be checked, because SailPoint has a processing error for ${s.unseen === 1 ? 'this person' : 'them'}. In SailPoint, open Admin, Identities, Identities with Errors to see ${s.unseen === 1 ? 'the person' : 'them'}.`);
  if (about) out.push(`This is an estimate from ${num(s.looked)} people picked at random.`);
  if (s.own) out.push(`SailPoint confirmed ${num(s.looked - s.own)} people. The app worked out the others in the same way.`);
  return out.join(' ');
}

/**
 * Workflows that start by themselves when people get other values, those of the target too: a deployment that never touches one can
 * still set it off for thousands. About how many times.
 */
export function workflowsStarted(inp: ReachInput): { key: string; people: number; attributes: string[]; why: 'made' | 'changed' }[] {
  const mine = new Set([...inp.adds, ...Object.keys(inp.modifies)]), all = new Map([...found(inp.target)]);
  for (const [k, o] of found(inp.bundle)) if (mine.has(k)) all.set(k, o);
  const samples = Object.values(inp.samples ?? {}).filter((x): x is PeopleSample => !!x?.looked);
  const out: { key: string; people: number; attributes: string[]; why: 'made' | 'changed' }[] = [];
  for (const [key, it] of all) {
    const w = it.object as any;
    if (typeOf(key) !== 'WORKFLOW' || w?.enabled === false) continue;
    if (inp.made && /identity-created/.test(String(w?.trigger?.attributes?.id ?? ''))) { out.push({ key, people: inp.made, attributes: [], why: 'made' }); continue; }
    if (!/identity-attributes-changed/.test(String(w?.trigger?.attributes?.id ?? ''))) continue;
    const filter = String(w.trigger.attributes['filter.$'] ?? w.trigger.attributes.filter ?? '');
    const named = [...filter.matchAll(/@\.attribute\s*==\s*\\?["']([^"'\\]+)/g)].map((m) => m[1]);
    const people = samples.reduce((sum, s) => sum + (named.length ? Math.max(...named.map((n) => scaledTo(s.attributes[n] ?? 0, s))) : scaledTo(s.changed ?? 0, s)), 0);
    if (people) out.push({ key, people, attributes: named, why: 'changed' });
  }
  return out.sort((x, y) => y.people - x.people);
}

export async function reachOf(inp: ReachInput, a: Omit<Analysis, 'coverage' | 'expectedAccess'>, s: Searcher): Promise<Reach[]> {
  const users = usersIn(inp.target), bundle = found(inp.bundle), target = found(inp.target), counted = new Map<string, number | null>();
  // One search for everybody who asks the same; none left or a refused one is "not counted", never a failed plan.
  const count = async (query: string | null): Promise<number | null> => {
    if (!query) return null;
    if (!counted.has(query)) counted.set(query, inp.options?.counts === false || s.left() < 1 ? null : await s.count(query).catch(() => null));
    return counted.get(query)!;
  };
  const started = workflowsStarted(inp);
  // Who loses something stands before who gets something, and another value comes last.
  const first = (what: string): number => (/^Lose/.test(what) ? 0 : /^Get the role/.test(what) ? 1 : /^Move/.test(what) ? 2 : 3);
  /** The people looked at one by one, by what happens to them. */
  const looked = (key: string, smp: PeopleSample): void => { for (const [what, list] of Object.entries(smp.who ?? {}).sort(([a], [b]) => first(a) - first(b))) s.group(key, what === 'Get another value' ? `Get a new value for ${some(Object.entries(smp.attributes).filter(([k], _, l) => k !== 'cloudLifecycleState' || l.length === 1).sort((x, y) => y[1] - x[1]).map(([k]) => k))}` : what, list.length, null, list, { some: smp.looked, all: smp.people }); };
  const notCounted = "We could not count how many people this affects.";
  const one = async (key: string, isNew: boolean): Promise<Omit<Reach, 'key' | 'change'>> => {
    const type = typeOf(key), name = nameOf(key), now = target.get(key)?.object as any, planned = bundle.get(key)?.object as any;
    if (type === 'ROLE' || type === 'ACCESS_PROFILE') {
      const r = a.access.find((x) => x.key === key);
      if (!r) return { people: null, what: notCounted };
      const changes = r.accessAdded.length + r.accessRemoved.length > 0;
      const holders = r.holders ?? (isNew ? 0 : await count(`@access(type:${type} AND name.exact:${q(name)})`));
      const out: string[] = [];
      if (r.gained) out.push(`${persons(r.gained, 'gets', 'get')} this ${type === 'ROLE' ? 'role' : 'access profile'}.`);
      if (r.lost) out.push(`${persons(r.lost, 'loses', 'lose')} this ${type === 'ROLE' ? 'role' : 'access profile'}.`);
      if (r.inError) out.push(`${r.inError.toLocaleString('en-US')} of them ${r.inError === 1 ? 'has' : 'have'} a processing error in SailPoint. ${r.inError === 1 ? 'This person' : 'They'} may not get the change until someone fixes that error in SailPoint, under Admin, Identities, Identities with Errors.`);
      const keep = holders === null ? null : Math.max(0, holders - (r.lost ?? 0));
      if (!isNew && r.lost && keep !== null) {
        if (keep) out.push(`${persons(keep, 'keeps', 'keep')} it${changes ? ' and ' + (keep === 1 ? 'gets' : 'get') + ' its new contents' : ''}.`);
      } else if (!isNew) out.push(holders === null ? notCounted : holders === 0 ? 'No one has it today.' : `${persons(holders, 'has', 'have')} it today and ${changes ? `${holders === 1 ? 'gets' : 'get'} its new contents` : `${holders === 1 ? 'keeps' : 'keep'} the same access`}.`);
      if (!r.predictable) out.push(r.note?.split('. Test')[0] ? `${r.note.split('. Test')[0]}.` : "We can't tell in advance who gets or loses it. You can see it after the deployment.");
      if (isNew && !r.gained && r.predictable) out.push(r.gained === undefined ? notCounted : planned?.membership?.criteria || planned?.membership?.identities?.length ? 'No one. Its assignment rule matches nobody today.'
        : type === 'ROLE' ? "No one. This new role isn't assigned automatically. People get it only when it is requested or assigned to them." : 'No one. People get this new access profile only through a request, a role or a lifecycle state.');
      // The numbers above go by the values people have now. A profile of this deployment gives some of them other values.
      for (const [profile, smp] of Object.entries(inp.samples ?? {})) {
        const by = type === 'ROLE' && smp?.looked ? smp.roles?.[name] : undefined;
        if (!smp || !by || !(by.gain || by.lose)) continue;
        const about = smp.people > smp.looked ? 'about ' : '', then = [...(by.gain ? [`${about}${persons(scaledTo(by.gain, smp), 'gets', 'get')} it`] : []), ...(by.lose ? [`${about}${persons(scaledTo(by.lose, smp), 'loses', 'lose')} it`] : [])];
        out.push(`Those numbers use the values people have today. This deployment also changes values of people in the identity profile ${profile}. After that, ${then.join(' and ')}.`);
      }
      return { people: !r.predictable || (r.gained === undefined && r.lost === undefined && holders === null) ? null : (r.gained ?? 0) + (r.lost ?? 0) + (changes ? keep ?? 0 : 0), what: out.join(' ') };
    }
    if (type === 'IDENTITY_PROFILE') {
      if (isNew) {
        const src = String(planned?.authoritativeSource?.name ?? ''), there = target.get(`SOURCE::${src}`), n = there ? await s.accounts(String(there.self?.id ?? '')) : null;
        if (!there) return { people: 0, what: 'This profile is new. SailPoint adds people to it when its source is aggregated for the first time.' };
        if (n === null) return { people: null, what: `This profile is new and uses the source ${src}. ${notCounted}` };
        if (!n) return { people: 0, what: `This profile is new. Its source ${src} has no accounts yet. SailPoint adds people when that source is aggregated for the first time.` };
        const t = inp.taken?.get(name) ?? { accounts: n, stay: 0, move: 0, fresh: n }, c = inp.newcomers?.find((x) => x.profile === name);
        const out = [`This profile is new. Its source ${src} has ${num(n)} ${n === 1 ? 'account' : 'accounts'}.`];
        if (t.stay) out.push(`${persons(t.stay, 'stays', 'stay')} in the identity profile they are in today.`);
        if (t.move) out.push(`${persons(t.move, 'moves', 'move')} into this profile from another one, because this one has a higher priority. Their attributes, lifecycle state and access can change.`);
        if (t.fresh) out.push(`SailPoint creates about ${num(t.fresh)} new ${t.fresh === 1 ? 'identity' : 'identities'}.`);
        if (c?.roles.length) out.push(`${some(c.roles.map((r) => `${persons(r.people, 'gets', 'get')} the role ${r.name}`))} through ${c.roles.length === 1 ? 'its membership rule' : 'their membership rules'}.`);
        return { people: t.move + t.fresh, what: out.join(' ') };
      }
      const smp = inp.samples?.[name];
      // Some were looked at and none of them changes: that isn't "nobody".
      if (smp?.looked) looked(key, smp);
      if (smp?.looked) return { ...(smp.unseen ? { unseen: smp.unseen } : {}), people: smp.changed ? scaledTo(smp.changed, smp) : smp.people > smp.looked ? null : 0, what: `${persons(smp.people, 'is', 'are')} in it. ${sampleWords(name, smp, inp)}` };
      const n = await count(`identityProfile.name.exact:${q(name)}`);
      s.group(key, 'Are in it', n, `identityProfile.name.exact:${q(name)}`);
      return { people: n, what: n === null ? notCounted : `${n === 0 ? 'No one is' : persons(n, 'is', 'are')} in it.${n ? ` We could not work out whose values change${smp?.because ? `: ${smp.because}` : '.'}` : ''}` };
    }
    if (type === 'LIFECYCLE_STATE') {
      const r = a.lifecycle.find((x) => x.key === key);
      const tech = String((planned ?? now)?.technicalName ?? '').toLowerCase(), prof = String((planned ?? now)?.identityProfileRef?.name ?? '');
      const into = Object.entries(inp.samples ?? {}).filter(([k, x]) => x?.looked && (!prof || k === prof)).reduce((n, [, x]) => n + Object.entries(x!.moves).filter(([m]) => m.toLowerCase().endsWith(` to ${tech}`)).reduce((t, [, c]) => t + scaledTo(c, x!), 0), 0);
      if (into) return { people: into, what: `This deployment moves ${Object.values(inp.samples ?? {}).some((x) => x && x.people > x.looked) ? 'about ' : ''}${persons(into, '', '').trim()} into it${r?.peopleInState ? `; ${persons(r.peopleInState, 'is', 'are')} in it today` : ''}. The actions of that state then apply to them.` };
      if (isNew && r?.peopleInState) return { people: r.peopleInState, what: `This state is new. ${persons(r.peopleInState, 'already has', 'already have')} this lifecycle state value, so its actions apply to them when SailPoint next processes them${r.does.length ? `: ${r.does.map((d) => d.charAt(0).toLowerCase() + d.slice(1)).join('; ')}` : ''}.` };
      if (isNew && !r?.peopleInState) return { people: 0, what: 'This state is new. No one is in it yet.' };
      return { people: r?.peopleInState ?? null, what: r?.peopleInState == null ? notCounted : `${r.peopleInState === 0 ? 'No one is' : persons(r.peopleInState, 'is', 'are')} in this state today. ${r.changes.length ? 'The change applies only to people who move into this state from now on.' : 'Its actions stay the same.'}` };
    }
    if (type === 'SOURCE' || OF_SOURCE.has(type)) {
      const src = type === 'SOURCE' || target.has(`SOURCE::${name}`) || !name.includes(' / ') ? name : name.slice(0, name.lastIndexOf(' / '));
      // Not there yet, and named already: its first aggregation gives those objects their values.
      const waits = type === 'SOURCE' && !target.has(key) ? endsOf(key, users, NAMES_A_SOURCE) : [];
      if (waits.length) {
        const n = await count(queryFor(waits));
        s.group(key, 'Could get new values when it is aggregated for the first time', n, queryFor(waits));
        return { people: n, what: `This source is new, but ${inWords(waits)} in the target already ${waits.length === 1 ? 'uses' : 'use'} its name.${n ? ` This can change the values of ${persons(n, '', '').trim()} when it is aggregated for the first time.` : ' This can change how they work when the source is aggregated for the first time.'}` };
      }
      if (!target.has(`SOURCE::${src}`)) return { people: 0, what: type === 'SOURCE' ? 'This source is new. No one has an account on it until it is aggregated for the first time.' : `The source ${src} is new. No one has an account on it yet.` };
      const n = await count(`@accounts(source.name.exact:${q(src)})`), all = n === 0 ? await s.accounts(String(target.get(`SOURCE::${src}`)!.self?.id ?? '')) : null;
      if (type === 'SOURCE_ATTR_SYNC') {
        const on = (o: any) => new Map<string, string>((Array.isArray(o?.attributes) ? o.attributes : []).filter((x: any) => x?.enabled).map((x: any) => [String(x.name), String(x.target ?? '')]));
        const was = on(now), will = on(planned), say = (m: Map<string, string>, not: Map<string, string>) => [...m].filter(([k]) => !not.has(k)).map(([k, t]) => (t ? `${k} (${t} on the account)` : k));
        const start = say(will, was), stop = say(was, will);
        return { people: 0, later: n !== 0, what: [n === null ? '' : `${n === 0 ? 'No one has' : persons(n, 'has', 'have')} an account on the source ${src}.`, start.length ? `From now on, SailPoint updates ${some(start)} whenever the value changes for that person.` : '', stop.length ? `SailPoint no longer updates ${some(stop)}.` : ''].filter(Boolean).join(' ') };
      }
      const have = n === null ? '' : `${n === 0 ? 'No one has' : persons(n, 'has', 'have')} an account on ${type === 'SOURCE' ? 'it' : `the source ${src}`}${all ? `. It has ${num(all)} ${all === 1 ? 'account that belongs' : 'accounts that belong'} to no one yet` : ''}.`;
      return { people: 0, ...(n === 0 ? {} : { later: true }), what: n === 0 ? have : [LATER, 'The new settings apply when SailPoint next loads or changes an account.', have].filter(Boolean).join(' ') };
    }
    if (type === 'SOD_POLICY') {
      const r = a.sod.find((x) => x.policy === name), n = r?.newlyViolating;
      return { people: n ?? null, what: n === undefined ? notCounted : n === 0 ? 'No one new violates this policy.' : `${persons(n, 'newly violates', 'newly violate')} this policy.` };
    }
    if (type === 'WORKFLOW') {
      const w = a.workflows.find((x) => x.key === key), runs = Number(now?.executionCount), hit = started.find((x) => x.key === key);
      if (hit) return { people: hit.people, what: `This deployment ${hit.why === 'made' ? 'adds new people' : 'changes values of people'}. That starts this workflow about ${num(hit.people)} times.${Number.isFinite(runs) && !isNew ? ` It has run ${num(runs)} ${runs === 1 ? 'time' : 'times'} so far.` : ''}` };
      return { people: w && !w.enabledAfter ? 0 : null, what: `${w && !w.enabledAfter ? 'This workflow is off after the deployment, so it affects no one.' : `${w?.trigger ? `This workflow runs ${w.trigger.charAt(0).toLowerCase()}${w.trigger.slice(1)}` : 'This workflow runs when its trigger happens'}. We can't tell in advance which people it affects.`}${Number.isFinite(runs) && !isNew ? ` It has run ${num(runs)} ${runs === 1 ? 'time' : 'times'} so far.` : ''}` };
    }
    if (EVERYONE.has(type)) {
      const n = await count('*');
      return { people: n, what: `This applies to everyone in the tenant${n === null ? '' : ` (${num(n)} ${n === 1 ? 'person' : 'people'})`}.` };
    }
    if (type === 'APPLICATION') {
      const o = planned ?? now ?? {}, n = (o.accessProfiles ?? []).length, seen = o.enabled === true && o.appCenterEnabled === true;
      const gone = (now?.accessProfiles ?? []).filter((x: any) => !(planned?.accessProfiles ?? []).some((y: any) => y?.name === x?.name)).map((x: any) => String(x?.name));
      return { people: 0, what: [seen ? `People find it in the Request Center${o.provisionRequestEnabled === true ? `, with ${n === 1 ? '1 access profile' : `${num(n)} access profiles`} to ask for` : ', but can\'t ask for access in it'}.` : 'It is off, or hidden in the Request Center, so people don\'t see it.', planned && gone.length ? `They can no longer ask there for ${some(gone)}.` : '', 'Nobody gets or loses access by it.'].filter(Boolean).join(' ') };
    }
    if (type === 'SERVICE_DESK_INTEGRATION') {
      const refs: Ref[] = [];
      for (const o of [now, planned]) if (o) collectRefs(key, o, '', refs);
      const on = [...new Set(refs.filter((r) => r.type === 'SOURCE' && r.name).map((r) => `SOURCE::${r.name}`))].sort(), n = await count(queryFor(on));
      return on.length ? { people: n, what: `It opens tickets for ${inWords(on)}.${n === null ? '' : ` ${n === 0 ? 'No one has' : persons(n, 'has', 'have')} an account there.`}` } : { people: null, what: 'It opens tickets for the sources it is set up for. We can\'t tell in advance which people it affects.' };
    }
    if (type in THROUGH) {
      // Whatever uses the one that is there under the same name in other capitals goes on using that one.
      const ends = isNew && [...target.keys()].some((k) => k.toLowerCase() === key.toLowerCase()) ? [] : endsOf(key, users), members = type === 'GOVERNANCE_GROUP' ? Number(now?.memberCount) : NaN;
      const own = type === 'GOVERNANCE_GROUP' ? (isNew ? 'This group is new. ' : Number.isFinite(members) ? `It has ${members === 0 ? 'no members' : members === 1 ? '1 member' : `${num(members)} members`}. ` : '') : '';
      if (!ends.length) return { people: Number.isFinite(members) ? members : 0, what: `${own}Nothing in the target uses it${isNew ? ' yet' : ''}, so it affects no one.` };
      const used = `${own}Used by ${inWords(ends)}.`;
      if (type === 'FORM_DEFINITION') return { people: null, what: `${used} People see this form when the workflow asks them. We can't tell in advance who they are.` };
      if (type === 'GOVERNANCE_GROUP') return { people: Number.isFinite(members) ? members : null, what: used };
      const profiles = ends.filter((k) => typeOf(k) === 'IDENTITY_PROFILE').length, where = profiles === ends.length ? 'in' : profiles ? 'both' : 'on';
      const hits = ends.filter((k) => typeOf(k) === 'IDENTITY_PROFILE' && inp.samples?.[nameOf(k)]?.looked);
      // Counted already while looking at them. Another search a minute later can give another number, or be one too many.
      const n = hits.length === ends.length ? hits.reduce((t, k) => t + inp.samples![nameOf(k)]!.people, 0) : await count(queryFor(ends));
      if (where === 'on' && ends.every((k) => typeOf(k) === 'SOURCE') && n !== 0) return { people: 0, later: true, what: [LATER, used, type === 'CONNECTOR_RULE' ? ruleRuns((planned ?? now)?.type) : type === 'PASSWORD_POLICY' ? 'It applies when a password is set or changed.' : 'It applies when SailPoint next loads or changes an account.', n === null ? '' : `${persons(n, 'has', 'have')} an account there.`].filter(Boolean).join(' ') };
      if (hits.length === ends.length) for (const k of hits) looked(key, inp.samples![nameOf(k)]!); else s.group(key, where === 'in' ? 'Are in a profile that uses it' : 'Are in a profile, or have an account on a source, that uses it', n, queryFor(ends));
      const said = hits.slice(0, 3).map((k) => `${ends.length === 1 ? '' : `${nameOf(k)}: `}${sampleWords(nameOf(k), inp.samples![nameOf(k)]!, inp)}`);
      const known = profiles === ends.length && hits.length === ends.length ? hits.map((k) => inp.samples![nameOf(k)]!) : null, changed = known?.reduce((t, x) => t + scaledTo(x.changed ?? 0, x), 0), unseen = known?.reduce((t, x) => t + (x.unseen ?? 0), 0);
      return { ...(unseen ? { unseen } : {}), people: known ? changed || (known.some((x) => x.people > x.looked) ? null : 0) : n, what: [used, n === null ? notCounted : n === 0 ? 'It affects no one today.' : where === 'in' ? `${persons(n, 'is', 'are')} in ${ends.length === 1 ? 'it' : 'them'}.` : where === 'on' ? `${persons(n, 'has', 'have')} an account there.` : `${persons(n, 'is', 'are')} in these profiles or ${n === 1 ? 'has' : 'have'} an account on these sources.`, ...said].join(' ') };
    }
    if (type === 'TRIGGER_SUBSCRIPTION' || type === 'LAUNCHER') return { people: null, what: type === 'LAUNCHER' ? 'People who are allowed to start its workflow see it. We can\'t tell in advance who they are.' : 'It tells another system when its event happens. We can\'t tell in advance which people it affects.' };
    return { people: null, what: 'SailPoint has no way to count which people this affects.' };
  };
  const out: Reach[] = [];
  for (const d of inp.lost ?? []) {
    const n = /^([\d,]+) (?:person|people) /.exec(d.effect ?? '') ?? /\(([\d,]+) (?:person|people) /.exec(d.effect ?? '');
    const its = typeOf(d.key), has = ['ROLE', 'ACCESS_PROFILE', 'SOURCE', 'IDENTITY_PROFILE'].includes(its) ? queryFor([d.key]) : null;
    if (n) s.group(d.key, its === 'SOURCE' ? 'Have an account on it' : its === 'IDENTITY_PROFILE' ? 'Are in it' : 'Lose it', Number(n[1].replace(/,/g, '')), has);
    out.push({ key: d.key, change: 'deleted', people: n ? Number(n[1].replace(/,/g, '')) : /^No(?:body| one) has it|^It has no (?:members|identities)|none belongs to a person/.test(d.effect ?? '') ? 0 : null, what: d.effect || 'It is deleted. Nothing in the target uses it.' });
  }
  const mine = [...inp.adds.map((k) => [k, true] as const), ...Object.keys(inp.modifies).map((k) => [k, false] as const)].filter(([k]) => typeOf(k) !== 'DELETE');
  for (const [key, isNew] of mine) out.push({ key, change: isNew ? 'new' : 'changed', ...await one(key, isNew && !target.has(key)) });
  // The ones that touch most people first; what can't be counted after them.
  return out.sort((x, y) => Number(y.change === 'deleted' && !!y.people) - Number(x.change === 'deleted' && !!x.people) || (y.people ?? -1) - (x.people ?? -1) || x.key.localeCompare(y.key));
}

/** "2 lifecycle states, 1 role and 3 transforms". */
function counted(keys: string[]): string {
  const by = new Map<string, number>();
  for (const k of keys) by.set(typeOf(k), (by.get(typeOf(k)) ?? 0) + 1);
  const all = [...by].map(([t, n]) => {
    const one = (TYPE_LABELS[t] ?? t).replace(/^[A-Z](?=[a-z])/, (c) => (/^SoD/.test(TYPE_LABELS[t] ?? '') ? c : c.toLowerCase()));
    return `${num(n)} ${n === 1 || /s$/.test(one) ? one : /y$/.test(one) ? `${one.slice(0, -1)}ies` : `${one}s`}`;
  });
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}` : all[0] ?? '';
}

/** Why a deployment affects nobody, for somebody who wants to be sure before approving. */
function nobodyBecause(reach: Reach[]): string {
  const off = reach.filter((r) => typeOf(r.key) === 'WORKFLOW' && /^This workflow is off/.test(r.what)).map((r) => r.key), rest = reach.filter((r) => !off.includes(r.key));
  const allNew = reach.every((r) => r.change === 'new'), unused = rest.every((r) => /^Nothing in the target uses it/.test(r.what));
  return ['No one is affected by this deployment.', ...(allNew ? [`${reach.length === 2 ? 'Both' : `All ${num(reach.length)}`} objects are new.`] : []),
    ...(rest.length && unused ? [`Nothing in the target uses the ${counted(rest.map((r) => r.key))}${allNew ? ' yet' : ''}.`] : rest.length ? ['No one uses them, or their access stays the same.'] : []),
    ...(off.length ? [`The ${counted(off)} ${off.length === 1 ? 'is' : 'are'} off after the deployment.`] : [])].join(' ');
}

/** For a message: the few objects that affect people, and by kind the ones that don't. */
export function reachInShort(reach: Reach[] | undefined, few = 5): string {
  if (!reach?.length) return '';
  const say = (r: Reach): string => `${TYPE_LABELS[typeOf(r.key)] ?? typeOf(r.key)} ${nameOf(r.key)}: ${r.change === 'deleted' ? 'deleted. ' : ''}${r.who?.length ? effectsOf(r).map((x) => `${x.people} ${x.does}`).join(' ') : r.what}`;
  const hit = reach.filter((r) => r.people || r.people === null || r.later), none = reach.filter((r) => r.people === 0 && !r.later).map((r) => r.key), more = hit.length - few;
  if (hit.length > 1 && hit.every((r) => r.later)) return [LATER, ...hit.slice(0, few).map((r) => say(r).replace(` ${LATER}`, '')), ...(more > 0 ? [`${num(more)} more ${more === 1 ? 'object applies' : 'objects apply'} later. Open the deployment to see them.`] : [])].join('\n');
  if (!hit.length) return reach.length === 1 ? reach[0].what : nobodyBecause(reach);
  return [...hit.slice(0, few).map(say), ...(more > 0 ? [`${num(more)} more ${more === 1 ? 'object affects' : 'objects affect'} people. Open the deployment to see them.`] : []), ...(none.length ? [`No effect on people: ${counted(none)}.`] : [])].join('\n');
}

/** "High: 30 workflow changes, 1 point to review". A level alone leaves the approver guessing. */
export const riskInShort = (r: { level?: string; reasons?: string[] } | null | undefined): string => {
  const level = String(r?.level ?? ''), why = (Array.isArray(r?.reasons) ? r!.reasons! : []).map(String).slice(0, 4);
  return !level ? '' : `${level.charAt(0).toUpperCase()}${level.slice(1)}${why.length && level !== 'low' ? `. ${why.map((x) => x.replace(/^(\d+) points? to review$/, (_, n) => `${n === '1' ? '1 warning' : `${n} warnings`} to read before you approve`)).join(', ')}.` : ''}`;
};
