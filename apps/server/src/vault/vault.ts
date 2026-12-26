import { DurableObject } from 'cloudflare:workers';
import { capture, formatBytes, LEGACY_FOLDER, LIMITS, loginAllowed, SUBBRIANS, withRules } from '@brian/shared';
import {
	applySplices,
	decodeFrame,
	encodeFrame,
	MAX_PULL,
	PAGE_ID,
	splices,
	TEXT,
	type ErrorCode,
	type FeedEntry,
	type PulledPage,
	type Reply,
	type Role,
	type Splice
} from '@brian/sync';
import * as Y from 'yjs';
import { crashed, quietly, usageOf } from '../analytics';
import { log } from '../log';
import { pluginFields, syncRefused, ticketInfo, type PluginInfo, type SyncRefusal } from '../sync/plugin';
import {
	checkMarkdown,
	checkSize,
	foldPath,
	ftsQuery,
	normalizePath,
	normalizePrefix,
	normalizeText,
	numbered,
	repairPath,
	VaultError
} from './paths';
import { bestLine, insertion, linesOf, markLine, queryWords, wordsIn } from './lines';

export interface Page {
	/** Stable across renames. */
	id: string;
	path: string;
	content: string;
	etag: string;
	updatedAt: number;
	/** Set on a write when the owner's storage is nearly full: worth telling the user. */
	warning?: string;
}

/** A page in an export: no id, and trashed pages have no etag. */
export type ExportedPage = Omit<Page, 'id'>;

/** A page in a folder about to move to another brian. */
export interface FolderEntry {
	path: string;
	/** The path inside the folder. */
	rel: string;
	/** Size of its content in UTF-8 bytes. */
	bytes: number;
}

export interface Listing {
	folders: string[];
	files: string[];
}

export type SearchHit = {
	path: string;
	snippet: string;
	/** BM25 rank, nudged up for recent pages: lower is better. Comparable enough across vaults to merge results. */
	score: number;
	/** When the page last changed (ms). */
	updatedAt: number;
	/** The 1-based line the match is on (the line holding most of the words), or null if no line holds a word as typed. */
	line: number | null;
	/** That line, shortened around the match, with the marks around each word: what agents see. */
	lineSnippet?: string;
};

/** How to search: only inside a folder or one page (`within`), and by relevance or newest first. */
export interface SearchOptions {
	/** A folder ("notes/", "" for everything) or one page ("notes/plan.md"): its matching lines. */
	within?: string;
	sort?: 'relevance' | 'recent';
}

/** How much a page just changed weighs over an old one, and how fast that fades (half-life in days). */
const RECENCY_BOOST = 0.5;
const RECENCY_HALF_LIFE_DAYS = 30;

/** Who made a change: the user, and what they used ("Obsidian", "Claude", "brian" for Brian itself). */
export interface Author {
	user: string;
	source: string;
}

/** One entry in the change feed: a page as it is now, or a page that was deleted. */
export type Change = { seq: number; id: string; path: string } & ({ deleted: false; etag: string } | { deleted: true });

export interface Changes {
	changes: Change[];
	/** Pass back as `since` to continue. */
	cursor: number;
	/** True if there may be more changes after `cursor`. */
	more: boolean;
}

/** One line of a page's history. Consecutive edits by the same author are merged into one. */
export interface HistoryEntry {
	action: 'create' | 'edit' | 'move' | 'delete' | 'restore';
	path: string;
	fromPath: string | null;
	user: string;
	source: string;
	at: number;
}

/**
 * Page changes made in one instant by one author with one action (a folder moved, a chunk of
 * pages copied), as one line on the Activity page. `at`, `user`, `source` and `action` name the
 * group, for `undo`.
 */
export interface ActivityGroup {
	at: number;
	user: string;
	source: string;
	action: HistoryEntry['action'];
	count: number;
	/** The page, or the deepest folder holding them all ("" for the root) when count > 1. */
	path: string;
	/** For a single page's move: where it was. */
	fromPath: string | null;
}

/** Writes Brian makes itself (templates, migrations). */
const BRIAN: Author = { user: '', source: 'brian' };
/** Edits by the same author to the same page within this window count as one in the history. */
const HISTORY_MERGE_MS = 5 * 60 * 1000;
/** Durable Object SQLite rows are capped at 2 MB, so Yjs state is stored in parts. */
const PART_BYTES = 512 * 1024;
const SCHEMA = 4;
/** Sync tickets work once, within this long of being issued. */
const TICKET_MS = 60 * 1000;
/** Largest Yjs state a page may grow to (its text is capped at LIMITS.pageBytes). */
const MAX_STATE_BYTES = 8 * 1024 * 1024;
/** A pull answer stops adding pages past this many bytes; the rest are marked `later`. */
const PULL_BYTES = 4 * 1024 * 1024;
/** How soon after a write a brian reports its size to D1 (and learns its owner's total). */
const REPORT_MS = 10 * 1000;

/** A device connected over a WebSocket, as stored on its socket (survives hibernation). */
interface Session {
	user: string;
	email: string;
	source: string;
	role: Role;
	/** For usage events. Not there on sockets opened by code from before them. */
	openedAt?: number;
	plugin?: PluginInfo;
}

/** The refusals that say something went wrong. The rest are how devices catch up with each other. */
const REFUSALS: Partial<Record<ErrorCode, SyncRefusal>> = { 'read-only': 'read_only', full: 'full', refused: 'refused', 'bad-request': 'bad_request' };

/** How the server closes a socket, on purpose. */
const CLOSED_BY_US = [4003, 4004];

/** A sync request refused with a protocol error code. */
class SyncError extends Error {
	constructor(
		readonly code: ErrorCode,
		message: string
	) {
		super(message);
	}
}
/** A write refused because the owner's storage is full. Sync keeps it and tries again later. */
export class StorageFull extends VaultError {
	constructor(message: string) {
		super(message, 'full');
	}
}

/** A replace_all with more matches than this is applied as one diff instead of one splice each. */
const MAX_EXACT_SPLICES = 200;
/** Most [[wikilinks]] resolved for one page. */
const MAX_RESOLVE = 500;

type PageRow = { id: string; path: string; content: string; etag: string; updated_at: number };

/**
 * One brian's pages. A user's personal brian is the Durable Object named by their user ID; a
 * subbrian is the one named by its brian ID ("b_…"). Each has its own SQLite database, so a
 * request routed to one brian can never reach another's pages. Subbrians store paths
 * relative to their own folder, so each member can mount them under any name.
 *
 * Every page has a stable id, its markdown, and its Yjs document (a CRDT, the form in which
 * edits from several devices merge). The two always agree: every write goes through the Yjs
 * document, and the markdown is what it reads. Search, MCP and export use the markdown.
 *
 * Every write takes the next number from a per-vault counter (`seq`), and deletes leave a
 * record, so a sync client can ask for everything that changed since the last number it saw.
 * Every write is also recorded, with its author, in the page's history.
 *
 * Paths are case-insensitive, like files on a Mac, Windows or a phone: a page keeps the casing it
 * was created with, any casing finds it, and a new page joins its folder's existing casing.
 *
 * Every method runs synchronous SQL with no awaits in between, so each call is atomic.
 */
