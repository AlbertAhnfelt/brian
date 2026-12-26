import type { BrianSummary } from '@brian/shared';
import type { SyncSession } from '@brian/sync';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';
import { pluginInfo, ticketFor, ticketInfo } from '../src/sync/plugin';
import { Device, docOf, edit, pid } from './device';
import { addMember, call } from './helpers';
import { fakePostHog } from './posthog';
import { arrived, common, person, settled, sync, value } from './usage';

const account = exports.Account;
const phone = { 'X-Brian-Plugin': '0.2.5 phone' };
const obsidian = { ...common, app: 'Obsidian', plugin_version: '0.2.5', device: 'phone' };

async function open(token: string, headers: Record<string, string> = phone, brian: string | null = null) {
	const session = (await (await sync(token, headers)).json()) as SyncSession;
	return Device.open(session.brians.find((b) => b.id === brian)!.ticket);
}

async function createPage(device: Device, path: string, text: string) {
	const id = pid();
	const doc = docOf(text);
	const reply = await device.request({ t: 'create', id, path }, [Y.encodeStateAsUpdate(doc)]);
	return { id, doc, reply };
}

describe('what the plugin says about itself', () => {
	it('is a version and a kind of device, and nothing else', () => {
		expect(pluginInfo('0.2.5 phone')).toEqual({ version: '0.2.5', device: 'phone' });
		expect(pluginInfo('0.2.5')).toEqual({ version: '0.2.5', device: undefined });
		expect(pluginInfo('0.2.5 fridge')).toEqual({ version: '0.2.5', device: undefined });
		for (const said of [null, '', 'phone', '0.2', '0.2.5-beta', "0.2.5 Ann's phone", '0.2.5 phone 1', 'x 0.2.5 phone']) expect(pluginInfo(said)).toEqual({ version: null, device: undefined });
	});

	it('travels in the ticket, where code from before it finds the same name and secret', () => {
		for (const said of ['0.2.5 phone', '0.2.5', null]) {
			const ticket = ticketFor('b_1', pluginInfo(said), 'secret');
			expect(ticketInfo(ticket)).toEqual(pluginInfo(said));
			expect(ticket.slice(0, ticket.indexOf('.'))).toBe('b_1');
			expect(ticket.split('.').pop()).toBe('secret');
		}
	});

	it('is on the events, or "0.2.4 or older" when nothing was said', async () => {
		const [ann, bo] = [await person('ann', 'Obsidian'), await person('bo', 'Obsidian')];
		const posthog = fakePostHog();
		await sync(ann.token, phone);
		await sync(bo.token);
		await arrived(posthog, 'obsidian_active', 2);
		const active = (user: typeof ann) => posthog.events('obsidian_active').find((e) => e.distinct_id === user.user.analyticsId).properties;
		expect(active(ann)).toEqual(obsidian);
		expect(active(bo)).toEqual({ ...common, app: 'Obsidian', plugin_version: '0.2.4 or older' });
	});
});

describe('changes made in Obsidian', () => {
	it('are sent once, the next day it syncs, as a rough number over all brians', async () => {
		const ann = await person('ann', 'Obsidian');
		const acme = value(await account.createBrian(ann.user.id, 'acme', 'private')) as BrianSummary;
		const posthog = fakePostHog();
		const [own, shared] = [await open(ann.token), await open(ann.token, phone, acme.id)];
		for (let i = 0; i < 9; i++) await createPage(own, `p${i}.md`, 'x');
		await createPage(shared, 'a.md', 'x');
		await settled(posthog);
		expect(posthog.events('obsidian_edited')).toEqual([]);

		// As if all of that was yesterday.
		const yesterday = Date.now() - 86_400_000;
		const day = new Date(yesterday).toISOString().slice(0, 10);
		await env.DB.prepare('UPDATE users SET obsidian_active_on = ?1, obsidian_days = ?1 WHERE id = ?2').bind(day, ann.user.id).run();
		for (const name of [ann.user.id, acme.id]) await runInDurableObject(env.VAULT.getByName(name), (_v, state) => void state.storage.sql.exec('UPDATE history SET at = ?', yesterday));
		await Promise.all([sync(ann.token, phone), sync(ann.token, phone)]);
		await settled(posthog);
		expect(posthog.events('obsidian_edited').map((e) => e.properties)).toEqual([{ ...obsidian, changes: '10-49' }]);
		const days = await env.DB.prepare('SELECT obsidian_days AS days FROM users WHERE id = ?').bind(ann.user.id).first<string>('days');
		expect(days).toBe(`${new Date().toISOString().slice(0, 10)},${day}`);
	});
});

