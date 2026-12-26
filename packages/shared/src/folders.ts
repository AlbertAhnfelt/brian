/**
 * How a Brian is laid out in a vault. Every user sees the same layout:
 *
 *     BRIAN.md                 the rules for agents (Brian keeps a block of it current)
 *     subbrians/               the agents' folder
 *       BRIAN.md               about the user, kept by their agents
 *       <username>/            the agents' own pages
 *       <mount>/               a subbrian: a folder shared with other people
 *
 * Everything outside SUBBRIANS is the user's own notes.
 */

/** The agents' folder at the root of every Brian. Never renamed again: vaults on every device depend on it. */
export const SUBBRIANS = 'subbrians';

/** SUBBRIANS with its slash, as paths start: "subbrians/". */
export const SUBBRIANS_DIR = `${SUBBRIANS}/`;

/**
 * What the agents' folder was called before 2026-11-28. Brians made before then are moved from it
 * once (see `Vault.adoptSubbrians` and the plugin's `adoptSubbrians`), and agents that still use it
 * are sent to SUBBRIANS for a while.
 */
export const LEGACY_FOLDER = 'brian';

/**
 * Sent by Obsidian plugins that know the SUBBRIANS layout, with SUBBRIANS as its value. The server
 * refuses to sync with plugins that don't send it: they would put subbrians back in brian/.
 */
export const LAYOUT_HEADER = 'X-Brian-Layout';

/**
 * Sent by Obsidian plugins from 0.2.5 on, for usage events: the plugin's version and the kind of
 * device, "0.2.5 phone". Nothing depends on it, so a server or plugin without it works the same.
 */
export const PLUGIN_HEADER = 'X-Brian-Plugin';

/** "subbrians/<name>/": where a subbrian, or the agents' own folder, sits in a Brian. */
export const subbrianDir = (name: string): string => `${SUBBRIANS_DIR}${name}/`;
