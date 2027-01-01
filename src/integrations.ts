/**
 * Notifications and change tickets. Every channel is optional and switched on by its environment
 * variables; a failing channel never stops a deployment (it is recorded in the audit trail).
 *
 * Notifications
 *   Email:    SMTP_HOST, SMTP_PORT (587), SMTP_SECURE (false), SMTP_USER, SMTP_PASSWORD, SMTP_FROM
 *   Slack:    SLACK_WEBHOOK_URL              (Slack incoming webhook)
 *   Teams:    TEAMS_WEBHOOK_URL              (Teams Workflows webhook; Adaptive Card payload)
 *   Webhook:  WEBHOOK_URL, WEBHOOK_SECRET    (JSON POST, signed with HMAC-SHA256 in X-ISCDM-Signature)
 * Change tickets (policy.ticket.system)
 *   ServiceNow: SN_INSTANCE (https://acme.service-now.com) + SN_USER/SN_PASSWORD, or SN_TOKEN
 *   Jira:       JIRA_BASE_URL + JIRA_USER/JIRA_TOKEN (Cloud), or JIRA_PAT (Server/Data Center)
 */
import { Message, Tone, answerTo, asHtml, asText, messageOf } from './message';
import { web } from './web';
import { sharedDir } from './ratelimit';
import { inZone, companyZone } from './zone';
import { createHmac } from 'node:crypto';
import nodemailer from 'nodemailer';
import { IscClient } from './client';
import { NotifyEvent, Policy, isProduction } from './policy';
import { multipart } from './endpoints';
import { adminEmails, approverEmails, emailOf } from './roles';

export interface NoticeContext {
  event: NotifyEvent;
  runId: string;
  ticket: string;
  title: string;
  target: string;
  actor: string;
  summary: string;
  details?: string[];
  /** With two levels: the people whose turn it is. */
  askedOf?: { groups: string[]; users: string[] };
  /** They hear of it also when they are not asked for anything. */
  tellAsked?: boolean;
  /** Instead of the usual words for the event, e.g. a deploy that paused and didn't fail. */
  heading?: string;
  /** Sent whatever is chosen under Notifications, and to the admins as well. */
  alarm?: boolean;
  /** Who asked for the deployment, by user name: told what becomes of it. */
  requester?: string;
  /** The stage's name, said beside the tenant ("production"). */
  stage?: string;
  /** The sentence that says what happened, instead of the usual one for the event. */
  lead?: string;
  /** What the reader has to do, when it is not the usual. */
  todo?: string;
  tone?: Tone;
  /** What stands in the small table, besides the deployment and the tenant. */
  facts?: [string, string][];
  /** The target is Production. Left out: worked out from the stage. */
  production?: boolean;
  /** Full names, by user name in small letters. */
  names?: Record<string, string>;
  attention?: Message['attention'];
  /** The sentence at the top says the tenant already. */
  brief?: boolean;
  detailsTitle?: string;
  /** Email, Slack and Teams leave it out: another message says the same moments later. A webhook still gets it. */
  machineOnly?: boolean;
  /** Link to the Deployments page instead of the deployment (drift and digest messages). */
  home?: boolean;
}

/**
 * The web version's address, when other people can open it: empty when unset, not http(s), or this computer's
 * own address (localhost), which would only open on the computer that sent the message.
 */
export function webAddress(policy: Policy, env: NodeJS.ProcessEnv = process.env): string {
  // On the team server the address people use is known already (WEBSITE_URL), so links work without a setting.
  const u = String(policy.app_url || (env.ISCDM_WEB === '1' ? env.WEBSITE_URL : '') || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host) || host === '0.0.0.0') return '';
  } catch {
    return '';
  }
  return u;
}

export interface Link {
  label: string;
  url: string;
}

