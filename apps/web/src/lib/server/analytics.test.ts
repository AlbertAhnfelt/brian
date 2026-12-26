import { ENDPOINTS, newAnalyticsId, ROUTES, type User } from '@brian/shared';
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

const { handle, handleError } = await import('../../hooks.server.ts');
const { browserOf, deviceOf } = await import('./visitor.ts');
const { POST: step } = await import('../../routes/start/step/+server.ts');
const { POST: click } = await import('../../routes/start/click/+server.ts');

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
	/** The address asked for, when it's not the page's own: SvelteKit takes "__data.json" off `event.url`. */
	requested?: string;
	/** What Cloudflare adds to a request. */
	cf?: object;
}

const html = (status = 200) => new Response('<html>', { status, headers: { 'Content-Type': 'text/html' } });

const eventFor = (path: string, { route = '/', method = 'GET', headers, isDataRequest = false, body, requested = path, cf }: Visit, user: User | null = null) => {
	const url = new URL(path, 'https://mybrian.dev');
	const request = new Request(new URL(requested, url), { method, body });
	Object.assign(request, { cf });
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
				device: 'computer',
				browser: 'other',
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

	it('leave out redirects, missing pages, prefetches and scripts', async () => {
		await visit(null, '/x', { response: html(404) });
		await visit(null, '/connect', { response: new Response(null, { status: 303 }) });
		await visit(null, '/', { headers: { 'Sec-Purpose': 'prefetch;prerender' } });
		await visit(null, '/', { headers: { 'Sec-Fetch-Dest': 'empty' } });
		await visit(null, '/account/export', { response: new Response('zip', { headers: { 'Content-Type': 'application/zip' } }) });
		expect(await events()).toEqual([]);
	});

	it('know every page of the website', () => {
		const routes = (files: object, name: string) => Object.keys(files).map((file) => file.slice('/src/routes'.length, -`/${name}`.length) || '/');
		const pages = routes(import.meta.glob('/src/routes/**/+page.svelte'), '+page.svelte');
		expect(pages.sort()).toEqual([...ROUTES].sort());
		const loaded = routes(import.meta.glob('/src/routes/**/+page.server.ts'), '+page.server.ts');
		// A page without a load function wouldn't ask the server for anything when its link is clicked.
		expect(loaded).toEqual(expect.arrayContaining(pages));
		// The rest only redirect, or answer something else.
		const others = [...routes(import.meta.glob('/src/routes/**/+server.ts'), '+server.ts'), ...loaded.filter((route) => !pages.includes(route))];
		expect(others.sort()).toEqual([...ENDPOINTS].sort());
	});

	it('say what kind of device, browser, country and campaign, and nothing finer', async () => {
		const { device, browser } = { device: 'phone', browser: 'Safari' };
		const agent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1';
		const cf = { country: 'SE', city: 'Uppsala', region: 'Uppsala County', postalCode: '75105' };
		const [view] = await visit(null, '/?from=reddit&q=secret', { headers: { 'User-Agent': agent }, cf });
		expect(view.properties).toMatchObject({ device, browser, country: 'SE', from: 'reddit' });
		expect(JSON.stringify(sent.mock.calls)).not.toMatch(/Uppsala|secret/);
		// Only here: the time and the random IDs next to it can have these digits by chance.
		expect(JSON.stringify(view.properties)).not.toMatch(/75105|19[._]1/);
		sent.mockClear();
		const [other] = await visit(null, '/?from=annlee', { cf: { country: 'Uppsala' } });
		expect(other.properties).not.toHaveProperty('from');
		expect(other.properties).not.toHaveProperty('country');
	});
});

