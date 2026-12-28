<svelte:head>
	<title>Privacy · Brian</title>
</svelte:head>

<h1>Privacy</h1>
<p class="updated">Last updated 28 December 2026</p>

<p>
	Brian stores your notes so your AI agents can use them. That only works if you trust us with
	them, so here is plainly what we keep, why, and who else touches it.
</p>
<p>
	Brian is run by Albert Ahnfelt, who is responsible for the personal data described here ("we" on this page).
	Write to <a href="mailto:privacy@mybrian.dev">privacy@mybrian.dev</a>.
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
	The plugin syncs the markdown notes in your vault with your Brian: no images, attachments or settings.
	It also says which version it is. It keeps its sign-in and a copy of the sync state on your device. Notes in a
	subbrian's folder go to that subbrian, so its members see them.
</p>

<h2 id="statistics">Usage statistics</h2>
<p>
	We count how Brian is used, to see where people get stuck, what breaks and what is worth building. The
	counting described here happens on our servers. It puts no cookies or tracking scripts in your browser, and
	the Obsidian plugin does no tracking of its own. Amounts are sent as rough sizes, such as "100-499 pages".
	<a href="#recording">Recording visits</a> is something else, and only happens if you say yes to it.
</p>
<p><strong>What we count:</strong></p>
<ul>
	<li><strong>Signing in:</strong> accounts created and whether an invitation was waiting, signing in and out, failed attempts, login providers added, usernames chosen or refused (not which ones), and setup steps marked as done.</li>
	<li><strong>Connecting:</strong> which kind of app was approved, denied or disconnected ("Claude", "ChatGPT", "Obsidian", …), after how many days, and why connecting failed.</li>
	<li><strong>Your agents:</strong> which tools they call, how long that takes and why it failed, how many words a search had and how much it found, whether a page was created or changed, its length and whether it's in your own notes, your agents' folder or a subbrian, when they start new work, and whether they write session logs, keep <code>BRIAN.md</code> up to date and use Brian as their memory.</li>
	<li><strong>Obsidian:</strong> which days it synced and how many changes were made, how long it was connected and on how many devices, why syncing was refused, and the plugin's version.</li>
	<li><strong>Sharing:</strong> what is done with subbrians, members, invitations and friends: for example that a subbrian was created, renamed or made public, or that someone was invited by email as a viewer. Also that a member changed a page in someone else's subbrian. Not which subbrians, or who.</li>
	<li><strong>How much you have:</strong> once a day, how many pages, megabytes, subbrians, friends and connected apps, and the first time you reach a milestone such as 100 pages.</li>
	<li><strong>The website:</strong> whether a search found anything, exports, limits reached, changes undone, and whether agents may manage subbrians.</li>
	<li><strong>Page views:</strong> which kind of page was opened (for example "a page in a subbrian"), which website or link of ours led to it, the country, the browser, and whether it's a phone, tablet or computer.</li>
	<li><strong>Trouble:</strong> error pages, slow requests and crashes: which part of Brian, what kind of error and where in our code. Not what the error says.</li>
</ul>
<p>
	<strong>What is never included:</strong> what your notes say, their names or folders, what you search for, the
	names of your subbrians, your username, name, email address or IP address, and what your agents send or get back.
</p>
<p>
	Page views, trouble, failed attempts to sign in or connect, and account deletions are never tied to you, signed in
	or not. The rest is kept under a random ID made only for this. It isn't your username or your account's ID, and only Brian's own database knows whose it is.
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

<h2 id="recording">Recording visits, if you say yes</h2>
<p>
	On our public pages we ask whether we may record how you use them. Until you say yes, nothing is recorded,
	and nothing for it is loaded, stored on your device or sent. No answer counts as no, Brian works the same either way,
	and we don't ask browsers that send Global Privacy Control.
</p>
<p><strong>What a yes turns on:</strong></p>
<ul>
	<li><strong>A film of your visit</strong> to the front page, the About page and the sign-in page: the page as you see it, and how you move, click and scroll. Anything you type is replaced by asterisks in your browser, before it's sent. It stops when you go to any other page, and we never film anyone who is signed in.</li>
	<li><strong>Counts</strong> on those pages, this one and the terms: which of our buttons and links you click, how far you scroll, how fast the page loads, and errors in our code (what kind and where in the code).</li>
	<li><strong>Clicks in the setup guide</strong> once you're signed in: which app's steps you open and which texts you copy, not what they say. These are counted on our servers, and not tied to you.</li>
</ul>
<p>
	<strong>Who gets it:</strong> <strong>PostHog</strong>, which keeps it for us in the EU: the film for 30 days, the counts for a year. Your browser sends the film and
	the counts to PostHog directly, so PostHog sees your IP address, as any website you visit does. We never link them to your account,
	and they don't include your email address, your username or the website you came from.
</p>
<p>
	<strong>What is stored on your device:</strong> your answer and its date, yes or no, so that we ask again only
	after a year. After a yes also two random IDs that keep one visit together. They are gone when you close the tab or say no.
</p>
<p>
	<strong>Changing your mind:</strong> press "Recording choice" at the bottom of any page. A no stops everything
	at once. We rely on your consent for this, so it's yours to take back at any time.
</p>

<h2>What we don't do</h2>
<ul>
	<li>We don't sell your data or show you ads.</li>
	<li>We don't train AI models on your notes, or let anyone else do so.</li>
	<li>We don't read your notes, except when you ask us to help with a problem, or when the law requires it.</li>
</ul>

<h2>Who else is involved</h2>
<ul>
	<li>
		<strong>Cloudflare</strong> hosts Brian and stores its data. For visitors outside the EU, it also adds a small script to
		our pages that measures how fast they load. It sends the address of the page and of the one before it,
		and stores nothing in your browser.
	</li>
	<li><strong>PostHog</strong> stores our <a href="#statistics">usage statistics</a>, and <a href="#recording">recorded visits</a> if you said yes, in the EU.</li>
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
