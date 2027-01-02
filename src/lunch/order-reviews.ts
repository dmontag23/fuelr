import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type InferResult, type Kysely, sql, type Transaction } from "kysely";
import type {
	AccountAccess,
	SlackMember,
} from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import { isPlannedDay, scheduleForDate } from "./office-days.ts";
import {
	type DraftLunch,
	draftSnapshot,
	type LunchPlan,
	orderSelection,
	type PurchaseDay,
	priceLunch,
	savedDraftSchema,
} from "./plan.ts";
import {
	checkReviewedLunch,
	type ReviewedLunch,
	reviewedLunchSchema,
} from "./reviewed-lunch.ts";
import {
	markOrderNotSent,
	submitPurchase,
	updateReviewPart,
} from "./submit-purchase.ts";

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

function orderReviewParts(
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
			"feedr_purchase_evidence",
			sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
		])
		.orderBy("delivery_date");
}

type StoredReview = InferResult<ReturnType<typeof orderReviewParts>>[number];

function lunchKey(review: StoredReview) {
	return {
		account_id: review.account_id,
		feedr_office_id: review.feedr_office_id,
		delivery_date: sql<Date>`${review.date}::date`,
	};
}

async function beginConfirmation(
	transaction: Transaction<Database>,
	owner: ReviewOwner,
	reviewId: string,
) {
	// Two devices can submit different reviews for the same lunch at once.
	// Decide which one may proceed before making any requests to Feedr.
	const account = await linkedAccount(transaction, owner)
		.select("id")
		.forUpdate()
		.executeTakeFirst();
	if (!account) return [];
	const parts = await orderReviewParts(transaction, owner, reviewId)
		.forUpdate("review_part")
		.execute();
	const [first] = parts;
	if (!first) return [];

	// The first submission claims every date in one transaction. A repeat
	// submission can only report the results so far.
	if (parts.some((part) => part.feedr_purchase_status)) {
		return parts.map((review) => ({
			review,
			status:
				review.feedr_purchase_status === "checking"
					? ("pending" as const)
					: (review.feedr_purchase_status ?? ("closed" as const)),
		}));
	}

	const otherPurchases = await transaction
		.selectFrom("review_part")
		.select([
			sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
			"feedr_purchase_status",
		])
		.where("account_id", "=", account.id)
		.where("feedr_office_id", "=", first.feedr_office_id)
		.where(
			"delivery_date",
			"in",
			parts.map((part) => sql<Date>`${part.date}::date`),
		)
		.where("feedr_purchase_status", "not in", ["refused", "not-sent"])
		.execute();
	if (otherPurchases.length) {
		await transaction
			.deleteFrom("review_part")
			.where("review_id", "=", reviewId)
			.where(
				"delivery_date",
				"in",
				otherPurchases.map((part) => sql<Date>`${part.date}::date`),
			)
			.execute();
	}

	// A restart can distinguish dates still waiting for checks from those
	// whose purchase request may already have reached Feedr.
	await transaction
		.updateTable("review_part")
		.set({
			confirmed_at: sql<Date>`current_timestamp`,
			feedr_purchase_status: "checking",
			next_feedr_purchase_status_check_at: sql<Date>`current_timestamp + interval '1 minute'`,
		})
		.where("review_id", "=", reviewId)
		.where("confirmed_at", "is", null)
		.execute();
	return parts.map((review) => {
		const previous = otherPurchases.find((order) => order.date === review.date);
		if (!previous) return { review, status: "checking" } as const;
		return {
			review,
			status:
				previous.feedr_purchase_status === "checking" ||
				previous.feedr_purchase_status === "pending"
					? "pending"
					: "already-ordered",
		} as const;
	});
}

