import type { Field } from './analytics-events';

/**
 * What a usage event says about a crash: the kind of error and where in our code it was thrown.
 * Never the message, which can quote a note or a path, and never the whole stack.
 */

/** The kinds of errors we name. An error can call itself anything, so any other is sent as "Error". */
const CRASH_TYPES = [
	'Error',
	'AbortError',
	'AggregateError',
	'DataCloneError',
	'EvalError',
	'InvalidStateError',
	'NetworkError',
	'NotSupportedError',
	'OperationError',
	'QuotaExceededError',
	'RangeError',
	'ReferenceError',
	'SyntaxError',
	'TimeoutError',
	'TypeError',
	'URIError'
] as const;
type CrashType = (typeof CRASH_TYPES)[number];

export interface Crash {
	type: CrashType;
	/** The line of our code that threw. Deployed, that's a line of the built file. */
	at?: { file: string; line: number; column: number; function?: string };
}

const FILE = /^[\w.+@$-]{1,80}\.(?:js|mjs|ts|svelte)$/;
const FUNCTION = /^[\w$.<>]{1,60}$/;
/** "    at Vault.read (/path/index.js:12:34)", "    at async load (…)" or "    at index.js:12:34". */
const FRAME = /^\s+at (?:(?:async |new )?([^\s()]+)(?: \[as [^\]]*\])? \()?(?:[^()\s]*\/)?([^/()\s:]+):(\d{1,7}):(\d{1,7})\)?$/;

/**
 * Reads an error's type and the first line of its stack. A stack starts with the message, which can
 * have any lines in it, ones that look like code too: only what follows the message is read, and
 * nothing is when the message isn't there word for word.
 */
export function crashOf(error: unknown): Crash {
	if (!(error instanceof Error)) return { type: 'Error' };
	const type = CRASH_TYPES.find((t) => t === error.name) ?? 'Error';
	const { stack, message } = error;
	if (typeof stack !== 'string' || typeof message !== 'string') return { type };
	const header = message ? stack.indexOf(message) + message.length : stack.indexOf('\n');
	if (message ? !stack.includes(message) : !/^[\w.]*(?:: ?)?\n/.test(stack)) return { type };
	for (const line of stack.slice(header).split('\n').slice(1)) {
		const frame = FRAME.exec(line);
		if (!frame) continue;
		const [, name, file, atLine, column] = frame;
		if (!FILE.test(file)) return { type };
		return { type, at: { file, line: Number(atLine), column: Number(column), function: name && FUNCTION.test(name) ? name : undefined } };
	}
	return { type };
}

/**
 * The crash as PostHog's `$exception_list`. It takes the error itself, not a description someone put
 * together, so the names in it can only be ones from our code. PostHog shows `value` as the message:
 * it's the part here.
 */
export const crash =
	(part: Field<unknown>): Field<{ error: unknown; part: string }> =>
	(given) => {
		if (!given || typeof given !== 'object' || !('error' in given)) return undefined;
		const { type, at } = crashOf(given.error);
		return [
			{
				type,
				value: `in ${part((given as { part?: unknown }).part) ?? 'unknown'}`,
				mechanism: { type: 'generic', handled: false, synthetic: false },
				...(at && {
					stacktrace: { type: 'raw', frames: [{ platform: 'node:javascript', filename: at.file, function: at.function ?? '?', lineno: at.line, colno: at.column, in_app: true }] }
				})
			}
		];
	};
