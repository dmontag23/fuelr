import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type FeedrLunchCalendar,
	type FeedrTimeSlot,
	feedrLunchCalendar,
	readLunchCalendar,
} from "#src/feedr/lunch-calendar.ts";
import type { LunchPlan } from "#src/lunch/plan.ts";
import { homeView } from "#src/slack/home.ts";
import { lunchDetailsView } from "#src/slack/lunch-availability.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";
import {
	emptyMains,
	wednesdayDelivery,
	wednesdayMenu,
} from "../simulated-feedr-api-responses.ts";

const london = "Europe/London";
const wednesdayMorning = Temporal.Instant.from("2026-12-23T09:00:00Z");
const { account } = createSampleLunchPlan();

function wednesdayPlan(
	lunch: FeedrLunchCalendar[number]["lunch"],
	now = wednesdayMorning,
): LunchPlan {
	return {
		account,
		days: readLunchCalendar(
			feedrLunchCalendar.parse([{ date: wednesdayMenu.date, lunch }]),
			london,
			now,
		),
	};
}

test("when it’s still Sunday in New York, Home starts with Monday’s lunch in London and shows times in British Summer Time", () => {
	const now = Temporal.Instant.from("2026-07-19T23:30:00Z");
	assert.equal(now.toZonedDateTimeISO("America/New_York").dayOfWeek, 7);
	const days = readLunchCalendar(
		feedrLunchCalendar.parse([
			{ date: "2026-07-21T00:00:00Z", lunch: null },
			{ date: "2026-07-19T00:00:00Z", lunch: null },
			{
				date: "2026-07-20T00:00:00Z",
				lunch: {
					...wednesdayMenu.lunch,
					timeslots: [
						{
							...wednesdayDelivery,
							startTime: "2026-07-20T11:30:00Z",
							endTime: "2026-07-20T12:00:00Z",
							ordersCloseTime: "2026-07-20T09:00:00Z",
						},
					],
				},
			},
		] satisfies FeedrLunchCalendar),
		london,
		now,
	);
	assert.deepEqual(
		days.map((day) => day.date.toString()),
		["2026-07-20", "2026-07-21"],
	);
	const home = homeView({ account, days }, new Date(now.epochMilliseconds));
	const layout = home.blocks.find((block) => block.type === "layout");
	assert(layout);
	assert.partialDeepStrictEqual(layout.rows[0]?.items[0]?.block, {
		title: { text: "Mon 20 Jul" },
		subtitle: { text: "🔵 Open for orders" },
		child_blocks: [
			{ text: { text: "Order by 10:00" } },
			{ elements: [{ text: "Example Kitchen · £18 credit left" }] },
			{ elements: [{ text: { text: "View details" }, value: "2026-07-20" }] },
		],
	});
	assert.doesNotMatch(JSON.stringify(home), /12:30–13:00/);
	assert.match(
		JSON.stringify(lunchDetailsView({ account, days }, "2026-07-20")),
		/12:30–13:00/,
	);
});

const { lunch } = wednesdayMenu;

function changeWednesdayDelivery(changes: Partial<FeedrTimeSlot>) {
	return { ...lunch, timeslots: [{ ...wednesdayDelivery, ...changes }] };
}

const unavailableLunches = [
	{
		condition: "the office has no lunch service",
		lunch: null,
		explanation: "Your office has no lunch delivery on Wednesday.",
	},
	{
		condition: "Feedr hasn’t published the menu",
		lunch: { menuIsPublished: false, timeslots: [] },
		explanation: "Feedr hasn’t published Wednesday’s menu yet.",
	},
	{
		condition: "Feedr published the menu without a delivery time",
		lunch: { ...lunch, timeslots: [] },
		explanation:
			"Feedr hasn’t given a delivery time for Wednesday, so fuelr can’t show you the vendors or dishes.",
	},
	{
		condition: "the delivery has no menu items",
		lunch: changeWednesdayDelivery({
			vendorMenus: [
				{ main: emptyMains, otherItems: { pageInfo: { count: 0 } } },
			],
		}),
		explanation: "The 12:30 menu has no items yet.",
	},
	{
		condition: "Feedr isn’t taking orders and gives no reason",
		canBrowseMenu: true,
		lunch: changeWednesdayDelivery({
			ordersAreOpen: false,
			ordersCloseTime: null,
		}),
		explanation:
			"Feedr isn’t accepting orders for Wednesday’s 12:30 delivery right now.",
	},
	{
		condition: "the ordering deadline has passed",
		canBrowseMenu: true,
		lunch: changeWednesdayDelivery({
			ordersAreOpen: false,
			ordersCloseTime: "2026-12-22T17:00:00Z",
		}),
		explanation: "Ordering for Wednesday’s 12:30 delivery has ended.",
		expectNoOrderMessage: true,
	},
] satisfies {
	condition: string;
	lunch: FeedrLunchCalendar[number]["lunch"];
	explanation: string;
	expectNoOrderMessage?: boolean;
	canBrowseMenu?: boolean;
}[];

