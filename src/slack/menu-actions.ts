import { randomUUID } from "node:crypto";
import type {
	App,
	BlockButtonAction,
	BlockStaticSelectAction,
	ViewClosedAction,
} from "@slack/bolt";
import type { Button, ModalView } from "@slack/types";
import { z } from "zod";
import type { AccountAccess } from "#src/accounts/account-access.ts";
import { type MenuRequest, menuCategories } from "#src/lunch/menu.ts";
import { nutrients } from "#src/lunch/nutrition.ts";
import {
	type EstimateNutrition,
	menuServings,
} from "#src/lunch/nutrition-estimates.ts";
import type { OrderReviews } from "#src/lunch/order-reviews.ts";
import type { LunchDay } from "#src/lunch/plan.ts";
import { parseSlackJson, updateDialog } from "./dialog.ts";
import {
	fullMenuAction,
	fullMenuView,
	itemNutritionAction,
	type MenuForDisplay,
	menuItemView,
	menuMessage,
	menuNavigation,
} from "./lunch-menu.ts";
import {
	lunchNutritionAction,
	lunchNutritionTitle,
	lunchNutritionView,
} from "./nutrition.ts";
import { readReviewContext } from "./order-review.ts";

const menuRequest = z.object({
	officeId: z.string().min(1),
	feedrMenuDate: z.iso.datetime(),
	goalNutrients: z
		.array(z.enum(nutrients))
		.min(1)
		.max(nutrients.length)
		.optional(),
}) satisfies z.ZodType<MenuRequest>;

const menuDialogId = "lunch_menu";
const reviewReference = z.object({ linkId: z.uuid(), reviewId: z.uuid() });
const dialogLifetimeMs = 15 * 60_000;

function reviewMetadata(linkId: string, reviewId: string | undefined) {
	const review = reviewReference.safeParse({ linkId, reviewId });
	return review.success ? JSON.stringify(review.data) : undefined;
}

// When × closes the whole dialog, Slack can send just the visible screen.
// Keep the review reference on the menu, item details, and nutrition screens.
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

function connectionProblemMessage(sessionExpired: boolean) {
	return sessionExpired
		? "Your Feedr sign-in expired. Close this dialog and return to Home to reconnect."
		: "Your Feedr connection has changed. Close this dialog and return to Home.";
}

