import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ViewSubmitAction } from "@slack/bolt";
import type { KnownBlock, ModalView } from "@slack/types";
import type { DraftLunch, LunchDay } from "#src/lunch/plan.ts";
import {
	chooseOrderDatesView,
	chosenOrderDates,
	groupOrderReview,
	orderResultsView,
} from "#src/slack/group-order-review.ts";
import { lunchDetailsView } from "#src/slack/lunch-availability.ts";
import { lunchNutritionView } from "#src/slack/nutrition.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";

test("The date picker accepts dates from both checkbox lists and rejects repeated dates and dates it never offered", () => {
	const linkId = randomUUID();
	const firstMonday = Temporal.PlainDate.from("2026-12-21");
	const dates = Array.from({ length: 11 }, (_, offset) =>
		firstMonday.add({ days: offset }).toString(),
	);
	const picker = chooseOrderDatesView(linkId, dates);
	assert(picker.private_metadata);
	const values: ViewSubmitAction["view"]["state"]["values"] = {};
	for (const block of picker.blocks) {
		assert(
			block.type === "input" &&
				"element" in block &&
				block.block_id &&
				block.optional,
		);
		const { element } = block;
		assert(element.type === "checkboxes" && element.action_id);
		assert(element.options.length <= 10);
		const option = element.options[0];
		assert(option?.value && option.text.type === "plain_text");
		values[block.block_id] = {
			[element.action_id]: {
				type: "checkboxes",
				selected_options: [{ text: option.text, value: option.value }],
			},
		};
	}
	assert.deepEqual(chosenOrderDates(picker.private_metadata, values), {
		linkId,
		dates: ["2026-12-21", "2026-12-31"],
	});
	for (const value of ["2026-12-21", "2027-01-01"]) {
		const invalid = {
			...values,
			dates_10: {
				lunches: { type: "checkboxes", selected_options: [{ value }] },
			},
		};
		assert.equal(chosenOrderDates(picker.private_metadata, invalid), undefined);
	}
});

test("A review of selected dates shows each lunch’s prices and goal, explains a missing date, and leaves out unselected lunches", () => {
	const plan = createSampleLunchPlan();
	const monday = plan.days[0];
	assert(monday?.status === "draft");
	const thursday = {
		...monday,
		date: Temporal.PlainDate.from("2026-12-24"),
		feedrMenuDate: Temporal.Instant.from("2026-12-24T00:00:00Z"),
		nutritionGoals: [{ nutrient: "calories", target: 500 }],
	} satisfies DraftLunch;
	const { drafts, dialog } = groupOrderReview(
		{ ...plan, days: [...plan.days, thursday] },
		["2026-12-21", "2026-12-24", "2026-12-25"],
		(draft, grouped) => lunchDetailsView(plan.account, draft, grouped),
	);
	assert.deepEqual(drafts, [monday, thursday]);
	const text = JSON.stringify(dialog.blocks).replaceAll("*", "");
	assert.match(
		text,
		/Mon 21 Dec.*Chicken bowl · £13.*Rice base · Included.*Extra chicken · £2.*£15 total.*£3 of £18 credit left.*~50 g protein · 🎯 On target/,
	);
	assert.match(text, /Thu 24 Dec.*~686 kcal · ↑ Above your 500 kcal goal/);
	assert.match(
		text,
		/Not included.*Fri 25 Dec · No longer on your plan.*Ordering for Mon 21 Dec and Thu 24 Dec/,
	);
	assert.doesNotMatch(text, /Tue 22 Dec|Wed 23 Dec/);
});

test("A group review gives each excluded lunch a separate row with its date and reason", () => {
	const plan = createSampleLunchPlan();
	const wednesday = plan.days[2];
	assert(wednesday);
	wednesday.schedule = "skipped";
	const { dialog } = groupOrderReview(plan, "all", (draft, grouped) =>
		lunchDetailsView(plan.account, draft, grouped),
	);
	assert.partialDeepStrictEqual(dialog.blocks, [
		{ type: "section", text: { text: "Tue 22 Dec · ✅ Ordered on Feedr" } },
		{ type: "section", text: { text: "Wed 23 Dec · ⏭️ Skipped" } },
	]);
});

test("If the lunch plan cannot reload, Slack still shows Monday as ordered and Tuesday as waiting for Feedr", () => {
	const results = orderResultsView(
		randomUUID(),
		["2026-12-21", "2026-12-22"],
		[
			{ date: "2026-12-21", status: "ordered" },
			{ date: "2026-12-22", status: "pending" },
		],
		[],
	);
	assert.partialDeepStrictEqual(
		results.blocks,
		[
			"Mon 21 Dec · ✅ Ordered on Feedr",
			"Tue 22 Dec · ⏳ Waiting for Feedr",
		].map((text) => ({
			type: "rich_text",
			elements: [{ elements: [{ text, style: { bold: true } }] }],
		})),
	);
	assert.match(
		JSON.stringify(results.blocks),
		/Waiting for Feedr.*Don’t order again/,
	);
	assert(!results.blocks.some((block) => block.type === "actions"));
});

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
		"*~686 kcal*\n🎯 On target (700 kcal)",
	]);
	assert.doesNotMatch(JSON.stringify(reviewSections(review)), /fat/i);
});

