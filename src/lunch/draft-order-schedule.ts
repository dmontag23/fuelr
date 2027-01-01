import type { Kysely } from "kysely";
import type {
	AccountAccess,
	SlackMember,
} from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";

export const defaultDraftOrderScheduleTime = "09:00";

export interface DraftOrderSchedule {
	timeZone: string;
	time: string | null;
}

export function nextDraftOrderCheck(
	time: string | null,
	timeZone: string,
): Date | null {
	if (!time) return null;
	const now = Temporal.Instant.fromEpochMilliseconds(Date.now());
	const today = now.toZonedDateTimeISO(timeZone).toPlainDate();
	const officeTime = { timeZone, plainTime: time };
	// Rebuild the local time for each date. A clock change can make the
	// interval between two 09:00 checks shorter or longer than 24 hours.
	let next = today.toZonedDateTime(officeTime);
	if (next.epochMilliseconds <= now.epochMilliseconds)
		next = today.add({ days: 1 }).toZonedDateTime(officeTime);
	return new Date(next.epochMilliseconds);
}

export interface ScheduledDraftOrderCheck {
	scheduleTime: string;
	retryAt: Date;
}

export type ScheduledDraftOrderResult = Awaited<
	ReturnType<AccountAccess["prepareScheduledDraftOrders"]>
>;

export async function prepareDueDraftOrders(
	database: Kysely<Database>,
	accounts: Pick<AccountAccess, "prepareScheduledDraftOrders">,
	workspaceId: string,
	updateHome: (
		member: SlackMember,
		result: ScheduledDraftOrderResult,
	) => Promise<void>,
) {
	const now = new Date();
	const retryAt = new Date(now.getTime() + 5 * 60_000);
	// Move the next check five minutes ahead so another server won’t start
	// the same work. If this server stops, a retry is already scheduled.
	const dueAccounts = await database
		.updateTable("account")
		.set({ next_draft_order_check_at: retryAt })
		.where(
			"id",
			"in",
			database
				.selectFrom("account")
				.select("id")
				.where("slack_workspace_id", "=", workspaceId)
				.where("next_draft_order_check_at", "<=", now)
				.orderBy("next_draft_order_check_at")
				.limit(5)
				.forUpdate()
				.skipLocked(),
		)
		.returning(["slack_user_id", "slack_link_id", "draft_order_schedule_time"])
		.execute();
	let failedLunchChecks = 0;
	let failedHomeUpdates = 0;
	await Promise.all(
		dueAccounts.map(
			async ({ slack_user_id, slack_link_id, draft_order_schedule_time }) => {
				if (!slack_user_id || !slack_link_id || !draft_order_schedule_time)
					return;
				const member = { workspaceId, userId: slack_user_id };
				let result: ScheduledDraftOrderResult;
				try {
					result = await accounts.prepareScheduledDraftOrders(
						member,
						slack_link_id,
						{ scheduleTime: draft_order_schedule_time, retryAt },
					);
				} catch {
					failedLunchChecks++;
					return;
				}
				if (
					result.status === "unavailable" ||
					(result.status === "ready" && result.data.hasFailedChecks)
				)
					failedLunchChecks++;
				try {
					await updateHome(member, result);
				} catch {
					failedHomeUpdates++;
				}
			},
		),
	);
	if (failedLunchChecks || failedHomeUpdates)
		console.error("Scheduled draft order checks failed.", {
			accounts: dueAccounts.length,
			failedLunchChecks,
			failedHomeUpdates,
		});
}
