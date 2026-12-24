// Dates a small model gets wrong when it works them out itself: "tomorrow", "this weekend",
// "next week" and named days like MLK weekend. The server works them out once from today and puts
// them in the tool description, so the model only has to copy a date. All days are YYYY-MM-DD.

const DAY_MS = 86_400_000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const toMs = (day) => Date.parse(`${day}T00:00:00Z`);
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day, n) => fromMs(toMs(day) + n * DAY_MS);
const weekdayIndex = (day) => new Date(toMs(day)).getUTCDay();
export const weekdayName = (day) => WEEKDAYS[weekdayIndex(day)];
const ymd = (y, m, d) => fromMs(Date.UTC(y, m - 1, d));

/** The nth (1-based) given weekday of a month; n = -1 for the last one. */
function nthWeekday(year, month, weekday, n) {
  if (n === -1) {
    const last = ymd(year, month + 1, 0);
    return addDays(last, -((weekdayIndex(last) - weekday + 7) % 7));
  }
  const first = ymd(year, month, 1);
  return addDays(first, ((weekday - weekdayIndex(first) + 7) % 7) + 7 * (n - 1));
}

/** Easter Sunday (Gregorian), by the anonymous computus. */
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return ymd(year, month, ((h + l - 7 * m + 114) % 31) + 1);
}

/** A Monday holiday as the Saturday-to-Monday weekend around it. */
const longWeekend = (monday) => [addDays(monday, -2), monday];

/** Named days in one year: [name, start, end]. US holidays families plan around. */
function namedDays(year) {
  const MON = 1, THU = 4, SUN = 0;
  return [
    ["New Year's Day", ymd(year, 1, 1)],
    ['MLK weekend', ...longWeekend(nthWeekday(year, 1, MON, 3))],
    ["Valentine's Day", ymd(year, 2, 14)],
    ["Presidents' Day weekend", ...longWeekend(nthWeekday(year, 2, MON, 3))],
    ['Easter', easter(year)],
    ["Mother's Day", nthWeekday(year, 5, SUN, 2)],
    ['Memorial Day weekend', ...longWeekend(nthWeekday(year, 5, MON, -1))],
    ["Father's Day", nthWeekday(year, 6, SUN, 3)],
    ['July 4', ymd(year, 7, 4)],
    ['Labor Day weekend', ...longWeekend(nthWeekday(year, 9, MON, 1))],
    ['Halloween', ymd(year, 10, 31)],
    ['Thanksgiving', nthWeekday(year, 11, THU, 4)],
    ['Christmas Eve', ymd(year, 12, 24)],
    ['Christmas', ymd(year, 12, 25)],
    ["New Year's Eve", ymd(year, 12, 31)],
  ].map(([name, start, end]) => [name, start, end ?? start]);
}

/** Named days that end on or after today and start within `withinDays`, soonest first. */
export function upcomingNamedDays(day, withinDays = 60) {
  const year = Number(day.slice(0, 4));
  const last = addDays(day, withinDays);
  return [...namedDays(year), ...namedDays(year + 1)]
    .filter(([, start, end]) => end >= day && start <= last)
    .sort((a, b) => (a[1] < b[1] ? -1 : 1));
}

/** Relative ranges as [name, start, end]. A week runs Monday to Sunday. */
export function relativeRanges(day) {
  const wd = weekdayIndex(day);
  const saturday = wd === 0 ? addDays(day, -1) : addDays(day, 6 - wd);
  const sunday = addDays(saturday, 1);
  const nextMonday = addDays(day, ((8 - wd) % 7) || 7);
  return [
    ['tomorrow', addDays(day, 1), addDays(day, 1)],
    // On a Sunday "this weekend" is just today.
    ['this weekend', wd === 0 ? day : saturday, sunday],
    ['next week', nextMonday, addDays(nextMonday, 6)],
  ];
}

const span = ([name, start, end]) => `${name} ${start === end ? start : `${start} to ${end}`}`;

/** The date sentences for the list tool's description. */
export function dateHints(day) {
  const coming = upcomingNamedDays(day).map(span).join(', ');
  return `Today is ${weekdayName(day)} ${day}; ${relativeRanges(day).map(span).join('; ')}.${coming ? ` Coming up: ${coming}.` : ''}`;
}