for (const scenario of unavailableLunches) {
	test(`the lunch details dialog explains why there’s no draft when ${scenario.condition}`, () => {
		const plan = wednesdayPlan(scenario.lunch);
		const details = JSON.stringify(lunchDetailsView(plan, "2026-12-23"));
		assert(details.includes(scenario.explanation));
		assert.doesNotMatch(details, /Review order/);
		assert.equal(
			details.includes("Full menu"),
			scenario.canBrowseMenu ?? false,
		);
		assert.equal(
			details.includes("You have no order on Feedr."),
			scenario.expectNoOrderMessage ?? false,
		);
		if (scenario.lunch?.timeslots?.[0]?.ordersCloseTime === null)
			assert.doesNotMatch(details, /Deadline|Order by/);
	});
}

test("when one delivery closes, fuelr still shows the other delivery as open without inventing a deadline", () => {
	const plan = wednesdayPlan({
		...lunch,
		timeslots: [
			{ ...wednesdayDelivery, ordersCloseTime: wednesdayMorning.toString() },
			{
				...wednesdayDelivery,
				startTime: "2026-12-23T13:30:00Z",
				endTime: "2026-12-23T14:00:00Z",
				ordersCloseTime: null,
				vendorMenus: [
					{ main: emptyMains, otherItems: { pageInfo: { count: 0 } } },
					...wednesdayDelivery.vendorMenus,
				],
			},
		],
	});
	const details = JSON.stringify(lunchDetailsView(plan, "2026-12-23"));
	assert.match(
		details,
		/12:30–13:00.*has ended.*Deadline 09:00.*Open for orders.*Delivery 13:30–14:00/,
	);
	assert.doesNotMatch(details, /Order by/);
});

test("Lunch details highlights each vendor and its ordering deadline separately from the delivery time", () => {
	const plan = wednesdayPlan(
		{
			...lunch,
			timeslots: [
				wednesdayDelivery,
				{
					...wednesdayDelivery,
					startTime: "2026-12-23T13:30:00Z",
					endTime: "2026-12-23T14:00:00Z",
					ordersCloseTime: "2026-12-22T17:00:00Z",
					vendorMenus: [
						{
							vendor: { id: "park", companyName: "Park Deli" },
							otherItems: { pageInfo: { count: 1 } },
						},
					],
				},
			],
		},
		Temporal.Instant.from("2026-12-21T09:00:00Z"),
	);
	const details = lunchDetailsView(plan, "2026-12-23");
	const deliveries = details.blocks
		.flatMap((block) =>
			block.type === "rich_text" && "elements" in block ? block.elements : [],
		)
		.filter((section) => section.type === "rich_text_section")
		.map((section) =>
			section.elements
				.filter((element) => element.type === "text")
				.map(({ text, style }) => [text.trim(), style?.bold === true]),
		);
	assert.deepEqual(deliveries, [
		[
			["Example Kitchen", true],
			["Order by 10:00", true],
			["· Delivery 12:30–13:00", false],
		],
		[
			["Park Deli", true],
			["Order by Tue 22 Dec at 17:00", true],
			["· Delivery 13:30–14:00", false],
		],
	]);
	assert.doesNotMatch(JSON.stringify(details), /Feedr is accepting orders/);
});

test("when Feedr closes ordering the day before lunch, Home shows the deadline’s date and time", () => {
	const now = Temporal.Instant.from("2026-12-21T09:00:00Z");
	const plan = wednesdayPlan(
		changeWednesdayDelivery({ ordersCloseTime: "2026-12-22T17:00:00Z" }),
		now,
	);
	const home = homeView(plan, new Date(now.epochMilliseconds));
	assert.match(
		JSON.stringify(home),
		/Wed 23 Dec.*Order by Tue 22 Dec at 17:00/,
	);
});

