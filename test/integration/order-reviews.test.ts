import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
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
import type { FeedrLunchCalendar } from "#src/feedr/lunch-calendar.ts";
import { createLunchPlanLoader } from "#src/lunch/load-plan.ts";
import {
	createOrderReviews,
	type OrderReviews,
} from "#src/lunch/order-reviews.ts";
import { type DraftLunch, draftSnapshot } from "#src/lunch/plan.ts";
import {
	alexFeedrUser,
	cognitoTokenResponse,
	feedrAccountResponse,
	feedrCredentials,
	orderedWater,
	simulateFeedrApiResponses,
} from "../simulated-feedr-api-responses.ts";
import {
	exampleKitchen,
	kitchenMenu,
	lunchOnDate,
	parkDeli,
} from "../simulated-feedr-menu.ts";
import { createTestDatabase } from "./database.ts";

const monday = lunchOnDate("2026-12-21", exampleKitchen);
const tuesday = lunchOnDate("2026-12-22", parkDeli);
const accountWithLunches = {
	...alexFeedrUser,
	upcomingCcMenus: [monday, tuesday],
} satisfies FeedrAccountData;
const member = { workspaceId: "T1", userId: "U1" } satisfies SlackMember;
const sessionKey = randomBytes(32).toString("hex");

async function startOrderService(database: Kysely<Database>) {
	const accounts = createAccountAccess(
		database,
		await importFeedrSessionKey(sessionKey),
		createLunchPlanLoader(database, deriveProfileCheckKey(sessionKey)),
	);
	return { accounts, ...createOrderReviews(database, accounts) };
}

async function openMondayReview(
	testContext: TestContext,
	database: Kysely<Database>,
	...responses: (Response | Promise<Response>)[]
) {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-18T09:00:00Z"),
	});
	const requests = simulateFeedrApiResponses(
		testContext,
		cognitoTokenResponse(),
		feedrAccountResponse(accountWithLunches),
		...responses,
	);
	const service = await startOrderService(database);
	const signIn = await signInToFeedr(
		feedrCredentials.email,
		feedrCredentials.password,
	);
	assert(typeof signIn !== "string");
	const login = { ...signIn.verifiedUser, feedrSession: signIn.feedrSession };
	assert.equal(await service.accounts.connect(member, login), "connected");
	const plan = await service.accounts.getMemberPlan(
		member,
		undefined,
		signIn.verifiedUser,
	);
	assert(plan.status === "ready");
	const owner = { member, linkId: plan.linkId };
	const [bowl, wrap] = plan.data.days;
	assert(bowl?.status === "draft" && wrap?.status === "draft");
	const reviewId = await service.openOrderReview(
		owner,
		plan.data.account,
		bowl,
	);
	assert(reviewId);
	assert.equal(requests.length, 2);
	requests.length = 0;
	return {
		...service,
		requests,
		owner,
		reviewId,
		bowl,
		wrap,
		account: plan.data.account,
		login,
	};
}

for (const reviews of ["the same review", "two separate reviews"]) {
	test(`when two servers confirm Monday’s £13 bowl from ${reviews}, only one can proceed and Tuesday is still available`, async (testContext) => {
		const url = await createTestDatabase(testContext);
		await using database = await openDatabase(url);
		await using secondDatabase = await openDatabase(url);
		const firstCheck = Promise.withResolvers<Response>();
		const secondCheck = Promise.withResolvers<Response>();
		const laptop = await openMondayReview(
			testContext,
			database,
			firstCheck.promise,
			secondCheck.promise,
			feedrAccountResponse(accountWithLunches),
		);
		const phone = await startOrderService(secondDatabase);
		const { owner, account, bowl, wrap, requests } = laptop;
		const phoneReview =
			reviews === "the same review"
				? laptop.reviewId
				: await phone.openOrderReview(owner, account, bowl);
		assert(phoneReview);
		const confirmations = Promise.all([
			laptop.confirmOrderReview(owner, laptop.reviewId),
			phone.confirmOrderReview(owner, phoneReview),
		]);
		await testContext.waitFor(() => assert.equal(requests.length, 2));
		firstCheck.resolve(feedrAccountResponse(accountWithLunches));
		secondCheck.resolve(feedrAccountResponse(accountWithLunches));
		assert.deepEqual((await confirmations).sort(), ["confirmed", "pending"]);

		const pending = await database
			.selectFrom("review_part")
			.select("review_id")
			.where("confirmed_at", "is not", null)
			.execute();
		assert.equal(pending.length, 1);
		const winner = pending[0]?.review_id;
		assert(winner);
		await phone.closeOrderReview(owner, winner);
		const restarted = await startOrderService(secondDatabase);
		assert.equal(await restarted.confirmOrderReview(owner, winner), "pending");
		assert.equal(requests.length, 2);

		const tuesdayReview = await restarted.openOrderReview(owner, account, wrap);
		assert(tuesdayReview);
		assert.equal(
			await restarted.confirmOrderReview(owner, tuesdayReview),
			"confirmed",
		);
		assert.equal(requests.length, 3);
		for (const request of requests)
			assert.match(await request.text(), /\bquery FuelrLunchPlan\b/);
	});
}

