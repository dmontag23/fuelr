import {
	isLunchUpdateCurrent,
	type LunchChange,
	lunchUpdateItems,
} from "#src/lunch/lunch-updates.ts";
import { type LunchDay, type LunchPlan, priceLunch } from "#src/lunch/plan.ts";
import { formatDeliveryDate, formatPrice } from "./format.ts";
import { formatOrderDeadline } from "./lunch-availability.ts";
import { describeLunchItems } from "./lunch-order.ts";

function describeChange(day: LunchDay, change: LunchChange, now: number) {
	if (!isLunchUpdateCurrent(change, day, now)) return;
	if (day.status === "cancelled") return "Cancelled on Feedr";
	if (day.status === "ordered" && change.kind === "order-changed")
		return `Feedr now lists ${describeLunchItems(day.items)} instead of ${describeLunchItems(change.previousItems)}.`;
	if (day.status === "scheduled") {
		const deadlines = day.deliveries.flatMap((delivery) => {
			if (
				delivery.status !== "open" ||
				!delivery.deadline ||
				delivery.deadline.epochMilliseconds <= now
			)
				return [];
			return [formatOrderDeadline(day.date, delivery)];
		});
		return ["No lunch planned", ...new Set(deadlines)].join(" · ");
	}
	if (day.status !== "draft") return;
	const food = describeLunchItems(lunchUpdateItems(day.items));
	const price = formatPrice(priceLunch(day.items).totalPence);
	if (change.kind === "draft-replaced") {
		const previousFood = describeLunchItems(change.previousItems);
		return change.previousVendor
			? `${food} from ${day.vendor} · ${price}\nReplaces ${previousFood} from ${change.previousVendor}`
			: `${food} · ${price}\nReplaces ${previousFood}`;
	}
	if (change.kind === "draft-price-increased")
		return `${food} · Now ${price}, up from ${formatPrice(change.previousTotalPence)}`;
	return `${food} · ${price}`;
}

export function pendingLunchSummaries(plan: LunchPlan) {
	const now = Date.now();
	const changes = plan.days.flatMap((day) => {
		if (!day.pendingUpdate) return [];
		const { notificationGroupId, change } = day.pendingUpdate;
		const description = describeChange(day, change, now);
		return description
			? [
					{
						notificationGroupId,
						date: day.date,
						isDraft: day.status === "draft",
						description,
					},
				]
			: [];
	});
	const groups = Map.groupBy(changes, (update) => update.notificationGroupId);
	return Array.from(groups, ([notificationGroupId, updates]) => {
		const draftsOnly = updates.every((update) => update.isDraft);
		return {
			notificationGroupId,
			title: draftsOnly
				? updates.length === 1
					? "Draft order ready"
					: `${updates.length} draft orders ready`
				: "Lunch plan updated",
			lunches: updates.map(({ date, isDraft, description }) => ({
				date: date.toString(),
				text: `${formatDeliveryDate(date)} · ${isDraft && !draftsOnly ? "Draft order · " : ""}${description}`,
			})),
		};
	});
}
