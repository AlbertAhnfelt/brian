-- More usage events for PostHog (packages/shared/src/analytics-events.ts). Everything here is added,
-- and either empty or with a default, so the code from before it keeps working.

-- The days a user last synced from Obsidian, newest first ("2026-12-26,2026-12-24"), at most seven.
-- For "active on 3 days in a week"; obsidian_active_on stays the last of them.
ALTER TABLE users ADD COLUMN obsidian_days TEXT;

-- The day the daily cron last sent the size of a user's Brian (YYYY-MM-DD, UTC), so once a day.
ALTER TABLE users ADD COLUMN sized_on TEXT;

-- How many pages a brian has, reported with its size. NULL until it next changes: brians aren't
-- woken up only to be counted.
ALTER TABLE storage ADD COLUMN pages INTEGER;

-- The day someone last changed a subbrian they don't own, for one event a day.
ALTER TABLE members ADD COLUMN edited_on TEXT;

-- Calls in the app's current stretch of work. NULL for a stretch that began before this was counted.
ALTER TABLE capture_state ADD COLUMN stretch_calls INTEGER;

-- What a user has reached, each at most once (src/daily.ts).
CREATE TABLE milestones (
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	milestone TEXT NOT NULL,
	PRIMARY KEY (user_id, milestone)
) WITHOUT ROWID;

-- D1 can't tell how many of these today's users passed long ago, so, as in 0010, all of them count
-- as reached: nobody shows up in PostHog as reaching one when they aren't. Users who sign up from
-- now on start without any, also while the code from before this is still running.
INSERT INTO milestones (user_id, milestone)
SELECT users.id, m.value
FROM users, json_each('["pages_10","pages_100","pages_1000","first_subbrian","first_friend","second_app","active_3_days_in_a_week"]') AS m;
