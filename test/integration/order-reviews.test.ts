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
import { checkDuePurchases } from "#src/lunch/check-purchases.ts";
import { createLunchPlanLoader } from "#src/lunch/load-plan.ts";
import {
	createOrderReviews,
	type OrderReviews,
} from "#src/lunch/order-reviews.ts";
import {
	type DraftLunch,
	draftSnapshot,
	type NutritionGoal,
	type NutritionGoalChanges,
} from "#src/lunch/plan.ts";
import { lunchDetailsView } from "#src/slack/lunch-availability.ts";
import { lunchNutritionView } from "#src/slack/nutrition.ts";
import {
	alexFeedrUser,
	cognitoTokenResponse,
	feedrAccountResponse,
	feedrCredentials,
	orderedChickenBowl,
	orderedWater,
	simulateFeedrApiResponses,
	wednesdayOrders,
} from "../simulated-feedr-api-responses.ts";
import {
	bowlOnReceipt,
	mondayReceipt,
	orderProgress,
	purchaseStarted,
	receiptResponse,
	receiptResponses,
	riceOnReceipt,
	tuesdayReceipt,
} from "../simulated-feedr-checkout.ts";
import {
	categoryPage,
	exampleKitchen,
	kitchenMenu,
	lunchOnDate,
	menusWithNutrition,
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
	const reviews = createOrderReviews(database, accounts);
	return {
		accounts,
		...reviews,
		confirmOrders: reviews.confirmOrderReview,
		async confirmOrderReview(
			...args: Parameters<OrderReviews["confirmOrderReview"]>
		) {
			return (await reviews.confirmOrderReview(...args))[0]?.status ?? "closed";
		},
	};
}

async function makePurchaseCheckDue(
	database: Kysely<Database>,
	reviewId: string,
) {
	await database
		.updateTable("review_part")
		.set({ next_feedr_purchase_status_check_at: sql<Date>`current_timestamp` })
		.where("review_id", "=", reviewId)
		.where("next_feedr_purchase_status_check_at", "is not", null)
		.execute();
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
	const phoneReviewId = await service.openOrderReview(
		owner,
		service.account,
		service.bowl,
	);
	assert(phoneReviewId);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "ordered");
	const restarted = await startOrderService(database);
	assert.equal(await restarted.confirmOrderReview(owner, reviewId), "ordered");
	assert.equal(
		await restarted.confirmOrderReview(owner, phoneReviewId),
		"already-ordered",
	);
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
		receiptResponse(mondayReceipt),
	);
	const { owner, reviewId, requests } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	const { progressId } = await readPurchaseEvidence(database, reviewId);
	assert.equal(progressId, "test-progress");
	await makePurchaseCheckDue(database, reviewId);
	const restarted = await startOrderService(database);
	const refreshedHomes: SlackMember[] = [];
	await checkDuePurchases(
		database,
		restarted.accounts,
		member.workspaceId,
		async (user) => {
			refreshedHomes.push(user);
		},
	);
	assert.deepEqual(refreshedHomes, [member]);
	assert.equal(await restarted.confirmOrderReview(owner, reviewId), "ordered");
	const operations = await Promise.all(
		requests.map((request) => request.json()),
	);
	assert.equal(operations.length, 5);
	assert.partialDeepStrictEqual(operations, [
		{ operationName: "FuelrLunchPlan" },
		{ operationName: "FuelrPlaceOrder" },
		{ operationName: "FuelrFindOrder", variables: { progressId } },
		{ operationName: "FuelrFindOrder", variables: { progressId } },
		{
			operationName: "FuelrOrderReceipt",
			variables: { transactionId: mondayReceipt.reference },
		},
	]);
});

async function checkAfterRestart(database: Kysely<Database>) {
	const { accounts } = await startOrderService(database);
	const refreshedHomes: { member: SlackMember; linkId: string }[] = [];
	await checkDuePurchases(
		database,
		accounts,
		member.workspaceId,
		async (member, linkId) => {
			refreshedHomes.push({ member, linkId });
		},
	);
	return refreshedHomes;
}

function mondayOrderHistory(...references: string[]) {
	return Response.json({
		data: {
			me: {
				id: alexFeedrUser.id,
				account: { id: alexFeedrUser.account.id },
				ccOrders: {
					pageInfo: { count: references.length, hasMore: false, offset: 0 },
					orders: references.map((id) => ({
						id,
						date: monday.date,
						meal: "lunch",
						items: [
							{ accountLocation: { id: alexFeedrUser.accountLocation.id } },
						],
					})),
				},
			},
		},
	});
}

test("if fuelr stops before sending Monday’s order, the user can review it again and a late check can’t buy it", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const slowFinalCheck = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		slowFinalCheck.promise,
		feedrAccountResponse(accountWithLunches),
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(),
	);
	const { owner, reviewId, requests } = service;
	const firstConfirmation = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(requests.length, 1));
	await makePurchaseCheckDue(database, reviewId);
	assert.deepEqual(await checkAfterRestart(database), [owner]);
	slowFinalCheck.resolve(feedrAccountResponse(accountWithLunches));
	assert.equal(await firstConfirmation, "closed");
	assert.equal(await service.confirmOrderReview(owner, reviewId), "not-sent");
	assert.equal(requests.length, 1);
	const plan = await service.accounts.getMemberPlan(member);
	assert(plan.status === "ready");
	const [mondayDraft] = plan.data.days;
	assert(
		mondayDraft?.status === "draft" &&
			mondayDraft.previousAttempt === "not-sent",
	);
	const newReview = await service.openOrderReview(
		owner,
		plan.data.account,
		mondayDraft,
	);
	assert(newReview);
	assert.equal(await service.confirmOrderReview(owner, newReview), "ordered");
});

test("when the purchase reply is lost, fuelr checks history without resending and ignores an empty history, ambiguous matches, and a different lunch", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		new Response(null, { status: 503 }),
		mondayOrderHistory(),
		mondayOrderHistory("TEST123", "OTHER"),
		mondayOrderHistory("OTHER"),
		receiptResponse({
			...mondayReceipt,
			reference: "OTHER",
			itemsByVendor: [
				{
					vendor: { id: "kitchen" },
					items: [{ ...bowlOnReceipt, name: "Lentil salad" }],
				},
			],
		}),
		mondayOrderHistory(mondayReceipt.reference),
		receiptResponse(mondayReceipt),
	);
	const { reviewId, owner, requests } = service;
	const phoneReviewId = await service.openOrderReview(
		owner,
		service.account,
		service.bowl,
	);
	assert(phoneReviewId);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	assert.equal(
		await service.confirmOrderReview(owner, phoneReviewId),
		"pending",
	);
	assert.deepEqual(await checkAfterRestart(database), []);
	assert.equal(requests.length, 2);
	for (let check = 0; check < 3; check++) {
		await makePurchaseCheckDue(database, reviewId);
		assert.deepEqual(await checkAfterRestart(database), []);
		assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	}
	await makePurchaseCheckDue(database, reviewId);
	assert.deepEqual(await checkAfterRestart(database), [owner]);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "ordered");
	assert.equal(
		(await readPurchaseEvidence(database, reviewId)).transactionId,
		mondayReceipt.reference,
	);
	const bodies = await Promise.all(requests.map((request) => request.text()));
	assert.equal(bodies.filter((body) => body.includes("mutation ")).length, 1);
	assert.equal(
		bodies.filter((body) => body.includes("query FuelrFindOrder")).length,
		4,
	);
	assert.equal(
		bodies.filter((body) => body.includes("query FuelrOrderReceipt")).length,
		2,
	);
});

