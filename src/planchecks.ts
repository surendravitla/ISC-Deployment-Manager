/**
 * Plan checks for things SailPoint accepts or refuses depending on the tenant, the people in it, or what an export
 * leaves out. Each finding is a caution (shown to approvers, who acknowledge it by approving) or a blocker.
 *
 *   Workflows with an HTTP action: a caution, until a refusal has been seen on the target; then a blocker until
 *   an admin marks it fixed under Settings › Platform.
 *   Owners: not found, more than one match, or inactive in the target.
 *   Workflow secrets: SailPoint doesn't export them, so they have to be set again after the deploy.
 *   Size: very large workflows are slow to import and may be refused.
 */
import { longNumbers } from './bignumbers';
import { correlationGaps, identityAttributes, lacking } from './refusals';
import { IscClient } from './client';
import { observationsOf } from './gate';
import { featureOff, loadRules } from './platform';
import { ExportDoc, SpItem, keyOf } from './spconfig';
import { declaredSecretNames, isMasked, looksSecret, SECRET_REMOVED, secretInText } from './secrets';
import { ownersIn } from './owners';
import type { Proof } from './proof';

export interface Caution { id: string; key: string; text: string; /** What came back when the app looked, where a check has an answer of its own. */ saw?: string; /** What the developer's note has to say. */ ask?: string; /** How it is when this deploys, whatever the note says. */ fact?: string; proof?: Proof; /** All objects of a caution that is said once for several. */ keys?: string[] }

