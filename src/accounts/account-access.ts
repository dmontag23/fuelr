import { randomUUID } from "node:crypto";
import { type Kysely, sql, type Updateable } from "kysely";
import { DatabaseError } from "pg";
import type { Database } from "#src/database/postgres.ts";
import type { LunchPlan } from "#src/lunch-plan.ts";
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

export interface ConnectedAccount extends VerifiedFeedrAccount {
	accountId: string;
}

export type LoadLunchPlan = (account: ConnectedAccount) => Promise<LunchPlan>;
export type SignInResult = "connected" | "already-linked" | "superseded";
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

	async function currentLinkId(member: SlackMember) {
		const row = await memberAccount(member)
			.select("slack_link_id")
			.executeTakeFirst();
		return row?.slack_link_id ?? undefined;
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
		expectedLinkId?: string,
	): Promise<SignInResult> {
		const feedrIdentity = {
			feedr_company_id: verified.companyId,
			feedr_user_id: verified.userId,
		};
		const slackIdentity = {
			slack_workspace_id: member.workspaceId,
			slack_user_id: member.userId,
		};
		const link = { ...slackIdentity, slack_link_id: randomUUID() };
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
				if (currentAccount?.slack_link_id !== expectedLinkId)
					return "superseded";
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
				return (await currentLinkId(member)) === expectedLinkId
					? "already-linked"
					: "superseded";
			}
			throw error;
		}
	}

	async function getMemberPlan(member: SlackMember, expectedLinkId?: string) {
		const account = await memberAccount(member).selectAll().executeTakeFirst();
		if (!account?.slack_link_id) return { status: "signed-out" } as const;
		const linkId = account.slack_link_id;
		if (expectedLinkId !== undefined && expectedLinkId !== linkId) {
			return { status: "stale" } as const;
		}
		if (!account.encrypted_feedr_session)
			return { status: "unavailable", linkId } as const;
		let plan: LunchPlan | undefined;
		try {
			const feedrSession = await decryptFeedrSession(
				feedrSessionKey,
				{
					feedr_company_id: account.feedr_company_id,
					feedr_user_id: account.feedr_user_id,
					slack_workspace_id: member.workspaceId,
					slack_user_id: member.userId,
					slack_link_id: linkId,
				},
				account.encrypted_feedr_session,
			);
			plan = await loadLunchPlan({
				accountId: account.id,
				companyId: account.feedr_company_id,
				userId: account.feedr_user_id,
				feedrSession,
			});
		} catch {
			// The underlying error can include the session or private lunch details.
			console.error("Could not load the connected account’s lunch plan.");
		}
		// Neither a plan nor a retry prompt should replace a newer account's Home.
		if ((await currentLinkId(member)) !== linkId)
			return { status: "stale" } as const;
		if (!plan) return { status: "unavailable", linkId } as const;
		return { status: "ready", linkId, plan } as const;
	}

	return { connect, disconnect, currentLinkId, getMemberPlan };
}
