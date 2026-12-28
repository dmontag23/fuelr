import { z } from "zod";
import type { MenuCategory, MenuItem } from "#src/lunch/menu.ts";
import { vendorFoodLabels } from "./food-labels.ts";
import {
	feedrNutrition,
	nutritionFields,
	optionNutritionContribution,
	readNutritionPerServing,
} from "./nutrition.ts";

function categoryFilter(category: MenuCategory) {
	return { menuItemType: [category], dietaries: [], allergens: [] };
}

export const menuFilters = {
	main: categoryFilter("main"),
	side: categoryFilter("side"),
	drink: categoryFilter("drink"),
};

// Feedr's combined list can reorder items within a category. Use the same
// order when choosing a lunch, checking it at checkout, and browsing the menu.
export const vendorMenuFields = `
	vendor { id companyName currency }
	main: menuItems(limit: 200, offset: $offset, filters: $main) {
		pageInfo { offset count hasMore }
		items { ...MenuOffer }
	}
	side: menuItems(limit: 200, offset: $offset, filters: $side) {
		pageInfo { offset count hasMore }
		items { ...MenuOffer }
	}
	drink: menuItems(limit: 200, offset: $offset, filters: $drink) {
		pageInfo { offset count hasMore }
		items { ...MenuOffer }
	}
`;

export const menuOfferFields = `
	id submenuId vendorLocationId quantityRemaining
	liveVariation { _id priceCustomerFacing orderLimit }
	liveMenuItem {
		_id name description shortDescription isActive allergens dietaries ${nutritionFields}
		options {
			_id name minQty maxQty optionType qtyPerPerson
			items { _id price item { _id name isActive allergens dietaries ${nutritionFields} } }
		}
	}
`;

const requiredText = z.string().trim().min(1);
const optionalText = z.string().trim().nullish();
const quantity = z.int().nonnegative();
const pricePence = z.int().nonnegative().nullish().catch(undefined);
const menuFood = vendorFoodLabels.extend({
	...feedrNutrition.shape,
	_id: requiredText,
	name: requiredText,
});

function uniqueIds(selections: { _id: string }[]) {
	return (
		new Set(selections.map((selection) => selection._id)).size ===
		selections.length
	);
}

const optionChoice = z.object({
	_id: requiredText,
	price: pricePence,
	item: menuFood.extend({ isActive: z.boolean().nullish() }),
});

const optionGroup = z
	.object({
		_id: requiredText,
		name: requiredText,
		minQty: quantity,
		maxQty: quantity.nullable(),
		optionType: z.string().nullish(),
		qtyPerPerson: quantity.nullish(),
		items: z.array(optionChoice).refine(uniqueIds),
	})
	.refine(({ minQty, maxQty }) => maxQty === null || minQty <= maxQty);

const menuOffer = z.object({
	id: requiredText,
	submenuId: requiredText,
	vendorLocationId: requiredText,
	quantityRemaining: quantity.nullish(),
	liveVariation: z.object({
		_id: requiredText,
		priceCustomerFacing: pricePence,
		orderLimit: quantity.nullish(),
	}),
	liveMenuItem: menuFood.extend({
		isActive: z.boolean().nullish(),
		description: optionalText,
		shortDescription: optionalText,
		ingredients: optionalText,
		options: z.array(optionGroup).refine(uniqueIds).nullish().catch(undefined),
	}),
});

export const categoryPage = z.object({
	pageInfo: z.object({
		offset: quantity,
		count: quantity,
		hasMore: z.boolean(),
	}),
	items: z.array(menuOffer),
});

export function readMenuItem({
	id,
	submenuId,
	vendorLocationId,
	liveMenuItem,
	liveVariation,
	quantityRemaining,
}: z.output<typeof menuOffer>): MenuItem {
	const {
		name,
		description,
		shortDescription,
		ingredients,
		allergens,
		dietaries,
		options,
		isActive,
	} = liveMenuItem;
	const soldOut =
		isActive === false ||
		quantityRemaining === 0 ||
		liveVariation.orderLimit === 0;
	return {
		id,
		feedrItemId: liveMenuItem._id,
		feedrVariationId: liveVariation._id,
		feedrSubmenuId: submenuId,
		feedrVendorLocationId: vendorLocationId,
		quantityRemaining: quantityRemaining ?? undefined,
		name,
		pricePence: liveVariation.priceCustomerFacing ?? undefined,
		nutritionPerServing: readNutritionPerServing(liveMenuItem),
		description: description || shortDescription || undefined,
		ingredients: ingredients || undefined,
		allergens,
		dietaries,
		stock: soldOut
			? "sold-out"
			: isActive && quantityRemaining != null
				? "in-stock"
				: "unknown",
		orderLimit: liveVariation.orderLimit ?? undefined,
		options: options?.map((group) => ({
			id: group._id,
			name: group.name,
			requiresCustomQuantity:
				group.optionType !== "ticks" || group.qtyPerPerson !== null,
			minimum: group.minQty,
			maximum: group.maxQty ?? undefined,
			choices: group.items.map(({ _id, price, item }) => ({
				id: _id,
				feedrItemId: item._id,
				stock:
					item.isActive == null
						? "unknown"
						: item.isActive
							? "in-stock"
							: "sold-out",
				name: item.name,
				nutritionPerServing: readNutritionPerServing(item),
				nutritionContribution: optionNutritionContribution(group, item._id),
				pricePence: price ?? undefined,
				allergens: item.allergens,
				dietaries: item.dietaries,
			})),
		})),
	};
}
