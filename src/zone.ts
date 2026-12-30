/**
 * Times in the reader's own time zone. Texts are written with UTC ("30 Dec 2026, 14:34 UTC"), so that they mean the same for everybody who
 * keeps them. The pages turn them into the browser's time zone; a message is turned into the one of the person it is about.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomic } from './shared';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WHOLE = /\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec) (\d{4}), (\d\d):(\d\d) UTC\b/g;
const CLOCK = /\b([01]\d|2[0-3]):([0-5]\d) UTC\b/g;

/** Whether this computer knows the time zone, such as America/New_York. */
export function isZone(z: unknown): z is string {
  if (typeof z !== 'string' || !/^[A-Za-z][A-Za-z0-9_+/-]{1,60}$/.test(z)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; }
}

const partsOf = (d: Date, zone: string): Record<string, string> => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' })
  .formatToParts(d).map((p) => [p.type, p.value]));

/** The text with its times in `zone`: "30 Dec 2026, 09:34 EST". A time without a day is one of today or tomorrow. */
export function inZone(text: string, zone: string | null | undefined, now = new Date()): string {
  if (!zone || zone === 'UTC' || !text.includes('UTC') || !isZone(zone)) return text;
  return text
    .replace(WHOLE, (_, d, m, y, h, min) => { const p = partsOf(new Date(Date.UTC(+y, MONTHS.indexOf(m.slice(0, 3)), +d, +h, +min)), zone); return `${p.day} ${MONTHS[+p.month - 1]} ${p.year}, ${p.hour}:${p.minute} ${p.timeZoneName}`; })
    .replace(CLOCK, (_, h, min) => { const at = new Date(now); at.setUTCHours(+h, +min, 0, 0); const p = partsOf(at, zone); return `${p.hour}:${p.minute} ${p.timeZoneName}`; });
}

const fileOf = (dataDir: string): string => join(dataDir, 'time-zones.json');
const known = (dataDir: string): Record<string, { zone: string; at: string }> => { try { return JSON.parse(readFileSync(fileOf(dataDir), 'utf8')); } catch { return {}; } };
const seen = new Map<string, string>();

/** Keeps the time zone of somebody's browser, for the messages about their deployments. Written only when it is another one. */
export function rememberZone(dataDir: string, name: string, zone: unknown): void {
  const k = `${dataDir}|${name.toLowerCase()}`;
  if (!name || seen.get(k) === zone || !isZone(zone)) return;
  seen.set(k, zone);
  const all = known(dataDir);
  if (all[name.toLowerCase()]?.zone === zone || !existsSync(dataDir)) return;
  try { writeAtomic(fileOf(dataDir), `${JSON.stringify({ ...all, [name.toLowerCase()]: { zone, at: new Date().toISOString() } })}\n`); } catch { seen.delete(k); /* tried again with the next request */ }
}

/** The time zone of the first of these people who is known, or of whoever came last. */
export function zoneOf(dataDir: string, names: (string | undefined)[]): string | null {
  const all = known(dataDir);
  for (const n of names) { const z = n && all[n.toLowerCase()]?.zone; if (z) return z; }
  return Object.values(all).sort((a, b) => b.at.localeCompare(a.at))[0]?.zone ?? null;
}