test("after an error from Feedr, only the current Slack connection receives the recovered order and only one server looks it up", async (testContext) => {
	const url = await createTestDatabase(testContext);
	await using database = await openDatabase(url);
	await using secondDatabase = await openDatabase(url);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		purchaseStarted(),
		orderProgress("error"),
		orderProgress("error", "/order/confirmation/cc?transactionId=TEST123"),
		receiptResponse(mondayReceipt),
	);
	const { accounts, reviewId, owner, requests } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	await makePurchaseCheckDue(database, reviewId);
	await accounts.disconnect(member, owner.linkId);
	assert.deepEqual(await checkAfterRestart(database), []);
	assert.equal(requests.length, 3);
	await accounts.connect(member, service.login);
	const link = await accounts.currentLink(member);
	assert(link && link.linkId !== owner.linkId);
	const results = await Promise.all([
		checkAfterRestart(database),
		checkAfterRestart(secondDatabase),
	]);
	assert.deepEqual(results.flat(), [{ member, linkId: link.linkId }]);
	assert.equal(requests.length, 5);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "closed");
	assert.equal(
		(await readPurchaseEvidence(database, reviewId)).receipt?.subtotalPence,
		1300,
	);
});

test("signing back in after Feedr access expires resumes Monday’s receipt check immediately without buying the bowl again", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		purchaseStarted(),
		orderProgress("success", "/order/confirmation/cc?transactionId=TEST123"),
		new Response(null, { status: 401 }),
		Response.json({ __type: "NotAuthorizedException" }, { status: 400 }),
		receiptResponse(mondayReceipt),
	);
	const { owner, reviewId, accounts, requests } = service;
	assert.equal(await service.confirmOrderReview(owner, reviewId), "pending");
	const expiredLink = await accounts.currentLink(member);
	assert(expiredLink?.sessionExpired);
	assert.deepEqual(await checkAfterRestart(database), []);
	assert.equal(
		await accounts.connect(member, service.login, expiredLink),
		"connected",
	);
	assert.deepEqual(await checkAfterRestart(database), [owner]);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "ordered");
	const bodies = await Promise.all(requests.map((request) => request.text()));
	assert.equal(bodies.filter((body) => body.includes("mutation ")).length, 1);
	assert.match(bodies.at(-1) ?? "", /query FuelrOrderReceipt/);
});

test("while Monday’s price is missing, an incomplete receipt cannot undo the confirmed bowl or trigger duplicate Home updates", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const missingTotal = { ...mondayReceipt, total: null };
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(missingTotal),
		receiptResponse(missingTotal),
		receiptResponse({ ...mondayReceipt, itemsByVendor: [] }),
		receiptResponse(mondayReceipt),
	);
	const { owner, reviewId, requests } = service;
	assert.equal(
		await service.confirmOrderReview(owner, reviewId),
		"awaiting-price",
	);
	for (let check = 0; check < 2; check++) {
		await makePurchaseCheckDue(database, reviewId);
		assert.deepEqual(await checkAfterRestart(database), []);
		assert.equal(
			await service.confirmOrderReview(owner, reviewId),
			"awaiting-price",
		);
	}
	await makePurchaseCheckDue(database, reviewId);
	assert.deepEqual(await checkAfterRestart(database), [owner]);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "ordered");
	const finalResult = await database
		.selectFrom("review_part")
		.select("next_feedr_purchase_status_check_at")
		.where("review_id", "=", reviewId)
		.executeTakeFirstOrThrow();
	assert.equal(finalResult.next_feedr_purchase_status_check_at, null);
	assert.equal(requests.length, 7);
	for (const request of requests.slice(4))
		assert.match(await request.text(), /query FuelrOrderReceipt/);
});

test("a receipt returned with a different Feedr account can’t settle the user’s order", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		purchaseStarted(),
		orderProgress("success", "/order/confirmation/cc?transactionId=TEST123"),
		Response.json({
			data: {
				me: { id: "another-person", account: alexFeedrUser.account },
				ccOrderByTransaction: mondayReceipt,
			},
		}),
	);
	assert.equal(
		await service.confirmOrderReview(service.owner, service.reviewId),
		"pending",
	);
	assert.equal(
		(await readPurchaseEvidence(database, service.reviewId)).receipt,
		undefined,
	);
});

