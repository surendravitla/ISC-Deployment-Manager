/**
 * Who each object of a deployment touches, one line for every object of any kind: how many people, and how. Only read
 * from the target. What can't be counted before a deploy says so instead of showing nothing.
 */
import type { Analysis, AnalysisInput, Searcher } from './analysis';
import { collectRefs, lifecycleDoes, Ref } from './analysis';
import { FewNamed, fewInWords } from './named';
import type { Newcomers } from './newcomers';
import { movedPeople, peopleRange, PeopleSample } from './impact';
import { ExportDoc, keyOf, SpItem } from './spconfig';
import { TYPE_LABELS } from './words';

export interface Reach {
  key: string;
  change: 'new' | 'changed' | 'deleted';
  /** People it touches; null: SailPoint has no way to count them before. */
  people: number | null;
  /** The same in words. */
  what: string;
  /** The first few of them by name. */
  who?: FewNamed[];
}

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
    out.push(`${a}${persons(moved, 'gets', 'get')} another lifecycle state${span(s.stateChanges)}: ${moves.map(([k, n]) => `${k}: ${num(scaled(n))}`).join(', ')}.`);
    for (const to of new Set(moves.map(([k]) => k.split(' to ').pop()!))) {
      const of = (doc: ExportDoc) => doc.objects.find((o) => o.self?.type === 'LIFECYCLE_STATE' && String(o.object?.technicalName ?? o.object?.name ?? '').toLowerCase() === to.toLowerCase()
        && (!o.object?.identityProfileRef?.name || o.object.identityProfileRef.name === profile));
      const does = lifecycleDoes((of(inp.bundle) ?? of(inp.target))?.object, inp);
      if (does.length) out.push(`The state "${to}" then applies to them: ${does.map((d) => d.charAt(0).toLowerCase() + d.slice(1)).join('; ')}.`);
    }
  } else if (!s.notTried?.cloudLifecycleState) out.push(about ? `None of ${num(s.looked)} people looked at gets another lifecycle state; up to ${num(peopleRange(0, s)[1])} of all ${num(s.people)} still could.` : 'Nobody gets another lifecycle state.');
  const roles = Object.entries(s.roles ?? {});
  const lose = roles.filter(([, r]) => r.lose), gain = roles.filter(([, r]) => r.gain);
  if (lose.length) out.push(`${a}${some(lose.map(([k, r]) => `${persons(scaled(r.lose), 'loses', 'lose')} the role ${k}${span(r.lose)}`))}, because they no longer match its membership rule.`);
  if (gain.length) out.push(`${a}${some(gain.map(([k, r]) => `${persons(scaled(r.gain), 'gets', 'get')} the role ${k}${span(r.gain)}`))}, because they now match its membership rule.`);
  const values = Object.entries(s.attributes).filter(([k]) => k !== 'cloudLifecycleState').sort((x, y) => y[1] - x[1]);
  if (values.length) out.push(`${a}${some(values.map(([k, n]) => `${num(scaled(n))} ${scaled(n) === 1 ? 'gets' : 'get'} another ${k}`))}.`);
  const not = Object.entries(s.notTried ?? {});
  if (not.length) out.push(`Not worked out: ${some(not.map(([k, why]) => `${k} (${why.replace(/\.$/, '')})`))}.`);
  if (s.failed) out.push(`SailPoint gave no answer for ${persons(s.failed, '', '').trim()}.`);
  if (about) out.push(`Worked out from ${num(s.looked)} people picked at random.`);
  if (s.own) out.push(`SailPoint was asked about ${num(s.looked - s.own)} of them. The app worked out the others, after its own answers were the same as SailPoint's for those.`);
  return out.join(' ');
}

