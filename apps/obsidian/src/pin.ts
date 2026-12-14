import { SUBBRIANS } from '@brian/shared/folders';
import type { App, TAbstractFile, TFolder, View } from 'obsidian';
import type { LogFn } from './log';

/**
 * The part of Obsidian's file explorer the pin uses. It isn't public API: this is how Obsidian 1.15
 * does it. `getSortedFolderItems` orders the items of one folder, the vault's root included, every
 * time the explorer sorts; `requestSort` makes it sort again.
 */
interface FileExplorer extends View {
	getSortedFolderItems(folder: TFolder): { file?: TAbstractFile }[];
	requestSort?(): void;
}

/** Marks an explorer the pin wraps, holding what to put back. */
const WRAPPED = Symbol('brian.pinned');
type Wrapped = FileExplorer & { [WRAPPED]?: true };

/**
 * Keeps subbrians/ first in Obsidian's file explorer, whatever sort order the user picked, the way
 * brian/ used to be near the top. Only the order on screen changes: no file moves, nothing syncs.
 *
 * It wraps the explorer's own sort of the vault's root and moves subbrians/ to the front of what
 * Obsidian returns. If a later Obsidian sorts differently, the wrap isn't made (or does nothing) and
 * the folder simply sorts like any other; the pin never breaks the file list.
 */
export class SubbriansPin {
	private told = false;

	constructor(
		private app: App,
		private log: LogFn
	) {}

	/** Pins (or unpins) in every file explorer open now. Call again when the layout changes. */
	apply(on: boolean): void {
		for (const leaf of this.app.workspace.getLeavesOfType('file-explorer')) {
			const view = leaf.view as Wrapped;
			if (on) this.wrap(view);
			else this.unwrap(view);
		}
	}

	/** Puts every explorer back as Obsidian made it. */
	remove(): void {
		this.apply(false);
	}

	private wrap(view: Wrapped): void {
		if (view[WRAPPED]) return;
		const sorted = view.getSortedFolderItems;
		if (typeof sorted !== 'function') {
			if (!this.told) this.log('warn', 'pin.unavailable', { reason: 'Obsidian no longer sorts its file explorer the way the pin expects.' });
			this.told = true;
			return;
		}
		// On the instance, over Obsidian's own method: deleting it puts Obsidian's back.
		view.getSortedFolderItems = function (this: FileExplorer, folder: TFolder) {
			const items = sorted.call(this, folder);
			try {
				if (folder?.isRoot?.()) {
					const at = items.findIndex((item) => item?.file?.path?.toLowerCase() === SUBBRIANS);
					if (at > 0) items.unshift(...items.splice(at, 1));
				}
			} catch {
				// Leave Obsidian's order as it is.
			}
			return items;
		};
		view[WRAPPED] = true;
		view.requestSort?.();
	}

	private unwrap(view: Wrapped): void {
		if (!view[WRAPPED]) return;
		delete (view as Partial<FileExplorer>).getSortedFolderItems;
		delete view[WRAPPED];
		view.requestSort?.();
	}
}
