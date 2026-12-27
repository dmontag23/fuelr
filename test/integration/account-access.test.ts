import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { sql } from "kysely";
import {
	type ConnectedAccount,
	createAccountAccess,
	type SlackMember,
	type VerifiedFeedrAccount,
} from "#src/accounts/account-access.ts";
import { importFeedrSessionKey } from "#src/accounts/feedr-session-encryption.ts";
import { openDatabase } from "#src/database/postgres.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";
import { createTestDatabase } from "./database.ts";

const member = { workspaceId: "T1", userId: "U1" } satisfies SlackMember;
const colleague = { ...member, userId: "U2" } satisfies SlackMember;
const verifiedFeedrAccount = {
	companyId: "C1",
	userId: "F1",
	feedrSession: "private-session-for-first-sign-in",
} satisfies VerifiedFeedrAccount;

function newFeedrSessionKey() {
	return importFeedrSessionKey(randomBytes(32).toString("hex"));
}

test("if two Slack members try to connect the same Feedr account at once, only one can see its lunch plan", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		loadPlan,
	);
	const competingSignIn = {
		...verifiedFeedrAccount,
		feedrSession: "private-second-session",
	};
	const results = await Promise.all([
		accounts.connect(member, verifiedFeedrAccount),
		accounts.connect(colleague, competingSignIn),
	]);
	assert.deepEqual(results.toSorted(), ["already-linked", "connected"]);
	const firstWon = results[0] === "connected";
	const winner = firstWon ? member : colleague;
	const loser = firstWon ? colleague : member;
	assert.equal((await accounts.getMemberPlan(loser)).status, "signed-out");
	assert.equal((await accounts.getMemberPlan(winner)).status, "ready");
	assert.equal(loadPlan.mock.callCount(), 1);
	assert.partialDeepStrictEqual(
		loadPlan.mock.calls[0]?.arguments[0],
		firstWon ? verifiedFeedrAccount : competingSignIn,
	);
});

test("if a Slack member signs in to Feedr for two companies at the same time, fuelr connects only one account", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		async () => createSampleLunchPlan(),
	);
	const otherAccount = {
		...verifiedFeedrAccount,
		companyId: "C2",
		feedrSession: "other-session",
	};
	const results = await Promise.all([
		accounts.connect(member, verifiedFeedrAccount),
		accounts.connect(member, otherAccount),
	]);
	assert.deepEqual(results.toSorted(), ["connected", "superseded"]);
	const rows = await database
		.selectFrom("account")
		.select("feedr_company_id")
		.execute();
	assert.deepEqual(rows, [
		{
			feedr_company_id:
				results[0] === "connected"
					? verifiedFeedrAccount.companyId
					: otherAccount.companyId,
		},
	]);
});

test("if a Slack member starts two sign-ins to the same Feedr account at once, only one succeeds", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		async () => createSampleLunchPlan(),
	);
	const results = await Promise.all([
		accounts.connect(member, verifiedFeedrAccount),
		accounts.connect(member, verifiedFeedrAccount),
	]);
	assert.deepEqual(results.toSorted(), ["connected", "superseded"]);
});

test("fuelr keeps accounts separate when different Slack workspaces and Feedr companies reuse the same user IDs", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		loadPlan,
	);
	const otherMember = { ...member, workspaceId: "T2" };
	const otherAccount = {
		...verifiedFeedrAccount,
		companyId: "C2",
		feedrSession: "other-company-session",
	};
	await accounts.connect(member, verifiedFeedrAccount);
	assert.equal(
		(await accounts.getMemberPlan(otherMember)).status,
		"signed-out",
	);
	assert.equal(await accounts.connect(otherMember, otherAccount), "connected");
	const firstLink = (await accounts.currentLink(member))?.linkId;
	assert(firstLink);
	assert.equal(
		(await accounts.getMemberPlan(otherMember, firstLink)).status,
		"stale",
	);
	await accounts.getMemberPlan(otherMember);
	await accounts.getMemberPlan(member);
	assert.deepEqual(
		loadPlan.mock.calls.map((call) => call.arguments[0].feedrSession),
		[otherAccount.feedrSession, verifiedFeedrAccount.feedrSession],
	);
});

