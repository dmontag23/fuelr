import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { ModalView } from "@slack/types";
import type { FeedrSession } from "#src/feedr/authentication.ts";
import { readConnectedMenu } from "#src/feedr/lunch-menu.ts";
import { foodConflicts, menuItemConflicts } from "#src/lunch/restrictions.ts";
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
	kitchenMenu,
	menuDelivery,
	parkDeli,
} from "../simulated-feedr-menu.ts";

function menuDishLabels(view: ModalView) {
	return view.blocks.flatMap((block) =>
		block.type === "section" &&
		"accessory" in block &&
		block.accessory?.type === "button" &&
		block.accessory.text.text === "Details"
			? [block.text?.text]
			: [],
	);
}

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

test("Full menu preserves zeroes and hides only the invalid or failed figures for each dish and option", async (testContext) => {
	const { kitchen, bowl, rice } = kitchenMenu();
	bowl.liveMenuItem.macros_fat = -1;
	bowl.liveMenuItem.macros_carbs = null;
	rice.item.macros_protein = 4;
	rice.item.macros_fat = 0;
	const me = feedrMenuData({ ...menuDelivery, vendorMenus: [kitchen] });
	const dishPath = [
		"me",
		"ccMenu",
		"mealServiceData",
		"timeslots",
		0,
		"vendorMenus",
		0,
		"main",
		"items",
		0,
		"liveMenuItem",
	];
	const { result, requests } = loadMenu(
		testContext,
		Response.json({
			data: { me },
			errors: [
				{ path: [...dishPath, "macros_protein"] },
				{
					path: [
						...dishPath,
						"options",
						0,
						"items",
						0,
						"item",
						"macros_protein",
					],
				},
			],
		}),
	);
	const menu = await result;
	assert(menu !== "session-expired");
	const mains = fullMenuView(menu, {
		vendorIndex: 0,
		category: "main",
		page: 0,
		showNutrition: true,
	});
	assert.match(
		JSON.stringify(mains),
		/Feedr only lists calories for these mains/,
	);
	assert.equal(menuDishLabels(mains)[0], "Chicken bowl · £13\n410 kcal");
	const bowlDetails = menuItemView(menu, {
		vendorIndex: 0,
		page: 0,
		itemIndex: 0,
		category: "main",
		showNutrition: true,
	});
	assert.match(
		JSON.stringify(bowlDetails),
		/410 kcal · Protein, carbs, and fat unavailable.*Rice.*0 g fat · Calories, protein, and carbs unavailable/,
	);
	assert.equal(requests.length, 1);
});

test("a Sesame allergy excludes Rice, and a Milk allergy excludes Cheese, but the bowl still fits with Greens", async (testContext) => {
	const me = feedrMenuData(menuDelivery);
	me.allergens = { ...alexFeedrUser.allergens, sesame: true, milk: true };
	const { requests, result } = loadMenu(
		testContext,
		Response.json({ data: { me } }),
	);
	const menu = await result;
	assert(menu !== "session-expired");
	assert.equal(requests.length, 1);
	const bowl = menu.vendors[0]?.items.main[0];
	assert(bowl);
	assert.deepEqual(menuItemConflicts(bowl, menu.profile), []);
	assert.doesNotMatch(JSON.stringify(fullMenuView(menu)), /Excluded/);
	const details = JSON.stringify(
		menuItemView(menu, {
			vendorIndex: 0,
			category: "main",
			itemIndex: 0,
			page: 0,
		}),
	);
	assert.match(
		details,
		/Rice.*Excluded from draft orders · Contains sesame.*Greens.*Extra chicken.*Cheese.*Excluded from draft orders · Contains milk/,
	);
	assert.equal(details.match(/Excluded/g)?.length, 2);
});

test("when none of the 13 mains are labelled Kosher, Full menu explains the exclusion once on each page", async (testContext) => {
	const [bowl, salad] = exampleKitchen.main.items;
	assert(bowl && salad);
	const mains = Array.from({ length: 13 }, (_, index) => ({
		...(index % 2 === 0 ? bowl : salad),
		id: String(index),
	}));
	const me = feedrMenuData({
		...menuDelivery,
		vendorMenus: [{ ...exampleKitchen, main: categoryPage(mains) }],
	});
	me.dietaryPreferences = { ...alexFeedrUser.dietaryPreferences, kosher: true };
	const menu = await loadMenu(testContext, Response.json({ data: { me } }))
		.result;
	assert(menu !== "session-expired");
	for (const page of [0, 1]) {
		const view = fullMenuView(menu, { vendorIndex: 0, category: "main", page });
		const notice = view.blocks.find((block) => block.type === "alert");
		assert.partialDeepStrictEqual(notice, {
			level: "info",
			text: {
				text: "All 13 mains excluded from draft orders\nNot labelled Kosher",
			},
		});
		const text = JSON.stringify(view);
		assert.match(text, /of 13 · All excluded from draft orders/);
		assert.equal(text.match(/Not labelled Kosher/g)?.length, 1);
		assert.match(text, /Chicken bowl · £13.*Lentil salad · £11 · Sold out/);
		assert.doesNotMatch(text, /No suitable choice for Base/);
	}
});

