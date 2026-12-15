import { type BrianSummary, type Outcome } from '@brian/shared';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { insertion, linesOf, readLines } from '../src/vault/lines';
import { addMember, connect, failure, signedInUser, tool } from './helpers';

// Search with `in`, sort, dates and line numbers; read_page by lines; append_page.

const vault = (name = crypto.randomUUID()) => env.VAULT.getByName(name);
const agent = { user: 'u_1', source: 'Claude' };

let seq = 0;
async function person(name: string) {
	const username = `${name}${++seq}`;
	const { user, jar } = await signedInUser(`${username}@example.com`, username);
	return { user, token: await connect(jar), name: username };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(outcome.message);
	return outcome.value;
}

/** The text of a page's stored Yjs document, which must always equal its markdown. */
async function yText(v: ReturnType<typeof vault>, id: string): Promise<string> {
	return runInDurableObject(v, (_, state) => {
		const parts = state.storage.sql
			.exec<{ data: ArrayBuffer }>(`SELECT data FROM ystate WHERE page_id = ? ORDER BY part`, id)
			.toArray()
			.map((r) => new Uint8Array(r.data));
		const doc = new Y.Doc();
		for (const part of parts) Y.applyUpdate(doc, part);
		return doc.getText('content').toString();
	});
}

/** Sets a page's last change, as if it was made `days` ago. */
async function age(v: ReturnType<typeof vault>, path: string, days: number) {
	await runInDurableObject(v, (_, state) => {
		state.storage.sql.exec(`UPDATE pages SET updated_at = ? WHERE path = ?`, Date.now() - days * 86_400_000, path);
	});
}

describe('lines', () => {
	it('counts a final line break as the end of the last line', () => {
		expect(linesOf('')).toEqual([]);
		expect(linesOf('a\nb\n')).toEqual(['a', 'b']);
		expect(linesOf('a\nb')).toEqual(['a', 'b']);
		expect(linesOf('a\n\nb')).toEqual(['a', '', 'b']);
	});

	it('reads a range, numbered, and refuses ranges that make no sense', () => {
		const page = 'one\ntwo\nthree\nfour\n';
		expect(readLines(page, '2-3').text).toBe('2\ttwo\n3\tthree');
		expect(readLines(page, '3').text).toBe('3\tthree');
		expect(readLines(page, '3-').text).toBe('3\tthree\n4\tfour');
		expect(readLines(page, '3-99')).toMatchObject({ to: 4, total: 4, more: false });
		expect(() => readLines(page, '9')).toThrow(/4 lines/);
		expect(() => readLines(page, '3-2')).toThrow(/ends before/);
		expect(() => readLines(page, 'ten')).toThrow(/look like/);
	});

	it('stops a read early when its lines are very long', () => {
		const long = 'x'.repeat(30_000);
		const part = readLines(`${long}\n${long}\n${long}\n`, '1-3');
		expect(part).toMatchObject({ from: 1, to: 1, more: true });
	});

	it('puts added text on lines of its own', () => {
		expect(insertion('', 'x')).toEqual({ index: 0, insert: 'x\n' });
		expect(insertion('a\n', 'x')).toEqual({ index: 2, insert: 'x\n' });
		expect(insertion('a', 'x')).toEqual({ index: 1, insert: '\nx\n' });
		expect(insertion('a\nb\n', 'x', 0)).toEqual({ index: 0, insert: 'x\n' });
		expect(insertion('a\nb\n', 'x', 1)).toEqual({ index: 2, insert: 'x\n' });
		expect(insertion('a\nb', 'x', 2)).toEqual({ index: 3, insert: '\nx\n' });
		expect(() => insertion('a\nb\n', 'x', 5)).toThrow(/no line 5/);
	});
});