test("closing the review while Feedr checks lunch stops the order", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedCheck = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		delayedCheck.promise,
	);
	const { owner, reviewId } = service;
	const confirmation = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(service.requests.length, 1));
	await service.closeOrderReview(owner, reviewId);
	delayedCheck.resolve(feedrAccountResponse(accountWithLunches));
	assert.equal(await confirmation, "closed");
	assert.equal(await service.confirmOrderReview(owner, reviewId), "closed");
	assert.equal(service.requests.length, 1);
});

test("fuelr stops the order if the deadline passes while Feedr is checking the lunch", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedCheck = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		delayedCheck.promise,
	);
	const { owner, reviewId } = service;
	const confirmation = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(service.requests.length, 1));
	const { account, delivery } = mondayAtConfirmation();
	delivery.ordersCloseTime = "2026-12-18T09:00:01Z";
	testContext.mock.timers.tick(1_000);
	delayedCheck.resolve(feedrAccountResponse(account));
	assert.equal(await confirmation, "ordering-closed");
});

test("another Slack member cannot close or confirm the review, and reconnecting cannot revive it after a disconnect", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedCheck = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		delayedCheck.promise,
	);
	const { owner, reviewId, accounts, requests } = service;
	const otherMember = { ...owner, member: { ...member, userId: "U2" } };
	await service.closeOrderReview(otherMember, reviewId);
	assert.equal(
		await service.confirmOrderReview(otherMember, reviewId),
		"closed",
	);
	assert.equal(requests.length, 0);
	const confirmation = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(requests.length, 1));
	assert(await accounts.disconnect(member, owner.linkId));
	assert.equal(await accounts.connect(member, service.login), "connected");
	delayedCheck.resolve(feedrAccountResponse(accountWithLunches));
	assert.equal(await confirmation, "closed");
	assert.equal(await service.confirmOrderReview(owner, reviewId), "closed");
	assert.deepEqual(
		await database.selectFrom("review_part").selectAll().execute(),
		[],
	);
	assert.equal(requests.length, 1);
});

test("reconnecting Feedr cannot start a second order while the first one is pending", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		feedrAccountResponse(accountWithLunches),
	);
	const { owner, reviewId, accounts, bowl, account } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "confirmed");
	assert(await accounts.disconnect(member, owner.linkId));
	assert.equal(await accounts.connect(member, service.login), "connected");
	const connection = await accounts.currentLink(member);
	assert(connection && connection.linkId !== owner.linkId);
	const newOwner = { member, linkId: connection.linkId };
	const secondReview = await service.openOrderReview(newOwner, account, bowl);
	assert(secondReview);
	assert.equal(
		await service.confirmOrderReview(newOwner, secondReview),
		"pending",
	);
	const pendingOrders = await database
		.selectFrom("review_part")
		.select("review_id")
		.execute();
	assert.deepEqual(pendingOrders, [{ review_id: reviewId }]);
});

async function saveEditedDraft(database: Kysely<Database>, draft: DraftLunch) {
	const deliveryDate = sql<Date>`${draft.date.toString()}::date`;
	const edit = await database
		.updateTable("lunch")
		.set({ draft_order: JSON.stringify(draftSnapshot(draft)) })
		.where("delivery_date", "=", deliveryDate)
		.executeTakeFirst();
	assert.equal(edit.numUpdatedRows, 1n);
	return deliveryDate;
}

test("if a phone adds Water while Feedr is responding, the laptop’s £13 review cannot confirm the edited lunch", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedCheck = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		delayedCheck.promise,
	);
	const { owner, reviewId, bowl } = service;
	const confirmation = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(service.requests.length, 1));
	const deliveryDate = await saveEditedDraft(database, {
		...bowl,
		items: [
			...bowl.items,
			{
				feedrOfferId: "Water",
				name: "Water",
				unitPricePence: 100,
				quantity: 1,
			},
		],
	});
	const review = await database
		.selectFrom("review_part")
		.select("review_snapshot")
		.executeTakeFirstOrThrow();
	assert.equal(review.review_snapshot.draft.items.length, 1);
	delayedCheck.resolve(feedrAccountResponse(accountWithLunches));
	assert.equal(await confirmation, "review-changed");
	const lunch = await database
		.selectFrom("lunch")
		.select("draft_order")
		.where("delivery_date", "=", deliveryDate)
		.executeTakeFirstOrThrow();
	assert.equal(lunch.draft_order?.items[1]?.name, "Water");
});

