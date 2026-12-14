<script lang="ts">
	import '@fontsource-variable/eb-garamond';
	import '../app.css';
	import favicon from '#lib/assets/favicon.svg';
	import { page } from '$app/state';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Brian</title>
</svelte:head>

<header>
	<a href="/" class="wordmark"><span class="tag" aria-hidden="true"></span>brian</a>
	<nav>
		<a href="/about" aria-current={page.url.pathname === '/about' ? 'page' : undefined}>about</a>
		{#if data.user}
			<a href="/start" aria-current={page.url.pathname === '/start' ? 'page' : undefined}>get started</a>
			<a href="/notes" aria-current={page.url.pathname === '/notes' || page.url.pathname.startsWith('/notes/') ? 'page' : undefined}>my brian</a>
			<a href="/subbrians" aria-current={page.url.pathname === '/subbrians' || page.url.pathname.startsWith('/b/') ? 'page' : undefined}
				>subbrians{#if data.invites}<span class="badge" title="{data.invites} invitation{data.invites === 1 ? '' : 's'}">{data.invites}</span>{/if}</a
			>
			<a href="/activity" aria-current={page.url.pathname === '/activity' ? 'page' : undefined}>activity</a>
			<a href="/account" aria-current={page.url.pathname === '/account' ? 'page' : undefined}>account</a>
			<form method="post" action="/logout">
				<button class="button ghost">log out</button>
			</form>
		{:else}
			<a href="/login" class="button ghost">log in</a>
		{/if}
	</nav>
</header>

<main>
	{@render children()}
</main>

<footer>
	<a href="/privacy">privacy</a>
	<a href="/terms">terms</a>
</footer>

<style>
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		max-width: 960px;
		margin: 0 auto;
		padding: 1.25rem 1.5rem;
	}

	.wordmark {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 1.3rem;
		font-weight: 600;
		text-decoration: none;
	}

	.tag {
		width: 0.7rem;
		height: 0.7rem;
		border: 1.5px solid var(--ink);
		border-radius: 50%;
		background: var(--tag);
	}

	nav {
		display: flex;
		align-items: center;
		gap: 1.25rem;
		font-size: 0.9rem;
	}

	/* On a phone the links get their own row under the wordmark. */
	@media (max-width: 34rem) {
		header {
			flex-wrap: wrap;
			gap: 0.75rem;
		}

		nav {
			flex-wrap: wrap;
			gap: 0.5rem 1rem;
		}
	}

	nav a:not(.button) {
		color: var(--muted);
		text-decoration: none;
	}

	nav a:not(.button):hover,
	nav a[aria-current='page'] {
		color: var(--ink);
	}

	.badge {
		display: inline-block;
		min-width: 1.1rem;
		margin-left: 0.3rem;
		padding: 0 0.3rem;
		border-radius: 999px;
		background: var(--tag);
		color: var(--ink);
		font-size: 0.75rem;
		line-height: 1.1rem;
		text-align: center;
	}

	nav .button {
		padding: 0.4rem 0.9rem;
		font-size: 0.85rem;
	}

	/* Phones: the links wrap under the wordmark rather than run off the screen. */
	@media (max-width: 560px) {
		header {
			flex-wrap: wrap;
			gap: 0.6rem 1rem;
			padding: 1rem 1.5rem;
		}

		nav {
			flex-wrap: wrap;
			gap: 0.4rem 1rem;
		}
	}

	main {
		max-width: 960px;
		margin: 0 auto;
		padding: 0 1.5rem 4rem;
	}

	footer {
		display: flex;
		gap: 1.25rem;
		max-width: 960px;
		margin: 0 auto;
		padding: 2rem 1.5rem;
		font-size: 0.85rem;
	}

	footer a {
		color: var(--muted);
		text-decoration: none;
	}

	footer a:hover {
		color: var(--ink);
	}
</style>
