import { type Kysely, sql } from "kysely";
import type {
	AccountAccess,
	SlackMember,
} from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import type { placeOrder } from "#src/feedr/checkout.ts";
import type { CheckedReceipt } from "#src/feedr/order-receipt.ts";
import type { CheckedPurchase } from "./reviewed-lunch.ts";

export type PurchaseStatus =
	"checking" | "not-sent" | "refused" | CheckedReceipt["status"];

export interface FeedrPurchaseEvidence {
	progressId?: string;
	transactionId?: string;
	receipt?: CheckedReceipt["receipt"];
}

type PurchaseReader = Pick<
	AccountAccess,
	"findOrderTransaction" | "readOrderReceipt"
>;

interface PurchaseAttempt {
	reviewId: string;
	date: string;
	member: SlackMember;
	linkId: string;
}

export function updateReviewPart(
	database: Kysely<Database>,
	reviewId: string,
	date: string,
) {
	return database
		.updateTable("review_part")
		.where("review_id", "=", reviewId)
		.where("delivery_date", "=", sql<Date>`${date}::date`);
}

export function markOrderNotSent(
	database: Kysely<Database>,
	reviewId: string,
	date: string,
) {
	// Once checkout starts, even a lost reply might mean Feedr took the order.
	return updateReviewPart(database, reviewId, date)
		.set({
			feedr_purchase_status: "not-sent",
			next_feedr_purchase_status_check_at: null,
		})
		.where("feedr_purchase_status", "=", "checking")
		.execute();
}

async function recordPurchaseResult(
	database: Kysely<Database>,
	attempt: PurchaseAttempt,
	previous: FeedrPurchaseEvidence | null,
	evidence: FeedrPurchaseEvidence,
	status: CheckedReceipt["status"],
) {
	// A late reply must not overwrite newer information from another server.
	const saved = await updateReviewPart(database, attempt.reviewId, attempt.date)
		.set({
			feedr_purchase_status: status,
			feedr_purchase_evidence: JSON.stringify(evidence),
			...(status === "pending" || status === "awaiting-price"
				? {}
				: { next_feedr_purchase_status_check_at: null }),
		})
		.where(
			"feedr_purchase_status",
			"in",
			status === "pending" ? ["pending"] : ["pending", "awaiting-price"],
		)
		.where(
			sql<boolean>`(feedr_purchase_status,feedr_purchase_evidence) is distinct from (${status}::text,${JSON.stringify(evidence)}::jsonb)`,
		)
		.where(
			sql<boolean>`feedr_purchase_evidence is not distinct from ${previous && JSON.stringify(previous)}::jsonb`,
		)
		.executeTakeFirst();
	return saved.numUpdatedRows === 1n;
}

function lostAcceptedItems(
	previous: FeedrPurchaseEvidence | null,
	receipt: CheckedReceipt["receipt"],
) {
	return previous?.receipt?.acceptedItems.some(
		(saved) =>
			!receipt.acceptedItems.some(
				(item) =>
					item.feedrOrderItemId === saved.feedrOrderItemId &&
					item.reviewItemIndex === saved.reviewItemIndex &&
					item.quantity >= saved.quantity,
			),
	);
}

// This path runs both immediately after submission and after a restart.
// It has access only to Feedr reads, even when no progress ID came back.
export async function checkSubmittedPurchase(
	database: Kysely<Database>,
	accounts: PurchaseReader,
	attempt: PurchaseAttempt,
	purchase: Pick<CheckedPurchase, "review" | "officeId">,
	previous: FeedrPurchaseEvidence | null,
) {
	const { member, linkId } = attempt;
	let evidence = previous;
	let transactionId = evidence?.transactionId;
	if (!transactionId) {
		const lookup = await accounts.findOrderTransaction(
			member,
			linkId,
			purchase,
			evidence?.progressId,
		);
		if (lookup.status !== "ready" || lookup.data.source === "unknown") return;
		transactionId = lookup.data.transactionId;
		if (lookup.data.source === "progress") {
			const references = { ...evidence, transactionId };
			if (
				!(await recordPurchaseResult(
					database,
					attempt,
					evidence,
					references,
					"pending",
				))
			)
				return;
			evidence = references;
		}
	}

	const result = await accounts.readOrderReceipt(
		member,
		linkId,
		purchase,
		transactionId,
	);
	if (result.status !== "ready") return;
	const { status, receipt } = result.data;
	// The user may have bought something else on Feedr. A history entry alone
	// can't identify our purchase. Match the whole lunch before using that receipt.
	if (
		status === "pending" &&
		(!evidence?.transactionId || lostAcceptedItems(evidence, receipt))
	)
		return;
	if (
		await recordPurchaseResult(
			database,
			attempt,
			evidence,
			{ ...evidence, transactionId, receipt },
			status,
		)
	)
		return status;
}

export async function submitPurchase(
	database: Kysely<Database>,
	accounts: PurchaseReader,
	attempt: PurchaseAttempt,
	purchase: CheckedPurchase,
	sendOrder: (purchase: CheckedPurchase) => ReturnType<typeof placeOrder>,
): Promise<CheckedReceipt["status"] | "refused"> {
	const { reviewId, date } = attempt;
	const response = await sendOrder(purchase).catch(() => undefined);
	if (response === "refused") {
		// Only a refusal allows a fresh attempt. Close the other devices’ old
		// reviews before that date becomes available for ordering again.
		return database.transaction().execute(async (transaction) => {
			const lunch = await updateReviewPart(transaction, reviewId, date)
				.set({
					feedr_purchase_status: "refused",
					next_feedr_purchase_status_check_at: null,
				})
				.where("feedr_purchase_status", "=", "pending")
				.where("feedr_purchase_evidence", "is", null)
				.returning(["account_id", "feedr_office_id", "delivery_date"])
				.executeTakeFirst();
			if (!lunch) return "pending" as const;
			await transaction
				.deleteFrom("review_part")
				.where((where) => where.and(lunch))
				.where("confirmed_at", "is", null)
				.execute();
			return "refused" as const;
		});
	}
	let status: CheckedReceipt["status"] | undefined;
	if (
		response &&
		(await recordPurchaseResult(database, attempt, null, response, "pending"))
	) {
		status = await checkSubmittedPurchase(
			database,
			accounts,
			attempt,
			purchase,
			response,
		);
	}
	// The initial request has finished. There is no need to wait for the full
	// interruption timeout before checking an incomplete result.
	await updateReviewPart(database, reviewId, date)
		.set({
			next_feedr_purchase_status_check_at: sql<Date>`current_timestamp + interval '2 seconds'`,
		})
		.where("next_feedr_purchase_status_check_at", "is not", null)
		.execute();
	return status ?? "pending";
}