test("if a refresh starts during confirmation, fuelr checks Feedr again before accepting the same lunch", async (testContext) => {
	const url = await createTestDatabase(testContext);
	await using database = await openDatabase(url);
	await using secondDatabase = await openDatabase(url);
	const delayedCheck = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		delayedCheck.promise,
		feedrAccountResponse(accountWithLunches),
		feedrAccountResponse(accountWithLunches),
	);
	const other = await startOrderService(secondDatabase);
	const confirmation = service.confirmOrderReview(
		service.owner,
		service.reviewId,
	);
	await testContext.waitFor(() => assert.equal(service.requests.length, 1));
	assert.equal((await other.accounts.getMemberPlan(member)).status, "ready");
	delayedCheck.resolve(feedrAccountResponse(accountWithLunches));
	assert.equal(await confirmation, "confirmed");
	assert.equal(service.requests.length, 3);
});

test("after Feedr fails to respond, repeating the old confirmation cannot order lunch, but confirming a new review works", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		new Response(null, { status: 503 }),
		feedrAccountResponse(accountWithLunches),
	);
	const { owner, reviewId, account, bowl } = service;
	testContext.mock.method(console, "error", () => {});
	assert.equal(
		await service.confirmOrderReview(owner, reviewId),
		"unavailable",
	);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "closed");
	assert.equal(service.requests.length, 1);
	const newReviewId = await service.openOrderReview(owner, account, bowl);
	assert(newReviewId);
	assert.equal(
		await service.confirmOrderReview(owner, newReviewId),
		"confirmed",
	);
});

test("fuelr refuses a request for payment even when the saved draft fits the employer credit", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		new Response(null, { status: 402 }),
	);
	assert.equal(
		await service.confirmOrderReview(service.owner, service.reviewId),
		"payment-required",
	);
	assert.deepEqual(
		await database.selectFrom("review_part").selectAll().execute(),
		[],
	);
});

test("an order placed on Feedr while a review is open prevents fuelr ordering a second lunch", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const orders = {
		pageInfo: { offset: 0, count: 1, hasMore: false },
		orders: [
			{
				date: monday.date,
				meal: "lunch",
				items: [
					{
						...orderedWater,
						ccSupplierOrder: {
							arrivalTime: "2026-12-21T12:30:00Z",
							arrivalTimeEnd: "2026-12-21T13:00:00Z",
						},
					},
				],
			},
		],
	} satisfies FeedrAccountData["ccOrders"];
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse({ ...accountWithLunches, ccOrders: orders }),
	);
	assert.equal(
		await service.confirmOrderReview(service.owner, service.reviewId),
		"already-ordered",
	);
});

function mondayAtConfirmation() {
	const selections = kitchenMenu();
	const { lunch } = lunchOnDate("2026-12-21", selections.kitchen);
	const delivery = lunch.timeslots[0];
	assert(delivery);
	const menu: NonNullable<FeedrLunchCalendar[number]["lunch"]> = lunch;
	const account: FeedrAccountData = {
		...alexFeedrUser,
		upcomingCcMenus: [{ date: monday.date, lunch: menu }],
	};
	return { ...selections, account, menu, delivery };
}

type ConfirmationResult = Awaited<
	ReturnType<OrderReviews["confirmOrderReview"]>
>;

function testRejectedOrder(
	change: string,
	reason: ConfirmationResult,
	changeFeedr: (monday: ReturnType<typeof mondayAtConfirmation>) => void,
) {
	test(`fuelr stops the £13 order when ${change}`, async (testContext) => {
		await using database = await openDatabase(
			await createTestDatabase(testContext),
		);
		const currentLunch = mondayAtConfirmation();
		changeFeedr(currentLunch);
		const { owner, reviewId, confirmOrderReview } = await openMondayReview(
			testContext,
			database,
			feedrAccountResponse(currentLunch.account),
		);
		assert.equal(await confirmOrderReview(owner, reviewId), reason);
		assert.equal(await confirmOrderReview(owner, reviewId), "closed");
	});
}

testRejectedOrder(
	"the bowl falls from £13 to £12",
	"price-changed",
	({ bowl }) => {
		bowl.liveVariation.priceCustomerFacing = 1200;
	},
);