test("fuelr cannot decrypt a Feedr session with the wrong key or use it for another account", async (testContext) => {
	testContext.mock.method(console, "error", () => {});
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		loadPlan,
	);
	await accounts.connect(member, verifiedFeedrAccount);
	await accounts.connect(colleague, { ...verifiedFeedrAccount, userId: "F2" });
	const row = await database
		.selectFrom("account")
		.selectAll()
		.where("slack_user_id", "=", member.userId)
		.executeTakeFirstOrThrow();
	assert(row.encrypted_feedr_session);
	assert(
		!row.encrypted_feedr_session.includes(verifiedFeedrAccount.feedrSession),
	);
	assert(!JSON.stringify(row).includes(verifiedFeedrAccount.feedrSession));
	const wrongKey = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		loadPlan,
	);
	assert.equal(
		(await wrongKey.getMemberPlan(member, "old-link")).status,
		"stale",
	);
	assert.equal((await wrongKey.getMemberPlan(member)).status, "unavailable");
	await database
		.updateTable("account")
		.set({ encrypted_feedr_session: row.encrypted_feedr_session })
		.where("slack_user_id", "=", colleague.userId)
		.execute();
	assert.equal((await accounts.getMemberPlan(colleague)).status, "unavailable");
	assert.equal(loadPlan.mock.callCount(), 0);
});

test("when the user disconnects Feedr, fuelr deletes the saved session and another Slack member can link the account", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		async () => createSampleLunchPlan(),
	);
	await accounts.connect(member, verifiedFeedrAccount);
	const connectedAccount = await database
		.selectFrom("account")
		.selectAll()
		.executeTakeFirstOrThrow();
	const linkId = connectedAccount.slack_link_id;
	assert(linkId);
	assert.equal(await accounts.disconnect(colleague, linkId), false);
	assert.equal(await accounts.disconnect(member, linkId), true);
	assert.equal((await accounts.getMemberPlan(member)).status, "signed-out");
	const disconnectedAccount = await database
		.selectFrom("account")
		.selectAll()
		.executeTakeFirstOrThrow();
	assert.partialDeepStrictEqual(disconnectedAccount, {
		id: connectedAccount.id,
		slack_workspace_id: null,
		slack_user_id: null,
		slack_link_id: null,
		slack_linked_at: null,
		encrypted_feedr_session: null,
	});
	assert.equal(
		await accounts.connect(member, verifiedFeedrAccount, {
			linkId,
			sessionExpired: false,
		}),
		"superseded",
	);
	assert.equal(
		await accounts.connect(colleague, verifiedFeedrAccount),
		"connected",
	);
	const reconnectedAccount = await database
		.selectFrom("account")
		.selectAll()
		.executeTakeFirstOrThrow();
	assert.equal(reconnectedAccount.id, connectedAccount.id);
	assert.notEqual(reconnectedAccount.slack_link_id, linkId);
	assert.equal((await accounts.getMemberPlan(colleague)).status, "ready");
});

test("PostgreSQL rejects incomplete Slack connections and Feedr sessions with no linked Slack account", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		async () => createSampleLunchPlan(),
	);
	await accounts.connect(member, verifiedFeedrAccount);
	await assert.rejects(
		database.updateTable("account").set({ slack_linked_at: null }).execute(),
		{ constraint: "complete_slack_link" },
	);
	await assert.rejects(
		database
			.updateTable("account")
			.set({
				slack_workspace_id: null,
				slack_user_id: null,
				slack_link_id: null,
				slack_linked_at: null,
			})
			.execute(),
		{ constraint: "feedr_session_requires_link" },
	);
});

test("if PostgreSQL rejects a switch to another Feedr account, the original account stays connected to Slack", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const loadLunchPlan = testContext.mock.fn(
		async (_account: ConnectedAccount) => createSampleLunchPlan(),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		loadLunchPlan,
	);
	await accounts.connect(member, verifiedFeedrAccount);
	const originalLinkId = (await accounts.currentLink(member))?.linkId;
	assert(originalLinkId);
	const newFeedrAccount = {
		...verifiedFeedrAccount,
		userId: "F2",
		feedrSession: "new-account-session",
	} satisfies VerifiedFeedrAccount;
	// Delay the failure until fuelr has disconnected the original Feedr account
	// and connected the new one. PostgreSQL must roll back both changes.
	await sql`alter table account add constraint reject_feedr_account_switch
		foreign key (slack_link_id) references account (id)
		deferrable initially deferred not valid`.execute(database);
	await assert.rejects(
		accounts.connect(member, newFeedrAccount, {
			linkId: originalLinkId,
			sessionExpired: false,
		}),
		{ constraint: "reject_feedr_account_switch" },
	);
	assert.equal(
		(await accounts.getMemberPlan(member, originalLinkId)).status,
		"ready",
	);
	assert.partialDeepStrictEqual(
		loadLunchPlan.mock.calls[0]?.arguments[0],
		verifiedFeedrAccount,
	);
});

