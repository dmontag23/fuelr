import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	type BlockButtonAction,
	type EnvelopedEvent,
	webApi,
} from "@slack/bolt";
import type { ActionsBlock, AppHomeOpenedEvent, HomeView } from "@slack/types";
import { samplePlan } from "#src/sample-plan.ts";
import { createService, type ServerEnvironment } from "#src/server.ts";
import { createSlackApp } from "#src/slack/app.ts";
import { homeView } from "#src/slack/home.ts";
import manifest from "../slack-manifest.json" with { type: "json" };

type SlackRequestPayload =
	| Pick<
			EnvelopedEvent<AppHomeOpenedEvent>,
			"type" | "team_id" | "event" | "authorizations"
	  >
	| Pick<BlockButtonAction, "type" | "team" | "user" | "trigger_id" | "actions">
	| { type: "url_verification"; challenge: string };

const testEnvironment = {
	FUELR_MODE: "sample",
	SLACK_SIGNING_SECRET: "test-signing-secret",
	SLACK_BOT_TOKEN: "test-bot-token",
} satisfies ServerEnvironment;

const appHomeOpenedPayload = {
	type: "event_callback",
	team_id: "T1",
	event: {
		type: "app_home_opened",
		tab: "home",
		user: "U1",
		channel: "D1",
		event_ts: "1797843600.000001",
	},
} satisfies SlackRequestPayload;

async function startTestServer(
	testContext: TestContext,
	getHomeViewForUser?: (userId: string) => Promise<HomeView>,
) {
	const slackApiCalls: { method: string; args: Record<string, unknown> }[] = [];
	testContext.mock.method(
		webApi.WebClient.prototype,
		"apiCall",
		async function (this: webApi.WebClient, method: string, args = {}) {
			assert.equal(this.token, testEnvironment.SLACK_BOT_TOKEN);
			if (method === "auth.test") {
				return { ok: true, team_id: "T1", bot_id: "B1", user_id: "UBOT" };
			}
			slackApiCalls.push({ method, args });
			return { ok: true };
		},
	);

	const app = getHomeViewForUser
		? await createSlackApp({
				botToken: testEnvironment.SLACK_BOT_TOKEN,
				signingSecret: testEnvironment.SLACK_SIGNING_SECRET,
				getHomeViewForUser,
			})
		: await createService(testEnvironment);
	const server = await app.start({ host: "127.0.0.1", port: 0 });
	testContext.after(() => app.stop());
	const address = server.address();
	assert(address && typeof address === "object");
	const serverUrl = `http://127.0.0.1:${address.port}`;

	function postSignedRequest(
		payload: SlackRequestPayload,
		signingSecret = testEnvironment.SLACK_SIGNING_SECRET,
	) {
		const isInteraction = payload.type === "block_actions";
		const endpoint = isInteraction
			? manifest.settings.interactivity
			: manifest.settings.event_subscriptions;
		const requestUrl = new URL(
			endpoint.request_url.replace("<PUBLIC_HTTPS_URL>", serverUrl),
		);
		assert.equal(
			requestUrl.origin,
			serverUrl,
			"Use <PUBLIC_HTTPS_URL> in slack-manifest.json to keep test requests local.",
		);
		const payloadJson = JSON.stringify(payload);
		const body = isInteraction
			? new URLSearchParams({ payload: payloadJson }).toString()
			: payloadJson;
		const timestamp = Math.floor(Date.now() / 1000);
		const signature = createHmac("sha256", signingSecret)
			.update(`v0:${timestamp}:${body}`)
			.digest("hex");
		return fetch(requestUrl, {
			method: "POST",
			headers: {
				"Content-Type": isInteraction
					? "application/x-www-form-urlencoded"
					: "application/json",
				"X-Slack-Request-Timestamp": String(timestamp),
				"X-Slack-Signature": `v0=${signature}`,
			},
			body,
			signal: AbortSignal.timeout(3000),
		});
	}
	return { slackApiCalls, postSignedRequest };
}

test("the server requires FUELR_MODE=sample to start", () => {
	for (const invalidMode of [undefined, "typo", "live"]) {
		assert.throws(
			() => createService({ ...testEnvironment, FUELR_MODE: invalidMode }),
			/FUELR_MODE/,
		);
	}
});

test("the server rejects missing or blank Slack credentials", () => {
	for (const invalidCredential of [undefined, " "]) {
		assert.throws(
			() =>
				createService({
					...testEnvironment,
					SLACK_BOT_TOKEN: invalidCredential,
				}),
			/SLACK_BOT_TOKEN/,
		);
		assert.throws(
			() =>
				createService({
					...testEnvironment,
					SLACK_SIGNING_SECRET: invalidCredential,
				}),
			/SLACK_SIGNING_SECRET/,
		);
	}
});

test("the server reports failed Slack bot verification without exposing the token", async (testContext) => {
	testContext.mock.method(webApi.WebClient.prototype, "apiCall", async () => {
		throw new Error(`Rejected ${testEnvironment.SLACK_BOT_TOKEN}`);
	});
	await assert.rejects(createService(testEnvironment), (error: Error) => {
		assert.match(error.message, /SLACK_BOT_TOKEN/);
		assert(!error.message.includes(testEnvironment.SLACK_BOT_TOKEN));
		return true;
	});
});

