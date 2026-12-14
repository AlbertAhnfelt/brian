import { isAdmin, siteStats, weekOf } from '@brian/shared';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { signedInUser } from './helpers';

describe('isAdmin', () => {
	it('lets in only the listed usernames', () => {
		expect(isAdmin({ ADMINS: 'ann, Bo' }, 'bo')).toBe(true);
		expect(isAdmin({ ADMINS: 'ann, Bo' }, 'cy')).toBe(false);
		expect(isAdmin({ ADMINS: 'ann' }, null)).toBe(false);
	});

	it('lets nobody in when the list is missing or empty', () => {
		expect(isAdmin({}, 'ann')).toBe(false);
		expect(isAdmin({ ADMINS: ' , ' }, 'ann')).toBe(false);
	});
});

describe('weekOf', () => {
	it('gives the Monday of the week', () => {
		expect(weekOf(Date.UTC(2026, 11, 14) / 1000)).toBe('2026-12-14'); // a Monday
		expect(weekOf(Date.UTC(2026, 11, 20, 23) / 1000)).toBe('2026-12-14'); // the Sunday after
		expect(weekOf(Date.UTC(2026, 11, 13) / 1000)).toBe('2026-12-07');
	});
});

describe('siteStats', () => {
	it('counts users, signups, sign-ins and activity', async () => {
		const before = await siteStats(env.DB);
		const { user } = await signedInUser('stats-a@example.com');
		await signedInUser('stats-b@example.com', null);
		await env.DB.prepare('INSERT INTO storage (vault, owner, bytes, updated_at) VALUES (?, ?, 1234, ?)').bind(user.id, user.id, Date.now()).run();

		const after = await siteStats(env.DB);
		expect(after.users.total - before.users.total).toBe(2);
		expect(after.users.withUsername - before.users.withUsername).toBe(1);
		expect(after.users.new24h - before.users.new24h).toBe(2);
		expect(after.active.day - before.active.day).toBe(1);
		expect(after.websiteSessions - before.websiteSessions).toBe(2);
		expect(after.storageBytes - before.storageBytes).toBe(1234);
		expect(after.signupsByWeek).toHaveLength(12);
		expect(after.signupsByWeek.at(-1)!.count - before.signupsByWeek.at(-1)!.count).toBe(2);
		expect(after.recent[0].username).toBeNull();
		expect(after.recent[1].username).toBe(user.username);
		expect(after.providers.find((p) => p.provider === 'github')!.count).toBeGreaterThanOrEqual(2);
	});
});
