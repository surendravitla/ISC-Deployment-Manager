/**
 * Short waits, so the screen can show them. When a tenant asks the app to slow down, or its allowance is used up
 * for a moment, the call waits and then carries on from the same object. The running step is told here how long.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export interface SlowDown { seconds: number; tenant: string; what: string }

const listening = new AsyncLocalStorage<(w: SlowDown) => void>();

/** Runs a step; `told` hears about each wait of a second or more inside it. */
export const hearingWaits = <T>(told: (w: SlowDown) => void, work: () => T): T => listening.run(told, work);

export function noteWait(w: SlowDown): void {
  if (w.seconds >= 1) listening.getStore()?.(w);
}
