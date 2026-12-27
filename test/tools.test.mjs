import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callTool, toolDefinitions, MAX_RESULTS } from '../src/tools.mjs';
import { agesLabel, costLabel } from '../src/format.mjs';
import { isDay, localMidnightUtc } from '../src/time.mjs';
import { parseCidrs, ipAllowed } from '../src/net.mjs';
import { dateHints, relativeRanges, upcomingNamedDays } from '../src/calendar.mjs';
import { fixtureDb } from './fixture.mjs';

const TZ = 'America/New_York';
const db = fixtureDb();
// A fixed clock so the town enum does not change as the fixture dates pass.
const NOW = new Date('2026-12-18T17:00:00Z');
const list = (args) => {
  const r = callTool(db, 'outings_list_events', args, TZ, NOW);
  return r.isError ? r : JSON.parse(r.content[0].text);
};
const ids = (out) => out.events.map((e) => e.id);
const SAT = { start: '2026-12-19', end: '2026-12-19' };

test('tool schemas are flat, closed and carry a town enum from the data', () => {
  const [listTool, getTool] = toolDefinitions(db, TZ, NOW);
  assert.equal(listTool.name, 'outings_list_events');
  assert.equal(getTool.name, 'outings_get_event');
  for (const t of [listTool, getTool]) {
    assert.equal(t.inputSchema.additionalProperties, false);
    for (const p of Object.values(t.inputSchema.properties)) assert.notEqual(p.type, 'object');
  }
  assert.ok(getTool.description.length < 120);
  // The list description grows with the date hints but stays small.
  assert.ok(listTool.description.length < 650, String(listTool.description.length));
  assert.deepEqual(listTool.inputSchema.properties.town.enum, ['Hyde Park', 'Kingston', 'Rhinebeck']);
  assert.match(listTool.description, /today is Friday Dec 18 2026/i);
  // Every optional filter says when to set it, so small models leave it out otherwise.
  const { properties, required } = listTool.inputSchema;
  for (const [key, p] of Object.entries(properties)) {
    if (!required.includes(key)) assert.match(p.description, /only if the user/i, key);
  }
});

