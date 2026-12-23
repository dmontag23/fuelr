import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	type BlockButtonAction,
	type EnvelopedEvent,
	webApi,
} from "@slack/bolt";
import type { AppHomeOpenedEvent, Button } from "@slack/types";
import type { LunchPlan } from "#src/lunch-plan.ts";
import { samplePlan } from "#src/sample-plan.ts";
import { createService, type ServerEnvironment } from "#src/server.ts";
import type { GetLunchPlanForUser } from "#src/slack/app.ts";
import { homeView } from "#src/slack/home.ts";
import { orderReviewView } from "#src/slack/order-review.ts";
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

const planLoadedAt = new Date("2026-12-18T09:00:00Z");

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

function homeButton(view: ReturnType<typeof homeView>, label: string): Button {
	const lunches = view.blocks
		.filter((block) => block.type === "layout")
		.flatMap((layout) => layout.rows)
		.flatMap((row) => row.items)
		.flatMap(({ block }) =>
			block.type === "container" ? block.child_blocks : [],
		);
	const button = [...view.blocks, ...lunches]
		.filter((block) => block.type === "actions")
		.flatMap((block) => block.elements)
		.find(
			(element) => element.type === "button" && element.text.text === label,
		);
	assert(button?.type === "button", `Home needs a ${label} button`);
	return button;
}

function buttonClick(button: Button, userId: string, triggerId: string) {
	assert(button.action_id);
	return {
		type: "block_actions",
		team: { id: "T1", domain: "test-workspace" },
		user: { id: userId, username: "test-user" },
		trigger_id: triggerId,
		actions: [
			{
				type: "button",
				action_id: button.action_id,
				text: button.text,
				value: button.value,
				block_id: "home-actions",
				action_ts: "1797843601.000001",
			},
		],
	} satisfies SlackRequestPayload;
}

async function startTestServer(
	testContext: TestContext,
	getLunchPlanForUser?: GetLunchPlanForUser,
) {
	const slackApiCalls: { method: string; args: Record<string, unknown> }[] = [];
	testContext.mock.method(
		webApi.WebClient.prototype,
		"apiCall",
		async function (this: webApi.WebClient, method: string, args = {}) {
			assert.equal(this.token, testEnvironment.SLACK_BOT_TOKEN);
			slackApiCalls.push({ method, args });
			if (method === "auth.test") {
				return { ok: true, team_id: "T1", bot_id: "B1", user_id: "UBOT" };
			}
			return { ok: true };
		},
	);

	const app = await createService(testEnvironment, getLunchPlanForUser);
	const server = await app.start({ host: "127.0.0.1", port: 0 });
	// Observe calls after startup, which verifies the bot with auth.test.
	slackApiCalls.length = 0;
	testContext.after(async () => {
		if (server.listening) await app.stop();
	});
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
	return {
		slackApiCalls,
		postSignedRequest,
		serverUrl,
		stopServer: () => app.stop(),
	};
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

test("the health check reports readiness without loading a lunch or contacting Slack", async (testContext) => {
	const getLunchPlanForUser = testContext.mock.fn(async () => samplePlan());
	const { serverUrl, slackApiCalls } = await startTestServer(
		testContext,
		getLunchPlanForUser,
	);

	const response = await fetch(`${serverUrl}/health`);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { status: "ok" });
	assert.equal(getLunchPlanForUser.mock.callCount(), 0);
	assert.deepEqual(slackApiCalls, []);
});

