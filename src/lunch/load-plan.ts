import { createHmac } from "node:crypto";
import { type Insertable, type Kysely, sql } from "kysely";
import type { LoadLunchPlan } from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import { readConnectedFeedrUser } from "#src/feedr/account.ts";
import type { LunchAvailability } from "./availability.ts";
import {
	type LunchOrder,
	type OrderedItem,
	receiptItems,
	reconcileLunchOrders,
} from "./orders.ts";
import {
	draftSnapshot,
	type LunchDay,
	type SavedDraft,
	savedDraftSchema,
} from "./plan.ts";
import { prepareDraft } from "./prepare-draft.ts";
import type { FeedrProfile } from "./restrictions.ts";
import { checkoutProblem } from "./reviewed-lunch.ts";

function calculateProfileFingerprint(
	key: ArrayBuffer,
	accountId: string,
	profile: FeedrProfile,
) {
	if (!profile.allergies || !profile.dietaryPreferences) return;
	return createHmac("sha256", key)
		.update(
			JSON.stringify([
				accountId,
				profile.allergies.toSorted(),
				profile.dietaryPreferences.toSorted(),
			]),
		)
		.digest();
}

function draftCheckIncomplete(day: LunchDay) {
	if (day.status === "order-unknown" || day.status === "unknown") return true;
	if (day.status !== "scheduled") return false;
	return (
		(day.noDraftReason && "unchecked" in day.noDraftReason) ||
		day.deliveries.some((delivery) => delivery.status === "unknown")
	);
}

function partialMenu(day: LunchAvailability | undefined) {
	if (day?.status === "unknown") return { loadedVendorNames: [] };
	if (day?.status !== "scheduled") return;
	const menus = day.deliveries.flatMap((delivery) => delivery.vendors);
	const checkedVendors = menus.flatMap(({ id, name, mains }) =>
		id && name && mains ? [name] : [],
	);
	if (checkedVendors.length < menus.length)
		return { loadedVendorNames: [...new Set(checkedVendors)] };
}

