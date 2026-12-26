import { BrianSync, decodeFrame, type Connect, type LocalFiles, type PageRecord, type SyncSession, type SyncStore, type Tombstone } from '@brian/sync';
import { LIMITS, type BrianSummary, type Outcome } from '@brian/shared';
import { env, exports } from 'cloudflare:workers';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { addMember, call, connect as oauthConnect, legacy, signedInUser, tool } from './helpers';

/** A device's files, in memory. `typing` marks files someone is typing in. */
class Files implements LocalFiles {
	files = new Map<string, string>();
	typing = new Set<string>();
	/** When each file last changed; files set directly in a test count as changed now. */
	mtimes = new Map<string, number>();
	/** Like Obsidian's "rename" event, which also fires for renames the engine makes itself. */
	onRename: ((from: string, to: string) => void) | null = null;
	async list() {
		return [...this.files.keys()];
	}
	async read(path: string) {
		return this.files.get(path) ?? null;
	}
	async write(path: string, text: string) {
		this.files.set(path, text);
		this.mtimes.set(path, Date.now());
	}
	async rename(from: string, to: string) {
		const text = this.files.get(from);
		if (text === undefined) return;
		this.files.delete(from);
		this.files.set(to, text);
		this.mtimes.set(to, this.mtimes.get(from) ?? Date.now());
		this.mtimes.delete(from);
		this.onRename?.(from, to);
	}
	async remove(path: string) {
		this.files.delete(path);
		this.mtimes.delete(path);
	}
	busy(path: string) {
		return this.typing.has(path);
	}
	async modified(path: string) {
		return this.files.has(path) ? (this.mtimes.get(path) ?? Date.now()) : null;
	}
}

class Store implements SyncStore {
	cursor = 0;
	client: number | undefined;
	pages = new Map<string, PageRecord>();
	tombstones = new Map<string, Tombstone>();
	async load() {
		return { cursor: this.cursor, pages: [...this.pages.values()], tombstones: [...this.tombstones.values()], client: this.client };
	}
	async setClient(client: number) {
		this.client = client;
	}
	async putPage(page: PageRecord) {
		this.pages.set(page.id, structuredClone(page));
	}
	async deletePage(id: string) {
		this.pages.delete(id);
	}
	async putTombstone(t: Tombstone) {
		this.tombstones.set(t.id, t);
	}
	async deleteTombstone(id: string) {
		this.tombstones.delete(id);
	}
	async setCursor(cursor: number) {
		this.cursor = cursor;
	}
}