test("when a main on page two fits the profile, Full menu explains each exclusion on page one", async (testContext) => {
	const [bowl, salad] = exampleKitchen.main.items;
	assert(bowl && salad);
	const mains = Array.from({ length: 10 }, (_, index) => ({
		...bowl,
		id: String(index),
	}));
	const me = feedrMenuData({
		...menuDelivery,
		vendorMenus: [
			{
				...exampleKitchen,
				main: categoryPage([...mains, { ...salad, quantityRemaining: 1 }]),
			},
		],
	});
	me.dietaryPreferences = { ...alexFeedrUser.dietaryPreferences, halal: true };
	const menu = await loadMenu(testContext, Response.json({ data: { me } }))
		.result;
	assert(menu !== "session-expired");
	const firstPage = fullMenuView(menu);
	assert(!firstPage.blocks.some((block) => block.type === "alert"));
	assert.equal(
		menuDishLabels(firstPage)[0],
		"Chicken bowl · £13\n🚫 Excluded from draft orders · Not labelled Halal",
	);
	const secondPage = fullMenuView(menu, {
		vendorIndex: 0,
		category: "main",
		page: 1,
	});
	assert.match(JSON.stringify(secondPage), /Lentil salad · £11/);
	assert.doesNotMatch(JSON.stringify(secondPage), /excluded/i);
});

test("when every main is excluded, Full menu distinguishes a declared allergen from missing information", async (testContext) => {
	const vendor = structuredClone(exampleKitchen);
	const salad = vendor.main.items[1];
	assert(salad);
	salad.liveMenuItem.allergens = [];
	const me = feedrMenuData({ ...menuDelivery, vendorMenus: [vendor] });
	me.allergens = { ...alexFeedrUser.allergens, soybeans: true };
	const menu = await loadMenu(testContext, Response.json({ data: { me } }))
		.result;
	assert(menu !== "session-expired");
	const view = fullMenuView(menu);
	assert.deepEqual(menuDishLabels(view), [
		"Chicken bowl · £13\n🚫 Excluded from draft orders · Contains soybeans",
		"Lentil salad · £11 · Sold out\n🚫 Excluded from draft orders · Allergen information missing",
	]);
});

test("if Rice contains sesame and Greens has no allergen information, Full menu explains why neither base qualifies", async (testContext) => {
	const me = structuredClone(feedrMenuData(menuDelivery));
	me.allergens = { ...alexFeedrUser.allergens, sesame: true };
	const greens =
		me.ccMenu.mealServiceData.timeslots?.[0]?.vendorMenus[0]?.main.items[0]
			?.liveMenuItem.options?.[0]?.items[1]?.item;
	assert(greens?.name === "Greens");
	greens.allergens = [];
	const menu = await loadMenu(testContext, Response.json({ data: { me } }))
		.result;
	assert(menu !== "session-expired");
	assert.match(
		JSON.stringify(fullMenuView(menu)),
		/Chicken bowl · £13\\n🚫 Excluded from draft orders · No suitable choice for Base/,
	);
	assert.match(
		JSON.stringify(
			menuItemView(menu, {
				vendorIndex: 0,
				category: "main",
				page: 0,
				itemIndex: 0,
			}),
		),
		/No suitable choice for Base.*Rice.*Contains sesame.*Greens.*Excluded from draft orders · Allergen information missing/,
	);
});

