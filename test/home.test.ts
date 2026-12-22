import assert from "node:assert/strict";
import { test } from "node:test";
import { samplePlan } from "#src/sample-plan.ts";
import { homeView, type LunchPlan } from "#src/slack/home.ts";

test("Slack Home distinguishes a draft, a placed order, and an unpublished menu", () => {
	const view = homeView(samplePlan(), "live");

	assert.partialDeepStrictEqual(view, {
		type: "home",
		blocks: [
			{ type: "header", text: { text: "Lunch plan" } },
			{
				type: "section",
				text: {
					text: "Mon 21 Dec · Draft order\nExample Kitchen · Chicken bowl with Rice and Extra chicken, £15",
				},
			},
			{
				type: "section",
				text: {
					text: "Tue 22 Dec · Ordered on Feedr\nExample Kitchen · Lentil salad, £11",
				},
			},
			{
				type: "section",
				text: {
					text: "Wed 23 Dec · Waiting for menu\nFeedr hasn’t published Wednesday’s menu yet.",
				},
			},
		],
	});
});

test("Sample mode labels the plan and leaves the lunches unchanged", () => {
	const plan = samplePlan();
	const sample = homeView(plan, "sample");
	const live = homeView(plan, "live");

	assert.partialDeepStrictEqual(sample.blocks, [
		{ type: "context", elements: [{ text: "London office · Sample data" }] },
	]);
	assert.partialDeepStrictEqual(live.blocks, [
		{ type: "context", elements: [{ text: "London office" }] },
	]);
	assert.deepStrictEqual(
		sample.blocks.filter((block) => block.type === "section"),
		live.blocks.filter((block) => block.type === "section"),
	);
});

test("Home uses the supplied office date, items, and price", () => {
	const plan: LunchPlan = {
		office: "London office",
		days: [
			{
				date: Temporal.PlainDate.from("2026-12-24"),
				status: "draft",
				vendor: "Example Kitchen",
				items: [{ name: "Lentil salad" }, { name: "Chilli dip" }],
				totalPence: 1150,
			},
		],
	};

	assert.partialDeepStrictEqual(homeView(plan, "live").blocks, [
		{
			type: "section",
			text: {
				text: "Thu 24 Dec · Draft order\nExample Kitchen · Lentil salad and Chilli dip, £11.50",
			},
		},
	]);
});
