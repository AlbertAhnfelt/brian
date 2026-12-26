import type { Failure } from './analytics-events';

/** A member's role in a subbrian. Each brian has exactly one owner. */
export type Role = 'owner' | 'editor' | 'viewer';
/** private: invite only, even to see it. public: anyone can join as a viewer. */
export type Visibility = 'private' | 'public';

export const ROLES: readonly Role[] = ['owner', 'editor', 'viewer'];
export const VISIBILITIES: readonly Visibility[] = ['private', 'public'];

/** A subbrian as one of its members sees it. */
export interface BrianSummary {
	id: string;
	name: string;
	visibility: Visibility;
	role: Role;
	/** Its folder in this member's Brian: subbrians/<mount>/. */
	mount: string;
}

export interface Member {
	username: string;
	role: Role;
}

/** An invitation the owner has sent and the person hasn't answered yet. */
export interface SentInvite {
	/** Their username, or the email address invited when no account has that email yet. */
	who: string;
	role: Exclude<Role, 'owner'>;
}

/** A brian its owner deleted, in the trash until `purgeAt` (seconds). */
export interface DeletedBrian {
	id: string;
	name: string;
	deletedAt: number;
	purgeAt: number;
}

/** How an invitation went out: to a user's account, or held for an email address until they sign in. */
export type Invited = 'account' | 'email';

/** An invitation waiting for the signed-in user to accept or decline. */
export interface Invite {
	brianId: string;
	brianName: string;
	role: Exclude<Role, 'owner'>;
	/** Username of the owner who invited them. */
	from: string;
	createdAt: number;
}

/**
 * One brian, for its page on the website. Members see everything (owners also see the invites they
 * have sent); anyone else sees a public brian's name only, and a private brian not at all (null, as
 * if it didn't exist).
 */
export type BrianView =
	| { member: true; brian: BrianSummary; members: Member[]; invites: SentInvite[] }
	| { member: false; brian: { id: string; name: string; visibility: 'public' } };

/** Result of a membership change. `message` is safe to show the user; `code` is for usage events. */
export type Outcome<T = undefined> = { ok: true; value: T } | { ok: false; message: string; code?: Failure };