/** The longest name SailPoint's API documents for a transform. */
export const TRANSFORM_NAME = 50;
/** Why SailPoint is likely to refuse a new object for its name. Its import gives no reason, so it is said here. */
export function nameProblem(it: SpItem): string | null {
  const name = String(it.self?.name ?? '');
  if (it.self?.type !== 'TRANSFORM') return null;
  if (name.length > TRANSFORM_NAME) return `The name of a transform may have ${TRANSFORM_NAME} characters at most; this one has ${name.length}.`;
  const odd = [...new Set([...name].filter((c) => /["'&<>\\/]/.test(c) || c > '~'))];
  return odd.length ? `SailPoint's import doesn't take transforms with these characters in the name: ${odd.slice(0, 8).join(' ')}` : null;
}
export const oddNames = (items: SpItem[]): Caution[] => items.flatMap((it) => {
  const why = nameProblem(it), key = keyOf(it);
  return why ? [{ id: `odd-name:${key}`, key, text: `${key}: ${why.replace(/\.$/, '')}. If SailPoint refuses it, the app skips it and everything that needs it, and deploys the rest. With a simple name in both tenants there is no question.` }] : [];
});

const SAME = 4;
/** Cautions of one kind that differ only in where it stands: said once, with the place for each object. */
const ONE_KIND: { is: RegExp; /** What has to be the same. */ same: number[]; /** What is said of each object. */ each: (m: RegExpExecArray) => string; say: (m: RegExpExecArray, n: string, list: string) => string }[] = [
  { is: /^ calls (.+?) \((\/.+?)\) in (steps? ".+?")\. (.+)$/s, same: [1, 4], each: (m) => `${m[2]} in ${m[3]}`, say: (m, n, list) => `${n} workflows call ${m[1]}. ${m[4]} ${list}.` },
  { is: /^ has (?:a field that holds a secret|\d+ fields that hold secrets) \((.+?)\)\. (.+)$/s, same: [2], each: (m) => m[1], say: (m, n, list) => `${n} workflows have fields that hold secrets. ${m[2]} ${list}.` },
  { is: /^ is new in (.+?)\. It still has the sandbox value for (.+)\. ((?:If|Enter) .+)$/s, same: [1, 3], each: (m) => m[2], say: (m, n, list) => `${n} objects are new in ${m[1]} and still have values of the sandbox. ${m[3]} ${list}.` },
  { is: /^ has the web address of another tenant in it, (.+?) \((.+?)\)\. It is not changed, so in (.+?) it will still go to .+$/s, same: [3], each: (m) => `${m[1]} in ${m[2]}`,
    say: (m, n, list) => `${n} objects have the web address of another tenant in them. It is not changed, so in ${m[3]} they will still go there. Correct it if that is wrong. ${list}.` },
];
const LISTED = 20;
function onePerKind(cautions: Caution[]): Caution[] {
  const kindOf = (c: Caution) => {
    if (!c.key || c.keys || !c.text.startsWith(c.key)) return null;
    for (const [i, kind] of ONE_KIND.entries()) { const m = kind.is.exec(c.text.slice(c.key.length)); if (m) return { kind, m, sig: [i, ...kind.same.map((n) => m[n])].join('|') }; }
    return null;
  };
  const groups = new Map<string, Caution[]>(), done = new Set<string>();
  for (const c of cautions) { const k = kindOf(c); if (k) groups.set(k.sig, [...(groups.get(k.sig) ?? []), c]); }
  return cautions.flatMap((c) => {
    const k = kindOf(c), all = k ? groups.get(k.sig)! : [];
    if (!k || all.length < SAME) return [c];
    if (done.has(k.sig)) return [];
    done.add(k.sig);
    const list = all.slice(0, LISTED).map((x) => `${x.key}: ${k.kind.each(kindOf(x)!.m)}`).join('; ') + (all.length > LISTED ? `; and ${all.length - LISTED} more` : '');
    return [{ ...c, id: `${c.id}:${all.length}`, keys: all.map((x) => x.key), text: k.kind.say(k.m, all.length.toLocaleString('en-US'), list) }];
  });
}
/** The same words about four objects or more are said once, with their names: three hundred lines are read by nobody. */
export function saidOnce(every: Caution[]): Caution[] {
  // An object with the name of the sandbox is there and a second one is made: said by the names already, and not again by its content.
  const twice = new Set(every.filter((c) => c.id.startsWith('name-twice:')).map((c) => c.key)), cautions = onePerKind(every.filter((c) => !(c.id.startsWith('renamed:') && twice.has(c.key))));
  const groups = new Map<string, Caution[]>();
  const sigOf = (c: Caution) => (c.key && c.text.startsWith(c.key) ? `${c.id.split(':')[0]}|${c.text.slice(c.key.length)}` : '');
  for (const c of cautions) { const s = sigOf(c); if (s) groups.set(s, [...(groups.get(s) ?? []), c]); }
  const done = new Set<string>();
  return cautions.flatMap((c) => {
    const s = sigOf(c), all = groups.get(s) ?? [];
    if (all.length < SAME) return [c];
    if (done.has(s)) return [];
    done.add(s);
    const rest = c.text.slice(c.key.length), keys = all.map((x) => x.key);
    return [{ id: `${c.id}:${all.length}`, key: c.key, keys, text: `${keys.length.toLocaleString('en-US')} objects (${keys.slice(0, 5).join(', ')}${keys.length > 5 ? ` and ${keys.length - 5} more` : ''}). ${rest.startsWith(':') ? `For each of them:${rest.slice(1)}` : `Each of them${rest}`}` }];
  });
}
/** The same for lines that only carry their words: `keys` are the objects they can be about. */
export function linesOnce(lines: string[], keys: string[]): string[] {
  const known = new Set(keys);
  const keyIn = (l: string): string => { let k = ''; for (const m of l.matchAll(/[ :]/g)) if (known.has(l.slice(0, m.index))) k = l.slice(0, m.index); return k; };
  return saidOnce(lines.map((text) => ({ id: 'line', key: keyIn(text), text }))).map((c) => c.text);
}
/** Told, not acknowledged: how something is written, or what may happen. An approver has nothing to weigh there. */
const TOLD = ['source-route:', 'trigger:', 'hub:', 'allowance:', 'http-maybe:'];
export const isTold = (c: Caution): boolean => TOLD.some((id) => c.id.startsWith(id));

export interface PlanCheckResult { cautions: Caution[]; blockers: string[]; notes: string[] }

const HTTP_ACTION = /^sp:http/i;
const SECRET_KEY = /(secret|password|passwd|token|api[-_]?key|authorization|credential|private[-_]?key)/i;
const MAX_OWNER_LOOKUPS = Number(process.env.ISCDM_MAX_OWNER_LOOKUPS ?? '500');
const OWNERS_PER_SEARCH = 40;

/** Workflow steps that call out over HTTP. */
export function httpSteps(it: SpItem): string[] {
  const steps = (it.object?.definition?.steps ?? {}) as Record<string, { actionId?: string }>;
  return Object.entries(steps).filter(([, st]) => HTTP_ACTION.test(String(st?.actionId ?? ''))).map(([name]) => name);
}

/** Paths to fields that hold a secret (by name), whatever their value in the export. */
/** Names that say a field holds something about a secret, not the secret: oAuthTokenUrl, oAuthCredentialLocation and the like. */
const SETTING_NAME = /(url|uri|location|policy|type|name|enabled|length|format|field|attribute|expiry|expiration|lifetime|ttl|deltatoken)$/i;

/** The value at a path written by secretFields ("a.b[2].c"). */
function valueAt(obj: unknown, path: string): unknown {
  let v: any = obj;
  for (const part of path.split('.')) {
    const m = /^(.*?)((?:\[\d+\])*)$/.exec(part)!;
    if (m[1]) v = v?.[m[1]];
    for (const i of m[2].match(/\d+/g) ?? []) v = v?.[Number(i)];
  }
  return v;
}

export function secretFields(value: unknown, path = ''): string[] {
  const out: string[] = [];
  if (Array.isArray(value)) value.forEach((v, i) => out.push(...secretFields(v, `${path}[${i}]`)));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const p = path ? `${path}.${k}` : k;
      if (SECRET_KEY.test(k) && !SETTING_NAME.test(k.replace(/[^A-Za-z]/g, '')) && (typeof v === 'string' || v === null)) out.push(p);
      else out.push(...secretFields(v, p));
    }
  }
  return out;
}

const profileOf = (it: SpItem): string => String(it.object?.identityProfileRef?.name ?? '');

/**
 * Objects are told apart by type and name. Lifecycle states can share one ("Active" in every identity profile), so a
 * plan could compare with, or change, another profile's state. Until they can be told apart, such a plan is blocked.
 */
export function sharedNames(bundle: ExportDoc, targetExport: ExportDoc, target: string): string[] {
  const group = (items: SpItem[]) => {
    const m = new Map<string, SpItem[]>();
    for (const it of items) m.set(keyOf(it).toLowerCase(), [...(m.get(keyOf(it).toLowerCase()) ?? []), it]);
    return m;
  };
  const there = group(targetExport.objects);
  const out: string[] = [];
  for (const [k, items] of group(bundle.objects)) {
    const key = keyOf(items[0]);
    const same = there.get(k.replace(/^delete::/, '')) ?? [];
    const own = profileOf(items[0]);
    const n = Math.max(items.length, same.length);
    const names = [...new Set(same.map((x) => String(x.self?.name)))];
    if (n > 1 && items.length === 1 && names.length === n) out.push(`${key}: ${target} has ${names.map((x) => `"${x}"`).join(' and ')}. The names differ only in capitals, and the app doesn't tell such names apart, so it changes neither of them. Rename one, or make this change in SailPoint.`);
    else if (n > 1) out.push(`${key}: ${n} objects of this type share this name${items.length > 1 ? '' : ` in ${target}`}, and the app goes by the name, so it can't tell them apart. Rename one, or make this change in SailPoint.`);
    else if (same.length && own && profileOf(same[0]) && profileOf(same[0]) !== own) {
      out.push(`${key}: this name belongs to "${profileOf(same[0])}" in ${target}, not to "${own}", and the app goes by the name, so it can't tell them apart. Make this change in SailPoint.`);
    }
  }
  return out;
}

function ownersOf(bundle: ExportDoc, matched: Set<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const it of bundle.objects) {
    for (const o of ownersIn(it.object)) if (!matched.has(String(o.id))) out.set(o.name, [...new Set([...(out.get(o.name) ?? []), keyOf(it)])]);
  }
  return out;
}

const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** A value given to something called a password or token in the code of a rule or a script. */
const IN_CODE = /(?:password|passwd|pwd|secret|api_?key|(?:access_?)?token)["']?\s*(?:=|:|,|\()\s*["'](?!\$|\{\{|%%|\*{4})([^"'\s]{6,})["']/i;

/** Fields that hold a secret anybody can read. Those SailPoint knows as secret are kept by it and come masked. */
export function plainSecrets(object: unknown, known: Set<string> = new Set()): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string, name: string): void => {
    if (typeof v === 'string') {
      if (isMasked(v) || !v || known.has(name) || /^\$\{secret:/.test(v)) return;
      const code = v.length > 40 && /[;{}\n]/.test(v);
      if (secretInText(v)) out.push(path);
      else if (code ? IN_CODE.test(v) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(v) : looksSecret(name, v)) out.push(path);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, name));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, k);
  };
  walk(object, '', '');
  return out;
}

