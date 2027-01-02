import { randomUUID } from "node:crypto";
import {
	type Kysely,
	type Selectable,
	sql,
	type Transaction,
	type Updateable,
} from "kysely";
import { DatabaseError } from "pg";
import type { Database } from "#src/database/postgres.ts";
import { readFeedrUserAndSession } from "#src/feedr/account.ts";
import {
	checkOrderReceipt,
	findPurchaseTransaction,
	placeOrder,
} from "#src/feedr/checkout.ts";
import {
	FeedrPaymentRequired,
	readWithFeedrSession,
} from "#src/feedr/graphql.ts";
import { readConnectedMenu } from "#src/feedr/lunch-menu.ts";
import { readConnectedProfile } from "#src/feedr/profile.ts";
import type { LunchAvailability } from "#src/lunch/availability.ts";
import {
	type DraftOrderSchedule,
	defaultDraftOrderScheduleTime,
	nextDraftOrderCheck,
	type ScheduledDraftOrderCheck,
} from "#src/lunch/draft-order-schedule.ts";
import { discardLunchUpdates } from "#src/lunch/lunch-updates.ts";
import type { MenuRequest } from "#src/lunch/menu.ts";
import type { OfficeDaysChange } from "#src/lunch/office-days.ts";
import type { LunchOrderHistory } from "#src/lunch/orders.ts";
import type {
	LunchDay,
	LunchPlan,
	NutritionGoalChanges,
} from "#src/lunch/plan.ts";
import type { FeedrProfile } from "#src/lunch/restrictions.ts";
import type { CheckedPurchase } from "#src/lunch/reviewed-lunch.ts";
import {
	decryptFeedrSession,
	encryptFeedrSession,
} from "./feedr-session-encryption.ts";

export interface SlackMember {
	workspaceId: string;
	userId: string;
	dmChannelId?: string;
}

export interface VerifiedFeedrAccount {
	companyId: string;
	userId: string;
	feedrSession: string;
}

export type FeedrSignIn = VerifiedFeedrAccount & { timeZone: string };

export interface FeedrLink {
	linkId: string;
	sessionExpired: boolean;
}

export type VerifiedFeedrUser = LunchPlan["account"] & {
	companyId: string;
	userId: string;
	timeZone: string;
	checkoutProblem?: "personal-credit" | "credit-settings";
	hasLunchReadErrors?: boolean;
	lunchCalendar: readonly LunchAvailability[] | undefined;
	lunchOrders: LunchOrderHistory | undefined;
	profile: FeedrProfile;
};

export interface ConnectedAccount extends VerifiedFeedrAccount {
	accountId: string;
	linkId: string;
}

type ReadConnectedAccount<T> = (
	account: ConnectedAccount,
	saveFeedrSession: (session: string) => Promise<void>,
) => Promise<T | "session-expired" | "stale" | undefined>;

export type LoadLunchPlan = (
	account: ConnectedAccount,
	saveFeedrSession: (session: string) => Promise<void>,
	verifiedUser?: VerifiedFeedrUser,
	request?: NutritionGoalChanges | OfficeDaysChange | ScheduledDraftOrderCheck,
) => Promise<LunchPlan | "session-expired" | "stale" | undefined>;
export type SignInResult =
	"connected" | "already-linked" | "different-account" | "superseded";
export type AccountAccess = ReturnType<typeof createAccountAccess>;

const disconnectedAccountFields = {
	slack_workspace_id: null,
	slack_user_id: null,
	slack_dm_channel_id: null,
	slack_link_id: null,
	slack_linked_at: null,
	encrypted_feedr_session: null,
	next_draft_order_check_at: null,
} satisfies Updateable<Database["account"]>;

async function discardOpenReviewsAndUpdates(
	transaction: Transaction<Database>,
	accountId: string,
	linkId: string,
) {
	await transaction
		.deleteFrom("review_part")
		.where("slack_link_id", "=", linkId)
		.where((where) =>
			where.or([
				where("confirmed_at", "is", null),
				where("feedr_purchase_status", "=", "checking"),
			]),
		)
		.execute();
	await transaction
		.deleteFrom("lunch_update")
		.where("account_id", "=", accountId)
		.execute();
}

