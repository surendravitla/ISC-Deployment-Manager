/**
 * Workflows, written without losing their secrets or their triggers' setup.
 *
 * SailPoint won't update a workflow that is switched on, and a full update without a step's secret reference
 * removes the secret; a plain-text secret can't be passed through the API at all. So an update reads the target's
 * own workflow, carries its `$.secrets.<id>` references over at the same step and field, switches it off for the
 * update and puts its state back. A secret the target doesn't have yet can only be entered in SailPoint: the
 * workflow is then left switched off until someone does.
 */
import { IscClient, IscError } from './client';
import { JSON_PATCH, callNamed, getNamed, listNamed } from './endpoints';
import { withOwnerOf } from './objectapi';

const SECRET_REF = /^\$\.secrets\.[A-Za-z0-9-]+$/;
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Secret references by "step > field path" (the field path inside the step). */
export function secretRefs(definition: any): Map<string, string> {
  const out = new Map<string, string>();
  const steps = definition?.steps ?? {};
  for (const [step, body] of Object.entries(steps)) {
    const walk = (v: unknown, p: string) => {
      if (typeof v === 'string' && SECRET_REF.test(v)) out.set(`${step} > ${p}`, v);
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
      else if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k);
    };
    walk(body, '');
  }
  return out;
}

/** Parameter storage references (paramID values) anywhere in a definition. */
export function paramRefs(definition: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) { if (k === 'paramID' && typeof x === 'string') { if (x.trim()) out.add(x); } else walk(x); }
  };
  walk(definition);
  return [...out];
}

const plainId = (id: unknown): string => String(id ?? '').replace(/-/g, '').toLowerCase();

