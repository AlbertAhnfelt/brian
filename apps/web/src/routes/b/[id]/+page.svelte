<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const view = $derived(data.view);
	const owner = $derived(view.member && view.brian.role === 'owner');
</script>

<svelte:head>
	<title>{view.brian.name} · Brian</title>
</svelte:head>

<article class="plate sheet">
	<p class="eyebrow">Subbrian</p>
	<div class="title">
		<h1>{view.brian.name}</h1>
		<a class="button ghost" href="/b/{view.brian.id}/read">Read it <span aria-hidden="true">→</span></a>
	</div>

	{#if !view.member}
		<p class="lede">A public subbrian. Sync to it to get it in your Brian as a read-only folder in <code>subbrians/</code>.</p>
		<form method="post" action="?/join" use:enhance class="join">
			<button class="button">Sync to this subbrian</button>
		</form>
	{:else}
		<dl class="facts">
			<div>
				<dt>In your Brian at</dt>
				<dd><code>subbrians/{view.brian.mount}/</code></dd>
			</div>
			<div>
				<dt>You're</dt>
				<dd>{view.brian.role === 'owner' ? 'the owner' : view.brian.role === 'editor' ? 'an editor' : 'a viewer'}</dd>
			</div>
			<div>
				<dt>It's</dt>
				<dd>{view.brian.visibility}</dd>
			</div>
		</dl>
		<p class="small-print">
			{view.brian.visibility === 'public' ? 'Anyone with this page’s link can sync to it as a viewer.' : 'Invite only.'}
			<a href="/account/activity?brian={view.brian.id}">See its activity</a>.
		</p>

		<h2>Members <span class="count">{view.members.length}</span></h2>
		<ul>
			{#each view.members as member (member.username)}
				<li class="row">
					<span class="person">
						<span class="avatar" aria-hidden="true">{member.username.slice(0, 1)}</span>
						<span class="ink">{member.username}</span>
						<span class="tag">{member.role}</span>
					</span>
					{#if owner && member.role !== 'owner'}
						<span class="actions">
							<form method="post" action="?/role" use:enhance>
								<input type="hidden" name="username" value={member.username} />
								<input type="hidden" name="role" value={member.role === 'editor' ? 'viewer' : 'editor'} />
								<button class="button ghost small">make {member.role === 'editor' ? 'viewer' : 'editor'}</button>
							</form>
							<form method="post" action="?/remove" use:enhance>
								<input type="hidden" name="username" value={member.username} />
								<button class="button ghost small">remove</button>
							</form>
						</span>
					{/if}
				</li>
			{/each}
		</ul>

		{#if owner}
			{#if view.invites.length}
				<h3>Invited</h3>
				<ul>
					{#each view.invites as sent, i (`${i}:${sent.who}`)}
						<li class="row">
							<span class="person">
								<span class="avatar waiting" aria-hidden="true">{sent.who.slice(0, 1)}</span>
								<span class="ink">{sent.who}</span>
								<span class="tag">{sent.role}</span>
								<span class="muted">waiting for an answer</span>
							</span>
							<form method="post" action="?/cancel" use:enhance>
								<input type="hidden" name="who" value={sent.who} />
								<button class="button ghost small">cancel</button>
							</form>
						</li>
					{/each}
				</ul>
			{/if}

			<h2>Invite someone</h2>
			<form method="post" action="?/invite" use:enhance class="inline">
				<input
					name="who"
					value={form?.who && !form?.invited ? form.who : ''}
					placeholder="username or email"
					aria-label="Username or email"
					list="friends"
					autocapitalize="none"
					autocomplete="off"
					spellcheck="false"
					required
				/>
				<datalist id="friends">
					{#each data.friends as friend (friend)}<option value={friend}></option>{/each}
				</datalist>
				<select name="role" aria-label="Role">
					<option value="editor">editor</option>
					<option value="viewer">viewer</option>
				</select>
				<button class="button">Invite</button>
			</form>
			{#if form?.invited === 'email'}
				<p class="notice">
					Invited {form.who.toLowerCase()}. It waits for whoever signs in to Brian with that address, and they join once they accept.
					Brian doesn't email them, so let them know.
				</p>
			{:else if form?.invited}
				<p class="notice">Invited {form.who}. They join once they accept.</p>
			{/if}
			<p class="small-print">
				They join once they accept. Editors' changes reach every member; viewers can read, but not change it.
			</p>

			<h2>Name</h2>
			<form method="post" action="?/rename" use:enhance class="inline">
				<input name="name" value={view.brian.name} aria-label="Name" autocapitalize="none" autocomplete="off" spellcheck="false" required />
				<button class="button ghost">Rename</button>
			</form>
			{#if form?.renamed}<p class="notice">Renamed. It's now at <code>subbrians/{view.brian.name}/</code> for every member.</p>{/if}
			<p class="small-print">
				Lowercase letters, digits and hyphens. The folder moves to the new name for every member; anyone who already has a folder
				by that name gets it with <code>-2</code> after it.
			</p>

			<h2>Visibility</h2>
			<form method="post" action="?/visibility" use:enhance class="visibility">
				<p>
					{view.brian.visibility === 'public'
						? 'Public: anyone with this page’s link can sync to it, as a viewer.'
						: 'Private: only the people you invite can see it.'}
				</p>
				<input type="hidden" name="visibility" value={view.brian.visibility === 'public' ? 'private' : 'public'} />
				<button class="button ghost">Make {view.brian.visibility === 'public' ? 'private' : 'public'}</button>
			</form>

			<section class="danger-zone" aria-labelledby="delete">
				<h2 id="delete">Delete</h2>
				<p>
					This removes the subbrian for every member. It stays in the trash for 30 days, and you can restore it, with its members, from
					<a href="/subbrians">Subbrians</a> until then.
				</p>
				<form method="post" action="?/delete" class="confirm">
					<label class="field">
						<span>Type <strong class="ink">{view.brian.name}</strong> to confirm</span>
						<input name="confirm" autocomplete="off" />
					</label>
					<button class="button danger">Delete this subbrian</button>
				</form>
			</section>
		{:else}
			<h2>Leave</h2>
			<form method="post" action="?/leave">
				<button class="button ghost">Leave this subbrian</button>
			</form>
		{/if}
	{/if}

	{#if form?.message}<p class="error">{form.message}</p>{/if}
</article>

<style>
	.title {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		justify-content: space-between;
		gap: 1rem 1.5rem;
	}

	h1 {
		overflow-wrap: anywhere;
	}

	.join {
		margin-top: 1.5rem;
	}

	/* Where it lives, your role and who can see it, in three cells. */
	.facts {
		display: grid;
		grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 1fr);
		gap: 2px;
		margin: 1.75rem 0 0;
		clip-path: var(--cut-m);
	}

	.facts div {
		padding: 0.8rem 1rem;
		background: var(--facet-1);
	}

	dt {
		color: var(--muted);
		font-size: 0.75rem;
		letter-spacing: 0.1em;
		text-transform: uppercase;
	}

	dd {
		margin: 0.25rem 0 0;
		overflow: hidden;
		color: var(--ink);
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	dd code {
		font-size: 0.8rem;
	}

	.count {
		color: var(--muted);
		font-size: 1rem;
	}

	.person {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.7rem;
		min-width: 0;
	}

	.person .muted {
		font-size: 0.85rem;
	}

	.actions {
		display: flex;
		gap: 6px;
	}

	select {
		flex: none;
		padding-right: 2rem;
	}

	.visibility {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem 1.5rem;
	}

	.visibility p {
		flex: 1 1 18rem;
		margin: 0;
	}

	@media (max-width: 560px) {
		.facts {
			grid-template-columns: 1fr 1fr;
		}

		.facts div:first-child {
			grid-column: 1 / -1;
		}
	}
</style>
