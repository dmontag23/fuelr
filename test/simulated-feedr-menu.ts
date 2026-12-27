import type { FeedrMenuData } from "#src/feedr/lunch-menu.ts";
import {
	alexFeedrUser,
	wednesdayDelivery,
} from "./simulated-feedr-api-responses.ts";

type MenuDelivery = NonNullable<
	FeedrMenuData["ccMenu"]["mealServiceData"]["timeslots"]
>[number];
type VendorMenu = MenuDelivery["vendorMenus"][number];
type MenuOffer = VendorMenu["main"]["items"][number];

function offer(
	name: string,
	pricePence: number,
	allergens: MenuOffer["liveMenuItem"]["allergens"] = ["none"],
	dietaries: string[] = [],
): MenuOffer {
	return {
		id: name,
		quantityRemaining: 20,
		liveVariation: { priceCustomerFacing: pricePence, orderLimit: null },
		liveMenuItem: { name, allergens, dietaries, isActive: true, options: [] },
	};
}

const bowl = offer("Chicken bowl", 1300, ["soybeans"]);
const chickenBowl = {
	...bowl,
	liveMenuItem: {
		...bowl.liveMenuItem,
		description: "Grilled chicken with a choice of base.",
		ingredients: "Chicken and soy sauce",
		options: [
			{
				name: "Base",
				minQty: 1,
				maxQty: 1,
				items: [
					{
						price: 0,
						item: { name: "Rice", allergens: ["sesame"], dietaries: [] },
					},
					{
						price: 0,
						item: { name: "Greens", allergens: ["none"], dietaries: [] },
					},
				],
			},
			{
				name: "Extras",
				minQty: 0,
				maxQty: null,
				items: [
					{
						price: 200,
						item: { name: "Extra chicken", allergens: ["none"], dietaries: [] },
					},
					{
						price: 100,
						item: { name: "Cheese", allergens: ["milk"], dietaries: [] },
					},
				],
			},
		],
	},
} satisfies MenuOffer;

export function categoryPage(
	items: MenuOffer[],
	offset = 0,
	count = items.length,
): VendorMenu["main"] {
	return {
		items,
		pageInfo: { offset, count, hasMore: offset + items.length < count },
	};
}

const plantLabels = ["halal", "vegan", "vegetarian"];
const water = offer("Water", 100, ["none"], plantLabels);

export const exampleKitchen = {
	vendor: { id: "kitchen", companyName: "Example Kitchen", currency: "GBP" },
	main: categoryPage([
		chickenBowl,
		{
			...offer("Lentil salad", 1100, ["none"], plantLabels),
			quantityRemaining: 0,
		},
	]),
	side: categoryPage([
		offer("Orange slaw", 300, ["mustard"]),
		offer("Peas", 200, ["none"], plantLabels),
		offer("Chilli dip", 50),
	]),
	drink: categoryPage([offer("Orange juice", 200), water]),
} satisfies VendorMenu;
export const parkDeli = {
	vendor: { id: "park", companyName: "Park Deli", currency: "GBP" },
	main: categoryPage([offer("Chicken wrap", 1400, ["soybeans"])]),
	side: categoryPage([]),
	drink: categoryPage([water]),
} satisfies VendorMenu;

export const menuDelivery = {
	startTime: wednesdayDelivery.startTime,
	endTime: wednesdayDelivery.endTime,
	vendorMenus: [exampleKitchen, parkDeli],
} satisfies MenuDelivery;

export function feedrMenuData(...timeslots: MenuDelivery[]): FeedrMenuData {
	return {
		id: alexFeedrUser.id,
		account: { id: alexFeedrUser.account.id },
		allergens: alexFeedrUser.allergens,
		dietaryPreferences: alexFeedrUser.dietaryPreferences,
		accountLocation: {
			id: alexFeedrUser.accountLocation.id,
			timezone: alexFeedrUser.accountLocation.timezone,
		},
		ccMenu: { mealServiceData: { menuIsPublished: true, timeslots } },
	};
}
export function feedrMenuResponse(...timeslots: MenuDelivery[]) {
	return Response.json({ data: { me: feedrMenuData(...timeslots) } });
}
