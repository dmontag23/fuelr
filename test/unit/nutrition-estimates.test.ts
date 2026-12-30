import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { categoryPage, readMenuItem } from "#src/feedr/menu-offers.ts";
import type { LunchAvailability } from "#src/lunch/availability.ts";
import type { MenuItem } from "#src/lunch/menu.ts";
import { lunchNutrition } from "#src/lunch/nutrition.ts";
import {
	type MenuServing,
	menuServings,
	selectedServings,
} from "#src/lunch/nutrition-estimates.ts";
import { prepareDraft } from "#src/lunch/prepare-draft.ts";
import { createNutritionEstimator } from "#src/openai/nutrition.ts";
import { lunchNutritionView } from "#src/slack/nutrition.ts";
import { exampleKitchen } from "../simulated-feedr-menu.ts";
import { nutritionResponse } from "../simulated-nutrition-response.ts";

const riceEstimate = { index: 0, calories: 176, protein: 4, carbs: 40, fat: 0 };
const chickenEstimate = {
	index: 1,
	calories: 100,
	protein: 16,
	carbs: 0,
	fat: 4,
};

function requestFoods(body: unknown) {
	const { input } = z.object({ input: z.string() }).parse(body);
	return z
		.array(z.looseObject({ index: z.int(), name: z.string() }))
		.parse(JSON.parse(input));
}

function bowlMenu() {
	const [bowl] = categoryPage
		.parse(exampleKitchen.main)
		.items.map(readMenuItem);
	const [bases, extras] = bowl?.options ?? [];
	const rice = bases?.choices[0];
	const chicken = extras?.choices[0];
	assert(bowl && bases && rice && extras && chicken);
	bowl.options = [
		{ ...bases, choices: [rice] },
		{ ...extras, choices: [chicken] },
	];
	return { bowl, rice, chicken };
}

function bowlLunchDay(bowl: MenuItem) {
	return {
		status: "scheduled",
		date: Temporal.PlainDate.from("2026-12-21"),
		feedrMenuDate: Temporal.Instant.from("2026-12-21T00:00:00Z"),
		creditPence: 1800,
		deliveries: [
			{
				status: "open",
				start: Temporal.PlainTime.from("12:30"),
				vendors: [
					{
						id: "vendor",
						name: "Example Kitchen",
						mains: [bowl],
						sides: [],
						drinks: [],
					},
				],
			},
		],
	} satisfies LunchAvailability;
}

test("when Rice appears twice on the menu, a draft identifies the selected base and an ambiguous receipt leaves the group out", () => {
	const { bowl, rice } = bowlMenu();
	const [base, extras] = bowl.options ?? [];
	assert(base && extras);
	bowl.options = [{ ...extras, choices: [rice] }, base];
	const day = bowlLunchDay(bowl);
	const draft = prepareDraft(day, { allergies: [], dietaryPreferences: [] });
	assert.equal(draft.status, "draft");
	const draftServings = selectedServings(day, draft.items, draft.vendorId);
	assert.equal(draftServings[1]?.description, "Base");
	const receiptServings = selectedServings(day, [
		{
			feedrOrderItemId: 1,
			menuItemId: bowl.feedrItemId,
			name: bowl.name,
			quantity: 1,
			vendor: { id: draft.vendorId, name: draft.vendor },
			options: [{ id: 2, name: rice.name, quantity: 1 }],
		},
	]);
	assert.equal(receiptServings[1]?.food.name, "Rice");
	assert.equal(receiptServings[1]?.description, undefined);
});

