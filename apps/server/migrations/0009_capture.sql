-- Automatic capture: how much of what agents do ends up in Brian, per user and app.

-- The current stretch of work per user and app, for nudges: how long an app has been using Brian
-- without writing a session log. One row per user and app, overwritten on every tool call.
CREATE TABLE capture_state (
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	-- The app's self-declared name ("Claude", "ChatGPT"…), as on every tool call's log line.
	app TEXT NOT NULL,
	-- Milliseconds.
	last_call_at INTEGER NOT NULL,
	-- The first call since the last session log, or null when everything so far is logged.
	unlogged_since INTEGER,
	unlogged_calls INTEGER NOT NULL DEFAULT 0,
	nudged_at INTEGER,
	PRIMARY KEY (user_id, app)
);

-- Counts per day, user and app, for /admin: tool calls, session-log writes, subbrians/BRIAN.md
-- changes (preferences and facts about the user) and nudges sent. Counts only, no contents.
CREATE TABLE capture_daily (
	-- YYYY-MM-DD, UTC.
	day TEXT NOT NULL,
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	app TEXT NOT NULL,
	calls INTEGER NOT NULL DEFAULT 0,
	logs INTEGER NOT NULL DEFAULT 0,
	brian_md INTEGER NOT NULL DEFAULT 0,
	nudges INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (day, user_id, app)
);

CREATE INDEX capture_daily_day ON capture_daily (day);
