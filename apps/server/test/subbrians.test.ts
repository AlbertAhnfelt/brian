import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { call, connect, legacy, signedInUser, tool } from './helpers';

const account = exports.Account;
let seq = 0;

async function person(name: string) {
	const username = `${name}${++seq}`;
	const { user, jar } = await signedInUser(`${username}@example.com`, username);
	return { user, token: await connect(jar), name: username };
}


const pageText = async (token: string, path: string) => (await tool(token, 'read_page', { path })).text.split('\n\n').slice(1).join('\n\n');

describe('moving brian/ to subbrians/', () => {
	it('moves the agents\' folder once, keeping every page, its trash and the user\'s own notes', async () => {
		const ann = await person('ann');
		await tool(ann.token, 'write_page', { path: `subbrians/${ann.name}/log.md`, content: 'what we did' });
		await tool(ann.token, 'write_page', { path: `subbrians/${ann.name}/gone.md`, content: 'deleted' });
		await tool(ann.token, 'delete_page', { path: `subbrians/${ann.name}/gone.md` });
		await tool(ann.token, 'write_page', { path: 'notes/plan.md', content: 'my own' });
		await legacy(ann.user.id, { 'subbrians/mine.md': 'a folder of my own, by chance with that name' });

		// Any request moves it first.
		const root = (await tool(ann.token, 'list', { prefix: '' })).text.split('\n');
		expect(root).toContain('subbrians/');
		expect(root).toContain('subbrians 2/');
		expect(root).not.toContain('brian/');
		expect(await pageText(ann.token, `subbrians/${ann.name}/log.md`)).toBe('what we did');
		expect(await pageText(ann.token, 'subbrians 2/mine.md')).toBe('a folder of my own, by chance with that name');
		expect(await pageText(ann.token, 'notes/plan.md')).toBe('my own');

		const trash = await runInDurableObject(env.VAULT.getByName(ann.user.id), (_, state) =>
			state.storage.sql.exec<{ path: string }>(`SELECT path FROM trash`).toArray().map((r) => r.path)
		);
		expect(trash).toEqual([`subbrians/${ann.name}/gone.md`]);

		// Once only.
		expect(await runInDurableObject(env.VAULT.getByName(ann.user.id), (vault) => vault.adoptSubbrians())).toBe(0);
	});

	it('takes in pages written to brian/ after the move, as when an older server ran for a while', async () => {
		const fay = await person('fay');
		await tool(fay.token, 'write_page', { path: `subbrians/${fay.name}/log.md`, content: 'moved long ago' });
		await tool(fay.token, 'list', { prefix: '' });
		// An older server comes back and an agent writes the old way, once to a name that's taken.
		await runInDurableObject(env.VAULT.getByName(fay.user.id), (vault) => {
			vault.write(`brian/${fay.name}/later.md`, 'written during the rollback');
			vault.write(`brian/${fay.name}/log.md`, 'the old server\'s copy');
		});
		await tool(fay.token, 'list', { prefix: '' });
		expect(await pageText(fay.token, `subbrians/${fay.name}/later.md`)).toBe('written during the rollback');
		expect(await pageText(fay.token, `subbrians/${fay.name}/log.md`)).toBe('moved long ago');
		expect(await pageText(fay.token, `subbrians/${fay.name}/log 2.md`)).toBe('the old server\'s copy');
		const left = await runInDurableObject(env.VAULT.getByName(fay.user.id), (_, state) =>
			state.storage.sql.exec(`SELECT COUNT(*) AS n FROM pages WHERE substr(fold, 1, 6) = 'brian/'`).one().n
		);
		expect(left).toBe(0);
		expect(await runInDurableObject(env.VAULT.getByName(fay.user.id), (vault) => vault.adoptSubbrians())).toBe(0);
	});

	it('sends agents that still use brian/ to the same pages', async () => {
		const bo = await person('bo');
		await tool(bo.token, 'write_page', { path: 'subbrians/BRIAN.md', content: 'about bo' });
		expect(await pageText(bo.token, 'brian/BRIAN.md')).toBe('about bo');
		expect((await tool(bo.token, 'write_page', { path: `brian/${bo.name}/new.md`, content: 'new' })).text).toContain(`Saved subbrians/${bo.name}/new.md`);
		expect((await tool(bo.token, 'list', { prefix: '' })).text.split('\n')).not.toContain('brian/');
	});

	it('starts new Brians in subbrians/', async () => {
		const cy = await person('cy');
		await account.setUp(cy.user.id);
		const md = await pageText(cy.token, 'subbrians/BRIAN.md');
		expect(md).toContain('## Subbrians');
		expect(md).toContain(`subbrians/${cy.name}/`);
		expect(md).not.toMatch(/(^|[^s])brian\//);
	});

	it('turns away Obsidian plugins that don\'t know subbrians/, telling them to update', async () => {
		const dee = await person('dee');
		const old = await call('/mcp/sync', { method: 'POST', headers: { Authorization: `Bearer ${dee.token}` } });
		expect(old.status).toBe(426);
		expect(((await old.json()) as { error: string }).error).toContain('Update the Brian plugin');
		const current = await call('/mcp/sync', { method: 'POST', headers: { Authorization: `Bearer ${dee.token}`, 'X-Brian-Layout': 'subbrians' } });
		expect(current.status).toBe(200);
		expect(((await current.json()) as { layout?: string }).layout).toBe('subbrians');
	});

	it('tells agents about subbrians/ and the renamed tools', async () => {
		const eve = await person('eve');
		const created = await tool(eve.token, 'create_subbrian', { name: 'trip' });
		expect(created.text).toContain('Created subbrians/trip/');
		expect((await tool(eve.token, 'subbrian_info', { subbrian: 'subbrians/trip/' })).text).toContain('subbrians/trip/');
		expect((await tool(eve.token, 'subbrian_info', { subbrian: 'brian/trip' })).text).toContain('subbrians/trip/');
	});
});
