import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { type Kysely, sql } from "kysely";
import {
	createAccountAccess,
	type SlackMember,
} from "#src/accounts/account-access.ts";
import {
	deriveProfileCheckKey,
	importFeedrSessionKey,
} from "#src/accounts/feedr-session-encryption.ts";
import { type Database, openDatabase } from "#src/database/postgres.ts";
import { type FeedrAccountData, signInToFeedr } from "#src/feedr/account.ts";
import {
	prepareDueDraftOrders,
	type ScheduledDraftOrderResult,
} from "#src/lunch/draft-order-schedule.ts";
import { createLunchPlanLoader } from "#src/lunch/load-plan.ts";
import type { LunchPlan } from "#src/lunch/plan.ts";
import { pendingLunchSummaries } from "#src/slack/lunch-updates.ts";
import {
	alexFeedrUser,
	cognitoTokenResponse,
	cognitoTokens,
	feedrAccountResponse,
	feedrCredentials,
	orderedChickenBowl,
	orderedWater,
	simulateApiResponses,
	wednesdayMenu,
	wednesdayOrders,
} from "../simulated-feedr-api-responses.ts";
import {
	exampleKitchen,
	kitchenMenu,
	lunchDelivery,
	lunchOnDate,
	parkDeli,
} from "../simulated-feedr-menu.ts";
import { createTestDatabase } from "./database.ts";

const monday = lunchOnDate("2026-12-21", exampleKitchen);
const tuesday = lunchOnDate("2026-12-22", parkDeli);
const twoLunches = {
	...alexFeedrUser,
	upcomingCcMenus: [monday, tuesday],
} satisfies FeedrAccountData;
const member = { workspaceId: "T1", userId: "U1" } satisfies SlackMember;

async function connectBeforeScheduledCheck(
	testContext: TestContext,
	database: Kysely<Database>,
	initial: FeedrAccountData = alexFeedrUser,
) {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const responses = [
		cognitoTokenResponse({ ...cognitoTokens, ExpiresIn: 7 * 86400 }),
		feedrAccountResponse(initial),
	];
	simulateApiResponses(testContext, responses);
	const key = randomBytes(32).toString("hex");
	const accounts = createAccountAccess(
		database,
		await importFeedrSessionKey(key),
		createLunchPlanLoader(database, deriveProfileCheckKey(key)),
	);
	const signIn = await signInToFeedr(
		feedrCredentials.email,
		feedrCredentials.password,
	);
	assert(typeof signIn !== "string");
	const login = { ...signIn.verifiedUser, feedrSession: signIn.feedrSession };
	assert.equal(await accounts.connect(member, login), "connected");
	const firstPlan = await accounts.getMemberPlan(
		member,
		undefined,
		signIn.verifiedUser,
	);
	assert(firstPlan.status === "ready");
	assert.equal(pendingLunchSummaries(firstPlan.data).length, 0);
	const { linkId } = firstPlan;

	async function runScheduledCheck(user: FeedrAccountData) {
		const { next_draft_order_check_at } = await database
			.selectFrom("account")
			.select("next_draft_order_check_at")
			.where("slack_link_id", "=", linkId)
			.executeTakeFirstOrThrow();
		assert(next_draft_order_check_at);
		testContext.mock.timers.tick(
			next_draft_order_check_at.getTime() - Date.now(),
		);
		responses.push(feedrAccountResponse(user));
		const results: ScheduledDraftOrderResult[] = [];
		await prepareDueDraftOrders(
			database,
			accounts,
			member.workspaceId,
			async (_, result) => {
				results.push(result);
			},
		);
		assert(results[0]);
		return results[0];
	}

	async function scheduledCheck(user: FeedrAccountData) {
		const result = await runScheduledCheck(user);
		assert(result.status === "ready");
		return result.data;
	}

	async function checkPlan(user: FeedrAccountData) {
		responses.push(feedrAccountResponse(user));
		const result = await accounts.getMemberPlan(member, linkId);
		assert(result.status === "ready");
		return result.data;
	}

	return {
		accounts,
		linkId,
		login,
		scheduledCheck,
		runScheduledCheck,
		checkPlan,
	};
}

