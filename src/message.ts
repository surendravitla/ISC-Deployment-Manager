/**
 * What a notification says, the same in email, Slack and Teams: what happened in one sentence, what the reader has to do,
 * the facts in a small table, and a button. Nobody has to know the app to understand it.
 */
import type { NoticeContext } from './integrations';
import type { NotifyEvent } from './policy';
import { plainKeys } from './words';
import { called } from './fullnames';

export type Tone = 'todo' | 'good' | 'bad' | 'plain';
export interface Message {
  subject: string;
  /** One or two words above the sentence: "Approval needed". */
  label: string;
  tone: Tone;
  /** The target is Production: said in red above everything. */
  production?: boolean;
  /** What needs attention, each with what was read and what the developer says about it. */
  attention?: { kind: string; text: string; checked: string; note: string | null; by: string | null; fact?: string | null; step: string | null }[];
  lead: string;
  /** What the reader does now. */
  next: string;
  facts: [string, string][];
  /** Lines below the facts: warnings, what is left to do, what changed. */
  lines: string[];
  linesTitle: string;
}

const LABELS: Record<NotifyEvent, [string, Tone]> = {
  planned: ['Approval needed', 'todo'], approved: ['Approved', 'good'], rejected: ['Rejected', 'bad'],
  deployed: ['Deployed', 'good'], verify_passed: ['Deployed and verified', 'good'], verify_failed: ['Post-deployment verification failed', 'bad'],
  rolled_back: ['Rolled back', 'plain'], failed: ['Deploy failed', 'bad'], watch_passed: ['Verified again', 'good'], watch_failed: ['Problem found', 'bad'],
  drift_found: ['Changed outside the app', 'todo'], credential_ends: ['Token ends soon', 'todo'], digest: ['Summary', 'plain'],
};
const NO_ACTION = 'You don\'t need to do anything. This message is for your information.';

/** The sentence and the next step of each event about a deployment; `x` is its ticket, `at` the tenant with its stage. */
const WORDS: Partial<Record<NotifyEvent, (c: NoticeContext, x: string, at: string) => [string, string]>> = {
  planned: (c, x, at) => [`${c.actor || 'Somebody'} asks for approval to deploy ${x} to ${at}.`, 'Read the plan, then approve or reject it. Nothing is deployed before that.'],
  approved: (c, x, at) => [`${c.actor || 'An approver'} approved ${x} for ${at}.`, 'If you are the person who deploys it, open the deployment and press Deploy. Nobody else needs to do anything.'],
  rejected: (c, x, at) => [`${c.actor || 'An approver'} rejected ${x}. Nothing was changed in ${at}.`, 'If this is your deployment, read the reason, correct the deployment and plan it again.'],
  deployed: (_c, x, at) => [`${x} was deployed to ${at}.`, 'You don\'t need to do anything. The app is verifying the result, and tells you if it finds a problem.'],
  verify_passed: (c, x, at) => [`${x} was deployed to ${at} and verified. No problems were found.`, c.todo ?? NO_ACTION],
  verify_failed: (_c, x, at) => [`${x} was deployed to ${at}, but the verification found a problem.`, 'Read below what is wrong. Correct it in the tenant and run the checks again, or roll the deployment back.'],
  rolled_back: (c, x, at) => [`${x} was rolled back. Its changes are no longer in ${at}.`, c.todo ?? NO_ACTION],
  failed: (_c, x, at) => [`${x} could not be deployed to ${at}.`, 'Open the deployment to see the reason, what was already written to the tenant, and how to continue.'],
  watch_passed: (_c, x, at) => [`${x} was verified again in ${at}. No problems were found.`, NO_ACTION],
  watch_failed: (_c, x, at) => [`A later check of ${x} in ${at} found a problem.`, 'Open the deployment to see the details.'],
};

