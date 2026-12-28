import { isDeepStrictEqual } from "node:util";
import { type Kysely, sql, type Transaction } from "kysely";
import type {
	AccountAccess,
	SlackMember,
} from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import { type DraftLunch, draftSnapshot, type LunchPlan } from "./plan.ts";
import {
	checkReviewedLunch,
	type ReviewedLunch,
	reviewedLunchSchema,
} from "./reviewed-lunch.ts";
import { submitPurchase } from "./submit-purchase.ts";

interface ReviewOwner {
	member: SlackMember;
	linkId: string;
}

export type OrderReviews = ReturnType<typeof createOrderReviews>;

function linkedAccount(
	database: Kysely<Database>,
	{ member, linkId }: ReviewOwner,
) {
	return database
		.selectFrom("account")
		.where("account.slack_workspace_id", "=", member.workspaceId)
		.where("account.slack_user_id", "=", member.userId)
		.where("account.slack_link_id", "=", linkId);
}

function findOrderReview(
	database: Kysely<Database>,
	owner: ReviewOwner,
	reviewId: string,
) {
	return linkedAccount(database, owner)
		.innerJoin("review_part", "review_part.account_id", "account.id")
		.where("review_part.review_id", "=", reviewId)
		.where("review_part.slack_link_id", "=", owner.linkId)
		.select([
			"plan_revision",
			"account_id",
			"feedr_office_id",
			"review_snapshot",
			"review_id",
			"feedr_purchase_status",
			sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
		])
		.executeTakeFirst();
}

async function claimPurchase(
	transaction: Transaction<Database>,
	owner: ReviewOwner,
	review: NonNullable<Awaited<ReturnType<typeof findOrderReview>>>,
	feedr: Awaited<ReturnType<AccountAccess["checkFeedrBeforeOrdering"]>>,
) {
	const account = await linkedAccount(transaction, owner)
		.where("id", "=", review.account_id)
		.select((select) => [
			"plan_revision",
			select("encrypted_feedr_session", "is", null).as("sessionExpired"),
		])
		.forUpdate()
		.executeTakeFirst();
	if (!account) return "closed";
	const lunch = {
		account_id: review.account_id,
		feedr_office_id: review.feedr_office_id,
		delivery_date: sql<Date>`${review.date}::date`,
	};
	const purchase = await transaction
		.selectFrom("review_part")
		.select(["review_id", "feedr_purchase_status"])
		.where((where) => where.and(lunch))
		.where("feedr_purchase_status", "!=", "refused")
		.executeTakeFirst();
	if (purchase?.feedr_purchase_status) {
		if (purchase.review_id === review.review_id)
			return purchase.feedr_purchase_status;
		return purchase.feedr_purchase_status === "pending"
			? "pending"
			: "already-ordered";
	}
	if (account.sessionExpired) return "session-expired";
	if (feedr.status !== "ready") return feedr.status;
	if (feedr.data === "payment-required") return feedr.data;

	const currentLunch = await transaction
		.selectFrom("lunch")
		.select("draft_order")
		.where((where) => where.and(lunch))
		.executeTakeFirst();
	const reviewSnapshot = reviewedLunchSchema.safeParse(review.review_snapshot);
	if (
		!reviewSnapshot.success ||
		!isDeepStrictEqual(reviewSnapshot.data.draft, currentLunch?.draft_order)
	)
		return "review-changed";
	// A refresh can start on another server while Feedr is responding.
	// Recheck unchanged lunches against the latest information.
	if (account.plan_revision !== review.plan_revision) return "recheck";
	const checkedPurchase = checkReviewedLunch(
		reviewSnapshot.data,
		review.feedr_office_id,
		review.date,
		feedr.data.user,
	);
	if (typeof checkedPurchase === "string") return checkedPurchase;

	// Commit the attempt before sending the purchase. If the reply is lost,
	// this date stays blocked even after a restart.
	const confirmed = await transaction
		.updateTable("review_part")
		.set({
			confirmed_at: sql<Date>`current_timestamp`,
			feedr_purchase_status: "pending",
		})
		.where("review_id", "=", review.review_id)
		.where("confirmed_at", "is", null)
		.executeTakeFirst();
	if (confirmed.numUpdatedRows !== 1n) return "closed";
	// If Feedr refuses this order, an older review on another device
	// must not submit the same purchase again.
	await transaction
		.deleteFrom("review_part")
		.where((where) => where.and(lunch))
		.where("confirmed_at", "is", null)
		.execute();
	return { checkout: feedr.data.checkout, purchase: checkedPurchase };
}

export function createOrderReviews(
	database: Kysely<Database>,
	accounts: Pick<AccountAccess, "checkFeedrBeforeOrdering">,
) {
	async function openOrderReview(
		owner: ReviewOwner,
		{ officeId, office }: LunchPlan["account"],
		draft: DraftLunch,
	) {
		const reviewSnapshot = reviewedLunchSchema.parse({
			office,
			feedrMenuDate: draft.feedrMenuDate.toString(),
			draft: draftSnapshot(draft),
		} satisfies ReviewedLunch);
		return database.transaction().execute(async (transaction) => {
			const account = await linkedAccount(transaction, owner)
				.select("id")
				.where("encrypted_feedr_session", "is not", null)
				.forUpdate()
				.executeTakeFirst();
			if (!account) return;
			const review = await transaction
				.insertInto("review_part")
				.values({
					account_id: account.id,
					slack_link_id: owner.linkId,
					feedr_office_id: officeId,
					delivery_date: draft.date.toString(),
					review_snapshot: JSON.stringify(reviewSnapshot),
				})
				.returning("review_id")
				.executeTakeFirstOrThrow();
			return review.review_id;
		});
	}

	async function closeOrderReview(owner: ReviewOwner, reviewId: string) {
		await database
			.deleteFrom("review_part")
			.where("review_id", "=", reviewId)
			.where("account_id", "in", linkedAccount(database, owner).select("id"))
			.where("slack_link_id", "=", owner.linkId)
			.where("confirmed_at", "is", null)
			.execute();
	}

	async function confirmOrderReview(owner: ReviewOwner, reviewId: string) {
		while (true) {
			const review = await findOrderReview(database, owner, reviewId);
			if (!review) return "closed";
			if (review.feedr_purchase_status) return review.feedr_purchase_status;

			// A slow Feedr request must leave the user free to edit or disconnect.
			const feedr = await accounts.checkFeedrBeforeOrdering(
				owner.member,
				owner.linkId,
			);
			const outcome = await database
				.transaction()
				.execute(async (transaction) => {
					const decision = await claimPurchase(
						transaction,
						owner,
						review,
						feedr,
					);
					if (typeof decision === "string" && decision !== "recheck") {
						// Repeating a failed confirmation must never place an order
						// later, even if the original price or credit comes back.
						await transaction
							.deleteFrom("review_part")
							.where("review_id", "=", reviewId)
							.where("confirmed_at", "is", null)
							.execute();
					}
					return decision;
				});
			if (outcome === "recheck") continue;
			if (typeof outcome === "string") return outcome;
			return submitPurchase(
				database,
				reviewId,
				outcome.checkout,
				outcome.purchase,
			);
		}
	}

	return { openOrderReview, closeOrderReview, confirmOrderReview };
}
