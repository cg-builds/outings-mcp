// Turns database rows into the compact objects a model reads. Null fields are left out, so a
// missing value always means "the source didn't say", never an empty string.

import { localDay, shortWhen } from './time.mjs';

/** Drops null and undefined fields. */
export function compact(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));
}

/** "free", "$12", "$7.50", "with admission", or null when the source gave no cost. */
export function costLabel(type, cents) {
  if (type === 'free') return 'free';
  if (type === 'with_admission') return 'with admission';
  if (type === 'amount' && Number.isInteger(cents)) {
    return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
  }
  return null;
}

const ageWord = (m) => (m % 12 === 0 ? `${m / 12}y` : `${m}mo`);

/** "3y+", "1y-3y", "up to 47mo", or null when the source gave no ages. */
export function agesLabel(min, max) {
  if (min === null && max === null) return null;
  if (max === null) return min === 0 ? 'all ages' : `${ageWord(min)}+`;
  // Outings stores "ages 1-3" as 12..47 months: show the top as a whole year when it is one.
  const top = (max + 1) % 12 === 0 ? `${(max + 1) / 12 - 1}y` : ageWord(max);
  if (min === null || min === 0) return `up to ${top}`;
  return `${ageWord(min)}-${top}`;
}

/** For runs that end on a later day (a show, an exhibit): "Jan 17". Null otherwise. */
export function untilLabel(row, timeZone) {
  if (!row.ends_at) return null;
  const endDay = localDay(row.ends_at, timeZone);
  if (endDay <= localDay(row.starts_at, timeZone)) return null;
  return shortWhen(endDay, timeZone).split(' ').slice(1).join(' ');
}

export function listItem(row, timeZone) {
  return compact({
    id: row.id,
    title: row.title,
    when: shortWhen(row.starts_at, timeZone),
    until: untilLabel(row, timeZone),
    town: row.town,
    venue: row.venue_name,
    cost: costLabel(row.cost_type, row.cost_amount_cents),
    ages: agesLabel(row.age_min_months, row.age_max_months),
    age_fit: row.age_fit,
    setting: row.indoor_outdoor,
  });
}

const DESCRIPTION_CHARS = 600;

export function detail(row, timeZone) {
  const text = row.description?.replace(/\s+/g, ' ').trim() || null;
  return compact({
    id: row.id,
    title: row.title,
    status: row.status === 'cancelled' ? 'cancelled' : null,
    starts: shortWhen(row.starts_at, timeZone),
    ends: shortWhen(row.ends_at, timeZone),
    venue: row.venue_name,
    address: row.address,
    town: row.town,
    cost: costLabel(row.cost_type, row.cost_amount_cents) ?? row.cost_text,
    cost_text: row.cost_text,
    ages: agesLabel(row.age_min_months, row.age_max_months),
    age_text: row.age_text,
    registration: row.registration,
    registration_url: row.registration_url,
    setting: row.indoor_outdoor,
    description: text && text.length > DESCRIPTION_CHARS ? `${text.slice(0, DESCRIPTION_CHARS)}...` : text,
    source: row.source_name,
    url: row.source_url,
  });
}
