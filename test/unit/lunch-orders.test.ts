import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { type FeedrAccountData, signInToFeedr } from "#src/feedr/account.ts";
import {
	type LunchOrder,
	type LunchOrderHistory,
	type OrderedItem,
	orderTotalPence,
	reconcileLunchOrders,
} from "#src/lunch/orders.ts";
import { lunchOrderView, orderSummary } from "#src/slack/lunch-order.ts";
import { lunchNutritionView } from "#src/slack/nutrition.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";
import {
	alexFeedrUser,
	cognitoTokenResponse,
	type FeedrOrderItem,
	type FeedrOrderPage,
	feedrAccountResponse,
	feedrCredentials,
	orderedChickenBowl,
	orderedWater,
	samFeedrUser,
	simulateFeedrApiResponses,
	wednesdayDelivery,
	wednesdayMenu,
	wednesdayOrders,
} from "../simulated-feedr-api-responses.ts";

async function checkFeedrOrders(
	testContext: TestContext,
	...pages: Response[]
) {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-21T09:00:00Z"),
	});
	const requests = simulateFeedrApiResponses(
		testContext,
		cognitoTokenResponse(),
		...pages,
	);
	const result = await signInToFeedr(
		feedrCredentials.email,
		feedrCredentials.password,
	);
	assert(typeof result === "object");
	return {
		calendar: result.verifiedUser.lunchCalendar,
		profile: result.verifiedUser.profile,
		orders: result.verifiedUser.lunchOrders,
		requests: requests.slice(1),
	};
}

const firstPage = {
	pageInfo: { offset: 0, count: 2, hasMore: true },
	orders: wednesdayOrders(orderedChickenBowl).orders,
} satisfies FeedrOrderPage;
const secondPage = {
	pageInfo: { offset: 1, count: 2, hasMore: false },
	orders: wednesdayOrders({ ...orderedWater, qty: 2, price: 2 }).orders,
} satisfies FeedrOrderPage;

const flatBreadChoice = {
	price: 125,
	item: { _id: "bread", name: "Mediterranean Flat Bread" },
};
const potatoesWithBread = {
	...orderedChickenBowl,
	name: "Baked Sweet Potato",
	qty: 2,
	price: 12.42,
	liveMenuItem: {
		coreLiveItem: {
			_id: "potato",
			macros_kcal: 390,
			macros_protein: 7.6,
			macros_carbs: 76,
			macros_fat: 7.5,
			options: [{ name: "Add-ons", minQty: 0, items: [flatBreadChoice] }],
		},
	},
	options: {
		items: [
			{
				id: 301,
				name: "Mediterranean Flat Bread",
				qty: 2,
				unitPrice: 1.25,
				liveMenuItem: {
					_id: "bread",
					macros_kcal: 145,
					macros_protein: 5.4,
					macros_carbs: 28.2,
					macros_fat: 0.9,
				},
			},
		],
	},
} satisfies FeedrOrderItem;

async function orderNutritionBreakdown(
	testContext: TestContext,
	item: FeedrOrderItem,
) {
	const { orders, profile } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({ ...alexFeedrUser, ccOrders: wednesdayOrders(item) }),
	);
	const [day] = reconcileLunchOrders(
		[],
		orders,
		new Map(),
		"2026-12-21",
		profile,
	).days;
	assert(day?.status === "ordered");
	return JSON.stringify(lunchNutritionView(day));
}

