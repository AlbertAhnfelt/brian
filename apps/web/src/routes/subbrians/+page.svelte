<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const date = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
</script>

<svelte:head>
	<title>Subbrians · Brian</title>
</svelte:head>

<article class="plate sheet">
	<p class="eyebrow">Shared folders</p>
	<h1>Subbrians</h1>

	{#if data.invites.length}
		<section class="invites" aria-labelledby="invites">
			<h2 id="invites">Invitations</h2>
			<ul>
				{#each data.invites as invite (invite.brianId)}
					<li class="row invite">
						<div>
							<strong>{invite.brianName}</strong>
							<span class="from">from {invite.from} · as {invite.role === 'editor' ? 'an editor' : 'a viewer'}</span>
						</div>
						<div class="answer">
							<form method="post" action="?/accept" use:enhance>
								<input type="hidden" name="brian" value={invite.brianId} />
								<button class="button small">Accept</button>
							</form>
							<form method="post" action="?/decline" use:enhance>
								<input type="hidden" name="brian" value={invite.brianId} />
								<button class="button ghost small">Decline</button>
							</form>
						</div>
					</li>
				{/each}
			</ul>
			<p class="small-print">
				Accepting adds the subbrian as a folder in <code>subbrians/</code>, synced to your devices and visible to your agents.
				{#if data.invites.some((i) => i.role === 'editor')}As an editor, anything you put in it reaches every member.{/if}
			</p>
			{#if form?.inviteMessage}<p class="error">{form.inviteMessage}</p>{/if}
		</section>
	{/if}
	{#if form?.joined}<p class="notice">Joined. It's in your Brian at <code>subbrians/{form.joined}/</code>.</p>{/if}

	<h2 class="sr-only">Your subbrians</h2>
	{#if data.brians.length}
		<ul class="brians">
			{#each data.brians as brian (brian.id)}
				<li class="row brian">
					<a href="/b/{brian.id}">
						<span class="name">
							{brian.name}
							<code>subbrians/{brian.mount}/</code>
						</span>
						<span class="tags"><span>{brian.role}</span><span>{brian.visibility}</span></span>
						<span class="arrow" aria-hidden="true">→</span>
					</a>
				</li>
			{/each}
		</ul>
	{:else}
		<p>None yet. Create one below, or ask a friend to invite you to theirs.</p>
	{/if}

	{#if form?.restored}<p class="notice">Restored, with its members. It's back at <code>subbrians/{form.restored}/</code>.</p>{/if}
	{#if data.trashed.length}
		<h2>Recently deleted</h2>
		<ul>
			{#each data.trashed as brian (brian.id)}
				<li class="row">
					<span class="ink">{brian.name} <span class="muted">· erased on {date(brian.purgeAt)}</span></span>
					<form method="post" action="?/restore" use:enhance>
						<input type="hidden" name="brian" value={brian.id} />
						<button class="button ghost small">Restore</button>
					</form>
				</li>
			{/each}
		</ul>
		{#if form?.restoreMessage}<p class="error">{form.restoreMessage}</p>{/if}
	{/if}

	<h2>New subbrian</h2>
	<form method="post" action="?/create" use:enhance class="create">
		<label class="field">
			Name
			<input name="name" value={form?.name ?? ''} autocapitalize="none" spellcheck="false" required />
		</label>
		<fieldset>
			<legend class="sr-only">Who can see it</legend>
			<label class="choice">
				<input type="radio" name="visibility" value="private" checked />
				<span><b>Private</b>Invite only, even to see it.</span>
			</label>
			<label class="choice">
				<input type="radio" name="visibility" value="public" />
				<span><b>Public</b>Anyone with the link can sync to it, as a viewer.</span>
			</label>
		</fieldset>
		<button class="button">Create subbrian</button>
	</form>
	<p class="small-print">{data.rules}</p>
	{#if form?.message}<p class="error">{form.message}</p>{/if}

	<p class="small-print about">
		Subbrians are folders in <code>subbrians/</code> that you share with other people: everyone's vault and agents get the same pages.
		Your own notes are your Brian, <strong class="ink">{data.user?.username}</strong>, and only you can see them.
	</p>
</article>

<style>
	/* Invitations wait on an ink panel, the one dark thing on the plate. */
	.invites {
		margin: 1.5rem 0 0;
		padding: 1rem clamp(1.1rem, 3vw, 1.75rem) 0.3rem;
		background: var(--ink);
		color: var(--white);
		clip-path: var(--cut-m);
	}

	.invites h2 {
		margin: 0 0 0.5rem;
		font-size: 1.25rem;
	}

	.invites li.row {
		border-color: rgb(255 255 255 / 0.12);
	}

	.invite div:first-child {
		display: flex;
		flex-direction: column;
		gap: 0.1rem;
	}

	.invite strong {
		font-weight: 500;
	}

	.from,
	.invites .small-print {
		color: var(--muted-on-dark);
	}

	.answer {
		display: flex;
		gap: 6px;
	}

	.invites .button {
		background: var(--white);
		color: var(--ink);
	}

	.invites .button.ghost {
		background: rgb(255 255 255 / 0.1);
		color: var(--white);
	}

	.invites .button.ghost:hover {
		background: rgb(255 255 255 / 0.18);
	}

	.invites .error {
		color: #ff8a80;
	}

	.brians {
		margin-top: 1.5rem;
	}

	/* Each subbrian is a row you can open: its name and folder, your role and who can see it. */
	.brian {
		padding: 0;
	}

	.brian a {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 1rem;
		padding: 0.8rem 0.6rem;
		margin: 0 -0.6rem;
		color: var(--ink);
		text-decoration: none;
		transition: background 0.15s;
	}

	.brian a:hover {
		background: var(--facet-1);
	}

	.name {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 0.15rem;
		min-width: 0;
		font-size: 1.1rem;
	}

	.name code {
		overflow: hidden;
		color: var(--muted);
		font-size: 0.72rem;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.tags {
		display: flex;
		gap: 4px;
	}

	.tags span {
		padding: 0.15rem 0.5rem;
		background: var(--facet-1);
		color: var(--muted);
		font-size: 0.78rem;
		clip-path: polygon(0 0, calc(100% - 5px) 0, 100% 5px, 100% 100%, 5px 100%, 0 calc(100% - 5px));
	}

	.brian a:hover .tags span {
		background: var(--white);
	}

	.arrow {
		color: var(--muted);
		transition:
			transform 0.15s,
			color 0.15s;
	}

	.brian a:hover .arrow {
		color: var(--ink);
		transform: translateX(3px);
	}

	/* The new-subbrian form: a name, then private or public as two cards. */
	.create {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 14px;
	}

	.create .field,
	.create fieldset {
		width: 100%;
	}

	.create input[name='name'] {
		max-width: 22rem;
	}

	fieldset {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
		margin: 0;
		padding: 0;
		border: 0;
	}

	.choice {
		display: flex;
		align-items: flex-start;
		gap: 0.7rem;
		padding: 0.85rem 1rem;
		background: var(--facet-1);
		cursor: pointer;
		clip-path: var(--cut-s);
		transition:
			background 0.15s,
			box-shadow 0.15s;
	}

	.choice:hover {
		background: var(--facet-2);
	}

	.choice:has(input:checked) {
		background: var(--white);
		box-shadow: inset 0 0 0 1.5px var(--ink);
	}

	.choice:has(input:focus-visible) {
		box-shadow: inset 0 0 0 2px var(--red);
	}

	.choice input {
		margin: 0.3rem 0 0;
		outline: none;
	}

	.choice span {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		color: var(--muted);
		font-size: 0.88rem;
		line-height: 1.4;
	}

	.choice b {
		color: var(--ink);
		font-size: 1rem;
		font-weight: 500;
	}

	@media (max-width: 560px) {
		fieldset {
			grid-template-columns: 1fr;
		}

		.tags {
			display: none;
		}
	}
</style>