function summaryLines(plan: LunchPlan) {
	return pendingLunchSummaries(plan).map(({ lunches }) =>
		lunches.map((lunch) => lunch.text),
	);
}

test("a scheduled check groups both drafts and a Feedr substitution, then drops just the lunch that passed its deadline", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { scheduledCheck, checkPlan } = await connectBeforeScheduledCheck(
		testContext,
		database,
		{
			...alexFeedrUser,
			ccOrders: wednesdayOrders(orderedChickenBowl),
		},
	);
	const newPlan = {
		...twoLunches,
		upcomingCcMenus: [monday, tuesday, wednesdayMenu],
		ccOrders: wednesdayOrders({
			...orderedWater,
			name: "Lentil salad",
			price: 11,
		}),
	} satisfies FeedrAccountData;
	const plan = await scheduledCheck(newPlan);
	const lines = [
		"Mon 21 Dec · Draft order · Chicken bowl with Rice · £13",
		"Tue 22 Dec · Draft order · Chicken wrap · £14",
		"Wed 23 Dec · Feedr now lists Lentil salad instead of Chicken bowl with Rice and Extra chicken.",
	];
	assert.deepEqual(summaryLines(plan), [lines]);
	assert.deepEqual(
		pendingLunchSummaries(await checkPlan(newPlan)),
		pendingLunchSummaries(plan),
	);
	testContext.mock.timers.tick(Date.parse("2026-12-21T10:00Z") - Date.now());
	assert.deepEqual(summaryLines(plan), [lines.slice(1)]);
	assert.deepEqual(summaryLines(await checkPlan(newPlan)), [lines.slice(1)]);
	testContext.mock.timers.tick(2 * 86400000);
	assert.deepEqual(summaryLines(await checkPlan(newPlan)), [lines.slice(2)]);
});

test("a scheduled check announces a lost draft once and keeps the user’s dietary preferences out of the summary", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { accounts, linkId, scheduledCheck } =
		await connectBeforeScheduledCheck(testContext, database, twoLunches);
	const restricted = {
		...twoLunches,
		upcomingCcMenus: [
			monday,
			{
				...tuesday,
				lunch: {
					...tuesday.lunch,
					timeslots: tuesday.lunch.timeslots.map((slot) => ({
						...slot,
						ordersCloseTime: null,
					})),
				},
			},
		],
		dietaryPreferences: { ...alexFeedrUser.dietaryPreferences, kosher: true },
	} satisfies FeedrAccountData;
	const plan = await scheduledCheck(restricted);
	assert.deepEqual(summaryLines(plan), [
		[
			"Mon 21 Dec · No lunch planned · Order by 10:00",
			"Tue 22 Dec · No lunch planned",
		],
	]);
	assert.deepEqual(
		await database.selectFrom("lunch").selectAll().execute(),
		[],
	);
	const updates = await database
		.selectFrom("lunch_update")
		.select("lunch_change")
		.execute();
	assert.deepEqual(
		updates.map((row) => row.lunch_change),
		[{ kind: "no-lunch-planned" }, { kind: "no-lunch-planned" }],
	);
	assert.deepEqual(
		pendingLunchSummaries(await scheduledCheck(restricted)),
		pendingLunchSummaries(plan),
	);
	await accounts.markLunchUpdatesSeen(member, linkId, plan.days);
	assert.deepEqual(summaryLines(await scheduledCheck(restricted)), []);
});

test("only the Slack member with the current Feedr connection can mark a lunch update as seen", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { accounts, linkId, scheduledCheck, checkPlan } =
		await connectBeforeScheduledCheck(testContext, database);
	const previous = await scheduledCheck(twoLunches);
	await accounts.markLunchUpdatesSeen(
		{ ...member, userId: "U2" },
		linkId,
		previous.days,
	);
	await accounts.markLunchUpdatesSeen(member, randomUUID(), previous.days);
	assert.deepEqual(
		pendingLunchSummaries(await checkPlan(twoLunches)),
		pendingLunchSummaries(previous),
	);
	await accounts.markLunchUpdatesSeen(member, linkId, previous.days);
	assert.deepEqual(summaryLines(await checkPlan(twoLunches)), []);
});

