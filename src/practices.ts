/**
 * Good practice (Settings, Good practice): what a reviewer would point out about the objects in a deployment. Each check is switched on by
 * itself, looks only at the objects of the deployment, and ends as a caution, never as a blocker.
 */
import type { Policy } from './policy';
import type { Caution } from './planchecks';
import { scanObjects } from './deprecations';
import { ExportDoc, SpItem, keyOf } from './spconfig';

export interface Practice { id: string; label: string; detail: string; look: (o: any, it: SpItem) => string | null }

const typeOf = (it: SpItem) => String(it.self?.type ?? '');
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const only = (types: string[], f: (o: any, it: SpItem) => string | null) => (o: any, it: SpItem) => (types.includes(typeOf(it)) ? f(o, it) : null);
const steps = (o: any): [string, any][] => Object.entries(o?.definition?.steps ?? {});
/** Transforms inside each other. */
const nested = (v: any): number => {
  if (!v || typeof v !== 'object') return 0;
  const inside = Math.max(0, ...Object.values(v).map(nested));
  return inside + (!Array.isArray(v) && typeof v.type === 'string' && 'attributes' in v ? 1 : 0);
};

export const PRACTICES: Practice[] = [
  { id: 'description', label: 'Roles, access profiles and governance groups have a description', detail: 'People who request, approve or certify access read it.',
    look: only(['ROLE', 'ACCESS_PROFILE', 'GOVERNANCE_GROUP'], (o) => { const d = String(o?.description ?? '').trim(); return !d ? 'has no description' : d.toLowerCase() === String(o?.name ?? '').toLowerCase() ? 'has its own name as its description' : null; }) },
  { id: 'request_approval', label: 'What people can request needs an approval', detail: 'A role or access profile that can be requested and that nobody approves.',
    look: only(['ROLE', 'ACCESS_PROFILE'], (o) => (o?.requestable === true && !list(o?.accessRequestConfig?.approvalSchemes).length ? 'can be requested, and nobody has to approve the request' : null)) },
  { id: 'empty_access', label: 'Roles and access profiles give something', detail: 'One without entitlements or access profiles does nothing.',
    look: (o, it) => (typeOf(it) === 'ACCESS_PROFILE' && !list(o?.entitlements).length ? 'gives no entitlement' : typeOf(it) === 'ROLE' && !list(o?.accessProfiles).length && !list(o?.entitlements).length && !o?.dimensional ? 'gives no access' : null) },
  { id: 'workflow_errors', label: 'Workflows handle a step that fails', detail: 'Steps that call another system or change something, without a path for an error.',
    look: only(['WORKFLOW'], (o) => { const n = steps(o).filter(([, s]) => /^sp:(http|.*(create|update|delete|disable|manage|revoke|remove))/i.test(String(s?.actionId ?? '')) && !list(s?.catch).length).map(([k]) => k); return n.length ? `has no path for an error of ${n.length === 1 ? 'the step' : 'the steps'} ${n.slice(0, 3).join(', ')}${n.length > 3 ? ` and ${n.length - 3} more` : ''}` : null; }) },
  { id: 'workflow_people', label: 'Workflows name no single person', detail: 'An email address written into a workflow goes wrong when that person leaves.',
    look: only(['WORKFLOW'], (o) => { const m = /"([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})"/.exec(JSON.stringify(o?.definition ?? {})); return m ? `has the address ${m[1]} written into it` : null; }) },
  { id: 'old_api', label: 'Workflows call no API that is ending', detail: 'An HTTP step that calls one of the SailPoint API collections that are being switched off.',
    look: only(['WORKFLOW'], (o, it) => { const s = steps(o).filter(([, x]) => /^sp:http/i.test(String(x?.actionId ?? ''))), d = s.length ? scanObjects([{ ...it, object: { definition: { steps: Object.fromEntries(s) } } } as SpItem])[0] : undefined; return d ? `${d.what} in ${d.where}. ${d.note.replace(/\.$/, '')}` : null; }) },
  { id: 'nested_transforms', label: 'Transforms stay readable', detail: 'More than five transforms inside each other are hard to understand and to test.',
    look: only(['TRANSFORM'], (o) => { const n = nested({ type: o?.type, attributes: o?.attributes ?? {} }); return n > 5 ? `has ${n} transforms inside each other. Transforms of their own, used by name, are easier to test` : null; }) },
  { id: 'default_value', label: 'A lookup has a default', detail: 'Without one, a value nobody thought of ends in an error for that person.',
    look: only(['TRANSFORM', 'IDENTITY_PROFILE'], (o) => { const bad = (v: any): boolean => !!v && typeof v === 'object' && ((v.type === 'lookup' && !!v.attributes?.table && !('default' in v.attributes.table)) || Object.values(v).some(bad)); return bad(o) ? 'has a lookup without a default' : null; }) },
  { id: 'delete_threshold', label: 'Sources stop when too many accounts disappear', detail: 'A delete threshold of 0 or 100 lets one empty file remove everybody.',
    look: only(['SOURCE'], (o) => { const v = o?.deleteThreshold; return v === undefined || v === null ? null : Number(v) <= 0 || Number(v) >= 100 ? `has a delete threshold of ${v}, so an empty file or a failed connection can remove every account` : null; }) },
  { id: 'rule_logging', label: 'Rules don\'t write to the console', detail: 'System.out in a rule fills the log of the virtual appliance, sometimes with personal data.',
    look: only(['CONNECTOR_RULE', 'RULE'], (o) => (/System\.(out|err)\.print|printStackTrace\(/.test(String(o?.sourceCode?.script ?? '')) ? 'writes to the console (System.out or printStackTrace). Use the logger' : null)) },
];

const wild = (pattern: string): RegExp => new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

/** Only the objects the deployment creates or changes are looked at. */
export function practiceCautions(policy: Policy, bundle: ExportDoc, touched: Set<string>): Caution[] {
  const on = new Set(policy.practices?.on ?? []), names = policy.practices?.names ?? [];
  if (!on.size && !names.length) return [];
  return bundle.objects.filter((it) => touched.has(keyOf(it))).flatMap((it) => {
    const key = keyOf(it), out: Caution[] = [];
    for (const p of PRACTICES) {
      const said = on.has(p.id) ? p.look(it.object ?? {}, it) : null;
      if (said) out.push({ id: `practice-${p.id}:${key}`, key, text: `${key} ${said}.` });
    }
    const mine = names.filter((n) => n.type === typeOf(it));
    if (mine.length && !mine.some((n) => wild(n.pattern).test(String(it.self?.name ?? '')))) out.push({ id: `practice-name:${key}`, key, text: `${key} isn't named as Settings ask for: ${mine.map((n) => n.pattern).join(' or ')}.` });
    return out;
  });
}
