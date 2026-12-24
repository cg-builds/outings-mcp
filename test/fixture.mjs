// A small made-up Outings database for tests. Times are UTC, as Outings stores them.
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

const BASE = {
  source_id: 'lib', series_key: null, dedup_group_id: null, description: null, image_url: null,
  categories: '[]', ends_at: null, all_day: null, timezone: null, recurrence_rule: null,
  status: 'scheduled', venue_name: 'Main Library', address: '1 Main St', town: 'Hyde Park',
  lat: null, lng: null, cost_type: null, cost_amount_cents: null, cost_text: null,
  age_min_months: null, age_max_months: null, age_text: null, registration: null,
  registration_opens_at: null, registration_url: null, indoor_outdoor: 'indoor', stroller_ok: null,
  restrooms: null, caregiver_must_stay: null, duration_minutes: null, source_url: 'https://example.org/e',
  extraction_method: 'feed', content_hash: 'h', first_seen: '2026-12-01', last_seen: '2026-12-01',
};

export const EVENTS = [
  // Saturday Dec 19 10:00 New York = 15:00 UTC. Ages 2-3.
  { id: 1, title: 'Toddler Storytime', starts_at: '2026-12-19T15:00:00.000Z', ends_at: '2026-12-19T15:45:00.000Z', age_min_months: 24, age_max_months: 47, cost_type: 'free' },
  // Saturday Dec 19 at 23:30 New York is Dec 20 04:30 UTC: still Saturday locally.
  { id: 2, title: 'Late Lantern Walk', starts_at: '2026-12-20T04:30:00.000Z', town: 'Rhinebeck', indoor_outdoor: 'outdoor' },
  // Friday Dec 18 at 23:00 New York is Dec 19 04:00 UTC: Friday locally, outside a Saturday query.
  { id: 3, title: 'Friday Night Lights', starts_at: '2026-12-19T04:00:00.000Z' },
  // Date-only, all day Saturday.
  { id: 4, title: 'Winter Market', starts_at: '2026-12-19', town: 'Kingston', cost_type: 'amount', cost_amount_cents: 500 },
  // Teens only.
  { id: 5, title: 'Teen Robotics', starts_at: '2026-12-19T18:00:00.000Z', age_min_months: 156, age_max_months: null },
  // Cancelled.
  { id: 6, title: 'Cancelled Craft', starts_at: '2026-12-19T16:00:00.000Z', status: 'cancelled' },
  // Duplicate of 1 from another source; dedup picked 1.
  { id: 7, title: 'Toddler Storytime (copy)', starts_at: '2026-12-19T15:00:00.000Z', dedup_group_id: 1, source_id: 'tour' },
  // Ages 3-5: a 33 month old is "almost".
  { id: 8, title: 'Preschool Science', starts_at: '2026-12-19T17:00:00.000Z', age_min_months: 36, age_max_months: 71 },
  // A long exhibit that began before the range and is still running.
  { id: 9, title: 'Gingerbread Exhibit', starts_at: '2026-12-01T14:00:00.000Z', ends_at: '2027-01-02T22:00:00.000Z', indoor_outdoor: 'both' },
];

export function fixtureDb(file = ':memory:', extra = []) {
  const db = new Database(file);
  db.exec(SCHEMA);
  const src = db.prepare(`INSERT INTO sources (id, name, adapter, url, enabled, config_json, updated_at)
    VALUES (?, ?, 'ics', 'https://example.org', 1, '{}', '2026-12-01')`);
  src.run('lib', 'Example Library');
  src.run('tour', 'Example Tourism');
  const cols = Object.keys(BASE);
  const ins = db.prepare(`INSERT INTO events (id, source_event_key, title, starts_at, ${cols.join(', ')})
    VALUES (@id, @key, @title, @starts_at, ${cols.map((c) => `@${c}`).join(', ')})`);
  for (const e of [...EVENTS, ...extra]) ins.run({ ...BASE, key: `k${e.id}`, ...e });
  return db;
}