test("after Feedr refuses the order, only a fresh review can order Monday’s lunch", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		Response.json({
			errors: [{ extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
		}),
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
	assert.equal(service.requests.length, 2);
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
	assert.equal(service.requests.length, 4);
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
	const plan = await restarted.accounts.getMemberPlan(member);
	assert(plan.status === "ready");
	const receipt = lunchDetailsView(plan.data.account, plan.data.days[0]);
	assert.match(
		JSON.stringify(receipt),
		/2 × Chicken bowl.*confirmed 1 of 2.*Still checking.*Contact Feedr/,
	);
	assert.equal(receipt.submit, undefined);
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

test("fuelr keeps both confirmed Waters through incomplete receipts and waits for the bowl without ordering twice", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const twoWaters = {
		...bowlOnReceipt,
		id: 102,
		name: "Water",
		liveMenuItem: { coreLiveItem: { _id: "Water" } },
		options: { items: [] },
		qty: 2,
		price: 2,
	};
	const drinksReceipt = {
		...mondayReceipt,
		subtotal: 2,
		subsidyCreditsUsed: 2,
		itemsByVendor: [{ vendor: { id: "kitchen" }, items: [twoWaters] }],
	};
	const completeReceipt = {
		...mondayReceipt,
		subtotal: 15,
		subsidyCreditsUsed: 15,
		itemsByVendor: [
			{ vendor: { id: "kitchen" }, items: [bowlOnReceipt, twoWaters] },
		],
	};
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(drinksReceipt),
		receiptResponse({
			...drinksReceipt,
			subtotal: 1,
			subsidyCreditsUsed: 1,
			itemsByVendor: [
				{
					vendor: { id: "kitchen" },
					items: [{ ...twoWaters, qty: 1, price: 1 }],
				},
			],
		}),
		receiptResponse(mondayReceipt),
		Response.json({
			data: { me: alexFeedrUser, ccOrderByTransaction: completeReceipt },
			errors: [
				{
					message: "Could not verify the receipt",
					path: ["ccOrderByTransaction"],
				},
			],
		}),
		receiptResponse(completeReceipt),
	);
	const { owner, bowl, confirmOrderReview, requests } = service;
	const lunch = {
		...bowl,
		items: [
			...bowl.items,
			{
				feedrOfferId: "Water",
				feedrItemId: "Water",
				name: "Water",
				unitPricePence: 100,
				quantity: 2,
			},
		],
	} satisfies DraftLunch;
	await saveEditedDraft(database, lunch);
	const reviewId = await service.openOrderReview(owner, service.account, lunch);
	assert(reviewId);
	assert.equal(await confirmOrderReview(owner, reviewId), "pending");
	const acceptedDrinks = await readPurchaseEvidence(database, reviewId);
	assert.partialDeepStrictEqual(acceptedDrinks.receipt?.acceptedItems, [
		{ reviewItemIndex: 1, quantity: 2, costPence: 200 },
	]);
	for (const reply of [
		"one Water",
		"bowl alone",
		"full receipt with an error",
	]) {
		await makePurchaseCheckDue(database, reviewId);
		assert.deepEqual(await checkAfterRestart(database), [], reply);
		assert.equal(await confirmOrderReview(owner, reviewId), "pending", reply);
		assert.deepEqual(
			await readPurchaseEvidence(database, reviewId),
			acceptedDrinks,
			reply,
		);
	}
	await makePurchaseCheckDue(database, reviewId);
	assert.deepEqual(await checkAfterRestart(database), [owner]);
	assert.equal(await confirmOrderReview(owner, reviewId), "ordered");
	const bodies = await Promise.all(requests.map((request) => request.text()));
	assert.equal(bodies.filter((body) => body.includes("mutation ")).length, 1);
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
		const purchaseReply = Promise.withResolvers<Response>();
		const laptop = await openMondayReview(
			testContext,
			database,
			firstCheck.promise,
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
		await testContext.waitFor(() => assert.equal(requests.length, 1));
		firstCheck.resolve(feedrAccountResponse(accountWithLunches));
		await testContext.waitFor(() => assert.equal(requests.length, 2));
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
		assert.equal(requests.length, 2);

		const tuesdayReview = await restarted.openOrderReview(owner, account, wrap);
		assert(tuesdayReview);
		assert.equal(
			await restarted.confirmOrderReview(owner, tuesdayReview),
			"ordered",
		);
		assert.equal(requests.length, 6);
		assert.partialDeepStrictEqual(
			await Promise.all(requests.map((request) => request.json())),
			[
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
				{ operationName: "FuelrFindOrder" },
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

test("a new calorie figure on a second device updates the draft without blocking the same £13 order on the first device", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, bowl } = kitchenMenu();
	bowl.liveMenuItem.macros_kcal = 425;
	const updatedLunches = {
		...accountWithLunches,
		upcomingCcMenus: [lunchOnDate("2026-12-21", kitchen), tuesday],
	} satisfies FeedrAccountData;
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(updatedLunches),
		feedrAccountResponse(updatedLunches),
		...receiptResponses(),
	);
	const refreshed = await service.accounts.getMemberPlan(member);
	assert(refreshed.status === "ready");
	const monday = refreshed.data.days[0];
	assert(monday?.status === "draft");
	assert.match(JSON.stringify(lunchNutritionView(monday)), /425 kcal/);
	assert.equal(
		await service.confirmOrderReview(service.owner, service.reviewId),
		"ordered",
	);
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
	assert.equal(await service.confirmOrderReview(owner, reviewId), "not-sent");
	assert.equal(await service.confirmOrderReview(owner, reviewId), "not-sent");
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
>[number]["status"];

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
		const { owner, reviewId, confirmOrderReview, requests } =
			await openMondayReview(
				testContext,
				database,
				feedrAccountResponse(currentLunch.account),
			);
		assert.equal(await confirmOrderReview(owner, reviewId), reason);
		assert.equal(await confirmOrderReview(owner, reviewId), "closed");
		for (const request of requests)
			assert.doesNotMatch(await request.text(), /\bmutation\b/);
	});
}

testRejectedOrder(
	"Feedr now shows a non-empty personal wallet",
	"personal-credit",
	({ account }) => {
		account.wallet = { balance: 1 };
	},
);
testRejectedOrder(
	"Feedr no longer reports the personal wallet balance",
	"credit-settings",
	({ account }) => {
		account.wallet = null;
	},
);
testRejectedOrder(
	"Feedr reports an unlimited allowance",
	"credit-settings",
	({ account }) => {
		account.subsidySettings = { unlimitedSubsidy: true };
	},
);
testRejectedOrder(
	"a second vendor joins Monday’s delivery",
	"multiple-menus",
	({ menu, kitchen }) => {
		menu.timeslots = lunchOnDate(
			"2026-12-21",
			kitchen,
			parkDeli,
		).lunch.timeslots;
	},
);
testRejectedOrder(
	"the vendor starts asking how many portions of each base to add",
	"option-quantities",
	({ bases }) => {
		bases.optionType = "numbers";
	},
);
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
	"the complete menu no longer lists the Chicken bowl",
	"review-changed",
	({ delivery, salad }) => {
		const menu = delivery.vendorMenus?.[0];
		assert(menu);
		menu.main = categoryPage([salad]);
	},
);

testRejectedOrder(
	"Feedr omits the entire list of mains",
	"unavailable",
	({ delivery }) => {
		const menu = delivery.vendorMenus?.[0];
		assert(menu);
		delete menu.main;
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

const defaultOfficeDays = [1, 2, 3, 4, 5];

test("Skipping Monday stops an order still being checked and restoring the same bowl requires a fresh review", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedCheck = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		delayedCheck.promise,
		feedrAccountResponse(accountWithLunches),
		feedrAccountResponse(accountWithLunches),
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(),
	);
	const { owner, account, reviewId, bowl } = service;
	const inProgress = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(service.requests.length, 1));
	const phone = await startOrderService(database);
	const monday = { officeId: account.officeId, date: bowl.date.toString() };
	const skipped = await phone.accounts.saveLunchSettings(member, owner.linkId, {
		...monday,
		previousSchedule: "regular",
	});
	assert(skipped.status === "ready");
	assert.equal(skipped.data.days[0]?.schedule, "skipped");
	assert.equal(await phone.openOrderReview(owner, account, bowl), undefined);
	const restored = await phone.accounts.saveLunchSettings(
		member,
		owner.linkId,
		{
			...monday,
			previousSchedule: "skipped",
		},
	);
	assert(restored.status === "ready");
	assert.deepEqual(restored.data.days[0], bowl);
	delayedCheck.resolve(feedrAccountResponse(accountWithLunches));
	assert.equal(await inProgress, "closed");
	assert.equal(await service.confirmOrderReview(owner, reviewId), "closed");
	assert.equal(service.requests.length, 3);
	const freshReview = await service.openOrderReview(owner, account, bowl);
	assert(freshReview);
	assert.equal(await service.confirmOrderReview(owner, freshReview), "ordered");
});