export function createAccountAccess(
	database: Kysely<Database>,
	feedrSessionKey: CryptoKey,
	loadLunchPlan: LoadLunchPlan,
) {
	function memberAccount(member: SlackMember) {
		return database
			.selectFrom("account")
			.where("slack_workspace_id", "=", member.workspaceId)
			.where("slack_user_id", "=", member.userId);
	}

	async function currentLink(member: SlackMember) {
		const row = await memberAccount(member)
			.select((select) => [
				"slack_link_id",
				"slack_dm_channel_id",
				"private_lunch_updates_enabled",
				select("encrypted_feedr_session", "is", null).as("sessionExpired"),
			])
			.executeTakeFirst();
		if (row?.slack_link_id)
			return {
				linkId: row.slack_link_id,
				sessionExpired: Boolean(row.sessionExpired),
				dmChannelId: row.slack_dm_channel_id ?? undefined,
				privateLunchUpdatesEnabled: row.private_lunch_updates_enabled,
			};
	}

	async function setPrivateLunchUpdates(
		member: SlackMember,
		linkId: string,
		enabled: boolean,
	) {
		return database.transaction().execute(async (transaction) => {
			const account = await transaction
				.updateTable("account")
				.set({ private_lunch_updates_enabled: enabled })
				.where("slack_workspace_id", "=", member.workspaceId)
				.where("slack_user_id", "=", member.userId)
				.where("slack_link_id", "=", linkId)
				.returning("id")
				.executeTakeFirst();
			if (!account) return false;
			if (!enabled) await discardLunchUpdates(transaction, account.id);
			return true;
		});
	}

	async function disconnect(member: SlackMember, expectedLinkId: string) {
		return database.transaction().execute(async (transaction) => {
			const result = await transaction
				.updateTable("account")
				.set(disconnectedAccountFields)
				.where("slack_workspace_id", "=", member.workspaceId)
				.where("slack_user_id", "=", member.userId)
				.where("slack_link_id", "=", expectedLinkId)
				.returning("id")
				.executeTakeFirst();
			if (!result) return false;
			await discardOpenReviewsAndUpdates(
				transaction,
				result.id,
				expectedLinkId,
			);
			return true;
		});
	}

	async function connect(
		member: SlackMember,
		verified: FeedrSignIn,
		expectedLink?: FeedrLink,
	): Promise<SignInResult> {
		const feedrIdentity = {
			feedr_company_id: verified.companyId,
			feedr_user_id: verified.userId,
		};
		const slackIdentity = {
			slack_workspace_id: member.workspaceId,
			slack_user_id: member.userId,
		};
		const link = {
			...slackIdentity,
			slack_link_id: expectedLink?.sessionExpired
				? expectedLink.linkId
				: randomUUID(),
		};
		const connection = {
			...link,
			slack_dm_channel_id: member.dmChannelId,
			office_time_zone: verified.timeZone,
			slack_linked_at: sql<Date>`current_timestamp`,
			encrypted_feedr_session: await encryptFeedrSession(
				feedrSessionKey,
				{ ...feedrIdentity, ...link },
				verified.feedrSession,
			),
		};
		try {
			return await database.transaction().execute(async (transaction) => {
				// If two people each try to switch to the other’s Feedr account,
				// lock both accounts in ID order so the requests can’t deadlock.
				const accounts = await transaction
					.selectFrom("account")
					.select((select) => [
						"id",
						"slack_link_id",
						"draft_order_schedule_time",
						select("encrypted_feedr_session", "is", null).as("sessionExpired"),
						select.and(slackIdentity).as("isCurrent"),
						select.and(feedrIdentity).as("isTarget"),
					])
					.where((where) =>
						where.or([where.and(slackIdentity), where.and(feedrIdentity)]),
					)
					.orderBy("id")
					.forUpdate()
					.execute();
				const currentAccount = accounts.find((account) => account.isCurrent);
				if (
					currentAccount?.slack_link_id !== expectedLink?.linkId ||
					currentAccount?.sessionExpired !== expectedLink?.sessionExpired
				)
					return "superseded";
				// Expiry pauses access. Only the original account can resume this link.
				if (currentAccount?.sessionExpired && !currentAccount.isTarget)
					return "different-account";
				const requestedAccount = accounts.find((account) => account.isTarget);
				if (requestedAccount?.slack_link_id && !requestedAccount.isCurrent)
					return "already-linked";

				if (currentAccount?.slack_link_id && !currentAccount.sessionExpired)
					await discardOpenReviewsAndUpdates(
						transaction,
						currentAccount.id,
						currentAccount.slack_link_id,
					);
				if (currentAccount && !currentAccount.isTarget) {
					await transaction
						.updateTable("account")
						.set(disconnectedAccountFields)
						.where("id", "=", currentAccount.id)
						.execute();
				}
				if (requestedAccount) {
					await transaction
						.updateTable("account")
						.set({
							...connection,
							// Reconnecting after expiry keeps the original link and its start time.
							slack_linked_at: currentAccount?.sessionExpired
								? undefined
								: connection.slack_linked_at,
							next_draft_order_check_at: nextDraftOrderCheck(
								requestedAccount.draft_order_schedule_time,
								verified.timeZone,
							),
						})
						.where("id", "=", requestedAccount.id)
						.execute();
					await transaction
						.updateTable("review_part")
						.set({
							next_feedr_purchase_status_check_at: sql<Date>`current_timestamp`,
						})
						.where("account_id", "=", requestedAccount.id)
						.where("feedr_purchase_status", "in", ["pending", "awaiting-price"])
						.execute();
				} else {
					await transaction
						.insertInto("account")
						.values({
							...feedrIdentity,
							...connection,
							draft_order_schedule_time: defaultDraftOrderScheduleTime,
							next_draft_order_check_at: nextDraftOrderCheck(
								defaultDraftOrderScheduleTime,
								verified.timeZone,
							),
						})
						.execute();
				}
				return "connected";
			});
		} catch (error) {
			// There's no row to lock for a new Feedr account. If someone else
			// connects it first, PostgreSQL restores the member’s original connection, if any.
			if (!(error instanceof DatabaseError) || error.code !== "23505")
				throw error;
			if (error.constraint === "one_link_per_slack_member") return "superseded";
			if (error.constraint === "one_link_per_feedr_account") {
				return (await currentLink(member))?.linkId === expectedLink?.linkId
					? "already-linked"
					: "superseded";
			}
			throw error;
		}
	}

	async function loadConnectedLunchData<T>(
		account: Selectable<Database["account"]>,
		member: SlackMember,
		linkId: string,
		encryptedSession: Buffer,
		readLunchData: ReadConnectedAccount<T>,
	) {
		const identities = {
			feedr_company_id: account.feedr_company_id,
			feedr_user_id: account.feedr_user_id,
			slack_workspace_id: member.workspaceId,
			slack_user_id: member.userId,
			slack_link_id: linkId,
		};
		// A late reply from Feedr must never overwrite a newer session or undo a disconnect.
		let currentSession = encryptedSession;
		async function replaceSession(session: string | null) {
			const replacement =
				session === null
					? null
					: await encryptFeedrSession(feedrSessionKey, identities, session);
			const result = await database
				.updateTable("account")
				.set({
					encrypted_feedr_session: replacement,
					next_draft_order_check_at: replacement === null ? null : undefined,
					// Reconnecting after expiry keeps the link. Discard any plan
					// still loading with the expired session.
					plan_revision:
						replacement === null ? sql<number>`plan_revision + 1` : undefined,
				})
				.where("slack_link_id", "=", linkId)
				.where("encrypted_feedr_session", "=", currentSession)
				.executeTakeFirst();
			if (result.numUpdatedRows !== 1n)
				throw new Error("The Feedr session changed.");
			if (replacement) currentSession = replacement;
		}
		let data: T | "session-expired" | "stale" | undefined;
		try {
			const feedrSession = await decryptFeedrSession(
				feedrSessionKey,
				identities,
				encryptedSession,
			);
			data = await readLunchData(
				{
					accountId: account.id,
					linkId,
					companyId: account.feedr_company_id,
					userId: account.feedr_user_id,
					feedrSession,
				},
				replaceSession,
			);
			if (data === "session-expired") await replaceSession(null);
		} catch {
			// The underlying error can include the session or private lunch details.
			data = undefined;
		}
		const link = await currentLink(member);
		if (link?.linkId !== linkId || data === "stale")
			return { status: "stale" } as const;
		if (link.sessionExpired)
			return { status: "session-expired", linkId } as const;
		if (!data || data === "session-expired")
			return { status: "unavailable", linkId } as const;
		return { status: "ready", linkId, data } as const;
	}

	// A menu and Home can open together. Re-read the session after the first
	// request finishes so only one of them tries to renew an expired token.
	const pendingLunchReads = new Map<string, Promise<unknown>>();
	type LunchRead<T> = ReturnType<typeof loadConnectedLunchData<T>>;
	const pendingPlans = new Map<string, LunchRead<LunchPlan>>();

	async function readMemberLunchData<T>(
		member: SlackMember,
		expectedLinkId: string | undefined,
		readLunchData: ReadConnectedAccount<T>,
		{
			verifiedUser,
			sharedReads,
			logFailuresTogether,
		}: {
			verifiedUser?: VerifiedFeedrUser;
			sharedReads?: Map<string, LunchRead<T>>;
			logFailuresTogether?: boolean;
		} = {},
	) {
		while (true) {
			const account = await memberAccount(member)
				.selectAll()
				.executeTakeFirst();
			if (!account?.slack_link_id) return { status: "signed-out" } as const;
			const linkId = account.slack_link_id;
			if (
				(expectedLinkId !== undefined && expectedLinkId !== linkId) ||
				(verifiedUser &&
					(verifiedUser.userId !== account.feedr_user_id ||
						verifiedUser.companyId !== account.feedr_company_id))
			)
				return { status: "stale" } as const;
			if (!account.encrypted_feedr_session)
				return { status: "session-expired", linkId } as const;
			// After a restart, a cached sign-in button can work before Slack
			// sends the next Home event with the private conversation ID.
			if (!account.slack_dm_channel_id && member.dmChannelId) {
				await database
					.updateTable("account")
					.set({ slack_dm_channel_id: member.dmChannelId })
					.where("id", "=", account.id)
					.where("slack_link_id", "=", linkId)
					.where("slack_dm_channel_id", "is", null)
					.execute();
			}
			const sameRead = sharedReads?.get(linkId);
			if (sameRead) return sameRead;
			const pendingLunchRead = pendingLunchReads.get(linkId);
			if (pendingLunchRead) {
				await pendingLunchRead;
				expectedLinkId = linkId;
				continue;
			}
			const loadingLunchData = loadConnectedLunchData(
				account,
				member,
				linkId,
				account.encrypted_feedr_session,
				readLunchData,
			);
			pendingLunchReads.set(linkId, loadingLunchData);
			sharedReads?.set(linkId, loadingLunchData);
			try {
				const result = await loadingLunchData;
				if (result.status === "unavailable" && !logFailuresTogether)
					console.error(
						"Could not load lunch data from the connected Feedr account.",
					);
				return result;
			} finally {
				pendingLunchReads.delete(linkId);
				sharedReads?.delete(linkId);
			}
		}
	}

	async function markLunchUpdatesSeen(
		member: SlackMember,
		linkId: string,
		displayedDays: readonly LunchDay[],
	) {
		const seen = displayedDays.flatMap(({ date, pendingUpdate }) =>
			pendingUpdate
				? [
						{
							notificationGroupId: pendingUpdate.notificationGroupId,
							date: date.toString(),
						},
					]
				: [],
		);
		if (!seen.length) return;
		// A newer check may have replaced Monday while Slack was opening
		// the old review. Tuesday can still belong to the original summary.
		await database.transaction().execute(async (transaction) => {
			const account = await transaction
				.selectFrom("account")
				.select("id")
				.where("slack_workspace_id", "=", member.workspaceId)
				.where("slack_user_id", "=", member.userId)
				.where("slack_link_id", "=", linkId)
				.forUpdate()
				.executeTakeFirst();
			if (account)
				await discardLunchUpdates(transaction, account.id, seen, true);
		});
	}

	function getMemberPlan(
		member: SlackMember,
		expectedLinkId?: string,
		verifiedUser?: VerifiedFeedrUser,
	) {
		return readMemberLunchData(
			member,
			expectedLinkId,
			(account, saveSession) =>
				loadLunchPlan(account, saveSession, verifiedUser),
			{ verifiedUser, sharedReads: pendingPlans },
		);
	}

	function prepareScheduledDraftOrders(
		member: SlackMember,
		linkId: string,
		scheduled: ScheduledDraftOrderCheck,
	) {
		return readMemberLunchData(
			member,
			linkId,
			(account, saveSession) =>
				loadLunchPlan(account, saveSession, undefined, scheduled),
			{ logFailuresTogether: true },
		);
	}

	async function getDraftOrderSchedule(
		member: SlackMember,
		linkId: string,
	): Promise<DraftOrderSchedule | undefined> {
		const account = await memberAccount(member)
			.select(["office_time_zone", "draft_order_schedule_time"])
			.where("slack_link_id", "=", linkId)
			.where("encrypted_feedr_session", "is not", null)
			.executeTakeFirst();
		if (account)
			return {
				timeZone: account.office_time_zone,
				time: account.draft_order_schedule_time?.slice(0, 5) ?? null,
			};
	}

	async function saveDraftOrderSchedule(
		member: SlackMember,
		linkId: string,
		previous: DraftOrderSchedule,
		time: string | null,
	) {
		if (time !== previous.time) {
			const result = await database
				.updateTable("account")
				.set({
					draft_order_schedule_time: time,
					next_draft_order_check_at: nextDraftOrderCheck(
						time,
						previous.timeZone,
					),
				})
				.where("slack_workspace_id", "=", member.workspaceId)
				.where("slack_user_id", "=", member.userId)
				.where("slack_link_id", "=", linkId)
				.where("encrypted_feedr_session", "is not", null)
				.where("office_time_zone", "=", previous.timeZone)
				.where(
					"draft_order_schedule_time",
					previous.time === null ? "is" : "=",
					previous.time,
				)
				.executeTakeFirst()
				.catch(() => undefined);
			if (result?.numUpdatedRows === 1n)
				return { timeZone: previous.timeZone, time };
		}
		// Another device may have changed the schedule, or the write may have
		// succeeded before the connection failed. Report what is actually saved.
		return getDraftOrderSchedule(member, linkId);
	}

	async function getOfficeDays(member: SlackMember, expectedLinkId: string) {
		const account = await memberAccount(member)
			.select("office_days")
			.where("slack_link_id", "=", expectedLinkId)
			.where("encrypted_feedr_session", "is not", null)
			.executeTakeFirst();
		return account?.office_days;
	}

	function saveLunchSettings(
		member: SlackMember,
		expectedLinkId: string,
		changes: NutritionGoalChanges | OfficeDaysChange,
	) {
		// A Home refresh already in progress uses the previous settings.
		return readMemberLunchData(member, expectedLinkId, (account, saveSession) =>
			loadLunchPlan(account, saveSession, undefined, changes),
		);
	}

	function getMemberMenu(
		member: SlackMember,
		expectedLinkId: string,
		request: MenuRequest,
	) {
		return readMemberLunchData(member, expectedLinkId, (account, saveSession) =>
			readConnectedMenu(account, saveSession, request),
		);
	}

	function getMemberProfile(member: SlackMember, expectedLinkId: string) {
		return readMemberLunchData(member, expectedLinkId, readConnectedProfile);
	}

	function checkFeedrBeforeOrdering(member: SlackMember, linkId: string) {
		// A Home refresh already in progress may predate the confirmation.
		return readMemberLunchData(member, linkId, async (account, saveSession) => {
			try {
				const connected = await readFeedrUserAndSession(account, saveSession);
				if (connected === "session-expired") return connected;
				return {
					user: connected.user,
					placeOrder: (purchase: CheckedPurchase) =>
						placeOrder(connected.session, purchase),
				};
			} catch (error) {
				if (error instanceof FeedrPaymentRequired)
					return "payment-required" as const;
				throw error;
			}
		});
	}

	function findOrderTransaction(
		member: SlackMember,
		linkId: string,
		purchase: Pick<CheckedPurchase, "officeId" | "review">,
		progressId?: string,
	) {
		return readMemberLunchData(member, linkId, (account, saveSession) =>
			findPurchaseTransaction(account, saveSession, purchase, progressId),
		);
	}

	function readOrderReceipt(
		member: SlackMember,
		linkId: string,
		purchase: Pick<CheckedPurchase, "officeId" | "review">,
		transactionId: string,
	) {
		return readMemberLunchData(member, linkId, (account, saveSession) =>
			readWithFeedrSession(account.feedrSession, saveSession, (session) =>
				checkOrderReceipt(session, account, transactionId, purchase),
			),
		);
	}

	return {
		connect,
		disconnect,
		currentLink,
		setPrivateLunchUpdates,
		getMemberPlan,
		markLunchUpdatesSeen,
		prepareScheduledDraftOrders,
		getDraftOrderSchedule,
		saveDraftOrderSchedule,
		getOfficeDays,
		saveLunchSettings,
		getMemberMenu,
		getMemberProfile,
		checkFeedrBeforeOrdering,
		findOrderTransaction,
		readOrderReceipt,
	};
}
