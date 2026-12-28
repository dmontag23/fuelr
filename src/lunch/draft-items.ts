import type { DraftCheckProblem, MainExclusion } from "./availability.ts";
import type { MenuItem } from "./menu.ts";
import type { LunchItem, LunchOption } from "./plan.ts";
import {
	checkRequiredChoices,
	type FeedrProfile,
	foodConflicts,
} from "./restrictions.ts";

type ChosenOption = Pick<LunchOption, "feedrGroupId" | "feedrOptionId">;

export interface ChosenItem {
	feedrOfferId: string;
	quantity: number;
	options?: readonly ChosenOption[];
}

export interface DraftItem {
	item: LunchItem;
	portionLimit: number;
	groups: {
		name: string;
		minimum: number;
		maximum: number;
		choices: LunchOption[];
	}[];
}

export function checkDraftItem(
	offer: MenuItem,
	profile: FeedrProfile,
): DraftItem | MainExclusion | { unchecked: DraftCheckProblem } {
	if (
		offer.stock === "sold-out" ||
		offer.orderLimit === 0 ||
		offer.quantityRemaining === 0
	)
		return { reason: "sold-out" };
	if (offer.stock === "unknown") return { unchecked: "stock" };
	const conflicts = foodConflicts(offer, profile);
	if (conflicts.length) return { reason: "food-labels", conflicts };
	if (offer.pricePence === undefined) return { unchecked: "price" };
	if (!offer.options) return { unchecked: "options" };

	const groups: DraftItem["groups"] = [];
	for (const group of offer.options) {
		const available = checkRequiredChoices(group, profile);
		if ("reason" in available)
			return available.reason === "unknown-stock"
				? { unchecked: "stock" }
				: available;
		const choices: LunchOption[] = [];
		for (const choice of available.choices) {
			if (choice.pricePence === undefined) continue;
			choices.push({
				feedrGroupId: group.id,
				feedrOptionId: choice.id,
				feedrItemId: choice.feedrItemId,
				name: choice.name,
				unitPricePence: choice.pricePence,
				nutritionPerServing: choice.nutritionPerServing,
				nutritionContribution: choice.nutritionContribution,
			});
		}
		if (choices.length < group.minimum) return { unchecked: "price" };
		groups.push({
			name: group.name,
			minimum: group.minimum,
			maximum: group.maximum ?? choices.length,
			choices,
		});
	}
	return {
		portionLimit: Math.min(
			offer.orderLimit ?? Infinity,
			offer.quantityRemaining ?? 1,
		),
		item: {
			feedrOfferId: offer.id,
			feedrItemId: offer.feedrItemId,
			name: offer.name,
			unitPricePence: offer.pricePence,
			nutritionPerServing: offer.nutritionPerServing,
			quantity: 1,
			options: [],
		},
		groups,
	};
}

function optionIndex(
	options: readonly ChosenOption[] | undefined,
	choice: ChosenOption,
) {
	return (options ?? []).findIndex(
		(option) =>
			option.feedrGroupId === choice.feedrGroupId &&
			option.feedrOptionId === choice.feedrOptionId,
	);
}

export function includesChosenItem(
	items: readonly LunchItem[],
	choice: ChosenItem,
) {
	return items.some(
		(item) =>
			item.feedrOfferId === choice.feedrOfferId &&
			item.quantity === choice.quantity &&
			(choice.options ?? []).every(
				(option) => optionIndex(item.options, option) >= 0,
			),
	);
}

// If the user chose Greens, keep it at today's price. The planner can
// still choose extras, but the bowl already has its one required base.
export function applyItemChoices(
	dish: DraftItem,
	choice: ChosenItem,
): DraftItem | undefined {
	if (
		!Number.isSafeInteger(choice.quantity) ||
		choice.quantity < 1 ||
		choice.quantity > dish.portionLimit
	)
		return;
	const options: LunchOption[] = [];
	const groups: DraftItem["groups"] = [];
	for (const group of dish.groups) {
		const selected = group.choices.filter(
			(option) => optionIndex(choice.options, option) >= 0,
		);
		if (selected.length > group.maximum) return;
		options.push(...selected);
		if (selected.some((option) => option.nutritionContribution === "no-food")) {
			if (selected.length > 1) return;
			continue;
		}
		if (selected.length < group.maximum)
			groups.push({
				name: group.name,
				minimum: Math.max(0, group.minimum - selected.length),
				maximum: group.maximum - selected.length,
				choices: group.choices.filter(
					(option) =>
						!selected.includes(option) &&
						(!selected.length || option.nutritionContribution !== "no-food"),
				),
			});
	}
	if (options.length !== (choice.options?.length ?? 0)) return;
	// Keep the order on the review even if the vendor rearranges its menu.
	options.sort(
		(a, b) => optionIndex(choice.options, a) - optionIndex(choice.options, b),
	);
	return {
		...dish,
		item: { ...dish.item, quantity: choice.quantity, options },
		groups,
	};
}

export function cheapestItem(
	{ item, groups }: DraftItem,
	previousItem?: LunchItem,
): LunchItem {
	const options: LunchOption[] = [...(item.options ?? [])];
	for (const group of groups) {
		if (!group.minimum) continue;
		// A change in menu order alone shouldn't switch Rice to another free base.
		const previousChoiceRank = (choice: LunchOption) => {
			const rank = optionIndex(previousItem?.options, choice);
			return rank < 0 ? (previousItem?.options?.length ?? 0) : rank;
		};
		const cheapest = group.choices.toSorted(
			(a, b) =>
				a.unitPricePence - b.unitPricePence ||
				previousChoiceRank(a) - previousChoiceRank(b),
		);
		options.push(...cheapest.slice(0, group.minimum));
	}
	return { ...item, options };
}
