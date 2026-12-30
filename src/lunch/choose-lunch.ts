import {
	applyItemChoices,
	type ChosenItem,
	cheapestItem,
	type DraftItem,
	includesChosenItem,
} from "./draft-items.ts";
import { isCondiment } from "./menu.ts";
import { lunchNutrition, sameNutritionAmount } from "./nutrition.ts";
import {
	type LunchItem,
	type LunchOption,
	type NutritionGoal,
	priceLunch,
} from "./plan.ts";

const goalTolerance = 0.1;

function rankLunch<const Items extends readonly LunchItem[]>(
	items: Items,
	goals: readonly NutritionGoal[],
	additions: number,
	isPreviousDraft = false,
) {
	const { lines, totalPence } = priceLunch(items);
	const firstGoal = goals[0];
	const nutrition = firstGoal && lunchNutrition(lines);
	const totals = nutrition?.totals ?? {};
	const estimatedAmountForTarget =
		typeof firstGoal?.target === "number"
			? nutrition?.estimatedAmounts[firstGoal.nutrient]
			: undefined;
	const scores = goals.map(({ nutrient, target }) => {
		const amount = totals[nutrient]?.amount;
		if (amount === undefined) return Infinity;
		if (target === "maximise") return -amount;
		if (target === "minimise") return amount;
		return Math.abs(amount - target);
	});
	return {
		items,
		totalPence,
		totals,
		scores,
		estimatedAmountForTarget,
		additions,
		isPreviousDraft,
	};
}

export type RankedLunch = ReturnType<typeof rankLunch>;
type DishVariant = ReturnType<typeof rankLunch<readonly [LunchItem]>>;

function isBetterLunch(candidate: RankedLunch, current?: RankedLunch) {
	if (!current) return true;
	for (const [index, score] of candidate.scores.entries()) {
		const otherScore = current.scores[index];
		if (otherScore !== undefined && !sameNutritionAmount(score, otherScore))
			return score < otherScore;
	}
	// Without a measurable goal, use the first suitable main even if the
	// previous goal picked another lunch with several extras.
	if (
		candidate.scores.length &&
		candidate.scores.every((score) => score === Infinity)
	)
		return false;
	if (candidate.isPreviousDraft !== current.isPreviousDraft)
		return candidate.isPreviousDraft;
	if (!candidate.scores.length) return false;
	return (
		candidate.additions < current.additions ||
		(candidate.additions === current.additions &&
			candidate.totalPence < current.totalPence)
	);
}

function screenTargetEstimates<Candidate extends RankedLunch>(
	candidates: readonly Candidate[],
) {
	let bestPublishedGap = Infinity;
	for (const candidate of candidates) {
		if (candidate.estimatedAmountForTarget === undefined)
			bestPublishedGap = Math.min(
				bestPublishedGap,
				candidate.scores[0] ?? Infinity,
			);
	}
	if (!Number.isFinite(bestPublishedGap)) return candidates;

	// An uncertain estimate must not set the limit for every other lunch.
	// A 1 g improvement isn't persuasive if 20 g of the lunch is a guess.
	return candidates.filter((candidate) => {
		const estimatedAmount = candidate.estimatedAmountForTarget;
		if (estimatedAmount === undefined) return true;
		const improvement = bestPublishedGap - (candidate.scores[0] ?? Infinity);
		const margin = estimatedAmount / 4;
		return improvement > margin && !sameNutritionAmount(improvement, margin);
	});
}

function bestLunchInPriorityOrder<Candidate extends RankedLunch>(
	candidates: readonly Candidate[],
) {
	let best: Candidate | undefined;
	for (const candidate of candidates)
		if (isBetterLunch(candidate, best)) best = candidate;
	return best;
}

