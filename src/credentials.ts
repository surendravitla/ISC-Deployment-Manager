/**
 * One credential used in many places of one tenant, replaced everywhere at once.
 *
 * SailPoint never shows a stored secret, so the places are found by what stands beside it: an address, an account or
 * the name of a parameter. A secret written into a workflow step through the API is kept as readable text and the step
 * fails, so the app never does that: such a step is moved to Parameter Storage, or listed for somebody to change in
 * SailPoint's own editor. The new value is given for one run and is kept nowhere.
 */
import { createCipheriv, createECDH, createHash, randomBytes } from 'node:crypto';
import { IscClient, IscError } from './client';
import { JSON_PATCH, callNamed, getNamed, listNamed } from './endpoints';
import { secretPaths } from './secrets';
import { testSource } from './sourceroute';

export type CredentialKind = 'header' | 'basic' | 'oauth' | 'password';
/** parameter: one value in Parameter Storage. step: inside a workflow step. source: a field of a source. */
export type PlaceKind = 'parameter' | 'step' | 'source';

export interface Place {
  id: string;
  how: PlaceKind;
  /** The id of the parameter, workflow or source in the tenant. */
  objectId: string;
  name: string;
  /** Step and field, or the field of the source or parameter. */
  where: string;
  kind: CredentialKind;
  /** What it belongs to: the user name, client id or header name, and the address. Never the secret. */
  account: string;
  address: string;
  /** Workflows that read this parameter. */
  usedBy?: string[];
  enabled?: boolean;
  /** Why the app can't change it: somebody does, in SailPoint. */
  byHand?: string;
  /** The secret stands in the workflow as text anyone who opens it can read. */
  readable?: boolean;
  /** What was approved: anything changed since then is left alone. */
  seen: string;
  /** Where the step is inside the workflow's definition. */
  path?: string[];
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const hash = (v: unknown): string => createHash('sha256').update(JSON.stringify(v ?? null)).digest('hex').slice(0, 24);
const isRef = (v: unknown) => typeof v === 'string' && v.startsWith('$.secrets.');
const isVariable = (v: unknown) => typeof v === 'string' && (v.startsWith('$.') || v.includes('{{'));

/** The parameter type each kind needs, and what the step calls its fields (from SailPoint's action library). */
const PARAMETER: Record<'header' | 'basic' | 'oauth', { type: string; field: string; secret: string; mapping: Record<string, string> }> = {
  basic: { type: '1.1', field: 'param_basic', secret: 'password', mapping: { auth_username: 'username', auth_password: 'password' } },
  header: { type: '1.3', field: 'param_header', secret: 'headerValue', mapping: { auth_header_name: 'headerName', auth_header_value: 'headerValue' } },
  oauth: { type: '1.4', field: 'param_oauth', secret: 'clientSecret', mapping: { auth_client_id: 'clientId', auth_client_secret: 'clientSecret', auth_credential_location: 'credentialLocation', auth_token_url: 'tokenURL' } },
};
const SCOPES = { type: '3.1', field: 'param_oauth_scopes', mapping: { auth_scopes: 'scopes' } };
/** The secret field of a parameter, by its type. */
const SECRET_OF: Record<string, { field: string; kind: CredentialKind }> = {
  '1.1': { field: 'password', kind: 'basic' }, '1.2': { field: 'clientSecret', kind: 'oauth' }, '1.3': { field: 'headerValue', kind: 'header' },
  '1.4': { field: 'clientSecret', kind: 'oauth' }, '1.5': { field: 'password', kind: 'password' },
};
const STEP = {
  oauth: { secret: 'oAuthClientSecret', account: 'oAuthClientId' }, basic: { secret: 'basicAuthPassword', account: 'basicAuthUserName' }, header: { secret: 'headerAuthValue', account: 'headerAuthName' },
} as const;
const kindOf = (t: unknown): 'oauth' | 'basic' | 'header' | null => {
  const s = str(t).toLowerCase();
  return s === 'oauth' ? 'oauth' : s === 'basic' ? 'basic' : s === 'customauthorization' ? 'header' : null;
};
const LOCATION: Record<string, string> = { oauthinheader: 'HEADER', oauthinbody: 'BODY' };

/** Every step that makes a web request, also inside loops. */
export function httpSteps(definition: any): { path: string[]; name: string; step: any }[] {
  const out: { path: string[]; name: string; step: any }[] = [];
  const walk = (v: any, path: string[]) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, [...path, String(i)])); return; }
    if (!isObj(v)) return;
    if (v.actionId === 'sp:http') { out.push({ path, name: str(v.displayName) || path[path.length - 1], step: v }); return; }
    for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
  };
  walk(definition?.steps ?? {}, ['steps']);
  return out;
}

