import { z } from "zod";
import type { VerifiedFeedrAccount } from "#src/accounts/account-access.ts";
import type { CheckedPurchase } from "#src/lunch/reviewed-lunch.ts";
import type { FeedrSession } from "./authentication.ts";
import { fetchFeedrOperation, readWithFeedrSession } from "./graphql.ts";
import { feedrDateTime } from "./lunch-calendar.ts";
import { checkFeedrReceipt } from "./order-receipt.ts";

const initiatedOrder = z.object({ progressId: z.string().trim().min(1) });
const orderProgress = z.object({
	status: z.string(),
	continuationUri: z.string().nullish(),
});
const receiptReference = z.string().regex(/^[a-zA-Z0-9]+$/);
const orderHistory = z.object({
	pageInfo: z.object({
		count: z.int().nonnegative(),
		hasMore: z.literal(false),
		offset: z.literal(0),
	}),
	orders: z.array(
		z.object({
			id: receiptReference,
			date: feedrDateTime,
			meal: z.string(),
			items: z
				.array(z.object({ accountLocation: z.object({ id: z.string() }) }))
				.min(1),
		}),
	),
});

type FeedrIdentity = Pick<VerifiedFeedrAccount, "userId" | "companyId">;

function verifyReceiptOwner(me: unknown, account: FeedrIdentity) {
	return z
		.object({
			id: z.literal(account.userId),
			account: z.object({ id: z.literal(account.companyId) }),
			ccOrders: z.unknown().optional(),
		})
		.parse(me);
}

// Feedr keeps checking after an error. Only a receipt can tell us whether
// the order succeeded when the confirmation failed.
function transactionFromProgress(data: unknown) {
	const progress = orderProgress.safeParse(data);
	if (!progress.success || !progress.data.continuationUri) return;
	const receiptUrl = URL.parse(
		progress.data.continuationUri,
		"https://feedr.co",
	);
	if (
		receiptUrl?.origin !== "https://feedr.co" ||
		receiptUrl.pathname !== "/order/confirmation/cc"
	)
		return;
	const ids = receiptUrl.searchParams.getAll("transactionId");
	if (ids.length === 1) return receiptReference.safeParse(ids[0]).data;
}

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

export async function placeOrder(
	session: FeedrSession,
	{ review, deliveryStart, items }: CheckedPurchase,
) {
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
	// GraphQL rejects an invalid operation before running it. Errors from
	// an operation that started executing cannot rule out a purchase.
	if (
		result.data === undefined &&
		result.errors?.length &&
		result.errors.every(
			(error) => error.extensions?.code === "GRAPHQL_VALIDATION_FAILED",
		)
	)
		return "refused" as const;
	return initiatedOrder.parse(result.data?.initiateCCOrder);
}

export async function checkOrderReceipt(
	session: FeedrSession,
	account: FeedrIdentity,
	transactionId: string,
	{ officeId, review }: Pick<CheckedPurchase, "officeId" | "review">,
) {
	const result = await fetchFeedrOperation(session, {
		operationName: "FuelrOrderReceipt",
		query: `query FuelrOrderReceipt($transactionId: String!) {
				me { id account { id } }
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
	if (result === "unauthenticated") return result;
	verifyReceiptOwner(result.data?.me, account);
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

// The original connection might have dropped before fuelr received even
// a progress ID. A history entry is only a candidate until its receipt matches.
export function findPurchaseTransaction(
	account: VerifiedFeedrAccount,
	saveSession: (session: string) => Promise<void>,
	{ officeId, review }: Pick<CheckedPurchase, "officeId" | "review">,
	progressId?: string,
) {
	const date = Temporal.Instant.from(review.feedrMenuDate);
	return readWithFeedrSession(
		account.feedrSession,
		saveSession,
		async (session) => {
			const result = await fetchFeedrOperation(session, {
				operationName: "FuelrFindOrder",
				query: `query FuelrFindOrder($orders: CCUserOrderQueryInput!, $progressId: String!, $hasProgress: Boolean!) {
				me { id account { id }
					ccOrders(input: $orders) {
						pageInfo { count hasMore offset }
						orders { id date meal items { accountLocation { id } } }
					}
				}
				ccOrderProgress(progressId: $progressId) @include(if: $hasProgress) { status continuationUri }
			}`,
				variables: {
					progressId: progressId ?? "",
					hasProgress: Boolean(progressId),
					orders: {
						periodStart: date.subtract({ milliseconds: 1 }).toString(),
						periodEnd: date.add({ milliseconds: 1 }).toString(),
						limit: 50,
						offset: 0,
					},
				},
			});
			if (result === "unauthenticated") return result;
			const user = verifyReceiptOwner(result.data?.me, account);
			const transactionId =
				progressId && transactionFromProgress(result.data?.ccOrderProgress);
			if (transactionId) return { source: "progress", transactionId } as const;
			const history = orderHistory.safeParse(user.ccOrders);
			if (
				history.success &&
				history.data.orders.length === history.data.pageInfo.count &&
				!result.errors?.some((error) => error.path?.[0] !== "ccOrderProgress")
			) {
				const orders = history.data.orders.filter(
					(order) =>
						order.date.equals(date) &&
						order.meal === "lunch" &&
						order.items.some((item) => item.accountLocation.id === officeId),
				);
				const [order] = orders;
				if (order && orders.length === 1)
					return { source: "history", transactionId: order.id } as const;
			}
			return { source: "unknown" } as const;
		},
	);
}
