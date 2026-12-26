import { SessionReplayExtensions } from 'posthog-js/dist/extension-bundles';
import { PostHog, type PostHogConfig } from 'posthog-js/dist/module.slim.no-external';
// Brings the recorder with us. PostHog's script would otherwise fetch it from their servers.
import 'posthog-js/dist/posthog-recorder';
import { onCLS, onFCP, onINP, onLCP, type Metric } from 'web-vitals';
import { isFilmed, readVisit, saveVisit, type PublicRoute } from './answer.ts';
import { filter } from './filter.ts';

/**
 * PostHog in the browser: a film of a few public pages, and counts of what people do on them. Only
 * loaded after a yes, by Recording.svelte. PostHog's own settings page can't turn on more than this:
 * its script gets its settings from here, and `filter` checks everything it sends.
 */

export interface Settings {
	/** The PostHog project's key. */
	key: string;
	host: string;
	environment: string;
}

export interface Recorder {
	/** The visitor is on this page now. Null: stop filming at once, before another page shows. */
	at(route: PublicRoute | null): void;
	/** Stops everything, and drops what isn't sent yet. */
	stop(): void;
}

/** PostHog's script would ask its servers for this. */
const remoteConfig = { sessionRecording: { endpoint: '/s/' }, supportedCompression: ['gzip-js'], hasFeatureFlags: false };

/** `landed`: the page the browser loaded in full. Page speed is about that one. */
export function start({ key, host, environment }: Settings, landed: string | null): Recorder {
	let stopped = false;
	let filming = false;
	let route: PublicRoute | null = null;
	const listening = new AbortController();
	const { signal } = listening;

	(window as { _POSTHOG_REMOTE_CONFIG?: unknown })._POSTHOG_REMOTE_CONFIG = { [key]: { config: remoteConfig, siteApps: [] } };
	const visit = readVisit();
	const posthog = new PostHog();
	posthog.init(key, {
		api_host: host,
		extensionClasses: SessionReplayExtensions as PostHogConfig['extensionClasses'],
		before_send: (sent) => (stopped || (sent?.event === '$snapshot' && !filming) ? null : filter(sent, environment)),
		// Nothing is stored on the device besides our own `Visit`, and nobody gets a profile.
		persistence: 'memory',
		bootstrap: visit && { distinctID: visit.visitor, sessionID: visit.session },
		person_profiles: 'never',
		// Sent right away, so that nothing is waiting when someone says no.
		request_batching: false,
		disable_session_recording: true,
		session_recording: {
			maskAllInputs: true,
			maskTextSelector: '[contenteditable], [contenteditable] *',
			// Links can carry where someone was going, as in /login?next=….
			maskAttributeFn: (name, value) => (['href', 'src', 'action'].includes(name) ? value.replace(/[?#].*/s, '') : value),
			recordHeaders: false,
			recordBody: false,
			captureCanvas: { recordCanvas: false },
			recordCrossOriginIframes: false,
			// Left readable for `filter`. Requests are compressed anyway.
			compress_events: false
		},
		enable_recording_console_log: false,
		capture_performance: false,
		autocapture: false,
		rageclick: false,
		capture_pageview: false,
		capture_pageleave: false,
		capture_heatmaps: false,
		capture_dead_clicks: false,
		capture_exceptions: false,
		disable_surveys: true,
		disable_scroll_properties: true,
		disableDeviceModel: true,
		save_referrer: false,
		save_campaign_params: false,
		advanced_disable_flags: true,
		disable_external_dependency_loading: true,
		debug: false
	});
	posthog.onSessionId((session) => {
		if (!stopped) saveVisit({ visitor: posthog.get_distinct_id(), session });
	});

	document.addEventListener(
		'click',
		({ target }) => {
			const button = target instanceof Element && target.closest<HTMLElement>('[data-count]')?.dataset.count;
			if (button) posthog.capture('button_clicked', { route, button });
		},
		// Before the click is handled: it may lead away from the page.
		{ signal, capture: true }
	);

	let seen = 0;
	const scrolled = () => {
		const { scrollTop, clientHeight, scrollHeight } = document.documentElement;
		const percent = ((scrollTop + clientHeight + 1) / scrollHeight) * 100;
		for (const step of [25, 50, 75, 100]) {
			if (step > seen && step <= percent) posthog.capture('page_scrolled', { route, percent: (seen = step) });
		}
	};
	document.addEventListener('scroll', scrolled, { signal, passive: true });

	const errors = new Set<string>();
	const failed = (error: unknown) => {
		const { name, stack } = error instanceof Error || error instanceof DOMException ? error : {};
		// The first line of the stack that is in one of our files. Never the message: it could say anything.
		const code = stack?.match(/\/_app\/immutable\/[\w./-]+\.js:\d+:\d+/)?.[0];
		if (!code || errors.has(code)) return;
		errors.add(code);
		posthog.capture('browser_error', { route, type: name, code });
	};
	window.addEventListener('error', ({ error }) => failed(error), { signal });
	window.addEventListener('unhandledrejection', ({ reason }) => failed(reason), { signal });

	const speed = ({ name, value }: Metric) => posthog.capture('$web_vitals', { route: landed, [`$web_vitals_${name}_value`]: value });
	for (const measure of [onLCP, onFCP, onINP, onCLS]) measure(speed);

	return {
		at(next) {
			if (next && next !== route) {
				route = next;
				seen = 0;
			}
			if (isFilmed(next) === filming) return;
			if (filming) {
				posthog.stopSessionRecording();
				filming = false;
			} else {
				filming = true;
				posthog.startSessionRecording();
			}
		},
		stop() {
			stopped = true;
			listening.abort();
			posthog.capture = () => undefined;
			// Shutting down sends what failed and was waiting for another try, unless it can't.
			posthog._send_request = () => {};
			posthog.shutdown();
			// Nor may a request that is on its way now be tried again if it fails.
			posthog.__loaded = false;
			saveVisit(null);
		}
	};
}
