import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { NUDGE, step } from '../src/mcp/capture';
import { connect, signedInUser, tool } from './helpers';

const MIN = 60_000;

/** Runs calls through `step` from nothing, returning which of them nudged. */
function run(calls: { kind?: 'call' | 'log' | 'brian_md'; at: number; mayNudge?: boolean }[]): boolean[] {
	let state = null as Parameters<typeof step>[0];
	return calls.map(({ kind = 'call', at, mayNudge = true }) => {
		const next = step(state, kind, at, mayNudge);
		state = next.state;
		return next.nudge;
	});
}

describe('when to nudge', () => {
	it(`nudges on the ${NUDGE.calls}th call without a log, not before`, () => {
		const nudges = run(Array.from({ length: NUDGE.calls }, (_, i) => ({ at: i * MIN })));
		expect(nudges.indexOf(true)).toBe(NUDGE.calls - 1);
		expect(nudges.filter(Boolean)).toHaveLength(1);
	});

	it('nudges after half an hour of calls, however few', () => {
		expect(run([{ at: 0 }, { at: 29 * MIN }])).toEqual([false, false]);
		expect(run([{ at: 0 }, { at: 30 * MIN }])).toEqual([false, true]);
	});

	it('nudges at most once an hour', () => {
		const calls = Array.from({ length: 40 }, (_, i) => ({ at: i * 2 * MIN })); // 78 minutes
		const nudged = run(calls).flatMap((n, i) => (n ? [calls[i].at / MIN] : []));
		expect(nudged).toEqual([14, 74]);
	});

	it('starts counting again after a session log', () => {
		const calls = [...Array.from({ length: 7 }, (_, i) => ({ at: i * MIN })), { kind: 'log' as const, at: 7 * MIN }, { at: 8 * MIN }];
		expect(run(calls).some(Boolean)).toBe(false);
	});

	it('takes a long pause for the start of new work', () => {
		const calls = [...Array.from({ length: 7 }, (_, i) => ({ at: i * MIN })), { at: 6 * MIN + NUDGE.gapMs + 1 }];
		expect(run(calls).some(Boolean)).toBe(false);
	});

	it('holds the nudge back while something else is asked of the agent, and sends it after', () => {
		const calls = Array.from({ length: 9 }, (_, i) => ({ at: i * MIN, mayNudge: i < 8 ? false : true }));
		expect(run(calls)).toEqual([...Array(8).fill(false), true]);
	});
});

describe('nudges through MCP', () => {
	/** A user whose app has answered the first-run question, so the setup note is out of the way. */
	async function setUpUser(email: string) {
		const { user, jar } = await signedInUser(email);
		await exports.Account.setUp(user.id);
		const token = await connect(jar);
		await tool(token, 'edit_page', { path: 'subbrians/BRIAN.md', old_string: '## Connected apps\n', new_string: '## Connected apps\n\n- Test client: uses Brian as memory (set up 2026-12-15)\n' });
		const daily = () =>
			env.DB.prepare('SELECT SUM(calls) AS calls, SUM(logs) AS logs, SUM(brian_md) AS brian_md, SUM(nudges) AS nudges FROM capture_daily WHERE user_id = ?')
				.bind(user.id)
				.first<{ calls: number; logs: number; brian_md: number; nudges: number }>();
		return { user, token, daily };
	}

	it('reminds an app that has used Brian for a while without a session log, once', async () => {
		const { user, token, daily } = await setUpUser('nudge@example.com');
		const results = [];
		for (let i = 0; i < NUDGE.calls; i++) results.push(await tool(token, 'list', { prefix: '' }));
		// The BRIAN.md edit counted too: the 7th list is the 8th call.
		const nudged = results.flatMap((r, i) => (r.notes.length ? [i] : []));
		expect(nudged).toEqual([NUDGE.calls - 2]);
		const note = results[NUDGE.calls - 2].notes[0];
		expect(note).toContain(`Test client has used ${user.username}'s Brian for ${NUDGE.calls} calls`);
		expect(note).toContain(`subbrians/${user.username}/log/YYYY-MM/`);
		expect(results[NUDGE.calls - 2].text).not.toContain('From Brian');
		expect(await daily()).toEqual({ calls: NUDGE.calls + 1, logs: 0, brian_md: 1, nudges: 1 });
	});

	it('counts a session log, and starts over after it', async () => {
		const { user, token, daily } = await setUpUser('logged@example.com');
		for (let i = 0; i < 5; i++) await tool(token, 'list', { prefix: '' });
		const logged = await tool(token, 'write_page', { path: `subbrians/${user.username}/log/2026-12/2026-12-15 Work.md`, content: '# Work\n' });
		expect(logged.isError).toBe(false);
		for (let i = 0; i < NUDGE.calls - 1; i++) expect((await tool(token, 'list', { prefix: '' })).notes).toEqual([]);
		expect(await daily()).toMatchObject({ logs: 1, nudges: 0 });
		const state = await env.DB.prepare('SELECT unlogged_calls FROM capture_state WHERE user_id = ?').bind(user.id).first<{ unlogged_calls: number }>();
		expect(state?.unlogged_calls).toBe(NUDGE.calls - 1);
	});

	it('never nudges while the first-run question is open', async () => {
		const { user, jar } = await signedInUser('pending@example.com');
		await exports.Account.setUp(user.id);
		const token = await connect(jar);
		for (let i = 0; i < NUDGE.calls + 2; i++) {
			const result = await tool(token, 'list', { prefix: '' });
			expect(result.notes).toHaveLength(1);
			expect(result.notes[0]).toContain('first time');
		}
	});

	it('forgets the counts with the account', async () => {
		const { user, token } = await setUpUser('gone@example.com');
		await tool(token, 'list', { prefix: '' });
		await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();
		const left = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM capture_state WHERE user_id = ?1) + (SELECT COUNT(*) FROM capture_daily WHERE user_id = ?1) AS n')
			.bind(user.id)
			.first<{ n: number }>();
		expect(left?.n).toBe(0);
	});
});