test("View order counts two potatoes and two optional add-ons once each, even after the vendor removes them from the menu", async (testContext) => {
	const { orders, profile } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({
			...alexFeedrUser,
			ccOrders: wednesdayOrders(potatoesWithBread),
		}),
	);
	assert(orders);
	const today = "2026-12-21";
	const { days, verifiedOrders } = reconcileLunchOrders(
		[],
		orders,
		new Map(),
		today,
		profile,
	);
	const day = days[0];
	assert(day?.status === "ordered");
	const details = JSON.stringify(lunchNutritionView(day));
	assert.match(
		details,
		/2 × Baked Sweet Potato.*£9.92.*780 kcal.*2 × Mediterranean Flat Bread.*£2.50.*290 kcal/,
	);
	assert.match(
		details,
		/Lunch total · £12.42.*1,070 kcal · 26 g protein · 208.4 g carbs · 16.8 g fat/,
	);
	assert.doesNotMatch(details, /Full menu|totals unavailable/);
	const [dish] = day.items;
	assert(dish);
	const removedFromMenu = {
		...dish,
		menuItemId: undefined,
		nutritionPerServing: undefined,
		options: dish.options.map(({ id, quantity, name, costPence }) => ({
			id,
			quantity,
			name,
			costPence,
		})),
	};
	const nextHistory = {
		...orders,
		itemsByDate: new Map([["2026-12-23", [removedFromMenu]]]),
	};
	const [laterDay] = reconcileLunchOrders(
		[],
		nextHistory,
		verifiedOrders,
		today,
		profile,
	).days;
	assert(laterDay?.status === "ordered");
	assert.equal(JSON.stringify(lunchNutritionView(laterDay)), details);
});

test("a placed order keeps published figures when a dish disappears and drops estimates when the service is disabled", () => {
	const date = "2026-12-23";
	const potato = {
		feedrOrderItemId: 100,
		name: "Baked Sweet Potato",
		quantity: 2,
	};
	const bread = { id: 101, name: "Flat Bread", quantity: 2 };
	const previous = new Map<string, LunchOrder>([
		[
			date,
			{
				status: "ordered",
				items: [
					{
						...potato,
						nutritionPerServing: {
							calories: { amount: 390 },
							protein: { amount: 8, estimated: true },
						},
						options: [
							{
								...bread,
								nutritionContribution: {
									calories: "additional",
									protein: "additional",
								},
								nutritionPerServing: {
									calories: { amount: 145 },
									protein: { amount: 5, estimated: true },
								},
							},
						],
					},
				],
			},
		],
	]);
	const history = {
		throughDate: Temporal.PlainDate.from(date),
		soldOutOrderItemIds: new Set<number>(),
		itemsByDate: new Map([
			[
				date,
				[
					{
						...potato,
						nutritionPerServing: { protein: { amount: 7.6 } },
						options: [bread],
					},
				],
			],
		]),
	} satisfies LunchOrderHistory;
	function breakdown(estimatesEnabled: boolean) {
		const [day] = reconcileLunchOrders(
			[],
			history,
			previous,
			date,
			{ allergies: [], dietaryPreferences: [] },
			undefined,
			estimatesEnabled,
		).days;
		assert(day?.status === "ordered");
		return JSON.stringify(lunchNutritionView(day));
	}
	assert.match(
		breakdown(true),
		/780 kcal · 15.2 g protein.*290 kcal · ~10 g protein.*1,070 kcal · ~25.2 g protein/,
	);
	const published = breakdown(false);
	assert.doesNotMatch(published, /~|25.2 g protein/);
	assert.match(published, /780 kcal · 15.2 g protein.*290 kcal.*1,070 kcal/);
});

test("View order adds the chicken to a salad when the only free choice is No hot premium", async (testContext) => {
	const salad = {
		...orderedChickenBowl,
		name: "Custom salad",
		price: 14.95,
		liveMenuItem: {
			coreLiveItem: {
				_id: "salad",
				macros_kcal: 566.3,
				macros_protein: 14.26,
				macros_carbs: 39.95,
				macros_fat: 39.99,
				options: [
					{
						name: "Choose your hot premium",
						minQty: 1,
						items: [
							{
								price: 495,
								item: { _id: "chicken", name: "Honey mustard chicken" },
							},
							{ price: 0, item: { _id: "plain", name: "No hot premium" } },
						],
					},
				],
			},
		},
		options: {
			items: [
				{
					id: 301,
					name: "Honey mustard chicken",
					qty: 1,
					unitPrice: 4.95,
					liveMenuItem: {
						_id: "chicken",
						macros_kcal: 359.5,
						macros_protein: 43.4,
						macros_carbs: 8.74,
						macros_fat: 17.42,
					},
				},
			],
		},
	} satisfies FeedrOrderItem;
	const details = await orderNutritionBreakdown(testContext, salad);
	assert.match(
		details,
		/Custom salad.*£10.*566\.3 kcal.*Honey mustard chicken.*£4\.95.*359\.5 kcal/,
	);
	assert.match(
		details,
		/Lunch total · £14\.95.*925\.8 kcal · 57\.66 g protein · 48\.69 g carbs · 57\.41 g fat/,
	);
	assert.doesNotMatch(
		details,
		/No hot premium|unavailable|count the same food twice/,
	);
});

