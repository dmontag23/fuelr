import type { ModalView, RichTextText } from "@slack/types";
import {
	hasInconsistentCalories,
	lunchNutrition,
	type Nutrient,
	type NutritionFigures,
	nutrients,
} from "#src/lunch/nutrition.ts";
import {
	orderedLunchNutrition,
	orderTotalPence,
	receiptItems,
} from "#src/lunch/orders.ts";
import {
	type DraftLunch,
	type LunchDay,
	type NutritionGoal,
	priceLunch,
} from "#src/lunch/plan.ts";
import {
	boldText,
	formatDeliveryDate,
	formatPrice,
	optionList,
	planContext,
	richTextBlock,
} from "./format.ts";

const amountFormat = new Intl.NumberFormat("en-GB", {
	maximumFractionDigits: 3,
});

export function formatNutritionFigure(
	nutrient: Nutrient,
	figure: NonNullable<NutritionFigures[Nutrient]>,
) {
	const unit = nutrient === "calories" ? "kcal" : `g ${nutrient}`;
	return `${figure.estimated ? "~" : ""}${amountFormat.format(figure.amount)} ${unit}`;
}

export function goalFigures(
	figures: NutritionFigures | undefined,
	displayNutrients: readonly Nutrient[],
) {
	return displayNutrients
		.map((nutrient) => {
			const amount = figures?.[nutrient];
			if (amount) return formatNutritionFigure(nutrient, amount);
			return `${nutrient.charAt(0).toUpperCase() + nutrient.slice(1)} unavailable`;
		})
		.join(" · ");
}

export function draftGoalSummary(draft: DraftLunch) {
	if (!draft.nutritionGoals.length) return;
	const totals = lunchNutrition(priceLunch(draft.items).lines).totals;
	return goalFigures(
		totals,
		draft.nutritionGoals.map((goal) => goal.nutrient),
	);
}

export function missingGoalExplanation(
	goals: readonly NutritionGoal[],
	totals: NutritionFigures,
) {
	const missing = goals.filter(({ nutrient }) => !totals[nutrient]);
	if (!missing.length) return;
	const names = optionList.format(missing.map(({ nutrient }) => nutrient));
	const reason = `Feedr hasn’t provided enough information to calculate ${names} for this lunch.`;
	const firstKnown = goals.find(({ nutrient }) => totals[nutrient]);
	if (!firstKnown)
		return `${reason} No suitable lunch had a reliable total for your goals, so fuelr picked the first suitable main within your credit.`;
	if (firstKnown !== goals[0])
		return `${reason} fuelr compared lunches by ${firstKnown.nutrient} instead.`;
	return reason;
}

export function formatNutrition(
	figures: NutritionFigures | undefined,
	{
		isTotal = false,
		displayNutrients = nutrients,
	}: { isTotal?: boolean; displayNutrients?: readonly Nutrient[] } = {},
) {
	const amounts: string[] = [];
	const missing: string[] = [];
	for (const nutrient of displayNutrients) {
		const figure = figures?.[nutrient];
		if (figure) amounts.push(formatNutritionFigure(nutrient, figure));
		else missing.push(nutrient);
	}
	if (!amounts.length)
		return isTotal ? "Nutrition totals unavailable" : "Nutrition unavailable";
	if (missing.length) {
		const names = optionList.format(missing);
		const label = names.charAt(0).toUpperCase() + names.slice(1);
		const totals = isTotal ? (missing.length > 1 ? " totals" : " total") : "";
		amounts.push(`${label}${totals} unavailable`);
	}
	return amounts.join(" · ");
}

export const lunchNutritionAction = "lunch_nutrition";
export const nutritionLabelWarning =
	"⚠️ Feedr’s calories don’t match the listed protein, carbs, and fat.";
export const lunchNutritionTitle = "Nutrition for this lunch";
export const estimateLegend =
	"~ means fuelr used an estimate. Other figures come from Feedr.";
