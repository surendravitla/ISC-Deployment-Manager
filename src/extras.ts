/**
 * Settings added with the wider object coverage: feature switches, values per tenant, objects never deployed to
 * a tenant, where secrets for new objects come from, Git export, the network address check, owner matching and
 * deletions. Every feature starts switched off.
 */

import { NAMEABLE, NameRule } from './names';
import { SOURCE_PARTS, SourceKeeps } from './sourcekeeps';
import { checkFolder, checkRef } from './gitsource';
import type { PipelinePerson } from './pipelinerecords';
import { loadRules } from './platform';

/** A switchable feature. */
export interface FeatureInfo { id: string; label: string; detail: string }

export const FEATURES: FeatureInfo[] = [
  { id: 'source_route', label: 'Sources: partial updates and secret checks', detail: 'Only the fields of a source that changed are sent, never its passwords, and the app checks afterwards that no password was lost.' },
  { id: 'source_details', label: 'Source schedules, attribute sync and native change detection', detail: 'Compared and deployed through their own calls.' },
  { id: 'identity_attributes', label: 'Missing identity attributes come with their identity profile', detail: "An identity attribute that a profile fills and the target lacks is added to the target's own. The others stay as they are." },
  { id: 'machine_classification', label: 'Machine accounts', detail: "A source's machine classification, account subtypes and account mappings, only where the tenant has machine identity." },
  { id: 'connector_files', label: 'Connector files', detail: 'Files a source needs (for example JDBC drivers), attached by hand or kept in Git, uploaded when new or changed.' },
  { id: 'custom_connectors', label: 'Custom SaaS connectors', detail: 'A connector as its source code, which the app builds, or as a finished .zip: attached by hand or kept in Git, uploaded as a new version.' },
  { id: 'workflow_route', label: 'Workflows: switch off, keep secrets, restore', detail: "A workflow that is on is switched off while it is updated, then on again. The secrets it uses in the target stay as they are." },
  { id: 'workflow_launchers', label: 'Interactive workflow launchers', detail: 'A new interactive workflow gets its launcher, switched off.' },
  { id: 'workflow_parameters', label: 'Workflow parameters by name', detail: 'Parameter storage references are found by name in the target.' },
  { id: 'trigger_subscriptions', label: 'Event trigger subscriptions', detail: 'Partial updates only, secrets never sent, read back after every write.' },
  { id: 'service_desk', label: 'Service desk integrations', detail: 'Created with secrets passed through, updated with partial updates only.' },
  { id: 'org_settings', label: 'Session, lockout, password and public identity settings', detail: 'Tenant-wide settings, field by field.' },
  { id: 'org_network', label: 'Network allow list', detail: 'Refused unless the address in Settings stays allowed. Always high risk.' },
  { id: 'org_sign_in', label: 'Sign-in provider (single sign-on)', detail: "Switched on or off, and whether people may go around it. The identity provider's addresses, certificate and names always stay the target's own. Needs a typed acknowledgement. Always high risk." },
  { id: 'branding', label: 'Branding', detail: 'Colours, names and texts. A logo is uploaded when one is kept in Git for the tenant; otherwise it stays as it is.' },
  { id: 'access_request_settings', label: 'Access request settings', detail: 'Tenant-wide access request settings.' },
  { id: 'password_instructions', label: 'Password instructions', detail: 'Custom texts on the password pages.' },
  { id: 'notification_templates', label: 'Notification templates (direct)', detail: 'Deployed through their own API instead of Configuration Hub.' },
  { id: 'password_policies', label: 'Password policies (direct)', detail: 'Deployed through their own API instead of Configuration Hub.' },
  { id: 'applications', label: 'Applications', detail: 'The applications of the Request Center, with their owner, source and access profiles. SailPoint calls this API experimental.' },
  { id: 'deletes', label: 'Delete in the target', detail: 'Planned deletes of transforms, connector rules, workflows, forms, notification templates and password instructions.' },
  { id: 'retire', label: 'Retire sources, roles and profiles', detail: 'Planned deletes of sources, access profiles, roles, identity profiles, lifecycle states, governance groups, SoD and password policies, event triggers, service desk integrations, brandings and applications. The plan counts who and what is affected and stops while something still uses the object. A rollback creates the object again, but not its accounts, entitlements, passwords or who had it.' },
  { id: 'tenant_values', label: 'Values per tenant', detail: 'For what differs between tenants, such as a host name or an email address: you give the value for each tenant and the deploy fills in the right one.' },
  { id: 'object_names', label: 'Names per tenant', detail: 'For objects that have another name in the target, such as Workday-NonProd and Workday-Prod. Everything that names them follows, and what was deployed once is known by its id.' },
  { id: 'rename_objects', label: 'Rename an object in a tenant', detail: 'Gives one object of a tenant another name, with every text there that still has the old one, as a deployment with its approval and rollback.' },
  { id: 'git_export', label: 'Export to Git', detail: 'Writes files to a folder and can push a new branch.' },
  { id: 'git_deploy', label: 'Deploy from Git', detail: 'A deployment takes its objects from one commit of the Git repository instead of the sandbox.' },
  { id: 'pipeline_records', label: 'Pipeline deployments in the app', detail: 'Deployments made by GitHub, GitLab, Azure DevOps or Jenkins are listed here too, with their plan, approvals and evidence. Where you choose it, they are also approved here.' },
  { id: 'secret_replace', label: 'Replace secrets already set in the target', detail: 'When the author asks for it, a source\'s secrets are replaced with the ones the deploy is given. A rollback can\'t put the old ones back.' },
  { id: 'credential_replace', label: 'Replace a credential', detail: 'Finds every workflow, source and parameter of a tenant that uses one token or password, and replaces it everywhere after an approval. Workflow steps are moved to Parameter Storage.' },
  { id: 'owner_choice', label: 'Choose owners in the target', detail: "When the owner of an object doesn't exist in the target, choose someone who does. The choice can be remembered." },
  { id: 'owner_alias', label: 'Owners matched by alias, email or employee number', detail: 'Owners are found by their alias instead of their name, and otherwise by their email address or employee number. The plan is blocked when several people match.' },
  { id: 'entitlement_values', label: 'Entitlements matched by source, attribute and value', detail: 'Instead of by name only.' },
  { id: 'deprecation_notes', label: 'Deprecation notes on the plan', detail: 'Lists workflow steps and scripts that use something SailPoint is retiring, and retired calls the app made itself. Information only; never stops a deployment.' },
  { id: 'safety_check', label: 'Secret safety check', detail: 'An admin checks, on the sandbox, which secret fields survive the writes of this app for one source type.' },
];

