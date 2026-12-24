import { capture, firstThisMinute, type EventFields, type EventName, type Who } from '@brian/shared';
import type { RequestEvent } from '@sveltejs/kit';
import { env, waitUntil } from 'cloudflare:workers';

const app = 'website';

/** Sends a usage event (packages/shared/src/analytics.ts) about `who`, after the response. */
export function track<E extends EventName>(event: RequestEvent, who: Who, name: E, fields: Omit<EventFields<E>, 'app'>): void {
	waitUntil(capture(env, event.url.origin, who, name, { app, ...fields } as EventFields<E>));
}

/**
 * Counts a page that the browser loaded in full. Moving around within the site is not counted:
 * those requests look the same as SvelteKit loading a page early because the pointer is over its link.
 */
export function trackPageView(event: RequestEvent, who: Who, response: Response): void {
	const { headers, method } = event.request;
	if (method !== 'GET' || response.status !== 200 || event.isDataRequest) return;
	// Real navigations only: not scripts, and not a browser fetching a page ahead of time.
	if (headers.get('Sec-Fetch-Dest') !== 'document' || headers.get('Sec-Purpose')?.includes('prefetch')) return;
	if (!response.headers.get('Content-Type')?.startsWith('text/html')) return;
	track(event, who, 'page_viewed', { route: event.route.id as EventFields<'page_viewed'>['route'], referrer: headers.get('Referer') });
}

/** Someone was told "too many requests". `who` is only looked up when the event is sent. */
export function limitHit(event: RequestEvent, limit: 'sign_in' | 'website_changes', who: () => Promise<Who>, key = ''): void {
	if (!env.POSTHOG_KEY || !firstThisMinute(`${limit} ${key}`)) return;
	waitUntil(
		who().then(
			(found) => capture(env, event.url.origin, found, 'limit_hit', { app, limit }),
			(error) => console.warn('limit_hit not sent', error)
		)
	);
}