test("Water at Park Deli meets the Halal and Vegetarian preferences but lacks a Kosher label", async (testContext) => {
	const me = feedrMenuData(menuDelivery);
	me.dietaryPreferences = {
		...alexFeedrUser.dietaryPreferences,
		halal: true,
		vegetarian: true,
	};
	const menu = await loadMenu(testContext, Response.json({ data: { me } }))
		.result;
	assert(menu !== "session-expired");
	const deli = menu.vendors[1];
	assert(deli);
	const eligibleFoods = [...deli.items.main, ...deli.items.drink].filter(
		(item) => menuItemConflicts(item, menu.profile).length === 0,
	);
	assert.deepEqual(
		eligibleFoods.map((item) => item.name),
		["Water"],
	);
	const [water] = eligibleFoods;
	assert(water);
	assert.deepEqual(
		foodConflicts(water, {
			...menu.profile,
			dietaryPreferences: ["halal", "kosher"],
		}),
		[{ reason: "diet", missingLabels: ["kosher"] }],
	);
});

test("when the vendor requires two extras, one suitable extra isn’t enough to order the bowl", async (testContext) => {
	const vendor = structuredClone(exampleKitchen);
	const extras = vendor.main.items[0]?.liveMenuItem.options?.[1];
	assert(extras?.name === "Extras");
	extras.minQty = 2;
	const me = feedrMenuData({ ...menuDelivery, vendorMenus: [vendor] });
	me.allergens = { ...alexFeedrUser.allergens, milk: true };
	const menu = await loadMenu(testContext, Response.json({ data: { me } }))
		.result;
	assert(menu !== "session-expired");
	const details = menuItemView(menu, {
		vendorIndex: 0,
		category: "main",
		itemIndex: 0,
		page: 0,
	});
	assert.match(
		JSON.stringify(details),
		/Excluded from draft orders · Extras · 2 required, only 1 suitable.*Cheese.*Contains milk/,
	);
});

test("when Feedr can’t confirm a dietary preference, Full menu still flags allergens and warns that the profile check is incomplete", async (testContext) => {
	const me = feedrMenuData(menuDelivery);
	me.allergens = { ...alexFeedrUser.allergens, soybeans: true };
	const menu = await loadMenu(
		testContext,
		Response.json({
			data: { me },
			errors: [{ path: ["me", "dietaryPreferences", "halal"] }],
		}),
	).result;
	assert(menu !== "session-expired");
	assert.match(
		JSON.stringify(fullMenuView(menu)),
		/couldn’t check your dietary preferences on Feedr.*Chicken bowl · £13\\n🚫 Excluded from draft orders · Contains soybeans/,
	);
	const salad = menu.vendors[0]?.items.main[1];
	assert(salad);
	assert.deepEqual(menuItemConflicts(salad, menu.profile), [
		{ reason: "incomplete-profile", missing: "dietary-preferences" },
	]);
});

