import type {
	Button,
	ModalView,
	RichTextText,
	SectionBlock,
} from "@slack/types";
import type {
	LunchAvailability,
	LunchDelivery,
} from "#src/lunch/availability.ts";
import { isPausedDay, isPlannedDay } from "#src/lunch/office-days.ts";
import {
	hasNoSuitableMain,
	type LunchDay,
	type LunchPlan,
	orderingEnded,
} from "#src/lunch/plan.ts";
import {
	boldText,
	creditSummary,
	formatDeliveryDate,
	formatDeliveryWindow,
	formatOfficeTime,
	plainTextSections,
	planContext,
	richTextBlock,
} from "./format.ts";
import { fullMenuButton } from "./lunch-menu.ts";
import { lunchOrderView, showsOrderStatus } from "./lunch-order.ts";
import {
	explainMissingDraft,
	noLunchPlannedLabel,
	partialMenuNotice,
} from "./missing-draft.ts";
import { dayPlanButton } from "./office-days.ts";
import { orderReviewView } from "./order-review.ts";
import {
	checkoutUnavailable,
	purchaseView,
	unsentOrderSummary,
} from "./purchase.ts";

export const availabilityLabels = {
	"no-service": "🏢 No lunch delivery",
	"waiting-for-menu": "⏳ Waiting for menu",
	"waiting-for-time": "🕓 Waiting for delivery time",
	scheduled: "🕓 Multiple deliveries",
	open: "🔵 Open for orders",
	"empty-menu": "🍽️ No items yet",
	"not-accepting-orders": "⏸️ Not taking orders",
	ended: "🔒 Ordering ended",
	unknown: "❔ Couldn’t check lunch",
} satisfies Record<
	LunchAvailability["status"] | LunchDelivery["status"],
	string
>;

export function formatOrderDeadline(
	deliveryDate: Temporal.PlainDate,
	{ deadline, status }: Pick<LunchDelivery, "deadline" | "status">,
) {
	if (!deadline) return;
	const label = status === "open" ? "Order by" : "Deadline";
	const date = deadline.toPlainDate();
	const time = formatOfficeTime(deadline.toPlainTime());
	return date.equals(deliveryDate)
		? `${label} ${time}`
		: `${label} ${formatDeliveryDate(date)} at ${time}`;
}

function missingDeliveryReason(day: LunchAvailability) {
	const weekday = day.date.toLocaleString("en-GB", { weekday: "long" });
	switch (day.status) {
		case "no-service":
			return `Your office has no lunch delivery on ${weekday}.`;
		case "waiting-for-menu":
			return `Feedr hasn’t published ${weekday}’s menu yet.`;
		case "waiting-for-time":
			return `Feedr hasn’t given a delivery time for ${weekday}, so fuelr can’t show you the vendors or dishes.`;
		default:
			return `fuelr couldn’t check ${weekday}’s lunch. Choose Try again on Home to check Feedr now.`;
	}
}

function orderingExplanation(delivery: LunchDelivery, weekday: string) {
	const start = formatOfficeTime(delivery.start);
	switch (delivery.status) {
		case "open":
			return "Open for orders";
		case "empty-menu":
			return `The ${start} menu has no items yet.`;
		case "not-accepting-orders":
			return `Feedr isn’t accepting orders for ${weekday}’s ${start} delivery right now.`;
		case "ended":
			return `Ordering for ${weekday}’s ${start} delivery has ended.`;
		case "unknown":
			return `fuelr couldn’t check whether you can order for the ${start} delivery.`;
	}
}

function deliveryVendorNames(delivery: LunchDelivery) {
	return delivery.vendors.flatMap(({ name }) => (name ? [name] : []));
}

export function availabilitySummary(day: LunchAvailability) {
	if (day.status !== "scheduled") {
		return {
			status: availabilityLabels[day.status],
			details: [planContext(missingDeliveryReason(day))],
		};
	}
	const singleDelivery =
		day.deliveries.length === 1 ? day.deliveries[0] : undefined;
	const explanation = explainMissingDraft(day);
	const status = hasNoSuitableMain(day)
		? noLunchPlannedLabel
		: explanation
			? availabilityLabels.unknown
			: availabilityLabels[singleDelivery?.status ?? "scheduled"];
	const times = day.deliveries.map((delivery) => {
		const window = formatDeliveryWindow(delivery.start, delivery.end);
		const deadline =
			delivery.status === "open"
				? formatOrderDeadline(day.date, delivery)
				: undefined;
		if (singleDelivery) return deadline ?? window;
		return `${window} · ${deadline ?? availabilityLabels[delivery.status]}`;
	});
	const vendors = [...new Set(day.deliveries.flatMap(deliveryVendorNames))];
	const vendorSummary =
		vendors.length > 1
			? `${vendors[0]} + ${vendors.length - 1} more`
			: vendors[0];
	const details = [
		{
			type: "section",
			text: {
				type: "plain_text",
				text: explanation?.summary ?? times.join("\n"),
			},
		} satisfies SectionBlock,
		...(explanation ? [planContext(times.join("\n"))] : []),
		planContext(
			[vendorSummary, creditSummary(day)].filter(Boolean).join(" · "),
		),
	];
	return { status, details };
}

