import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { type FeedrAccountData, signInToFeedr } from "#src/feedr/account.ts";
import { orderTotalPence, reconcileLunchOrders } from "#src/lunch/orders.ts";
import { lunchOrderView, orderSummary } from "#src/slack/lunch-order.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";
import {
	alexFeedrUser,
	cognitoTokenResponse,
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
	assert.deepEqual(items[0]?.options, [
		{
			id: 301,
			name: "Rice",
			quantity: 1,
			allergens: ["sesame"],
			dietaries: [],
		},
		{
			id: 302,
			name: "Extra chicken",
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
	const soldOutVendor = {
		vendor: { id: orderedWater.vendor.id },
		otherItems: {
			pageInfo: { count: 1 },
			items: [{ quantityRemaining: 0, liveMenuItem: { _id: "water" } }],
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