describe('searching a vault', () => {
	it('gives the date and the line of each match', async () => {
		const v = vault();
		await v.write('plan.md', '# Plan\n\nSome intro.\nPart B: the flow model is done.\n', undefined, agent);
		const [hit] = await v.search('flow model');
		expect(hit).toMatchObject({ path: 'plan.md', line: 4 });
		expect(hit.lineSnippet).toBe('Part B: the **flow** **model** is done.');
		expect(Date.now() - hit.updatedAt).toBeLessThan(60_000);
	});

	it('searches only inside a folder', async () => {
		const v = vault();
		await v.write('school/tsa.md', 'validation window');
		await v.write('work/pax.md', 'validation data');
		expect((await v.search('validation', 20, undefined, { within: 'school/' })).map((h) => h.path)).toEqual(['school/tsa.md']);
		expect((await v.search('validation', 20, undefined, { within: 'School' })).map((h) => h.path)).toEqual(['school/tsa.md']);
		expect(await v.search('validation', 20, undefined, { within: 'nowhere/' })).toEqual([]);
	});

	it('lists the matching lines of one page, like grep', async () => {
		const v = vault();
		await v.write('log.md', 'k=15 score 3.2\nnothing\nk=30 score 4.1\nscore only\n');
		const hits = await v.search('score k', 20, ['[', ']'], { within: 'log.md' });
		expect(hits.map((h) => h.line)).toEqual([1, 3]);
		expect(hits[0].snippet).toBe('[k]=15 [score] 3.2');
		// No line holds every word: the lines holding most of them.
		expect((await v.search('score banana', 20, undefined, { within: 'log.md' })).map((h) => h.line)).toEqual([1, 3, 4]);
		expect(await failure(v.search('score', 20, undefined, { within: 'missing.md' }))).toMatch(/No page/);
	});

	it('nudges recent pages up, and sorts newest first when asked', async () => {
		const v = vault();
		await v.write('old.md', 'brian brian');
		await v.write('new.md', 'brian brian');
		await age(v, 'old.md', 365);
		expect((await v.search('brian')).map((h) => h.path)).toEqual(['new.md', 'old.md']);
		await v.write('newest.md', 'brian and a lot of other words that make it a weaker match for the word');
		expect((await v.search('brian', 20, undefined, { sort: 'recent' }))[0].path).toBe('newest.md');
	});
});

describe('appending to a vault page', () => {
	it('adds to the end through Yjs, and creates the page if needed', async () => {
		const v = vault();
		const created = await v.append('log/today.md', '## 10:00\nStarted.', undefined, undefined, agent);
		expect(created).toMatchObject({ path: 'log/today.md', created: true, content: '## 10:00\nStarted.\n' });
		const added = await v.append('log/today.md', '## 11:00\nDone.\n', undefined, undefined, agent);
		expect(added.created).toBe(false);
		expect(added.content).toBe('## 10:00\nStarted.\n## 11:00\nDone.\n');
		expect(await yText(v, added.id)).toBe(added.content);
		expect((await v.search('done')).map((h) => h.path)).toEqual(['log/today.md']);
	});

	it('adds after a line only with the etag of the read that showed it', async () => {
		const v = vault();
		const page = await v.write('list.md', 'a\nb\nc');
		expect(await failure(v.append('list.md', 'x', 1))).toMatch(/etag/);
		const added = await v.append('list.md', 'x', 1, page.etag);
		expect(added.content).toBe('a\nx\nb\nc');
		expect(await yText(v, added.id)).toBe(added.content);
		expect(await failure(v.append('list.md', 'y', 1, page.etag))).toMatch(/changed since you read it/);
		expect((await v.append('list.md', 'top', 0, added.etag)).content).toBe('top\na\nx\nb\nc');
		expect(await failure(v.append('nope.md', 'x', 0, 'e'))).toMatch(/No page/);
		expect(await failure(v.append('list.md', '   '))).toBeTruthy();
	});

	it('records the append in the page history, by whoever made it', async () => {
		const v = vault();
		await v.write('h.md', 'a', undefined, agent);
		const page = await v.append('h.md', 'b', undefined, undefined, { user: 'u_2', source: 'Claude' });
		const history = await v.history(page.path);
		expect(history[0]).toMatchObject({ action: 'edit', user: 'u_2', source: 'Claude' });
	});
});

