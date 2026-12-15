import { VaultError } from './paths';

// Pages as lines, for agents: search says which line a match is on, read_page reads a range of
// lines, append_page adds after one. A line is the text between two line breaks; in Obsidian,
// which doesn't hard-wrap, that's a paragraph, a list item, a heading or a table row.

/** The page's lines. A final line break ends the last line; it doesn't start an empty one. */
export function linesOf(content: string): string[] {
	if (content === '') return [];
	const lines = content.split('\n');
	if (lines[lines.length - 1] === '') lines.pop();
	return lines;
}

/** The words of a search query, lowercased, without FTS syntax: what to look for in a line. */
export function queryWords(query: string): { word: string; prefix: boolean }[] {
	return query
		.split(/\s+/)
		.map((w) => {
			const prefix = w.endsWith('*');
			const word = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase();
			return { word, prefix };
		})
		.filter((w) => w.word);
}

/** How many of the words a line holds. Matching is by substring: "valid" finds "validation" too. */
export function wordsIn(line: string, words: { word: string }[]): number {
	const lower = line.toLowerCase();
	return words.filter((w) => lower.includes(w.word)).length;
}

/** The 1-based line that holds most of the words (the first such), or null if none holds any. */
export function bestLine(content: string, words: { word: string }[]): number | null {
	let best = 0;
	let at: number | null = null;
	linesOf(content).forEach((line, i) => {
		const n = wordsIn(line, words);
		if (n > best) {
			best = n;
			at = i + 1;
		}
	});
	return at;
}

/** A line shortened around its first match, with `marks` around every match. */
export function markLine(line: string, words: { word: string }[], marks: [string, string], max = 240): string {
	const lower = line.toLowerCase();
	const first = Math.min(...words.map((w) => lower.indexOf(w.word)).filter((i) => i >= 0));
	let start = 0;
	let end = line.length;
	if (line.length > max) {
		start = Number.isFinite(first) ? Math.max(0, first - Math.floor(max / 3)) : 0;
		end = Math.min(line.length, start + max);
	}
	const piece = line.slice(start, end);
	const pattern = words.map((w) => w.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
	const marked = pattern ? piece.replace(new RegExp(pattern, 'giu'), (m) => `${marks[0]}${m}${marks[1]}`) : piece;
	return `${start > 0 ? '…' : ''}${marked.trim()}${end < line.length ? '…' : ''}`;
}

/** "130-160", "142" or "130-" as a 1-based, inclusive range. Throws a message an agent can act on. */
export function parseLines(spec: string): { from: number; to: number | null } {
	const match = /^\s*(\d+)\s*(?:(-)\s*(\d*)\s*)?$/.exec(spec);
	if (!match) throw new VaultError(`lines must look like "130-160", "142" or "130-" (from line 130 to the end); got "${spec}".`);
	const from = Number(match[1]);
	const to = match[2] ? (match[3] ? Number(match[3]) : null) : from;
	if (from < 1) throw new VaultError('Lines are numbered from 1.');
	if (to !== null && to < from) throw new VaultError(`lines "${spec}" ends before it starts.`);
	return { from, to };
}

/** At most this many characters per read by lines, so one huge line can't flood an agent's context. */
export const MAX_READ_CHARS = 40_000;

/**
 * Lines `from` to `to` of a page, each prefixed with its number and a tab. Stops early, saying
 * where, if the lines run past MAX_READ_CHARS.
 */
export function readLines(content: string, spec: string): { text: string; from: number; to: number; total: number; more: boolean } {
	const lines = linesOf(content);
	const { from, to } = parseLines(spec);
	const total = lines.length;
	if (from > Math.max(total, 1)) throw new VaultError(`The page has ${total} line${total === 1 ? '' : 's'}; line ${from} is past its end.`);
	const last = Math.min(to ?? total, total);
	const out: string[] = [];
	let chars = 0;
	let end = from - 1;
	for (let n = from; n <= last; n++) {
		const line = `${n}\t${lines[n - 1]}`;
		if (out.length && chars + line.length > MAX_READ_CHARS) break;
		out.push(line);
		chars += line.length + 1;
		end = n;
	}
	return { text: out.join('\n'), from, to: end, total, more: end < last };
}

/**
 * Where text added after line `after` goes, and the text as it must be inserted so it starts on
 * a line of its own and doesn't run into the line after it. `after` 0 is the top of the page; no
 * `after` is the end.
 */
export function insertion(content: string, text: string, after?: number): { index: number; insert: string } {
	const lines = linesOf(content);
	const body = text.endsWith('\n') ? text : `${text}\n`;
	if (after === undefined || after >= lines.length) {
		if (after !== undefined && after > lines.length) {
			throw new VaultError(`The page has ${lines.length} line${lines.length === 1 ? '' : 's'}; there is no line ${after} to add after.`);
		}
		if (content === '' || content.endsWith('\n')) return { index: content.length, insert: body };
		return { index: content.length, insert: `\n${body}` };
	}
	if (after < 0) throw new VaultError('after_line is a line number: 0 for the top of the page, or 1 and up.');
	let index = 0;
	for (let i = 0; i < after; i++) index += lines[i].length + 1;
	return { index, insert: body };
}
