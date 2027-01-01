/**
 * A plan for somebody who decides and need not be technical: who wants what, whether people or what is there already are touched, and how
 * risky it is. No field names, no lists, nothing to check: the developer does that, and reads the whole plan.
 */
import type { Plan } from './pipeline';
import type { Approval } from './policy';
import { points } from './priority';
import { TYPE_LABELS } from './words';

export interface InBrief { headline: string; lines: { kind: 'ok' | 'warn' | 'bad'; label: string; text: string }[] }

const n = (x: number): string => x.toLocaleString('en-US');
const some = (x: number, one: string, many = `${one}s`): string => `${n(x)} ${x === 1 ? one : many}`;
const and = (l: string[]): string => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`);
const kind = (k: string): string => { const t = TYPE_LABELS[k.split('::')[0]] ?? k.split('::')[0].toLowerCase().replace(/_/g, ' '); return /^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t; };

/** Who gave the technical review, for the manager who approves after it. */
export function reviewed(approvals: Approval[], bundleHash: string): string {
  const a = approvals.filter((x) => x.decision === 'approve' && !x.lapsed && x.level === 1 && x.bundleHash === bundleHash);
  if (!a.length) return '';
  if (a[0].pullRequest) return a[0].comment;
  return `Approved by ${and(a.map((x) => x.approver))}.${a[0].comment.trim() ? ` "${a[0].comment.trim().slice(0, 300)}"` : ''}`;
}

export function inBrief(p: Plan, who = p.author, tenant = p.target, approvals: Approval[] = []): InBrief {
  const there = new Set((p.coverage?.connectors ?? []).filter((c) => c.inTarget).map((c) => `CUSTOM_CONNECTOR::${c.name}`));
  const added = p.adds.filter((k) => !k.startsWith('DELETE::')), gone = p.adds.filter((k) => k.startsWith('DELETE::')).map((k) => k.slice(8));
  const create = added.filter((k) => !there.has(k)), change = [...Object.keys(p.modifies), ...added.filter((k) => there.has(k))], all = [...create, ...change, ...gone];
  const one = all.length === 1 ? `the ${kind(all[0])} ${all[0].split('::').slice(1).join('::')}` : '';
  const does = one ? [`${create.length ? 'add' : change.length ? 'change' : 'delete'} ${one}`]
    : [create.length ? `add ${some(create.length, 'new object')}` : '', change.length ? `change ${some(change.length, 'object')}` : '', gone.length ? `delete ${some(gone.length, 'object')}` : ''].filter(Boolean);
  const headline = p.rename ? `${who} wants to rename the ${kind(`${p.rename.type}::`)} ${p.rename.from} to ${p.rename.to} in ${tenant}.` : `${who} wants to ${and(does) || 'deploy nothing'} in ${tenant}.`;
  const lines: InBrief['lines'] = [];

  const access = p.analysis?.access ?? [], lost = access.reduce((x, r) => x + (r.lost ?? 0), 0), gained = access.reduce((x, r) => x + (r.gained ?? 0), 0);
  const reach = (Array.isArray(p.analysis?.reach) ? p.analysis!.reach! : []).filter((r) => !/^(ROLE|ACCESS_PROFILE)::/.test(r.key)), others = Math.max(0, ...reach.filter((r) => !r.later).map((r) => r.people ?? 0)), unknown = (p.analysis?.reach ?? []).some((r) => r.people === null);
  const got = [lost ? `${some(lost, 'person loses', 'people lose')} access` : '', gained ? `${some(gained, 'person gets', 'people get')} access` : ''].filter(Boolean);
  // A source that people come from, under another name: nothing changes for them, unless something outside still looks for the old one.
  const fed = p.rename?.feeds ?? [], come = fed.reduce((x, f) => x + (f.people ?? 0), 0);
  lines.push({ kind: lost ? 'bad' : got.length || others || fed.length ? 'warn' : 'ok', label: 'People', text: [got.length ? `${and(got)}.` : `No one gets or loses access${unknown ? ', as far as this can be counted' : ''}.`, others ? `Details of up to ${some(others, 'person', 'people')} can change.` : '', fed.length ? `${come ? some(come, 'person comes', 'people come') : 'People come'} from this source.` : ''].filter(Boolean).join(' ') });

  const same = [change.length ? '' : 'changed', gone.length ? '' : 'deleted'].filter(Boolean);
  lines.push({ kind: gone.length ? 'bad' : change.length ? 'warn' : 'ok', label: 'Existing objects', text: [change.length ? `${some(change.length, 'object')} ${change.length === 1 ? 'is' : 'are'} changed.` : '', gone.length ? `${some(gone.length, 'object')} ${gone.length === 1 ? 'is' : 'are'} deleted.` : '', same.length ? `Nothing in ${tenant} is ${same.join(' or ')}.` : ''].filter(Boolean).join(' ') });

  const level = p.risk?.level ?? 'low', heavy = [...new Set(all.filter((k) => /^(IDENTITY_PROFILE|SOURCE|LIFECYCLE_STATE|ROLE|ACCESS_PROFILE|SOD_POLICY|ORG_CONFIG|AUTH_ORG)::/.test(k)).map(kind))].slice(0, 2);
  const undo = gone.some((k) => /^(SOURCE|ROLE|ACCESS_PROFILE|IDENTITY_PROFILE|GOVERNANCE_GROUP)::/.test(k)) ? 'Not everything can be brought back.' : 'It can be undone.';
  lines.push({ kind: level === 'high' ? 'bad' : level === 'medium' ? 'warn' : 'ok', label: 'Risk', text: `${level.charAt(0).toUpperCase()}${level.slice(1)}${level !== 'low' && heavy.length ? `, because ${heavy.length === 1 ? `it touches ${/^[aeiou]/.test(heavy[0]) ? 'an' : 'a'} ${heavy[0]}` : `it touches ${heavy.map((h) => `${/^[aeiou]/.test(h) ? 'an' : 'a'} ${h}`).join(' and ')}`}` : ''}. ${undo}` });

  const told = points(p, []).filter((x) => x.weight === 'break').length;
  const review = reviewed(approvals, p.bundleHash);
  if (review) lines.push({ kind: 'ok', label: 'Technical review', text: review });
  else if (told && p.toCheck) lines.push({ kind: p.checked || !p.toCheck ? 'ok' : 'warn', label: 'Technical points', text: p.checked ? `${p.checked.by} checked ${told === 1 ? 'it' : `all ${n(told)}`}.` : `${n(told)}, not checked yet.` });
  return { headline, lines };
}
