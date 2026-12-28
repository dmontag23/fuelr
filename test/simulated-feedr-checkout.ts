import type { FeedrReceiptData } from "#src/feedr/order-receipt.ts";
import { alexFeedrUser } from "./simulated-feedr-api-responses.ts";

export const riceOnReceipt = {
	id: 301,
	name: "Rice",
	qty: 1,
	unitPrice: 0,
	liveMenuItem: { _id: "rice-item" },
} as const;
export const bowlOnReceipt = {
	id: 101,
	name: "Chicken bowl",
	qty: 1,
	price: 13,
	accountLocation: { id: alexFeedrUser.accountLocation.id },
	liveMenuItem: { coreLiveItem: { _id: "bowl" } },
	options: { items: [riceOnReceipt] },
};

export const mondayReceipt = {
	reference: "TEST123",
	date: "2026-12-21T00:00:00.000Z",
	meal: "lunch",
	timeSlot: { start: "12:30", end: "13:00" },
	currency: "GBP",
	subtotal: 13,
	subsidyCreditsUsed: 13,
	personalCreditsUsed: 0,
	total: 0,
	itemsByVendor: [{ vendor: { id: "kitchen" }, items: [bowlOnReceipt] }],
} satisfies FeedrReceiptData;

export const tuesdayReceipt = {
	...mondayReceipt,
	reference: "TEST456",
	date: "2026-12-22T00:00:00.000Z",
	subtotal: 14,
	subsidyCreditsUsed: 14,
	itemsByVendor: [
		{
			vendor: { id: "park" },
			items: [
				{
					...bowlOnReceipt,
					id: 103,
					name: "Chicken wrap",
					liveMenuItem: { coreLiveItem: { _id: "Chicken wrap" } },
					price: 14,
					options: { items: [] },
				},
			],
		},
	],
} satisfies FeedrReceiptData;

export function purchaseStarted() {
	return Response.json({
		data: { initiateCCOrder: { progressId: "test-progress" } },
	});
}

export function orderProgress(status: string, continuationUri?: string) {
	return Response.json({
		data: {
			me: { id: alexFeedrUser.id, account: { id: alexFeedrUser.account.id } },
			ccOrderProgress: { status, continuationUri },
		},
	});
}

export function receiptResponses(receipt: FeedrReceiptData = mondayReceipt) {
	return [
		purchaseStarted(),
		orderProgress(
			"success",
			`/order/confirmation/cc?transactionId=${receipt.reference}`,
		),
		receiptResponse(receipt),
	];
}

export function receiptResponse(receipt: FeedrReceiptData) {
	return Response.json({
		data: {
			me: { id: alexFeedrUser.id, account: { id: alexFeedrUser.account.id } },
			ccOrderByTransaction: receipt,
		},
	});
}
