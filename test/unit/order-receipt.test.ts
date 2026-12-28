import assert from "node:assert/strict";
import { test } from "node:test";
import {
	checkFeedrReceipt,
	type FeedrReceiptData,
} from "#src/feedr/order-receipt.ts";
import { draftSnapshot } from "#src/lunch/plan.ts";
import type { ReviewedLunch } from "#src/lunch/reviewed-lunch.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";
import {
	bowlOnReceipt,
	mondayReceipt,
	riceOnReceipt,
} from "../simulated-feedr-checkout.ts";

const { account, days } = createSampleLunchPlan();
const monday = days[0];
assert(monday?.status === "draft");
const review = {
	office: account.office,
	feedrMenuDate: monday.feedrMenuDate.toString(),
	draft: draftSnapshot({
		...monday,
		items: [
			...monday.items,
			{
				feedrOfferId: "Water",
				feedrItemId: "water",
				name: "Water",
				quantity: 2,
				unitPricePence: 100,
			},
		],
	}),
} satisfies ReviewedLunch;
const extraChicken = {
	...riceOnReceipt,
	id: 302,
	name: "Extra chicken",
	unitPrice: 2,
	liveMenuItem: { _id: "chicken-item" },
};
const bowlWithExtras = {
	...bowlOnReceipt,
	price: 15,
	options: { items: [extraChicken, riceOnReceipt] },
};
const twoWaters = {
	...bowlOnReceipt,
	id: 102,
	name: "Water",
	qty: 2,
	price: 2,
	liveMenuItem: { coreLiveItem: { _id: "water" } },
	options: { items: [] },
};

function lunchReceipt(
	...items: FeedrReceiptData["itemsByVendor"][number]["items"]
) {
	return {
		...mondayReceipt,
		subtotal: 17,
		subsidyCreditsUsed: 17,
		itemsByVendor: [{ vendor: { id: "kitchen" }, items }],
	} satisfies FeedrReceiptData;
}

function checkReceipt(
	...items: FeedrReceiptData["itemsByVendor"][number]["items"]
) {
	return checkFeedrReceipt(
		lunchReceipt(...items),
		mondayReceipt.reference,
		account.officeId,
		review,
	);
}

test("a £17 receipt covers the £15 bowl and both Waters even when Feedr lists the drinks first and reverses the options", () => {
	const checked = checkReceipt(twoWaters, bowlWithExtras);
	assert.equal(checked?.status, "ordered");
	assert.partialDeepStrictEqual(checked.receipt.acceptedItems, [
		{ reviewItemIndex: 1, quantity: 2, costPence: 200 },
		{
			reviewItemIndex: 0,
			quantity: 1,
			costPence: 1500,
			options: [{ unitPricePence: 0 }, { unitPricePence: 200 }],
		},
	]);
});

test("two different order item IDs can confirm two Waters, but seeing one ID twice only confirms one Water", () => {
	const water = { ...twoWaters, qty: 1, price: 1 };
	assert.equal(
		checkReceipt(bowlWithExtras, water, { ...water, id: 103 })?.status,
		"ordered",
	);
	const repeated = checkReceipt(bowlWithExtras, water, water);
	assert.equal(repeated?.status, "pending");
	assert.equal(repeated.receipt.acceptedItems.length, 2);
});

test("two bowls with the same extras need two portions of every choice on the receipt, each at the reviewed unit price", () => {
	const [bowl] = review.draft.items;
	assert(bowl);
	const twoBowls = {
		...review,
		draft: {
			...review.draft,
			creditPence: 3000,
			items: [{ ...bowl, quantity: 2 }],
		},
	} satisfies ReviewedLunch;
	for (const [extraPortions, unitPrice, expectedStatus] of [
		[2, 2, "ordered"],
		[1, 2, "pending"],
		[3, 2, "pending"],
		[2, 4, "unexpected-cost"],
	] as const) {
		const receipt = {
			...lunchReceipt({
				...bowlOnReceipt,
				qty: 2,
				price: 30,
				options: {
					items: [
						{ ...riceOnReceipt, qty: 2 },
						{ ...extraChicken, qty: extraPortions, unitPrice },
					],
				},
			}),
			subtotal: 30,
			subsidyCreditsUsed: 30,
		} satisfies FeedrReceiptData;
		const result = checkFeedrReceipt(
			receipt,
			receipt.reference,
			account.officeId,
			twoBowls,
		);
		assert.equal(result?.status, expectedStatus);
	}
});