export function createLunchPlanLoader(
	database: Kysely<Database>,
	profileCheckKey: ArrayBuffer,
): LoadLunchPlan {
	return async (account, saveFeedrSession, verifiedUser) => {
		// A second server can start a refresh while Feedr is responding.
		// Check the revision before saving so a late reply can’t replace the newer plan.
		const planCheck = await database
			.updateTable("account")
			.set((expression) => ({
				plan_revision: expression("plan_revision", "+", 1),
			}))
			.where("id", "=", account.accountId)
			.where("slack_link_id", "=", account.linkId)
			.where("encrypted_feedr_session", "is not", null)
			.returning("plan_revision")
			.executeTakeFirst();
		if (!planCheck) return "stale";

		const user = await readConnectedFeedrUser(
			account,
			saveFeedrSession,
			verifiedUser,
		).catch(() => undefined);
		if (user === "session-expired") return user;
		return database.transaction().execute(async (transaction) => {
			const connection = await transaction
				.selectFrom("account")
				.select("feedr_profile_fingerprint")
				.where("id", "=", account.accountId)
				.where("slack_link_id", "=", account.linkId)
				.where("plan_revision", "=", planCheck.plan_revision)
				.forUpdate()
				.executeTakeFirst();
			if (!connection) return "stale" as const;
			if (!user || (!user.lunchCalendar && !user.lunchOrders)) return;
			const {
				name,
				company,
				office,
				officeId,
				timeZone,
				lunchCalendar,
				lunchOrders,
			} = user;
			const today = Temporal.Instant.fromEpochMilliseconds(Date.now())
				.toZonedDateTimeISO(timeZone)
				.toPlainDate()
				.toString();
			const officeKey = {
				account_id: account.accountId,
				feedr_office_id: officeId,
			};

			const currentProfileFingerprint = calculateProfileFingerprint(
				profileCheckKey,
				account.accountId,
				user.profile,
			);
			const profileChanged =
				currentProfileFingerprint &&
				!connection.feedr_profile_fingerprint?.equals(
					currentProfileFingerprint,
				);

			// After delivery, keep only purchases whose acceptance or price is still unknown.
			await transaction
				.deleteFrom("review_part")
				.where((where) => where.and(officeKey))
				.where("delivery_date", "<", sql<Date>`${today}::date`)
				.where("next_feedr_purchase_status_check_at", "is", null)
				.execute();
			await transaction
				.deleteFrom("lunch")
				.where((where) => where.and(officeKey))
				.where("delivery_date", "<", sql<Date>`${today}::date`)
				.execute();
			const savedLunches = await transaction
				.selectFrom("lunch")
				.select([
					sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
					"draft_order",
					"last_verified_feedr_order",
				])
				.where((where) => where.and(officeKey))
				.execute();
			const previousOrders = new Map<string, LunchOrder>();
			const savedDrafts = new Map<string, SavedDraft>();
			for (const lunch of savedLunches) {
				if (lunch.last_verified_feedr_order)
					previousOrders.set(lunch.date, lunch.last_verified_feedr_order);
				if (lunch.draft_order) {
					const draft = savedDraftSchema.safeParse(lunch.draft_order);
					if (draft.success) savedDrafts.set(lunch.date, draft.data);
				}
			}
			// A missing calendar entry tells us nothing about whether lunch was cancelled.
			const calendar = new Map(
				lunchCalendar?.map((day) => [day.date.toString(), day]),
			);
			for (const date of savedDrafts.keys()) {
				if (!calendar.has(date))
					calendar.set(date, {
						date: Temporal.PlainDate.from(date),
						status: "unknown",
					});
			}
			const confirmations = await transaction
				.selectFrom("review_part")
				.select([
					sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
					"review_snapshot",
					"feedr_purchase_status",
					"feedr_purchase_evidence",
				])
				.where((where) => where.and(officeKey))
				.where("confirmed_at", "is not", null)
				.orderBy("confirmed_at")
				.execute();
			const latestPurchases = new Map(
				confirmations.map((review) => [review.date, review]),
			);
			const receiptItemsByDate = new Map<string, OrderedItem[]>();
			for (const [date, purchase] of latestPurchases) {
				const receipt = purchase.feedr_purchase_evidence?.receipt;
				if (receipt && !previousOrders.has(date))
					receiptItemsByDate.set(
						date,
						receiptItems(purchase.review_snapshot, receipt),
					);
			}
			const { days: checkedDays, verifiedOrders } = reconcileLunchOrders(
				[...calendar.values()],
				lunchOrders,
				previousOrders,
				today,
				user.profile,
				receiptItemsByDate,
			);
			const days = checkedDays.map((day): LunchDay => {
				const date = day.date.toString();
				const lunch =
					day.status === "scheduled"
						? prepareDraft(day, user.profile, {
								previousDraft: savedDrafts.get(date),
								profileChanged,
							})
						: day;
				return {
					...lunch,
					...(day.status === "scheduled" &&
						lunch.status === "draft" && {
							checkoutProblem: checkoutProblem(user, day, lunch.items),
						}),
					partialMenu: partialMenu(calendar.get(date)),
				};
			});
			const hasFailedChecks =
				!lunchCalendar ||
				!lunchOrders ||
				!currentProfileFingerprint ||
				user.hasLunchReadErrors ||
				days.some((day) => day.partialMenu || draftCheckIncomplete(day));

			const updatedLunches: Insertable<Database["lunch"]>[] = [];
			const obsoleteDraftDates: string[] = [];
			const draftsToRecheck = new Set(savedDrafts.keys());
			for (const day of days) {
				if (!lunchOrders || draftCheckIncomplete(day)) continue;
				const date = day.date.toString();
				draftsToRecheck.delete(date);
				const verifiedOrder = verifiedOrders.get(date);
				if (verifiedOrder || day.status === "draft") {
					updatedLunches.push({
						...officeKey,
						delivery_date: date,
						draft_order:
							day.status === "draft"
								? JSON.stringify(draftSnapshot(day))
								: null,
						last_verified_feedr_order: verifiedOrder
							? JSON.stringify(verifiedOrder)
							: null,
					});
				} else if (savedDrafts.has(date)) {
					obsoleteDraftDates.push(date);
				}
			}
			if (profileChanged) {
				// A failed menu read leaves the previous draft in place. Reconsider
				// it against the new restrictions the next time Feedr responds.
				await transaction
					.updateTable("account")
					.set({
						feedr_profile_fingerprint: draftsToRecheck.size
							? null
							: currentProfileFingerprint,
					})
					.where("id", "=", account.accountId)
					.execute();
			}
			if (obsoleteDraftDates.length) {
				await transaction
					.deleteFrom("lunch")
					.where((where) => where.and(officeKey))
					.where(
						"delivery_date",
						"in",
						obsoleteDraftDates.map((date) => sql<Date>`${date}::date`),
					)
					.execute();
			}
			if (updatedLunches.length) {
				await transaction
					.insertInto("lunch")
					.values(updatedLunches)
					.onConflict((conflict) =>
						conflict
							.columns(["account_id", "feedr_office_id", "delivery_date"])
							.doUpdateSet(({ ref }) => ({
								draft_order: ref("excluded.draft_order"),
								last_verified_feedr_order: ref(
									"excluded.last_verified_feedr_order",
								),
							})),
					)
					.execute();
			}
			// Keep the exact reviewed items visible until Feedr accounts for them.
			// The calendar can omit a day, and order history can lag behind the receipt.
			const planByDate = new Map(days.map((day) => [day.date.toString(), day]));
			for (const [date, purchase] of latestPurchases) {
				const day = planByDate.get(date);
				const status = purchase.feedr_purchase_status;
				if (!status) continue;
				if (status === "refused" || status === "not-sent") {
					if (day && day.status !== "ordered" && day.status !== "cancelled")
						day.previousAttempt = status;
					continue;
				}
				if (
					status === "ordered" &&
					(day?.status === "ordered" || day?.status === "cancelled")
				)
					continue;
				const menu = calendar.get(date);
				planByDate.set(date, {
					status: "purchase",
					date: Temporal.PlainDate.from(date),
					feedrMenuDate:
						menu?.status === "scheduled" ? menu.feedrMenuDate : undefined,
					purchaseStatus: status,
					review: purchase.review_snapshot,
					evidence: purchase.feedr_purchase_evidence,
					foodWarnings: day && "foodWarnings" in day ? day.foodWarnings : [],
				});
			}
			return {
				account: { name, company, office, officeId },
				days: [...planByDate.values()].sort((a, b) =>
					Temporal.PlainDate.compare(a.date, b.date),
				),
				hasFailedChecks,
			};
		});
	};
}
