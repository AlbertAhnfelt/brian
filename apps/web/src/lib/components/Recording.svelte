<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { isFilmed, isPublic, readAnswer, refusedByBrowser, saveAnswer, saveVisit, type Answer } from '#lib/recording/answer.ts';
	import type { Recorder } from '#lib/recording/recorder.ts';

	/**
	 * Asks visitors of the public pages whether we may record how they use them, and does it after a yes.
	 * Until then nothing of PostHog is loaded, and nothing is stored or sent. Not answering is a no.
	 * `open` shows the question again, for changing the answer, and closing it goes back to `changeLink`.
	 */
	let { open = $bindable(), landing, changeLink }: { open: boolean; landing: boolean; changeLink?: HTMLElement } = $props();

	const settings = $derived(page.data.recording);
	const route = $derived(page.error ? null : page.route.id);
	const landed = page.route.id;

	/** What is stored is only known in the browser, so nothing happens before that. */
	let ready = $state(false);
	let refused = $state(false);
	let answer = $state<Answer | null>(null);

	onMount(() => {
		refused = refusedByBrowser();
		answer = readAnswer();
		open = !answer && !page.data.user && isPublic(route);
		ready = true;
	});

	onNavigate(({ to }) => {
		// Before the next page shows.
		if (!isFilmed(to?.route.id)) recorder?.at(null);
		// Moving on without answering is a no too, except to read what the question is about.
		if (to?.route.id !== '/(legal)/privacy') open = false;
	});

	let recorder = $state.raw<Recorder>();
	let signedIn = $state(false);
	/** While the person is in another tab or window, and until we know again that nobody is signed in. */
	let unsure = $state(false);
	const key = $derived(signedIn ? null : settings?.key);
	const on = $derived(answer === 'yes' && !!key && isPublic(route));

	$effect(() => {
		if (!ready || !answer) return;
		if (!on) return saveVisit(null);
		let stopped = false;
		(async () => {
			await check();
			if (stopped || signedIn) return;
			const { start } = await import('#lib/recording/recorder.ts');
			if (!stopped) recorder = start({ ...settings!, key: key! }, landed);
		})();
		return () => {
			stopped = true;
			recorder?.stop();
			recorder = undefined;
		};
	});

	$effect(() => recorder?.at(!unsure && isPublic(route) ? route : null));

	/**
	 * This page can be older than a sign-in: from the browser's cache (the back button), or because they
	 * signed in in another tab. So our server is asked before filming. No clear answer counts as signed in.
	 */
	async function check() {
		signedIn = await fetch('/signed-in')
			.then((r) => r.json() as Promise<boolean>)
			.catch(() => true);
	}

	async function returned() {
		if (!unsure || document.visibilityState === 'hidden' || !document.hasFocus()) return;
		if (recorder) await check();
		unsure = false;
	}

	async function choose(chosen: Answer) {
		answer = chosen;
		saveAnswer(chosen);
		await close();
	}

	async function close() {
		open = false;
		await tick();
		changeLink?.focus({ preventScroll: true });
	}

	let box = $state<HTMLElement>();
	/** For the link that opens the question. */
	export async function ask() {
		open = true;
		await tick();
		box?.focus({ preventScroll: true });
		box?.scrollIntoView({ block: 'nearest' });
	}
</script>

<!-- Another tab may have changed the answer. -->
<svelte:window onstorage={() => (answer = readAnswer())} onblur={() => (unsure = true)} onfocus={returned} />
<svelte:document onvisibilitychange={() => (document.visibilityState === 'hidden' ? (unsure = true) : returned())} />

{#if open}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<section class="plate" class:landing aria-labelledby="recording-question" tabindex="-1" bind:this={box} onkeydown={(e) => e.key === 'Escape' && (answer ? close() : choose('no'))}>
		{#if refused}
			<h2 id="recording-question">We don't record you</h2>
			<p>Your browser asks websites not to (Global Privacy Control), so we never do. <a href="/privacy#recording">More</a></p>
			<div class="answers"><button class="button" onclick={close}>Close</button></div>
		{:else}
			<h2 id="recording-question">May we record how you use our public pages?</h2>
			<p>
				A film of how you move, click and scroll shows us what's unclear. What you type is hidden. PostHog keeps it for us, in the EU.
				<a href="/privacy#recording">More</a>
			</p>
			<div class="answers">
				<button class="button" onclick={() => choose('yes')}>Yes</button>
				<button class="button" onclick={() => choose('no')}>No</button>
				{#if answer}<span>Your answer now: {answer}</span>{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	/* After the page's content, above the footer, where it can't cover anything. */
	section {
		width: calc(100% - 2 * var(--gutter));
		max-width: 26rem;
		margin: 0 auto 32px;
		padding: 16px 20px 18px;
		clip-path: var(--cut-m);
		font-size: 15px;
	}

	/* On the front page, on the strip at the bottom where the pup walks: nothing else is there. */
	.landing {
		position: absolute;
		right: 24px;
		bottom: 24px;
		z-index: 2;
		margin: 0;
	}

	@media (max-width: 560px) {
		/* Hangs from the top of the strip: larger text makes the page longer, and never covers the buttons. */
		.landing {
			top: calc(100% - 208px);
			right: 12px;
			bottom: auto;
			left: 12px;
			width: auto;
			max-width: none;
		}
	}

	section:focus {
		outline: none;
		scroll-margin: 24px;
	}

	h2 {
		margin: 0;
		font-size: 1.12rem;
		letter-spacing: -0.01em;
		line-height: 1.25;
	}

	p {
		margin: 6px 0 12px;
		color: var(--muted);
		line-height: 1.4;
	}

	a {
		color: var(--ink);
	}

	.answers {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.button {
		min-width: 5.5rem;
	}

	span {
		margin-left: 6px;
		color: var(--muted);
	}
</style>