test("a receipt that omits Water confirms only the Chicken bowl even if Feedr reports the full £17", () => {
	const result = checkReceipt(bowlWithExtras);
	assert.equal(result?.status, "pending");
	assert.deepEqual(
		result.receipt.acceptedItems.map((item) => item.reviewItemIndex),
		[0],
	);
});

test("a receipt with the wrong office, quantity, or food ID for Water can still confirm the Chicken bowl", () => {
	for (const drinks of [
		{ ...twoWaters, accountLocation: { id: "other-office" } },
		{ ...twoWaters, qty: 3 },
		{ ...twoWaters, liveMenuItem: { coreLiveItem: { _id: "sparkling" } } },
		null,
	]) {
		const result = checkReceipt(drinks, bowlWithExtras);
		assert.equal(result?.status, "pending");
		assert.deepEqual(
			result.receipt.acceptedItems.map((item) => item.reviewItemIndex),
			[0],
		);
	}
});

test("a zero balance cannot prove the employer covered lunch when Feedr used personal credit or omitted the amount", () => {
	for (const [personalCreditsUsed, status] of [
		[null, "awaiting-price"],
		[1, "unexpected-cost"],
	] as const) {
		const receipt = {
			...lunchReceipt(bowlWithExtras, twoWaters),
			subsidyCreditsUsed: 16,
			personalCreditsUsed,
		} satisfies FeedrReceiptData;
		const checked = checkFeedrReceipt(
			receipt,
			receipt.reference,
			account.officeId,
			review,
		);
		assert.equal(checked?.status, status);
		assert.equal(checked.receipt.amountDuePence, 0);
		assert.equal(
			checked.receipt.personalCreditUsedPence,
			personalCreditsUsed ? 100 : undefined,
		);
	}
});

test("a different option with the same name and price cannot confirm the reviewed bowl or hide the two accepted Waters", () => {
	const otherRice = { ...riceOnReceipt, liveMenuItem: { _id: "other-rice" } };
	const result = checkReceipt(
		{ ...bowlWithExtras, options: { items: [otherRice, extraChicken] } },
		twoWaters,
	);
	assert.equal(result?.status, "pending");
	assert.deepEqual(
		result.receipt.acceptedItems.map((item) => item.reviewItemIndex),
		[1],
	);
});

test("fuelr checks the price of each extra even when the bowl and the whole lunch cost exactly what the user reviewed", () => {
	for (const [unitPrice, status] of [
		[1, "unexpected-cost"],
		[null, "awaiting-price"],
		[1.001, "awaiting-price"],
	] as const) {
		const bowl = {
			...bowlWithExtras,
			options: { items: [riceOnReceipt, { ...extraChicken, unitPrice }] },
		};
		assert.equal(checkReceipt(bowl, twoWaters)?.status, status);
	}
	assert.equal(
		checkReceipt({ ...bowlWithExtras, price: 14 }, { ...twoWaters, price: 3 })
			?.status,
		"unexpected-cost",
	);
});

test("a receipt for another transaction, date, delivery, or currency cannot confirm this lunch", () => {
	for (const changes of [
		{ reference: "other" },
		{ date: "2026-12-22T00:00:00Z" },
		{ timeSlot: { start: "12:45", end: "13:15" } },
		{ currency: "USD" },
	]) {
		const receipt = { ...lunchReceipt(bowlWithExtras, twoWaters), ...changes };
		assert.equal(
			checkFeedrReceipt(
				receipt,
				mondayReceipt.reference,
				account.officeId,
				review,
			),
			undefined,
		);
	}
});
