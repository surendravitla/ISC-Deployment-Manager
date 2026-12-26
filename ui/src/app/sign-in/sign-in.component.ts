import { Component, OnInit, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { SessionService } from '../session.service';

const PROBLEMS: Record<string, string> = {
  expired: 'That sign-in took too long, or was started in another browser. Sign in again.',
  refused: 'The tenant did not complete the sign-in. Try again, or try the other button.',
  'no-name': 'The tenant did not say who signed in, so the app can\'t tell people apart. Ask an admin to check the OAuth client.',
  'no-answer': 'The tenant did not answer. Try again in a moment.',
};

/** Signing in, or, before a tenant is set up, the way to the sample deployments. */
@Component({
  selector: 'app-sign-in',
  imports: [RouterModule, MatButtonModule, MatIconModule],
  templateUrl: './sign-in.component.html',
  styleUrl: './sign-in.component.scss',
})
export class SignInComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly query = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });
  readonly session = inject(SessionService);
  readonly me = this.session.me;
  readonly to = computed(() => this.query().get('to') ?? '');
  readonly problem = computed(() => {
    const p = this.query().get('problem');
    return p ? PROBLEMS[p] ?? 'The sign-in did not complete. Try again.' : null;
  });
  readonly usual = computed(() => this.session.signInAddress(this.to()));
  readonly password = computed(() => this.session.signInAddress(this.to(), true));
  readonly callback = `${window.location.origin}/api/oauth/callback`;

  ngOnInit(): void {
    // Already signed in (a second tab, or the Back button).
    if (this.me().signedIn) void this.router.navigateByUrl(/^\/[a-z]/.test(this.to()) ? this.to() : '/deployments', { replaceUrl: true });
  }
}