const LINK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/**
 * What an "Open in the app" link asks to show: a deployment by id, or the Deployments page. Accepts
 * iscdm://deployment?id=<id>, iscdm://deployments and the query part of the app's own address (id=<id> or home=1).
 * Anything else is refused (null). A link only chooses a page.
 */
export function openTarget(input: string): { id?: string; home?: boolean } | null {
  const raw = String(input ?? '').trim();
  if (raw.length > 300) return null;
  let query = raw;
  const scheme = /^iscdm:\/\/([a-z-]+)\/?(?:\?(.*))?$/i.exec(raw);
  if (scheme) {
    const what = scheme[1].toLowerCase();
    if (what === 'deployments') return { home: true };
    if (what !== 'deployment') return null;
    query = scheme[2] ?? '';
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return null;
  }
  const q = new URLSearchParams(query.replace(/^\?/, ''));
  if (q.get('home') === '1' && !q.get('id')) return { home: true };
  const id = q.get('id') ?? '';
  return LINK_ID.test(id) ? { id } : null;
}

/**
 * Links to a deployment (or to the Deployments page without a runId) for messages:
 *  - "Open in the app": the link page when one is set (it asks an open app first, then starts a closed one with
 *    an iscdm:// link), otherwise the open app's own address on this computer. Teams and other chat apps open
 *    web links but not iscdm:// links, so the message never carries an iscdm:// link itself.
 *  - "Open in the browser": the web version, when it has an address other people can reach.
 * The deployment id goes after # in the link page's address, so it isn't sent to the page's host.
 */
export function linksFor(policy: Policy, runId?: string, env: NodeJS.ProcessEnv = process.env): Link[] {
  const out: Link[] = [];
  const l = policy.links ?? { desktop: false, port: 0, page: '' };
  // The team server has no desktop app to open: a link to this computer's own address would open nothing, or
  // another copy of the app that doesn't have the deployment.
  if (l.desktop && l.port > 0 && env.ISCDM_WEB !== '1') {
    const page = String(l.page ?? '').trim();
    const target = runId ? `id=${encodeURIComponent(runId)}` : 'home=1';
    out.push({
      label: 'Open in the app',
      url: page ? `${page.replace(/#.*$/, '')}#${target}&port=${l.port}` : `http://127.0.0.1:${l.port}/open?${target}`,
    });
  }
  const web = webAddress(policy, env);
  if (web) out.push({ label: 'Open in the browser', url: runId ? `${web}/#/deployment?id=${encodeURIComponent(runId)}` : `${web}/#/deployments` });
  return out;
}

export function configuredChannels(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  if (env.SMTP_HOST || env.ISCDM_EMAIL_TRANSPORT === 'json') out.push('Email');
  if (env.SLACK_WEBHOOK_URL) out.push('Slack');
  if (env.TEAMS_WEBHOOK_URL) out.push('Microsoft Teams');
  if (env.WEBHOOK_URL) out.push('Webhook');
  return out;
}