export function chooseLunch<Candidate extends RankedLunch>(
	candidates: readonly Candidate[],
	goals: readonly NutritionGoal[],
) {
	let shortlist =
		typeof goals[0]?.target === "number"
			? screenTargetEstimates(candidates)
			: candidates;
	let best = bestLunchInPriorityOrder(shortlist);
	if (goals.length < 2) return best;

	for (const [index, { target }] of goals.entries()) {
		if (shortlist.length < 2) break;
		// A missing calorie count can't prove that another lunch saves calories.
		if (!Number.isFinite(best?.scores[index])) continue;

		// Use one limit across all remaining vendors. Comparing pairs could
		// give up another 10% of the first goal at each step.
		let bestScore = Infinity;
		for (const lunch of shortlist)
			bestScore = Math.min(bestScore, lunch.scores[index] ?? Infinity);

		// Lower scores win. Maximise uses a negative amount, and Aim for
		// allows an extra 10% of the target beyond the smallest gap.
		const reference = typeof target === "number" ? target : Math.abs(bestScore);
		const limit = bestScore + reference * goalTolerance;
		shortlist = shortlist.filter((lunch) => {
			const score = lunch.scores[index] ?? Infinity;
			return score < limit || sameNutritionAmount(score, limit);
		});
		best = bestLunchInPriorityOrder(shortlist);
	}
	return best;
}

function selectItems(
	offers: readonly DraftItem[],
	choices: readonly ChosenItem[],
) {
	const selected = new Map<string, DraftItem>();
	for (const choice of choices) {
		const offer = offers.find(
			({ item }) => item.feedrOfferId === choice.feedrOfferId,
		);
		if (!offer || selected.has(offer.item.feedrItemId)) return;
		const dish = applyItemChoices(offer, choice);
		if (!dish) return;
		selected.set(offer.item.feedrItemId, dish);
	}
	return selected;
}

function previousLunch(
	offers: readonly DraftItem[],
	previousItems: readonly LunchItem[],
	goals: readonly NutritionGoal[],
) {
	const selected = selectItems(offers, previousItems);
	if (!selected) return;
	const items: LunchItem[] = [];
	for (const { item, groups } of selected.values()) {
		if (groups.some((group) => group.minimum > 0)) return;
		items.push(item);
	}
	return rankLunch(items, goals, 0, true);
}

type OptionGroup = DraftItem["groups"][number];

// All nutrient amounts are non-negative. If an extra helps none of the
// goals now, it cannot help them after more food is added.
function improvesAnyGoal(before: RankedLunch, after: RankedLunch) {
	return after.scores.some(
		(score, index) => score < (before.scores[index] ?? Infinity),
	);
}

// Once two combinations cost the same and have the same nutrient totals,
// they have the same options left. Keep the one with fewer additions.
// Equal distances from a target aren't enough. A side could take 45 g
// to 50 g but would push 55 g further away.
function keepDistinctLunches<Lunch extends RankedLunch>(
	lunches: readonly Lunch[],
	goals: readonly NutritionGoal[],
) {
	const distinct = new Map<string, Lunch>();
	for (const lunch of lunches) {
		const key = [
			lunch.totalPence,
			...goals.map(({ nutrient }) => lunch.totals[nutrient]?.amount),
			// Equal totals can still differ in how much the planner had to estimate.
			lunch.estimatedAmountForTarget,
		].join("/");
		const current = distinct.get(key);
		if (!current || lunch.additions < current.additions)
			distinct.set(key, lunch);
	}
	return [...distinct.values()];
}

function addOption(
	variant: DishVariant,
	option: LunchOption,
	goals: readonly NutritionGoal[],
	isExtra: boolean,
) {
	const item = variant.items[0];
	return rankLunch(
		[{ ...item, options: [...(item.options ?? []), option] }],
		goals,
		variant.additions + (isExtra ? item.quantity : 0),
	);
}

function chooseOptions(
	variants: DishVariant[],
	group: OptionGroup,
	goals: readonly NutritionGoal[],
	creditPence: number,
) {
	// A required question such as “Choose your topping” can still allow a
	// plain dish. “No topping” cannot be combined with another answer.
	const noFood = group.choices.find(
		(option) => option.nutritionContribution === "no-food",
	);
	const requiredCount = noFood ? 0 : group.minimum;
	const selectionsByCount = [variants];
	for (const option of group.choices) {
		if (option === noFood) continue;
		const condiment = isCondiment(option, { groupName: group.name });
		// Visit larger selections first so a choice can't be added twice.
		for (
			let count = Math.min(selectionsByCount.length - 1, group.maximum - 1);
			count >= 0;
			count--
		) {
			const isExtra = count >= requiredCount;
			if (isExtra && condiment) continue;
			const next: DishVariant[] = [];
			for (const variant of selectionsByCount[count] ?? []) {
				if (
					variant.totalPence +
						option.unitPricePence * variant.items[0].quantity >
					creditPence
				)
					continue;
				const candidate = addOption(variant, option, goals, isExtra);
				if (!isExtra || improvesAnyGoal(variant, candidate))
					next.push(candidate);
			}
			if (next.length)
				selectionsByCount[count + 1] = keepDistinctLunches(
					[...(selectionsByCount[count + 1] ?? []), ...next],
					goals,
				);
		}
	}
	const completed = selectionsByCount.slice(group.minimum).flat();
	if (noFood && group.minimum) {
		for (const variant of variants) {
			completed.push(addOption(variant, noFood, goals, false));
		}
	}
	return keepDistinctLunches(completed, goals);
}

