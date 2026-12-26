import type { User } from '@brian/shared';

declare global {
	namespace App {
		interface Locals {
			user: User | null;
			/** Who usage events are about: `user`, also when they aren't let in. Undefined until that's known. */
			who?: User | null;
			/** The status of the error page being shown, set by handleError. */
			errorStatus?: number;
			/** Set when the page is a public subbrian and the reader isn't a member. */
			visitor?: boolean;
		}
	}
}

export {};
