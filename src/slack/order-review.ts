import type {
	ContextBlock,
	KnownBlock,
	LayoutBlock,
	ModalView,
	SectionBlock,
} from "@slack/types";
import {
	hasInconsistentCalories,
	lunchNutrition,
	type NutritionFigures,
	sameNutritionAmount,
} from "#src/lunch/nutrition.ts";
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
import {
	estimateLegend,
	formatNutritionFigure,
	missingGoalExplanation,
} from "./nutrition.ts";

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
) {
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
			const heading = formatNutritionFigure(nutrient, total);
			if (typeof target === "string") {
				const direction = target === "maximise" ? "Maximise" : "Minimise";
				return `*${heading}*\n${direction} ${nutrient}`;
			}
			if (sameNutritionAmount(total.amount, target))
				return `*${heading}*\n🎯 On target`;
			const difference = Math.abs(total.amount - target);
			const tolerance = target * 0.1;
			if (difference < tolerance || sameNutritionAmount(difference, tolerance))
				return `*${heading}*\n🎯 On target (${target} ${unit})`;
			const comparison = total.amount > target ? "↑ Above" : "↓ Below";
			return `*${heading}*\n${comparison} your ${target} ${unit} goal`;
		})
		.join("\n\n");
}

function reviewSummary(
	draft: DraftLunch,
	totalPence: number,
	nutritionTotals: NutritionFigures,
) {
	const remainingCreditPence = draft.creditPence - totalPence;
	const lunchCredit = formatPrice(draft.creditPence);
	const creditSummary =
		remainingCreditPence < 0
			? `${formatPrice(-remainingCreditPence)} over your ${lunchCredit} lunch credit`
			: `${formatPrice(remainingCreditPence)} of ${lunchCredit} credit left`;
	const nutrition = nutritionSummary(draft, nutritionTotals);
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
	return [
		{
			type: "section",
			text: { type: "mrkdwn", text: `*${date}* · ${delivery}` },
		},
		planContext(`${draft.vendor} → ${office}`),
		...lines.map(reviewItem),
		reviewSummary(draft, totalPence, totals),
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
	account: LunchPlan["account"],
): ModalView {
	return {
		type: "modal",
		title: { type: "plain_text", text: "Review order" },
		close: { type: "plain_text", text: "Close" },
		blocks: [
			...reviewBlocks(draft, account.office),
			fullMenuButton(
				account.officeId,
				draft.feedrMenuDate,
				draft.nutritionGoals,
			),
		],
	};
}
