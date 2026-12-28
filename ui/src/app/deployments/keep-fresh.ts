import { DestroyRef, inject } from '@angular/core';

/**
 * Looks again every 20 seconds while the page is in view, and at once when somebody comes back to it, so a page left open never shows
 * what was true an hour ago. It says nothing when a look fails: the next one follows. Call it in a constructor or field.
 */
export function keepFresh(look: () => Promise<void>, everyMs = 20_000): void {
  let busy = false;
  const go = async () => {
    if (busy || document.hidden) return;
    busy = true;
    try { await look(); } catch { /* the next look */ } finally { busy = false; }
  };
  const timer = setInterval(() => void go(), everyMs), seen = () => void go();
  document.addEventListener('visibilitychange', seen);
  inject(DestroyRef).onDestroy(() => { clearInterval(timer); document.removeEventListener('visibilitychange', seen); });
}
