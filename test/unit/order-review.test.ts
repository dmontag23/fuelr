import assert from "node:assert/strict";
import { test } from "node:test";
import type { KnownBlock, ModalView } from "@slack/types";
import type { DraftLunch, LunchDay } from "#src/lunch/plan.ts";
import { lunchDetailsView } from "#src/slack/lunch-availability.ts";
import { lunchNutritionView } from "#src/slack/nutrition.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";

function reviewColumnText(column: KnownBlock) {
	if (column.type === "section" && column.text) return column.text.text;
	assert.equal(column.type, "context");
	const [price] = column.elements;
	assert(price?.type === "plain_text");
	return price.text;
}

function reviewSections(review: ModalView) {
	return review.blocks.flatMap((layout) => {
		if (layout.type !== "layout" || !("rows" in layout)) return [];
		return layout.rows.map((row) =>
			row.items.map(({ block }) => reviewColumnText(block)),
		);
	});
}

function nutritionBreakdown(day: LunchDay | undefined) {
	assert(day);
	const view = lunchNutritionView(day);
	assert(view);
	assert.equal(view.title.text, "Nutrition for this lunch");
	assert.equal(view.close?.text, "Back to lunch");
	assert.equal(view.submit, undefined);
	return JSON.stringify(view.blocks);
}

test("the lunch breakdown marks estimated choices and totals while keeping the vendor’s figures for the bowl", () => {
	const { days } = createSampleLunchPlan();
	const breakdown = nutritionBreakdown(days[0]);
	assert.match(
		breakdown,
		/Chicken bowl.*£13.*410 kcal · 30 g protein · 32 g carbs · 18 g fat/,
	);
	assert.match(
		breakdown,
		/Rice.*£0.*~176 kcal · ~4 g protein · ~40 g carbs · ~0 g fat/,
	);
	assert.match(
		breakdown,
		/Extra chicken.*£2.*~100 kcal · ~16 g protein · ~0 g carbs · ~4 g fat/,
	);
	assert.match(
		breakdown,
		/Lunch total · £15.*~686 kcal · ~50 g protein · ~72 g carbs · ~22 g fat/,
	);
	assert.match(breakdown, /~ means fuelr used an estimate/);
	assert.doesNotMatch(breakdown, /Greens|Cheese|unavailable/);
});

test("when only the bowl’s protein might include Rice, fuelr keeps the other totals and explains the missing protein total", () => {
	const { account, days } = createSampleLunchPlan();
	const monday = days[0];
	assert(monday?.status === "draft");
	const bowl = monday.items[0];
	const [rice, extraChicken] = bowl?.options ?? [];
	assert(bowl && rice && extraChicken);
	const draft = {
		...monday,
		items: [
			{
				...bowl,
				options: [
					{
						...rice,
						nutritionContribution: {
							calories: "additional",
							carbs: "additional",
							fat: "additional",
						},
					},
					extraChicken,
				],
			},
		],
	} satisfies DraftLunch;
	const review = lunchDetailsView(account, draft);
	assert.equal(reviewSections(review).at(-1)?.[0], "*Protein*\nUnavailable");
	const breakdown = nutritionBreakdown(draft);
	assert.match(breakdown, /Rice.*~4 g protein/);
	assert.match(
		breakdown,
		/Lunch total · £15.*~686 kcal · ~72 g carbs · ~22 g fat · Protein total unavailable/,
	);
	assert.match(
		breakdown,
		/Feedr doesn’t say whether the dish’s figures include Rice/,
	);
});

test("if the vendor’s 30 g of protein includes Rice, the lunch adds only Extra chicken’s 16 g", () => {
	const { days } = createSampleLunchPlan();
	const monday = days[0];
	assert(monday?.status === "draft");
	const bowl = monday.items[0];
	const [rice, extraChicken] = bowl?.options ?? [];
	assert(bowl && rice && extraChicken);
	assert(typeof rice.nutritionContribution === "object");
	const breakdown = nutritionBreakdown({
		...monday,
		items: [
			{
				...bowl,
				options: [
					{
						...rice,
						nutritionContribution: {
							...rice.nutritionContribution,
							protein: "included",
						},
					},
					extraChicken,
				],
			},
		],
	});
	assert.match(
		breakdown,
		/Rice.*~4 g protein.*already includes protein from Rice.*Lunch total · £15.*~46 g protein/,
	);
	assert.doesNotMatch(breakdown, /unavailable|~50 g protein/);
});

