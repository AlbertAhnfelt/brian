import type { BrianSummary } from '@brian/shared';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { NUDGE } from '../src/mcp/capture';
import { addMember, authorizeUrl, call, connectTokens, registerClient, signedInUser, tool } from './helpers';
import { fakePostHog } from './posthog';
import { arrived, common, person, settled, value } from './usage';

const account = exports.Account;
const claude = { ...common, app: 'Claude' };

describe('what an agent did', () => {
	it('goes out in one request per call', async () => {
		const ann = await person('ann');
		const posthog = fakePostHog();
		await tool(ann.token, 'write_page', { path: 'a.md', content: 'x' });
		await settled(posthog);
		const mine = posthog.sent.filter((s) => s.raw.includes(ann.user.analyticsId!));
		expect(mine).toHaveLength(1);
		expect(mine[0].body.batch.map((e: any) => e.event).sort()).toEqual(['$mcp_tool_call', 'first_agent_page_saved', 'page_saved', 'work_started']);
	});

	it('sends a search as rough numbers and how wide it was', async () => {
		const ann = await person('ann');
		await tool(ann.token, 'write_page', { path: 'work/plan.md', content: 'the merger plan' });
		const posthog = fakePostHog();
		await tool(ann.token, 'search', { query: 'merger' });
		await tool(ann.token, 'search', { query: 'the merger plan of the century', in: 'work' });
		await tool(ann.token, 'search', { query: 'nothing here', in: 'work/plan.md' });
		await arrived(posthog, 'notes_searched', 3);
		expect(posthog.events('notes_searched').map((e) => e.properties)).toEqual([
			{ ...claude, scope: 'everything', words: '1', hits: '1' },
			{ ...claude, scope: 'folder', words: '5-8', hits: expect.any(String) },
			{ ...claude, scope: 'page', words: '2', hits: '0' }
		]);
	});

	it('sends a saved page as how, how long and in what kind of place', async () => {
		const ann = await person('ann');
		value(await account.createBrian(ann.user.id, 'acme', 'private'));
		const posthog = fakePostHog();
		await tool(ann.token, 'write_page', { path: 'plan.md', content: 'x'.repeat(1500) });
		await tool(ann.token, 'edit_page', { path: 'plan.md', old_string: 'x'.repeat(1500), new_string: 'y' });
		await tool(ann.token, 'append_page', { path: `subbrians/${ann.username}/list.md`, content: 'z' });
		await tool(ann.token, 'append_page', { path: 'subbrians/acme/list.md', content: 'z' });
		await tool(ann.token, 'append_page', { path: 'subbrians/acme/list.md', content: 'z' });
		await tool(ann.token, 'write_page', { path: 'plan.md', content: 'no etag' });
		await settled(posthog);
		expect(posthog.events('page_saved').map((e) => e.properties)).toEqual([
			{ ...claude, change: 'created', by: 'whole_page', characters: '1000-4999', place: 'own_notes' },
			{ ...claude, change: 'changed', by: 'lines', characters: '0-999', place: 'own_notes' },
			{ ...claude, change: 'created', by: 'lines', characters: '0-999', place: 'agents_folder' },
			{ ...claude, change: 'created', by: 'lines', characters: '0-999', place: 'subbrian' },
			{ ...claude, change: 'changed', by: 'lines', characters: '0-999', place: 'subbrian' }
		]);
	});

	it('sends the answer to the first-run question, once, and that BRIAN.md was updated', async () => {
		for (const [line, uses] of [['uses Brian as memory (set up 2026-12-24)', true], ['asked 2026-12-24, said no', false]] as const) {
			const ann = await person('ann');
			await account.setUp(ann.user.id);
			const posthog = fakePostHog();
			const answer = { path: 'subbrians/BRIAN.md', old_string: '## Connected apps\n', new_string: `## Connected apps\n\n- Claude: ${line}\n` };
			await tool(ann.token, 'edit_page', answer);
			await tool(ann.token, 'append_page', { path: 'subbrians/BRIAN.md', content: 'More.' });
			await settled(posthog);
			expect(posthog.events('setup_answered').map((e) => e.properties)).toEqual([{ ...claude, uses_memory: uses }]);
			expect(posthog.events('about_me_updated').map((e) => e.properties)).toEqual([claude, claude]);
		}
	});

	it('sends when new work starts, with how many calls the last stretch had', async () => {
		const ann = await person('ann');
		const posthog = fakePostHog();
		for (let i = 0; i < 3; i++) await tool(ann.token, 'list', { prefix: '' });
		await env.DB.prepare('UPDATE capture_state SET last_call_at = last_call_at - ? WHERE user_id = ?').bind(NUDGE.gapMs + 1000, ann.user.id).run();
		await tool(ann.token, 'list', { prefix: '' });
		await settled(posthog);
		expect(posthog.events('work_started').filter((e) => e.distinct_id === ann.user.analyticsId).map((e) => e.properties)).toEqual([claude, { ...claude, calls_last_time: '2-4' }]);

		// A stretch from before the calls were counted isn't guessed at.
		await env.DB.prepare('UPDATE capture_state SET last_call_at = 0, stretch_calls = NULL WHERE user_id = ?').bind(ann.user.id).run();
		await tool(ann.token, 'list', { prefix: '' });
		expect((await arrived(posthog, 'work_started', 4)).filter((e) => e.distinct_id === ann.user.analyticsId).at(-1).properties).toEqual(claude);
	});
});

