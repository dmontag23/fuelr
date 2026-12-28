import type {
	DietaryPreference,
	MenuConflict,
	MissingProfileSettings,
	RequiredChoiceShortage,
} from "#src/lunch/restrictions.ts";
import { optionList } from "./format.ts";

const labelNames = new Map([
	["cereals", "Cereals containing gluten"],
	["nuts", "Tree nuts"],
	["sulphur", "Sulphites"],
	["noRefinedSugar", "No added refined sugar"],
]);

export function foodLabelName(code: string) {
	return (
		labelNames.get(code) ??
		code.charAt(0).toUpperCase() +
			code.slice(1).replaceAll(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)
	);
}

export function allergenList(codes: readonly string[]) {
	return optionList.format(
		codes.map((code) => foodLabelName(code).toLowerCase()),
	);
}

function dietaryLabelList(preferences: Iterable<DietaryPreference>) {
	return optionList.format(Array.from(preferences, foodLabelName));
}

export function describeDietaryPreferences(
	preferences: Iterable<DietaryPreference>,
) {
	return `Your dietary preferences on Feedr include ${dietaryLabelList(preferences)}.`;
}

export const profileSettingNames = {
	allergies: "your allergies",
	"dietary-preferences": "your dietary preferences",
	"allergies-and-dietary-preferences": "your allergies and dietary preferences",
} satisfies Record<MissingProfileSettings, string>;

export function requiredChoiceExplanation(shortage: RequiredChoiceShortage) {
	const { group, minimum, suitableChoiceCount, excludedChoices } = shortage;
	const choicesInStock = suitableChoiceCount + excludedChoices.length;
	if (choicesInStock < minimum)
		return `${group} · ${minimum} required, ${choicesInStock} in stock`;
	return suitableChoiceCount
		? `${group} · ${minimum} required, only ${suitableChoiceCount} suitable`
		: `No suitable choice for ${group}`;
}

function exclusionReason(conflict: MenuConflict) {
	switch (conflict.reason) {
		case "allergy":
			return `Contains ${allergenList(conflict.allergens)}`;
		case "diet":
			return `Not labelled ${dietaryLabelList(conflict.missingLabels)}`;
		case "unknown-allergens":
			return "Allergen information missing";
		case "unknown-dietaries":
			return "Dietary label information missing";
		case "unknown-options":
			return "Feedr didn’t provide the options for this item";
		case "unknown-stock":
			return `Feedr didn’t confirm which choices are in stock for ${conflict.group}`;
		case "required-options":
			return requiredChoiceExplanation(conflict);
		case "incomplete-profile":
			return;
	}
}

export function menuExclusion(conflicts: readonly MenuConflict[]) {
	const reasons = conflicts.map(exclusionReason).filter(Boolean);
	return reasons.length
		? `Excluded from draft orders · ${reasons.join(" · ")}`
		: undefined;
}

export function menuItemExclusionReason(conflicts: readonly MenuConflict[]) {
	// A missing label can rule out both a dish and every option. Explain it once.
	const dishReasons = conflicts
		.filter((conflict) => conflict.reason !== "required-options")
		.map(exclusionReason)
		.filter(Boolean);
	if (dishReasons.length) return dishReasons.join(" · ");
	const missingChoice = conflicts.find(
		(conflict) => conflict.reason === "required-options",
	);
	if (missingChoice) return exclusionReason(missingChoice);
}
