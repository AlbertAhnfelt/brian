import { MILESTONES, newAnalyticsId } from '@brian/shared';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { runDaily, sendSizes } from '../src/daily';
import { signedInUser } from './helpers';
import { fakePostHog } from './posthog';
import { common } from './usage';

const worker = env as unknown as Env;
const brian = { ...common, app: 'Brian' };
const NOW = Date.parse('2026-12-26T03:17:00Z');
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString().slice(0, 10);

const run = (sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values).run();
const setPages = (userId: string, pages: number | null, bytes = 0, vault = userId) =>
	run('INSERT INTO storage (vault, owner, bytes, pages, updated_at) VALUES (?1, ?2, ?3, ?4, 0) ON CONFLICT (vault) DO UPDATE SET bytes = ?3, pages = ?4', vault, userId, bytes, pages);
const called = (userId: string, app: string, day: string) =>
	env.DB.batch([
		env.DB.prepare('INSERT INTO capture_state (user_id, app, last_call_at, unlogged_calls) VALUES (?, ?, ?, 0) ON CONFLICT DO NOTHING').bind(userId, app, NOW - 1000),
		env.DB.prepare('INSERT INTO capture_daily (user_id, app, day, calls) VALUES (?, ?, ?, 1)').bind(userId, app, day)
	]);

/** Everyone else is out of the way: tests in this file share a database. */
async function only(name: string) {
	await run('DELETE FROM users');
	return (await signedInUser(`${name}@example.com`)).user;
}
const reached = (posthog: ReturnType<typeof fakePostHog>, id?: string | null) =>
	posthog.events('milestone_reached').filter((e) => !id || e.distinct_id === id).map((e) => e.properties.milestone).sort();

describe('the size of a Brian', () => {
	it('is sent once a day, as rough sizes, without waking any brian', async () => {
		const ann = await only('ann');
		const bo = (await signedInUser('bo@example.com')).user;
		await setPages(ann.id, 120, 12 * 1024 ** 2);
		await setPages(ann.id, 3, 0, 'b_1');
		await run('INSERT INTO friends (user_id, friend_id) VALUES (?, ?)', ann.id, bo.id);
		await called(ann.id, 'Claude', ago(0));
		await called(ann.id, 'ChatGPT', ago(0));
		await run('UPDATE users SET obsidian_days = ? WHERE id = ?', ago(2), ann.id);
		const posthog = fakePostHog();
		const woken = vi.spyOn(env.VAULT, 'getByName');
		await Promise.all([sendSizes(worker, NOW), sendSizes(worker, NOW)]);
		await sendSizes(worker, NOW);
		expect(woken).not.toHaveBeenCalled();
		const sizes = () => posthog.events('account_size').filter((e) => e.distinct_id === ann.analyticsId).map((e) => e.properties);
		expect(sizes()).toEqual([{ ...brian, pages: '100-499', megabytes: '10-49', subbrians: '0', friends: '1', apps: '3-5' }]);
		expect(posthog.events('account_size')).toHaveLength(2);
		await sendSizes(worker, NOW + 86_400_000);
		expect(sizes()).toHaveLength(2);
	});

	it('leaves the pages out while a brian has not said how many it has', async () => {
		const ann = await only('ann');
		await setPages(ann.id, 50);
		await setPages(ann.id, null, 0, 'b_1');
		const posthog = fakePostHog();
		await sendSizes(worker, NOW);
		expect(posthog.events('account_size').map((e) => e.properties)).toEqual([{ ...brian, megabytes: '0', subbrians: '0', friends: '0', apps: '0' }]);
		expect(reached(posthog)).toEqual([]);
	});

	it('goes out in one request per round, however many users there are', async () => {
		await only('ann');
		for (let i = 0; i < 24; i++) await run('INSERT INTO users (id, email, analytics_id) VALUES (?, ?, ?)', crypto.randomUUID(), `many${i}@example.com`, newAnalyticsId());
		const posthog = fakePostHog();
		await sendSizes(worker, NOW, 10);
		expect(posthog.sent.map((s) => s.body.batch.length)).toEqual([10, 10, 5]);
		expect(new Set(posthog.events('account_size').map((e) => e.distinct_id)).size).toBe(25);
	});
});

