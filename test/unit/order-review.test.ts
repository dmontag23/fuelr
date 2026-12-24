import assert from "node:assert/strict";
import { test } from "node:test";
import type { KnownBlock, ModalView } from "@slack/types";
import type { DraftLunch } from "#src/lunch-plan.ts";
import { createSampleLunchPlan } from "#src/sample-feedr-data/lunch-plan.ts";
import { orderReviewView } from "#src/slack/order-review.ts";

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

test("Monday’s review lists the whole dish beside a self-contained cost breakdown", () => {
	const review = orderReviewView(
		createSampleLunchPlan(),
		"2026-12-21",
		"sample",
	);
	assert.partialDeepStrictEqual(review, {
		type: "modal",
		title: { text: "Review order" },
		close: { text: "Close" },
		blocks: [
			{ text: { text: "*Mon 21 Dec 2026* · 12:30–13:00" } },
			{ elements: [{ text: "Example Kitchen → London office · Sample data" }] },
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
	assert(!review.blocks.some((block) => block.type === "actions"));
});

test("Slack clients without layouts show the same meal, prices, and totals in reading order", () => {
	const review = orderReviewView(
		createSampleLunchPlan(),
		"2026-12-21",
		"sample",
	);
	const fallbackSections = review.blocks.flatMap((layout) => {
		if (layout.type !== "layout" || !("rows" in layout)) return [];
		assert(layout.fallback);
		const content = layout.fallback.filter((block) => block.type !== "divider");
		return [content.map(reviewColumnText)];
	});
	assert.deepEqual(fallbackSections, reviewSections(review));
});

test("the review shows only the selected nutrients in the user’s priority order", () => {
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
	const review = orderReviewView(
		{ ...plan, days: [draft] },
		"2026-12-21",
		"live",
	);
	assert.deepEqual(reviewSections(review).at(-1)?.[0]?.split("\n\n"), [
		"*~72 g carbs*\nMinimise carbs",
		"*~50 g protein*\nMaximise protein",
		"*~686 kcal*\nYour goal is 700 kcal",
	]);
	assert.doesNotMatch(JSON.stringify(review), /fat/i);
});

test("the review distinguishes zero fat from missing nutrition figures", () => {
	const plan = createSampleLunchPlan();
	const monday = plan.days[0];
	assert(monday?.status === "draft");
	const draft = {
		...monday,
		items: [{ name: "Orange juice", quantity: 2, unitPricePence: 200 }],
		nutritionGoals: [
			{ nutrient: "fat", target: 0 },
			{ nutrient: "calories", target: 500 },
		],
		nutritionTotals: { fat: { amount: 0, estimated: false } },
	} satisfies DraftLunch;
	const review = orderReviewView(
		{ ...plan, days: [draft] },
		"2026-12-21",
		"live",
	);
	assert.equal(
		reviewSections(review).at(-1)?.[0],
		"*0 g fat*\n🎯 On target\n\n*Calories*\nUnavailable",
	);
});

test("the review prices the selected day’s quantities and hides nutrition without a goal", () => {
	const plan = createSampleLunchPlan();
	const thursday = {
		status: "draft",
		date: Temporal.PlainDate.from("2026-12-24"),
		deliveryStart: Temporal.PlainTime.from("13:00"),
		deliveryEnd: Temporal.PlainTime.from("13:30"),
		vendor: "Example Kitchen",
		items: [
			{ name: "Orange juice", quantity: 2, unitPricePence: 200 },
			{ name: "Chilli dip", quantity: 1, unitPricePence: 50 },
		],
		creditPence: 1000,
		nutritionGoals: [],
		nutritionTotals: { protein: { amount: 2, estimated: false } },
	} satisfies DraftLunch;
	const review = orderReviewView(
		{ ...plan, days: [...plan.days, thursday] },
		"2026-12-24",
		"live",
	);
	assert.partialDeepStrictEqual(review.blocks, [
		{ text: { text: "*Thu 24 Dec 2026* · 13:00–13:30" } },
		{ elements: [{ text: "Example Kitchen → London office" }] },
	]);
	assert.deepEqual(reviewSections(review), [
		["*2 × Orange juice*", "£4"],
		["*1 × Chilli dip*", "£0.50"],
		["*Lunch total*", "*£4.50*\n£5.50 of £10 credit left"],
	]);
	assert.doesNotMatch(JSON.stringify(review), /protein|Sample data/i);
});

test("the review counts each bowl’s extras before reporting a credit shortfall", () => {
	const plan = createSampleLunchPlan();
	const monday = plan.days[0];
	assert(monday?.status === "draft");
	const bowl = monday.items[0];
	assert(bowl?.options);
	const options = [...bowl.options, { name: "Cheese", unitPricePence: 100 }];
	const draft = {
		...monday,
		items: [{ ...bowl, quantity: 2, options }],
		nutritionTotals: {},
	} satisfies DraftLunch;
	const review = orderReviewView(
		{ ...plan, days: [draft] },
		"2026-12-21",
		"sample",
	);
	assert.deepEqual(reviewSections(review), [
		[
			"*2 × Chicken bowl*\nwith Rice, Extra chicken, and Cheese",
			"£26 including 2 × Rice base\n£4 for 2 × Extra chicken\n£2 for 2 × Cheese",
		],
		["*Protein*\nUnavailable", "*£32 total*\n£14 over your £18 lunch credit"],
	]);
});

test("an old or missing delivery date cannot open a different draft", () => {
	for (const date of ["2026-12-22", "2026-12-23", "2026-12-24", undefined]) {
		const review = orderReviewView(createSampleLunchPlan(), date, "sample");
		assert.match(JSON.stringify(review.blocks), /draft is no longer available/);
		assert.deepEqual(reviewSections(review), []);
		assert.equal(review.submit, undefined);
	}
});