async function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<void> {
  const r = await web(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered HTTP ${r.status}`);
}

/** Emails sent with ISCDM_EMAIL_TRANSPORT=json (tests and dry runs) are kept here. */
export const sentEmails: any[] = [];

async function sendEmail(to: string[], subject: string, text: string, html: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (!to.length) throw new Error('nobody to send to. Add addresses under Settings, Notifications, or name an approver group whose members have an email address.');
  const transport = env.ISCDM_EMAIL_TRANSPORT === 'json'
    ? nodemailer.createTransport({ jsonTransport: true })
    : nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT ?? 587),
        secure: env.SMTP_SECURE === 'true',
        auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
        connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000,
      });
  const info = await transport.sendMail({ from: env.SMTP_FROM || 'ISC Deployment Manager <no-reply@localhost>', to, subject, text, html });
  if (env.ISCDM_EMAIL_TRANSPORT === 'json') sentEmails.push(JSON.parse(String((info as any).message)));
}

export interface NotifyResult {
  channel: string;
  ok: boolean;
  /** The addresses an email went to. */
  to?: string[];
  error?: string;
}

/** Slack reads < > & as its own marks. */
const slack = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function notify(policy: Policy, ctx: NoticeContext, client: IscClient | null, env: NodeJS.ProcessEnv = process.env): Promise<NotifyResult[]> {
  // A token that ends is always told: nothing works afterwards.
  if (ctx.event !== 'credential_ends' && !ctx.alarm && !policy.notifications.events.includes(ctx.event)) return [];
  const zone = companyZone(policy.notifications.time_zone, sharedDir() ?? '');
  const m = messageOf({ ...ctx, production: ctx.production ?? (!!ctx.runId && !!ctx.target && isProduction(policy, { stage: ctx.stage, target: ctx.target })) }, (t) => inZone(t, zone));
  const title = m.subject;
  const links = linksFor(policy, ctx.home || !ctx.runId ? undefined : ctx.runId, env);
  const tasks: [string, () => Promise<void | string[]>][] = [];

  const people = !ctx.machineOnly;
  if (people && (env.SMTP_HOST || env.ISCDM_EMAIL_TRANSPORT === 'json')) {
    tasks.push(['Email', async () => {
      const to = new Set(policy.notifications.email.to);
      if ((ctx.event === 'planned' || ctx.event === 'digest') && policy.notifications.email.approver_group) (await approverEmails(ctx.askedOf ? { ...policy, roles: { ...policy.roles, approvers: ctx.askedOf } } : policy, client)).forEach((e) => to.add(e));
      if ((ctx.alarm || ctx.tellAsked) && ctx.askedOf) (await approverEmails({ ...policy, roles: { ...policy.roles, approvers: ctx.askedOf } }, client).catch(() => [])).forEach((e) => to.add(e));
      if (ctx.alarm) (await adminEmails(policy, client).catch(() => [])).forEach((e) => to.add(e));
      if (ctx.requester && ctx.event !== 'planned' && policy.notifications.email.requester !== false) for (const e of await emailOf(ctx.requester, client)) to.add(e);
      await sendEmail([...to], title, asText(m, links), asHtml(m, links), env);
      return [...to];
    }]);
  }
  if (people && env.SLACK_WEBHOOK_URL) {
    tasks.push(['Slack', () => post(env.SLACK_WEBHOOK_URL!, {
      text: title,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: `${m.production ? '*PRODUCTION*\n' : ''}*${slack(m.label)}*\n${slack(m.lead)}\n*What to do:* ${slack(m.next)}`.slice(0, 2900) } },
        ...(m.attention?.length ? [{ type: 'section', text: { type: 'mrkdwn', text: `*Needs attention*\n${m.attention.slice(0, 15).map((a) => `- *${slack(a.kind)}:* ${slack(a.text)}\n  ${[...(a.checked ? [a.checked] : []), ...answerTo(a)].map(slack).join('\n  ')}`).join('\n')}`.slice(0, 2900) } }] : []),
        ...(m.facts.length ? [{ type: 'section', fields: m.facts.slice(0, 10).map(([k, v]) => ({ type: 'mrkdwn', text: `*${slack(k)}*\n${slack(v)}`.slice(0, 1900) })) }] : []),
        ...(m.lines.length ? [{ type: 'section', text: { type: 'mrkdwn', text: `*${slack(m.linesTitle)}*\n${m.lines.map((l) => `- ${slack(l)}`).join('\n')}`.slice(0, 2900) } }] : []),
        ...(links.length ? [{ type: 'actions', elements: links.map((l) => ({ type: 'button', text: { type: 'plain_text', text: l.label }, url: l.url })) }] : []),
      ],
    })]);
  }
  if (people && env.TEAMS_WEBHOOK_URL) {
    tasks.push(['Microsoft Teams', () => post(env.TEAMS_WEBHOOK_URL!, {
      type: 'message',
      attachments: [{
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            ...(m.production ? [{ type: 'TextBlock', text: 'PRODUCTION', weight: 'Bolder', color: 'Attention', wrap: true }] : []),
            { type: 'TextBlock', text: m.label, weight: 'Bolder', color: { todo: 'Warning', good: 'Good', bad: 'Attention', plain: 'Default' }[m.tone], wrap: true },
            { type: 'TextBlock', text: m.lead, weight: 'Bolder', size: 'Medium', wrap: true, spacing: 'Small' },
            { type: 'TextBlock', text: `**What to do:** ${m.next}`, wrap: true, spacing: 'Small' },
            ...(m.attention?.length ? [{ type: 'TextBlock', text: 'Needs attention', weight: 'Bolder', color: 'Warning', wrap: true }, ...m.attention.slice(0, 15).map((a) => ({ type: 'TextBlock', text: `- ${[`**${a.kind}:** ${a.text}`, ...(a.checked ? [a.checked] : []), ...answerTo(a)].join('\n\n')}`, wrap: true, spacing: 'Small' }))] : []),
            ...(m.facts.length ? [{ type: 'FactSet', facts: m.facts.map(([k, v]) => ({ title: k, value: v.replace(/\n/g, '; ') })) }] : []),
            ...(m.lines.length ? [{ type: 'TextBlock', text: m.linesTitle, weight: 'Bolder', wrap: true }, ...m.lines.map((l) => ({ type: 'TextBlock', text: `- ${l.replace(/\n/g, '\n\n')}`, wrap: true, spacing: 'Small' }))] : []),
          ],
          actions: links.map((l) => ({ type: 'Action.OpenUrl', title: l.label, url: l.url })),
        },
      }],
    })]);
  }
  if (env.WEBHOOK_URL) {
    tasks.push(['Webhook', () => {
      const body = { ...ctx, changeTitle: ctx.title, title, link: links[links.length - 1]?.url ?? '', links, at: new Date().toISOString() };
      const sig = env.WEBHOOK_SECRET ? createHmac('sha256', env.WEBHOOK_SECRET).update(JSON.stringify(body)).digest('hex') : '';
      return post(env.WEBHOOK_URL!, body, sig ? { 'X-ISCDM-Signature': `sha256=${sig}` } : {});
    }]);
  }
  const results: NotifyResult[] = [];
  for (const [channel, run] of tasks) {
    try {
      const to = await run();
      results.push({ channel, ok: true, ...(to?.length ? { to } : {}) });
    } catch (e) {
      results.push({ channel, ok: false, error: (e as Error).message });
    }
  }
  return results;
}

// ------------------------------------------------------------------------------------------ tickets

export interface TicketStatus {
  system: string;
  found: boolean;
  approved: boolean;
  status: string;
  url?: string;
}

function snAuth(env: NodeJS.ProcessEnv): Record<string, string> {
  if (env.SN_TOKEN) return { Authorization: `Bearer ${env.SN_TOKEN}` };
  return { Authorization: `Basic ${Buffer.from(`${env.SN_USER}:${env.SN_PASSWORD}`).toString('base64')}` };
}

function jiraAuth(env: NodeJS.ProcessEnv): Record<string, string> {
  if (env.JIRA_PAT) return { Authorization: `Bearer ${env.JIRA_PAT}` };
  return { Authorization: `Basic ${Buffer.from(`${env.JIRA_USER}:${env.JIRA_TOKEN}`).toString('base64')}` };
}

async function getJson(url: string, headers: Record<string, string>): Promise<any> {
  const r = await web(url, { headers: { Accept: 'application/json', ...headers } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${new URL(url).host} answered HTTP ${r.status}`);
  return r.json();
}

