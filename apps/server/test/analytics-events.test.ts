import { firstThisMinute, TOOLS, type BrianSummary } from '@brian/shared';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { crashed, timed, usageOf } from '../src/analytics';
import { NUDGE } from '../src/mcp/capture';
import { authorizeUrl, call, connect, consentHandle, registerClient, signedInUser, tool } from './helpers';
import { fakePostHog } from './posthog';
import { arrived, common, person, settled, sync, value } from './usage';

const account = exports.Account;
let seq = 0;

describe('tool calls', () => {
	it('knows every tool the server has', async () => {
		const { token } = await person('tools');
		const response = await call('/mcp', {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
		});
		const body = await response.text();
		const { result } = JSON.parse(body.startsWith('{') ? body : /^data: (.*)$/m.exec(body)![1]);
		expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual([...TOOLS]);
	});

	it("are sent under the user's random ID, with these fields and no others", async () => {
		const ann = await person('ann');
		const posthog = fakePostHog();
		await tool(ann.token, 'list', { prefix: '' });
		const [event] = await arrived(posthog, '$mcp_tool_call');
		expect(event).toEqual({
			event: '$mcp_tool_call',
			distinct_id: ann.user.analyticsId,
			uuid: expect.any(String),
			timestamp: expect.any(String),
			properties: {
				...common,
				app: 'Claude',
				$mcp_tool_name: 'list',
				$mcp_resource_name: 'list',
				$mcp_is_error: false,
				$mcp_duration_ms: expect.any(Number),
				$mcp_client_name: 'Claude',
				$mcp_server_name: 'brian',
				$mcp_interface: 'mcp',
				$mcp_source: 'posthog_mcp_analytics'
			}
		});
	});

	it('never carry what was written, read, searched for or shared, nor who did it', async () => {
		const ann = await person('ann', "Ann's private helper");
		const bo = await person('bo');
		const posthog = fakePostHog();
		const secret = 'thinking of quitting';
		await tool(ann.token, 'write_page', { path: 'diary/monday.md', content: secret });
		await tool(ann.token, 'read_page', { path: 'diary/monday.md' });
		await tool(ann.token, 'search', { query: 'quitting' });
		expect((await tool(ann.token, 'read_page', { path: 'diary/tuesday.md' })).isError).toBe(true);
		await account.setAgentsManageBrians(ann.user.id, true);
		await tool(ann.token, 'create_subbrian', { name: 'merger-plans' });
		await tool(ann.token, 'friends', { action: 'add', who: bo.username });
		await tool(ann.token, 'share_subbrian', { subbrian: 'merger-plans', who: bo.email, role: 'editor' });
		await tool(ann.token, 'share_subbrian', { subbrian: 'merger-plans', who: 'cy.private@example.com', role: 'viewer' });

		const sent = await settled(posthog);
		expect(posthog.events('$mcp_tool_call').some((e) => e.properties.$mcp_is_error)).toBe(true);
		expect(posthog.events('invitation_sent').length).toBeGreaterThan(0);
		const everything = sent.map((s) => s.url + JSON.stringify(s.headers) + s.raw).join('\n');
		const brian = await env.DB.prepare("SELECT id FROM brians WHERE name = 'merger-plans'").first<string>('id');
		for (const hidden of [secret, 'quitting', 'diary', 'monday', 'tuesday', 'merger', brian!, 'private helper', 'example.com', ann.username, ann.user.id, ann.token, bo.username, bo.user.id, 'No page']) {
			expect(everything).not.toContain(hidden);
		}
	});

	it('are not held up or broken by PostHog failing or never answering', async () => {
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const ann = await person('ann');
		for (const answer of [() => new Response('no', { status: 503 }), () => Promise.reject(new Error('down')), () => new Promise<Response>(() => {})]) {
			const posthog = fakePostHog(answer);
			const started = Date.now();
			const result = await tool(ann.token, 'write_page', { path: `p${++seq}.md`, content: 'x' });
			expect(result.isError).toBe(false);
			expect(Date.now() - started).toBeLessThan(2000);
			await arrived(posthog, '$mcp_tool_call');
		}
		warned.mockRestore();
	});

	it('make no request when there is no key', async () => {
		const ann = await person('ann');
		const posthog = fakePostHog();
		delete env.POSTHOG_KEY;
		await tool(ann.token, 'write_page', { path: 'a.md', content: 'x' });
		await sync(ann.token);
		value(await account.createBrian(ann.user.id, 'acme', 'private'));
		env.POSTHOG_KEY = 'phc_test';
		expect(await settled(posthog)).toEqual([]);
	});
});