test("Removing Monday from office days closes Monday’s review even if the menu disappeared, and leaves Tuesday’s review valid", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse({
			...accountWithLunches,
			upcomingCcMenus: [
				{ date: monday.date, lunch: { menuIsPublished: false } },
				tuesday,
			],
		}),
		...Array.from({ length: 3 }, () =>
			feedrAccountResponse(accountWithLunches),
		),
		...receiptResponses(tuesdayReceipt),
	);
	const { owner, account, reviewId, wrap, accounts } = service;
	const tuesdayReview = await service.openOrderReview(owner, account, wrap);
	assert(tuesdayReview);
	const missingMenu = await accounts.getMemberPlan(member);
	assert(missingMenu.status === "ready");
	assert.equal(missingMenu.data.days[0]?.status, "waiting-for-menu");
	const onlyTuesday = await accounts.saveLunchSettings(member, owner.linkId, {
		previousOfficeDays: defaultOfficeDays,
		officeDays: [2],
	});
	assert(onlyTuesday.status === "ready");
	assert.equal(onlyTuesday.data.days[0]?.schedule, "off-schedule");
	assert.deepEqual(onlyTuesday.data.days[1], wrap);
	const bothDays = await accounts.saveLunchSettings(member, owner.linkId, {
		previousOfficeDays: [2],
		officeDays: [1, 2],
	});
	assert(bothDays.status === "ready");
	assert.deepEqual(bothDays.data.days[0], service.bowl);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "closed");
	assert.equal(
		await service.confirmOrderReview(owner, tuesdayReview),
		"ordered",
	);
});

test("Removing an office day while Feedr processes the purchase keeps the order visible and blocks a second purchase", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedPurchase = Promise.withResolvers<Response>();
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		delayedPurchase.promise,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses().slice(1),
	);
	const { owner, reviewId } = service;
	const confirmation = service.confirmOrderReview(owner, reviewId);
	await testContext.waitFor(() => assert.equal(service.requests.length, 2));
	const phone = await startOrderService(database);
	const updated = await phone.accounts.saveLunchSettings(member, owner.linkId, {
		previousOfficeDays: defaultOfficeDays,
		officeDays: [2],
	});
	assert(updated.status === "ready");
	assert.partialDeepStrictEqual(updated.data.days[0], {
		status: "purchase",
		purchaseStatus: "pending",
	});
	assert.equal(await phone.confirmOrderReview(owner, reviewId), "pending");
	delayedPurchase.resolve(purchaseStarted());
	assert.equal(await confirmation, "ordered");
	assert.equal(service.requests.length, 5);
});

test("After a website cancellation, Plan this day allows a new purchase but never reopens an old review", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const mondayOrder = {
		...accountWithLunches,
		ccOrders: {
			pageInfo: { offset: 0, count: 1, hasMore: false },
			orders: [
				{
					date: monday.date,
					meal: "lunch",
					items: [
						{
							...orderedChickenBowl,
							price: 13,
							options: { items: orderedChickenBowl.options.items.slice(0, 1) },
							ccSupplierOrder: {
								arrivalTime: "2026-12-21T12:30:00Z",
								arrivalTimeEnd: "2026-12-21T13:00:00Z",
							},
						},
					],
				},
			],
		},
	} satisfies FeedrAccountData;
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(),
		feedrAccountResponse(mondayOrder),
		...Array.from({ length: 5 }, () =>
			feedrAccountResponse(accountWithLunches),
		),
		...receiptResponses({ ...mondayReceipt, reference: "NEW123" }),
	);
	const { owner, reviewId, account, accounts, bowl } = service;
	const olderReview = await service.openOrderReview(owner, account, bowl);
	assert(olderReview);
	assert.equal(await service.confirmOrderReview(owner, reviewId), "ordered");
	const ordered = await accounts.getMemberPlan(member);
	assert(
		ordered.status === "ready" && ordered.data.days[0]?.status === "ordered",
	);
	const cancelled = await accounts.getMemberPlan(member);
	assert(
		cancelled.status === "ready" &&
			cancelled.data.days[0]?.status === "cancelled",
	);
	for (const [previousOfficeDays, officeDays] of [
		[defaultOfficeDays, [2]],
		[[2], defaultOfficeDays],
	] as const) {
		const saved = await accounts.saveLunchSettings(member, owner.linkId, {
			previousOfficeDays,
			officeDays,
		});
		assert(
			saved.status === "ready" && saved.data.days[0]?.status === "cancelled",
		);
	}
	const replacement = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId: account.officeId,
		date: bowl.date.toString(),
		previousSchedule: "cancelled",
	});
	assert(replacement.status === "ready");
	const [newBowl] = replacement.data.days;
	assert(newBowl?.status === "draft");
	assert.equal(await service.confirmOrderReview(owner, olderReview), "closed");
	const freshReview = await service.openOrderReview(owner, account, newBowl);
	assert(freshReview);
	assert.equal(await service.confirmOrderReview(owner, freshReview), "ordered");
});

test("Saving office days preserves individual skips, extra lunches, and the nutrition goal for a skipped date", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, deli } = menusWithNutrition();
	const calendar = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", kitchen, deli),
			lunchOnDate("2026-12-22", kitchen, deli),
			lunchOnDate("2026-12-28", kitchen, deli),
		],
	} satisfies FeedrAccountData;
	const { accounts, owner, account } = await openMondayReview(
		testContext,
		database,
		...Array.from({ length: 6 }, () => feedrAccountResponse(calendar)),
	);
	const officeId = account.officeId;
	const date = "2026-12-21";
	const goal = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId,
		previousDefaults: [],
		byDate: new Map([
			[
				date,
				{ previousGoals: null, goals: [{ nutrient: "protein", target: 40 }] },
			],
		]),
	});
	assert(goal.status === "ready");
	const salad = goal.data.days[0];
	assert(salad?.status === "draft" && salad.items[0]?.name === "Lentil salad");
	const skip = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId,
		date,
		previousSchedule: "regular",
	});
	assert(skip.status === "ready");
	assert.equal(skip.data.days[0]?.schedule, "skipped");
	assert.equal(skip.data.days[2]?.status, "draft");
	await accounts.saveLunchSettings(member, owner.linkId, {
		previousOfficeDays: defaultOfficeDays,
		officeDays: [1],
	});
	const extra = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId,
		date: "2026-12-22",
		previousSchedule: "off-schedule",
	});
	assert(extra.status === "ready" && extra.data.days[1]?.status === "draft");
	const withWednesday = await accounts.saveLunchSettings(member, owner.linkId, {
		previousOfficeDays: [1],
		officeDays: [1, 3],
	});
	assert(withWednesday.status === "ready");
	assert.deepEqual(
		withWednesday.data.days.map((day) => day.schedule),
		["skipped", "extra", "regular"],
	);
	const restored = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId,
		date,
		previousSchedule: "skipped",
	});
	assert(restored.status === "ready");
	assert.deepEqual(restored.data.days[0], salad);
});