async function claimPurchase(
	transaction: Transaction<Database>,
	owner: ReviewOwner,
	review: StoredReview,
	feedr: Awaited<ReturnType<AccountAccess["checkFeedrBeforeOrdering"]>>,
) {
	const account = await linkedAccount(transaction, owner)
		.where("id", "=", review.account_id)
		.select((select) => [
			"plan_revision",
			"office_days",
			select("encrypted_feedr_session", "is", null).as("sessionExpired"),
		])
		.forUpdate()
		.executeTakeFirst();
	if (!account) return "closed";
	const lunch = lunchKey(review);
	if (account.sessionExpired) return "session-expired";
	if (feedr.status === "unavailable") return "not-sent";
	if (feedr.status !== "ready") return feedr.status;
	if (feedr.data === "payment-required") return feedr.data;

	const currentLunch = await transaction
		.selectFrom("lunch")
		.select(["draft_order", "plan_lunch_on_date"])
		.where((where) => where.and(lunch))
		.executeTakeFirst();
	const reviewSnapshot = reviewedLunchSchema.safeParse(review.review_snapshot);
	const currentDraft = savedDraftSchema.safeParse(currentLunch?.draft_order);
	if (
		!reviewSnapshot.success ||
		!currentDraft.success ||
		!isPlannedDay(
			scheduleForDate(
				Temporal.PlainDate.from(review.date),
				account.office_days,
				currentLunch?.plan_lunch_on_date,
			),
		) ||
		!isDeepStrictEqual(
			orderSelection(reviewSnapshot.data.draft),
			orderSelection(currentDraft.data),
		)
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
	const confirmed = await updateReviewPart(
		transaction,
		review.review_id,
		review.date,
	)
		.set({
			feedr_purchase_status: "pending",
			next_feedr_purchase_status_check_at: sql<Date>`current_timestamp + interval '1 minute'`,
		})
		.where("feedr_purchase_status", "=", "checking")
		.executeTakeFirst();
	if (confirmed.numUpdatedRows !== 1n) return "closed";
	return { placeOrder: feedr.data.placeOrder, purchase: checkedPurchase };
}

export function createOrderReviews(
	database: Kysely<Database>,
	accounts: Pick<
		AccountAccess,
		"checkFeedrBeforeOrdering" | "readOrderReceipt" | "findOrderTransaction"
	>,
) {
	async function openOrderReview(
		owner: ReviewOwner,
		{ officeId, office }: LunchPlan["account"],
		...drafts: DraftLunch[]
	) {
		const dates = drafts.map((draft) => draft.date.toString());
		if (
			!dates.length ||
			new Set(dates).size !== dates.length ||
			drafts.some((draft) => draft.checkoutProblem)
		)
			return;
		const reviewId = randomUUID();
		const parts = drafts.map((draft) => ({
			review_id: reviewId,
			slack_link_id: owner.linkId,
			feedr_office_id: officeId,
			delivery_date: draft.date.toString(),
			review_snapshot: JSON.stringify(
				reviewedLunchSchema.parse({
					office,
					feedrMenuDate: draft.feedrMenuDate.toString(),
					draft: draftSnapshot(draft),
				} satisfies ReviewedLunch),
			),
		}));
		return database.transaction().execute(async (transaction) => {
			const account = await linkedAccount(transaction, owner)
				.select(["id", "office_days"])
				.where("encrypted_feedr_session", "is not", null)
				.forUpdate()
				.executeTakeFirst();
			if (!account) return;
			// Home may have finished loading just before the user skipped this lunch.
			const lunches = await transaction
				.selectFrom("lunch")
				.select([
					sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
					"plan_lunch_on_date",
				])
				.where("account_id", "=", account.id)
				.where("feedr_office_id", "=", officeId)
				.where(
					"delivery_date",
					"in",
					dates.map((date) => sql<Date>`${date}::date`),
				)
				.execute();
			for (const draft of drafts) {
				const lunch = lunches.find((row) => row.date === draft.date.toString());
				if (
					!isPlannedDay(
						scheduleForDate(
							draft.date,
							account.office_days,
							lunch?.plan_lunch_on_date,
						),
					)
				)
					return;
			}
			await transaction
				.insertInto("review_part")
				.values(parts.map((part) => ({ ...part, account_id: account.id })))
				.execute();
			return reviewId;
		});
	}

	async function closeOrderReview(owner: ReviewOwner, reviewId: string) {
		await database
			.deleteFrom("review_part")
			.where("review_id", "=", reviewId)
			.where("account_id", "in", linkedAccount(database, owner).select("id"))
			.where("slack_link_id", "=", owner.linkId)
			.where((where) =>
				where.or([
					where("confirmed_at", "is", null),
					where("feedr_purchase_status", "=", "checking"),
				]),
			)
			.execute();
	}

	async function confirmOrderReview(owner: ReviewOwner, reviewId: string) {
		const confirmations = await database
			.transaction()
			.execute((transaction) =>
				beginConfirmation(transaction, owner, reviewId),
			);
		const results = [];
		// Feedr returns the whole calendar and order history in one read.
		// Each purchase still has its own deadline, checks, and receipt.
		let feedr:
			| Awaited<ReturnType<AccountAccess["checkFeedrBeforeOrdering"]>>
			| undefined;
		for (const { review, status } of confirmations) {
			if (status !== "checking") {
				results.push({ date: review.date, status });
				continue;
			}
			feedr ??= await accounts.checkFeedrBeforeOrdering(
				owner.member,
				owner.linkId,
			);
			results.push(await confirmLunch(owner, review, feedr));
		}
		return results;
	}

	async function confirmLunch(
		owner: ReviewOwner,
		review: StoredReview,
		feedr: Awaited<ReturnType<AccountAccess["checkFeedrBeforeOrdering"]>>,
	) {
		const { date, review_id: reviewId } = review;
		while (true) {
			const outcome = await database
				.transaction()
				.execute(async (transaction) => {
					const decision = await claimPurchase(
						transaction,
						owner,
						review,
						feedr,
					);
					if (decision === "session-expired" || decision === "not-sent") {
						await markOrderNotSent(transaction, reviewId, date);
					} else if (typeof decision === "string" && decision !== "recheck") {
						// A failed check consumes the confirmation, even if credit or stock returns later.
						await transaction
							.deleteFrom("review_part")
							.where("review_id", "=", reviewId)
							.where("delivery_date", "=", sql<Date>`${date}::date`)
							.where("feedr_purchase_status", "=", "checking")
							.execute();
					}
					return decision;
				});
			if (outcome === "recheck") {
				const updatedReview = await orderReviewParts(database, owner, reviewId)
					.where("delivery_date", "=", sql<Date>`${date}::date`)
					.executeTakeFirst();
				if (updatedReview?.feedr_purchase_status !== "checking")
					return { status: "closed", date } as const;
				review = updatedReview;
				feedr = await accounts.checkFeedrBeforeOrdering(
					owner.member,
					owner.linkId,
				);
				continue;
			}
			if (typeof outcome === "string") {
				if (
					outcome === "insufficient-credit" &&
					feedr.status === "ready" &&
					feedr.data !== "payment-required"
				) {
					const day = feedr.data.user.lunchCalendar?.find(
						(day) => day.date.toString() === date,
					);
					return {
						status: outcome,
						date,
						totalPence: priceLunch(review.review_snapshot.draft.items)
							.totalPence,
						creditPence:
							day?.status === "scheduled" ? day.creditPence : undefined,
					} as const;
				}
				return { status: outcome, date } as const;
			}
			const status = await submitPurchase(
				database,
				accounts,
				{ ...owner, reviewId, date },
				outcome.purchase,
				outcome.placeOrder,
			);
			return { status, date } as const;
		}
	}

	// Feedr can return a receipt and then fail to load the calendar. In that case
	// show the result of this confirmation without offering any new actions.
	async function getPurchaseResults(owner: ReviewOwner, reviewId: string) {
		const reviews = await orderReviewParts(database, owner, reviewId).execute();
		const results: PurchaseDay[] = [];
		for (const review of reviews) {
			const status = review.feedr_purchase_status;
			if (!status || status === "not-sent" || status === "refused") continue;
			results.push({
				status: "purchase",
				date: Temporal.PlainDate.from(review.date),
				purchaseStatus: status,
				review: review.review_snapshot,
				evidence: review.feedr_purchase_evidence,
				foodWarnings: [],
			});
		}
		return results;
	}

	return {
		openOrderReview,
		closeOrderReview,
		confirmOrderReview,
		getPurchaseResults,
	};
}
