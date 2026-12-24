// Local-day arithmetic for one IANA time zone, with no date library.

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar day written YYYY-MM-DD. */
export function isDay(s) {
  const m = typeof s === 'string' && DAY.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Whole days from a to b (both YYYY-MM-DD). */
export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** The day after a YYYY-MM-DD day. */
export function nextDay(day) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** Offset of timeZone from UTC at an instant, in milliseconds (New York in winter: -5 h). */
function offsetMs(instantMs, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instantMs));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** UTC ISO instant of local midnight starting `day` in timeZone. Checked twice for DST days. */
export function localMidnightUtc(day, timeZone) {
  const naive = Date.parse(`${day}T00:00:00Z`);
  let t = naive - offsetMs(naive, timeZone);
  t = naive - offsetMs(t, timeZone);
  return new Date(t).toISOString();
}

/** Today in timeZone as YYYY-MM-DD. */
export function today(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** "Sat Dec 19 10:00" for a stored starts_at; date-only rows give "Sat Dec 19". */
export function shortWhen(stored, timeZone) {
  if (!stored) return null;
  if (stored.length === 10) {
    return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
      .format(new Date(`${stored}T12:00:00Z`)).replace(',', '');
  }
  const d = new Date(stored);
  const date = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(d).replace(',', '');
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return `${date} ${time}`;
}

/** Local YYYY-MM-DD of a stored starts_at. */
export function localDay(stored, timeZone) {
  return stored.length === 10 ? stored : today(timeZone, new Date(stored));
}