describe('the MCP tools', () => {
	it('search shows dates and lines, and narrows to a subbrian folder or a page', async () => {
		const ann = await person('ann');
		value(await exports.Account.createBrian(ann.user.id, 'acme', 'private'));
		await tool(ann.token, 'write_page', { path: 'notes/zebra.md', content: 'intro\nzebra notes' });
		await tool(ann.token, 'write_page', { path: 'subbrians/acme/zebra.md', content: 'zebra plan' });
		const all = (await tool(ann.token, 'search', { query: 'zebra' })).text;
		expect(all).toMatch(/notes\/zebra\.md · changed \d{4}-\d\d-\d\d · line 2\n {2}\*\*zebra\*\* notes\n/);
		expect(all).not.toContain('intro');
		const inAcme = (await tool(ann.token, 'search', { query: 'zebra', in: 'subbrians/acme/' })).text;
		expect(inAcme).toContain('subbrians/acme/zebra.md');
		expect(inAcme).not.toContain('notes/zebra.md');
		const inNotes = (await tool(ann.token, 'search', { query: 'zebra', in: 'notes' })).text;
		expect(inNotes).toContain('notes/zebra.md');
		expect(inNotes).not.toContain('acme');
		const inPage = (await tool(ann.token, 'search', { query: 'zebra', in: 'subbrians/acme/zebra.md' })).text;
		expect(inPage).toMatch(/^subbrians\/acme\/zebra\.md \(subbrian "acme", you're the owner\) · changed .+\n {2}line 1: \*\*zebra\*\* plan$/);
		expect((await tool(ann.token, 'search', { query: 'zebra', in: 'nowhere/' })).text).toBe('No matches in nowhere/.');
	});

	it('read_page reads a range of lines, with the etag', async () => {
		const ann = await person('ann');
		await tool(ann.token, 'write_page', { path: 'long.md', content: 'one\ntwo\nthree\nfour\n' });
		const part = await tool(ann.token, 'read_page', { path: 'long.md', lines: '2-3' });
		expect(part.text).toMatch(/^etag: .+\nlines 2-3 of 4\. .+\n\n2\ttwo\n3\tthree$/);
		expect((await tool(ann.token, 'read_page', { path: 'long.md', lines: '7' })).isError).toBe(true);
	});

	it('append_page adds without a read, and after a line with the etag', async () => {
		const ann = await person('ann');
		const log = `subbrians/${ann.name}/log/2026-12/today.md`;
		expect((await tool(ann.token, 'append_page', { path: log, content: 'first' })).text).toMatch(/^Created /);
		expect((await tool(ann.token, 'append_page', { path: log, content: 'second' })).text).toMatch(/^Added to the end of /);
		const read = await tool(ann.token, 'read_page', { path: log, lines: '1' });
		const etag = /^etag: (\S+)/.exec(read.text)![1];
		expect((await tool(ann.token, 'append_page', { path: log, content: 'between', after_line: 1, expected_etag: etag })).text).toMatch(/^Added after line 1 /);
		expect((await tool(ann.token, 'read_page', { path: log })).text).toMatch(/\n\nfirst\nbetween\nsecond\n$/);
		const stale = await tool(ann.token, 'append_page', { path: log, content: 'late', after_line: 1, expected_etag: etag });
		expect(stale).toMatchObject({ isError: true });
		expect(stale.text).toMatch(/changed since you read it/);
	});

	it('viewers can search and read a subbrian but not append to it', async () => {
		const ann = await person('ann');
		const bo = await person('bo');
		const acme = value(await exports.Account.createBrian(ann.user.id, 'acme', 'private')) as BrianSummary;
		await tool(ann.token, 'write_page', { path: 'subbrians/acme/plan.md', content: 'quokka' });
		value(await addMember(ann.user.id, acme.id, bo.name, 'viewer'));
		expect((await tool(bo.token, 'search', { query: 'quokka', in: 'subbrians/acme/plan.md' })).text).toContain('line 1');
		const refused = await tool(bo.token, 'append_page', { path: 'subbrians/acme/plan.md', content: 'mine' });
		expect(refused).toMatchObject({ isError: true });
		expect(refused.text).toMatch(/read-only/);
	});
});
