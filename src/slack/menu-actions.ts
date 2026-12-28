import type {
	App,
	BlockButtonAction,
	BlockStaticSelectAction,
	ViewClosedAction,
} from "@slack/bolt";
import type { ModalView } from "@slack/types";
import { z } from "zod";
import type { AccountAccess } from "#src/accounts/account-access.ts";
import type { LunchMenu, MenuRequest } from "#src/lunch/menu.ts";
import type { OrderReviews } from "#src/lunch/order-reviews.ts";
import { updateDialog } from "./dialog.ts";
import {
	fullMenuAction,
	fullMenuView,
	menuItemView,
	menuMessage,
	menuNavigation,
} from "./lunch-menu.ts";

const menuRequest = z.object({
	officeId: z.string().min(1),
	feedrMenuDate: z.iso.datetime(),
}) satisfies z.ZodType<MenuRequest>;

const menuDialogId = "lunch_menu";
const reviewReference = z.object({ linkId: z.uuid(), reviewId: z.uuid() });

// When × closes the whole dialog, Slack can send just the visible menu
// or dish. Keep the review reference on every screen, including loading.
function menuDialog(
	view: ModalView,
	reviewMetadata: string | undefined,
): ModalView {
	return {
		...view,
		callback_id: menuDialogId,
		notify_on_close: true,
		private_metadata: reviewMetadata,
	};
}

function connectionProblem(sessionExpired: boolean) {
	return menuMessage(
		sessionExpired
			? "Your Feedr sign-in expired. Close this dialog and return to Home to reconnect."
			: "Your Feedr connection has changed. Close this dialog and return to Home.",
	);
}

function parseSlackJson(value: string | undefined): unknown {
	try {
		return value && JSON.parse(value);
	} catch {
		return undefined;
	}
}

export function registerMenuActions(
	app: App,
	accounts: Pick<AccountAccess, "getMemberMenu" | "currentLink">,
	workspaceId: string,
	closeOrderReview: OrderReviews["closeOrderReview"],
) {
	// Each menu belongs to one open Slack dialog. A second device can browse independently.
	const openMenus = new Map<string, { linkId: string; menu: LunchMenu }>();

	app.action<BlockButtonAction>(
		fullMenuAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const linkId = body.view?.private_metadata;
			const request = menuRequest.safeParse(parseSlackJson(action.value));
			if (!linkId || !request.success) return;
			const review = reviewReference.safeParse({
				linkId,
				reviewId: body.view?.external_id,
			});
			const reviewMetadata = review.success
				? JSON.stringify(review.data)
				: undefined;
			const { view } = await client.views.push({
				trigger_id: body.trigger_id,
				view: menuDialog(
					menuMessage("Getting the menu from Feedr…"),
					reviewMetadata,
				),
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
				await updateDialog(
					client,
					viewId,
					view.hash,
					menuDialog(message, reviewMetadata),
				);
				return;
			}
			const menu = result.data;
			openMenus.set(viewId, { linkId, menu });
			// Slack may never send a close event if the user loses their connection.
			setTimeout(() => openMenus.delete(viewId), 15 * 60_000).unref();
			const displayed = await updateDialog(
				client,
				viewId,
				view.hash,
				menuDialog(fullMenuView(menu), reviewMetadata),
			);
			if (!displayed) openMenus.delete(viewId);
		},
	);

	app.view<ViewClosedAction>(
		{ callback_id: menuDialogId, type: "view_closed" },
		async ({ ack, body, view }) => {
			await ack();
			openMenus.delete(view.id);
			if (body.is_cleared !== true) return;
			if (view.previous_view_id) openMenus.delete(view.previous_view_id);
			const review = reviewReference.safeParse(
				parseSlackJson(view.private_metadata),
			);
			if (!review.success) return;
			await closeOrderReview(
				{
					member: { workspaceId, userId: body.user.id },
					linkId: review.data.linkId,
				},
				review.data.reviewId,
			);
		},
	);

	app.action<BlockButtonAction | BlockStaticSelectAction>(
		/^menu_/,
		async ({ ack, action, body, client }) => {
			await ack();
			const view = body.view;
			if (!view?.id) return;
			const updateMenuDialog = (content: ModalView) =>
				updateDialog(
					client,
					view.id,
					view.hash,
					menuDialog(content, view.private_metadata),
				);
			const value =
				action.type === "static_select"
					? action.selected_option?.value
					: action.value;
			const location = menuNavigation.safeParse(parseSlackJson(value));
			const openMenu = openMenus.get(view.id);
			if (!openMenu || !location.success) {
				await updateMenuDialog(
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
				await updateMenuDialog(
					connectionProblem(link?.sessionExpired === true),
				);
				return;
			}
			if (action.action_id === "menu_item") {
				await client.views.push({
					trigger_id: body.trigger_id,
					view: menuDialog(
						menuItemView(openMenu.menu, location.data),
						view.private_metadata,
					),
				});
			} else {
				await updateMenuDialog(fullMenuView(openMenu.menu, location.data));
			}
		},
	);
}
