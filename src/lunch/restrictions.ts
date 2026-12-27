import type { MenuItem } from "./menu.ts";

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

type Allergy = (typeof allergyCodes)[number];
type DietaryPreference = (typeof dietaryPreferenceCodes)[number];

export interface FeedrProfile {
	// An empty list means the user has no selections. An unavailable list is unknown.
	allergies: readonly Allergy[] | undefined;
	dietaryPreferences: readonly DietaryPreference[] | undefined;
}

export interface FoodLabels {
	// An empty list means the vendor explicitly declared no allergens.
	allergens?: readonly Allergy[];
	dietaries?: readonly string[];
}

export type FoodConflict =
	| { reason: "allergy"; allergens: readonly Allergy[] }
	| { reason: "diet"; missingLabels: readonly DietaryPreference[] }
	| {
			reason: "unknown-allergens" | "unknown-dietaries" | "incomplete-profile";
	  };

export function foodConflicts(
	{ allergens, dietaries }: FoodLabels,
	{ allergies, dietaryPreferences }: FeedrProfile,
): FoodConflict[] {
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
	if (!allergies || !dietaryPreferences)
		conflicts.push({ reason: "incomplete-profile" });
	return conflicts;
}

export type MenuConflict =
	| FoodConflict
	| { reason: "unknown-options" }
	| {
			reason: "required-options";
			group: string;
			minimum: number;
			available: number;
	  };

export function menuItemConflicts(
	item: MenuItem,
	profile: FeedrProfile,
): MenuConflict[] {
	const conflicts: MenuConflict[] = foodConflicts(item, profile);
	if (!item.options) return [...conflicts, { reason: "unknown-options" }];
	if (!profile.allergies || !profile.dietaryPreferences) return conflicts;
	for (const group of item.options) {
		if (!group.minimum) continue;
		const available = group.choices.filter(
			(choice) => !foodConflicts(choice, profile).length,
		).length;
		if (available < group.minimum)
			conflicts.push({
				reason: "required-options",
				group: group.name,
				minimum: group.minimum,
				available,
			});
	}
	return conflicts;
}
