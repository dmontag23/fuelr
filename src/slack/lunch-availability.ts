import type { ModalView, SectionBlock } from "@slack/types";
import type {
	LunchAvailability,
	LunchDelivery,
} from "#src/lunch/availability.ts";
import type { LunchPlan } from "#src/lunch/plan.ts";
import {
	creditSummary,
	formatDeliveryDate,
	formatDeliveryWindow,
	planContext,
} from "./format.ts";
import { lunchOrderView, showsOrderStatus } from "./lunch-order.ts";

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

function orderDeadline(
	deliveryDate: Temporal.PlainDate,
	{ deadline, status }: LunchDelivery,
) {
	if (!deadline) return;
	const label = status === "open" ? "Order by" : "Deadline";
	const date = deadline.toPlainDate();
	const time = deadline.toPlainTime().toString({ smallestUnit: "minute" });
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
			return `fuelr couldn’t check ${weekday}’s lunch. Choose Refresh on Home to try again.`;
	}
}

function orderingExplanation(delivery: LunchDelivery, weekday: string) {
	const start = delivery.start.toString({ smallestUnit: "minute" });
	switch (delivery.status) {
		case "open":
			return "Feedr is accepting orders.";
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

export function availabilitySummary(day: LunchAvailability) {
	if (day.status !== "scheduled") {
		return {
			status: availabilityLabels[day.status],
			details: [planContext(missingDeliveryReason(day))],
		};
	}
	const singleDelivery =
		day.deliveries.length === 1 ? day.deliveries[0] : undefined;
	const status = availabilityLabels[singleDelivery?.status ?? "scheduled"];
	const times = day.deliveries.map((delivery) => {
		const deliveryWindow = formatDeliveryWindow(delivery.start, delivery.end);
		return singleDelivery
			? deliveryWindow
			: `${deliveryWindow} · ${availabilityLabels[delivery.status]}`;
	});
	const deadline =
		singleDelivery?.status === "open" &&
		orderDeadline(day.date, singleDelivery);
	const details = [
		{
			type: "section",
			text: { type: "plain_text", text: times.join("\n") },
		} satisfies SectionBlock,
		planContext([deadline, creditSummary(day)].filter(Boolean).join("\n")),
	];
	return { status, details };
}

export function lunchDetailsView(
	plan: LunchPlan,
	deliveryDate: string | undefined,
): ModalView {
	const day = plan.days.find((lunch) => lunch.date.toString() === deliveryDate);
	if (day && showsOrderStatus(day))
		return lunchOrderView(day, plan.account.office);
	const view: ModalView = {
		type: "modal",
		title: { type: "plain_text", text: "Lunch details" },
		close: { type: "plain_text", text: "Close" },
		blocks: [],
	};
	if (!day || day.status === "draft") {
		view.blocks.push(
			planContext(
				"Your lunch plan has changed. Choose Refresh on Home to see the latest plan.",
			),
		);
		return view;
	}
	view.blocks.push({
		type: "section",
		text: {
			type: "plain_text",
			text: `${formatDeliveryDate(day.date)} · ${plan.account.office}`,
		},
	});
	if (day.status !== "no-service")
		view.blocks.push(planContext(creditSummary(day)));
	if (day.status !== "scheduled") {
		view.blocks.push({
			type: "section",
			text: { type: "plain_text", text: missingDeliveryReason(day) },
		});
		return view;
	}
	const weekday = day.date.toLocaleString("en-GB", { weekday: "long" });
	for (const delivery of day.deliveries) {
		const deliveryWindow = formatDeliveryWindow(delivery.start, delivery.end);
		view.blocks.push({
			type: "section",
			text: {
				type: "mrkdwn",
				text: `*${deliveryWindow}*\n${orderingExplanation(delivery, weekday)}`,
			},
		});
		const deadline = orderDeadline(day.date, delivery);
		if (deadline) view.blocks.push(planContext(deadline));
	}
	if (day.deliveries.every((delivery) => delivery.status === "ended"))
		view.blocks.push(planContext("You have no order on Feedr."));
	return view;
}