/** Connects like the plugin will: fetch a ticket with the OAuth token, then open the socket. */
function connector(token: string, brian: string | null = null): Connect {
	return async ({ message, close }) => {
		const session = (await (await call('/mcp/sync', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Brian-Layout': 'subbrians' } })).json()) as SyncSession;
		const { ticket } = session.brians.find((b) => b.id === brian)!;
		const response = await call(`/sync/socket?ticket=${ticket}`, { headers: { Upgrade: 'websocket' } });
		const ws = response.webSocket;
		if (!ws) throw new Error(`Could not connect: ${response.status}`);
		ws.accept();
		let queue = Promise.resolve();
		ws.addEventListener('message', (event) => {
			const data = event.data as ArrayBuffer | Blob;
			queue = queue.then(async () => message(new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data)));
		});
		ws.addEventListener('close', (event) => close(event.code));
		return { send: (frame) => ws.send(frame), close: () => ws.close() };
	};
}

/** A device: its files, its saved state, and (while running) its engine. */
/** A device's files, minus the root BRIAN.md that Brian writes into every Brian. */
const notes = (device: Device) => [...device.files.files.keys()].filter((path) => path !== 'BRIAN.md').sort();

class Device {
	files = new Files();
	store = new Store();
	engine: BrianSync | null = null;
	retry = [50];
	/** Kept outside the store, like the plugin's settings: survives `store` being replaced. */
	syncedAt: number | null = null;
	/** What the engine logged, by event name. */
	events: string[] = [];
	/** Wraps the connector, e.g. to hold back frames. */
	wrap = (connect: Connect): Connect => connect;
	constructor(
		private token: string,
		private readOnly = false,
		private brian: string | null = null
	) {}
	async start() {
		this.engine = new BrianSync({
			files: this.files,
			store: this.store,
			connect: this.wrap(connector(this.token, this.brian)),
			readOnly: this.readOnly,
			retryDelays: this.retry,
			busyRetryMs: 20,
			syncedAt: this.syncedAt,
			onSynced: (at) => (this.syncedAt = at),
			clockSkewMs: 0,
			log: (_level, event) => this.events.push(event)
		});
		const engine = this.engine;
		// Not awaited, as in the plugin: the event fires while the engine is still mid-step.
		this.files.onRename = (from, to) => void engine.fileRenamed(from, to);
		await this.engine.start();
	}
	async stop() {
		this.files.onRename = null;
		await this.engine?.stop();
		this.engine = null;
	}
	/** Saves a file as Obsidian would, and tells the engine. */
	async save(path: string, text: string) {
		this.files.files.set(path, text);
		this.files.mtimes.set(path, Date.now());
		await this.engine?.fileChanged(path);
	}
}

/** Lets every device finish syncing: connected, nothing queued, nothing in flight. */
async function quiet(...devices: Device[]) {
	for (let round = 0; round < 40; round++) {
		await new Promise((r) => setTimeout(r, 25));
		await Promise.all(devices.map((d) => d.engine?.idle()));
		if (devices.every((d) => !d.engine || d.engine.status().state === 'synced') && round > 4) {
			await new Promise((r) => setTimeout(r, 25));
			await Promise.all(devices.map((d) => d.engine?.idle()));
			return;
		}
	}
	throw new Error(`Never settled: ${devices.map((d) => d.engine?.status().state).join(', ')}`);
}

async function user(name: string) {
	const { jar } = await signedInUser(`${name}-${crypto.randomUUID().slice(0, 6)}@example.com`);
	return oauthConnect(jar);
}

const read = async (token: string, path: string) => (await tool(token, 'read_page', { path })).text.split('\n\n').slice(1).join('\n\n');

describe('the sync engine, with devices against the real server', () => {
	it('brings a new file on one device to the other and to MCP', async () => {
		const token = await user('ann');
		const [laptop, phone] = [new Device(token), new Device(token)];
		await laptop.start();
		await phone.start();
		await quiet(laptop, phone);
		await laptop.save('notes/idea.md', 'a thought');
		await quiet(laptop, phone);
		expect(phone.files.files.get('notes/idea.md')).toBe('a thought');
		expect(await read(token, 'notes/idea.md')).toBe('a thought');
	});

	it('writes agent edits into files', async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('todo.md', '- milk\n');
		await quiet(laptop);
		await tool(token, 'edit_page', { path: 'todo.md', old_string: '- milk\n', new_string: '- milk\n- eggs\n' });
		await quiet(laptop);
		expect(laptop.files.files.get('todo.md')).toBe('- milk\n- eggs\n');
	});

	it('merges edits made offline on two devices, keeping both', async () => {
		const token = await user('ann');
		const [a, b] = [new Device(token), new Device(token)];
		await a.start();
		await b.start();
		await a.save('plan.md', 'first line\nsecond line\n');
		await quiet(a, b);
		await a.stop();
		await b.stop();
		a.files.files.set('plan.md', 'FIRST line\nsecond line\n');
		b.files.files.set('plan.md', 'first line\nsecond line, from b\n');
		await a.start();
		await b.start();
		await quiet(a, b);
		await quiet(a, b);
		const merged = 'FIRST line\nsecond line, from b\n';
		expect(a.files.files.get('plan.md')).toBe(merged);
		expect(b.files.files.get('plan.md')).toBe(merged);
		expect(await read(token, 'plan.md')).toBe(merged);
	});

	it('holds a remote change back while someone types, then merges both', async () => {
		const token = await user('ann');
		const [a, b] = [new Device(token), new Device(token)];
		await a.start();
		await b.start();
		await a.save('note.md', 'hello world');
		await quiet(a, b);
		b.files.typing.add('note.md');
		b.files.files.set('note.md', 'hello world, typing'); // Unsaved typing on b.
		await a.save('note.md', 'HELLO world');
		await quiet(a, b);
		expect(b.files.files.get('note.md')).toBe('hello world, typing'); // Not overwritten mid-typing.
		b.files.typing.delete('note.md');
		await b.engine!.fileChanged('note.md');
		await quiet(a, b);
		expect(b.files.files.get('note.md')).toBe('HELLO world, typing');
		expect(a.files.files.get('note.md')).toBe('HELLO world, typing');
	});

	it('syncs renames and deletes', async () => {
		const token = await user('ann');
		const [a, b] = [new Device(token), new Device(token)];
		await a.start();
		await b.start();
		await a.save('old.md', 'x');
		await quiet(a, b);
		a.files.files.delete('old.md');
		a.files.files.set('new.md', 'x');
		await a.engine!.fileRenamed('old.md', 'new.md');
		await quiet(a, b);
		expect(notes(b)).toEqual(['new.md']);
		a.files.files.delete('new.md');
		await a.engine!.fileDeleted('new.md');
		await quiet(a, b);
		expect(notes(b)).toEqual([]);
		expect((await tool(token, 'list', { prefix: '' })).text).toBe('BRIAN.md');
	});

	it('syncs folder renames and folder deletes', async () => {
		const token = await user('ann');
		const [a, b] = [new Device(token), new Device(token)];
		await a.start();
		await b.start();
		await a.save('proj/one.md', '1');
		await a.save('proj/deep/two.md', '2');
		await quiet(a, b);
		for (const [from, to] of [['proj/one.md', 'work/one.md'], ['proj/deep/two.md', 'work/deep/two.md']]) {
			a.files.files.set(to, a.files.files.get(from)!);
			a.files.files.delete(from);
		}
		await a.engine!.folderRenamed('proj', 'work');
		await quiet(a, b);
		expect(notes(b)).toEqual(['work/deep/two.md', 'work/one.md']);
		for (const path of notes(a)) a.files.files.delete(path);
		await a.engine!.folderDeleted('work/');
		await quiet(a, b);
		expect(notes(b)).toEqual([]);
	});

	it('keeps a page one device deleted while another edited it', async () => {
		const token = await user('ann');
		const [a, b] = [new Device(token), new Device(token)];
		await a.start();
		await b.start();
		await a.save('shared.md', 'v1');
		await quiet(a, b);
		await a.stop();
		a.files.files.delete('shared.md'); // Deleted while a was offline.
		await b.save('shared.md', 'v2 from b');
		await quiet(b);
		await a.start();
		await quiet(a, b);
		expect(a.files.files.get('shared.md')).toBe('v2 from b');
		expect(b.files.files.get('shared.md')).toBe('v2 from b');
		expect(await read(token, 'shared.md')).toBe('v2 from b');
	});

	it('installs into a vault with notes: same text is adopted, different text merged into one page', async () => {
		const token = await user('ann');
		await tool(token, 'write_page', { path: 'same.md', content: 'identical' });
		await tool(token, 'write_page', { path: 'differ.md', content: 'shared line\nserver line\n' });
		const fresh = new Device(token);
		fresh.files.files.set('same.md', 'identical');
		fresh.files.files.set('differ.md', 'shared line\nlocal line\n');
		fresh.files.files.set('only-local.md', 'mine');
		await fresh.start();
		await quiet(fresh);
		await quiet(fresh);
		expect(Object.fromEntries(fresh.files.files)).toMatchObject({
			'same.md': 'identical',
			'differ.md': 'shared line\nserver line\nlocal line\n',
			'only-local.md': 'mine'
		});
		expect(await read(token, 'differ.md')).toBe('shared line\nserver line\nlocal line\n');
		const listed = (await tool(token, 'list', { prefix: '' })).text.split('\n').filter((l) => l.endsWith('.md') && l !== 'BRIAN.md').sort();
		expect(listed).toEqual(['differ.md', 'only-local.md', 'same.md']);
	});

	describe('after losing what the device knew (a new store)', () => {
		/** A device that synced `page.md`, then stopped and lost its store, as signing out used to do. */
		async function forgetful(text: string) {
			const token = await user('ann');
			const device = new Device(token);
			await device.start();
			await device.save('page.md', text);
			await quiet(device);
			await device.stop();
			device.store = new Store();
			expect(device.syncedAt).not.toBeNull();
			// So that an edit on the server after this lands after syncedAt, even on a coarse clock.
			await new Promise((r) => setTimeout(r, 50));
			return { token, device };
		}
		const listed = async (token: string) => (await tool(token, 'list', { prefix: '' })).text.split('\n').filter((l) => l.endsWith('.md') && l !== 'BRIAN.md');

		it("keeps the device's edit when only the device changed the page", async () => {
			const { token, device } = await forgetful('first\n');
			device.files.files.set('page.md', 'first\nedited offline\n');
			device.files.mtimes.set('page.md', device.syncedAt! + 1000);
			await device.start();
			await quiet(device);
			await quiet(device);
			expect(device.events).toContain('conflict.device_wins');
			expect(device.files.files.get('page.md')).toBe('first\nedited offline\n');
			expect(await read(token, 'page.md')).toBe('first\nedited offline\n');
			expect(await listed(token)).toEqual(['page.md']);
		});

		it("takes Brian's version when only Brian changed the page", async () => {
			const { token, device } = await forgetful('first\n');
			expect((await tool(token, 'edit_page', { path: 'page.md', old_string: 'first\n', new_string: 'rewritten by an agent\n' })).isError).toBe(false);
			await device.start();
			await quiet(device);
			await quiet(device);
			expect(device.events).toContain('conflict.brian_wins');
			expect(device.files.files.get('page.md')).toBe('rewritten by an agent\n');
			expect(await read(token, 'page.md')).toBe('rewritten by an agent\n');
			expect(notes(device)).toEqual(['page.md']);
		});

		it('merges when both changed, keeping every line of both', async () => {
			const { token, device } = await forgetful('top\nbottom\n');
			expect((await tool(token, 'edit_page', { path: 'page.md', old_string: 'top\n', new_string: 'top\nfrom an agent\n' })).isError).toBe(false);
			device.files.files.set('page.md', 'top\nbottom\nfrom the device\n');
			device.files.mtimes.set('page.md', device.syncedAt! + 1000);
			await device.start();
			await quiet(device);
			await quiet(device);
			expect(device.events).toContain('conflict.merged');
			const merged = 'top\nfrom an agent\nbottom\nfrom the device\n';
			expect(device.files.files.get('page.md')).toBe(merged);
			expect(await read(token, 'page.md')).toBe(merged);
			expect(notes(device)).toEqual(['page.md']);
		});
	});

	it('merges edits made while signed out into the same page, when the device kept its state', async () => {
		const token = await user('ann');
		const device = new Device(token);
		await device.start();
		await device.save('todo.md', '- milk\n- bread\n');
		await quiet(device);
		await device.stop();
		device.files.files.set('todo.md', '- milk\n- bread\n- eggs\n');
		expect((await tool(token, 'edit_page', { path: 'todo.md', old_string: '- milk\n', new_string: '- oat milk\n' })).isError).toBe(false);
		await device.start();
		await quiet(device);
		await quiet(device);
		expect(device.files.files.get('todo.md')).toBe('- oat milk\n- bread\n- eggs\n');
		expect(await read(token, 'todo.md')).toBe('- oat milk\n- bread\n- eggs\n');
		expect(notes(device)).toEqual(['todo.md']);
	});

	it('merges two offline creates with the same path into one page everywhere', async () => {
		const token = await user('ann');
		const [a, b] = [new Device(token), new Device(token)];
		await a.start();
		await b.start();
		await quiet(a, b);
		await a.stop();
		await b.stop();
		a.files.files.set('idea.md', 'from a');
		b.files.files.set('idea.md', 'from b');
		await a.start();
		await quiet(a);
		await b.start();
		await quiet(a, b);
		await quiet(a, b);
		const expected = { 'idea.md': 'from a\nfrom b' };
		for (const device of [a, b]) expect(Object.fromEntries(notes(device).map((path) => [path, device.files.files.get(path)]))).toEqual(expected);
	});

	it("doesn't take its own renames for the user's when a catch-up moves a page and puts another at its name", async () => {
		const token = await user('ann');
		const [a, b] = [new Device(token), new Device(token)];
		await a.start();
		await b.start();
		const names = ['TODO', 'Results', 'Decisions'];
		for (const name of names) await a.save(`fs/${name}.md`, `old ${name}`);
		await quiet(a, b);
		await a.stop();
		// While a is offline, b renames each page aside and starts a new one under its name.
		for (const name of names) await b.files.rename(`fs/${name}.md`, `fs/${name} 2.md`);
		for (const name of names) await b.save(`fs/${name}.md`, `new ${name}`);
		await quiet(b);
		await a.start();
		await quiet(a, b);
		await quiet(a, b);
		const expected = Object.fromEntries(names.flatMap((name) => [[`fs/${name} 2.md`, `old ${name}`], [`fs/${name}.md`, `new ${name}`]]));
		for (const device of [a, b]) expect(Object.fromEntries(notes(device).map((path) => [path, device.files.files.get(path)]))).toEqual(expected);
		const listed = (await tool(token, 'list', { prefix: 'fs/' })).text.split('\n').sort();
		expect(listed).toEqual(Object.keys(expected).sort());
	});
});

describe('hardening', () => {
	it('syncs a page the server refused once it is renamed to a name it accepts', async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('what?.md', 'x');
		await quiet(laptop);
		expect(laptop.engine!.status().problems.map((p) => p.path)).toEqual(['what?.md']);
		laptop.files.files.delete('what?.md');
		laptop.files.files.set('what-.md', 'x');
		await laptop.engine!.fileRenamed('what?.md', 'what-.md');
		await quiet(laptop);
		expect(laptop.engine!.status().problems).toEqual([]);
		expect(await read(token, 'what-.md')).toBe('x');
	});

	it('keeps changes while the Brian is full, and sends them once there is room', async () => {
		const { user: owner, jar } = await signedInUser(`full-${crypto.randomUUID().slice(0, 6)}@example.com`);
		const token = await oauthConnect(jar);
		const vault = env.VAULT.getByName(owner.id);
		await vault.setOthers(LIMITS.storageBytesPerUser);
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('a.md', 'waiting');
		await quiet(laptop);
		expect(laptop.engine!.status().full).toMatch(/full/);
		expect(laptop.engine!.status().problems).toEqual([]);
		await vault.setOthers(0);
		await laptop.save('b.md', 'next');
		await quiet(laptop);
		expect(laptop.engine!.status().full).toBeNull();
		expect(await read(token, 'a.md')).toBe('waiting');
		expect(await read(token, 'b.md')).toBe('next');
		await laptop.stop();
	});

	it('keeps one Yjs client per device across restarts, so pages do not grow with every launch', async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		for (let run = 0; run < 3; run++) {
			await laptop.start();
			await laptop.save('a.md', `run ${run}`);
			await quiet(laptop);
			await laptop.stop();
		}
		const [record] = [...laptop.store.pages.values()];
		expect(Y.decodeStateVector(Y.encodeStateVectorFromUpdate(record.state)).size).toBe(1);
	});

	it("gives agents' edits one Yjs client, not a new one per edit", async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('a.md', 'one\n');
		await quiet(laptop);
		for (const word of ['two', 'three', 'four']) {
			expect((await tool(token, 'edit_page', { path: 'a.md', old_string: '\n', new_string: ` ${word}\n` })).isError).toBe(false);
		}
		await quiet(laptop);
		expect(laptop.files.files.get('a.md')).toBe('one two three four\n');
		const [record] = [...laptop.store.pages.values()].filter((p) => p.path === 'a.md');
		expect(Y.decodeStateVector(Y.encodeStateVectorFromUpdate(record.state)).size).toBe(2); // The laptop and Brian.
	});

	it('compares everything when the server is behind the device, and loses nothing', async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('a.md', 'kept');
		await quiet(laptop);
		await laptop.stop();
		laptop.store.cursor = 1_000_000; // As if the brian had been reset since.
		await laptop.start();
		await quiet(laptop);
		expect(laptop.store.cursor).toBeLessThan(1_000_000);
		expect(laptop.files.files.get('a.md')).toBe('kept');
		await tool(token, 'write_page', { path: 'b.md', content: 'new' });
		await quiet(laptop);
		expect(laptop.files.files.get('b.md')).toBe('new');
	});

	it('syncs at once when asked, instead of waiting to reconnect', async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		laptop.retry = [60_000];
		await laptop.start();
		await quiet(laptop);
		await tool(token, 'write_page', { path: 'c.md', content: 'now' });
		await laptop.engine!.syncNow();
		expect(laptop.files.files.get('c.md')).toBe('now');
	});
});

