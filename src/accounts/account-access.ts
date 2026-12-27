import { randomUUID } from "node:crypto";
import { type Kysely, type Selectable, sql, type Updateable } from "kysely";
import { DatabaseError } from "pg";
import type { Database } from "#src/database/postgres.ts";
import type { LunchAvailability } from "#src/lunch/availability.ts";
import type { LunchOrderHistory } from "#src/lunch/orders.ts";
import type { LunchPlan } from "#src/lunch/plan.ts";
import {
	decryptFeedrSession,
	encryptFeedrSession,
} from "./feedr-session-encryption.ts";

export interface SlackMember {
	workspaceId: string;
	userId: string;
}

export interface VerifiedFeedrAccount {
	companyId: string;
	userId: string;
	feedrSession: string;
}

export interface FeedrLink {
	linkId: string;
	sessionExpired: boolean;
}

export type VerifiedFeedrUser = LunchPlan["account"] & {
	companyId: string;
	userId: string;
	officeId: string;
	timeZone: string;
	lunchCalendar: readonly LunchAvailability[] | undefined;
	lunchOrders: LunchOrderHistory | undefined;
};

export interface ConnectedAccount extends VerifiedFeedrAccount {
	accountId: string;
	linkId: string;
}

export type LoadLunchPlan = (
	account: ConnectedAccount,
	saveFeedrSession: (session: string) => Promise<void>,
	verifiedUser?: VerifiedFeedrUser,
) => Promise<LunchPlan | "session-expired">;
export type SignInResult =
	"connected" | "already-linked" | "different-account" | "superseded";
export type AccountAccess = ReturnType<typeof createAccountAccess>;

const disconnectedAccountFields = {
	slack_workspace_id: null,
	slack_user_id: null,
	slack_link_id: null,
	slack_linked_at: null,
	encrypted_feedr_session: null,
} satisfies Updateable<Database["account"]>;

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

	async function currentLink(
		member: SlackMember,
	): Promise<FeedrLink | undefined> {
		const row = await memberAccount(member)
			.select((select) => [
				"slack_link_id",
				select("encrypted_feedr_session", "is", null).as("sessionExpired"),
			])
			.executeTakeFirst();
		if (row?.slack_link_id)
			return {
				linkId: row.slack_link_id,
				sessionExpired: Boolean(row.sessionExpired),
			};
	}

	async function disconnect(member: SlackMember, expectedLinkId: string) {
		const result = await database
			.updateTable("account")
			.set(disconnectedAccountFields)
			.where("slack_workspace_id", "=", member.workspaceId)
			.where("slack_user_id", "=", member.userId)
			.where("slack_link_id", "=", expectedLinkId)
			.executeTakeFirst();
		return result.numUpdatedRows === 1n;
	}

	async function connect(
		member: SlackMember,
		verified: VerifiedFeedrAccount,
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
				if (currentAccount?.sessionExpired) {
					// Expiry pauses access. Only the original account can resume this link.
					if (!currentAccount.isTarget) return "different-account";
					await transaction
						.updateTable("account")
						.set({
							encrypted_feedr_session: connection.encrypted_feedr_session,
						})
						.where("id", "=", currentAccount.id)
						.execute();
					return "connected";
				}
				const requestedAccount = accounts.find((account) => account.isTarget);
				if (requestedAccount?.slack_link_id && !requestedAccount.isCurrent)
					return "already-linked";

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
						.set(connection)
						.where("id", "=", requestedAccount.id)
						.execute();
				} else {
					await transaction
						.insertInto("account")
						.values({ ...feedrIdentity, ...connection })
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

	async function loadConnectedPlan(
		account: Selectable<Database["account"]>,
		member: SlackMember,
		linkId: string,
		encryptedSession: Buffer,
		verifiedUser?: VerifiedFeedrUser,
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
				.set({ encrypted_feedr_session: replacement })
				.where("slack_link_id", "=", linkId)
				.where("encrypted_feedr_session", "=", currentSession)
				.executeTakeFirst();
			if (result.numUpdatedRows !== 1n)
				throw new Error("The Feedr session changed.");
			if (replacement) currentSession = replacement;
		}
		let plan: LunchPlan | "session-expired" | undefined;
		try {
			const feedrSession = await decryptFeedrSession(
				feedrSessionKey,
				identities,
				encryptedSession,
			);
			plan = await loadLunchPlan(
				{
					accountId: account.id,
					linkId,
					companyId: account.feedr_company_id,
					userId: account.feedr_user_id,
					feedrSession,
				},
				replaceSession,
				verifiedUser,
			);
			if (plan === "session-expired") await replaceSession(null);
		} catch {
			// The underlying error can include the session or private lunch details.
			plan = undefined;
		}
		const link = await currentLink(member);
		if (link?.linkId !== linkId) return { status: "stale" } as const;
		if (link.sessionExpired)
			return { status: "session-expired", linkId } as const;
		if (!plan || plan === "session-expired") {
			console.error("Could not load the connected account’s lunch plan.");
			return { status: "unavailable", linkId } as const;
		}
		return { status: "ready", linkId, plan } as const;
	}

	// Two devices opening Home together must not try to rotate the same refresh token twice.
	const pendingPlans = new Map<string, ReturnType<typeof loadConnectedPlan>>();

	async function getMemberPlan(
		member: SlackMember,
		expectedLinkId?: string,
		verifiedUser?: VerifiedFeedrUser,
	) {
		const account = await memberAccount(member).selectAll().executeTakeFirst();
		if (!account?.slack_link_id) return { status: "signed-out" } as const;
		const linkId = account.slack_link_id;
		if (
			(expectedLinkId !== undefined && expectedLinkId !== linkId) ||
			(verifiedUser &&
				(verifiedUser.userId !== account.feedr_user_id ||
					verifiedUser.companyId !== account.feedr_company_id))
		) {
			return { status: "stale" } as const;
		}
		if (!account.encrypted_feedr_session)
			return { status: "session-expired", linkId } as const;
		const pendingPlan = pendingPlans.get(linkId);
		if (pendingPlan) return pendingPlan;
		const loadingPlan = loadConnectedPlan(
			account,
			member,
			linkId,
			account.encrypted_feedr_session,
			verifiedUser,
		);
		pendingPlans.set(linkId, loadingPlan);
		try {
			return await loadingPlan;
		} finally {
			pendingPlans.delete(linkId);
		}
	}

	return { connect, disconnect, currentLink, getMemberPlan };
}
