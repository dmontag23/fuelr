import type { MenuConflict } from "#src/lunch/restrictions.ts";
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

export function dietaryLabelList(codes: readonly string[]) {
	return optionList.format(codes.map(foodLabelName));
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
			return "Dietary labels unknown";
		case "unknown-options":
			return "Feedr didn’t provide the options for this item";
		case "required-options":
			return conflict.available
				? `${conflict.group} · ${conflict.minimum} required, only ${conflict.available} suitable`
				: `No suitable choice for ${conflict.group}`;
		case "incomplete-profile":
			return;
	}
}

export function menuExclusion(conflicts: readonly MenuConflict[]) {
	const reasons = conflicts.map(exclusionReason).filter(Boolean);
	return reasons.length
		? `Excluded from drafts · ${reasons.join(" · ")}`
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