export function messageOf(c: NoticeContext, times: (t: string) => string = (t) => t): Message {
  const x = c.ticket || c.runId;
  const at = c.target ? `${c.target}${c.stage && c.stage !== 'target' && c.stage.toLowerCase() !== c.target.toLowerCase() ? ` (${c.production ? 'Production' : c.stage})` : c.production ? ' (Production)' : ''}` : 'the tenant';
  const [label, tone] = LABELS[c.event];
  const words = c.lead ? null : WORDS[c.event]?.({ ...c, actor: called(c.names ?? {}, c.actor) }, x, at);
  const say = (t: string) => times(plainKeys(t));
  const by = (v: string) => v.split(', ').map((x) => called(c.names ?? {}, x)).join(', ');
  const facts: [string, string][] = ([
    ['Deployment', x && c.title && c.title !== x ? `${x}: ${c.title}` : c.title || x], ['Tenant', c.target && !c.brief ? at : ''],
    ...(c.facts ?? []).map(([k, v]): [string, string] => [k, / by$/.test(k) ? by(v) : v]),
  ] as [string, string][]).filter(([, v]) => v).map(([k, v]) => [k, ['Verified', 'Risk'].includes(k) ? say(v).replace(/^[a-z]/, (x) => x.toUpperCase()) : say(v)]);
  // Facts written for this event say it better than the one-line summary; without them the summary is shown.
  if (!c.facts?.length && !c.lead && c.summary) facts.push(['Result', say(c.summary)]);
  return {
    subject: `${c.heading ?? label}${x || c.target ? `: ${x || c.target}` : ''}${x && c.target ? ` in ${at}` : ''}`,
    label: c.heading ?? label, tone: c.tone ?? tone, ...(c.production ? { production: true } : {}), ...(c.attention?.length ? { attention: c.attention.map((a) => ({ ...a, text: say(a.text), checked: say(a.checked) })) } : {}),
    lead: say(c.lead ?? words?.[0] ?? c.summary), next: say(c.todo ?? words?.[1] ?? NO_ACTION),
    facts, lines: (c.details ?? []).map((l) => say(l.replace(/^Warning: /, '')).replace(/^[a-z]/, (x) => x.toUpperCase())), linesTitle: c.detailsTitle ?? 'Also worth knowing',
  };
}

export function asText(m: Message, links: { label: string; url: string }[]): string {
  const wide = Math.max(0, ...m.facts.map(([k]) => k.length)) + 2;
  return [
    ...(m.production ? ['PRODUCTION', ''] : []), m.lead, '', `What to do: ${m.next}`,
    ...(m.attention?.length ? ['', `${attentionTitle(m.attention.length)}:`, ...m.attention.slice(0, MOST_POINTS).flatMap((a) => [`- ${a.kind}: ${a.text}`, ...(a.checked ? [`  ${a.checked}`] : []), ...answerTo(a).map((x) => `  ${x}`)]), ...(m.attention.length > MOST_POINTS ? [moreOf(m.attention.length)] : [])] : []),
    ...(m.facts.length ? ['', ...m.facts.map(([k, v]) => `${`${k}:`.padEnd(wide)}${v.replace(/\n/g, `\n${' '.repeat(wide)}`)}`)] : []),
    ...(m.lines.length ? ['', `${m.linesTitle}:`, ...m.lines.map((l) => `- ${l.replace(/\n/g, '\n  ')}`)] : []),
    ...(links.length ? ['', ...links.map((l) => `${l.label}: ${l.url}`)] : []),
    '', 'Sent by ISC Deployment Manager. An admin chooses who gets these messages under Settings, Notifications.',
  ].join('\n');
}

const MOST_POINTS = 15;
const attentionTitle = (n: number): string => `Needs attention (${n.toLocaleString('en-US')})`;
const moreOf = (n: number): string => `And ${(n - MOST_POINTS).toLocaleString('en-US')} more, on the page of the deployment.`;
/** What the developer says about a point, and the step that follows the deployment. What is true when it deploys stands in the point itself. */
export const answerTo = (a: { note: string | null; by: string | null; fact?: string | null; step: string | null }): string[] => [a.note ? `${a.by}: "${a.note}"` : 'The developer wrote no note about this.', ...(a.step ? [`After the deployment: ${a.step}`] : [])];

