/**
 * A plan for somebody who decides and need not be technical: who wants what, whether people or what is there already are touched, and how
 * risky it is. No field names, nothing to check: the developer does that, and reads the whole plan. What needs
 * attention is said to both: whoever decides never sees less risk than the developer.
 */
import type { Plan } from './pipeline';
import type { Approval, Policy } from './policy';
import { isProduction, validDays, validUntil } from './policy';
import { called } from './fullnames';
import { moment } from './ratelimit';
import { notesOf, points, riskNow, said, type Point } from './priority';
import { checkedLine, kindOf } from './proof';
import { plainKeys, TYPE_LABELS } from './words';

/** A step somebody does in SailPoint after the deployment, written down by the developer. */
export interface AfterStep { ref: string; text: string; by: string; /** Who does it, by user name. */ person?: string; at: string; /** Who is added, as it was planned. */ people?: { name: string; email: string }[]; /** Somebody said it is done, and the tenant says it isn't. */ claimed?: { by: string; at: string }; /** What the app read in the tenant the last time. */ seen?: { at: string; text: string }; done?: { by: string; at: string; checked?: string } }

export interface InBrief {
  headline: string;
  /** What needs attention: found in a tenant with what was read, or what can't be checked and why. Each with the developer's note and the step planned for it. */
  attention: { ref: string; kind: string; text: string; checked: string; call: string | null; answer: string | null; note: string | null; by: string | null; fact: string | null; step: string | null; /** Several that say the same are said once: each by itself. */ parts?: InBrief['attention'] }[];
  lines: { kind: 'ok' | 'warn' | 'bad'; label: string; text: string }[];
  /** Who gets or loses access, the first ones by name. */
  people: { what: string; total: number; names: string[] }[];
  /** Where it goes, when, and how long an approval counts. */
  facts: [string, string][];
  production: boolean;
}
export interface BriefOptions { approvals?: Approval[]; names?: Record<string, string>; steps?: AfterStep[]; policy?: Policy; /** Of a pipeline: its tool. */ tool?: string; from?: string }


