-- outings_get_event: one event with the details the list leaves out.
-- :id is the event id from outings_list_events. Family data (plans, journal) is never read.

SELECT
  e.id, e.title, e.description, e.starts_at, e.ends_at, e.all_day, e.status,
  e.venue_name, e.address, e.town,
  e.cost_type, e.cost_amount_cents, e.cost_text,
  e.age_min_months, e.age_max_months, e.age_text,
  e.registration, e.registration_url,
  e.indoor_outdoor, e.source_url,
  s.name AS source_name
FROM events AS e
JOIN sources AS s ON s.id = e.source_id
WHERE e.id = :id;
