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