test("if two Slack members try to switch to the same Feedr account at once, only one switches and the other keeps their original account", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		loadPlan,
	);
	const colleagueAccount = {
		...verifiedFeedrAccount,
		userId: "F2",
		feedrSession: "second-session",
	};
	await accounts.connect(member, verifiedFeedrAccount);
	await accounts.connect(colleague, colleagueAccount);
	const memberLinkId = (await accounts.currentLink(member))?.linkId;
	const colleagueLinkId = (await accounts.currentLink(colleague))?.linkId;
	assert(memberLinkId && colleagueLinkId);
	const requestedFeedrAccount = {
		...verifiedFeedrAccount,
		userId: "F3",
		feedrSession: "third-session",
	};
	const results = await Promise.all([
		accounts.connect(member, requestedFeedrAccount, {
			linkId: memberLinkId,
			sessionExpired: false,
		}),
		accounts.connect(colleague, requestedFeedrAccount, {
			linkId: colleagueLinkId,
			sessionExpired: false,
		}),
	]);
	assert.deepEqual(results.toSorted(), ["already-linked", "connected"]);
	const memberConnectedFirst = results[0] === "connected";
	const memberWhoCouldNotSwitch = memberConnectedFirst ? colleague : member;
	const unchangedLinkId = memberConnectedFirst ? colleagueLinkId : memberLinkId;
	assert.equal(
		(await accounts.getMemberPlan(memberWhoCouldNotSwitch, unchangedLinkId))
			.status,
		"ready",
	);
	assert.partialDeepStrictEqual(
		loadPlan.mock.calls[0]?.arguments[0],
		memberConnectedFirst ? colleagueAccount : verifiedFeedrAccount,
	);
	const disconnectedAccounts = await database
		.selectFrom("account")
		.selectAll()
		.where("slack_link_id", "is", null)
		.execute();
	assert.equal(disconnectedAccounts.length, 1);
	assert.equal(
		disconnectedAccounts[0]?.feedr_user_id,
		memberConnectedFirst
			? verifiedFeedrAccount.userId
			: colleagueAccount.userId,
	);
	assert.equal(disconnectedAccounts[0]?.encrypted_feedr_session, null);
});

test("if a Slack member tries to switch to two different Feedr accounts at once, only one switch succeeds", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		async () => createSampleLunchPlan(),
	);
	await accounts.connect(member, verifiedFeedrAccount);
	const originalLinkId = (await accounts.currentLink(member))?.linkId;
	assert(originalLinkId);
	const results = await Promise.all(
		["F2", "F3"].map((userId) =>
			accounts.connect(
				member,
				{ ...verifiedFeedrAccount, userId },
				{ linkId: originalLinkId, sessionExpired: false },
			),
		),
	);
	assert.deepEqual(results.toSorted(), ["connected", "superseded"]);
	assert.equal(await accounts.disconnect(member, originalLinkId), false);
	assert.equal(
		(await accounts.getMemberPlan(member, originalLinkId)).status,
		"stale",
	);
	assert.equal((await accounts.getMemberPlan(member)).status, "ready");
});

test("if the user opens Home on two devices at the same time, fuelr renews their session and reads their lunch plan only once", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	await database.connection().execute(async (connection) => {
		const sessionRenewal = Promise.withResolvers<string>();
		let renewals = 0;
		let planReads = 0;
		const accounts = createAccountAccess(
			connection,
			await newFeedrSessionKey(),
			async (account, saveFeedrSession) => {
				planReads++;
				if (account.feedrSession === verifiedFeedrAccount.feedrSession) {
					renewals++;
					await saveFeedrSession(await sessionRenewal.promise);
				}
				return createSampleLunchPlan();
			},
		);
		await accounts.connect(member, verifiedFeedrAccount);
		const laptop = accounts.getMemberPlan(member);
		const phone = accounts.getMemberPlan(member);
		// Queue a read on the same PostgreSQL connection so both requests have
		// seen the old session before the first renewal can complete.
		await accounts.currentLink(member);
		sessionRenewal.resolve("renewed-session");
		assert.equal((await laptop).status, "ready");
		assert.equal((await phone).status, "ready");
		assert.equal(planReads, 1);
		assert.equal((await accounts.getMemberPlan(member)).status, "ready");
		assert.equal(renewals, 1);
	});
});

test("if the user disconnects Feedr while fuelr is renewing their sign-in session, the account stays disconnected", async (testContext) => {
	testContext.mock.method(console, "error", () => {});
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const renewalStarted = Promise.withResolvers<void>();
	const renewedSession = Promise.withResolvers<string>();
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		async (_account, saveFeedrSession) => {
			renewalStarted.resolve();
			await saveFeedrSession(await renewedSession.promise);
			return createSampleLunchPlan();
		},
	);
	await accounts.connect(member, verifiedFeedrAccount);
	const link = await accounts.currentLink(member);
	assert(link);
	const pendingPlan = accounts.getMemberPlan(member);
	await renewalStarted.promise;
	await accounts.disconnect(member, link.linkId);
	renewedSession.resolve("renewed-session");
	assert.equal((await pendingPlan).status, "stale");
	const account = await database
		.selectFrom("account")
		.selectAll()
		.executeTakeFirstOrThrow();
	assert.equal(account.slack_link_id, null);
	assert.equal(account.encrypted_feedr_session, null);
});