test('date hints: relative ranges and named days from today', () => {
  const range = (day, name) => relativeRanges(day).find((r) => r[0] === name).slice(1);
  // Friday 2026-12-18, the eval's today.
  assert.deepEqual(range('2026-12-18', 'tomorrow'), ['2026-12-19', '2026-12-19']);
  assert.deepEqual(range('2026-12-18', 'this weekend'), ['2026-12-19', '2026-12-20']);
  assert.deepEqual(range('2026-12-18', 'next week'), ['2026-12-21', '2026-12-27']);
  // Saturday and Sunday: the weekend is the one we are in; Sunday's next week starts tomorrow.
  assert.deepEqual(range('2026-12-19', 'this weekend'), ['2026-12-19', '2026-12-20']);
  assert.deepEqual(range('2026-12-20', 'this weekend'), ['2026-12-20', '2026-12-20']);
  assert.deepEqual(range('2026-12-20', 'next week'), ['2026-12-21', '2026-12-27']);
  // A Monday: next week is seven days on, not today.
  assert.deepEqual(range('2026-12-21', 'next week'), ['2026-12-28', '2027-01-03']);
  // The first weekend of next month: Jan 1 2027 is a Friday, so it is Jan 2-3, not Jan 1-2.
  assert.deepEqual(range('2026-12-18', 'first weekend of January'), ['2027-01-02', '2027-01-03']);
  // A month that starts on a Saturday, and one that starts on a Sunday (its first Saturday is the 7th).
  assert.deepEqual(range('2027-04-10', 'first weekend of May'), ['2027-05-01', '2027-05-02']);
  assert.deepEqual(range('2027-07-10', 'first weekend of August'), ['2027-08-07', '2027-08-08']);

  const named = Object.fromEntries(upcomingNamedDays('2026-12-18').map(([n, a, b]) => [n, [a, b]]));
  assert.deepEqual(named['MLK weekend'], ['2027-01-16', '2027-01-18']);
  assert.deepEqual(named["Valentine's Day"], ['2027-02-14', '2027-02-14']);
  assert.deepEqual(named["New Year's Eve"], ['2026-12-31', '2026-12-31']);
  assert.deepEqual(named["between Christmas and New Year's"], ['2026-12-26', '2026-12-31']);
  assert.deepEqual(Object.fromEntries(upcomingNamedDays('2026-12-29').map(([n, a, b]) => [n, [a, b]]))["between Christmas and New Year's"], ['2026-12-29', '2026-12-31']);
  assert.match(dateHints('2026-12-18'), /tomorrow Dec 19 only; this weekend Dec 19-20/);
  assert.equal(named.Easter, undefined, 'more than 60 days out');
  const later = (day) => Object.fromEntries(upcomingNamedDays(day, 366).map(([n, a, b]) => [n, [a, b]]));
  assert.deepEqual(later('2027-01-01').Easter, ['2027-03-28', '2027-03-28']);
  assert.deepEqual(later('2027-01-01')['Memorial Day weekend'], ['2027-05-29', '2027-05-31']);
  assert.deepEqual(later('2027-01-01').Thanksgiving, ['2027-11-25', '2027-11-25']);
  assert.deepEqual(later('2028-01-01').Easter, ['2028-04-16', '2028-04-16']);
  // A long weekend still listed on its Monday.
  assert.ok(dateHints('2027-01-18').includes('MLK weekend Jan 16-18'));
  assert.match(dateHints('2027-02-26'), /\. Jan dates are 2028\./);
  assert.doesNotMatch(dateHints('2027-01-10'), /dates are/);
  // The next seven days by weekday name, so "Monday" is copied, not counted.
  assert.match(dateHints('2026-12-18'), /Next days: Sat Dec 19 2026, Sun Dec 20, Mon Dec 21, Tue Dec 22, Wed Dec 23, Thu Dec 24, Fri Dec 25\./);
  // Short dates carry the year only where it changes, both ways.
  assert.equal(
    dateHints('2026-12-27'),
    "Today is Sunday Dec 27 2026; tomorrow Dec 28 only; this weekend Dec 27; next week Dec 28 to Jan 3 2027; first weekend of January Jan 2-3. "
      + "Next days: Mon Dec 28 2026, Tue Dec 29, Wed Dec 30, Thu Dec 31, Fri Jan 1 2027, Sat Jan 2, Sun Jan 3. "
      + "Jan to Nov dates are 2027. Coming up: between Christmas and New Year's Dec 27-31 2026, New Year's Eve Dec 31, New Year's Day Jan 1 2027, MLK weekend Jan 16-18, "
      + "Presidents' Day weekend Feb 13-15, Valentine's Day Feb 14.",
  );
});

test('today in the description follows the clock', () => {
  const [listTool] = toolDefinitions(db, TZ, new Date('2027-01-04T03:00:00Z')); // 22:00 Jan 3 in New York
  assert.match(listTool.description, /today is Sunday Jan 3 2027/i);
});

test('local day bounds follow New York time, not UTC', () => {
  assert.equal(localMidnightUtc('2026-12-19', TZ), '2026-12-19T05:00:00.000Z');
  assert.equal(localMidnightUtc('2027-07-04', TZ), '2027-07-04T04:00:00.000Z');
  // DST starts 2027-03-14: midnight is still EST.
  assert.equal(localMidnightUtc('2027-03-14', TZ), '2027-03-14T05:00:00.000Z');
  assert.equal(localMidnightUtc('2027-03-15', TZ), '2027-03-15T04:00:00.000Z');
});

test('Saturday holds late-night and date-only events, not Friday night, cancelled or duplicates', () => {
  const out = list(SAT);
  assert.deepEqual(new Set(ids(out)), new Set([1, 2, 4, 5, 8, 9]));
  assert.equal(out.total, 6);
  assert.equal(out.events.find((e) => e.id === 2).when, 'Sat Dec 19 23:30');
  assert.equal(out.events.find((e) => e.id === 4).when, 'Sat Dec 19');
  assert.equal(out.events.find((e) => e.id === 9).until, 'Jan 2');
  assert.equal(out.events.find((e) => e.id === 1).until, undefined);
});

test('kid age drops wrong-age events and ranks match, almost, unknown', () => {
  const out = list({ ...SAT, kid_age_months: 33 });
  assert.ok(!ids(out).includes(5), 'teen event hidden');
  assert.equal(out.events[0].id, 1);
  assert.equal(out.events[0].age_fit, 'match');
  assert.equal(out.events[1].id, 8);
  assert.equal(out.events[1].age_fit, 'almost');
  assert.ok(out.events.slice(2).every((e) => e.age_fit === 'unknown'));
});

