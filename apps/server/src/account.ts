import { getOAuthApi } from '@cloudflare/workers-oauth-provider';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { oauthOptions } from './oauth';
import { capture, subbrianDir, type AccountRpc, type ActivityFilter, type ActivityPage, type ReaderHit, type ReaderView, type BrianSummary, type BrianView, type Connection, type DeletedBrian, type EventFields, type Invite, type Invited, type Outcome, type Person, type Role, type Visibility } from '@brian/shared';
import { analyticsOn, daysSince, later, setAnalytics, track, trackUser, usageOf } from './analytics';
import * as activity from './brian/activity';
import * as friends from './brian/friends';
import * as members from './brian/members';
import * as reader from './brian/reader';
import type { ExportedPage } from './vault/vault';

const done: Outcome = { ok: true, value: undefined };

/** What usage events from here say was used. */
const app = 'website';

/**
 * Account management for the website, over a service binding. Not reachable from the internet:
 * only Workers bound to it can call it, and the website passes the user ID from its own session.
 */
export class Account extends WorkerEntrypoint<Env> implements AccountRpc {
	/** Apps (Claude, ChatGPT, …) the user has connected. */
	async connections(userId: string): Promise<Connection[]> {
		const oauth = getOAuthApi(oauthOptions, this.env);
		const grants = await this.grants(userId);
		return Promise.all(
			grants.map(async (grant) => {
				const client = await oauth.lookupClient(grant.clientId).catch(() => null);
				return { grantId: grant.id, clientName: client?.clientName || grant.clientId, createdAt: grant.createdAt };
			})
		);
	}

	/** Revokes the app, then closes the user's sync sockets: the revoked app can't open new ones. */
	async disconnect(userId: string, grantId: string): Promise<void> {
		const oauth = getOAuthApi(oauthOptions, this.env);
		// Read first: it's gone afterwards.
		const grant = this.env.POSTHOG_KEY && (await this.grants(userId).catch(() => [])).find((g) => g.id === grantId);
		await oauth.revokeGrant(grantId, userId);
		await members.closeSync(this.env, userId);
		if (!grant) return;
		later(async () => {
			const [app, who] = await Promise.all([oauth.lookupClient(grant.clientId), usageOf(this.env.DB, userId)]);
			await capture(this.env, this.env.BASE_URL, who, 'app_disconnected', { app: app?.clientName, days_connected: daysSince(grant.createdAt) });
		});
	}

	/**
	 * The personal brian with its trash, plus every subbrian the user is in, under
	 * subbrians/<mount>/, without theirs: a shared trash holds pages other members deleted.
	 */
	async exportPages(userId: string): Promise<ExportedPage[]> {
		const pages = await (await members.personalVault(this.env, userId)).exportAll();
		for (const brian of await members.membershipsOf(this.env.DB, userId)) {
			const shared = await this.env.VAULT.getByName(brian.id).exportAll(false);
			pages.push(...shared.map((page) => ({ ...page, path: subbrianDir(brian.mount) + page.path })));
		}
		trackUser(this.env, userId, 'notes_exported', { app });
		return pages;
	}

	/**
	 * Revokes every connected app, erases the personal brian and the subbrians the user owns, and
	 * leaves the others. Usage events stop, and what PostHog has is deleted by the daily cron. The
	 * website deletes the user rows.
	 */
	async deleteAccount(userId: string): Promise<void> {
		// No client lookups here: a CIMD client's metadata fetch must not be able to slow deletion.
		const oauth = getOAuthApi(oauthOptions, this.env);
		const usage = await usageOf(this.env.DB, userId);
		for (const grant of await this.grants(userId)) await oauth.revokeGrant(grant.id, userId);
		await members.removeUserFromBrians(this.env, userId);
		await this.env.VAULT.getByName(userId).destroy();
		// PostHog deletes them later, from the list this puts them on: it can't hold up the deletion.
		await setAnalytics(this.env.DB, userId, false);
		track(this.env, usage, 'account_deleted', { app, days_since_sign_up: daysSince(usage.createdAt) });
	}

	/** After the username is chosen: writes the starting subbrians/BRIAN.md. */
	setUp(userId: string): Promise<void> {
		return members.setUp(this.env, userId);
	}

	brians(userId: string): Promise<BrianSummary[]> {
		return members.membershipsOf(this.env.DB, userId);
	}

	viewBrian(userId: string, brianId: string): Promise<BrianView | null> {
		return members.viewBrian(this.env.DB, userId, brianId);
	}

	async createBrian(userId: string, name: string, visibility: Visibility): Promise<Outcome<BrianSummary>> {
		const created = await members.createBrian(this.env, userId, name, visibility);
		if (created.ok) trackUser(this.env, userId, 'subbrian_created', { app, visibility: created.value.visibility });
		return created;
	}

	async setVisibility(userId: string, brianId: string, visibility: Visibility): Promise<Outcome> {
		const set = await members.setVisibility(this.env.DB, userId, brianId, visibility);
		if (!set.ok) return set;
		if (set.value.changed) trackUser(this.env, userId, 'subbrian_visibility_changed', { app, visibility });
		return done;
	}

	async renameBrian(userId: string, brianId: string, name: string): Promise<Outcome<string>> {
		const renamed = await members.renameBrian(this.env, userId, brianId, name);
		if (!renamed.ok) return renamed;
		if (renamed.value.changed) trackUser(this.env, userId, 'subbrian_renamed', { app });
		return { ok: true, value: renamed.value.name };
	}

	async invite(userId: string, brianId: string, who: string, role: Exclude<Role, 'owner'>): Promise<Outcome<Invited>> {
		const sent = await members.invite(this.env, userId, brianId, who, role);
		if (sent.ok) trackUser(this.env, userId, 'invitation_sent', { app, by: who.includes('@') ? 'email' : 'username', role });
		return sent;
	}

