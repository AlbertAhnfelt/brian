<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ReaderHit, ReaderListing } from '@brian/shared';
	import { page as route } from '$app/state';
	import { displayName, readerHref, snippetParts } from '#lib/reader.ts';
	import Tree from './Tree.svelte';

	interface Props {
		base: string;
		/** What the root is called: the username, or the brian's name. */
		rootName: string;
		tree: Record<string, ReaderListing>;
		folder: string;
		page: {
			path: string;
			updatedAt: number;
			html: string;
			properties: [string, string][];
			titled: boolean;
		} | null;
		q: string;
		hits: ReaderHit[] | null;
		/** Shown above the page: joining a public brian, say. */
		banner?: Snippet;
		/** Shown under the page, in small print: what joining means, say. */
		about?: Snippet;
	}

	let { base, rootName, tree, folder, page, q, hits, banner, about }: Props = $props();

	/** On a phone the tree folds away; it opens with this. */
	let showTree = $state(false);

	const current = $derived(page?.path ?? folder);
	const crumbs = $derived.by(() => {
		const parts = current.split('/').filter(Boolean);
		return parts.map((part, i) => ({
			name: i === parts.length - 1 ? displayName(part) : part,
			href: readerHref(base, parts.slice(0, i + 1).join('/'))
		}));
	});
	const here = $derived(tree[folder] ?? { folders: [], files: [] });
	const updated = $derived(
		page && new Date(page.updatedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
	);

	// A new page closes the tree on a phone.
	$effect(() => {
		void current;
		showTree = false;
	});
</script>

<div class="reader">
	<aside class="plate">
		<div class="top">
			<a class="root" href={base}>{rootName}</a>
			<button class="toggle button ghost" aria-expanded={showTree} onclick={() => (showTree = !showTree)}>
				{showTree ? 'Hide folders' : 'Folders'}
			</button>
		</div>
		<form method="get" action={route.url.pathname} role="search">
			<input type="search" name="q" value={q} placeholder="Search" aria-label="Search pages" maxlength="200" />
		</form>
		<nav class="tree" class:open={showTree} aria-label="Folders and pages">
			<Tree {tree} prefix="" {base} {current} />
		</nav>
	</aside>

	<section class="plate">
		{@render banner?.()}

		<nav class="crumbs" aria-label="Where you are">
			<a href={base}>{rootName}</a>
			{#each crumbs as crumb, i (crumb.href)}
				<span aria-hidden="true">/</span>
				{#if i === crumbs.length - 1 && !hits}<span aria-current="page">{crumb.name}</span>{:else}<a href={crumb.href}>{crumb.name}</a>{/if}
			{/each}
		</nav>

		{#if hits}
			<div class="results">
				<div class="results-head">
					<h1>“{q}”</h1>
					<a href={route.url.pathname}>close</a>
				</div>
				{#if hits.length}
					<ol>
						{#each hits as hit (hit.path)}
							<li>
								<a href={readerHref(base, hit.path)}>{displayName(hit.path)}</a>
								<span class="where">{hit.path}</span>
								<p>
									{#each snippetParts(hit.snippet) as part, i (i)}{#if part.match}<mark>{part.text}</mark>{:else}{part.text}{/if}{/each}
								</p>
							</li>
						{/each}
					</ol>
				{:else}
					<p class="muted">No pages match.</p>
				{/if}
			</div>
		{:else if page}
			<article>
				{#if !page.titled}<h1 class="title">{displayName(page.path)}</h1>{/if}
				{#if page.properties.length}
					<dl class="properties">
						{#each page.properties as [key, value], i (i)}
							<dt>{key}</dt>
							<dd>{value || '—'}</dd>
						{/each}
					</dl>
				{/if}
				<!-- Rendered on the server from markdown with raw HTML turned off: see lib/server/markdown.ts. -->
				<div class="prose">{@html page.html}</div>
				<p class="updated">Updated {updated}</p>
			</article>
		{:else}
			<h1 class="title">{folder ? displayName(folder) : rootName}</h1>
			{#if here.folders.length || here.files.length}
				<ul class="index">
					{#each here.folders as sub (sub)}
						<li><a href={readerHref(base, sub)}><span class="kind" aria-hidden="true">▸</span>{displayName(sub)}</a></li>
					{/each}
					{#each here.files as file (file)}
						<li><a href={readerHref(base, file)}><span class="kind" aria-hidden="true">·</span>{displayName(file)}</a></li>
					{/each}
				</ul>
			{:else}
				<div class="empty">
					<div class="nap" aria-hidden="true"><img src="/brand/pup-sleep.svg" alt="" width="240" height="172" /></div>
					<p class="muted">Nothing here yet.</p>
				</div>
			{/if}
		{/if}

		{@render about?.()}
	</section>
</div>

<style>
	.reader {
		display: grid;
		grid-template-columns: 17rem minmax(0, 1fr);
		gap: 12px;
		align-items: start;
	}

	aside {
		position: sticky;
		top: 16px;
		max-height: calc(100vh - 32px);
		padding: 22px 18px 24px;
		overflow-y: auto;
		scrollbar-width: thin;
		scrollbar-color: var(--facet-3) transparent;
	}

	.top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-bottom: 0.9rem;
		padding: 0 0.3rem;
	}

	.root {
		font-size: 1.3rem;
		letter-spacing: -0.02em;
		text-decoration: none;
		overflow-wrap: anywhere;
	}

	.root:hover {
		text-decoration: underline;
		text-decoration-color: var(--facet-4);
	}

	.toggle {
		display: none;
		padding: 0.35rem 0.8rem;
		font-size: 0.85rem;
	}

	input[type='search'] {
		width: 100%;
		margin-bottom: 1rem;
		padding-left: 2.1rem;
		background: var(--facet-1) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='6.5' cy='6.5' r='4.75' fill='none' stroke='%236B707A' stroke-width='1.5'/%3E%3Cpath d='M10 10l4 4' stroke='%236B707A' stroke-width='1.5' stroke-linecap='round'/%3E%3C/svg%3E") 0.75rem 50% / 14px no-repeat;
	}

	input[type='search']:focus {
		background-color: var(--white);
	}

	section {
		min-width: 0;
		min-height: 60vh;
		padding: clamp(24px, 5vw, 56px) clamp(22px, 6vw, 72px) clamp(32px, 5vw, 64px);
	}

	.crumbs {
		display: flex;
		flex-wrap: wrap;
		gap: 0.45rem;
		margin-bottom: 2.25rem;
		color: var(--facet-4);
		font-size: 0.88rem;
	}

	.crumbs a {
		color: var(--muted);
		text-decoration: none;
	}

	.crumbs a:hover,
	.crumbs [aria-current] {
		color: var(--ink);
	}

	.title,
	.results h1 {
		margin-bottom: 1.5rem;
		font-size: clamp(2.1rem, 4vw, 2.9rem);
		overflow-wrap: anywhere;
	}

	article,
	.results {
		max-width: 42rem;
	}

	.properties {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.35rem 1.5rem;
		margin: 0 0 2rem;
		padding: 1rem 1.2rem;
		background: var(--facet-1);
		font-size: 0.92rem;
		clip-path: var(--cut-s);
	}

	.properties dt {
		color: var(--muted);
	}

	.properties dd {
		margin: 0;
		overflow-wrap: anywhere;
	}

	.updated,
	.muted,
	.where {
		color: var(--muted);
	}

	.updated {
		margin: 3.5rem 0 0;
		padding-top: 1rem;
		border-top: 1px solid var(--facet-2);
		font-size: 0.85rem;
	}

	.index {
		margin: 0;
		padding: 0;
		list-style: none;
		max-width: 42rem;
	}

	.index a {
		display: flex;
		align-items: baseline;
		gap: 0.75rem;
		padding: 0.7rem 0.25rem;
		border-bottom: 1px solid var(--facet-2);
		font-size: 1.08rem;
		text-decoration: none;
		transition: padding 0.15s, background 0.15s;
	}

	.index a:hover {
		padding-left: 0.6rem;
		background: var(--facet-1);
	}

	.kind {
		width: 0.8rem;
		color: var(--muted);
	}

	/* An empty folder: the pup takes a nap. */
	.empty {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.75rem;
	}

	.nap {
		width: min(100%, 22rem);
		padding: 18px 12px 0;
		background: var(--ink) url('/brand/pattern-dark-lined.svg') 0 0 / 240px 240px;
		clip-path: var(--cut-m);
	}

	.nap img {
		display: block;
		width: 240px;
		max-width: 100%;
		height: auto;
		margin: 0 auto;
	}

	.results-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
	}

	.results-head a {
		color: var(--muted);
		font-size: 0.9rem;
	}

	.results ol {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.results li {
		padding: 1rem 0;
		border-bottom: 1px solid var(--facet-2);
	}

	.results li > a {
		font-size: 1.15rem;
		text-decoration-color: var(--facet-4);
	}

	.where {
		display: block;
		margin-top: 0.15rem;
		font-family: var(--mono);
		font-size: 0.72rem;
	}

	.results p {
		margin: 0.45rem 0 0;
		font-size: 0.95rem;
	}

	mark,
	.prose :global(mark) {
		padding: 0 0.1em;
		background: rgb(232 53 46 / 0.14);
		color: inherit;
	}

	/* The page itself. */
	.prose {
		font-size: 1.1rem;
		line-height: 1.7;
		overflow-wrap: break-word;
	}

	.prose :global(:is(h1, h2, h3, h4, h5, h6)) {
		margin: 2.4rem 0 0.7rem;
		font-weight: 400;
		letter-spacing: -0.02em;
		line-height: 1.2;
		scroll-margin-top: 1rem;
	}

	.prose :global(> :first-child) {
		margin-top: 0;
	}

	.prose :global(h1) {
		font-size: clamp(2.1rem, 4vw, 2.9rem);
		letter-spacing: -0.025em;
	}

	.prose :global(h2) {
		font-size: 1.65rem;
	}

	.prose :global(h3) {
		font-size: 1.3rem;
	}

	.prose :global(:is(h4, h5, h6)) {
		font-size: 1.08rem;
		font-weight: 600;
		letter-spacing: 0;
	}

	.prose :global(p),
	.prose :global(ul),
	.prose :global(ol) {
		margin: 0 0 1.1rem;
	}

	.prose :global(ul),
	.prose :global(ol) {
		padding-left: 1.4rem;
	}

	.prose :global(li) {
		margin: 0.2rem 0;
	}

	.prose :global(li::marker) {
		color: var(--muted);
	}

	.prose :global(li > ul),
	.prose :global(li > ol) {
		margin-bottom: 0;
	}

	.prose :global(li.task) {
		list-style: none;
		margin-left: -1.4rem;
	}

	.prose :global(li.task input) {
		margin: 0 0.5rem 0 0;
		accent-color: var(--ink);
		vertical-align: -0.1rem;
	}

	.prose :global(a) {
		text-decoration-color: var(--facet-4);
		text-underline-offset: 0.18em;
	}

	.prose :global(a:hover) {
		text-decoration-color: currentColor;
	}

	.prose :global(a.internal) {
		text-decoration-color: rgb(232 53 46 / 0.55);
		text-decoration-thickness: 1.5px;
	}

	.prose :global(a.internal:hover) {
		text-decoration-color: var(--red);
	}

	.prose :global(a.embed) {
		display: block;
		margin: 0.6rem 0;
		padding: 0.7rem 1rem;
		background: var(--facet-1);
		text-decoration: none;
		clip-path: var(--cut-s);
	}

	.prose :global(.missing) {
		color: var(--muted);
		text-decoration: underline dotted;
		cursor: help;
	}

	.prose :global(.tag) {
		padding: 0.08rem 0.45rem;
		background: var(--facet-1);
		color: var(--muted);
		font-size: 0.85em;
		clip-path: polygon(0 0, calc(100% - 4px) 0, 100% 4px, 100% 100%, 4px 100%, 0 calc(100% - 4px));
	}

	.prose :global(blockquote) {
		margin: 0 0 1.1rem;
		padding: 0.1rem 0 0.1rem 1.1rem;
		box-shadow: inset 2px 0 0 var(--facet-3);
		color: var(--muted);
		font-style: italic;
	}

	.prose :global(blockquote.callout) {
		padding: 0.9rem 1.15rem 0.15rem;
		background: var(--facet-1);
		box-shadow: inset 3px 0 0 var(--ink);
		color: var(--ink);
		font-style: normal;
		clip-path: var(--cut-s);
	}

	.prose :global(:is(.callout-warning, .callout-caution, .callout-attention, .callout-danger, .callout-error, .callout-bug, .callout-failure)) {
		box-shadow: inset 3px 0 0 var(--red);
	}

	.prose :global(.callout-title) {
		margin-bottom: 0.4rem;
		font-weight: 600;
	}

	.prose :global(code) {
		padding: 0.08rem 0.32rem;
		background: var(--facet-1);
		font-family: var(--mono);
		font-size: 0.8em;
	}

	/* Code blocks are printed on ink, like the site around them. */
	.prose :global(pre) {
		margin: 0 0 1.25rem;
		padding: 1.1rem 1.3rem;
		background: var(--ink);
		color: var(--white);
		overflow-x: auto;
		line-height: 1.55;
		clip-path: var(--cut-m);
	}

	.prose :global(pre code) {
		padding: 0;
		background: none;
		font-size: 0.8rem;
	}

	.prose :global(hr) {
		margin: 2.5rem 0;
		border: 0;
		border-top: 1px solid var(--facet-2);
	}

	.prose :global(img) {
		max-width: 100%;
	}

	.prose :global(table) {
		display: block;
		max-width: 100%;
		margin: 0 0 1.25rem;
		overflow-x: auto;
		border-collapse: collapse;
		font-size: 0.95rem;
	}

	.prose :global(:is(th, td)) {
		padding: 0.5rem 1rem 0.5rem 0;
		border-bottom: 1px solid var(--facet-2);
		text-align: left;
	}

	.prose :global(th) {
		border-bottom-color: var(--ink);
		font-weight: 600;
	}

	.prose :global(.footnotes) {
		margin-top: 2.5rem;
		color: var(--muted);
		font-size: 0.9rem;
	}

	@media (max-width: 760px) {
		.reader {
			grid-template-columns: minmax(0, 1fr);
		}

		aside {
			position: static;
			max-height: none;
			overflow: visible;
			padding: 16px 16px 14px;
		}

		.top {
			margin-bottom: 0.75rem;
		}

		.toggle {
			display: inline-flex;
		}

		input[type='search'] {
			margin-bottom: 0;
		}

		.tree {
			display: none;
			margin-top: 1rem;
		}

		.tree.open {
			display: block;
		}
	}
</style>
