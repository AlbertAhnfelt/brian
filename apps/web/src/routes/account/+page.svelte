<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const providerNames: Record<string, string> = { google: 'Google', github: 'GitHub', apple: 'Apple' };
	const date = (seconds: number) =>
		new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
</script>

<svelte:head>
	<title>Account · Brian</title>
</svelte:head>

<article class="plate sheet">
	<p class="eyebrow">Settings</p>
	<h1>Account</h1>
	<p class="lede">Signed in as <span class="ink">{data.user?.email}</span>.</p>

	<h2>Username</h2>
	{#if data.user?.username}
		<p><strong class="ink">{data.user.username}</strong> · names your Brian and your agents' folder, <code>subbrians/{data.user.username}/</code>.</p>
	{:else}
		<p>You haven't picked one yet. <a href="/welcome?next=/account">Pick a username</a> to finish setting up your Brian.</p>
	{/if}

	<h2>Friends</h2>
	<p>Find someone by their exact username or email address. Friends are easy to add to your subbrians.</p>
	<form method="get" class="inline" data-sveltekit-keepfocus data-sveltekit-noscroll>
		<input name="q" value={data.query} placeholder="username or email" aria-label="Username or email" autocapitalize="none" spellcheck="false" />
		<button class="button ghost">Search</button>
	</form>
	{#if data.query}
		{#if data.found}
			<div class="found">
				<span class="who">
					<span class="avatar" aria-hidden="true">{data.found.username.slice(0, 1)}</span>
					<span class="ink">{data.found.username}</span>
				</span>
				{#if data.found.you}
					<span class="muted">That's you.</span>
				{:else if data.found.friend}
					<span class="muted">Already a friend.</span>
				{:else}
					<form method="post" action="?/addFriend" use:enhance>
						<input type="hidden" name="username" value={data.found.username} />
						<button class="button small">Add friend</button>
					</form>
				{/if}
			</div>
		{:else}
			<p class="found muted">No users.</p>
		{/if}
	{/if}
	{#if form?.friendMessage}<p class="error">{form.friendMessage}</p>{/if}
	{#if data.friends.length}
		<ul class="friends">
			{#each data.friends as friend (friend)}
				<li class="row">
					<span class="who">
						<span class="avatar" aria-hidden="true">{friend.slice(0, 1)}</span>
						<span class="ink">{friend}</span>
					</span>
					<form method="post" action="?/removeFriend" use:enhance>
						<input type="hidden" name="username" value={friend} />
						<button class="button ghost small">remove</button>
					</form>
				</li>
			{/each}
		</ul>
	{:else}
		<p>No friends added yet.</p>
	{/if}

	<h2>Logins</h2>
	<ul>
		{#each data.logins as login (login.provider)}
			<li class="row"><span class="ink">{providerNames[login.provider] ?? login.provider} <span class="muted">· {login.email}</span></span></li>
		{/each}
	</ul>
	{#if data.addable.length}
		<p class="add">
			{#each data.addable as provider (provider.id)}
				<a href="/login/{provider.id}?link" class="button ghost small" data-sveltekit-reload>
					Add {provider.label}
				</a>
			{/each}
		</p>
	{/if}

	<h2>Connected apps</h2>
	{#if data.connections.length}
		<ul>
			{#each data.connections as connection (connection.grantId)}
				<li class="row">
					<span class="ink">{connection.clientName} <span class="muted">· since {date(connection.createdAt)}</span></span>
					<form method="post" action="?/disconnect" use:enhance>
						<input type="hidden" name="grantId" value={connection.grantId} />
						<button class="button ghost small">disconnect</button>
					</form>
				</li>
			{/each}
		</ul>
	{:else}
		<p>No apps yet. <a href="/start#agents">Connect one.</a></p>
	{/if}

	<h2>What agents can do</h2>
	<p>
		Connected apps can always read and write your pages. With this on, they can also do what you can on
		<a href="/subbrians">Subbrians</a>: create subbrians, invite people, change or remove members, and delete subbrians (to the trash, for 30 days).
	</p>
	<form method="post" action="?/agents" use:enhance class="switch">
		<label class="toggle">
			<input type="checkbox" name="allowed" checked={data.agentsManageBrians} onchange={(event) => event.currentTarget.form?.requestSubmit()} />
			Let agents create, share and delete subbrians
		</label>
		<noscript><button class="button ghost small">Save</button></noscript>
	</form>

	{#if data.admin}
		<h2>Analytics</h2>
		<p><a href="/admin">Site analytics</a>: users, sign-ups and brians. Only admins see this.</p>
	{/if}

	<h2>Your data</h2>
	<div class="data">
		<p>Your pages as markdown files, in one zip.</p>
		<a href="/account/export" class="button ghost" data-sveltekit-reload>Export as zip</a>
	</div>

	<h2>Sessions</h2>
	<div class="data">
		<p>Signs you out of the website on every device.</p>
		<form method="post" action="?/signOutEverywhere">
			<button class="button ghost">Sign out everywhere</button>
		</form>
	</div>

	<section class="danger-zone" aria-labelledby="delete">
		<h2 id="delete">Delete account</h2>
		<p>This erases your Brian and disconnects every app. It can't be undone, so export first if you want a copy.</p>
		<form method="post" action="?/delete" class="confirm">
			<label class="field">
				<span>Type <strong class="ink">{data.user?.email}</strong> to confirm</span>
				<input name="confirm" autocomplete="off" />
			</label>
			<button class="button danger">Delete my account</button>
		</form>
	</section>
	{#if form?.message}<p class="error">{form.message}</p>{/if}
</article>

<style>
	.who {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		min-width: 0;
	}

	/* The person a search found, on a grey card under the search. */
	.found {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem 1rem;
		margin: 10px 0 0;
		padding: 0.6rem 0.8rem;
		background: var(--facet-1);
		clip-path: var(--cut-s);
	}

	p.found {
		padding: 0.8rem 1rem;
	}

	.friends {
		margin-top: 1.25rem;
	}

	.add {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 1rem;
	}

	/* A setting described on the left, its button on the right. */
	.data {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem 1.5rem;
	}

	.data p {
		flex: 1 1 16rem;
		margin: 0;
	}

	/* The checkbox drawn as a switch: grey off, ink on, a square knob. */
	.toggle {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		color: var(--ink);
		cursor: pointer;
	}

	.toggle input {
		position: relative;
		flex: none;
		width: 44px;
		height: 24px;
		margin: 0;
		background: var(--facet-3);
		cursor: pointer;
		-webkit-appearance: none;
		appearance: none;
		clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
		transition: background 0.15s;
	}

	.toggle input::after {
		content: '';
		position: absolute;
		top: 4px;
		left: 4px;
		width: 16px;
		height: 16px;
		background: var(--white);
		transition: transform 0.15s;
	}

	.toggle input:checked {
		background: var(--ink);
	}

	.toggle input:checked::after {
		transform: translateX(20px);
	}

	.toggle input:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 2px var(--red);
	}
</style>
