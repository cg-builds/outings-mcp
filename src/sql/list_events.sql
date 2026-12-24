-- outings_list_events: events that overlap a range of local days, with an age fit worked out here.
--
-- Parameters (all named, bound by better-sqlite3, never pasted into the text):
--   :start_day, :end_day   local days 'YYYY-MM-DD', end inclusive (for date-only rows)
--   :start_utc, :end_utc   the same range as UTC instants, end exclusive (for timed rows)
--   :age                   child's age in months, or NULL for no age filter
--   :town                  exact town name, or NULL
--   :setting               'indoor' | 'outdoor', or NULL
--   :free_only             1 to keep only events the source calls free, else 0
--   :limit                 rows to return (the server asks for at most 10)
--
-- Outings stores timed events as UTC ISO strings ('2026-12-19T15:00:00.000Z') and date-only
-- events as 'YYYY-MM-DD'. The two are compared against different bounds because a plain string
-- comparison of '2026-12-19' with '2026-12-19T05:00:00.000Z' gives the wrong answer.
--
-- age_fit copies the rule in Outings src/scoring/score.ts ageFit(): within 3 months of the range
-- is 'almost'; no range at all is 'unknown'. Wrong-age events are dropped, never ranked low.

WITH candidates AS (
  SELECT
    e.id, e.title, e.starts_at, e.ends_at, e.venue_name, e.town,
    e.cost_type, e.cost_amount_cents, e.age_min_months, e.age_max_months, e.indoor_outdoor,
    CASE
      WHEN :age IS NULL THEN NULL
      WHEN e.age_min_months IS NULL AND e.age_max_months IS NULL THEN 'unknown'
      WHEN e.age_min_months IS NOT NULL AND :age < e.age_min_months - 3 THEN 'too_young'
      WHEN e.age_min_months IS NOT NULL AND :age < e.age_min_months THEN 'almost'
      WHEN e.age_max_months IS NOT NULL AND :age > e.age_max_months + 3 THEN 'too_old'
      WHEN e.age_max_months IS NOT NULL AND :age > e.age_max_months THEN 'almost'
      ELSE 'match'
    END AS age_fit
  FROM events AS e
  WHERE e.status = 'scheduled'
    -- One row per duplicate group: the copy the dedup pass picked to show.
    AND (e.dedup_group_id IS NULL OR e.dedup_group_id = e.id)
    -- Overlaps the range: starts before it ends, ends (or starts) after it starts.
    AND CASE
          WHEN length(e.starts_at) = 10
            THEN e.starts_at <= :end_day AND COALESCE(e.ends_at, e.starts_at) >= :start_day
          ELSE e.starts_at < :end_utc AND COALESCE(e.ends_at, e.starts_at) >= :start_utc
        END
    AND (:town IS NULL OR e.town = :town COLLATE NOCASE)
    AND (:setting IS NULL OR e.indoor_outdoor IN (:setting, 'both'))
    AND (:free_only = 0 OR e.cost_type = 'free')
)
SELECT
  c.*,
  COUNT(*) OVER () AS total
FROM candidates AS c
WHERE c.age_fit IS NULL OR c.age_fit IN ('match', 'almost', 'unknown')
ORDER BY
  CASE c.age_fit WHEN 'match' THEN 0 WHEN 'almost' THEN 1 WHEN 'unknown' THEN 2 ELSE 0 END,
  c.starts_at,
  c.id
LIMIT :limit;
