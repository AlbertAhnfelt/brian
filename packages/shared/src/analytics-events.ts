import type { ActivityAction } from './activity';
import { crash } from './analytics-crash';

/**
 * Every usage event Brian sends, with its fields and the values they may have (analytics.ts sends
 * them). An event or field that isn't listed here is dropped, and each field takes only the values
 * its check lets through. Brian holds people's private notes, so none of these may ever be sent:
 * note text, page names or paths, search words, subbrian names or IDs, usernames, emails, IP
 * addresses, our own user IDs, tool inputs or outputs, error messages.
 */

/** What a field may send: everything but `$exception_list` is a plain value. */
export type Value = string | number | boolean | object;

/** Turns what the caller passed (`In`) into what's sent, or undefined to leave the field out. */
export type Field<In> = { (value: unknown): Value | undefined; takes?: In };

const oneOf =
	<const T extends string>(...allowed: T[]): Field<T> =>
	(value) =>
		allowed.find((a) => a === value);
const flag: Field<boolean> = (value) => (typeof value === 'boolean' ? value : undefined);
const count: Field<number> = (value) => (typeof value === 'number' && value >= 0 && value < 1e9 ? Math.round(value) : undefined);

/** An amount as a rough size: rough(0, 1, 10) sends "0", "1-9" or "10+". `from` is where each size starts. */
const rough =
	(...from: number[]): Field<number | null | undefined> =>
	(value) => {
		if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
		const at = from.findLastIndex((start) => value >= start);
		if (at < 0) return undefined;
		const [start, next] = [from[at], from[at + 1]];
		return next === undefined ? `${start}+` : next === start + 1 ? `${start}` : `${start}-${next - 1}`;
	};

/** A field the caller can't always fill in. */
const maybe = <T>(field: Field<T>): Field<T | null | undefined> => field;

/** The same value every time, whatever is passed. */
const always =
	(value: string): Field<undefined> =>
	() =>
		value;

/** Apps register their own names, which could say anything: only these labels are sent. */
const APPS: [RegExp, string][] = [
	[/^website$/i, 'website'],
	// What Brian does by itself: the daily run, and requests that aren't from an app.
	[/^brian$/i, 'Brian'],
	[/^obsidian$/i, 'Obsidian'],
	[/claude[ -]?code/i, 'Claude Code'],
	[/claude/i, 'Claude'],
	[/codex/i, 'Codex'],
	[/chatgpt|openai/i, 'ChatGPT'],
	[/cursor/i, 'Cursor'],
	[/visual studio code|vs ?code/i, 'VS Code'],
	[/gemini/i, 'Gemini'],
	[/mistral|le chat/i, 'Mistral'],
	[/windsurf/i, 'Windsurf']
];
export const app: Field<string | null | undefined> = (value) => APPS.find(([name]) => typeof value === 'string' && name.test(value))?.[1] ?? 'other';

/** Takes the whole Referer address and keeps the hostname, of other sites only. */
const site: Field<string | null> = (value) => {
	if (typeof value !== 'string' || !/^https?:\/\//.test(value) || !URL.canParse(value)) return undefined;
	const { hostname } = new URL(value);
	// Ends in letters: a domain, not an IP address or localhost.
	return /\.[a-z]+$/.test(hostname) && !/(^|\.)mybrian\.dev$/.test(hostname) ? hostname : undefined;
};

/** A country's two capital letters, as Cloudflare gives them. "XX" is its "unknown". */
const country: Field<string | null | undefined> = (value) => (typeof value === 'string' && /^[A-Z]{2}$/.test(value) && value !== 'XX' ? value : undefined);

/** The Obsidian plugin's version. Null: the plugin didn't say, as versions up to 0.2.4 don't. Undefined: we can't tell here. */
const pluginVersion: Field<string | null | undefined> = (value) => {
	if (value === null) return '0.2.4 or older';
	return typeof value === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value) ? value : undefined;
};

/** The website's pages, as SvelteKit names them. Add new ones here (a test compares the list with the files). */
export const ROUTES = [
	'/',
	'/(legal)/privacy',
	'/(legal)/terms',
	'/about',
	'/account',
	'/account/activity',
	'/admin',
	'/b/[id]',
	'/b/[id]/read/[...path]',
	'/login',
	'/notes/[...path]',
	'/start',
	'/subbrians',
	'/welcome'
] as const;
export type Route = (typeof ROUTES)[number];

/** The website's addresses that aren't pages: they redirect, or answer something else. */
export const ENDPOINTS = [
	'/account/export',
	'/activity',
	'/brians',
	'/connect',
	'/login/[provider]',
	'/login/[provider]/callback',
	'/logout',
	'/signed-in',
	'/start/click',
	'/start/step'
] as const;

/** The MCP server's tools. */
export const TOOLS = [
	'activity',
	'answer_invite',
	'append_page',
	'create_subbrian',
	'delete_page',
	'delete_subbrian',
	'edit_page',
	'friends',
	'join_subbrian',
	'leave_subbrian',
	'list',
	'move_page',
	'read_page',
	'restore_subbrian',
	'search',
	'set_member',
	'share_subbrian',
	'subbrian_info',
	'update_subbrian',
	'whoami',
	'write_page'
] as const;
export type Tool = (typeof TOOLS)[number];

