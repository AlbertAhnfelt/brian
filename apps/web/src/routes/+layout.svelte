<script lang="ts">
	import '../app.css';
	import { page } from '$app/state';
	import Recording from '#lib/components/Recording.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const README = 'https://github.com/AlbertAhnfelt/brian#readme';
	const GITHUB = 'https://github.com/AlbertAhnfelt/brian';

	let recording = $state<Recording>();
	let asking = $state(false);
	let recordingLink = $state<HTMLElement>();

	/** The front page is a full-window scene of its own: no plate, and no footer but the recording choice. */
	const landing = $derived(page.route.id === '/');
	const path = $derived(page.url.pathname);
	const at = (...prefixes: string[]) => prefixes.some((p) => path === p || path.startsWith(`${p}/`)) || undefined;

	const links = $derived([
		{ href: '/start', label: 'Get started', short: 'Start', current: at('/start') },
		{ href: '/notes', label: 'My brian', current: at('/notes') },
		{ href: '/subbrians', label: 'Subbrians', current: at('/subbrians', '/b'), badge: data.invites },
		{ href: '/account', label: 'Account', current: at('/account') }
	]);
</script>

<svelte:head>
	<link rel="icon" href="/brand/mark-on-light.svg" type="image/svg+xml" />
	<link rel="preload" href="/fonts/newsreader/newsreader-latin-opsz-normal.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
	<meta name="theme-color" content="#15171C" />
	<title>Brian</title>
</svelte:head>

