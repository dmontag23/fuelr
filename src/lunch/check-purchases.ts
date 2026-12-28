import { type Kysely, sql } from "kysely";
import type {
	AccountAccess,
	SlackMember,
} from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import { reviewedLunchSchema } from "./reviewed-lunch.ts";
import { checkSubmittedPurchase } from "./submit-purchase.ts";

async function claimDuePurchases(
	database: Kysely<Database>,
	workspaceId: string,
) {
	return database.transaction().execute(async (transaction) => {
		const purchases = await transaction
			.selectFrom("review_part")
			.innerJoin("account", "account.id", "review_part.account_id")
			.select([
				"review_id",
				"review_snapshot",
				"feedr_office_id",
				"feedr_purchase_evidence",
				"feedr_purchase_status",
				"account.slack_user_id",
				"account.slack_link_id",
			])
			.where("account.slack_workspace_id", "=", workspaceId)
			.where("account.encrypted_feedr_session", "is not", null)
			.where(
				"next_feedr_purchase_status_check_at",
				"<=",
				sql<Date>`current_timestamp`,
			)
			.orderBy("next_feedr_purchase_status_check_at")
			.limit(5)
			.forUpdate("review_part")
			.skipLocked()
			.execute();
		for (const purchase of purchases) {
			// A stalled check before submission can no longer send an order.
			// After submission, reserve time for the reads without holding a database lock.
			const checkingLunch = purchase.feedr_purchase_status === "checking";
			await transaction
				.updateTable("review_part")
				.set(
					checkingLunch
						? {
								feedr_purchase_status: "not-sent",
								next_feedr_purchase_status_check_at: null,
							}
						: {
								next_feedr_purchase_status_check_at: sql<Date>`current_timestamp + interval '1 minute'`,
							},
				)
				.where("review_id", "=", purchase.review_id)
				.execute();
		}
		return purchases;
	});
}

export async function checkDuePurchases(
	database: Kysely<Database>,
	accounts: Pick<AccountAccess, "findOrderTransaction" | "readOrderReceipt">,
	workspaceId: string,
	refreshHome: (member: SlackMember, linkId: string) => Promise<void>,
) {
	const purchases = await claimDuePurchases(database, workspaceId);
	// A slow or failed Feedr request for one member must not hold up the other members’ orders.
	const checks = await Promise.allSettled(
		purchases.map(async (purchase) => {
			const {
				review_id: reviewId,
				slack_user_id: userId,
				slack_link_id: linkId,
			} = purchase;
			if (!userId || !linkId) return;
			const member = { workspaceId, userId };
			if (purchase.feedr_purchase_status === "checking") {
				return refreshHome(member, linkId);
			}
			const result = await checkSubmittedPurchase(
				database,
				accounts,
				{ member, linkId, reviewId },
				{
					officeId: purchase.feedr_office_id,
					review: reviewedLunchSchema.parse(purchase.review_snapshot),
				},
				purchase.feedr_purchase_evidence,
			);
			// Receipts normally arrive within seconds. If Feedr stays unavailable,
			// keep checking less often without adding retry counters to the account.
			await database
				.updateTable("review_part")
				.set({
					next_feedr_purchase_status_check_at: sql<Date>`current_timestamp + case
				when current_timestamp - confirmed_at < interval '30 seconds' then interval '5 seconds'
				when current_timestamp - confirmed_at < interval '5 minutes' then interval '30 seconds'
				else interval '10 minutes' end`,
				})
				.where("review_id", "=", reviewId)
				.where("next_feedr_purchase_status_check_at", "is not", null)
				.execute();
			if (result) await refreshHome(member, linkId);
		}),
	);
	const failure = checks.find((check) => check.status === "rejected");
	if (failure) throw failure.reason;
}
