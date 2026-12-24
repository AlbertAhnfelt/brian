import type { ActivityAction } from './activity';

/**
 * Usage events, sent to PostHog (EU cloud) so we can see how Brian is used. This file is the only
 * way out: an event or field that isn't listed in EVENTS is dropped, and each field takes only the
 * values its check lets through. Brian holds people's private notes, so none of these may ever be
 * sent: note text, page names or paths, search words, subbrian names or IDs, usernames, emails, IP
 * addresses, our own user IDs, tool inputs or outputs, error messages.
 */

/** Everything is off without POSTHOG_KEY. */
export interface AnalyticsConfig {
	/** The PostHog project's key. */
	POSTHOG_KEY?: string;
	/** Another address to send to, for trying it out against a fake server. */
	POSTHOG_HOST?: string;
}

export const POSTHOG_HOST = 'https://eu.i.posthog.com';

/** PostHog may be slow or down: give up quickly. */
const TIMEOUT_MS = 3000;

/**
 * Who did it. Null: someone signed out. `analyticsId` is a random ID kept for usage events only
 * (`newAnalyticsId`), and null once the user has turned them off: then nothing is sent.
 */
export type Who = { analyticsId: string | null } | null;

/** Marked "a_", so a user ID passed by mistake is refused. */
export const newAnalyticsId = () => `a_${crypto.randomUUID().replaceAll('-', '')}`;
const ANALYTICS_ID = /^a_[0-9a-f]{32}$/;

/** Turns what the caller passed (`In`) into what's sent, or undefined to leave the field out. */
type Field<In> = { (value: unknown): string | number | boolean | undefined; takes?: In };

const oneOf =
	<const T extends string>(...allowed: T[]): Field<T> =>
	(value) =>
		allowed.find((a) => a === value);
const flag: Field<boolean> = (value) => (typeof value === 'boolean' ? value : undefined);
const count: Field<number> = (value) => (typeof value === 'number' && value >= 0 && value < 1e9 ? Math.round(value) : undefined);
/** The same value every time, whatever is passed. */
const always =
	(value: string): Field<undefined> =>
	() =>
		value;