const n = (x: number): string => x.toLocaleString('en-US');
const some = (x: number, one: string, many = `${one}s`): string => `${n(x)} ${x === 1 ? one : many}`;
const and = (l: string[]): string => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`);
const kind = (k: string): string => { const t = TYPE_LABELS[k.split('::')[0]] ?? k.split('::')[0].toLowerCase().replace(/_/g, ' '); return /^[A-Z][a-z]/.test(t) && !t.startsWith('SoD') ? t.charAt(0).toLowerCase() + t.slice(1) : t; };

/** Who approved at the levels so far, one line for each. */
export function reviewed(approvals: Approval[], bundleHash: string, names: Record<string, string> = {}): { name: string; text: string }[] {
  const by = new Map<string, Approval[]>();
  for (const a of approvals.filter((x) => x.decision === 'approve' && !x.lapsed && x.level && x.bundleHash === bundleHash)) by.set(a.levelName ?? `Level ${a.level}`, [...(by.get(a.levelName ?? `Level ${a.level}`) ?? []), a]);
  return [...by].map(([name, l]) => ({ name, text: l[0].pullRequest ? l[0].comment : `Approved by ${and(l.map((x) => called(names, x.approver)))}.${l.filter((x) => x.comment.trim()).map((x) => ` "${x.comment.trim().slice(0, 300)}"`).join('')}` }));
}

const nameOf = (k: string): string => k.split('::').slice(1).join('::');
/** "the role A, the access profile B and 3 more" */
function named(keys: string[], most = 4): string {
  const shown = keys.length <= most + 1 ? keys : keys.slice(0, most);
  return and([...shown.map((k) => `the ${kind(k)} ${nameOf(k)}`), ...(keys.length > shown.length ? [`${n(keys.length - shown.length)} more`] : [])]);
}
const upper = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** When it goes live, and who starts it. */
export function whenDeployed(policy: Policy, p: Pick<Plan, 'stage' | 'plannedFor'>, names: Record<string, string> = {}, tool = ''): string {
  const here = <T extends { stages?: string[] }>(l: T[] = []) => l.filter((x) => !x.stages?.length || x.stages.includes(p.stage ?? 'target')), today = new Date().toISOString().slice(0, 10);
  const windows = here(policy.change_windows), frozen = here(policy.freeze_periods).find((f) => f.from <= today && today <= f.to), d = policy.roles.deployers;
  const who = [...d.users.map((u) => called(names, u)), ...d.groups.map((g) => `somebody of the group ${g}`)], by = !who.length ? 'a deployer' : who.length > 3 ? `one of ${n(who.length)} deployers` : who.join(' or ');
  return [tool ? `As soon as it is approved, by ${tool}.` : p.plannedFor ? `Planned for ${moment(p.plannedFor)}, by ${by}.` : `No date is set. ${upper(by)} starts it after the approval.`,
    windows.length ? `Only in the deploy window: ${windows.map((w) => `${w.days?.length ? `${w.days.map((d) => DAYS[d - 1]).join(', ')}, ` : 'every day, '}${w.start} to ${w.end} (${w.time_zone || 'UTC'})`).join('; ')}.` : '',
    frozen ? `Not before ${frozen.to} is over, because deployments are stopped until then.` : ''].filter(Boolean).join(' ');
}
/** A deployment that starts more than 4 hours before or after the planned time. */
export function offPlan(planned: string | undefined, at: Date | string): string | null {
  const t = Date.parse(planned ?? ''), h = (new Date(at).getTime() - t) / 3_600_000, x = Math.abs(h);
  if (!Number.isFinite(h) || x <= 4) return null;
  const d = Math.floor(x / 24), r = Math.floor(x % 24);
  return `${[d ? some(d, 'day') : '', r ? some(r, 'hour') : ''].filter(Boolean).join(' and ')} ${h < 0 ? 'before' : 'after'} the planned time, ${moment(planned!)}`;
}
export function approvalCounts(policy: Policy, p: Plan): string {
  const t = validUntil(policy, new Date(), p), n = validDays(policy, p), long = n === 1 ? '24 hours' : `${n} days`;
  if (!t) return 'Until the plan changes. A new plan needs a new approval.';
  // Given too early, it would be over by then.
  const early = Date.parse(p.plannedFor ?? '') > t.getTime() ? ` That is before the planned time: approve it within the ${long} before that.` : '';
  return `${long}, until ${moment(t)} if you approve now.${early} A new plan needs a new approval.`;
}

export function inBrief(p: Plan, who = p.author, tenant = p.target, o: BriefOptions = {}): InBrief {
  const names = o.names ?? {}, production = !!o.policy && isProduction(o.policy, p);
  const there = new Set((p.coverage?.connectors ?? []).filter((c) => c.inTarget).map((c) => `CUSTOM_CONNECTOR::${c.name}`));
  const added = p.adds.filter((k) => !k.startsWith('DELETE::')), gone = p.adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice(8));
  const create = added.filter((k) => !there.has(k)), change = [...Object.keys(p.modifies), ...added.filter((k) => there.has(k))], all = [...create, ...change, ...gone];
  const say = (l: string[], verb: string, adj = '') => (!l.length ? '' : all.length <= 3 ? `${verb} ${named(l)}` : `${verb} ${some(l.length, `${adj}object`)}`);
  const does = [say(create, 'add', 'new '), say(change, 'change'), say(gone, 'delete')].filter(Boolean);
  const headline = p.rename ? `${called(names, who)} wants to rename the ${kind(`${p.rename.type}::`)} ${p.rename.from} to ${p.rename.to} in ${tenant}.` : `${called(names, who)} wants to ${and(does) || 'deploy nothing'} in ${tenant}.`;
  const lines: InBrief['lines'] = [], people: InBrief['people'] = [];

  const access = (Array.isArray(p.analysis?.access) ? p.analysis!.access : []).filter((r) => typeof r?.key === 'string'), listed = Array.isArray(p.analysis?.reach) ? p.analysis!.reach! : [];
  const reach = listed.filter((r) => !/^(ROLE|ACCESS_PROFILE)::/.test(r.key)), others = Math.max(0, ...reach.filter((r) => !r.later).map((r) => r.people ?? 0)), unknown = listed.some((r) => r.people === null && !/^(SOD_POLICY|TRIGGER_SUBSCRIPTION)::/.test(r.key)) || access.some((r) => r.predictable === false);
  const gives = (l: unknown): string[] => (Array.isArray(l) ? l : []).filter((x): x is string => typeof x === 'string').map((x) => x.replace(/^[A-Z_]+:/, ''));
  const few = (l: string[]) => and(l.length <= 4 ? l : [...l.slice(0, 3), `${n(l.length - 3)} more`]);
  const sentences: string[] = [];
  const tell = (total: number, what: (one: boolean) => string, who2: unknown): void => { sentences.push(`${some(total, 'person', 'people')} ${what(total === 1)}.`); people.push({ what: what(total === 1), total, names: gives(who2) }); };
  for (const r of access) {
    const it = `the ${kind(r.key)} ${nameOf(r.key)}`, plus = gives(r.accessAdded), minus = gives(r.accessRemoved);
    if (r.lost) tell(r.lost, (one) => `${one ? 'loses' : 'lose'} ${it}`, r.sample?.lost);
    if (r.gained) tell(r.gained, (one) => `${one ? 'gets' : 'get'} ${it}${r.change === 'new' && plus.length ? `, with ${few(plus)}` : ''}`, r.sample?.gained);
    if (r.change === 'changed' && r.holders && (plus.length || minus.length)) tell(r.holders, (one) => `${one ? 'has' : 'have'} ${it} and ${[plus.length ? `${one ? 'gets' : 'get'} ${few(plus)}` : '', minus.length ? `${one ? 'loses' : 'lose'} ${few(minus)}` : ''].filter(Boolean).join(' and ')}`, r.sample?.gained);
  }
  // Other values of people take or give roles that are not in the deployment: no less a change of access.
  const moves = (Array.isArray(p.analysis?.roleMoves) ? p.analysis!.roleMoves! : []).filter((m) => !access.some((r) => r.key === `ROLE::${m.role.replace(/^ROLE::/, '')}`)), states = Array.isArray(p.analysis?.stateMoves) ? p.analysis!.stateMoves! : [];
  for (const m of moves) for (const [v, one, many] of [[m.lose, 'loses', 'lose'], [m.gain, 'gets', 'get']] as const) if (v) sentences.push(`${m.about ? 'About ' : ''}${some(v, 'person', 'people')} ${v === 1 ? one : many} the role ${m.role.replace(/^ROLE::/, '')}, when SailPoint next processes them.`);
  for (const m of states) if (m.people) sentences.push(`${m.most ? 'About ' : ''}${some(m.people, 'person gets', 'people get')} a new lifecycle state, when SailPoint next processes them. Their access then changes as that state says.`);
  const lost = moves.some((m) => m.lose) || access.some((r) => r.lost || (r.holders && gives(r.accessRemoved).length));
  // A source that people come from, under another name: nothing changes for them, unless something outside still looks for the old one.
  const fed = p.rename?.feeds ?? [], come = fed.reduce((x, f) => x + (f.people ?? 0), 0);
  lines.push({ kind: lost ? 'bad' : sentences.length || others || fed.length || unknown ? 'warn' : 'ok', label: 'People', text: [
    ...(sentences.length ? [...sentences.slice(0, 5), ...(sentences.length > 5 ? [`And ${n(sentences.length - 5)} more changes of access, in the technical details.`] : [])] : [unknown ? 'The app could not count who gets or loses access.' : 'No one gets or loses access.']),
    listed.some((r) => r.people === null && r.key.startsWith('SOD_POLICY::')) ? 'The app could not count how many people violate the SoD policies.' : '',
    others ? `Details of up to ${some(others, 'person', 'people')} can change.` : '', fed.length ? `${come ? some(come, 'person comes', 'people come') : 'People come'} from this source.` : ''].filter(Boolean).join(' ') });

  if (create.length) lines.push({ kind: 'ok', label: 'New', text: `${upper(named(create))}.` });
  const own = (p.modifies['IDENTITY_OBJECT_CONFIG::Identity'] ?? []).map((c) => /^objectAttributeDetails\[([^\]]+)\]/.exec(c.path)?.[1]).filter((x, i, l): x is string => !!x && l.indexOf(x) === i);
  if (change.length) lines.push({ kind: 'warn', label: 'Changed', text: `${upper(named(change))}.`.replace(/the identity attributes Identity/i, (t) => { const s = own.length ? `the identity attribute${own.length === 1 ? '' : 's'} ${few(own)}` : 'the identity attributes'; return t.startsWith('T') ? upper(s) : s; }) });
  if (gone.length) lines.push({ kind: 'bad', label: 'Deleted', text: `${upper(named(gone, 10))}.` });
  if (!change.length && !gone.length) lines.push({ kind: 'ok', label: 'Existing objects', text: `Nothing in ${tenant} is changed or deleted.` });

  const rules = [...create, ...change].filter((k) => k.startsWith('CONNECTOR_RULE::')).map(nameOf);
  if (rules.length) lines.push({ kind: 'ok', label: 'In SailPoint', text: `SailPoint will also ask for approval of ${rules.length === 1 ? 'this rule' : 'these rules'} in the tenant.` });

  // An owner that has to be chosen first is the developer's to fix, with the reason: nobody approves before that.
  const chosen = new Set(points(p).filter((x) => x.weight === 'fix' && x.id).map((x) => x.id));
  const notes = notesOf(p), breaks = points(p, []).filter((x) => x.weight === 'break' && !(x.id && chosen.has(x.id)));
  const each = breaks.map((x) => { const note = notes.get(x.ref!); return { ref: x.ref!, kind: kindOf(x.proof), text: plainKeys(said(x)), checked: checkedLine(x.proof), call: x.proof?.call ?? null, answer: x.proof?.answer ?? null, note: note?.text ?? null, by: note ? called(names, note.by) : null, fact: x.fact ?? null, step: ((st) => (st ? `${st.text} ${called(names, st.person || st.by)} does it.` : null))(o.steps?.find((s) => s.ref === x.ref)) }; });

  const attention = sourcesTogether(groupsTogether(each, breaks, tenant), tenant);

  const level = riskNow(p)?.level ?? 'low', heavy = [...new Set(all.filter((k) => /^(IDENTITY_PROFILE|SOURCE|LIFECYCLE_STATE|ROLE|ACCESS_PROFILE|SOD_POLICY|ORG_CONFIG|AUTH_ORG)::/.test(k)).map(kind))].slice(0, 2);
  // Nobody has it and nobody is in it: created again by a rollback, nothing is missing.
  const noOne = (k: string) => !/^(SOURCE|IDENTITY_PROFILE)::/.test(k) && listed.find((r) => r.key === k)?.people === 0;
  const undo = gone.some((k) => !noOne(k) && /^(SOURCE|ROLE|ACCESS_PROFILE|IDENTITY_PROFILE|GOVERNANCE_GROUP)::/.test(k)) ? 'Not everything can be brought back.' : 'It can be undone.';
  const found = attention.length, because = [gone.length ? `it deletes ${gone.length === 1 ? 'an object' : `${n(gone.length)} objects`}` : '', found ? `${found === 1 ? 'one point needs' : `${n(found)} points need`} attention` : '', heavy.length ? `it touches ${heavy.map((h) => (/settings$/.test(h) ? h : `${/^([aeiou]|SoD)/.test(h) ? 'an' : 'a'} ${h}`)).join(' and ')}` : ''].filter(Boolean);
  lines.push({ kind: level === 'high' ? 'bad' : level === 'medium' ? 'warn' : 'ok', label: 'Risk', text: `${upper(level)}${level !== 'low' && because.length ? `, because ${because.length > 2 ? `${because.slice(0, -1).join(', ')}, and ${because.at(-1)}` : because.join(', and ')}` : ''}. ${undo}` });

  if (p.sinceApproved?.lines.length) lines.unshift({ kind: 'bad', label: 'Changed since the last approval', text: p.sinceApproved.lines.map((l) => (l.includes('\n') ? `\n${l}` : l)).join('\n').replace(/^\n/, '') });
  for (const x of reviewed(o.approvals ?? [], p.bundleHash, names)) lines.push({ kind: 'ok', label: x.name, text: x.text });
  const from = o.from || p.from, facts: [string, string][] = ([['From', p.rename ? '' : from ?? ''], ['To', `${tenant}${production ? ' (Production)' : p.stage && p.stage !== 'target' ? ` (${p.stage})` : ''}`],
    ...(o.policy ? [['When', whenDeployed(o.policy, p, names, o.tool)], ['Approval valid', approvalCounts(o.policy, p)]] : [])] as [string, string][]).filter(([, v]) => v);
  return { headline, attention, lines, people, facts, production };
}

/** From three new groups on, that they start empty is said once, with the names, and not once for each group. */
function groupsTogether(all: InBrief['attention'], points: Point[], tenant: string): InBrief['attention'] {
  const ids = new Map(points.map((x) => [x.ref!, x.id ?? ''])), group = (ref: string) => /^members:GOVERNANCE_GROUP::(.+)$/.exec(ids.get(ref) ?? '')?.[1], of = all.filter((x) => group(x.ref));
  if (of.length < 3) return all;
  const names = of.map((x) => group(x.ref)!), gone = [...new Set(of.flatMap((x) => (x.answer ?? '').split('\n').map((l) => /^(.+?) \(.*\): not found$/.exec(l)?.[1]).filter((v): v is string => !!v)))];
  const same = (l: (string | null)[]): boolean => new Set(l).size === 1, list = (l: string[], most: number) => (l.length <= most + 1 ? l.join(', ') : `${l.slice(0, most).join(', ')} and ${n(l.length - most)} more`);
  const put = (pick: (x: InBrief['attention'][number]) => string | null): string | null => (same(of.map(pick)) ? pick(of[0]) : of.filter(pick).map((x) => `${group(x.ref)}: ${pick(x)}`).join('\n') || null);
  const one: InBrief['attention'][number] = { ...of[0], parts: of, text: `${n(of.length)} new governance groups start empty in ${tenant}, because SailPoint doesn't copy the members of a group: ${list(names, 12)}. ${gone.length ? `${gone.length === 1 ? `One of their members is not in ${tenant} yet` : `${n(gone.length)} of their members are not in ${tenant} yet`}: ${list(gone, 8)}. ` : ''}Until members are added, nobody can approve requests that go to these groups.`,
    answer: of.map((x) => `${group(x.ref)}\n${x.answer ?? ''}`.trim()).join('\n\n'), note: put((x) => x.note), fact: of[0].fact ? 'These groups have 0 members.' : null, step: put((x) => x.step) };
  return all.flatMap((x) => (x === of[0] ? [one] : of.includes(x) ? [] : [x]));
}

