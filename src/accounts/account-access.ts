import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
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
		return row?.slack_link_id;
	}

	async function connect(
		member: SlackMember,
		verified: VerifiedFeedrAccount,
	): Promise<SignInResult> {
		const link = {
			feedr_company_id: verified.companyId,
			feedr_user_id: verified.userId,
			slack_workspace_id: member.workspaceId,
			slack_user_id: member.userId,
			slack_link_id: randomUUID(),
		};
		const encryptedFeedrSession = await encryptFeedrSession(
			feedrSessionKey,
			link,
			verified.feedrSession,
		);
		// One committed insert claims both identities. A later attempt cannot replace either.
		const result = await database
			.insertInto("account")
			.values({ ...link, encrypted_feedr_session: encryptedFeedrSession })
			.onConflict((conflict) => conflict.doNothing())
			.executeTakeFirst();
		if (result.numInsertedOrUpdatedRows === 1n) return "connected";
		return (await currentLinkId(member)) ? "superseded" : "already-linked";
	}

	async function getMemberPlan(member: SlackMember, expectedLinkId?: string) {
		const account = await memberAccount(member).selectAll().executeTakeFirst();
		if (!account) return { status: "signed-out" } as const;
		const linkId = account.slack_link_id;
		if (expectedLinkId !== undefined && expectedLinkId !== linkId) {
			return { status: "stale" } as const;
		}
		let plan: LunchPlan | undefined;
		try {
			const feedrSession = await decryptFeedrSession(
				feedrSessionKey,
				account,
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

	return { connect, currentLinkId, getMemberPlan };
}