test("the lunch breakdown prices both Orange juices and doubles all four figures, including zero fat", () => {
	const { days } = createSampleLunchPlan();
	const monday = days[0];
	assert(monday?.status === "draft");
	const breakdown = nutritionBreakdown({
		...monday,
		nutritionGoals: [],
		items: [
			{
				feedrOfferId: "juice",
				feedrItemId: "orange-juice",
				name: "Orange juice",
				quantity: 2,
				unitPricePence: 200,
				nutritionPerServing: {
					calories: { amount: 88 },
					protein: { amount: 1 },
					carbs: { amount: 21 },
					fat: { amount: 0 },
				},
			},
		],
	});
	assert.match(
		breakdown,
		/2 × Orange juice.*£4\\n176 kcal · 2 g protein · 42 g carbs · 0 g fat/,
	);
	assert.equal(breakdown.match(/176 kcal/g)?.length, 1);
	assert.match(breakdown, /Nutrition figures from Feedr/);
	assert.doesNotMatch(breakdown, /~|unavailable/);
});

test("the order review lists the main, base, and extras together and shows what each costs", () => {
	const { account, days } = createSampleLunchPlan();
	const review = lunchDetailsView(account, days[0]);
	assert.partialDeepStrictEqual(review, {
		type: "modal",
		title: { text: "Review order" },
		close: { text: "Close" },
		blocks: [
			{ text: { text: "*Mon 21 Dec 2026* · 12:30–13:00" } },
			{ elements: [{ text: "Example Kitchen → London office" }] },
			{ type: "layout", grid_lines: "outer" },
			{ type: "layout", grid_lines: "outer" },
		],
	});
	assert.deepEqual(reviewSections(review), [
		[
			"*1 × Chicken bowl*\nwith Rice and Extra chicken",
			"£13 including Rice base\n£2 for Extra chicken",
		],
		["*~50 g protein*\n🎯 On target", "*£15 total*\n£3 of £18 credit left"],
	]);
	assert.doesNotMatch(
		JSON.stringify(review.blocks),
		/place an order|cover the full cost/i,
	);
	assert.equal(review.submit, undefined);
	assert.deepEqual(
		review.blocks
			.flatMap((block) =>
				block.type === "actions" && "elements" in block ? block.elements : [],
			)
			.flatMap((element) =>
				element.type === "button" ? [element.text.text] : [],
			),
		["Full menu"],
	);
});

test("if Slack cannot display columns, the order review still shows the meal, prices, and totals in the same order", () => {
	const { account, days } = createSampleLunchPlan();
	const review = lunchDetailsView(account, days[0]);
	const fallbackSections = review.blocks.flatMap((layout) => {
		if (layout.type !== "layout" || !("rows" in layout)) return [];
		assert(layout.fallback);
		const content = layout.fallback.filter((block) => block.type !== "divider");
		return [content.map(reviewColumnText)];
	});
	assert.deepEqual(fallbackSections, reviewSections(review));
});

test("the order review lists only the nutrition figures the user chose, in order of priority", () => {
	const plan = createSampleLunchPlan();
	const monday = plan.days[0];
	assert(monday?.status === "draft");
	const draft = {
		...monday,
		nutritionGoals: [
			{ nutrient: "carbs", target: "minimise" },
			{ nutrient: "protein", target: "maximise" },
			{ nutrient: "calories", target: 700 },
		],
	} satisfies DraftLunch;
	const review = lunchDetailsView(plan.account, draft);
	assert.deepEqual(reviewSections(review).at(-1)?.[0]?.split("\n\n"), [
		"*~72 g carbs*\nMinimise carbs",
		"*~50 g protein*\nMaximise protein",
		"*~686 kcal*\n↓ Below your 700 kcal goal",
	]);
	assert.doesNotMatch(JSON.stringify(reviewSections(review)), /fat/i);
});

test("The order review shows which totals are above or below their targets without rating either direction", () => {
	const { account, days } = createSampleLunchPlan();
	const monday = days[0];
	assert(monday?.status === "draft");
	const review = lunchDetailsView(account, {
		...monday,
		nutritionGoals: [
			{ nutrient: "calories", target: 500 },
			{ nutrient: "carbs", target: 40 },
			{ nutrient: "protein", target: 55 },
		],
	});
	assert.deepEqual(reviewSections(review).at(-1)?.[0]?.split("\n\n"), [
		"*~686 kcal*\n↑ Above your 500 kcal goal",
		"*~72 g carbs*\n↑ Above your 40 g goal",
		"*~50 g protein*\n↓ Below your 55 g goal",
	]);
});

test("the order review shows zero fat as “0 g” and missing calories as “Unavailable”", () => {
	const plan = createSampleLunchPlan();
	const monday = plan.days[0];
	assert(monday?.status === "draft");
	const draft = {
		...monday,
		items: [
			{
				feedrOfferId: "Orange juice",
				feedrItemId: "Orange juice",
				name: "Orange juice",
				quantity: 2,
				unitPricePence: 200,
				nutritionPerServing: { fat: { amount: 0 } },
			},
		],
		nutritionGoals: [
			{ nutrient: "fat", target: 0 },
			{ nutrient: "calories", target: 500 },
		],
	} satisfies DraftLunch;
	const review = lunchDetailsView(plan.account, draft);
	assert.equal(
		reviewSections(review).at(-1)?.[0],
		"*0 g fat*\n🎯 On target\n\n*Calories*\nUnavailable",
	);
});

