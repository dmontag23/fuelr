import type {
	ContextBlock,
	KnownBlock,
	LayoutBlock,
	ModalView,
	SectionBlock,
} from "@slack/types";
import { z } from "zod";
import {
	hasInconsistentCalories,
	lunchNutrition,
	type NutritionFigures,
	sameNutritionAmount,
} from "#src/lunch/nutrition.ts";
import {
	type DraftLunch,
	type PricedLunchItem,
	priceLunch,
} from "#src/lunch/plan.ts";
import { parseSlackJson } from "./dialog.ts";
import {
	formatDeliveryDate,
	formatDeliveryWindow,
	formatItemDescription,
	formatPrice,
	optionList,
	plainTextSections,
	planContext,
} from "./format.ts";
import {
	estimateLegend,
	formatNutritionFigure,
	missingGoalExplanation,
} from "./nutrition.ts";

export const orderDates = z
	.array(z.iso.date())
	.min(1)
	.refine((dates) => new Set(dates).size === dates.length);

export const groupReviewMetadata = z.object({
	linkId: z.uuid(),
	dates: orderDates,
});

// A date can drop out while a review is open. Keep the original list for
// the results screen. Only the saved review can authorise a purchase.
export function readReviewContext(metadata: string | undefined) {
	const linkId = z.uuid().safeParse(metadata);
	if (linkId.success) return { linkId: linkId.data, dates: undefined };
	return groupReviewMetadata.safeParse(parseSlackJson(metadata)).data;
}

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

function nutritionSummary(
	{ nutritionGoals }: DraftLunch,
	nutritionTotals: NutritionFigures,
	grouped: boolean,
) {
	if (!nutritionGoals.length) return;
	function goalLine(figure: string, comparison: string) {
		return `*${figure}*${grouped ? " · " : "\n"}${comparison}`;
	}
	return nutritionGoals
		.map(({ nutrient, target }) => {
			const total = nutritionTotals[nutrient];
			if (!total) {
				const nutrientName =
					nutrient.charAt(0).toUpperCase() + nutrient.slice(1);
				return goalLine(nutrientName, "Unavailable");
			}

			const unit = nutrient === "calories" ? "kcal" : "g";
			const heading = formatNutritionFigure(nutrient, total);
			if (typeof target === "string") {
				const direction = target === "maximise" ? "Maximise" : "Minimise";
				return goalLine(heading, `${direction} ${nutrient}`);
			}
			if (sameNutritionAmount(total.amount, target))
				return goalLine(heading, "🎯 On target");
			const difference = Math.abs(total.amount - target);
			const tolerance = target * 0.1;
			if (difference < tolerance || sameNutritionAmount(difference, tolerance))
				return goalLine(heading, `🎯 On target (${target} ${unit})`);
			const comparison = total.amount > target ? "↑ Above" : "↓ Below";
			return goalLine(heading, `${comparison} your ${target} ${unit} goal`);
		})
		.join(grouped ? "\n" : "\n\n");
}

function remainingCredit(draft: DraftLunch, totalPence: number) {
	const remainingCreditPence = draft.creditPence - totalPence;
	const lunchCredit = formatPrice(draft.creditPence);
	return remainingCreditPence < 0
		? `${formatPrice(-remainingCreditPence)} over your ${lunchCredit} lunch credit`
		: `${formatPrice(remainingCreditPence)} of ${lunchCredit} credit left`;
}

function reviewSummary(
	totalPence: number,
	creditSummary: string,
	nutrition: string | undefined,
) {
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

function optionDescription(option: PricedLunchItem["options"][number]) {
	const quantity = option.quantity > 1 ? `${option.quantity} × ` : "";
	const group = option.optionGroup ? ` ${option.optionGroup}` : "";
	return `${quantity}${option.name}${group}`;
}

function reviewItem({ quantity, name, costPence, options }: PricedLunchItem) {
	const description = formatItemDescription(`*${quantity} × ${name}*`, options)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");

	const includedOptionLabels: string[] = [];
	const optionCharges: string[] = [];
	for (const option of options) {
		const optionLabel = optionDescription(option);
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

function itemAndOptionPrices(item: PricedLunchItem) {
	const food = [
		`${item.quantity} × ${item.name} · ${formatPrice(item.costPence)}`,
	];
	for (const option of item.options) {
		const price = option.costPence ? formatPrice(option.costPence) : "Included";
		food.push(`• ${optionDescription(option)} · ${price}`);
	}
	return food.join("\n");
}

function reviewBlocks(
	draft: DraftLunch,
	office: string,
	grouped: boolean,
): KnownBlock[] {
	const { lines, totalPence } = priceLunch(draft.items);
	const { totals, portions } = draft.nutritionGoals.length
		? lunchNutrition(lines)
		: { totals: {}, portions: [] };
	const suspectLabels = portions
		.filter((portion) => hasInconsistentCalories(portion.nutritionPerServing))
		.map((portion) => portion.name);
	const explanation = missingGoalExplanation(draft.nutritionGoals, totals);
	const showsEstimate = draft.nutritionGoals.some(
		({ nutrient }) => totals[nutrient]?.estimated,
	);
	const date = `${formatDeliveryDate(draft.date)} ${draft.date.year}`;
	const delivery = formatDeliveryWindow(draft.deliveryStart, draft.deliveryEnd);
	const credit = remainingCredit(draft, totalPence);
	const nutrition = nutritionSummary(draft, totals, grouped);
	// Keep each lunch together on phones when several dates share a review.
	const details: KnownBlock[] = grouped
		? [
				...plainTextSections(lines.map(itemAndOptionPrices).join("\n")),
				{
					type: "section",
					text: {
						type: "mrkdwn",
						text: [`*${formatPrice(totalPence)} total* · ${credit}`, nutrition]
							.filter(Boolean)
							.join("\n"),
					},
				},
			]
		: [...lines.map(reviewItem), reviewSummary(totalPence, credit, nutrition)];
	return [
		{
			type: "section",
			text: { type: "mrkdwn", text: `*${date}* · ${delivery}` },
		},
		planContext(`${draft.vendor} → ${office}`),
		...details,
		...(suspectLabels.length
			? [
					planContext(
						`⚠️ Feedr’s calories don’t match the listed protein, carbs, and fat for ${optionList.format(suspectLabels)}.`,
					),
				]
			: []),
		...(showsEstimate ? [planContext(estimateLegend)] : []),
		...(explanation ? [planContext(explanation)] : []),
	];
}

export function orderReviewView(
	draft: DraftLunch,
	office: string,
	grouped = false,
): ModalView {
	return {
		type: "modal",
		title: { type: "plain_text", text: "Review order" },
		close: { type: "plain_text", text: "Close" },
		blocks: reviewBlocks(draft, office, grouped),
	};
}
