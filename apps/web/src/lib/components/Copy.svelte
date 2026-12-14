<script lang="ts">
	/** A line of text to copy: a URL, a command, or a prompt to paste into an agent. */
	let { text, label = 'copy', block = false }: { text: string; label?: string; block?: boolean } = $props();

	let copied = $state(false);

	async function copy() {
		await navigator.clipboard.writeText(text);
		copied = true;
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
		padding: 0.45rem 0.45rem 0.45rem 0.9rem;
		border: 1px solid var(--line);
		border-radius: 0.75rem;
		background: var(--bg);
	}

	code {
		overflow-x: auto;
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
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

	.button {
		flex-shrink: 0;
		padding: 0.3rem 0.8rem;
		font-size: 0.8rem;
	}
</style>