test("saving, overriding, and clearing protein goals replans only lunches that follow those goals, even after a restart", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, deli } = menusWithNutrition();
	const bothMenus = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", kitchen, deli),
			lunchOnDate("2026-12-22", kitchen, deli),
		],
	} satisfies FeedrAccountData;
	const { owner, account } = await openMondayReview(
		testContext,
		database,
		...Array.from({ length: 8 }, () => feedrAccountResponse(bothMenus)),
	);
	const defaults = [
		{ nutrient: "protein", target: 45 },
	] satisfies NutritionGoal[];
	const justMonday = [
		{ nutrient: "protein", target: 40 },
	] satisfies NutritionGoal[];
	const monday = "2026-12-21";
	const officeId = account.officeId;
	function changeMondayGoals(
		previousDefaults: readonly NutritionGoal[],
		previousGoals: readonly NutritionGoal[] | null,
		goals: readonly NutritionGoal[] | null,
	) {
		return {
			officeId,
			previousDefaults,
			byDate: new Map([[monday, { previousGoals, goals }]]),
		} satisfies NutritionGoalChanges;
	}

	async function checkDrafts(
		change: NutritionGoalChanges,
		expectedMains: string[],
	) {
		const { accounts } = await startOrderService(database);
		const result = await accounts.saveLunchSettings(
			member,
			owner.linkId,
			change,
		);
		assert.equal(result.status, "ready");
		assert.deepEqual(
			result.data.days.map((day) => {
				assert.equal(day.status, "draft");
				return day.items[0]?.name;
			}),
			expectedMains,
		);
		return result.data;
	}

	const wrap = "Chicken wrap";
	const salad = "Lentil salad";
	const bowl = "Chicken bowl";
	await checkDrafts(
		{ officeId, previousDefaults: [], defaults, byDate: new Map() },
		[wrap, wrap],
	);
	await checkDrafts(changeMondayGoals(defaults, null, justMonday), [
		salad,
		wrap,
	]);
	await checkDrafts(changeMondayGoals(defaults, justMonday, null), [
		wrap,
		wrap,
	]);
	await checkDrafts(changeMondayGoals(defaults, null, []), [bowl, wrap]);
	await checkDrafts(
		{
			officeId,
			previousDefaults: defaults,
			defaults: justMonday,
			byDate: new Map(),
		},
		[bowl, salad],
	);
	const { accounts } = await startOrderService(database);
	const refreshed = await accounts.getMemberPlan(member);
	assert.equal(refreshed.status, "ready");
	assert.deepEqual(refreshed.data.defaultNutritionGoals, justMonday);
	assert.deepEqual(
		refreshed.data.days.map((day) => day.nutritionGoals),
		[[], justMonday],
	);
	await checkDrafts(changeMondayGoals(justMonday, [], null), [salad, salad]);
	await checkDrafts(
		{ officeId, previousDefaults: justMonday, defaults: [], byDate: new Map() },
		[bowl, bowl],
	);
});

test("if the iPhone changes Monday’s lunch, the Mac cannot overwrite the new goals or place the old order", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen } = menusWithNutrition();
	const mondayMenu = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", kitchen)],
	};
	const service = await openMondayReview(
		testContext,
		database,
		...Array.from({ length: 4 }, () => feedrAccountResponse(mondayMenu)),
	);
	const { accounts, owner, reviewId } = service;
	const phone = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId: alexFeedrUser.accountLocation.id,
		previousDefaults: [],
		byDate: new Map(),
		defaults: [{ nutrient: "protein", target: 49 }],
	});
	assert.equal(phone.status, "ready");
	const mac = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId: alexFeedrUser.accountLocation.id,
		previousDefaults: [],
		byDate: new Map(),
		defaults: [{ nutrient: "calories", target: 600 }],
	});
	assert.equal(mac.status, "stale");
	assert.equal(
		await service.confirmOrderReview(owner, reviewId),
		"review-changed",
	);
	const current = await accounts.getMemberPlan(member);
	assert.equal(current.status, "ready");
	assert.deepEqual(current.data.defaultNutritionGoals, [
		{ nutrient: "protein", target: 49 },
	]);
	const day = current.data.days[0];
	assert(day?.status === "draft");
	assert.deepEqual(
		day.items.map((item) => item.name),
		["Lentil salad", "Orange slaw", "Peas", "Orange juice"],
	);
	for (const request of service.requests)
		assert.doesNotMatch(await request.text(), /\bmutation\b/);
});

function menuWithPeasAndFeta() {
	const { kitchen } = menusWithNutrition();
	const peas = kitchen.side.items[1];
	const juice = kitchen.drink.items[0];
	assert(peas && juice);
	peas.liveVariation.priceCustomerFacing = 150;
	peas.liveMenuItem.macros_protein = 5;
	peas.liveMenuItem.options = [
		{
			_id: "toppings",
			name: "Add-ons",
			minQty: 0,
			maxQty: 1,
			optionType: "ticks",
			qtyPerPerson: null,
			items: [
				{
					_id: "extra-feta",
					price: 50,
					item: {
						_id: "feta",
						name: "Feta",
						isActive: true,
						allergens: ["milk"],
						dietaries: [],
						macros_protein: 1,
					},
				},
			],
		},
	];
	const topping = peas.liveMenuItem.options[0]?.items[0];
	assert(topping);
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", kitchen)],
	} satisfies FeedrAccountData;
	return { peas, juice, topping, user };
}

async function reviewSaladWithSidesAndDrink(
	testContext: TestContext,
	database: Kysely<Database>,
	...responses: Response[]
) {
	const service = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(menuWithPeasAndFeta().user),
		...responses,
	);
	const { accounts, owner } = service;
	const plan = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId: alexFeedrUser.accountLocation.id,
		previousDefaults: [],
		byDate: new Map(),
		defaults: [{ nutrient: "protein", target: 49 }],
	});
	assert.equal(plan.status, "ready");
	const lunch = plan.data.days[0];
	assert(lunch?.status === "draft");
	assert.deepEqual(
		lunch.items.flatMap((item) => [
			item.name,
			...(item.options ?? []).map((option) => option.name),
		]),
		["Lentil salad", "Orange slaw", "Peas", "Feta", "Orange juice"],
	);
	const reviewId = await service.openOrderReview(
		owner,
		plan.data.account,
		lunch,
	);
	assert(reviewId);
	return { ...service, reviewId };
}

test("fuelr places the reviewed salad, two sides, a topping on the Peas, and one drink for exactly £18", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const receipt = {
		...mondayReceipt,
		subtotal: 18,
		subsidyCreditsUsed: 18,
		itemsByVendor: [
			{
				vendor: { id: "kitchen" },
				items: ["Lentil salad", "Orange slaw", "Peas", "Orange juice"].map(
					(name, index) => ({
						...bowlOnReceipt,
						name,
						id: index + 1,
						price: [11, 3, 2, 2][index] ?? 0,
						liveMenuItem: { coreLiveItem: { _id: name } },
						options: {
							items:
								name === "Peas"
									? [
											{
												...riceOnReceipt,
												name: "Feta",
												unitPrice: 0.5,
												liveMenuItem: { _id: "feta" },
											},
										]
									: [],
						},
					}),
				),
			},
		],
	};
	const service = await reviewSaladWithSidesAndDrink(
		testContext,
		database,
		feedrAccountResponse(menuWithPeasAndFeta().user),
		...receiptResponses(receipt),
	);
	assert.equal(
		await service.confirmOrderReview(service.owner, service.reviewId),
		"ordered",
	);
	const purchase = service.requests[2];
	assert(purchase);
	assert.partialDeepStrictEqual(await purchase.json(), {
		variables: {
			input: {
				items: [
					{ coreId: "Lentil salad", quantity: 1, options: [] },
					{ coreId: "Orange slaw", quantity: 1, options: [] },
					{
						coreId: "Peas",
						quantity: 1,
						options: [
							{
								optionCategoryId: "toppings",
								optionItemId: "extra-feta",
								quantity: 1,
							},
						],
					},
					{ coreId: "Orange juice", quantity: 1, options: [] },
				],
			},
		},
	});
});

