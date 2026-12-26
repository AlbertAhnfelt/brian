import { redirect } from '@sveltejs/kit';
import { deleteSession, SESSION_COOKIE } from '@brian/shared';
import { env } from 'cloudflare:workers';
import { track } from '#lib/server/analytics.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const { cookies, locals } = event;
	const token = cookies.get(SESSION_COOKIE);
	if (token) await deleteSession(env.DB, token);
	if (locals.who) track(event, locals.who, 'signed_out', {});
	cookies.delete(SESSION_COOKIE, { path: '/', secure: true });
	redirect(303, '/');
};
