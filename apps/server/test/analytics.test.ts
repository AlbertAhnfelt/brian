import { buildEvent, capture, EVENTS, newAnalyticsId, ROUTES, type EventFields, type EventName, type Who } from '@brian/shared';
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { fakePostHog } from './posthog';

const PROD = 'https://mybrian.dev';
const someone = (): Who => ({ analyticsId: newAnalyticsId() });
const names = Object.keys(EVENTS) as EventName[];

/** Builds an event with fields the types wouldn't allow. */
const build = (who: Who, event: string, fields: Record<string, unknown>) => buildEvent(PROD, who, event as EventName, fields as EventFields<EventName>);

/** What must never be sent, as someone might pass it by mistake. */
const PRIVATE = {
	noteText: 'Dear diary, I am thinking of leaving my job',
	pagePath: 'notes/salary talk.md',
	pageName: 'salary.md',
	websitePath: '/notes/salary%20talk.md',
	search: 'divorce lawyer',
	username: 'annlee',
	email: 'ann.lee@example.com',
	userId: '6f0c9ad2-3f5e-4c43-9d0e-2b9f6f1e7a11',
	subbrian: 'merger-plans',
	subbrianId: 'b_6f0c9ad2-3f5e-4c43-9d0e-2b9f6f1e7a11',
	ip: '203.0.113.7',
	ip6: '2001:db8::7',
	error: 'No page at "salary.md".'
};

describe('what may be sent', () => {
	it('drops events and fields that are not on the list', () => {
		expect(build(someone(), 'page_read', { app: 'Claude' })).toBeNull();
		expect(build(someone(), 'toString', { app: 'Claude' })).toBeNull();
		const event = build(someone(), 'subbrian_created', { app: 'Claude', visibility: 'private', name: 'merger-plans', $ip: '203.0.113.7', distinct_id: 'x', $set: { email: 'a@b.se' } });
		expect(event!.properties).toEqual({ app: 'Claude', visibility: 'private', environment: 'prod', $geoip_disable: true });
	});

	it('lets no private value through, in any field of any event', () => {
		for (const event of names) {
			const fields = [...Object.keys(EVENTS[event]), 'app', '$ip', 'path', 'distinct_id', '$set'];
			for (const [kind, value] of Object.entries(PRIVATE)) {
				// On its own, inside something longer, and inside structures.
				for (const passed of [value, `Claude ${value}`, `obsidian/${value}`, `https://example.com/${value}`, [value], { value }]) {
					const built = build(someone(), event, Object.fromEntries(fields.map((f) => [f, passed])));
					expect(JSON.stringify(built), `${kind} in ${event}`).not.toContain(value);
				}
			}
		}
	});

	it('refuses an ID that is not one of its own random ones', () => {
		for (const id of [PRIVATE.userId, PRIVATE.username, PRIVATE.email, PRIVATE.subbrianId, '']) {
			expect(build({ analyticsId: id }, 'username_chosen', { app: 'website' })).toBeNull();
		}
	});

	it('sends only the kind of app, not the name it gave itself', () => {
		const label = (app: string | undefined) => build(someone(), 'app_approved', { app })!.properties.app;
		expect(label('Claude')).toBe('Claude');
		expect(label('Claude Code (brian)')).toBe('Claude Code');
		expect(label('ChatGPT')).toBe('ChatGPT');
		expect(label('Obsidian')).toBe('Obsidian');
		expect(label("Ann Lee's own app")).toBe('other');
		expect(label(undefined)).toBe('other');
	});

	it('sends the hostname of another site that linked here, and nothing more of the address', () => {
		const referrer = (value: unknown) => build(null, 'page_viewed', { app: 'website', route: '/', referrer: value })!.properties.referrer;
		expect(referrer('https://news.ycombinator.com/item?id=1&q=secret#x')).toBe('news.ycombinator.com');
		expect(referrer('https://ann:pw@blog.example.com/ann')).toBe('blog.example.com');
		for (const none of [null, '', 'salary.md', 'https://mybrian.dev/notes/salary.md', 'https://dev.mybrian.dev/', 'http://203.0.113.7/x', 'http://[2001:db8::7]/', 'http://localhost:5173/']) {
			expect(referrer(none)).toBeUndefined();
		}
	});

	it('sends a page as its route pattern only', () => {
		const route = (value: string) => build(null, 'page_viewed', { app: 'website', route: value, referrer: null })!.properties.route;
		for (const known of ROUTES) expect(route(known)).toBe(known);
		expect(route('/b/b_6f0c9ad2-3f5e-4c43-9d0e-2b9f6f1e7a11')).toBeUndefined();
		expect(route('/notes/salary.md')).toBeUndefined();
	});

	it('takes only sensible numbers', () => {
		const days = (value: unknown) => build(someone(), 'app_disconnected', { app: 'Claude', days_connected: value })!.properties.days_connected;
		expect(days(3.4)).toBe(3);
		for (const bad of [-1, Number.NaN, Infinity, 1e12, '3']) expect(days(bad)).toBeUndefined();
	});

	it('says prod, dev or local, and turns off location lookups, on every event', () => {
		for (const event of names) {
			const properties = (origin: string) => buildEvent(origin, someone(), event, {} as never)!.properties;
			expect(properties('https://mybrian.dev')).toMatchObject({ environment: 'prod', $geoip_disable: true });
			expect(properties('https://dev.mybrian.dev').environment).toBe('dev');
			expect(properties('http://localhost:5173').environment).toBe('local');
			expect(properties(PROD)).not.toHaveProperty('$ip');
		}
	});
});