for (const groupName of [
	"Add flat bread",
	"Extra fillings? Treat yourself...",
]) {
	test(`View order counts the bread separately when the optional group says “${groupName}”`, async (testContext) => {
		const potatoes = structuredClone(potatoesWithBread);
		const [group] = potatoes.liveMenuItem.coreLiveItem.options;
		assert(group);
		group.name = groupName;
		const details = await orderNutritionBreakdown(testContext, potatoes);
		assert.match(details, /Lunch total · £12\.42.*1,070 kcal/);
	});
}

for (const { reason, groups, freeAlternative } of [
	{
		reason: "the bread is an optional side",
		groups: [{ name: "Choose a side", minQty: 0 }],
	},
	{
		reason: "the vendor requires one extra",
		groups: [{ name: "Extras", minQty: 1 }],
	},
	{
		reason: "the bread replaces part of the dish",
		groups: [{ name: "Swap your extras", minQty: 0 }],
	},
	{
		reason: "the free choice removes onions instead of declining a side",
		groups: [{ name: "Choose your side", minQty: 1 }],
		freeAlternative: "No onions",
	},
	{
		reason: "the vendor requires two sides even if one choice says No side",
		groups: [{ name: "Choose your side", minQty: 2 }],
		freeAlternative: "No side",
	},
	{
		reason: "the same bread appears in two groups",
		groups: [
			{ name: "Add-ons", minQty: 0 },
			{ name: "Base", minQty: 1 },
		],
	},
]) {
	test(`when ${reason}, View order shows both prices and leaves the nutrition totals unknown`, async (testContext) => {
		const potatoes = structuredClone(potatoesWithBread);
		potatoes.liveMenuItem.coreLiveItem.options = groups.map((group) => ({
			...group,
			items: freeAlternative
				? [
						flatBreadChoice,
						{ price: 0, item: { _id: "other", name: freeAlternative } },
					]
				: [flatBreadChoice],
		}));
		const details = await orderNutritionBreakdown(testContext, potatoes);
		assert.match(
			details,
			/£9.92.*780 kcal.*£2.50.*290 kcal.*Lunch total · £12.42.*Nutrition totals unavailable.*include Mediterranean Flat Bread/,
		);
		assert.doesNotMatch(details, /1,070 kcal/);
	});
}

test("if Feedr omits the extra’s price and the bowl’s nutrition, View order shows the £15 total without guessing either figure", async (testContext) => {
	const orderPath = ["me", "ccOrders", "orders", 0, "items", 0];
	const { orders, profile } = await checkFeedrOrders(
		testContext,
		Response.json({
			data: {
				me: {
					...alexFeedrUser,
					ccOrders: wednesdayOrders(orderedChickenBowl),
				} satisfies FeedrAccountData,
			},
			errors: [{ path: [...orderPath, "options", "items", 1, "unitPrice"] }],
		}),
	);
	const [day] = reconcileLunchOrders(
		[],
		orders,
		new Map(),
		"2026-12-21",
		profile,
	).days;
	assert(day?.status === "ordered");
	const details = JSON.stringify(lunchNutritionView(day));
	assert.match(
		details,
		/Nutrition for this lunch.*Chicken bowl.*Price unavailable.*Rice.*£0.*Extra chicken.*Price unavailable.*Lunch total · £15.*Nutrition totals unavailable/,
	);
	assert.doesNotMatch(details, /£13|£2|count the same food twice/);
});

