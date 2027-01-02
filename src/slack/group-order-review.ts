import type { ModalView } from "@slack/types";
import { z } from "zod";
import { isPausedDay } from "#src/lunch/office-days.ts";
import { orderTotalPence } from "#src/lunch/orders.ts";
import {
	type DraftLunch,
	isReadyToOrder,
	type LunchDay,
	type LunchPlan,
	orderingEnded,
} from "#src/lunch/plan.ts";
import { parseSlackJson } from "./dialog.ts";
import {
	boldText,
	formatDeliveryDate,
	formatPrice,
	optionList,
	plainTextSections,
	planContext,
	richTextBlock,
} from "./format.ts";
import {
	chooseOrderDatesAction,
	lunchDetailsAction,
	lunchSummary,
} from "./home.ts";
import { availabilityLabels } from "./lunch-availability.ts";
import { describeOrderedItem, orderLabels } from "./lunch-order.ts";
import { explainMissingDraft } from "./missing-draft.ts";
import { groupReviewMetadata } from "./order-review.ts";
import {
	checkoutProblems,
	confirmationSummary,
	type OrderConfirmation,
	orderNotPlaced,
} from "./purchase.ts";

const datesPerInput = 10;

export function chooseOrderDatesView(
	linkId: string,
	dates: string[],
): ModalView {
	const dialog: ModalView = {
		type: "modal",
		callback_id: chooseOrderDatesAction,
		title: { type: "plain_text", text: "Choose dates" },
		close: { type: "plain_text", text: "Cancel" },
		submit: { type: "plain_text", text: "Review orders" },
		private_metadata: JSON.stringify({ linkId, dates }),
		blocks: [],
	};
	// Slack allows up to ten checkboxes in each input.
	for (let index = 0; index < dates.length; index += datesPerInput) {
		dialog.blocks.push({
			type: "input",
			block_id: `dates_${index}`,
			label: {
				type: "plain_text",
				text: index ? "More dates" : "Which lunches do you want to review?",
			},
			optional: dates.length > datesPerInput,
			element: {
				type: "checkboxes",
				action_id: "lunches",
				options: dates.slice(index, index + datesPerInput).map((date) => ({
					text: {
						type: "plain_text",
						text: formatDeliveryDate(Temporal.PlainDate.from(date)),
					},
					value: date,
				})),
			},
		});
	}
	return dialog;
}

const chosenDateInputs = z.record(
	z.string().regex(/^dates_\d+$/),
	z.object({
		lunches: z.object({
			type: z.literal("checkboxes"),
			selected_options: z.array(z.object({ value: z.iso.date() })),
		}),
	}),
);

export function chosenOrderDates(metadata: string, values: unknown) {
	const offered = groupReviewMetadata.safeParse(parseSlackJson(metadata));
	const inputs = chosenDateInputs.safeParse(values);
	if (!offered.success || !inputs.success) return;
	const selected = Object.values(inputs.data).flatMap(({ lunches }) =>
		lunches.selected_options.map(({ value }) => value),
	);
	const dates = offered.data.dates.filter((date) => selected.includes(date));
	if (dates.length !== selected.length) return;
	return { linkId: offered.data.linkId, dates };
}

function exclusionReason(day: LunchDay) {
	if (day.status === "draft")
		return day.checkoutProblem
			? checkoutProblems[day.checkoutProblem]
			: "Over your lunch credit";
	if (day.status === "scheduled" && day.noDraftReason)
		return explainMissingDraft(day)?.summary ?? "No draft order";
	return lunchSummary(day).status;
}