test("the order review shows the goal beside totals up to 10% above or below it", () => {
	const { account, days } = createSampleLunchPlan();
	const monday = days[0];
	assert(monday?.status === "draft");
	const review = lunchDetailsView(account, {
		...monday,
		items: [
			{
				feedrOfferId: "Tuna bowl",
				feedrItemId: "Tuna bowl",
				name: "Tuna bowl",
				quantity: 1,
				unitPricePence: 1300,
				nutritionPerServing: {
					calories: { amount: 658 },
					protein: { amount: 47.8 },
					carbs: { amount: 72 },
					fat: { amount: 17.6 },
				},
			},
		],
		nutritionGoals: [
			{ nutrient: "calories", target: 650 },
			{ nutrient: "protein", target: 50 },
			{ nutrient: "carbs", target: 80 },
			{ nutrient: "fat", target: 16 },
		],
	});
	assert.deepEqual(reviewSections(review).at(-1)?.[0]?.split("\n\n"), [
		"*658 kcal*\n🎯 On target (650 kcal)",
		"*47.8 g protein*\n🎯 On target (50 g)",
		"*72 g carbs*\n🎯 On target (80 g)",
		"*17.6 g fat*\n🎯 On target (16 g)",
	]);
});

test("the order review shows arrows only when totals miss the goal by more than 10%", () => {
	const { account, days } = createSampleLunchPlan();
	const monday = days[0];
	assert(monday?.status === "draft");
	const review = lunchDetailsView(account, {
		...monday,
		nutritionGoals: [
			{ nutrient: "calories", target: 623 },
			{ nutrient: "carbs", target: 0 },
			{ nutrient: "protein", target: 56 },
		],
	});
	assert.deepEqual(reviewSections(review).at(-1)?.[0]?.split("\n\n"), [
		"*~686 kcal*\n↑ Above your 623 kcal goal",
		"*~72 g carbs*\n↑ Above your 0 g goal",
		"*~50 g protein*\n↓ Below your 56 g goal",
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

test("the review shows the bowl’s price before paid extras and counts Extra chicken once when there is no included base", () => {
	const { account, days } = createSampleLunchPlan();
	const monday = days[0];
	assert(monday?.status === "draft");
	const bowl = monday.items[0];
	const extraChicken = bowl?.options?.[1];
	assert(bowl && extraChicken);
	const review = lunchDetailsView(account, {
		...monday,
		items: [{ ...bowl, options: [extraChicken] }],
		nutritionGoals: [],
	});
	assert.deepEqual(reviewSections(review), [
		[
			"*1 × Chicken bowl*\nwith Extra chicken",
			"£13 before extras\n£2 for Extra chicken",
		],
		["*Lunch total*", "*£15*\n£3 of £18 credit left"],
	]);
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

test("The review names a dish with conflicting Feedr figures and the breakdown keeps the published amounts", () => {
	const { account, days } = createSampleLunchPlan();
	const draft = days[0];
	assert(draft?.status === "draft");
	const bowl = draft.items[0];
	assert(bowl);
	bowl.nutritionPerServing = {
		calories: { amount: 205 },
		protein: { amount: 59 },
		carbs: { amount: 0 },
		fat: { amount: 4.5 },
	};
	const review = JSON.stringify(lunchDetailsView(account, draft).blocks);
	assert.match(review, /Feedr’s calories don’t match.*for Chicken bowl/);
	assert.match(
		nutritionBreakdown(draft),
		/205 kcal · 59 g protein · 0 g carbs · 4.5 g fat.*⚠️/,
	);
	assert.doesNotMatch(
		JSON.stringify(
			lunchDetailsView(account, { ...draft, nutritionGoals: [] }).blocks,
		),
		/Feedr’s calories don’t match/,
	);
});

test("The nutrition warning requires four published figures and a gap above both 50 kcal and 25% per serving", () => {
	const { days } = createSampleLunchPlan();
	const draft = days[0];
	assert(draft?.status === "draft");
	const bowl = draft.items[0];
	assert(bowl);
	bowl.quantity = 2;
	const figures = {
		calories: { amount: 100 },
		protein: { amount: 10 },
		carbs: { amount: 27.5 },
		fat: { amount: 0 },
	};
	bowl.nutritionPerServing = figures;
	assert.doesNotMatch(nutritionBreakdown(draft), /⚠️/);
	figures.calories.amount = 400;
	figures.carbs.amount = 115;
	assert.doesNotMatch(nutritionBreakdown(draft), /⚠️/);
	figures.carbs.amount = 116;
	assert.match(nutritionBreakdown(draft), /⚠️/);
	bowl.nutritionPerServing = {
		...figures,
		fat: { amount: 0, estimated: true },
	};
	assert.doesNotMatch(nutritionBreakdown(draft), /⚠️/);
	delete bowl.nutritionPerServing.fat;
	assert.doesNotMatch(nutritionBreakdown(draft), /⚠️/);
});