/** The same for sources whose connection fails already. */
function sourcesTogether(all: InBrief['attention'], tenant: string): InBrief['attention'] {
  const groups: [RegExp, (count: string, names: string) => string][] = [
    [/^Source "(.+?)" already fails its connection test in /, (c, l) => `${c} sources already fail their connection test in ${tenant}: ${l}. Repair them first. Otherwise the check after the deployment can't tell if this change broke them.`],
    [/^Source (.+?): (?:its password|the password \S+|\d+ passwords) (?:is|are) not copied from the sandbox/, (c, l) => `The passwords of ${c} sources are not copied from the sandbox: ${l}. Type them on the deploy screen, or enter them in SailPoint after the deployment.`],
  ];
  return groups.reduce((list, [re, line]) => {
    const source = (x: InBrief['attention'][number]) => re.exec(x.text)?.[1], of = list.filter(source);
    if (of.length < 3) return list;
    const names = of.map((x) => source(x)!), notes = new Set(of.map((x) => x.note));
    const one: InBrief['attention'][number] = { ...of[0], parts: of, text: line(n(of.length), names.length <= 13 ? names.join(', ') : `${names.slice(0, 12).join(', ')} and ${n(names.length - 12)} more`),
      answer: of.map((x) => x.text).join('\n'), note: notes.size === 1 ? of[0].note : of.filter((x) => x.note).map((x) => `${source(x)}: ${x.note}`).join('\n') || null };
    return list.flatMap((x) => (x === of[0] ? [one] : of.includes(x) ? [] : [x]));
  }, all);
}
