import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { SessionService } from '../session.service';
import { IconComponent } from '../ui/icon.component';

const PROBLEMS: Record<string, string> = {
  expired: 'That sign-in took too long, or was started in another browser. Sign in again.',
  refused: 'The tenant did not complete the sign-in. Try again, or try the other button.',
  'no-name': 'The tenant did not say who signed in, so the app can\'t tell people apart. Ask an admin to check the OAuth client.',
  'no-answer': 'The tenant did not answer. Try again in a moment.',
};

/** Signing in with SailPoint, or how to set that up on a new server. */
@Component({
  selector: 'app-sign-in',
  imports: [IconComponent],
  templateUrl: './sign-in.component.html',
  styleUrl: './sign-in.component.scss',
})
export class SignInComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly query = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });
  readonly session = inject(SessionService);
  readonly me = this.session.me;
  readonly reachable = signal<boolean | null>(null);
  readonly to = computed(() => this.query().get('to') ?? '');
  readonly problem = computed(() => {
    const p = this.query().get('problem');
    return p ? PROBLEMS[p] ?? 'The sign-in did not complete. Try again.' : null;
  });
  readonly signedOut = computed(() => this.query().get('out') === '1');
  readonly usual = computed(() => this.session.signInAddress(this.to()));
  readonly password = computed(() => this.session.signInAddress(this.to(), true));
  readonly callback = `${window.location.origin}/api/oauth/callback`;

  ngOnInit(): void {
    // Already signed in (a second tab, or the Back button).
    if (this.me().signedIn) void this.router.navigateByUrl(/^\/[a-z]/.test(this.to()) ? this.to() : '/deployments', { replaceUrl: true });
    else if (this.me().signInReady) void this.session.tenantAnswers().then((r) => this.reachable.set(r));
  }
}
