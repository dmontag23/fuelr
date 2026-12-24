import assert from "node:assert/strict";
import { test } from "node:test";
import type { LunchDay } from "#src/lunch-plan.ts";
import { createSampleLunchPlan } from "#src/sample-feedr-data/lunch-plan.ts";
import { homeHelp, homeView } from "#src/slack/home.ts";

const planLoadedAt = new Date("2026-12-18T09:00:00Z");

test("Home groups each delivery date with its lunch and offers review only for drafts", () => {
	const view = homeView(createSampleLunchPlan(), "live", planLoadedAt);
	assert.partialDeepStrictEqual(view.blocks, [
		{
			type: "header",
			level: 1,
			text: { text: "🍱 Lunch plan · 1 day to review" },
		},
	]);
	const layout = view.blocks.find((block) => block.type === "layout");
	assert(layout);
	const cards = layout.rows.flatMap((row) =>
		row.items.map((item) => item.block),
	);
	const reviewButton = {
		type: "button",
		text: { text: "Review order" },
		value: "2026-12-21",
	};
	assert.partialDeepStrictEqual(cards, [
		{
			title: { text: "Mon 21 Dec" },
			subtitle: { text: "📝 Draft order" },
			child_blocks: [
				{ text: { text: "Chicken bowl\nwith Rice and Extra chicken" } },
				{ elements: [{ text: "Example Kitchen · £15" }] },
				{ elements: [reviewButton] },
			],
		},
		{
			title: { text: "Tue 22 Dec" },
			subtitle: { text: "✅ Ordered on Feedr" },
			child_blocks: [
				{ text: { text: "Lentil salad" } },
				{ elements: [{ text: "Example Kitchen · £11" }] },
			],
		},
		{
			title: { text: "Wed 23 Dec" },
			subtitle: { text: "⏳ Waiting for menu" },
			child_blocks: [{ type: "context" }],
		},
	]);
	assert.doesNotMatch(JSON.stringify(cards.slice(1)), /Review order/);
	assert.partialDeepStrictEqual(layout.fallback, [
		{
			text: { text: "*Mon 21 Dec* · 📝 Draft order" },
			accessory: reviewButton,
		},
		{ text: { text: "*Tue 22 Dec* · ✅ Ordered on Feedr" } },
		{ text: { text: "*Wed 23 Dec* · ⏳ Waiting for menu" } },
	]);
});

test("Home updates the time below Help without moving the buttons or divider", () => {
	const plan = createSampleLunchPlan();
	const initial = homeView(plan, "sample", planLoadedAt).blocks;
	const refreshed = homeView(
		plan,
		"sample",
		new Date("2026-12-18T09:05:00Z"),
	).blocks;

	assert.partialDeepStrictEqual(initial.slice(-3), [
		{ type: "divider" },
		{
			type: "actions",
			elements: [
				{ text: { text: "Refresh" } },
				{ text: { text: "Settings" } },
				{ text: { text: "Help" } },
			],
		},
		{ type: "context" },
	]);
	assert.deepEqual(refreshed.slice(0, -1), initial.slice(0, -1));
	for (const footer of [initial.at(-1), refreshed.at(-1)]) {
		assert(footer?.type === "context");
		const [timestamp] = footer.elements;
		assert(timestamp?.type === "mrkdwn");
		assert.match(timestamp.text, /^Refreshed at <!date\^\d+\^\{time\}/);
	}
	assert.notDeepEqual(refreshed.at(-1), initial.at(-1));
});

test("Help explains the same status names and emojis people see on Home", () => {
	const home = homeView(createSampleLunchPlan(), "sample", planLoadedAt);
	const helpText = homeHelp.blocks.map((block) => block.text.text).join("\n");
	const layout = home.blocks.find((block) => block.type === "layout");
	assert(layout);
	for (const { block } of layout.rows.flatMap((row) => row.items)) {
		assert(block.type === "container" && block.subtitle);
		assert(helpText.includes(block.subtitle.text), block.subtitle.text);
	}
});

test("Home identifies the connected Feedr account and labels only sample plans as sample data", () => {
	const plan = createSampleLunchPlan();
	const sample = homeView(plan, "sample", planLoadedAt);
	const live = homeView(plan, "live", planLoadedAt);

	const accountDetails =
		"✅ Connected as Alex Morgan · Example Company · London office";
	for (const [view, label] of [
		[sample, `${accountDetails} · Sample data`],
		[live, accountDetails],
	] as const) {
		assert.partialDeepStrictEqual(view.blocks, [
			{ type: "context", elements: [{ type: "plain_text", text: label }] },
			{ type: "layout" },
		]);
	}
	assert.deepStrictEqual(
		sample.blocks.filter((block) => block.type === "layout"),
		live.blocks.filter((block) => block.type === "layout"),
	);
});

test("Home keeps later dates visible when the first row is full", () => {
	const plan = createSampleLunchPlan();
	const thursday = {
		date: Temporal.PlainDate.from("2026-12-24"),
		status: "ordered",
		vendor: "Example Kitchen",
		items: [
			{ name: "Lentil salad", quantity: 1, unitPricePence: 1100 },
			{ name: "Chilli dip", quantity: 1, unitPricePence: 50 },
		],
	} satisfies LunchDay;
	const view = homeView(
		{ ...plan, days: [...plan.days, thursday] },
		"live",
		planLoadedAt,
	);
	const rows = view.blocks
		.filter((block) => block.type === "layout")
		.flatMap((layout) => layout.rows);
	assert.deepEqual(
		rows.map((row) => row.items.length),
		[3, 1],
	);
	assert.partialDeepStrictEqual(rows[1]?.items[0]?.block, {
		title: { text: "Thu 24 Dec" },
		child_blocks: [
			{ text: { text: "Lentil salad\nChilli dip" } },
			{ elements: [{ text: "Example Kitchen · £11.50" }] },
		],
	});
});

test("Home counts drafts and celebrates only when every lunch is ordered", () => {
	const plan = createSampleLunchPlan();
	const [monday, tuesday, wednesday] = plan.days;
	assert(monday?.status === "draft" && tuesday && wednesday);
	const thursday = { ...monday, date: Temporal.PlainDate.from("2026-12-24") };
	function heading(days: LunchDay[]) {
		const { blocks } = homeView({ ...plan, days }, "live", planLoadedAt);
		return blocks.find((block) => block.type === "header")?.text.text;
	}
	assert.equal(
		heading([monday, tuesday, wednesday, thursday]),
		"🍱 Lunch plan · 2 days to review",
	);
	assert.equal(heading([tuesday]), "🎉 Lunch plan · All ordered");
	assert.equal(heading([tuesday, wednesday]), "🍱 Lunch plan");
	assert.equal(heading([]), "🍱 Lunch plan");
});
