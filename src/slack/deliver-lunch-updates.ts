import { randomUUID } from "node:crypto";
import {
	type BlockButtonAction,
	type BlockOverflowAction,
	webApi,
} from "@slack/bolt";
import { type Kysely, type Selectable, sql } from "kysely";
import { z } from "zod";
import type { AccountAccess } from "#src/accounts/account-access.ts";
import type { Database } from "#src/database/postgres.ts";
import type { LunchPlan } from "#src/lunch/plan.ts";
import {
	lunchUpdateMessage,
	outdatedLunchUpdateNotice,
	pendingLunchSummaries,
} from "./lunch-updates.ts";

const retryDelayMs = 60_000;
type UnconfirmedSlackPost = NonNullable<
	Selectable<Database["lunch_update"]>["unconfirmed_slack_post"]
>;

interface Delivery {
	channel: string;
	userId: string;
	linkId: string;
	notificationGroupId: string;
	reservedUntil: Date;
	messageTs: string | null;
	unconfirmedPost: UnconfirmedSlackPost | null;
}

// The same group ID is in every date's row and in the message’s actions block.
// Look up one exact message to remove its buttons. Only search a time window
// when Slack didn't return a timestamp for a post.
async function findPostedMessage(
	client: webApi.WebClient,
	botId: string,
	delivery: Delivery,
	messageTsOrAttempt: string | UnconfirmedSlackPost,
) {
	const range =
		typeof messageTsOrAttempt === "string"
			? { oldest: messageTsOrAttempt, latest: messageTsOrAttempt, limit: 1 }
			: {
					oldest: String(
						Math.floor(messageTsOrAttempt.startedAtMs / 1000) - 60,
					),
					latest: String(
						Math.floor(messageTsOrAttempt.startedAtMs / 1000) + 60,
					),
					limit: 100,
				};
	let cursor: string | undefined;
	do {
		const page = await client.conversations.history({
			channel: delivery.channel,
			...range,
			inclusive: true,
			cursor,
		});
		if (!page.ok || !Array.isArray(page.messages))
			throw new Error("Slack didn’t return the private message history.");
		const original = page.messages.find(
			(message) =>
				message.bot_id === botId &&
				(typeof messageTsOrAttempt !== "string" ||
					message.ts === messageTsOrAttempt) &&
				message.blocks?.some(
					(block) => block.block_id === delivery.notificationGroupId,
				),
		);
		if (original) {
			if (!original.ts) throw new Error("Slack omitted the message timestamp.");
			return { ts: original.ts, text: original.text };
		}
		const next = page.response_metadata?.next_cursor;
		if (
			("is_limited" in page && page.is_limited) ||
			(page.has_more && !next) ||
			(next && next === cursor)
		)
			throw new Error("Slack returned an incomplete message history.");
		cursor = next;
	} while (cursor);
}

