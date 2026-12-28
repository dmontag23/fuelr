import { z } from "zod";
import type { CheckedPurchase } from "#src/lunch/reviewed-lunch.ts";
import type { FeedrSession } from "./authentication.ts";
import { fetchFeedrOperation } from "./graphql.ts";
import { checkFeedrReceipt } from "./order-receipt.ts";

const initiatedOrder = z.object({ progressId: z.string().trim().min(1) });
const orderProgress = z.object({
	status: z.string(),
	continuationUri: z.string().nullish(),
});

interface FeedrLunchOrderInput {
	date: string;
	meal: "lunch";
	timeslotStart: string;
	paymentCurrency: "GBP";
	orderSource: "WEB";
	items: {
		coreId: string;
		variationId: string;
		submenuId: string;
		vendorLocationId: string;
		quantity: number;
		options: {
			optionCategoryId: string;
			optionItemId: string;
			quantity: 1;
		}[];
	}[];
}

export type FeedrCheckout = ReturnType<typeof createFeedrCheckout>;

export function createFeedrCheckout(session: FeedrSession) {
	async function placeOrder({ review, deliveryStart, items }: CheckedPurchase) {
		const result = await fetchFeedrOperation(session, {
			operationName: "FuelrPlaceOrder",
			query: `mutation FuelrPlaceOrder($input: InitiateCCOrderInput!) {
				initiateCCOrder(input: $input) { progressId }
			}`,
			variables: {
				input: {
					date: review.feedrMenuDate,
					meal: "lunch",
					timeslotStart: deliveryStart.toString({
						smallestUnit: "millisecond",
					}),
					paymentCurrency: "GBP",
					orderSource: "WEB",
					items: items.map((item) => ({
						coreId: item.feedrItemId,
						variationId: item.feedrVariationId,
						submenuId: item.feedrSubmenuId,
						vendorLocationId: item.feedrVendorLocationId,
						quantity: item.quantity,
						options: (item.options ?? []).map((option) => ({
							optionCategoryId: option.feedrGroupId,
							optionItemId: option.feedrOptionId,
							quantity: 1,
						})),
					})),
				} satisfies FeedrLunchOrderInput,
			},
		});
		if (result === "unauthenticated") return;
		return initiatedOrder.parse(result.data?.initiateCCOrder);
	}

	async function checkOrderProgress(progressId: string) {
		const result = await fetchFeedrOperation(session, {
			operationName: "FuelrOrderProgress",
			query: `query FuelrOrderProgress($progressId: String!) {
				ccOrderProgress(progressId: $progressId) { status continuationUri }
			}`,
			variables: { progressId },
		});
		if (result === "unauthenticated" || result.errors?.length) return;
		const { status, continuationUri } = orderProgress.parse(
			result.data?.ccOrderProgress,
		);
		if (status === "error" && !continuationUri) return "refused";
		if (status !== "success" || !continuationUri) return;
		// Feedr puts the transaction ID in a redirect. Never follow the URL.
		const receiptUrl = URL.parse(continuationUri, "https://feedr.co");
		if (
			receiptUrl?.origin !== "https://feedr.co" ||
			receiptUrl.pathname !== "/order/confirmation/cc"
		)
			return;
		const transactionIds = receiptUrl.searchParams.getAll("transactionId");
		const transactionId = transactionIds[0];
		if (
			transactionIds.length === 1 &&
			transactionId &&
			/^[a-zA-Z0-9]+$/.test(transactionId)
		)
			return { transactionId };
	}

	async function checkOrderReceipt(
		transactionId: string,
		{ officeId, review }: Pick<CheckedPurchase, "officeId" | "review">,
	) {
		const result = await fetchFeedrOperation(session, {
			operationName: "FuelrOrderReceipt",
			query: `query FuelrOrderReceipt($transactionId: String!) {
				ccOrderByTransaction(transactionId: $transactionId) {
					reference date meal timeSlot { start end } currency
					subtotal subsidyCreditsUsed personalCreditsUsed total
					itemsByVendor {
						vendor { id }
						items {
							id name qty price accountLocation { id }
							liveMenuItem { coreLiveItem { _id } }
							options { items { id name qty unitPrice liveMenuItem { _id } } }
						}
					}
				}
			}`,
			variables: { transactionId },
		});
		if (result === "unauthenticated") return;
		const checked = checkFeedrReceipt(
			result.data?.ccOrderByTransaction,
			transactionId,
			officeId,
			review,
		);
		// A partial GraphQL reply can still identify accepted food. An error
		// must never turn an incomplete reply into a settled purchase.
		if (
			result.errors?.length &&
			checked?.status !== "pending" &&
			checked?.status !== "awaiting-price"
		)
			return;
		return checked;
	}

	return { placeOrder, checkOrderProgress, checkOrderReceipt };
}