test("a 50 g protein target picks Rice and Extra chicken from estimated portions, keeping the bowl’s published figures", async (context) => {
	const { bowl, rice } = bowlMenu();
	rice.nutritionContribution = {
		calories: "additional",
		protein: "additional",
		carbs: "additional",
		fat: "additional",
	};
	const requests: Request[] = [];
	context.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			requests.push(new Request(...args));
			return nutritionResponse([chickenEstimate, riceEstimate]);
		},
	);
	const estimateNutrition = createNutritionEstimator("test-key");
	await estimateNutrition(menuServings("main", [bowl]));
	const [request] = requests;
	assert(request);
	assert.equal(request.url, "https://api.openai.com/v1/responses");
	const body = await request.json();
	assert.partialDeepStrictEqual(body, {
		model: "gpt-6.2-sol",
		reasoning: { effort: "low" },
		store: false,
		text: { format: { type: "json_schema", strict: true } },
	});
	assert.deepEqual(requestFoods(body), [
		{ index: 0, category: "option", name: "Rice", description: "Base" },
		{
			index: 1,
			category: "option",
			name: "Extra chicken",
			description: "Extras",
		},
	]);
	const draft = prepareDraft(
		bowlLunchDay(bowl),
		{ allergies: [], dietaryPreferences: [] },
		{ nutritionGoals: [{ nutrient: "protein", target: 50 }] },
	);
	assert.equal(draft.status, "draft");
	const breakdown = JSON.stringify(lunchNutritionView(draft));
	assert.match(
		breakdown,
		/Chicken bowl.*410 kcal · 30 g protein.*Rice.*~176 kcal · ~4 g protein.*Extra chicken.*~100 kcal · ~16 g protein/,
	);
	assert.match(
		breakdown,
		/£15.*~686 kcal · ~50 g protein · ~72 g carbs · ~22 g fat/,
	);
	assert.deepEqual(
		draft.items[0]?.options?.map((option) => option.name),
		["Rice", "Extra chicken"],
	);
});

test("estimates fill individual gaps without overriding Feedr zeroes or deciding whether a choice is included", async (context) => {
	const { bowl, rice, chicken } = bowlMenu();
	rice.nutritionPerServing = { fat: { amount: 0 }, calories: { amount: 165 } };
	chicken.nutritionContribution = "no-food";
	const requests: Request[] = [];
	context.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			requests.push(new Request(...args));
			return nutritionResponse([
				{ ...riceEstimate, protein: 0, carbs: null, fat: 9 },
			]);
		},
	);
	await createNutritionEstimator("test-key")(menuServings("main", [bowl]));
	assert.equal(requests.length, 1);
	assert.deepEqual(rice.nutritionPerServing, {
		fat: { amount: 0 },
		calories: { amount: 165 },
		protein: { amount: 0, estimated: true },
	});
	assert.equal(chicken.nutritionPerServing, undefined);
	const lunch = lunchNutrition([
		{ ...bowl, quantity: 1, options: [{ ...rice, quantity: 1 }] },
	]);
	assert.equal(lunch.totals.protein, undefined);
	assert.equal(lunch.totals.fat?.amount, 18);
	assert.deepEqual([...lunch.ambiguousChoices], ["Rice"]);
});

test("two concurrent menu checks share estimates, and a changed description or Feedr figure gets a fresh check", async (context) => {
	const { bowl } = bowlMenu();
	function salad(description: string, calories: number): MenuItem {
		return {
			...bowl,
			name: "Salad",
			description,
			nutritionPerServing: { calories: { amount: calories } },
			options: [],
		};
	}
	const requests: Request[] = [];
	context.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			requests.push(new Request(...args));
			return nutritionResponse([
				{ ...riceEstimate, calories: null, protein: requests.length * 10 },
			]);
		},
	);
	const estimateNutrition = createNutritionEstimator("test-key");
	const first = salad("150 g", 200);
	const second = salad("150 g", 200);
	await Promise.all(
		[first, second].map((food) =>
			estimateNutrition(menuServings("main", [food])),
		),
	);
	assert.equal(second.nutritionPerServing?.protein?.amount, 10);
	const same = salad("150 g", 200);
	const larger = salad("300 g", 200);
	const revised = salad("300 g", 400);
	for (const food of [same, larger, revised])
		await estimateNutrition(menuServings("main", [food]));
	assert.equal(requests.length, 3);
	assert.deepEqual(
		[first, second, same, larger, revised].map(
			(food) => food.nutritionPerServing?.protein?.amount,
		),
		[10, 10, 10, 20, 30],
	);
	const request = requests[0];
	assert(request);
	const body = await request.json();
	assert.deepEqual(requestFoods(body), [
		{
			index: 0,
			category: "main",
			name: "Salad",
			description: "150 g",
			published: { calories: 200 },
		},
	]);
});