test("an old Slack review cannot hide the new base in Monday’s bowl, and a price drop for Tuesday’s wrap stays quiet", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { accounts, linkId, scheduledCheck, checkPlan } =
		await connectBeforeScheduledCheck(testContext, database);
	const previous = await scheduledCheck(twoLunches);
	const { kitchen, rice } = kitchenMenu();
	rice.item.isActive = false;
	const deli = structuredClone(parkDeli);
	const wrap = deli.main.items[0];
	assert(wrap);
	wrap.liveVariation.priceCustomerFacing = 1300;
	const changed = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", kitchen),
			lunchOnDate("2026-12-22", deli),
		],
	} satisfies FeedrAccountData;
	const next = await scheduledCheck(changed);
	assert.equal(pendingLunchSummaries(next).length, 2);
	await accounts.markLunchUpdatesSeen(member, linkId, previous.days);
	assert.deepEqual(summaryLines(await checkPlan(changed)), [
		[
			"Mon 21 Dec · Chicken bowl with Greens · £13\nReplaces Chicken bowl with Rice",
		],
	]);
	const manualReplacement = await checkPlan({
		...twoLunches,
		upcomingCcMenus: [lunchOnDate("2026-12-21", parkDeli), tuesday],
	});
	assert.deepEqual(summaryLines(manualReplacement), []);
});

test("a failed update write rolls back both draft orders so the scheduled retry can announce them together", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { runScheduledCheck, scheduledCheck } =
		await connectBeforeScheduledCheck(testContext, database);
	testContext.mock.method(console, "error", () => {});
	await sql`alter table lunch_update add constraint reject_tuesday check (delivery_date <> '2026-12-22')`.execute(
		database,
	);
	assert.equal((await runScheduledCheck(twoLunches)).status, "unavailable");
	assert.deepEqual(
		await database.selectFrom("lunch").selectAll().execute(),
		[],
	);
	assert.deepEqual(
		await database.selectFrom("lunch_update").selectAll().execute(),
		[],
	);
	await sql`alter table lunch_update drop constraint reject_tuesday`.execute(
		database,
	);
	const retry = await scheduledCheck(twoLunches);
	assert.equal(pendingLunchSummaries(retry)[0]?.title, "2 draft orders ready");
	assert.deepEqual(summaryLines(retry), [
		[
			"Mon 21 Dec · Chicken bowl with Rice · £13",
			"Tue 22 Dec · Chicken wrap · £14",
		],
	]);
});

test("an incomplete Feedr check hides Monday’s change until its menu returns, and a website order retires the draft update", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { scheduledCheck, checkPlan } = await connectBeforeScheduledCheck(
		testContext,
		database,
	);
	const drafts = await scheduledCheck(twoLunches);
	const partialPlan = await checkPlan({
		...twoLunches,
		upcomingCcMenus: [{ date: monday.date }, tuesday],
	});
	assert.deepEqual(summaryLines(partialPlan), [
		["Tue 22 Dec · Chicken wrap · £14"],
	]);
	assert.deepEqual(
		pendingLunchSummaries(await checkPlan(twoLunches)),
		pendingLunchSummaries(drafts),
	);
	const placed = await scheduledCheck({
		...twoLunches,
		ccOrders: {
			...wednesdayOrders(orderedChickenBowl),
			orders: [
				{ date: monday.date, meal: "lunch", items: [orderedChickenBowl] },
			],
		},
	});
	assert.equal(placed.days[0]?.status, "ordered");
	assert.deepEqual(summaryLines(placed), [["Tue 22 Dec · Chicken wrap · £14"]]);
});

