<script lang="ts">
	import { page } from '$app/state';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	const links = [
		{ href: '/account', label: 'Settings' },
		{ href: '/account/activity', label: 'Activity' }
	];
</script>

<article class="plate sheet">
	<nav aria-label="Account">
		{#each links as link (link.href)}
			<a href={link.href} aria-current={page.url.pathname === link.href ? 'page' : undefined}>{link.label}</a>
		{/each}
	</nav>
	{@render children()}
</article>

<style>
	/* The site's nav bar again, smaller and in grey on the plate. It stands where other pages have their eyebrow. */
	nav {
		display: flex;
		gap: 2px;
		width: fit-content;
		margin-bottom: 1.1rem;
		padding: 4px;
		background: var(--facet-1);
		clip-path: var(--cut-s);
	}

	nav a {
		padding: 4px 12px;
		color: var(--muted);
		font-size: 0.88rem;
		line-height: 1.4;
		text-decoration: none;
		clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
		transition:
			color 0.15s,
			background 0.15s;
	}

	nav a:hover {
		background: var(--facet-2);
		color: var(--ink);
	}

	nav a[aria-current='page'] {
		background: var(--ink);
		color: var(--white);
	}

	nav a:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 2px var(--red);
	}
</style>
