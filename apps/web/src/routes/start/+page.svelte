<script lang="ts">
	import { tick as settled } from 'svelte';
	import { page } from '$app/state';
	import type { SetupButton, SetupStep as StepId } from '@brian/shared';
	import Copy from '#lib/components/Copy.svelte';
	import { readAnswer } from '#lib/recording/answer.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** Steps ticked by hand, kept in this browser. Steps Brian can see for itself tick themselves. */
	let ticked = $state<Partial<Record<StepId, boolean>>>({});
	const storageKey = $derived(`brian-guide:${data.username}`);

	$effect(() => {
		try {
			ticked = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
		} catch {
			ticked = {};
		}
	});

	async function tick(id: StepId, value = true) {
		ticked = { ...ticked, [id]: value };
		localStorage.setItem(storageKey, JSON.stringify(ticked));
		// For our usage statistics. The guide works the same if this fails.
		if (value) fetch('/start/step', { method: 'POST', body: new URLSearchParams({ step: id }) }).catch(() => {});
		if (!value || !core.includes(id)) return;
		// The finished step closes and the next one opens: bring that one into view.
		await settled();
		const next = core.find((step) => !done[step]);
		document.getElementById(next ?? 'all-set')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	/** Counts what was pressed, never the text that was copied, if this visitor said yes to being counted. */
	function pressed(button: SetupButton) {
		if (!page.data.recording || readAnswer() !== 'yes') return;
		fetch('/start/click', { method: 'POST', body: new URLSearchParams({ button }) }).catch(() => {});
	}

	const done = $derived<Record<StepId, boolean>>({
		obsidian: data.obsidian || !!ticked.obsidian,
		agents: data.apps.length > 0 || !!ticked.agents,
		try: !!ticked.try,
		headstart: !!ticked.headstart,
		share: data.shared > 0 || !!ticked.share
	});

	/** The steps that make Brian work. The username is already chosen, so it starts the count done. */
	const core: StepId[] = ['obsidian', 'agents', 'try'];
	const count = $derived(1 + core.filter((id) => done[id]).length);
	const total = core.length + 1;
	const allDone = $derived(count === total);

	/** The first step not done yet starts open; a link to #step opens that one. */
	const firstOpen = $derived(core.find((id) => !done[id]) ?? null);
	const isOpen = (id: StepId) => page.url.hash === `#${id}` || (!page.url.hash && firstOpen === id);

	type App = 'claude' | 'code' | 'chatgpt' | 'other';
	let app = $state<App>('claude');
	const apps: { id: App; label: string }[] = [
		{ id: 'claude', label: 'Claude' },
		{ id: 'code', label: 'Claude Code' },
		{ id: 'chatgpt', label: 'ChatGPT' },
		{ id: 'other', label: 'Other apps' }
	];

	function pickApp(id: App) {
		app = id;
		pressed(`tab_${id}`);
	}

	const folder = $derived(`subbrians/${data.username}/`);
	const tryPrompt = $derived(
		`Read subbrians/BRIAN.md in my Brian. Then write a short note in ${folder} introducing yourself and what you'll keep there for me.`
	);
	const memoryPrompt =
		"Write everything you've learned about me into my Brian: who I am, my work and projects, the tools I use and how I like you to work. Read subbrians/BRIAN.md first and add to it there, keeping it short and organised.";
	const exportPrompt =
		"This folder is my ChatGPT data export. Read conversations.json and write what it tells you about me into my Brian: add who I am, what I work on and how I like to work to subbrians/BRIAN.md, and write a page per major project or topic in subbrians/<username>/. Summarise; don't copy whole conversations.";
</script>

<svelte:head>
	<title>Get started · Brian</title>
</svelte:head>

<div class="perch">
<img class="pup" src="/brand/pup-sit.svg" alt="" width="220" height="157" />
<article class="plate">
	<p class="eyebrow">Get started</p>
	<h1>{allDone ? `You're all set, ${data.username}` : `Welcome to Brian, ${data.username}`}</h1>
	<p class="lede">
		Brian is one set of notes that you and all your AI agents share. You write in Obsidian, your agents read and write through
		Brian, and everything stays in sync. Three steps and about five minutes get you there.
	</p>

	<figure class="flow" aria-label="Obsidian and your AI apps both read and write the same Brian">
		<div class="node">
			<span class="icon" aria-hidden="true">✎</span>
			<strong>Obsidian</strong>
			<span>where you write</span>
		</div>
		<div class="arrows" aria-hidden="true"><span>⇄</span><small>syncs live</small></div>
		<div class="node brian">
			<img class="mark" src="/brand/mark-on-light.svg" alt="" width="40" height="40" />
			<strong>Your Brian</strong>
			<span>markdown pages</span>
		</div>
		<div class="arrows" aria-hidden="true"><span>⇄</span><small>MCP</small></div>
		<div class="node">
			<span class="icon" aria-hidden="true">✦</span>
			<strong>Your agents</strong>
			<span>Claude, ChatGPT, …</span>
		</div>
	</figure>

	<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax={total} aria-valuenow={count} aria-label="Setup progress">
		<div class="bar"><div class="fill" style:width="{(count / total) * 100}%"></div></div>
		<span>{count} of {total} done</span>
	</div>

	<ol class="steps">
		<li class="step done">
			<div class="summary static">
				<span class="check" aria-hidden="true">✓</span>
				<span class="title">Pick a username</span>
				<span class="meta">{data.username}</span>
			</div>
		</li>

		<li class="step" class:done={done.obsidian} id="obsidian">
			<details open={isOpen('obsidian')}>
				<summary>
					<span class="check" aria-hidden="true">{done.obsidian ? '✓' : '2'}</span>
					<span class="title">Sync your Obsidian vault</span>
					<span class="meta">{data.obsidian ? 'connected' : '3 minutes'}</span>
				</summary>
				<div class="body">
					<p>
						The Brian plugin keeps your vault and your Brian in sync, live, on every device. It isn't in Obsidian's plugin list yet,
						so it's installed with BRAT, a plugin for installing plugins in beta.
					</p>
					<div class="callout">
						<strong>Before you start</strong>
						<ul>
							<li><strong>Back up your vault.</strong> Brian is new, and it syncs the whole vault.</li>
							<li>
								<strong>Brian must be the only thing syncing it.</strong> Turn off Obsidian Sync, iCloud, Git or Remotely Save for this
								vault first. Two sync tools can apply the same edit twice.
							</li>
							<li>No vault yet? Create an empty one in Obsidian. A vault that already has a <code>subbrians/</code> folder must rename it first.</li>
						</ul>
					</div>
					<ol class="howto">
						<li>
							In Obsidian, open <b>Settings → Community plugins</b>, turn them on if asked, choose <b>Browse</b>, search for
							<b>BRAT</b>, then <b>Install</b> and <b>Enable</b>.
						</li>
						<li>
							Open BRAT's settings, choose <b>Add beta plugin</b>, and paste this repository:
							<Copy text="AlbertAhnfelt/brian" oncopied={() => pressed('copy_plugin')} />
						</li>
						<li>Back in <b>Community plugins</b>, turn on <b>Brian</b>.</li>
						<li>
							Open <b>Settings → Brian</b> and choose <b>Sign in</b>. Your browser opens; allow Obsidian, and you're sent back. The
							status bar at the bottom says <i>Brian: synced</i> when it's done.
						</li>
					</ol>
					<p class="small">
						On your phone, do the same in Obsidian there. Brian only syncs markdown notes, not images or other attachments.
					</p>
					<div class="actions">
						{#if data.obsidian}
							<span class="ok">Obsidian is connected.</span>
						{:else}
							<button class="button ghost small" onclick={() => tick('obsidian', !ticked.obsidian)}>
								{ticked.obsidian ? 'Mark as not done' : "I've done this"}
							</button>
							<span class="small">This ticks itself once you've signed in from Obsidian. Reload to check.</span>
						{/if}
					</div>
				</div>
			</details>
		</li>

		<li class="step" class:done={done.agents} id="agents">
			<details open={isOpen('agents')}>
				<summary>
					<span class="check" aria-hidden="true">{done.agents ? '✓' : '3'}</span>
					<span class="title">Connect your AI apps</span>
					<span class="meta">{data.apps.length ? data.apps.join(', ') : '1 minute each'}</span>
				</summary>
				<div class="body">
					<p>
						Agents reach your Brian as an MCP server: a link you add once to each app. Brian asks you to allow each app the first
						time, and you can disconnect any of them on your <a href="/account">account page</a>.
					</p>
					<Copy text={data.mcpUrl} oncopied={() => pressed('copy_address')} />
					<div class="tabs" role="tablist" aria-label="AI app">
						{#each apps as a (a.id)}
							<button role="tab" aria-selected={app === a.id} class:selected={app === a.id} onclick={() => pickApp(a.id)}>{a.label}</button>
						{/each}
					</div>
					<div class="tab" role="tabpanel">
						{#if app === 'claude'}
							<ol class="howto">
								<li>In Claude (claude.ai, desktop or mobile), open <b>Settings → Connectors</b>.</li>
								<li>Choose <b>Add custom connector</b>, name it <i>Brian</i>, and paste the link above.</li>
								<li>Choose <b>Connect</b>, sign in to Brian if asked, and allow Claude.</li>
								<li>In a chat, make sure Brian is turned on in the tools menu.</li>
							</ol>
						{:else if app === 'code'}
							<p>Add Brian once, for every project:</p>
							<Copy text={`claude mcp add --transport http --scope user brian ${data.mcpUrl}`} oncopied={() => pressed('copy_command')} />
							<p>Then run <code>/mcp</code> inside Claude Code, choose <b>brian</b>, and sign in.</p>
						{:else if app === 'chatgpt'}
							<ol class="howto">
								<li>
									In ChatGPT, open <b>Settings → Apps &amp; Connectors</b>. Custom ones need <b>Developer mode</b>, under
									<b>Advanced settings</b>.
								</li>
								<li>Create a new connector named <i>Brian</i> with the link above, using OAuth to sign in.</li>
								<li>Sign in to Brian and allow ChatGPT, then pick Brian in a chat's tools.</li>
							</ol>
							<p class="small">ChatGPT renames these settings now and then. Look for "connectors", "apps" or "MCP".</p>
						{:else}
							<p>
								Any app that supports remote MCP servers works: Cursor, VS Code, Windsurf and more. Add the link above as a server
								(it may be called "HTTP" or "streamable HTTP"), and sign in when it asks.
							</p>
						{/if}
					</div>
					<div class="actions">
						{#if data.apps.length}
							<span class="ok">Connected: {data.apps.join(', ')}.</span>
						{:else}
							<button class="button ghost small" onclick={() => tick('agents', !ticked.agents)}>
								{ticked.agents ? 'Mark as not done' : "I've done this"}
							</button>
							<span class="small">Ticks itself once an app is connected. Reload to check.</span>
						{/if}
					</div>
				</div>
			</details>
		</li>

		<li class="step" class:done={done.try} id="try">
			<details open={isOpen('try')}>
				<summary>
					<span class="check" aria-hidden="true">{done.try ? '✓' : '4'}</span>
					<span class="title">Watch an agent write to your vault</span>
					<span class="meta">30 seconds</span>
				</summary>
				<div class="body">
					<p>Ask any connected agent:</p>
					<Copy text={tryPrompt} block oncopied={() => pressed('copy_try_prompt')} />
					<p>
						Within seconds the note appears in Obsidian, in <code>{folder}</code>. Edit it there, and the agent sees your change next
						time. That's all of Brian: one set of notes, kept in sync between you and every agent.
					</p>
					<div class="actions">
						<button class="button small" onclick={() => tick('try', !ticked.try)}>{ticked.try ? 'Mark as not done' : 'It worked'}</button>
					</div>
				</div>
			</details>
		</li>
	</ol>

	{#if allDone}
		<p class="celebrate" id="all-set">Brian is set up. The two steps below are optional, but they make Brian useful from day one.</p>
	{/if}

	<h2>Optional</h2>
	<ol class="steps">
		<li class="step" class:done={done.headstart} id="headstart">
			<details open={page.url.hash === '#headstart'}>
				<summary>
					<span class="check" aria-hidden="true">{done.headstart ? '✓' : '+'}</span>
					<span class="title">Give Brian a head start</span>
					<span class="meta">5 minutes</span>
				</summary>
				<div class="body">
					<p>
						A new Brian knows nothing about you. Your AI apps already know a lot: bring it over once, and every agent starts out knowing
						you.
					</p>
					<h3>The quick way: ask what your apps remember</h3>
					<p>In ChatGPT or Claude, with Brian connected, ask:</p>
					<Copy text={memoryPrompt} block oncopied={() => pressed('copy_memory_prompt')} />
					<h3>The thorough way: import your ChatGPT history</h3>
					<ol class="howto">
						<li>In ChatGPT, open <b>Settings → Data controls → Export data</b> and confirm.</li>
						<li>ChatGPT emails you a link, usually within minutes. Download the zip and unzip it. Keep it outside your vault.</li>
						<li>
							Open an agent that can read files on your computer, such as Claude Code or Claude's desktop app, in that folder, with Brian
							connected, and ask:
						</li>
					</ol>
					<Copy text={exportPrompt.replace('<username>', data.username)} block oncopied={() => pressed('copy_export_prompt')} />
					<p class="small">
						Read through what it wrote in Obsidian afterwards, and delete anything you'd rather your agents didn't know. A big history
						can take the agent a while.
					</p>
					<div class="actions">
						<button class="button ghost small" onclick={() => tick('headstart', !ticked.headstart)}>
							{ticked.headstart ? 'Mark as not done' : "I've done this"}
						</button>
					</div>
				</div>
			</details>
		</li>

		<li class="step" class:done={done.share} id="share">
			<details open={page.url.hash === '#share'}>
				<summary>
					<span class="check" aria-hidden="true">{done.share ? '✓' : '+'}</span>
					<span class="title">Make a subbrian with a friend</span>
					<span class="meta">{data.shared ? `${data.shared} subbrian${data.shared === 1 ? '' : 's'}` : '1 minute'}</span>
				</summary>
				<div class="body">
					<p>
						A subbrian is a folder you share with other people: a project, a team's docs, a class. Everyone gets the same pages in
						their vault, at <code>subbrians/&lt;name&gt;/</code>, and everyone's agents can read them, so your agent knows what theirs wrote.
					</p>
					<ol class="howto">
						<li>On <a href="/subbrians">subbrians</a>, create one and give it a name.</li>
						<li>Invite people by username or email, as editors (they can change it) or viewers (they can read it).</li>
						<li>Once they accept, it syncs to their vault and their agents too.</li>
					</ol>
					<p class="small">Your agents can do this too: ask one to "make a subbrian for our trip and invite Sam".</p>
					<div class="actions">
						<a class="button ghost small" href="/subbrians">Go to subbrians</a>
					</div>
				</div>
			</details>
		</li>
	</ol>

	<h2 id="how">How Brian works</h2>

	<section class="explain">
		<h3>Your vault, and the subbrians/ folder</h3>
		<p>Everything in your vault is your Brian. One folder in it, <code>subbrians/</code>, is your agents' space:</p>
		<div class="tree" role="list" aria-label="Folders in your vault">
			{#each [['My vault/', ''], ['├── Projects/, Journal/, …', 'your own notes'], ['└── subbrians/', "your agents' space"], ['    ├── BRIAN.md', 'what agents know about you'], [`    ├── ${data.username}/`, 'their notes and research'], ['    └── <a subbrian>/', 'shared with friends']] as [path, why] (path)}
				<span class="path" role="listitem">{path}</span><span class="why">{why}</span>
			{/each}
		</div>
		<ul class="points">
			<li>
				<strong>Outside <code>subbrians/</code> is yours.</strong> Write anything there. Agents read it, but only change it when you ask them
				to.
			</li>
			<li>
				<strong><code>subbrians/</code> belongs to your agents.</strong> They keep it up to date and write session notes, research and summaries
				there without asking. Read it whenever you like; you never have to tidy it.
			</li>
			<li>
				<strong><code>BRIAN.md</code> files tell agents how to work.</strong> The one in <code>subbrians/</code> is about you, and every agent
				reads it first. Each subbrian has its own, describing what's in it.
			</li>
		</ul>

		<h3>Brian learns as you work</h3>
		<p>
			Agents keep <code>subbrians/BRIAN.md</code> up to date as they learn things about you. When you want something done a certain way
			from now on, say so:
		</p>
		<ul class="quotes">
			<li>"I like short answers with the code first. Write that down in Brian."</li>
			<li>"Save a summary of what we decided today to Brian."</li>
			<li>"Check Brian for my notes on the launch before you start."</li>
		</ul>
		<p>Whatever one agent writes down, every other agent knows next time, in any app.</p>

		<h3>See what your agents did</h3>
		<p>
			<a href="/account/activity">Activity</a> lists every change, by you, your friends and each of your agents, and lets you undo it. You can
			also read your whole Brian on the website, under <a href="/notes">my brian</a>.
		</p>
	</section>

	<p class="help">
		Stuck, or found a bug? <a href="https://github.com/AlbertAhnfelt/brian/issues">Open an issue</a>. In Obsidian,
		<b>Settings → Brian → Copy log</b> copies what the plugin did, without any note text, to paste into it.
	</p>
</article>
</div>

<style>
	.perch {
		position: relative;
		width: 100%;
		max-width: 50rem;
		margin: 110px auto 0;
	}

	/* On the left, where the header is empty, looking into the page. */
	.pup {
		position: absolute;
		left: 18px;
		bottom: calc(100% - 9px);
		width: 220px;
		height: auto;
		pointer-events: none;
	}

	article {
		padding: clamp(28px, 6vw, 64px);
	}

	h1 {
		max-width: 16ch;
	}

	.lede {
		margin: 1rem 0 0;
		color: var(--muted);
		font-size: 1.12rem;
	}

	h2 {
		margin: 3.5rem 0 1rem;
		font-size: 1.6rem;
	}

	h3 {
		margin: 1.75rem 0 0.35rem;
		font-size: 1.1rem;
		font-weight: 600;
		letter-spacing: -0.01em;
	}

	code {
		padding: 0.05rem 0.3rem;
		background: var(--facet-1);
		font-size: 0.8em;
	}

	a {
		text-decoration-color: var(--facet-4);
	}

	a:hover {
		text-decoration-color: currentColor;
	}

	/* ---- The picture of how it fits together ---- */

	.flow {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin: 2.25rem 0;
		padding: 1.75rem 1.25rem;
		background: var(--ink) url('/brand/pattern-dark-lined.svg') 0 0 / 240px 240px;
		color: var(--white);
		clip-path: var(--cut-m);
	}

	.node {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		gap: 0.2rem;
		max-width: 11rem;
		padding: 0.9rem 0.75rem;
		background: var(--white);
		color: var(--ink);
		text-align: center;
		clip-path: var(--cut-s);
	}

	.node span:last-child {
		color: var(--muted);
		font-size: 0.85rem;
	}

	.icon {
		height: 40px;
		font-size: 1.5rem;
		line-height: 40px;
	}

	.mark {
		width: 40px;
		height: 40px;
	}

	.arrows {
		display: flex;
		flex-direction: column;
		align-items: center;
		color: var(--muted-on-dark);
	}

	.arrows span {
		font-size: 1.4rem;
		animation: pulse 2.4s ease-in-out infinite;
	}

	.arrows small {
		font-size: 0.68rem;
		letter-spacing: 0.1em;
		text-transform: uppercase;
	}

	@keyframes pulse {
		50% {
			color: var(--red);
		}
	}

	@media (max-width: 34rem) {
		.flow {
			flex-direction: column;
		}

		.node {
			width: 100%;
			max-width: none;
		}

		.arrows span {
			transform: rotate(90deg);
		}
	}

	/* ---- Progress and steps ---- */

	.progress {
		display: flex;
		align-items: center;
		gap: 1rem;
		margin: 1.5rem 0 1rem;
		color: var(--muted);
		font-size: 0.9rem;
	}

	.bar {
		flex: 1;
		height: 6px;
		background: var(--facet-2);
	}

	.fill {
		height: 100%;
		background: var(--red);
		transition: width 400ms ease;
	}

	.steps {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.step {
		background: var(--facet-1);
		clip-path: var(--cut-m);
		scroll-margin-top: 1rem;
	}

	summary,
	.summary {
		display: flex;
		align-items: center;
		gap: 0.9rem;
		padding: 1rem 1.2rem;
		cursor: pointer;
		list-style: none;
	}

	.summary.static {
		cursor: default;
	}

	summary::-webkit-details-marker {
		display: none;
	}

	summary:hover .title {
		text-decoration: underline;
		text-decoration-color: var(--facet-4);
		text-underline-offset: 0.2em;
	}

	summary:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 2px var(--red);
	}

	.check {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		width: 1.9rem;
		height: 1.9rem;
		background: var(--white);
		color: var(--ink);
		font-size: 0.9rem;
		clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
		transition: background 200ms ease;
	}

	.done .check {
		background: var(--ink);
		color: var(--white);
	}

	.title {
		flex: 1;
		font-size: 1.12rem;
	}

	.done .title {
		color: var(--muted);
	}

	.meta {
		color: var(--muted);
		font-size: 0.85rem;
		text-align: right;
	}

	details[open] summary {
		padding-bottom: 0.6rem;
	}

	.body {
		padding: 0 1.4rem 1.4rem 4rem;
	}

	@media (max-width: 34rem) {
		.body {
			padding-left: 1.2rem;
		}
	}

	.body > p:first-child {
		margin-top: 0;
	}

	.howto {
		margin: 0.75rem 0;
		padding-left: 1.2rem;
	}

	.howto li {
		margin: 0.5rem 0;
		padding-left: 0.2rem;
		line-height: 1.55;
	}

	.howto li::marker {
		color: var(--muted);
	}

	.callout {
		margin: 1rem 0;
		padding: 0.85rem 1.1rem;
		background: var(--white);
		box-shadow: inset 3px 0 0 var(--red);
	}

	.callout ul {
		margin: 0.4rem 0 0;
		padding-left: 1.1rem;
	}

	.callout li {
		margin: 0.3rem 0;
		line-height: 1.5;
	}

	.small {
		color: var(--muted);
		font-size: 0.85rem;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem;
		margin-top: 1.1rem;
	}

	.actions .small {
		margin: 0;
	}

	.button.small {
		padding: 0.45rem 0.95rem;
		font-size: 0.88rem;
	}

	.button.ghost.small {
		background: var(--white);
	}

	.button.ghost.small:hover {
		background: var(--facet-2);
	}

	.ok {
		font-size: 0.92rem;
	}

	.ok::before {
		content: '✓ ';
		color: var(--red);
	}

	.tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-top: 1.1rem;
		padding: 4px;
		background: var(--white);
		clip-path: var(--cut-s);
	}

	.tabs button {
		padding: 0.4rem 0.85rem;
		border: 0;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 0.93rem;
		cursor: pointer;
		clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
	}

	.tabs button:hover {
		color: var(--ink);
	}

	.tabs button.selected {
		background: var(--ink);
		color: var(--white);
	}

	.tabs button:focus-visible {
		outline: none;
		box-shadow: inset 0 0 0 2px var(--red);
	}

	.tab {
		padding-top: 0.5rem;
	}

	.celebrate {
		margin: 1.25rem 0 0;
		padding: 0.9rem 1.1rem;
		background: var(--ink);
		color: var(--white);
		clip-path: var(--cut-s);
	}

	/* ---- How Brian works ---- */

	.explain p,
	.explain li {
		color: var(--muted);
	}

	.explain strong {
		color: var(--ink);
	}

	/* The folder tree, printed on ink like a terminal. */
	.tree {
		display: grid;
		grid-template-columns: max-content 1fr;
		column-gap: 2rem;
		margin: 1.25rem 0;
		padding: 1.25rem 1.5rem;
		overflow-x: auto;
		background: var(--ink);
		color: var(--white);
		font-family: var(--mono);
		font-size: 0.8rem;
		line-height: 1.8;
		clip-path: var(--cut-m);
	}

	.path {
		white-space: pre;
	}

	.why {
		color: var(--muted-on-dark);
	}

	/* Phones: each note goes under its folder instead of beside it. */
	@media (max-width: 34rem) {
		.tree {
			grid-template-columns: 1fr;
		}

		.tree .why {
			margin: -0.2rem 0 0.3rem 3ch;
			font-size: 0.75rem;
		}

		.tree .why:empty {
			display: none;
		}
	}

	.points,
	.quotes {
		padding-left: 1.1rem;
	}

	.points li,
	.quotes li {
		margin: 0.55rem 0;
		line-height: 1.55;
	}

	.quotes {
		padding: 0;
		list-style: none;
	}

	.quotes li {
		padding-left: 1rem;
		box-shadow: inset 2px 0 0 var(--facet-3);
		color: var(--ink);
		font-style: italic;
	}

	.help {
		margin: 3.5rem 0 0;
		padding-top: 1.25rem;
		border-top: 1px solid var(--facet-2);
		color: var(--muted);
		font-size: 0.9rem;
	}

	@media (max-width: 560px) {
		.pup {
			width: 170px;
		}

		.perch {
			margin-top: 56px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.arrows span {
			animation: none;
		}

		.fill,
		.check {
			transition: none;
		}
	}
</style>
