<script lang="ts">
	import Reader from '#lib/components/Reader.svelte';
	import { page as route } from '$app/state';
	import { displayName } from '#lib/reader.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const brian = $derived(data.shelf.kind === 'brian' ? data.shelf : null);
	const name = $derived(brian?.name ?? '');
	const title = $derived(data.page ? `${displayName(data.page.path)} · ${name}` : data.folder ? `${displayName(data.folder)} · ${name}` : name);
	const description = $derived(data.page?.description || `${name}, a subbrian of shared notes. Read it here, or sync it to your own Brian.`);
	const canonical = $derived(route.url.origin + route.url.pathname);
</script>

<svelte:head>
	<title>{title} · Brian</title>
	<meta name="description" content={description} />
	{#if brian?.visibility === 'public' && !data.q}
		<link rel="canonical" href={canonical} />
		<meta property="og:type" content="article" />
		<meta property="og:title" content={title} />
		<meta property="og:description" content={description} />
		<meta property="og:url" content={canonical} />
	{:else}
		<meta name="robots" content="noindex" />
	{/if}
</svelte:head>

<Reader {...data} rootName={name}>
	{#snippet banner()}
		{#if brian && brian.role === null}
			<div class="banner">
				<p>A public subbrian</p>
				{#if data.signedIn}
					<form method="post" action="/b/{brian.id}?/join">
						<button class="button">Sync to this subbrian</button>
					</form>
				{:else}
					<a class="button" href="/login?next={encodeURIComponent(`/b/${brian.id}`)}">Sign in to sync</a>
				{/if}
			</div>
		{:else if brian}
			<p class="member">
				You're {brian.role === 'owner' ? 'the owner' : brian.role === 'editor' ? 'an editor' : 'a viewer'} of this {brian.visibility} subbrian. <a href="/b/{brian.id}">Members and settings</a>
			</p>
		{/if}
	{/snippet}
	{#snippet about()}
		{#if brian && brian.role === null}
			<p class="about">Syncing to this subbrian adds it to your Brian as a read-only folder in <code>subbrians/</code>, kept up to date.</p>
		{/if}
	{/snippet}
</Reader>

<style>
	.banner {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem 1.5rem;
		margin-bottom: 1.75rem;
		padding: 0.9rem 1.1rem 0.9rem 1.3rem;
		background: var(--facet-1);
		box-shadow: inset 3px 0 0 var(--ink);
		clip-path: var(--cut-m);
	}

	.banner p {
		margin: 0;
		color: var(--muted);
		font-size: 0.95rem;
	}

	.about {
		max-width: 42rem;
		margin: 2rem 0 0;
		color: var(--muted);
		font-size: 0.85rem;
		line-height: 1.55;
	}

	.member {
		margin: 0 0 1rem;
		color: var(--muted);
		font-size: 0.85rem;
	}

	.member a {
		color: var(--muted);
	}
</style>