test('town, setting and free_only filters', () => {
  assert.deepEqual(ids(list({ ...SAT, town: 'Kingston' })), [4]);
  assert.deepEqual(new Set(ids(list({ ...SAT, setting: 'outdoor' }))), new Set([2, 9]));
  assert.deepEqual(ids(list({ ...SAT, free_only: true })), [1]);
});

test('at most 10 results, with the true total and a note', () => {
  const many = Array.from({ length: 14 }, (_, i) => ({
    id: 100 + i, title: `Open Play ${i}`, starts_at: `2027-01-0${(i % 5) + 2}T15:00:00.000Z`,
  }));
  const big = fixtureDb(':memory:', many);
  const out = JSON.parse(callTool(big, 'outings_list_events', { start: '2027-01-02', end: '2027-01-06' }, TZ, NOW).content[0].text);
  assert.equal(out.shown, MAX_RESULTS);
  assert.equal(out.total, 15); // 14 plus the running exhibit
  assert.match(out.note, /narrow/);
});

test('bad arguments come back as isError text a model can fix', () => {
  const cases = [
    [{ start: '2026-12-19' }, /"end" is required/],
    [{ start: '12/19/2026', end: '2026-12-19' }, /YYYY-MM-DD/],
    [{ start: '2027-02-30', end: '2027-03-01' }, /real date/],
    [{ start: '2026-12-20', end: '2026-12-19' }, /before/],
    [{ start: '2026-12-19', end: '2027-02-01' }, /at most 31 days/],
    [{ start: '2026-01-09', end: '2026-01-09' }, /before today, 2026-12-18; a date with no year is the next one, 2027-01-09/],
    [{ start: '2026-12-17', end: '2026-12-20' }, /start from 2026-12-18 instead/],
    [{ ...SAT, town: 'Atlantis' }, /must be one of/],
    [{ ...SAT, kid_age_months: '3 years' }, /integer/],
    [{ ...SAT, kid_age_months: 400 }, /0 to 216/],
    [{ ...SAT, color: 'red' }, /unknown argument/],
  ];
  for (const [args, re] of cases) {
    const r = list(args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.content[0].text, re);
  }
});

test('null optionals mean "not given"', () => {
  assert.equal(list({ ...SAT, town: null, kid_age_months: null }).total, 6);
});

test('get_event returns details and refuses unknown ids', () => {
  const ok = JSON.parse(callTool(db, 'outings_get_event', { id: 1 }, TZ, NOW).content[0].text);
  assert.equal(ok.title, 'Toddler Storytime');
  assert.equal(ok.cost, 'free');
  assert.equal(ok.ages, '2y-3y');
  assert.equal(ok.source, 'Example Library');
  const missing = callTool(db, 'outings_get_event', { id: 999 }, TZ);
  assert.equal(missing.isError, true);
  assert.equal(callTool(db, 'outings_drop_tables', {}, TZ).isError, true);
});

test('labels', () => {
  assert.equal(agesLabel(36, null), '3y+');
  assert.equal(agesLabel(0, null), 'all ages');
  assert.equal(agesLabel(12, 47), '1y-3y');
  assert.equal(agesLabel(null, 47), 'up to 3y');
  assert.equal(agesLabel(18, 30), '18mo-30mo');
  assert.equal(agesLabel(null, null), null);
  assert.equal(costLabel('amount', 750), '$7.50');
  assert.equal(costLabel('amount', 500), '$5');
  assert.equal(costLabel(null, null), null);
  assert.ok(isDay('2028-02-29'));
  assert.ok(!isDay('2027-02-29'));
});

test('IPv4 allowlist', () => {
  const nets = parseCidrs('127.0.0.1/32,192.0.2.0/24,198.51.100.0/24');
  assert.ok(ipAllowed('192.0.2.10', nets));
  assert.ok(ipAllowed('::ffff:198.51.100.5', nets));
  assert.ok(!ipAllowed('203.0.113.10', nets));
  assert.ok(!ipAllowed('8.8.8.8', nets));
  assert.ok(!ipAllowed('::1', nets));
  assert.throws(() => parseCidrs('192.0.2.0/33'));
});