test("shutdown stops new requests and finishes a Home update already acknowledged to Slack", async (testContext) => {
	const pendingPlan = Promise.withResolvers<LunchPlan>();
	const { postSignedRequest, serverUrl, slackApiCalls, stopServer } =
		await startTestServer(testContext, () => pendingPlan.promise);
	const response = await postSignedRequest(appHomeOpenedPayload);
	assert.equal(response.status, 200);

	const onServerStopped = testContext.mock.fn();
	const shutdown = stopServer().then(onServerStopped);
	await assert.rejects(fetch(`${serverUrl}/health`), TypeError);
	assert.equal(onServerStopped.mock.callCount(), 0);

	pendingPlan.resolve(samplePlan());
	await shutdown;
	assert.partialDeepStrictEqual(slackApiCalls, [
		{ method: "views.publish", args: { user_id: "U1" } },
	]);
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
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { postSignedRequest, slackApiCalls } =
		await startTestServer(testContext);
	const homeResponse = await postSignedRequest(appHomeOpenedPayload);
	assert.equal(homeResponse.status, 200);
	const expectedHomeView = homeView(samplePlan(), "sample", planLoadedAt);
	await testContext.waitFor(() =>
		assert.deepEqual(slackApiCalls, [
			{
				method: "views.publish",
				args: { user_id: "U1", view: expectedHomeView },
			},
		]),
	);

	const helpButton = homeButton(expectedHomeView, "Help");
	const helpClick = buttonClick(helpButton, "U1", "help-trigger");
	const otherWorkspaceClick = {
		...helpClick,
		team: { ...helpClick.team, id: "T2" },
	};
	assert.equal((await postSignedRequest(otherWorkspaceClick)).status, 401);
	assert.equal((await postSignedRequest(helpClick)).status, 200);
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

test("Refresh loads the visitor’s latest plan in place, and the next Home visit checks again", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const plan = samplePlan();
	let latestPlan: LunchPlan = {
		...plan,
		days: plan.days.filter((day) => day.status === "ordered"),
	};
	const getLunchPlanForUser = testContext.mock.fn(
		async (_userId: string) => latestPlan,
	);
	const { postSignedRequest, slackApiCalls } = await startTestServer(
		testContext,
		getLunchPlanForUser,
	);
	const refreshButton = homeButton(
		homeView(plan, "sample", planLoadedAt),
		"Refresh",
	);
	const click = buttonClick(refreshButton, "U1", "refresh-trigger");
	assert.equal((await postSignedRequest(click)).status, 200);
	await testContext.waitFor(() => assert.equal(slackApiCalls.length, 1));
	assert.deepEqual(slackApiCalls[0], {
		method: "views.publish",
		args: { user_id: "U1", view: homeView(latestPlan, "sample", planLoadedAt) },
	});

	latestPlan = plan;
	const nextVisit = new Date("2026-12-18T09:05:00Z");
	testContext.mock.timers.setTime(nextVisit.getTime());
	assert.equal((await postSignedRequest(appHomeOpenedPayload)).status, 200);
	await testContext.waitFor(() => assert.equal(slackApiCalls.length, 2));
	assert.deepEqual(slackApiCalls[1], {
		method: "views.publish",
		args: { user_id: "U1", view: homeView(plan, "sample", nextVisit) },
	});
	assert.deepEqual(
		getLunchPlanForUser.mock.calls.map((call) => call.arguments),
		[["U1"], ["U1"]],
	);
});

test("Review order acknowledges the click and opens the visitor’s latest draft for the selected date", async (testContext) => {
	const plan = samplePlan();
	const reviewButton = homeButton(
		homeView(plan, "sample", planLoadedAt),
		"Review order",
	);
	const pendingPlan = Promise.withResolvers<LunchPlan>();
	const getLunchPlanForUser = testContext.mock.fn(
		(_userId: string) => pendingPlan.promise,
	);
	const { postSignedRequest, slackApiCalls } = await startTestServer(
		testContext,
		getLunchPlanForUser,
	);
	const click = buttonClick(reviewButton, "U2", "review-trigger");
	assert.equal((await postSignedRequest(click)).status, 200);
	assert.deepEqual(getLunchPlanForUser.mock.calls[0]?.arguments, ["U2"]);
	assert.deepEqual(slackApiCalls, []);

	const monday = plan.days[0];
	assert(monday?.status === "draft");
	const updatedPlan = {
		...plan,
		days: [
			{ ...monday, date: Temporal.PlainDate.from("2026-12-24") },
			{
				...monday,
				items: [
					...monday.items,
					{ name: "Water", quantity: 1, unitPricePence: 100 },
				],
			},
		],
	} satisfies LunchPlan;
	pendingPlan.resolve(updatedPlan);
	await testContext.waitFor(() => assert.equal(slackApiCalls.length, 1));
	assert.deepEqual(slackApiCalls[0], {
		method: "views.open",
		args: {
			trigger_id: "review-trigger",
			view: orderReviewView(updatedPlan, "2026-12-21", "sample"),
		},
	});
});

test("Slack gets an acknowledgement while the visitor’s plan is still loading", async (testContext) => {
	const pendingPlan = Promise.withResolvers<LunchPlan>();
	const getLunchPlanForUser = testContext.mock.fn(
		(_userId: string) => pendingPlan.promise,
	);
	const { postSignedRequest, slackApiCalls } = await startTestServer(
		testContext,
		getLunchPlanForUser,
	);
	const homeResponse = await postSignedRequest({
		...appHomeOpenedPayload,
		event: { ...appHomeOpenedPayload.event, user: "U2" },
	});
	assert.equal(homeResponse.status, 200);
	assert.deepEqual(getLunchPlanForUser.mock.calls[0]?.arguments, ["U2"]);
	assert.equal(slackApiCalls.length, 0);

	pendingPlan.resolve(samplePlan());
	await testContext.waitFor(() =>
		assert.partialDeepStrictEqual(slackApiCalls[0], {
			method: "views.publish",
			args: { user_id: "U2" },
		}),
	);
});

test("invalid signatures and other workspaces cannot load a plan", async (testContext) => {
	const getLunchPlanForUser = testContext.mock.fn(async () => samplePlan());
	const { postSignedRequest, slackApiCalls } = await startTestServer(
		testContext,
		getLunchPlanForUser,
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
	assert.equal(getLunchPlanForUser.mock.callCount(), 0);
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
