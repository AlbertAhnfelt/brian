<svelte:head>
	<title>Privacy · Brian</title>
</svelte:head>

<h1>Privacy</h1>
<p class="updated">Last updated 24 December 2026</p>

<p>
	Brian stores your notes so your AI agents can use them. That only works if you trust us with
	them, so here is plainly what we keep, why, and who else touches it.
</p>

<h2>What we store</h2>
<ul>
	<li><strong>Your account:</strong> your email address, name and username, and an ID from each login provider you use (Google, GitHub or Apple).</li>
	<li><strong>Your Brian:</strong> the pages you, your agents or the Obsidian plugin write to it, and the subbrians you're in. Deleted pages, and deleted subbrians, stay in a trash for 30 days, then they are erased.</li>
	<li><strong>Edit history:</strong> for each page, who changed it, when, and with which app (for example "Claude" or "Obsidian"). Not the text of old versions.</li>
	<li><strong>Your friends:</strong> the people you've added as friends.</li>
	<li><strong>Invitations:</strong> who invited whom to which subbrian, until it's accepted, declined or cancelled. Someone invited by email address before they have an account has that address stored with the invitation; we don't email them, and the address is deleted when they sign in with it, the invitation is cancelled, or the brian is deleted.</li>
	<li><strong>Sign-in data:</strong> website sessions and the access you grant to apps like Claude or ChatGPT. We store only fingerprints (hashes) of the secret tokens, never the tokens themselves.</li>
	<li><strong>Basic logs:</strong> request logs kept briefly to keep the service running and find bugs.</li>
	<li><strong>Usage statistics:</strong> what gets used, never your notes. See <a href="#statistics">below</a>.</li>
</ul>

<h2>What other people see</h2>
<ul>
	<li>
		<strong>Your username</strong> is visible to the people you share a subbrian with, and to anyone who
		searches for your exact username or exact email address. A search shows your username, never your
		email.
	</li>
	<li>
		<strong>Subbrians</strong> are seen by all their members, and public ones by anyone who joins.
		Members can see who is in a subbrian and who changed its pages. Your personal Brian is never shared.
	</li>
</ul>

<h2>The Obsidian plugin</h2>
<p>
	The plugin syncs the markdown notes in your vault with your Brian, and nothing else: no images,
	attachments or settings. It keeps its sign-in and a copy of the sync state on your device. Notes in a
	subbrian's folder go to that subbrian, so its members see them.
</p>

<h2 id="statistics">Usage statistics</h2>
<p>
	We count how Brian is used, to see where people get stuck, what breaks and what is worth building. The
	counting happens on our servers. It puts no cookies or tracking scripts in your browser, and the Obsidian
	plugin does no tracking of its own.
</p>
<p><strong>What we count:</strong></p>
<ul>
	<li><strong>Signing up:</strong> sign-ins started and failed and with which login provider, accounts created and whether an invitation was waiting, usernames chosen (not which one), and setup steps marked as done.</li>
	<li><strong>Connecting:</strong> which kind of app was approved, denied or disconnected ("Claude", "ChatGPT", "Obsidian", …), and after how many days.</li>
	<li><strong>Using it:</strong> which tools your agents call, whether they worked and how long they took, session logs written or reminded about, your first page saved by an agent and how long after signing up, which days Obsidian synced, and which kinds of changes are undone.</li>
	<li><strong>Sharing:</strong> subbrians created, joined and deleted, invitations sent and answered, and friends added. Also whether a subbrian is public, whether an invitation went to a username or an email address, and the role it gives. Not which subbrians, or who.</li>
	<li><strong>Trouble and leaving:</strong> limits reached, exports, and accounts deleted and how old they were.</li>
	<li><strong>Page views:</strong> which kind of page was opened (for example "a page in a subbrian"), and which website linked to it. These are never tied to you, signed in or not.</li>
</ul>
<p>
	<strong>What is never included:</strong> what your notes say, their names or folders, what you search for, the
	names of your subbrians, your username, name, email address or IP address, and what your agents send or get back.
</p>
<p>
	Apart from page views, sign-ins and account deletions, the counts are kept under a random ID made only for this.
	It isn't your username or your account's ID, and only Brian's own database knows whose it is.
</p>
<p>
	<strong>PostHog</strong> stores and shows us these statistics. It is an American company, and it stores them in the
	EU (Frankfurt, Germany), for one year. We rely on our legitimate interest in understanding and improving Brian.
</p>
<p>
	<strong>Turning it off:</strong> use the switch under Usage statistics on your <a href="/account">account page</a>.
	From then on nothing is sent about you while you're signed in, page views included, or from your apps and Obsidian.
	Within a day we also ask PostHog to delete what it has under your random ID. If you turn it on again, you get a new one.
	When you're signed out we can't tell that it's you, so a visit to the site is still counted, without an ID.
</p>

<h2>What we don't do</h2>
<ul>
	<li>We don't sell your data or show you ads.</li>
	<li>We don't train AI models on your notes, or let anyone else do so.</li>
	<li>We don't read your notes, except when you ask us to help with a problem, or when the law requires it.</li>
</ul>

<h2>Who else is involved</h2>
<ul>
	<li><strong>Cloudflare</strong> hosts Brian and stores its data.</li>
	<li><strong>PostHog</strong> stores our <a href="#statistics">usage statistics</a>, in the EU.</li>
	<li><strong>Google, GitHub and Apple</strong> handle signing in. They tell us your email and name, and nothing about your notes.</li>
	<li>
		<strong>The apps you connect</strong>, such as Claude or ChatGPT, can read and write your Brian once you
		allow them. What they do with it is governed by their own privacy policies. You can disconnect them
		at any time.
	</li>
</ul>

<h2>Your choices</h2>
<p>
	You can export your notes (the trash included), disconnect apps, leave subbrians, turn off usage statistics and
	delete your account. Deleting your account erases your Brian, the subbrians you own, and your account data, and
	within a day we ask PostHog to delete the statistics under your random ID. What you wrote in
	other people's subbrians stays there, because it's theirs too. Backups may keep a copy for a short while
	before they expire.
</p>

<h2>Contact</h2>
<p>Questions or requests: <a href="mailto:privacy@mybrian.dev">privacy@mybrian.dev</a>.</p>