testRejectedOrder("Rice now costs £1 extra", "price-changed", ({ rice }) => {
	rice.price = 100;
});

testRejectedOrder(
	"the bowl costs £1 less and Rice costs £1 more",
	"price-changed",
	({ bowl, rice }) => {
		bowl.liveVariation.priceCustomerFacing = 1200;
		rice.price = 100;
	},
);

testRejectedOrder(
	"Feedr omits the price of Rice",
	"price-unavailable",
	({ rice }) => {
		rice.price = null;
	},
);

testRejectedOrder(
	"delivery moves to 12:45",
	"review-changed",
	({ delivery }) => {
		delivery.startTime = "2026-12-21T12:45:00Z";
	},
);

testRejectedOrder(
	"another vendor offers the same bowl",
	"review-changed",
	({ kitchen }) => {
		kitchen.vendor.id = "another-vendor";
	},
);

testRejectedOrder(
	"Feedr replaces Rice with an identically named option",
	"review-changed",
	({ rice }) => {
		rice._id = "different-rice";
	},
);

testRejectedOrder(
	"the bowl now requires an extra",
	"review-changed",
	({ extras }) => {
		extras.minQty = 1;
	},
);

testRejectedOrder("the bowl sells out", "review-changed", ({ bowl }) => {
	bowl.quantityRemaining = 0;
});

testRejectedOrder(
	"the vendor stops taking orders",
	"ordering-closed",
	({ delivery }) => {
		delivery.ordersAreOpen = false;
	},
);

testRejectedOrder(
	"the user adds a Sesame allergy that rules out Rice",
	"review-changed",
	({ account }) => {
		account.allergens = { ...alexFeedrUser.allergens, sesame: true };
	},
);

testRejectedOrder(
	"Feedr cannot verify the user’s dietary preferences",
	"unavailable",
	({ account }) => {
		account.dietaryPreferences = undefined;
	},
);

testRejectedOrder(
	"Feedr cannot verify existing orders",
	"unavailable",
	({ account }) => {
		account.ccOrders = undefined;
	},
);

testRejectedOrder(
	"Feedr omits the employer credit",
	"credit-unavailable",
	({ menu }) => {
		menu.availableSubsidy = null;
	},
);

testRejectedOrder(
	"only £12 of employer credit remains",
	"insufficient-credit",
	({ menu }) => {
		menu.availableSubsidy = 12;
	},
);

testRejectedOrder(
	"the credit changes but still covers the bowl",
	"review-changed",
	({ menu }) => {
		menu.availableSubsidy = 14;
	},
);

test("moving Rice below Greens on the menu leaves the reviewed £13 bowl with Rice eligible to order", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { bases, account } = mondayAtConfirmation();
	bases.items.reverse();
	const { owner, reviewId, confirmOrderReview } = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(account),
	);
	assert.equal(await confirmOrderReview(owner, reviewId), "confirmed");
});

test("a bowl with Rice and a bowl with Greens share the vendor’s stock and order limit, even with exactly £26 credit", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { account, menu, bowl, greens } = mondayAtConfirmation();
	menu.availableSubsidy = 26;
	bowl.quantityRemaining = 1;
	const oneBowlLeft = feedrAccountResponse(account);
	bowl.quantityRemaining = 2;
	bowl.liveVariation.orderLimit = 1;
	const oneBowlPerPerson = feedrAccountResponse(account);
	bowl.liveVariation.orderLimit = 2;
	const bothBowlsAvailable = feedrAccountResponse(account);
	const service = await openMondayReview(
		testContext,
		database,
		oneBowlLeft,
		oneBowlPerPerson,
		bothBowlsAvailable,
	);
	const [riceBowl] = service.bowl.items;
	const rice = riceBowl?.options?.[0];
	assert(riceBowl && rice);
	const twoBowls = {
		...service.bowl,
		creditPence: 2600,
		items: [
			riceBowl,
			{
				...riceBowl,
				options: [
					{ ...rice, feedrOptionId: greens._id, name: greens.item.name },
				],
			},
		],
	} satisfies DraftLunch;
	await saveEditedDraft(database, twoBowls);
	async function confirmTwoBowls() {
		const reviewId = await service.openOrderReview(
			service.owner,
			service.account,
			twoBowls,
		);
		assert(reviewId);
		return service.confirmOrderReview(service.owner, reviewId);
	}
	assert.equal(await confirmTwoBowls(), "review-changed");
	assert.equal(await confirmTwoBowls(), "review-changed");
	assert.equal(await confirmTwoBowls(), "confirmed");
});