export function registerMenuActions(
	app: App,
	accounts: Pick<AccountAccess, "getMemberMenu" | "currentLink">,
	workspaceId: string,
	closeOrderReview: OrderReviews["closeOrderReview"],
	estimateNutrition?: EstimateNutrition,
) {
	async function menuConnectionProblem(userId: string, linkId: string) {
		const link = await accounts.currentLink({ workspaceId, userId });
		if (!link || link.sessionExpired || link.linkId !== linkId)
			return connectionProblemMessage(link?.sessionExpired === true);
	}

	async function fillMenuFigures(
		menu: MenuForDisplay,
		userId: string,
		linkId: string,
	) {
		if (!estimateNutrition || menu.estimatesUnavailable !== undefined) return;
		const status = await estimateNutrition(
			menu.vendors.flatMap(({ items }) =>
				menuCategories.flatMap((category) =>
					menuServings(category, items[category]),
				),
			),
		);
		menu.estimatesUnavailable = status === "unavailable";
		// The user could have disconnected on another device while the
		// estimates were loading. Don't reveal food from the old account.
		return menuConnectionProblem(userId, linkId);
	}
	// Each menu belongs to one open Slack dialog. A second device can browse independently.
	const openMenus = new Map<string, { linkId: string; menu: MenuForDisplay }>();
	const nutritionViews = new Map<string, { linkId: string; view: ModalView }>();

	app.action<BlockButtonAction>(
		lunchNutritionAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const linkId = readReviewContext(body.view?.private_metadata)?.linkId;
			if (!linkId) return;
			const nutrition = nutritionViews.get(action.value ?? "");
			const link = await accounts.currentLink({
				workspaceId,
				userId: body.user.id,
			});
			let breakdown: ModalView;
			if (!link || link.linkId !== linkId || link.sessionExpired)
				breakdown = menuMessage(
					connectionProblemMessage(link?.sessionExpired === true),
					lunchNutritionTitle,
				);
			else if (nutrition?.linkId !== linkId)
				breakdown = menuMessage(
					"These nutrition figures have expired. Close this dialog and reopen the lunch from Home.",
					lunchNutritionTitle,
				);
			else breakdown = nutrition.view;
			await client.views.push({
				trigger_id: body.trigger_id,
				view: menuDialog(
					breakdown,
					reviewMetadata(linkId, body.view?.external_id),
				),
			});
		},
	);

	app.action<BlockButtonAction>(
		fullMenuAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const linkId = readReviewContext(body.view?.private_metadata)?.linkId;
			const request = menuRequest.safeParse(parseSlackJson(action.value));
			if (!linkId || !request.success) return;
			const parentReview = reviewMetadata(linkId, body.view?.external_id);
			const { view } = await client.views.push({
				trigger_id: body.trigger_id,
				view: menuDialog(
					menuMessage("Getting the menu from Feedr…"),
					parentReview,
				),
			});
			if (!view?.id) throw new Error("Slack didn’t return the menu dialog ID.");
			const viewId = view.id;
			const { goalNutrients, ...menuRequestData } = request.data;
			const result = await accounts.getMemberMenu(
				{ workspaceId, userId: body.user.id },
				linkId,
				menuRequestData,
			);
			if (result.status !== "ready") {
				const message =
					result.status === "unavailable"
						? menuMessage(
								"Couldn’t load the menu from Feedr. Go back and open Full menu again.",
							)
						: menuMessage(
								connectionProblemMessage(result.status === "session-expired"),
							);
				await updateDialog(
					client,
					viewId,
					view.hash,
					menuDialog(message, parentReview),
				);
				return;
			}
			const menu = { ...result.data, goalNutrients };
			if (goalNutrients?.length) {
				const problem = await fillMenuFigures(menu, body.user.id, linkId);
				if (problem) {
					await updateDialog(
						client,
						viewId,
						view.hash,
						menuDialog(menuMessage(problem), parentReview),
					);
					return;
				}
			}
			openMenus.set(viewId, { linkId, menu });
			// Slack may never send a close event if the user loses their connection.
			setTimeout(() => openMenus.delete(viewId), dialogLifetimeMs).unref();
			const displayed = await updateDialog(
				client,
				viewId,
				view.hash,
				menuDialog(fullMenuView(menu), parentReview),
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
			const inItemDetails = action.action_id === itemNutritionAction;
			const title = inItemDetails ? "Item details" : "Full menu";
			const menuId = inItemDetails ? view.previous_view_id : view.id;
			const openMenu = menuId && openMenus.get(menuId);
			if (!openMenu || !location.success) {
				await updateMenuDialog(
					menuMessage(
						"This menu has expired. Go back and open Full menu again.",
						title,
					),
				);
				return;
			}
			let problem = await menuConnectionProblem(body.user.id, openMenu.linkId);
			if (
				!problem &&
				location.data.showNutrition &&
				action.action_id !== "menu_item"
			)
				problem = await fillMenuFigures(
					openMenu.menu,
					body.user.id,
					openMenu.linkId,
				);
			if (problem) {
				await updateMenuDialog(menuMessage(problem, title));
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
			} else if (inItemDetails) {
				await updateMenuDialog(menuItemView(openMenu.menu, location.data));
			} else {
				await updateMenuDialog(fullMenuView(openMenu.menu, location.data));
			}
		},
	);

	// Keep the figures for the exact lunch on screen. Opening nutrition must
	// not fetch a different lunch if another device has changed the plan.
	return function addLunchNutrition(
		dialog: ModalView,
		day: LunchDay | undefined,
		linkId: string,
	) {
		const view = day && lunchNutritionView(day);
		if (!view) return;
		const id = randomUUID();
		nutritionViews.set(id, { linkId, view });
		setTimeout(() => nutritionViews.delete(id), dialogLifetimeMs).unref();
		const button: Button = {
			type: "button",
			action_id: lunchNutritionAction,
			text: { type: "plain_text", text: lunchNutritionTitle },
			value: id,
		};
		for (const block of dialog.blocks) {
			if (block.type !== "actions" || !("elements" in block)) continue;
			if (
				block.elements.some((element) => element.action_id === fullMenuAction)
			) {
				block.elements.unshift(button);
				return;
			}
		}
		dialog.blocks.push({ type: "actions", elements: [button] });
	};
}
