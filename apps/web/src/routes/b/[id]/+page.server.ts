import { error, fail, redirect } from '@sveltejs/kit';
import type { Outcome } from '@brian/shared';
import { account } from '#lib/server/account.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	if (!locals.user) {
		// Anyone may read a public brian, signed in or not: send them to it rather than to the login.
		if (await account().readView(null, params.id, '')) redirect(303, `/b/${encodeURIComponent(params.id)}/read`);
		redirect(303, `/login?next=${encodeURIComponent(`/b/${params.id}`)}`);
	}
	// Private brians look the same as missing ones to non-members.
	const view = await account().viewBrian(locals.user.id, params.id);
	if (!view) error(404, 'No such subbrian.');
	// Friends not yet in the brian or invited to it: suggestions for the invite field.
	const inside = new Set(view.member ? [...view.members.map((m) => m.username), ...view.invites.map((i) => i.who)] : []);
	const friends = view.member && view.brian.role === 'owner' ? (await account().friends(locals.user.id)).filter((f) => !inside.has(f)) : [];
	return { view, friends };
};

/** Runs a membership change as the signed-in user. The server checks their role. */
async function act(event: RequestEvent, change: (userId: string, form: FormData) => Promise<Outcome<unknown>>) {
	const { locals, params, request } = event;
	if (!locals.user) redirect(303, `/login?next=${encodeURIComponent(`/b/${params.id}`)}`);
	const result = await change(locals.user.id, await request.formData());
	if (!result.ok) return fail(400, { message: result.message });
}

const field = (form: FormData, name: string) => String(form.get(name) ?? '');
const memberRole = (form: FormData) => (field(form, 'role') === 'editor' ? 'editor' : 'viewer');

export const actions: Actions = {
	join: (event) => act(event, (userId) => account().join(userId, event.params.id)),
	leave: async (event) => {
		const failed = await act(event, (userId) => account().leave(userId, event.params.id));
		if (failed) return failed;
		redirect(303, '/subbrians');
	},
	invite: async ({ locals, params, request }) => {
		if (!locals.user) redirect(303, `/login?next=${encodeURIComponent(`/b/${params.id}`)}`);
		const form = await request.formData();
		const who = field(form, 'who').trim();
		const sent = await account().invite(locals.user.id, params.id, who, memberRole(form));
		if (!sent.ok) return fail(400, { message: sent.message, who });
		return { invited: sent.value, who };
	},
	cancel: (event) => act(event, (userId, form) => account().cancelInvite(userId, event.params.id, field(form, 'who'))),
	role: (event) =>
		act(event, (userId, form) => account().setRole(userId, event.params.id, field(form, 'username'), memberRole(form))),
	remove: (event) => act(event, (userId, form) => account().removeMember(userId, event.params.id, field(form, 'username'))),
	rename: async (event) => {
		const failed = await act(event, (userId, form) => account().renameBrian(userId, event.params.id, field(form, 'name')));
		if (failed) return failed;
		return { renamed: true };
	},
	visibility: (event) =>
		act(event, (userId, form) =>
			account().setVisibility(userId, event.params.id, field(form, 'visibility') === 'public' ? 'public' : 'private')
		),
	delete: async (event) => {
		const failed = await act(event, async (userId, form) => {
			const view = await account().viewBrian(userId, event.params.id);
			if (!view?.member || field(form, 'confirm').trim().toLowerCase() !== view.brian.name) {
				return { ok: false, message: 'Type the subbrian’s name exactly to confirm.' };
			}
			return account().deleteBrian(userId, event.params.id);
		});
		if (failed) return failed;
		redirect(303, '/subbrians');
	}
};
