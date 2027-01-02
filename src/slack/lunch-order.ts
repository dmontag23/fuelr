import type { ModalView, SectionBlock } from "@slack/types";
import {
	type LunchUpdateItem,
	sameLunchItems,
} from "#src/lunch/lunch-updates.ts";
import {
	type LunchOrderDay,
	type OrderedFoodWarning,
	type OrderedItem,
	orderTotalPence,
} from "#src/lunch/orders.ts";
import type { LunchDay } from "#src/lunch/plan.ts";
import type { DietaryPreference } from "#src/lunch/restrictions.ts";
import {
	allergenList,
	describeDietaryPreferences,
	foodLabelName,
	profileSettingNames,
} from "./food-labels.ts";
import {
	creditSummary,
	formatDeliveryDate,
	formatDeliveryWindow,
	formatItemDescription,
	formatPrice,
	optionList,
	plainTextSections,
	planContext,
} from "./format.ts";

export const orderLabels = {
	ordered: "✅ Ordered on Feedr",
	cancelled: "❌ Cancelled on Feedr",
	"order-unknown": "❔ Couldn’t check order",
} satisfies Record<LunchOrderDay["status"], string>;

export function showsOrderStatus(day: LunchDay): day is LunchOrderDay {
	return Object.hasOwn(orderLabels, day.status);
}

function itemWithQuantity({
	name,
	quantity,
}: {
	name: string;
	quantity: number;
}) {
	return quantity === 1 ? name : `${quantity} × ${name}`;
}

export function describeOrderedItem(
	item: LunchUpdateItem & Pick<OrderedItem, "costPence">,
	showPrice = false,
) {
	const name = itemWithQuantity(item);
	return formatItemDescription(
		showPrice ? `${name} · ${priceLabel(item.costPence)}` : name,
		item.options.map((option) => ({ name: itemWithQuantity(option) })),
	);
}

export function describeLunchItems(items: readonly LunchUpdateItem[]) {
	return optionList.format(
		items.map((item) => describeOrderedItem(item).replaceAll("\n", " ")),
	);
}

function foodSection(text: string): SectionBlock {
	return { type: "section", text: { type: "plain_text", text } };
}

function priceLabel(costPence: number | undefined) {
	return costPence === undefined ? "Price unavailable" : formatPrice(costPence);
}

type OrderedLunchDay = Extract<LunchDay, { status: "ordered" }>;

function orderAmounts(day: OrderedLunchDay) {
	const totalPence = orderTotalPence(day.items);
	const total =
		totalPence === undefined
			? "Total unavailable"
			: `${formatPrice(totalPence)} total`;
	if (day.orderingStatus === "open" && day.creditPence !== undefined) {
		const creditLeft = creditSummary(day);
		return { homeText: creditLeft, dialogText: `${total}\n*${creditLeft}*` };
	}
	const credit =
		day.creditPence === undefined
			? creditSummary(day)
			: `${formatPrice(day.creditPence)} unused credit`;
	return { homeText: total, dialogText: `*${total}*\n${credit}` };
}

function orderChange(day: OrderedLunchDay) {
	// After a scheduled check, Feedr already lists the replacement when
	// the user opens Home. Show what changed before retiring the update.
	const change = day.pendingUpdate?.change;
	const previousItems =
		change?.kind === "order-changed" ? change.previousItems : day.previousItems;
	if (!previousItems || sameLunchItems(previousItems, day.items)) return;
	return `Previously ${describeLunchItems(previousItems)}`;
}

function cancellationMessage({
	date,
	schedule,
}: Extract<LunchDay, { status: "cancelled" }>) {
	const weekday = date.toLocaleString("en-GB", { weekday: "long" });
	const cancelled = `Feedr no longer lists your order for ${weekday}.`;
	return schedule === "cancelled"
		? `${cancelled} Choose *Plan this day* to get a new draft order.`
		: cancelled;
}

const unlabelledFoodList = new Intl.ListFormat("en", { type: "disjunction" });

export function orderWarningDetails(
	warnings: readonly OrderedFoodWarning[],
	weekday: string,
) {
	const messages = new Set<string>();
	const foodsByMissingLabel = new Map<DietaryPreference, Set<string>>();
	for (const { foodName, conflict } of warnings) {
		switch (conflict.reason) {
			case "allergy":
				messages.add(
					`The vendor lists ${allergenList(conflict.allergens)} in the ${foodName} you ordered for ${weekday}.`,
				);
				break;
			case "diet":
				for (const preference of conflict.missingLabels)
					foodsByMissingLabel
						.getOrInsertComputed(preference, () => new Set())
						.add(foodName);
				break;
			case "unknown-allergens":
				messages.add(
					`fuelr couldn’t check ${foodName} against your allergies. The allergen information is missing.`,
				);
				break;
			case "unknown-dietaries":
				messages.add(
					`fuelr couldn’t check ${foodName} against your dietary preferences. Its dietary information is unavailable.`,
				);
				break;
			case "incomplete-profile":
				messages.add(
					`fuelr couldn’t check ${profileSettingNames[conflict.missing]} on Feedr. Choose Try again on Home to check Feedr now.`,
				);
		}
	}
	if (foodsByMissingLabel.size) {
		messages.add(describeDietaryPreferences(foodsByMissingLabel.keys()));
		for (const [preference, foods] of foodsByMissingLabel)
			messages.add(
				`The vendor hasn’t labelled ${unlabelledFoodList.format(foods)} as ${foodLabelName(preference)}.`,
			);
	}
	return messages;
}

