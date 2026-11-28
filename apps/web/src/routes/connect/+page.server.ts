import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Connecting apps is a step of the guide now; old links land on it. */
export const load: PageServerLoad = () => redirect(308, '/start#agents');
