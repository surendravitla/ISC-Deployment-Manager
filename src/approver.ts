/**
 * A plan for somebody who decides and need not be technical: who wants what, whether people or what is there already are touched, and how
 * risky it is. No field names, nothing to check: the developer does that, and reads the whole plan. What could
 * break something is said to both: whoever decides never sees less risk than the developer.
 */
import type { Plan } from './pipeline';
import type { Approval, Policy } from './policy';
import { isProduction, validUntil } from './policy';
import { called } from './fullnames';
import { moment } from './ratelimit';
import { notesOf, points, riskNow, said } from './priority';
import { plainKeys, TYPE_LABELS } from './words';

/** A step somebody does in SailPoint after the deployment, written down by the developer. */
export interface AfterStep { ref: string; text: string; by: string; at: string; done?: { by: string; at: string } }

export interface InBrief {
  headline: string;
  /** What could break something, in plain words, each with the developer's note and the step planned for it. */
  attention: { ref: string; text: string; note: string | null; by: string | null; step: string | null }[];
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
const kind = (k: string): string => { const t = TYPE_LABELS[k.split('::')[0]] ?? k.split('::')[0].toLowerCase().replace(/_/g, ' '); return /^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t; };

/** Who gave the technical review, for the manager who approves after it. */
export function reviewed(approvals: Approval[], bundleHash: string, names: Record<string, string> = {}): string {
  const a = approvals.filter((x) => x.decision === 'approve' && !x.lapsed && x.level === 1 && x.bundleHash === bundleHash);
  if (!a.length) return '';
  if (a[0].pullRequest) return a[0].comment;
  return `Approved by ${and(a.map((x) => called(names, x.approver)))}.${a[0].comment.trim() ? ` "${a[0].comment.trim().slice(0, 300)}"` : ''}`;
}

const nameOf = (k: string): string => k.split('::').slice(1).join('::');
/** "the role A, the access profile B and 3 more" */
function named(keys: string[], most = 4): string {
  const shown = keys.length <= most + 1 ? keys : keys.slice(0, most);
  return and([...shown.map((k) => `the ${kind(k)} ${nameOf(k)}`), ...(keys.length > shown.length ? [`${n(keys.length - shown.length)} more`] : [])]);
}
const upper = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** When it is deployed, as far as anybody can know before. */
export function whenDeployed(policy: Policy, stage: string, tool = ''): string {
  const here = <T extends { stages?: string[] }>(l: T[] = []) => l.filter((x) => !x.stages?.length || x.stages.includes(stage)), today = new Date().toISOString().slice(0, 10);
  const windows = here(policy.change_windows), frozen = here(policy.freeze_periods).find((f) => f.from <= today && today <= f.to);
  return [tool ? `As soon as it is approved, by ${tool}.` : 'After the approval, when a deployer starts it.',
    windows.length ? `Only in the deploy window: ${windows.map((w) => `${w.days?.length ? `${w.days.map((d) => DAYS[d - 1]).join(', ')}, ` : 'every day, '}${w.start} to ${w.end} (${w.time_zone || 'UTC'})`).join('; ')}.` : '',
    frozen ? `Not before ${frozen.to} is over, because deployments are stopped until then.` : ''].filter(Boolean).join(' ');
}
export function approvalCounts(policy: Policy): string {
  const t = validUntil(policy, new Date());
  return t ? `${policy.approval_valid_days} days, until ${moment(t)} if you approve now. A new plan needs a new approval.` : 'Until the plan changes. A new plan needs a new approval.';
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
  const reach = listed.filter((r) => !/^(ROLE|ACCESS_PROFILE)::/.test(r.key)), others = Math.max(0, ...reach.filter((r) => !r.later).map((r) => r.people ?? 0)), unknown = listed.some((r) => r.people === null) || access.some((r) => r.predictable === false);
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
  const lost = access.some((r) => r.lost || (r.holders && gives(r.accessRemoved).length));
  // A source that people come from, under another name: nothing changes for them, unless something outside still looks for the old one.
  const fed = p.rename?.feeds ?? [], come = fed.reduce((x, f) => x + (f.people ?? 0), 0);
  lines.push({ kind: lost ? 'bad' : sentences.length || others || fed.length || unknown ? 'warn' : 'ok', label: 'People', text: [
    ...(sentences.length ? [...sentences.slice(0, 5), ...(sentences.length > 5 ? [`And ${n(sentences.length - 5)} more changes of access, in the technical details.`] : [])] : [unknown ? 'The app could not count who gets or loses access.' : 'No one gets or loses access.']),
    others ? `Details of up to ${some(others, 'person', 'people')} can change.` : '', fed.length ? `${come ? some(come, 'person comes', 'people come') : 'People come'} from this source.` : ''].filter(Boolean).join(' ') });

  if (create.length) lines.push({ kind: 'ok', label: 'New', text: `${upper(named(create))}.` });
  if (change.length) lines.push({ kind: 'warn', label: 'Changed', text: `${upper(named(change))}.` });
  if (gone.length) lines.push({ kind: 'bad', label: 'Deleted', text: `${upper(named(gone, 10))}.` });
  if (!change.length && !gone.length) lines.push({ kind: 'ok', label: 'Existing objects', text: `Nothing in ${tenant} is changed or deleted.` });

  const notes = notesOf(p), breaks = points(p, []).filter((x) => x.weight === 'break');
  const attention = breaks.map((x) => { const note = notes.get(x.ref!); return { ref: x.ref!, text: plainKeys(said(x)), note: note?.text ?? null, by: note ? called(names, note.by) : null, step: o.steps?.find((s) => s.ref === x.ref)?.text ?? null }; });

  const level = riskNow(p)?.level ?? 'low', heavy = [...new Set(all.filter((k) => /^(IDENTITY_PROFILE|SOURCE|LIFECYCLE_STATE|ROLE|ACCESS_PROFILE|SOD_POLICY|ORG_CONFIG|AUTH_ORG)::/.test(k)).map(kind))].slice(0, 2);
  const undo = gone.some((k) => /^(SOURCE|ROLE|ACCESS_PROFILE|IDENTITY_PROFILE|GOVERNANCE_GROUP)::/.test(k)) ? 'Not everything can be brought back.' : 'It can be undone.';
  const because = [breaks.length ? `${breaks.length === 1 ? 'one point' : `${n(breaks.length)} points`} could break something` : '', heavy.length ? `it touches ${heavy.map((h) => `${/^[aeiou]/.test(h) ? 'an' : 'a'} ${h}`).join(' and ')}` : ''].filter(Boolean);
  lines.push({ kind: level === 'high' ? 'bad' : level === 'medium' ? 'warn' : 'ok', label: 'Risk', text: `${upper(level)}${level !== 'low' && because.length ? `, because ${because.join(', and ')}` : ''}. ${undo}` });

  const review = reviewed(o.approvals ?? [], p.bundleHash, names);
  if (review) lines.push({ kind: 'ok', label: 'Technical review', text: review });
  const from = o.from || p.from, facts: [string, string][] = ([['From', p.rename ? '' : from ?? ''], ['To', `${tenant}${production ? ' (Production)' : p.stage && p.stage !== 'target' ? ` (${p.stage})` : ''}`],
    ...(o.policy ? [['When', whenDeployed(o.policy, p.stage ?? 'target', o.tool)], ['Approval valid', approvalCounts(o.policy)]] : [])] as [string, string][]).filter(([, v]) => v);
  return { headline, attention, lines, people, facts, production };
}
