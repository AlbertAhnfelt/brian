import { newAnalyticsId, ROUTES, type User } from '@brian/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The Worker's surroundings: `row` is the signed-in user, and `background` what waitUntil was given. */
const { env, background, state } = vi.hoisted(() => {
	const background: Promise<unknown>[] = [];
	const state: { row: unknown; allowed: boolean } = { row: null, allowed: true };
	const limiter = { limit: async () => ({ success: state.allowed }) };
	const DB = { prepare: () => ({ bind: () => ({ first: async () => state.row }) }) };
	return { background, state, env: { DB, LOGIN_LIMITER: limiter, ACTION_LIMITER: limiter, POSTHOG_KEY: 'phc_test' } as Record<string, unknown> };
});
vi.mock('cloudflare:workers', () => ({ env, waitUntil: (promise: Promise<unknown>) => void background.push(promise) }));

const { handle } = await import('../../hooks.server.ts');
const { POST: step } = await import('../../routes/start/step/+server.ts');

const sent = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
vi.stubGlobal('fetch', sent);

const ann = (): User => ({ id: '6f0c9ad2-3f5e-4c43-9d0e-2b9f6f1e7a11', email: 'ann@example.com', name: 'Ann Lee', username: 'annlee', analyticsId: newAnalyticsId() });

interface Visit {
	route?: string;
	method?: string;
	headers?: Record<string, string>;
	response?: Response;
	isDataRequest?: boolean;
	body?: BodyInit;
}

const html = (status = 200) => new Response('<html>', { status, headers: { 'Content-Type': 'text/html' } });

const eventFor = (path: string, { route = '/', method = 'GET', headers, isDataRequest = false, body }: Visit, user: User | null = null) => {
	const url = new URL(path, 'https://mybrian.dev');
	const request = new Request(url, { method, body });
	// Browsers set these themselves, so Request won't take them: stand in for its headers.
	Object.defineProperty(request, 'headers', { value: new Headers({ 'Sec-Fetch-Dest': 'document', ...headers }) });
	return { url, request, route: { id: route }, isDataRequest, cookies: { get: () => 'session' }, locals: { user } } as never;
};

/** Everything sent to PostHog so far, once it's all on its way. */
async function events(): Promise<any[]> {
	await Promise.all(background);
	return sent.mock.calls.flatMap(([, init]) => JSON.parse(String(init.body)).batch);
}

/** Opens a page as `user` and returns what was sent. */
async function visit(user: User | null, path: string, options: Visit = {}) {
	state.row = user;
	await handle({ event: eventFor(path, options), resolve: async () => options.response ?? html() });
	return events();
}

beforeEach(() => {
	sent.mockClear();
	background.length = 0;
	state.allowed = true;
	env.POSTHOG_KEY = 'phc_test';
});

describe('page views', () => {
	it('send the kind of page and the other site, and nothing about who or which page', async () => {
		const user = ann();
		const [view, ...more] = await visit(user, '/b/b_123/read/salary%20talk.md?q=secret', {
			route: '/b/[id]/read/[...path]',
			headers: { Referer: 'https://news.example.org/item?id=thread', 'CF-Connecting-IP': '203.0.113.7', 'User-Agent': 'Browser/1' }
		});
		expect(more).toEqual([]);
		expect(view).toEqual({
			event: 'page_viewed',
			distinct_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
			uuid: expect.any(String),
			timestamp: expect.any(String),
			properties: {
				app: 'website',
				route: '/b/[id]/read/[...path]',
				referrer: 'news.example.org',
				environment: 'prod',
				$geoip_disable: true,
				$process_person_profile: false
			}
		});
		const everything = JSON.stringify(sent.mock.calls);
		for (const hidden of [user.analyticsId!, user.id, 'annlee', 'ann@', 'Ann Lee', 'b_123', 'salary', 'secret', 'thread', '203.0.113.7', 'Browser/1']) {
			expect(everything).not.toContain(hidden);
		}
	});

	it('are a new visitor every time, signed in or not', async () => {
		const user = ann();
		await visit(user, '/');
		await visit(user, '/');
		await visit(null, '/');
		const ids = (await events()).map((e) => e.distinct_id);
		expect(new Set(ids).size).toBe(3);
	});

	it('are not sent for someone who turned usage events off, or without a key', async () => {
		expect(await visit({ ...ann(), analyticsId: null }, '/account', { route: '/account' })).toEqual([]);
		env.POSTHOG_KEY = '';
		expect(await visit(ann(), '/account', { route: '/account' })).toEqual([]);
		expect(sent).not.toHaveBeenCalled();
	});

	it('leave out redirects, missing pages, data requests, prefetches and scripts', async () => {
		await visit(null, '/x', { response: html(404) });
		await visit(null, '/connect', { response: new Response(null, { status: 303 }) });
		await visit(null, '/', { isDataRequest: true });
		await visit(null, '/', { headers: { 'Sec-Purpose': 'prefetch;prerender' } });
		await visit(null, '/', { headers: { 'Sec-Fetch-Dest': 'empty' } });
		await visit(null, '/account/export', { response: new Response('zip', { headers: { 'Content-Type': 'application/zip' } }) });
		expect(await events()).toEqual([]);
	});

	it('know every page of the website', () => {
		const pages = Object.keys(import.meta.glob('/src/routes/**/+page.svelte')).map((file) => file.slice('/src/routes'.length, -'/+page.svelte'.length) || '/');
		expect(pages.sort()).toEqual([...ROUTES].sort());
	});
});

describe('the setup guide', () => {
	const tick = async (user: User | null, value: string) => {
		await step(eventFor('/start/step', { method: 'POST', body: new URLSearchParams({ step: value }) }, user));
		return events();
	};

	it('sends a step ticked by hand, if it is one we know', async () => {
		const user = ann();
		const [event] = await tick(user, 'headstart');
		expect(event).toMatchObject({ event: 'setup_step_done', distinct_id: user.analyticsId, properties: { app: 'website', step: 'headstart' } });
		sent.mockClear();
		const [unknown] = await tick(user, 'my secret');
		expect(unknown.properties).not.toHaveProperty('step');
	});

	it('sends nothing for someone who turned usage events off, or is signed out', async () => {
		await tick({ ...ann(), analyticsId: null }, 'try');
		expect(await tick(null, 'try')).toEqual([]);
	});
});

describe('limits', () => {
	it('sends that a limit was hit, but not for someone who turned usage events off', async () => {
		state.allowed = false;
		const off = { ...ann(), id: 'off', analyticsId: null };
		await visit(off, '/account', { method: 'POST' });
		expect(await events()).toEqual([]);
		const on = { ...ann(), id: 'on' };
		await visit(on, '/account', { method: 'POST' });
		await visit(on, '/account', { method: 'POST' });
		expect((await events()).map((e) => [e.event, e.distinct_id, e.properties.limit])).toEqual([['limit_hit', on.analyticsId, 'website_changes']]);
	});
});