export interface TenantValue {
  /** Placeholder name, letters, digits and underscores (written as %%NAME%% in Git exports). */
  name: string;
  /** Where it applies: object types or single objects as TYPE::name (empty = all) and an optional path such as $.connectorAttributes.host. */
  types: string[];
  path: string;
  /** Also replace it inside longer text, such as the host in an address. */
  inside?: boolean;
  /** Replace whatever stands at the path, so the sandbox's value needn't be known. */
  any?: boolean;
  /** Value per tenant or stage name ("Sandbox" for the sandbox). */
  values: Record<string, string>;
}

export interface NeverDeploy { key: string; tenants: string[] }

/** Where a secret for a new object comes from at deploy: the name of an environment variable (never its value). */
export interface SecretEnv { key: string; field: string; tenant: string; env: string }

export const DEPLOY_FROM = ['either', 'sandbox', 'git', 'pipeline'] as const;
export type DeployFrom = (typeof DEPLOY_FROM)[number];

export interface GitSettings {
  folder: string;
  push: boolean;
  branch: string;
  pull_request: boolean;
  /** Deploy from Git, and pushes to the repository in Connections: the branch offered first, and where the files are in it. */
  read_branch: string;
  subfolder: string;
  /** Where deployments may come from, so one tenant isn't changed from two places. */
  deploy_from: DeployFrom;
  /** Objects (TYPE::name) an export to Git always leaves out. */
  never_export: string[];
  /** Hours between copies of the whole configuration into Git, each tenant on a branch of its own (0: none). */
  copy_every_hours: number;
  /** Which tenants: "sandbox", and stages by their name. */
  copy_of: string[];
}

