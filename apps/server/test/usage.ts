import type { Outcome } from '@brian/shared';
import { expect, vi } from 'vitest';
import { call, connect, signedInUser, tool } from './helpers';
import type { fakePostHog } from './posthog';

/** What the tests of usage events share. */

let seq = 0;

/** A signed-in user with an app connected, before PostHog is configured, so that only the test's own events show up. */
export async function person(name: string, app = 'Claude') {
	const username = `${name}${++seq}`;
	const email = `${username}@example.com`;
	const { user, jar } = await signedInUser(email, username);
	return { user, jar, token: await connect(jar, app), username, email };
}

export function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(outcome.message);
	return outcome.value;
}

/** Events are sent after the response: waits for one, then returns all of that kind. */
type PostHog = ReturnType<typeof fakePostHog>;
export async function arrived(posthog: PostHog, name: string, count = 1): Promise<any[]> {
	await vi.waitFor(() => expect(posthog.events(name).length).toBeGreaterThanOrEqual(count), { timeout: 3000 });
	return posthog.events(name);
}

/** Waits until everything already on its way has arrived, by sending something after it. */
export async function settled(posthog: PostHog) {
	const other = await person('last');
	await tool(other.token, 'whoami');
	await vi.waitFor(() => expect(posthog.events('$mcp_tool_call').some((e) => e.distinct_id === other.user.analyticsId)).toBe(true), { timeout: 3000 });
	return posthog.sent.filter((s) => !s.raw.includes(other.user.analyticsId!));
}

export const sync = (token: string, headers: Record<string, string> = {}) =>
	call('/mcp/sync', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Brian-Layout': 'subbrians', ...headers } });
export const common = { environment: 'local', $geoip_disable: true };
