/**
 * Who is signed in, kept in this process's memory only: people sign in again after a restart. The browser holds
 * nothing but a random session number in a cookie that scripts can't read; SailPoint's tokens stay here.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface Tokens {
  access: string;
  refresh?: string;
  /** When the access token runs out (milliseconds). */
  expiresAt: number;
}

export interface Session {
  name: string;
  tokens: Tokens;
  /** Sent by the page with every request that changes something. */
  csrf: string;
  createdAt: number;
  usedAt: number;
  refreshing?: Promise<boolean>;
}

export interface PendingSignIn {
  /** The browser that started the sign-in (a hash of its cookie). */
  browser: string;
  /** The page to open once signed in. */
  to: string;
  expiresAt: number;
}

export const STATE_MS = 10 * 60_000;
/** Signed out after this long without a request, and in any case after the longest session. */
export const IDLE_MS = 8 * 3600_000;
export const LONGEST_MS = 24 * 3600_000;
const MAX_PENDING = 5000;

export const secret = (): string => randomBytes(32).toString('base64url');
export const fingerprint = (v: string): string => createHash('sha256').update(v).digest('base64url');

export function sameText(a: string, b: string): boolean {
  const x = Buffer.from(fingerprint(a));
  const y = Buffer.from(fingerprint(b));
  return timingSafeEqual(x, y);
}

export class Sessions {
  // Kept by fingerprint, so the numbers people's browsers hold are not in memory either.
  private readonly live = new Map<string, Session>();
  private readonly pending = new Map<string, PendingSignIn>();

  constructor(private readonly clock: () => number = Date.now) {}

  now(): number { return this.clock(); }

  /** Starts a sign-in: returns the state to send to the tenant. It works once, for ten minutes, in this browser. */
  begin(browser: string, to: string): string {
    this.sweep();
    while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value as string);
    const state = secret();
    this.pending.set(fingerprint(state), { browser: fingerprint(browser), to, expiresAt: this.now() + STATE_MS });
    return state;
  }

  /** Uses up a state. Null when it is unknown, used, too old, or was started in another browser. */
  finish(state: string, browser: string): PendingSignIn | null {
    const key = fingerprint(state);
    const p = this.pending.get(key);
    this.pending.delete(key);
    if (!p || p.expiresAt <= this.now() || !browser || !sameText(p.browser, fingerprint(browser))) return null;
    return p;
  }

  open(name: string, tokens: Tokens): { id: string; session: Session } {
    const id = secret();
    const session: Session = { name, tokens, csrf: secret(), createdAt: this.now(), usedAt: this.now() };
    this.live.set(fingerprint(id), session);
    return { id, session };
  }

  /** used: a person did something. A page that refreshes itself doesn't keep somebody signed in who has left. */
  get(id: string | undefined, used = true): Session | null {
    if (!id) return null;
    const key = fingerprint(id);
    const s = this.live.get(key);
    if (!s) return null;
    if (this.over(s)) {
      this.live.delete(key);
      return null;
    }
    if (used) s.usedAt = this.now();
    return s;
  }

  endAll(): void { this.live.clear(); this.pending.clear(); }

  close(id: string | undefined): void {
    if (id) this.live.delete(fingerprint(id));
  }

  private over(s: Session): boolean {
    return this.now() - s.usedAt > IDLE_MS || this.now() - s.createdAt > LONGEST_MS;
  }

  sweep(): void {
    for (const [k, s] of this.live) if (this.over(s)) this.live.delete(k);
    for (const [k, p] of this.pending) if (p.expiresAt <= this.now()) this.pending.delete(k);
  }
}

/** At most `max` requests per `windowMs` for each caller. */
export class RateLimit {
  private readonly seen = new Map<string, { until: number; count: number }>();

  constructor(private readonly max: number, private readonly windowMs: number, private readonly clock: () => number = Date.now) {}

  /** Seconds to wait, or 0 when the request may go ahead. */
  hit(key: string): number {
    const now = this.clock();
    if (this.seen.size > 10_000) for (const [k, v] of this.seen) if (v.until <= now) this.seen.delete(k);
    const s = this.seen.get(key);
    if (!s || s.until <= now) {
      this.seen.set(key, { until: now + this.windowMs, count: 1 });
      return 0;
    }
    s.count++;
    return s.count > this.max ? Math.max(1, Math.ceil((s.until - now) / 1000)) : 0;
  }
}
