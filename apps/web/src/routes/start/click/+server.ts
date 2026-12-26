import { SETUP_BUTTONS, type SetupButton } from '@brian/shared';
import { track } from '#lib/server/analytics.ts';
import type { RequestHandler } from './$types';

/** A click in the setup guide, by someone who said yes to being counted (Recording.svelte). Not tied to their account. */
export const POST: RequestHandler = async (event) => {
	const button = (await event.request.formData()).get('button') as SetupButton;
	if (event.locals.user && SETUP_BUTTONS.includes(button)) track(event, event.locals.user, 'setup_button_clicked', { button });
	return new Response(null, { status: 204 });
};