test("Slack can verify the event URL with a signed challenge", async (testContext) => {
	const { postSignedRequest, slackApiCalls } =
		await startTestServer(testContext);
	const urlVerificationPayload = {
		type: "url_verification",
		challenge: "verify-me",
	} satisfies SlackRequestPayload;
	const invalidSignatureResponse = await postSignedRequest(
		urlVerificationPayload,
		"wrong-secret",
	);
	assert.equal(invalidSignatureResponse.status, 401);
	const response = await postSignedRequest(urlVerificationPayload);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		challenge: urlVerificationPayload.challenge,
	});
	assert.deepEqual(slackApiCalls, []);
});

test("Home publishes the sample plan to the visitor and Help opens a dialog", async (testContext) => {
	const { postSignedRequest, slackApiCalls } =
		await startTestServer(testContext);
	const homeResponse = await postSignedRequest(appHomeOpenedPayload);
	assert.equal(homeResponse.status, 200);
	const expectedHomeView = homeView(samplePlan(), "sample");
	await testContext.waitFor(() =>
		assert.deepEqual(slackApiCalls, [
			{
				method: "views.publish",
				args: { user_id: "U1", view: expectedHomeView },
			},
		]),
	);

	const helpButton = expectedHomeView.blocks
		.filter((block): block is ActionsBlock => block.type === "actions")
		.flatMap((block) => block.elements)
		.find(
			(element) => element.type === "button" && element.text.text === "Help",
		);
	assert(helpButton?.type === "button");
	const helpActionId = helpButton.action_id;
	assert(helpActionId, "The Help button must have an action ID.");
	const clickHelpButton = (teamId: string) =>
		postSignedRequest({
			type: "block_actions",
			team: { id: teamId, domain: "test-workspace" },
			user: { id: "U1", username: "test-user" },
			trigger_id: "help-trigger",
			actions: [
				{
					type: "button",
					action_id: helpActionId,
					text: helpButton.text,
					block_id: "home-actions",
					action_ts: "1797843601.000001",
				},
			],
		});
	assert.equal((await clickHelpButton("T2")).status, 401);
	assert.equal((await clickHelpButton("T1")).status, 200);
	await testContext.waitFor(() =>
		assert.partialDeepStrictEqual(slackApiCalls[1], {
			method: "views.open",
			args: {
				trigger_id: "help-trigger",
				view: { type: "modal", title: { text: "Lunch plan help" } },
			},
		}),
	);
});

test("Slack gets an acknowledgement while the visitor’s plan is still loading", async (testContext) => {
	const pendingHomeView = Promise.withResolvers<HomeView>();
	const getHomeViewForUser = testContext.mock.fn(
		(_userId: string) => pendingHomeView.promise,
	);
	const { postSignedRequest, slackApiCalls } = await startTestServer(
		testContext,
		getHomeViewForUser,
	);
	const homeResponse = await postSignedRequest({
		...appHomeOpenedPayload,
		event: { ...appHomeOpenedPayload.event, user: "U2" },
	});
	assert.equal(homeResponse.status, 200);
	assert.deepEqual(getHomeViewForUser.mock.calls[0]?.arguments, ["U2"]);
	assert.equal(slackApiCalls.length, 0);

	pendingHomeView.resolve(homeView(samplePlan(), "sample"));
	await testContext.waitFor(() =>
		assert.partialDeepStrictEqual(slackApiCalls[0], {
			method: "views.publish",
			args: { user_id: "U2" },
		}),
	);
});

test("invalid signatures and other workspaces cannot load a plan", async (testContext) => {
	const getHomeViewForUser = testContext.mock.fn(async () =>
		homeView(samplePlan(), "sample"),
	);
	const { postSignedRequest, slackApiCalls } = await startTestServer(
		testContext,
		getHomeViewForUser,
	);
	const invalidSignatureResponse = await postSignedRequest(
		appHomeOpenedPayload,
		"wrong-secret",
	);
	assert.equal(invalidSignatureResponse.status, 401);
	const otherWorkspacePayload = { ...appHomeOpenedPayload, team_id: "T2" };
	assert.equal((await postSignedRequest(otherWorkspacePayload)).status, 401);
	const mismatchedWorkspaceResponse = await postSignedRequest({
		...otherWorkspacePayload,
		authorizations: [
			{ team_id: "T1", enterprise_id: null, user_id: "UBOT", is_bot: true },
		],
	});
	assert.equal(mismatchedWorkspaceResponse.status, 401);
	assert.equal(getHomeViewForUser.mock.callCount(), 0);
	assert.deepEqual(slackApiCalls, []);
});

test("opening Messages does not refresh Home", async (testContext) => {
	const { postSignedRequest, slackApiCalls } =
		await startTestServer(testContext);
	const messagesResponse = await postSignedRequest({
		...appHomeOpenedPayload,
		event: { ...appHomeOpenedPayload.event, tab: "messages" },
	});
	assert.equal(messagesResponse.status, 200);
	assert.deepEqual(slackApiCalls, []);
});