describe('stopping', () => {
	it('ignores frames that reach an engine after it stopped, so its next run is the only one writing', async () => {
		const token = await user('ann');
		const [a, b] = [new Device(token), new Device(token)];
		// Hold back the changes the server sends a's first engine, to hand them over once that engine
		// has stopped (a socket can still deliver frames after it was closed). Replies go through.
		const held: Uint8Array[] = [];
		let deliver: ((frame: Uint8Array) => void) | null = null;
		a.wrap = (connect) => (handlers) => {
			deliver ??= handlers.message;
			return connect({ ...handlers, message: (frame) => {
					if (handlers.message === deliver && decodeFrame(frame).header.t === 'page') held.push(frame);
					else handlers.message(frame);
				}
			});
		};
		await a.start();
		await b.start();
		await a.save('note.md', 'one\n');
		await quiet(a, b);
		await b.save('note.md', 'one\ntwo from b\n');
		await quiet(a, b);
		expect(held.length).toBeGreaterThan(0);
		await a.stop();
		a.files.files.set('note.md', 'zero from a\none\n'); // Edited while a was closed.
		await a.start();
		await quiet(a, b);
		for (const frame of held) deliver!(frame); // Too late: the first engine has stopped.
		await quiet(a, b);
		await b.save('note.md', b.files.files.get('note.md') + 'three from b\n');
		await quiet(a, b);
		const final = await read(token, 'note.md');
		expect(final).toBe('zero from a\none\ntwo from b\nthree from b\n');
		expect(a.files.files.get('note.md')).toBe(final);
		expect(b.files.files.get('note.md')).toBe(final);
	});
});