export function groupOrderReview(
	plan: LunchPlan,
	selectedDates: string[] | "all",
	lunchReview: (draft: DraftLunch, grouped: boolean) => ModalView,
) {
	const days = new Map(plan.days.map((day) => [day.date.toString(), day]));
	const datesToReview = selectedDates === "all" ? days.keys() : selectedDates;
	const drafts: DraftLunch[] = [];
	const excluded: string[] = [];
	for (const date of datesToReview) {
		const day = days.get(date);
		if (day && isReadyToOrder(day)) {
			drafts.push(day);
		} else {
			const label = formatDeliveryDate(Temporal.PlainDate.from(date));
			excluded.push(
				`${label} · ${day ? exclusionReason(day) : "No longer on your plan"}`,
			);
		}
	}
	const dialog: ModalView = {
		type: "modal",
		title: {
			type: "plain_text",
			text: drafts.length === 1 ? "Review order" : "Review orders",
		},
		close: { type: "plain_text", text: "Close" },
		blocks: [],
	};
	if (!drafts.length)
		dialog.blocks.push(
			...plainTextSections("No new orders are ready to place."),
		);
	for (const draft of drafts) {
		if (dialog.blocks.length) dialog.blocks.push({ type: "divider" });
		dialog.blocks.push(...lunchReview(draft, drafts.length > 1).blocks);
	}
	if (excluded.length) {
		dialog.blocks.push(
			{ type: "divider" },
			richTextBlock([boldText("Not included")]),
			...excluded.flatMap(plainTextSections),
		);
	}
	if (drafts.length > 1 || (drafts.length && excluded.length)) {
		const dates = optionList.format(
			drafts.map((draft) => formatDeliveryDate(draft.date)),
		);
		dialog.blocks.push(
			{ type: "divider" },
			richTextBlock([boldText(`Ordering for ${dates}`)]),
		);
	}
	return { drafts, dialog };
}

function orderResultSummary(
	day: LunchDay | undefined,
	result: OrderConfirmation | undefined,
) {
	if (day?.status === "ordered") {
		const total = orderTotalPence(day.items);
		const food = day.items.map((item) => describeOrderedItem(item)).join("\n");
		return {
			status: orderLabels.ordered,
			details: [
				...plainTextSections(food),
				...(total === undefined
					? []
					: [planContext(`${formatPrice(total)} total`)]),
			],
		};
	}
	if (day?.status === "purchase" || day?.status === "cancelled")
		return lunchSummary(day);
	if (day?.status === "order-unknown")
		return {
			status: orderLabels["order-unknown"],
			details: plainTextSections("Check Home before ordering again."),
		};
	if (day && isPausedDay(day.schedule))
		return {
			status: exclusionReason(day),
			details: plainTextSections("Order not sent."),
		};
	if (day && orderingEnded(day))
		return {
			status: availabilityLabels.ended,
			details: plainTextSections("No order placed."),
		};
	if (
		day?.status === "scheduled" &&
		day.noDraftReason &&
		result?.status === "review-changed"
	)
		return orderNotPlaced(exclusionReason(day));
	return confirmationSummary(result, day);
}

export function orderResultsView(
	linkId: string,
	dates: string[],
	results: OrderConfirmation[],
	days: readonly LunchDay[],
): ModalView {
	const view: ModalView = {
		type: "modal",
		title: { type: "plain_text", text: "Order results" },
		close: { type: "plain_text", text: "Close" },
		private_metadata: linkId,
		blocks: [],
	};
	for (const date of dates) {
		const label = formatDeliveryDate(Temporal.PlainDate.from(date));
		const day = days.find((day) => day.date.toString() === date);
		const result = results.find((result) => result.date === date);
		const { status, details } = orderResultSummary(day, result);
		if (view.blocks.length) view.blocks.push({ type: "divider" });
		view.blocks.push(
			richTextBlock([boldText(`${label} · ${status}`)]),
			...details,
		);
		if (
			day &&
			isReadyToOrder(day) &&
			![
				"ordered",
				"already-ordered",
				"pending",
				"awaiting-price",
				"unexpected-cost",
			].includes(result?.status ?? "")
		)
			view.blocks.push({
				type: "actions",
				elements: [
					{
						type: "button",
						action_id: lunchDetailsAction,
						text: { type: "plain_text", text: `Review ${label}` },
						value: date,
					},
				],
			});
	}
	return view;
}
