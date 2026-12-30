import type { NutritionFigures, OptionContribution } from "./nutrition.ts";
import type { FeedrProfile, FoodLabels } from "./restrictions.ts";

export interface MenuRequest {
	officeId: string;
	feedrMenuDate: string;
}

export const menuCategories = ["main", "side", "drink"] as const;
export type MenuCategory = (typeof menuCategories)[number];

export interface MenuChoice extends FoodLabels {
	id: string;
	feedrItemId: string;
	name: string;
	pricePence?: number;
	nutritionPerServing?: NutritionFigures;
	nutritionContribution?: OptionContribution;
	stock: "in-stock" | "sold-out" | "unknown";
}

export interface MenuItem extends MenuChoice {
	feedrVariationId: string;
	feedrSubmenuId: string;
	feedrVendorLocationId: string;
	quantityRemaining?: number;
	description?: string;
	ingredients?: string;
	orderLimit?: number;
	options?: readonly {
		id: string;
		name: string;
		minimum: number;
		maximum?: number;
		requiresCustomQuantity?: boolean;
		choices: readonly MenuChoice[];
	}[];
}

export interface VendorMenu {
	vendorName: string;
	deliveryStart: Temporal.PlainTime;
	deliveryEnd?: Temporal.PlainTime;
	items: Record<MenuCategory, MenuItem[]>;
}

export interface LunchMenu {
	date: Temporal.PlainDate;
	profile: FeedrProfile;
	vendors: readonly VendorMenu[];
}

const condimentGroupName = /\b(?:sauces?|dips?|dressings?|condiments?)\b/i;

// A pot of grated cheese isn't a side to add just to reach a target.
// Match the whole name so dishes like coriander rice and onion rings stay eligible.
function isLooseTopping(side: MenuItem) {
	const name = side.name
		.toLowerCase()
		.replace(/^(?:large |small )?pot of /, "")
		.trim();
	return (
		/^(?:fresh )?(?:coriander|parsley|cilantro|basil|mint|chives)$/.test(
			name,
		) ||
		/^(?:crispy|red|spring|chopped) onions?$/.test(name) ||
		/^(?:(?:fresh|green|red|pickled) )?(?:chilli(?:es)?|jalape[nñ]os?)$/.test(
			name,
		) ||
		/^grated (?:[\w ]+ )?cheese$/.test(name)
	);
}

export function findRequestOnlySideIds(
	mains: readonly MenuItem[],
	sides: readonly MenuItem[],
) {
	// A vendor can sell a sauce on its own and offer it with wings. Feedr
	// gives both the same item ID, even when the name is just a flavour.
	const requestOnlySideIds = new Set<string>();
	for (const dish of [...mains, ...sides]) {
		for (const group of dish.options ?? []) {
			if (!condimentGroupName.test(group.name)) continue;
			for (const choice of group.choices)
				requestOnlySideIds.add(choice.feedrItemId);
		}
	}
	for (const side of sides) {
		if (isCondiment(side, { mains }) || isLooseTopping(side))
			requestOnlySideIds.add(side.feedrItemId);
	}
	return requestOnlySideIds;
}

export function isCondiment(
	food: Pick<MenuItem, "name" | "description">,
	{ mains, groupName }: { mains?: readonly MenuItem[]; groupName?: string },
) {
	if (groupName && condimentGroupName.test(groupName)) return true;
	const name = food.name
		.toLowerCase()
		.replace(/\s*(?:\([^()]*\)|\[[^\]]*\])/g, "")
		.replace(/(?: made with\b|: ).*$/, "")
		.replace(/\s*\d+\s*(?:ml|oz)$/, "")
		.replace(/ pot$/, "")
		.trim();
	// "Wings with sauce" and "Wings + sauce pot" describe the whole dish.
	if (!name || /\b(?:with|in)\b|\bw\/|(?:\band|[&+]) (?:dip|sauce)$/.test(name))
		return false;
	if (/\b(?:dip|sauce|dressing|condiment|sachet|spread)$/.test(name))
		return true;
	// An ingredient alone is weak evidence in a combination like
	// "Mash & Gravy" or a flavour like "Salt & Vinegar".
	if (/\band\b|[&+]/.test(name)) return false;
	if (
		/\b(?:aioli|chimichurri|chutney|glaze|gravy|harissa|ketchup|mayo|mayonnaise|mustard|nuoc cham|oil|raita|relish|sriracha|tzatziki|vinaigrette|vinegar)$/.test(
			name,
		) ||
		/\bpot of (?:guacamole|salsa|sour cream)$/.test(name)
	)
		return true;
	if (
		/^(?:house )?(?:dipping sauce\b|(?:sauce|dip|dressing)\s*:)|\b[12]\s*oz ramekin\b/i.test(
			food.description ?? "",
		)
	)
		return true;
	if (/^extra .+ pot\b.*\d+\s*ml\b/i.test(food.name)) return true;

	// Some sides have only a flavour name. The same vendor may describe
	// "Green Goddess" as "green goddess dressing" on a salad.
	if (!mains) return false;
	const flavour = new RegExp(
		`\\b${RegExp.escape(name)} (?:dressing|sauce)\\b`,
		"i",
	);
	return mains.some((main) => flavour.test(main.description ?? ""));
}
