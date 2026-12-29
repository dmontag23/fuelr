import type {
	DraftCheckProblem,
	LunchAvailability,
	MainExclusion,
} from "#src/lunch/availability.ts";
import type { LunchDay } from "#src/lunch/plan.ts";
import type { DietaryPreference } from "#src/lunch/restrictions.ts";
import {
	describeDietaryPreferences,
	foodLabelName,
	menuItemExclusionReason,
	profileSettingNames,
	requiredChoiceExplanation,
} from "./food-labels.ts";
import { formatPrice, optionList } from "./format.ts";

export const noLunchPlannedLabel = "⚠️ No lunch planned";

export function hasNoSuitableMain(day: LunchDay) {
	return (
		day.status === "scheduled" &&
		day.noDraftReason !== undefined &&
		"excludedMains" in day.noDraftReason
	);
}

const uncheckedInformation = {
	...profileSettingNames,
	credit: "how much lunch credit you have left",
	delivery: "whether every delivery is open for orders",
	menu: "the full list of mains",
	stock: "whether a main or a required choice is in stock",
	options: "which choices a main requires",
	price: "the price of a main or a required choice",
} satisfies Record<DraftCheckProblem, string>;

export function partialMenuNotice(day: LunchDay) {
	const vendors = day.partialMenu?.loadedVendorNames;
	if (!vendors) return;
	if (!vendors.length)
		return day.status === "ordered"
			? "Feedr confirmed your order, but the menu didn’t load."
			: undefined;
	if (vendors.length === 1) return `Only ${vendors[0]}’s menu loaded.`;
	return `Menus loaded only for ${optionList.format(vendors)}.`;
}

interface DraftExplanation {
	summary: string;
	details?: string;
}

function explainExclusions(
	excludedMains: readonly MainExclusion[],
	creditPence: number,
): DraftExplanation {
	if (!excludedMains.length)
		return { summary: "Feedr lists only sides or drinks." };
	const availableMains = excludedMains.filter(
		(main) => main.reason !== "sold-out",
	);
	if (!availableMains.length) return { summary: "All mains are sold out." };

	const counts = new Map<string, number>();
	const causes = new Set<string>();
	let lowestPricePence: number | undefined;
	let commonReason: string | undefined;
	let mainsWithAllergens = 0;
	let mainsMissingDietaryLabels = 0;
	const missingDietaryLabels = new Set<DietaryPreference>();
	const choiceDetails = new Set<string>();

	function countReason(
		cause: string,
		label: string,
		sharedExplanation?: string,
	) {
		causes.add(cause);
		const count = (counts.get(label) ?? 0) + 1;
		counts.set(label, count);
		if (count === availableMains.length) commonReason ??= sharedExplanation;
	}

	for (const main of availableMains) {
		if (main.reason === "over-credit") {
			lowestPricePence = Math.min(
				lowestPricePence ?? main.pricePence,
				main.pricePence,
			);
			countReason("your credit", "Over your credit limit");
			continue;
		}
		if (main.reason === "required-options") {
			const shortage = requiredChoiceExplanation(main);
			countReason("required choices", shortage, shortage);
			for (const choice of main.excludedChoices)
				choiceDetails.add(
					`${choice.name} · ${menuItemExclusionReason(choice.conflicts)}`,
				);
			continue;
		}
		for (const conflict of main.conflicts) {
			switch (conflict.reason) {
				case "allergy":
					mainsWithAllergens++;
					for (const code of conflict.allergens) {
						const label = foodLabelName(code);
						countReason(
							"your allergies",
							`${label} listed`,
							`The menu lists ${label.toLowerCase()} in every available main.`,
						);
					}
					break;
				case "diet":
					mainsMissingDietaryLabels++;
					for (const code of conflict.missingLabels) {
						const label = foodLabelName(code);
						missingDietaryLabels.add(code);
						countReason(
							"your dietary preferences",
							`Not labelled ${label}`,
							`No available main is labelled ${label}.`,
						);
					}
					break;
				case "unknown-allergens":
					countReason(
						"missing allergen information",
						"Allergen information missing",
						"The menu gives no allergen information for any available main.",
					);
					break;
				case "unknown-dietaries":
					countReason(
						"missing dietary information",
						"Dietary information missing",
						"The menu gives no dietary information for any available main.",
					);
					break;
			}
		}
	}

	if (commonReason && counts.size === 1)
		return { summary: commonReason, details: [...choiceDetails].join("\n") };

	const breakdown = [...counts].sort((a, b) => b[1] - a[1]);
	const reasonsOverlap =
		breakdown.reduce((total, [, count]) => total + count, 0) >
		availableMains.length;
	const reasons = breakdown.map(([label, count]) =>
		reasonsOverlap && availableMains.length > 1
			? `${label} · ${count} of ${availableMains.length} mains`
			: `${label} · ${count} main${count === 1 ? "" : "s"}`,
	);
	if (mainsWithAllergens === availableMains.length)
		commonReason ??= `All ${availableMains.length} available mains list at least one of your allergens.`;
	if (mainsMissingDietaryLabels === availableMains.length && !commonReason) {
		const labels =
			missingDietaryLabels.size === 2 ? "both labels" : "all these labels";
		commonReason = `${describeDietaryPreferences(missingDietaryLabels)} No main has ${labels}.`;
	}
	if (lowestPricePence !== undefined) {
		const minimum = `The cheapest main costs ${formatPrice(lowestPricePence)} with its required choices.`;
		if (counts.size === 1)
			return {
				summary: `No main fits your ${formatPrice(creditPence)} credit.`,
				details: minimum,
			};
		commonReason = `After checking food labels and required choices, mains start at ${formatPrice(lowestPricePence)}.`;
	}
	const summary =
		commonReason ?? `Mains ruled out by ${optionList.format(causes)}.`;
	return { summary, details: [...reasons, ...choiceDetails].join("\n") };
}

export function explainMissingDraft(
	day: Extract<LunchAvailability, { status: "scheduled" }>,
): DraftExplanation | undefined {
	const reason = day.noDraftReason;
	if (!reason) return;
	if ("unchecked" in reason)
		return {
			summary: `fuelr couldn’t check ${uncheckedInformation[reason.unchecked]} on Feedr.`,
			details: "Choose Try again on Home to check Feedr now.",
		};
	if (day.creditPence !== undefined)
		return explainExclusions(reason.excludedMains, day.creditPence);
}
