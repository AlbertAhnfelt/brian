import {
	type BrianAction,
	type Failure,
	failureOf,
	isValidName,
	LIMITS,
	NAME_RULES,
	normalizeName,
	personalBrianMd,
	SUBBRIANS_DIR,
	subbrianDir,
	sharedBrianMd,
	type BrianSummary,
	type BrianView,
	type DeletedBrian,
	type Invite,
	type Invited,
	type Member,
	type SentInvite,
	type Outcome,
	type Role,
	type Visibility
} from '@brian/shared';
import { log as logEvent, reason } from '../log';
import type { Vault } from '../vault/vault';

/**
 * Subbrians and their members. Every function acts as `userId` and checks that user's role
 * before changing anything. Callers pass a user ID they have verified (an MCP token, or the
 * website's session over the service binding).
 */

/** The bindings this code needs: callers pass the Worker's env. */
export type Bindings = Pick<Env, 'DB' | 'VAULT' | 'BASE_URL'>;

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
const no = (message: string, code: Failure = 'invalid'): { ok: false; message: string; code: Failure } => ({ ok: false, message, code });
const done: Outcome = { ok: true, value: undefined };

const NOT_FOUND = 'No such subbrian.';

/**
 * The user's personal brian, with its agents' folder moved from brian/ to subbrians/ first, once
 * (see `Vault.adoptSubbrians`). Use it for anything that reads or writes the personal brian. When
 * pages moved, the user's sync sockets close: devices reconnect, and plugins that don't know
 * subbrians/ are refused then.
 */
export async function personalVault(env: Bindings, userId: string): Promise<DurableObjectStub<Vault>> {
	const vault = env.VAULT.getByName(userId);
	const moved = await vault.adoptSubbrians();
	if (moved) {
		logEvent('info', 'subbrians.adopted', { userId, pages: moved });
		await closeSync(env, userId).catch((error) => logEvent('warn', 'subbrians.close_failed', { userId, reason: reason(error) }));
	}
	return vault;
}

/** What the website records as the app for changes made there. */
export const WEBSITE = 'website';

/** One thing that happened to a subbrian, for its Activity log. */
interface Logged {
	targetUser?: string | null;
	target?: string | null;
	role?: string | null;
	from?: string | null;
}

/** What a change that may have been one already returns, so that only real changes are counted. */
interface Changed {
	changed: boolean;
}

