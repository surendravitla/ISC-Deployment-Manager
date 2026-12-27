import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface Me {
  signedIn: boolean;
  /** False until the server has a sign-in client: nobody can sign in yet. */
  signInReady: boolean;
  tenant: string | null;
  version: string;
  name?: string;
  csrfToken?: string;
  /** Where SailPoint's own sign-in is ended: signing out of the app leaves it. */
  tenantSignOut?: string | null;
}

/** Who is signed in, as the server says. The browser itself holds no token of SailPoint's. */
@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly http = inject(HttpClient);
  readonly me = signal<Me>({ signedIn: false, signInReady: true, tenant: null, version: '' });
  /** The server could not be asked. */
  readonly unreachable = signal(false);
  /** Set when the server says the person is no longer signed in, while a page is open. */
  readonly ended = signal(false);
  readonly csrfToken = computed(() => this.me().csrfToken ?? '');

  async load(): Promise<void> {
    try {
      this.me.set(await firstValueFrom(this.http.get<Me>('/api/auth/me')));
      this.unreachable.set(false);
      this.ended.set(false);
    } catch {
      this.unreachable.set(true);
    }
  }

  /** Asks again who is signed in. True when it is still the same person; for anyone else the page starts over. */
  async sameStill(): Promise<boolean> {
    const before = this.me().name;
    await this.load();
    if (this.me().signedIn && this.me().name === before) return true;
    if (this.me().signedIn) window.location.reload();
    else this.ended.set(true);
    return false;
  }

  /** Whether the tenant people sign in to answers right now. */
  async tenantAnswers(): Promise<boolean | null> {
    try { return (await firstValueFrom(this.http.get<{ reachable: boolean | null }>('/api/auth/tenant'))).reachable; } catch { return null; }
  }

  /** The address that starts signing in and comes back to `to`. */
  signInAddress(to: string, password = false): string {
    const q = new URLSearchParams();
    if (password) q.set('password', '1');
    if (to && to !== '/deployments') q.set('to', to);
    const s = q.toString();
    return `/api/auth/login${s ? `?${s}` : ''}`;
  }

  async signOut(): Promise<void> {
    try {
      await firstValueFrom(this.http.post('/api/auth/logout', {}, { headers: { 'x-csrf-token': this.csrfToken() } }));
    } finally {
      await this.load();
    }
  }
}