/** The workflows a workflow starts from its own steps: those of `known` (id to key) whose id stands anywhere in its steps. Never itself. */
export function workflowsCalled(key: string, definition: unknown, known: Map<string, string>): string[] {
  const text = JSON.stringify((definition as { steps?: unknown } | undefined)?.steps ?? {});
  const ids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{32}\b/gi) ?? [];
  return [...new Set(ids.map((id) => known.get(plainId(id))).filter((k): k is string => !!k && k.toLowerCase() !== key.toLowerCase()))].sort();
}
export const idKey = plainId;
/** Ids of workflows in the addresses a workflow calls that belong to none of `known`. */
export function workflowsUnknown(definition: unknown, known: Map<string, string>): string[] {
  const text = JSON.stringify((definition as { steps?: unknown } | undefined)?.steps ?? {});
  return [...new Set([...text.matchAll(/\/workflows\/(?:execute\/(?:external|test)\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi)].map((m) => m[1]).filter((id) => !known.has(plainId(id))))];
}

export interface WorkflowPlan {
  key: string;
  name: string;
  create: boolean;
  enabledInTarget: boolean;
  enabledInSandbox: boolean;
  /** On in the target: switched off for a few seconds while it updates; triggers in that time are lost. */
  switchOff: boolean;
  /** Left off after the deploy, because a secret it needs, or its trigger's credentials, come from SailPoint first. */
  staysOff: boolean;
  /** New, on in the sandbox, started from outside: SailPoint switches it on only once its trigger has credentials there. */
  needsCredentials?: boolean;
  /** Secret references carried over from the target, by step and field. */
  kept: string[];
  /** Secrets the target doesn't have at that step and field: entered in SailPoint after the deploy. */
  enterAfter: string[];
  /** A step with a new secret in a workflow that is on in the target: its own high-risk line. */
  newSecretWhileOn: boolean;
  /** Parameter names it uses that the target doesn't have (Needs fixing). */
  missingParameters: string[];
  /** Secret references of the target's own that Values per tenant gave. */
  given?: string[];
  interactive: boolean;
  hasHttpAction: boolean;
}

export function planWorkflow(key: string, sandbox: any, target: any | null, targetParams: Set<string>, sandboxParams: Map<string, string>, given: string[] = []): WorkflowPlan {
  const name = String(sandbox?.name ?? key.split('::')[1]);
  const sRefs = secretRefs(sandbox?.definition);
  const tRefs = target ? secretRefs(target.definition) : new Map<string, string>();
  const kept = [...sRefs.keys()].filter((k) => tRefs.has(k));
  const enterAfter = [...sRefs.keys()].filter((k) => !tRefs.has(k) && !given.includes(sRefs.get(k)!));
  const enabledInTarget = !!target?.enabled;
  const enabledInSandbox = !!sandbox?.enabled;
  const missingParameters = paramRefs(sandbox?.definition).map((id) => sandboxParams.get(id) ?? id).filter((n) => !targetParams.has(n));
  const needsCredentials = !target && enabledInSandbox && sandbox?.trigger?.type === 'EXTERNAL';
  return {
    key, name, create: !target, enabledInTarget, enabledInSandbox,
    switchOff: !!target && enabledInTarget,
    staysOff: (enterAfter.length > 0 && enabledInSandbox) || needsCredentials,
    ...(needsCredentials ? { needsCredentials } : {}),
    kept, enterAfter,
    newSecretWhileOn: enterAfter.length > 0 && enabledInTarget,
    missingParameters,
    ...(given.length ? { given } : {}),
    interactive: sandbox?.trigger?.attributes?.id === 'idn:interactive-process-launched',
    hasHttpAction: JSON.stringify(sandbox?.definition ?? {}).includes('sp:http'),
  };
}

/** The sandbox's definition with the target's own secret references, and the unmatched secret fields left out. */
export function withTargetSecrets(definition: any, target: any | null, given: string[] = []): any {
  const def = structuredClone(definition ?? {});
  const tRefs = target ? secretRefs(target.definition) : new Map<string, string>();
  for (const [step, body] of Object.entries(def.steps ?? {})) {
    const walk = (parent: any, k: string | number, p: string) => {
      const v = parent[k];
      if (typeof v === 'string' && SECRET_REF.test(v)) {
        if (given.includes(v)) return;
        const mine = tRefs.get(`${step} > ${p}`);
        if (mine) parent[k] = mine; else if (Array.isArray(parent)) parent[k as number] = ''; else delete parent[k];
      } else if (Array.isArray(v)) v.forEach((_, i) => walk(v, i, `${p}[${i}]`));
      else if (isObj(v)) for (const kk of Object.keys(v)) walk(v, kk, p ? `${p}.${kk}` : kk);
    };
    for (const kk of Object.keys(body as any)) walk(body, kk, kk);
  }
  return def;
}

/** Replaces parameter storage ids by the target's ids for the same names. */
export function withTargetParameters(definition: any, sandboxParams: Map<string, string>, targetParams: Map<string, string>): any {
  const def = structuredClone(definition ?? {});
  const walk = (v: any) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) {
      if (k === 'paramID' && typeof x === 'string') { const n = sandboxParams.get(x); const id = n ? targetParams.get(n) : undefined; if (id) v[k] = id; }
      else walk(x);
    }
  };
  walk(def);
  return def;
}

export async function parameters(client: IscClient): Promise<{ byId: Map<string, string>; byName: Map<string, string> }> {
  const list = await listNamed<any>(client, 'List workflow parameters', 'parameters').catch(() => [] as any[]);
  return { byId: new Map(list.map((p) => [String(p.id), String(p.name)])), byName: new Map(list.map((p) => [String(p.name), String(p.id)])) };
}

/** Form definition ids used by steps that show a form. */
export function formRefs(definition: any): string[] {
  const out = new Set<string>();
  const walk = (v: any) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) { if (k === 'formDefinitionId' && typeof x === 'string' && x) out.add(x); else walk(x); }
  };
  walk(definition);
  return [...out];
}

/** A copy with every mention of the sandbox workflow's id (with or without dashes) replaced by the new id. */
export function withOwnId(v: any, sandboxId: string, newId: string): any {
  const plainOld = sandboxId.replace(/-/g, '');
  const plainNew = newId.replace(/-/g, '');
  const swap = (t: string) => t.split(sandboxId).join(newId).split(plainOld).join(plainNew);
  if (typeof v === 'string') return swap(v);
  if (Array.isArray(v)) return v.map((x) => withOwnId(x, sandboxId, newId));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withOwnId(x, sandboxId, newId)]));
  return v;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface WorkflowWriteResult { id: string; action: 'create' | 'update'; staysOff: boolean; /** Why it was left off. */ offFor?: 'credentials' | 'secret'; restoredAfterFailure?: boolean; launcher?: string }