const TONES: Record<Tone, [string, string]> = { todo: ['#8a5a00', '#fdf3dc'], good: ['#1b6b3c', '#e4f3ea'], bad: ['#a02116', '#fbe9e7'], plain: ['#3d4a5c', '#eceff3'] };
const h = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Tables and styles written into each element: mail programs keep nothing else. No picture and nothing loaded from anywhere. */
export function asHtml(m: Message, links: { label: string; url: string }[]): string {
  const [ink, soft] = TONES[m.tone];
  const font = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
  const row = ([k, v]: [string, string]) => `<tr><td style="${font}font-size:14px;line-height:20px;color:#5b6675;padding:9px 16px 9px 0;border-top:1px solid #e6e9ee;vertical-align:top;width:130px">${h(k)}</td>`
    + `<td style="${font}font-size:14px;line-height:20px;color:#1b2430;padding:9px 0;border-top:1px solid #e6e9ee;vertical-align:top">${h(v).replace(/\n/g, '<br>')}</td></tr>`;
  const button = (l: { label: string; url: string }, first: boolean) => `<a href="${h(l.url)}" style="${font}display:inline-block;font-size:15px;line-height:20px;font-weight:600;text-decoration:none;padding:11px 20px;border-radius:6px;margin:0 10px 8px 0;${first ? 'background:#1f5fd6;color:#ffffff;border:1px solid #1f5fd6' : 'background:#ffffff;color:#1f5fd6;border:1px solid #1f5fd6'}">${h(l.label)}</a>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${h(m.subject)}</title></head>`
    + `<body style="margin:0;padding:0;background:#f2f4f7"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f4f7"><tr><td align="center" style="padding:24px 12px">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #dde2e9;border-radius:8px">`
    + `<tr><td style="padding:24px 28px 0">${m.production ? `<div style="${font}font-size:14px;line-height:20px;font-weight:700;letter-spacing:1px;color:#ffffff;background:#b3261e;padding:7px 12px;border-radius:4px;margin:0 0 14px">PRODUCTION</div>` : ''}<span style="${font}display:inline-block;font-size:13px;line-height:18px;font-weight:700;color:${ink};background:${soft};padding:4px 12px;border-radius:12px">${h(m.label)}</span>`
    + `<h1 style="${font}font-size:20px;line-height:28px;font-weight:700;color:#1b2430;margin:14px 0 0">${h(m.lead)}</h1></td></tr>`
    + `<tr><td style="padding:14px 28px 4px"><p style="${font}font-size:15px;line-height:22px;color:#1b2430;margin:0 0 16px"><strong>What to do:</strong> ${h(m.next)}</p>${links.map((l, i) => button(l, i === 0)).join('')}</td></tr>`
    + (m.attention?.length ? `<tr><td style="padding:8px 28px 4px"><div style="background:#fdf3dc;border-left:4px solid #b26a00;padding:12px 16px"><p style="${font}font-size:14px;line-height:20px;font-weight:700;color:#1b2430;margin:0 0 6px">${h(attentionTitle(m.attention.length))}</p>${m.attention.slice(0, MOST_POINTS).map((a) => `<p style="${font}font-size:14px;line-height:21px;color:#1b2430;margin:0 0 4px"><strong>${h(a.kind)}:</strong> ${h(a.text)}</p>${a.checked ? `<p style="${font}font-size:13px;line-height:19px;color:#5b6675;margin:0 0 6px">${h(a.checked)}</p>` : ''}${answerTo(a).map((x) => `<p style="${font}font-size:14px;line-height:21px;color:#3d4a5c;margin:0 0 8px">${h(x)}</p>`).join('')}`).join('')}${m.attention.length > MOST_POINTS ? `<p style="${font}font-size:14px;line-height:21px;color:#1b2430;margin:0">${h(moreOf(m.attention.length))}</p>` : ''}</div></td></tr>` : '')
    + (m.facts.length ? `<tr><td style="padding:12px 28px 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${m.facts.map(row).join('')}</table></td></tr>` : '')
    + (m.lines.length ? `<tr><td style="padding:8px 28px"><p style="${font}font-size:14px;line-height:20px;font-weight:700;color:#1b2430;margin:0 0 6px">${h(m.linesTitle)}</p><ul style="${font}font-size:14px;line-height:21px;color:#1b2430;margin:0;padding-left:20px">${m.lines.map((l) => `<li style="margin:0 0 ${l.includes('\n') ? 12 : 4}px">${l.split('\n').map((x, i) => (l.includes('\n') && !i ? `<strong>${h(x)}</strong>` : h(x).replace(/^(Why|What to do):/, '<strong>$1:</strong>'))).join('<br>')}</li>`).join('')}</ul></td></tr>` : '')
    + `<tr><td style="padding:16px 28px 22px"><p style="${font}font-size:12px;line-height:18px;color:#5b6675;margin:0;border-top:1px solid #e6e9ee;padding-top:14px">Sent by ISC Deployment Manager. An admin chooses who gets these messages under Settings, Notifications.</p></td></tr>`
    + `</table></td></tr></table></body></html>`;
}
