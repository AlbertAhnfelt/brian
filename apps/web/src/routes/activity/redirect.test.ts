import { isRedirect } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { load } from './+page.server.ts';

/** Where the old address sends a request, and how. */
function follow(path: string) {
	try {
		load({ url: new URL(path, 'https://brian.example') } as Parameters<typeof load>[0]);
	} catch (thrown) {
		if (isRedirect(thrown)) return { status: thrown.status, location: thrown.location };
		throw thrown;
	}
}

describe('/activity', () => {
	it('moved permanently to /account/activity', () => {
		expect(follow('/activity')).toEqual({ status: 308, location: '/account/activity' });
	});

	it('keeps the filters and the page', () => {
		expect(follow('/activity?brian=b_1&app=Claude+Code&before=1766570000000')).toEqual({
			status: 308,
			location: '/account/activity?brian=b_1&app=Claude+Code&before=1766570000000'
		});
	});
});
