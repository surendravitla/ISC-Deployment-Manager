import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FrameService } from '../../frame.service';
import { IconComponent } from '../../ui/icon.component';
import { ApprovalLevel, ChangeWindow, Checks, ConnectionGroup, ConnectionState, Credential, FeatureInfo, FreezePeriod, JobRecord, OwnerChoice, PlatformView, SafetyView, Settings, SettingsView, Substitution } from '../deployments.models';
import { DeploymentsApiService } from '../deployments-api.service';
import { typeLabel, when } from '../deployments.utils';
import { PipelineKeysComponent } from '../pipeline-keys/pipeline-keys.component';
import { NamesSettingsComponent } from '../names-settings/names-settings.component';
import { ValueTableComponent, inTable } from '../value-table/value-table.component';

/** One environment's values, as rows the screen can edit (saved as { name: { substitutions } }). */
interface EnvRows { name: string; substitutions: Substitution[]; }

export const SETTINGS_GROUPS: { id: string; label: string; sections: { id: string; label: string }[] }[] = [
  { id: 'setup', label: 'Setup', sections: [
    { id: 'storage', label: 'Where deployments are kept' }, { id: 'connections', label: 'Connections' },
    { id: 'stages', label: 'Deployment path' }, { id: 'features', label: 'Features' }] },
  { id: 'rules', label: 'Rules', sections: [
    { id: 'checks', label: 'Checks' }, { id: 'practice', label: 'Good practice' }, { id: 'own', label: 'Your own checks after a deploy' }, { id: 'deploy', label: 'Deploying' }, { id: 'people', label: 'People and approvals' },
    { id: 'rights', label: 'Deploy rights' }, { id: 'when', label: 'Deploy windows' }] },
  { id: 'tenant', label: 'Per tenant', sections: [
    { id: 'env', label: 'Values per tenant' }, { id: 'names', label: 'Names per tenant' }, { id: 'owners', label: 'Owners in each tenant' }, { id: 'secrets', label: 'Secrets' }] },
  { id: 'tools', label: 'Connected tools', sections: [
    { id: 'git', label: 'Git' }, { id: 'pipelines', label: 'Pipelines' }, { id: 'notify', label: 'Notifications' }, { id: 'tickets', label: 'Change tickets' }, { id: 'evidence', label: 'Evidence' }] },
  { id: 'upkeep', label: 'Upkeep', sections: [
    { id: 'schedules', label: 'Drift and daily summary' }, { id: 'limits', label: 'Limits and links' }, { id: 'platform', label: 'SailPoint platform' }] },
];
export const SETTINGS_SECTIONS = SETTINGS_GROUPS.flatMap((g) => g.sections);

/** Which section of the page a part of the settings belongs to, for the "Unsaved" marks. The longest match wins. */
const SECTION_OF: [string, string][] = [
  ['extras.features', 'features'], ['extras.network_address', 'features'],
  ['extras.tenant_values', 'env'], ['extras.object_names', 'names'], ['extras.never_deploy', 'env'], ['extras.source_keeps', 'env'], ['extras.secret_env', 'secrets'], ['extras.git', 'git'], ['extras.pipeline_people', 'pipelines'],
  ['checks', 'checks'], ['locked_checks', 'checks'], ['deploy', 'deploy'], ['people', 'people'],
  ['change_windows', 'when'], ['freeze_periods', 'when'], ['smoke_checks', 'own'], ['practices', 'practice'], ['deploy_rights', 'rights'], ['environments', 'env'], ['evidence.keep_copies_days', 'storage'], ['evidence.keep_deployments_days', 'storage'], ['evidence.clean_live', 'storage'], ['evidence', 'evidence'], ['drift', 'schedules'],
  ['digest', 'schedules'], ['notifications', 'notify'], ['ticket', 'tickets'], ['stages', 'stages'],
  ['limits', 'limits'], ['app_url', 'limits'], ['links', 'limits'], ['default_canaries', 'limits'],
];

/** The places where two values differ. A missing, null or undefined field is the same thing; a list of names counts once. */
export function differences(a: unknown, b: unknown, path = ''): string[] {
  const none = (x: unknown) => x === undefined || x === null;
  if (none(a) && none(b)) return [];
  const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object';
  const plain = (x: unknown) => Array.isArray(x) && x.every((y) => !obj(y));
  if (!obj(a) || !obj(b) || Array.isArray(a) !== Array.isArray(b) || (plain(a) && plain(b))) return JSON.stringify(a) === JSON.stringify(b) ? [] : [path];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => differences(a[k], b[k], path ? `${path}.${k}` : k));
}

type Strictness = 'none' | 'second' | 'strict' | 'custom';

const at = (o: unknown, path: string): unknown => path.split('.').reduce((x: any, k) => x?.[k], o);

/** A setting's value in a few words. */
export function said(v: unknown): string {
  if (v === true) return 'On';
  if (v === false) return 'Off';
  if (v === undefined || v === null || v === '') return 'Not set';
  if (Array.isArray(v)) return v.length ? (v.every((x) => typeof x !== 'object') ? v.join(', ') : `${v.length} ${v.length === 1 ? 'entry' : 'entries'}`) : 'None';
  if (typeof v === 'object') return 'Set';
  const t = String(v).replace(/_/g, ' ');
  return t.length > 60 ? `${t.slice(0, 57)}...` : t;
}

/** What the page calls the settings whose own name says too little. */
const CHANGE_LABELS: Record<string, string> = {
  'people.levels.levels': 'Levels of approval', 'people.levels.other_levels': 'Levels of approval, other targets', 'people.levels.check': 'The developer writes notes first', 'people.valid_days_production': 'An approval for Production is valid for (days)',
  'people.forbid_approver_as_deployer': "Approvers can't deploy what they approved", 'people.guard_identity_profiles': 'Identity profiles need more care', 'people.require_ticket': 'A change ticket is needed',
  'people.reminder_hours': 'Remind approvers after (hours)', 'people.valid_days': 'An approval is valid for (days), other targets',
  'people.open_listed_only': 'Tenant admins need to be listed too',
  'deploy.respect_confighub_approvals': 'Respect Configuration Hub approvals', 'deploy.read_only': 'Read-only mode',
  'checks.config_check_after_deploy': 'Full configuration check after deploy', 'checks.import_preview': 'SailPoint import preview',
  'checks.verify_wait_seconds': 'Wait before verifying (seconds)', 'checks.on_verify_failure': 'If verification fails',
  'checks.access_impact': 'Who gains or loses access', 'checks.sod': 'Separation of duties',
  'extras.git.deploy_from': 'Deployments may come from', 'extras.git.read_branch': 'Branch to deploy from', 'extras.git.subfolder': 'Folder in the repository',
  'extras.source_keeps': 'Parts of a source each tenant looks after', 'extras.network_address': "This computer's address",
};

