<script lang="ts">
	import { page } from '$app/state';

	const README = 'https://github.com/AlbertAhnfelt/brian#readme';
	const signedIn = $derived(!!page.data.user);
</script>

<svelte:head>
	<title>Brian · One memory for every agent</title>
	<meta name="description" content="Brian is one memory for every agent: a second brain that Claude, ChatGPT and your Obsidian vault share." />
</svelte:head>

<div class="scene">
	<section>
		<div class="plate">
			<h1>One memory<br />for every agent.</h1>
			<div class="actions">
				{#if signedIn}
					<a class="cta" href="/notes">Open your Brian <span aria-hidden="true">→</span></a>
				{:else}
					<a class="cta" href="/login">Get your Brian <span aria-hidden="true">→</span></a>
				{/if}
				<a class="chip" href={README}>How it works</a>
			</div>
		</div>
	</section>

	<div class="ground" aria-hidden="true"></div>
	<div class="stroll" aria-hidden="true">
		<div class="pup"><div class="pose stride"></div><div class="pose still"></div></div>
	</div>
</div>

<style>
	/* Everything below the header, down to the bottom of the window. The pup walks off the edges. */
	.scene {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		overflow: hidden;
		font-variation-settings: 'opsz' 24;
	}

	section {
		position: relative;
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		padding: 0 20px 220px;
		text-align: center;
	}

	.plate {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 30px;
		padding: clamp(32px, 5vw, 56px) clamp(28px, 6vw, 72px);
	}

	h1 {
		margin: 0;
		font-size: clamp(44px, 7vw, 96px);
		line-height: 1.02;
		font-weight: 400;
		letter-spacing: -0.025em;
		font-variation-settings: 'opsz' 72;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 12px;
	}

	.actions a {
		padding: 15px 28px;
		font-size: 19px;
		letter-spacing: -0.01em;
	}

	.cta {
		display: inline-flex;
		align-items: center;
		gap: 12px;
		background: var(--ink);
		color: var(--white);
		text-decoration: none;
		box-shadow: inset 0 0 0 1.5px var(--white);
		clip-path: var(--cut-m);
		transition: transform 0.15s;
	}

	.cta:hover {
		color: var(--white);
		transform: translateY(-1px);
	}

	.cta:focus-visible {
		outline: none;
		box-shadow:
			inset 0 0 0 1.5px var(--white),
			inset 0 0 0 3.5px var(--red);
	}

	/* The ground the pup walks on. */
	.ground {
		position: absolute;
		right: 0;
		bottom: 64px;
		left: 0;
		height: 1px;
		background: rgba(255, 255, 255, 0.12);
	}

	/* The glitch walk: two snap strides, a 3 px hop, a stop to stand at about a third of the way, a twitch every 2.7 s. */
	.stroll {
		position: absolute;
		bottom: 57px;
		animation: stroll 22s linear infinite;
	}

	@keyframes stroll {
		0% {
			left: -240px;
		}
		38% {
			left: 36%;
		}
		52% {
			left: 36%;
		}
		100% {
			left: 100%;
		}
	}

	.pup {
		position: relative;
		width: 240px;
		height: 172px;
		animation: glitch 2.7s step-end infinite;
	}

	.pose {
		position: absolute;
		inset: 0;
		background-image: url('/brand/pup-glitch-sprite.svg');
		background-size: 720px 172px;
		background-repeat: no-repeat;
	}

	.stride {
		animation:
			stride 0.56s step-end infinite,
			showwalk 22s step-end infinite;
	}

	.still {
		background-position: -480px 0;
		opacity: 0;
		animation: showstand 22s step-end infinite;
	}

	@keyframes stride {
		0% {
			background-position: 0 0;
			transform: translateY(0);
		}
		50% {
			background-position: -240px 0;
			transform: translateY(-3px);
		}
	}

	@keyframes showwalk {
		0% {
			opacity: 1;
		}
		38% {
			opacity: 0;
		}
		52% {
			opacity: 1;
		}
	}

	@keyframes showstand {
		0% {
			opacity: 0;
		}
		38% {
			opacity: 1;
		}
		52% {
			opacity: 0;
		}
	}

	@keyframes glitch {
		0% {
			transform: none;
		}
		88% {
			transform: translateX(4px);
		}
		90% {
			transform: translateX(-3px);
		}
		92% {
			transform: none;
		}
	}

	/* Reduced motion: the pup stands still in the middle. */
	@media (prefers-reduced-motion: reduce) {
		.stroll,
		.pup,
		.stride,
		.still {
			animation: none;
		}

		.stroll {
			left: 50%;
			transform: translateX(-50%);
		}

		.stride {
			opacity: 0;
		}

		.still {
			opacity: 1;
		}
	}

	@media (max-width: 560px) {
		section {
			padding-bottom: 200px;
		}

		.actions a {
			padding: 13px 22px;
			font-size: 17px;
		}
	}
</style>
