<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Welcome · Brian</title>
</svelte:head>

<div class="perch">
	<img class="pup" src="/brand/pup-sit.svg" alt="" width="220" height="157" />
	<div class="plate">
		<p class="eyebrow">Step 1 of 4</p>
		<h1>Pick a username</h1>
		<p class="lede">
			It names your Brian, and the folder <code>subbrians/&lt;username&gt;/</code> where your agents write.
		</p>

		<p class="warning" role="note">
			<strong>You can set it only once.</strong> It can't be changed later, so choose carefully.
		</p>

		<form
			method="post"
			use:enhance={({ formData, cancel }) => {
				// Advisory only: the server sets the username once (UPDATE … WHERE username IS NULL).
				const name = String(formData.get('username') ?? '').trim().toLowerCase();
				if (!confirm(`Your username will be "${name}". You can't change it later. Continue?`)) cancel();
			}}
		>
			<label class="sr-only" for="username">Username</label>
			<input
				id="username"
				name="username"
				value={form?.username ?? ''}
				placeholder="username"
				autocomplete="off"
				autocapitalize="none"
				spellcheck="false"
				required
				aria-describedby="rules"
			/>
			<button class="button">Continue <span aria-hidden="true">→</span></button>
		</form>
		<p id="rules" class="rules">{data.rules}</p>
		{#if form?.message}<p class="error" role="alert">{form.message}</p>{/if}

		<p class="next">Next, a short guide puts Brian in your Obsidian vault and your AI apps.</p>
	</div>
</div>

<style>
	.perch {
		position: relative;
		width: 100%;
		max-width: 31rem;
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
		margin: 0.85rem 0 1.5rem;
		color: var(--muted);
	}

	form {
		display: flex;
		gap: 8px;
	}

	input {
		flex: 1;
		min-width: 0;
		font-size: 1.05rem;
	}

	.rules,
	.next {
		margin: 0.75rem 0 0;
		color: var(--muted);
		font-size: 0.85rem;
	}

	.warning {
		margin: 0 0 1.25rem;
		padding: 0.8rem 1rem;
		background: var(--facet-1);
		box-shadow: inset 3px 0 0 var(--red);
		font-size: 0.95rem;
	}

	.next {
		margin-top: 1.25rem;
	}

	.error {
		margin: 0.75rem 0 0;
		color: var(--red-shadow);
	}
</style>
