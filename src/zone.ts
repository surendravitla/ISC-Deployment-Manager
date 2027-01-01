/**
 * Times in the reader's own time zone. Texts are written with UTC ("30 Dec 2026, 14:34 UTC"), so that they mean the same for everybody who
 * keeps them. The pages turn them into the browser's time zone; a message is turned into the one of the person it is about.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomic } from './shared';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WHOLE = /\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec) (\d{4}), (\d\d):(\d\d) UTC\b/g;
/** As SailPoint and the records write it: 2026-12-30T17:59:59.864Z. */
const ISO = /\b\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z\b/g;
const CLOCK = /\b([01]\d|2[0-3]):([0-5]\d) UTC\b/g;

/** Whether this computer knows the time zone, such as America/New_York. */
export function isZone(z: unknown): z is string {
  if (typeof z !== 'string' || !/^[A-Za-z][A-Za-z0-9_+/-]{1,60}$/.test(z)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; }
}

/** "EST", "IST", "GMT": the short name people use. English has one for a zone in the countries it is used in only, hence the list. */
const LOCALES = ['en-US', 'en-GB', 'en-IN', 'en-AU', 'en-NZ', 'en-ZA'];
function nameOf(d: Date, zone: string): string {
  let first = '';
  for (const l of LOCALES) {
    const n = new Intl.DateTimeFormat(l, { timeZone: zone, timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value ?? '';
    if (/^[A-Z]{2,5}$/.test(n)) return n;
    first ||= n;
  }
  return first;
}
const partsOf = (d: Date, zone: string): Record<string, string> => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
  .formatToParts(d).map((p) => [p.type, p.value]));
const time = (d: Date, zone: string): string => { const p = partsOf(d, zone); return `${p.hour}:${p.minute} ${p.dayPeriod} ${nameOf(d, zone)}`; };
const dayAndTime = (d: Date, zone: string): string => { const p = partsOf(d, zone); return `${p.day} ${MONTHS[+p.month - 1]} ${p.year}, ${time(d, zone)}`; };

/** The text with its times in `zone`, as people say them: "30 Dec 2026, 1:00 PM EST". A time without a day is one of today or tomorrow. */
export function inZone(text: string, zone: string | null | undefined, now = new Date()): string {
  const z = isZone(zone) ? zone : 'UTC';
  return text
    .replace(ISO, (all) => (Number.isNaN(Date.parse(all)) ? all : dayAndTime(new Date(all), z)))
    .replace(WHOLE, (_, d, m, y, h, min) => dayAndTime(new Date(Date.UTC(+y, MONTHS.indexOf(m.slice(0, 3)), +d, +h, +min)), z))
    .replace(CLOCK, (_, h, min) => { const at = new Date(now); at.setUTCHours(+h, +min, 0, 0); return time(at, z); });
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

/** The company's time zone, the same in every message and on every page: the one in Settings, otherwise the one most people here have. */
export function companyZone(set: string | undefined, dataDir: string): string | null {
  if (isZone(set)) return set;
  const n = new Map<string, number>();
  for (const x of Object.values(known(dataDir))) if (isZone(x?.zone)) n.set(x.zone, (n.get(x.zone) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}