test("two different menus share the limit of 20 simultaneous nutrition requests and both finish", async (context) => {
	let activeRequests = 0;
	let peakRequests = 0;
	context.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			const foods = requestFoods(await new Request(...args).json());
			activeRequests++;
			peakRequests = Math.max(peakRequests, activeRequests);
			await new Promise<void>((resolve) => setImmediate(resolve));
			activeRequests--;
			return nutritionResponse(
				foods.map(({ index }) => ({ ...riceEstimate, index })),
			);
		},
	);
	const estimateNutrition = createNutritionEstimator("test-key");
	const menus = ["Kitchen", "Deli"].map((vendor) =>
		Array.from(
			{ length: 144 },
			(_, index): MenuServing => ({
				category: "main",
				food: { name: `${vendor} dish ${index}` },
			}),
		),
	);
	const results = await Promise.all(menus.map(estimateNutrition));
	assert.deepEqual(results, ["complete", "complete"]);
	assert.equal(peakRequests, 20);
	assert(
		menus
			.flat()
			.every(({ food }) => food.nutritionPerServing?.protein?.amount === 4),
	);
});

test("a menu refresh retries only the foods whose estimates failed", async (context) => {
	function freshMenu(): MenuServing[] {
		return Array.from({ length: 35 }, (_, index) => ({
			category: "main",
			food: { name: `Dish ${index + 1}` },
		}));
	}
	let failedFoods: string[] | undefined;
	const retriedFoods: string[] = [];
	let refreshing = false;
	context.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			const foods = requestFoods(await new Request(...args).json());
			if (refreshing) retriedFoods.push(...foods.map((food) => food.name));
			else if (foods.some((food) => food.name === "Dish 35")) {
				failedFoods = foods.map((food) => food.name);
				return new Response(null, { status: 503 });
			}
			return nutritionResponse(
				foods.map(({ index }) => ({ ...riceEstimate, index })),
			);
		},
	);
	const estimateNutrition = createNutritionEstimator("test-key");
	const firstMenu = freshMenu();
	assert.equal(await estimateNutrition(firstMenu), "unavailable");
	assert.equal(firstMenu[0]?.food.nutritionPerServing?.protein?.amount, 4);
	assert.equal(firstMenu.at(-1)?.food.nutritionPerServing, undefined);
	refreshing = true;
	const refreshedMenu = freshMenu();
	assert.equal(await estimateNutrition(refreshedMenu), "complete");
	assert.deepEqual(retriedFoods, failedFoods);
	assert(
		refreshedMenu.every(
			({ food }) => food.nutritionPerServing?.protein?.amount === 4,
		),
	);
});

test("a failed or invalid model response keeps the published food and leaves gaps open for the next check", async (context) => {
	const { bowl, rice, chicken } = bowlMenu();
	const responses = [
		new Response(null, { status: 429 }),
		new Response("invalid response"),
		nutritionResponse([riceEstimate]),
		nutritionResponse([riceEstimate, riceEstimate]),
		nutritionResponse([riceEstimate, { ...chickenEstimate, index: 2 }]),
		nutritionResponse([riceEstimate, { ...chickenEstimate, calories: -1 }]),
		nutritionResponse([riceEstimate, chickenEstimate]),
	];
	const requests = context.mock.method(globalThis, "fetch", async () => {
		const response = responses.shift();
		assert(response);
		return response;
	});
	const estimateNutrition = createNutritionEstimator("test-key");
	const servings = menuServings("main", [bowl]);
	const attempts = responses.length;
	for (let attempt = 1; attempt < attempts; attempt++) {
		await estimateNutrition(servings);
		assert.equal(requests.mock.callCount(), attempt);
		assert.equal(bowl.nutritionPerServing?.calories?.amount, 410);
		assert.equal(rice.nutritionPerServing, undefined);
		assert.equal(chicken.nutritionPerServing, undefined);
	}
	await estimateNutrition(servings);
	assert.deepEqual(rice.nutritionPerServing, {
		calories: { amount: 176, estimated: true },
		protein: { amount: 4, estimated: true },
		carbs: { amount: 40, estimated: true },
		fat: { amount: 0, estimated: true },
	});
});
