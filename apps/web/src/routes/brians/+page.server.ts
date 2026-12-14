import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Shared brians are called subbrians now; old links land on the new page. */
export const load: PageServerLoad = () => redirect(308, '/subbrians');