<div class="site" class:landing>
	<header>
		<a class="chip brand" href="/" aria-label="Brian, home">
			<img src="/brand/mark-on-light.svg" alt="" width="36" height="36" />
			<span>brian</span>
		</a>

		{#if data.user && !landing}
			<nav class="app" aria-label="Your Brian">
				<div class="chip bar">
					{#each links as link (link.href)}
						<a href={link.href} aria-current={link.current ? 'page' : undefined}
							>{#if link.short}<span class="long">{link.label}</span><span class="short">{link.short}</span>{:else}{link.label}{/if}{#if link.badge}<span class="badge" title="{link.badge} invitation{link.badge === 1 ? '' : 's'}">{link.badge}</span
								>{/if}</a
						>
					{/each}
				</div>
				<form method="post" action="/logout">
					<button class="chip">Log out</button>
				</form>
			</nav>
		{:else}
			<nav class="public" aria-label="Brian">
				<a class="chip" href={README} data-count="header_how_it_works">How it works</a>
				<a class="chip github" href={GITHUB} data-count="header_github">GitHub</a>
				{#if data.user}
					<a class="chip solid" href="/notes">My brian</a>
				{:else}
					<a class="chip solid" href="/login" data-count="header_sign_in">Sign in</a>
				{/if}
			</nav>
		{/if}
	</header>

	<main>
		{@render children()}
	</main>

	{#if data.recording}
		<Recording bind:this={recording} bind:open={asking} {landing} changeLink={recordingLink} />
	{/if}

	{#if !landing || data.recording}
		<footer class:asking>
			{#if !landing}
				<a class="chip" href="/about">About</a>
				<a class="chip" href="/privacy">Privacy</a>
				<a class="chip" href="/terms">Terms</a>
			{/if}
			{#if data.recording}
				<button class="chip" bind:this={recordingLink} onclick={() => recording?.ask()}>Recording choice</button>
			{/if}
		</footer>
	{/if}
</div>

<style>
	.site {
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 100vh;
		font-size: 18px;
	}

	header {
		position: relative;
		z-index: 2;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 24px;
		width: 100%;
		max-width: calc(var(--page) + 2 * var(--gutter));
		margin: 0 auto;
		padding: 28px var(--gutter);
	}

	/* The front page spans the window, like the design. */
	.landing header {
		max-width: none;
	}

	.brand {
		flex-shrink: 0;
		padding: 8px 18px 8px 12px;
	}

	.brand img {
		width: 36px;
		height: 36px;
	}

	.brand span {
		font-size: 26px;
		line-height: 26px;
		font-weight: 400;
		letter-spacing: -0.025em;
		font-variation-settings: 'opsz' 72;
	}

	nav {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		font-size: 17px;
		letter-spacing: -0.005em;
	}

	nav.public {
		font-variation-settings: 'opsz' 24;
	}

	nav.app {
		flex-wrap: nowrap;
		align-items: center;
		min-width: 0;
	}

	nav form {
		display: flex;
		margin: 0;
	}

	/* One white tag holding the app's pages; the current one is cut out in ink. */
	.bar {
		gap: 2px;
		min-width: 0;
		padding: 5px;
		overflow-x: auto;
		scrollbar-width: none;
		cursor: default;
	}

	.bar:hover {
		transform: none;
	}

	.bar::-webkit-scrollbar {
		display: none;
	}

	.bar a {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 7px;
		padding: 5px 13px;
		color: var(--muted);
		text-decoration: none;
		white-space: nowrap;
		clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
		transition:
			color 0.15s,
			background 0.15s;
	}

	.bar a:hover {
		color: var(--ink);
		background: var(--facet-1);
	}

	.bar a[aria-current='page'] {
		background: var(--ink);
		color: var(--white);
	}

	.bar a:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 2px var(--red);
	}

	.short {
		display: none;
	}

	.badge {
		display: inline-block;
		min-width: 1.15rem;
		padding: 0 0.32rem;
		background: var(--red);
		color: var(--white);
		font-size: 0.72rem;
		line-height: 1.15rem;
		text-align: center;
		clip-path: polygon(0 0, calc(100% - 4px) 0, 100% 4px, 100% 100%, 4px 100%, 0 calc(100% - 4px));
	}

	main {
		display: flex;
		flex: 1;
		flex-direction: column;
		width: 100%;
		max-width: calc(var(--page) + 2 * var(--gutter));
		margin: 0 auto;
		padding: 8px var(--gutter) 56px;
	}

	.landing main {
		max-width: none;
		padding: 0;
	}

	footer {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		width: 100%;
		max-width: calc(var(--page) + 2 * var(--gutter));
		margin: 0 auto;
		padding: 0 var(--gutter) 32px;
		font-size: 15px;
	}

	footer .chip {
		padding: 6px 13px;
		color: var(--muted);
	}

	footer .chip:hover {
		color: var(--ink);
	}

	/* On the front page it lies on the strip where the pup walks, and so does the question. */
	.landing footer {
		position: absolute;
		bottom: 0;
		left: 0;
		z-index: 1;
		width: auto;
		padding: 0 0 16px 16px;
	}

	.landing .asking {
		visibility: hidden;
	}

	/* Phones and narrow windows: the app's pages get their own row under the logo, and scroll sideways. */
	@media (max-width: 900px) {
		header:has(nav.app) {
			flex-wrap: wrap;
			gap: 12px;
		}

		nav.app {
			width: 100%;
		}

		nav.app .bar {
			flex: 1;
		}
	}

	@media (max-width: 560px) {
		header {
			gap: 12px;
			padding-top: 20px;
			padding-bottom: 20px;
		}

		/* Log out moves up beside the logo, so the four pages share the whole row and all show. */
		nav.app form {
			position: absolute;
			top: 20px;
			right: var(--gutter);
			align-items: center;
			height: 46px;
		}

		nav.app form .chip {
			padding: 8px 14px;
			font-size: 15px;
		}

		.bar {
			gap: 0;
			padding: 4px;
		}

		.bar a {
			flex: 1 0 auto;
			justify-content: center;
			gap: 4px;
			padding: 6px 4px;
			font-size: 14px;
			letter-spacing: -0.01em;
		}

		.badge {
			min-width: 1rem;
			padding: 0 0.25rem;
			font-size: 0.68rem;
			line-height: 1rem;
		}

		.long {
			display: none;
		}

		.short {
			display: inline;
		}

		/* The README link already says where the code is. */
		nav.public .github {
			display: none;
		}

		nav.public {
			gap: 8px;
			font-size: 15px;
		}

		nav.public .chip {
			padding: 8px 12px;
		}

		.brand span {
			font-size: 22px;
		}

		.brand img {
			width: 30px;
			height: 30px;
		}
	}
</style>
