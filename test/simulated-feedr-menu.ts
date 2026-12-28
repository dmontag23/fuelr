import assert from "node:assert/strict";
import type {
	FeedrLunchCalendar,
	FeedrTimeSlot,
} from "#src/feedr/lunch-calendar.ts";
import type { FeedrMenuData } from "#src/feedr/lunch-menu.ts";
import {
	alexFeedrUser,
	wednesdayDelivery,
	wednesdayMenu,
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
		submenuId: "123",
		vendorLocationId: "456",
		quantityRemaining: 20,
		liveVariation: {
			_id: `variation-${name}`,
			priceCustomerFacing: pricePence,
			orderLimit: null,
		},
		liveMenuItem: {
			_id: name,
			name,
			allergens,
			dietaries,
			isActive: true,
			options: [],
		},
	};
}

const bowl = offer("Chicken bowl", 1300, ["soybeans"]);
const chickenBowl = {
	...bowl,
	liveMenuItem: {
		...bowl.liveMenuItem,
		_id: "bowl",
		macros_kcal: 410,
		macros_protein: 30,
		macros_carbs: 32,
		macros_fat: 18,
		description: "Grilled chicken with a choice of base.",
		ingredients: "Chicken and soy sauce",
		options: [
			{
				_id: "base",
				name: "Base",
				optionType: "ticks",
				qtyPerPerson: null,
				minQty: 1,
				maxQty: 1,
				items: [
					{
						_id: "rice",
						price: 0,
						item: {
							_id: "rice-item",
							name: "Rice",
							isActive: true,
							allergens: ["sesame"],
							dietaries: [],
						},
					},
					{
						_id: "greens",
						price: 0,
						item: {
							_id: "greens-item",
							name: "Greens",
							isActive: true,
							allergens: ["none"],
							dietaries: [],
						},
					},
				],
			},
			{
				_id: "extras",
				name: "Extras",
				optionType: "ticks",
				qtyPerPerson: null,
				minQty: 0,
				maxQty: null,
				items: [
					{
						_id: "chicken",
						price: 200,
						item: {
							_id: "chicken-item",
							name: "Extra chicken",
							isActive: true,
							allergens: ["none"],
							dietaries: [],
						},
					},
					{
						_id: "cheese",
						price: 100,
						item: {
							_id: "cheese-item",
							name: "Cheese",
							isActive: true,
							allergens: ["milk"],
							dietaries: [],
						},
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
const juice = offer("Orange juice", 200);
juice.liveMenuItem.macros_kcal = 88;
juice.liveMenuItem.macros_protein = 1;
juice.liveMenuItem.macros_carbs = 21;
juice.liveMenuItem.macros_fat = 0;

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
	drink: categoryPage([juice, water]),
} satisfies VendorMenu;

export function kitchenMenu() {
	const kitchen = structuredClone(exampleKitchen);
	const [bowl, salad] = kitchen.main.items;
	const [bases, extras] = bowl?.liveMenuItem.options ?? [];
	const [rice, greens] = bases?.items ?? [];
	assert(bowl && salad && bases && extras && rice && greens);
	return { kitchen, bowl, salad, bases, extras, rice, greens };
}

export const parkDeli = {
	vendor: { id: "park", companyName: "Park Deli", currency: "GBP" },
	main: categoryPage([offer("Chicken wrap", 1400, ["soybeans"])]),
	side: categoryPage([]),
	drink: categoryPage([water]),
} satisfies VendorMenu;

export function menusWithNutrition() {
	const { kitchen, salad } = kitchenMenu();
	const deli = structuredClone(parkDeli);
	const wrap = deli.main.items[0];
	const [slaw, peas] = kitchen.side.items;
	assert(wrap && slaw && peas);
	salad.quantityRemaining = 5;
	salad.liveMenuItem.macros_protein = 40;
	salad.liveMenuItem.macros_kcal = 500;
	wrap.liveMenuItem.macros_protein = 45;
	wrap.liveMenuItem.macros_kcal = 550;
	slaw.liveMenuItem.macros_protein = 2;
	peas.liveMenuItem.macros_protein = 6;
	return { kitchen, deli };
}

export const menuDelivery = {
	startTime: wednesdayDelivery.startTime,
	endTime: wednesdayDelivery.endTime,
	vendorMenus: [exampleKitchen, parkDeli],
} satisfies MenuDelivery;

export function lunchDelivery(...menus: VendorMenu[]): FeedrTimeSlot {
	return {
		...wednesdayDelivery,
		vendorMenus: menus.map((menu) => ({ ...menu })),
	};
}

export function lunchOnDate(
	date: string,
	...vendors: Parameters<typeof lunchDelivery>
) {
	return {
		date: `${date}T00:00:00Z`,
		lunch: {
			...wednesdayMenu.lunch,
			timeslots: [
				{
					...lunchDelivery(...vendors),
					startTime: `${date}T12:30:00Z`,
					endTime: `${date}T13:00:00Z`,
					ordersCloseTime: `${date}T10:00:00Z`,
				},
			],
		},
	} satisfies FeedrLunchCalendar[number];
}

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