test("when Sauce and No sauce are both free, View order keeps the known fat total and leaves calories unknown", async (testContext) => {
	const sauce = { _id: "sauce", macros_kcal: 183, macros_fat: 0 };
	const wings = {
		...orderedChickenBowl,
		name: "Wings",
		price: 6.46,
		liveMenuItem: {
			coreLiveItem: {
				_id: "wings",
				macros_kcal: 290,
				macros_fat: 14,
				options: [
					{
						name: "Choose your sauce",
						minQty: 1,
						items: [
							{ price: 0, item: { _id: "sauce", name: "Sauce" } },
							{ price: 0, item: { _id: "plain", name: "No sauce" } },
						],
					},
				],
			},
		},
		options: {
			items: [
				{ id: 302, name: "Sauce", qty: 1, unitPrice: 0, liveMenuItem: sauce },
			],
		},
	} satisfies FeedrOrderItem;
	const details = await orderNutritionBreakdown(testContext, wings);
	assert.match(
		details,
		/Wings.*290 kcal.*Sauce.*183 kcal.*Lunch total · £6.46.*14 g fat.*include Sauce/,
	);
	assert.doesNotMatch(details, /473 kcal/);
});

test("fuelr checks every page of orders and counts each group’s price once, including extras and repeated portions", async (testContext) => {
	const { orders, requests } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({ ...alexFeedrUser, ccOrders: firstPage }),
		feedrAccountResponse({
			...alexFeedrUser,
			upcomingCcMenus: undefined,
			ccOrders: secondPage,
		}),
	);
	assert.equal(requests.length, 2);
	assert.partialDeepStrictEqual(
		await Promise.all(requests.map((request) => request.json())),
		[
			{ variables: { includeCalendar: true, orders: { offset: 0 } } },
			{ variables: { includeCalendar: false, orders: { offset: 1 } } },
		],
	);
	const items = orders?.itemsByDate.get("2026-12-23");
	assert(items && typeof items !== "string");
	assert.deepEqual(
		items.map((item) => [item.feedrOrderItemId, item.quantity, item.costPence]),
		[
			[101, 1, 1500],
			[102, 2, 200],
		],
	);
	assert.equal(items[0]?.options.length, 2);
	assert.partialDeepStrictEqual(items[0]?.options, [
		{
			id: 301,
			name: "Rice",
			costPence: 0,
			quantity: 1,
			allergens: ["sesame"],
			dietaries: [],
		},
		{
			id: 302,
			name: "Extra chicken",
			costPence: 200,
			quantity: 1,
			allergens: [],
			dietaries: [],
		},
	]);
	assert.equal(orderTotalPence(items), 1700);
});

for (const [problem, response] of [
	[
		"repeats an item on the second page",
		() =>
			feedrAccountResponse({
				...alexFeedrUser,
				ccOrders: { ...secondPage, orders: firstPage.orders },
			}),
	],
	[
		"changes the number of orders between pages",
		() =>
			feedrAccountResponse({
				...alexFeedrUser,
				ccOrders: {
					...secondPage,
					pageInfo: { ...secondPage.pageInfo, count: 3 },
				},
			}),
	],
	[
		"returns the next page for a different account",
		() => feedrAccountResponse({ ...samFeedrUser, ccOrders: secondPage }),
	],
	[
		"stops responding after the first page",
		() => new Response(null, { status: 503 }),
	],
] as const) {
	test(`if Feedr ${problem}, fuelr treats the order history as incomplete`, async (testContext) => {
		const { orders } = await checkFeedrOrders(
			testContext,
			feedrAccountResponse({ ...alexFeedrUser, ccOrders: firstPage }),
			response(),
		);
		assert.equal(orders, undefined);
	});
}