describe('milestones', () => {
	it('are each sent once, also with two runs at once', async () => {
		const ann = await only('ann');
		await setPages(ann.id, 9);
		const posthog = fakePostHog();
		await sendSizes(worker, NOW);
		expect(reached(posthog)).toEqual([]);

		await setPages(ann.id, 150);
		await Promise.all([sendSizes(worker, NOW), sendSizes(worker, NOW)]);
		expect(reached(posthog)).toEqual(['pages_10', 'pages_100']);
		expect(posthog.events('milestone_reached')[0]).toMatchObject({ distinct_id: ann.analyticsId, properties: brian });

		// Fewer pages and more again is nothing new.
		await setPages(ann.id, 5);
		await sendSizes(worker, NOW);
		await setPages(ann.id, 1000);
		await sendSizes(worker, NOW);
		expect(reached(posthog)).toEqual(['pages_10', 'pages_100', 'pages_1000']);
	});

	it('are the first subbrian of their own, friend, second app and week with three active days', async () => {
		const ann = await only('ann');
		const bo = (await signedInUser('bo@example.com')).user;
		const { ok } = await exports.Account.createBrian(ann.id, 'acme', 'private');
		expect(ok).toBe(true);
		const { id } = (await env.DB.prepare('SELECT brian_id AS id FROM members WHERE user_id = ?').bind(ann.id).first<{ id: string }>())!;
		await run("INSERT INTO members (brian_id, user_id, mount, role) VALUES (?, ?, 'acme', 'viewer')", id, bo.id);
		await run('INSERT INTO friends (user_id, friend_id) VALUES (?, ?)', ann.id, bo.id);
		await called(ann.id, 'Claude', ago(0));
		await called(ann.id, 'Claude', ago(3));
		const posthog = fakePostHog();
		await sendSizes(worker, NOW);
		expect(reached(posthog, ann.analyticsId)).toEqual(['first_friend', 'first_subbrian']);
		expect(reached(posthog, bo.analyticsId)).toEqual([]);

		// Too long ago, or a day already counted.
		await run('UPDATE users SET obsidian_days = ? WHERE id = ?', `${ago(3)},${ago(7)}`, ann.id);
		await sendSizes(worker, NOW);
		expect(reached(posthog, ann.analyticsId)).toEqual(['first_friend', 'first_subbrian', 'second_app']);
		await run('UPDATE users SET obsidian_days = ? WHERE id = ?', `${ago(3)},${ago(6)}`, ann.id);
		await sendSizes(worker, NOW);
		expect(reached(posthog, ann.analyticsId)).toEqual(['active_3_days_in_a_week', 'first_friend', 'first_subbrian', 'second_app']);
	});

	it('are kept but not sent for someone who turned usage events off, so they are not new later', async () => {
		const ann = await only('ann');
		await setPages(ann.id, 20);
		await exports.Account.setAnalytics(ann.id, false);
		const posthog = fakePostHog();
		await sendSizes(worker, NOW);
		expect(posthog.sent).toEqual([]);
		await exports.Account.setAnalytics(ann.id, true);
		await sendSizes(worker, NOW + 86_400_000);
		expect(posthog.events('account_size')).toHaveLength(1);
		expect(reached(posthog)).toEqual([]);
	});
});

describe('the daily run', () => {
	it('sends that it finished, and nothing without a key', async () => {
		await only('ann');
		const posthog = fakePostHog();
		await runDaily(worker);
		await vi.waitFor(() => expect(posthog.events('daily_run').map((e) => e.properties)).toEqual([{ ...brian, ok: true, $process_person_profile: false }]));
		delete env.POSTHOG_KEY;
		const before = posthog.sent.length;
		await run('UPDATE users SET sized_on = NULL');
		await runDaily(worker);
		expect(posthog.sent.length).toBe(before);
	});

	it('sends that it failed, without the message, does the rest and still fails for Issues', async () => {
		await only('ann');
		const posthog = fakePostHog();
		const DB = {
			prepare: (sql: string) => {
				if (sql.includes('FROM brians')) throw new TypeError('salary.md');
				return env.DB.prepare(sql);
			},
			batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements)
		};
		await expect(runDaily({ ...env, DB } as unknown as Env)).rejects.toThrow('salary.md');
		await vi.waitFor(() => expect(posthog.events('$exception')).toHaveLength(1));
		await vi.waitFor(() => expect(posthog.events('daily_run').map((e) => e.properties.ok)).toEqual([false]));
		expect(posthog.events('account_size')).toHaveLength(1);
		expect(posthog.events('$exception')[0].properties).toMatchObject({ app: 'Brian', part: 'daily_run', $exception_list: [{ type: 'TypeError' }] });
		expect(JSON.stringify(posthog.sent)).not.toContain('salary');
	});
});

describe('migration 0011', () => {
	/** Runs the migrations up to it, `before`, then the migration itself and `after`, in a database without them. */
	const migrated = <T>(name: string, before: string[], after: string[], select: string) =>
		runInDurableObject(env.VAULT.getByName(name), (_vault, state) => {
			const { sql } = state.storage;
			const at = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith('0011'));
			for (const query of env.TEST_MIGRATIONS.slice(0, at).flatMap((m) => m.queries)) sql.exec(query);
			for (const query of [...before, ...env.TEST_MIGRATIONS[at].queries, ...after]) sql.exec(query);
			return [...sql.exec(select)] as T[];
		});
	const oldSignUp = (id: string) => `INSERT INTO users (id, email, name) VALUES ('${id}', '${id}@example.com', NULL)`;

	it("counts every milestone as reached for today's users, and none for those who sign up after it", async () => {
		const rows = await migrated<{ user_id: string; milestone: string }>('m11', [oldSignUp('a'), oldSignUp('b')], [oldSignUp('c')], 'SELECT user_id, milestone FROM milestones');
		for (const id of ['a', 'b']) expect(rows.filter((r) => r.user_id === id).map((r) => r.milestone).sort()).toEqual([...MILESTONES].sort());
		expect(rows).toHaveLength(2 * MILESTONES.length);
	});

	it('leaves what the code from before it writes working', async () => {
		const rows = await migrated(
			'm11-old',
			[oldSignUp('a')],
			[
				`INSERT INTO storage (vault, owner, bytes, updated_at) VALUES ('a', 'a', 1, 1) ON CONFLICT (vault) DO UPDATE SET owner = excluded.owner, bytes = excluded.bytes, updated_at = excluded.updated_at`,
				`INSERT INTO capture_state (user_id, app, last_call_at, unlogged_since, unlogged_calls, nudged_at) VALUES ('a', 'Claude', 1, 1, 1, NULL)
				 ON CONFLICT (user_id, app) DO UPDATE SET last_call_at = 1, unlogged_since = 1, unlogged_calls = 1, nudged_at = NULL`,
				`UPDATE users SET obsidian_active_on = '2026-12-26' WHERE id = 'a'`
			],
			'SELECT s.pages, c.stretch_calls, u.obsidian_days, u.sized_on FROM users u JOIN storage s ON s.owner = u.id JOIN capture_state c ON c.user_id = u.id'
		);
		expect(rows).toEqual([{ pages: null, stretch_calls: null, obsidian_days: null, sized_on: null }]);
	});
});
