import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { backfillAnalyticsIds, deleteFromPostHog } from './analytics';
import { purgeDeletedBrians } from './brian/members';
import { limitAuth } from './limits';
import { log } from './log';
import { oauthOptions } from './oauth';

const provider = new OAuthProvider<Env>(oauthOptions);

/** Token requests are where sign-ins live or die: log each one's outcome (never the tokens). */
async function fetchLogged(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	if (request.method !== 'POST' || new URL(request.url).pathname !== '/oauth/token') return provider.fetch(request, env, ctx);
	const form = await request.clone().formData().catch(() => null);
	const response = await provider.fetch(request, env, ctx);
	log(response.status < 400 ? 'info' : 'warn', 'oauth.token', {
		status: response.status,
		grantType: form?.get('grant_type') ?? null,
		clientId: form?.get('client_id') ?? null
	});
	return response;
}

export default {
	fetch: async (request, env, ctx) => (await limitAuth(request, env)) ?? fetchLogged(request, env, ctx),
	/** Daily: erases the brians that have been in the trash longer than LIMITS.trashDays, and catches up on usage events' housekeeping. */
	async scheduled(_controller, env) {
		try {
			const purged = await purgeDeletedBrians(env);
			if (purged) log('info', 'brians.purged', { count: purged });
		} finally {
			// Also when erasing brians fails.
			await backfillAnalyticsIds(env.DB);
			await deleteFromPostHog(env);
		}
	}
} satisfies ExportedHandler<Env>;

export { Account } from './account';
export { Vault } from './vault/vault';
