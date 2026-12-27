import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { FeedrSession } from "#src/feedr/authentication.ts";
import { readConnectedMenu } from "#src/feedr/lunch-menu.ts";
import { fullMenuView, menuItemView } from "#src/slack/lunch-menu.ts";
import {
	alexFeedrUser,
	cognitoTokens,
	simulateFeedrApiResponses,
	wednesdayMenu,
} from "../simulated-feedr-api-responses.ts";
import {
	categoryPage,
	exampleKitchen,
	feedrMenuData,
	feedrMenuResponse,
	menuDelivery,
	parkDeli,
} from "../simulated-feedr-menu.ts";

function loadMenu(testContext: TestContext, ...pages: Response[]) {
	const requests = simulateFeedrApiResponses(testContext, ...pages);
	const session = {
		idToken: cognitoTokens.IdToken,
		accessToken: cognitoTokens.AccessToken,
		refreshToken: cognitoTokens.RefreshToken,
		expiresAt: Date.now() + 60_000,
	} satisfies FeedrSession;
	const result = readConnectedMenu(
		{
			userId: alexFeedrUser.id,
			companyId: alexFeedrUser.account.id,
			feedrSession: JSON.stringify(session),
		},
		async () => assert.fail("The Feedr session is still valid."),
		{
			officeId: alexFeedrUser.accountLocation.id,
			feedrMenuDate: wednesdayMenu.date,
		},
	);
	return { requests, result };
}

test("Full menu keeps the vendor, category, and item order from Feedr, including sold-out food and the same Water in two deliveries", async (testContext) => {
	const { requests, result } = loadMenu(
		testContext,
		feedrMenuResponse(menuDelivery, {
			...menuDelivery,
			startTime: "2026-12-23T13:30:00Z",
			endTime: "2026-12-23T14:00:00Z",
			vendorMenus: [parkDeli],
		}),
	);
	const menu = await result;
	assert(menu !== "session-expired");
	assert.equal(requests.length, 1);
	assert.partialDeepStrictEqual(await requests[0]?.json(), {
		variables: {
			date: wednesdayMenu.date,
			meal: "lunch",
			offset: 0,
			main: { menuItemType: ["main"] },
			side: { menuItemType: ["side"] },
			drink: { menuItemType: ["drink"] },
		},
	});
	assert.deepEqual(
		menu.vendors.map((vendor) => [
			vendor.vendorName,
			vendor.deliveryStart.toString(),
			vendor.items.drink.at(-1)?.pricePence,
		]),
		[
			["Example Kitchen", "12:30:00", 100],
			["Park Deli", "12:30:00", 100],
			["Park Deli", "13:30:00", 100],
		],
	);
	assert.deepEqual(
		menu.vendors[0]?.items.side.map((item) => [item.name, item.pricePence]),
		[
			["Orange slaw", 300],
			["Peas", 200],
			["Chilli dip", 50],
		],
	);
	assert.match(
		JSON.stringify(fullMenuView(menu)),
		/Chicken bowl · £13.*Lentil salad · £11 · Sold out/,
	);
	const salad = menuItemView(menu, {
		vendorIndex: 0,
		category: "main",
		page: 0,
		itemIndex: 1,
	});
	assert.match(
		JSON.stringify(salad),
		/Sold out.*None declared.*Halal, Vegan, Vegetarian/,
	);
});

test("Full menu shows missing stock, price, ingredients, and allergen information as unknown", async (testContext) => {
	const water = parkDeli.drink.items[0];
	assert(water);
	const vendor = {
		...parkDeli,
		drink: categoryPage([
			{
				...water,
				quantityRemaining: null,
				liveVariation: { priceCustomerFacing: null },
				liveMenuItem: {
					...water.liveMenuItem,
					allergens: [],
					dietaries: null,
					ingredients: "   ",
					shortDescription: "Still water",
				},
			},
		]),
	};
	const menu = await loadMenu(
		testContext,
		feedrMenuResponse({ ...menuDelivery, vendorMenus: [vendor] }),
	).result;
	assert(menu !== "session-expired");
	const details = JSON.stringify(
		menuItemView(menu, {
			vendorIndex: 0,
			category: "drink",
			page: 0,
			itemIndex: 0,
		}),
	);
	assert.match(
		details,
		/Water · Price unknown · Stock unknown.*Still water.*Allergens · Unknown.*Dietary labels unknown.*Not provided/,
	);
	assert.doesNotMatch(details, /None declared|Included|£0/);
});

test("Full menu aligns the category buttons to the left and shows the item count for each category", async (testContext) => {
	const menu = await loadMenu(testContext, feedrMenuResponse(menuDelivery))
		.result;
	assert(menu !== "session-expired");
	for (const [vendorIndex, labels, selectedLabel] of [
		[0, ["Mains (2)", "Sides (3)", "Drinks (2)"], "Drinks (2)"],
		[1, ["Mains (1)", "Drinks (1)"], "Drinks (1)"],
	] as const) {
		const view = fullMenuView(menu, {
			vendorIndex,
			category: "drink",
			page: 0,
		});
		const categories = view.blocks.find(
			(block) => block.type === "layout" && "rows" in block,
		);
		assert(categories);
		assert.equal(categories.rows.length, 1);
		const buttonGroup = categories.rows[0]?.items[0];
		assert.equal(buttonGroup?.horizontal_alignment, "start");
		assert(buttonGroup?.block.type === "actions");
		const buttons = buttonGroup.block.elements.filter(
			(element) => element.type === "button",
		);
		assert.deepEqual(
			buttons.map((button) => button.text.text),
			labels,
		);
		assert.equal(
			buttons.find((button) => button.style === "primary")?.text.text,
			selectedLabel,
		);
		const fallback = categories.fallback?.[0];
		assert(
			fallback?.type === "section" &&
				fallback.accessory?.type === "static_select",
		);
		assert.equal(fallback.accessory.initial_option?.text.text, selectedLabel);
		assert.deepEqual(
			fallback.accessory.options,
			buttons.map(({ text, value }) => ({ text, value })),
		);
		assert.doesNotMatch(JSON.stringify(view), /Previous page|Next page/);
	}
});