/**
 * Creates or updates one workflow. body: the sandbox workflow with references already translated for the target.
 * Update: switch off if on, full update with the target's secret references, then on or off as the sandbox has it
 * (off when a secret must be entered first). A failure while switched off puts the old state back.
 */
export async function writeWorkflow(client: IscClient, body: any, targetId: string | null, plan: WorkflowPlan,
  o: {
    pauseMs?: number; sandboxParams?: Map<string, string>; targetParams?: Map<string, string>; launchers?: boolean; say?: (s: string) => void;
    /** Sandbox form id to target form id, for steps that show a form. */
    forms?: Map<string, string>;
    /** Called as soon as a launcher exists, so a rollback can find it. */
    onLauncher?: (id: string, name: string) => void;
  } = {}): Promise<WorkflowWriteResult> {
  if (o.forms?.size) {
    let def = body.definition;
    for (const [from, to] of o.forms) def = withOwnId(def, from, to);
    body = { ...body, definition: def };
  }
  const settle = o.pauseMs ?? 1000;
  const fields = ['name', 'description', 'owner', 'definition', 'trigger'];
  const wantOn = plan.enabledInSandbox && !plan.staysOff && !(plan.create && plan.enterAfter.length);
  if (!targetId) {
    const b: any = Object.fromEntries(fields.filter((f) => body[f] !== undefined).map((f) => [f, body[f]]));
    b.definition = withTargetSecrets(withTargetParameters(b.definition, o.sandboxParams ?? new Map(), o.targetParams ?? new Map()), null, plan.given);
    b.enabled = false;
    const made = (await withOwnerOf(b, (data) => callNamed<any>(client, `Create workflow ${plan.name}`, 'POST', 'workflows', {}, { data }))).data;
    const id = String(made.id);
    let launcher: string | undefined;
    let leftOff = false;
    // A new workflow is all or nothing: when a later step fails, what was just created is deleted again.
    try {
      // The trigger can name the workflow itself (an external trigger's URL, an interactive launcher's filter on
      // workflowid). Those still hold the sandbox id: point them at the new workflow.
      const sandboxId = String(body.id ?? '');
      const attrs = made?.trigger?.attributes ?? b?.trigger?.attributes;
      const pointed = sandboxId ? withOwnId(attrs, sandboxId, id) : attrs;
      if (sandboxId && JSON.stringify(pointed) !== JSON.stringify(attrs)) {
        await callNamed(client, `Point ${plan.name}'s trigger at itself`, 'PATCH', 'workflow', { id }, { data: [{ op: 'replace', path: '/trigger/attributes', value: pointed }], headers: JSON_PATCH });
      }
      if (o.launchers && plan.interactive) launcher = await makeLauncher(client, id, plan.name, body.description, o.onLauncher);
      if (wantOn) leftOff = !(await turnOn(client, id, plan.name));
    } catch (e) {
      const left: string[] = [];
      // SailPoint can make the launcher and its answer get lost.
      if (!launcher && o.launchers && plan.interactive) {
        try { launcher = (await listNamed<any>(client, 'List launchers', 'launchers')).find((l) => String(l?.reference?.id ?? '') === id)?.id; } catch { left.push('its launcher, if there is one'); }
      }
      if (launcher) {
        try { await callNamed(client, `Delete launcher for ${plan.name}`, 'DELETE', 'launcher', { id: launcher }); } catch { left.push(`its launcher (${launcher})`); }
      }
      try { await callNamed(client, `Delete workflow ${plan.name}`, 'DELETE', 'workflow', { id }); } catch { left.push(`the workflow (${id})`); }
      (e as Error).message += left.length
        ? ` Could not delete again what was just created: ${left.join(' and ')}; delete it in ${client.tenantName}.`
        : ` The new workflow${launcher ? ' and its launcher were' : ' was'} deleted again, so nothing of it is left in ${client.tenantName}.`;
      throw e;
    }
    return { id, action: 'create', staysOff: leftOff || (!wantOn && plan.enabledInSandbox), offFor: leftOff || plan.needsCredentials ? 'credentials' : 'secret', launcher };
  }

  const current = await getNamed<any>(client, `Read workflow ${plan.name}`, 'workflow', { id: targetId });
  const before = secretRefs(current.definition);
  const b: any = Object.fromEntries(fields.map((f) => [f, body[f] ?? current[f]]));
  // Taken out in the sandbox: emptied here too. The others are never empty.
  if (!body.description && current.description) b.description = '';
  // The trigger may name the sandbox workflow itself: point it at the target's own workflow.
  if (body.id && b.trigger) b.trigger = withOwnId(b.trigger, String(body.id), targetId);
  b.definition = withTargetSecrets(withTargetParameters(b.definition, o.sandboxParams ?? new Map(), o.targetParams ?? new Map()), current, plan.given);
  b.enabled = false;
  const wasOn = !!current.enabled;
  if (wasOn) {
    o.say?.(`Switching ${plan.name} off for its update`);
    await setEnabled(client, targetId, plan.name, false);
    await pause(settle);
  }
  try {
    await withOwnerOf(b, (data) => callNamed(client, `Update workflow ${plan.name}`, 'PUT', 'workflow', { id: targetId }, { data }));
  } catch (e) {
    if (wasOn) {
      try { await setEnabled(client, targetId, plan.name, true); } catch { /* reported below */ }
      (e as Error).message += ` ${plan.name} was switched back on as it was.`;
    }
    throw e;
  }
  const after = await getNamed<any>(client, `Read back workflow ${plan.name}`, 'workflow', { id: targetId });
  const afterRefs = secretRefs(after.definition);
  const lost = plan.kept.filter((k) => before.get(k) && afterRefs.get(k) !== before.get(k));
  if (lost.length) {
    throw new IscError(`${plan.key}: the secret reference at ${lost.join(', ')} is gone after the update. The deploy stopped; enter the secret again in SailPoint, then roll back or continue. It was left switched off.`);
  }
  // Created by this deployment before it was interrupted: its launcher may be missing still.
  if (plan.create && o.launchers && plan.interactive && !(await listNamed<any>(client, 'List launchers', 'launchers')).some((l) => String(l?.reference?.id ?? '') === targetId)) {
    await makeLauncher(client, targetId, plan.name, body.description, o.onLauncher);
  }
  const leftOff = wantOn && !(await turnOn(client, targetId, plan.name));
  return { id: targetId, action: 'update', staysOff: leftOff || (!wantOn && plan.enabledInSandbox), offFor: leftOff ? 'credentials' : 'secret' };
}

async function makeLauncher(client: IscClient, id: string, name: string, description: unknown, tell?: (id: string, name: string) => void): Promise<string> {
  const l = (await callNamed<any>(client, `Create launcher for ${name}`, 'POST', 'launchers', {}, {
    data: { name, description: String(description ?? ''), type: 'INTERACTIVE_PROCESS', disabled: true, reference: { type: 'WORKFLOW', id }, config: '{}' },
  })).data;
  const launcher = String(l?.id ?? '');
  if (launcher) tell?.(launcher, name);
  return launcher;
}

/** Switches a workflow on. False: SailPoint wants credentials for its external trigger first, which only a person makes there. */
async function turnOn(client: IscClient, id: string, name: string): Promise<boolean> {
  try { await setEnabled(client, id, name, true); return true; } catch (e) {
    if (/External Trigger OAuth credentials/i.test((e as Error).message)) return false;
    throw e;
  }
}

async function setEnabled(client: IscClient, id: string, name: string, on: boolean): Promise<void> {
  await callNamed(client, `Switch ${name} ${on ? 'on' : 'off'}`, 'PATCH', 'workflow', { id }, { data: [{ op: 'replace', path: '/enabled', value: on }], headers: JSON_PATCH });
}
