import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Activity lives under Account now; old links and the ones agents give out land there, filters kept. */
export const load: PageServerLoad = ({ url }) => redirect(308, `/account/activity${url.search}`);