export interface Found { places: Place[]; read: { workflows: number; sources: number; parameters: number }; storage: 'yes' | 'no'; readable: number }

/** Every place of a tenant whose address, account or name holds the text. Without a text: only secrets anyone can read. */
export async function findPlaces(client: IscClient, q: string, names: Set<string>, step: (s: string) => void = () => undefined): Promise<Found> {
  const want = q.trim().toLowerCase();
  const hit = (...v: unknown[]) => !!want && v.some((x) => str(x).toLowerCase().includes(want));
  step(`Reading the workflows of ${client.tenantName}`);
  const workflows = await listNamed<any>(client, 'Read all workflows', 'workflows');
  step(`Reading the sources of ${client.tenantName}`);
  const sources = await listNamed<any>(client, 'Read all sources', 'sources');
  step(`Reading Parameter Storage of ${client.tenantName}`);
  let storage = 'yes' as Found['storage'];
  const params = await listNamed<any>(client, 'Read Parameter Storage', 'parameters').catch((e) => {
    if (e instanceof IscError && [400, 403, 404, 501].includes(e.status ?? 0)) { storage = 'no'; return [] as any[]; }
    throw e;
  });
  const places: Place[] = [];
  const users = new Map<string, Set<string>>();
  const urls = new Map<string, Set<string>>();
  for (const w of workflows) {
    for (const s of httpSteps(w.definition)) {
      const a = isObj(s.step.attributes) ? s.step.attributes : {};
      for (const p of Object.values(PARAMETER)) {
        const id = str(a[p.field]?.paramID);
        if (!id) continue;
        (users.get(id) ?? users.set(id, new Set()).get(id)!).add(String(w.name));
        (urls.get(id) ?? urls.set(id, new Set()).get(id)!).add(str(a.url));
      }
      const kind = kindOf(a.authenticationType);
      if (!kind) {
        // A header somebody typed by hand: found and shown, never changed by the app.
        const typed = typedHeader(a.requestHeaders);
        if (typed && (want ? hit(a.url, w.name) : true)) places.push(place(w, s, { kind: 'header', where: `${s.name}, request headers`, account: typed, address: str(a.url), readable: true, byHand: 'It stands in the ordinary request headers, where anyone who opens the workflow can read it. Move it to the sensitive headers, or to Parameter Storage, in SailPoint.' }));
        continue;
      }
      const f = STEP[kind];
      const secret = a[f.secret] ?? a[`${f.secret}.$`];
      const readable = typeof secret === 'string' && !!secret.trim() && !isRef(secret) && !isVariable(secret);
      if (want ? !hit(a.url, a['url.$'], a.oAuthTokenUrl, a[f.account], w.name) : !readable) continue;
      const loc = str(a.oAuthCredentialLocation);
      const byHand = isVariable(secret) && !isRef(secret) ? 'The secret comes from a variable of the workflow. Change it where the variable gets its value.'
        : a[`${f.account}.$`] !== undefined || a['oAuthTokenUrl.$'] !== undefined || isVariable(a[f.account]) || isVariable(a.oAuthTokenUrl) ? 'The account or the token address comes from a variable, which Parameter Storage can\'t hold.'
          : !str(a[f.account]) || (kind === 'oauth' && !str(a.oAuthTokenUrl)) ? 'The step is not set up completely. Finish it in SailPoint.'
            : kind === 'oauth' && !LOCATION[loc.toLowerCase()] ? 'The step doesn\'t say where the client id is sent. Choose it in SailPoint first.'
              : storage === 'no' ? `${client.tenantName} has no Parameter Storage, and SailPoint takes no secret for a workflow step from another program.` : undefined;
      places.push(place(w, s, { kind, where: `${s.name}, ${f.secret}`, account: str(a[f.account]), address: str(a.url) || str(a.oAuthTokenUrl), ...(readable ? { readable } : {}), ...(byHand ? { byHand } : {}) }));
    }
  }
  for (const p of params) {
    const s = SECRET_OF[String(p.type)];
    const open = isObj(p.publicFields) ? p.publicFields : {};
    if (!s || !(hit(p.name, p.description, ...Object.values(open)) || [...(urls.get(String(p.id)) ?? [])].some((u) => hit(u)))) continue;
    places.push({ id: `parameter:${p.id}`, how: 'parameter', objectId: String(p.id), name: String(p.name), where: s.field, kind: s.kind, account: str(open.username) || str(open.clientId) || str(open.headerName) || str(open.accountId),
      address: str(open.tokenURL) || [...(urls.get(String(p.id)) ?? [])][0] || '', usedBy: [...(users.get(String(p.id)) ?? [])].sort(), seen: hash([p.name, p.type, open]) });
  }
  for (const x of sources) {
    const a = isObj(x.connectorAttributes) ? x.connectorAttributes : {};
    const texts: string[] = [];
    const walk = (v: unknown) => { if (typeof v === 'string') { if (/[.:@\\]/.test(v) && v.length < 300) texts.push(v); } else if (Array.isArray(v)) v.forEach(walk); else if (isObj(v)) Object.values(v).forEach(walk); };
    walk(a);
    if (!hit(x.name, a.username, a.user, a.client_id, a.clientId, ...texts)) continue;
    for (const p of secretPaths({ connectorAttributes: a }, names)) {
      const where = p.join('.');
      const simple = p.length === 2 && typeof p[1] === 'string';
      places.push({ id: `source:${x.id}:${where}`, how: 'source', objectId: String(x.id), name: String(x.name), where, kind: 'password', account: str(a.username) || str(a.user) || str(a.client_id) || str(a.clientId),
        address: str(a.genericWebServiceBaseUrl) || str(a.url) || str(a.host) || texts.find((t) => t.toLowerCase().includes(want)) || '', seen: hash([x.name, a.username, a.url]),
        ...(simple ? {} : { byHand: 'The secret is inside a list, which SailPoint only changes on the page of the source.' }) });
    }
  }
  places.sort((a, b) => ['parameter', 'step', 'source'].indexOf(a.how) - ['parameter', 'step', 'source'].indexOf(b.how) || a.name.localeCompare(b.name) || a.where.localeCompare(b.where));
  return { places, read: { workflows: workflows.length, sources: sources.length, parameters: params.length }, storage, readable: places.filter((p) => p.readable).length };
}

