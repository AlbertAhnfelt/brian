import { describe, expect, it } from 'vitest';
import { FILMED, isFilmed, isPublic, parseAnswer, PUBLIC } from './answer.ts';
import { BUTTONS, filter } from './filter.ts';

describe('the answer', () => {
	const at = (day: string) => Date.parse(day);

	it('is remembered for a year, then asked for again', () => {
		expect(parseAnswer('yes 2026-12-26', at('2026-12-26T09:00Z'))).toBe('yes');
		expect(parseAnswer('no 2026-12-26', at('2027-12-25T23:00Z'))).toBe('no');
		expect(parseAnswer('yes 2026-12-26', at('2027-12-26T00:00Z'))).toBeNull();
	});

	it('is missing when nothing, nonsense or a day in the future is stored', () => {
		for (const stored of [null, '', 'yes', 'maybe 2026-12-26', 'yes 2026-13-99', '{"answer":"yes"}', 'yes 2027-01-01']) {
			expect(parseAnswer(stored, at('2026-12-26'))).toBeNull();
		}
	});
});

describe('the pages', () => {
	it('are all pages that exist, and only filmed where nobody is signed in', () => {
		const pages = Object.keys(import.meta.glob('/src/routes/**/+page.svelte')).map((file) => file.slice('/src/routes'.length, -'/+page.svelte'.length) || '/');
		expect(pages).toEqual(expect.arrayContaining([...PUBLIC]));
		expect(PUBLIC).toEqual(expect.arrayContaining([...FILMED]));
		for (const route of ['/start', '/welcome', '/notes/[...path]', '/account', '/b/[id]', null, undefined]) {
			expect(isPublic(route)).toBe(false);
			expect(isFilmed(route)).toBe(false);
		}
	});

	it('mark only buttons that the filter knows', () => {
		const sources = Object.values(import.meta.glob('/src/routes/**/*.svelte', { query: '?raw', import: 'default', eager: true })) as string[];
		const marked = sources.flatMap((source) => [...source.matchAll(/data-count="([^"]+)"/g)].map(([, name]) => name));
		const names = marked.flatMap((name) => (name === 'login_{provider.id}' ? ['login_google', 'login_github', 'login_apple'] : name));
		expect(names.sort()).toEqual([...BUTTONS].sort());
	});
});

describe('the filter', () => {
	/** What PostHog's script adds by itself, and more that must never get out. */
	const added = {
		token: 'phc_test',
		distinct_id: 'visitor',
		$session_id: 'session',
		$window_id: 'window',
		$current_url: 'https://mybrian.dev/login?next=/notes/secret',
		$pathname: '/login',
		$referrer: 'https://mail.example.com/ann@example.com',
		$raw_user_agent: 'Browser/1',
		$screen_height: 900,
		title: 'secret',
		$process_person_profile: true
	};
	const always = {
		environment: 'prod',
		app: 'website',
		token: 'phc_test',
		distinct_id: 'visitor',
		$session_id: 'session',
		$window_id: 'window',
		$process_person_profile: false,
		$geoip_disable: true
	};
	const timestamp = new Date();
	const pass = (event: string, properties: Record<string, unknown>) =>
		filter({ uuid: 'uuid', event, properties: { ...added, ...properties }, $set: { email: 'ann@example.com' }, $set_once: { $initial_referrer: 'secret' }, timestamp }, 'prod');

	it('sends the listed properties and nothing else', () => {
		expect(pass('button_clicked', { route: '/login', button: 'login_google', text: 'secret' })).toEqual({
			uuid: 'uuid',
			event: 'button_clicked',
			timestamp,
			properties: { ...always, route: '/login', button: 'login_google' }
		});
		expect(pass('page_scrolled', { route: '/', percent: 50 })?.properties).toEqual({ ...always, route: '/', percent: 50 });
		expect(pass('browser_error', { route: '/', type: 'TypeError', code: '/_app/immutable/chunks/a-B_1.js:1:23', message: 'secret' })?.properties).toEqual({
			...always,
			route: '/',
			type: 'TypeError',
			code: '/_app/immutable/chunks/a-B_1.js:1:23'
		});
		expect(pass('$web_vitals', { route: '/', $web_vitals_CLS_value: 0.01234, $web_vitals_LCP_event: { url: 'secret' } })?.properties).toEqual({
			...always,
			route: '/',
			$web_vitals_CLS_value: 0.012
		});
	});

	it('drops other events, values that are not listed, and other pages', () => {
		for (const event of ['$pageview', '$autocapture', '$pageleave', '$identify', '$exception', '$opt_in', '$$heatmap', '$feature_flag_called', 'constructor']) {
			expect(pass(event, { route: '/' })).toBeNull();
		}
		expect(pass('button_clicked', { route: '/', button: 'secret' })).toBeNull();
		expect(pass('button_clicked', { route: '/notes/[...path]', button: 'login_google' })).toBeNull();
		expect(pass('button_clicked', { button: 'login_google' })).toBeNull();
		expect(pass('page_scrolled', { route: '/', percent: 51 })).toBeNull();
		expect(pass('browser_error', { route: '/', type: 'AnnError', code: '/_app/immutable/a.js:1:2' })).toBeNull();
		expect(pass('browser_error', { route: '/', type: 'Error', code: 'https://mybrian.dev/login?next=secret:1:2' })).toBeNull();
		expect(pass('$web_vitals', { route: '/' })).toBeNull();
		expect(filter(null, 'prod')).toBeNull();
	});

	describe('on recordings', () => {
		const meta = (href: string) => ({ type: 4, timestamp: 1, data: { href, width: 1, height: 2 } });
		const film = (...steps: unknown[]) => pass('$snapshot', { $snapshot_data: steps, $snapshot_bytes: 5, $lib: 'web', $lib_version: '1', $snapshot_host: 'secret' })?.properties;

		it('keeps the page and what happens on it, with an address without query', () => {
			const page = { type: 2, timestamp: 2, data: { node: {} } };
			const move = { type: 3, timestamp: 3, data: { source: 1 } };
			expect(film(meta('https://mybrian.dev/login?next=/notes/secret#secret'), page, move)).toEqual({
				...always,
				$snapshot_data: [meta('https://mybrian.dev/login'), page, move],
				$snapshot_bytes: 5,
				$lib: 'web',
				$lib_version: '1'
			});
		});

		it('drops settings, console logs and network requests, and the addresses of other pages', () => {
			const move = { type: 3, timestamp: 3, data: { source: 1 } };
			const custom = (tag: string, payload: unknown) => ({ type: 5, timestamp: 4, data: { tag, payload } });
			const kept = custom('$url_changed', { href: 'https://mybrian.dev/about' });
			expect(
				film(
					move,
					custom('$posthog_config', { token: 'secret' }),
					custom('$url_changed', { href: 'https://mybrian.dev/notes/secret' }),
					custom('$url_changed', { href: 'https://mybrian.dev/about?secret' }),
					{ type: 6, data: { plugin: 'rrweb/console@1', payload: 'secret' } }
				)?.$snapshot_data
			).toEqual([move, kept]);
		});

		it('drops the film of any other page, and anything it cannot read', () => {
			expect(film(meta('https://mybrian.dev/notes/secret'), { type: 2, data: {} })).toBeUndefined();
			expect(film({ type: 6, data: {} })).toBeUndefined();
			expect(pass('$snapshot', { $snapshot_data: 'compressed' })).toBeNull();
		});
	});
});
