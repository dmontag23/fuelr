import type {
	DraftCheckProblem,
	LunchAvailability,
	LunchDelivery,
	MainExclusion,
} from "./availability.ts";
import {
	chooseLunch,
	lunchCombinations,
	type RankedLunch,
} from "./choose-lunch.ts";
import {
	type ChosenItem,
	checkDraftItem,
	type DraftItem,
} from "./draft-items.ts";
import { findRequestOnlySideIds } from "./menu.ts";
import type { DraftLunch, NutritionGoal, SavedDraft } from "./plan.ts";
import { type FeedrProfile, missingProfileSettings } from "./restrictions.ts";

type ScheduledLunch = Extract<LunchAvailability, { status: "scheduled" }>;

interface DraftPreferences {
	previousDraft?: SavedDraft;
	resetPreviousPick?: boolean;
	nutritionGoals?: readonly NutritionGoal[];
	chosenVendorId?: string;
	chosenItems?: readonly ChosenItem[];
}

function eligibleAdditions(
	{ mains, sides, drinks }: LunchDelivery["vendors"][number],
	profile: FeedrProfile,
	chosenItems: readonly ChosenItem[],
	previousItems?: SavedDraft["items"],
): DraftItem[] | { unchecked: DraftCheckProblem } {
	if (!mains || !sides || !drinks) return { unchecked: "menu" };
	const requestOnlySideIds = findRequestOnlySideIds(mains, sides);
	const eligibleSides = sides.filter(
		(side) =>
			!requestOnlySideIds.has(side.feedrItemId) ||
			chosenItems.some((choice) => choice.feedrOfferId === side.id),
	);
	const additions: DraftItem[] = [];
	for (const offer of [...eligibleSides, ...drinks]) {
		const addition = checkDraftItem(offer, profile);
		if ("item" in addition) additions.push(addition);
		else if (
			"unchecked" in addition &&
			(previousItems?.some((item) => item.feedrOfferId === offer.id) ||
				chosenItems.some((choice) => choice.feedrOfferId === offer.id))
		)
			return addition;
	}
	return additions;
}

export function prepareDraft(
	day: ScheduledLunch,
	profile: FeedrProfile,
	{
		previousDraft,
		resetPreviousPick = false,
		nutritionGoals = [],
		chosenVendorId,
		chosenItems = [],
	}: DraftPreferences = {},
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

	const candidates: (RankedLunch & {
		vendor: string;
		vendorId: string;
		delivery: LunchDelivery;
	})[] = [];
	let unchecked: DraftCheckProblem | undefined = day.deliveries.some(
		(delivery) => delivery.status === "unknown",
	)
		? "delivery"
		: undefined;
	const excludedMains: MainExclusion[] = [];
	const needsFullMenu = nutritionGoals.length > 0 || chosenItems.length > 0;
	for (const delivery of deliveries) {
		if (!delivery.vendors.length) unchecked = "menu";
		for (const vendor of delivery.vendors) {
			if (chosenVendorId && vendor.id !== chosenVendorId) continue;
			const savedItems =
				delivery === savedDelivery && vendor === savedVendor
					? previousDraft?.items
					: undefined;
			if (!vendor.id || !vendor.name || !vendor.mains) {
				if (savedItems) return { ...day, noDraftReason: { unchecked: "menu" } };
				unchecked = "menu";
				continue;
			}
			const additions = needsFullMenu
				? eligibleAdditions(vendor, profile, chosenItems, savedItems)
				: [];
			if ("unchecked" in additions) {
				if (savedItems) return { ...day, noDraftReason: additions };
				unchecked ??= additions.unchecked;
				continue;
			}
			for (const main of vendor.mains) {
				const previouslySelected = savedItems?.[0]?.feedrOfferId === main.id;
				const item = checkDraftItem(main, profile);
				if ("unchecked" in item) {
					if (previouslySelected) return { ...day, noDraftReason: item };
					unchecked ??= item.unchecked;
					continue;
				}
				if ("reason" in item) {
					excludedMains.push(item);
					continue;
				}
				const combinations = lunchCombinations(item, additions, {
					creditPence: day.creditPence,
					nutritionGoals,
					chosenItems,
					// Removing a restriction can restore Rice even if Greens still fits.
					previousItems:
						previouslySelected && !resetPreviousPick ? savedItems : undefined,
				});
				if (!combinations) continue;
				if ("reason" in combinations) {
					excludedMains.push(combinations);
					continue;
				}
				for (const lunch of combinations) {
					candidates.push({
						...lunch,
						vendor: vendor.name,
						vendorId: vendor.id,
						delivery,
					});
				}
			}
		}
	}
	const best = chooseLunch(candidates, nutritionGoals);
	if (best)
		return {
			status: "draft",
			date: day.date,
			feedrMenuDate: day.feedrMenuDate,
			vendorId: best.vendorId,
			vendor: best.vendor,
			deliveryStart: best.delivery.start,
			deliveryEnd: best.delivery.end,
			deadline: best.delivery.deadline,
			items: best.items,
			creditPence: day.creditPence,
			nutritionGoals,
		};
	if (!unchecked && (chosenItems.length || chosenVendorId)) return day;
	return {
		...day,
		noDraftReason: unchecked ? { unchecked } : { excludedMains },
	};
}
