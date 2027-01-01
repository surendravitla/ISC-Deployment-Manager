/**
 * A point that needs attention is one of two kinds. Found: the app read it, and the point says what was read, where, when and what came back.
 * Can't check: only SailPoint can know it, and the point says why. Nothing is shown on a guess. Everything else is "good to know" and asks for nothing.
 */
import type { IscClient } from './client';
import { moment } from './ratelimit';
import { blankCredentials } from './sealed';
import { ExportDoc, keyOf } from './spconfig';
import { TYPE_LABELS } from './words';

export interface Proof { kind: 'found' | 'cant'; /** What was read, where and when. Of "can't check": why. */ checked: string; /** The request the app sent. */ call?: string; /** What came back, without secrets. */ answer?: string }

/** Where the app looked. object: in the target. change: in what is deployed. Otherwise a list of its own. */
type Where = 'object' | 'change' | 'people' | 'connectors' | 'clusters' | 'rules' | 'sources' | 'workflows' | 'token' | 'settings' | 'history' | 'owners';
/** Each point by the start of its id. What is not here is only good to know. */
export const FOUND: Record<string, Where> = {
  'nearly-there:': 'object', 'renamed:': 'object', 'logo:': 'object', 'no-create-policy:': 'change', 'connector:': 'connectors', 'license:': 'connectors', 'files:': 'object', 'cluster:': 'clusters', 'secret:': 'change', 'password-missing:': 'change',
  'wf-stays-off:': 'change', 'wf-credentials:': 'change', 'wf-calls:': 'workflows', 'wf-unknown:': 'workflows', 'retire:': 'object', 'named:': 'object', 'name-links:': 'object', 'source-shown:': 'sources', 'name-twice:': 'object', 'name-gone:': 'object', 'name-text:': 'change', 'name-off:': 'object',
  'address-inside:': 'change', 'test-address:': 'change', 'sandbox-address:': 'change', 'tenant-address:': 'change', 'code-password:': 'change', 'plain-secret:': 'change', 'typed-credentials:': 'change', 'secrets:': 'change', 'same-values:': 'change', 'values-exception': 'settings', 'own-values:': 'object',
  'rule-tls:': 'sources', 'rule-waiting:': 'rules', 'members:': 'people', 'password-policies:': 'object', 'role-off': 'change', 'credential': 'token', 'owner-stand-in:': 'owners', 'owner-missing:': 'owners', 'owner-inactive:': 'owners', 'takes-back:': 'history', 'http:': 'history', 'threshold:': 'change',
  'f-id-only': 'change', 'f-no-source': 'sources', 'f-namesakes': 'object', 'f-wf-on': 'change', 'f-states': 'change', 'f-source-fails': 'sources', 'f-sod': 'people', 'f-access': 'people', 'f-move': 'people', 'f-new-people': 'people', 'f-wf-starts': 'people', 'f-roles-move': 'people', 'f-state-move': 'people', 'f-old-value': 'change',
  'correlation:': 'object', 'long-number:': 'change', 'rename-feeds': 'people', 'old-technical:': 'object',
};
/** What only SailPoint can know, and why. */
export const CANT: Record<string, string> = {
  'rule-runs:': "The code runs inside SailPoint. The app can read it, and it can't run it.",
  'http-maybe:': "SailPoint doesn't say beforehand whether a tenant may have workflows with HTTP actions.",
  'not-there-yet:': "SailPoint doesn't say which fields a tenant knows, and no object there has this one.",
  'profile-direct:': "SailPoint says only at the deployment whether it takes a transform that is written into a profile.",
  'odd-name:': "SailPoint says only at the deployment whether it takes a name, and its answer has no reason in it.",
  'size:': "SailPoint names no limit for the size of a workflow.",
  'sod-schedule:': "SailPoint doesn't give the schedule to the app, so the app can't copy or compare it.",
  'dimensions:': "SailPoint gives the app only the names of dimensions, so the app can't copy or compare them.",
  'rename-outside': "The app reads SailPoint only. Scripts, tickets and pipelines outside it can't be looked through.",
  'f-hidden-rule': "SailPoint leaves some rules out of what it gives to the app, so the app can't tell whether this one is there.",
};
const PATHS: Record<string, [RegExp, string]> = {
  SOURCE: [/\/sources\/|\/sources(\?|$)/, 'GET /sources'], ROLE: [/\/roles/, 'GET /roles'], ACCESS_PROFILE: [/\/access-profiles/, 'GET /access-profiles'], GOVERNANCE_GROUP: [/\/workgroups/, 'GET /workgroups'], WORKFLOW: [/\/workflows/, 'GET /workflows'],
  TRANSFORM: [/\/transforms/, 'GET /transforms'], IDENTITY_PROFILE: [/\/identity-profiles/, 'GET /identity-profiles'], CONNECTOR_RULE: [/\/connector-rules/, 'GET /connector-rules'],
};
const OWN: Partial<Record<Where, [RegExp, string]>> = {
  people: [/\/search/, 'POST /search'], owners: [/\/search|\/identities/, 'POST /search'], connectors: [/\/connectors/, 'GET /connectors'], clusters: [/\/managed-clusters/, 'GET /managed-clusters'], rules: [/approval/, 'GET /generic-approvals'], sources: PATHS.SOURCE, workflows: PATHS.WORKFLOW, token: [/personal-access-tokens|oauth-clients/, 'GET /personal-access-tokens'],
};
const startOf = <T>(l: Record<string, T>, id: string): T | undefined => { const k = Object.keys(l).filter((x) => id.startsWith(x)).sort((a, b) => b.length - a.length)[0]; return k === undefined ? undefined : l[k]; };
export const needsAttention = (id: string): boolean => startOf(FOUND, id) !== undefined || startOf(CANT, id) !== undefined;

