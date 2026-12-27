import {
	type App,
	type BlockButtonAction,
	type BlockStaticSelectAction,
	type ViewClosedAction,
	webApi,
} from "@slack/bolt";
import type { ModalView } from "@slack/types";
import { z } from "zod";
import type { AccountAccess } from "#src/accounts/account-access.ts";
import type { LunchMenu, MenuRequest } from "#src/lunch/menu.ts";
import {
	fullMenuAction,
	fullMenuView,
	menuDialogId,
	menuItemView,
	menuMessage,
	menuNavigation,
} from "./lunch-menu.ts";

const menuRequest = z.object({
	officeId: z.string().min(1),
	feedrMenuDate: z.iso.datetime(),
}) satisfies z.ZodType<MenuRequest>;

function connectionProblem(sessionExpired: boolean) {
	return menuMessage(
		sessionExpired
			? "Your Feedr sign-in expired. Close this dialog and choose Refresh on Home to reconnect."
			: "Your Feedr connection has changed. Close this dialog and return to Home.",
	);
}

function parseActionValue(value: string | undefined): unknown {
	try {
		return value && JSON.parse(value);
	} catch {
		return undefined;
	}
}

async function updateMenu(
	client: webApi.WebClient,
	viewId: string,
	hash: string | undefined,
	view: ModalView,
) {
	try {
		await client.views.update({ view_id: viewId, hash, view });
	} catch (error) {
		// The user can close the menu or change pages before Slack applies this update.
		if (
			!(error instanceof webApi.WebAPIPlatformError) ||
			(error.data.error !== "not_found" && error.data.error !== "hash_conflict")
		)
			throw error;
	}
}

export function registerMenuActions(
	app: App,
	accounts: Pick<AccountAccess, "getMemberMenu" | "currentLink">,
	workspaceId: string,
) {
	// Each menu belongs to one open Slack dialog. A second device can browse independently.
	const openMenus = new Map<string, { linkId: string; menu: LunchMenu }>();

	app.action<BlockButtonAction>(
		fullMenuAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const linkId = body.view?.private_metadata;
			const request = menuRequest.safeParse(parseActionValue(action.value));
			if (!linkId || !request.success) return;
			const { view } = await client.views.push({
				trigger_id: body.trigger_id,
				view: menuMessage("Getting the menu from Feedr…"),
			});
			if (!view?.id) throw new Error("Slack didn’t return the menu dialog ID.");
			const viewId = view.id;
			const result = await accounts.getMemberMenu(
				{ workspaceId, userId: body.user.id },
				linkId,
				request.data,
			);
			if (result.status !== "ready") {
				const message =
					result.status === "unavailable"
						? menuMessage(
								"Couldn’t load the menu from Feedr. Go back and open Full menu again.",
							)
						: connectionProblem(result.status === "session-expired");
				await updateMenu(client, viewId, view.hash, message);
				return;
			}
			const menu = result.data;
			openMenus.set(viewId, { linkId, menu });
			// Slack may never send a close event if the user loses their connection.
			setTimeout(() => openMenus.delete(viewId), 15 * 60_000).unref();
			await updateMenu(client, viewId, view.hash, fullMenuView(menu));
		},
	);

	app.view<ViewClosedAction>(
		{ callback_id: menuDialogId, type: "view_closed" },
		async ({ ack, view }) => {
			await ack();
			openMenus.delete(view.id);
		},
	);

	app.action<BlockButtonAction | BlockStaticSelectAction>(
		/^menu_/,
		async ({ ack, action, body, client }) => {
			await ack();
			const view = body.view;
			if (!view?.id) return;
			const value =
				action.type === "static_select"
					? action.selected_option?.value
					: action.value;
			const location = menuNavigation.safeParse(parseActionValue(value));
			const openMenu = openMenus.get(view.id);
			if (!openMenu || !location.success) {
				await updateMenu(
					client,
					view.id,
					view.hash,
					menuMessage(
						"This menu has expired. Go back and open Full menu again.",
					),
				);
				return;
			}
			const link = await accounts.currentLink({
				workspaceId,
				userId: body.user.id,
			});
			if (!link || link.sessionExpired || link.linkId !== openMenu.linkId) {
				await updateMenu(
					client,
					view.id,
					view.hash,
					connectionProblem(link?.sessionExpired === true),
				);
				return;
			}
			if (action.action_id === "menu_item") {
				await client.views.push({
					trigger_id: body.trigger_id,
					view: menuItemView(openMenu.menu, location.data),
				});
			} else {
				await updateMenu(
					client,
					view.id,
					view.hash,
					fullMenuView(openMenu.menu, location.data),
				);
			}
		},
	);
}