export class Vault extends DurableObject<Env> {
	private sql = this.ctx.storage.sql;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.migrate();
	}

	private migrate(): void {
		const tables = new Set(this.sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray().map((r) => r.name));
		const version = tables.has('meta')
			? (this.sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'schema'`).toArray()[0]?.value ?? 1)
			: 0;
		if (version === SCHEMA) return;
		this.ctx.storage.transactionSync(() => {
			if (version === 0 || !tables.has('pages')) this.createSchema();
			else if (version === 1) this.upgradeFromV1();
			else if (version === 2) this.addTickets();
			this.indexHistoryByTime();
		});
	}

	/** Schema 4: the Activity page reads the history newest first, across pages. */
	private indexHistoryByTime(): void {
		this.sql.exec(`CREATE INDEX IF NOT EXISTS history_at ON history (at)`);
		this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)`, SCHEMA);
	}

	private createSchema(): void {
		this.sql.exec(`
			CREATE TABLE pages (
				id TEXT PRIMARY KEY,
				path TEXT NOT NULL UNIQUE,
				fold TEXT NOT NULL UNIQUE,
				content TEXT NOT NULL,
				etag TEXT NOT NULL,
				updated_at INTEGER NOT NULL,
				seq INTEGER NOT NULL
			);
			CREATE INDEX pages_seq ON pages (seq);
			CREATE TABLE ystate (
				page_id TEXT NOT NULL,
				part INTEGER NOT NULL,
				data BLOB NOT NULL,
				PRIMARY KEY (page_id, part)
			);
			CREATE TABLE deleted (
				id TEXT PRIMARY KEY,
				path TEXT NOT NULL,
				seq INTEGER NOT NULL,
				deleted_at INTEGER NOT NULL
			);
			CREATE INDEX deleted_seq ON deleted (seq);
			CREATE TABLE history (
				seq INTEGER PRIMARY KEY AUTOINCREMENT,
				page_id TEXT NOT NULL,
				action TEXT NOT NULL,
				path TEXT NOT NULL,
				from_path TEXT,
				user_id TEXT NOT NULL,
				source TEXT NOT NULL,
				at INTEGER NOT NULL
			);
			CREATE INDEX history_page ON history (page_id, seq);
			CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
			CREATE TABLE trash (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				page_id TEXT,
				path TEXT NOT NULL,
				content TEXT NOT NULL,
				deleted_at INTEGER NOT NULL
			);
			CREATE VIRTUAL TABLE pages_fts USING fts5(path, content, tokenize = 'porter unicode61');
		`);
		this.addTickets();
		// This vault's Yjs client id. Writes run one at a time, after loading the latest state,
		// so one id serves every server-side edit and keeps the documents' version vectors small.
		this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('client', ?)`, crypto.getRandomValues(new Uint32Array(1))[0] || 1);
	}

	/** Schema 3: one-time tickets that let a device open a sync WebSocket. */
	private addTickets(): void {
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS tickets (
				hash TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				email TEXT NOT NULL,
				source TEXT NOT NULL,
				role TEXT NOT NULL,
				expires_at INTEGER NOT NULL
			);
		`);
		this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)`, SCHEMA);
	}

	/**
	 * From the first schema (pages keyed by path, no Yjs): rebuild every page with an id and a
	 * Yjs document, under the path rules every device can store (see `normalizePath`). Paths are
	 * repaired, each folder gets one casing, pages that now clash become "name 2.md", and line
	 * endings become LF. The change feed starts over: no sync client existed before this.
	 * Never deletes a page: when unsure, keep.
	 */
	private upgradeFromV1(): void {
		const rows = this.sql.exec<{ path: string; content: string }>(`SELECT path, content FROM pages ORDER BY rowid`).toArray();
		const trash = this.sql
			.exec<{ path: string; content: string; deleted_at: number }>(`SELECT path, content, deleted_at FROM trash ORDER BY id`)
			.toArray();
		this.sql.exec(`DROP TABLE pages; DROP TABLE IF EXISTS deleted; DROP TABLE trash; DROP TABLE pages_fts; DELETE FROM meta;`);
		this.createSchema();

		// Valid paths claim their names first, so repairing a broken path never moves a good page.
		const valid = (path: string) => repairPath(path) === path;
		rows.sort((a, b) => Number(valid(b.path)) - Number(valid(a.path)));
		const folders = new Map<string, string>(); // folded folder prefix → the casing it keeps
		const taken = new Set<string>();
		for (const row of rows) {
			const segments = repairPath(row.path).split('/');
			for (let i = 1; i < segments.length; i++) {
				const folded = foldPath(segments.slice(0, i).join('/'));
				const kept = folders.get(folded);
				if (kept) segments.splice(0, i, ...kept.split('/'));
				else folders.set(folded, segments.slice(0, i).join('/'));
			}
			let target = segments.join('/');
			for (let n = 2; taken.has(foldPath(target)); n++) target = numbered(segments.join('/'), n);
			taken.add(foldPath(target));
			this.create(target, normalizeText(row.content), BRIAN);
		}
		for (const t of trash) {
			this.sql.exec(`INSERT INTO trash (path, content, deleted_at) VALUES (?, ?, ?)`, t.path, t.content, t.deleted_at);
		}
	}

	/** Folders and files directly under a prefix, like `ls`. */
	list(prefix = ''): Listing {
		const base = normalizePrefix(prefix);
		const depth = base.split('/').length - 1;
		const folders = new Set<string>();
		const files: string[] = [];
		const rows = this.sql.exec<{ path: string }>(
			`SELECT path FROM pages WHERE substr(fold, 1, length(?1)) = ?1 ORDER BY path`,
			foldPath(base)
		);
		for (const { path } of rows) {
			// By segments, not characters: lowercasing can change a string's length.
			const segments = path.split('/');
			if (segments.length === depth + 1) files.push(path);
			else folders.add(`${segments.slice(0, depth + 1).join('/')}/`);
		}
		return { folders: [...folders], files };
	}

	/** Full-text search over paths and contents, best matches first. `marks` go around each match in the snippet. */
	search(query: string, limit = 20, marks: [string, string] = ['**', '**'], options: SearchOptions = {}): SearchHit[] {
		const match = ftsQuery(query);
		if (!match) return [];
		const max = Math.min(Math.max(limit, 1), LIMITS.searchResults);
		const within = (options.within ?? '').trim();
		if (/\.md$/i.test(within)) return this.searchPage(within, query, max, marks);
		const folder = foldPath(normalizePrefix(within));
		const recent = options.sort === 'recent';
		// By relevance, more candidates than asked for, so the recency nudge can reorder them.
		const rows = this.sql
			.exec<{ path: string; snippet: string; score: number; updated_at: number }>(
				`SELECT f.path AS path, snippet(pages_fts, 1, ?1, ?2, '…', 16) AS snippet, bm25(pages_fts, 5.0, 1.0) AS score, p.updated_at AS updated_at
				 FROM pages_fts f JOIN pages p ON p.path = f.path
				 WHERE pages_fts MATCH ?3 AND substr(p.fold, 1, length(?4)) = ?4
				 ORDER BY ${recent ? 'p.updated_at DESC' : 'score'} LIMIT ?5`,
				marks[0],
				marks[1],
				match,
				folder,
				recent ? max : Math.min(max * 3, LIMITS.searchResults * 3)
			)
			.toArray();
		const now = Date.now();
		const hits = rows.map((r) => {
			const days = Math.max(0, now - r.updated_at) / 86_400_000;
			const nudge = 1 + RECENCY_BOOST * 0.5 ** (days / RECENCY_HALF_LIFE_DAYS);
			// BM25 is negative, better the lower: scaling it up moves a page up.
			return { path: r.path, snippet: r.snippet, score: r.score * nudge, updatedAt: r.updated_at, line: null as number | null, lineSnippet: undefined as string | undefined };
		});
		if (!recent) hits.sort((a, b) => a.score - b.score);
		const top = hits.slice(0, max);
		const words = queryWords(query);
		for (const hit of top) {
			const content = this.sql.exec<{ content: string }>(`SELECT content FROM pages WHERE path = ?`, hit.path).one().content;
			hit.line = bestLine(content, words);
			if (hit.line !== null) hit.lineSnippet = markLine(linesOf(content)[hit.line - 1], words, marks);
		}
		return top;
	}

	/**
	 * Search inside one page: its lines holding every word, in page order; or, if no line holds
	 * them all, the lines holding most of them. Like grep, with line numbers.
	 */
	private searchPage(path: string, query: string, limit: number, marks: [string, string]): SearchHit[] {
		const page = this.read(path);
		const words = queryWords(query);
		if (!words.length) return [];
		const counted = linesOf(page.content).map((text, i) => ({ text, line: i + 1, n: wordsIn(text, words) }));
		const most = Math.max(0, ...counted.map((c) => c.n));
		if (most === 0) return [];
		return counted
			.filter((c) => c.n === most)
			.slice(0, limit)
			.map((c) => {
				const snippet = markLine(c.text, words, marks);
				return { path: page.path, snippet, lineSnippet: snippet, score: -c.n, updatedAt: page.updatedAt, line: c.line };
			});
	}

	read(path: string): Page {
		const page = this.find(normalizePath(path));
		if (!page) throw new VaultError(`No page at "${path}".`, 'not_found');
		return page;
	}

	/**
	 * Creates a page (no `expectedEtag`; fails if it exists) or overwrites one (`expectedEtag`
	 * from read; fails if the page changed since).
	 */
	write(path: string, content: string, expectedEtag?: string, by: Author = BRIAN): Page {
		return this.warned(this.commit(() => {
			const key = normalizePath(path);
			const text = normalizeText(content);
			checkSize(text);
			const existing = this.find(key);
			if (expectedEtag === undefined && existing) {
				throw new VaultError(`"${existing.path}" already exists. Read it and pass its etag to overwrite it.`, 'exists');
			}
			if (expectedEtag !== undefined && !existing) throw new VaultError(`No page at "${key}" to overwrite.`, 'not_found');
			if (expectedEtag !== undefined && existing && existing.etag !== expectedEtag) {
				throw new VaultError(`"${existing.path}" changed since you read it. Read it again and retry.`, 'changed');
			}
			if (existing) return this.change(existing, splices(existing.content, text), by);
			const created = this.inExistingFolders(key);
			this.checkCanCreate(created);
			return this.create(created, text, by);
		}));
	}

	/** Exact string replacement. `oldString` must match exactly once unless `replaceAll`. */
	edit(path: string, oldText: string, newText: string, replaceAll = false, by: Author = BRIAN): Page {
		return this.warned(this.commit(() => {
			const page = this.read(path);
			const oldString = normalizeText(oldText);
			const newString = normalizeText(newText);
			const count = oldString ? page.content.split(oldString).length - 1 : 0;
			if (count === 0) throw new VaultError(`The text to replace was not found in "${page.path}".`, 'no_match');
			if (count > 1 && !replaceAll) {
				throw new VaultError(`The text to replace appears ${count} times in "${page.path}". Add context or set replace_all.`, 'many_matches');
			}
			const replacements = replaceAll ? count : 1;
			checkSize(page.content, replacements * (newString.length - oldString.length));
			if (replacements > MAX_EXACT_SPLICES) {
				// Thousands of tiny Yjs operations are slow; one diff of the result is not.
				const content = page.content.split(oldString).join(newString);
				checkSize(content);
				return this.change(page, splices(page.content, content), by);
			}
			// The exact spots replaced, not a diff: other devices' concurrent edits merge around them.
			const list: Splice[] = [];
			let from = 0;
			let shift = 0;
			for (let i = 0; i < replacements; i++) {
				const at = page.content.indexOf(oldString, from);
				list.push({ index: at + shift, remove: oldString.length, insert: newString });
				from = at + oldString.length;
				shift += newString.length - oldString.length;
			}
			const changed = this.change(page, list, by);
			checkSize(changed.content);
			return changed;
		}));
	}

	/**
	 * Adds text on lines of its own: at the end of the page, or after line `afterLine` (0 for the
	 * top), which needs the etag of the read that showed that line, so it can't land in a page that
	 * has moved on. At the end, a page that doesn't exist yet is created. One splice, like an edit:
	 * other devices' concurrent edits merge around it.
	 */
	append(path: string, text: string, afterLine?: number, expectedEtag?: string, by: Author = BRIAN): Page & { created: boolean } {
		return this.commit(() => {
			const key = normalizePath(path);
			const addition = normalizeText(text);
			if (!addition.trim()) throw new VaultError('Nothing to add: content is empty.');
			const page = this.find(key);
			if (afterLine !== undefined) {
				if (!page) throw new VaultError(`No page at "${key}" to add to.`, 'not_found');
				if (expectedEtag === undefined) throw new VaultError('after_line needs the etag from the read_page that showed you that line.');
			}
			if (expectedEtag !== undefined && page && page.etag !== expectedEtag) {
				throw new VaultError(`"${page.path}" changed since you read it, so its line numbers may have moved. Read it again and retry.`, 'changed');
			}
			if (!page) {
				const created = this.inExistingFolders(key);
				this.checkCanCreate(created);
				const body = addition.endsWith('\n') ? addition : `${addition}\n`;
				checkSize(body);
				return { ...this.warned(this.create(created, body, by)), created: true };
			}
			const { index, insert } = insertion(page.content, addition, afterLine);
			checkSize(page.content, insert.length);
			const changed = this.change(page, [{ index, remove: 0, insert }], by);
			checkSize(changed.content);
			return { ...this.warned(changed), created: false };
		});
	}

	/** Renames a page, keeping its id and history. */
	move(from: string, to: string, by: Author = BRIAN): Page {
		return this.commit(() => {
			const page = this.read(from);
			let target = normalizePath(to);
			checkMarkdown(target);
			const clash = this.find(target);
			// Only the page itself may already answer to the target: that's a change of case.
			if (clash && clash.id !== page.id) throw new VaultError(`"${clash.path}" already exists.`, 'exists');
			if (!clash) target = this.inExistingFolders(target);
			if (target === page.path) return page;
			return this.relocate(page, target, by);
		});
	}

	/** Renames a folder and everything in it, as one change. Fails if anything would clash. */
	moveFolder(from: string, to: string, by: Author = BRIAN): string[] {
		return this.commit(() => this.moveFolderInside(from, to, by, false));
	}

	/** Moves a folder; on a clash either refuses (MCP) or numbers the page "name 2.md" (sync). */
	private moveFolderInside(from: string, to: string, by: Author, number: boolean): string[] {
		{
			const source = normalizePrefix(from);
			const depth = source.split('/').length - 1;
			const asked = normalizePrefix(to);
			// A change of case keeps the casing asked for; otherwise join the casing that exists.
			const recase = foldPath(asked) === foldPath(source);
			const destination = recase ? asked : this.inExistingFolders(`${asked}x`).slice(0, -1);
			if (!source || !destination) throw new VaultError('Name a folder to move, and where to.');
			if (!recase && foldPath(destination).startsWith(foldPath(source))) throw new VaultError(`Can't move "${source}" into itself.`);
			const pages = this.sql
				.exec<PageRow>(`SELECT id, path, content, etag, updated_at FROM pages WHERE substr(fold, 1, length(?1)) = ?1`, foldPath(source))
				.toArray();
			if (!pages.length) throw new VaultError(`No folder at "${source}".`, 'not_found');
			const moves = pages.map((row) => ({ row, target: normalizePath(destination + row.path.split('/').slice(depth).join('/')) }));
			if (!number) {
				for (const { row, target } of moves) {
					const clash = this.find(target);
					if (clash && clash.id !== row.id) throw new VaultError(`"${clash.path}" already exists.`, 'exists');
				}
			}
			return moves.map(({ row, target }) => {
				const free = number ? this.freePath(target, row.id) : target;
				return free === row.path ? row.path : this.relocate(this.toPage(row), free, by).path;
			});
		}
	}

	/** Soft delete: the page moves to the trash for LIMITS.trashDays days. */
	delete(path: string, by: Author = BRIAN): void {
		this.commit(() => this.trashPage(this.read(path), by));
	}

	/** With `keep` false the page is erased instead: no copy stays in the trash, and its sync state goes too. */
	private trashPage(page: Page, by: Author, prune = true, keep = true): void {
		{
			if (prune) this.pruneTrash();
			if (keep) this.sql.exec(`INSERT INTO trash (page_id, path, content, deleted_at) VALUES (?, ?, ?, ?)`, page.id, page.path, page.content, Date.now());
			else this.sql.exec(`DELETE FROM ystate WHERE page_id = ?`, page.id);
			this.sql.exec(`DELETE FROM pages WHERE id = ?`, page.id);
			this.sql.exec(`DELETE FROM pages_fts WHERE path = ?`, page.path);
			this.sql.exec(
				`INSERT INTO deleted (id, path, seq, deleted_at) VALUES (?, ?, ?, ?)
				 ON CONFLICT (id) DO UPDATE SET path = excluded.path, seq = excluded.seq, deleted_at = excluded.deleted_at`,
				page.id,
				page.path,
				this.nextSeq(),
				Date.now()
			);
			this.record(page.id, 'delete', page.path, null, by);
			this.emit({ t: 'gone', id: page.id, seq: this.currentSeq() });
		}
	}

	/** Drops trash past LIMITS.trashDays, and Yjs state no page or trashed page needs any more. */
	private pruneTrash(): void {
		const cutoff = Date.now() - LIMITS.trashDays * 24 * 60 * 60 * 1000;
		this.sql.exec(`DELETE FROM trash WHERE deleted_at < ?`, cutoff);
		// A trashed page keeps its Yjs state, so a late edit from another device can still bring it back.
		this.sql.exec(
			`DELETE FROM ystate WHERE page_id NOT IN (SELECT id FROM pages) AND page_id NOT IN (SELECT page_id FROM trash WHERE page_id IS NOT NULL)`
		);
	}

	// Moving a folder to another brian (see Brian.moveFolder): the router reads the folder here,
	// imports it into the other brian's vault in chunks, then trashes the originals here.

	/** Every page in a folder, without contents: its path, its path inside the folder, and its size. */
	folderIndex(folder: string): FolderEntry[] {
		const source = normalizePrefix(folder);
		if (!source) throw new VaultError('Name a folder to move.');
		const depth = source.split('/').length - 1;
		const rows = this.sql
			.exec<{ path: string; bytes: number }>(
				`SELECT path, length(CAST(content AS BLOB)) AS bytes FROM pages WHERE substr(fold, 1, length(?1)) = ?1 ORDER BY path`,
				foldPath(source)
			)
			.toArray();
		if (!rows.length) throw new VaultError(`No folder at "${source}".`, 'not_found');
		return rows.map((row) => ({ path: row.path, rel: row.path.split('/').slice(depth).join('/'), bytes: row.bytes }));
	}

	/** The pages at these paths, in order; null where there is none. */
	readPages(paths: string[]): (Page | null)[] {
		return paths.map((path) => this.find(normalizePath(path)));
	}

	/**
	 * The page each [[wikilink]] target points to, the way Obsidian finds it: the page at that exact
	 * path, else the shortest path ending in that file name ("Note" finds "notes/Note.md"). In
	 * order; null where there is none. `.md` is implied.
	 */
	resolve(names: string[]): (string | null)[] {
		return names.slice(0, MAX_RESOLVE).map((name) => {
			const key = foldPath(name.trim().replace(/^\/+/, ''));
			if (!key || key.length > LIMITS.pathLength) return null;
			const file = key.endsWith('.md') ? key : `${key}.md`;
			const row = this.sql
				.exec<{ path: string }>(
					`SELECT path FROM pages WHERE fold = ?1 OR substr(fold, -length(?2)) = ?2
					 ORDER BY fold = ?1 DESC, length(path), path LIMIT 1`,
					file,
					`/${file}`
				)
				.toArray()[0];
			return row?.path ?? null;
		});
	}

	/** SHA-256 of the content of each page at these paths, in order; null where there is none. */
	async digests(paths: string[]): Promise<(string | null)[]> {
		const contents = this.readPages(paths).map((page) => page?.content ?? null);
		return Promise.all(contents.map((content) => (content === null ? null : sha256(content))));
	}

	/** How many more pages this brian has room for. */
	spaceLeft(): number {
		return LIMITS.pagesPerBrian - this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM pages`).one().n;
	}

	/**
	 * Creates these pages, all or none. A page that already exists with the same content is skipped
	 * (so running an interrupted copy again finishes it); with other content, nothing is written.
	 */
	importPages(pages: { path: string; content: string }[], by: Author = BRIAN): { created: string[]; skipped: string[] } {
		return this.commit(() => {
			const created: string[] = [];
			const skipped: string[] = [];
			for (const { path, content } of pages) {
				const key = normalizePath(path);
				const text = normalizeText(content);
				checkSize(text);
				const existing = this.find(key);
				if (existing && existing.content === text) skipped.push(existing.path);
				else if (existing) throw new VaultError(`"${existing.path}" already exists.`, 'exists');
				else {
					const target = this.inExistingFolders(key);
					this.checkCanCreate(target);
					created.push(this.create(target, text, by).path);
				}
			}
			return { created, skipped };
		});
	}

	/**
	 * Trashes these pages, all in one change, except any that changed since `etag` (kept, and listed).
	 * With `erase`, nothing stays in the trash: for pages that moved to another brian, not deleted.
	 */
	trashPages(pages: { path: string; etag: string }[], by: Author = BRIAN, erase = false): { trashed: string[]; kept: string[] } {
		return this.commit(() => {
			this.pruneTrash();
			const trashed: string[] = [];
			const kept: string[] = [];
			for (const { path, etag } of pages) {
				const page = this.find(normalizePath(path));
				if (!page) continue; // Already gone: nothing to do.
				if (page.etag !== etag) kept.push(page.path);
				else {
					this.trashPage(page, by, false, !erase);
					trashed.push(page.path);
				}
			}
			return { trashed, kept };
		});
	}

	/**
	 * Personal brians only: moves the agents' folder from brian/ to subbrians/, as one change, so
	 * every device follows it like any folder move. Trashed pages follow too, so restoring one puts
	 * it back where it belongs. Returns how many pages moved, 0 with nothing to move.
	 *
	 * The first time, a folder of the user's own already called subbrians/ steps aside to
	 * "subbrians 2/". After that, pages that still turn up under brian/ (written while an older
	 * server ran, after a rollback) join subbrians/, a page whose name is taken there as "name 2.md".
	 * While agents' brian/ paths lead to subbrians/ (`current` in router.ts), brian/ is the old name,
	 * not a folder of its own: this and that go away together. Otherwise it's one index lookup.
	 * Subbrians hold paths inside their folder, so they never call this.
	 */
	adoptSubbrians(): number {
		const first = this.sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'subbrians'`).toArray()[0]?.value !== 1;
		const legacy = foldPath(`${LEGACY_FOLDER}/`);
		// fold is indexed: the range is every path under brian/ ("/" + 1 is "0").
		const left = () => this.sql.exec(`SELECT 1 FROM pages WHERE fold >= ?1 AND fold < ?2 LIMIT 1`, legacy, `${legacy.slice(0, -1)}0`).toArray().length > 0;
		if (!first && !left()) return 0;
		return this.commit(() => {
			const under = (folder: string) =>
				this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM pages WHERE substr(fold, 1, length(?1)) = ?1`, foldPath(`${folder}/`)).one().n;
			let moved = 0;
			if (left()) {
				if (first && under(SUBBRIANS)) {
					let n = 2;
					while (under(`${SUBBRIANS} ${n}`)) n++;
					this.moveFolderInside(SUBBRIANS, `${SUBBRIANS} ${n}`, BRIAN, false);
				}
				moved = this.moveFolderInside(LEGACY_FOLDER, SUBBRIANS, BRIAN, !first).length;
			}
			this.sql.exec(
				`UPDATE trash SET path = ?1 || substr(path, ?2) WHERE lower(substr(path, 1, ?3)) = ?4`,
				`${SUBBRIANS}/`,
				legacy.length + 1,
				legacy.length,
				legacy
			);
			this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('subbrians', 1)`);
			return moved;
		});
	}

	/**
	 * Keeps Brian's block of the root BRIAN.md set to `block` (see `withRules`), creating the page if
	 * there is none. Only acts when the block differs from the last one written, so a page the user
	 * deleted stays deleted until the rules change. Never touches the rest of the page.
	 */
	ensureRules(block: string): boolean {
		const hash = fnv1a(block);
		if (this.sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'rules'`).toArray()[0]?.value === hash) return false;
		return this.commit(() => {
			const existing = this.find('BRIAN.md');
			const content = withRules(existing?.content ?? null, normalizeText(block));
			this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('rules', ?)`, hash);
			if (existing) {
				checkSize(content);
				return this.change(existing, splices(existing.content, content), BRIAN) !== existing;
			}
			this.checkCanCreate('BRIAN.md');
			this.create('BRIAN.md', content, BRIAN);
			return true;
		});
	}

	/** Pages written or deleted after `since` (0 for everything), oldest first, `limit` at a time. */
	changes(since = 0, limit: number = LIMITS.changesPerCall): Changes {
		const take = Math.min(Math.max(limit, 1), LIMITS.changesPerCall);
		const rows = this.sql
			.exec<{ seq: number; id: string; path: string; etag: string | null; deleted: number }>(
				`SELECT seq, id, path, etag, 0 AS deleted FROM pages WHERE seq > ?1
				 UNION ALL SELECT seq, id, path, NULL, 1 FROM deleted WHERE seq > ?1
				 ORDER BY seq LIMIT ?2`,
				since,
				take
			)
			.toArray();
		const changes: Change[] = rows.map((row) =>
			row.deleted
				? { seq: row.seq, id: row.id, path: row.path, deleted: true }
				: { seq: row.seq, id: row.id, path: row.path, deleted: false, etag: row.etag! }
		);
		return { changes, cursor: rows.at(-1)?.seq ?? since, more: rows.length === take };
	}

	/** A page's history, newest first. */
	history(path: string, limit = 50): HistoryEntry[] {
		const page = this.read(path);
		return this.sql
			.exec<{ action: HistoryEntry['action']; path: string; from_path: string | null; user_id: string; source: string; at: number }>(
				`SELECT action, path, from_path, user_id, source, at FROM history WHERE page_id = ? ORDER BY seq DESC LIMIT ?`,
				page.id,
				Math.min(Math.max(limit, 1), 500)
			)
			.toArray()
			.map((r) => ({ action: r.action, path: r.path, fromPath: r.from_path, user: r.user_id, source: r.source, at: r.at }));
	}

	/**
	 * Page changes newest first, in groups (see ActivityGroup), before `before` (milliseconds).
	 * Brian's own writes (the rules in BRIAN.md) are left out. Optionally only one author or app.
	 */
	activity(options: { before?: number; limit?: number; user?: string; source?: string } = {}): ActivityGroup[] {
		const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
		return this.sql
			.exec<{ at: number; user_id: string; source: string; action: HistoryEntry['action']; n: number; first: string; last: string; from_path: string | null }>(
				`SELECT at, user_id, source, action, COUNT(*) AS n, MIN(path) AS first, MAX(path) AS last, MIN(from_path) AS from_path
				 FROM history
				 WHERE at < ?1 AND source != 'brian' AND (?2 IS NULL OR user_id = ?2) AND (?3 IS NULL OR source = ?3)
				 GROUP BY at, user_id, source, action ORDER BY at DESC LIMIT ?4`,
				options.before ?? Number.MAX_SAFE_INTEGER,
				options.user ?? null,
				options.source ?? null,
				limit
			)
			.toArray()
			.map((row) => ({
				at: row.at,
				user: row.user_id,
				source: row.source,
				action: row.action,
				count: row.n,
				path: row.n === 1 ? row.first : commonFolder(row.first, row.last),
				fromPath: row.n === 1 ? row.from_path : null
			}));
	}

	/**
	 * Undoes one group of page changes (see `activity`), as far as it safely can: a delete brings
	 * the pages back from the trash, a move puts them back where they were (if that's still free),
	 * a create moves them to the trash. Edits can't be undone: earlier text isn't kept. Pages
	 * changed since in a way that makes it impossible (moved again, already back) are skipped.
	 */
	undo(group: Pick<ActivityGroup, 'at' | 'user' | 'source' | 'action'>, by: Author): { undone: number; skipped: number } | { error: string } {
		if (group.action !== 'delete' && group.action !== 'move' && group.action !== 'create') {
			return { error: group.action === 'edit' ? "Edits can't be undone: Brian doesn't keep a page's earlier text." : "This can't be undone." };
		}
		// Refusals (a full brian, say) come back as a message: an error's class doesn't survive RPC.
		try {
			return this.undoGroup(group, by);
		} catch (error) {
			if (error instanceof VaultError) return { error: error.message };
			throw error;
		}
	}

	private undoGroup(group: Pick<ActivityGroup, 'at' | 'user' | 'source' | 'action'>, by: Author): { undone: number; skipped: number } {
		return this.commit(() => {
			const rows = this.sql
				.exec<{ page_id: string; path: string; from_path: string | null }>(
					`SELECT page_id, path, from_path FROM history WHERE at = ? AND user_id = ? AND source = ? AND action = ? ORDER BY seq`,
					group.at,
					group.user,
					group.source,
					group.action
				)
				.toArray();
			if (!rows.length) throw new VaultError('That change is no longer in the history.', 'not_found');
			let undone = 0;
			const empty = Y.encodeStateAsUpdate(new Y.Doc());
			for (const row of rows) {
				const page = this.byId(row.page_id);
				if (group.action === 'delete') {
					if (!page && this.restore(row.page_id, empty, by)) undone++;
				} else if (group.action === 'create') {
					if (page) {
						this.trashPage(page, by, undone === 0);
						undone++;
					}
				} else if (page && row.from_path && foldPath(page.path) === foldPath(row.path)) {
					const back = normalizePath(row.from_path);
					const clash = this.find(back);
					if (!clash || clash.id === page.id) {
						this.relocate(page, clash ? back : this.inExistingFolders(back), by);
						undone++;
					}
				}
			}
			return { undone, skipped: rows.length - undone };
		});
	}

	/** Every page, plus (with `withTrash`) the trash under `.trash/<deleted at>/<path>`, for export. */
	exportAll(withTrash = true): ExportedPage[] {
		const rows = withTrash
			? this.sql.exec<{ path: string; content: string; deleted_at: number }>(`SELECT path, content, deleted_at FROM trash ORDER BY id`).toArray()
			: [];
		const trash = rows.map((row) => ({
			path: `.trash/${new Date(row.deleted_at).toISOString().replace(/:/g, '-')}/${row.path}`,
			content: row.content,
			etag: '',
			updatedAt: row.deleted_at
		}));
		const pages = this.sql
			.exec<PageRow>(`SELECT id, path, content, etag, updated_at FROM pages ORDER BY path`)
			.toArray()
			.map((row) => ({ path: row.path, content: row.content, etag: row.etag, updatedAt: row.updated_at }));
		return [...pages, ...trash];
	}

	/** Erases everything, trash and history included. Used when the account is deleted. */
	async destroy(): Promise<void> {
		// Clear the rows synchronously so the erase is visible at once, then drop the database.
		this.ctx.storage.transactionSync(() => {
			for (const table of ['pages', 'pages_fts', 'ystate', 'trash', 'deleted', 'history', 'tickets', 'meta']) this.sql.exec(`DELETE FROM ${table}`);
		});
		for (const ws of this.ctx.getWebSockets()) ws.close(4004, 'This brian was deleted.');
		await this.ctx.storage.deleteAll();
		this.reportDue = false; // deleteAll took the alarm with it.
		// This instance may keep serving until it is evicted, so leave it a valid, empty database.
		this.migrate();
	}

	// ---- Storage: each user has LIMITS.storageBytesPerUser across the brians they own ----
	//
	// Each brian measures itself exactly. What the owner's other brians hold comes from D1: every
	// brian reports its size there shortly after it changes, and reads back its owner's total. Writes
	// that add data past the cap are refused, inside their transaction, so nothing of them is kept.

	private reportDue = false;

	/** Bytes this brian stores: page text, the trash, and the sync state of each page. */
	usedBytes(): number {
		return this.sql
			.exec<{ n: number }>(
				// octet_length and length of a blob read sizes from the row headers, not the text itself.
				`SELECT (SELECT COALESCE(SUM(octet_length(content)), 0) FROM pages)
				      + (SELECT COALESCE(SUM(octet_length(content)), 0) FROM trash)
				      + (SELECT COALESCE(SUM(length(data)), 0) FROM ystate) AS n`
			)
			.one().n;
	}

	/** What the owner's other brians store, as last reported. */
	private others(): number {
		return this.sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'others'`).toArray()[0]?.value ?? 0;
	}

	/** Told by a sibling brian near the cap, so this one stops (or resumes) writes at once. */
	setOthers(bytes: number): void {
		this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('others', ?)`, Math.max(0, Math.round(bytes)));
	}

	/** Whether the owner's storage is past `share` of the cap, counting this brian exactly. */
	private past(share: number): { past: boolean; total: number } {
		const limit = LIMITS.storageBytesPerUser * share - this.others();
		// The database file is never smaller than what's in it, so below the limit there's no need to count.
		if (this.sql.databaseSize < limit) return { past: false, total: 0 };
		const used = this.usedBytes();
		return { past: used >= limit, total: used + this.others() };
	}

	/** Refuses a write that added data, once the owner's storage is full. Brian's own small writes always go through. */
	private checkRoom(by: Author): void {
		if (by === BRIAN || !this.past(1).past) return;
		const cap = formatBytes(LIMITS.storageBytesPerUser);
		throw new StorageFull(
			this.ctx.id.name?.startsWith('b_')
				? `This subbrian is full: its owner's Brian has used all of its ${cap}. Delete pages you don't need to make room.`
				: `Your Brian is full: it has used all of its ${cap}. Delete pages you don't need to make room (while it's full, the oldest pages in the trash are cleared first).`
		);
	}

	/** Adds a warning to a page just written when the owner's storage is nearly full. */
	private warned(page: Page): Page {
		const { past, total } = this.past(LIMITS.storageWarnShare);
		if (!past) return page;
		return {
			...page,
			warning: `This Brian has used ${formatBytes(total)} of its ${formatBytes(LIMITS.storageBytesPerUser)}. Let the user know: when it's full, nothing more can be added until pages are deleted.`
		};
	}

	private scheduleReport(): void {
		if (this.reportDue) return;
		this.reportDue = true;
		void this.ctx.storage.setAlarm(Date.now() + REPORT_MS);
	}

	async alarm(): Promise<void> {
		this.reportDue = false;
		try {
			await this.report();
		} catch (error) {
			console.error('storage report failed', (error as Error).message);
			crashed(this.env, 'storage_report', error, 'Brian', async () => null, this.later);
		}
	}

	/**
	 * Reports this brian's size to D1 and learns what the owner's other brians hold. Over the cap,
	 * clears the oldest trash first. Near it, tells the owner's other brians the new total at once.
	 */
	private async report(): Promise<void> {
		const name = this.ctx.id.name;
		if (!name) return;
		const db = this.env.DB;
		const owner = name.startsWith('b_')
			? await db
					.prepare(
						`SELECT user_id FROM members WHERE brian_id = ?1 AND role = 'owner'
						 UNION ALL SELECT user_id FROM deleted_members WHERE brian_id = ?1 AND role = 'owner' LIMIT 1`
					)
					.bind(name)
					.first<string>('user_id')
			: await db.prepare('SELECT id FROM users WHERE id = ?').bind(name).first<string>('id');
		if (!owner) return; // Not a user's brian (gone, or never was): nothing to count.

		const save = (bytes: number) =>
			db
				.prepare(
					`INSERT INTO storage (vault, owner, bytes, pages, updated_at) VALUES (?, ?, ?, ?, ?)
					 ON CONFLICT (vault) DO UPDATE SET owner = excluded.owner, bytes = excluded.bytes, pages = excluded.pages, updated_at = excluded.updated_at`
				)
				.bind(name, owner, bytes, this.pageCount(), Date.now())
				.run();
		let bytes = this.usedBytes();
		await save(bytes);
		const rows = (await db.prepare('SELECT vault, bytes FROM storage WHERE owner = ?').bind(owner).all<{ vault: string; bytes: number }>()).results;
		const others = rows.reduce((sum, row) => sum + (row.vault === name ? 0 : row.bytes), 0);
		this.setOthers(others);

		if (bytes + others > LIMITS.storageBytesPerUser) {
			const freed = this.clearOldTrash(bytes + others - LIMITS.storageBytesPerUser);
			if (freed) await save((bytes = this.usedBytes()));
		}

		// Near the cap (or just back from it), the owner's other brians learn the total now, not at their next write.
		const near = bytes + others >= LIMITS.storageBytesPerUser * LIMITS.storageWarnShare;
		const wasNear = this.sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'near'`).toArray()[0]?.value === 1;
		this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('near', ?)`, near ? 1 : 0);
		if (!near && !wasNear) return;
		const total = bytes + others;
		await Promise.all(
			rows
				.filter((row) => row.vault !== name)
				.map((row) =>
					this.env.VAULT.getByName(row.vault)
						.setOthers(total - row.bytes)
						.catch((error: Error) => console.error(`telling ${row.vault} its owner's total failed`, error.message))
				)
		);
	}

	/** Erases trashed pages, oldest first, until about `excess` bytes are free. Returns how many went. */
	private clearOldTrash(excess: number): number {
		return this.ctx.storage.transactionSync(() => {
			const rows = this.sql
				.exec<{ id: number; bytes: number }>(
					`SELECT t.id, octet_length(t.content)
					   + CASE WHEN t.page_id IS NOT NULL AND t.page_id NOT IN (SELECT id FROM pages)
					          THEN COALESCE((SELECT SUM(length(data)) FROM ystate WHERE page_id = t.page_id), 0) ELSE 0 END AS bytes
					 FROM trash t ORDER BY t.id`
				)
				.toArray();
			let freed = 0;
			let count = 0;
			for (const row of rows) {
				if (freed >= excess) break;
				this.sql.exec(`DELETE FROM trash WHERE id = ?`, row.id);
				freed += row.bytes;
				count++;
			}
			if (count) {
				this.sql.exec(
					`DELETE FROM ystate WHERE page_id NOT IN (SELECT id FROM pages) AND page_id NOT IN (SELECT page_id FROM trash WHERE page_id IS NOT NULL)`
				);
			}
			return count;
		});
	}

	// ---- Sync: devices connected over WebSockets (protocol in @brian/sync) ----

	/** Messages for other devices, sent once the transaction that produced them commits. */
	private outbox: Uint8Array[] = [];
	/**
	 * When the change being committed happened: one time for every page it touches, so a folder
	 * moved in one change is one entry on the Activity page however long the move takes to run.
	 */
	private changeAt: number | null = null;
	/** The socket whose request is being handled: it hears back through its reply, not a broadcast. */
	private origin: WebSocket | null = null;

	/**
	 * A one-time ticket that lets `user` open a sync WebSocket to this brian within a minute.
	 * Only its hash is stored. The caller has already checked the user's role in this brian.
	 */
	async issueTicket(user: string, email: string, source: string, role: Role): Promise<string> {
		const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
		const hash = await sha256(secret);
		this.sql.exec(`DELETE FROM tickets WHERE expires_at < ?`, Date.now());
		this.sql.exec(
			`INSERT INTO tickets (hash, user_id, email, source, role, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
			hash,
			user,
			email,
			source,
			role,
			Date.now() + TICKET_MS
		);
		return secret;
	}

	/** Opens a sync WebSocket for the holder of a valid ticket (`?ticket=<name>.<secret>`). */
	async fetch(request: Request): Promise<Response> {
		if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket.', { status: 426 });
		const ticket = new URL(request.url).searchParams.get('ticket') ?? '';
		const secret = ticket.split('.').pop() ?? '';
		const hash = await sha256(secret);
		// Looked up and spent in one synchronous step, so a ticket can't open two sockets.
		const row = this.sql
			.exec<{ user_id: string; email: string; source: string; role: Role }>(
				`DELETE FROM tickets WHERE hash = ? AND expires_at >= ? RETURNING user_id, email, source, role`,
				hash,
				Date.now()
			)
			.toArray()[0];
		if (!row) {
			log('warn', 'sync.socket.refused', { brian: this.ctx.id.toString(), reason: 'ticket_unknown_or_expired' });
			// Only at a personal brian, which says whose device it is: a device connects there too.
			const user = this.ctx.id.name ?? 'b_';
			if (!user.startsWith('b_')) syncRefused(this.env, 'bad_ticket', ticketInfo(ticket), () => usageOf(this.env.DB, user), user, this.later);
			return new Response('This sync ticket is invalid or has expired.', { status: 401 });
		}
		const [client, server] = Object.values(new WebSocketPair());
		this.ctx.acceptWebSocket(server);
		const session: Session = { user: row.user_id, email: row.email, source: row.source, role: row.role, openedAt: Date.now(), plugin: ticketInfo(ticket) };
		server.serializeAttachment(session);
		log('info', 'sync.socket.open', { brian: this.ctx.id.toString(), userId: row.user_id, source: row.source, role: row.role, sockets: this.ctx.getWebSockets().length });
		return new Response(null, { status: 101, webSocket: client });
	}

	/**
	 * Closes a user's sockets, e.g. when they leave the brian or their role changes. With `revoke`,
	 * also voids their unused tickets, so one issued just before the change can't open a socket after it.
	 */
	kick(user: string, revoke = false): void {
		if (revoke) this.sql.exec(`DELETE FROM tickets WHERE user_id = ?`, user);
		let closed = 0;
		for (const ws of this.ctx.getWebSockets()) {
			if ((ws.deserializeAttachment() as Session).user !== user) continue;
			ws.close(4003, 'Your membership changed. Reconnect.');
			closed++;
		}
		log('info', 'sync.kick', { brian: this.ctx.id.toString(), userId: user, revoke, closed });
	}

	webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
		let ref = 0;
		try {
			if (typeof message === 'string') throw new SyncError('bad-request', 'Send binary frames.');
			let frame: ReturnType<typeof decodeFrame>;
			try {
				frame = decodeFrame(message);
			} catch (error) {
				throw new SyncError('bad-request', (error as Error).message);
			}
			ref = Number.isSafeInteger(frame.header.ref) ? (frame.header.ref as number) : 0;
			const session = ws.deserializeAttachment() as Session;
			// Dev's allowlist: an email taken off it stops syncing at its next message.
			if (!loginAllowed(this.env, session.email)) {
				ws.close(4003, 'Not allowed.');
				return;
			}
			this.origin = ws;
			const [reply, payloads] = this.handle(session, frame.header, frame.payloads);
			ws.send(encodeFrame({ t: 'ok', ref, ...reply }, payloads));
		} catch (error) {
			const code: ErrorCode =
				error instanceof SyncError ? error.code : error instanceof StorageFull ? 'full' : error instanceof VaultError ? 'refused' : 'bad-request';
			const session = ws.deserializeAttachment() as Session | null;
			const fields = { brian: this.ctx.id.toString(), userId: session?.user, source: session?.source, code, message: (error as Error).message };
			const broke = !(error instanceof SyncError || error instanceof VaultError);
			if (broke) log('error', 'sync.request.failed', { ...fields, stack: (error as Error).stack });
			else log('warn', 'sync.request.refused', fields);
			const who = async () => session && usageOf(this.env.DB, session.user);
			if (broke) crashed(this.env, 'sync_message', error, 'Obsidian', who, this.later);
			const refusal = broke ? 'crashed' : REFUSALS[code];
			if (refusal) syncRefused(this.env, refusal, session?.plugin ?? null, who, session?.user, this.later);
			ws.send(encodeFrame({ t: 'error', ref, code, message: (error as Error).message } satisfies Reply));
		} finally {
			this.origin = null;
		}
	}

	webSocketClose(ws: WebSocket, code: number): void {
		const session = ws.deserializeAttachment() as Session | null;
		log('info', 'sync.socket.closed', { brian: this.ctx.id.toString(), userId: session?.user, source: session?.source, code });
		if (session) this.connectionEnded(ws, session, code);
		try {
			ws.close(code === 1005 ? 1000 : code, 'Closed.');
		} catch {
			// Already closed.
		}
	}

	/**
	 * Sends how long a device was connected, and how many of the user's were. Only from their personal
	 * brian: a device opens a socket to each of its brians at once. Not for sockets the server closed
	 * itself, whose devices are back in a moment.
	 */
	private connectionEnded(ws: WebSocket, session: Session, code: number): void {
		const { user, openedAt, plugin } = session;
		if (!this.env.POSTHOG_KEY || !openedAt || !plugin || this.ctx.id.name !== user || CLOSED_BY_US.includes(code)) return;
		const minutes = (Date.now() - openedAt) / 60_000;
		const devices = 1 + this.ctx.getWebSockets().filter((other) => other !== ws && (other.deserializeAttachment() as Session).user === user).length;
		// Looked up now, not when the socket opened: they may have turned usage events off since.
		this.later(async () =>
			capture(this.env, this.env.BASE_URL, await usageOf(this.env.DB, user), 'obsidian_connection_ended', { app: 'Obsidian', ...pluginFields(plugin), minutes, devices })
		);
	}

	/** Runs work for usage events once the request is answered. */
	private later = (work: () => Promise<void>): void => this.ctx.waitUntil(quietly(work));

	/** How many changes to pages `user` made with `source` on `day` (YYYY-MM-DD, UTC). */
	changesOn(day: string, user: string, source: string): number {
		const from = Date.parse(day);
		return this.sql
			.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM history WHERE at >= ? AND at < ? AND user_id = ? AND source = ?`, from, from + 86_400_000, user, source)
			.one().n;
	}

	/** Who made the change being committed, when it's to a subbrian. */
	private changedBy: Author | null = null;
	/** Members already counted by `sharedChange`, as "<day> <user>". */
	private counted = new Set<string>();

	/**
	 * Someone changed a page of a subbrian: an event once a day, unless it's theirs. The day is marked
	 * in D1, and remembered here so that it's asked once, not at every change.
	 */
	private sharedChange({ user, source }: Author): void {
		const brian = this.ctx.id.name!;
		const day = new Date().toISOString().slice(0, 10);
		if (!this.env.POSTHOG_KEY || this.counted.has(`${day} ${user}`)) return;
		this.counted.add(`${day} ${user}`);
		this.later(async () => {
			const marked = await this.env.DB.prepare(
				`UPDATE members SET edited_on = ?1 WHERE brian_id = ?2 AND user_id = ?3 AND role != 'owner' AND edited_on IS NOT ?1`
			)
				.bind(day, brian, user)
				.run();
			if (marked.meta.changes) await capture(this.env, this.env.BASE_URL, await usageOf(this.env.DB, user), 'shared_page_changed', { app: source });
		});
	}

	/** Handles one request from a device; returns the fields and payloads of its `ok` reply. */
	private handle(session: Session, header: Record<string, unknown>, payloads: Uint8Array[]): [Record<string, unknown>, Uint8Array[]?] {
		const by: Author = { user: session.user, source: session.source };
		const str = (name: string): string => {
			const value = header[name];
			if (typeof value !== 'string' || !value) throw new SyncError('bad-request', `"${name}" must be a non-empty string.`);
			return value;
		};
		const pageId = (): string => {
			const id = str('id');
			if (!PAGE_ID.test(id)) throw new SyncError('bad-request', 'Page ids are "p_" and a UUID.');
			return id;
		};
		const payload = (): Uint8Array => {
			if (payloads.length !== 1) throw new SyncError('bad-request', 'Expected exactly one payload.');
			return payloads[0];
		};
		if (header.t === 'changes') {
			const since = header.since;
			if (!Number.isSafeInteger(since) || (since as number) < 0) throw new SyncError('bad-request', '"since" must be a change number.');
			const { changes, cursor, more } = this.changes(since as number);
			const entries: FeedEntry[] = changes.map(({ seq, id, path, deleted }) => ({ seq, id, path, deleted }));
			// head: a device whose cursor is past it knows this brian was reset, and compares everything.
			return [{ changes: entries, cursor, more, head: this.currentSeq() }];
		}
		if (header.t === 'pull') return this.pull(header.ids, payloads);
		if (session.role === 'viewer') throw new SyncError('read-only', "You're a viewer of this brian, so your changes don't sync.");
		switch (header.t) {
			case 'push': {
				const id = pageId();
				const update = payload();
				const page = this.commit(() => {
					const existing = this.byId(id);
					if (existing) return this.applyUpdate(existing, update, by);
					const restored = this.restore(id, update, by);
					if (!restored) throw new SyncError('unknown', 'No such page: send it whole with "create".');
					return restored;
				});
				return [{ seq: this.currentSeq(), path: page.path }];
			}
			case 'create': {
				const id = pageId();
				const path = str('path');
				const state = payload();
				const page = this.commit(() => {
					// A retry of a create that already landed, or a page that came back: just merge.
					const existing = this.byId(id);
					if (existing) return this.applyUpdate(existing, state, by);
					const restored = this.restore(id, state, by);
					if (restored) return restored;
					const key = normalizePath(path);
					checkMarkdown(key);
					const target = this.freePath(this.inExistingFolders(key));
					this.checkCanCreate(target);
					return this.create(target, '', by, { id, state });
				});
				return [{ seq: this.currentSeq(), path: page.path }];
			}
			case 'move': {
				const id = pageId();
				const path = str('path');
				const page = this.commit(() => {
					const existing = this.byId(id);
					if (!existing) throw new SyncError('unknown', 'No such page.');
					const key = normalizePath(path);
					checkMarkdown(key);
					const clash = this.find(key);
					// Last rename wins; onto another page's path, it becomes "name 2.md".
					const target = clash?.id === id ? key : this.freePath(this.inExistingFolders(key), id);
					return target === existing.path ? existing : this.relocate(existing, target, by);
				});
				return [{ seq: this.currentSeq(), path: page.path }];
			}
			case 'moveFolder': {
				const from = str('from');
				const to = str('to');
				this.commit(() => this.moveFolderInside(from, to, by, true));
				return [{ seq: this.currentSeq() }];
			}
			case 'delete': {
				const id = pageId();
				const seen = payload();
				this.commit(() => {
					const page = this.byId(id);
					if (!page) return; // Already gone: deleting twice is fine.
					if (this.hasUnseen(id, seen)) throw new SyncError('changed', 'This page has edits you never saw, so it was kept.');
					this.trashPage(page, by);
				});
				return [{ seq: this.currentSeq() }];
			}
			default:
				throw new SyncError('bad-request', 'Unknown request.');
		}
	}

	/** Answers a pull: for each page, the edits missing from the state vector the device sent. */
	private pull(ids: unknown, vectors: Uint8Array[]): [Record<string, unknown>, Uint8Array[]] {
		if (!Array.isArray(ids) || ids.length > MAX_PULL || !ids.every((id) => typeof id === 'string' && PAGE_ID.test(id))) {
			throw new SyncError('bad-request', `"ids" must list up to ${MAX_PULL} page ids.`);
		}
		if (vectors.length !== ids.length) throw new SyncError('bad-request', 'Send one state vector per id.');
		const pages: PulledPage[] = [];
		const updates: Uint8Array[] = [];
		let bytes = 0;
		ids.forEach((id: string, i) => {
			const row = this.sql
				.exec<{ path: string; seq: number; updated_at: number }>(`SELECT path, seq, updated_at FROM pages WHERE id = ?`, id)
				.toArray()[0];
			if (!row) return pages.push({ id, missing: true });
			if (bytes > PULL_BYTES) return pages.push({ id, later: true });
			let update: Uint8Array;
			try {
				update = vectors[i].length ? Y.encodeStateAsUpdate(this.loadDoc(id), vectors[i]) : Y.encodeStateAsUpdate(this.loadDoc(id));
			} catch {
				throw new SyncError('bad-request', `The state vector for ${id} is malformed.`);
			}
			bytes += update.length;
			pages.push({ id, path: row.path, seq: row.seq, update: updates.length, updatedAt: row.updated_at });
			updates.push(update);
		});
		return [{ pages }, updates];
	}

	/** True if the page holds edits beyond the state vector `seen` (a device's view of it). */
	private hasUnseen(id: string, seen: Uint8Array): boolean {
		let device: Map<number, number>;
		try {
			device = Y.decodeStateVector(seen);
		} catch {
			throw new SyncError('bad-request', 'That state vector is malformed.');
		}
		const server = Y.decodeStateVector(Y.encodeStateVector(this.loadDoc(id)));
		for (const [client, clock] of server) if ((device.get(client) ?? 0) < clock) return true;
		return false;
	}

	private byId(id: string): Page | null {
		const row = this.sql.exec<PageRow>(`SELECT id, path, content, etag, updated_at FROM pages WHERE id = ?`, id).toArray()[0];
		return row ? this.toPage(row) : null;
	}

	/** Runs a write in a transaction, then tells connected devices what changed. */
	private commit<T>(fn: () => T): T {
		this.outbox = [];
		this.changeAt = Date.now();
		try {
			let result: T;
			try {
				result = this.ctx.storage.transactionSync(fn);
			} catch (error) {
				// A refusal may rest on an old total (a brian deleted since, say): check again soon.
				if (error instanceof StorageFull) this.scheduleReport();
				throw error;
			}
			this.scheduleReport();
			if (this.changedBy) this.sharedChange(this.changedBy);
			for (const ws of this.ctx.getWebSockets()) {
				if (ws === this.origin) continue;
				for (const frame of this.outbox) {
					try {
						ws.send(frame);
					} catch {
						// A socket closing mid-send catches up with `changes` when it reconnects.
					}
				}
			}
			return result;
		} finally {
			this.outbox = [];
			this.changeAt = null;
			this.changedBy = null;
		}
	}

	/** Queues a message for the other devices (only if any are connected). */
	private emit(message: Reply, payloads: Uint8Array[] = []): void {
		if (this.ctx.getWebSockets().length) this.outbox.push(encodeFrame(message, payloads));
	}

	private pageCount(): number {
		return this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM pages`).one().n;
	}

	/** New pages must be markdown, and the vault must have room. */
	private checkCanCreate(path: string): void {
		checkMarkdown(path);
		if (this.pageCount() >= LIMITS.pagesPerBrian) {
			throw new VaultError(`This brian is full (${LIMITS.pagesPerBrian.toLocaleString('en-US')} pages). Delete some pages to make room.`, 'full');
		}
	}

	/** The page at `path` in any casing (paths are case-insensitive), or null. */
	private find(path: string): Page | null {
		const row = this.sql
			.exec<PageRow>(`SELECT id, path, content, etag, updated_at FROM pages WHERE fold = ?`, foldPath(path))
			.toArray()[0];
		return row ? this.toPage(row) : null;
	}

	private toPage(row: PageRow): Page {
		return { id: row.id, path: row.path, content: row.content, etag: row.etag, updatedAt: row.updated_at };
	}

	/**
	 * `path` with its folders in the casing they already have ("Notes/x.md" → "notes/x.md" when
	 * notes/ exists), so a folder never splits into two that a Mac or Windows would merge.
	 */
	private inExistingFolders(path: string): string {
		const segments = path.split('/');
		for (let i = segments.length - 1; i > 0; i--) {
			const prefix = `${foldPath(segments.slice(0, i).join('/'))}/`;
			// Every folded path that starts with `prefix` sorts in [prefix, prefix with "/" → "0").
			const row = this.sql
				.exec<{ path: string }>(`SELECT path FROM pages WHERE fold >= ?1 AND fold < ?2 LIMIT 1`, prefix, `${prefix.slice(0, -1)}0`)
				.toArray()[0];
			if (row) return [...row.path.split('/').slice(0, i), ...segments.slice(i)].join('/');
		}
		return path;
	}

	/** The last change number given out, 0 before the first change. */
	private currentSeq(): number {
		return this.sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'seq'`).toArray()[0]?.value ?? 0;
	}

	/** The next change number. Never reused, even after the page that had it is gone. */
	private nextSeq(): number {
		return this.sql
			.exec<{ value: number }>(
				`INSERT INTO meta (key, value) VALUES ('seq', 1) ON CONFLICT (key) DO UPDATE SET value = value + 1 RETURNING value`
			)
			.one().value;
	}

	/** Creates a page from text (MCP), or from a device's Yjs state under the device's id (sync). */
	private create(path: string, text: string, by: Author, from?: { id: string; state: Uint8Array }): Page {
		const id = from?.id ?? `p_${crypto.randomUUID()}`;
		const doc = this.newDoc();
		if (from) {
			this.applyTo(doc, from.state);
			text = doc.getText(TEXT).toString();
			checkSize(text);
		} else {
			doc.getText(TEXT).insert(0, text);
		}
		this.saveDoc(id, doc);
		this.checkRoom(by);
		const page: Page = { id, path, content: text, etag: crypto.randomUUID(), updatedAt: Date.now() };
		this.sql.exec(
			`INSERT INTO pages (id, path, fold, content, etag, updated_at, seq) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			id,
			path,
			foldPath(path),
			text,
			page.etag,
			page.updatedAt,
			this.nextSeq()
		);
		this.sql.exec(`INSERT INTO pages_fts (path, content) VALUES (?, ?)`, path, text);
		this.record(id, 'create', path, null, by);
		this.emit({ t: 'page', id, path, seq: this.currentSeq() }, [Y.encodeStateAsUpdate(doc)]);
		return page;
	}

	/** Applies splices to the page's Yjs document, and stores the text it now reads. */
	private change(page: Page, list: Splice[], by: Author): Page {
		if (!list.length) return page;
		const doc = this.loadDoc(page.id);
		const before = Y.encodeStateVector(doc);
		doc.transact(() => applySplices(doc.getText(TEXT), list));
		return this.store(page, doc, before, by);
	}

	/** Applies a device's Yjs update to a page. */
	private applyUpdate(page: Page, update: Uint8Array, by: Author): Page {
		const doc = this.loadDoc(page.id);
		const before = Y.encodeStateVector(doc);
		this.applyTo(doc, update);
		return this.store(page, doc, before, by);
	}

	/** Saves an edited Yjs document and the text it now reads, and tells other devices. */
	private store(page: Page, doc: Y.Doc, before: Uint8Array, by: Author): Page {
		const content = doc.getText(TEXT).toString();
		checkSize(content);
		const grew = !sameBytes(before, Y.encodeStateVector(doc));
		this.saveDoc(page.id, doc);
		if (content === page.content && !grew) return page;
		// Shrinking a page is always allowed, so a full Brian can still be cleaned up.
		if (content.length > page.content.length) this.checkRoom(by);
		const changed: Page = { ...page, content, etag: crypto.randomUUID(), updatedAt: Date.now() };
		this.sql.exec(
			`UPDATE pages SET content = ?, etag = ?, updated_at = ?, seq = ? WHERE id = ?`,
			content,
			changed.etag,
			changed.updatedAt,
			this.nextSeq(),
			page.id
		);
		this.sql.exec(`DELETE FROM pages_fts WHERE path = ?`, page.path);
		this.sql.exec(`INSERT INTO pages_fts (path, content) VALUES (?, ?)`, page.path, content);
		this.record(page.id, 'edit', page.path, null, by);
		this.emit({ t: 'page', id: page.id, path: page.path, seq: this.currentSeq() }, [Y.encodeStateAsUpdate(doc, before)]);
		return changed;
	}

	/**
	 * Brings a trashed page back because a device edited it: an edit beats a delete. It returns
	 * to its old path, or "name 2.md" if that's been taken since.
	 */
	private restore(id: string, update: Uint8Array, by: Author): Page | null {
		const trashed = this.sql
			.exec<{ path: string }>(`SELECT path FROM trash WHERE page_id = ? ORDER BY id DESC LIMIT 1`, id)
			.toArray()[0];
		if (!trashed || !this.hasDoc(id)) return null;
		const path = this.freePath(this.inExistingFolders(trashed.path));
		this.checkCanCreate(path);
		const doc = this.loadDoc(id);
		this.applyTo(doc, update);
		const content = doc.getText(TEXT).toString();
		checkSize(content);
		this.saveDoc(id, doc);
		this.checkRoom(by);
		const page: Page = { id, path, content, etag: crypto.randomUUID(), updatedAt: Date.now() };
		this.sql.exec(
			`INSERT INTO pages (id, path, fold, content, etag, updated_at, seq) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			id,
			path,
			foldPath(path),
			content,
			page.etag,
			page.updatedAt,
			this.nextSeq()
		);
		this.sql.exec(`INSERT INTO pages_fts (path, content) VALUES (?, ?)`, path, content);
		this.sql.exec(`DELETE FROM trash WHERE page_id = ?`, id);
		this.sql.exec(`DELETE FROM deleted WHERE id = ?`, id);
		this.record(id, 'restore', path, null, by);
		this.emit({ t: 'page', id, path, seq: this.currentSeq() }, [Y.encodeStateAsUpdate(doc)]);
		return page;
	}

	/** `path` if it's free (or already this page's), otherwise the first free "name n.md". */
	private freePath(path: string, self?: string): string {
		let candidate = path;
		for (let n = 2; ; n++) {
			const clash = this.find(candidate);
			if (!clash || clash.id === self) return candidate;
			candidate = numbered(path, n);
		}
	}

	private relocate(page: Page, path: string, by: Author): Page {
		const moved: Page = { ...page, path, updatedAt: Date.now() };
		this.sql.exec(
			`UPDATE pages SET path = ?, fold = ?, updated_at = ?, seq = ? WHERE id = ?`,
			path,
			foldPath(path),
			moved.updatedAt,
			this.nextSeq(),
			page.id
		);
		this.sql.exec(`UPDATE pages_fts SET path = ? WHERE path = ?`, path, page.path);
		this.record(page.id, 'move', path, page.path, by);
		this.emit({ t: 'page', id: page.id, path, seq: this.currentSeq() });
		return moved;
	}

	/** Adds to the page's history, folding a quick run of edits by one author into one entry. */
	private record(pageId: string, action: HistoryEntry['action'], path: string, fromPath: string | null, by: Author): void {
		const now = this.changeAt ?? Date.now();
		if (by.user && this.ctx.id.name?.startsWith('b_')) this.changedBy = by;
		if (action === 'edit') {
			const last = this.sql
				.exec<{ seq: number; action: string; user_id: string; source: string; at: number }>(
					`SELECT seq, action, user_id, source, at FROM history WHERE page_id = ? ORDER BY seq DESC LIMIT 1`,
					pageId
				)
				.toArray()[0];
			if (last && last.action === 'edit' && last.user_id === by.user && last.source === by.source && now - last.at < HISTORY_MERGE_MS) {
				this.sql.exec(`UPDATE history SET at = ? WHERE seq = ?`, now, last.seq);
				return;
			}
		}
		this.sql.exec(
			`INSERT INTO history (page_id, action, path, from_path, user_id, source, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			pageId,
			action,
			path,
			fromPath,
			by.user,
			by.source,
			now
		);
	}

	/**
	 * A document holding `state`, making its own edits as this brian's one Yjs client. The id is
	 * set after the state goes in: Yjs gives a document a new random id when an update brings in
	 * edits made under its own, so setting it first gave every agent edit a client of its own.
	 */
	private newDoc(state?: Uint8Array): Y.Doc {
		const doc = new Y.Doc();
		if (state) Y.applyUpdate(doc, state);
		doc.clientID = this.sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'client'`).one().value;
		return doc;
	}

	private loadDoc(pageId: string): Y.Doc {
		const parts = this.sql
			.exec<{ data: ArrayBuffer }>(`SELECT data FROM ystate WHERE page_id = ? ORDER BY part`, pageId)
			.toArray()
			.map((r) => new Uint8Array(r.data));
		const state = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
		let offset = 0;
		for (const part of parts) {
			state.set(part, offset);
			offset += part.length;
		}
		return this.newDoc(state);
	}

	private hasDoc(pageId: string): boolean {
		return this.sql.exec(`SELECT 1 FROM ystate WHERE page_id = ? LIMIT 1`, pageId).toArray().length > 0;
	}

	/** Applies a Yjs update from a device, refusing malformed ones. */
	private applyTo(doc: Y.Doc, update: Uint8Array): void {
		try {
			Y.applyUpdate(doc, update);
		} catch {
			throw new SyncError('bad-request', 'That Yjs update is malformed.');
		}
	}

	private saveDoc(pageId: string, doc: Y.Doc): void {
		const state = Y.encodeStateAsUpdate(doc);
		if (state.length > MAX_STATE_BYTES) throw new VaultError('This page has grown too large to store.', 'too_large');
		this.sql.exec(`DELETE FROM ystate WHERE page_id = ?`, pageId);
		for (let part = 0; part * PART_BYTES < state.length || part === 0; part++) {
			const chunk = state.slice(part * PART_BYTES, (part + 1) * PART_BYTES);
			this.sql.exec(`INSERT INTO ystate (page_id, part, data) VALUES (?, ?, ?)`, pageId, part, chunk.buffer);
		}
	}
}

/** A 32-bit FNV-1a hash, to tell whether a text changed without storing it. */
function fnv1a(text: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
	return hash >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function base64url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(text: string): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
	return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The deepest folder holding both paths, with a trailing slash ("" when only the root does). */
function commonFolder(a: string, b: string): string {
	const x = a.split('/');
	const y = b.split('/');
	let i = 0;
	while (i < Math.min(x.length, y.length) - 1 && x[i] === y[i]) i++;
	return i ? `${x.slice(0, i).join('/')}/` : '';
}
