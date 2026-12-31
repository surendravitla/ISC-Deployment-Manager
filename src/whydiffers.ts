/**
 * A deployed object that doesn't match the plan, in sentences: what is different, how that came about as far as the app can
 * tell, and what to do. The app read the object again after writing it, so there are two ways: SailPoint kept something else
 * than it was sent, or the object was changed again afterwards. When SailPoint says the object was last changed tells them apart.
 */
import { moment } from './ratelimit';
import { fieldWords, TYPE_LABELS } from './words';

const typeLabel = (t: string): string => TYPE_LABELS[t] ?? t;

export interface FieldChange { path: string; left?: unknown; right?: unknown }
export interface Explained {
  /** One sentence for each field. */
  what: string[];
  why: string;
  todo: string;
  /** SailPoint filled in values nobody planned, everything planned is there, and nobody changed the object since. */
  filledIn?: boolean;
}

/** Longer than SailPoint takes to note the time of what this app has just written. */
const LATER_MS = 60_000;
const empty = (v: unknown): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
const plainField = (path: string): string => fieldWords(path).replace(/ \(.*$/, '');

/** What an entry of a list is called. */
function entryName(v: any): string {
  if (v === null || typeof v !== 'object') return String(v);
  return String(v.name ?? v.displayName ?? v.target?.attributeName ?? v.attributeName ?? v.key ?? v.id ?? JSON.stringify(v).slice(0, 80));
}
const few = (list: string[]): string => list.slice(0, 5).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '');
const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

export function explainDifference(changes: FieldChange[], o: { tenant: string; show: (path: string, v: unknown) => string; wroteAt?: string; modified?: string }): Explained {
  const what: string[] = [];
  let added = 0, lost = 0, other = 0;
  for (const c of changes.slice(0, 20)) {
    const f = plainField(c.path);
    if (Array.isArray(c.left) && Array.isArray(c.right)) {
      const key = (v: unknown) => JSON.stringify(sorted(v)), had = new Set(c.left.map(key)), has = new Set(c.right.map(key));
      const more = c.right.filter((v) => !had.has(key(v))), less = c.left.filter((v) => !has.has(key(v)));
      const lines = [more.length ? `has ${more.length === 1 ? 'an entry' : `${more.length} entries`} the plan did not have: ${few(more.map((v) => o.show(c.path, entryName(v))))}` : '',
        less.length ? `lacks ${less.length === 1 ? 'an entry' : `${less.length} entries`} of the plan: ${few(less.map((v) => o.show(c.path, entryName(v))))}` : ''].filter(Boolean);
      what.push(lines.length ? `${f}: the list in ${o.tenant} ${lines.join(', and ')}.` : `${f}: the same entries, in another order.`);
      if (more.length && !less.length) added++; else if (less.length && !more.length) lost++; else other++;
    } else if (empty(c.right)) { lost++; what.push(`${f}: the plan had ${o.show(c.path, c.left)}, and ${o.tenant} has nothing there.`); }
    else if (empty(c.left)) { added++; what.push(`${f}: the plan had nothing, and ${o.tenant} has ${o.show(c.path, c.right)}.`); }
    else { other++; what.push(`${f}: the plan had ${o.show(c.path, c.left)}, and ${o.tenant} has ${o.show(c.path, c.right)}.`); }
  }
  if (changes.length > 20) what.push(`And ${changes.length - 20} more fields.`);
  const wrote = Date.parse(o.wroteAt ?? ''), last = Date.parse(o.modified ?? '');
  if (wrote && last && last > wrote + LATER_MS) {
    return { what, why: `This object was changed again on ${moment(new Date(last))}, after the deployment had written it (${moment(new Date(wrote))}). Someone, or another tool, changed it. SailPoint's audit events for this object show who.`,
      todo: 'If you want to keep that change, make it in the sandbox or in Git too. Otherwise the next deployment undoes it. If you do not want it, plan and deploy this object again.' };
  }
  const nobody = wrote && last ? ' No one changed the object after the deployment.' : '';
  const accepted = 'SailPoint accepted this object without an error. ';
  // The plan names another object where the tenant has an id: that id was sent, and SailPoint changed nothing.
  const wrongId = other === changes.length ? changes.map((c) => /\b([A-Z][A-Z_]+)::([^"'/?#&]+)/.exec(typeof c.left === 'string' ? c.left : '')).filter((m, i) => m && /[0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(String(changes[i].right))) : [];
  if (wrongId.length && wrongId.length === changes.length) {
    const names = [...new Set(wrongId.map((m) => `${typeLabel(m![1]).toLowerCase()} ${m![2]}`))].join(', ');
    return { what: changes.map((c) => `${plainField(c.path)}: this should point to the ${names}, but it holds an id that ${o.tenant} does not know for it.`),
      why: `The app sent the wrong id. SailPoint saved what it was sent.${nobody}`, todo: `Plan and deploy this object again. The ${names} is there now, so the app can put in the right id.` };
  }
  if (added && !lost && !other) {
    return { what, why: `${accepted}All planned values are there. SailPoint added a value of its own.${nobody}`,
      todo: 'Usually you do not have to do anything. If the added value is fine, add it in the sandbox or in Git too. Then it is not reported again.',
      ...(nobody && changes.every((c) => empty(c.left) && c.path !== 'enabled') ? { filledIn: true } : {}) };
  }
  if (lost && !added && !other) {
    return { what, why: `${accepted}But it did not save ${lost === 1 && changes.length === 1 ? 'this value' : 'these values'}. This happens when the tenant does not have the feature or license for it.${nobody}`,
      todo: 'Open the object in SailPoint and enter the value there. SailPoint then usually tells you why it refuses it. After that, run the checks again or roll back.' };
  }
  return { what, why: `${accepted}But the ${changes.length === 1 ? 'value' : 'values'} in ${o.tenant} ${changes.length === 1 ? 'is' : 'are'} not the planned ${changes.length === 1 ? 'one' : 'ones'}.${nobody || ' SailPoint does not say when this kind of object was last changed. So the app cannot tell if SailPoint saved it differently or if someone changed it.'}`,
    todo: 'Compare the two values above. Correct the object in SailPoint and run the checks again, or roll back.' };
}
