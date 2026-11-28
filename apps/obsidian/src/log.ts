import type { DataAdapter } from 'obsidian';

export type Level = 'info' | 'warn' | 'error';

export interface LogEntry {
	at: number;
	level: Level;
	event: string;
	fields?: Record<string, unknown>;
}

export type LogFn = (level: Level, event: string, fields?: Record<string, unknown>) => void;

/** Entries kept: about a week of normal use. */
const MAX_ENTRIES = 3000;
const SAVE_DELAY_MS = 2000;

/**
 * What the plugin did and why, kept in the plugin's own folder (.obsidian/plugins/brian/log.jsonl),
 * which Brian never syncs. It survives restarts, so a sign-out or a merge can be explained later.
 * Never log tokens, tickets or note text: paths and reasons only.
 */
export class PluginLog {
	private entries: LogEntry[] = [];
	private timer: number | null = null;

	constructor(
		private adapter: DataAdapter,
		private path: string
	) {}

	async load(): Promise<void> {
		try {
			if (!(await this.adapter.exists(this.path))) return;
			const lines = (await this.adapter.read(this.path)).split('\n').filter(Boolean);
			this.entries = lines.flatMap((line) => {
				try {
					return [JSON.parse(line) as LogEntry];
				} catch {
					return [];
				}
			});
		} catch (error) {
			console.warn('Brian: could not read the log', error);
		}
	}

	readonly write: LogFn = (level, event, fields) => {
		const entry: LogEntry = { at: Date.now(), level, event, ...(fields && Object.keys(fields).length ? { fields } : {}) };
		this.entries.push(entry);
		if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
		const line = `Brian ${event}`;
		if (level === 'error') console.error(line, fields ?? '');
		else if (level === 'warn') console.warn(line, fields ?? '');
		else console.debug(line, fields ?? '');
		this.timer ??= window.setTimeout(() => void this.save(), SAVE_DELAY_MS);
	};

	async save(): Promise<void> {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		try {
			await this.adapter.write(this.path, this.entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
		} catch (error) {
			console.warn('Brian: could not save the log', error);
		}
	}

	recent(count: number): LogEntry[] {
		return this.entries.slice(-count).reverse();
	}

	/** The whole log as text, for copying into a bug report. */
	text(): string {
		return this.entries.map(format).join('\n');
	}

	async clear(): Promise<void> {
		this.entries = [];
		await this.save();
	}
}

export function format(entry: LogEntry): string {
	const fields = entry.fields ? ` ${JSON.stringify(entry.fields)}` : '';
	return `${new Date(entry.at).toISOString()} ${entry.level.toUpperCase()} ${entry.event}${fields}`;
}
