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
    ['Independence Day', ymd(year, 7, 4)],
    ['Labor Day weekend', ...longWeekend(nthWeekday(year, 9, MON, 1))],
    ['Halloween', ymd(year, 10, 31)],
    ['Thanksgiving', nthWeekday(year, 11, THU, 4)],
    ['Christmas Eve', ymd(year, 12, 24)],
    ['Christmas', ymd(year, 12, 25)],
    // "Between Christmas and New Year's" is the days after Christmas, not Christmas Eve.
    ["between Christmas and New Year's", ymd(year, 12, 26), ymd(year, 12, 31)],
    ["New Year's Eve", ymd(year, 12, 31)],
  ].map(([name, start, end]) => [name, start, end ?? start]);
}

/** Named days that end on or after today and start within `withinDays`, soonest first. */
export function upcomingNamedDays(day, withinDays = 60) {
  const year = Number(day.slice(0, 4));
  const last = addDays(day, withinDays);
  return [...namedDays(year), ...namedDays(year + 1)]
    .filter(([, start, end]) => end >= day && start <= last)
    // Once it has started, the Christmas-to-New-Year span runs from today: an earlier start is refused.
    .map(([name, start, end]) => (name.startsWith('between Christmas') && start < day ? [name, day, end] : [name, start, end]))
    .sort((a, b) => (a[1] < b[1] ? -1 : 1));
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Relative ranges as [name, start, end]. A week runs Monday to Sunday. */
export function relativeRanges(day) {
  const wd = weekdayIndex(day);
  // The first Saturday and Sunday of next month, so "the first weekend of January" is copied.
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  const [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1];
  const firstSaturday = nthWeekday(ny, nm, 6, 1);
  const saturday = wd === 0 ? addDays(day, -1) : addDays(day, 6 - wd);
  const sunday = addDays(saturday, 1);
  const nextMonday = addDays(day, ((8 - wd) % 7) || 7);
  return [
    ['tomorrow', addDays(day, 1), addDays(day, 1)],
    // On a Sunday "this weekend" is just today.
    ['this weekend', wd === 0 ? day : saturday, sunday],
    ['next week', nextMonday, addDays(nextMonday, 6)],
    [`first weekend of ${MONTH_NAMES[nm - 1]}`, firstSaturday, addDays(firstSaturday, 1)],
  ];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * The date sentences for the list tool's description. Dates are written "Dec 19", with the year
 * only where it changes ("Jan 1 2027"): a full YYYY-MM-DD costs qwen3 11 tokens, "Dec 19" costs 4.
 */
export function dateHints(day) {
  let year = day.slice(0, 4);
  const short = (d) => {
    const text = `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8))}`;
    if (d.slice(0, 4) === year) return text;
    year = d.slice(0, 4);
    return `${text} ${year}`;
  };
  const span = ([name, start, end]) => {
    if (start === end) return `${name} ${short(start)}`;
    if (start.slice(0, 7) === end.slice(0, 7)) return `${name} ${short(start).replace(/^(\w+ \d+)/, `$1-${Number(end.slice(8))}`)}`;
    return `${name} ${short(start)} to ${short(end)}`;
  };
  const head = `Today is ${weekdayName(day)} ${short(day)} ${year}`;
  // "only" keeps a rainy "tomorrow" that falls on a Saturday from growing into the weekend.
  const relative = relativeRanges(day).map((r) => (r[0] === 'tomorrow' ? `${span(r)} only` : span(r))).join('; ');
  // Weekday names for the next seven days, so "Monday" or "the day after Christmas" is copied too.
  const week = Array.from({ length: 7 }, (_, i) => addDays(day, i + 1))
    .map((d) => `${weekdayName(d).slice(0, 3)} ${short(d)}`).join(', ');
  const coming = upcomingNamedDays(day).map(span).join(', ');
  // A month already past this year means next year: "January 9" asked in December is 2027.
  const month = Number(day.slice(5, 7));
  const nextYear = Number(day.slice(0, 4)) + 1;
  const yearRule = month === 1 ? '' : month === 2 ? ` Jan dates are ${nextYear}.` : ` Jan to ${MONTHS[month - 2]} dates are ${nextYear}.`;
  return `${head}; ${relative}. Next days: ${week}.${yearRule}${coming ? ` Coming up: ${coming}.` : ''}`;
}