/**
 * The garbled albert-mattis BRIAN.md (2026-12-15): a file already held an agent's edit while the
 * device's document didn't, so the device took that edit for its own and sent it again. Yjs kept
 * both copies, letter by letter: "alberalbertaahnfnfelt".
 */
describe('a file that already holds a change from Brian', () => {
	const etag = async (token: string, path: string) => /^etag: (\S+)/m.exec((await tool(token, 'read_page', { path })).text)![1];
	const before = 'Shared context for albert and mattis.\nOne folder per project.\n';
	const after = 'Shared context for albertahnfelt and mattis (the project group).\nOne folder per project: Time Series Analysis, Financial Statistics.\n';

	it("doesn't send it again when the saved state fell behind the file (the app closed mid-write)", async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('guide.md', before);
		await quiet(laptop);
		const behind = structuredClone(laptop.store.pages);
		expect((await tool(token, 'write_page', { path: 'guide.md', content: after, expected_etag: await etag(token, 'guide.md') })).isError).toBe(false);
		await quiet(laptop);
		expect(laptop.files.files.get('guide.md')).toBe(after);
		await laptop.stop();
		laptop.store.pages = behind; // The file was written; saving the page's state never landed.
		await laptop.start();
		await quiet(laptop);
		await quiet(laptop);
		expect(await read(token, 'guide.md')).toBe(after);
		expect(laptop.files.files.get('guide.md')).toBe(after);
		expect(laptop.events).toContain('merge.already_on_disk');
	});

	it("doesn't send it again when something else wrote it to the file first", async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		const held: Uint8Array[] = [];
		let deliver: ((frame: Uint8Array) => void) | null = null;
		let holding = false;
		laptop.wrap = (connect) => (handlers) => {
			deliver = handlers.message;
			return connect({ ...handlers, message: (frame) => {
					if (holding && decodeFrame(frame).header.t === 'page') held.push(frame);
					else handlers.message(frame);
				}
			});
		};
		await laptop.start();
		await laptop.save('guide.md', before);
		await quiet(laptop);
		holding = true;
		expect((await tool(token, 'write_page', { path: 'guide.md', content: after, expected_etag: await etag(token, 'guide.md') })).isError).toBe(false);
		await quiet(laptop);
		expect(held.length).toBe(1);
		// Another writer (a second engine for the same folder, say) put Brian's text in the file first.
		laptop.files.files.set('guide.md', after);
		holding = false;
		deliver!(held[0]);
		await quiet(laptop);
		await quiet(laptop);
		expect(await read(token, 'guide.md')).toBe(after);
		expect(laptop.files.files.get('guide.md')).toBe(after);
	});

	it("keeps the user's own edit, once, when the file has Brian's change and theirs", async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('guide.md', before);
		await quiet(laptop);
		const behind = structuredClone(laptop.store.pages);
		expect((await tool(token, 'write_page', { path: 'guide.md', content: after, expected_etag: await etag(token, 'guide.md') })).isError).toBe(false);
		await quiet(laptop);
		await laptop.stop();
		laptop.store.pages = behind;
		laptop.files.files.set('guide.md', `${after}My own line.\n`); // Edited while the app was closed.
		await laptop.start();
		await quiet(laptop);
		await quiet(laptop);
		expect(await read(token, 'guide.md')).toBe(`${after}My own line.\n`);
		expect(laptop.files.files.get('guide.md')).toBe(`${after}My own line.\n`);
	});

	it('keeps a later change from Brian that the file never got', async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('guide.md', before);
		await quiet(laptop);
		const behind = structuredClone(laptop.store.pages);
		expect((await tool(token, 'write_page', { path: 'guide.md', content: after, expected_etag: await etag(token, 'guide.md') })).isError).toBe(false);
		await quiet(laptop);
		await laptop.stop();
		laptop.store.pages = behind; // The file has the first change; the saved state has neither.
		// A second, smaller change while the app is closed: it must not be taken back.
		expect((await tool(token, 'edit_page', { path: 'guide.md', old_string: 'Shared context', new_string: 'Shared notes' })).isError).toBe(false);
		await laptop.start();
		await quiet(laptop);
		await quiet(laptop);
		const both = after.replace('Shared context', 'Shared notes');
		expect(await read(token, 'guide.md')).toBe(both);
		expect(laptop.files.files.get('guide.md')).toBe(both);
	});

	it("keeps the user's line and a later, larger change from Brian that the file never got", async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('guide.md', `Intro.\n\n${before}`);
		await quiet(laptop);
		const behind = structuredClone(laptop.store.pages);
		expect((await tool(token, 'edit_page', { path: 'guide.md', old_string: 'albert and', new_string: 'albertahnfelt and' })).isError).toBe(false);
		await quiet(laptop);
		await laptop.stop();
		laptop.store.pages = behind;
		laptop.files.files.set('guide.md', `${laptop.files.files.get('guide.md')}My own line.\n`);
		const later = 'Intro, rewritten by an agent at much greater length than the first change.';
		expect((await tool(token, 'edit_page', { path: 'guide.md', old_string: 'Intro.', new_string: later })).isError).toBe(false);
		await laptop.start();
		await quiet(laptop);
		await quiet(laptop);
		const all = `${later}\n\n${before.replace('albert and', 'albertahnfelt and')}My own line.\n`;
		expect(await read(token, 'guide.md')).toBe(all);
		expect(laptop.files.files.get('guide.md')).toBe(all);
	});

	it('still merges a real offline edit with a change from Brian made meanwhile', async () => {
		const token = await user('ann');
		const laptop = new Device(token);
		await laptop.start();
		await laptop.save('plan.md', 'top\nmiddle\nbottom\n');
		await quiet(laptop);
		await laptop.stop();
		expect((await tool(token, 'edit_page', { path: 'plan.md', old_string: 'top\n', new_string: 'top, from an agent\n' })).isError).toBe(false);
		laptop.files.files.set('plan.md', 'top\nmiddle\nbottom, edited offline\n');
		await laptop.start();
		await quiet(laptop);
		await quiet(laptop);
		const merged = 'top, from an agent\nmiddle\nbottom, edited offline\n';
		expect(await read(token, 'plan.md')).toBe(merged);
		expect(laptop.files.files.get('plan.md')).toBe(merged);
	});
});

