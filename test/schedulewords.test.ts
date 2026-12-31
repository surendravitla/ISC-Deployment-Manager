import assert from 'node:assert/strict';
import test from 'node:test';
import { scheduleInWords } from '../src/schedulewords';

test('the schedule of a workflow in words, and nothing where it is more than words can say', () => {
  const said: [string, string | null][] = [
    ['0 5 1 6 *', 'every year on June 1 at 5:00 AM'], ['30 17 * * *', 'every day at 5:30 PM'], ['0 0 * * 1-5', 'every weekday at 12:00 AM'], ['0 9,17 * * 1', 'every Monday at 9:00 AM and 5:00 PM'],
    ['0 8 15 * *', 'every month on day 15 at 8:00 AM'], ['0 0 12 ? * MON,FRI *', 'every Monday and Friday at 12:00 PM'], ['0 */4 * * *', 'every 4 hours'], ['15 * * * *', 'every hour, 15 minutes after the hour'],
    ['0 6 * * 0', 'every Sunday at 6:00 AM'], ['0 0 6 ? * 1', 'every Sunday at 6:00 AM'], ['*/5 * * * *', null], ['0 5 1-7 * 1', null], ['weekly', null]];
  for (const [cron, words] of said) assert.equal(scheduleInWords(cron), words, cron);
  assert.equal(scheduleInWords('0 5 * * *', 'America/New_York'), 'every day at 5:00 AM (America/New_York time)');
});