/** Apps register their own names, which could say anything: only these labels are sent. */
const APPS: [RegExp, string][] = [
	[/^website$/i, 'website'],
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
const app: Field<string | null | undefined> = (value) => APPS.find(([name]) => typeof value === 'string' && name.test(value))?.[1] ?? 'other';

/** Takes the whole Referer address and keeps the hostname, of other sites only. */
const site: Field<string | null> = (value) => {
	if (typeof value !== 'string' || !/^https?:\/\//.test(value) || !URL.canParse(value)) return undefined;
	const { hostname } = new URL(value);
	// Ends in letters: a domain, not an IP address or localhost.
	return /\.[a-z]+$/.test(hostname) && !/(^|\.)mybrian\.dev$/.test(hostname) ? hostname : undefined;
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

const provider = oneOf('google', 'github', 'apple');
const visibility = oneOf('private', 'public');
const invitation = { by: oneOf('username', 'email'), role: oneOf('editor', 'viewer') };

/** Every event we send, with its fields. All of them also carry the app and the environment. */
export const EVENTS = {
	// Getting started
	page_viewed: { route: oneOf(...ROUTES), referrer: site },
	sign_in_started: { provider },
	sign_in_failed: { provider, reason: oneOf('cancelled', 'expired', 'not_allowed', 'provider_error') },
	signed_up: { provider, invited: flag },
	username_chosen: {},
	setup_step_done: { step: oneOf(...SETUP_STEPS) },
	// Connecting
	app_approval_shown: {},
	app_approved: {},
	app_denied: {},
	app_disconnected: { days_connected: count },
	first_obsidian_sync: {},
	// Using it. The first is PostHog's own event, with the property names of @posthog/mcp, so that
	// their MCP view works. That package also sends inputs, results and error messages: we don't.
	$mcp_tool_call: {
		$mcp_tool_name: oneOf(...TOOLS),
		$mcp_resource_name: oneOf(...TOOLS),
		$mcp_is_error: flag,
		$mcp_duration_ms: count,
		$mcp_client_name: app,
		$mcp_server_name: always('brian'),
		$mcp_interface: always('mcp'),
		$mcp_source: always('posthog_mcp_analytics')
	},
	first_agent_page_saved: { hours_since_sign_up: count },
	session_log_written: {},
	session_log_reminder_sent: {},
	obsidian_active: {},
	undo_used: { change: oneOf(...CHANGES) },
	// Sharing
	subbrian_created: { visibility },
	subbrian_deleted: { visibility },
	invitation_sent: invitation,
	invitation_accepted: invitation,
	invitation_declined: invitation,
	public_subbrian_joined: {},
	friend_added: {},
	// Leaving and trouble
	account_deleted: { days_since_sign_up: count },
	notes_exported: {},
	limit_hit: { limit: oneOf('mcp', 'authorize', 'app_registration', 'sign_in', 'website_changes') }
} as const satisfies Record<string, Record<string, Field<unknown>>>;

export type EventName = keyof typeof EVENTS;

type Takes<F> = F extends Field<infer In> ? In : never;
type Sent<E extends EventName> = (typeof EVENTS)[E];
/** What a caller passes for an event. Fields that are always the same are left out. */
export type EventFields<E extends EventName> = { app: string | null | undefined } & {
	[K in keyof Sent<E> as Takes<Sent<E>[K]> extends undefined ? never : K]: Takes<Sent<E>[K]>;
};

/**
 * Never tied to a person, whoever did it: page views and sign-ins by choice, and a deleted account
 * because the person is being deleted too.
 */
const ANONYMOUS = new Set<EventName>(['page_viewed', 'sign_in_started', 'sign_in_failed', 'account_deleted']);

const environment = (origin: string) => (origin === 'https://mybrian.dev' ? 'prod' : origin === 'https://dev.mybrian.dev' ? 'dev' : 'local');

/** The event as PostHog gets it, or null when nothing may be sent. */
export function buildEvent<E extends EventName>(origin: string, who: Who, event: E, fields: EventFields<E>) {
	if (!Object.hasOwn(EVENTS, event) || who?.analyticsId === null) return null;
	const anonymous = !who || ANONYMOUS.has(event);
	if (!anonymous && !ANALYTICS_ID.test(who.analyticsId!)) return null;

	const properties: Record<string, string | number | boolean> = { environment: environment(origin), $geoip_disable: true };
	for (const [name, clean] of Object.entries({ app, ...EVENTS[event] } as Record<string, Field<unknown>>)) {
		const value = clean((fields as Record<string, unknown>)[name]);
		if (value !== undefined) properties[name] = value;
	}
	// Without a person: a new ID each time, so two events can't be tied together.
	if (anonymous) properties.$process_person_profile = false;
	return {
		event,
		distinct_id: anonymous ? crypto.randomUUID() : who.analyticsId!,
		uuid: crypto.randomUUID(),
		timestamp: new Date().toISOString(),
		properties
	};
}

/**
 * Sends one usage event. Hand the promise to `waitUntil`, so nobody waits for it. It never rejects:
 * PostHog being down only leaves a line in our logs.
 */
export async function capture<E extends EventName>(config: AnalyticsConfig, origin: string, who: Who, event: E, fields: EventFields<E>): Promise<void> {
	if (!config.POSTHOG_KEY) return;
	try {
		const built = buildEvent(origin, who, event, fields);
		if (!built) return;
		const response = await fetch(`${config.POSTHOG_HOST || POSTHOG_HOST}/batch/`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ api_key: config.POSTHOG_KEY, batch: [built], sent_at: new Date().toISOString() }),
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		await response.body?.cancel();
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
	} catch (error) {
		console.warn({ level: 'warn', event: 'analytics.failed', name: event, reason: error instanceof Error ? error.message : String(error) });
	}
}

const lastTold = new Map<string, number>();

/**
 * True the first time for `key`, then false for a minute. Someone hammering a rate limit must not
 * become a flood of events. Kept in memory, so it's per running copy of the Worker.
 */
export function firstThisMinute(key: string, now = Date.now()): boolean {
	if (now - (lastTold.get(key) ?? 0) < 60_000) return false;
	if (lastTold.size >= 1000) lastTold.clear();
	lastTold.set(key, now);
	return true;
}