/** The rest of the server, for crashes and slow requests. */
export const SERVER_PARTS = ['mcp', 'sync_session', 'sync_rename', 'sync_message', 'storage_report', 'authorize', 'token', 'app_registration', 'server', 'daily_run'] as const;

/** Where on the website or the server something happened. */
export type Part = Route | (typeof ENDPOINTS)[number] | Tool | (typeof SERVER_PARTS)[number] | 'unknown';
const part = oneOf(...ROUTES, ...ENDPOINTS, ...TOOLS, ...SERVER_PARTS, 'unknown');

/** Why something an agent asked for was refused. Set where the error is thrown (VaultError, Outcome). */
export const FAILURES = [
	'not_found',
	/** The page changed since the agent read it. */
	'changed',
	/** The text to replace isn't on the page, or is there more than once. */
	'no_match',
	'many_matches',
	'exists',
	'too_large',
	'no_access',
	'full',
	'not_set_up',
	'invalid',
	/** Unexpected: also sent as a crash. */
	'other'
] as const;
export type Failure = (typeof FAILURES)[number];

/** The code an error or a refused Outcome carries, or undefined for one nobody expected. */
export const failureOf = (error: unknown): Failure | undefined => FAILURES.find((f) => f === (error as { code?: unknown } | null)?.code);

const CHANGES = [
	'create',
	'move',
	'delete',
	'brian.create',
	'brian.rename',
	'brian.visibility',
	'brian.invite',
	'brian.uninvite',
	'brian.role',
	'brian.remove',
	'brian.delete',
	'brian.restore'
] as const satisfies ActivityAction[];

