import { createSession, getSessionUser } from '@brian/shared';
import { createScheduledController, runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { signedInUser } from './helpers';
import { fakePostHog } from './posthog';

/** Runs the daily cron. */
const cron = () => worker.scheduled(createScheduledController(), env as unknown as Env);

const waiting = async () => (await env.DB.prepare('SELECT * FROM analytics_deletions').all()).results;
const idOf = (userId: string) => env.DB.prepare('SELECT analytics_id FROM users WHERE id = ?').bind(userId).first<string>('analytics_id');

describe('the switch on the account page', () => {
	it('starts with a random ID of its own for each user, unrelated to the user ID', async () => {
		const ann = (await signedInUser('ids-ann@example.com')).user;
		const bo = (await signedInUser('ids-bo@example.com')).user;
		expect(ann.analyticsId).toMatch(/^a_[0-9a-f]{32}$/);
		expect(ann.analyticsId).toBe(await idOf(ann.id));
		expect(ann.analyticsId).not.toBe(bo.analyticsId);
		expect(ann.analyticsId).not.toContain(ann.id.replaceAll('-', ''));
	});

	it('is on from the start', async () => {
		const { user } = await signedInUser('switch-on@example.com');
		expect(await exports.Account.analytics(user.id)).toBe(true);
	});

	it('forgets the random ID when turned off, and makes a new one when turned on again', async () => {
		const { user } = await signedInUser('switch@example.com');
		const token = await createSession(env.DB, user.id);
		await exports.Account.setAnalytics(user.id, false);
		expect(await exports.Account.analytics(user.id)).toBe(false);
		expect((await getSessionUser(env.DB, token))!.analyticsId).toBeNull();
		expect(await waiting()).toContainEqual({ analytics_id: user.analyticsId });
		await exports.Account.setAnalytics(user.id, false); // Twice is fine.

		await exports.Account.setAnalytics(user.id, true);
		const fresh = await idOf(user.id);
		expect(fresh).toMatch(/^a_/);
		expect(fresh).not.toBe(user.analyticsId);
		await exports.Account.setAnalytics(user.id, true);
		expect(await idOf(user.id)).toBe(fresh);
	});
});

describe('deleting people from PostHog', () => {
	it('deletes the person and their events after an account is deleted, once', async () => {
		const { deletions } = fakePostHog(() => Response.json({}, { status: 202 }));
		await env.DB.prepare('DELETE FROM analytics_deletions').run();
		const { user } = await signedInUser('delete-me@example.com');
		await exports.Account.deleteAccount(user.id);
		// The list holds the random ID and nothing else.
		expect(await waiting()).toEqual([{ analytics_id: user.analyticsId }]);
		expect(deletions()).toEqual([]);

		await cron();
		expect(deletions()).toHaveLength(1);
		const [request] = deletions();
		expect(request.url).toBe('https://eu.posthog.com/api/projects/42/persons/bulk_delete/');
		expect(request.headers.authorization).toBe('Bearer phx_test');
		expect(request.body).toEqual({ distinct_ids: [user.analyticsId], delete_events: true });
		expect(await waiting()).toEqual([]);
		await cron();
		expect(deletions()).toHaveLength(1);
	});

	it('keeps them on the list until PostHog accepts, and logs the failure without the ID', async () => {
		const answers = [() => Promise.reject(new Error('down')), () => new Response('', { status: 401 }), () => new Response('', { status: 202 })];
		const { deletions } = fakePostHog((url) => (url.includes('/persons/') ? answers.shift()!() : new Response()));
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		await env.DB.prepare('DELETE FROM analytics_deletions').run();
		const { user } = await signedInUser('retry@example.com');
		await exports.Account.deleteAccount(user.id);

		await cron();
		await cron();
		expect(await waiting()).toEqual([{ analytics_id: user.analyticsId }]);
		const failures = logged.mock.calls.map(([entry]) => entry).filter((e) => e?.event === 'analytics.deletion_failed');
		expect(failures.map((e) => e.reason)).toEqual(['down', 'HTTP 401']);
		for (const secret of [user.analyticsId!, user.id, 'retry@example.com', 'phx_test']) expect(JSON.stringify(failures)).not.toContain(secret);

		await cron();
		expect(deletions()).toHaveLength(3);
		expect(await waiting()).toEqual([]);
	});

	it('still runs when erasing old brians fails', async () => {
		const { deletions } = fakePostHog();
		await env.DB.prepare('DELETE FROM analytics_deletions').run();
		await env.DB.prepare("INSERT INTO analytics_deletions VALUES ('a_1')").run();
		const DB = { prepare: (sql: string) => { if (sql.includes('FROM brians')) throw new Error('storage down'); return env.DB.prepare(sql); } };
		await expect(worker.scheduled(createScheduledController(), { ...env, DB } as unknown as Env)).rejects.toThrow('storage down');
		expect(deletions()).toHaveLength(1);
	});

	it('waits, without a request, while the private key is missing', async () => {
		const { deletions } = fakePostHog();
		const logged = vi.spyOn(console, 'warn').mockImplementation(() => {});
		delete env.POSTHOG_PRIVATE_KEY;
		await env.DB.prepare('DELETE FROM analytics_deletions').run();
		const { user } = await signedInUser('no-key@example.com');
		await exports.Account.setAnalytics(user.id, false);
		await cron();
		expect(deletions()).toEqual([]);
		expect(await waiting()).toEqual([{ analytics_id: user.analyticsId }]);
		expect(logged).toHaveBeenCalledWith(expect.objectContaining({ event: 'analytics.deletion_not_configured', people: 1 }));
	});
});

describe('migration 0010', () => {
	/** Runs the migrations up to it, `before`, then the migration itself, in a database without them. */
	const migrated = async (name: string, before: string[], after: string[]) =>
		runInDurableObject(env.VAULT.getByName(name), (_vault, state) => {
			const { sql } = state.storage;
			const at = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith('0010'));
			for (const query of env.TEST_MIGRATIONS.slice(0, at).flatMap((m) => m.queries)) sql.exec(query);
			for (const query of before) sql.exec(query);
			for (const query of env.TEST_MIGRATIONS[at].queries) sql.exec(query);
			for (const query of after) sql.exec(query);
			return [...sql.exec('SELECT id, analytics, analytics_id, agent_page_saved, obsidian_synced FROM users ORDER BY id')];
		});
	/** How the code in production before the migration creates a user. */
	const oldSignUp = (id: string) => `INSERT INTO users (id, email, name) VALUES ('${id}', '${id}@example.com', NULL)`;

	it('gives existing users their own ID, on by default, and no firsts; the old code still works', async () => {
		const rows = await migrated('migration', [oldSignUp('a'), oldSignUp('b')], [oldSignUp('c')]);
		expect(rows).toEqual([
			{ id: 'a', analytics: 1, analytics_id: expect.stringMatching(/^a_[0-9a-f]{32}$/), agent_page_saved: 1, obsidian_synced: 1 },
			{ id: 'b', analytics: 1, analytics_id: expect.stringMatching(/^a_[0-9a-f]{32}$/), agent_page_saved: 1, obsidian_synced: 1 },
			{ id: 'c', analytics: 1, analytics_id: null, agent_page_saved: 0, obsidian_synced: 0 }
		]);
		expect(rows[0].analytics_id).not.toBe(rows[1].analytics_id);
	});

	it('the cron gives users created by the old code an ID, without firsts, and leaves everyone else', async () => {
		await env.DB.prepare(oldSignUp('gap')).run();
		const off = (await signedInUser('backfill-off@example.com')).user;
		await exports.Account.setAnalytics(off.id, false);
		const on = (await signedInUser('backfill-on@example.com')).user;
		await cron();
		const row = (id: string) => env.DB.prepare('SELECT analytics_id, agent_page_saved, obsidian_synced FROM users WHERE id = ?').bind(id).first();
		expect(await row('gap')).toEqual({ analytics_id: expect.stringMatching(/^a_/), agent_page_saved: 1, obsidian_synced: 1 });
		expect(await row(off.id)).toMatchObject({ analytics_id: null });
		expect(await row(on.id)).toEqual({ analytics_id: on.analyticsId, agent_page_saved: 0, obsidian_synced: 0 });
	});
});