describe('a connection', () => {
	it('sends how long it lasted and how many devices there were when it ends, from the personal brian only', async () => {
		const ann = await person('ann', 'Obsidian');
		const acme = value(await account.createBrian(ann.user.id, 'acme', 'private')) as BrianSummary;
		const posthog = fakePostHog();
		const [one, two, shared] = [await open(ann.token), await open(ann.token), await open(ann.token, phone, acme.id)];
		await runInDurableObject(env.VAULT.getByName(ann.user.id), (_vault, state) => {
			for (const ws of state.getWebSockets()) ws.serializeAttachment({ ...ws.deserializeAttachment(), openedAt: Date.now() - 20 * 60_000 });
		});
		shared.ws.close(1000);
		one.ws.close(1000);
		await arrived(posthog, 'obsidian_connection_ended');
		two.ws.close(1000);
		await arrived(posthog, 'obsidian_connection_ended', 2);
		await settled(posthog);
		expect(posthog.events('obsidian_connection_ended').map((e) => [e.distinct_id, e.properties])).toEqual([
			[ann.user.analyticsId, { ...obsidian, minutes: '10-59', devices: '2' }],
			[ann.user.analyticsId, { ...obsidian, minutes: '10-59', devices: '1' }]
		]);
	});

	it('sends nothing when usage events were turned off while it was open', async () => {
		const ann = await person('ann', 'Obsidian');
		const device = await open(ann.token);
		await account.setAnalytics(ann.user.id, false);
		const posthog = fakePostHog();
		await device.request({ t: 'push', id: pid() }, [new Uint8Array([1])]);
		device.ws.close(1000);
		expect(await settled(posthog)).toEqual([]);
	});

	it('sends nothing for edits, however many', async () => {
		const ann = await person('ann', 'Obsidian');
		const device = await open(ann.token);
		const { id, doc } = await createPage(device, 'a.md', 'x');
		const posthog = fakePostHog();
		for (let i = 0; i < 20; i++) await device.request({ t: 'push', id }, [edit(doc, `x${i}`)]);
		expect(await settled(posthog)).toEqual([]);
	});
});

describe('sync that was refused', () => {
	it('sends why, once a minute, and never the message', async () => {
		const [ann, bo] = [await person('ann'), await person('bo', 'Obsidian')];
		const acme = value(await account.createBrian(ann.user.id, 'acme', 'private')) as BrianSummary;
		value(await addMember(ann.user.id, acme.id, bo.username, 'viewer'));
		const [own, shared] = [await open(bo.token), await open(bo.token, phone, acme.id)];
		const posthog = fakePostHog();
		for (let i = 0; i < 2; i++) await sync(bo.token, { ...phone, 'X-Brian-Layout': '' });
		await call(`/sync/socket?ticket=${bo.user.id}.0.2.5-phone.expired`, { headers: { Upgrade: 'websocket' } });
		expect((await createPage(shared, 'secret.md', 'x')).reply.header).toMatchObject({ code: 'read-only' });
		expect((await createPage(own, 'secret/', 'x')).reply.header).toMatchObject({ code: 'refused' });
		await own.request({ t: 'create', id: 'nope', path: 'secret.md' });
		// How devices catch up with each other: not trouble.
		expect((await own.request({ t: 'push', id: pid() }, [edit(docOf('x'), 'y')])).header).toMatchObject({ code: 'unknown' });
		await settled(posthog);
		const refused = posthog.events('sync_refused');
		expect(refused.map((e) => e.properties.reason).sort()).toEqual(['bad_request', 'bad_ticket', 'old_plugin', 'read_only', 'refused']);
		for (const { distinct_id, properties } of refused) {
			expect(properties).toEqual({ ...obsidian, reason: properties.reason });
			expect(distinct_id).toBe(bo.user.analyticsId);
		}
		expect(JSON.stringify(posthog.events())).not.toMatch(/secret|expired|acme/);
	});

	it('is also sent as a crash when nobody expected it', async () => {
		const ann = await person('ann', 'Obsidian');
		const device = await open(ann.token);
		const posthog = fakePostHog();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		await runInDurableObject(env.VAULT.getByName(ann.user.id), (_vault, state) => void state.storage.sql.exec('ALTER TABLE history RENAME TO diary_salary'));
		await createPage(device, 'salary.md', 'x');
		const [refused] = await arrived(posthog, 'sync_refused');
		expect(refused.properties).toEqual({ ...obsidian, reason: 'crashed' });
		const [crash] = await arrived(posthog, '$exception');
		expect(crash.properties).toMatchObject({ app: 'Obsidian', part: 'sync_message', $exception_list: [{ value: 'in sync_message' }] });
		expect(JSON.stringify(posthog.events())).not.toMatch(/diary|salary/);
		expect(logged.mock.calls.some(([entry]) => entry?.event === 'sync.request.failed')).toBe(true);
	});
});

describe("a brian's size", () => {
	it('says how many pages it has', async () => {
		const ann = await person('ann');
		await runInDurableObject(env.VAULT.getByName(ann.user.id), async (vault) => {
			for (let i = 0; i < 3; i++) vault.write(`p${i}.md`, 'x');
			await vault.alarm();
		});
		const { pages } = (await env.DB.prepare('SELECT pages FROM storage WHERE vault = ?').bind(ann.user.id).first<{ pages: number }>())!;
		expect(pages).toBe(3);
	});
});
