import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { SessionService } from '../session.service';
import { IconComponent } from '../ui/icon.component';

const PROBLEMS: Record<string, string> = {
  expired: 'That sign-in took too long, or was started in another browser. Sign in again.',
  refused: 'The tenant did not complete the sign-in. Try again, or try the other button.',
  client: 'SailPoint no longer accepts this app\'s sign-in client: its secret was changed, or the client was deleted or switched off. Nobody can sign in until whoever runs the app enters the new client ID and secret.',
  redirect: 'The address of this app is not among the redirect addresses of its sign-in client in SailPoint. Add the address below to the client under Admin, Global, Security Settings, API Management.',
  'no-name': 'The tenant did not say who signed in, so the app can\'t tell people apart. Ask an admin to check the OAuth client.',
  'no-answer': 'The tenant did not answer. Try again in a moment.',
};

/** Signing in with SailPoint, or how to set that up on a new server. */
@Component({
  selector: 'app-sign-in',
  imports: [IconComponent, FormsModule],
  templateUrl: './sign-in.component.html',
  styleUrl: './sign-in.component.scss',
})
export class SignInComponent implements OnInit {
  /** What really differs between the three ways to run the app: the same rows as in the README. */
  readonly setups = [
    ['Who can see the deployments', 'Only you', 'Everyone who can open the shared folder', 'Everyone you give access to'],
    ['What people install', 'The Windows app', 'The Windows app, on every computer', 'Nothing. They open a web address'],
    ['Where people approve', 'No approval is needed', 'On their own computer, in the app', 'On any computer or phone, in the browser'],
    ['Can someone skip the approval?', 'No approval is needed', "Yes, if they change the app's files or the shared folder", "No. People have no access to the app's files"],
    ['Where the tenant connections are saved', 'On your computer, with encrypted secrets', 'In the shared folder, with encrypted secrets', 'On the server only, with encrypted secrets'],
    ['If you close your laptop during a deployment', 'It pauses. You resume it later', 'It pauses. You or another deployer resumes it', 'It continues on the server'],
    ['Scheduled checks and the daily summary', 'Run only while the app is open', 'Run only while someone has the app open', 'Run day and night'],
    ['Can pipelines ask for approval in the app?', 'No', 'No', 'Yes'],
    ['Links in emails and chat messages', 'Not included', 'Not included', 'Open the deployment directly'],
    ['Updating to a new version', 'On your computer', 'On every computer', 'Once, on the server'],
    ['What you need', 'A Windows computer', 'Windows computers and a network folder', 'A Windows or Linux server, a web address and an HTTPS certificate'],
  ];
  private readonly router = inject(Router);
  private readonly query = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });
  readonly session = inject(SessionService);
  readonly me = this.session.me;
  readonly reachable = signal<boolean | null>(null);
  readonly to = computed(() => this.query().get('to') ?? '');
  /** What the tenant says about the sign-in client, before anybody tries. */
  readonly clientProblem = signal('');
  readonly why = computed(() => this.clientProblem() || this.query().get('problem') || '');
  readonly problem = computed(() => {
    const p = this.why();
    return p ? PROBLEMS[p] ?? 'The sign-in did not complete. Try again.' : null;
  });
  readonly signedOut = computed(() => this.query().get('out') === '1');
  readonly usual = computed(() => this.session.signInAddress(this.to()));
  readonly password = computed(() => this.session.signInAddress(this.to(), true));
  readonly callback = `${window.location.origin}/api/oauth/callback`;

  // ------------------------------------------------------------------ the first page on somebody's own computer
  readonly again = signal(false);
  /** Alone or with a team: asked first, because a team's folder may already have everything else. */
  readonly who = signal<'' | 'me' | 'team'>('');
  readonly folder = signal('');
  readonly choosing = computed(() => !!this.me().setUpHere && typeof this.me().teamFolder === 'string' && (this.changing() || (!this.me().signInReady && !this.who() && !this.me().teamFolder)));
  readonly changing = signal(false);

  async useFolder(folder: string): Promise<void> {
    this.setupError.set(null);
    if (folder === (this.me().teamFolder ?? '')) { this.who.set(folder ? 'team' : 'me'); this.changing.set(false); return; }
    this.saving.set(true);
    try {
      await this.session.useFolder(folder);
      this.who.set(folder ? 'team' : 'me');
      this.changing.set(false);
    } catch (e) {
      this.setupError.set((e as Error).message);
    } finally {
      this.saving.set(false);
    }
  }
  readonly tenant = signal('');
  readonly clientId = signal('');
  readonly clientSecret = signal('');
  readonly saving = signal(false);
  readonly setupError = signal<string | null>(null);
  readonly copied = signal(false);

  async copy(): Promise<void> {
    try { await navigator.clipboard.writeText(this.callback); this.copied.set(true); setTimeout(() => this.copied.set(false), 2500); } catch { /* it can be selected by hand */ }
  }

  async connect(): Promise<void> {
    this.setupError.set(null);
    if (!this.tenant().trim() || !this.clientId().trim() || !this.clientSecret().trim()) return this.setupError.set('Fill in all three fields.');
    this.saving.set(true);
    try {
      await this.session.connect({ tenant: this.tenant(), clientId: this.clientId(), clientSecret: this.clientSecret() });
      this.clientSecret.set('');
      this.again.set(false);
      this.reachable.set(true);
    } catch (e) {
      this.setupError.set((e as Error).message);
    } finally {
      this.saving.set(false);
    }
  }

  ngOnInit(): void {
    // Already signed in (a second tab, or the Back button).
    if (this.me().signedIn) void this.router.navigateByUrl(/^\/[a-z]/.test(this.to()) ? this.to() : '/deployments', { replaceUrl: true });
    else if (this.me().signInReady) void this.session.tenantAnswers().then((r) => { this.reachable.set(r.reachable); this.clientProblem.set(r.problem ?? ''); });
  }
}
