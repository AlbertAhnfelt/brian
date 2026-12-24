import { newAnalyticsId } from '@brian/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A database where nobody has signed in before. `invited`: an invitation waits for the new user's email. */
const { env, background, state } = vi.hoisted(() => {
	const background: Promise<unknown>[] = [];
	const state = { invited: false };
	const statement = { bind: () => statement, first: async () => null, run: async () => ({}) };
	const DB = { prepare: () => statement, batch: async () => [{}, {}, { results: state.invited ? [1] : [] }] };
	const env: Record<string, unknown> = { DB, GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'secret', POSTHOG_KEY: 'phc_test' };
	return { background, state, env };
});
vi.mock('cloudflare:workers', () => ({ env, waitUntil: (promise: Promise<unknown>) => void background.push(promise) }));

const { GET } = await import('./+server.ts');
const { GET: start } = await import('../+server.ts');

const captured: any[] = [];
let githubWorks = true;
vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
	const url = String(input instanceof Request ? input.url : input);
	if (url.includes('posthog.com')) {
		captured.push(...JSON.parse(String(init!.body)).batch);
		return new Response('{}');
	}
	if (!githubWorks) return new Response('{}', { status: 500 });
	if (url.includes('access_token')) return Response.json({ access_token: 't' });
	if (url.endsWith('/emails')) return Response.json([{ email: 'new.person@example.com', primary: true, verified: true }]);
	return Response.json({ id: 1, name: 'New Person', login: 'newperson' });
});

async function run(handler: typeof GET, path: string, login: object | null = null, user: object | null = null) {
	const url = new URL(path, 'https://mybrian.dev');
	const cookies = { get: () => (login ? JSON.stringify(login) : undefined), set: () => {}, delete: () => {} };
	const event = { url, params: { provider: 'github' }, cookies, request: new Request(url), locals: { user } };
	await Promise.resolve(handler(event as never)).catch(() => {}); // Redirects and errors are thrown.
	await Promise.all(background);
	return captured.map((e) => [e.event, e.properties]);
}

const pending = { state: 's', verifier: 'v', next: '/' };
const common = { app: 'website', environment: 'prod', $geoip_disable: true, provider: 'github' };
const anonymous = { ...common, $process_person_profile: false };

beforeEach(() => {
	captured.length = background.length = 0;
	githubWorks = true;
	state.invited = false;
	delete env.RESTRICT_LOGIN;
});

describe('signing in', () => {
	it('sends that it started, unless it adds a login to an account', async () => {
		expect(await run(start as never, '/login/github')).toEqual([['sign_in_started', anonymous]]);
		captured.length = 0;
		expect(await run(start as never, '/login/github?link', null, { id: 'u', analyticsId: newAnalyticsId() })).toEqual([]);
	});

	it('sends why it failed, as one of a few reasons', async () => {
		const failed = (reason: string) => [['sign_in_failed', { ...anonymous, reason }]];
		expect(await run(GET, '/login/github/callback?error=access_denied&error_description=secret', pending)).toEqual(failed('cancelled'));
		captured.length = 0;
		expect(await run(GET, '/login/github/callback?error=server_error', pending)).toEqual(failed('provider_error'));
		captured.length = 0;
		expect(await run(GET, '/login/github/callback?code=c&state=other', pending)).toEqual(failed('expired'));
		captured.length = 0;
		githubWorks = false;
		expect(await run(GET, '/login/github/callback?code=c&state=s', pending)).toEqual(failed('provider_error'));
		captured.length = 0;
		githubWorks = true;
		env.RESTRICT_LOGIN = 'true';
		expect(await run(GET, '/login/github/callback?code=c&state=s', pending)).toEqual(failed('not_allowed'));
	});

	it('sends a new account under its random ID, without the name or email', async () => {
		state.invited = true;
		expect(await run(GET, '/login/github/callback?code=c&state=s', pending)).toEqual([['signed_up', { ...common, invited: true }]]);
		expect(captured[0].distinct_id).toMatch(/^a_[0-9a-f]{32}$/);
		expect(JSON.stringify(captured)).not.toMatch(/person@|New Person|newperson/);
	});
});