test("Item details highlights each option name and keeps its price and food labels with it", async (testContext) => {
	const menu = await loadMenu(testContext, feedrMenuResponse(menuDelivery))
		.result;
	assert(menu !== "session-expired");
	const bowl = menuItemView(menu, {
		vendorIndex: 0,
		category: "main",
		itemIndex: 0,
		page: 0,
	});
	const options = bowl.blocks
		.flatMap((block) =>
			block.type === "rich_text" && "elements" in block ? block.elements : [],
		)
		.flatMap((section) =>
			section.type === "rich_text_section" ? section.elements : [],
		)
		.filter((element) => element.type === "text");
	assert.deepEqual(
		options
			.filter((element) => element.style?.bold)
			.map(({ text }) => text.trim()),
		["Rice", "Greens", "Extra chicken", "Cheese"],
	);
	const readableOptions = options.map(({ text }) => text).join("");
	assert.match(
		readableOptions,
		/Rice · Included\nAllergens · Sesame\n\nGreens · Included/,
	);
	assert.match(
		readableOptions,
		/Extra chicken · \+£2\nAllergens · None declared\n\nCheese · \+£1\nAllergens · Milk/,
	);
});

function kitchenPage(offset: number, itemIndex = offset) {
	return {
		...menuDelivery,
		vendorMenus: [
			{
				...exampleKitchen,
				main: categoryPage(
					exampleKitchen.main.items.slice(itemIndex, itemIndex + 1),
					offset,
					2,
				),
				side: categoryPage([], offset),
				drink: categoryPage(
					offset ? [] : exampleKitchen.drink.items.slice(0, 1),
					offset,
					1,
				),
			},
		],
	};
}

test("if only the mains continue onto a second Feedr page, Full menu shows both mains and the drink once", async (testContext) => {
	const { requests, result } = loadMenu(
		testContext,
		feedrMenuResponse(kitchenPage(0)),
		feedrMenuResponse(kitchenPage(1)),
	);
	const menu = await result;
	assert(menu !== "session-expired");
	assert.deepEqual(
		menu.vendors[0]?.items.main.map((item) => item.name),
		["Chicken bowl", "Lentil salad"],
	);
	assert.equal(menu.vendors[0]?.items.drink.length, 1);
	assert.equal(requests.length, 2);
	assert.partialDeepStrictEqual(await requests[1]?.json(), {
		variables: { offset: 1 },
	});
});

const secondPage = feedrMenuData(kitchenPage(1));
for (const [problem, menuData] of [
	["repeats an offer", feedrMenuData(kitchenPage(1, 0))],
	["repeats the first page", feedrMenuData(kitchenPage(0))],
	["skips an item", feedrMenuData(kitchenPage(1, 2))],
	["drops a vendor", feedrMenuData()],
	[
		"changes the delivery time",
		feedrMenuData({ ...kitchenPage(1), startTime: "2026-12-23T11:00:00Z" }),
	],
	["returns another user’s menu", { ...secondPage, id: "different" }],
	[
		"returns another company’s menu",
		{ ...secondPage, account: { id: "other" } },
	],
	[
		"returns another office’s menu",
		{
			...secondPage,
			accountLocation: { ...secondPage.accountLocation, id: "other" },
		},
	],
] as const) {
	test(`if Feedr ${problem} on the second page, fuelr refuses to show an incomplete lunch menu`, async (testContext) => {
		await assert.rejects(
			loadMenu(
				testContext,
				feedrMenuResponse(kitchenPage(0)),
				Response.json({ data: { me: menuData } }),
			).result,
		);
	});
}

test("long ingredient lists stay readable in Slack and menu item names cannot create Slack mentions", async (testContext) => {
	const ingredients = "Rice, herbs, and spices. ".repeat(225);
	const water = parkDeli.drink.items[0];
	assert(water);
	const menu = await loadMenu(
		testContext,
		feedrMenuResponse({
			...menuDelivery,
			vendorMenus: [
				{
					...parkDeli,
					drink: categoryPage([
						{
							...water,
							liveMenuItem: {
								...water.liveMenuItem,
								ingredients,
								name: "Water <!channel>",
							},
						},
					]),
				},
			],
		}),
	).result;
	assert(menu !== "session-expired");
	const view = menuItemView(menu, {
		vendorIndex: 0,
		category: "drink",
		page: 0,
		itemIndex: 0,
	});
	const sections = view.blocks.flatMap((block) =>
		(block.type === "section" || block.type === "header") &&
		"text" in block &&
		block.text
			? [block.text]
			: [],
	);
	assert(sections.some((text) => text.text.includes("Water <!channel>")));
	assert(
		sections.every(
			(text) => text.text.length <= 3000 && text.type === "plain_text",
		),
	);
	assert(
		sections
			.map((text) => text.text)
			.join("")
			.includes(ingredients.trim()),
	);
});
