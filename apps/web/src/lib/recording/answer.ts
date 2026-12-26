/**
 * The visitor's answer to "may we record how you use our public pages?", and what it covers. Kept in
 * this browser only: just the answer and the day, so that we can ask again after a year.
 */
export type Answer = 'yes' | 'no';

/** Clicks, scrolling, errors and page speed are counted here after a yes. */
export const PUBLIC = ['/', '/about', '/login', '/(legal)/privacy', '/(legal)/terms'] as const;
export type PublicRoute = (typeof PUBLIC)[number];
/** The ones that are also filmed. Here the route is the address. */
export const FILMED = ['/', '/about', '/login'] as const satisfies PublicRoute[];

export const isPublic = (route: string | null | undefined): route is PublicRoute => PUBLIC.some((r) => r === route);
export const isFilmed = (route: string | null | undefined): boolean => FILMED.some((r) => r === route);

const ANSWER = 'brian-recording';
/** Two random IDs, so that a visit hangs together when a page is reloaded. Gone when the tab closes. */
const VISIT = 'brian-visit';
const YEAR = 365 * 24 * 60 * 60 * 1000;

/** The answer in what was stored ("yes 2026-12-26"), or null when it's time to ask. */
export function parseAnswer(stored: string | null, now = Date.now()): Answer | null {
	const [, answer, day] = /^(yes|no) (\d{4}-\d\d-\d\d)$/.exec(stored ?? '') ?? [];
	const age = now - Date.parse(day);
	return age >= 0 && age < YEAR ? (answer as Answer) : null;
}

/** A browser that sends Global Privacy Control has already said no. */
export const refusedByBrowser = () => (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true;

export function readAnswer(): Answer | null {
	if (refusedByBrowser()) return 'no';
	try {
		return parseAnswer(localStorage.getItem(ANSWER));
	} catch {
		return null; // Storage is blocked.
	}
}

export function saveAnswer(answer: Answer): void {
	try {
		localStorage.setItem(ANSWER, `${answer} ${new Date().toISOString().slice(0, 10)}`);
	} catch {
		// Storage is blocked: the answer holds until the page closes.
	}
}

export interface Visit {
	visitor: string;
	session: string;
}

export function readVisit(): Visit | undefined {
	try {
		return JSON.parse(sessionStorage.getItem(VISIT) ?? 'null') ?? undefined;
	} catch {
		return undefined;
	}
}

/** Null forgets the visit. */
export function saveVisit(visit: Visit | null): void {
	try {
		if (visit) sessionStorage.setItem(VISIT, JSON.stringify(visit));
		else sessionStorage.removeItem(VISIT);
	} catch {
		// Storage is blocked: a reload starts a new visit.
	}
}
