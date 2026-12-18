<script lang="ts">
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<article class="plate sheet legal">
	{@render children()}
</article>

<style>
	.legal :global(h2) {
		margin: 2.5rem 0 0.6rem;
		font-size: 1.35rem;
	}

	.legal :global(ul) {
		margin: 0.75rem 0;
		padding-left: 1.1rem;
		list-style: none;
	}

	.legal :global(li) {
		position: relative;
		margin: 0.4rem 0;
		color: var(--muted);
		line-height: 1.6;
	}

	/* Bullets are small ink facets. */
	.legal :global(li)::before {
		content: '';
		position: absolute;
		top: 0.66em;
		left: -1.05rem;
		width: 6px;
		height: 6px;
		background: var(--ink);
		clip-path: polygon(0 0, 70% 0, 100% 30%, 100% 100%, 30% 100%, 0 70%);
	}

	.legal :global(strong) {
		color: var(--ink);
		font-weight: 600;
	}

	.legal :global(.updated) {
		margin-top: 0.6rem;
		font-size: 0.9rem;
	}
</style>
