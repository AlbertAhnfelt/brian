import { capture, crashOf, firstThisMinute, newAnalyticsId, POSTHOG_HOST, type EventFields, type EventName, type Part, type UsageEvent, type Who } from '@brian/shared';
import { waitUntil } from 'cloudflare:workers';
import { log, reason } from './log';

/**
 * The server's side of usage events (packages/shared/src/analytics-events.ts has the events
 * themselves): sending them after the response, the ones that happen once, crashes and slow
 * requests, the switch on /account, and deleting people from PostHog. The daily ones are in daily.ts.
 */

/** The settings this code needs: callers pass the Worker's env. */
export type Config = Pick<Env, 'DB' | 'BASE_URL' | 'POSTHOG_KEY' | 'POSTHOG_HOST'>;

/** Sends an event about `who`, without anyone waiting for it. */
export function track<E extends EventName>(env: Config, who: Who, event: E, fields: EventFields<E>): void {
	waitUntil(capture(env, env.BASE_URL, who, event, fields));
}

/** What usage events need to know about a user. */
export interface Usage {
	analyticsId: string | null;
	createdAt: number;
	/** 1 once an agent has saved a page. */
	agentPageSaved: number;
	/** 1 once Obsidian has synced. */
	obsidianSynced: number;
	/** The last day (YYYY-MM-DD) `obsidian_active` was sent. */
	obsidianActiveOn: string | null;
}

/** For the SELECT that loads the user anyway, so that usage events cost no extra query. */
export const USAGE_COLUMNS =
	'analytics_id AS analyticsId, created_at AS createdAt, agent_page_saved AS agentPageSaved, obsidian_synced AS obsidianSynced, obsidian_active_on AS obsidianActiveOn';

/** For a user that no longer exists: nothing is sent. */
export const NO_USAGE: Usage = { analyticsId: null, createdAt: 0, agentPageSaved: 1, obsidianSynced: 1, obsidianActiveOn: null };

export async function usageOf(db: D1Database, userId: string): Promise<Usage> {
	return (await db.prepare(`SELECT ${USAGE_COLUMNS} FROM users WHERE id = ?`).bind(userId).first<Usage>()) ?? NO_USAGE;
}

/** Work for usage events that never rejects: a failure is only logged. */
export const quietly = (work: () => Promise<void>): Promise<void> => work().catch((error) => log('warn', 'analytics.failed', { reason: reason(error) }));

/** Runs work for usage events after the response. */
export function later(work: () => Promise<void>): void {
	waitUntil(quietly(work));
}

/** Sends an event when only the user's ID is at hand: looks the rest up, after the response. */
export function trackUser<E extends EventName>(env: Config, userId: string, event: E, fields: EventFields<E>): void {
	if (!env.POSTHOG_KEY) return;
	later(async () => capture(env, env.BASE_URL, await usageOf(env.DB, userId), event, fields));
}

/** Someone was told "too many requests". `who` is only looked up when the event is sent. */
export function limitHit(env: Config, limit: EventFields<'limit_hit'>['limit'], app: string | undefined, who: () => Promise<Who>, key = ''): void {
	if (!env.POSTHOG_KEY || !firstThisMinute(`${limit} ${key}`)) return;
	later(async () => capture(env, env.BASE_URL, await who(), 'limit_hit', { app, limit }));
}

/** An app couldn't connect, or lost its connection: sent once a minute per app (`key`) and reason. `who` is as for `crashed`. */
export function connectionFailed(env: Config, reason: EventFields<'app_connection_failed'>['reason'], who: () => Promise<Who>, key = ''): void {
	if (!env.POSTHOG_KEY || !firstThisMinute(`connect ${reason} ${key}`)) return;
	later(async () => capture(env, env.BASE_URL, await who(), 'app_connection_failed', { app: undefined, reason }));
}

/** Errors already sent, so one that passes through several places counts once. */
const told = new WeakSet<object>();

/**
 * Something broke that shouldn't have. Sends what kind of error and where, never what it says, once
 * a minute per place. `who` is only there to leave out those who turned usage events off. Callers
 * still throw or log the error itself, which is how it gets to Cloudflare's Issues.
 */
export function crashed(env: Config, part: Part, error: unknown, app: string | undefined, who: () => Promise<Who>, run = later): void {
	if (!env.POSTHOG_KEY) return;
	if (error instanceof Error) {
		if (told.has(error)) return;
		told.add(error);
	}
	const crash = crashOf(error);
	if (!firstThisMinute(`crash ${part} ${crash.type} ${crash.at?.file}:${crash.at?.line}`)) return;
	run(async () => capture(env, env.BASE_URL, await who(), '$exception', { app, part, $exception_list: { error, part } }));
}

/** Requests that take this long are worth a look. */
export const SLOW_MS = 2000;

/** Sends that a request was slow, if it was. `who` is as for `crashed`. */
export function timed(env: Config, part: Part, started: number, app: string | undefined, who: () => Promise<Who>): void {
	const milliseconds = Date.now() - started;
	if (!env.POSTHOG_KEY || milliseconds < SLOW_MS) return;
	later(async () => capture(env, env.BASE_URL, await who(), 'slow_request', { app, part, milliseconds }));
}

const HOUR = 3600;
export const hoursSince = (seconds: number) => (Date.now() / 1000 - seconds) / HOUR;
export const daysSince = (seconds: number) => hoursSince(seconds) / 24;

/**
 * An agent saved a page: the first time is an event. Marking the user decides who sends it, so two
 * calls at once send it once. Users are marked whether or not events are sent about them, so that
 * nothing counts as a first later on, when they turn events on.
 */
export async function agentSavedPage(env: Config, userId: string, usage: Usage, app: string): Promise<UsageEvent[]> {
	if (usage.agentPageSaved) return [];
	const marked = await env.DB.prepare('UPDATE users SET agent_page_saved = 1 WHERE id = ? AND agent_page_saved = 0').bind(userId).run();
	return marked.meta.changes ? [['first_agent_page_saved', { app, hours_since_sign_up: hoursSince(usage.createdAt) }]] : [];
}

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
