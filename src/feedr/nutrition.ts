import { z } from "zod";
import {
	type Nutrient,
	type NutritionFigures,
	nutrients,
	type OptionContribution,
} from "#src/lunch/nutrition.ts";

const nutrientAmount = z.number().nonnegative().nullish().catch(undefined);
export const feedrNutrition = z.object({
	macros_kcal: nutrientAmount,
	macros_protein: nutrientAmount,
	macros_carbs: nutrientAmount,
	macros_fat: nutrientAmount,
});
export const nutritionFields = Object.keys(feedrNutrition.shape).join(" ");

const nutrientFields = {
	calories: "macros_kcal",
	protein: "macros_protein",
	carbs: "macros_carbs",
	fat: "macros_fat",
} satisfies Record<Nutrient, keyof typeof feedrNutrition.shape>;

export function readNutritionPerServing(
	food: z.output<typeof feedrNutrition> | null | undefined,
) {
	if (!food) return;
	const figures: NutritionFigures = {};
	for (const nutrient of nutrients) {
		const amount = food[nutrientFields[nutrient]];
		if (amount != null) figures[nutrient] = { amount };
	}
	if (Object.keys(figures).length) return figures;
}

// Order history needs the alternatives as well as the selected item to tell
// whether the user could order the dish without paying for an extra.
const requiredText = z.string().trim().min(1);
export const nutritionOptionGroup = z.object({
	name: requiredText,
	minQty: z.int().nonnegative(),
	items: z.array(
		z.object({
			price: z.int().nonnegative().nullish().catch(undefined),
			item: z.object({ _id: requiredText, name: requiredText }),
		}),
	),
});

const additionalFood = {
	calories: "additional",
	protein: "additional",
	carbs: "additional",
	fat: "additional",
} satisfies OptionContribution;

export function optionNutritionContribution(
	group: z.output<typeof nutritionOptionGroup>,
	selectedItemId: string,
): OptionContribution | undefined {
	if (
		group.minQty > 1 ||
		/\b(?:swap|replace|remove|substitute|upgrade)\b/i.test(group.name)
	)
		return;

	// A required question can still offer the plain dish. "No dressing"
	// alongside a free dressing could remove something already counted.
	const subject = group.name
		.toLowerCase()
		.replace(/^(?:(?:choose|select|pick) )?(?:your )?/, "")
		.replace(/\?$/, "");
	const optOut = group.items.find(
		({ price, item }) =>
			price === 0 && item.name.toLowerCase() === `no ${subject}`,
	);
	if (
		optOut &&
		group.items.length > 1 &&
		group.items.every(
			(choice) =>
				choice === optOut || (choice.price != null && choice.price > 0),
		)
	) {
		return selectedItemId === optOut.item._id ? "no-food" : additionalFood;
	}

	if (
		group.minQty === 0 &&
		/^(?:add|extra)\b|\b(?:add[- ]?ons?|extras)\b/i.test(group.name)
	)
		return additionalFood;
}

// The calendar, menu, and receipts nest food at different depths. Ignore
// only the figure Feedr couldn't read so the rest of the lunch stays usable.
export function discardFailedNutritionField(
	user: unknown,
	path?: (string | number)[],
) {
	const field = path?.at(-1);
	if (
		path?.[0] !== "me" ||
		typeof field !== "string" ||
		!Object.hasOwn(feedrNutrition.shape, field)
	)
		return false;
	let food: unknown = user;
	for (const key of path.slice(1, -1)) {
		if (!food || typeof food !== "object" || !Object.hasOwn(food, key))
			return true;
		food = Reflect.get(food, key);
	}
	if (food && typeof food === "object") Reflect.deleteProperty(food, field);
	return true;
}
