import type { CaptureResult } from 'posthog-js/dist/module.slim.no-external';
import { FILMED, PUBLIC } from './answer.ts';

/**
 * Everything PostHog's script wants to send from the browser goes through `filter`: events and
 * properties that aren't listed here are dropped, whoever added them. The events our own servers
 * send have their list in packages/shared/src/analytics.ts.
 */

/** The value to send, or undefined to refuse it. */
type Check = (value: unknown) => string | number | undefined;

const oneOf =
	<const T extends string | number>(allowed: readonly T[]): Check =>
	(value) =>
		allowed.find((a) => a === value);
const amount =
	(decimals: number): Check =>
	(value) =>
		typeof value === 'number' && value >= 0 && value < 1e9 ? Number(value.toFixed(decimals)) : undefined;

/** The buttons and links we count, named by their `data-count`. */
export const BUTTONS = [
	'header_how_it_works',
	'header_github',
	'header_sign_in',
	'front_get_brian',
	'front_how_it_works',
	'about_get_started',
	'about_how_it_works',
	'login_google',
	'login_github',
	'login_apple'
] as const;

/** JavaScript's own kinds of errors: a name someone made up could say anything. */
const ERRORS = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'DOMException'] as const;
/** A file of ours with line and column. Errors from elsewhere, such as browser extensions, are not our business. */
const code: Check = (value) => (typeof value === 'string' && /^\/_app\/immutable\/[\w./-]+\.js:\d+:\d+$/.test(value) ? value : undefined);

/** Every event besides the recording itself. The last one has PostHog's own names, for their page speed view. */
export const EVENTS: Record<string, Record<string, Check>> = {
	button_clicked: { button: oneOf(BUTTONS) },
	page_scrolled: { percent: oneOf([25, 50, 75, 100]) },
	browser_error: { type: oneOf(ERRORS), code },
	$web_vitals: {
		$web_vitals_LCP_value: amount(0),
		$web_vitals_FCP_value: amount(0),
		$web_vitals_INP_value: amount(0),
		$web_vitals_CLS_value: amount(3)
	}
};

/** One step of a recording (rrweb's event). */
interface Step {
	type: number;
	data: { href?: string; tag?: string; payload?: { href?: string } };
}
const META = 4;
const CUSTOM = 5;

/** The address without query string, or undefined when it's not a page we film. */
const filmed = (href: string | undefined) => {
	if (!href || !URL.canParse(href)) return undefined;
	const { origin, pathname } = new URL(href);
	return FILMED.some((page) => page === pathname) ? origin + pathname : undefined;
};

/** The recording without what PostHog adds to it: its settings, console logs, network requests. */
function steps(data: unknown): Step[] | undefined {
	if (!Array.isArray(data)) return undefined;
	const kept: Step[] = [];
	for (const step of data as Step[]) {
		if (step.type === META) {
			const href = filmed(step.data.href);
			if (!href) return undefined; // The film of another page.
			kept.push({ ...step, data: { ...step.data, href } });
		} else if (step.type === CUSTOM) {
			const href = step.data.tag === '$url_changed' && filmed(step.data.payload?.href);
			if (href) kept.push({ ...step, data: { tag: step.data.tag, payload: { href } } });
		} else if (step.type < META) kept.push(step);
	}
	return kept.length ? kept : undefined;
}

/** What may be sent of `sent`, or null for nothing. `environment` is dev or prod. */
export function filter(sent: CaptureResult | null, environment: string): CaptureResult | null {
	if (!sent) return null;
	const given = sent.properties;
	const properties: Record<string, unknown> = {
		environment,
		app: 'website',
		// PostHog needs these: the project's key, and the random IDs that hold a visit together.
		token: given.token,
		distinct_id: given.distinct_id,
		$session_id: given.$session_id,
		$window_id: given.$window_id,
		$process_person_profile: false,
		$geoip_disable: true
	};

	if (sent.event === '$snapshot') {
		const data = steps(given.$snapshot_data);
		if (!data) return null;
		Object.assign(properties, {
			$snapshot_data: data,
			$snapshot_bytes: given.$snapshot_bytes,
			$lib: given.$lib,
			$lib_version: given.$lib_version
		});
	} else {
		if (!Object.hasOwn(EVENTS, sent.event)) return null;
		properties.route = oneOf(PUBLIC)(given.route);
		if (!properties.route) return null;
		const before = Object.keys(properties).length;
		for (const [name, check] of Object.entries(EVENTS[sent.event])) {
			const value = check(given[name]);
			if (value !== undefined) properties[name] = value;
			else if (sent.event !== '$web_vitals') return null; // Without it the event says nothing.
		}
		if (Object.keys(properties).length === before) return null;
	}
	return { uuid: sent.uuid, event: sent.event, properties, timestamp: sent.timestamp };
}