describe('why a tool call failed', () => {
	it('is a code from the list, never the message', async () => {
		const [ann, bo] = [await person('ann'), await person('bo')];
		const acme = value(await account.createBrian(ann.user.id, 'acme', 'private')) as BrianSummary;
		value(await addMember(ann.user.id, acme.id, bo.username, 'viewer'));
		await account.setAgentsManageBrians(bo.user.id, true);
		await tool(bo.token, 'write_page', { path: 'a.md', content: 'x x' });
		await tool(bo.token, 'write_page', { path: 'b.md', content: 'x' });
		const posthog = fakePostHog();
		const calls: [string, Record<string, unknown>, string][] = [
			['read_page', { path: 'missing.md' }, 'not_found'],
			['write_page', { path: 'a.md', content: 'y' }, 'exists'],
			['write_page', { path: 'a.md', content: 'y', expected_etag: 'old' }, 'changed'],
			['edit_page', { path: 'a.md', old_string: 'z', new_string: 'y' }, 'no_match'],
			['edit_page', { path: 'a.md', old_string: 'x', new_string: 'y' }, 'many_matches'],
			['move_page', { from: 'a.md', to: 'b.md' }, 'exists'],
			['write_page', { path: 'subbrians/acme/a.md', content: 'y' }, 'no_access'],
			['write_page', { path: '../a.md', content: 'y' }, 'invalid'],
			['write_page', { path: 'big.md', content: 'x'.repeat(2_500_000) }, 'too_large'],
			['subbrian_info', { subbrian: 'nope' }, 'not_found'],
			['share_subbrian', { subbrian: 'acme', who: ann.username, role: 'viewer' }, 'not_found'],
			['restore_subbrian', { subbrian: 'nope' }, 'not_found']
		];
		for (const [name, args] of calls) expect((await tool(bo.token, name, args)).isError, name).toBe(true);
		await tool(bo.token, 'read_page', { path: 'a.md' });
		await settled(posthog);
		const mine = posthog.events('$mcp_tool_call').filter((e) => e.distinct_id === bo.user.analyticsId);
		expect(mine.map((e) => [e.properties.$mcp_tool_name, e.properties.error_code])).toEqual([...calls.map(([name, , code]) => [name, code]), ['read_page', undefined]]);
		expect(posthog.events('$exception')).toEqual([]);
	});

	it('is "other" for one nobody expected, which is also sent as a crash without its message, and logged for Issues', async () => {
		const ann = await person('ann');
		await tool(ann.token, 'write_page', { path: 'diary.md', content: 'x' });
		const posthog = fakePostHog();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const vault = env.VAULT.getByName(ann.user.id);
		await runInDurableObject(vault, (_vault, state) => void state.storage.sql.exec('ALTER TABLE history RENAME TO diary_salary'));
		expect((await tool(ann.token, 'write_page', { path: 'salary.md', content: 'x' })).isError).toBe(true);
		const [crash] = await arrived(posthog, '$exception');
		await settled(posthog);
		expect(posthog.events('$mcp_tool_call').some((e) => e.properties.error_code === 'other')).toBe(true);
		expect(crash.distinct_id).not.toBe(ann.user.analyticsId);
		expect(crash.properties).toMatchObject({ app: 'Claude', part: 'write_page', $exception_level: 'error', $process_person_profile: false });
		expect(crash.properties.$exception_list[0]).toMatchObject({ type: 'Error', value: 'in write_page', stacktrace: { frames: [{ in_app: true, lineno: expect.any(Number) }] } });
		expect(JSON.stringify(posthog.events())).not.toMatch(/diary|salary|no such table/);
		expect(logged.mock.calls.some(([entry]) => entry?.event === 'mcp.tool.crashed' && /no such table/.test(entry.stack))).toBe(true);
	});
});

