import type { ModalView, SectionBlock } from "@slack/types";
import {
	type LunchOrder,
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
	formatSlackTime,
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

function describeOrderedItem(item: OrderedItem, showPrice = false) {
	const name = itemWithQuantity(item);
	return formatItemDescription(
		showPrice ? `${name} · ${priceLabel(item.costPence)}` : name,
		item.options.map((option) => ({ name: itemWithQuantity(option) })),
	);
}

function foodSection(text: string): SectionBlock {
	return { type: "section", text: { type: "plain_text", text } };
}

function priceLabel(costPence: number | undefined) {
	return costPence === undefined ? "Price unavailable" : formatPrice(costPence);
}

type OrderedLunchDay = Extract<LunchOrderDay, { status: "ordered" }>;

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
	if (!day.previousItems) return;
	const before = day.previousItems
		.map((item) => describeOrderedItem(item))
		.sort();
	const after = day.items.map((item) => describeOrderedItem(item)).sort();
	if (before.join("\n") !== after.join("\n"))
		return `Previously ${optionList.format(before).replaceAll("\n", " ")}`;
}

function cancellationMessage(date: Temporal.PlainDate) {
	const weekday = date.toLocaleString("en-GB", { weekday: "long" });
	return `Feedr no longer lists your order for ${weekday}. fuelr won’t prepare a replacement automatically.`;
}

const unlabelledFoodList = new Intl.ListFormat("en", { type: "disjunction" });

function orderWarningDetails(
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
					`fuelr couldn’t check ${profileSettingNames[conflict.missing]} on Feedr. Choose Refresh plan on Home to try again.`,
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

function orderWarningSummary(warnings: readonly OrderedFoodWarning[]) {
	const reasons = new Set(warnings.map(({ conflict }) => conflict.reason));
	if (reasons.has("allergy"))
		return "⚠️ Check your order. The vendor lists at least one of your allergens.";
	if (reasons.has("diet"))
		return "⚠️ Check your order. This lunch may not meet the dietary preferences you saved on Feedr.";
	if (reasons.has("unknown-allergens"))
		return "⚠️ Check your order. Feedr didn’t provide allergen information for every item.";
	if (reasons.has("unknown-dietaries"))
		return "⚠️ Check your order. Feedr didn’t provide dietary information for every item.";
	const conflict = warnings[0]?.conflict;
	if (conflict?.reason === "incomplete-profile")
		return `⚠️ Check your order. fuelr couldn’t check ${profileSettingNames[conflict.missing]} on Feedr.`;
}

export function orderSummary(day: LunchOrderDay) {
	const status = orderLabels[day.status];
	if (day.status === "cancelled")
		return { status, details: [planContext("No replacement planned.")] };
	const warningText = orderWarningSummary(day.foodWarnings);
	const warning = warningText ? [foodSection(warningText)] : [];
	if (day.status === "order-unknown")
		return {
			status,
			details: [
				...warning,
				planContext("Choose Refresh plan to check Feedr again."),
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

function orderedItemBlocks(
	order: LunchOrder,
	office: string,
	soldOutOrderItemIds?: ReadonlySet<number>,
) {
	if (order.status === "cancelled") return [planContext(orderLabels.cancelled)];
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
		if (soldOutOrderItemIds?.has(item.feedrOrderItemId))
			blocks.push(
				planContext(
					`${item.name} is still ordered. It’s sold out, so you may not get it back if you cancel.`,
				),
			);
	}
	return blocks;
}

export function lunchOrderView(day: LunchOrderDay, office: string): ModalView {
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
		const heading =
			day.status === "ordered"
				? "⚠️ Check your order"
				: "⚠️ Check your last known order";
		view.blocks.push(...plainTextSections([heading, ...warnings].join("\n")));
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
					: "fuelr couldn’t verify your order. Choose Refresh plan on Home to try again.",
			),
		);
		if (day.lastCheck)
			view.blocks.push(
				{ type: "divider" },
				{
					type: "section",
					text: {
						type: "mrkdwn",
						text: `Last checked ${formatSlackTime(day.lastCheck.checkedAt, "date-and-time")}`,
					},
				},
				...orderedItemBlocks(day.lastCheck.order, office),
			);
	} else if (day.status === "cancelled") {
		view.blocks.push(foodSection(cancellationMessage(day.date)));
		if (day.creditPence !== undefined)
			view.blocks.push(planContext(creditSummary(day)));
	} else {
		view.blocks.push(
			...orderedItemBlocks(day, office, day.soldOutOrderItemIds),
		);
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