test("fuelr uses the office’s date for lunch and leaves out breakfast, past orders, and orders for other offices", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-07-19T23:30:00Z"),
	});
	const monday = {
		date: "2026-07-19T23:00:00Z",
		meal: "lunch",
		items: [
			{
				...orderedChickenBowl,
				ccSupplierOrder: {
					arrivalTime: "2026-07-20T11:30:00Z",
					arrivalTimeEnd: "2026-07-20T12:00:00Z",
				},
			},
		],
	};
	const orders = [
		monday,
		{ ...monday, meal: "breakfast" },
		{ ...monday, date: "2026-07-18T23:00:00Z" },
		{
			...monday,
			items: [{ ...orderedWater, accountLocation: { id: "other-office" } }],
		},
	];
	const user = {
		...alexFeedrUser,
		ccOrders: {
			orders,
			pageInfo: { count: orders.length, offset: 0, hasMore: false },
		},
	} satisfies FeedrAccountData;
	simulateFeedrApiResponses(
		testContext,
		cognitoTokenResponse(),
		feedrAccountResponse(user),
	);
	const result = await signInToFeedr(
		feedrCredentials.email,
		feedrCredentials.password,
	);
	assert(typeof result === "object");
	const lunches = result.verifiedUser.lunchOrders?.itemsByDate;
	assert(lunches);
	assert.deepEqual([...lunches.keys()], ["2026-07-20"]);
	const items = lunches.get("2026-07-20");
	assert(items && typeof items !== "string");
	assert.equal(items.length, 1);
	assert.deepEqual(items[0]?.delivery, { start: "12:30:00", end: "13:00:00" });
});

test("View order shows one time window per delivery when the same vendor delivers twice", () => {
	const { account, days } = createSampleLunchPlan();
	const order = days.find((day) => day.status === "ordered");
	assert(order);
	const [salad] = order.items;
	assert(salad);
	const water = {
		...salad,
		feedrOrderItemId: 18,
		name: "Water",
		costPence: 100,
	} satisfies OrderedItem;
	const laterWater = {
		...water,
		feedrOrderItemId: 19,
		delivery: { start: "13:30:00", end: "14:00:00" },
	} satisfies OrderedItem;
	const view = lunchOrderView(
		{ ...order, items: [salad, water, laterWater] },
		account.office,
	);
	const deliveryHeaders = view.blocks.filter(
		(block) => block.type === "context",
	);
	assert.equal(deliveryHeaders.length, 2);
	assert.partialDeepStrictEqual(deliveryHeaders, [
		{ elements: [{ text: "Example Kitchen → London office · 12:30–13:00" }] },
		{ elements: [{ text: "Example Kitchen → London office · 13:30–14:00" }] },
	]);
});

test("Home and View order distinguish £0 credit left from an unknown balance while ordering is open", () => {
	const { account, days } = createSampleLunchPlan();
	const order = days.find((day) => day.status === "ordered");
	assert(order);
	const noCredit = { ...order, creditPence: 0 };
	assert.partialDeepStrictEqual(orderSummary(noCredit).details, [
		{ elements: [{ text: "Example Kitchen · £0 credit left" }] },
	]);
	assert.partialDeepStrictEqual(
		lunchOrderView(noCredit, account.office).blocks,
		[{ text: { text: "£11 total\n*£0 credit left*" } }],
	);
	const unknownCredit = { ...order, creditPence: undefined };
	assert.partialDeepStrictEqual(orderSummary(unknownCredit).details, [
		{ elements: [{ text: "Example Kitchen · £11 total" }] },
	]);
	assert.partialDeepStrictEqual(
		lunchOrderView(unknownCredit, account.office).blocks,
		[{ text: { text: "*£11 total*\nCredit amount unknown" } }],
	);
});

