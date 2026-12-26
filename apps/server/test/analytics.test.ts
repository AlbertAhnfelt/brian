import { ANONYMOUS, buildEvent, capture, captureAll, crashOf, EVENTS, newAnalyticsId, ROUTES, type EventFields, type EventName, type Who } from '@brian/shared';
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

/** An error that holds `value` everywhere it can: also as lines of its message that look like a stack. */
function hostile(value: string): Error {
	const line = `\n    at ${value} (${value}.js:12:34)\n    at ${value}.js:12:34\n    at read (${value}:1:2)`;
	const error = Object.assign(new TypeError(`${value}${line}\n${value}`, { cause: new Error(value) }), { code: value, path: value });
	error.name = value;
	return error;
}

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
				for (const passed of [value, `Claude ${value}`, `obsidian/${value}`, `https://example.com/${value}`, `0.2.5 ${value}`, [value], { value }, { error: hostile(value), part: value }, hostile(value)]) {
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

	it('sends amounts as rough sizes', () => {
		const sizes = (event: EventName, field: string, values: unknown[]) => values.map((v) => build(someone(), event, { app: 'Claude', [field]: v })!.properties[field]);
		expect(sizes('notes_searched', 'hits', [0, 1, 2, 5, 6, 20, 21, 4000])).toEqual(['0', '1', '2-5', '2-5', '6-20', '6-20', '21+', '21+']);
		expect(sizes('page_saved', 'characters', [0, 999, 1000, 99_999, 100_000])).toEqual(['0-999', '0-999', '1000-4999', '20000-99999', '100000+']);
		expect(sizes('obsidian_connection_ended', 'minutes', [0.4, 1, 59.9, 1000])).toEqual(['0', '1-9', '10-59', '720+']);
		expect(sizes('account_size', 'pages', [-1, Number.NaN, Infinity, '12', null, undefined])).toEqual(Array(6).fill(undefined));
		expect(sizes('work_started', 'calls_last_time', [0, 1, 3])).toEqual([undefined, '1', '2-4']);
	});

	it('sends a campaign, country and plugin version only when it is a real one', () => {
		const field = (event: EventName, name: string, value: unknown) => build(null, event, { app: 'website', [name]: value })!.properties[name];
		expect(field('page_viewed', 'from', 'reddit')).toBe('reddit');
		for (const other of ['Reddit', 'reddit ', 'annlee', '', null]) expect(field('page_viewed', 'from', other)).toBeUndefined();
		expect(field('page_viewed', 'country', 'SE')).toBe('SE');
		for (const other of ['se', 'SWE', 'XX', 'T1', 'Stockholm', undefined]) expect(field('page_viewed', 'country', other)).toBeUndefined();
		expect(field('obsidian_active', 'plugin_version', '0.2.5')).toBe('0.2.5');
		expect(field('obsidian_active', 'plugin_version', null)).toBe('0.2.4 or older');
		for (const other of ['0.2', '0.2.5-ann', '0.2.5\nann', '2026.12.1234', undefined]) expect(field('obsidian_active', 'plugin_version', other)).toBeUndefined();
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

describe('crashes', () => {
	const at = (stack: string, message = '', name = 'Error') => crashOf(Object.assign(new Error(message), { name, stack }));

	it('send the kind of error, the part and the line, in the format PostHog groups errors by', () => {
		const error = Object.assign(new TypeError('salary.md is not iterable'), {
			stack: 'TypeError: salary.md is not iterable\n    at Vault.read (file:///home/ann/index.js:120:14)\n    at async load (index.js:7:1)'
		});
		expect(build(null, '$exception', { app: 'Claude', part: 'read_page', $exception_list: { error, part: 'read_page' } })!.properties).toEqual({
			app: 'Claude',
			environment: 'prod',
			$geoip_disable: true,
			$process_person_profile: false,
			part: 'read_page',
			$exception_level: 'error',
			$exception_list: [
				{
					type: 'TypeError',
					value: 'in read_page',
					mechanism: { type: 'generic', handled: false, synthetic: false },
					stacktrace: { type: 'raw', frames: [{ platform: 'node:javascript', filename: 'index.js', function: 'Vault.read', lineno: 120, colno: 14, in_app: true }] }
				}
			]
		});
	});

	it('finds the line of a real error', () => {
		expect(crashOf(new RangeError('x'))).toMatchObject({ type: 'RangeError', at: { file: 'analytics.test.ts', line: expect.any(Number) } });
	});

	it('read nothing out of the message, even when it looks like a stack', () => {
		const fake = 'oh\n    at salary (diary.js:1:2)';
		expect(at(`Error: ${fake}\n    at real (index.js:3:4)`, fake)).toEqual({ type: 'Error', at: { file: 'index.js', line: 3, column: 4, function: 'real' } });
		expect(at(`Error: ${fake}`, fake)).toEqual({ type: 'Error' });
		// The message changed since the stack was made: it can't be told where the stack starts.
		expect(at(`Error: ${fake}`, 'other')).toEqual({ type: 'Error' });
		expect(at(`Error: ${fake}`)).toEqual({ type: 'Error' });
	});

	it('name only errors we know, and cope with anything thrown', () => {
		expect(at('', '', 'SalaryError').type).toBe('Error');
		for (const thrown of ['salary', null, undefined, 7, { message: 'salary' }]) expect(crashOf(thrown)).toEqual({ type: 'Error' });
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
		expect([...ANONYMOUS].sort()).toEqual(
			['$exception', 'account_deleted', 'app_connection_failed', 'daily_run', 'error_page_shown', 'page_viewed', 'public_subbrian_read', 'setup_button_clicked', 'sign_in_failed', 'sign_in_started', 'slow_request'].sort()
		);
		for (const event of ANONYMOUS) {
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

describe('sending several', () => {
	it('makes one request, and none when there is nothing to send', async () => {
		const { sent, events } = fakePostHog();
		const who = someone();
		await captureAll(env, PROD, who, [['about_me_updated', { app: 'Claude' }], ['work_started', { app: 'Claude', calls_last_time: 3 }]]);
		expect(sent).toHaveLength(1);
		expect(events('work_started')).toHaveLength(1);
		await captureAll(env, PROD, who, []);
		await captureAll(env, PROD, { analyticsId: null }, [['about_me_updated', { app: 'Claude' }]]);
		expect(sent).toHaveLength(1);
	});
});

describe('sending', () => {
	const send = (config: Parameters<typeof capture>[0]) => capture(config, PROD, null, 'page_viewed', { app: 'website', route: '/', referrer: null, from: null, device: 'phone', browser: 'Safari' });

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
					properties: { app: 'website', route: '/', device: 'phone', browser: 'Safari', environment: 'prod', $geoip_disable: true, $process_person_profile: false }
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