describe('someone who turned it off', () => {
	it('has nothing sent from the MCP server, sync or the website', async () => {
		const ann = await person('ann');
		await account.setAnalytics(ann.user.id, false);
		const posthog = fakePostHog();
		await tool(ann.token, 'write_page', { path: `subbrians/${ann.username}/log/2026-12/a.md`, content: 'x' });
		await tool(ann.token, 'list', { prefix: '' });
		await sync(ann.token);
		value(await account.createBrian(ann.user.id, 'acme', 'private'));
		await account.exportPages(ann.user.id);
		await connect(ann.jar);
		await account.deleteAccount(ann.user.id);
		const sent = await settled(posthog);
		expect(sent).toEqual([]);
	});

	it('is still marked, so nothing counts as a first when turned on again', async () => {
		const ann = await person('ann');
		await account.setAnalytics(ann.user.id, false);
		const posthog = fakePostHog();
		await tool(ann.token, 'write_page', { path: 'a.md', content: 'x' });
		await sync(ann.token);
		await settled(posthog);
		await account.setAnalytics(ann.user.id, true);
		await tool(ann.token, 'write_page', { path: 'b.md', content: 'x' });
		await sync(ann.token);
		await arrived(posthog, 'obsidian_active');
		await settled(posthog);
		expect(posthog.events('first_agent_page_saved')).toEqual([]);
		expect(posthog.events('first_obsidian_sync')).toEqual([]);
	});
});

describe('what is only sent once', () => {
	it('the first page an agent saves, also with several at once', async () => {
		const ann = await person('ann');
		const posthog = fakePostHog();
		await tool(ann.token, 'list', { prefix: '' });
		await Promise.all([1, 2, 3].map((n) => tool(ann.token, 'write_page', { path: `p${n}.md`, content: 'x' })));
		await tool(ann.token, 'append_page', { path: 'p1.md', content: 'y' });
		await settled(posthog);
		const firsts = posthog.events('first_agent_page_saved');
		expect(firsts).toHaveLength(1);
		expect(firsts[0]).toMatchObject({ distinct_id: ann.user.analyticsId, properties: { ...common, app: 'Claude', hours_since_sign_up: 0 } });
	});

	it('the first sync, and one active day, also with several at once', async () => {
		const ann = await person('ann', 'Obsidian');
		const posthog = fakePostHog();
		await Promise.all([sync(ann.token), sync(ann.token), sync(ann.token)]);
		await sync(ann.token);
		await settled(posthog);
		expect(posthog.events('first_obsidian_sync').map((e) => e.properties)).toEqual([{ ...common, app: 'Obsidian', plugin_version: '0.2.4 or older' }]);
		expect(posthog.events('obsidian_active')).toHaveLength(1);

		// The next day it counts again, and it's no longer the first sync.
		await env.DB.prepare("UPDATE users SET obsidian_active_on = '2020-01-01' WHERE id = ?").bind(ann.user.id).run();
		await sync(ann.token);
		await arrived(posthog, 'obsidian_active', 2);
		expect(posthog.events('first_obsidian_sync')).toHaveLength(1);
	});
});

describe('session logs', () => {
	it('sends when one is written, and when an app is reminded to', async () => {
		const ann = await person('ann');
		await account.setUp(ann.user.id);
		await tool(ann.token, 'edit_page', { path: 'subbrians/BRIAN.md', old_string: '## Connected apps\n', new_string: '## Connected apps\n\n- Claude: uses Brian as memory (set up 2026-12-24)\n' });
		const posthog = fakePostHog();
		for (let i = 0; i < NUDGE.calls; i++) await tool(ann.token, 'list', { prefix: '' });
		const [reminder] = await arrived(posthog, 'session_log_reminder_sent');
		expect(reminder.properties).toEqual({ ...common, app: 'Claude' });
		expect(posthog.events('session_log_written')).toEqual([]);
		await tool(ann.token, 'write_page', { path: `subbrians/${ann.username}/log/2026-12/2026-12-24 Work.md`, content: '# Work\n' });
		const [written] = await arrived(posthog, 'session_log_written');
		expect(written.properties).toEqual({ ...common, app: 'Claude' });
	});
});

