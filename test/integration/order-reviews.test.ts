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
import { readFeedrSession } from "#src/feedr/authentication.ts";
import { createFeedrCheckout } from "#src/feedr/checkout.ts";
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
	bowlOnReceipt,
	mondayReceipt,
	orderProgress,
	purchaseStarted,
	receiptResponses,
	riceOnReceipt,
	tuesdayReceipt,
} from "../simulated-feedr-checkout.ts";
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

async function readPurchaseEvidence(
	database: Kysely<Database>,
	reviewId: string,
) {
	const review = await database
		.selectFrom("review_part")
		.select("feedr_purchase_evidence")
		.where("review_id", "=", reviewId)
		.executeTakeFirstOrThrow();
	assert(review.feedr_purchase_evidence);
	return review.feedr_purchase_evidence;
}

test("fuelr sends only the reviewed £13 bowl with Rice and records the receipt without requesting a payment or top-up", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(),
	);
	const { owner, reviewId, requests } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "ordered");
	const restarted = await startOrderService(database);
	assert.equal(await restarted.confirmOrderReview(owner, reviewId), "ordered");
	assert.equal(requests.length, 4);
	const [, purchase, progress, receipt] = requests;
	assert(purchase && progress && receipt);
	assert.equal(purchase.method, "POST");
	assert.equal(purchase.redirect, "error");
	const body = await purchase.json();
	assert(
		body && typeof body === "object" && "query" in body && "variables" in body,
	);
	assert.match(
		String(body.query),
		/mutation\s+FuelrPlaceOrder\b[\s\S]*initiateCCOrder\s*\(\s*input:\s*\$input\s*\)/,
	);
	assert.deepEqual(body.variables, {
		input: {
			date: monday.date,
			timeslotStart: "2026-12-21T12:30:00.000Z",
			meal: "lunch",
			orderSource: "WEB",
			paymentCurrency: "GBP",
			items: [
				{
					coreId: "bowl",
					variationId: "variation-Chicken bowl",
					submenuId: "123",
					vendorLocationId: "456",
					quantity: 1,
					options: [
						{ optionCategoryId: "base", optionItemId: "rice", quantity: 1 },
					],
				},
			],
		},
	});
	assert.partialDeepStrictEqual(await progress.json(), {
		variables: { progressId: "test-progress" },
	});
	assert.partialDeepStrictEqual(await receipt.json(), {
		variables: { transactionId: mondayReceipt.reference },
	});
	const evidence = await readPurchaseEvidence(database, reviewId);
	assert.deepEqual(evidence, {
		progressId: "test-progress",
		transactionId: mondayReceipt.reference,
		receipt: {
			acceptedItems: [
				{
					reviewItemIndex: 0,
					feedrOrderItemId: 101,
					quantity: 1,
					costPence: 1300,
					options: [{ feedrOrderOptionId: 301, unitPricePence: 0 }],
				},
			],
			subtotalPence: 1300,
			employerCreditUsedPence: 1300,
			personalCreditUsedPence: 0,
			amountDuePence: 0,
		},
	});
});

test("when Feedr is still processing lunch, the saved progress ID lets fuelr find the receipt without buying lunch again", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		purchaseStarted(),
		orderProgress("in progress", ""),
		orderProgress("success", "/order/confirmation/cc?transactionId=TEST123"),
		Response.json({ data: { ccOrderByTransaction: mondayReceipt } }),
	);
	const { owner, reviewId, requests, login } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	const savedReview = await database
		.selectFrom("review_part")
		.select(["feedr_office_id", "review_snapshot", "feedr_purchase_evidence"])
		.where("review_id", "=", reviewId)
		.executeTakeFirstOrThrow();
	assert(savedReview.feedr_purchase_evidence);
	const { progressId } = savedReview.feedr_purchase_evidence;
	const checkout = createFeedrCheckout(readFeedrSession(login.feedrSession));
	const progress = await checkout.checkOrderProgress(progressId);
	assert(progress && progress !== "refused");
	const result = await checkout.checkOrderReceipt(progress.transactionId, {
		officeId: savedReview.feedr_office_id,
		review: savedReview.review_snapshot,
	});
	assert.equal(result?.status, "ordered");
	const operations = await Promise.all(
		requests.map((request) => request.json()),
	);
	assert.equal(operations.length, 5);
	assert.partialDeepStrictEqual(operations, [
		{ operationName: "FuelrLunchPlan" },
		{ operationName: "FuelrPlaceOrder" },
		{ operationName: "FuelrOrderProgress", variables: { progressId } },
		{ operationName: "FuelrOrderProgress", variables: { progressId } },
		{
			operationName: "FuelrOrderReceipt",
			variables: { transactionId: mondayReceipt.reference },
		},
	]);
});

