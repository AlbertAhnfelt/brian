<script lang="ts">
	/** A line of text to copy: a URL, a command, or a prompt to paste into an agent. */
	let { text, label = 'copy', block = false, oncopied }: { text: string; label?: string; block?: boolean; oncopied?: () => void } = $props();

	let copied = $state(false);

	async function copy() {
		await navigator.clipboard.writeText(text);
		copied = true;
		oncopied?.();
		setTimeout(() => (copied = false), 1500);
	}
</script>

<div class="copy" class:block>
	<code>{text}</code>
	<button type="button" class="button ghost" onclick={copy}>{copied ? 'copied' : label}</button>
</div>

<style>
	.copy {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		margin: 0.75rem 0;
		padding: 0.4rem 0.4rem 0.4rem 0.9rem;
		background: var(--white);
		box-shadow: inset 0 0 0 1px var(--facet-2);
		color: var(--ink);
		clip-path: var(--cut-s);
	}

	code {
		overflow-x: auto;
		font-family: var(--mono);
		font-size: 0.8rem;
		white-space: nowrap;
	}

	/* Prompts are sentences: they wrap, and the button sits at the top. */
	.block {
		align-items: flex-start;
	}

	.block code {
		padding: 0.3rem 0;
		font-family: inherit;
		font-size: 0.95rem;
		font-style: italic;
		line-height: 1.5;
		white-space: normal;
	}

	/* An ink button on the white strip, so it reads as the thing to press. */
	.button {
		flex-shrink: 0;
		min-width: 4.6rem;
		padding: 0.36rem 0.8rem;
		background: var(--ink);
		color: var(--white);
		font-size: 0.8rem;
	}

	.button:hover {
		background: var(--ink);
	}
</style>