export function ticketSystemReady(policy: Policy, env: NodeJS.ProcessEnv = process.env): boolean {
  if (policy.ticket.system === 'servicenow') return !!env.SN_INSTANCE && !!(env.SN_TOKEN || (env.SN_USER && env.SN_PASSWORD));
  if (policy.ticket.system === 'jira') return !!env.JIRA_BASE_URL && !!(env.JIRA_PAT || (env.JIRA_USER && env.JIRA_TOKEN));
  return false;
}

export async function ticketStatus(policy: Policy, ticket: string, env: NodeJS.ProcessEnv = process.env): Promise<TicketStatus | null> {
  const sys = policy.ticket.system;
  if (sys === 'none' || !ticket) return null;
  if (!ticketSystemReady(policy, env)) throw new Error(`Ticket system ${sys} is selected in the policy but its connection settings are missing.`);
  if (sys === 'servicenow') {
    const base = env.SN_INSTANCE!.replace(/\/+$/, '');
    const q = new URLSearchParams({ sysparm_query: `number=${ticket}`, sysparm_fields: 'sys_id,number,approval,state', sysparm_limit: '1' });
    const body = await getJson(`${base}/api/now/table/change_request?${q}`, snAuth(env));
    const rec = body?.result?.[0];
    if (!rec) return { system: 'ServiceNow', found: false, approved: false, status: 'not found' };
    const approved = (policy.ticket.approved_values.length ? policy.ticket.approved_values : ['approved'])
      .some((v) => v.toLowerCase() === String(rec.approval).toLowerCase());
    return { system: 'ServiceNow', found: true, approved, status: String(rec.approval), url: `${base}/change_request.do?sys_id=${rec.sys_id}` };
  }
  const base = env.JIRA_BASE_URL!.replace(/\/+$/, '');
  const issue = await getJson(`${base}/rest/api/2/issue/${encodeURIComponent(ticket)}?fields=status`, jiraAuth(env));
  if (!issue) return { system: 'Jira', found: false, approved: false, status: 'not found' };
  const name = String(issue.fields?.status?.name ?? '');
  const approved = (policy.ticket.approved_values.length ? policy.ticket.approved_values : ['Approved'])
    .some((v) => v.toLowerCase() === name.toLowerCase());
  return { system: 'Jira', found: true, approved, status: name, url: `${base}/browse/${encodeURIComponent(ticket)}` };
}

