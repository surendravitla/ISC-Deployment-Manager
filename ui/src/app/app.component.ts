import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { NavigationEnd, Router, RouterModule } from '@angular/router';
import { SessionService } from './session.service';

/** The frame around every page: the product's name, who is signed in, light or dark, sign out. */
@Component({
  selector: 'app-root',
  imports: [RouterModule, MatButtonModule, MatIconModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
})
export class AppComponent {
  private readonly router = inject(Router);
  readonly session = inject(SessionService);
  readonly me = this.session.me;
  readonly dark = signal(document.documentElement.getAttribute('data-theme') === 'dark');
  readonly page = signal('/deployments');
  readonly signOutProblem = signal(false);
  readonly signInAgain = computed(() => this.session.signInAddress(this.page()));
  readonly onSignIn = computed(() => this.page().startsWith('/sign-in'));

  constructor() {
    this.router.events.subscribe((e) => { if (e instanceof NavigationEnd) this.page.set(e.urlAfterRedirects); });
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
    if (!this.me().signedIn && !this.session.unreachable()) await this.router.navigateByUrl('/sign-in');
  }

  reload(): void { window.location.reload(); }
}
