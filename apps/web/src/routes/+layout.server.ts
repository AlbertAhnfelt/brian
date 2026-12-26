import { environment, isAdmin, POSTHOG_HOST, type AnalyticsConfig } from '@brian/shared';
import { env } from 'cloudflare:workers';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, url }) => {
	const user = locals.user;
	// Invitations waiting for an answer, shown as a count next to "subbrians" in the nav.
	const invites = user?.username
		? ((await env.DB.prepare('SELECT COUNT(*) AS n FROM invites WHERE user_id = ?').bind(user.id).first<number>('n')) ?? 0)
		: 0;
	const { POSTHOG_KEY, POSTHOG_HOST: host = POSTHOG_HOST }: AnalyticsConfig = env;
	return {
		// The random ID for usage events has no business in the browser.
		user: user && { email: user.email, username: user.username },
		invites,
		admin: isAdmin(env, user?.username),
		// For Recording.svelte. Without a key there is nothing to ask. A signed-in user's browser never gets
		// the key, so it can't record them.
		recording: POSTHOG_KEY ? { host, environment: environment(url.origin), key: user ? null : POSTHOG_KEY } : null
	};
};
