-- Usage events for PostHog (packages/shared/src/analytics.ts).

-- The switch on /account. 1: send usage events about this user. 0: send nothing.
ALTER TABLE users ADD COLUMN analytics INTEGER NOT NULL DEFAULT 1;

-- The random ID PostHog knows this user by. It has nothing to do with users.id. NULL while the
-- switch is off, and for users created by code from before this migration, until the next daily
-- cron (backfillAnalyticsIds in src/analytics.ts).
ALTER TABLE users ADD COLUMN analytics_id TEXT;

-- What is only sent once: the first page an agent saved, the first sync from Obsidian, and being
-- active on Obsidian (the last day it was sent, YYYY-MM-DD, UTC).
ALTER TABLE users ADD COLUMN agent_page_saved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN obsidian_synced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN obsidian_active_on TEXT;

-- D1 can't tell whether today's users have done the first two already, so all of them count as if
-- they have: nobody shows up in PostHog as doing something for the first time when they aren't.
UPDATE users SET analytics_id = 'a_' || lower(hex(randomblob(16))), agent_page_saved = 1, obsidian_synced = 1;

-- People to delete from PostHog, after turning usage events off or deleting their account. The
-- daily cron works through it, and a row stays until PostHog has accepted it. Only the random ID.
CREATE TABLE analytics_deletions (
	analytics_id TEXT PRIMARY KEY
);
