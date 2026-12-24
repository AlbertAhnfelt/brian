import { getOAuthApi } from '@cloudflare/workers-oauth-provider';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { oauthOptions } from './oauth';
import { subbrianDir, type AccountRpc, type ActivityFilter, type ActivityPage, type ReaderHit, type ReaderView, type BrianSummary, type BrianView, type Connection, type DeletedBrian, type Invite, type Invited, type Outcome, type Person, type Role, type Visibility } from '@brian/shared';
import { analyticsOn, setAnalytics } from './analytics';
import * as activity from './brian/activity';
import * as friends from './brian/friends';
import * as members from './brian/members';
import * as reader from './brian/reader';
import type { ExportedPage } from './vault/vault';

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
		await getOAuthApi(oauthOptions, this.env).revokeGrant(grantId, userId);
		await members.closeSync(this.env, userId);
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
		for (const grant of await this.grants(userId)) await oauth.revokeGrant(grant.id, userId);
		await members.removeUserFromBrians(this.env, userId);
		await this.env.VAULT.getByName(userId).destroy();
		// PostHog deletes them later, from the list this puts them on: it can't hold up the deletion.
		await setAnalytics(this.env.DB, userId, false);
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

	createBrian(userId: string, name: string, visibility: Visibility): Promise<Outcome<BrianSummary>> {
		return members.createBrian(this.env, userId, name, visibility);
	}

	setVisibility(userId: string, brianId: string, visibility: Visibility): Promise<Outcome> {
		return members.setVisibility(this.env.DB, userId, brianId, visibility);
	}

	renameBrian(userId: string, brianId: string, name: string): Promise<Outcome<string>> {
		return members.renameBrian(this.env, userId, brianId, name);
	}

	invite(userId: string, brianId: string, who: string, role: Exclude<Role, 'owner'>): Promise<Outcome<Invited>> {
		return members.invite(this.env, userId, brianId, who, role);
	}

	cancelInvite(userId: string, brianId: string, who: string): Promise<Outcome> {
		return members.cancelInvite(this.env, userId, brianId, who);
	}

	invites(userId: string): Promise<Invite[]> {
		return members.invitesOf(this.env.DB, userId);
	}

	acceptInvite(userId: string, brianId: string): Promise<Outcome<BrianSummary>> {
		return members.acceptInvite(this.env, userId, brianId);
	}

	declineInvite(userId: string, brianId: string): Promise<Outcome> {
		return members.declineInvite(this.env, userId, brianId);
	}

	setRole(userId: string, brianId: string, username: string, role: Exclude<Role, 'owner'>): Promise<Outcome> {
		return members.setRole(this.env, userId, brianId, username, role);
	}

	removeMember(userId: string, brianId: string, username: string): Promise<Outcome> {
		return members.removeMember(this.env, userId, brianId, username);
	}

	join(userId: string, brianId: string): Promise<Outcome<BrianSummary>> {
		return members.join(this.env, userId, brianId);
	}

	leave(userId: string, brianId: string): Promise<Outcome> {
		return members.leave(this.env, userId, brianId);
	}

	deleteBrian(userId: string, brianId: string): Promise<Outcome> {
		return members.deleteBrian(this.env, userId, brianId);
	}

	deletedBrians(userId: string): Promise<DeletedBrian[]> {
		return members.deletedBrians(this.env.DB, userId);
	}

	restoreBrian(userId: string, brianId: string): Promise<Outcome<BrianSummary>> {
		return members.restoreBrian(this.env, userId, brianId);
	}

	activity(userId: string, filter: ActivityFilter = {}): Promise<ActivityPage> {
		return activity.activityOf(this.env, userId, filter);
	}

	undo(userId: string, key: string): Promise<Outcome<string>> {
		return activity.undo(this.env, userId, key);
	}

	agentsManageBrians(userId: string): Promise<boolean> {
		return members.agentsManageBrians(this.env.DB, userId);
	}

	setAgentsManageBrians(userId: string, allowed: boolean): Promise<void> {
		return members.setAgentsManageBrians(this.env.DB, userId, allowed);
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

	addFriend(userId: string, username: string): Promise<Outcome> {
		return friends.addFriend(this.env.DB, userId, username);
	}

	removeFriend(userId: string, username: string): Promise<Outcome> {
		return friends.removeFriend(this.env.DB, userId, username);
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
