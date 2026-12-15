/** Who may open /admin: usernames in the ADMINS var (comma-separated). Missing or empty lets nobody in. */
export function isAdmin(config: { ADMINS?: string }, username: string | null | undefined): boolean {
	if (!username) return false;
	return (config.ADMINS ?? '')
		.split(',')
		.map((name) => name.trim().toLowerCase())
		.filter(Boolean)
		.includes(username.toLowerCase());
}

/** Numbers about the whole site, for /admin. Counts only: no emails, no page contents. */
export interface SiteStats {
	users: {
		total: number;
		/** Picked a username, so finished signing up. */
		withUsername: number;
		new24h: number;
		new7d: number;
		new30d: number;
	};
	/** Users whose brians (personal or owned shared ones) changed: a stand-in for active users. */
	active: { day: number; week: number; month: number };
	/** Users signed in on the website right now (an unexpired session). */
	websiteSessions: number;
	/** Linked logins per provider. */
	providers: { provider: string; count: number }[];
	/** New users per week, oldest first, the last `weeks` weeks (weeks start Monday, UTC). */
	signupsByWeek: { week: string; count: number }[];
	brians: { live: number; public: number; inTrash: number; memberships: number; pendingInvites: number; pendingEmailInvites: number };
	friendships: number;
	storageBytes: number;
	/** The newest users, newest first: username (null until picked) and when they joined. */
	recent: { username: string | null; joinedAt: number }[];
	/** Shared-brian actions in the last 30 days, by app ("website" or an agent's name). */
	sources30d: { source: string; count: number }[];
	/**
	 * Automatic capture in the last 30 days, per app: days a user used Brian through it (`activeDays`,
	 * one per user and day), how many of those got a session log, changes to subbrians/BRIAN.md
	 * (preferences and facts about the user), and nudges sent. Most-used apps first.
	 */
	capture30d: { app: string; activeDays: number; loggedDays: number; logs: number; brianMd: number; nudges: number }[];
}

const DAY = 86_400;

/** Monday 00:00 UTC of the week holding `seconds`, as YYYY-MM-DD. */
export function weekOf(seconds: number): string {
	const day = Math.floor(seconds / DAY);
	// Day 0 (1970-01-01) was a Thursday: shift so weeks start on Monday.
	const monday = day - ((day + 3) % 7);
	return new Date(monday * DAY * 1000).toISOString().slice(0, 10);
}

export async function siteStats(db: D1Database, now = Math.floor(Date.now() / 1000), weeks = 12): Promise<SiteStats> {
	const ms = now * 1000;
	const since = now - weeks * 7 * DAY;
	const one = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args);
	const [users, active, sessions, providers, signups, brians, friends, storage, recent, sources, capture] = await db.batch([
		one(
			`SELECT COUNT(*) AS total, COUNT(username) AS withUsername,
			 SUM(created_at >= ?1) AS new24h, SUM(created_at >= ?2) AS new7d, SUM(created_at >= ?3) AS new30d FROM users`,
			now - DAY,
			now - 7 * DAY,
			now - 30 * DAY
		),
		one(
			`SELECT COUNT(DISTINCT CASE WHEN updated_at >= ?1 THEN owner END) AS day,
			 COUNT(DISTINCT CASE WHEN updated_at >= ?2 THEN owner END) AS week,
			 COUNT(DISTINCT CASE WHEN updated_at >= ?3 THEN owner END) AS month FROM storage`,
			ms - DAY * 1000,
			ms - 7 * DAY * 1000,
			ms - 30 * DAY * 1000
		),
		one('SELECT COUNT(DISTINCT user_id) AS n FROM sessions WHERE expires_at > ?', now),
		one('SELECT provider, COUNT(*) AS count FROM accounts GROUP BY provider ORDER BY count DESC'),
		one('SELECT created_at FROM users WHERE created_at >= ?', since),
		one(
			`SELECT SUM(deleted_at IS NULL) AS live, SUM(deleted_at IS NULL AND visibility = 'public') AS public,
			 SUM(deleted_at IS NOT NULL) AS inTrash,
			 (SELECT COUNT(*) FROM members) AS memberships,
			 (SELECT COUNT(*) FROM invites) AS pendingInvites,
			 (SELECT COUNT(*) FROM email_invites) AS pendingEmailInvites FROM brians`
		),
		one('SELECT COUNT(*) AS n FROM friends'),
		one('SELECT COALESCE(SUM(bytes), 0) AS n FROM storage'),
		one('SELECT username, created_at AS joinedAt FROM users ORDER BY created_at DESC, rowid DESC LIMIT 20'),
		one('SELECT source, COUNT(*) AS count FROM activity WHERE at >= ? GROUP BY source ORDER BY count DESC LIMIT 20', ms - 30 * DAY * 1000),
		one(
			`SELECT app, COUNT(*) AS activeDays, SUM(logs > 0) AS loggedDays, SUM(logs) AS logs, SUM(brian_md) AS brianMd, SUM(nudges) AS nudges
			 FROM capture_daily WHERE day >= ? GROUP BY app ORDER BY activeDays DESC LIMIT 20`,
			new Date((now - 29 * DAY) * 1000).toISOString().slice(0, 10)
		)
	]);
	const first = <T>(result: D1Result<unknown>) => result.results[0] as T;
	const u = first<{ total: number; withUsername: number; new24h: number | null; new7d: number | null; new30d: number | null }>(users);
	const b = first<SiteStats['brians'] & { live: number | null; public: number | null; inTrash: number | null }>(brians);

	const byWeek = new Map<string, number>();
	for (let i = weeks - 1; i >= 0; i--) byWeek.set(weekOf(now - i * 7 * DAY), 0);
	for (const row of signups.results as { created_at: number }[]) {
		const week = weekOf(row.created_at);
		if (byWeek.has(week)) byWeek.set(week, byWeek.get(week)! + 1);
	}

	return {
		users: { total: u.total, withUsername: u.withUsername, new24h: u.new24h ?? 0, new7d: u.new7d ?? 0, new30d: u.new30d ?? 0 },
		active: first(active),
		websiteSessions: first<{ n: number }>(sessions).n,
		providers: providers.results as SiteStats['providers'],
		signupsByWeek: [...byWeek].map(([week, count]) => ({ week, count })),
		brians: {
			live: b.live ?? 0,
			public: b.public ?? 0,
			inTrash: b.inTrash ?? 0,
			memberships: b.memberships,
			pendingInvites: b.pendingInvites,
			pendingEmailInvites: b.pendingEmailInvites
		},
		friendships: first<{ n: number }>(friends).n,
		storageBytes: first<{ n: number }>(storage).n,
		recent: recent.results as SiteStats['recent'],
		sources30d: sources.results as SiteStats['sources30d'],
		capture30d: capture.results as SiteStats['capture30d']
	};
}