export interface Extras {
  features: Record<string, boolean>;
  tenant_values: TenantValue[];
  /** Objects that go by another name in a tenant or stage; see names.ts. */
  object_names: NameRule[];
  /** Answers about names that hold for every deployment, by the id of the question: for pipelines, which have no page to ask on. */
  name_answers: Record<string, 'yes' | 'no'>;
  /** For pipelines: the codes of plans whose technical points the developer has checked. The plan says its code. */
  points_checked: string[];
  never_deploy: NeverDeploy[];
  secret_env: SecretEnv[];
  /** Per stage: a new object without a value or password of its own there stops the plan, or is only said. Not listed: the last stage blocks. */
  missing_values: Record<string, 'block' | 'warn'>;
  /** Words teams use in file names and Excel headings, and the stage each means ("uat": "QA"). Empty: left out. */
  tenant_names: Record<string, string>;
  git: GitSettings;
  /** This computer's or server's public address, as SailPoint sees it, for the network allow list check. */
  network_address: string;
  owner_match: 'name' | 'alias';
  /** Connector files need their own approval (on by default). */
  connector_file_approval: boolean;
  /** Tenant setting fields never copied, per setting (adds to the rules file's list). */
  never_copy: Record<string, string[]>;
  /** Parts of a source the target keeps as it has them; `sources` limits it to those by name (none: every source). */
  source_keeps: SourceKeeps;
  /** People whose name in a pipeline isn't their SailPoint user name or email address. */
  pipeline_people: PipelinePerson[];
}

