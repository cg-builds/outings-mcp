-- Towns with at least one event that has not ended: the enum offered for outings_list_events.town.
-- :today is 'YYYY-MM-DD'. Both stored forms ('YYYY-MM-DD' and full ISO) sort after it from that day on.

SELECT town
FROM events
WHERE town IS NOT NULL
  AND status = 'scheduled'
  AND COALESCE(ends_at, starts_at) >= :today
GROUP BY town
ORDER BY town;