test("after Feedr refuses the order, only a fresh review can order Monday’s lunch", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		purchaseStarted(),
		orderProgress("error"),
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(),
	);
	const { owner, reviewId, bowl, account } = service;
	const previousPhoneReview = await service.openOrderReview(
		owner,
		account,
		bowl,
	);
	assert(previousPhoneReview);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "refused");
	assert.equal(await service.confirmOrderReview(owner, reviewId), "refused");
	assert.equal(
		await service.confirmOrderReview(owner, previousPhoneReview),
		"closed",
	);
	assert.equal(service.requests.length, 3);
	const freshReview = await service.openOrderReview(owner, account, bowl);
	assert(freshReview);
	assert.equal(await service.confirmOrderReview(owner, freshReview), "ordered");
});

test("fuelr records the personal credit Feedr used and the amount still due without trying to pay or buy lunch again", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses({
			...mondayReceipt,
			subsidyCreditsUsed: 11,
			personalCreditsUsed: 0.85,
			total: 1.15,
		}),
		feedrAccountResponse(accountWithLunches),
	);
	const { owner, reviewId, account, bowl } = service;
	assert.equal(
		await service.confirmOrderReview(owner, reviewId),
		"unexpected-cost",
	);
	const evidence = await readPurchaseEvidence(database, reviewId);
	assert.partialDeepStrictEqual(evidence.receipt, {
		subtotalPence: 1300,
		employerCreditUsedPence: 1100,
		personalCreditUsedPence: 85,
		amountDuePence: 115,
	});
	const secondReviewId = await service.openOrderReview(owner, account, bowl);
	assert(secondReviewId);
	assert.equal(
		await service.confirmOrderReview(owner, secondReviewId),
		"already-ordered",
	);
	assert.equal(service.requests.length, 5);
});

test("if Feedr confirms one of two bowls, fuelr records one accepted portion and keeps Monday blocked", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { account, menu } = mondayAtConfirmation();
	menu.availableSubsidy = 26;
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(account),
		...receiptResponses(),
		feedrAccountResponse(account),
	);
	const { owner, bowl, requests } = service;
	const [riceBowl] = bowl.items;
	assert(riceBowl);
	const twoBowls = {
		...bowl,
		creditPence: 2600,
		items: [{ ...riceBowl, quantity: 2 }],
	} satisfies DraftLunch;
	await saveEditedDraft(database, twoBowls);
	const review = await service.openOrderReview(
		owner,
		service.account,
		twoBowls,
	);
	assert(review);
	assert.equal(await service.confirmOrderReview(owner, review), "pending");
	const purchase = requests[1];
	assert(purchase);
	assert.partialDeepStrictEqual(await purchase.json(), {
		variables: {
			input: {
				items: [
					{ quantity: 2, options: [{ optionItemId: "rice", quantity: 1 }] },
				],
			},
		},
	});
	const evidence = await readPurchaseEvidence(database, review);
	assert.partialDeepStrictEqual(evidence.receipt?.acceptedItems, [
		{ reviewItemIndex: 0, quantity: 1, costPence: 1300 },
	]);
	const restarted = await startOrderService(database);
	const anotherReview = await restarted.openOrderReview(
		owner,
		service.account,
		twoBowls,
	);
	assert(anotherReview);
	assert.equal(
		await restarted.confirmOrderReview(owner, anotherReview),
		"pending",
	);
	assert.equal(requests.length, 5);
});

test("if Feedr leaves the bowl’s price off the receipt, fuelr remembers that the bowl was accepted", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses({
			...mondayReceipt,
			itemsByVendor: [
				{
					vendor: { id: "kitchen" },
					items: [{ ...bowlOnReceipt, price: null }],
				},
			],
		}),
	);
	const { owner, reviewId } = service;
	assert.equal(
		await service.confirmOrderReview(owner, reviewId),
		"awaiting-price",
	);
	const restarted = await startOrderService(database);
	assert.equal(
		await restarted.confirmOrderReview(owner, reviewId),
		"awaiting-price",
	);
	const evidence = await readPurchaseEvidence(database, reviewId);
	const [bowl] = evidence.receipt?.acceptedItems ?? [];
	assert.equal(bowl?.quantity, 1);
	assert.equal(bowl?.costPence, undefined);
	assert.equal(service.requests.length, 4);
});

