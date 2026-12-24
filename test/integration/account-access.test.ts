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
import { signInToSampleFeedr } from "#src/sample-feedr-data/account.ts";
import { createSampleLunchPlan } from "#src/sample-feedr-data/lunch-plan.ts";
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

test("a sample member keeps the same fictional Feedr identity across sign-ins", () => {
	const alexSignIn = signInToSampleFeedr(member);
	const alexRepeatSignIn = signInToSampleFeedr(member);
	assert.equal(alexSignIn.userId, alexRepeatSignIn.userId);
	assert.equal(alexSignIn.companyId, alexRepeatSignIn.companyId);
	assert.notEqual(alexSignIn.feedrSession, alexRepeatSignIn.feedrSession);
	assert.notEqual(signInToSampleFeedr(colleague).userId, alexSignIn.userId);
	const samSignIn = signInToSampleFeedr(member, "sam");
	assert.notEqual(samSignIn.userId, alexSignIn.userId);
	assert.notEqual(
		signInToSampleFeedr(colleague, "sam").userId,
		samSignIn.userId,
	);
});

test("two members racing to connect the same Feedr account cannot replace the winning session", async (testContext) => {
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

test("one Slack member can claim only one account, even during simultaneous sign-ins", async (testContext) => {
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
		userId: "F2",
		feedrSession: "other-session",
	};
	const results = await Promise.all([
		accounts.connect(member, verifiedFeedrAccount),
		accounts.connect(member, otherAccount),
	]);
	assert.deepEqual(results.toSorted(), ["connected", "superseded"]);
	const rows = await database
		.selectFrom("account")
		.select("feedr_user_id")
		.execute();
	assert.deepEqual(rows, [
		{
			feedr_user_id:
				results[0] === "connected"
					? verifiedFeedrAccount.userId
					: otherAccount.userId,
		},
	]);
});

test("when one Slack member signs in to the same Feedr account twice at once, only one sign-in succeeds", async (testContext) => {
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

test("the same user IDs in different workspaces and companies have independent links and sessions", async (testContext) => {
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
	const firstLink = await accounts.currentLinkId(member);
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

test("a stored Feedr session is encrypted, bound to its link, and unreadable with a different key", async (testContext) => {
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

test("disconnecting Feedr removes Slack access and keeps the Feedr account available to reconnect", async (testContext) => {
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
		await accounts.connect(member, verifiedFeedrAccount, linkId),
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

test("PostgreSQL rejects a partial Slack link or a Feedr session without a link", async (testContext) => {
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
	const originalLinkId = await accounts.currentLinkId(member);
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
		accounts.connect(member, newFeedrAccount, originalLinkId),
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

test("when two Slack members switch to the same Feedr account, only one connects and the other keeps their original account", async (testContext) => {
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
	const memberLinkId = await accounts.currentLinkId(member);
	const colleagueLinkId = await accounts.currentLinkId(colleague);
	assert(memberLinkId && colleagueLinkId);
	const requestedFeedrAccount = {
		...verifiedFeedrAccount,
		userId: "F3",
		feedrSession: "third-session",
	};
	const results = await Promise.all([
		accounts.connect(member, requestedFeedrAccount, memberLinkId),
		accounts.connect(colleague, requestedFeedrAccount, colleagueLinkId),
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

test("a Slack member can switch to only one Feedr account at a time", async (testContext) => {
	await using database = await openDatabase(
		await createTestDatabase(testContext),
	);
	const accounts = createAccountAccess(
		database,
		await newFeedrSessionKey(),
		async () => createSampleLunchPlan(),
	);
	await accounts.connect(member, verifiedFeedrAccount);
	const originalLinkId = await accounts.currentLinkId(member);
	assert(originalLinkId);
	const results = await Promise.all(
		["F2", "F3"].map((userId) =>
			accounts.connect(
				member,
				{ ...verifiedFeedrAccount, userId },
				originalLinkId,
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