const FEATURE_GROUPS: { label: string; about: string; ids: string[] }[] = [
  { label: 'Most teams need these', about: 'For moving roles, sources and workflows between tenants that are not exactly alike.', ids: ['owner_choice', 'tenant_values', 'object_names', 'source_route', 'workflow_route'] },
  { label: 'Git and pipelines', about: 'Keep the configuration as files, deploy from them, and see here what pipelines deploy.', ids: ['git_export', 'git_deploy', 'pipeline_records'] },
  { label: 'More kinds of objects', about: 'Switch one on when you deploy that kind.', ids: ['source_details', 'identity_attributes', 'machine_classification', 'connector_files', 'custom_connectors', 'workflow_launchers', 'workflow_parameters', 'trigger_subscriptions', 'service_desk', 'applications', 'password_policies', 'password_instructions', 'notification_templates', 'branding'] },
  { label: 'Settings of the whole tenant', about: 'These change things for everyone in the target tenant.', ids: ['org_settings', 'org_network', 'org_sign_in', 'access_request_settings'] },
  { label: 'Deleting and replacing', about: 'What these do can be hard or impossible to undo.', ids: ['deletes', 'retire', 'secret_replace'] },
  { label: 'Finding and checking', about: 'How things are matched between tenants, and extra notes on the plan.', ids: ['owner_alias', 'entitlement_values', 'safety_check', 'deprecation_notes'] },
];

export const EVENT_LABELS: { id: string; label: string }[] = [
  { id: 'planned', label: 'A deployment is planned' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'deployed', label: 'Deployed' },
  { id: 'verify_passed', label: 'Post-deployment verification passed' },
  { id: 'verify_failed', label: 'Post-deployment verification failed' },
  { id: 'rolled_back', label: 'Rolled back' },
  { id: 'failed', label: 'Something failed' },
  { id: 'watch_passed', label: 'A later check passed' },
  { id: 'watch_failed', label: 'A later check failed' },
  { id: 'drift_found', label: 'Changes made outside the app' },
  { id: 'digest', label: 'Daily summary' },
];

const SECTION_NAMES: Record<string, string> = {
  checks: 'checks', deploy: 'deploying', people: 'people and approvals',
  change_windows: 'change windows', freeze_periods: 'freeze periods', smoke_checks: 'your own checks', practices: 'good practice', deploy_rights: 'deploy rights', environments: 'environment values',
  evidence: 'evidence', schedules: 'drift check and daily summary', notifications: 'notifications',
  ticket: 'change tickets', stages: 'deployment path', limits: 'limits and links', connections: 'connections',
  extras: 'features, values per tenant, secrets and Git',
  'changed-outside': 'the settings file was changed outside the app', 'accepted-outside-change': 'accepted a change made outside the app',
  'rules-asked': 'asked to change the approval rules', 'rules-confirmed': 'confirmed a change of the approval rules', 'rules-refused': 'refused a change of the approval rules', 'rules-lapsed': 'asked to change the approval rules, and nobody confirmed it in time', 'rules-taken-back': 'took back a change of the approval rules',
  'settings-lock-on': 'locked the settings', 'settings-lock-off': 'removed the settings lock',
};

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Settings for deployments: what every deployment checks, how it deploys, who approves, and when. Admins edit; others read. */
/** The time zone of whoever sets it, for a start. */
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

@Component({
  selector: 'app-deployment-settings',
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, PipelineKeysComponent, ValueTableComponent, NamesSettingsComponent],
  templateUrl: './deployment-settings.component.html',
  styleUrl: './deployment-settings.component.scss',
})
export class DeploymentSettingsComponent implements OnInit, OnDestroy {
  /** SailPoint's limited calls in plain words. */
  /** ", 34 of them experimental and 2 ending" */
  apiCounts(): string {
    const c = this.platform()?.apis?.calls ?? [], n = (f: (x: (typeof c)[number]) => boolean) => c.filter(f).length;
    const said = [[n((x) => !!x.experimental && !x.deprecated), 'experimental'], [n((x) => !!x.deprecated), 'ending']].filter(([k]) => k).map(([k, w]) => `${k} ${w}`);
    return said.length ? `, ${said.join(' and ')}` : '';
  }
  apiTroubles() { return (this.platform()?.apis?.calls ?? []).filter((c) => c.deprecated || c.troubles.length); }

  limitName(call: string): string {
    const words: [RegExp, string][] = [
      [/^POST \/transforms/, 'Create a transform'], [/^PUT \/transforms/, 'Change a transform'],
      [/deploys$/, 'Configuration Hub deploy'], [/uploads$/, 'Configuration Hub upload'], [/connector-rules\/v1\/import/, 'Import connector rules'],
      [/^POST \/connector-rules/, 'Create a connector rule'], [/^PUT \/connector-rules/, 'Change a connector rule'], [/^DELETE \/connector-rules/, 'Delete a connector rule'],
      [/connector-customizers/, 'Upload a connector customizer'], [/platform-connectors/, 'Upload a custom connector'],
      [/upload-connector-file/, 'Upload a connector file'], [/ui-plugins/, 'Upload a UI plugin'],
    ];
    return words.find(([r]) => r.test(call))?.[1] ?? call;
  }
  readonly rateRows: { key: 'confighub_deploys' | 'confighub_uploads' | 'connector_rule_deletes'; label: string }[] = [
    { key: 'confighub_deploys', label: 'Configuration Hub deploys' },
    { key: 'confighub_uploads', label: 'Configuration Hub uploads' },
    { key: 'connector_rule_deletes', label: 'Connector rule deletions' },
  ];

  private readonly api = inject(DeploymentsApiService);
  private readonly route = inject(ActivatedRoute);