describe('connecting an app', () => {
	it('sends that approval was asked for, given or denied, with a known app name only', async () => {
		const { jar, user } = await signedInUser(`approve${++seq}@example.com`);
		const posthog = fakePostHog();
		await connect(jar, 'ChatGPT');
		expect((await arrived(posthog, 'app_approval_shown'))[0]).toMatchObject({ distinct_id: user.analyticsId, properties: { app: 'ChatGPT' } });
		expect((await arrived(posthog, 'app_approved'))[0].properties).toEqual({ ...common, app: 'ChatGPT' });

		const consent = await jar.fetch(await authorizeUrl(await registerClient('Totally private name'), 'v'.repeat(50)));
		await jar.fetch('/authorize', { method: 'POST', body: new URLSearchParams({ handle: consentHandle(await consent.text()), decision: 'deny' }) });
		expect((await arrived(posthog, 'app_denied'))[0].properties).toEqual({ ...common, app: 'other' });
		expect(posthog.events('app_approved')).toHaveLength(1);
	});

	it('sends when one is disconnected, and how long it was connected', async () => {
		const ann = await person('ann');
		const posthog = fakePostHog();
		const [connection] = await account.connections(ann.user.id);
		await account.disconnect(ann.user.id, connection.grantId);
		expect((await arrived(posthog, 'app_disconnected'))[0].properties).toEqual({ ...common, app: 'Claude', days_connected: 0 });
	});
});

describe('sharing', () => {
	it('sends creating, inviting, answering, joining and deleting from the website', async () => {
		const [ann, bo, cy] = [await person('ann'), await person('bo'), await person('cy')];
		const posthog = fakePostHog();
		const website = { ...common, app: 'website' };
		const brian = value(await account.createBrian(ann.user.id, 'acme', 'public')) as BrianSummary;
		value(await account.addFriend(ann.user.id, bo.username));
		value(await account.addFriend(ann.user.id, bo.username)); // Already a friend: not sent again.
		value(await account.invite(ann.user.id, brian.id, bo.username, 'editor'));
		value(await account.acceptInvite(bo.user.id, brian.id));
		value(await account.invite(ann.user.id, brian.id, cy.email, 'viewer'));
		value(await account.declineInvite(cy.user.id, brian.id));
		value(await account.join(cy.user.id, brian.id));
		value(await account.join(cy.user.id, brian.id));
		value(await account.deleteBrian(ann.user.id, brian.id));
		await arrived(posthog, 'subbrian_deleted');
		await settled(posthog);

		const properties = (name: string) => posthog.events(name).map((e) => e.properties);
		expect(properties('subbrian_created')).toEqual([{ ...website, visibility: 'public' }]);
		expect(properties('friend_added')).toEqual([website]);
		expect(properties('invitation_sent')).toEqual(expect.arrayContaining([{ ...website, by: 'username', role: 'editor' }, { ...website, by: 'email', role: 'viewer' }]));
		expect(properties('invitation_accepted')).toEqual([{ ...website, by: 'username', role: 'editor' }]);
		expect(properties('invitation_declined')).toEqual([{ ...website, by: expect.stringMatching(/^(username|email)$/), role: 'viewer' }]);
		expect(properties('public_subbrian_joined')).toEqual([website]);
		expect(properties('subbrian_deleted')).toEqual([{ ...website, visibility: 'public' }]);
	});

	it('sends the same from an agent, with its app', async () => {
		const ann = await person('ann');
		await account.setAgentsManageBrians(ann.user.id, true);
		const posthog = fakePostHog();
		await tool(ann.token, 'create_subbrian', { name: 'acme' });
		await tool(ann.token, 'delete_subbrian', { subbrian: 'acme', confirm: 'acme' });
		expect((await arrived(posthog, 'subbrian_created'))[0].properties).toEqual({ ...common, app: 'Claude', visibility: 'private' });
		expect((await arrived(posthog, 'subbrian_deleted'))[0].properties).toEqual({ ...common, app: 'Claude', visibility: 'private' });
	});
});