for (const { change, update, expected } of [
	{
		change: "the drink sells out",
		update: ({ juice }) => {
			juice.quantityRemaining = 0;
		},
		expected: "review-changed",
	},
	{
		change: "the price of the topping goes up",
		update: ({ topping }) => {
			topping.price = 60;
		},
		expected: "price-changed",
	},
	{
		change: "the vendor removes the topping",
		update: ({ peas }) => {
			peas.liveMenuItem.options = [];
		},
		expected: "review-changed",
	},
	{
		change: "the vendor requires a custom quantity for the side",
		update: ({ peas }) => {
			const group = peas.liveMenuItem.options?.[0];
			assert(group);
			group.qtyPerPerson = 2;
		},
		expected: "option-quantities",
	},
] satisfies {
	change: string;
	update: (menu: ReturnType<typeof menuWithPeasAndFeta>) => void;
	expected: ConfirmationResult;
}[]) {
	test(`fuelr stops the £18 salad order before checkout when ${change}`, async (testContext) => {
		await using database = await openDatabase(
			await createTestDatabase(testContext),
		);
		const menu = menuWithPeasAndFeta();
		update(menu);
		const service = await reviewSaladWithSidesAndDrink(
			testContext,
			database,
			feedrAccountResponse(menu.user),
		);
		assert.equal(
			await service.confirmOrderReview(service.owner, service.reviewId),
			expected,
		);
		for (const request of service.requests)
			assert.doesNotMatch(await request.text(), /\bmutation\b/);
	});
}

test("A goal saved before Monday’s menu appears applies when it opens and leaves Wednesday’s placed order alone", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, deli } = menusWithNutrition();
	const publishedMonday = lunchOnDate("2026-12-21", kitchen, deli);
	const wednesday = lunchOnDate("2026-12-23", kitchen);
	const upcoming = {
		...alexFeedrUser,
		ccOrders: wednesdayOrders(orderedWater),
		upcomingCcMenus: [publishedMonday, tuesday, wednesday],
	} satisfies FeedrAccountData;
	const beforePublication = {
		...upcoming,
		upcomingCcMenus: [
			{
				...publishedMonday,
				lunch: { ...publishedMonday.lunch, menuIsPublished: false },
			},
			tuesday,
			wednesday,
		],
	} satisfies FeedrAccountData;
	const { accounts, owner } = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(beforePublication),
		feedrAccountResponse(upcoming),
	);
	const saved = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId: upcoming.accountLocation.id,
		previousDefaults: [],
		byDate: new Map([
			[
				"2026-12-21",
				{ previousGoals: null, goals: [{ nutrient: "protein", target: 45 }] },
			],
		]),
	});
	assert.equal(saved.status, "ready");
	const [waiting, , ordered] = saved.data.days;
	assert.equal(waiting?.status, "waiting-for-menu");
	assert(saved.data.changedDraftDates?.has("2026-12-21"));
	assert(ordered?.status === "ordered");
	const refreshed = await accounts.getMemberPlan(member);
	assert.equal(refreshed.status, "ready");
	const [draft, , unchanged] = refreshed.data.days;
	assert(draft?.status === "draft");
	assert.equal(draft.items[0]?.name, "Chicken wrap");
	assert(unchanged?.status === "ordered");
	assert.deepEqual(unchanged.items, ordered.items);
	assert.equal(unchanged.creditPence, ordered.creditPence);
	assert.deepEqual(unchanged.nutritionGoals, []);
});

test("When Feedr is unavailable, fuelr leaves the previous goals and draft in place until the user saves again", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, deli } = menusWithNutrition();
	const available = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", kitchen, deli)],
	};
	const { accounts, owner } = await openMondayReview(
		testContext,
		database,
		new Response(null, { status: 503 }),
		feedrAccountResponse(available),
		feedrAccountResponse(available),
	);
	const change = {
		officeId: alexFeedrUser.accountLocation.id,
		previousDefaults: [],
		byDate: new Map(),
		defaults: [{ nutrient: "protein", target: 45 }],
	} satisfies NutritionGoalChanges;
	const failed = await accounts.saveLunchSettings(member, owner.linkId, change);
	assert.equal(failed.status, "unavailable");
	const unchanged = await accounts.getMemberPlan(member);
	assert.equal(unchanged.status, "ready");
	assert.deepEqual(unchanged.data.defaultNutritionGoals, []);
	const [bowl] = unchanged.data.days;
	assert(bowl?.status === "draft");
	assert.equal(bowl.items[0]?.name, "Chicken bowl");
	const retry = await accounts.saveLunchSettings(member, owner.linkId, change);
	assert.equal(retry.status, "ready");
	assert.deepEqual(retry.data.defaultNutritionGoals, change.defaults);
	const [wrap] = retry.data.days;
	assert(wrap?.status === "draft");
	assert.equal(wrap.items[0]?.name, "Chicken wrap");
});

test("if Monday’s menu is missing when the user removes the last goal, the next refresh picks the first suitable main", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, deli } = menusWithNutrition();
	const menus = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", kitchen, deli)],
	} satisfies FeedrAccountData;
	const { accounts, owner } = await openMondayReview(
		testContext,
		database,
		feedrAccountResponse(menus),
		feedrAccountResponse({ ...menus, upcomingCcMenus: [] }),
		feedrAccountResponse(menus),
	);
	const proteinTarget = [
		{ nutrient: "protein", target: 45 },
	] satisfies NutritionGoal[];
	const withGoals = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId: alexFeedrUser.accountLocation.id,
		previousDefaults: [],
		byDate: new Map(),
		defaults: proteinTarget,
	});
	assert.equal(withGoals.status, "ready");
	const [wrap] = withGoals.data.days;
	assert(wrap?.status === "draft");
	assert.equal(wrap.items[0]?.name, "Chicken wrap");
	const cleared = await accounts.saveLunchSettings(member, owner.linkId, {
		officeId: alexFeedrUser.accountLocation.id,
		previousDefaults: proteinTarget,
		byDate: new Map(),
		defaults: [],
	});
	assert.equal(cleared.status, "ready");
	assert(cleared.data.hasFailedChecks);
	const refreshed = await accounts.getMemberPlan(member);
	assert.equal(refreshed.status, "ready");
	assert.deepEqual(refreshed.data.defaultNutritionGoals, []);
	const [bowl] = refreshed.data.days;
	assert(bowl?.status === "draft");
	assert.equal(bowl.items[0]?.name, "Chicken bowl");
});