export function createLunchUpdateDelivery(
	database: Kysely<Database>,
	accounts: Pick<AccountAccess, "getMemberPlan">,
	client: webApi.WebClient,
	{
		workspaceId,
		botId,
		slackHomeUrl,
	}: {
		workspaceId: string;
		botId: string;
		slackHomeUrl: string;
	},
) {
	const dueUpdates = (connection: Kysely<Database>) =>
		connection
			.selectFrom("lunch_update")
			.innerJoin("account", "account.id", "lunch_update.account_id")
			.where("slack_workspace_id", "=", workspaceId)
			.where("slack_dm_channel_id", "is not", null)
			.where((where) =>
				where.or([
					where("encrypted_feedr_session", "is not", null),
					where("slack_message_ts", "is not", null),
					where("unconfirmed_slack_post", "is not", null),
				]),
			)
			.where("next_slack_action_at", "<=", new Date());

	// Reserve the whole summary. Never hold a database transaction open
	// while waiting for Feedr or Slack, even when two servers wake together.
	async function reserveDelivery(
		notificationGroupId: string,
	): Promise<Delivery | undefined> {
		return database.transaction().execute(async (transaction) => {
			const account = await dueUpdates(transaction)
				.select(["slack_user_id", "slack_dm_channel_id", "slack_link_id"])
				.where("notification_group_id", "=", notificationGroupId)
				.limit(1)
				.forUpdate()
				.skipLocked()
				.executeTakeFirst();
			if (
				!account?.slack_user_id ||
				!account.slack_link_id ||
				!account.slack_dm_channel_id
			)
				return;
			const reservedUntil = new Date(Date.now() + retryDelayMs);
			const reservation = await transaction
				.updateTable("lunch_update")
				.set({ next_slack_action_at: reservedUntil })
				.where("notification_group_id", "=", notificationGroupId)
				.returning(["unconfirmed_slack_post", "slack_message_ts"])
				.executeTakeFirst();
			if (!reservation) return;
			return {
				notificationGroupId,
				reservedUntil,
				userId: account.slack_user_id,
				channel: account.slack_dm_channel_id,
				linkId: account.slack_link_id,
				messageTs: reservation.slack_message_ts,
				unconfirmedPost: reservation.unconfirmed_slack_post,
			};
		});
	}

	function reservation(delivery: Delivery) {
		return {
			notification_group_id: delivery.notificationGroupId,
			next_slack_action_at: delivery.reservedUntil,
		};
	}

	async function recordDelivery(
		delivery: Delivery,
		messageTs: string,
		attempt: UnconfirmedSlackPost,
	) {
		// A user may have skipped a date while Slack was accepting the message.
		const deadline = attempt.firstOrderDeadlineMs
			? new Date(attempt.firstOrderDeadlineMs)
			: null;
		await database
			.updateTable("lunch_update")
			.set({
				slack_message_ts: messageTs,
				unconfirmed_slack_post: null,
				next_slack_action_at: sql<Date | null>`case when lunch_change is null then ${new Date()}::timestamptz else ${deadline}::timestamptz end`,
			})
			.where((where) => where.and(reservation(delivery)))
			.execute();
	}

	async function retireButtons(delivery: Delivery, messageTs: string) {
		try {
			// One change can retire a message covering several dates. Keep the
			// original text without implying that every lunch was ordered.
			const original = await findPostedMessage(
				client,
				botId,
				delivery,
				messageTs,
			);
			if (original) {
				if (!original.text)
					throw new Error("Slack omitted the lunch update text.");
				await client.chat.update({
					channel: delivery.channel,
					ts: messageTs,
					text: `${outdatedLunchUpdateNotice}\n\n${original.text}`,
					blocks: [],
					parse: "none",
				});
			}
		} catch (error) {
			if (
				!(
					error instanceof webApi.WebAPIPlatformError &&
					error.data.error === "message_not_found"
				)
			)
				throw error;
		}
		await database
			.deleteFrom("lunch_update")
			.where("notification_group_id", "=", delivery.notificationGroupId)
			.where("slack_message_ts", "=", messageTs)
			.execute();
	}

	async function startPost(delivery: Delivery, plan: LunchPlan) {
		return database.transaction().execute(async (transaction) => {
			const account = await transaction
				.selectFrom("account")
				.select("id")
				.where("slack_link_id", "=", delivery.linkId)
				.where("slack_workspace_id", "=", workspaceId)
				.where("slack_user_id", "=", delivery.userId)
				.where("slack_dm_channel_id", "=", delivery.channel)
				.where("private_lunch_updates_enabled", "=", true)
				.where("encrypted_feedr_session", "is not", null)
				.forUpdate()
				.executeTakeFirst();
			if (!account) return;
			const rows = await transaction
				.selectFrom("lunch_update")
				.select(sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"))
				.where("account_id", "=", account.id)
				.where((where) => where.and(reservation(delivery)))
				.where("lunch_change", "is not", null)
				.where("next_slack_action_at", ">", new Date())
				.forUpdate()
				.execute();
			if (!rows.length) return;
			const dates = new Set(rows.map((row) => row.date));
			const summary = pendingLunchSummaries(plan, dates).find(
				(group) => group.notificationGroupId === delivery.notificationGroupId,
			);
			if (!summary) return;
			// If Monday's menu failed to load, send Tuesday now and give
			// Monday its own group so it can still be sent when verified.
			if (summary.lunches.length !== rows.length) {
				await transaction
					.updateTable("lunch_update")
					.set({ notification_group_id: randomUUID() })
					.where((where) => where.and(reservation(delivery)))
					.where(
						"delivery_date",
						"not in",
						summary.lunches.map(
							(lunch) => sql<Date>`${lunch.date.toString()}::date`,
						),
					)
					.execute();
			}
			const deadlines = summary.lunches.flatMap((lunch) =>
				lunch.status === "draft"
					? lunch.deadlines.map((deadline) => deadline.epochMilliseconds)
					: [],
			);
			const attempt: UnconfirmedSlackPost = {
				startedAtMs: Date.now(),
				firstOrderDeadlineMs: deadlines.length
					? Math.min(...deadlines)
					: undefined,
			};
			const reservedUntil = new Date(attempt.startedAtMs + retryDelayMs);
			await transaction
				.updateTable("lunch_update")
				.set({
					unconfirmed_slack_post: JSON.stringify(attempt),
					next_slack_action_at: reservedUntil,
				})
				.where((where) => where.and(reservation(delivery)))
				.execute();
			return { summary, attempt, reservedUntil };
		});
	}

	// A refusal means Slack definitely did not post the message. A network
	// timeout leaves the send time intact so the next attempt checks history.
	async function resetUnsentMessage(delivery: Delivery) {
		return database.transaction().execute(async (transaction) => {
			const unsent = await transaction
				.updateTable("lunch_update")
				.set({ unconfirmed_slack_post: null })
				.where((where) => where.and(reservation(delivery)))
				.returning("lunch_change")
				.execute();
			await transaction
				.deleteFrom("lunch_update")
				.where((where) => where.and(reservation(delivery)))
				.where("lunch_change", "is", null)
				.execute();
			return unsent.some((row) => row.lunch_change);
		});
	}

	async function deliver(delivery: Delivery, currentPlan?: LunchPlan) {
		if (delivery.messageTs) return retireButtons(delivery, delivery.messageTs);
		if (delivery.unconfirmedPost) {
			const original = await findPostedMessage(
				client,
				botId,
				delivery,
				delivery.unconfirmedPost,
			);
			if (original)
				return recordDelivery(delivery, original.ts, delivery.unconfirmedPost);
			if (!(await resetUnsentMessage(delivery))) return;
		}
		if (!currentPlan) {
			const result = await accounts.getMemberPlan(
				{ workspaceId, userId: delivery.userId },
				delivery.linkId,
			);
			if (result.status !== "ready") return;
			currentPlan = result.data;
		}
		const post = await startPost(delivery, currentPlan);
		if (!post) return;
		delivery.reservedUntil = post.reservedUntil;
		const reply = await client.chat
			.postMessage(
				lunchUpdateMessage(post.summary, {
					channel: delivery.channel,
					slackHomeUrl,
				}),
			)
			.catch(async (error) => {
				// Slack can return an internal error after accepting the message.
				if (
					(error instanceof webApi.WebAPIPlatformError &&
						error.data.error !== "internal_error" &&
						error.data.error !== "fatal_error") ||
					error instanceof webApi.WebAPIRateLimitedError
				) {
					await resetUnsentMessage(delivery);
				}
				throw error;
			});
		if (!reply.ok || reply.channel !== delivery.channel || !reply.ts)
			throw new Error("Slack didn’t confirm which message it posted.");
		await recordDelivery(delivery, reply.ts, post.attempt);
	}

	async function deliverLunchUpdates(currentPlan?: LunchPlan) {
		const groups = currentPlan
			? pendingLunchSummaries(currentPlan).map(
					(group) => group.notificationGroupId,
				)
			: (
					await dueUpdates(database)
						.select("notification_group_id")
						.groupBy("notification_group_id")
						.orderBy(sql`min(next_slack_action_at)`)
						.limit(5)
						.execute()
				).map((row) => row.notification_group_id);
		const results = await Promise.allSettled(
			groups.map(async (groupId) => {
				const delivery = await reserveDelivery(groupId);
				if (!delivery) return;
				try {
					await deliver(delivery, currentPlan);
				} catch (error) {
					if (error instanceof webApi.WebAPIRateLimitedError)
						await database
							.updateTable("lunch_update")
							.set({
								next_slack_action_at: new Date(
									Date.now() + error.retryAfter * 1000,
								),
							})
							.where((where) => where.and(reservation(delivery)))
							.execute();
					throw error;
				}
			}),
		);
		const failed = results.filter(
			(result) => result.status === "rejected",
		).length;
		if (failed)
			console.error("Could not finish delivering private lunch updates.", {
				failed,
			});
	}

	// A Slack action comes from a particular message, not necessarily the
	// account connected now. Only offer dates that were in that message.
	async function getLunchMessage(
		body: BlockButtonAction | BlockOverflowAction,
	) {
		const groupId = z.uuid().safeParse(body.actions[0]?.block_id);
		const channel = body.channel?.id;
		const messageTs = body.message?.ts;
		if (!groupId.success || !channel || !messageTs) return;
		const rows = await database
			.selectFrom("lunch_update")
			.innerJoin("account", "account.id", "lunch_update.account_id")
			.select([
				"slack_link_id",
				"lunch_change",
				"slack_message_ts",
				"unconfirmed_slack_post",
				sql<string>`to_char(delivery_date,'YYYY-MM-DD')`.as("date"),
			])
			.where("slack_workspace_id", "=", workspaceId)
			.where("slack_user_id", "=", body.user.id)
			.where("slack_dm_channel_id", "=", channel)
			.where("private_lunch_updates_enabled", "=", true)
			.where("notification_group_id", "=", groupId.data)
			.orderBy("delivery_date")
			.execute();
		const first = rows[0];
		if (!first?.slack_link_id || rows.some((row) => !row.lunch_change)) return;
		if (
			first.slack_message_ts !== messageTs &&
			(first.slack_message_ts ||
				!first.unconfirmed_slack_post ||
				body.message?.bot_id !== botId)
		)
			return;
		const datesToReview =
			rows.length === 1 && first.lunch_change?.kind === "order-changed"
				? [first.date]
				: rows
						.filter((row) => row.lunch_change?.kind.startsWith("draft-"))
						.map((row) => row.date);
		return { linkId: first.slack_link_id, datesToReview };
	}

	return { deliverLunchUpdates, getLunchMessage };
}