/** Adds a note to the change ticket. True when one was posted, false when updates are off or nothing is connected. */
export async function postTicketUpdate(policy: Policy, ticket: string, text: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const sys = policy.ticket.system;
  if (sys === 'none' || !ticket || !policy.ticket.post_updates || !ticketSystemReady(policy, env)) return false;
  if (sys === 'servicenow') {
    const base = env.SN_INSTANCE!.replace(/\/+$/, '');
    const q = new URLSearchParams({ sysparm_query: `number=${ticket}`, sysparm_fields: 'sys_id', sysparm_limit: '1' });
    const rec = (await getJson(`${base}/api/now/table/change_request?${q}`, snAuth(env)))?.result?.[0];
    if (!rec) throw new Error(`ServiceNow change ${ticket} not found`);
    const r = await web(`${base}/api/now/table/change_request/${rec.sys_id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...snAuth(env) },
      body: JSON.stringify({ work_notes: text }),
    });
    if (!r.ok) throw new Error(`ServiceNow answered HTTP ${r.status}`);
    return true;
  }
  const base = env.JIRA_BASE_URL!.replace(/\/+$/, '');
  const r = await web(`${base}/rest/api/2/issue/${encodeURIComponent(ticket)}/comment`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...jiraAuth(env) },
    body: JSON.stringify({ body: text }),
  });
  if (!r.ok) throw new Error(`Jira answered HTTP ${r.status}`);
  return true;
}

async function changeOf(ticket: string, env: NodeJS.ProcessEnv): Promise<{ base: string; id: string }> {
  const base = env.SN_INSTANCE!.replace(/\/+$/, '');
  const q = new URLSearchParams({ sysparm_query: `number=${ticket}`, sysparm_fields: 'sys_id', sysparm_limit: '1' });
  const rec = (await getJson(`${base}/api/now/table/change_request?${q}`, snAuth(env)))?.result?.[0];
  if (!rec) throw new Error(`ServiceNow change ${ticket} not found`);
  return { base, id: String(rec.sys_id) };
}

/** Puts a file on the change ticket. False when that is off or nothing is connected. */
export async function attachToTicket(policy: Policy, ticket: string, name: string, data: Buffer, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const sys = policy.ticket.system;
  if (sys === 'none' || !ticket || !policy.ticket.attach_evidence || !ticketSystemReady(policy, env)) return false;
  if (sys === 'servicenow') {
    const { base, id } = await changeOf(ticket, env);
    const q = new URLSearchParams({ table_name: 'change_request', table_sys_id: id, file_name: name });
    const r = await web(`${base}/api/now/attachment/file?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/zip', Accept: 'application/json', ...snAuth(env) }, body: data });
    if (!r.ok) throw new Error(`ServiceNow answered HTTP ${r.status}`);
    return true;
  }
  const base = env.JIRA_BASE_URL!.replace(/\/+$/, '');
  const form = multipart('file', name, data, {}, 'application/zip');
  const r = await web(`${base}/rest/api/2/issue/${encodeURIComponent(ticket)}/attachments`, { method: 'POST', headers: { ...form.headers, 'X-Atlassian-Token': 'no-check', Accept: 'application/json', ...jiraAuth(env) }, body: form.data });
  if (!r.ok) throw new Error(`Jira answered HTTP ${r.status}`);
  return true;
}

/** ServiceNow keeps its states as numbers. The words people use for the last ones. */
const SN_STATES: Record<string, string> = { review: '0', closed: '3', canceled: '4', cancelled: '4' };

/** Moves the ticket to the state Settings name. Returns that state, or null when it stays open. */
export async function closeTicket(policy: Policy, ticket: string, note: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const sys = policy.ticket.system, to = (policy.ticket.close_as ?? '').trim();
  if (sys === 'none' || !ticket || !to || !ticketSystemReady(policy, env)) return null;
  const json = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (sys === 'servicenow') {
    const { base, id } = await changeOf(ticket, env);
    const state = SN_STATES[to.toLowerCase()] ?? to;
    const r = await web(`${base}/api/now/table/change_request/${id}`, { method: 'PATCH', headers: { ...json, ...snAuth(env) }, body: JSON.stringify({ state, ...(state === '3' ? { close_code: 'successful', close_notes: note } : {}) }) });
    if (!r.ok) throw new Error(`ServiceNow answered HTTP ${r.status}`);
    // It can answer 200 and leave the state, when the change isn't as far as that yet.
    const now = ((await r.json().catch(() => null)) as any)?.result?.state;
    if (now !== undefined && String(now?.value ?? now) !== state) throw new Error(`ServiceNow left the change in state ${String(now?.display_value ?? now?.value ?? now)}: a change goes through its states in order`);
    return to;
  }
  const base = env.JIRA_BASE_URL!.replace(/\/+$/, '');
  const url = `${base}/rest/api/2/issue/${encodeURIComponent(ticket)}/transitions`;
  const list = ((await getJson(url, jiraAuth(env)))?.transitions ?? []) as { id: string; name: string; to?: { name?: string } }[];
  const t = list.find((x) => [x.name, x.to?.name].some((n) => String(n ?? '').toLowerCase() === to.toLowerCase()));
  if (!t) throw new Error(`Jira has no step "${to}" from where ${ticket} is now${list.length ? ` (there are: ${list.map((x) => x.name).join(', ')})` : ''}`);
  const r = await web(url, { method: 'POST', headers: { ...json, ...jiraAuth(env) }, body: JSON.stringify({ transition: { id: t.id } }) });
  if (!r.ok) throw new Error(`Jira answered HTTP ${r.status}`);
  return to;
}
