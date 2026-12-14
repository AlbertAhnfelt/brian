import { error, redirect } from '@sveltejs/kit';
import { isAdmin, siteStats } from '@brian/shared';
import { env } from 'cloudflare:workers';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(303, `/login?next=${encodeURIComponent(url.pathname)}`);
	// Not found rather than forbidden: nobody else needs to know the page exists.
	if (!isAdmin(env, locals.user.username)) {
		console.warn(JSON.stringify({ event: 'admin.refused', user: locals.user.id }));
		error(404, 'Not found');
	}
	const stats = await siteStats(env.DB);
	console.log(JSON.stringify({ event: 'admin.viewed', user: locals.user.id, users: stats.users.total }));
	return { stats };
};