  private readonly router = inject(Router);
  private readonly frame = inject(FrameService);
  readonly sections = SETTINGS_SECTIONS;
  /** Alone on this computer, rules about other people are not shown, unless some were saved. */
  readonly showPeople = computed(() => {
    const v = this.view();
    if (!v?.alone) return true;
    const p = v.settings.people, roles = [p.admins, p.authors, p.deployers, p.viewers, ...p.levels.levels, ...(p.levels.other_levels ?? [])];
    return p.levels.levels.length > 0 || !!p.lock_in_tenant || roles.some((r) => r.groups.length + r.users.length > 0);
  });
  get groups() { return this.showPeople() ? SETTINGS_GROUPS : SETTINGS_GROUPS.map((g) => ({ ...g, sections: g.sections.filter((s) => s.id !== 'rules') })); }
  lockTenants(): string { const t = this.view()?.lock?.tenants ?? []; return t.length > 1 ? `${t.slice(0, -1).join(', ')} and ${t[t.length - 1]}` : t[0] ?? 'the target tenant'; }
  readonly eventLabels = EVENT_LABELS;

  /** Connections: what's typed in each field (secrets only while being entered), and per-group state. */
  readonly connInput = signal<Record<string, string>>({});
  readonly connReplacing = signal<Set<string>>(new Set());
  readonly connSaving = signal<string | null>(null);
  readonly connNote = signal<Record<string, { ok: boolean; text: string }>>({});
  readonly dayNames = DAY_NAMES;
  readonly when = when;

  readonly view = signal<SettingsView | null>(null);
  /** What the app has learned about each tenant from SailPoint's answers. */
  readonly platform = signal<PlatformView | null>(null);
  readonly platformNote = signal<{ ok: boolean; text: string } | null>(null);
  readonly platformBusy = signal(false);
  readonly draft = signal<Settings | null>(null);
  readonly envRows = signal<EnvRows[]>([]);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly problems = signal<string[]>([]);
  readonly savedNote = signal<string | null>(null);
  /** The one section shown. The others stay in the page, hidden, so nothing typed in them is lost. */
  readonly current = signal<string>(SETTINGS_SECTIONS[0].id);
  /** The one group of the menu that is open; null when the person closed it. */
  readonly openGroup = signal<string | null>(SETTINGS_GROUPS[0].label);
  readonly query = signal('');
  readonly found = signal<{ id: string; label: string; where: string; el: HTMLElement | null }[]>([]);

  toggleGroup(label: string): void { this.openGroup.update((o) => (o === label ? null : label)); }
  holdsCurrent(g: (typeof SETTINGS_GROUPS)[number]): boolean { return g.sections.some((s) => s.id === this.current()); }
  unsavedInGroup(g: (typeof SETTINGS_GROUPS)[number]): boolean { return g.sections.some((s) => this.changedIn().has(s.id)); }

  private show(id: string): void {
    this.current.set(id);
    this.openGroup.set(SETTINGS_GROUPS.find((g) => g.sections.some((s) => s.id === id))?.label ?? null);
  }