describe('clicks within the site', () => {
	const click = (parts: string, { to = '/about', from = '/', ...options }: Visit & { to?: string; from?: string } = {}) =>
		visit(null, to, {
			route: '/about',
			isDataRequest: true,
			requested: `${to === '/' ? '' : to}/__data.json?x-sveltekit-invalidated=${parts}`,
			response: Response.json({ type: 'data', nodes: [] }),
			...options,
			headers: { 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Site': 'same-origin', Referer: `https://mybrian.dev${from}`, ...options.headers }
		});

	it('count once each, without a referring site', async () => {
		const [view, ...more] = await click('01');
		expect(more).toEqual([]);
		expect(view).toMatchObject({ event: 'page_viewed', properties: { route: '/about' } });
		expect(view.properties).not.toHaveProperty('referrer');
	});

	it('count after a form that led to another page, but not when the page asks for its own data again', async () => {
		await click('11', { to: '/about', from: '/about?q=x' });
		await click('11', { to: '/', from: '/', route: '/' });
		expect(await events()).toEqual([]);
		expect(await click('11', { from: '/login' })).toHaveLength(1);
	});

	it('leave out layouts alone, redirects, errors and requests from elsewhere', async () => {
		await click('1');
		await click('10');
		await click('01', { response: Response.json({ type: 'redirect', location: '/login' }) });
		await click('01', { response: Response.json({}, { status: 500 }) });
		await click('01', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
		await click('01', { headers: { 'Sec-Purpose': 'prefetch' } });
		expect(await events()).toEqual([]);
	});

	it('leave the answer to the browser as it was', async () => {
		state.row = null;
		const response = Response.json({ type: 'data', nodes: [1] });
		const event = eventFor('/about', { route: '/about', isDataRequest: true, requested: '/about/__data.json?x-sveltekit-invalidated=01', headers: { 'Sec-Fetch-Site': 'same-origin' } });
		const answer = await handle({ event, resolve: async () => response });
		expect(await answer.json()).toEqual({ type: 'data', nodes: [1] });
	});
});

describe('kinds of browsers', () => {
	const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0';
	it.each([
		[`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36`, 'computer', 'Chrome'],
		[`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36 Edg/142.0.0.0`, 'computer', 'Edge'],
		[`Mozilla/5.0 (Linux; Android 16; Pixel 9) ${chrome} Mobile Safari/537.36`, 'phone', 'Chrome'],
		[`Mozilla/5.0 (Linux; Android 16; SM-S931B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, 'phone', 'Samsung Internet'],
		[`Mozilla/5.0 (Linux; Android 16; SM-X910) ${chrome} Safari/537.36`, 'tablet', 'Chrome'],
		['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15', 'computer', 'Safari'],
		['Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0 Mobile/15E148 Safari/604.1', 'tablet', 'Chrome'],
		['Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0', 'computer', 'Firefox'],
		['Something/1.0', 'computer', 'other']
	])('%s', (agent, device, browser) => {
		expect([deviceOf(agent), browserOf(agent)]).toEqual([device, browser]);
	});
});

describe('trouble', () => {
	const agent = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0' };
	const failing = async (error: unknown, kind: 'unknown' | 'http', { path = '/notes/salary.md', route = '/notes/[...path]', headers = {}, user = null as User | null } = {}): Promise<any[]> => {
		state.row = user;
		const event = eventFor(path, { route, headers: { ...agent, ...headers } });
		const resolve = async () => {
			handleError({ kind, error, event } as never);
			return html(kind === 'http' ? (error as { status: number }).status : 500);
		};
		await handle({ event, resolve });
		return events();
	};

	it('sends an error page as the kind of page and the status', async () => {
		const [shown, ...more] = await failing({ status: 404 }, 'http');
		expect(more).toEqual([]);
		expect(shown).toMatchObject({ event: 'error_page_shown', properties: { route: '/notes/[...path]', status: 404, $process_person_profile: false } });
		sent.mockClear();
		const [missing] = await failing({ status: 404 }, 'http', { path: '/salary', route: null as never });
		expect(missing.properties).toMatchObject({ route: 'unknown', status: 404 });
		expect(JSON.stringify(sent.mock.calls)).not.toContain('salary');
	});

	it('leaves out bots, and addresses only scanners ask for', async () => {
		await failing({ status: 404 }, 'http', { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' } });
		for (const path of ['/wp-login.php', '/.env', '/.git/config', '/backup.sql', '/vendor/phpunit']) await failing({ status: 404 }, 'http', { path });
		expect(await events()).toEqual([]);
	});

	it('sends a crash without what it says, and logs all of it for Issues', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const user = ann();
		const sentNow = await failing(new TypeError('salary.md broke', { cause: new Error('the cause') }), 'unknown', { user });
		expect(sentNow.map((e) => e.event).sort()).toEqual(['$exception', 'error_page_shown']);
		const crash = sentNow.find((e) => e.event === '$exception');
		expect(crash.properties).toMatchObject({ app: 'website', part: '/notes/[...path]', $exception_list: [{ type: 'TypeError', value: 'in /notes/[...path]', stacktrace: { frames: [{ filename: 'analytics.test.ts' }] } }] });
		expect(JSON.stringify(sent.mock.calls)).not.toMatch(/salary|cause/);
		expect(JSON.stringify(sent.mock.calls)).not.toContain(user.analyticsId);
		expect(logged.mock.calls.map(([line]) => String(line).split('\n')[0])).toEqual(['TypeError: salary.md broke', 'Error: the cause']);
	});

	it('sends nothing for someone who turned usage events off, or when it could not be told', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await failing(new Error('x'), 'unknown', { user: { ...ann(), analyticsId: null } })).toEqual([]);
		// The database is down, so who it is isn't known: `locals.who` was never set.
		handleError({ kind: 'unknown', error: new Error('down'), event: eventFor('/account', { route: '/account' }) } as never);
		expect(await events()).toEqual([]);
	});

	it('sends a slow request as the kind of page and roughly how slow', async () => {
		const now = vi.spyOn(Date, 'now').mockReturnValueOnce(1e12).mockReturnValue(1e12 + 6000);
		await visit(null, '/account', { route: '/account', method: 'POST' });
		now.mockRestore();
		expect((await events()).map((e) => [e.event, e.properties.part, e.properties.milliseconds])).toEqual([['slow_request', '/account', '5000-9999']]);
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

	it('sends a click without a person, if it is a button we know', async () => {
		const press = (user: User | null, button: string) => click(eventFor('/start/click', { method: 'POST', body: new URLSearchParams({ button }) }, user));
		const user = ann();
		await press(user, 'copy_address');
		await press(user, 'my secret');
		await press(null, 'copy_address');
		await press({ ...ann(), analyticsId: null }, 'copy_address');
		const [event, ...more] = await events();
		expect(more).toEqual([]);
		expect(event).toMatchObject({ event: 'setup_button_clicked', properties: { button: 'copy_address', $process_person_profile: false } });
		expect(event.distinct_id).not.toBe(user.analyticsId);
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
