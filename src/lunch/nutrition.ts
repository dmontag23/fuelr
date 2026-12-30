import { z } from "zod";

const nutrient = z.enum(["calories", "protein", "carbs", "fat"]);
export const nutrients = nutrient.options;
export type Nutrient = z.infer<typeof nutrient>;

// Adding decimal amounts can turn an exact target of 499.9 kcal into 499.90000000000003.
export function sameNutritionAmount(left: number, right: number) {
	return left === right || Math.abs(left - right) <= 1e-9;
}

// Calories are in kcal. Protein, carbs, and fat are in grams.
export const nutritionFigures = z.partialRecord(
	nutrient,
	z.object({
		amount: z.number().nonnegative(),
		estimated: z.boolean().optional(),
	}),
);
export type NutritionFigures = z.infer<typeof nutritionFigures>;

// Fibre and rounding can explain small differences. Flag only large gaps
// within one published serving, never a guess or a sum across dishes.
export function hasInconsistentCalories(figures?: NutritionFigures) {
	const { calories, protein, carbs, fat } = figures ?? {};
	if (!calories || !protein || !carbs || !fat) return false;
	if (
		calories.estimated ||
		protein.estimated ||
		carbs.estimated ||
		fat.estimated
	)
		return false;
	const expectedCalories = 4 * (protein.amount + carbs.amount) + 9 * fat.amount;
	const difference = Math.abs(calories.amount - expectedCalories);
	return difference > 50 && difference > calories.amount * 0.25;
}

// An opt-out adds no food. For a food choice, a missing entry means
// the vendor might already have counted that nutrient in the dish.
export const optionContribution = z.union([
	z.literal("no-food"),
	z.partialRecord(nutrient, z.enum(["included", "additional"])),
]);
export type OptionContribution = z.infer<typeof optionContribution>;

interface Portion {
	name: string;
	quantity: number;
	costPence?: number;
	nutritionPerServing?: NutritionFigures;
}

interface Dish extends Portion {
	options: readonly (Portion & {
		nutritionContribution?: OptionContribution;
	})[];
}

function portionFigures({ quantity, nutritionPerServing }: Portion) {
	const figures: NutritionFigures = {};
	for (const nutrient of nutrients) {
		const figure = nutritionPerServing?.[nutrient];
		if (figure)
			figures[nutrient] = { ...figure, amount: figure.amount * quantity };
	}
	return figures;
}

export function lunchNutrition(dishes: readonly Dish[]) {
	const portions = dishes.flatMap((dish) => [
		{ ...dish, figures: portionFigures(dish), isOption: false as const },
		...dish.options.map((option) => ({
			...option,
			figures: portionFigures(option),
			dishFigures: dish.nutritionPerServing,
			isOption: true as const,
		})),
	]);
	const totals: NutritionFigures = {};
	const estimatedAmounts: Partial<Record<Nutrient, number>> = {};
	const ambiguousChoices = new Set<string>();
	for (const nutrient of nutrients) {
		let amount = 0;
		let estimatedAmount: number | undefined;
		let complete = portions.length > 0;
		for (const portion of portions) {
			const figure = portion.figures[nutrient];
			if (portion.isOption) {
				if (portion.nutritionContribution === "no-food") continue;
				const contribution = portion.nutritionContribution?.[nutrient];
				if (contribution === "included") continue;
				// A known zero gives the same total either way.
				if (!contribution && (figure?.amount !== 0 || figure.estimated)) {
					if (portion.dishFigures?.[nutrient])
						ambiguousChoices.add(portion.name);
					complete = false;
					continue;
				}
			}
			if (!figure) {
				complete = false;
				continue;
			}
			amount += figure.amount;
			if (figure.estimated)
				estimatedAmount = (estimatedAmount ?? 0) + figure.amount;
		}
		if (!complete) continue;
		totals[nutrient] = { amount, estimated: estimatedAmount !== undefined };
		if (estimatedAmount !== undefined)
			estimatedAmounts[nutrient] = estimatedAmount;
	}
	return { portions, totals, estimatedAmounts, ambiguousChoices };
}