describe('sharing, from an agent', () => {
	it('sends the rest of what there is to do with subbrians and friends', async () => {
		const [ann, bo] = [await person('ann'), await person('bo')];
		await account.setAgentsManageBrians(ann.user.id, true);
		await account.setAgentsManageBrians(bo.user.id, true);
		const acme = value(await account.createBrian(ann.user.id, 'acme', 'private')) as BrianSummary;
		value(await addMember(ann.user.id, acme.id, bo.username, 'viewer'));
		const posthog = fakePostHog();
		const ok = async (token: string, name: string, args: Record<string, unknown>) => expect(await tool(token, name, args), name).toMatchObject({ isError: false });
		await ok(ann.token, 'set_member', { subbrian: 'acme', who: bo.username, role: 'editor' });
		await ok(ann.token, 'set_member', { subbrian: 'acme', who: bo.username, role: 'editor' }); // The same: not a change.
		await ok(ann.token, 'share_subbrian', { subbrian: 'acme', who: 'cy@example.com', role: 'viewer' });
		await ok(ann.token, 'set_member', { subbrian: 'acme', who: 'cy@example.com', role: 'remove' });
		await ok(ann.token, 'update_subbrian', { subbrian: 'acme', name: 'acme-two', visibility: 'public' });
		await ok(bo.token, 'leave_subbrian', { subbrian: 'acme-two' });
		await ok(ann.token, 'delete_subbrian', { subbrian: 'acme-two', confirm: 'acme-two' });
		await ok(ann.token, 'restore_subbrian', { subbrian: 'acme-two' });
		await ok(ann.token, 'friends', { action: 'find', who: bo.username });
		await ok(ann.token, 'friends', { action: 'find', who: 'nobody-at-all' });
		await ok(ann.token, 'friends', { action: 'remove', who: bo.username });
		await settled(posthog);
		const properties = (name: string) => posthog.events(name).map((e) => e.properties);
		expect(properties('member_role_changed')).toEqual([{ ...claude, role: 'editor' }]);
		expect(properties('invitation_cancelled')).toEqual([claude]);
		expect(properties('subbrian_renamed')).toEqual([claude]);
		expect(properties('subbrian_visibility_changed')).toEqual([{ ...claude, visibility: 'public' }]);
		expect(properties('subbrian_left')).toEqual([claude]);
		expect(properties('subbrian_restored')).toEqual([claude]);
		expect(properties('friend_searched')).toEqual([{ ...claude, found: true }, { ...claude, found: false }]);
		expect(properties('friend_removed')).toEqual([claude]);
		expect(JSON.stringify(posthog.events())).not.toMatch(/acme|nobody-at-all|cy@/);
	});
});

describe('sharing, from the website', () => {
	it('sends each thing done, and nothing when nothing changed', async () => {
		const [ann, bo] = [await person('ann'), await person('bo')];
		const acme = value(await account.createBrian(ann.user.id, 'acme', 'private')) as BrianSummary;
		value(await addMember(ann.user.id, acme.id, bo.username, 'viewer'));
		const posthog = fakePostHog();
		for (let i = 0; i < 2; i++) {
			value(await account.setVisibility(ann.user.id, acme.id, 'public'));
			value(await account.renameBrian(ann.user.id, acme.id, 'acme-two'));
			value(await account.setRole(ann.user.id, acme.id, bo.username, 'editor'));
			await account.setAgentsManageBrians(ann.user.id, false);
		}
		value(await account.invite(ann.user.id, acme.id, 'cy@example.com', 'viewer'));
		value(await account.cancelInvite(ann.user.id, acme.id, 'cy@example.com'));
		value(await account.removeMember(ann.user.id, acme.id, bo.username));
		value(await account.removeFriend(ann.user.id, bo.username));
		value(await account.deleteBrian(ann.user.id, acme.id));
		value(await account.restoreBrian(ann.user.id, acme.id));
		await arrived(posthog, 'subbrian_restored');
		await settled(posthog);
		const website = { ...common, app: 'website' };
		const properties = (name: string) => posthog.events(name).map((e) => e.properties);
		expect(properties('subbrian_visibility_changed')).toEqual([{ ...website, visibility: 'public' }]);
		expect(properties('subbrian_renamed')).toEqual([website]);
		expect(properties('member_role_changed')).toEqual([{ ...website, role: 'editor' }]);
		expect(properties('agents_manage_subbrians_set')).toEqual([{ ...website, on: false }]);
		expect(properties('invitation_cancelled')).toEqual([website]);
		expect(properties('member_removed')).toEqual([website]);
		expect(properties('friend_removed')).toEqual([website]);
		expect(properties('subbrian_restored')).toEqual([website]);
	});
});

