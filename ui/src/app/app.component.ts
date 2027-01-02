import { Component, computed, effect, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterModule } from '@angular/router';
import { FrameService } from './frame.service';
import { SessionService } from './session.service';
import { IconComponent } from './ui/icon.component';

/** The frame around every page: the tenant strip, the product's name, the pages this person may open, sign out. */
@Component({
  selector: 'app-root',
  imports: [RouterModule, IconComponent],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
})
export class AppComponent {
  private readonly router = inject(Router);
  readonly session = inject(SessionService);
  readonly frame = inject(FrameService);
  readonly me = this.session.me;
  readonly dark = signal(document.documentElement.getAttribute('data-theme') === 'dark');
  readonly page = signal('/deployments');
  readonly signOutProblem = signal(false);
  readonly signInAgain = computed(() => this.session.signInAddress(this.page()));
  readonly onSignIn = computed(() => this.page().startsWith('/sign-in'));
  readonly initials = computed(() => (this.me().name ?? '').split(/[\s._@-]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('') || '?');

  /** The pages in the header. Someone who may only look sees Deployments alone. */
  readonly links = computed(() => {
    const c = this.frame.caps();
    const all = [{ to: '/deployments', icon: 'list', label: 'Deployments', here: /^\/deployments?(\?|$)/ }];
    if (!c || this.frame.noAccess()) return this.frame.noAccess() ? [] : all;
    if (c.canApprove) all.push({ to: '/approvals', icon: 'check-circle', label: 'Approvals', here: /^\/approvals/ });
    if (c.canAuthor) all.push({ to: '/deployment-new', icon: 'plus', label: 'New deployment', here: /^\/deployment-(new|rename)/ });
    // Somebody who only approves, often a manager, gets the two pages that are for them.
    if (!c.viewOnly && (c.canAuthor || c.canDeploy || c.canAdmin)) {
      if (c.features?.['credential_replace']) all.push({ to: '/credentials', icon: 'key', label: 'Credentials', here: /^\/credentials/ });
      all.push({ to: '/compare', icon: 'compare', label: 'Compare', here: /^\/compare/ });
      // Only authors can read the sandbox for an export.
      if (c.canAuthor) all.push({ to: '/deployment-export', icon: 'branch', label: 'Export to Git', here: /^\/deployment-export/ });
      all.push({ to: '/deployment-settings', icon: 'gear', label: 'Settings', here: /^\/deployment-settings/ });
    }
    return all;
  });

  constructor() {
    this.router.events.subscribe((e) => {
      if (!(e instanceof NavigationEnd)) return;
      this.page.set(e.urlAfterRedirects);
      if (!/^\/deployment\?/.test(e.urlAfterRedirects)) this.frame.showSource();
    });
    effect(() => { if (this.me().signedIn) void this.frame.load().catch(() => undefined); else this.frame.caps.set(null); });
  }

  switchTheme(): void {
    const dark = !this.dark();
    this.dark.set(dark);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    try { localStorage.setItem('iscdm-theme', dark ? 'dark' : 'light'); } catch { /* kept until the page is closed */ }
  }

  async signOut(): Promise<void> {
    this.signOutProblem.set(false);
    try {
      await this.session.signOut();
    } catch {
      this.signOutProblem.set(true);
    }
    this.frame.noAccess.set(null);
    if (!this.me().signedIn && !this.session.unreachable()) await this.router.navigateByUrl('/sign-in?out=1');
  }

  reload(): void { window.location.reload(); }
}