test("Full menu and Item details use the office’s local start time when Feedr gives no end time", async (testContext) => {
	const parisMenu = feedrMenuData({
		...menuDelivery,
		startTime: "2026-12-23T11:30:00Z",
		endTime: null,
		vendorMenus: [exampleKitchen],
	});
	parisMenu.accountLocation.timezone = "Europe/Paris";
	const { result } = loadMenu(
		testContext,
		Response.json({ data: { me: parisMenu } }),
	);
	const menu = await result;
	assert(menu !== "session-expired");
	const bowl = menuItemView(menu, {
		vendorIndex: 0,
		category: "main",
		page: 0,
		itemIndex: 0,
	});
	assert.partialDeepStrictEqual(fullMenuView(menu).blocks, [
		{ text: { text: "Example Kitchen · 12:30" } },
	]);
	assert.partialDeepStrictEqual(bowl.blocks, [
		{ text: { text: "Wed 23 Dec · Example Kitchen · 12:30" } },
	]);
});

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
	const fullMenu = fullMenuView(menu);
	const controls = fullMenu.blocks[0];
	assert(controls?.type === "actions" && "elements" in controls);
	const picker = controls.elements.find(
		(element) => element.type === "static_select",
	);
	assert.deepEqual(
		picker?.options?.map((option) => option.text.text),
		[
			"Example Kitchen · 12:30–13:00",
			"Park Deli · 12:30–13:00",
			"Park Deli · 13:30–14:00",
		],
	);
	const laterWater = menuItemView(menu, {
		vendorIndex: 2,
		category: "drink",
		page: 0,
		itemIndex: 0,
	});
	assert.partialDeepStrictEqual(laterWater.blocks, [
		{ text: { text: "Wed 23 Dec · Park Deli · 13:30–14:00" } },
	]);
	assert.match(JSON.stringify(laterWater), /Water · £1/);
	assert.doesNotMatch(JSON.stringify(laterWater), /12:30/);
	assert.match(
		JSON.stringify(fullMenu),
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

test("Full menu explains when a vendor has no items and keeps the other vendor’s menu available", async (testContext) => {
	const emptyKitchen = {
		...exampleKitchen,
		main: categoryPage([]),
		side: categoryPage([]),
		drink: categoryPage([]),
	};
	const menu = await loadMenu(
		testContext,
		feedrMenuResponse({
			...menuDelivery,
			vendorMenus: [emptyKitchen, parkDeli],
		}),
	).result;
	assert(menu !== "session-expired");
	const emptyMenu = fullMenuView(menu);
	assert.match(
		JSON.stringify(emptyMenu),
		/Example Kitchen.*Park Deli.*This vendor has no items on the menu yet/,
	);
	assert.deepEqual(menuDishLabels(emptyMenu), []);
	const deli = fullMenuView(menu, {
		vendorIndex: 1,
		category: "main",
		page: 0,
	});
	assert.deepEqual(menuDishLabels(deli), ["Chicken wrap · £14"]);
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
				liveVariation: { ...water.liveVariation, priceCustomerFacing: null },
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

test("Full menu and the bowl’s options follow the user’s goal order and show a missing figure only once per category", async (testContext) => {
	const { kitchen, rice } = kitchenMenu();
	rice.item.macros_carbs = 40;
	rice.item.macros_protein = 4;
	const { result } = loadMenu(
		testContext,
		feedrMenuResponse({ ...menuDelivery, vendorMenus: [kitchen] }),
	);
	const menu = await result;
	assert(menu !== "session-expired");
	const withGoals = { ...menu, goalNutrients: ["carbs", "protein"] as const };
	assert.equal(
		menuDishLabels(fullMenuView(withGoals))[0],
		"Chicken bowl · £13\n32 g carbs · 30 g protein",
	);
	const selection = {
		vendorIndex: 0,
		category: "main",
		page: 0,
		itemIndex: 0,
	} as const;
	const bowl = JSON.stringify(menuItemView(withGoals, selection).blocks);
	assert.match(
		bowl,
		/32 g carbs · 30 g protein.*Rice.*40 g carbs · 4 g protein/,
	);
	assert.doesNotMatch(bowl, /kcal|g fat/);
	const fullNutrition = JSON.stringify(
		menuItemView(withGoals, { ...selection, showNutrition: true }).blocks,
	);
	assert.match(fullNutrition, /My goals.*410 kcal.*18 g fat/);
	const sides = JSON.stringify(
		fullMenuView(withGoals, { vendorIndex: 0, category: "side", page: 0 })
			.blocks,
	);
	assert.match(
		sides,
		/Feedr hasn’t provided carbs and protein for these sides/,
	);
	assert.doesNotMatch(sides, /Carbs unavailable|Protein unavailable/);
});

test("Full menu flags conflicting calories on a dish and an option only when their nutrition is visible", async (context) => {
	const { kitchen } = kitchenMenu();
	const { result } = loadMenu(
		context,
		feedrMenuResponse({ ...menuDelivery, vendorMenus: [kitchen] }),
	);
	const menu = await result;
	assert(menu !== "session-expired");
	const bowl = menu.vendors[0]?.items.main[0];
	const rice = bowl?.options?.[0]?.choices[0];
	assert(bowl && rice);
	bowl.nutritionPerServing = {
		calories: { amount: 338 },
		protein: { amount: 20 },
		carbs: { amount: 500 },
		fat: { amount: 10 },
	};
	rice.nutritionPerServing = {
		calories: { amount: 200 },
		protein: { amount: 4 },
		carbs: { amount: 80 },
		fat: { amount: 0 },
	};
	const selection = {
		vendorIndex: 0,
		category: "main",
		page: 0,
		itemIndex: 0,
	} as const;
	const warning = /Feedr’s calories don’t match/g;
	assert.doesNotMatch(JSON.stringify(fullMenuView(menu).blocks), warning);
	assert.doesNotMatch(
		JSON.stringify(menuItemView(menu, selection).blocks),
		warning,
	);
	const withGoals = { ...menu, goalNutrients: ["carbs"] as const };
	assert.match(
		menuDishLabels(fullMenuView(withGoals))[0] ?? "",
		/500 g carbs.*⚠️/s,
	);
	const details = JSON.stringify(
		menuItemView(menu, { ...selection, showNutrition: true }).blocks,
	);
	assert.match(
		details,
		/338 kcal.*500 g carbs.*⚠️.*Rice.*200 kcal.*80 g carbs.*⚠️/,
	);
	assert.equal(details.match(warning)?.length, 2);
});