	async cancelInvite(userId: string, brianId: string, who: string): Promise<Outcome> {
		const cancelled = await members.cancelInvite(this.env, userId, brianId, who);
		if (!cancelled.ok) return cancelled;
		if (cancelled.value.changed) trackUser(this.env, userId, 'invitation_cancelled', { app });
		return done;
	}

	invites(userId: string): Promise<Invite[]> {
		return members.invitesOf(this.env.DB, userId);
	}

	async acceptInvite(userId: string, brianId: string): Promise<Outcome<BrianSummary>> {
		const accepted = await members.acceptInvite(this.env, userId, brianId);
		if (accepted.ok) trackUser(this.env, userId, 'invitation_accepted', { app, ...accepted.value.invite });
		return accepted;
	}

	async declineInvite(userId: string, brianId: string): Promise<Outcome> {
		const declined = await members.declineInvite(this.env, userId, brianId);
		if (!declined.ok) return declined;
		if (declined.value) trackUser(this.env, userId, 'invitation_declined', { app, ...declined.value });
		return done;
	}

	async setRole(userId: string, brianId: string, username: string, role: Exclude<Role, 'owner'>): Promise<Outcome> {
		const set = await members.setRole(this.env, userId, brianId, username, role);
		if (!set.ok) return set;
		if (set.value.changed) trackUser(this.env, userId, 'member_role_changed', { app, role });
		return done;
	}

	async removeMember(userId: string, brianId: string, username: string): Promise<Outcome> {
		const removed = await members.removeMember(this.env, userId, brianId, username);
		if (removed.ok) trackUser(this.env, userId, 'member_removed', { app });
		return removed;
	}

	async join(userId: string, brianId: string): Promise<Outcome<BrianSummary>> {
		const joined = await members.join(this.env, userId, brianId);
		if (joined.ok && joined.value.joined) trackUser(this.env, userId, 'public_subbrian_joined', { app });
		return joined;
	}

	async leave(userId: string, brianId: string): Promise<Outcome> {
		const left = await members.leave(this.env, userId, brianId);
		if (left.ok) trackUser(this.env, userId, 'subbrian_left', { app });
		return left;
	}

	async deleteBrian(userId: string, brianId: string): Promise<Outcome> {
		const deleted = await members.deleteBrian(this.env, userId, brianId);
		if (!deleted.ok) return deleted;
		trackUser(this.env, userId, 'subbrian_deleted', { app, visibility: deleted.value.visibility });
		return done;
	}

	deletedBrians(userId: string): Promise<DeletedBrian[]> {
		return members.deletedBrians(this.env.DB, userId);
	}

	async restoreBrian(userId: string, brianId: string): Promise<Outcome<BrianSummary>> {
		const restored = await members.restoreBrian(this.env, userId, brianId);
		if (restored.ok) trackUser(this.env, userId, 'subbrian_restored', { app });
		return restored;
	}

	activity(userId: string, filter: ActivityFilter = {}): Promise<ActivityPage> {
		return activity.activityOf(this.env, userId, filter);
	}

	async undo(userId: string, key: string): Promise<Outcome<string>> {
		const undone = await activity.undo(this.env, userId, key);
		if (undone.ok && this.env.POSTHOG_KEY) {
			later(async () => {
				const [change, who] = await Promise.all([activity.changeOf(this.env.DB, key), usageOf(this.env.DB, userId)]);
				await capture(this.env, this.env.BASE_URL, who, 'undo_used', { app, change: change as EventFields<'undo_used'>['change'] });
			});
		}
		return undone;
	}

	agentsManageBrians(userId: string): Promise<boolean> {
		return members.agentsManageBrians(this.env.DB, userId);
	}

	async setAgentsManageBrians(userId: string, allowed: boolean): Promise<void> {
		const { changed } = await members.setAgentsManageBrians(this.env.DB, userId, allowed);
		if (changed) trackUser(this.env, userId, 'agents_manage_subbrians_set', { app, on: allowed });
	}

	analytics(userId: string): Promise<boolean> {
		return analyticsOn(this.env.DB, userId);
	}

	setAnalytics(userId: string, on: boolean): Promise<void> {
		return setAnalytics(this.env.DB, userId, on);
	}

	findPerson(userId: string, query: string): Promise<Person | null> {
		return friends.findPerson(this.env.DB, userId, query);
	}

	friends(userId: string): Promise<string[]> {
		return friends.friendsOf(this.env.DB, userId);
	}

	async addFriend(userId: string, username: string): Promise<Outcome> {
		const friend = await friends.addFriend(this.env.DB, userId, username);
		if (!friend.ok) return friend;
		if (friend.value.added) trackUser(this.env, userId, 'friend_added', { app });
		return done;
	}

	async removeFriend(userId: string, username: string): Promise<Outcome> {
		const friend = await friends.removeFriend(this.env.DB, userId, username);
		if (!friend.ok) return friend;
		if (friend.value.removed) trackUser(this.env, userId, 'friend_removed', { app });
		return done;
	}

	readView(userId: string | null, brianId: string | null, path: string): Promise<ReaderView | null> {
		return reader.readView(this.env, userId, brianId, path);
	}

	readSearch(userId: string | null, brianId: string | null, query: string): Promise<ReaderHit[] | null> {
		return reader.readSearch(this.env, userId, brianId, query);
	}

	private async grants(userId: string) {
		const oauth = getOAuthApi(oauthOptions, this.env);
		const grants = [];
		let cursor: string | undefined;
		do {
			const page = await oauth.listUserGrants(userId, { cursor });
			grants.push(...page.items);
			cursor = page.cursor;
		} while (cursor);
		return grants;
	}
}