export function lunchDetailsView(
	account: LunchPlan["account"],
	day: LunchDay | undefined,
	grouped = false,
): ModalView {
	const view = lunchDialog(account, day, grouped);
	if (!day) return view;
	if (day.previousAttempt && !orderingEnded(day))
		view.blocks.unshift(
			planContext(unsentOrderSummary(day.previousAttempt).message),
		);
	const notice = partialMenuNotice(day);
	if (notice) view.blocks.unshift(planContext(notice));

	const buttons: Button[] = [];
	const planButton =
		!isPlannedDay(day.schedule) && dayPlanButton(account.officeId, day);
	if (planButton) buttons.push({ ...planButton, style: "primary" });
	if (
		"feedrMenuDate" in day &&
		day.feedrMenuDate &&
		(day.status !== "scheduled" ||
			day.deliveries.some((delivery) => delivery.status !== "empty-menu"))
	)
		buttons.push(
			fullMenuButton(account.officeId, day.feedrMenuDate, day.nutritionGoals),
		);
	if (buttons.length) view.blocks.push({ type: "actions", elements: buttons });
	if (day.status === "draft" && day.checkoutProblem)
		view.blocks.push(checkoutUnavailable(day.checkoutProblem));
	return view;
}

function lunchDialog(
	account: LunchPlan["account"],
	day: LunchDay | undefined,
	grouped: boolean,
): ModalView {
	if (day?.status === "draft")
		return orderReviewView(day, account.office, grouped);
	if (day?.status === "purchase") return purchaseView(day);
	if (day && showsOrderStatus(day)) return lunchOrderView(day, account.office);
	const view: ModalView = {
		type: "modal",
		title: { type: "plain_text", text: "Lunch details" },
		close: { type: "plain_text", text: "Close" },
		blocks: [],
	};
	if (!day) {
		view.blocks.push(
			planContext(
				"This lunch is no longer on your plan. Close this dialog to see the latest plan.",
			),
		);
		return view;
	}
	const lunchContext = [formatDeliveryDate(day.date), account.office];
	if (day.status !== "no-service") lunchContext.push(creditSummary(day));
	view.blocks.push(planContext(lunchContext.join(" · ")));
	if (isPausedDay(day.schedule)) {
		const reason =
			day.schedule === "skipped"
				? "You skipped lunch for this date."
				: `${day.date.toLocaleString("en-GB", { weekday: "long" })}s aren’t on your office schedule.`;
		view.blocks.push(richTextBlock([boldText(reason)]));
	}
	if (day.status !== "scheduled") {
		view.blocks.push({
			type: "section",
			text: { type: "plain_text", text: missingDeliveryReason(day) },
		});
		return view;
	}
	const weekday = day.date.toLocaleString("en-GB", { weekday: "long" });
	const explanation = explainMissingDraft(day);
	if (explanation) {
		view.blocks.push(richTextBlock([boldText(explanation.summary)]));
		if (explanation.details)
			view.blocks.push(...plainTextSections(explanation.details));
		view.blocks.push({ type: "divider" });
	}
	for (const delivery of day.deliveries) {
		const deliveryWindow = formatDeliveryWindow(delivery.start, delivery.end);
		const deadline = formatOrderDeadline(day.date, delivery);
		const deliveryDetails: RichTextText[] = [];
		const vendorNames = deliveryVendorNames(delivery);
		if (vendorNames.length)
			deliveryDetails.push(boldText(`${vendorNames.join(" · ")}\n`));
		if (delivery.status === "open") {
			deliveryDetails.push(
				boldText(deadline ?? orderingExplanation(delivery, weekday)),
				{ type: "text", text: ` · Delivery ${deliveryWindow}` },
			);
		} else {
			deliveryDetails.push({
				type: "text",
				text: `Delivery ${deliveryWindow}\n${orderingExplanation(delivery, weekday)}`,
			});
		}
		view.blocks.push(richTextBlock(deliveryDetails));
		if (deadline && delivery.status !== "open")
			view.blocks.push(planContext(deadline));
	}
	if (orderingEnded(day))
		view.blocks.push(planContext("You have no order on Feedr."));
	return view;
}
