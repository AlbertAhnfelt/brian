import { capture, captureAll, crashOf, firstThisMinute, ROUTES, SESSION_COOKIE, type EventFields, type EventName, type Part, type Route, type UsageEvent, type Who } from '@brian/shared';
import type { RequestEvent } from '@sveltejs/kit';
import { env, waitUntil } from 'cloudflare:workers';
import { browserOf, deviceOf, isBot, isScan } from './visitor.ts';

const app = 'website';

/** Sends a usage event (packages/shared/src/analytics-events.ts) about `who`, after the response. */
export function track<E extends EventName>(event: Pick<RequestEvent, 'url'>, who: Who, name: E, fields: Omit<EventFields<E>, 'app'>): void {
	waitUntil(capture(env, event.url.origin, who, name, { app, ...fields } as EventFields<E>));
}

/**
 * Whether the browser is opening a page: loading it in full, or, after a click on a link within the
 * site, asking for its data ("…/__data.json"). That's never done ahead of time: app.html has
 * SvelteKit get only a page's code when the pointer is over its link. It does ask again for the page
 * that's already open, after a form on it was sent. The address says which parts it wants, as one
 * digit per layout and one for the page: after a form that's all of them, after a click never the
 * root layout, which is the same everywhere. Pages without a load function would never be asked for,
 * so every page has one.
 */
export function isVisit({ request, isDataRequest }: Pick<RequestEvent, 'request' | 'isDataRequest'>): boolean {
	const { headers, method } = request;
	if (method !== 'GET' || headers.get('Sec-Purpose')?.includes('prefetch')) return false;
	if (!isDataRequest) return headers.get('Sec-Fetch-Dest') === 'document';
	if (headers.get('Sec-Fetch-Site') !== 'same-origin') return false;
	const { pathname, searchParams } = new URL(request.url);
	const parts = searchParams.get('x-sveltekit-invalidated') ?? '';
	// One digit is the root layout alone, for an error page.
	if (parts.length < 2 || !parts.endsWith('1')) return false;
	if (parts.startsWith('0')) return true;
	// All parts, for another page than the open one: a form that led there.
	const from = headers.get('Referer');
	return from !== null && URL.canParse(from) && new URL(from).pathname !== pathname.replace(/\/?__data\.json$/, '').replace(/^$/, '/');
}

/** SvelteKit answers a data request with a redirect as JSON. What it redirects to is asked for next, and counted then. */
async function isRedirect(response: Response): Promise<boolean> {
	if (Number(response.headers.get('Content-Length') ?? 0) > 5000) return false;
	return (await response.text()).startsWith('{"type":"redirect"');
}

/**
 * Counts an opened page or a shown error page. Neither is tied to anyone: who it was only matters to
 * leave out those who turned usage events off.
 */
export function trackPage(event: RequestEvent, response: Response): void {
	const { locals, request, url } = event;
	if (!env.POSTHOG_KEY || !isVisit(event) || !knowsWho(event)) return;
	const who = locals.who ?? null;
	const userAgent = request.headers.get('User-Agent') ?? '';

	const status = locals.errorStatus ?? response.status;
	if (status >= 400) {
		if (!isBot(userAgent) && !isScan(url.pathname)) track(event, who, 'error_page_shown', { route: partOf(event), status });
		return;
	}
	const route = ROUTES.find((r) => r === event.route.id);
	if (!route || response.status !== 200) return;
	if (!event.isDataRequest && !response.headers.get('Content-Type')?.startsWith('text/html')) return;
	const events = pageViewed(event, route, userAgent);
	const copy = event.isDataRequest ? response.clone() : null;
	waitUntil(
		(async () => {
			if (copy && (await isRedirect(copy))) return;
			await captureAll(env, url.origin, who, events);
		})()
	);
}

function pageViewed({ locals, request, url }: RequestEvent, route: Route, userAgent: string): UsageEvent[] {
	const viewed: UsageEvent = [
		'page_viewed',
		{
			app,
			route,
			referrer: request.headers.get('Referer'),
			from: url.searchParams.get('from'),
			device: deviceOf(userAgent),
			browser: browserOf(userAgent),
			country: (request as { cf?: { country?: string } }).cf?.country
		}
	];
	return locals.visitor ? [viewed, ['public_subbrian_read', { app, signed_in: Boolean(locals.user) }]] : [viewed];
}

/** The page or address, as SvelteKit names it. Null is one that doesn't exist. */
const partOf = (event: RequestEvent) => (event.route.id ?? 'unknown') as Part;

/** Something broke that shouldn't have: sends what kind of error and where, never what it says, once a minute per place. */
export function crashed(event: RequestEvent, error: unknown): void {
	if (!env.POSTHOG_KEY || !knowsWho(event)) return;
	const part = partOf(event);
	const crash = crashOf(error);
	if (!firstThisMinute(`crash ${part} ${crash.type} ${crash.at?.file}:${crash.at?.line}`)) return;
	track(event, event.locals.who ?? null, '$exception', { part, $exception_list: { error, part } });
}

/** Requests that take this long are worth a look. */
const SLOW_MS = 2000;

/** Sends that a request was slow, if it was. */
export function timed(event: RequestEvent, started: number): void {
	const milliseconds = Date.now() - started;
	if (milliseconds >= SLOW_MS && knowsWho(event)) track(event, event.locals.who ?? null, 'slow_request', { part: partOf(event), milliseconds });
}

/** False when finding out who it was is what failed, for someone signed in: they may have turned usage events off. */
const knowsWho = ({ locals, cookies }: RequestEvent) => locals.who !== undefined || !cookies.get(SESSION_COOKIE);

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
