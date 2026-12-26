import type { Browser, Device } from '@brian/shared';

/**
 * What kind of device and browser a page view came from, out of the User-Agent. The names are the
 * few in analytics-events.ts: the User-Agent itself says much more, and is never sent.
 */

/** In this order: Edge says it's Chrome too, and Chrome says it's Safari. */
const BROWSERS: [RegExp, Browser][] = [
	[/\bEdg(?:e|A|iOS)?\//, 'Edge'],
	[/\bOPR\/|\bOPT\//, 'Opera'],
	[/\bSamsungBrowser\//, 'Samsung Internet'],
	[/\bFirefox\/|\bFxiOS\//, 'Firefox'],
	[/\bChrome\/|\bCriOS\//, 'Chrome'],
	[/\bVersion\/[\d.]+.*\bSafari\//, 'Safari']
];

export const browserOf = (userAgent: string): Browser => BROWSERS.find(([name]) => name.test(userAgent))?.[1] ?? 'other';

/** Newer iPads say they're a Mac, so they count as computers. */
export function deviceOf(userAgent: string): Device {
	if (/iPad|Tablet|Android(?!.*Mobile)/i.test(userAgent)) return 'tablet';
	return /Mobi|iPhone|iPod/i.test(userAgent) ? 'phone' : 'computer';
}

/** Search engines, link previews and scripts that say so. */
export const isBot = (userAgent: string): boolean => !userAgent || /bot|crawl|spider|slurp|preview|headless|monitor|scan|curl|wget|python|java\/|go-http|axios|node/i.test(userAgent);

/** Addresses that only someone looking for holes asks for: Brian has none of them. */
export const isScan = (path: string): boolean =>
	/\.(?:php\d?|aspx?|jsp|cgi|env|git|sql|bak|old|zip|gz|ya?ml|ini|conf|log|xml)(?:[/.]|$)|\/\.|\/(?:wp-|wordpress|cgi-bin|phpmyadmin|vendor|actuator|xmlrpc)/i.test(path);
