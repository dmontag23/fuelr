import type { Kysely } from "kysely";
import type { Database } from "#src/database/postgres.ts";
import type { FeedrCheckout } from "#src/feedr/checkout.ts";
import type { CheckedReceipt } from "#src/feedr/order-receipt.ts";
import type { CheckedPurchase } from "./reviewed-lunch.ts";

export type PurchaseStatus = "refused" | CheckedReceipt["status"];
export interface FeedrPurchaseEvidence {
	progressId: string;
	transactionId?: string;
	receipt?: CheckedReceipt["receipt"];
}

export async function submitPurchase(
	database: Kysely<Database>,
	reviewId: string,
	checkout: FeedrCheckout,
	purchase: CheckedPurchase,
): Promise<PurchaseStatus> {
	// A reply can still settle the original attempt after a disconnect.
	// Only start the next request if the original link is still active.
	async function recordPurchaseProgress(
		evidence: FeedrPurchaseEvidence,
		status: PurchaseStatus = "pending",
	) {
		const review = await database
			.updateTable("review_part")
			.set({
				feedr_purchase_status: status,
				feedr_purchase_evidence: JSON.stringify(evidence),
			})
			.where("review_id", "=", reviewId)
			.where("feedr_purchase_status", "=", "pending")
			.returning(({ exists, selectFrom }) =>
				exists(
					selectFrom("account")
						.select("id")
						.whereRef("account.id", "=", "review_part.account_id")
						.whereRef("account.slack_link_id", "=", "review_part.slack_link_id")
						.where("encrypted_feedr_session", "is not", null),
				).as("stillConnected"),
			)
			.executeTakeFirstOrThrow();
		return review.stillConnected;
	}

	const attempt = await checkout.placeOrder(purchase).catch(() => undefined);
	if (!attempt || !(await recordPurchaseProgress(attempt))) return "pending";

	const progress = await checkout
		.checkOrderProgress(attempt.progressId)
		.catch(() => undefined);
	if (!progress) return "pending";
	if (progress === "refused") {
		await recordPurchaseProgress(attempt, "refused");
		return "refused";
	}

	const references = { ...attempt, ...progress };
	if (!(await recordPurchaseProgress(references))) return "pending";
	const result = await checkout
		.checkOrderReceipt(progress.transactionId, purchase)
		.catch(() => undefined);
	if (!result) return "pending";
	await recordPurchaseProgress(
		{ ...references, receipt: result.receipt },
		result.status,
	);
	return result.status;
}
