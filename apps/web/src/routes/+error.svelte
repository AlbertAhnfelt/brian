<script lang="ts">
	import { page } from '$app/state';

	const missing = $derived(page.status === 404);
</script>

<svelte:head>
	<title>{missing ? 'Not found' : 'Something went wrong'} · Brian</title>
</svelte:head>

<div class="perch">
	<img class="pup" src="/brand/pup-sleep.svg" alt="" width="220" height="157" />
	<article class="plate">
		<p class="eyebrow">Error {page.status}</p>
		<h1>{missing ? 'Nothing here.' : 'Something went wrong.'}</h1>
		{#if page.error?.message}<p class="lede">{page.error.message}</p>{/if}
		<p class="links">
			<a class="button" href="/">Home <span aria-hidden="true">→</span></a>
			{#if page.data.user}<a class="button ghost" href="/notes">My brian</a>{/if}
		</p>
	</article>
</div>

<style>
	/* Same perch as sign-in: a plate with the dog lying on top of it, asleep. */
	.perch {
		position: relative;
		width: 100%;
		max-width: 30rem;
		margin: clamp(96px, 14vh, 150px) auto 0;
	}

	.pup {
		position: absolute;
		right: 10px;
		bottom: calc(100% - 9px);
		width: 220px;
		height: auto;
		pointer-events: none;
	}

	article {
		padding: clamp(28px, 6vw, 52px);
	}

	h1 {
		font-size: clamp(2.2rem, 5vw, 3rem);
		font-variation-settings: 'opsz' 72;
	}

	.lede {
		margin: 0.9rem 0 0;
		color: var(--muted);
	}

	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin: 1.75rem 0 0;
	}
</style>