const MOST = 1500;
const shown = (o: unknown): string => { const t = typeof o === 'string' ? o : JSON.stringify(o, null, 1); return t.length > MOST ? `${t.slice(0, MOST)}\n... ${(t.length - MOST).toLocaleString('en-US')} more characters` : t; };

export interface ProofContext { target: IscClient; source: string; there: ExportDoc; bundle: ExportDoc; at: string }

/** The request of the plan that read this: the last one that went out for it. Objects come in one export of the whole tenant where no other is known. */
function callOf(c: ProofContext, where: Where, type: string): { text: string; at: string } {
  const [path, name] = OWN[where] ?? PATHS[type] ?? [/\/sp-config\/export/, 'POST /sp-config/export'], hit = [...c.target.calls].reverse().find((x) => path.test(x.path)) ?? [...c.target.calls].reverse().find((x) => /\/sp-config\/export/.test(x.path));
  return hit ? { text: `${hit.method} ${hit.path} on ${c.target.tenantName}, answer ${hit.status}`, at: hit.at } : { text: `${name} on ${c.target.tenantName}`, at: c.at };
}

/** What was read for a caution or a finding. `saw`: the answer, where the check has one of its own. */
export function proofOf(x: { id: string; key?: string; saw?: string; proof?: Proof }, c: ProofContext): Proof | undefined {
  if (x.proof) return x.proof;
  const why = startOf(CANT, x.id);
  if (why !== undefined) return { kind: 'cant', checked: why };
  const where = startOf(FOUND, x.id);
  if (!where) return undefined;
  const t = c.target.tenantName, key = x.key ?? '', [type, ...rest] = key.replace(/^DELETE::/, '').split('::'), name = rest.join('::'), label = (TYPE_LABELS[type] ?? type).toLowerCase();
  if (where === 'settings') return { kind: 'found', checked: `Written by the person who asked for this deployment, ${moment(c.at)}.`, ...(x.saw ? { answer: x.saw } : {}) };
  if (where === 'history') return { kind: 'found', checked: `Read in the records of this app, ${moment(c.at)}.`, ...(x.saw ? { answer: shown(x.saw) } : {}) };
  if (where === 'change') {
    const it = c.bundle.objects.find((y) => keyOf(y) === key);
    return { kind: 'found', checked: `Read in ${name ? `the ${label} ${name}` : 'the objects'} as ${name ? 'it comes' : 'they come'} from ${c.source}, ${moment(c.at)}.`, answer: shown(x.saw ?? (it ? blankCredentials(it as any) : 'See the change itself.')) };
  }
  const call = callOf(c, where, type), all = c.there.objects.filter((y) => y.self?.type === type), it = all.find((y) => keyOf(y).toLowerCase() === key.toLowerCase());
  const answer = x.saw ?? (where !== 'object' && where !== 'sources' ? undefined : it ? blankCredentials(it as any) : type ? `${all.length.toLocaleString('en-US')} ${all.length === 1 ? 'object' : 'objects'} of this kind came back. None is called "${name}".` : undefined);
  const what = { people: 'people', owners: 'people', connectors: 'the list of connectors', clusters: 'the virtual appliance clusters', rules: 'the changes of connector rules that wait for an approval', sources: 'the sources', workflows: 'the workflows', token: 'the end date of the sign-in' }[where as string] ?? (name ? `the ${label} ${name}` : 'the objects');
  return { kind: 'found', checked: where === 'people' || where === 'owners' ? `Looked up in ${t} with SailPoint's search, ${moment(call.at)}.` : `Read in ${t}, ${moment(call.at)}: ${what}.`, call: call.text, ...(answer !== undefined ? { answer: shown(answer) } : {}) };
}

/** A count of people, as SailPoint's search gave it. */
export const counted = (c: ProofContext, answer: string): Proof => { const call = callOf(c, 'people', ''); return { kind: 'found', checked: `Counted with SailPoint's search in ${c.target.tenantName}, ${moment(call.at)}.`, call: call.text, answer }; };

/** "Found" or "Can't check", and what was read: the same words in the plan, the email, the pull request and the report. A plan of an older version has none. */
export const kindOf = (p?: Proof): string => (p?.kind === 'cant' ? "Can't check" : 'Found');
export const checkedLine = (p?: Proof): string => (p?.checked ? p.checked : '');
