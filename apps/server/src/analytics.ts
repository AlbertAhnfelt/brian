import { newAnalyticsId, POSTHOG_HOST } from '@brian/shared';
import { log, reason } from './log';

/**
 * The server's side of usage events (packages/shared/src/analytics.ts has the events themselves):
 * the switch on /account, and deleting people from PostHog.
 */

/** Whether usage events are sent about this user (the switch on /account). */
export async function analyticsOn(db: D1Database, userId: string): Promise<boolean> {
	return (await db.prepare('SELECT analytics FROM users WHERE id = ?').bind(userId).first<number>('analytics')) === 1;
}

/**
 * Turning it off forgets the user's random ID and puts it on the list of people to delete from
 * PostHog, in one transaction. Turning it on again starts over with a new ID.
 */
export async function setAnalytics(db: D1Database, userId: string, on: boolean): Promise<void> {
	if (on) {
		await db.prepare('UPDATE users SET analytics = 1, analytics_id = ? WHERE id = ? AND analytics = 0').bind(newAnalyticsId(), userId).run();
		return;
	}
	await db.batch([
		db.prepare('INSERT INTO analytics_deletions (analytics_id) SELECT analytics_id FROM users WHERE id = ? AND analytics_id IS NOT NULL').bind(userId),
		db.prepare('UPDATE users SET analytics = 0, analytics_id = NULL WHERE id = ?').bind(userId)
	]);
}

/** Most people PostHog takes in one call. The rest wait for the next day. */
const DELETE_AT_ONCE = 1000;

/**
 * Asks PostHog to delete the people on the list, with their events. Run daily; whoever PostHog
 * doesn't accept stays on the list for the next run. Only here, not the moment someone turns usage
 * events off: PostHog drops a second request for the same person, so the one that counts has to
 * come after their last events have arrived.
 */
export async function deleteFromPostHog(env: Env): Promise<void> {
	const { results } = await env.DB.prepare('SELECT analytics_id AS id FROM analytics_deletions LIMIT ?').bind(DELETE_AT_ONCE).all<{ id: string }>();
	if (!results.length) return;
	const people = results.length;
	if (!env.POSTHOG_PRIVATE_KEY || !env.POSTHOG_PROJECT_ID) return log('warn', 'analytics.deletion_not_configured', { people });
	try {
		const ids = results.map((r) => r.id);
		// Events go to eu.i.posthog.com; the rest of the API is on eu.posthog.com.
		const api = (env.POSTHOG_HOST || POSTHOG_HOST).replace('.i.posthog.com', '.posthog.com');
		const response = await fetch(`${api}/api/projects/${env.POSTHOG_PROJECT_ID}/persons/bulk_delete/`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.POSTHOG_PRIVATE_KEY}` },
			body: JSON.stringify({ distinct_ids: ids, delete_events: true }),
			signal: AbortSignal.timeout(30_000)
		});
		await response.body?.cancel();
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		await env.DB.prepare('DELETE FROM analytics_deletions WHERE analytics_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).run();
		log('info', 'analytics.deleted', { people });
	} catch (error) {
		log('error', 'analytics.deletion_failed', { people, reason: reason(error) });
	}
}

/**
 * Users created between migration 0010 and the deploy that followed it have no random ID yet. Run
 * daily. They may have saved pages and synced already, so those don't count as firsts.
 */
export async function backfillAnalyticsIds(db: D1Database): Promise<void> {
	await db
		.prepare(
			`UPDATE users SET analytics_id = 'a_' || lower(hex(randomblob(16))), agent_page_saved = 1, obsidian_synced = 1
			 WHERE analytics = 1 AND analytics_id IS NULL`
		)
		.run();
}