function place(w: any, s: { path: string[]; name: string; step: any }, more: Pick<Place, 'kind' | 'where' | 'account' | 'address'> & Partial<Place>): Place {
  return { id: `step:${w.id}:${s.path.slice(1).join('/')}`, how: 'step', objectId: String(w.id), name: String(w.name), enabled: w.enabled === true, seen: hash(s.step), path: s.path, ...more };
}

/** The name of a header that looks like a credential typed as text, or null. */
function typedHeader(h: unknown): string | null {
  for (const [k, v] of Object.entries(isObj(h) ? h : {})) if (/^(authorization|x-api-key|api-?key|x-auth-token|.*token)$/i.test(k) && typeof v === 'string' && v.trim().length > 7 && !isVariable(v)) return k;
  return null;
}

/** The secret fields of a parameter, sealed for SailPoint's enclave: only it can open them. */
export async function sealFor(client: IscClient, fields: Record<string, string>): Promise<string> {
  const mine = createECDH('secp384r1');
  mine.generateKeys();
  const key = `${mine.getPublicKey().toString('base64url')}==`;
  const doc = str((await getNamed<any>(client, 'Ask Parameter Storage for its key', 'parameter_attestation', {}, { key }))?.attestationDocument);
  const d = Buffer.from(doc, 'base64url');
  // The document names its key and the number SailPoint finds it by. A P-384 key is 97 bytes and starts with 4.
  const at = d.indexOf('public_key') + 'public_key'.length + 2;
  const theirs = d.subarray(at, at + 97);
  const id = /"ikid":"([^"]+)"/.exec(d.toString('latin1'))?.[1];
  if (d.indexOf('public_key') < 0 || theirs.length !== 97 || theirs[0] !== 4 || !id) throw new IscError(`Parameter Storage of ${client.tenantName} answered with a key this version can't read. Nothing was sent.`);
  const secret = createHash('sha256').update(Buffer.concat([Buffer.from([0, 0, 0, 1]), mine.computeSecret(theirs), Buffer.from('parameter-storage')])).digest();
  const head = Buffer.from(JSON.stringify({ alg: 'dir', enc: 'A256GCM', 'ingress-key-id': id })).toString('base64url');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secret, iv);
  c.setAAD(Buffer.from(head));
  const text = Buffer.concat([c.update(JSON.stringify(fields)), c.final()]);
  return [head, '', iv.toString('base64url'), text.toString('base64url'), c.getAuthTag().toString('base64url')].join('.');
}