describe('viewers and many devices', () => {
	it("syncs a shared brian to a viewer, whose own edits never leave and last until the next update", async () => {
		const owner = await signedInUser(`own-${crypto.randomUUID().slice(0, 6)}@example.com`, `own${crypto.randomUUID().slice(0, 6)}`);
		const viewer = await signedInUser(`view-${crypto.randomUUID().slice(0, 6)}@example.com`, `view${crypto.randomUUID().slice(0, 6)}`);
		const brian = (await exports.Account.createBrian(owner.user.id, 'course', 'private')) as Outcome<BrianSummary>;
		if (!brian.ok) throw new Error(brian.message);
		await addMember(owner.user.id, brian.value.id, viewer.user.username!, 'viewer');
		const teacher = new Device(await oauthConnect(owner.jar), false, brian.value.id);
		const student = new Device(await oauthConnect(viewer.jar), true, brian.value.id);
		await teacher.start();
		await student.start();
		await teacher.save('week1.md', 'lecture 1');
		await quiet(teacher, student);
		expect(student.files.files.get('week1.md')).toBe('lecture 1');
		await student.save('week1.md', 'lecture 1 + my notes');
		await student.save('mine.md', 'private scribbles');
		await quiet(teacher, student);
		expect(teacher.files.files.get('week1.md')).toBe('lecture 1');
		expect(teacher.files.files.has('mine.md')).toBe(false);
		expect(student.files.files.get('week1.md')).toBe('lecture 1 + my notes');
		await teacher.save('week1.md', 'lecture 1, corrected');
		await quiet(teacher, student);
		expect(student.files.files.get('week1.md')).toBe('lecture 1, corrected');
		expect(student.files.files.get('mine.md')).toBe('private scribbles');
	});

	it.each([99, 7, 1234, 42, 2026])('converges with three devices editing at random, going offline and coming back (seed %i)', async (start) => {
		const token = await user('stress');
		const devices = [new Device(token), new Device(token), new Device(token)];
		for (const d of devices) await d.start();
		await devices[0].save('shared.md', 'alpha beta gamma\ndelta epsilon\n');
		await quiet(...devices);
		let seed = start;
		const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
		const words = ['red ', 'blue ', '😀 ', 'å ', '\n', 'x'];
		for (let round = 0; round < 12; round++) {
			for (const d of devices) {
				if (rand() < 0.25) {
					if (d.engine) await d.stop();
					else await d.start();
				}
				const text = d.files.files.get('shared.md') ?? '';
				const at = Math.floor(rand() * (text.length + 1));
				const cut = rand() < 0.3 ? Math.ceil(rand() * 4) : 0;
				// Never cut through an emoji: a real editor never would.
				const safeAt = /[\udc00-\udfff]/.test(text[at] ?? '') ? at + 1 : at;
				const end = Math.min(text.length, safeAt + cut);
				const safeEnd = /[\udc00-\udfff]/.test(text[end] ?? '') ? end + 1 : end;
				const next = text.slice(0, safeAt) + words[Math.floor(rand() * words.length)] + text.slice(safeEnd);
				if (d.engine) await d.save('shared.md', next);
				else d.files.files.set('shared.md', next);
			}
			await new Promise((r) => setTimeout(r, 10));
		}
		for (const d of devices) if (!d.engine) await d.start();
		await quiet(...devices);
		await quiet(...devices);
		const final = await read(token, 'shared.md');
		for (const d of devices) expect(d.files.files.get('shared.md')).toBe(final);
		expect(final.length).toBeGreaterThan(10);
	}, 30_000);
});