export const SETUP_STEPS = ['obsidian', 'agents', 'try', 'headstart', 'share'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** What someone can press in the setup guide: which app's steps they opened, and what they copied (never the text). */
export const SETUP_BUTTONS = [
	'tab_claude',
	'tab_code',
	'tab_chatgpt',
	'tab_other',
	'copy_plugin',
	'copy_address',
	'copy_command',
	'copy_try_prompt',
	'copy_memory_prompt',
	'copy_export_prompt'
] as const;
export type SetupButton = (typeof SETUP_BUTTONS)[number];

/** Links we share end in ?from=<one of these>. Anything else there is dropped. */
export const CAMPAIGNS = ['reddit', 'x', 'linkedin', 'github', 'obsidian', 'producthunt', 'hackernews', 'youtube', 'newsletter', 'friend'] as const;

const campaign: Field<string | null> = oneOf(...CAMPAIGNS) as Field<string | null>;

export const DEVICES = ['phone', 'tablet', 'computer'] as const;
export type Device = (typeof DEVICES)[number];

export const BROWSERS = ['Chrome', 'Safari', 'Firefox', 'Edge', 'Opera', 'Samsung Internet', 'other'] as const;
export type Browser = (typeof BROWSERS)[number];

/** Reached once per user (apps/server/src/daily.ts). */
export const MILESTONES = ['pages_10', 'pages_100', 'pages_1000', 'first_subbrian', 'first_friend', 'second_app', 'active_3_days_in_a_week'] as const;
export type Milestone = (typeof MILESTONES)[number];

/** An error page's HTTP status. */
const status: Field<number> = (value) => (typeof value === 'number' && Number.isInteger(value) && value >= 400 && value < 600 ? value : undefined);
const provider = oneOf('google', 'github', 'apple');
const visibility = oneOf('private', 'public');
const memberRole = oneOf('editor', 'viewer');
const invitedBy = oneOf('username', 'email');
const invitation = { by: invitedBy, role: memberRole };
const device = oneOf(...DEVICES);
/** The plugin says both in a header (PLUGIN_HEADER in folders.ts). */
const plugin = { plugin_version: pluginVersion, device: maybe(device) };
const few = rough(0, 1, 2, 3, 6, 11);

/** Every event we send, with its fields. All of them also carry the app and the environment. */
export const EVENTS = {
	// The website. The visitor's device, browser and country are only on page views, which have no ID.
	page_viewed: { route: oneOf(...ROUTES), referrer: site, from: campaign, device, browser: oneOf(...BROWSERS), country },
	error_page_shown: { route: part, status },
	website_searched: { found: flag },
	agents_manage_subbrians_set: { on: flag },
	// Signing in
	sign_in_started: { provider },
	sign_in_failed: { provider, reason: oneOf('cancelled', 'expired', 'not_allowed', 'provider_error') },
	signed_up: { provider, invited: flag },
	signed_in: { provider },
	signed_out: {},
	signed_out_everywhere: {},
	login_linked: { provider },
	username_chosen: {},
	username_refused: { reason: oneOf('taken', 'not_allowed') },
	setup_step_done: { step: oneOf(...SETUP_STEPS) },
	setup_button_clicked: { button: oneOf(...SETUP_BUTTONS) },
	// Connecting
	app_approval_shown: {},
	app_approved: {},
	app_denied: {},
	app_connection_failed: { reason: oneOf('expired', 'sign_in_ended', 'signed_out', 'unknown_app', 'bad_redirect', 'bad_request', 'server_error') },
	app_disconnected: { days_connected: count },
	// Agents. The first is PostHog's own event, with the property names of @posthog/mcp, so that
	// their MCP view works. That package also sends inputs, results and error messages: we don't.
	$mcp_tool_call: {
		$mcp_tool_name: oneOf(...TOOLS),
		$mcp_resource_name: oneOf(...TOOLS),
		$mcp_is_error: flag,
		$mcp_duration_ms: count,
		$mcp_client_name: app,
		$mcp_server_name: always('brian'),
		$mcp_interface: always('mcp'),
		$mcp_source: always('posthog_mcp_analytics'),
		error_code: maybe(oneOf(...FAILURES))
	},
	notes_searched: { scope: oneOf('everything', 'folder', 'page'), words: rough(1, 2, 3, 5, 9), hits: rough(0, 1, 2, 6, 21) },
	page_saved: {
		change: oneOf('created', 'changed'),
		by: oneOf('whole_page', 'lines'),
		characters: rough(0, 1_000, 5_000, 20_000, 100_000),
		place: oneOf('own_notes', 'agents_folder', 'subbrian')
	},
	first_agent_page_saved: { hours_since_sign_up: count },
	setup_answered: { uses_memory: flag },
	about_me_updated: {},
	work_started: { calls_last_time: rough(1, 2, 5, 10, 25, 100) },
	session_log_written: {},
	session_log_reminder_sent: {},
	undo_used: { change: oneOf(...CHANGES) },
	// Obsidian
	first_obsidian_sync: plugin,
	obsidian_active: plugin,
	obsidian_edited: { ...plugin, changes: rough(1, 10, 50, 200, 1_000) },
	obsidian_connection_ended: { ...plugin, minutes: rough(0, 1, 10, 60, 240, 720), devices: rough(1, 2, 3, 4) },
	sync_refused: { ...plugin, reason: oneOf('old_plugin', 'no_username', 'bad_ticket', 'read_only', 'full', 'refused', 'bad_request', 'crashed') },
	// Sharing
	subbrian_created: { visibility },
	subbrian_renamed: {},
	subbrian_visibility_changed: { visibility },
	subbrian_deleted: { visibility },
	subbrian_restored: {},
	subbrian_left: {},
	invitation_sent: invitation,
	invitation_accepted: invitation,
	invitation_declined: invitation,
	invitation_cancelled: {},
	member_role_changed: { role: memberRole },
	member_removed: {},
	public_subbrian_joined: {},
	public_subbrian_read: { signed_in: flag },
	shared_page_changed: {},
	friend_added: {},
	friend_removed: {},
	friend_searched: { found: flag },
	// How much there is
	milestone_reached: { milestone: oneOf(...MILESTONES) },
	account_size: { pages: rough(0, 1, 10, 50, 100, 500, 1_000, 5_000), megabytes: rough(0, 1, 10, 50, 100, 500, 1_000, 2_000), subbrians: few, friends: few, apps: few },
	// Leaving and trouble
	account_deleted: { days_since_sign_up: count },
	notes_exported: {},
	limit_hit: { limit: oneOf('mcp', 'authorize', 'app_registration', 'sign_in', 'website_changes') },
	// PostHog's own event for errors. Where it has the message, ours says which part it was.
	$exception: { $exception_list: crash(part), $exception_level: always('error'), part },
	slow_request: { part, milliseconds: rough(2_000, 5_000, 10_000, 30_000) },
	daily_run: { ok: flag }
} as const satisfies Record<string, Record<string, Field<unknown>>>;

export type EventName = keyof typeof EVENTS;

type Takes<F> = F extends Field<infer In> ? In : never;
type Sent<E extends EventName> = (typeof EVENTS)[E];
type Passed<E extends EventName> = { [K in keyof Sent<E> as Takes<Sent<E>[K]> extends undefined ? never : K]: Takes<Sent<E>[K]> };
/** What a caller passes for an event. Fields that are always the same are left out; ones that can be unknown may be. */
export type EventFields<E extends EventName> = { app: string | null | undefined } & {
	[K in keyof Passed<E> as undefined extends Passed<E>[K] ? never : K]: Passed<E>[K];
} & { [K in keyof Passed<E> as undefined extends Passed<E>[K] ? K : never]?: Passed<E>[K] };

/** An event with its fields, to send several at once. */
export type UsageEvent = { [E in EventName]: [E, EventFields<E>] }[EventName];

/**
 * Never tied to a person, whoever did it: visits, sign-ins and clicks in the setup guide by choice, trouble because it isn't
 * about who had it, and a deleted account because the person is being deleted too.
 */
export const ANONYMOUS: ReadonlySet<EventName> = new Set<EventName>([
	'page_viewed',
	'error_page_shown',
	'public_subbrian_read',
	'sign_in_started',
	'sign_in_failed',
	'setup_button_clicked',
	'app_connection_failed',
	'account_deleted',
	'$exception',
	'slow_request',
	'daily_run'
]);