describe('leaving and trouble', () => {
	it('sends an undo as the kind of change, an export, and a deleted account without a person', async () => {
		const ann = await person('ann');
		await tool(ann.token, 'write_page', { path: 'diary.md', content: 'x' });
		await tool(ann.token, 'delete_page', { path: 'diary.md' });
		const posthog = fakePostHog();
		const { entries } = await account.activity(ann.user.id, {});
		value(await account.undo(ann.user.id, entries.find((e) => e.action === 'delete')!.key));
		expect((await arrived(posthog, 'undo_used'))[0].properties).toEqual({ ...common, app: 'website', change: 'delete' });
		await account.exportPages(ann.user.id);
		expect((await arrived(posthog, 'notes_exported'))[0].distinct_id).toBe(ann.user.analyticsId);

		await account.deleteAccount(ann.user.id);
		const [deleted] = await arrived(posthog, 'account_deleted');
		expect(deleted.distinct_id).not.toBe(ann.user.analyticsId);
		expect(deleted.properties).toEqual({ ...common, app: 'website', days_since_sign_up: 0, $process_person_profile: false });
	});

	it('deletes an account all the same when PostHog is down', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const ann = await person('ann');
		fakePostHog(() => Promise.reject(new Error('down')));
		await expect(account.deleteAccount(ann.user.id)).resolves.toBeUndefined();
	});

	it('sends a limit being hit, once a minute', async () => {
		const ann = await person('ann');
		const posthog = fakePostHog();
		const limiter = env.MCP_LIMITER;
		Object.assign(env, { MCP_LIMITER: { limit: async () => ({ success: false }) } });
		onTestFinished(() => void Object.assign(env, { MCP_LIMITER: limiter }));
		for (let i = 0; i < 3; i++) await expect(tool(ann.token, 'whoami')).rejects.toThrow();
		Object.assign(env, { MCP_LIMITER: limiter });
		await settled(posthog);
		expect(posthog.events('limit_hit').map((e) => [e.distinct_id, e.properties])).toEqual([[ann.user.analyticsId, { ...common, app: 'Claude', limit: 'mcp' }]]);
	});

	it('sends a crash and a slow request without a person, once, and not for someone who turned events off', async () => {
		const [ann, off] = [await person('ann'), await person('off')];
		await account.setAnalytics(off.user.id, false);
		const posthog = fakePostHog();
		const error = new RangeError('salary.md');
		const who = (user: { id: string }) => () => usageOf(env.DB, user.id);
		crashed(env, 'token', error, 'Claude', who(off.user));
		timed(env, 'token', Date.now() - 6000, 'Claude', who(off.user));
		crashed(env, 'authorize', error, 'Claude', who(ann.user)); // Told already, further in.
		expect(await settled(posthog)).toEqual([]);
		crashed(env, 'authorize', new RangeError('salary.md'), 'Claude', who(ann.user));
		timed(env, 'authorize', Date.now() - 6000, 'Claude', who(ann.user));
		timed(env, 'authorize', Date.now() - 1000, 'Claude', who(ann.user));
		await settled(posthog);
		expect(posthog.events('slow_request').map((e) => e.properties)).toEqual([{ ...common, app: 'Claude', part: 'authorize', milliseconds: '5000-9999', $process_person_profile: false }]);
		expect(posthog.events('$exception').map((e) => [e.properties.part, e.properties.$exception_list[0].type])).toEqual([['authorize', 'RangeError']]);
		expect(JSON.stringify(posthog.sent)).not.toContain('salary');
		expect(JSON.stringify([...posthog.events('slow_request'), ...posthog.events('$exception')])).not.toContain(ann.user.analyticsId);
	});

	it('remembers for a minute what it already told', () => {
		expect([0, 30_000, 59_999, 60_000].map((ms) => firstThisMinute('test', 1e12 + ms))).toEqual([true, false, false, true]);
	});
});
