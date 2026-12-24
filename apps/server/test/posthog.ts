import { env } from 'cloudflare:workers';
import { onTestFinished, vi } from 'vitest';

/** One request to PostHog, as sent. */
export interface Sent {
	url: string;
	headers: Record<string, string>;
	/** The body, exactly. */
	raw: string;
	body: any;
}

/**
 * Configures PostHog for one test and stands in for it: requests are kept in `sent` and answered
 * by `answer`, which gets the address. Nothing leaves the machine.
 */
export function fakePostHog(answer: (url: string) => Response | Promise<Response> = () => Response.json({ status: 'Ok' })) {
	const sent: Sent[] = [];
	const settings = { POSTHOG_KEY: 'phc_test', POSTHOG_PRIVATE_KEY: 'phx_test', POSTHOG_PROJECT_ID: '42' };
	Object.assign(env, settings);
	const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
		const raw = String(init?.body ?? '');
		sent.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers)), raw, body: JSON.parse(raw) });
		return answer(String(url));
	});
	onTestFinished(() => {
		spy.mockRestore();
		for (const name of Object.keys(settings)) delete (env as unknown as Record<string, unknown>)[name];
	});
	/** The events sent so far, of one kind if named. */
	const events = (name?: string): any[] => sent.flatMap((s) => s.body.batch ?? []).filter((e) => !name || e.event === name);
	/** The requests to delete people. */
	const deletions = () => sent.filter((s) => s.url.includes('/persons/'));
	return { sent, events, deletions };
}
