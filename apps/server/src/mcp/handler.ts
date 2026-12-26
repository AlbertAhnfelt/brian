import { insufficientScope, type OAuthResourceContext } from '@cloudflare/workers-oauth-provider';
import { loginAllowed } from '@brian/shared';
import { createMcpHandler, getMcpAuthContext } from 'agents/mcp/server';
import { env } from 'cloudflare:workers';
import { crashed, limitHit, timed, usageOf } from '../analytics';
import { tooMany } from '../limits';
import { log } from '../log';
import { SCOPE, type Props } from '../props';
import { syncMount, syncSession } from '../sync/handler';
import { createServer } from './server';

// The handler answers with a 500 when building the server fails, so that's told from here.
const handler = createMcpHandler(async () => {
	try {
		return await createServer();
	} catch (error) {
		const props = getMcpAuthContext()?.props as Props | undefined;
		log('error', 'mcp.server.failed', { userId: props?.userId, client: props?.client, stack: error instanceof Error ? error.stack : String(error) });
		crashed(env, 'mcp', error, props?.client, async () => (props ? usageOf(env.DB, props.userId) : null));
		throw error;
	}
});

const SYNC_PARTS: Record<string, 'sync_session' | 'sync_rename'> = { '/mcp/sync': 'sync_session', '/mcp/sync/mount': 'sync_rename' };

export const mcpHandler = {
	async fetch(request: Request, env: Env, executionCtx: ExecutionContext) {
		const ctx = executionCtx as OAuthResourceContext<Props>;
		if (!ctx.auth.scope.includes(SCOPE)) return insufficientScope(ctx.auth, [SCOPE]);
		// Tokens issued before an email left the allowlist stop working too.
		if (!loginAllowed(env, ctx.props.email)) return new Response('Forbidden', { status: 403 });
		const { userId, client } = ctx.props;
		const who = () => usageOf(env.DB, userId);
		const part = SYNC_PARTS[new URL(request.url).pathname];
		const started = Date.now();
		try {
			const response = await limitMcp(request, env, ctx);
			// Tool calls are timed one by one, in server.ts.
			if (part) timed(env, part, started, client, who);
			return response;
		} catch (error) {
			crashed(env, part ?? 'mcp', error, client, who);
			throw error;
		}
	}
};

/** Per user, whatever app they come through: MCP tool calls and sync tickets. */
async function limitMcp(request: Request, env: Env, ctx: OAuthResourceContext<Props>): Promise<Response> {
	const { userId, client } = ctx.props;
	if (!(await env.MCP_LIMITER.limit({ key: userId })).success) {
		limitHit(env, 'mcp', client, () => usageOf(env.DB, userId), userId);
		return tooMany('requests to your Brian');
	}
	const path = new URL(request.url).pathname;
	if (path === '/mcp/sync' || path === '/mcp/sync/mount') {
		if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
		return path === '/mcp/sync' ? syncSession(request, env, ctx.props) : syncMount(request, env, ctx.props);
	}
	return handler(request, env, ctx);
}
