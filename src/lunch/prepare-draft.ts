import type {
	DraftCheckProblem,
	LunchAvailability,
	MainExclusion,
} from "./availability.ts";
import type { MenuItem } from "./menu.ts";
import {
	type DraftLunch,
	type LunchItem,
	type LunchOption,
	priceLunch,
	type SavedDraft,
} from "./plan.ts";
import {
	checkRequiredChoices,
	type FeedrProfile,
	foodConflicts,
	missingProfileSettings,
} from "./restrictions.ts";

type ScheduledLunch = Extract<LunchAvailability, { status: "scheduled" }>;

function prepareMain(
	main: MenuItem,
	profile: FeedrProfile,
	previousMain?: LunchItem,
): LunchItem | MainExclusion | { unchecked: DraftCheckProblem } {
	if (main.stock === "sold-out") return { reason: "sold-out" };
	if (main.stock === "unknown") return { unchecked: "stock" };
	const conflicts = foodConflicts(main, profile);
	if (conflicts.length) return { reason: "food-labels", conflicts };
	if (main.pricePence === undefined) return { unchecked: "price" };
	if (!main.options) return { unchecked: "options" };

	const options: LunchOption[] = [];
	for (const group of main.options) {
		if (!group.minimum) continue;
		const requiredChoices = checkRequiredChoices(group, profile);
		if ("reason" in requiredChoices)
			return requiredChoices.reason === "unknown-stock"
				? { unchecked: "stock" }
				: requiredChoices;
		const choices: LunchOption[] = [];
		for (const choice of requiredChoices.choices) {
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

		// A change in menu order alone shouldn't switch Rice to another free base.
		const previousChoices = new Map(
			previousMain?.options
				?.filter((choice) => choice.feedrGroupId === group.id)
				.map((choice, index) => [choice.feedrOptionId, index]),
		);
		const previousChoiceRank = (choice: LunchOption) =>
			previousChoices.get(choice.feedrOptionId) ?? previousChoices.size;
		choices.sort(
			(a, b) =>
				a.unitPricePence - b.unitPricePence ||
				previousChoiceRank(a) - previousChoiceRank(b),
		);
		options.push(...choices.slice(0, group.minimum));
	}
	return {
		feedrOfferId: main.id,
		feedrItemId: main.feedrItemId,
		name: main.name,
		unitPricePence: main.pricePence,
		nutritionPerServing: main.nutritionPerServing,
		quantity: 1,
		options,
	};
}

export function prepareDraft(
	day: ScheduledLunch,
	profile: FeedrProfile,
	previousDraft?: SavedDraft,
	profileChanged = false,
): DraftLunch | ScheduledLunch {
	const deliveries = day.deliveries.filter(
		(delivery) => delivery.status === "open",
	);
	if (!deliveries.length) return day;
	const missingSettings = missingProfileSettings(profile);
	if (missingSettings)
		return { ...day, noDraftReason: { unchecked: missingSettings } };
	if (day.creditPence === undefined)
		return { ...day, noDraftReason: { unchecked: "credit" } };

	const savedDelivery =
		previousDraft &&
		day.deliveries.find(
			(delivery) =>
				previousDraft.deliveryStart === delivery.start.toString() &&
				previousDraft.deliveryEnd === delivery.end?.toString(),
		);
	if (savedDelivery?.status === "unknown")
		return { ...day, noDraftReason: { unchecked: "delivery" } };
	const savedVendor = savedDelivery?.vendors.find(
		(vendor) => vendor.id === previousDraft?.vendorId,
	);
	if (!savedVendor && savedDelivery?.vendors.some((vendor) => !vendor.id))
		return { ...day, noDraftReason: { unchecked: "menu" } };

	let firstSuitableDraft: DraftLunch | undefined;
	let unchecked: DraftCheckProblem | undefined = day.deliveries.some(
		(delivery) => delivery.status === "unknown",
	)
		? "delivery"
		: undefined;
	const excludedMains: MainExclusion[] = [];
	for (const delivery of deliveries) {
		if (!delivery.vendors.length) unchecked = "menu";
		for (const vendor of delivery.vendors) {
			const savedMain =
				vendor === savedVendor ? previousDraft?.items[0] : undefined;
			if (!vendor.id || !vendor.name || !vendor.mains) {
				if (savedMain) return { ...day, noDraftReason: { unchecked: "menu" } };
				unchecked = "menu";
				continue;
			}
			for (const main of vendor.mains) {
				const previouslySelected = savedMain?.feedrOfferId === main.id;
				// Removing a restriction can restore Rice even when Greens still fits.
				// A missing menu, however, can't tell us to change vendors.
				const preferredMain =
					previouslySelected && !profileChanged ? savedMain : undefined;
				const item = prepareMain(main, profile, preferredMain);
				if ("unchecked" in item) {
					if (previouslySelected) return { ...day, noDraftReason: item };
					unchecked ??= item.unchecked;
					continue;
				}
				if ("reason" in item) {
					excludedMains.push(item);
					continue;
				}
				const items = [item];
				const { totalPence } = priceLunch(items);
				if (totalPence > day.creditPence) {
					excludedMains.push({ reason: "over-credit", pricePence: totalPence });
					continue;
				}
				const draft: DraftLunch = {
					status: "draft",
					date: day.date,
					feedrMenuDate: day.feedrMenuDate,
					vendorId: vendor.id,
					vendor: vendor.name,
					deliveryStart: delivery.start,
					deliveryEnd: delivery.end,
					deadline: delivery.deadline,
					items,
					creditPence: day.creditPence,
					nutritionGoals: [],
				};
				if (preferredMain || !previousDraft) return draft;
				firstSuitableDraft ??= draft;
			}
		}
	}
	if (firstSuitableDraft) return firstSuitableDraft;
	return {
		...day,
		noDraftReason: unchecked ? { unchecked } : { excludedMains },
	};
}
