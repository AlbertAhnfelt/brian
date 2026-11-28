/**
 * Structured logs: one JSON object per event, so Workers Logs can filter and count by field
 * (`event`, `reason`, `userId`, …). Never pass tokens, tickets, page text or email addresses.
 */
export type Level = 'info' | 'warn' | 'error';

export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
	const entry = { level, event, ...fields };
	if (level === 'error') console.error(entry);
	else if (level === 'warn') console.warn(entry);
	else console.log(entry);
}

/** A short, safe description of an error for a log field. */
export function reason(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
