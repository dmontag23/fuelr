import type { LunchAvailability, LunchDelivery } from "./availability.ts";
import type { MenuCategory, MenuChoice, MenuItem } from "./menu.ts";
import type { OrderedItem } from "./orders.ts";
import type { LunchItem } from "./plan.ts";

export interface MenuServing {
	food: Pick<MenuChoice, "name" | "nutritionPerServing">;
	category: MenuCategory | "option" | "dish";
	description?: string;
}

export type EstimateNutrition = (
	servings: readonly MenuServing[],
) => Promise<"complete" | "unavailable">;

export function menuServings(
	category: MenuCategory,
	items: readonly MenuItem[] = [],
) {
	const servings: MenuServing[] = [];
	for (const item of items) {
		servings.push({ food: item, category, description: item.description });
		for (const group of item.options ?? []) {
			for (const choice of group.choices) {
				if (choice.nutritionContribution !== "no-food")
					servings.push({
						food: choice,
						category: "option",
						description: group.name,
					});
			}
		}
	}
	return servings;
}

type CalendarVendor = LunchDelivery["vendors"][number];

function vendorCategories(vendor: CalendarVendor) {
	return [
		["main", vendor.mains],
		["side", vendor.sides],
		["drink", vendor.drinks],
	] as const;
}

export function vendorServings(vendor: CalendarVendor) {
	return vendorCategories(vendor).flatMap(([category, items]) =>
		menuServings(category, items),
	);
}

// Use the same portion description for the menu, the draft, and the receipt.
// Feedr can still return a placed order after the menu disappears.
export function selectedServings(
	day: LunchAvailability | undefined,
	items: readonly (OrderedItem | LunchItem)[],
	draftVendorId?: string,
) {
	const vendors =
		day?.status === "scheduled"
			? day.deliveries.flatMap((delivery) => delivery.vendors)
			: [];
	const servings: MenuServing[] = [];
	for (const item of items) {
		const vendorId =
			"feedrOrderItemId" in item ? item.vendor?.id : draftVendorId;
		const itemId =
			"feedrOrderItemId" in item ? item.menuItemId : item.feedrItemId;
		const vendor = vendorId && vendors.find(({ id }) => id === vendorId);
		let dish: MenuItem | undefined;
		let category: MenuServing["category"] = "dish";
		if (vendor && itemId) {
			for (const [menuCategory, candidates] of vendorCategories(vendor)) {
				dish = candidates?.find(
					(food) => food.feedrItemId === itemId && food.name === item.name,
				);
				if (dish) {
					category = menuCategory;
					break;
				}
			}
		}
		servings.push({ food: item, category, description: dish?.description });
		for (const option of item.options ?? []) {
			if (option.nutritionContribution === "no-food") continue;
			const groups = dish?.options?.filter(({ id, choices }) =>
				"feedrGroupId" in option
					? id === option.feedrGroupId
					: choices.some(({ name }) => name === option.name),
			);
			servings.push({
				food: option,
				category: "option",
				description: groups?.length === 1 ? groups[0]?.name : undefined,
			});
		}
	}
	return servings;
}
