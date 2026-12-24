import { error, redirect } from '@sveltejs/kit';
import { randomToken, safeNext } from '@brian/shared';
import { env } from 'cloudflare:workers';
import { track } from '#lib/server/analytics.ts';
import { findProvider, LOGIN_COOKIE } from '#lib/server/auth/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const { params, url, cookies, locals } = event;
	const provider = findProvider(env, params.provider);
	if (!provider) error(404, 'Unknown login method');

	const state = randomToken();
	const verifier = randomToken();
	const next = safeNext(url.searchParams.get('next'));
	// `?link` from /account adds this provider to the signed-in user instead of signing in.
	const link = url.searchParams.has('link') && locals.user ? locals.user.id : undefined;
	cookies.set(LOGIN_COOKIE, JSON.stringify({ state, verifier, next, link }), {
		// __Host- cookies must be Secure with Path=/, so dev.mybrian.dev can never set or shadow them.
		path: '/',
		secure: true,
		httpOnly: true,
		// Apple posts the callback from its own site, and browsers only send SameSite=None cookies on that.
		sameSite: provider.callback === 'POST' ? 'none' : 'lax',
		maxAge: 10 * 60
	});

	const redirectUri = `${url.origin}/login/${provider.id}/callback`;
	if (!link) track(event, locals.user, 'sign_in_started', { provider: provider.id });
	redirect(302, await provider.authUrl(env, redirectUri, { state, verifier }), { external: [provider.origin] });
};