test("after delivery, fuelr removes settled receipts and keeps the receipt that still needs a price", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses({ ...mondayReceipt, subtotal: null }),
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(tuesdayReceipt),
		cognitoTokenResponse(),
		feedrAccountResponse(),
	);
	const { owner, reviewId, account, wrap } = service;
	assert.equal(
		await service.confirmOrderReview(owner, reviewId),
		"awaiting-price",
	);
	const tuesdayReviewId = await service.openOrderReview(owner, account, wrap);
	assert(tuesdayReviewId);
	assert.equal(
		await service.confirmOrderReview(owner, tuesdayReviewId),
		"ordered",
	);

	testContext.mock.timers.setTime(new Date("2026-12-23T09:00:00Z").getTime());
	assert.equal((await service.accounts.getMemberPlan(member)).status, "ready");
	const savedReviews = await database
		.selectFrom("review_part")
		.select("review_id")
		.execute();
	assert.deepEqual(savedReviews, [{ review_id: reviewId }]);
});

for (const reviews of ["the same review", "two separate reviews"]) {
	test(`when two servers confirm Monday’s £13 bowl from ${reviews}, fuelr sends it once and can still order Tuesday’s wrap if Monday’s reply is lost`, async (testContext) => {
		const url = await createTestDatabase(testContext);
		await using database = await openDatabase(url);
		await using secondDatabase = await openDatabase(url);
		const firstCheck = Promise.withResolvers<Response>();
		const secondCheck = Promise.withResolvers<Response>();
		const purchaseReply = Promise.withResolvers<Response>();
		const laptop = await openMondayReview(
			testContext,
			database,
			firstCheck.promise,
			secondCheck.promise,
			purchaseReply.promise,
			feedrAccountResponse(accountWithLunches),
			...receiptResponses(tuesdayReceipt),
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
		await testContext.waitFor(() => assert.equal(requests.length, 3));
		// A separate connection must already see the attempt while Feedr is responding.
		const pending = await secondDatabase
			.selectFrom("review_part")
			.select("review_id")
			.where("confirmed_at", "is not", null)
			.where("feedr_purchase_status", "=", "pending")
			.execute();
		assert.equal(pending.length, 1);
		const confirmedReviewId = pending[0]?.review_id;
		assert(confirmedReviewId);
		purchaseReply.reject(new Error("Connection closed before Feedr replied"));
		assert.deepEqual(await confirmations, ["pending", "pending"]);
		await phone.closeOrderReview(owner, confirmedReviewId);
		const restarted = await startOrderService(secondDatabase);
		assert.equal(
			await restarted.confirmOrderReview(owner, confirmedReviewId),
			"pending",
		);
		assert.equal(requests.length, 3);

		const tuesdayReview = await restarted.openOrderReview(owner, account, wrap);
		assert(tuesdayReview);
		assert.equal(
			await restarted.confirmOrderReview(owner, tuesdayReview),
			"ordered",
		);
		assert.equal(requests.length, 7);
		assert.partialDeepStrictEqual(
			await Promise.all(requests.map((request) => request.json())),
			[
				{ operationName: "FuelrLunchPlan" },
				{ operationName: "FuelrLunchPlan" },
				{
					operationName: "FuelrPlaceOrder",
					variables: { input: { date: monday.date } },
				},
				{ operationName: "FuelrLunchPlan" },
				{
					operationName: "FuelrPlaceOrder",
					variables: { input: { date: tuesday.date } },
				},
				{ operationName: "FuelrOrderProgress" },
				{ operationName: "FuelrOrderReceipt" },
			],
		);
	});
}

test("fuelr uses the renewed session for checkout and never repeats the purchase if Feedr rejects that session", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		new Response(null, { status: 401 }),
		cognitoTokenResponse({
			AccessToken: "renewed-access",
			IdToken: "renewed-id",
			ExpiresIn: 3600,
		}),
		feedrAccountResponse(accountWithLunches),
		new Response(null, { status: 401 }),
	);
	const { owner, reviewId, requests } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	assert.equal(requests.length, 4);
	const purchase = requests[3];
	assert(purchase);
	assert.equal(
		purchase.headers.get("cookie"),
		"cognitoIdTokenProd=renewed-id; cognitoAccessTokenProd=renewed-access",
	);
	assert.match(await purchase.text(), /mutation FuelrPlaceOrder/);
});