function dishVariants(
	dish: DraftItem,
	goals: readonly NutritionGoal[],
	creditPence: number,
) {
	const base = rankLunch([dish.item], goals, 0);
	if (base.totalPence > creditPence) return [];
	if (base.scores.every((score) => score === Infinity)) {
		const cheapest = rankLunch([cheapestItem(dish)], goals, 0);
		return cheapest.totalPence <= creditPence ? [cheapest] : [];
	}
	let variants = [base];
	for (const group of dish.groups) {
		variants = chooseOptions(variants, group, goals, creditPence);
	}
	return variants;
}

interface LunchRequest {
	creditPence: number;
	nutritionGoals: readonly NutritionGoal[];
	chosenItems: readonly ChosenItem[];
	previousItems?: readonly LunchItem[];
}

export function lunchCombinations(
	main: DraftItem,
	additions: readonly DraftItem[],
	{
		creditPence,
		nutritionGoals: goals,
		chosenItems,
		previousItems,
	}: LunchRequest,
) {
	const offers = [main, ...additions];
	const selected = selectItems(offers, chosenItems);
	if (!selected) return;
	const selectedMain = selected.get(main.item.feedrItemId) ?? main;
	if (selectedMain.item.feedrOfferId !== main.item.feedrOfferId) return;
	selected.delete(main.item.feedrItemId);
	const required = [selectedMain, ...selected.values()];

	// This is also the fallback when the menu has no comparable figures.
	const minimumLunch = rankLunch(
		required.map((dish, index) =>
			cheapestItem(
				dish,
				!goals.length && index === 0 ? previousItems?.[0] : undefined,
			),
		),
		goals,
		0,
		!goals.length && !!previousItems,
	);
	if (minimumLunch.totalPence > creditPence)
		return {
			reason: "over-credit",
			pricePence: minimumLunch.totalPence,
		} as const;
	if (!goals.length) return [minimumLunch];
	const candidates: RankedLunch[] = [minimumLunch];
	if (
		previousItems &&
		chosenItems.every((choice) => includesChosenItem(previousItems, choice))
	) {
		const previous = previousLunch(offers, previousItems, goals);
		if (previous && previous.totalPence <= creditPence)
			candidates.push(previous);
	}
	if (
		!goals.some(({ nutrient }) =>
			required.every(({ item }) => item.nutritionPerServing?.[nutrient]),
		)
	)
		return candidates;

	// A second listing of the same food is an alternative, never another portion.
	const extras = new Map<string, DishVariant[]>();
	for (const dish of additions) {
		const id = dish.item.feedrItemId;
		if (id === main.item.feedrItemId || selected.has(id)) continue;
		const variants = dishVariants(
			dish,
			goals,
			creditPence - minimumLunch.totalPence,
		);
		if (variants.length)
			extras.set(id, [...(extras.get(id) ?? []), ...variants]);
	}

	let lunches: RankedLunch[] = dishVariants(selectedMain, goals, creditPence);
	const groups = [
		...selected.values().map((dish) => dishVariants(dish, goals, creditPence)),
		...extras.values(),
	];
	for (const [index, alternatives] of groups.entries()) {
		const optional = index >= selected.size;
		const next: RankedLunch[] = [];
		for (const lunch of lunches) {
			for (const extra of alternatives) {
				if (lunch.totalPence + extra.totalPence > creditPence) continue;
				const candidate = rankLunch(
					[...lunch.items, ...extra.items],
					goals,
					lunch.additions + extra.additions + (optional ? 1 : 0),
				);
				if (!optional || improvesAnyGoal(lunch, candidate))
					next.push(candidate);
			}
			if (optional) next.push(lunch);
		}
		lunches = keepDistinctLunches(next, goals);
	}
	return candidates.concat(lunches);
}