test("when Feedr gives no cutoff, Home shows the delivery time and how many other vendors have a menu", () => {
	const plan = wednesdayPlan(
		changeWednesdayDelivery({
			ordersCloseTime: null,
			vendorMenus: [
				...wednesdayDelivery.vendorMenus,
				{
					vendor: { id: "park", companyName: "Park Deli" },
					otherItems: { pageInfo: { count: 1 } },
				},
			],
		}),
	);
	const home = JSON.stringify(
		homeView(plan, new Date(wednesdayMorning.epochMilliseconds)),
	);
	assert.match(
		home,
		/12:30–13:00.*Example Kitchen \+ 1 more · £18 credit left/,
	);
	assert.doesNotMatch(home, /Order by/);
});

test("Home pairs each delivery with its own cutoff when a day has two deliveries", () => {
	const plan = wednesdayPlan({
		...lunch,
		timeslots: [
			wednesdayDelivery,
			{
				...wednesdayDelivery,
				startTime: "2026-12-23T13:30:00Z",
				endTime: "2026-12-23T14:00:00Z",
				ordersCloseTime: "2026-12-23T11:00:00Z",
			},
		],
	});
	const home = JSON.stringify(
		homeView(plan, new Date(wednesdayMorning.epochMilliseconds)),
	);
	assert.match(
		home,
		/12:30–13:00 · Order by 10:00.*13:30–14:00 · Order by 11:00/,
	);
	assert.doesNotMatch(home, /1 more/);
});

test("when Feedr omits item counts or ordering status, fuelr can’t confirm that the delivery is open or empty", () => {
	for (const slot of [
		{ ...wednesdayDelivery, vendorMenus: [{ otherItems: { pageInfo: {} } }] },
		{ ...wednesdayDelivery, ordersAreOpen: undefined },
	]) {
		const calendar = feedrLunchCalendar.parse([
			{
				date: wednesdayMenu.date,
				lunch: { ...lunch, availableSubsidy: "18", timeslots: [slot] },
			},
		]);
		const [day] = readLunchCalendar(calendar, london, wednesdayMorning);
		assert(day?.status === "scheduled");
		assert.equal(day.creditPence, undefined);
		assert.equal(day.deliveries[0]?.status, "unknown");
	}
});

test("fuelr hides the delivery time if Feedr gives an invalid time, a different day, or an end before the start", () => {
	for (const changes of [
		{ startTime: "2026-12-23T12:30:00.1234567890Z" },
		{ startTime: "2026-12-22T12:30:00Z" },
		{ endTime: "2026-12-23T12:00:00Z" },
	]) {
		const plan = wednesdayPlan(changeWednesdayDelivery(changes));
		assert.equal(plan.days[0]?.status, "unknown");
	}
});

test("a 50p Chilli dip leaves £17.50 of the £18 employer credit reported by Feedr", () => {
	const day = wednesdayPlan(lunch).days[0];
	assert(day?.status === "scheduled" && day.creditPence === 1800);
	const draft = createSampleLunchPlan().days[0];
	assert(draft?.status === "draft");
	const review = lunchDetailsView(
		{
			account,
			days: [
				{
					...draft,
					date: day.date,
					items: [
						{
							feedrOfferId: "Chilli dip",
							name: "Chilli dip",
							quantity: 1,
							unitPricePence: 50,
						},
					],
					creditPence: day.creditPence,
					nutritionGoals: [],
				},
			],
		},
		"2026-12-23",
	);
	assert.match(JSON.stringify(review), /£17\.50 of £18 credit left/);
});

test("Home distinguishes £0 of remaining credit from a missing amount and rejects fractions of a penny", () => {
	for (const [availableSubsidy, credit] of [
		[1.15, "£1.15 credit left"],
		[0, "£0 credit left"],
		[null, "Credit amount unknown"],
		[undefined, "Credit amount unknown"],
		[1.239, "Credit amount unknown"],
	] as const) {
		const plan = wednesdayPlan({ ...lunch, availableSubsidy });
		const home = homeView(plan, new Date(wednesdayMorning.epochMilliseconds));
		assert(JSON.stringify(home).includes(credit), String(availableSubsidy));
	}
});
