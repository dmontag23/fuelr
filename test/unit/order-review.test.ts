import assert from "node:assert/strict";
import { test } from "node:test";
import type { KnownBlock, ModalView } from "@slack/types";
import type { DraftLunch } from "#src/lunch/plan.ts";
import { lunchDetailsView } from "#src/slack/lunch-availability.ts";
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
		"*~686 kcal*\nYour goal is 700 kcal",
	]);
	assert.doesNotMatch(JSON.stringify(review), /fat/i);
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
			},
		],
		nutritionGoals: [
			{ nutrient: "fat", target: 0 },
			{ nutrient: "calories", target: 500 },
		],
		nutritionTotals: { fat: { amount: 0, estimated: false } },
	} satisfies DraftLunch;
	const review = lunchDetailsView(plan.account, draft);
	assert.equal(
		reviewSections(review).at(-1)?.[0],
		"*0 g fat*\n🎯 On target\n\n*Calories*\nUnavailable",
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
		nutritionTotals: { protein: { amount: 2, estimated: false } },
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
	assert.doesNotMatch(JSON.stringify(review), /protein/i);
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
		nutritionTotals: {},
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
