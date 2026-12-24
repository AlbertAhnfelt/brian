import type { SetupStep } from '@brian/shared';
import { track } from '#lib/server/analytics.ts';
import type { RequestHandler } from './$types';

/** The setup guide says a step was ticked by hand. Steps are kept in the browser: this only counts them. */
export const POST: RequestHandler = async (event) => {
	const step = (await event.request.formData()).get('step') as SetupStep;
	if (event.locals.user) track(event, event.locals.user, 'setup_step_done', { step });
	return new Response(null, { status: 204 });
};
