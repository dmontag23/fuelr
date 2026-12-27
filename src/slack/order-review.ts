import type {
	ContextBlock,
	KnownBlock,
	LayoutBlock,
	ModalView,
	SectionBlock,
} from "@slack/types";
import {
	type DraftLunch,
	type LunchPlan,
	type PricedLunchItem,
	priceLunch,
} from "#src/lunch/plan.ts";
import {
	formatDeliveryDate,
	formatDeliveryWindow,
	formatItemDescription,
	formatPrice,
	optionList,
	planContext,
} from "./format.ts";
import { fullMenuButton } from "./lunch-menu.ts";

// Slack stacks these columns on phones. Keep each pair together in one frame.
function reviewRow(
	label: string,
	left: SectionBlock,
	right: SectionBlock | ContextBlock,
): LayoutBlock {
	return {
		type: "layout",
		label,
		grid_lines: "outer",
		rows: [{ items: [{ block: left }, { block: right }] }],
		fallback: [{ type: "divider" }, left, right],
	};
}

function nutritionSummary({ nutritionGoals, nutritionTotals }: DraftLunch) {
	if (!nutritionGoals.length) return;
	return nutritionGoals
		.map(({ nutrient, target }) => {
			const total = nutritionTotals[nutrient];
			if (!total) {
				const nutrientName =
					nutrient.charAt(0).toUpperCase() + nutrient.slice(1);
				return `*${nutrientName}*\nUnavailable`;
			}

			const unit = nutrient === "calories" ? "kcal" : "g";
			const amount = `${total.estimated ? "~" : ""}${total.amount} ${unit}`;
			const heading =
				nutrient === "calories" ? amount : `${amount} ${nutrient}`;
			if (typeof target === "string") {
				const direction = target === "maximise" ? "Maximise" : "Minimise";
				return `*${heading}*\n${direction} ${nutrient}`;
			}
			const comparison =
				total.amount === target
					? "🎯 On target"
					: `Your goal is ${target} ${unit}`;
			return `*${heading}*\n${comparison}`;
		})
		.join("\n\n");
}

function reviewSummary(draft: DraftLunch, totalPence: number) {
	const remainingCreditPence = draft.creditPence - totalPence;
	const lunchCredit = formatPrice(draft.creditPence);
	const creditSummary =
		remainingCreditPence < 0
			? `${formatPrice(-remainingCreditPence)} over your ${lunchCredit} lunch credit`
			: `${formatPrice(remainingCreditPence)} of ${lunchCredit} credit left`;
	const nutrition = nutritionSummary(draft);
	const totalPrice = formatPrice(totalPence);
	const totalLabel = nutrition ? `${totalPrice} total` : totalPrice;
	return reviewRow(
		"Lunch summary",
		{
			type: "section",
			text: { type: "mrkdwn", text: nutrition ?? "*Lunch total*" },
		},
		{
			type: "section",
			text: { type: "mrkdwn", text: `*${totalLabel}*\n${creditSummary}` },
		},
	);
}

function reviewItem({ quantity, name, costPence, options }: PricedLunchItem) {
	const description = formatItemDescription(`*${quantity} × ${name}*`, options)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");

	const includedOptionLabels: string[] = [];
	const optionCharges: string[] = [];
	for (const option of options) {
		const quantityPrefix = option.quantity > 1 ? `${option.quantity} × ` : "";
		const groupSuffix = option.optionGroup ? ` ${option.optionGroup}` : "";
		const optionLabel = `${quantityPrefix}${option.name}${groupSuffix}`;
		if (option.costPence === 0) {
			includedOptionLabels.push(optionLabel);
		} else {
			optionCharges.push(`${formatPrice(option.costPence)} for ${optionLabel}`);
		}
	}
	let basePrice = formatPrice(costPence);
	if (includedOptionLabels.length) {
		basePrice += ` including ${optionList.format(includedOptionLabels)}`;
	} else if (optionCharges.length) {
		basePrice += " before extras";
	}
	return reviewRow(
		"Item and price",
		{
			type: "section",
			text: { type: "mrkdwn", text: description, verbatim: true },
		},
		{
			type: "context",
			elements: [
				{ type: "plain_text", text: [basePrice, ...optionCharges].join("\n") },
			],
		},
	);
}

function reviewBlocks(draft: DraftLunch, office: string): KnownBlock[] {
	const { lines, totalPence } = priceLunch(draft.items);
	const date = `${formatDeliveryDate(draft.date)} ${draft.date.year}`;
	const delivery = formatDeliveryWindow(draft.deliveryStart, draft.deliveryEnd);
	return [
		{
			type: "section",
			text: { type: "mrkdwn", text: `*${date}* · ${delivery}` },
		},
		planContext(`${draft.vendor} → ${office}`),
		...lines.map(reviewItem),
		reviewSummary(draft, totalPence),
	];
}

const draftUnavailable: SectionBlock = {
	type: "section",
	text: {
		type: "plain_text",
		text: "This draft is no longer available. Close this review and choose Refresh on Home.",
	},
};

export function orderReviewView(
	plan: LunchPlan,
	deliveryDate: string | undefined,
): ModalView {
	const day = plan.days.find((lunch) => lunch.date.toString() === deliveryDate);
	return {
		type: "modal",
		title: { type: "plain_text", text: "Review order" },
		close: { type: "plain_text", text: "Close" },
		blocks:
			day?.status === "draft"
				? [
						...reviewBlocks(day, plan.account.office),
						fullMenuButton(plan.account.officeId, day.feedrMenuDate),
					]
				: [draftUnavailable],
	};
}
