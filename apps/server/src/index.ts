import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { getSessionUser, readCookie, SESSION_COOKIE, type Part, type Who } from '@brian/shared';
import { connectionFailed, crashed, timed, usageOf } from './analytics';
import { runDaily } from './daily';
import { limitAuth } from './limits';
import { log } from './log';
import { oauthOptions } from './oauth';

const provider = new OAuthProvider<Env>(oauthOptions);

/** Token requests are where sign-ins live or die: log each one's outcome (never the tokens). */
async function fetchLogged(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const { pathname } = new URL(request.url);
	if (request.method !== 'POST' || !pathname.startsWith('/oauth/')) return provider.fetch(request, env, ctx);
	if (pathname === '/oauth/register') {
		const response = await provider.fetch(request, env, ctx);
		if (!response.ok) connectionFailed(env, response.status < 500 ? 'bad_request' : 'server_error', async () => null);
		return response;
	}
	const form = await request.clone().formData().catch(() => null);
	const response = await provider.fetch(request, env, ctx);
	log(response.status < 400 ? 'info' : 'warn', 'oauth.token', {
		status: response.status,
		grantType: form?.get('grant_type') ?? null,
		clientId: form?.get('client_id') ?? null
	});
	if (!response.ok) await tokenRefused(env, form, response.clone());
	return response;
}

async function tokenRefused(env: Env, form: FormData | null, response: Response): Promise<void> {
	const { error } = await response.json<{ error?: string }>().catch(() => ({ error: undefined }));
	const refresh = form?.get('grant_type') === 'refresh_token';
	const reason =
		response.status >= 500 ? 'server_error' : error === 'invalid_grant' ? (refresh ? 'sign_in_ended' : 'expired') : error === 'invalid_client' ? 'unknown_app' : 'bad_request';
	// Codes and refresh tokens start with the user's ID: only to leave out those who turned usage events off.
	const userId = String(form?.get(refresh ? 'refresh_token' : 'code') ?? '').split(':')[0];
	connectionFailed(env, reason, async () => (userId ? usageOf(env.DB, userId) : null), String(form?.get('client_id') ?? ''));
}

/** Who a request is from, for crashes and slow requests: by their website session, or the brian they sync. */
async function whoSent(request: Request, env: Env): Promise<Who> {
	const synced = new URL(request.url).searchParams.get('ticket')?.split('.')[0];
	if (synced && !synced.startsWith('b_')) return usageOf(env.DB, synced);
	return getSessionUser(env.DB, readCookie(request.headers.get('Cookie'), SESSION_COOKIE));
}

const PARTS: Record<string, Part> = { '/authorize': 'authorize', '/oauth/token': 'token', '/oauth/register': 'app_registration' };

export default {
	async fetch(request, env, ctx) {
		const { pathname } = new URL(request.url);
		// What's under /mcp is watched where it's known who it is from (mcp/handler.ts).
		const part = PARTS[pathname] ?? (pathname.startsWith('/mcp') ? null : 'server');
		const started = Date.now();
		try {
			const response = (await limitAuth(request, env)) ?? (await fetchLogged(request, env, ctx));
			if (part) timed(env, part, started, 'Brian', () => whoSent(request, env));
			return response;
		} catch (error) {
			crashed(env, part ?? 'mcp', error, 'Brian', () => whoSent(request, env));
			throw error;
		}
	},
	scheduled: (_controller, env) => runDaily(env)
} satisfies ExportedHandler<Env>;

export { Account } from './account';
export { Vault } from './vault/vault';
