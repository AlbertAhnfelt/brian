<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Sign in · Brian</title>
</svelte:head>

<div class="perch">
	<img class="pup" src="/brand/pup-sit.svg" alt="" width="220" height="157" />
	<div class="plate">
		<p class="eyebrow">Welcome</p>
		<h1>Sign in</h1>
		<p class="lede">One memory for every agent. Sign in to set up your Brian.</p>

		<div class="providers">
			{#each data.providers as provider (provider.id)}
				<a href="/login/{provider.id}?next={encodeURIComponent(data.next)}" class="button" data-count="login_{provider.id}" data-sveltekit-reload>
					Continue with {provider.label}
					<span aria-hidden="true">→</span>
				</a>
			{:else}
				<p class="none">No sign-in methods are configured.</p>
			{/each}
		</div>

		<p class="fine">
			By continuing you agree to the <a href="/terms">terms</a> and the <a href="/privacy">privacy policy</a>.
		</p>
	</div>
</div>

<style>
	/* The pup sits on the plate's top edge. */
	.perch {
		position: relative;
		width: 100%;
		max-width: 27rem;
		margin: clamp(48px, 9vh, 96px) auto 0;
	}

	.pup {
		position: absolute;
		right: 6px;
		bottom: calc(100% - 9px);
		width: 220px;
		height: auto;
		pointer-events: none;
	}

	.plate {
		padding: clamp(32px, 5vw, 48px);
	}

	.lede {
		margin: 0.85rem 0 1.75rem;
		color: var(--muted);
	}

	.providers {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.providers .button {
		justify-content: space-between;
		padding: 0.95rem 1.25rem;
		font-size: 1.02rem;
		clip-path: var(--cut-m);
	}

	.none {
		margin: 0;
		color: var(--muted);
	}

	.fine {
		margin: 1.5rem 0 0;
		color: var(--muted);
		font-size: 0.85rem;
	}

	.fine a {
		color: var(--ink);
	}
</style>
