import { redirect } from '@sveltejs/kit';
import { account } from '#lib/server/account.ts';
import type { PageServerLoad } from './$types';

/** The name the Obsidian plugin registers itself under (apps/obsidian/src/auth.ts). */
const OBSIDIAN = 'Obsidian';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(303, '/login?next=/start');
	const [connections, brians] = await Promise.all([account().connections(locals.user.id), account().brians(locals.user.id)]);
	// Steps that can be told from what Brian knows tick themselves: the rest are ticked by hand.
	const apps = [...new Set(connections.map((c) => c.clientName).filter((name) => name !== OBSIDIAN))];
	return {
		// The MCP server lives on the same origin as the website.
		mcpUrl: `${url.origin}/mcp`,
		username: locals.user.username ?? '',
		obsidian: connections.some((c) => c.clientName === OBSIDIAN),
		apps,
		shared: brians.length
	};
};