describe('who it is about', () => {
	it('uses the random ID for someone signed in', () => {
		const who = someone();
		const event = build(who, 'username_chosen', { app: 'website' });
		expect(event!.distinct_id).toBe(who!.analyticsId);
		expect(event!.properties).not.toHaveProperty('$process_person_profile');
	});

	it('ties nothing to someone signed out: a new ID every time, and no profile', () => {
		const [one, two] = [1, 2].map(() => build(null, 'limit_hit', { app: 'website', limit: 'sign_in' })!);
		expect(one.distinct_id).not.toBe(two.distinct_id);
		expect(one.properties.$process_person_profile).toBe(false);
	});

	it('never ties page views, sign-ins or a deleted account to a person, even when one is passed', () => {
		const who = someone();
		for (const event of ['page_viewed', 'sign_in_started', 'sign_in_failed', 'account_deleted']) {
			const [one, two] = [1, 2].map(() => build(who, event, { app: 'website' })!);
			expect(JSON.stringify(one)).not.toContain(who!.analyticsId!);
			expect(one.distinct_id).not.toBe(two.distinct_id);
			expect(one.properties.$process_person_profile).toBe(false);
		}
	});

	it('sends nothing at all, page views included, for someone who turned it off', () => {
		for (const event of names) expect(build({ analyticsId: null }, event, { app: 'website', route: '/' })).toBeNull();
	});
});

describe('sending', () => {
	const send = (config: Parameters<typeof capture>[0]) => capture(config, PROD, null, 'page_viewed', { app: 'website', route: '/', referrer: null });

	it('posts the event to the EU cloud', async () => {
		const { sent } = fakePostHog();
		await send(env);
		expect(sent).toHaveLength(1);
		expect(sent[0].url).toBe('https://eu.i.posthog.com/batch/');
		expect(sent[0].body).toEqual({
			api_key: 'phc_test',
			sent_at: expect.any(String),
			batch: [
				{
					event: 'page_viewed',
					distinct_id: expect.any(String),
					uuid: expect.any(String),
					timestamp: expect.any(String),
					properties: { app: 'website', route: '/', environment: 'prod', $geoip_disable: true, $process_person_profile: false }
				}
			]
		});
	});

	it('makes no request without a key', async () => {
		const { sent } = fakePostHog();
		await send({});
		await send({ POSTHOG_KEY: '' });
		expect(sent).toEqual([]);
	});

	it('never rejects, whatever PostHog does', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		for (const answer of [() => new Response('no', { status: 500 }), () => Promise.reject(new Error('down'))]) {
			fakePostHog(answer);
			await expect(send(env)).resolves.toBeUndefined();
		}
	});
});
