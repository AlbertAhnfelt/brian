import { buildEvent, sendBuilt, type Milestone } from '@brian/shared';
import { backfillAnalyticsIds, crashed, deleteFromPostHog, track } from './analytics';
import { purgeDeletedBrians } from './brian/members';
import { log } from './log';

/**
 * What the daily cron does: erases the brians that have been in the trash longer than
 * LIMITS.trashDays, and the housekeeping of usage events. One part failing doesn't stop the others;
 * the first failure is thrown at the end, so that Cloudflare's Issues has it.
 */
export async function runDaily(env: Env): Promise<void> {
	const failures: unknown[] = [];
	const parts = [
		async () => {
			const purged = await purgeDeletedBrians(env);
			if (purged) log('info', 'brians.purged', { count: purged });
		},
		() => backfillAnalyticsIds(env.DB),
		() => deleteFromPostHog(env),
		() => sendSizes(env)
	];
	for (const part of parts) await part().catch((error) => failures.push(error));
	for (const error of failures) crashed(env, 'daily_run', error, 'Brian', async () => null);
	track(env, null, 'daily_run', { app: 'Brian', ok: !failures.length });
	if (failures.length) throw failures[0];
}

/** Users per round. Each round is three queries and one request to PostHog. */
const AT_ONCE = 500;
const DAY_MS = 86_400_000;

interface Sizes {
	id: string;
	analyticsId: string | null;
	/** Null while one of their brians hasn't reported how many pages it has (migration 0011). */
	pages: number | null;
	bytes: number;
	subbrians: number;
	owned: number;
	friends: number;
	/** Apps whose agents used Brian in the last 30 days. */
	agentApps: number;
	/** Days, comma-separated: the ones of the last week with an agent's call, and the last ones with Obsidian. */
	agentDays: string | null;
	obsidianDays: string | null;
}

/**
 * Sends how much each user has, once a day, and what they reached for the first time. Everything
 * comes from D1, where brians report their size when they change: none is woken up for this. Marking
 * decides what's sent, so running twice, or twice at once, sends nothing twice. Users who turned
 * usage events off are marked too, so that nothing counts as new when they turn them on.
 */
export async function sendSizes(env: Env, now = Date.now(), atOnce = AT_ONCE): Promise<void> {
	const day = (ago: number) => new Date(now - ago * DAY_MS).toISOString().slice(0, 10);
	const [today, week, month] = [day(0), [0, 1, 2, 3, 4, 5, 6].map(day), day(30)];
	for (let last = ''; ; ) {
		const { results: users } = await env.DB.prepare(
			`SELECT id, analytics_id AS analyticsId, obsidian_days AS obsidianDays,
			   (SELECT CASE WHEN COUNT(*) = COUNT(pages) THEN COALESCE(SUM(pages), 0) END FROM storage WHERE owner = users.id) AS pages,
			   (SELECT COALESCE(SUM(bytes), 0) FROM storage WHERE owner = users.id) AS bytes,
			   (SELECT COUNT(*) FROM members WHERE user_id = users.id) AS subbrians,
			   (SELECT COUNT(*) FROM members WHERE user_id = users.id AND role = 'owner') AS owned,
			   (SELECT COUNT(*) FROM friends WHERE user_id = users.id) AS friends,
			   (SELECT COUNT(*) FROM capture_state WHERE user_id = users.id AND last_call_at >= ?1) AS agentApps,
			   (SELECT group_concat(DISTINCT day) FROM capture_daily WHERE user_id = users.id AND day IN (SELECT value FROM json_each(?2))) AS agentDays
			 FROM users WHERE id > ?3 ORDER BY id LIMIT ?4`
		)
			.bind(now - 30 * DAY_MS, JSON.stringify(week), last, atOnce)
			.all<Sizes>();
		if (!users.length) return;
		last = users.at(-1)!.id;

		const known = users.map((user) => {
			const obsidian = user.obsidianDays?.split(',') ?? [];
			const active = new Set([...(user.agentDays?.split(',') ?? []), ...obsidian]);
			const apps = user.agentApps + (obsidian.some((d) => d >= month) ? 1 : 0);
			return { ...user, apps, daysThisWeek: week.filter((d) => active.has(d)).length };
		});
		const reached = known.flatMap((user) => milestonesOf(user).map((milestone) => [user.id, milestone]));
		const [sized, fresh] = await env.DB.batch<{ id: string; milestone: Milestone }>([
			env.DB.prepare('UPDATE users SET sized_on = ?1 WHERE id IN (SELECT value FROM json_each(?2)) AND sized_on IS NOT ?1 RETURNING id').bind(today, JSON.stringify(users.map((u) => u.id))),
			// Joined with users: one who was deleted meanwhile must not fail the rest.
			env.DB.prepare(
				`INSERT OR IGNORE INTO milestones (user_id, milestone)
				 SELECT users.id, j.value ->> 1 FROM json_each(?) AS j JOIN users ON users.id = j.value ->> 0
				 RETURNING user_id AS id, milestone`
			).bind(JSON.stringify(reached))
		]);

		const byId = new Map(known.map((user) => [user.id, user]));
		const app = 'Brian';
		await sendBuilt(env, [
			...sized.results.map(({ id }) => {
				const { pages, bytes, subbrians, friends, apps, ...who } = byId.get(id)!;
				return buildEvent(env.BASE_URL, who, 'account_size', { app, pages, megabytes: bytes / 1024 ** 2, subbrians, friends, apps });
			}),
			...fresh.results.map(({ id, milestone }) => buildEvent(env.BASE_URL, byId.get(id)!, 'milestone_reached', { app, milestone }))
		]);
	}
}

function milestonesOf(user: Pick<Sizes, 'pages' | 'owned' | 'friends'> & { apps: number; daysThisWeek: number }): Milestone[] {
	const pages = user.pages ?? 0;
	const is: Record<Milestone, boolean> = {
		pages_10: pages >= 10,
		pages_100: pages >= 100,
		pages_1000: pages >= 1000,
		first_subbrian: user.owned > 0,
		first_friend: user.friends > 0,
		second_app: user.apps >= 2,
		active_3_days_in_a_week: user.daysThisWeek >= 3
	};
	return (Object.keys(is) as Milestone[]).filter((milestone) => is[milestone]);
}