test("If the iPhone saves Tuesday’s goals first, the Mac cannot save any part of its changes to Monday, Tuesday, and the default goals", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, deli } = menusWithNutrition();
	const monday = "2026-12-21";
	const tuesday = "2026-12-22";
	const bothMenus = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate(monday, kitchen, deli),
			lunchOnDate(tuesday, kitchen, deli),
		],
	} satisfies FeedrAccountData;
	const { account, accounts, owner } = await openMondayReview(
		testContext,
		database,
		...Array.from({ length: 5 }, () => feedrAccountResponse(bothMenus)),
	);
	const target45 = [
		{ nutrient: "protein", target: 45 },
	] satisfies NutritionGoal[];
	const target40 = [
		{ nutrient: "protein", target: 40 },
	] satisfies NutritionGoal[];
	const initialGoals = { officeId: account.officeId, previousDefaults: [] };
	const phone = await accounts.saveLunchSettings(member, owner.linkId, {
		...initialGoals,
		byDate: new Map([[tuesday, { previousGoals: null, goals: target45 }]]),
	});
	assert.equal(phone.status, "ready");
	const mac = await accounts.saveLunchSettings(member, owner.linkId, {
		...initialGoals,
		defaults: target45,
		byDate: new Map([
			[monday, { previousGoals: null, goals: target40 }],
			[tuesday, { previousGoals: null, goals: target40 }],
		]),
	});
	assert.equal(mac.status, "stale");
	const current = await accounts.getMemberPlan(member);
	assert.equal(current.status, "ready");
	assert.deepEqual(current.data.defaultNutritionGoals, []);
	assert.deepEqual(
		current.data.days.map((day) => day.nutritionGoals),
		[[], target45],
	);

	// Tuesday’s change on the phone doesn’t conflict with a separate edit to Monday.
	const mondayOnly = await accounts.saveLunchSettings(member, owner.linkId, {
		...initialGoals,
		byDate: new Map([[monday, { previousGoals: null, goals: target40 }]]),
	});
	assert.equal(mondayOnly.status, "ready");
	assert.deepEqual(mondayOnly.data.changedDraftDates, new Set([monday]));
	assert.deepEqual(
		mondayOnly.data.days.map((day) => day.nutritionGoals),
		[target40, target45],
	);

	const useDefaults = await accounts.saveLunchSettings(member, owner.linkId, {
		...initialGoals,
		defaults: target45,
		byDate: new Map([
			[monday, { previousGoals: target40, goals: null }],
			[tuesday, { previousGoals: target45, goals: null }],
		]),
	});
	assert.equal(useDefaults.status, "ready");
	assert.deepEqual(
		useDefaults.data.days.map((day) => day.nutritionGoals),
		[target45, target45],
	);
	assert.deepEqual(
		useDefaults.data.days.map((day) => day.hasOwnGoals),
		[false, false],
	);
	assert.deepEqual(useDefaults.data.changedDraftDates, new Set([monday]));
});

test("Restoring Monday’s defaults requires the user to see a new protein target saved on another device", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const { kitchen, deli } = menusWithNutrition();
	const monday = "2026-12-21";
	const menu = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate(monday, kitchen, deli)],
	} satisfies FeedrAccountData;
	const { accounts, account, owner } = await openMondayReview(
		testContext,
		database,
		...Array.from({ length: 4 }, () => feedrAccountResponse(menu)),
	);
	const target40 = [
		{ nutrient: "protein", target: 40 },
	] satisfies NutritionGoal[];
	const target45 = [
		{ nutrient: "protein", target: 45 },
	] satisfies NutritionGoal[];
	const original = { officeId: account.officeId, previousDefaults: [] };
	const mondayOnly = await accounts.saveLunchSettings(member, owner.linkId, {
		...original,
		byDate: new Map([[monday, { previousGoals: null, goals: target40 }]]),
	});
	assert.equal(mondayOnly.status, "ready");
	const changedDefaults = await accounts.saveLunchSettings(
		member,
		owner.linkId,
		{
			...original,
			defaults: target45,
			byDate: new Map(),
		},
	);
	assert.equal(changedDefaults.status, "ready");
	assert.deepEqual(changedDefaults.data.changedDraftDates, new Set());

	const restoreMonday = await accounts.saveLunchSettings(member, owner.linkId, {
		...original,
		byDate: new Map([[monday, { previousGoals: target40, goals: null }]]),
	});
	assert.equal(restoreMonday.status, "stale");
	const current = await accounts.getMemberPlan(member);
	assert.equal(current.status, "ready");
	assert.deepEqual(current.data.defaultNutritionGoals, target45);
	assert.deepEqual(current.data.days[0]?.nutritionGoals, target40);
});

async function reviewMondayAndTuesday(
	testContext: TestContext,
	database: Kysely<Database>,
	...responses: (Response | Promise<Response>)[]
) {
	const service = await openMondayReview(testContext, database, ...responses);
	const { owner, account, bowl, wrap } = service;
	const groupId = await service.openOrderReview(owner, account, bowl, wrap);
	assert(groupId);
	return { ...service, groupId };
}

test("One confirmation orders both lunches once and keeps each receipt with the right date", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const finalCheck = Promise.withResolvers<Response>();
	const service = await reviewMondayAndTuesday(
		testContext,
		database,
		finalCheck.promise,
		...receiptResponses(),
		...receiptResponses(tuesdayReceipt),
	);
	const { owner, groupId, requests, account, bowl, wrap } = service;
	assert.equal(
		await service.openOrderReview(owner, account, bowl, bowl),
		undefined,
	);
	assert.equal(
		await service.openOrderReview(owner, account, bowl, {
			...wrap,
			checkoutProblem: "multiple-menus",
		}),
		undefined,
	);
	const confirmation = service.confirmOrders(owner, groupId);
	await testContext.waitFor(() => assert.equal(requests.length, 1));
	const phone = await startOrderService(database);
	assert.deepEqual(await phone.confirmOrders(owner, groupId), [
		{ date: "2026-12-21", status: "pending" },
		{ date: "2026-12-22", status: "pending" },
	]);
	assert.equal(
		await phone.confirmOrderReview(owner, service.reviewId),
		"pending",
	);
	finalCheck.resolve(feedrAccountResponse(accountWithLunches));
	const results = [
		{ date: "2026-12-21", status: "ordered" },
		{ date: "2026-12-22", status: "ordered" },
	];
	assert.deepEqual(await confirmation, results);
	assert.deepEqual(await phone.confirmOrders(owner, groupId), results);
	const parts = await database
		.selectFrom("review_part")
		.select(["confirmed_at", "feedr_purchase_evidence"])
		.orderBy("delivery_date")
		.execute();
	assert.equal(parts.length, 2);
	assert(parts[0]?.confirmed_at);
	assert.deepEqual(parts[0].confirmed_at, parts[1]?.confirmed_at);
	assert.deepEqual(
		parts.map((part) => part.feedr_purchase_evidence?.transactionId),
		["TEST123", "TEST456"],
	);
	assert.equal(requests.length, 7);
	assert.partialDeepStrictEqual(
		await Promise.all(requests.map((request) => request.json())),
		[
			{ operationName: "FuelrLunchPlan" },
			{
				operationName: "FuelrPlaceOrder",
				variables: { input: { date: monday.date } },
			},
			{ operationName: "FuelrFindOrder" },
			{ operationName: "FuelrOrderReceipt" },
			{
				operationName: "FuelrPlaceOrder",
				variables: { input: { date: tuesday.date } },
			},
			{ operationName: "FuelrFindOrder" },
			{ operationName: "FuelrOrderReceipt" },
		],
	);
});