export const estimatesUnavailableMessage =
	"fuelr couldn’t estimate some missing nutrition figures. Feedr’s figures are still available.";

export function lunchNutritionView(day: LunchDay): ModalView | undefined {
	if (day.status === "draft") {
		const { lines, totalPence } = priceLunch(day.items);
		return nutritionDialog(day.date, lunchNutrition(lines), totalPence);
	}
	if (day.status === "ordered") {
		return nutritionDialog(
			day.date,
			orderedLunchNutrition(day.items),
			orderTotalPence(day.items),
		);
	}
	if (
		day.status !== "purchase" ||
		day.purchaseStatus === "checking" ||
		day.purchaseStatus === "pending"
	)
		return;
	const receipt = day.evidence?.receipt;
	if (!receipt) return;
	const items = receiptItems(day.review, receipt);
	if (items.length)
		return nutritionDialog(
			day.date,
			orderedLunchNutrition(items),
			receipt.subtotalPence,
		);
}

function nutritionDialog(
	date: Temporal.PlainDate,
	{ portions, totals, ambiguousChoices }: ReturnType<typeof lunchNutrition>,
	totalPence: number | undefined,
): ModalView {
	const food: RichTextText[] = [];
	let hasEstimates = false;
	let hasFeedrFigures = false;
	for (const portion of portions) {
		const { name, quantity, costPence, figures, isOption } = portion;
		const price =
			costPence === undefined ? "Price unavailable" : formatPrice(costPence);
		const label = quantity > 1 ? `${quantity} × ${name}` : name;
		if (food.length)
			food.push({ type: "text", text: isOption ? "\n" : "\n\n" });
		const contribution = isOption ? portion.nutritionContribution : undefined;
		if (contribution === "no-food") {
			food.push(boldText(`• ${label}`), { type: "text", text: ` · ${price}` });
			continue;
		}
		food.push(boldText(isOption ? `• ${label}` : label), {
			type: "text",
			text: ` · ${price}\n${formatNutrition(figures)}`,
		});
		if (hasInconsistentCalories(portion.nutritionPerServing))
			food.push({ type: "text", text: `\n${nutritionLabelWarning}` });
		if (contribution) {
			const includedNutrients = nutrients.filter(
				(nutrient) => contribution[nutrient] === "included",
			);
			if (includedNutrients.length) {
				food.push({
					type: "text",
					text:
						includedNutrients.length === nutrients.length
							? `\nThe dish’s figures already include ${name}.`
							: `\nThe dish already includes ${optionList.format(includedNutrients)} from ${name}.`,
				});
			}
		}
		for (const figure of Object.values(figures)) {
			if (figure.estimated) hasEstimates = true;
			else hasFeedrFigures = true;
		}
	}
	const blocks: ModalView["blocks"] = [
		planContext(formatDeliveryDate(date)),
		richTextBlock(food),
	];
	if (portions.length > 1) {
		const total =
			totalPence === undefined
				? "Lunch total"
				: `Lunch total · ${formatPrice(totalPence)}`;
		blocks.push(
			{ type: "divider" },
			richTextBlock([
				boldText(total),
				{
					type: "text",
					text: `\n${formatNutrition(totals, { isTotal: true })}`,
				},
			]),
		);
	}
	if (ambiguousChoices.size) {
		blocks.push(
			planContext(
				`Feedr doesn’t say whether the dish’s figures include ${optionList.format(ambiguousChoices)}. fuelr omits totals that could count the same food twice.`,
			),
		);
	}
	if (hasEstimates) blocks.push(planContext(estimateLegend));
	else if (hasFeedrFigures)
		blocks.push(planContext("Nutrition figures from Feedr."));
	return {
		type: "modal",
		title: { type: "plain_text", text: lunchNutritionTitle },
		close: { type: "plain_text", text: "Back to lunch" },
		blocks,
	};
}