/** For everybody, from the ones looked at: rounded to two figures, since more would promise too much. */
const scaledTo = (n: number, s: PeopleSample): number => {
  if (s.people <= s.looked) return n;
  const x = (n / s.looked) * s.people, f = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, x))) - 1);
  return Math.round(x / f) * f;
};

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
  /** The people looked at one by one, by what happens to them. */
  const looked = (key: string, smp: PeopleSample): void => { for (const [what, list] of Object.entries(smp.who ?? {})) s.group(key, what, list.length, null, list, { some: smp.looked, all: smp.people }); };
  const notCounted = 'How many people that is was not counted.';
  const one = async (key: string, isNew: boolean): Promise<Omit<Reach, 'key' | 'change'>> => {
    const type = typeOf(key), name = nameOf(key), now = target.get(key)?.object as any, planned = bundle.get(key)?.object as any;
    if (type === 'ROLE' || type === 'ACCESS_PROFILE') {
      const r = a.access.find((x) => x.key === key);
      if (!r) return { people: null, what: notCounted };
      const changes = r.accessAdded.length + r.accessRemoved.length > 0;
      const holders = r.holders ?? (isNew ? 0 : await count(`@access(type:${type} AND name.exact:${q(name)})`));
      const out: string[] = [];
      if (r.gained) out.push(`${persons(r.gained, 'gets', 'get')} it.`);
      if (r.lost) out.push(`${persons(r.lost, 'loses', 'lose')} it.`);
      if (r.inError) out.push(`${r.inError.toLocaleString('en-US')} of them ${r.inError === 1 ? 'has' : 'have'} a processing error in SailPoint, and a role may not reach ${r.inError === 1 ? 'that person' : 'them'} before it is solved there: Admin, Identities, Identities with Errors.`);
      const keep = holders === null ? null : Math.max(0, holders - (r.lost ?? 0));
      if (!isNew && r.lost && keep !== null) {
        if (keep) out.push(`${persons(keep, 'keeps', 'keep')} it${changes ? ' and ' + (keep === 1 ? 'gets' : 'get') + ' its new contents' : ''}.`);
      } else if (!isNew) out.push(holders === null ? notCounted : holders === 0 ? 'Nobody has it today.' : `${persons(holders, 'has', 'have')} it today and ${changes ? `${holders === 1 ? 'gets' : 'get'} its new contents` : `${holders === 1 ? 'keeps' : 'keep'} the same access`}.`);
      if (!r.predictable) out.push(r.note?.split('. Test')[0] ? `${r.note.split('. Test')[0]}.` : 'Who gets or loses it by its rule can only be seen after the deploy.');
      if (isNew && !r.gained && r.predictable) out.push(r.gained === undefined ? notCounted : 'Nobody gets it by itself.');
      // The numbers above go by the values people have now. A profile of this deployment gives some of them other values.
      for (const [profile, smp] of Object.entries(inp.samples ?? {})) {
        const by = type === 'ROLE' && smp?.looked ? smp.roles?.[name] : undefined;
        if (!smp || !by || !(by.gain || by.lose)) continue;
        const about = smp.people > smp.looked ? 'about ' : '', then = [...(by.gain ? [`${about}${persons(scaledTo(by.gain, smp), 'gets', 'get')} it`] : []), ...(by.lose ? [`${about}${persons(scaledTo(by.lose, smp), 'loses', 'lose')} it`] : [])];
        out.push(`That is by the values people have now. This deployment also changes values of people in the identity profile ${profile}, and because of the new ones ${then.join(' and ')}: read both together.`);
      }
      return { people: !r.predictable || (r.gained === undefined && r.lost === undefined && holders === null) ? null : (r.gained ?? 0) + (r.lost ?? 0) + (changes ? keep ?? 0 : 0), what: out.join(' ') };
    }
    if (type === 'IDENTITY_PROFILE') {
      if (isNew) {
        const src = String(planned?.authoritativeSource?.name ?? ''), there = target.get(`SOURCE::${src}`), n = there ? await s.accounts(String(there.self?.id ?? '')) : null;
        if (!there) return { people: 0, what: 'New profile. Identities are created with the first aggregation of its source.' };
        if (n === null) return { people: null, what: `New profile on the source ${src}. ${notCounted}` };
        if (!n) return { people: 0, what: `New profile. Its source ${src} has no accounts yet. Identities are created with its first aggregation.` };
        const t = inp.taken?.get(name) ?? { accounts: n, stay: 0, move: 0, fresh: n }, c = inp.newcomers?.find((x) => x.profile === name);
        const out = [`New profile. Its source ${src} has ${num(n)} ${n === 1 ? 'account' : 'accounts'}.`];
        if (t.stay) out.push(`${persons(t.stay, 'stays', 'stay')} in the identity profile they are in today.`);
        if (t.move) out.push(`${persons(t.move, 'moves', 'move')} into this one from another profile, because its priority is higher: their attributes, lifecycle state and access can change.`);
        if (t.fresh) out.push(`SailPoint creates about ${num(t.fresh)} new ${t.fresh === 1 ? 'identity' : 'identities'}.`);
        if (c?.roles.length) out.push(`${some(c.roles.map((r) => `${persons(r.people, 'gets', 'get')} the role ${r.name}`))} through ${c.roles.length === 1 ? 'its membership rule' : 'their membership rules'}.`);
        return { people: t.move + t.fresh, what: out.join(' ') };
      }
      const smp = inp.samples?.[name];
      // Some were looked at and none of them changes: that isn't "nobody".
      if (smp?.looked) looked(key, smp);
      if (smp?.looked) return { people: smp.changed ? scaledTo(smp.changed, smp) : smp.people > smp.looked ? null : 0, what: `${persons(smp.people, 'is', 'are')} in it. ${sampleWords(name, smp, inp)}` };
      const n = await count(`identityProfile.name.exact:${q(name)}`);
      s.group(key, 'Are in it', n, `identityProfile.name.exact:${q(name)}`);
      return { people: n, what: n === null ? notCounted : `${n === 0 ? 'Nobody is' : persons(n, 'is', 'are')} in it.${n ? ` Whose values change could not be worked out${smp?.because ? `: ${smp.because}` : '.'}` : ''}` };
    }
    if (type === 'LIFECYCLE_STATE') {
      const r = a.lifecycle.find((x) => x.key === key);
      const tech = String((planned ?? now)?.technicalName ?? '').toLowerCase(), prof = String((planned ?? now)?.identityProfileRef?.name ?? '');
      const into = Object.entries(inp.samples ?? {}).filter(([k, x]) => x?.looked && (!prof || k === prof)).reduce((n, [, x]) => n + Object.entries(x!.moves).filter(([m]) => m.toLowerCase().endsWith(` to ${tech}`)).reduce((t, [, c]) => t + scaledTo(c, x!), 0), 0);
      if (into) return { people: into, what: `This deployment moves ${Object.values(inp.samples ?? {}).some((x) => x && x.people > x.looked) ? 'about ' : ''}${persons(into, '', '').trim()} into it${r?.peopleInState ? `; ${persons(r.peopleInState, 'is', 'are')} in it today` : ''}. What that state does then applies to them.` };
      if (isNew && r?.peopleInState) return { people: r.peopleInState, what: `New state. ${persons(r.peopleInState, 'has', 'have')} this lifecycle state value already, so what it does applies to them when SailPoint next processes them${r.does.length ? `: ${r.does.map((d) => d.charAt(0).toLowerCase() + d.slice(1)).join('; ')}` : ''}.` };
      if (isNew && !r?.peopleInState) return { people: 0, what: 'New state: nobody is in it yet.' };
      return { people: r?.peopleInState ?? null, what: r?.peopleInState == null ? notCounted : `${r.peopleInState === 0 ? 'Nobody is' : persons(r.peopleInState, 'is', 'are')} in this state today. ${r.changes.length ? 'What changes happens to people who move into it from now on.' : 'What it does stays the same.'}` };
    }
    if (type === 'SOURCE' || OF_SOURCE.has(type)) {
      const src = type === 'SOURCE' || target.has(`SOURCE::${name}`) || !name.includes(' / ') ? name : name.slice(0, name.lastIndexOf(' / '));
      // Not there yet, and named already: its first aggregation gives those objects their values.
      const waits = type === 'SOURCE' && !target.has(key) ? endsOf(key, users, NAMES_A_SOURCE) : [];
      if (waits.length) {
        const n = await count(queryFor(waits));
        s.group(key, 'Are behind it', n, queryFor(waits));
        return { people: n, what: `New source, but ${inWords(waits)} in the target ${waits.length === 1 ? 'names' : 'name'} it already.${n ? ` ${persons(n, 'is', 'are')} behind that: their values can change with its first aggregation.` : ' Its first aggregation can change what they do.'}` };
      }
      if (!target.has(`SOURCE::${src}`)) return { people: 0, what: type === 'SOURCE' ? 'New source: nobody has an account on it until its first aggregation.' : `The source ${src} is new: nobody has an account on it yet.` };
      const n = await count(`@accounts(source.name.exact:${q(src)})`), all = n === 0 ? await s.accounts(String(target.get(`SOURCE::${src}`)!.self?.id ?? '')) : null;
      s.group(key, `Have an account on ${type === 'SOURCE' ? 'it' : `the source ${src}`}`, n, `@accounts(source.name.exact:${q(src)})`);
      if (type === 'SOURCE_ATTR_SYNC') {
        const on = (o: any) => new Map<string, string>((Array.isArray(o?.attributes) ? o.attributes : []).filter((x: any) => x?.enabled).map((x: any) => [String(x.name), String(x.target ?? '')]));
        const was = on(now), will = on(planned), say = (m: Map<string, string>, not: Map<string, string>) => [...m].filter(([k]) => !not.has(k)).map(([k, t]) => (t ? `${k} (${t} on the account)` : k));
        const start = say(will, was), stop = say(was, will);
        return { people: n, what: [n === null ? notCounted : `${n === 0 ? 'Nobody has' : persons(n, 'has', 'have')} an account on the source ${src}.`, start.length ? `SailPoint starts to write ${some(start)} to these accounts whenever the value of the person changes.` : '', stop.length ? `It no longer writes ${some(stop)}.` : ''].filter(Boolean).join(' ') };
      }
      return { people: n, what: n === null ? notCounted : `${n === 0 ? 'Nobody has' : persons(n, 'has', 'have')} an account on ${type === 'SOURCE' ? 'it' : `the source ${src}`}${all ? `. It has ${num(all)} ${all === 1 ? 'account that belongs' : 'accounts that belong'} to nobody yet` : ''}.` };
    }
    if (type === 'SOD_POLICY') {
      const r = a.sod.find((x) => x.policy === name), n = r?.newlyViolating;
      return { people: n ?? null, what: n === undefined ? notCounted : n === 0 ? 'Nobody newly breaks it.' : `${persons(n, 'newly breaks', 'newly break')} it.` };
    }
    if (type === 'WORKFLOW') {
      const w = a.workflows.find((x) => x.key === key), runs = Number(now?.executionCount), hit = started.find((x) => x.key === key);
      if (hit) return { people: hit.people, what: `This deployment ${hit.why === 'made' ? 'creates new identities' : 'changes identity attributes'}, which starts it about ${num(hit.people)} times.${Number.isFinite(runs) && !isNew ? ` It has run ${num(runs)} ${runs === 1 ? 'time' : 'times'} so far.` : ''}` };
      return { people: w && !w.enabledAfter ? 0 : null, what: `${w && !w.enabledAfter ? 'It is off after the deploy, so no one is affected.' : `${w?.trigger ?? 'It runs on its trigger'}. For whom can't be counted before.`}${Number.isFinite(runs) && !isNew ? ` It has run ${num(runs)} ${runs === 1 ? 'time' : 'times'} so far.` : ''}` };
    }
    if (EVERYONE.has(type)) {
      const n = await count('*');
      return { people: n, what: `It holds for the whole tenant${n === null ? '' : `: ${num(n)} ${n === 1 ? 'person' : 'people'}`}.` };
    }
    if (type === 'SERVICE_DESK_INTEGRATION') {
      const refs: Ref[] = [];
      for (const o of [now, planned]) if (o) collectRefs(key, o, '', refs);
      const on = [...new Set(refs.filter((r) => r.type === 'SOURCE' && r.name).map((r) => `SOURCE::${r.name}`))].sort(), n = await count(queryFor(on));
      return on.length ? { people: n, what: `It opens tickets for ${inWords(on)}.${n === null ? '' : ` ${n === 0 ? 'Nobody has' : persons(n, 'has', 'have')} an account there.`}` } : { people: null, what: 'It opens tickets for the sources it is set for. For whom can\'t be counted before.' };
    }
    if (type in THROUGH) {
      const ends = endsOf(key, users), members = type === 'GOVERNANCE_GROUP' ? Number(now?.memberCount) : NaN;
      const own = type === 'GOVERNANCE_GROUP' ? (isNew ? 'New group. ' : Number.isFinite(members) ? `It has ${members === 0 ? 'no members' : members === 1 ? '1 member' : `${num(members)} members`}. ` : '') : '';
      if (!ends.length) return { people: Number.isFinite(members) ? members : 0, what: `${own}Nothing in the target uses it${isNew ? ' yet' : ', so no one is affected'}.` };
      const used = `${own}Used by ${inWords(ends)}.`;
      if (type === 'FORM_DEFINITION') return { people: null, what: `${used} Whoever that workflow asks sees it; who that is can't be counted before.` };
      if (type === 'GOVERNANCE_GROUP') return { people: Number.isFinite(members) ? members : null, what: used };
      const profiles = ends.filter((k) => typeOf(k) === 'IDENTITY_PROFILE').length, where = profiles === ends.length ? 'in' : profiles ? 'both' : 'on';
      const hits = ends.filter((k) => typeOf(k) === 'IDENTITY_PROFILE' && inp.samples?.[nameOf(k)]?.looked);
      // Counted already while looking at them. Another search a minute later can give another number, or be one too many.
      const n = hits.length === ends.length ? hits.reduce((t, k) => t + inp.samples![nameOf(k)]!.people, 0) : await count(queryFor(ends));
      if (hits.length === ends.length) for (const k of hits) looked(key, inp.samples![nameOf(k)]!); else s.group(key, 'Are behind it', n, queryFor(ends));
      const said = hits.slice(0, 3).map((k) => `${nameOf(k)}: ${sampleWords(nameOf(k), inp.samples![nameOf(k)]!, inp)}`);
      const known = profiles === ends.length && hits.length === ends.length ? hits.map((k) => inp.samples![nameOf(k)]!) : null, changed = known?.reduce((t, x) => t + scaledTo(x.changed ?? 0, x), 0);
      return { people: known ? changed || (known.some((x) => x.people > x.looked) ? null : 0) : n, what: [used, n === null ? notCounted : n === 0 ? 'Nobody is behind that today.' : where === 'in' ? `${persons(n, 'is', 'are')} in ${ends.length === 1 ? 'it' : 'them'}.` : where === 'on' ? `${persons(n, 'has', 'have')} an account there.` : `${persons(n, 'is', 'are')} in these profiles or ${n === 1 ? 'has' : 'have'} an account on these sources.`, ...said].join(' ') };
    }
    if (type === 'TRIGGER_SUBSCRIPTION' || type === 'LAUNCHER') return { people: null, what: type === 'LAUNCHER' ? 'People who may start its workflow see it. Who does can\'t be counted before.' : 'It tells another system when its event happens. For whom can\'t be counted before.' };
    return { people: null, what: 'SailPoint gives no way to count whom it touches.' };
  };
  const out: Reach[] = [];
  for (const d of inp.lost ?? []) {
    const n = /^([\d,]+) (?:person|people) /.exec(d.effect ?? '') ?? /\(([\d,]+) (?:person|people) /.exec(d.effect ?? '');
    const its = typeOf(d.key), has = ['ROLE', 'ACCESS_PROFILE', 'SOURCE', 'IDENTITY_PROFILE'].includes(its) ? queryFor([d.key]) : null;
    if (n) s.group(d.key, its === 'SOURCE' ? 'Have an account on it' : its === 'IDENTITY_PROFILE' ? 'Are in it' : 'Lose it', Number(n[1].replace(/,/g, '')), has);
    out.push({ key: d.key, change: 'deleted', people: n ? Number(n[1].replace(/,/g, '')) : /^Nobody has it|none belongs to a person/.test(d.effect ?? '') ? 0 : null, what: d.effect || 'It is deleted. Nothing in the target uses it any more.' });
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
  const off = reach.filter((r) => typeOf(r.key) === 'WORKFLOW' && /^It is off/.test(r.what)).map((r) => r.key), rest = reach.filter((r) => !off.includes(r.key));
  const allNew = reach.every((r) => r.change === 'new'), unused = rest.every((r) => /^Nothing in the target uses it/.test(r.what));
  return ['No one is affected by this deployment.', ...(allNew ? [`${reach.length === 2 ? 'Both' : `All ${num(reach.length)}`} objects are new.`] : []),
    ...(rest.length && unused ? [`Nothing in the target uses the ${counted(rest.map((r) => r.key))}${allNew ? ' yet' : ''}.`] : rest.length ? ['No one uses them, or access stays the same.'] : []),
    ...(off.length ? [`The ${counted(off)} ${off.length === 1 ? 'is' : 'are'} switched off after the deploy.`] : [])].join(' ');
}

/** For a message: the few objects that affect people, and by kind the ones that don't. */
export function reachInShort(reach: Reach[] | undefined, few = 5): string {
  if (!reach?.length) return '';
  const say = (r: Reach): string => `${TYPE_LABELS[typeOf(r.key)] ?? typeOf(r.key)} ${nameOf(r.key)}: ${r.change === 'deleted' ? 'deleted. ' : ''}${[r.what, ...(r.who ?? []).filter((w) => /^(Get|Lose|Move|Newly)/.test(w.what)).map((w) => fewInWords(w, 3))].join(' ')}`;
  const hit = reach.filter((r) => r.people || r.people === null), none = reach.filter((r) => r.people === 0).map((r) => r.key), more = hit.length - few;
  if (!hit.length) return reach.length === 1 ? reach[0].what : nobodyBecause(reach);
  return [...hit.slice(0, few).map(say), ...(more > 0 ? [`${num(more)} more ${more === 1 ? 'object affects' : 'objects affect'} people. See the deployment's page.`] : []), ...(none.length ? [`No effect on people: ${counted(none)}.`] : [])].join('\n');
}

/** "High: 30 workflow changes, 1 point to review". A level alone leaves the approver guessing. */
export const riskInShort = (r: { level?: string; reasons?: string[] } | null | undefined): string => {
  const level = String(r?.level ?? ''), why = (Array.isArray(r?.reasons) ? r!.reasons! : []).map(String).slice(0, 4);
  return !level ? '' : `${level.charAt(0).toUpperCase()}${level.slice(1)}${why.length && level !== 'low' ? `: ${why.join(', ')}` : ''}`;
};
