import { createSession, pkceChallenge, SESSION_COOKIE, setUsername, signIn, type Outcome, type User } from '@brian/shared';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';

export const ORIGIN = env.BASE_URL;
export const REDIRECT_URI = 'http://localhost:6274/callback';

/** Calls the Worker under test without following redirects. */
export function call(path: string, init: RequestInit = {}): Promise<Response> {
	const url = new URL(path, ORIGIN);
	// Real requests always carry Host; the MCP handler checks it against DNS rebinding.
	const headers = new Headers(init.headers);
	headers.set('Host', url.host);
	return exports.default.fetch(url, { redirect: 'manual', ...init, headers });
}

/** A minimal cookie jar: remembers Set-Cookie values and sends them back. */
export class Jar {
	private cookies = new Map<string, string>();

	constructor(initial: Record<string, string> = {}) {
		for (const [name, value] of Object.entries(initial)) this.cookies.set(name, value);
	}

	header(): string {
		return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
	}

	store(response: Response): void {
		for (const cookie of response.headers.getSetCookie()) {
			const [pair] = cookie.split(';');
			const [name, ...value] = pair.split('=');
			this.cookies.set(name.trim(), value.join('='));
		}
	}

	async fetch(path: string, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		headers.set('Cookie', this.header());
		const response = await call(path, { ...init, headers });
		this.store(response);
		return response;
	}
}

/**
 * A user with a website session, as if they had logged in with GitHub and picked a username
 * (random unless given; pass null for a user who hasn't picked one yet).
 */
export async function signedInUser(
	email: string,
	username: string | null = `u${crypto.randomUUID().slice(0, 8)}`
): Promise<{ user: User; jar: Jar }> {
	const user = await signIn(env.DB, { provider: 'github', providerUserId: email, email, name: null });
	if (username) {
		const result = await setUsername(env.DB, user.id, username);
		if (!result.ok) throw new Error(result.message);
		user.username = result.username;
	}
	const token = await createSession(env.DB, user.id);
	return { user, jar: new Jar({ [SESSION_COOKIE]: token }) };
}

export async function registerClient(name = 'Test client'): Promise<string> {
	const response = await call('/oauth/register', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: 'none' })
	});
	return ((await response.json()) as { client_id: string }).client_id;
}

export async function authorizeUrl(clientId: string, verifier: string): Promise<string> {
	const url = new URL('/authorize', ORIGIN);
	url.search = new URLSearchParams({
		response_type: 'code',
		client_id: clientId,
		redirect_uri: REDIRECT_URI,
		scope: 'brian',
		state: 'client-state',
		code_challenge: await pkceChallenge(verifier),
		code_challenge_method: 'S256',
		resource: `${ORIGIN}/mcp`
	}).toString();
	return url.pathname + url.search;
}

export const consentHandle = (html: string) => /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? '';

/** Runs the whole connect flow for a signed-in user and returns an MCP access token. */
export async function connect(jar: Jar, app?: string): Promise<string> {
	return (await connectTokens(jar, app)).access_token;
}

/** The connect flow's whole token response, and the client it registered. */
export async function connectTokens(jar: Jar, app?: string): Promise<{ access_token: string; refresh_token: string; expires_in: number; clientId: string }> {
	const clientId = await registerClient(app);
	const verifier = 'v'.repeat(50);
	const consent = await jar.fetch(await authorizeUrl(clientId, verifier));
	const handle = consentHandle(await consent.text());
	const approved = await jar.fetch('/authorize', {
		method: 'POST',
		body: new URLSearchParams({ handle, decision: 'approve' })
	});
	const code = new URL(approved.headers.get('Location')!).searchParams.get('code')!;
	const token = await call('/oauth/token', {
		method: 'POST',
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			client_id: clientId,
			redirect_uri: REDIRECT_URI,
			code_verifier: verifier,
			resource: `${ORIGIN}/mcp`
		})
	});
	return { ...((await token.json()) as { access_token: string; refresh_token: string; expires_in: number }), clientId };
}

/**
 * Calls an MCP tool and returns its text and whether it was an error. Blocks meant only for the
 * assistant (the first-run setup note) are left out of `text` and returned as `notes`.
 */
export async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
	const response = await call('/mcp', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream'
		},
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
	});
	const body = await response.text();
	const json = JSON.parse(body.startsWith('{') ? body : /^data: (.*)$/m.exec(body)![1]);
	if (!json.result) throw new Error(`MCP ${response.status}: ${body}`);
	if (!json.result) throw new Error(`MCP ${response.status}: ${body}`);
	const blocks = json.result.content as { text: string; annotations?: { audience?: string[] } }[];
	const forAssistant = (c: (typeof blocks)[number]) => c.annotations?.audience?.length === 1 && c.annotations.audience[0] === 'assistant';
	return {
		text: blocks.filter((c) => !forAssistant(c)).map((c) => c.text).join('\n'),
		isError: Boolean(json.result.isError),
		notes: blocks.filter(forAssistant).map((c) => c.text)
	};
}

/** Awaits a call that should fail and returns its message (Durable Object RPC rejections). */
export async function failure(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	throw new Error('Expected the call to fail');
}

/**
 * Makes `username` a member the only way there is: the owner adds them as a friend, invites them,
 * and they accept. Returns the first refusal along the way.
 */
export async function addMember(ownerId: string, brianId: string, username: string, role: 'editor' | 'viewer'): Promise<Outcome> {
	const account = exports.Account;
	const friended = await account.addFriend(ownerId, username);
	if (!friended.ok) return friended;
	const invited = await account.invite(ownerId, brianId, username, role);
	if (!invited.ok) return invited;
	const id = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first<string>('id');
	const accepted = await account.acceptInvite(id!, brianId);
	return accepted.ok ? { ok: true, value: undefined } : accepted;
}

/**
 * Puts a personal brian back the way Brians were before subbrians/: the agents' folder at brian/,
 * not yet moved. `mine` pages are written afterwards, as the user's own notes.
 */
export async function legacy(userId: string, mine: Record<string, string> = {}): Promise<void> {
	await runInDurableObject(env.VAULT.getByName(userId), (vault, state) => {
		const has = state.storage.sql.exec(`SELECT COUNT(*) AS n FROM pages WHERE substr(fold, 1, 10) = 'subbrians/'`).one().n;
		if (has) vault.moveFolder('subbrians', 'brian');
		for (const [path, content] of Object.entries(mine)) vault.write(path, content);
		state.storage.sql.exec(`DELETE FROM meta WHERE key = 'subbrians'`);
	});
}