/** The step as version 3 of the action writes it, reading from the parameters. Everything else of it stays. */
export function movedStep(step: any, kind: 'header' | 'basic' | 'oauth', parameterId: string, scopesId?: string): any {
  const attributes = Object.fromEntries(Object.entries(step.attributes ?? {}).filter(([k]) => !/^(authenticationType|oAuth|basicAuth|headerAuth)/.test(k)));
  const p = PARAMETER[kind];
  return { ...step, versionNumber: 3, attributes: { ...attributes, param_authenticationRef: kind, [p.field]: { paramID: parameterId, paramType: p.type, mapping: p.mapping },
    ...(scopesId ? { [SCOPES.field]: { paramID: scopesId, paramType: SCOPES.type, mapping: SCOPES.mapping } } : {}) } };
}

export interface PlaceResult { id: string; ok: boolean; text: string }
export interface Undo { workflowId: string; name: string; path: string[]; before: any; after: string }
export interface ReplaceState { /** Parameters made or used for moved steps, by what they hold. */ made: Record<string, { id: string; name: string }>; undo: Undo[] }

const at = (definition: any, path: string[]): any => path.reduce((v: any, k) => (v === undefined || v === null ? undefined : v[k]), definition);
const pointer = (path: string[]): string => `/definition/${path.map((k) => k.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;
const say = (e: unknown): string => { const p = (e as { plain?: { text: string; next: string } })?.plain; return (p ? `${p.text} ${p.next}` : String((e as Error)?.message ?? e)).slice(0, 400); };

/** Changes one step: off while it is written, and on again as before. */
async function writeStep(client: IscClient, w: any, path: string[], value: any): Promise<string> {
  const patch = (what: string, ops: unknown[]) => callNamed<any>(client, what, 'PATCH', 'workflow', { id: String(w.id) }, { data: ops, headers: JSON_PATCH });
  const on = w.enabled === true;
  if (on) await patch(`Switch off workflow ${w.name}`, [{ op: 'replace', path: '/enabled', value: false }]);
  try {
    await patch(`Change workflow ${w.name}`, [{ op: 'replace', path: pointer(path), value }]);
  } finally {
    if (on) await patch(`Switch on workflow ${w.name}`, [{ op: 'replace', path: '/enabled', value: true }]);
  }
  const now = await getNamed<any>(client, `Read back workflow ${w.name}`, 'workflow', { id: String(w.id) });
  if (on && now.enabled !== true) throw new IscError(`${w.name} was on before and is off now. Switch it on in SailPoint.`);
  return hash(at(now.definition, path));
}

/** Replaces the credential in these places. Each is on its own: one that fails doesn't stop the others. */
export async function replaceIn(client: IscClient, places: Place[], value: string, o: { owner: string; label: string; state: ReplaceState; save: () => void; step?: (s: string) => void }): Promise<PlaceResult[]> {
  const out: PlaceResult[] = [];
  let params: any[] | null = null;
  const parameters = async () => (params ??= await listNamed<any>(client, 'Read Parameter Storage', 'parameters'));
  const create = async (name: string, type: string, publicFields: object, secret?: Record<string, string>): Promise<{ id: string; name: string }> => {
    const taken = new Set((await parameters()).map((p) => String(p.name).toLowerCase()));
    let free = name.slice(0, 110);
    for (let n = 2; taken.has(free.toLowerCase()); n += 1) free = `${name.slice(0, 110)} ${n}`;
    const r = (await callNamed<any>(client, `Create parameter ${free}`, 'POST', 'parameters', {}, { data: { ownerId: o.owner, name: free, description: 'Made by ISC Deployment Manager', type, publicFields, privateFields: await sealFor(client, secret ?? {}) } })).data;
    const made = { id: String(r.id), name: String(r.name ?? free) };
    params!.push({ ...made, type });
    return made;
  };
  const fresh = new Set<string>();
  for (const p of places) {
    o.step?.(`Replacing it in ${p.name} (${out.length + 1} of ${places.length})`);
    try {
      if (p.byHand) { out.push({ id: p.id, ok: false, text: 'Change this one in SailPoint.' }); continue; }
      if (p.how === 'parameter') {
        const now = (await parameters()).find((x) => String(x.id) === p.objectId);
        if (!now) throw new IscError('This parameter is no longer there.');
        if (hash([now.name, now.type, isObj(now.publicFields) ? now.publicFields : {}]) !== p.seen) throw new IscError('Somebody changed this parameter after the approval. Look at it, then search and ask again.');
        await callNamed(client, `Replace the secret of ${p.name}`, 'PATCH', 'parameter', { id: p.objectId }, { data: { privateFields: await sealFor(client, { [p.where]: value }) }, headers: { 'Content-Type': 'application/json' } });
        out.push({ id: p.id, ok: true, text: `Replaced once.${p.usedBy?.length ? ` ${p.usedBy.length} workflow${p.usedBy.length === 1 ? ' uses' : 's use'} the new one from now on.` : ''}` });
      } else if (p.how === 'source') {
        const now = await getNamed<any>(client, `Read source ${p.name}`, 'source', { id: p.objectId });
        const a = now.connectorAttributes ?? {};
        if (hash([now.name, a.username, a.url]) !== p.seen) throw new IscError('Somebody changed this source after the approval. Look at it, then search and ask again.');
        await callNamed(client, `Replace the secret of ${p.name}`, 'PATCH', 'source', { id: p.objectId }, { data: [{ op: 'replace', path: `/${p.where.replace(/\./g, '/')}`, value }], headers: JSON_PATCH });
        const t = await testSource(client, p.objectId, p.name);
        out.push(/SUCCESS/i.test(t.status) ? { id: p.id, ok: true, text: 'Replaced. The connection test passed.' } : { id: p.id, ok: false, text: `Replaced, but the connection test failed: ${(t.details || t.status).slice(0, 200)}` });
      } else {
        const w = await getNamed<any>(client, `Read workflow ${p.name}`, 'workflow', { id: p.objectId });
        const old = at(w.definition, p.path!);
        if (!old || hash(old) !== p.seen) throw new IscError('Somebody changed this step after the approval. Look at it, then search and ask again.');
        const kind = p.kind as 'header' | 'basic' | 'oauth';
        const a = old.attributes ?? {};
        const open: Record<string, string> = kind === 'oauth' ? { clientId: p.account, tokenURL: str(a.oAuthTokenUrl), credentialLocation: LOCATION[str(a.oAuthCredentialLocation).toLowerCase()] } : kind === 'basic' ? { username: p.account } : { headerName: p.account };
        const id = hash([kind, open]);
        const secret = { [PARAMETER[kind].secret]: value };
        const have = o.state.made[id];
        if (!have) { o.state.made[id] = await create(`${o.label} (${p.account})`, PARAMETER[kind].type, open, secret); o.save(); fresh.add(id); }
        else if (!fresh.has(id)) { await callNamed(client, `Replace the secret of ${have.name}`, 'PATCH', 'parameter', { id: have.id }, { data: { privateFields: await sealFor(client, secret) }, headers: { 'Content-Type': 'application/json' } }); fresh.add(id); }
        let scopes: { id: string; name: string } | undefined;
        if (kind === 'oauth' && str(a.oAuthScope).trim()) {
          const sid = hash(['scopes', a.oAuthScope]);
          scopes = o.state.made[sid] ?? await create(`${o.label} scopes`, SCOPES.type, { scopes: str(a.oAuthScope).split(/[\s,]+/).filter(Boolean) });
          o.state.made[sid] = scopes; o.save();
        }
        // Written down first: whatever happens during the change, it can be put back.
        const u: Undo = { workflowId: p.objectId, name: p.name, path: p.path!, before: old, after: '' };
        o.state.undo.push(u); o.save();
        u.after = await writeStep(client, w, p.path!, movedStep(old, kind, o.state.made[id].id, scopes?.id)); o.save();
        out.push({ id: p.id, ok: true, text: `Moved to the parameter "${o.state.made[id].name}".${w.enabled ? ' It was on, and is on again.' : ''}` });
      }
    } catch (e) {
      out.push({ id: p.id, ok: false, text: say(e) });
    }
  }
  return out;
}

/** Puts moved steps back as they were. One somebody changed since then is left alone. */
export async function undoMoves(client: IscClient, state: ReplaceState, step: (s: string) => void = () => undefined): Promise<PlaceResult[]> {
  const out: PlaceResult[] = [];
  for (const u of [...state.undo].reverse()) {
    const id = `step:${u.workflowId}:${u.path.slice(1).join('/')}`;
    step(`Putting back ${u.name}`);
    try {
      const w = await getNamed<any>(client, `Read workflow ${u.name}`, 'workflow', { id: u.workflowId });
      const now = at(w.definition, u.path);
      if (hash(now) === hash(u.before)) { out.push({ id, ok: true, text: 'As it was before.' }); continue; }
      if (u.after && hash(now) !== u.after) throw new IscError('Somebody changed this step since then, so it is left as it is.');
      await writeStep(client, w, u.path, u.before);
      out.push({ id, ok: true, text: 'Put back.' });
    } catch (e) { out.push({ id, ok: false, text: say(e) }); }
  }
  return out;
}

/** Which steps somebody has changed in SailPoint since the approval, for the ones the app can't change. */
export async function checkByHand(client: IscClient, places: Place[]): Promise<PlaceResult[]> {
  const out: PlaceResult[] = [];
  const read = new Map<string, any>();
  for (const p of places.filter((x) => x.byHand && x.how === 'step')) {
    try {
      const w = read.get(p.objectId) ?? await getNamed<any>(client, `Read workflow ${p.name}`, 'workflow', { id: p.objectId });
      read.set(p.objectId, w);
      const now = at(w.definition, p.path!);
      const a = now?.attributes ?? {};
      const left = Object.values(STEP).some((f) => typeof a[f.secret] === 'string' && !!a[f.secret].trim() && !isRef(a[f.secret]) && !isVariable(a[f.secret])) || !!typedHeader(a.requestHeaders);
      out.push(hash(now) === p.seen ? { id: p.id, ok: false, text: 'Not changed yet.' } : left ? { id: p.id, ok: false, text: 'Changed, but a secret stands in it as readable text. Save the step in SailPoint\'s own editor.' } : { id: p.id, ok: true, text: 'Changed in SailPoint.' });
    } catch (e) { out.push({ id: p.id, ok: false, text: say(e) }); }
  }
  return out;
}
