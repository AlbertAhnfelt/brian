<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const s = $derived(data.stats);

	const providerNames: Record<string, string> = { google: 'Google', github: 'GitHub', apple: 'Apple' };
	const date = (seconds: number) =>
		new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
	const week = (day: string) => new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
	const size = (bytes: number) =>
		bytes < 1e6 ? `${(bytes / 1e3).toFixed(0)} kB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(2)} GB`;
	const peak = $derived(Math.max(1, ...s.signupsByWeek.map((w) => w.count)));
</script>

<svelte:head>
	<title>Analytics · Brian</title>
</svelte:head>

<article>
	<div class="head">
		<h1>Analytics</h1>
		<a href="/admin" class="button ghost small" data-sveltekit-reload>refresh</a>
	</div>

	<div class="tiles">
		<div><strong>{s.users.total}</strong><span>users</span></div>
		<div><strong>{s.users.withUsername}</strong><span>with a username</span></div>
		<div><strong>{s.users.new7d}</strong><span>new this week</span></div>
		<div><strong>{s.active.week}</strong><span>active this week</span></div>
	</div>

	<h2>Users</h2>
	<ul>
		<li class="row"><span>New in the last 24 hours / 7 days / 30 days</span><span class="ink">{s.users.new24h} / {s.users.new7d} / {s.users.new30d}</span></li>
		<li class="row"><span>Active today / this week / this month</span><span class="ink">{s.active.day} / {s.active.week} / {s.active.month}</span></li>
		<li class="row"><span>Signed in on the website now</span><span class="ink">{s.websiteSessions}</span></li>
		{#each s.providers as p (p.provider)}
			<li class="row"><span>{providerNames[p.provider] ?? p.provider} logins</span><span class="ink">{p.count}</span></li>
		{/each}
	</ul>
	<p class="note">Active means one of their brians changed (personal or one they own), from Obsidian, an agent or the website.</p>

	<h2>Sign-ups per week</h2>
	<div class="bars">
		{#each s.signupsByWeek as w (w.week)}
			<div class="bar" title="{w.count} new, week of {week(w.week)}">
				<span class="count">{w.count || ''}</span>
				<span class="track"><span class="fill" style:height="{(w.count / peak) * 100}%"></span></span>
				<span class="label">{week(w.week)}</span>
			</div>
		{/each}
	</div>

	<h2>Brians</h2>
	<ul>
		<li class="row"><span>Shared brians (public)</span><span class="ink">{s.brians.live} ({s.brians.public})</span></li>
		<li class="row"><span>In the trash</span><span class="ink">{s.brians.inTrash}</span></li>
		<li class="row"><span>Memberships</span><span class="ink">{s.brians.memberships}</span></li>
		<li class="row"><span>Invitations waiting (by email)</span><span class="ink">{s.brians.pendingInvites} ({s.brians.pendingEmailInvites})</span></li>
		<li class="row"><span>Friend links</span><span class="ink">{s.friendships}</span></li>
		<li class="row"><span>Storage, all brians</span><span class="ink">{size(s.storageBytes)}</span></li>
	</ul>

	{#if s.sources30d.length}
		<h2>Shared-brian changes by app, last 30 days</h2>
		<ul>
			{#each s.sources30d as src (src.source)}
				<li class="row"><span>{src.source}</span><span class="ink">{src.count}</span></li>
			{/each}
		</ul>
	{/if}

	<h2>Capture by app, last 30 days</h2>
	{#if s.capture30d.length}
		<ul>
			{#each s.capture30d as c (c.app)}
				<li class="row">
					<span>{c.app}</span>
					<span class="ink" title="{c.logs} session-log writes">
						{c.loggedDays} of {c.activeDays} days logged ({Math.round((c.loggedDays / c.activeDays) * 100)}%) · {c.brianMd} BRIAN.md · {c.nudges} nudges
					</span>
				</li>
			{/each}
		</ul>
		<p class="note">
			A day is one user using Brian through that app. Logged: an agent wrote a session log that day. BRIAN.md: changes to subbrians/BRIAN.md,
			where preferences go. Nudges: reminders to log sent with tool results.
		</p>
	{:else}
		<p class="note">No agent has used Brian since capture counting started.</p>
	{/if}

	<h2>Newest users</h2>
	<ul>
		{#each s.recent as r, i (i)}
			<li class="row">
				<span class={r.username ? 'ink' : 'muted'}>{r.username ?? 'no username yet'}</span>
				<span class="muted">{date(r.joinedAt)}</span>
			</li>
		{/each}
	</ul>
</article>

<style>
	article {
		max-width: 40rem;
		padding-top: 3rem;
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	h2 {
		margin: 2.25rem 0 0.75rem;
		font-size: 1.3rem;
		font-weight: 500;
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		padding: 0.4rem 0;
		border-bottom: 1px solid var(--line);
	}

	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	.row span:first-child,
	.muted,
	.note {
		color: var(--muted);
	}

	.row span.ink,
	.ink {
		color: var(--ink);
		font-weight: 500;
	}

	.note {
		font-size: 0.85rem;
	}

	.small {
		padding: 0.3rem 0.8rem;
		font-size: 0.85rem;
	}

	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
		gap: 0.75rem;
		margin-top: 1.5rem;
	}

	.tiles div {
		display: flex;
		flex-direction: column;
		padding: 0.9rem 1rem;
		border: 1px solid var(--line);
		border-radius: 0.75rem;
		background: var(--surface);
	}

	.tiles strong {
		font-size: 1.8rem;
		font-weight: 500;
	}

	.tiles span {
		color: var(--muted);
		font-size: 0.85rem;
	}

	.bars {
		display: flex;
		align-items: flex-end;
		gap: 0.3rem;
		height: 10rem;
	}

	.bar {
		display: flex;
		flex: 1;
		flex-direction: column;
		justify-content: flex-end;
		align-items: center;
		height: 100%;
	}

	.track {
		display: flex;
		flex: 1;
		align-items: flex-end;
		width: 100%;
	}

	.fill {
		width: 100%;
		min-height: 2px;
		border-radius: 3px 3px 0 0;
		background: var(--tag);
	}

	.count {
		font-size: 0.75rem;
	}

	.label {
		margin-top: 0.3rem;
		color: var(--muted);
		font-size: 0.65rem;
		white-space: nowrap;
	}
</style>
