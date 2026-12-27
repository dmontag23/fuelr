import { createHmac } from "node:crypto";
import { type Insertable, type Kysely, sql } from "kysely";
import type { LoadLunchPlan } from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import { readConnectedFeedrUser } from "#src/feedr/account.ts";
import { type OrderCheck, reconcileLunchOrders } from "./orders.ts";
import {
	draftSnapshot,
	type LunchDay,
	type SavedDraft,
	savedDraftSchema,
} from "./plan.ts";
import { prepareDraft } from "./prepare-draft.ts";
import type { FeedrProfile } from "./restrictions.ts";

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

export function createLunchPlanLoader(
	database: Kysely<Database>,
	profileCheckKey: ArrayBuffer,
): LoadLunchPlan {
	return async (account, saveFeedrSession, verifiedUser) => {
		const user = await readConnectedFeedrUser(
			account,
			saveFeedrSession,
			verifiedUser,
		);
		if (user === "session-expired") return user;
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

		const days = await database.transaction().execute(async (transaction) => {
			// Someone may have switched accounts or disconnected during the Feedr read.
			const connection = await transaction
				.selectFrom("account")
				.select("feedr_profile_fingerprint")
				.where("id", "=", account.accountId)
				.where("slack_link_id", "=", account.linkId)
				.where("encrypted_feedr_session", "is not", null)
				.forUpdate()
				.executeTakeFirstOrThrow();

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
					"feedr_order_last_verified_at",
				])
				.where((where) => where.and(officeKey))
				.execute();
			const previousOrderChecks = new Map<string, OrderCheck>();
			const savedDrafts = new Map<string, SavedDraft>();
			for (const lunch of savedLunches) {
				if (lunch.last_verified_feedr_order) {
					previousOrderChecks.set(lunch.date, {
						order: lunch.last_verified_feedr_order,
						checkedAt: lunch.feedr_order_last_verified_at,
					});
				}
				if (lunch.draft_order) {
					const draft = savedDraftSchema.safeParse(lunch.draft_order);
					if (draft.success) savedDrafts.set(lunch.date, draft.data);
				}
			}
			const { days: checkedDays, verifiedOrders } = reconcileLunchOrders(
				lunchCalendar,
				lunchOrders,
				previousOrderChecks,
				today,
				user.profile,
			);
			if (!checkedDays.length && (!lunchCalendar || !lunchOrders))
				throw new Error("Feedr did not return the lunch plan.");
			const days = checkedDays.map((day) => {
				if (day.status !== "scheduled") return day;
				const previousDraft = savedDrafts.get(day.date.toString());
				return prepareDraft(day, user.profile, previousDraft, profileChanged);
			});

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
							? JSON.stringify(verifiedOrder.order)
							: null,
						feedr_order_last_verified_at: lunchOrders.checkedAt,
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
								feedr_order_last_verified_at: ref(
									"excluded.feedr_order_last_verified_at",
								),
							})),
					)
					.execute();
			}
			return days;
		});
		return { account: { name, company, office, officeId }, days };
	};
}
