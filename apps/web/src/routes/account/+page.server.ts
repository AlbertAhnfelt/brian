import { fail, redirect } from '@sveltejs/kit';
import { SESSION_COOKIE } from '@brian/shared';
import { env } from 'cloudflare:workers';
import { account } from '#lib/server/account.ts';
import { isVisit, track } from '#lib/server/analytics.ts';
import { enabledProviders } from '#lib/server/auth/index.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const { locals, url } = event;
	if (!locals.user) redirect(303, '/login?next=/account');
	// ?q= searches for a friend: an exact username or email address.
	const query = (url.searchParams.get('q') ?? '').trim();
	const [logins, connections, friends, found, agentsManageBrians, analytics] = await Promise.all([
		env.DB.prepare('SELECT provider, email FROM accounts WHERE user_id = ? ORDER BY created_at')
			.bind(locals.user.id)
			.all<{ provider: string; email: string }>(),
		account().connections(locals.user.id),
		account().friends(locals.user.id),
		query ? account().findPerson(locals.user.id, query) : null,
		account().agentsManageBrians(locals.user.id),
		account().analytics(locals.user.id)
	]);
	if (query && isVisit(event)) track(event, locals.user, 'friend_searched', { found: found !== null });
	const linked = new Set(logins.results.map((l) => l.provider));
	const addable = enabledProviders(env)
		.filter((p) => !linked.has(p.id))
		.map(({ id, label }) => ({ id, label }));
	return { logins: logins.results, addable, connections, friends, query, found, agentsManageBrians, analytics };
};

export const actions: Actions = {
	addFriend: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/login?next=/account');
		const result = await account().addFriend(locals.user.id, String((await request.formData()).get('username') ?? ''));
		if (!result.ok) return fail(400, { friendMessage: result.message });
	},

	removeFriend: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/login?next=/account');
		await account().removeFriend(locals.user.id, String((await request.formData()).get('username') ?? ''));
	},

	agents: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/login?next=/account');
		await account().setAgentsManageBrians(locals.user.id, (await request.formData()).get('allowed') === 'on');
	},

	analytics: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/login?next=/account');
		await account().setAnalytics(locals.user.id, (await request.formData()).get('on') === 'on');
	},

	disconnect: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/login?next=/account');
		const grantId = String((await request.formData()).get('grantId') ?? '');
		if (!grantId) return fail(400, { message: 'Missing app.' });
		// revokeGrant is scoped to this user, so another user's grant ID does nothing.
		await account().disconnect(locals.user.id, grantId);
	},

	signOutEverywhere: async (event) => {
		const { locals, cookies } = event;
		if (!locals.user) redirect(303, '/login');
		await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(locals.user.id).run();
		track(event, locals.user, 'signed_out_everywhere', {});
		cookies.delete(SESSION_COOKIE, { path: '/', secure: true });
		redirect(303, '/');
	},

	delete: async ({ locals, request, cookies }) => {
		if (!locals.user) redirect(303, '/login');
		const confirm = String((await request.formData()).get('confirm') ?? '').trim().toLowerCase();
		if (confirm !== locals.user.email.toLowerCase()) {
			return fail(400, { message: 'Type your email exactly to confirm.' });
		}
		await account().deleteAccount(locals.user.id);
		await env.DB.batch([
			env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(locals.user.id),
			env.DB.prepare('DELETE FROM accounts WHERE user_id = ?').bind(locals.user.id),
			env.DB.prepare('DELETE FROM users WHERE id = ?').bind(locals.user.id)
		]);
		cookies.delete(SESSION_COOKIE, { path: '/', secure: true });
		redirect(303, '/');
	}
};