const warningHeading = {
	ordered: "⚠️ Check your order",
	"order-unknown": "⚠️ Check your last known order",
};

export function orderWarningSummary(warnings: readonly OrderedFoodWarning[]) {
	const reasons = new Set(warnings.map(({ conflict }) => conflict.reason));
	if (reasons.has("allergy"))
		return "The vendor lists at least one of your allergens.";
	if (reasons.has("diet"))
		return "This lunch may not meet the dietary preferences you saved on Feedr.";
	if (reasons.has("unknown-allergens"))
		return "Feedr didn’t provide allergen information for every item.";
	if (reasons.has("unknown-dietaries"))
		return "Feedr didn’t provide dietary information for every item.";
	const conflict = warnings[0]?.conflict;
	if (conflict?.reason === "incomplete-profile")
		return `fuelr couldn’t check ${profileSettingNames[conflict.missing]} on Feedr.`;
}

export function orderSummary(day: Extract<LunchDay, LunchOrderDay>) {
	const status = orderLabels[day.status];
	if (day.status === "cancelled")
		return { status, details: [planContext("No replacement planned.")] };
	const warningText = orderWarningSummary(day.foodWarnings);
	const warning = warningText
		? [foodSection(`${warningHeading[day.status]}. ${warningText}`)]
		: [];
	if (day.status === "order-unknown")
		return {
			status,
			details: [
				...warning,
				planContext("Choose Try again to check the order on Feedr."),
			],
		};
	const vendors = new Set(
		day.items.map((item) => item.vendor?.name ?? "Vendor unknown"),
	);
	const amounts = orderAmounts(day);
	const details = [
		...warning,
		foodSection(
			day.items
				.map((item) =>
					item.options.length > 2
						? itemWithQuantity(item)
						: describeOrderedItem(item),
				)
				.join("\n"),
		),
		planContext(`${optionList.format([...vendors])} · ${amounts.homeText}`),
	];
	const change = orderChange(day);
	if (change) details.push(planContext(change));
	return { status, details };
}

function orderedItemBlocks(order: OrderedLunchDay, office: string) {
	const blocks = [];
	let previousDelivery: string | undefined;
	for (const item of order.items) {
		const deliveryTime = item.delivery
			? formatDeliveryWindow(
					Temporal.PlainTime.from(item.delivery.start),
					Temporal.PlainTime.from(item.delivery.end),
				)
			: "Delivery time unknown";
		const vendor = item.vendor?.name ?? "Vendor unknown";
		const delivery = `${vendor} → ${office} · ${deliveryTime}`;
		if (delivery !== previousDelivery) {
			blocks.push(planContext(delivery));
			previousDelivery = delivery;
		}
		blocks.push(foodSection(describeOrderedItem(item, true)));
		if (order.soldOutOrderItemIds.has(item.feedrOrderItemId))
			blocks.push(
				planContext(
					`${item.name} is still ordered. It’s sold out, so you may not get it back if you cancel.`,
				),
			);
	}
	return blocks;
}

export function lunchOrderView(
	day: Extract<LunchDay, LunchOrderDay>,
	office: string,
): ModalView {
	const view: ModalView = {
		type: "modal",
		title: {
			type: "plain_text",
			text:
				day.status === "order-unknown"
					? "Order status unknown"
					: day.status === "ordered"
						? "Ordered on Feedr"
						: "Cancelled on Feedr",
		},
		close: { type: "plain_text", text: "Close" },
		blocks: [
			{
				type: "section",
				text: {
					type: "mrkdwn",
					text: `*${formatDeliveryDate(day.date)} ${day.date.year}*`,
				},
			},
		],
	};
	if (day.status !== "cancelled" && day.foodWarnings.length) {
		const weekday = day.date.toLocaleString("en-GB", { weekday: "long" });
		const warnings = orderWarningDetails(day.foodWarnings, weekday);
		view.blocks.push(
			...plainTextSections(
				[warningHeading[day.status], ...warnings].join("\n"),
			),
		);
		if (day.status === "ordered")
			view.blocks.push(
				planContext("fuelr hasn’t changed your order on Feedr."),
			);
		view.blocks.push({ type: "divider" });
	}
	if (day.status === "order-unknown") {
		view.blocks.push(
			foodSection(
				day.problem === "office-unknown"
					? "Feedr didn’t confirm which office this order is for. Check the delivery address on Feedr."
					: "fuelr couldn’t verify your order. Choose Try again on Home to check Feedr now.",
			),
		);
	} else if (day.status === "cancelled") {
		view.blocks.push({
			type: "section",
			text: { type: "mrkdwn", text: cancellationMessage(day) },
		});
		if (day.creditPence !== undefined)
			view.blocks.push(planContext(creditSummary(day)));
	} else {
		view.blocks.push(...orderedItemBlocks(day, office));
		const change = orderChange(day);
		if (change) view.blocks.push(planContext(change));
		const amounts = orderAmounts(day);
		view.blocks.push(
			{ type: "divider" },
			{
				type: "section",
				text: { type: "mrkdwn", text: amounts.dialogText },
			},
		);
	}
	return view;
}
