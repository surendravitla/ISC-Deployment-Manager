/** When a workflow runs, in words: "0 5 1 6 *" is "every year on June 1 at 5:00 AM". A schedule that is more than that stays unsaid. */
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const any = (x: string): boolean => x === '*' || x === '?';
const list = (x: string[]): string => (x.length > 1 ? `${x.slice(0, -1).join(', ')} and ${x[x.length - 1]}` : x[0]);

export function scheduleInWords(cron: string, timeZone?: string): string | null {
  const f = cron.trim().split(/\s+/), quartz = f.length > 5;
  const [min, hour, day, month, week] = quartz ? f.slice(1) : f;
  if (week === undefined || !/^\d{1,2}$/.test(min)) return null;
  const zone = timeZone ? ` (${timeZone} time)` : '';
  if (any(hour)) return any(day) && any(month) && any(week) ? `every hour, ${Number(min)} minutes after the hour` : null;
  const every = /^(?:\*|0)\/(\d{1,2})$/.exec(hour);
  if (every) return any(day) && any(month) && any(week) ? (Number(every[1]) === 1 ? 'every hour' : `every ${Number(every[1])} hours`) : null;
  if (!/^\d{1,2}(,\d{1,2})*$/.test(hour)) return null;
  const at = ` at ${list(hour.split(',').map((h) => `${Number(h) % 12 || 12}:${min.padStart(2, '0')} ${Number(h) % 24 < 12 ? 'AM' : 'PM'}`))}${zone}`;
  if (!any(week)) {
    if (!any(day) || !any(month)) return null;
    const one = (x: string): number => (/^\d$/.test(x) ? (quartz ? Number(x) - 1 : Number(x) % 7) : DAYS.findIndex((d) => d.slice(0, 3).toLowerCase() === x.toLowerCase()));
    const range = /^(\w+)-(\w+)$/.exec(week);
    if (range) { const a = one(range[1]), b = one(range[2]); return a < 0 || b < 0 ? null : a === 1 && b === 5 ? `every weekday${at}` : `every week from ${DAYS[a]} to ${DAYS[b]}${at}`; }
    const days = week.split(',').map(one);
    return days.some((d) => d < 0 || !DAYS[d]) ? null : `every ${list(days.map((d) => DAYS[d]))}${at}`;
  }
  if (any(day)) return any(month) ? `every day${at}` : null;
  if (!/^\d{1,2}$/.test(day)) return null;
  if (any(month)) return `every month on day ${Number(day)}${at}`;
  const m = /^\d{1,2}$/.test(month) ? Number(month) - 1 : MONTHS.findIndex((x) => x.slice(0, 3).toLowerCase() === month.toLowerCase());
  return MONTHS[m] ? `every year on ${MONTHS[m]} ${Number(day)}${at}` : null;
}