describe('a shared page changed by someone else than its owner', () => {
	it('sends once a day per person and subbrian, without saying which', async () => {
		const [ann, bo] = [await person('ann'), await person('bo')];
		const acme = value(await account.createBrian(ann.user.id, 'acme', 'private')) as BrianSummary;
		value(await addMember(ann.user.id, acme.id, bo.username, 'editor'));
		const posthog = fakePostHog();
		await tool(ann.token, 'append_page', { path: 'subbrians/acme/a.md', content: 'by the owner' });
		await Promise.all([1, 2, 3].map((n) => tool(bo.token, 'append_page', { path: 'subbrians/acme/a.md', content: `line ${n}` })));
		await tool(bo.token, 'append_page', { path: 'own.md', content: 'x' });
		await settled(posthog);
		expect(posthog.events('shared_page_changed').map((e) => [e.distinct_id, e.properties])).toEqual([[bo.user.analyticsId, claude]]);
		expect(posthog.sent.map((s) => s.raw).join()).not.toContain(acme.id);
	});
});

describe('an app that failed to connect', () => {
	const token = (fields: Record<string, string>) => call('/oauth/token', { method: 'POST', body: new URLSearchParams(fields) });

	it('sends why, once a minute per app, and never which app or person', async () => {
		const { jar, user } = await signedInUser('refused@example.com');
		const tokens = await connectTokens(jar);
		const clientId = await registerClient();
		const posthog = fakePostHog();
		for (let i = 0; i < 2; i++) await token({ grant_type: 'authorization_code', code: `${user.id}:grant:secret`, client_id: clientId, redirect_uri: 'http://localhost:6274/callback', code_verifier: 'v'.repeat(50) });
		await token({ grant_type: 'refresh_token', refresh_token: `${user.id}:grant:secret`, client_id: clientId });
		await token({ grant_type: 'authorization_code', code: `${user.id}:grant:secret`, client_id: 'unknown' });
		await call('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"client_name":"Private app"}' });
		await jar.fetch((await authorizeUrl(clientId, 'v'.repeat(50))).replace(encodeURIComponent('localhost:6274'), 'elsewhere.example.com'));
		await jar.fetch(await authorizeUrl('nope', 'v'.repeat(50)));
		await call('/authorize', { method: 'POST', body: new URLSearchParams({ handle: 'x', decision: 'approve' }) });
		await settled(posthog);
		const failed = posthog.events('app_connection_failed');
		expect(failed.map((e) => e.properties.reason).sort()).toEqual(['bad_redirect', 'bad_request', 'expired', 'sign_in_ended', 'signed_out', 'unknown_app', 'unknown_app']);
		for (const { distinct_id, properties } of failed) {
			expect(properties).toEqual({ ...common, app: 'other', reason: properties.reason, $process_person_profile: false });
			expect(distinct_id).not.toBe(user.analyticsId);
		}
		for (const hidden of [clientId, user.id, tokens.access_token, 'Private app']) expect(JSON.stringify(posthog.sent)).not.toContain(hidden);
	});

	it('is not sent for someone who turned usage events off', async () => {
		const { jar, user } = await signedInUser('refused-off@example.com');
		const { clientId } = await connectTokens(jar);
		await account.setAnalytics(user.id, false);
		const posthog = fakePostHog();
		await token({ grant_type: 'refresh_token', refresh_token: `${user.id}:grant:secret`, client_id: clientId });
		await jar.fetch(await authorizeUrl('nope-off', 'v'.repeat(50)));
		await settled(posthog);
		expect(posthog.events('app_connection_failed')).toEqual([]);
	});
});