describe('moving brian/ to subbrians/', () => {
	it('a device that synced brian/ follows the move, with every page once, and keeps syncing', async () => {
		const { user: me, jar } = await signedInUser(`mover-${crypto.randomUUID().slice(0, 6)}@example.com`);
		const token = await oauthConnect(jar);
		await tool(token, 'write_page', { path: 'subbrians/agent/notes.md', content: 'agent notes' });
		const laptop = new Device(token);
		await laptop.start();
		await quiet(laptop);
		expect(laptop.files.files.get('subbrians/agent/notes.md')).toBe('agent notes');

		// Back to how it was before: the laptop follows the server to brian/.
		await legacy(me.id);
		await quiet(laptop);
		expect(laptop.files.files.get('brian/agent/notes.md')).toBe('agent notes');

		// The next request from anyone moves it; the laptop follows, and its socket is closed and reopened.
		await tool(token, 'list', { prefix: '' });
		await quiet(laptop);
		expect(notes(laptop).filter((path) => !path.startsWith('subbrians/'))).toEqual([]);
		expect(laptop.files.files.get('subbrians/agent/notes.md')).toBe('agent notes');

		await laptop.save('subbrians/agent/notes.md', 'agent notes, edited');
		await quiet(laptop);
		expect(await read(token, 'subbrians/agent/notes.md')).toBe('agent notes, edited');
		expect((await tool(token, 'list', { prefix: 'subbrians/agent/' })).text.split('\n')).toEqual(['subbrians/agent/notes.md']);
	});
});
