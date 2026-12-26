import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Asked by Recording.svelte before it records: the page itself may be from before a sign-in. */
export const GET: RequestHandler = ({ locals }) => json(!!locals.user, { headers: { 'Cache-Control': 'no-store' } });
