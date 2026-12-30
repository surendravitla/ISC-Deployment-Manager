/**
 * Short waits, so the screen can show them. When a tenant asks the app to slow down, or its allowance is used up
 * for a moment, the call waits and then carries on from the same object. The running step is told here how long.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** SailPoint works through people first: said in its own words, since it isn't a limit. */
export const BUSY_IDENTITIES = 'identity tasks in progress';

/** The tenant takes one import at a time, whoever started the other one. */
export const OTHER_IMPORT = 'another import in progress';

export interface SlowDown { seconds: number; tenant: string; what: string }

const listening = new AsyncLocalStorage<(w: SlowDown) => void>();

/** Runs a step; `told` hears about each wait of a second or more inside it. */
export const hearingWaits = <T>(told: (w: SlowDown) => void, work: () => T): T => listening.run(told, work);

const guards = new AsyncLocalStorage<{ mine: () => void; back?: () => Promise<void> }>();
/**
 * Runs a step whose writes, to a tenant and to the records, are only made while `mine` doesn't throw. `back` waits for the folder the
 * records are in, when it is one on a network that has gone away.
 */
export const guarded = <T>(mine: () => void, work: () => T, back?: () => Promise<void>): T => guards.run({ mine, back }, work);
/** Throws when another computer has taken over the running step. */
export const stillMine = (): void => { guards.getStore()?.mine(); };
/** Asked before each call to a tenant: nothing is read or written that couldn't be put on record. */
export const recordsThere = async (): Promise<void> => { await guards.getStore()?.back?.(); };

export function noteWait(w: SlowDown): void {
  if (w.seconds >= 1) listening.getStore()?.(w);
}
