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

<article>
	<h1>Account</h1>
	<p>Signed in as {data.user?.email}.</p>

	<h2>Username</h2>
	{#if data.user?.username}
		<p><strong class="ink">{data.user.username}</strong> · names your Brian and your agents' folder, <code>subbrians/{data.user.username}/</code>.</p>
	{:else}
		<p>You haven't picked one yet. <a href="/welcome?next=/account">Pick a username</a> to finish setting up your Brian.</p>
	{/if}

	<h2>Friends</h2>
	<p>Find someone by their exact username or email address. Friends are easy to add to your subbrians.</p>
	<form method="get" class="search" data-sveltekit-keepfocus data-sveltekit-noscroll>
		<input name="q" value={data.query} placeholder="username or email" autocapitalize="none" spellcheck="false" />
		<button class="button ghost">Search</button>
	</form>
	{#if data.query}
		{#if data.found}
			<div class="row person">
				<span class="ink">{data.found.username}</span>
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
			<p class="muted person">No users.</p>
		{/if}
	{/if}
	{#if form?.friendMessage}<p class="error">{form.friendMessage}</p>{/if}
	{#if data.friends.length}
		<ul>
			{#each data.friends as friend (friend)}
				<li class="row">
					<span class="ink">{friend}</span>
					<form method="post" action="?/removeFriend" use:enhance>
						<input type="hidden" name="username" value={friend} />
						<button class="button ghost small">remove</button>
					</form>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="muted">No friends added yet.</p>
	{/if}

	<h2>Logins</h2>
	<ul>
		{#each data.logins as login (login.provider)}
			<li>{providerNames[login.provider] ?? login.provider} <span class="muted">· {login.email}</span></li>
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
					<span>{connection.clientName} <span class="muted">· since {date(connection.createdAt)}</span></span>
					<form method="post" action="?/disconnect" use:enhance>
						<input type="hidden" name="grantId" value={connection.grantId} />
						<button class="button ghost small">disconnect</button>
					</form>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="muted">No apps yet. <a href="/start#agents">Connect one.</a></p>
	{/if}

	<h2>What agents can do</h2>
	<p>
		Connected apps can always read and write your pages. With this on, they can also do what you can on
		<a href="/subbrians">Subbrians</a>: create subbrians, invite people, change or remove members, and delete subbrians (to the trash, for 30 days).
	</p>
	<form method="post" action="?/agents" use:enhance class="switch">
		<label class="choice">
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
	<p><a href="/account/export" class="button ghost" data-sveltekit-reload>Export as zip</a></p>

	<h2>Sessions</h2>
	<form method="post" action="?/signOutEverywhere">
		<button class="button ghost">Sign out everywhere</button>
	</form>

	<h2>Delete account</h2>
	<p class="muted">
		This erases your Brian and disconnects every app. It can't be undone, so export first if you want a copy.
	</p>
	<form method="post" action="?/delete" class="delete">
		<label>
			Type <strong>{data.user?.email}</strong> to confirm
			<input name="confirm" autocomplete="off" />
		</label>
		<button class="button danger">Delete my account</button>
	</form>
	{#if form?.message}<p class="error">{form.message}</p>{/if}
</article>

<style>
	article {
		max-width: 36rem;
		padding-top: 3rem;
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
	}

	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	.muted,
	p {
		color: var(--muted);
	}

	.ink {
		color: var(--ink);
		font-weight: 500;
	}

	.small {
		padding: 0.3rem 0.8rem;
		font-size: 0.85rem;
	}

	.add {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.search {
		display: flex;
		flex-wrap: wrap;
		align-items: stretch;
		gap: 0.5rem;
	}

	/* Fields beside a pill button: the same height and shape. */
	.search input {
		padding: 0.65rem 1.1rem;
		border-radius: 999px;
		font-size: 0.95rem;
	}

	.person {
		margin: 0.75rem 0;
		padding: 0.6rem 0.9rem;
		border: 1px solid var(--line);
		border-radius: 0.5rem;
		background: var(--surface);
	}

	.delete {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.75rem;
	}

	label {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		color: var(--muted);
	}

	input {
		width: 20rem;
		max-width: 100%;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--line);
		border-radius: 0.5rem;
		background: var(--surface);
		font: inherit;
	}

	.choice {
		flex-direction: row;
		align-items: center;
		gap: 0.6rem;
		color: var(--ink);
	}

	.choice input {
		width: 1.1rem;
		height: 1.1rem;
		padding: 0;
		accent-color: var(--ink);
	}

	.danger {
		border-color: var(--collar);
		background: var(--collar);
		color: #fff;
	}

	.error {
		color: var(--collar);
	}
</style>