test("fuelr ignores stock and ordering availability for a different vendor or delivery when showing an ordered Water", async (testContext) => {
	const drink = wednesdayDelivery.vendorMenus[0]?.drink;
	assert(drink);
	const soldOutVendor = {
		vendor: { id: orderedWater.vendor.id },
		drink: {
			...drink,
			items: drink.items.map((item) => ({ ...item, quantityRemaining: 0 })),
		},
	};
	const timeslots = [
		{
			...wednesdayDelivery,
			vendorMenus: [{ ...soldOutVendor, vendor: { id: "park-deli" } }],
		},
		{
			...wednesdayDelivery,
			startTime: "2026-12-23T13:30:00Z",
			endTime: "2026-12-23T14:00:00Z",
			vendorMenus: [soldOutVendor],
		},
	];
	const { calendar, orders, profile } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({
			...alexFeedrUser,
			ccOrders: wednesdayOrders(orderedWater),
			upcomingCcMenus: [
				{ ...wednesdayMenu, lunch: { ...wednesdayMenu.lunch, timeslots } },
			],
		}),
	);
	assert.equal(orders?.soldOutOrderItemIds.size, 0);
	const { days } = reconcileLunchOrders(
		calendar,
		orders,
		new Map(),
		"2026-12-21",
		profile,
	);
	const [day] = days;
	assert(day?.status === "ordered");
	assert.partialDeepStrictEqual(orderSummary(day).details, [
		{ elements: [{ text: "Example Kitchen · £1 total" }] },
	]);
});

test("if the calendar lists an item missing from history, fuelr can’t confirm that day’s order", async (testContext) => {
	const { orders } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({
			...alexFeedrUser,
			upcomingCcMenus: [
				{
					...wednesdayMenu,
					lunch: {
						...wednesdayMenu.lunch,
						orderedItems: { items: [{ id: orderedWater.id }] },
					},
				},
			],
		}),
	);
	assert.equal(orders?.itemsByDate.get("2026-12-23"), "unknown");
});

test("when Feedr confirms an order but reports an error reading the price, fuelr keeps the food and leaves the total unknown", async (testContext) => {
	const { orders } = await checkFeedrOrders(
		testContext,
		Response.json({
			data: {
				me: {
					...alexFeedrUser,
					ccOrders: wednesdayOrders({ ...orderedWater, price: null }),
				} satisfies FeedrAccountData,
			},
			errors: [{ path: ["me", "ccOrders", "orders", 0, "items", 0, "price"] }],
		}),
	);
	const items = orders?.itemsByDate.get("2026-12-23");
	assert(items && typeof items !== "string");
	assert.equal(items[0]?.name, "Water");
	assert.equal(orderTotalPence(items), undefined);
});

test("Home warns about the order, and View order shows which foods lack each label required by the user’s Feedr preferences", async (testContext) => {
	const { orders, profile } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({
			...alexFeedrUser,
			dietaryPreferences: {
				...alexFeedrUser.dietaryPreferences,
				halal: true,
				kosher: true,
			},
			ccOrders: wednesdayOrders(orderedChickenBowl, orderedWater),
		}),
	);
	const [day] = reconcileLunchOrders(
		[],
		orders,
		new Map(),
		"2026-12-21",
		profile,
	).days;
	assert(day?.status === "ordered");
	const home = JSON.stringify(orderSummary(day));
	assert.match(home, /may not meet the dietary preferences you saved on Feedr/);
	assert.doesNotMatch(home, /Halal|Kosher/);
	const dialog = JSON.stringify(lunchOrderView(day, "London office"));
	assert.match(
		dialog,
		/Your dietary preferences on Feedr include Halal and Kosher/,
	);
	assert.match(
		dialog,
		/The vendor hasn’t labelled Chicken bowl, Rice, or Extra chicken as Halal/,
	);
	assert.match(
		dialog,
		/The vendor hasn’t labelled Chicken bowl, Rice, Extra chicken, or Water as Kosher/,
	);
	assert.match(dialog, /hasn’t changed your order/);
});