test("fuelr reports a cancellation but stays quiet when an ordered bowl sells out and Feedr lists its options in a different order", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, bowl } = kitchenMenu();
	bowl.quantityRemaining = 0;
	const user = {
		...alexFeedrUser,
		ccOrders: wednesdayOrders(orderedChickenBowl),
	} satisfies FeedrAccountData;
	const { scheduledCheck } = await connectBeforeScheduledCheck(
		testContext,
		database,
		user,
	);
	const soldOut = await scheduledCheck({
		...user,
		ccOrders: wednesdayOrders({
			...orderedChickenBowl,
			options: { items: orderedChickenBowl.options.items.toReversed() },
		}),
		upcomingCcMenus: [
			{
				...wednesdayMenu,
				lunch: { ...wednesdayMenu.lunch, timeslots: [lunchDelivery(kitchen)] },
			},
		],
	});
	const order = soldOut.days[0];
	assert(
		order?.status === "ordered" &&
			order.soldOutOrderItemIds.has(orderedChickenBowl.id),
	);
	assert.deepEqual(summaryLines(soldOut), []);
	const cancelled = await scheduledCheck(alexFeedrUser);
	assert.deepEqual(summaryLines(cancelled), [
		["Wed 23 Dec · Cancelled on Feedr"],
	]);
	assert.deepEqual(
		pendingLunchSummaries(await scheduledCheck(alexFeedrUser)),
		pendingLunchSummaries(cancelled),
	);
});

test("a cheaper draft order stays quiet, a price increase names both amounts, and a vendor change replaces that update", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { scheduledCheck } = await connectBeforeScheduledCheck(
		testContext,
		database,
		twoLunches,
	);
	const { kitchen, bowl } = kitchenMenu();
	const menu = {
		...twoLunches,
		upcomingCcMenus: [lunchOnDate("2026-12-21", kitchen), tuesday],
	};
	bowl.liveVariation.priceCustomerFacing = 1200;
	assert.deepEqual(summaryLines(await scheduledCheck(menu)), []);
	bowl.liveVariation.priceCustomerFacing = 1400;
	assert.deepEqual(summaryLines(await scheduledCheck(menu)), [
		["Mon 21 Dec · Chicken bowl with Rice · Now £14, up from £12"],
	]);
	const replacement = await scheduledCheck({
		...twoLunches,
		upcomingCcMenus: [lunchOnDate("2026-12-21", parkDeli), tuesday],
	});
	assert.deepEqual(summaryLines(replacement), [
		[
			"Mon 21 Dec · Chicken wrap from Park Deli · £14\nReplaces Chicken bowl with Rice from Example Kitchen",
		],
	]);
});

for (const action of ["switching Feedr accounts", "disconnecting Feedr"]) {
	test(`${action} discards pending updates before another Slack member can connect`, async (testContext) => {
		await using database = await openDatabase(
			await createTestDatabase(testContext),
		);
		const { accounts, linkId, login, scheduledCheck } =
			await connectBeforeScheduledCheck(testContext, database);
		await scheduledCheck(twoLunches);
		const updates = () =>
			database.selectFrom("lunch_update").selectAll().execute();
		assert.equal((await updates()).length, 2);
		if (action === "disconnecting Feedr") {
			assert.equal(await accounts.disconnect(member, linkId), true);
		} else {
			assert.equal(
				await accounts.connect(
					member,
					{ ...login, userId: "92" },
					{ linkId, sessionExpired: false },
				),
				"connected",
			);
		}
		assert.deepEqual(await updates(), []);
		const newMember = { ...member, userId: "U2" };
		assert.equal(await accounts.connect(newMember, login), "connected");
		assert.deepEqual(await updates(), []);
	});
}

test("turning private lunch updates off leaves scheduled drafts in the plan and discards unsent changes", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { scheduledCheck } = await connectBeforeScheduledCheck(
		testContext,
		database,
	);
	const oneDraft = await scheduledCheck({
		...alexFeedrUser,
		upcomingCcMenus: [monday],
	});
	assert.equal(summaryLines(oneDraft).length, 1);
	await database
		.updateTable("account")
		.set({ private_lunch_updates_enabled: false })
		.execute();
	const twoDrafts = await scheduledCheck(twoLunches);
	assert.deepEqual(
		twoDrafts.days.map((day) => day.status),
		["draft", "draft"],
	);
	assert.deepEqual(summaryLines(twoDrafts), []);
	assert.deepEqual(
		await database.selectFrom("lunch_update").selectAll().execute(),
		[],
	);
});