export const DEFAULT_EXTRAS: Extras = {
  features: Object.fromEntries(FEATURES.map((f) => [f.id, false])),
  tenant_values: [],
  object_names: [],
  name_answers: {},
  points_checked: [],
  never_deploy: [],
  secret_env: [],
  missing_values: {},
  tenant_names: {},
  git: { folder: '', push: false, branch: 'export/{date}', pull_request: true, read_branch: 'main', subfolder: 'config', deploy_from: 'either', never_export: [], copy_every_hours: 0, copy_of: ['sandbox'] },
  network_address: '',
  owner_match: 'name',
  connector_file_approval: true,
  never_copy: {},
  source_keeps: { parts: [], sources: [] },
  pipeline_people: [],
};

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const ENV = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Reads and checks the extras from a policy file's raw JSON. Returns the cleaned value and any problems. */
export function validateExtras(raw: unknown): { extras: Extras; problems: string[] } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const problems: string[] = [];
  const features: Record<string, boolean> = {};
  for (const f of FEATURES) features[f.id] = r.features?.[f.id] === true;

  const tenant_values: TenantValue[] = [];
  const seen = new Set<string>();
  for (const [i, v] of (Array.isArray(r.tenant_values) ? r.tenant_values : []).entries()) {
    const name = String(v?.name ?? '').trim().toUpperCase();
    if (!NAME.test(name)) { problems.push(`Value ${i + 1}: the placeholder name must be letters, digits and underscores, starting with a letter.`); continue; }
    if (seen.has(name)) { problems.push(`Value ${name} is listed twice.`); continue; }
    seen.add(name);
    const path = String(v?.path ?? '').trim();
    if (path && !/^\$(\.\.?[A-Za-z0-9_-]+|\[\*\]|\[\d+\]|\['[^'\]]+'\])+$/.test(path)) problems.push(`Value ${name}: "${path}" isn't a path the app understands (for example $.connectorAttributes.host or $..host).`);
    const values: Record<string, string> = {};
    for (const [t, x] of Object.entries((v?.values ?? {}) as Record<string, unknown>)) if (String(x ?? '') !== '') values[String(t)] = String(x);
    if (v?.inside === true && (values.Sandbox ?? '').length <= 3 && values.Sandbox) problems.push(`Value ${name}: "${values.Sandbox}" is too short to be replaced inside longer text; it would be found almost anywhere.`);
    tenant_values.push({ name, types: strList(v?.types).map((t) => (t.includes('::') ? `${t.split('::')[0].toUpperCase()}::${t.split('::').slice(1).join('::')}` : t.toUpperCase())), path, values, ...(v?.inside === true ? { inside: true } : {}), ...(v?.any === true ? { any: true } : {}) });
    if (v?.any === true && !path) problems.push(`Value ${name}: to replace whatever the sandbox has, give the path it stands at.`);
  }

  const object_names: NameRule[] = [], ruled = new Set<string>();
  for (const [i, v] of (Array.isArray(r.object_names) ? r.object_names : []).entries()) {
    const type = String(v?.type ?? '').trim().toUpperCase(), from = String(v?.from ?? '').trim(), names: Record<string, string> = {}, what = `Name ${i + 1}${from ? ` (${from})` : ''}`;
    for (const [t, x] of Object.entries((v?.names ?? {}) as Record<string, unknown>)) if (String(x ?? '').trim()) names[String(t)] = String(x).trim();
    if (!from) { problems.push(`${what}: enter the name in the sandbox.`); continue; }
    if (type === 'RULE') problems.push(`${what}: a cloud rule keeps its name. With another name it is a new rule, and SailPoint has to review it again.`);
    else if (type && !NAMEABLE.has(type)) problems.push(`${what}: objects of the kind ${type} have no name of their own.`);
    const stars = (x: string) => x.split('*').length - 1;
    if (stars(from) > 1) problems.push(`${what}: use one * at most.`);
    if (from === '*') problems.push(`${what}: * alone stands for every object. Put a part of the name beside it.`);
    for (const x of Object.values(names)) if (stars(x) !== stars(from)) problems.push(stars(from) ? `${what}: "${x}" needs a * too. It stands for the part of the name that stays.` : `${what}: "${x}" has a *, and the name in the sandbox has none.`);
    const sig = `${type}|${from.toLowerCase()}`;
    if (ruled.has(sig)) { problems.push(`${what} is listed twice.`); continue; }
    ruled.add(sig);
    object_names.push({ type, from, names });
  }

  const never_deploy = (Array.isArray(r.never_deploy) ? r.never_deploy : [])
    .map((x: any) => ({ key: String(x?.key ?? '').trim(), tenants: strList(x?.tenants) }))
    .filter((x: NeverDeploy) => x.key);
  for (const x of never_deploy) if (!/^[A-Z_]+::.+/.test(x.key)) problems.push(`Never deploy: "${x.key}" should be TYPE::name, for example WORKFLOW::Sandbox Data Reset.`);

  const secret_env: SecretEnv[] = [];
  for (const x of Array.isArray(r.secret_env) ? r.secret_env : []) {
    const e = { key: String(x?.key ?? '').trim(), field: String(x?.field ?? '').trim(), tenant: String(x?.tenant ?? '').trim(), env: String(x?.env ?? '').trim() };
    if (!e.key || !e.field || !e.tenant || !e.env) continue;
    if (!ENV.test(e.env)) { problems.push(`Secret for ${e.key} ${e.field}: "${e.env}" isn't an environment variable name. Only the variable's name is kept here, never the secret.`); continue; }
    secret_env.push(e);
  }

  const missing_values: Extras['missing_values'] = {};
  for (const [t, m] of Object.entries((r.missing_values ?? {}) as Record<string, unknown>)) if (m === 'block' || m === 'warn') missing_values[t] = m;
  const tenant_names: Record<string, string> = {};
  for (const [w, t] of Object.entries((r.tenant_names ?? {}) as Record<string, unknown>)) if (w.trim() && typeof t === 'string') tenant_names[w.trim().slice(0, 60)] = t.trim();

  const g = r.git ?? {};
  const git: GitSettings = {
    folder: String(g.folder ?? '').trim(),
    push: g.push === true,
    branch: String(g.branch ?? DEFAULT_EXTRAS.git.branch).trim() || DEFAULT_EXTRAS.git.branch,
    pull_request: g.pull_request !== false,
    read_branch: String(g.read_branch ?? 'main').trim() || 'main',
    subfolder: String(g.subfolder ?? 'config').trim().replace(/^\/+|\/+$/g, ''),
    deploy_from: DEPLOY_FROM.includes(g.deploy_from) ? g.deploy_from : 'either',
    never_export: strList(g.never_export),
    copy_every_hours: Math.min(168, Math.max(0, Math.floor(Number(g.copy_every_hours) || 0))),
    copy_of: g.copy_of === undefined ? ['sandbox'] : strList(g.copy_of),
  };
  for (const k of git.never_export) if (!/^[A-Z_]+::.+/.test(k)) problems.push(`Never export: "${k}" should be TYPE::name, for example WORKFLOW::Sandbox Data Reset.`);
  if (git.copy_every_hours && (!features.git_export || !git.push)) problems.push('Git: a copy at set times needs "Export to Git" under Features and "Push after exporting".');
  if (git.copy_every_hours && !git.copy_of.length) problems.push('Git: choose which tenants to keep a copy of.');
  if (git.deploy_from === 'git' && features.git_deploy !== true) problems.push('Git: to deploy only from Git, switch on "Deploy from Git" under Features first.');
  try { checkRef(git.read_branch); checkFolder(git.subfolder); } catch (e) { problems.push(`Git: ${(e as Error).message}`); }
  if (/^(main|master|trunk|develop)$/i.test(git.branch)) problems.push('Git: the export branch must be a new branch, not the default one.');

  const network_address = String(r.network_address ?? '').trim();
  if (network_address && !isIp(network_address)) problems.push(`Network address "${network_address}" isn't an IP address.`);
  const never_copy: Record<string, string[]> = {};
  for (const [k, v] of Object.entries((r.never_copy ?? {}) as Record<string, unknown>)) never_copy[k] = strList(v);
  const source_keeps: SourceKeeps = { parts: strList(r.source_keeps?.parts), sources: strList(r.source_keeps?.sources) };
  for (const id of source_keeps.parts) if (!SOURCE_PARTS.some((p) => p.id === id)) problems.push(`Parts of a source: "${id}" isn't one of them.`);
  source_keeps.parts = source_keeps.parts.filter((id) => SOURCE_PARTS.some((p) => p.id === id));
  return {
    extras: {
      features, tenant_values, object_names, name_answers: Object.fromEntries(Object.entries((r.name_answers ?? {}) as Record<string, unknown>).filter(([, x]) => x === 'yes' || x === 'no')) as Record<string, 'yes' | 'no'>,
      points_checked: (Array.isArray(r.points_checked) ? r.points_checked : []).filter((x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{10}$/.test(x)).slice(0, 500), never_deploy, secret_env, missing_values, tenant_names, git, network_address,
      owner_match: r.owner_match === 'alias' ? 'alias' : 'name',
      connector_file_approval: r.connector_file_approval !== false,
      never_copy, source_keeps,
      pipeline_people: (Array.isArray(r.pipeline_people) ? r.pipeline_people : [])
        .map((x: any) => ({ pipeline: String(x?.pipeline ?? '').trim().slice(0, 200), person: String(x?.person ?? '').trim().slice(0, 200) }))
        .filter((x: PipelinePerson) => x.pipeline && x.person),
    },
    problems,
  };
}

export function featureOn(x: Extras | undefined, id: string): boolean {
  return !!x?.features?.[id];
}

export function featureInfo(id: string): FeatureInfo | undefined {
  return FEATURES.find((f) => f.id === id);
}

/** True in a pipeline or on the command line, where nobody has a Settings page: the rules are in policy.json. */
let byFile = false;
export const rulesAreAFile = (yes: boolean): void => { byFile = yes; };

/** The sentence shown when a plan needs a feature that is switched off. */
export function featureOffText(id: string): string {
  const f = featureList().find((x) => x.id === id);
  return `${f?.label ?? id} is switched off. ${byFile ? `Switch it on in policy.json, under "extras", "features": "${id}": true.` : 'An admin can switch it on under Settings, Features.'}`;
}

function strList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  return [];
}

export function isIp(s: string): boolean {
  return /^(\d{1,3})(\.\d{1,3}){3}$/.test(s) && s.split('.').every((n) => Number(n) <= 255) || /^[0-9a-f:]+$/i.test(s) && s.includes(':');
}

/** True when the IPv4 address falls in one of the ranges (single addresses, CIDR blocks or a-b ranges). */
export function ipAllowed(addr: string, ranges: string[]): boolean {
  const n = ipNum(addr);
  if (n === null) return false;
  for (const raw of ranges) {
    const r = raw.trim();
    if (!r) continue;
    if (r.includes('/')) {
      const [base, bitsS] = r.split('/');
      const b = ipNum(base); const bits = Number(bitsS);
      if (b === null || !(bits >= 0 && bits <= 32)) continue;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      if (((n & mask) >>> 0) === ((b & mask) >>> 0)) return true;
    } else if (r.includes('-')) {
      const [a, z] = r.split('-').map((x) => ipNum(x.trim()));
      if (a !== null && z !== null && n >= a && n <= z) return true;
    } else if (ipNum(r) === n) return true;
  }
  return false;
}

function ipNum(s: string): number | null {
  const p = s.trim().split('.');
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
  return (((Number(p[0]) << 24) >>> 0) + (Number(p[1]) << 16) + (Number(p[2]) << 8) + Number(p[3])) >>> 0;
}

/** The features, with "tried" from the rules file in use. */
export function featureList(dataDir?: string | null): FeatureInfo[] {
  let tried: string[] = [];
  try { tried = loadRules(dataDir).features_tried?.ids ?? []; } catch { /* the bundled file is checked by the tests */ }
  return FEATURES.map((f) => ({ ...f, tried: tried.includes(f.id) }));
}

/** Whether an object is one of these: TYPE::name, in any case, where * stands for any text (TRANSFORM::Test*). */
export function matcher(patterns: string[]): (key: string) => boolean {
  const all = patterns.map((p) => new RegExp(`^${p.trim().split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'is'));
  return (key) => all.some((r) => r.test(key));
}