test("fuelr saves Feedr’s progress ID and transaction ID before asking for the receipt, even if the receipt never arrives", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedProgress = Promise.withResolvers<Response>();
	const lostReceipt = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		purchaseStarted(),
		delayedProgress.promise,
		lostReceipt.promise,
	);
	const { owner, reviewId, requests } = service;
	const confirmation = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(requests.length, 3));
	assert.deepEqual(await readPurchaseEvidence(database, reviewId), {
		progressId: "test-progress",
	});
	delayedProgress.resolve(
		orderProgress("success", "/order/confirmation/cc?transactionId=TEST123"),
	);
	await testContext.waitFor(() => assert.equal(requests.length, 4));
	assert.deepEqual(await readPurchaseEvidence(database, reviewId), {
		progressId: "test-progress",
		transactionId: "TEST123",
	});
	lostReceipt.resolve(new Response(null, { status: 503 }));
	assert.equal(await confirmation, "pending");
	const restarted = await startOrderService(database);
	assert.equal(await restarted.confirmOrderReview(owner, reviewId), "pending");
	assert.equal(requests.length, 4);
});

test("if Feedr reports success without identifying the transaction, fuelr keeps the progress ID and blocks a second order", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		purchaseStarted(),
		orderProgress("success", ""),
	);
	const { owner, reviewId, requests } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	assert.deepEqual(await readPurchaseEvidence(database, reviewId), {
		progressId: "test-progress",
	});
	assert.equal(requests.length, 3);
});

test("when the user disconnects during checkout, fuelr saves Feedr’s reply and stops making requests on the old connection", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedPurchase = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		delayedPurchase.promise,
	);
	const { owner, reviewId, requests } = service;
	const confirmation = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(requests.length, 2));
	assert(await service.accounts.disconnect(member, owner.linkId));
	delayedPurchase.resolve(purchaseStarted());
	assert.equal(await confirmation, "pending");
	assert.equal(requests.length, 2);
	const evidence = await readPurchaseEvidence(database, reviewId);
	assert.deepEqual(evidence, {
		progressId: "test-progress",
	});
});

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
		purchaseStarted(),
		orderProgress("in progress", ""),
		feedrAccountResponse(accountWithLunches),
	);
	const { owner, reviewId, accounts, bowl, account } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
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
				feedrItemId: "Water",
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
		...receiptResponses(),
	);
	const other = await startOrderService(secondDatabase);
	const confirmation = service.confirmOrderReview(
		service.owner,
		service.reviewId,
	);
	await testContext.waitFor(() => assert.equal(service.requests.length, 1));
	assert.equal((await other.accounts.getMemberPlan(member)).status, "ready");
	delayedCheck.resolve(feedrAccountResponse(accountWithLunches));
	assert.equal(await confirmation, "ordered");
	assert.equal(service.requests.length, 6);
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
		...receiptResponses(),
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
	assert.equal(await service.confirmOrderReview(owner, newReviewId), "ordered");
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
	"the Rice option keeps its name, price, and option ID but now refers to different food",
	"review-changed",
	({ rice }) => {
		rice.item._id = "another-food";
	},
);

testRejectedOrder(
	"the menu still lists the Chicken bowl but now links it to a different dish",
	"review-changed",
	({ bowl }) => {
		bowl.liveMenuItem._id = "another-dish";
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
		...receiptResponses(),
	);
	assert.equal(await confirmOrderReview(owner, reviewId), "ordered");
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
		...receiptResponses({
			...mondayReceipt,
			subtotal: 26,
			subsidyCreditsUsed: 26,
			itemsByVendor: [
				{
					vendor: { id: "kitchen" },
					items: [
						{
							...bowlOnReceipt,
							id: 102,
							options: {
								items: [
									{
										...riceOnReceipt,
										id: 302,
										name: "Greens",
										liveMenuItem: { _id: "greens-item" },
									},
								],
							},
						},
						bowlOnReceipt,
					],
				},
			],
		}),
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
					{
						...rice,
						feedrOptionId: greens._id,
						feedrItemId: greens.item._id,
						name: greens.item.name,
					},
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
	assert.equal(await confirmTwoBowls(), "ordered");
	const purchase = service.requests[3];
	assert(purchase);
	const body = await purchase.json();
	assert.partialDeepStrictEqual(body, {
		variables: {
			input: {
				items: [
					{
						coreId: "bowl",
						quantity: 1,
						options: [{ optionItemId: "rice", quantity: 1 }],
					},
					{
						coreId: "bowl",
						quantity: 1,
						options: [{ optionItemId: "greens", quantity: 1 }],
					},
				],
			},
		},
	});
	const receipt = await database
		.selectFrom("review_part")
		.select("feedr_purchase_evidence")
		.where("feedr_purchase_status", "=", "ordered")
		.executeTakeFirstOrThrow();
	assert.partialDeepStrictEqual(
		receipt.feedr_purchase_evidence?.receipt?.acceptedItems,
		[
			{ reviewItemIndex: 1, feedrOrderItemId: 102 },
			{ reviewItemIndex: 0, feedrOrderItemId: 101 },
		],
	);
});