export async function planChecks(target: IscClient, bundle: ExportDoc, o: { dataDir?: string | null; matched?: string[]; /** Owners were looked for by alias, email and employee number too. */ alias?: boolean; /** Identity attributes the target's own profiles fill already. */ attributes?: string[] } = {}): Promise<PlanCheckResult> {
  const out: PlanCheckResult = { cautions: [], blockers: [], notes: [] };
  const tenant = target.tenantName;
  const sizeWarn = loadRules(o.dataDir).plan_checks?.workflow_size_warn_bytes ?? 1_500_000;
  const off = featureOff(observationsOf(tenant), 'workflow-http-action');

  for (const it of bundle.objects) {
    const key = keyOf(it);
    if (key.startsWith('WORKFLOW::')) {
      const http = httpSteps(it);
      if (http.length && off) {
        // Not a blocker: the deploy holds the workflow back if it is still refused.
        out.cautions.push({ id: `http:${key}`, key, text: `${key} has an HTTP action (${http.join(', ')}). ${off.plain} SailPoint last said so on ${off.lastSeen.slice(0, 10)}. `
          + 'If SailPoint still refuses it, the app skips this workflow and deploys the rest.' });
      } else if (http.length) {
        out.cautions.push({ id: `http-maybe:${key}`, key, text: `${key} has an HTTP action (${http.join(', ')}). SailPoint does not allow such workflows on every tenant. `
          + `If ${tenant} refuses it, the app skips this workflow and deploys the rest. You can deploy it later with "Deploy held-back objects".` });
      }
      const all = secretFields(it.object?.definition ?? {});
      // A credential typed into a step comes out of SailPoint's export as it is (it isn't masked).
      // {{$.trigger._metadata.secret}} only says where the value comes from when the workflow runs.
      const comesIn = (v: unknown) => typeof v === 'string' && /^\s*(\{\{\s*\$\.[^{}]+\}\}|\$\.[\w.$[\]'"-]+)\s*$/.test(v) && !/\$\.secrets\./.test(v);
      const typed = all.filter((p) => {
        // Of a workflow parameter, the step only says which of its fields is which.
        if (/\.param_\w+\.mapping\./.test(p)) return false;
        const v = valueAt(it.object?.definition, p);
        return !comesIn(v) && typeof v === 'string' && v !== '' && !isMasked(v) && looksSecret(p.split('.').at(-1) ?? '', v);
      });
      typed.push(...plainSecrets(it.object?.definition ?? {}).filter((p) => !typed.includes(p) && !comesIn(valueAt(it.object?.definition, p)) && secretInText(String(valueAt(it.object?.definition, p) ?? ''))));
      const gone = JSON.stringify(it.object?.definition ?? {}).includes(SECRET_REMOVED);
      if (gone) out.blockers.push(`${key}: the export to Git took a secret out of its steps, and ${SECRET_REMOVED} stands in its place. Keep the secret in a workflow parameter in SailPoint, use the parameter in the step, and export the workflow again.`);
      if (typed.length) {
        out.cautions.push({ id: `typed-credentials:${key}`, key, text: `${key} has ${typed.length === 1 ? 'a credential' : `${typed.length} credentials`} typed into its steps `
          + `(${typed.slice(0, 4).join(', ')}${typed.length > 4 ? ', ...' : ''}). They are copied to ${tenant} as they are, `
          + 'and anyone who can export this workflow can read them. Use a workflow secret instead.' });
      }
      // A reference to an earlier step's output ({{$.step.body.token}}) isn't a secret to set again.
      const secrets = all.filter((p) => {
        const v = String(valueAt(it.object?.definition, p) ?? '');
        return !typed.includes(p) && (!/\{\{|\$\./.test(v) || /\$\.secrets\./.test(v));
      });
      if (secrets.length) {
        out.cautions.push({ id: `secrets:${key}`, key, text: `${key} has ${secrets.length === 1 ? 'a field that holds a secret' : `${secrets.length} fields that hold secrets`} `
          + `(${secrets.slice(0, 4).join(', ')}${secrets.length > 4 ? ', ...' : ''}). SailPoint does not export secrets. Enter them again in ${tenant} after the deployment.` });
      }
      const bytes = Buffer.byteLength(JSON.stringify(it.object ?? {}));
      if (bytes > sizeWarn) {
        out.cautions.push({ id: `size:${key}`, key, text: `${key} is ${(bytes / 1_000_000).toFixed(1)} MB. SailPoint names no limit for the size of a workflow. Test it in another tenant first.` });
      }
    }
  }

  // The same for everything else: a password in the code of a rule, a token in a transform or a form.
  for (const it of bundle.objects) {
    const key = keyOf(it), type = key.split('::')[0];
    if (['WORKFLOW', 'DELETE', 'CONNECTOR_FILE', 'CUSTOM_CONNECTOR', 'BRANDING_LOGO'].includes(type)) continue;
    const found = plainSecrets(it.object, declaredSecretNames(it.object));
    if (found.length) {
      out.cautions.push({ id: `plain-secret:${key}`, key, text: `${key} has ${found.length === 1 ? 'a field for a password or token that is filled in' : `${found.length} fields for passwords or tokens that are filled in`}, readable for everybody (${found.slice(0, 4).join(', ')}${found.length > 4 ? ', ...' : ''}). `
        + `It is copied to ${tenant} as it is, and anyone who can export this object can read it.` });
    }
  }

  // An identity profile can fill only identity attributes that exist. SailPoint's import drops the others or stops without saying which.
  const maps = bundle.objects.filter((it) => keyOf(it).startsWith('IDENTITY_PROFILE::')).map((it) => ({ key: keyOf(it), names: ((it.object?.identityAttributeConfig as any)?.attributeTransforms ?? []).map((t: any) => String(t?.identityAttributeName ?? '')).filter(Boolean) as string[] }));
  if (maps.some((m) => m.names.length)) {
    const there = await target.request<{ name?: string }[]>('Read the identity attributes', 'GET', '/identity-attributes/v1', { params: { includeSystem: true, includeSilent: true }, retries: 1 }).then((r) => r.data, () => null);
    if (Array.isArray(there) && there.length) {
      const have = new Set([...there.map((a) => String(a.name ?? '').toLowerCase()), ...(o.attributes ?? []).map((n) => n.toLowerCase()),
        ...bundle.objects.filter((it) => it.self?.type === 'IDENTITY_OBJECT_CONFIG').flatMap((it) => ((it.object as any)?.objectAttributeDetails ?? []).map((d: any) => String(d?.name ?? '').toLowerCase()))]);
      await lacking(target, maps.flatMap((m) => m.names), have);
      for (const m of maps) {
        const gone = m.names.filter((n) => !have.has(n.toLowerCase()));
        if (gone.length) out.blockers.push(`${m.key} fills ${gone.length === 1 ? `the identity attribute "${gone[0]}", which ${tenant} doesn't have` : `identity attributes ${tenant} doesn't have: ${gone.join(', ')}`}. Switch on "Missing identity attributes come with their identity profile" (Settings, Features) and plan again, add "Identity attributes" to this deployment, or create ${gone.length === 1 ? 'it' : 'them'} in ${tenant} first.`);
      }
    }
  }

  // SailPoint takes only these as the first step of an identity attribute. Anything else it refuses in the middle of the deployment.
  for (const it of bundle.objects.filter((x) => x.self?.type === 'IDENTITY_PROFILE')) {
    const wrong = ((it.object as any)?.identityAttributeConfig?.attributeTransforms ?? []).filter((m: any) => m?.transformDefinition?.type && !['accountAttribute', 'reference', 'rule', 'none'].includes(m.transformDefinition.type)).map((m: any) => `${m.identityAttributeName} (${m.transformDefinition.type})`);
    if (wrong.length) out.cautions.push({ id: `profile-direct:${keyOf(it)}`, key: keyOf(it), text: `${keyOf(it)}: it has a transform written directly into it: ${wrong.join(', ')}. If SailPoint refuses that, the profile is not deployed. Saved as a transform with its own name, it is taken everywhere.` });
  }

  // SailPoint keeps one number in two fields and takes the first.
  for (const it of bundle.objects.filter((x) => x.self?.type === 'SOURCE')) {
    const one = (it.object as any)?.deleteThreshold, two = (it.object as any)?.connectorAttributes?.deleteThresholdPercentage;
    if (one != null && two != null && Number(one) !== Number(two)) out.cautions.push({ id: `threshold:${keyOf(it)}`, key: keyOf(it), text: `${keyOf(it)} has two different delete thresholds: ${one} in deleteThreshold and ${two} in connectorAttributes.deleteThresholdPercentage. SailPoint uses ${one} for both. Give both the same number.` });
  }

  // SailPoint answers a source that is matched by something the target lacks with an error that names nothing, or matches nobody.
  const matching = bundle.objects.filter((it) => it.self?.type === 'SOURCE' && (it.object as any)?.correlationConfigDetails?.attributeAssignments?.length);
  if (matching.length) {
    const have = await identityAttributes(target);
    if (have.size) for (const it of bundle.objects.filter((x) => x.self?.type === 'IDENTITY_OBJECT_CONFIG')) for (const d of (it.object as any)?.objectAttributeDetails ?? []) have.add(String(d?.name ?? '').toLowerCase());
    if (have.size) await lacking(target, matching.flatMap((it) => (it.object as any).correlationConfigDetails.attributeAssignments.map((a: any) => String(a?.property ?? ''))), have);
    for (const it of matching) {
      const gaps = correlationGaps(it.object, have);
      if (gaps.length) out.cautions.push({ id: `correlation:${keyOf(it)}`, key: keyOf(it), text: `${keyOf(it)}: ${gaps.join('; ')}. With that, accounts are not connected to anyone. Correct the correlation, or create the attribute in ${tenant} first.` });
    }
  }

  // A workflow keeps its numbers the way JavaScript does: SailPoint rounds a long one, whoever writes it.
  for (const it of bundle.objects.filter((x) => x.self?.type === 'WORKFLOW')) {
    const long = longNumbers(it.object);
    if (long.length) out.cautions.push({ id: `long-number:${keyOf(it)}`, key: keyOf(it), text: `${keyOf(it)}: SailPoint changes numbers with more than 15 digits in a workflow: ${long.slice(0, 3).map((n) => `${n} becomes ${BigInt(Number(n)).toString() === n ? n : JSON.stringify(Number(n))}`).join(', ')}. Put the number in quotes to keep every digit.` });
  }

  // Owners are looked up together, 40 names a search, instead of one search each.
  type Hit = { name?: string; inactive?: boolean; attributes?: Record<string, unknown> };
  const owners = [...ownersOf(bundle, new Set(o.matched ?? []))].slice(0, MAX_OWNER_LOOKUPS);
  const found = new Map<string, Hit[]>();
  const failed = new Map<string, string>();
  const find = async (names: string[], limit: number, field = 'name.exact') => (await target.request<Hit[]>('Find owner', 'POST', '/search/v1',
    { params: { limit }, data: { indices: ['identities'], query: { query: names.map((n) => `${field}:${q(n)}`).join(' OR ') } } })).data ?? [];
  for (let i = 0; i < owners.length; i += OWNERS_PER_SEARCH) {
    const part = owners.slice(i, i + OWNERS_PER_SEARCH).map(([n]) => n);
    try {
      const same = (hits: Hit[], n: string) => hits.filter((h) => String(h.name ?? '').toLowerCase() === n.toLowerCase());
      const hits = await find(part, 250);
      for (const n of part) found.set(n, same(hits, n));
      // Written with other capitals: only the plain search finds that, with every longer name that holds the words.
      const rest = part.filter((n) => !found.get(n)!.length);
      if (rest.length) { const more = await find(rest, 250, 'name'); for (const n of rest) found.set(n, same(more, n)); }
    } catch (e) {
      for (const n of part) failed.set(n, (e as Error).message.slice(0, 120));
    }
  }
  for (const [name, keys] of owners) {
    if (failed.has(name)) {
      out.notes.push(`The owner "${name}" couldn't be looked up in ${tenant} (${failed.get(name)}).`);
      continue;
    }
    const hits = found.get(name) ?? [];
    const of = keys.length === 1 ? keys[0] : `${keys.length} objects (${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', ...' : ''})`;
    if (!hits.length) out.cautions.push({ id: `owner-missing:${name}`, key: keys[0], text: `The owner "${name}" of ${of} isn't in ${tenant}. ${o.alias ? '' : 'It was looked for by the user name only; "Owners matched by alias, email or employee number" under Settings, Features tries more. '}SailPoint takes no object without an owner. Choose another one.` });
    else if (hits.length > 1) out.blockers.push(`${hits.length} people in ${tenant} are named "${name}" (owner of ${of}), and SailPoint would take any of them. Choose the owner for ${tenant} on this page.`);
    else {
      const h = hits[0];
      const state = String(h.attributes?.cloudLifecycleState ?? '').toLowerCase();
      if (h.inactive === true || ['inactive', 'terminated', 'leaver'].includes(state)) {
        out.cautions.push({ id: `owner-inactive:${name}`, key: keys[0], text: `The owner "${name}" of ${of} is inactive in ${tenant}${state ? ` (${state})` : ''}. Choose an active owner before you deploy.` });
      }
    }
  }
  return out;
}
