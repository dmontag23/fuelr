import type { MenuChoice, MenuItem } from "./menu.ts";

export const allergyCodes = [
	"celery",
	"cereals",
	"crustaceans",
	"eggs",
	"fish",
	"lupin",
	"milk",
	"molluscs",
	"mustard",
	"nuts",
	"peanuts",
	"sesame",
	"soybeans",
	"sulphur",
] as const;
export const dietaryPreferenceCodes = [
	"vegan",
	"vegetarian",
	"halal",
	"kosher",
	"noRefinedSugar",
] as const;

export type Allergy = (typeof allergyCodes)[number];
export type DietaryPreference = (typeof dietaryPreferenceCodes)[number];

export interface FeedrProfile {
	// An empty list means the user has no selections. An unavailable list is unknown.
	allergies: readonly Allergy[] | undefined;
	dietaryPreferences: readonly DietaryPreference[] | undefined;
}

export type MissingProfileSettings =
	"allergies" | "dietary-preferences" | "allergies-and-dietary-preferences";

export function missingProfileSettings(
	profile: FeedrProfile,
): MissingProfileSettings | undefined {
	if (!profile.allergies)
		return profile.dietaryPreferences
			? "allergies"
			: "allergies-and-dietary-preferences";
	if (!profile.dietaryPreferences) return "dietary-preferences";
}

export interface FoodLabels {
	// An empty list means the vendor explicitly declared no allergens.
	allergens?: readonly Allergy[];
	dietaries?: readonly string[];
}

export type FoodConflict =
	| { reason: "allergy"; allergens: readonly Allergy[] }
	| { reason: "diet"; missingLabels: readonly DietaryPreference[] }
	| { reason: "unknown-allergens" | "unknown-dietaries" }
	| { reason: "incomplete-profile"; missing: MissingProfileSettings };

export function foodConflicts(
	{ allergens, dietaries }: FoodLabels,
	profile: FeedrProfile,
): FoodConflict[] {
	const { allergies, dietaryPreferences } = profile;
	const conflicts: FoodConflict[] = [];
	if (allergies?.length) {
		if (!allergens) conflicts.push({ reason: "unknown-allergens" });
		else {
			const matches = allergies.filter((code) => allergens.includes(code));
			if (matches.length)
				conflicts.push({ reason: "allergy", allergens: matches });
		}
	}
	if (dietaryPreferences?.length) {
		if (!dietaries) conflicts.push({ reason: "unknown-dietaries" });
		else {
			const missingLabels = dietaryPreferences.filter(
				(code) => !dietaries.includes(code),
			);
			if (missingLabels.length)
				conflicts.push({ reason: "diet", missingLabels });
		}
	}
	const missing = missingProfileSettings(profile);
	if (missing) conflicts.push({ reason: "incomplete-profile", missing });
	return conflicts;
}

export interface RequiredChoiceShortage {
	reason: "required-options";
	group: string;
	minimum: number;
	suitableChoiceCount: number;
	excludedChoices: readonly {
		name: string;
		conflicts: readonly FoodConflict[];
	}[];
}

export type MenuConflict =
	| FoodConflict
	| { reason: "unknown-options" }
	| { reason: "unknown-stock"; group: string }
	| RequiredChoiceShortage;

export function checkRequiredChoices(
	group: NonNullable<MenuItem["options"]>[number],
	profile: FeedrProfile,
):
	| { choices: MenuChoice[] }
	| RequiredChoiceShortage
	| { reason: "unknown-stock"; group: string } {
	const choices: MenuChoice[] = [];
	const excludedChoices = [];
	let hasUnknownStock = false;
	for (const choice of group.choices) {
		if (choice.stock === "sold-out") continue;
		if (choice.stock === "unknown") {
			hasUnknownStock = true;
			continue;
		}
		const conflicts = foodConflicts(choice, profile);
		if (conflicts.length)
			excludedChoices.push({ name: choice.name, conflicts });
		else choices.push(choice);
	}
	if (choices.length >= group.minimum) return { choices };
	if (hasUnknownStock) return { reason: "unknown-stock", group: group.name };
	return {
		reason: "required-options",
		group: group.name,
		minimum: group.minimum,
		suitableChoiceCount: choices.length,
		excludedChoices,
	};
}

export function menuItemConflicts(
	item: MenuItem,
	profile: FeedrProfile,
): MenuConflict[] {
	const conflicts: MenuConflict[] = foodConflicts(item, profile);
	if (!item.options) return [...conflicts, { reason: "unknown-options" }];
	if (!profile.allergies || !profile.dietaryPreferences) return conflicts;
	for (const group of item.options) {
		if (!group.minimum) continue;
		const result = checkRequiredChoices(group, profile);
		if ("reason" in result) conflicts.push(result);
	}
	return conflicts;
}
