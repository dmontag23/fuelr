import { type Kysely, sql } from "kysely";
import type { LoadLunchPlan } from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import { readConnectedFeedrUser } from "#src/feedr/account.ts";
import { reconcileLunchOrders } from "./orders.ts";

export function createLunchPlanLoader(
	database: Kysely<Database>,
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
			await transaction
				.selectFrom("account")
				.select("id")
				.where("id", "=", account.accountId)
				.where("slack_link_id", "=", account.linkId)
				.where("encrypted_feedr_session", "is not", null)
				.forUpdate()
				.executeTakeFirstOrThrow();

			await transaction
				.deleteFrom("lunch")
				.where((where) => where.and(officeKey))
				.where("delivery_date", "<", sql<Date>`${today}::date`)
				.execute();
			const savedLunches = await transaction
				.selectFrom("lunch")
				.select([
					sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
					"last_verified_feedr_order",
					"feedr_order_last_verified_at",
				])
				.where((where) => where.and(officeKey))
				.execute();
			const previousChecks = new Map(
				savedLunches.map((lunch) => [
					lunch.date,
					{
						order: lunch.last_verified_feedr_order,
						checkedAt: lunch.feedr_order_last_verified_at,
					},
				]),
			);
			const { days, verifiedOrders } = reconcileLunchOrders(
				lunchCalendar,
				lunchOrders,
				previousChecks,
				today,
				user.profile,
			);
			if (!days.length && (!lunchCalendar || !lunchOrders))
				throw new Error("Feedr did not return the lunch plan.");
			if (verifiedOrders.size) {
				await transaction
					.insertInto("lunch")
					.values(
						Array.from(verifiedOrders, ([date, check]) => ({
							...officeKey,
							delivery_date: date,
							last_verified_feedr_order: JSON.stringify(check.order),
							feedr_order_last_verified_at: check.checkedAt,
						})),
					)
					.onConflict((conflict) =>
						conflict
							.columns(["account_id", "feedr_office_id", "delivery_date"])
							.doUpdateSet(({ ref }) => ({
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
