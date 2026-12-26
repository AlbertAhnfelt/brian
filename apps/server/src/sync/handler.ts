import { LAYOUT_HEADER, SUBBRIANS } from '@brian/shared';
import type { SyncBrian, SyncSession } from '@brian/sync';
import { trackUser, usageOf } from '../analytics';
import { renameBrian } from '../brian/members';
import { Brian } from '../brian/router';
import { log } from '../log';
import type { Props } from '../props';
import { obsidianSynced, pluginOf, syncRefused, ticketFor } from './plugin';

/** A personal brian is named by its user id, a subbrian by "b_" and its id. */
const BRIAN_NAME = /^(b_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * POST /mcp/sync, behind the OAuth token like MCP itself: one sync ticket per brian the user is in,
 * issued by that brian's Durable Object with the role the user has there right now.
 */
export async function syncSession(request: Request, env: Env, props: Props): Promise<Response> {
	const outdated = refuseOldPlugin(request, env, props);
	if (outdated) return outdated;
	// ?brian=<id> (or "personal") asks for one ticket, for reconnecting a single brian.
	const only = new URL(request.url).searchParams.get('brian');
	const brian = await Brian.load(env, props.userId, props.client || 'Obsidian');
	const plugin = pluginOf(request);
	const app = props.client || 'Obsidian';
	if (!brian.username) {
		syncRefused(env, 'no_username', plugin, async () => brian.usage, props.userId);
		return Response.json({ error: 'Pick a username first.' }, { status: 409 });
	}
	const wanted = (id: string | null) => only === null || only === (id ?? 'personal');
	const brians: SyncBrian[] = await Promise.all([
		...(wanted(null) ? [null] : []).map(async () => ({
			id: null,
			name: brian.username!,
			mount: null,
			role: 'owner' as const,
			ticket: ticketFor(props.userId, plugin, await env.VAULT.getByName(props.userId).issueTicket(props.userId, props.email, app, 'owner'))
		})),
		...brian.brians.filter((b) => wanted(b.id)).map(async (b) => ({
			id: b.id,
			name: b.name,
			mount: b.mount,
			role: b.role,
			ticket: ticketFor(b.id, plugin, await env.VAULT.getByName(b.id).issueTicket(props.userId, props.email, app, b.role))
		}))
	]);
	log('info', 'sync.session', { userId: props.userId, client: props.client ?? null, brians: brians.length, only });
	obsidianSynced(env, props.userId, brian.usage, plugin, async (day) => {
		const vaults = [props.userId, ...brian.brians.map((b) => b.id)];
		const counts = await Promise.all(vaults.map((name) => env.VAULT.getByName(name).changesOn(day, props.userId, app)));
		return counts.reduce((sum, n) => sum + n, 0);
	});
	return Response.json({ username: brian.username, brians, layout: SUBBRIANS } satisfies SyncSession, { headers: { 'Cache-Control': 'no-store' } });
}

/** POST /mcp/sync/mount {brian, mount}: the user renamed a subbrian's folder in Obsidian. Owners only: it renames the subbrian for everyone. */
export async function syncMount(request: Request, env: Env, props: Props): Promise<Response> {
	const outdated = refuseOldPlugin(request, env, props);
	if (outdated) return outdated;
	const body = (await request.json().catch(() => null)) as { brian?: unknown; mount?: unknown } | null;
	if (typeof body?.brian !== 'string' || typeof body.mount !== 'string') return Response.json({ error: 'Send "brian" and "mount".' }, { status: 400 });
	const outcome = await renameBrian(env, props.userId, body.brian, body.mount, props.client || 'Obsidian');
	if (!outcome.ok) return Response.json({ error: outcome.message }, { status: 409 });
	if (outcome.value.changed) trackUser(env, props.userId, 'subbrian_renamed', { app: props.client || 'Obsidian' });
	return Response.json({ mount: outcome.value.name });
}

/** GET /sync/socket?ticket=<brian>.<secret> (see `ticketFor`): hands the WebSocket to that brian's Durable Object, which checks the ticket. */
export function syncSocket(request: Request, env: Env): Promise<Response> | Response {
	if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
	const ticket = new URL(request.url).searchParams.get('ticket') ?? '';
	const dot = ticket.indexOf('.');
	const name = ticket.slice(0, dot);
	if (dot < 0 || !BRIAN_NAME.test(name)) {
		log('warn', 'sync.socket.refused', { reason: 'malformed_ticket' });
		return new Response('This sync ticket is invalid or has expired.', { status: 401 });
	}
	return env.VAULT.getByName(name).fetch(request);
}

/**
 * Plugins from before subbrians/ would keep subbrians in brian/, and send their pages back there.
 * They're turned away with what to do; their changes wait on the device until it's updated.
 */
function refuseOldPlugin(request: Request, env: Env, props: Props): Response | null {
	if (request.headers.get(LAYOUT_HEADER) === SUBBRIANS) return null;
	log('warn', 'sync.outdated_plugin', { userId: props.userId, client: props.client ?? null });
	syncRefused(env, 'old_plugin', pluginOf(request), () => usageOf(env.DB, props.userId), props.userId);
	return Response.json(
		{ error: `Brian's folder is now called ${SUBBRIANS}/. Update the Brian plugin to keep syncing: in BRAT's settings, choose "Check for updates". Your changes are kept until then.` },
		{ status: 426 }
	);
}