test("the review recognises a 499.9 kcal lunch as on target and explains why it used calories when protein is missing", () => {
	const plan = createSampleLunchPlan();
	const monday = plan.days[0];
	assert(monday?.status === "draft");
	const draft = {
		...monday,
		items: [
			{ name: "Salad", calories: 407.5, price: 900 },
			{ name: "Lemonade", calories: 72.6, price: 235 },
			{ name: "Orange soda", calories: 19.8, price: 235 },
		].map(({ name, calories, price }) => ({
			feedrOfferId: name,
			feedrItemId: name,
			name,
			quantity: 1,
			unitPricePence: price,
			nutritionPerServing: { calories: { amount: calories } },
		})),
		nutritionGoals: [
			{ nutrient: "protein", target: 40 },
			{ nutrient: "calories", target: 499.9 },
		],
	} satisfies DraftLunch;
	const review = lunchDetailsView(plan.account, draft);
	assert.equal(
		reviewSections(review).at(-1)?.[0],
		"*Protein*\nUnavailable\n\n*499.9 kcal*\n🎯 On target",
	);
	assert.match(
		JSON.stringify(review.blocks),
		/compared lunches by calories instead/,
	);
	draft.nutritionGoals.pop();
	assert.match(
		JSON.stringify(lunchDetailsView(plan.account, draft).blocks),
		/first suitable main within your credit/,
	);
});

test("if the user has no nutrition goals, the order review shows the cost of all portions and hides nutrition figures", () => {
	const plan = createSampleLunchPlan();
	const thursday = {
		status: "draft",
		date: Temporal.PlainDate.from("2026-12-24"),
		feedrMenuDate: Temporal.Instant.from("2026-12-24T00:00:00Z"),
		deliveryStart: Temporal.PlainTime.from("13:00"),
		deliveryEnd: Temporal.PlainTime.from("13:30"),
		vendorId: "kitchen",
		vendor: "Example Kitchen",
		items: [
			{
				feedrOfferId: "Orange juice",
				feedrItemId: "Orange juice",
				name: "Orange juice",
				quantity: 2,
				unitPricePence: 200,
				nutritionPerServing: { protein: { amount: 1 } },
			},
			{
				feedrOfferId: "Chilli dip",
				feedrItemId: "Chilli dip",
				name: "Chilli dip",
				quantity: 1,
				unitPricePence: 50,
			},
		],
		creditPence: 1000,
		nutritionGoals: [],
	} satisfies DraftLunch;
	const review = lunchDetailsView(plan.account, thursday);
	assert.partialDeepStrictEqual(review.blocks, [
		{ text: { text: "*Thu 24 Dec 2026* · 13:00–13:30" } },
		{ elements: [{ text: "Example Kitchen → London office" }] },
	]);
	assert.deepEqual(reviewSections(review), [
		["*2 × Orange juice*", "£4"],
		["*1 × Chilli dip*", "£0.50"],
		["*Lunch total*", "*£4.50*\n£5.50 of £10 credit left"],
	]);
	assert.doesNotMatch(JSON.stringify(review.blocks), /protein/i);
});

test("the order review adds extras to each bowl and shows how much the total exceeds the user’s lunch credit", () => {
	const plan = createSampleLunchPlan();
	const monday = plan.days[0];
	assert(monday?.status === "draft");
	const bowl = monday.items[0];
	assert(bowl?.options);
	const options = [
		...bowl.options,
		{
			feedrGroupId: "extras",
			feedrOptionId: "cheese",
			feedrItemId: "cheese-item",
			name: "Cheese",
			unitPricePence: 100,
		},
	];
	const draft = {
		...monday,
		items: [{ ...bowl, quantity: 2, options }],
	} satisfies DraftLunch;
	const review = lunchDetailsView(plan.account, draft);
	assert.deepEqual(reviewSections(review), [
		[
			"*2 × Chicken bowl*\nwith Rice, Extra chicken, and Cheese",
			"£26 including 2 × Rice base\n£4 for 2 × Extra chicken\n£2 for 2 × Cheese",
		],
		["*Protein*\nUnavailable", "*£32 total*\n£14 over your £18 lunch credit"],
	]);
});

test("if the lunch has left the plan, the dialog explains why it can no longer be reviewed", () => {
	const review = lunchDetailsView(createSampleLunchPlan().account, undefined);
	assert.match(
		JSON.stringify(review.blocks),
		/lunch is no longer on your plan/,
	);
	assert.equal(review.submit, undefined);
});