  /** Looks for a setting by what the page calls it. Every section is in the page, hidden or not. */
  find(text: string): void {
    this.query.set(text);
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) { this.found.set([]); return; }
    const has = (t: string) => words.every((w) => t.toLowerCase().includes(w));
    const out: { id: string; label: string; where: string; el: HTMLElement | null }[] = [];
    for (const g of SETTINGS_GROUPS) for (const s of g.sections) {
      if (has(s.label)) out.push({ id: s.id, label: s.label, where: g.label, el: null });
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(`#s-${s.id} h3, #s-${s.id} .row > label, #s-${s.id} .row-label, #s-${s.id} .card-head strong, #s-${s.id} .field > span`))) {
        const copy = el.cloneNode(true) as HTMLElement;
        copy.querySelectorAll('.sub, .badge, input, select').forEach((x) => x.remove());
        const label = (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (label && label.length < 90 && has(label) && !out.some((x) => x.id === s.id && x.label === label)) out.push({ id: s.id, label, where: s.label, el });
      }
    }
    this.found.set(out.slice(0, 12));
  }

  openFound(f: { id: string; el: HTMLElement | null }): void {
    this.find('');
    this.jump(f.id);
    if (!f.el) return;
    setTimeout(() => {
      f.el!.scrollIntoView({ block: 'center' });
      const target = f.el!.closest('.row, .card, .field')?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled])');
      target?.focus({ preventScroll: true });
      f.el!.classList.add('flash');
      setTimeout(() => f.el!.classList.remove('flash'), 2000);
    }, 30);
  }

  private fragments: { unsubscribe(): void } | null = null;
  /** Bumped on every edit so `dirty` recomputes (the draft is edited in place by the form). */
  private readonly edits = signal(0);

  readonly canEdit = computed(() => !!this.view()?.canEdit);
  private readonly changes = computed(() => {
    this.edits();
    const v = this.view();
    const d = this.draft();
    return v && d ? differences(v.settings, this.toSave(d, this.envRows())) : [];
  });
  readonly changeCount = computed(() => this.changes().length);
  readonly dirty = computed(() => this.changeCount() > 0);
  readonly changedIn = computed(() => new Set([
    ...this.changes().map((c) => SECTION_OF.find(([p]) => c === p || c.startsWith(`${p}.`))?.[1] ?? ''),
    ...((this.view()?.connections?.groups ?? []).some((g) => this.groupDirty(g)) ? ['connections'] : []),
  ]));

  /** Asked before leaving the page with something unsaved. */
  mayLeave(): boolean {
    return this.changedIn().size === 0 || window.confirm('Leave Settings without saving? What you changed here will be lost.');
  }
  private readonly beforeUnload = (e: BeforeUnloadEvent) => { if (this.changedIn().size) e.preventDefault(); };

  /** Owner choices remembered per target tenant (from plans). */
  readonly owners = signal<{ tenant: string; choices: OwnerChoice[] }[]>([]);
  readonly ownersError = signal<string | null>(null);

  async loadOwners(): Promise<void> {
    try {
      const all = await this.api.rememberedOwners();
      this.owners.set(Object.entries(all).map(([tenant, choices]) => ({ tenant, choices })).filter((x) => x.choices.length));
    } catch (e) {
      this.ownersError.set(e instanceof Error ? e.message : "Couldn't read the remembered owners.");
    }
  }

  async forgetOwner(tenant: string, from: string): Promise<void> {
    this.ownersError.set(null);
    try {
      const all = await this.api.forgetOwner(tenant, from);
      this.owners.set(Object.entries(all).map(([t, choices]) => ({ tenant: t, choices })).filter((x) => x.choices.length));
    } catch (e) {
      this.ownersError.set(e instanceof Error ? e.message : "Couldn't forget it.");
    }
  }

  ngOnInit(): void {
    window.addEventListener('beforeunload', this.beforeUnload);
    // The section is part of the address, so a link can open one and Back goes to the one before.
    this.fragments = this.route.fragment.subscribe((f) => { if (f && SETTINGS_SECTIONS.some((x) => x.id === f)) this.show(f); });
    void this.load();
    void this.loadOwners();
  }

  ngOnDestroy(): void {
    window.removeEventListener('beforeunload', this.beforeUnload);
    this.fragments?.unsubscribe();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.take(await this.api.settings());
      void this.loadPlatform();
      void this.loadSafety();
      void this.api.kept('safety').then((job) => { if (job?.status === 'running') void this.runSafety(job); });
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.loading.set(false);
    }
  }

  async loadPlatform(): Promise<void> {
    try {
      this.platform.set(await this.api.platform());
    } catch {
      this.platform.set(null);
    }
  }

  async changePlatform(change: { tenant: string; action: 'mark-fixed' | 'restore-limit' | 'dismiss'; feature?: string; call?: string; notice?: string }, done: string): Promise<void> {
    this.platformBusy.set(true);
    this.platformNote.set(null);
    try {
      this.platform.set(await this.api.changePlatform(change));
      this.platformNote.set({ ok: true, text: done });
    } catch (e) {
      this.platformNote.set({ ok: false, text: (e as Error).message });
    } finally {
      this.platformBusy.set(false);
    }
  }

  private take(v: SettingsView): void {
    this.view.set(v);
    // Non-secret values start as they are; secret boxes always start empty (their values never come back).
    const input: Record<string, string> = {};
    for (const g of v.connections?.groups ?? []) {
      for (const f of g.fields) input[f.key] = f.secret ? '' : (v.connections?.states[f.key]?.value ?? '');
    }
    this.connInput.set(input);
    this.connReplacing.set(new Set());
    const d = structuredClone(v.settings);
    this.draft.set(d);
    this.envRows.set(Object.entries(d.environments).map(([name, e]) => ({ name, substitutions: structuredClone(e.substitutions) })));
    this.edits.update((n) => n + 1);
  }

  touched(): void {
    this.edits.update((n) => n + 1);
    this.savedNote.set(null);
  }

  discard(): void {
    const v = this.view();
    if (v) { this.take(v); void this.table()?.load(); }
    this.problems.set([]);
  }

  private toSave(d: Settings, env: EnvRows[]): Settings {
    const environments: Settings['environments'] = {};
    for (const e of env) if (e.name.trim()) environments[e.name.trim()] = { substitutions: e.substitutions };
    // Empty boxes mean "not set", the same as the saved file.
    const evidence = { ...d.evidence };
    if (!evidence.folder?.trim()) delete evidence.folder;
    if (!evidence.azure_blob) delete evidence.azure_blob;
    if (!evidence.s3?.bucket?.trim()) delete evidence.s3;
    else {
      evidence.s3 = { ...evidence.s3 };
      if (!evidence.s3.prefix?.trim()) delete evidence.s3.prefix;
      if (!evidence.s3.region?.trim()) delete evidence.s3.region;
    }
    const digest = d.digest.at?.trim() ? { ...d.digest } : {};
    if (!digest.time_zone?.trim()) delete digest.time_zone;
    if (!digest.send_when_empty) delete digest.send_when_empty;
    return { ...d, environments, evidence, digest };
  }

  private readonly table = viewChild(ValueTableComponent);

  async save(): Promise<void> {
    const v = this.view();
    const d = this.draft();
    if (!v || !d) return;
    this.saving.set(true);
    await this.table()?.settled();
    this.problems.set([]);
    this.savedNote.set(null);
    try {
      const r = await this.api.saveSettings(this.toSave(d, this.envRows()), v.version);
      this.take(r);
      void this.table()?.load(true);
      const changed = (r.changed ?? []).map((k) => SECTION_NAMES[k] ?? k);
      void this.frame.load().catch(() => undefined);
      const waits = r.pendingRules?.mine && r.pendingRules.id !== v.pendingRules?.id ? ' The change of the approval rules waits until a second admin confirms it.' : '';
      const found = (r.meant ?? []).map((x) => ` ${x.given} was found in SailPoint and saved as ${x.is}.`).join('');
      this.savedNote.set(changed.length ? `Saved: ${changed.join(', ')}. New deployments use these settings from now on.${found}${waits}` : waits.trim() || 'Nothing had changed.');
    } catch (e) {
      const msg = (e as Error).message;
      const lines = msg.split('\n- ');
      this.problems.set(lines.length > 1 ? lines.slice(1) : [msg.replace(/^Not saved[.:] /, '')]);
      window.scrollTo({ top: 0 });
    } finally {
      this.saving.set(false);
    }
  }

  // ---------------------------------------------------------------- small helpers for the form

  /** "a, b" <-> ["a", "b"] for names typed in one box. */
  listText(v: string[] | undefined): string {
    return (v ?? []).join(', ');
  }
  textList(t: string): string[] {
    return t.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  }

  isLocked(k: keyof Checks): boolean {
    return !!this.draft()?.locked_checks.includes(k);
  }
  toggleLock(k: keyof Checks, on: boolean): void {
    const d = this.draft();
    if (!d) return;
    d.locked_checks = on ? [...new Set([...d.locked_checks, k])] : d.locked_checks.filter((x) => x !== k);
    this.touched();
  }

  hasDay(days: number[] | undefined, day: number): boolean {
    return !!days?.includes(day);
  }
  toggleDay(target: { days?: number[] }, day: number, on: boolean): void {
    const set = new Set(target.days ?? []);
    if (on) set.add(day);
    else set.delete(day);
    target.days = [...set].sort();
    if (!target.days.length) delete target.days;
    this.touched();
  }

  // Features, values per tenant, never deploy, secrets and Git: all saved with the other settings.
  readonly tenantColumns = computed(() => ['Sandbox', ...(this.view()?.stages ?? [])]);
  readonly editingValue = signal<number | null>(null);
  readonly features = signal<FeatureInfo[]>([]);
  readonly featureList = computed(() => this.features());
  /** The feature the open section depends on, while that feature is off. */
  offHere(): FeatureInfo | null {
    const id = ({ env: 'tenant_values', names: 'object_names', owners: 'owner_choice', git: 'git_export' } as Record<string, string>)[this.current()];
    if (id === 'git_export' && this.draft()?.extras.features['git_deploy']) return null;
    return id && !this.draft()?.extras.features[id] ? this.features().find((f) => f.id === id) ?? null : null;
  }
  openFeatures(): void {
    this.jump('features');
  }

  /** How strict approvals are, in one choice. It fills in the rules below it, and touches no feature. */
  readonly strictness: { id: Strictness; label: string; detail: string }[] = [
    { id: 'none', label: 'No approval', detail: 'No level. One person can plan and deploy alone. For trying the app out, or a tenant that only you use.' },
    { id: 'second', label: 'A second person approves', detail: "1 level. Someone other than the author has to approve, and whoever approves can't be the one who deploys. Right for most teams." },
    { id: 'strict', label: 'Strict, for audited companies', detail: 'At least 2 levels that apply to every change for Production, also one with a low risk, and a change ticket. Only this copy of the app may deploy. After each deploy, every object is read back and compared with the plan. Once saved, a change of these rules waits until a second admin confirms it, so you need two admins.' },
    { id: 'custom', label: 'Custom', detail: 'The rules below are a mix of your own. Choosing one of the others changes them.' },
  ];

  /** Every list of people in the draft: the roles and the levels. */
  private peopleLists(): { users: string[] }[] {
    const p = this.draft()?.people;
    return p ? [p.admins, p.authors, p.deployers, p.viewers, ...p.levels.levels, ...(p.levels.other_levels ?? [])] : [];
  }
  isNamed(user: string): boolean { return this.peopleLists().some((r) => r.users.includes(user)); }
  useName(given: string, is: string): void {
    for (const r of this.peopleLists()) if (r.users.includes(given)) r.users = [...new Set(r.users.map((u) => (u === given ? is : u)))];
    this.touched();
  }

  /** How many levels there are. What is there already stays; a new one gets the usual name. */
  setLevels(other: boolean, n: number): void {
    const l = this.draft()!.people.levels, had = (other ? l.other_levels : l.levels) ?? [], free = ['Technical review', 'Manager approval'].filter((x) => !had.some((y) => y.name === x));
    const out = had.slice(0, n);
    while (out.length < n) { const name = n === 1 ? 'Approval' : free.shift() ?? `Level ${out.length + 1}`; out.push({ name, groups: [], users: [], count: 1, when: out.length ? 'risk' : 'always' }); }
    if (other) l.other_levels = out; else l.levels = out;
    this.touched();
  }
  setOther(own: boolean): void { this.draft()!.people.levels.other_levels = own ? [{ name: 'Approval', groups: [], users: [], count: 1, when: 'always' }] : null; this.touched(); }
  /** Which tenants are Production, so that nobody has to guess. */
  tenantsOf(production: boolean): string { return (this.view()?.approvalPath ?? []).filter((x) => x.production === production).map((x) => x.tenant || x.stage).join(', '); }
  /** Said where too few people can answer: one person's holiday would stop every deployment. */
  aloneAt(l: ApprovalLevel, other: boolean, i: number): string {
    const saved = (other ? this.view()?.settings.people.levels.other_levels : this.view()?.settings.people.levels.levels)?.[i], counted = (other ? this.view()?.levelPeople?.other_levels : this.view()?.levelPeople?.levels)?.[i];
    if (!l.groups.length && !l.users.length) return '';
    const n = !l.groups.length ? new Set(l.users.map((x) => x.toLowerCase())).size : saved && JSON.stringify([saved.groups, saved.users]) === JSON.stringify([l.groups, l.users]) ? counted ?? null : null;
    if (n === null) return '';
    if (n < l.count) return `${n ? `Only ${n} of the ${l.count} people it needs` : 'Nobody'} can answer at this level, so no deployment gets past it. Add people.`;
    return n === 1 ? 'Only one person can answer at this level. When they are away, every deployment waits. Add another person, or use a governance group with two or more people.' : '';
  }

  /** Which choice the rules match now; null when they are a mix of their own. */
  strictnessNow(): Strictness | null {
    const d = this.draft();
    if (!d) return null;
    const p = d.people, l = p.levels.levels, others = p.levels.other_levels, lock = !!p.lock_in_tenant;
    if (!l.length && !others?.length && !p.require_ticket && !lock) return 'none';
    if (!p.forbid_approver_as_deployer || l[0]?.when !== 'always') return 'custom';
    if (l.length === 1 && !others && !p.require_ticket && !lock) return 'second';
    return l.length >= 2 && others?.length !== 0 && l.filter((x) => x.when !== 'risk').length >= 2 && p.require_ticket && lock && d.checks.config_check_after_deploy ? 'strict' : 'custom';
  }

  /** One choice for all of it: the levels follow it, and a level that is changed later shows it as Custom. */
  setStrictness(to: Strictness): void {
    const d = this.draft();
    if (!d || to === 'custom') return;
    const l = d.people.levels, strict = to === 'strict';
    if (to === 'none') this.setLevels(false, 0);
    else if (to === 'second') this.setLevels(false, 1);
    else if (l.levels.length < 2) this.setLevels(false, 2);
    if (to !== 'none') l.levels[0].when = 'always';
    // Two people look at every change for Production, also at one with a low risk.
    if (strict && l.levels.filter((x) => x.when !== 'risk').length < 2) l.levels[1].when = 'always';
    if (!strict || !l.other_levels?.length) l.other_levels = null;
    d.people.forbid_approver_as_deployer = to !== 'none';
    d.people.require_ticket = strict;
    d.people.lock_in_tenant = strict;
    if (strict) d.checks.config_check_after_deploy = true;
    this.touched();
  }

  /** What is said about the saved levels says nothing about changed ones. */
  levelsChanged(): boolean { const a = this.view()?.settings.people, b = this.draft()?.people; return JSON.stringify([a?.levels, a?.authors, a?.deployers, a?.forbid_approver_as_deployer]) !== JSON.stringify([b?.levels, b?.authors, b?.deployers, b?.forbid_approver_as_deployer]); }
  /** A change of the approval rules that waits for a second admin. */
  async answerRules(yes: boolean): Promise<void> {
    const p = this.view()?.pendingRules;
    if (!p) return;
    this.saving.set(true); this.problems.set([]); this.savedNote.set(null);
    try {
      this.take(await this.api.answerRules(p.id, yes));
      this.savedNote.set(yes ? 'Confirmed. New deployments use these rules from now on.' : p.mine ? 'Taken back. The rules stay as they were.' : 'Refused. The rules stay as they were.');
    } catch (e) { this.problems.set([(e as Error).message]); } finally { this.saving.set(false); }
  }

  readonly featureGroups = computed(() => {
    const all = this.features();
    const known = new Set(FEATURE_GROUPS.flatMap((g) => g.ids));
    const rest = all.filter((f) => !known.has(f.id));
    return [...FEATURE_GROUPS.map((g) => ({ label: g.label, about: g.about, list: g.ids.map((id) => all.find((f) => f.id === id)).filter((f): f is FeatureInfo => !!f) })),
      ...(rest.length ? [{ label: 'Other', about: '', list: rest }] : [])].filter((g) => g.list.length);
  });

  /** Every unsaved change in words: what, where, and from what to what. */
  readonly unsaved = computed(() => {
    const v = this.view();
    const d = this.draft();
    if (!v || !d) return [];
    const now = this.toSave(d, this.envRows());
    return this.changes().map((path) => {
      const section = SECTION_OF.find(([p]) => path === p || path.startsWith(`${p}.`))?.[1] ?? '';
      return { path, section, where: this.sections.find((x) => x.id === section)?.label ?? 'Settings', what: this.changeLabel(path), from: said(at(v.settings, path)), to: said(at(now, path)) };
    });
  });

  private changeLabel(path: string): string {
    const feature = /^extras\.features\.(.+)$/.exec(path)?.[1];
    if (feature) return this.features().find((f) => f.id === feature)?.label ?? feature;
    if (CHANGE_LABELS[path]) return CHANGE_LABELS[path];
    const parts = path.split('.').filter((x) => x !== 'extras');
    const words = (parts.length > 1 ? parts.slice(1) : parts).map((x) => (/^\d+$/.test(x) ? `no. ${Number(x) + 1}` : x.replace(/_/g, ' '))).join(', ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  readonly safetyResults = signal<SafetyView['results']>({});
  readonly safetyRows = computed(() => Object.entries(this.safetyResults()).flatMap(([tenant, byType]) =>
    Object.entries(byType).map(([type, result]) => ({ tenant, type, result }))));
  readonly safetySource = signal('');
  readonly safetyBusy = signal(false);
  readonly safetyStep = signal('');
  readonly deleteLimits = 'This covers transforms, connector rules, workflows, forms, notification templates and password instructions, '
    + 'each after its own approval. Sources, roles, access profiles, identity profiles and governance groups have their own switch: '
    + '"Retire sources, roles and profiles". A rollback creates those again, but not their accounts, access or memberships.';

  readonly inTable = inTable;
  hasShared(d: Settings): boolean {
    return d.extras.tenant_values.some((v, i) => !inTable(v) || this.editingValue() === i);
  }

  addTenantValue(): void {
    this.draft()!.extras.tenant_values.push({ name: '', types: [], path: '', values: {} });
    this.editingValue.set(this.draft()!.extras.tenant_values.length - 1);
    this.touched();
  }
  addNeverDeploy(): void {
    this.draft()!.extras.never_deploy.push({ key: '', tenants: [] });
    this.touched();
  }
  addSecretEnv(): void {
    this.draft()!.extras.secret_env.push({ key: '', field: '', tenant: '', env: '' });
    this.touched();
  }

  async loadSafety(): Promise<void> {
    try {
      const v = await this.api.safety();
      this.features.set(v.features);
      this.safetyResults.set(v.results);
    } catch {
      // Older engine: no feature list to show.
    }
  }

  async runSafety(before?: JobRecord): Promise<void> {
    this.safetyBusy.set(true);
    this.safetyStep.set('Starting');
    try {
      const job = before ?? this.api.keep('safety', await this.api.runSafetyCheck(this.safetySource().trim()));
      const done = await this.api.waitForJob(job.id, (j) => this.safetyStep.set(j.step || 'Working'));
      this.safetyStep.set(done.status === 'succeeded' ? 'Finished.' : `Stopped: ${done.error ?? done.wait?.message ?? 'see the job'}`);
      await this.loadSafety();
    } catch (e) {
      this.safetyStep.set(e instanceof Error ? e.message : 'The check could not start.');
    } finally {
      this.api.forget('safety');
      this.safetyBusy.set(false);
    }
  }
  /** Ready-made approval rules an admin can add with one click. */
  /** Which stage a window or a freeze is for: '' every one, '*' several, as a settings file can name them. */
  stageOf(x: { stages?: string[] }): string { return !x.stages?.length ? '' : x.stages.length === 1 ? x.stages[0] : '*'; }
  forStage(x: { stages?: string[] }, name: string): void { if (name !== '*') { x.stages = name ? [name] : undefined; this.touched(); } }

  addWindow(): void {
    this.draft()!.change_windows.push({ days: [1, 2, 3, 4, 5], start: '18:00', end: '22:00', time_zone: HERE } as ChangeWindow);
    this.touched();
  }
  addRight(): void { this.draft()!.deploy_rights.push({ types: [], groups: [], users: [] }); this.touched(); }
  togglePractice(id: string, on: boolean): void {
    const p = this.draft()!.practices;
    p.on = on ? [...p.on.filter((x) => x !== id), id] : p.on.filter((x) => x !== id);
    this.touched();
  }
  /** A stage by the tenant it is. */
  stageTenant(s: string): string { return this.frame.caps()?.stages?.find((x) => x.name === s)?.tenant ?? s; }
  withOrWithout(list: string[], id: string, on: boolean): string[] { return on ? [...list.filter((x) => x !== id), id] : list.filter((x) => x !== id); }
  togglePart(id: string, on: boolean): void {
    const k = this.draft()!.extras.source_keeps;
    k.parts = on ? [...k.parts.filter((x) => x !== id), id] : k.parts.filter((x) => x !== id);
    this.touched();
  }
  onlySources(text: string): void { this.draft()!.extras.source_keeps.sources = text.split(',').map((x) => x.trim()).filter(Boolean); this.touched(); }
  readonly typeLabel = typeLabel;
  readonly nameTypes = ['ROLE', 'ACCESS_PROFILE', 'SOURCE', 'WORKFLOW', 'TRANSFORM', 'GOVERNANCE_GROUP', 'FORM_DEFINITION', 'CONNECTOR_RULE', 'IDENTITY_PROFILE', 'SOD_POLICY'];
  addNameRule(): void { this.draft()!.practices.names.push({ type: 'ROLE', pattern: '' }); this.touched(); }

  addSmoke(): void { this.draft()!.smoke_checks.push({ name: '', kind: 'url', url: '', status: 200 }); this.touched(); }
  addFreeze(): void {
    this.draft()!.freeze_periods.push({ from: '', to: '', reason: '', time_zone: HERE } as FreezePeriod);
    this.touched();
  }
  remove<T>(list: T[], i: number): void {
    list.splice(i, 1);
    this.touched();
  }
  /** The S3 block exists only while a bucket is set; the form edits a stand-in. */
  s3(): { bucket: string; prefix?: string; region?: string } {
    const ev = this.draft()!.evidence;
    if (!ev.s3) ev.s3 = { bucket: '' };
    return ev.s3;
  }

  /** Shows one section and moves keyboard focus to its heading. */
  jump(id: string): void {
    this.show(id);
    void this.router.navigate([], { fragment: id, relativeTo: this.route });
    setTimeout(() => {
      window.scrollTo({ top: 0 });
      document.getElementById(`h-${id}`)?.focus({ preventScroll: true });
    });
  }

  // ---------------------------------------------------------------- connections

  state(key: string): ConnectionState | undefined {
    return this.view()?.connections?.states[key];
  }

  setInput(key: string, value: string): void {
    this.connInput.update((m) => ({ ...m, [key]: value }));
  }

  startReplace(key: string): void {
    this.connReplacing.update((s) => new Set([...s, key]));
  }

  cancelReplace(key: string): void {
    this.connReplacing.update((s) => { const n = new Set(s); n.delete(key); return n; });
    this.setInput(key, '');
  }

  /** What would be saved for a group: changed plain values, and secrets that were typed. */
  private groupChanges(g: ConnectionGroup): { key: string; value: string | null }[] {
    const input = this.connInput();
    const out: { key: string; value: string | null }[] = [];
    for (const f of g.fields) {
      const typed = input[f.key] ?? '';
      if (f.secret) {
        if (typed) out.push({ key: f.key, value: typed });
      } else if (typed !== (this.state(f.key)?.value ?? '')) {
        out.push({ key: f.key, value: typed || null });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- when the tokens end

  readonly looking = signal(false);
  readonly lookError = signal('');
  readonly credentials = computed(() => this.view()?.connections?.credentials ?? []);
  private readonly lookOnce = effect(() => {
    if (this.current() !== 'connections' || !this.view()?.canEdit || this.looked) return;
    this.looked = true;
    const sets = (this.view()?.connections?.groups ?? []).filter((g) => /^(src|dst|stage-)/.test(g.id) && this.state(`${this.testPrefix(g)}_CLIENT_ID`)?.set).length;
    const old = this.credentials().some((c) => Date.now() - Date.parse(c.checkedAt) > 24 * 3600_000);
    if (sets > this.credentials().length || old) void this.lookAtCredentials();
  });
  private looked = false;

  freeFrom = signal('');
  freeTo = signal(new Date(Date.now() - 90 * 86_400_000).toLocaleDateString('sv'));
  freeRecords = signal(false);
  freeLive = signal(false);
  freeing = signal(false);
  freeError = signal('');
  freed = signal<{ copies: number; deployments: string[]; kept: number; live: number; leftovers: number; bytes: number; removed: boolean } | null>(null);

  /** The ages to choose from; one set in the settings file that isn't among them is shown too. A rollback copy is large and soon of no use; a record is audit evidence and small. */
  ages(now: number | undefined, records: boolean): { days: number; label: string }[] {
    const all = [[0, 'Never delete'], ...(records ? [] : [[1, '1 day'], [3, '3 days']]), [7, '1 week'], [15, '15 days'], [30, '1 month'], [90, '3 months'], [180, '6 months'], [365, '1 year'], ...(records ? [[730, '2 years']] : [])] as [number, string][];
    if (now && !all.some(([d]) => d === now)) all.push([now, `${now} days`]);
    return all.sort((a, b) => a[0] - b[0]).map(([days, label]) => ({ days, label }));
  }

  freeAgain(): void { this.freed.set(null); this.freeError.set(''); }

  freedText(): string {
    const f = this.freed();
    if (!f) return '';
    const n = (x: number, one: string, more = `${one}s`) => `${x} ${x === 1 ? one : more}`;
    const size = f.bytes >= 1024 ** 3 ? `${(f.bytes / 1024 ** 3).toFixed(1)} GB` : f.bytes >= 1024 ** 2 ? `${Math.round(f.bytes / 1024 ** 2)} MB` : `${Math.ceil(f.bytes / 1024)} KB`;
    const parts = [f.copies ? n(f.copies, 'rollback copy', 'rollback copies') : '', f.deployments.length ? `${n(f.deployments.length, 'deployment record')} (${f.deployments.slice(0, 5).join(', ')}${f.deployments.length > 5 ? ` and ${f.deployments.length - 5} more` : ''})` : '', f.leftovers ? n(f.leftovers, 'temporary file or folder', 'temporary files and folders') : ''].filter(Boolean);
    const live = !this.freeLive() && f.live ? ` ${n(f.live, 'deployment')} ${f.live === 1 ? 'is' : 'are'} kept because ${f.live === 1 ? 'it' : 'they'} can still be rolled back. Switch on the option above to include ${f.live === 1 ? 'it' : 'them'}.` : '';
    const waits = f.kept - (this.freeLive() ? 0 : f.live), lose = this.freeLive() && f.live ? ` ${n(f.live, 'deployment')} can then no longer be rolled back.` : '';
    const kept = `${lose}${live}${waits > 0 ? ` ${n(waits, 'deployment')} ${waits === 1 ? 'is' : 'are'} kept until the evidence has been copied to your storage.` : ''}`;
    if (!parts.length) return `There is nothing to delete in this range.${kept}`;
    return f.removed ? `Deleted ${parts.join(', ')}. This freed ${size}.${kept}` : `This will delete ${parts.join(', ')} and free ${size}.${kept}`;
  }

  async freeUp(remove: boolean): Promise<void> {
    this.freeing.set(true); this.freeError.set('');
    try {
      this.freed.set(await this.api.freeSpace({
        // Whole days in the reader's own time zone: the last one counts to its end.
        from: this.freeFrom() ? new Date(`${this.freeFrom()}T00:00:00`).toISOString() : undefined, to: new Date(new Date(`${this.freeTo()}T00:00:00`).setHours(24)).toISOString(),
        records: this.freeRecords(), live: this.freeLive(), remove,
      }));
      if (remove) { const v = await this.api.settings(); this.view.update((x) => (x ? { ...x, storage: v.storage } : x)); }
    } catch (e) { this.freeError.set((e as Error).message); } finally { this.freeing.set(false); }
  }

  async lookAtCredentials(): Promise<void> {
    this.looking.set(true); this.lookError.set('');
    try {
      const credentials = await this.api.lookAtCredentials();
      this.view.update((v) => (v?.connections ? { ...v, connections: { ...v.connections, credentials } } : v));
    } catch (e) { this.lookError.set((e as Error).message); } finally { this.looking.set(false); }
  }

  /** "31 Mar 2027, 00:00 (in 92 days)", in the person's own time zone, and the tenant's when it differs. */
  endOf(c: Credential): { text: string; there: string; tone: 'bad' | 'warn' | '' } {
    if (!c.expires) return { text: c.never ? "Never. SailPoint doesn't recommend that" : c.kind === 'client' ? 'API clients have no end date' : c.note ?? 'Not known', there: '', tone: c.never ? 'warn' : '' };
    const at = new Date(c.expires), left = Math.floor((at.getTime() - Date.now()) / 86_400_000);
    const form = (timeZone?: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, ...(timeZone ? { timeZone } : {}) }).format(at);
    const here = form(), there = c.timeZone ? form(c.timeZone) : here;
    return { text: `${here} (${at.getTime() <= Date.now() ? 'ended' : left < 1 ? 'in less than a day' : `in ${left} day${left === 1 ? '' : 's'}`})`,
      there: there !== here ? `${there} in ${c.timeZone}, the tenant's time zone` : '', tone: at.getTime() <= Date.now() || left < 7 ? 'bad' : left <= 30 ? 'warn' : '' };
  }

  groupDirty(g: ConnectionGroup): boolean {
    this.connInput();
    return this.groupChanges(g).length > 0;
  }

  async saveGroup(g: ConnectionGroup): Promise<void> {
    await this.sendConnections(g, this.groupChanges(g), 'Saved.');
  }

  /** Removes a value entered on this screen (the server file's value, if any, is used again). */
  async removeValue(g: ConnectionGroup, key: string): Promise<void> {
    await this.sendConnections(g, [{ key, value: null }], 'Removed.');
  }

  private async sendConnections(g: ConnectionGroup, changes: { key: string; value: string | null }[], done: string): Promise<void> {
    if (!changes.length) return;
    this.connSaving.set(g.id);
    try {
      const v = await this.api.saveConnections(changes);
      // Keep any unsaved edits to the main settings; refresh only the connections.
      this.view.update((cur) => (cur ? { ...cur, connections: v.connections, version: cur.version } : v));
      const input = { ...this.connInput() };
      for (const f of g.fields) input[f.key] = f.secret ? '' : (v.connections?.states[f.key]?.value ?? '');
      this.connInput.set(input);
      this.connReplacing.update((s) => { const n = new Set(s); for (const f of g.fields) n.delete(f.key); return n; });
      this.connNote.update((m) => ({ ...m, [g.id]: { ok: true, text: done } }));
    } catch (e) {
      const msg = (e as Error).message;
      this.connNote.update((m) => ({ ...m, [g.id]: { ok: false, text: msg.replace(/^Not saved:\n- /, 'Not saved: ').replace(/\n- /g, ' ') } }));
    } finally {
      this.connSaving.set(null);
    }
  }

  /** SailPoint groups can be tested; the prefix is the part before _CLIENT_ID. */
  testPrefix(g: ConnectionGroup): string | null {
    if (g.id === 'git') return 'ISCDM_GIT';
    if (g.id.startsWith('siem-')) return g.id;
    const f = g.fields.find((x) => x.key.endsWith('_CLIENT_ID'));
    return f ? f.key.replace(/_CLIENT_ID$/, '') : null;
  }

  async test(g: ConnectionGroup): Promise<void> {
    const prefix = this.testPrefix(g);
    if (!prefix) return;
    this.connSaving.set(g.id);
    try {
      const r = await this.api.testConnection(prefix);
      this.connNote.update((m) => ({ ...m, [g.id]: { ok: r.ok, text: r.message } }));
    } catch (e) {
      this.connNote.update((m) => ({ ...m, [g.id]: { ok: false, text: (e as Error).message } }));
    } finally {
      this.connSaving.set(null);
    }
  }

  // ---------------------------------------------------------------- notifications and stages

  hasEvent(id: string): boolean {
    return !!this.draft()?.notifications.events.includes(id);
  }
  toggleEvent(id: string, on: boolean): void {
    const n = this.draft()!.notifications;
    n.events = on ? [...new Set([...n.events, id])] : n.events.filter((e) => e !== id);
    this.touched();
  }
  addStage(): void {
    this.draft()!.stages.push({ name: '', target_prefix: 'ISC_' });
    this.touched();
  }

  sectionNames(keys: string[]): string {
    return keys.map((k) => SECTION_NAMES[k] ?? k).join(', ');
  }
}