/** Records a change to a brian (see migrations/0008_activity.sql). A failure here never fails the change. */
async function log(db: D1Database, brianId: string, userId: string, source: string, action: BrianAction, entry: Logged = {}): Promise<void> {
	await db
		.prepare('INSERT INTO activity (brian_id, user_id, source, action, target_user, target, role, from_value, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
		.bind(brianId, userId, source, action, entry.targetUser ?? null, entry.target ?? null, entry.role ?? null, entry.from ?? null, Date.now())
		.run()
		.catch((error: Error) => console.error('logging activity failed', error.message));
}

/** A user's memberships, with what their Brian needs to route paths. */
export async function membershipsOf(db: D1Database, userId: string): Promise<BrianSummary[]> {
	const rows = await db
		.prepare(
			`SELECT brians.id, brians.name, brians.visibility, members.role, members.mount
			 FROM members JOIN brians ON brians.id = members.brian_id
			 WHERE members.user_id = ? AND brians.deleted_at IS NULL ORDER BY members.mount`
		)
		.bind(userId)
		.all<BrianSummary>();
	return rows.results;
}

async function membership(db: D1Database, userId: string, brianId: string): Promise<BrianSummary | null> {
	return db
		.prepare(
			`SELECT brians.id, brians.name, brians.visibility, members.role, members.mount
			 FROM members JOIN brians ON brians.id = members.brian_id
			 WHERE members.user_id = ? AND members.brian_id = ? AND brians.deleted_at IS NULL`
		)
		.bind(userId, brianId)
		.first<BrianSummary>();
}

/** The caller's membership if they own the brian. A non-owner gets the same answer as a stranger. */
async function owned(db: D1Database, userId: string, brianId: string): Promise<BrianSummary | null> {
	const found = await membership(db, userId, brianId);
	return found?.role === 'owner' ? found : null;
}

async function userByUsername(db: D1Database, username: string): Promise<{ id: string; username: string } | null> {
	return db
		.prepare('SELECT id, username FROM users WHERE username = ?')
		.bind(normalizeName(username))
		.first<{ id: string; username: string }>();
}

/**
 * The user signed in with this email, if any (a provider-verified address, on any of their logins).
 * Users without a username count too: an invitation waits for them until they pick one.
 */
async function userByEmail(db: D1Database, email: string): Promise<{ id: string; username: string | null } | null> {
	return db
		.prepare(
			`SELECT id, username FROM users WHERE email = ?1 OR id IN (SELECT user_id FROM accounts WHERE email = ?1)
			 ORDER BY created_at LIMIT 1`
		)
		.bind(email)
		.first<{ id: string; username: string | null }>();
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function usernameOf(db: D1Database, userId: string): Promise<string | null> {
	return db.prepare('SELECT username FROM users WHERE id = ?').bind(userId).first<string>('username');
}

/**
 * A free folder name for a subbrian in this user's Brian: `name`, else `name-2`, `name-3`, …
 * It must not be the user's own agent folder, another mount, or a folder already holding the
 * user's own pages under subbrians/.
 */
async function pickMount(env: Bindings, userId: string, name: string, keep?: string): Promise<string | null> {
	const username = await usernameOf(env.DB, userId);
	if (!username) return null;
	// `keep`: the folder the brian being moved has now, free for itself.
	const taken = new Set((await membershipsOf(env.DB, userId)).map((m) => m.mount).filter((m) => m !== keep));
	const personal = await personalVault(env, userId);
	for (let n = 1; n <= LIMITS.folderNameAttempts; n++) {
		const suffix = n === 1 ? '' : `-${n}`;
		const candidate = name.slice(0, 32 - suffix.length).replace(/-+$/, '') + suffix;
		if (!isValidName(candidate) || candidate === username || taken.has(candidate)) continue;
		const { folders, files } = await personal.list(subbrianDir(candidate));
		if (folders.length || files.length) continue;
		return candidate;
	}
	return null;
}

async function roomForAnother(db: D1Database, userId: string): Promise<boolean> {
	const count = await db.prepare('SELECT COUNT(*) AS n FROM members WHERE user_id = ?').bind(userId).first<number>('n');
	return (count ?? 0) < LIMITS.sharedBriansPerUser;
}

/** Adds a membership with a free folder name. */
async function insertMember(env: Bindings, brian: { id: string; name: string }, userId: string, role: Role): Promise<Outcome<string>> {
	if (!(await roomForAnother(env.DB, userId))) return no(`A Brian can hold at most ${LIMITS.sharedBriansPerUser} subbrians.`, 'full');
	const mount = await pickMount(env, userId, brian.name);
	if (!mount) return no(`No free folder name for this subbrian. Choose a username first, or free up folders in ${SUBBRIANS_DIR}.`, 'full');
	try {
		// Only into a brian that's live: one deleted meanwhile (while the folder name was chosen) takes no one.
		const added = await env.DB.prepare(
			`INSERT INTO members (brian_id, user_id, role, mount)
			 SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM brians WHERE id = ?1 AND deleted_at IS NULL)`
		)
			.bind(brian.id, userId, role, mount)
			.run();
		if (!added.meta.changes) return no(NOT_FOUND, 'not_found');
	} catch (error) {
		if (String(error).includes('UNIQUE')) return no('Already a member, or the folder name was just taken. Try again.', 'exists');
		throw error;
	}
	return ok(mount);
}

export async function createBrian(env: Bindings, userId: string, input: string, visibility: Visibility, source = WEBSITE): Promise<Outcome<BrianSummary>> {
	const name = normalizeName(input);
	if (!isValidName(name)) return no(`Subbrian names are ${NAME_RULES}`);
	if (visibility !== 'private' && visibility !== 'public') return no('Unknown visibility.');
	if (!(await usernameOf(env.DB, userId))) return no('Choose a username first.', 'not_set_up');
	// Brians in the trash count too: restoring one must never take a user past the limit.
	const owned = await env.DB.prepare(
		`SELECT (SELECT COUNT(*) FROM members WHERE user_id = ?1 AND role = 'owner')
		      + (SELECT COUNT(*) FROM deleted_members WHERE user_id = ?1 AND role = 'owner') AS n`
	)
		.bind(userId)
		.first<number>('n');
	if ((owned ?? 0) >= LIMITS.ownedBriansPerUser) {
		return no(`You can own at most ${LIMITS.ownedBriansPerUser} subbrians, counting the ones in the trash. Delete one you don't need first.`, 'full');
	}
	const id = `b_${crypto.randomUUID()}`;
	await env.DB.prepare('INSERT INTO brians (id, name, visibility) VALUES (?, ?, ?)').bind(id, name, visibility).run();
	const joined = await insertMember(env, { id, name }, userId, 'owner');
	if (!joined.ok) {
		await env.DB.prepare('DELETE FROM brians WHERE id = ?').bind(id).run();
		return joined;
	}
	await env.VAULT.getByName(id).write('BRIAN.md', sharedBrianMd(id, name));
	await log(env.DB, id, userId, source, 'brian.create', { target: name, role: visibility });
	await notify(env, userId);
	return ok({ id, name, visibility, role: 'owner', mount: joined.value });
}

export async function viewBrian(db: D1Database, userId: string, brianId: string): Promise<BrianView | null> {
	const mine = await membership(db, userId, brianId);
	if (mine) {
		const members = await db
			.prepare(
				`SELECT users.username, members.role FROM members JOIN users ON users.id = members.user_id
				 WHERE members.brian_id = ? ORDER BY CASE members.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, users.username`
			)
			.bind(brianId)
			.all<Member>();
		// Invitations to an account show its username; ones held for an email address show the address.
		const invites =
			mine.role === 'owner'
				? (
						await db
							.prepare(
								`SELECT COALESCE(users.username, invites.email, 'someone invited by email') AS who, invites.role FROM invites JOIN users ON users.id = invites.user_id
								 WHERE invites.brian_id = ?1
								 UNION ALL
								 SELECT email AS who, role FROM email_invites WHERE brian_id = ?1
								 ORDER BY who`
							)
							.bind(brianId)
							.all<SentInvite>()
					).results
				: [];
		return { member: true, brian: mine, members: members.results, invites };
	}
	const brian = await db
		.prepare(`SELECT id, name FROM brians WHERE id = ? AND visibility = 'public' AND deleted_at IS NULL`)
		.bind(brianId)
		.first<{ id: string; name: string }>();
	return brian ? { member: false, brian: { ...brian, visibility: 'public' } } : null;
}

/**
 * A brian this reader may read: one they're a member of, or a public one (anyone may read those,
 * signed in or not: `userId` null). Null otherwise, the same as for a brian that doesn't exist.
 */
export async function readableBrian(
	db: D1Database,
	userId: string | null,
	brianId: string
): Promise<{ id: string; name: string; visibility: Visibility; role: Role | null } | null> {
	const mine = userId ? await membership(db, userId, brianId) : null;
	if (mine) return { id: mine.id, name: mine.name, visibility: mine.visibility, role: mine.role };
	const brian = await db
		.prepare(`SELECT id, name FROM brians WHERE id = ? AND visibility = 'public' AND deleted_at IS NULL`)
		.bind(brianId)
		.first<{ id: string; name: string }>();
	return brian ? { ...brian, visibility: 'public', role: null } : null;
}

export async function setVisibility(db: D1Database, userId: string, brianId: string, visibility: Visibility, source = WEBSITE): Promise<Outcome<Changed>> {
	if (visibility !== 'private' && visibility !== 'public') return no('Unknown visibility.');
	const mine = await owned(db, userId, brianId);
	if (!mine) return no(NOT_FOUND, 'not_found');
	if (mine.visibility === visibility) return ok({ changed: false });
	await db.prepare('UPDATE brians SET visibility = ? WHERE id = ?').bind(visibility, brianId).run();
	await log(db, brianId, userId, source, 'brian.visibility', { role: visibility, from: mine.visibility });
	return ok({ changed: true });
}

/** How an invitation went out and the role it gives, for usage events. */
export interface InviteKind {
	by: 'username' | 'email';
	role: 'editor' | 'viewer';
}

const isMemberRole = (role: string): role is 'editor' | 'viewer' => role === 'editor' || role === 'viewer';

/**
 * The owner invites someone by username or by email address. Nothing reaches their Brian until they
 * accept: nobody can be put in a brian without saying yes. An email address nobody has signed in
 * with yet is held (email_invites) and becomes an invitation when someone signs in with it.
 */
export async function invite(env: Bindings, userId: string, brianId: string, who: string, role: string, source = WEBSITE): Promise<Outcome<Invited>> {
	const db = env.DB;
	if (!isMemberRole(role)) return no('Members are editors or viewers.');
	if (!(await owned(db, userId, brianId))) return no(NOT_FOUND, 'not_found');
	const open = await db
		.prepare('SELECT (SELECT COUNT(*) FROM invites WHERE brian_id = ?1) + (SELECT COUNT(*) FROM email_invites WHERE brian_id = ?1) AS n')
		.bind(brianId)
		.first<number>('n');
	if ((open ?? 0) >= LIMITS.openInvitesPerBrian) {
		return no(`A subbrian can have at most ${LIMITS.openInvitesPerBrian} invitations waiting for an answer. Take some back first.`, 'full');
	}
	const input = who.trim();
	if (input.includes('@')) {
		const email = input.toLowerCase();
		if (email.length > 254 || !EMAIL.test(email)) return no(`${input} isn't an email address.`);
		const user = await userByEmail(db, email);
		if (user) {
			const sent = await inviteUser(db, userId, brianId, user.id, user.username ?? email, role, email);
			if (sent.ok) await log(db, brianId, userId, source, 'brian.invite', { targetUser: user.id, target: email, role });
			// Someone who hasn't picked a username can't be found by search either: the answer doesn't tell them apart.
			return sent.ok && !user.username ? ok('email') : sent;
		}
		const sent = await db
			.prepare('INSERT INTO email_invites (brian_id, email, role, invited_by) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
			.bind(brianId, email, role, userId)
			.run();
		if (!sent.meta.changes) return no(`${email} is already invited.`, 'exists');
		await log(db, brianId, userId, source, 'brian.invite', { target: email, role });
		return ok('email');
	}
	const user = await userByUsername(db, input);
	if (!user) return no(`Nobody has the username ${normalizeName(input)}. To invite someone without an account, use their email address.`, 'not_found');
	const sent = await inviteUser(db, userId, brianId, user.id, user.username, role, null);
	if (sent.ok) await log(db, brianId, userId, source, 'brian.invite', { targetUser: user.id, target: user.username, role });
	return sent;
}

/** `email`: the address typed, when the invitation went by email (shown to the owner instead of the account's own). */
async function inviteUser(
	db: D1Database,
	ownerId: string,
	brianId: string,
	userId: string,
	shown: string,
	role: 'editor' | 'viewer',
	email: string | null
): Promise<Outcome<Invited>> {
	if (userId === ownerId) return no("That's you.");
	if (await membership(db, userId, brianId)) return no(`${shown} is already a member.`, 'exists');
	try {
		await db
			.prepare('INSERT INTO invites (brian_id, user_id, role, invited_by, email) VALUES (?, ?, ?, ?, ?)')
			.bind(brianId, userId, role, ownerId, email)
			.run();
	} catch (error) {
		if (String(error).includes('UNIQUE')) return no(`${shown} is already invited.`, 'exists');
		throw error;
	}
	return ok('account');
}

/** The owner takes back an invitation that hasn't been answered, by username or by the email address invited. */
export async function cancelInvite(env: Bindings, userId: string, brianId: string, who: string, source = WEBSITE): Promise<Outcome<Changed>> {
	const db = env.DB;
	if (!(await owned(db, userId, brianId))) return no(NOT_FOUND, 'not_found');
	const input = who.trim();
	if (input.includes('@')) {
		const email = input.toLowerCase();
		const [held, sent] = await db.batch<{ role: string }>([
			db.prepare('DELETE FROM email_invites WHERE brian_id = ? AND email = ? RETURNING role').bind(brianId, email),
			db
				.prepare(
					`DELETE FROM invites WHERE brian_id = ?1 AND (email = ?2 OR user_id IN (SELECT id FROM users WHERE email = ?2 UNION SELECT user_id FROM accounts WHERE email = ?2)) RETURNING role`
				)
				.bind(brianId, email)
		]);
		const role = held.results[0]?.role ?? sent.results[0]?.role;
		if (role) await log(db, brianId, userId, source, 'brian.uninvite', { target: email, role });
		return ok({ changed: Boolean(role) });
	}
	const user = await userByUsername(db, input);
	const taken = user && (await db.prepare('DELETE FROM invites WHERE brian_id = ? AND user_id = ? RETURNING role').bind(brianId, user.id).first<string>('role'));
	if (user && taken) await log(db, brianId, userId, source, 'brian.uninvite', { targetUser: user.id, target: user.username, role: taken });
	return ok({ changed: Boolean(taken) });
}

/**
 * Turns invitations held for any of this user's (provider-verified) email addresses into
 * invitations to their account. Runs whenever they look at or answer their invitations.
 */
async function claimEmailInvites(db: D1Database, userId: string): Promise<void> {
	const emails = 'SELECT email FROM users WHERE id = ?1 UNION SELECT email FROM accounts WHERE user_id = ?1';
	await db.batch([
		db
			.prepare(
				`INSERT OR IGNORE INTO invites (brian_id, user_id, role, invited_by, created_at, email)
				 SELECT e.brian_id, ?1, e.role, e.invited_by, e.created_at, e.email FROM email_invites e
				 WHERE e.email IN (${emails}) AND e.invited_by != ?1
				 AND NOT EXISTS (SELECT 1 FROM members m WHERE m.brian_id = e.brian_id AND m.user_id = ?1)`
			)
			.bind(userId),
		db.prepare(`DELETE FROM email_invites WHERE email IN (${emails})`).bind(userId)
	]);
}

/** Invitations waiting for this user's answer, newest first. */
export async function invitesOf(db: D1Database, userId: string): Promise<Invite[]> {
	await claimEmailInvites(db, userId);
	const rows = await db
		.prepare(
			`SELECT brians.id AS brianId, brians.name AS brianName, invites.role, users.username AS "from", invites.created_at AS createdAt
			 FROM invites JOIN brians ON brians.id = invites.brian_id JOIN users ON users.id = invites.invited_by
			 WHERE invites.user_id = ? ORDER BY invites.created_at DESC`
		)
		.bind(userId)
		.all<Invite>();
	return rows.results;
}

/** The invited user says yes: they become a member with the role they were invited as. */
export async function acceptInvite(env: Bindings, userId: string, brianId: string, source = WEBSITE): Promise<Outcome<BrianSummary & { invite: InviteKind }>> {
	const db = env.DB;
	await claimEmailInvites(db, userId);
	const pending = await db
		.prepare(
			`SELECT brians.id, brians.name, invites.role, invites.email FROM invites JOIN brians ON brians.id = invites.brian_id
			 WHERE invites.user_id = ? AND invites.brian_id = ?`
		)
		.bind(userId, brianId)
		.first<{ id: string; name: string; role: 'editor' | 'viewer'; email: string | null }>();
	if (!pending) return no('This invitation is no longer open.', 'not_found');
	const invite: InviteKind = { by: pending.email ? 'email' : 'username', role: pending.role };
	const existing = await membership(db, userId, brianId);
	if (existing) {
		// Joined meanwhile (a public brian, as a viewer): the invitation's role applies.
		if (existing.role === 'viewer' && pending.role === 'editor') {
			await db.prepare(`UPDATE members SET role = 'editor' WHERE brian_id = ? AND user_id = ?`).bind(brianId, userId).run();
			await kick(env, brianId, userId);
		}
		await db.prepare('DELETE FROM invites WHERE brian_id = ? AND user_id = ?').bind(brianId, userId).run();
		await log(db, brianId, userId, source, 'brian.accept', { role: pending.role, from: existing.role });
		return ok({ ...(await membership(db, userId, brianId))!, invite });
	}
	const joined = await insertMember(env, pending, userId, pending.role);
	if (!joined.ok) return joined;
	await db.prepare('DELETE FROM invites WHERE brian_id = ? AND user_id = ?').bind(brianId, userId).run();
	await log(db, brianId, userId, source, 'brian.accept', { role: pending.role });
	await notify(env, userId);
	return ok({ ...(await membership(db, userId, brianId))!, invite });
}

/** The invited user says no. The owner isn't told beyond the invitation disappearing. Returns the invitation, if there was one. */
export async function declineInvite(env: Bindings, userId: string, brianId: string): Promise<Outcome<InviteKind | null>> {
	await claimEmailInvites(env.DB, userId);
	const declined = await env.DB.prepare('DELETE FROM invites WHERE brian_id = ? AND user_id = ? RETURNING role, email')
		.bind(brianId, userId)
		.first<{ role: 'editor' | 'viewer'; email: string | null }>();
	return ok(declined && { by: declined.email ? 'email' : 'username', role: declined.role });
}

export async function setRole(env: Bindings, userId: string, brianId: string, username: string, role: string, source = WEBSITE): Promise<Outcome<Changed>> {
	const db = env.DB;
	if (!isMemberRole(role)) return no('Members are editors or viewers.');
	if (!(await owned(db, userId, brianId))) return no(NOT_FOUND, 'not_found');
	const user = await userByUsername(db, username);
	if (!user || user.id === userId) return no(`${normalizeName(username)} isn't a member you can change.`, 'not_found');
	const before = await db
		.prepare(`SELECT role FROM members WHERE brian_id = ? AND user_id = ? AND role != 'owner'`)
		.bind(brianId, user.id)
		.first<Role>('role');
	if (!before) return no(`${user.username} isn't a member.`, 'not_found');
	const result = await db
		.prepare(`UPDATE members SET role = ? WHERE brian_id = ? AND user_id = ? AND role != 'owner'`)
		.bind(role, brianId, user.id)
		.run();
	if (!result.meta.changes) return no(`${user.username} isn't a member.`, 'not_found');
	if (before !== role) await log(db, brianId, userId, source, 'brian.role', { targetUser: user.id, target: user.username, role, from: before });
	await kick(env, brianId, user.id);
	return ok({ changed: before !== role });
}

export async function removeMember(env: Bindings, userId: string, brianId: string, username: string, source = WEBSITE): Promise<Outcome> {
	const db = env.DB;
	if (!(await owned(db, userId, brianId))) return no(NOT_FOUND, 'not_found');
	const user = await userByUsername(db, username);
	if (!user || user.id === userId) return no(`${normalizeName(username)} isn't a member you can remove.`, 'not_found');
	const removed = await db
		.prepare(`DELETE FROM members WHERE brian_id = ? AND user_id = ? AND role != 'owner' RETURNING role`)
		.bind(brianId, user.id)
		.first<Role>('role');
	if (!removed) return no(`${user.username} isn't a member.`, 'not_found');
	await log(db, brianId, userId, source, 'brian.remove', { targetUser: user.id, target: user.username, from: removed });
	await kick(env, brianId, user.id);
	return done;
}

/** "Sync to this brian": anyone can join a public brian, as a viewer. `joined`: false for someone who was a member already. */
export async function join(env: Bindings, userId: string, brianId: string, source = WEBSITE): Promise<Outcome<BrianSummary & { joined: boolean }>> {
	const brian = await env.DB.prepare(`SELECT id, name FROM brians WHERE id = ? AND visibility = 'public' AND deleted_at IS NULL`)
		.bind(brianId)
		.first<{ id: string; name: string }>();
	if (!brian) return no(NOT_FOUND, 'not_found');
	const existing = await membership(env.DB, userId, brianId);
	if (existing) return ok({ ...existing, joined: false });
	const joined = await insertMember(env, brian, userId, 'viewer');
	if (!joined.ok) return joined;
	await log(env.DB, brianId, userId, source, 'brian.join', { role: 'viewer' });
	await notify(env, userId);
	return ok({ ...brian, visibility: 'public', role: 'viewer', mount: joined.value, joined: true });
}

/** Members leave. The owner can't: they delete the brian instead. */
export async function leave(env: Bindings, userId: string, brianId: string, source = WEBSITE): Promise<Outcome> {
	const db = env.DB;
	const mine = await membership(db, userId, brianId);
	if (!mine) return no(NOT_FOUND, 'not_found');
	if (mine.role === 'owner') return no("Owners can't leave their own subbrian. Delete it instead.", 'no_access');
	await db.prepare('DELETE FROM members WHERE brian_id = ? AND user_id = ?').bind(brianId, userId).run();
	await log(db, brianId, userId, source, 'brian.leave', { from: mine.role });
	await kick(env, brianId, userId);
	return done;
}

/**
 * The owner renames a subbrian (from the website, an agent, or by renaming its folder in
 * Obsidian). The brian takes the new name and every member's folder moves to subbrians/<name>/: one
 * name for everyone. The owner's own folder must be free, or nothing changes; a member whose
 * subbrians/<name>/ is taken in their Brian gets the next free name (<name>-2, …). Members' devices are
 * told at once, so Obsidian moves the folder; agents find it there on their next call. Returns the
 * owner's new folder (the new name), and whether the name changed.
 */
export async function renameBrian(env: Bindings, userId: string, brianId: string, input: string, source = WEBSITE): Promise<Outcome<Changed & { name: string }>> {
	const mine = await membership(env.DB, userId, brianId);
	if (!mine) return no(NOT_FOUND, 'not_found');
	if (mine.role !== 'owner') return no(`Only the owner of "${mine.name}" can rename it.`, 'no_access');
	const name = normalizeName(input);
	if (!isValidName(name)) return no(`Subbrian names are ${NAME_RULES}`);
	if (name === mine.name && name === mine.mount) return ok({ name, changed: false });
	if (name !== mine.mount) {
		if (name === (await usernameOf(env.DB, userId))) return no('That folder is where your agents keep their notes.', 'exists');
		if ((await membershipsOf(env.DB, userId)).some((m) => m.mount === name)) return no('Another subbrian already has that folder.', 'exists');
		const { folders, files } = await (await personalVault(env, userId)).list(subbrianDir(name));
		if (folders.length || files.length) return no(`${subbrianDir(name)} already holds notes of your own.`, 'exists');
	}
	try {
		await env.DB.batch([
			env.DB.prepare('UPDATE members SET mount = ? WHERE brian_id = ? AND user_id = ?').bind(name, brianId, userId),
			env.DB.prepare('UPDATE brians SET name = ? WHERE id = ?').bind(name, brianId)
		]);
	} catch (error) {
		if (String(error).includes('UNIQUE')) return no('Another subbrian already has that folder.', 'exists');
		throw error;
	}
	if (mine.name !== name) await log(env.DB, brianId, userId, source, 'brian.rename', { target: name, from: mine.name });
	logEvent('info', 'brian.renamed', { brianId, by: userId, from: mine.name, to: name, source });
	await notify(env, userId);

	// Every other member's folder follows. One that fails is logged and keeps its folder: the rename stands.
	const others = (
		await env.DB.prepare(`SELECT user_id, mount FROM members WHERE brian_id = ? AND user_id != ?`).bind(brianId, userId).all<{ user_id: string; mount: string }>()
	).results;
	for (const member of others) {
		try {
			const moved = await moveMember(env, brianId, member.user_id, member.mount, name);
			logEvent(moved ? 'info' : 'warn', moved ? 'brian.rename.member_moved' : 'brian.rename.member_kept', {
				brianId,
				userId: member.user_id,
				from: member.mount,
				to: moved ?? member.mount
			});
			if (moved && moved !== member.mount) await notify(env, member.user_id);
		} catch (error) {
			logEvent('error', 'brian.rename.member_failed', { brianId, userId: member.user_id, reason: reason(error) });
		}
	}
	return ok({ name, changed: name !== mine.name });
}

/**
 * Moves one member's folder for a brian to `name`, or the next free name in their Brian. Returns the
 * folder it's at now, or null if no free name was found (it stays where it was).
 */
async function moveMember(env: Bindings, brianId: string, userId: string, current: string, name: string): Promise<string | null> {
	if (current === name) return current;
	for (let attempt = 0; attempt < 2; attempt++) {
		const mount = await pickMount(env, userId, name, current);
		if (!mount) return null;
		if (mount === current) return current;
		try {
			await env.DB.prepare('UPDATE members SET mount = ? WHERE brian_id = ? AND user_id = ?').bind(mount, brianId, userId).run();
			return mount;
		} catch (error) {
			// Taken meanwhile (they joined or renamed something at the same moment): look again once.
			if (!String(error).includes('UNIQUE')) throw error;
		}
	}
	return null;
}

/** Closes the user's sync sockets to a brian, so a new role (or none) applies at once. */
async function kick(env: Bindings, brianId: string, userId: string): Promise<void> {
	await env.VAULT.getByName(brianId).kick(userId, true);
}

/**
 * Closes all the user's sync sockets, in their personal brian and every shared one, and voids their
 * unused tickets. Used when they disconnect an app: devices still signed in reconnect with a fresh
 * ticket, and the disconnected one can't get one.
 */
export async function closeSync(env: Bindings, userId: string): Promise<void> {
	const ids = [userId, ...(await membershipsOf(env.DB, userId)).map((b) => b.id)];
	await Promise.all(ids.map((id) => env.VAULT.getByName(id).kick(userId, true)));
	logEvent('info', 'sync.closed_for_disconnect', { userId, brians: ids.length });
}

/**
 * Tells the user's devices their list of brians changed (one joined, created or restored), by
 * closing their personal brian's sync socket with "membership changed": Obsidian then looks again
 * at once instead of at its next 5-minute check. A failure here never fails the change itself.
 */
export async function notify(env: Bindings, userId: string): Promise<void> {
	await env.VAULT.getByName(userId)
		.kick(userId)
		.catch((error: Error) => console.error('notify failed', error.message));
}

const DAY = 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);

/**
 * Moves the brian to the trash, for every member, for LIMITS.trashDays. Owner only. Its pages stay
 * in its Vault and its members are remembered (freeing their folder names meanwhile); open
 * invitations are dropped. The daily purge erases it once the time is up. Returns it as it was.
 */
export async function deleteBrian(env: Bindings, userId: string, brianId: string, source = WEBSITE): Promise<Outcome<BrianSummary>> {
	const db = env.DB;
	const mine = await owned(db, userId, brianId);
	if (!mine) return no(NOT_FOUND, 'not_found');
	const members = (await db.prepare('SELECT user_id FROM members WHERE brian_id = ?').bind(brianId).all<{ user_id: string }>()).results;
	await db.batch([
		db.prepare('DELETE FROM deleted_members WHERE brian_id = ?').bind(brianId),
		db.prepare('INSERT INTO deleted_members (brian_id, user_id, role, mount) SELECT brian_id, user_id, role, mount FROM members WHERE brian_id = ?').bind(brianId),
		db.prepare('DELETE FROM members WHERE brian_id = ?').bind(brianId),
		db.prepare('DELETE FROM invites WHERE brian_id = ?').bind(brianId),
		db.prepare('DELETE FROM email_invites WHERE brian_id = ?').bind(brianId),
		db.prepare('UPDATE brians SET deleted_at = ? WHERE id = ?').bind(now(), brianId)
	]);
	await log(db, brianId, userId, source, 'brian.delete');
	for (const member of members) await kick(env, brianId, member.user_id);
	return ok(mine);
}

/** The brians this user deleted (as their owner) that are still in the trash, newest first. */
export async function deletedBrians(db: D1Database, userId: string): Promise<DeletedBrian[]> {
	const rows = await db
		.prepare(
			`SELECT brians.id, brians.name, brians.deleted_at AS deletedAt FROM deleted_members
			 JOIN brians ON brians.id = deleted_members.brian_id
			 WHERE deleted_members.user_id = ? AND deleted_members.role = 'owner' AND brians.deleted_at > ?
			 ORDER BY brians.deleted_at DESC`
		)
		.bind(userId, now() - LIMITS.trashDays * DAY)
		.all<Omit<DeletedBrian, 'purgeAt'>>();
	return rows.results.map((b) => ({ ...b, purgeAt: b.deletedAt + LIMITS.trashDays * DAY }));
}

/**
 * Brings a brian back from the trash. Owner only. Every member gets their folder back (the old
 * name if it's still free); one who can't take another brian right now is invited back instead.
 */
export async function restoreBrian(env: Bindings, userId: string, brianId: string, source = WEBSITE): Promise<Outcome<BrianSummary>> {
	const db = env.DB;
	const trashed = (await deletedBrians(db, userId)).find((b) => b.id === brianId);
	if (!trashed) return no('No such subbrian in your trash.', 'not_found');
	// Out of the trash first, and only while it's still in time: the purge never takes a live brian.
	const back = await db
		.prepare('UPDATE brians SET deleted_at = NULL WHERE id = ? AND deleted_at > ?')
		.bind(brianId, now() - LIMITS.trashDays * DAY)
		.run();
	if (!back.meta.changes) return no('No such subbrian in your trash.', 'not_found');
	const rows = (
		await db.prepare('SELECT user_id, role, mount FROM deleted_members WHERE brian_id = ?').bind(brianId).all<{ user_id: string; role: Role; mount: string }>()
	).results;
	// The owner first: if they have no room, it goes back in the trash as it was.
	const owner = await insertMember(env, { id: brianId, name: rows.find((r) => r.role === 'owner')?.mount ?? trashed.name }, userId, 'owner').catch(
		(error: Error) => no(error.message, failureOf(error) ?? 'other')
	);
	if (!owner.ok) {
		await db.prepare('UPDATE brians SET deleted_at = ? WHERE id = ?').bind(trashed.deletedAt, brianId).run();
		return owner;
	}
	await db.prepare('DELETE FROM deleted_members WHERE brian_id = ? AND user_id = ?').bind(brianId, userId).run();
	await log(db, brianId, userId, source, 'brian.restore');
	await notify(env, userId);
	for (const row of rows) {
		if (row.user_id === userId || row.role === 'owner') continue;
		try {
			const joined = await insertMember(env, { id: brianId, name: row.mount }, row.user_id, row.role);
			if (joined.ok) await notify(env, row.user_id);
			else await db.prepare('INSERT OR IGNORE INTO invites (brian_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)').bind(brianId, row.user_id, row.role, userId).run();
			await db.prepare('DELETE FROM deleted_members WHERE brian_id = ? AND user_id = ?').bind(brianId, row.user_id).run();
		} catch (error) {
			// Left in deleted_members: still on record, and the next try (or another delete) keeps them.
			console.error('restoring a member failed', (error as Error).message);
		}
	}
	return ok((await membership(db, userId, brianId))!);
}

/** Marks a brian as being erased: older than any trash window, so it can't be restored. */
const PURGING = 1;

/**
 * Erases the brians that have been in the trash longer than LIMITS.trashDays. Run daily. Each one
 * is marked first (so a restore can't take it back halfway), its pages are erased, and only then its
 * rows: if erasing fails, the next run tries again. One failure doesn't hold up the others.
 */
export async function purgeDeletedBrians(env: Bindings, at = now()): Promise<number> {
	const cutoff = at - LIMITS.trashDays * DAY;
	const expired = (
		await env.DB.prepare('SELECT id FROM brians WHERE deleted_at IS NOT NULL AND deleted_at <= ?').bind(cutoff).all<{ id: string }>()
	).results;
	let purged = 0;
	for (const { id } of expired) {
		try {
			const marked = await env.DB.prepare('UPDATE brians SET deleted_at = ? WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at <= ?')
				.bind(PURGING, id, cutoff)
				.run();
			if (!marked.meta.changes) continue; // Restored meanwhile.
			await env.VAULT.getByName(id).destroy();
			await env.DB.batch([
				env.DB.prepare('DELETE FROM brians WHERE id = ? AND deleted_at = ?').bind(id, PURGING),
				env.DB.prepare('DELETE FROM storage WHERE vault = ?').bind(id),
				env.DB.prepare('DELETE FROM activity WHERE brian_id = ?').bind(id)
			]);
			purged++;
		} catch (error) {
			console.error(`purging ${id} failed`, (error as Error).message);
		}
	}
	return purged;
}

async function destroyBrian(env: Bindings, brianId: string): Promise<void> {
	// Rows first, so no one is routed to the brian while its pages are erased.
	await env.DB.batch([
		env.DB.prepare('DELETE FROM members WHERE brian_id = ?').bind(brianId),
		env.DB.prepare('DELETE FROM brians WHERE id = ?').bind(brianId)
	]);
	await env.VAULT.getByName(brianId).destroy();
	await env.DB.batch([
		env.DB.prepare('DELETE FROM storage WHERE vault = ?').bind(brianId),
		env.DB.prepare('DELETE FROM activity WHERE brian_id = ?').bind(brianId)
	]);
}

/** Whether the user's agents may create, share, change and delete subbrians (the switch on /account). */
export async function agentsManageBrians(db: D1Database, userId: string): Promise<boolean> {
	return (await db.prepare('SELECT agents_manage_brians FROM users WHERE id = ?').bind(userId).first<number>('agents_manage_brians')) === 1;
}

export async function setAgentsManageBrians(db: D1Database, userId: string, allowed: boolean): Promise<Changed> {
	const set = await db.prepare('UPDATE users SET agents_manage_brians = ?1 WHERE id = ?2 AND agents_manage_brians != ?1').bind(allowed ? 1 : 0, userId).run();
	return { changed: set.meta.changes > 0 };
}

/**
 * Starts a new user's Brian once they have a username: writes subbrians/BRIAN.md unless it's
 * already there (e.g. from the Obsidian plugin). Never overwrites.
 */
export async function setUp(env: Bindings, userId: string): Promise<void> {
	const username = await usernameOf(env.DB, userId);
	if (!username) return;
	// A create-only write: it fails, harmlessly, if the page already exists.
	await (await personalVault(env, userId))
		.write(`${SUBBRIANS_DIR}BRIAN.md`, personalBrianMd(username))
		.catch((error: Error) => {
			if (!/already exists/.test(error.message)) throw error;
		});
}

/** For account deletion: erases the brians the user owns and leaves the rest. */
export async function removeUserFromBrians(env: Bindings, userId: string): Promise<void> {
	const brians = await membershipsOf(env.DB, userId);
	for (const brian of brians) {
		if (brian.role === 'owner') await destroyBrian(env, brian.id);
	}
	// Brians they own that are in the trash go too; their place in others' trashed brians is forgotten.
	const trashed = await env.DB.prepare(`SELECT brian_id FROM deleted_members WHERE user_id = ? AND role = 'owner'`).bind(userId).all<{ brian_id: string }>();
	for (const { brian_id } of trashed.results) await destroyBrian(env, brian_id);
	await env.DB.batch([
		env.DB.prepare('DELETE FROM members WHERE user_id = ?').bind(userId),
		env.DB.prepare('DELETE FROM deleted_members WHERE user_id = ?').bind(userId)
	]);
	for (const brian of brians) if (brian.role !== 'owner') await kick(env, brian.id, userId);
}
