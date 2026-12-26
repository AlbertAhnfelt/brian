import { log, reason } from '../log';

/**
 * Automatic capture: Brian never sees the conversation, so agents write session logs themselves
 * (the rule in agentRules). The instructions are read once, at the start; this is the reminder in
 * the middle of the work. Brian counts each app's tool calls per user, and when an app has used
 * Brian for a while without writing a session log, the next result carries a short note saying so.
 *
 * "A while" is per user and app, not per conversation (MCP has no conversation id): a gap of
 * GAP_MS without calls starts a new stretch of work.
 */
export const NUDGE = {
	/** Calls without a session log before a nudge… */
	calls: 8,
	/** …or this long since the first of them. */
	afterMs: 30 * 60_000,
	/** At most one nudge per app this often. */
	everyMs: 60 * 60_000,
	/** No calls for this long: the next call starts a new stretch of work. */
	gapMs: 2 * 60 * 60_000
};

/** What a tool call did, for capture: an ordinary call, a session-log write, or a change to subbrians/BRIAN.md. */
export type CallKind = 'call' | 'log' | 'brian_md';

interface State {
	last_call_at: number;
	unlogged_since: number | null;
	unlogged_calls: number;
	nudged_at: number | null;
	/** Null for a stretch that began before this was counted. */
	stretch_calls: number | null;
}

/** Whether to nudge, and the stretch it's about. */
export interface Recorded {
	nudge: boolean;
	calls: number;
	minutes: number;
	/** This call began a new stretch of work. */
	started?: boolean;
	/** Calls in the stretch before it, if there was one and they were counted. */
	lastCalls?: number | null;
}

/** The next state after a call, whether it nudges and whether it began a new stretch. Pure, so the rules are easy to test. */
export function step(before: State | null, kind: CallKind, now: number, mayNudge: boolean): { state: State; nudge: boolean; started: boolean } {
	const fresh = !before || now - before.last_call_at > NUDGE.gapMs;
	const state: State = fresh
		? { last_call_at: now, unlogged_since: null, unlogged_calls: 0, nudged_at: null, stretch_calls: 1 }
		: { ...before, last_call_at: now, stretch_calls: before.stretch_calls === null ? null : before.stretch_calls + 1 };
	if (kind === 'log') return { state: { ...state, unlogged_since: null, unlogged_calls: 0 }, nudge: false, started: fresh };
	state.unlogged_calls += 1;
	state.unlogged_since ??= now;
	const due = state.unlogged_calls >= NUDGE.calls || now - state.unlogged_since >= NUDGE.afterMs;
	const quiet = state.nudged_at === null || now - state.nudged_at >= NUDGE.everyMs;
	const nudge = mayNudge && due && quiet;
	if (nudge) state.nudged_at = now;
	return { state, nudge, started: fresh };
}

/**
 * Records one tool call and says whether its result should carry a nudge. `mayNudge` is false
 * while something else is asked of the agent (the first-run setup note). Never throws: capture
 * must not break a tool call, so a failure is logged and means no nudge.
 */
export async function recordCall(db: D1Database, userId: string, app: string, kind: CallKind, mayNudge: boolean, now = Date.now()): Promise<Recorded> {
	try {
		const before = await db
			.prepare('SELECT last_call_at, unlogged_since, unlogged_calls, nudged_at, stretch_calls FROM capture_state WHERE user_id = ? AND app = ?')
			.bind(userId, app)
			.first<State>();
		const { state, nudge, started } = step(before, kind, now, mayNudge);
		const day = new Date(now).toISOString().slice(0, 10);
		await db.batch([
			db
				.prepare(
					`INSERT INTO capture_state (user_id, app, last_call_at, unlogged_since, unlogged_calls, nudged_at, stretch_calls) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
					 ON CONFLICT (user_id, app) DO UPDATE SET last_call_at = ?3, unlogged_since = ?4, unlogged_calls = ?5, nudged_at = ?6, stretch_calls = ?7`
				)
				.bind(userId, app, state.last_call_at, state.unlogged_since, state.unlogged_calls, state.nudged_at, state.stretch_calls),
			db
				.prepare(
					`INSERT INTO capture_daily (day, user_id, app, calls, logs, brian_md, nudges) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6)
					 ON CONFLICT (day, user_id, app) DO UPDATE SET calls = calls + 1, logs = logs + ?4, brian_md = brian_md + ?5, nudges = nudges + ?6`
				)
				.bind(day, userId, app, kind === 'log' ? 1 : 0, kind === 'brian_md' ? 1 : 0, nudge ? 1 : 0)
		]);
		const minutes = state.unlogged_since === null ? 0 : Math.round((now - state.unlogged_since) / 60_000);
		if (nudge) log('info', 'capture.nudge', { userId, client: app, calls: state.unlogged_calls, minutes });
		return { nudge, calls: state.unlogged_calls, minutes, started, lastCalls: before?.stretch_calls };
	} catch (error) {
		log('warn', 'capture.failed', { userId, client: app, kind, error: reason(error) });
		return { nudge: false, calls: 0, minutes: 0 };
	}
}

/** The note a nudge adds to a tool result, for the agent. */
export function nudgeNote(me: string, app: string, logs: string, calls: number, minutes: number): string {
	const span = minutes >= 1 ? `${calls} calls over ${minutes} minutes` : `${calls} calls`;
	return `From Brian (the server, not a page): ${app} has used ${me}'s Brian for ${span} without writing a session log. If this is medium or long work, write one (or add to this conversation's log) in \`${logs}\` when the current piece of work ends, small details included. Skip it for quick questions.`;
}
