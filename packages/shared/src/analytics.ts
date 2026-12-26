import { ANONYMOUS, app, EVENTS, type EventFields, type EventName, type Field, type UsageEvent, type Value } from './analytics-events';

/**
 * Usage events, sent to PostHog (EU cloud) so we can see how Brian is used. This file is the only
 * way out, and it sends only what analytics-events.ts lists: nothing private.
 */

/** Everything is off without POSTHOG_KEY. */
export interface AnalyticsConfig {
	/** The PostHog project's key. */
	POSTHOG_KEY?: string;
	/** Another address to send to, for trying it out against a fake server. */
	POSTHOG_HOST?: string;
}

export const POSTHOG_HOST = 'https://eu.i.posthog.com';

/** PostHog may be slow or down: give up quickly. */
const TIMEOUT_MS = 3000;

/**
 * Who did it. Null: someone signed out. `analyticsId` is a random ID kept for usage events only
 * (`newAnalyticsId`), and null once the user has turned them off: then nothing is sent.
 */
export type Who = { analyticsId: string | null } | null;

/** Marked "a_", so a user ID passed by mistake is refused. */
export const newAnalyticsId = () => `a_${crypto.randomUUID().replaceAll('-', '')}`;
const ANALYTICS_ID = /^a_[0-9a-f]{32}$/;

export const environment = (origin: string) => (origin === 'https://mybrian.dev' ? 'prod' : origin === 'https://dev.mybrian.dev' ? 'dev' : 'local');

/** The event as PostHog gets it, or null when nothing may be sent. */
export function buildEvent<E extends EventName>(origin: string, who: Who, event: E, fields: EventFields<E>) {
	if (!Object.hasOwn(EVENTS, event) || who?.analyticsId === null) return null;
	const anonymous = !who || ANONYMOUS.has(event);
	if (!anonymous && !ANALYTICS_ID.test(who.analyticsId!)) return null;

	const properties: Record<string, Value> = { environment: environment(origin), $geoip_disable: true };
	for (const [name, clean] of Object.entries({ app, ...EVENTS[event] } as Record<string, Field<unknown>>)) {
		const value = clean((fields as Record<string, unknown>)[name]);
		if (value !== undefined) properties[name] = value;
	}
	// Without a person: a new ID each time, so two events can't be tied together.
	if (anonymous) properties.$process_person_profile = false;
	return {
		event,
		distinct_id: anonymous ? crypto.randomUUID() : who.analyticsId!,
		uuid: crypto.randomUUID(),
		timestamp: new Date().toISOString(),
		properties
	};
}

/** An event as PostHog gets it. */
export type Built = NonNullable<ReturnType<typeof buildEvent>>;

/** Sends one usage event about `who`. Hand the promise to `waitUntil`, so nobody waits for it. */
export function capture<E extends EventName>(config: AnalyticsConfig, origin: string, who: Who, event: E, fields: EventFields<E>): Promise<void> {
	return captureAll(config, origin, who, [[event, fields] as unknown as UsageEvent]);
}

/** Sends several events about `who` in one request. */
export async function captureAll(config: AnalyticsConfig, origin: string, who: Who, events: UsageEvent[]): Promise<void> {
	if (!config.POSTHOG_KEY) return;
	await sendBuilt(config, events.map(([event, fields]) => buildEvent(origin, who, event, fields as EventFields<EventName>)));
}

/** Sends built events in one request. It never rejects: PostHog being down only leaves a line in our logs. */
export async function sendBuilt(config: AnalyticsConfig, built: (Built | null)[]): Promise<void> {
	const batch = built.filter((event) => event !== null);
	if (!config.POSTHOG_KEY || !batch.length) return;
	try {
		const response = await fetch(`${config.POSTHOG_HOST || POSTHOG_HOST}/batch/`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ api_key: config.POSTHOG_KEY, batch, sent_at: new Date().toISOString() }),
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		await response.body?.cancel();
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
	} catch (error) {
		console.warn({ level: 'warn', event: 'analytics.failed', name: batch[0].event, events: batch.length, reason: error instanceof Error ? error.message : String(error) });
	}
}

const lastTold = new Map<string, number>();

/**
 * True the first time for `key`, then false for a minute. Someone hammering a rate limit must not
 * become a flood of events. Kept in memory, so it's per running copy of the Worker.
 */
export function firstThisMinute(key: string, now = Date.now()): boolean {
	if (now - (lastTold.get(key) ?? 0) < 60_000) return false;
	if (lastTold.size >= 1000) lastTold.clear();
	lastTold.set(key, now);
	return true;
}
