import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { redirect } from '@sveltejs/kit';
import { getSessionUser, loginAllowed, SESSION_COOKIE } from '@brian/shared';
import { env } from 'cloudflare:workers';
import { crashed, limitHit, timed, trackPage } from '#lib/server/analytics.ts';

/** Pages a signed-in user can open before choosing a username. */
const BEFORE_USERNAME = ['/', '/welcome', '/logout', '/about', '/privacy', '/terms', '/account', '/account/export'];

/** A 429 for people: plain words, and when to try again. */
const tooMany = (what: string) =>
	new Response(`Too many ${what}. Wait a minute and try again.`, {
		status: 429,
		headers: { 'Retry-After': '60', 'Content-Type': 'text/plain; charset=utf-8' }
	});

export const handle: Handle = async ({ event, resolve }) => {
	const started = Date.now();
	const signedIn = () => getSessionUser(env.DB, event.cookies.get(SESSION_COOKIE));

	// Sign-in, per IP address: keeps scripts from hammering the login providers and account creation.
	if (event.url.pathname.startsWith('/login/')) {
		const ip = event.request.headers.get('CF-Connecting-IP') ?? 'unknown';
		if (!(await env.LOGIN_LIMITER.limit({ key: ip })).success) {
			limitHit(event, 'sign_in', signedIn);
			return tooMany('sign-in attempts');
		}
	}

	const user = await signedIn();
	event.locals.who = user;
	// Re-checked on every request, so removing an email from the allowlist signs it out at once.
	event.locals.user = user && loginAllowed(env, user.email) ? user : null;

	// Form posts (invites, new brians, usernames…), per user.
	if (event.locals.user && event.request.method !== 'GET' && event.request.method !== 'HEAD') {
		if (!(await env.ACTION_LIMITER.limit({ key: event.locals.user.id })).success) {
			limitHit(event, 'website_changes', async () => user, event.locals.user.id);
			return tooMany('changes');
		}
	}

	// The username names the user's brian, so everything else waits until it's chosen.
	const { pathname, search } = event.url;
	if (event.locals.user && !event.locals.user.username && !BEFORE_USERNAME.includes(pathname) && !pathname.startsWith('/login')) {
		redirect(303, `/welcome?next=${encodeURIComponent(pathname + search)}`);
	}
	const response = await resolve(event);
	trackPage(event, response);
	timed(event, started);
	return response;
};

/**
 * Every error on the server but redirects. The ones nobody expected are logged with their stack, as
 * SvelteKit does by itself without this hook: Cloudflare's Issues are made from those lines.
 */
export const handleError: HandleServerError = ({ kind, error, event }) => {
	event.locals.errorStatus = kind === 'unknown' ? 500 : error.status;
	if (kind !== 'unknown') return;
	for (let e: unknown = error; e; e = e instanceof Error ? e.cause : null) console.error(e instanceof Error && e.stack ? e.stack : String(e));
	crashed(event, error);
};
