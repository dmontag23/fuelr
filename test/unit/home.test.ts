import assert from "node:assert/strict";
import { test } from "node:test";
import type { LunchDay } from "#src/lunch/plan.ts";
import { homeHelp, homeView } from "#src/slack/home.ts";
import { createSampleLunchPlan, orderedSalad } from "../sample-lunch-plan.ts";

const planLoadedAt = new Date("2026-12-18T09:00:00Z");

test("Home shows each day’s lunch status and offers “Review order” only for drafts", () => {
	const view = homeView(createSampleLunchPlan(), planLoadedAt);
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
				{ elements: [{ text: "Example Kitchen · £7 credit left" }] },
				{ elements: [{ text: { text: "View order" }, value: "2026-12-22" }] },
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
		{
			text: { text: "*Tue 22 Dec* · ✅ Ordered on Feedr" },
			accessory: { text: { text: "View order" }, value: "2026-12-22" },
		},
		{ text: { text: "*Wed 23 Dec* · ⏳ Waiting for menu" } },
	]);
});

test("when the lunch plan stays the same, refreshing Home changes only the time shown below Help", () => {
	const plan = createSampleLunchPlan();
	const initial = homeView(plan, planLoadedAt).blocks;
	const refreshed = homeView(plan, new Date("2026-12-18T09:05:00Z")).blocks;

	assert.partialDeepStrictEqual(initial.slice(-3), [
		{ type: "divider" },
		{
			type: "actions",
			elements: [
				{ text: { text: "Refresh plan" } },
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

test("Help explains that Refresh plan never orders or sends a message and shows where to turn private updates off", () => {
	const helpText = homeHelp.blocks.map((block) => block.text.text).join("\n");
	assert.match(
		helpText,
		/Refresh plan.*checks Feedr.*prepares.*draft orders.*never places an order or sends a private update/,
	);
	assert.match(helpText, /Settings → Private lunch updates.*on or off/);
});

test("Help explains each lunch status using the same wording and emoji as Home", () => {
	const home = homeView(createSampleLunchPlan(), planLoadedAt);
	const helpText = homeHelp.blocks.map((block) => block.text.text).join("\n");
	const layout = home.blocks.find((block) => block.type === "layout");
	assert(layout);
	for (const { block } of layout.rows.flatMap((row) => row.items)) {
		assert(block.type === "container" && block.subtitle);
		assert(helpText.includes(block.subtitle.text), block.subtitle.text);
	}
});

test("Home shows the user’s name, company, and office above the lunch plan", () => {
	const view = homeView(createSampleLunchPlan(), planLoadedAt);
	assert.partialDeepStrictEqual(view.blocks, [
		{
			type: "context",
			elements: [
				{
					type: "plain_text",
					text: "Connected as Alex Morgan · Example Company · London office",
				},
			],
		},
		{ type: "layout" },
	]);
});

test("Home requests the same width for all four lunch cards and leaves the last row free of empty cards", () => {
	const plan = createSampleLunchPlan();
	const thursday = {
		date: Temporal.PlainDate.from("2026-12-24"),
		status: "ordered",
		foodWarnings: [],
		orderingStatus: "unknown",
		soldOutOrderItemIds: new Set<number>(),
		items: [
			orderedSalad,
			{
				...orderedSalad,
				feedrOrderItemId: 18,
				name: "Chilli dip",
				costPence: 50,
			},
		],
	} satisfies LunchDay;
	const view = homeView(
		{ ...plan, days: [...plan.days, thursday] },
		planLoadedAt,
	);
	const rows = view.blocks
		.filter((block) => block.type === "layout")
		.flatMap((layout) => layout.rows);
	assert.deepEqual(
		rows.map((row) => row.items.length),
		[3, 1],
	);
	for (const { block } of rows.flatMap((row) => row.items)) {
		assert(block.type === "container");
		assert.equal(block.width, "narrow");
	}
	assert.partialDeepStrictEqual(rows[1]?.items[0]?.block, {
		title: { text: "Thu 24 Dec" },
		child_blocks: [
			{ text: { text: "Lentil salad\nChilli dip" } },
			{ elements: [{ text: "Example Kitchen · £11.50 total" }] },
		],
	});
});

test("Home counts the days with drafts and shows “All ordered” only when every lunch has been ordered", () => {
	const plan = createSampleLunchPlan();
	const [monday, tuesday, wednesday] = plan.days;
	assert(monday?.status === "draft" && tuesday && wednesday);
	const thursday = { ...monday, date: Temporal.PlainDate.from("2026-12-24") };
	function heading(days: LunchDay[]) {
		const { blocks } = homeView({ ...plan, days }, planLoadedAt);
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

test("Home offers Edit nutrition goals on drafts and unpublished menus and keeps View order as the only action on placed orders", () => {
	const plan = homeView(createSampleLunchPlan(), planLoadedAt);
	const layout = plan.blocks.find((block) => block.type === "layout");
	assert(layout);
	const actions = layout.rows.flatMap((row) =>
		row.items.map(({ block }) => {
			assert(block.type === "container");
			return block.child_blocks.flatMap((child) =>
				child.type === "actions" ? child.elements : [],
			);
		}),
	);
	assert.partialDeepStrictEqual(actions[0], [
		{ text: { text: "Review order" }, style: "primary" },
		{
			text: { text: "Edit nutrition goals" },
			value: "2026-12-21",
			accessibility_label: "Edit nutrition goals for Mon 21 Dec",
		},
	]);
	assert.equal(actions[1]?.length, 1);
	assert.partialDeepStrictEqual(actions[2], [
		{ text: { text: "View details" } },
		{ text: { text: "Edit nutrition goals" }, value: "2026-12-23" },
	]);
	assert.match(
		JSON.stringify(layout.fallback),
		/Edit nutrition goals for Mon 21 Dec.*Edit nutrition goals for Wed 23 Dec/,
	);
});
