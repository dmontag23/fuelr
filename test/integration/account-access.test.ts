import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import {
	type ConnectedAccount,
	createAccountAccess,
	type SlackMember,
	type VerifiedFeedrAccount,
} from "#src/accounts/account-access.ts";
import { importFeedrSessionKey } from "#src/accounts/feedr-session-encryption.ts";
import { openDatabase } from "#src/database/postgres.ts";
import { signInToSampleFeedr } from "#src/sample-feedr/account.ts";
import { createSampleLunchPlan } from "#src/sample-feedr/lunch-plan.ts";
import { createTestDatabase } from "./database.ts";

const member = { workspaceId: "T1", userId: "U1" } satisfies SlackMember;
const colleague = { ...member, userId: "U2" } satisfies SlackMember;
const verified = {
	companyId: "C1",
	userId: "F1",
	feedrSession: "private-session-for-first-sign-in",
} satisfies VerifiedFeedrAccount;

function newFeedrSessionKey() {
	return importFeedrSessionKey(randomBytes(32).toString("hex"));
}

test("a sample member keeps the same fictional Feedr identity across sign-ins", () => {
	const first = signInToSampleFeedr(member);
	const next = signInToSampleFeedr(member);
	assert.equal(first.userId, next.userId);
	assert.equal(first.companyId, next.companyId);
	assert.notEqual(first.feedrSession, next.feedrSession);
	assert.notEqual(signInToSampleFeedr(colleague).userId, first.userId);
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
		...verified,
		feedrSession: "private-second-session",
	};
	const results = await Promise.all([
		accounts.connect(member, verified),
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
		firstWon ? verified : competingSignIn,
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
		...verified,
		userId: "F2",
		feedrSession: "other-session",
	};
	const results = await Promise.all([
		accounts.connect(member, verified),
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
				results[0] === "connected" ? verified.userId : otherAccount.userId,
		},
	]);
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
		...verified,
		companyId: "C2",
		feedrSession: "other-company-session",
	};
	await accounts.connect(member, verified);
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
		[otherAccount.feedrSession, verified.feedrSession],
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
	await accounts.connect(member, verified);
	await accounts.connect(colleague, { ...verified, userId: "F2" });
	const row = await database
		.selectFrom("account")
		.selectAll()
		.where("slack_user_id", "=", member.userId)
		.executeTakeFirstOrThrow();
	assert(!row.encrypted_feedr_session.includes(verified.feedrSession));
	assert(!JSON.stringify(row).includes(verified.feedrSession));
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
