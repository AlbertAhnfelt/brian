import { newAnalyticsId } from './analytics';

export type Provider = 'google' | 'github' | 'apple';

export interface User {
	id: string;
	email: string;
	name: string | null;
	/** Null until the user picks one, right after their first login. */
	username: string | null;
	/** Their random ID in usage events (analytics.ts). Null when they've turned those off. */
	analyticsId: string | null;
}

/** What a login provider tells us about the person. `email` must be verified by the provider. */
export interface Profile {
	provider: Provider;
	providerUserId: string;
	email: string;
	name: string | null;
}

/**
 * Finds or creates the user for a provider login. A provider account that isn't linked yet
 * always gets a new user: matching emails are never joined automatically, because whoever
 * later controls an old address (a reassigned mailbox, a lapsed domain) could take over the
 * account. Linking happens only from a signed-in session, with linkLogin().
 * `signedUp` is there when this created the account: `invited` if an invitation was waiting for the email.
 */
export async function signIn(db: D1Database, profile: Profile): Promise<User & { signedUp?: { invited: boolean } }> {
	const known = await db
		.prepare(
			`SELECT users.id, users.email, users.name, users.username, users.analytics_id AS analyticsId FROM accounts
			 JOIN users ON users.id = accounts.user_id
			 WHERE accounts.provider = ? AND accounts.provider_user_id = ?`
		)
		.bind(profile.provider, profile.providerUserId)
		.first<User>();
	if (known) return known;

	const email = profile.email.toLowerCase();
	const user: User = { id: crypto.randomUUID(), email, name: profile.name, username: null, analyticsId: newAnalyticsId() };
	const [, , invited] = await db.batch([
		db.prepare('INSERT INTO users (id, email, name, analytics_id) VALUES (?, ?, ?, ?)').bind(user.id, user.email, user.name, user.analyticsId),
		db
			.prepare('INSERT INTO accounts (provider, provider_user_id, user_id, email) VALUES (?, ?, ?, ?)')
			.bind(profile.provider, profile.providerUserId, user.id, email),
		db.prepare('SELECT 1 FROM email_invites WHERE email = ? LIMIT 1').bind(email)
	]);
	return { ...user, signedUp: { invited: invited.results.length > 0 } };
}

/**
 * Adds a provider login to an existing, signed-in user. Returns 'taken' if that provider
 * account already belongs to someone else.
 */
export async function linkLogin(db: D1Database, userId: string, profile: Profile): Promise<'linked' | 'taken'> {
	await db
		.prepare(
			`INSERT INTO accounts (provider, provider_user_id, user_id, email) VALUES (?, ?, ?, ?)
			 ON CONFLICT (provider, provider_user_id) DO NOTHING`
		)
		.bind(profile.provider, profile.providerUserId, userId, profile.email.toLowerCase())
		.run();
	const owner = await db
		.prepare('SELECT user_id FROM accounts WHERE provider = ? AND provider_user_id = ?')
		.bind(profile.provider, profile.providerUserId)
		.first<string>('user_id');
	return owner === userId ? 'linked' : 'taken';
}
