import { capture, captureAll, DEVICES, firstThisMinute, PLUGIN_HEADER, type Device, type EventFields, type UsageEvent, type Who } from '@brian/shared';
import { later, type Config, type Usage } from '../analytics';

/** Usage events from the Obsidian plugin's side of things. */

/** What the plugin said about itself. `version` null: nothing, as versions up to 0.2.4 do. */
export interface PluginInfo {
	version: string | null;
	device?: Device;
}

const INFO = /^(\d{1,3}\.\d{1,3}\.\d{1,3})(?: (\w+))?$/;

/** Reads "0.2.5 phone", from the plugin's header or its ticket. Anything else counts as nothing said. */
export function pluginInfo(said: string | null): PluginInfo {
	const [, version, device] = INFO.exec(said ?? '') ?? [];
	return { version: version ?? null, device: DEVICES.find((d) => d === device) };
}

export const pluginOf = (request: Request) => pluginInfo(request.headers.get(PLUGIN_HEADER));

/** The fields every Obsidian event has. */
export const pluginFields = ({ version, device }: PluginInfo) => ({ plugin_version: version, device });

/**
 * A ticket carries what the plugin said to the brian's Durable Object, which knows how long the
 * connection lasts: "<brian>.<0.2.5-phone>.<secret>". Both ends read the name before the first dot
 * and the secret after the last.
 */
export const ticketFor = (brian: string, { version, device }: PluginInfo, secret: string) =>
	version ? `${brian}.${version}${device ? `-${device}` : ''}.${secret}` : `${brian}.${secret}`;

export const ticketInfo = (ticket: string) => pluginInfo(ticket.split('.').slice(1, -1).join('.').replace('-', ' '));

/** Seven days, each with its comma: what `users.obsidian_days` keeps. */
const DAYS_LENGTH = 7 * 11 - 1;

/**
 * The plugin asked to sync: an event the first time, and one a day. Marking the user decides who
 * sends it, as in `agentSavedPage`. Also once a day: how much the user changed from Obsidian on the
 * last day it was active, counted by `changesOn`.
 */
export function obsidianSynced(env: Config, userId: string, usage: Usage, plugin: PluginInfo, changesOn: (day: string) => Promise<number>): void {
	const fields = { app: 'Obsidian', ...pluginFields(plugin) };
	const today = new Date().toISOString().slice(0, 10);
	const before = usage.obsidianActiveOn;
	const first = !usage.obsidianSynced;
	// The day is only kept for the event, so not for users who turned events off.
	const newDay = Boolean(env.POSTHOG_KEY && usage.analyticsId && before !== today);
	if (!first && !newDay) return;
	later(async () => {
		const events: UsageEvent[] = [];
		if (first) {
			const marked = await env.DB.prepare('UPDATE users SET obsidian_synced = 1 WHERE id = ? AND obsidian_synced = 0').bind(userId).run();
			if (marked.meta.changes) events.push(['first_obsidian_sync', fields]);
		}
		if (newDay) {
			const marked = await env.DB.prepare(
				`UPDATE users SET obsidian_active_on = ?1, obsidian_days = substr(?1 || COALESCE(',' || obsidian_days, ''), 1, ?3)
				 WHERE id = ?2 AND obsidian_active_on IS NOT ?1`
			)
				.bind(today, userId, DAYS_LENGTH)
				.run();
			if (marked.meta.changes) {
				events.push(['obsidian_active', fields]);
				const changes = before ? await changesOn(before).catch(() => 0) : 0;
				if (changes) events.push(['obsidian_edited', { ...fields, changes }]);
			}
		}
		await captureAll(env, env.BASE_URL, usage, events);
	});
}

export type SyncRefusal = EventFields<'sync_refused'>['reason'];

/**
 * Syncing was refused or failed, sent once a minute per person (`key`) and reason. `who` is only
 * looked up when it's sent. `plugin` null: not known here.
 */
export function syncRefused(env: Config, reason: SyncRefusal, plugin: PluginInfo | null, who: () => Promise<Who>, key = '', run = later): void {
	if (!env.POSTHOG_KEY || !firstThisMinute(`sync ${reason} ${key}`)) return;
	run(async () => capture(env, env.BASE_URL, await who(), 'sync_refused', { app: 'Obsidian', reason, ...(plugin && pluginFields(plugin)) }));
}