test("if Feedr omits dietary labels for Rice, View order still warns about sesame and checks the rest of the order", async (testContext) => {
	const me = {
		...alexFeedrUser,
		allergens: { ...alexFeedrUser.allergens, sesame: true },
		dietaryPreferences: { ...alexFeedrUser.dietaryPreferences, halal: true },
		ccOrders: wednesdayOrders(orderedChickenBowl, orderedWater),
	} satisfies FeedrAccountData;
	const { orders, profile } = await checkFeedrOrders(
		testContext,
		Response.json({
			data: { me },
			errors: [
				{
					path: [
						"me",
						"ccOrders",
						"orders",
						0,
						"items",
						0,
						"options",
						"items",
						0,
						"liveMenuItem",
						"dietaries",
					],
				},
			],
		}),
	);
	const { days } = reconcileLunchOrders(
		undefined,
		orders,
		new Map(),
		"2026-12-21",
		profile,
	);
	const [day] = days;
	assert(day?.status === "ordered");
	const dialog = JSON.stringify(lunchOrderView(day, "London office"));
	assert.match(dialog, /lists sesame in the Rice/);
	assert.match(dialog, /couldn’t check Rice against your dietary preferences/);
	assert.match(
		dialog,
		/hasn’t labelled Chicken bowl or Extra chicken as Halal/,
	);
	assert.doesNotMatch(dialog, /hasn’t labelled Water|couldn’t check Water/);
	assert.match(dialog, /£16 total/);
});

test("View order warns when the vendor gives no allergen information for the selected Rice", async (testContext) => {
	const bowl = structuredClone(orderedChickenBowl);
	const [rice] = bowl.options.items;
	assert(rice);
	rice.liveMenuItem.allergens = [];
	const { orders, profile } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({
			...alexFeedrUser,
			allergens: { ...alexFeedrUser.allergens, milk: true },
			ccOrders: wednesdayOrders(bowl),
		}),
	);
	const [day] = reconcileLunchOrders(
		[],
		orders,
		new Map(),
		"2026-12-21",
		profile,
	).days;
	assert(day?.status === "ordered");
	assert.deepEqual(day.foodWarnings, [
		{ foodName: "Rice", conflict: { reason: "unknown-allergens" } },
	]);
	assert.match(
		JSON.stringify(orderSummary(day)),
		/Feedr didn’t provide allergen information for every item/,
	);
	assert.match(
		JSON.stringify(lunchOrderView(day, "London office")),
		/couldn’t check Rice against your allergies/,
	);
});

test("View order keeps two separately purchased Waters distinct and leaves a missing price, vendor, or delivery time unknown", async (testContext) => {
	const { orders, profile } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({
			...alexFeedrUser,
			ccOrders: wednesdayOrders(orderedWater, {
				...orderedWater,
				id: 103,
				vendor: null,
				ccSupplierOrder: null,
				price: null,
			}),
		}),
	);
	const { days } = reconcileLunchOrders(
		[],
		orders,
		new Map(),
		"2026-12-21",
		profile,
	);
	const [day] = days;
	assert(day?.status === "ordered");
	assert.deepEqual(
		day.items.map((item) => item.feedrOrderItemId),
		[102, 103],
	);
	const dialog = JSON.stringify(lunchOrderView(day, "London office"));
	assert.match(dialog, /Example Kitchen.*12:30–13:00.*Water · £1/);
	assert.match(
		dialog,
		/Vendor unknown.*Delivery time unknown.*Water · Price unavailable/,
	);
	assert.match(dialog, /Total unavailable/);
	assert.doesNotMatch(dialog, /£1 total|2 × Water/);
});

test("if Feedr omits the office for Wednesday’s order, fuelr leaves that order unverified and still shows Thursday’s lunch", async (testContext) => {
	const { orders, profile } = await checkFeedrOrders(
		testContext,
		feedrAccountResponse({
			...alexFeedrUser,
			ccOrders: wednesdayOrders({ ...orderedWater, accountLocation: null }),
		}),
	);
	const thursday = {
		date: Temporal.PlainDate.from("2026-12-24"),
		status: "waiting-for-menu",
	} as const;
	const { days, verifiedOrders } = reconcileLunchOrders(
		[thursday],
		orders,
		new Map(),
		"2026-12-21",
		profile,
	);
	const [wednesday, nextDay] = days;
	assert(wednesday?.status === "order-unknown");
	assert.match(
		JSON.stringify(lunchOrderView(wednesday, "London office")),
		/which office/,
	);
	assert.equal(verifiedOrders.size, 0);
	assert.deepEqual(nextDay, thursday);
});