test("When another device is already ordering Monday, confirming both dates buys only Tuesday", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedPurchase = Promise.withResolvers<Response>();
	const service = await reviewMondayAndTuesday(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		delayedPurchase.promise,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(tuesdayReceipt),
	);
	const { owner, groupId, requests } = service;
	const phone = await startOrderService(database);
	const mondayConfirmation = phone.confirmOrderReview(owner, service.reviewId);
	await testContext.waitFor(() => assert.equal(requests.length, 2));
	try {
		assert.deepEqual(await service.confirmOrders(owner, groupId), [
			{ date: "2026-12-21", status: "pending" },
			{ date: "2026-12-22", status: "ordered" },
		]);
	} finally {
		delayedPurchase.reject(new Error("Feedr did not reply"));
	}
	assert.equal(await mondayConfirmation, "pending");
	assert.equal(requests.length, 6);
	assert.partialDeepStrictEqual(await requests[3]?.json(), {
		variables: { input: { date: tuesday.date } },
	});
});

test("Skipping Monday and adding it back invalidates only Monday in a review that also includes Tuesday", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await reviewMondayAndTuesday(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		feedrAccountResponse(accountWithLunches),
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(tuesdayReceipt),
	);
	const { owner, groupId, account, requests } = service;
	for (const previousSchedule of ["regular", "skipped"] as const) {
		const plan = await service.accounts.saveLunchSettings(
			member,
			owner.linkId,
			{
				previousSchedule,
				date: "2026-12-21",
				officeId: account.officeId,
			},
		);
		assert.equal(plan.status, "ready");
	}
	assert.deepEqual(await service.confirmOrders(owner, groupId), [
		{ date: "2026-12-22", status: "ordered" },
	]);
	assert.equal(requests.length, 6);
	assert.partialDeepStrictEqual(await requests[3]?.json(), {
		variables: { input: { date: tuesday.date } },
	});
});

test("If Feedr refuses Tuesday, Monday stays ordered and only a new Tuesday review can try again", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await reviewMondayAndTuesday(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(),
		Response.json({
			errors: [{ extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
		}),
		feedrAccountResponse(accountWithLunches),
		...receiptResponses(tuesdayReceipt),
	);
	const { owner, groupId, account, wrap, requests } = service;
	const results = [
		{ date: "2026-12-21", status: "ordered" },
		{ date: "2026-12-22", status: "refused" },
	];
	assert.deepEqual(await service.confirmOrders(owner, groupId), results);
	assert.deepEqual(await service.confirmOrders(owner, groupId), results);
	assert.equal(requests.length, 5);
	const newReview = await service.openOrderReview(owner, account, wrap);
	assert(newReview);
	assert.equal(await service.confirmOrderReview(owner, newReview), "ordered");
	assert.equal(requests.length, 9);
	assert.partialDeepStrictEqual(await requests[6]?.json(), {
		variables: { input: { date: tuesday.date } },
	});
});

test("After a restart, fuelr checks the missing receipt for Monday and never resends Tuesday’s confirmed order", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const service = await reviewMondayAndTuesday(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		purchaseStarted(),
		orderProgress("pending"),
		...receiptResponses(tuesdayReceipt),
		orderProgress("success", "/order/confirmation/cc?transactionId=TEST123"),
		receiptResponse(mondayReceipt),
	);
	const { owner, groupId, requests } = service;
	assert.deepEqual(await service.confirmOrders(owner, groupId), [
		{ date: "2026-12-21", status: "pending" },
		{ date: "2026-12-22", status: "ordered" },
	]);
	await makePurchaseCheckDue(database, groupId);
	assert.deepEqual(await checkAfterRestart(database), [owner]);
	assert.deepEqual(await service.confirmOrders(owner, groupId), [
		{ date: "2026-12-21", status: "ordered" },
		{ date: "2026-12-22", status: "ordered" },
	]);
	assert.equal(requests.length, 8);
	assert.partialDeepStrictEqual(await requests[6]?.json(), {
		operationName: "FuelrFindOrder",
	});
	assert.partialDeepStrictEqual(await requests[7]?.json(), {
		operationName: "FuelrOrderReceipt",
	});
});

test("If Tuesday’s deadline passes while Monday’s receipt is loading, fuelr sends only Monday’s order", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const account = structuredClone(accountWithLunches);
	const delivery = account.upcomingCcMenus[1]?.lunch.timeslots[0];
	assert(delivery);
	delivery.ordersCloseTime = "2026-12-18T09:00:01Z";
	const delayedReceipt = Promise.withResolvers<Response>();
	const service = await reviewMondayAndTuesday(
		testContext,
		database,
		feedrAccountResponse(account),
		...receiptResponses().slice(0, 2),
		delayedReceipt.promise,
	);
	const confirmation = service.confirmOrders(service.owner, service.groupId);
	await testContext.waitFor(() => assert.equal(service.requests.length, 4));
	testContext.mock.timers.tick(1_000);
	delayedReceipt.resolve(receiptResponse(mondayReceipt));
	assert.deepEqual(await confirmation, [
		{ date: "2026-12-21", status: "ordered" },
		{ date: "2026-12-22", status: "ordering-closed" },
	]);
	assert.equal(service.requests.length, 4);
});

test("If fuelr stops after buying Monday’s lunch and before sending Tuesday’s order, only Tuesday needs a new review", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const delayedReceipt = Promise.withResolvers<Response>();
	const service = await reviewMondayAndTuesday(
		testContext,
		database,
		feedrAccountResponse(accountWithLunches),
		...receiptResponses().slice(0, 2),
		delayedReceipt.promise,
		feedrAccountResponse(accountWithLunches),
	);
	const { groupId, owner, requests } = service;
	const confirmation = service.confirmOrders(owner, groupId);
	await testContext.waitFor(() => assert.equal(requests.length, 4));
	// Tuesday is still waiting for its turn. Only Monday has a receipt.
	await database
		.updateTable("review_part")
		.set({ next_feedr_purchase_status_check_at: sql<Date>`current_timestamp` })
		.where("review_id", "=", groupId)
		.where("feedr_purchase_status", "=", "checking")
		.execute();
	assert.deepEqual(await checkAfterRestart(database), [owner]);
	delayedReceipt.resolve(receiptResponse(mondayReceipt));
	await confirmation;
	const restarted = await startOrderService(database);
	assert.deepEqual(await restarted.confirmOrders(owner, groupId), [
		{ date: "2026-12-21", status: "ordered" },
		{ date: "2026-12-22", status: "not-sent" },
	]);
	assert.equal(requests.length, 4);
	const plan = await restarted.accounts.getMemberPlan(member);
	assert.equal(plan.status, "ready");
	const [monday, tuesday] = plan.data.days;
	assert(monday?.status === "purchase" && monday.purchaseStatus === "ordered");
	assert(tuesday?.status === "draft" && tuesday.previousAttempt === "not-sent");
});
