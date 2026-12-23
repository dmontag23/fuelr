import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	type BlockButtonAction,
	type EnvelopedEvent,
	webApi,
} from "@slack/bolt";
import type { AppHomeOpenedEvent, Button, HomeView } from "@slack/types";
import type { LunchPlan } from "#src/lunch-plan.ts";
import { samplePlan } from "#src/sample-plan.ts";
import { createService, type ServerEnvironment } from "#src/server.ts";
import type { SignInSubmission } from "#src/sign-in.ts";
import type { GetLunchPlanForUser } from "#src/slack/app.ts";
import { homeView } from "#src/slack/home.ts";
import { orderReviewView } from "#src/slack/order-review.ts";
import manifest from "../slack-manifest.json" with { type: "json" };

type SlackRequestPayload =
	| Pick<
			EnvelopedEvent<AppHomeOpenedEvent>,
			"type" | "team_id" | "event" | "authorizations"
	  >
	| Pick<
			BlockButtonAction,
			"type" | "team" | "user" | "trigger_id" | "actions" | "api_app_id"
	  >
	| { type: "url_verification"; challenge: string };

const testEnvironment = {
	FUELR_MODE: "sample",
	FUELR_PUBLIC_URL: "https://fuelr.test",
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

function homeButtons(view: HomeView): Button[] {
	const lunches = view.blocks
		.filter((block) => block.type === "layout" && "rows" in block)
		.flatMap((layout) => layout.rows)
		.flatMap((row) => row.items)
		.flatMap(({ block }) =>
			block.type === "container" ? block.child_blocks : [],
		);
	return view.blocks
		.concat(lunches)
		.flatMap((block) =>
			block.type === "actions" && "elements" in block ? block.elements : [],
		)
		.filter((element) => element.type === "button");
}

function homeButton(view: HomeView, label: string): Button {
	const button = homeButtons(view).find((button) => button.text.text === label);
	assert(button, `Home needs a ${label} button`);
	return button;
}

function buttonClick(button: Button, userId: string, triggerId: string) {
	assert(button.action_id);
	return {
		type: "block_actions",
		api_app_id: "A1",
		team: { id: "T1", domain: "test-workspace" },
		user: { id: userId, username: "test-user" },
		trigger_id: triggerId,
		actions: [
			{
				type: "button",
				action_id: button.action_id,
				text: button.text,
				value: button.value,
				url: button.url,
				block_id: "home-actions",
				action_ts: "1797843601.000001",
			},
		],
	} satisfies SlackRequestPayload;
}

function sampleSignInFields(form: string) {
	const browserToken = form.match(/name="browserToken" value="([^"]+)"/)?.[1];
	assert(
		browserToken,
		"Verifying a Slack code should open the Feedr sign-in form",
	);
	assert.match(form, /name="action" value="sign-in"/);
	return { action: "sign-in", browserToken } satisfies SignInSubmission;
}

async function startTestServer(
	testContext: TestContext,
	getLunchPlanForUser?: GetLunchPlanForUser,
) {
	const slackApiCalls: {
		method: string;
		args: webApi.ViewsPublishArguments | webApi.ViewsOpenArguments;
	}[] = [];
	testContext.mock.method(
		webApi.WebClient.prototype,
		"apiCall",
		async function (
			this: webApi.WebClient,
			...[method, args]:
				| ["auth.test", webApi.AuthTestArguments?]
				| ["views.publish", webApi.ViewsPublishArguments]
				| ["views.open", webApi.ViewsOpenArguments]
		) {
			assert.equal(this.token, testEnvironment.SLACK_BOT_TOKEN);
			if (method === "auth.test") {
				return {
					ok: true,
					team_id: "T1",
					bot_id: "B1",
					user_id: "UBOT",
				} satisfies webApi.AuthTestResponse;
			}
			slackApiCalls.push({ method, args });
			return { ok: true };
		},
	);

	const app = await createService(testEnvironment, getLunchPlanForUser);
	const server = await app.start({ host: "127.0.0.1", port: 0 });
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

	async function nextHome(userId: string, payload: SlackRequestPayload) {
		const nextCall = slackApiCalls.length;
		assert.equal((await postSignedRequest(payload)).status, 200);
		await testContext.waitFor(() => assert(slackApiCalls[nextCall]));
		const call = slackApiCalls[nextCall];
		assert(call?.method === "views.publish" && "user_id" in call.args);
		assert.equal(call.args.user_id, userId);
		assert(call.args.view.type === "home");
		return call.args.view;
	}

	function openHome(userId: string) {
		return nextHome(userId, {
			...appHomeOpenedPayload,
			event: { ...appHomeOpenedPayload.event, user: userId },
		});
	}

	async function startSignIn(userId: string, label = "Connect Feedr") {
		const welcome = await openHome(userId);
		const connect = homeButton(welcome, label);
		const prompt = await nextHome(
			userId,
			buttonClick(connect, userId, "connect-trigger"),
		);
		const openBrowser = homeButton(prompt, "Continue in browser");
		assert(openBrowser.url);
		const link = new URL(openBrowser.url);
		assert.equal(link.origin, testEnvironment.FUELR_PUBLIC_URL);
		const code = prompt.blocks
			.flatMap((block) =>
				block.type === "section" && "text" in block ? block.text?.text : [],
			)
			.join("")
			.match(/\b\d{6}\b/)?.[0];
		assert(code, "Slack should show a six-digit code");
		const browserUrl = serverUrl + link.pathname + link.search;
		const click = buttonClick(openBrowser, userId, "browser-trigger");
		assert.equal((await postSignedRequest(click)).status, 200);

		function submitForm(fields: Record<string, string>, origin = link.origin) {
			return fetch(browserUrl, {
				method: "POST",
				headers: { Origin: origin },
				body: new URLSearchParams(fields),
			});
		}

		const verification = { action: "verify", code } satisfies SignInSubmission;
		async function verifyCode() {
			const response = await submitForm(verification);
			assert.equal(response.status, 200);
			return sampleSignInFields(await response.text());
		}

		return { browserUrl, code, prompt, submitForm, verifyCode };
	}

	return {
		slackApiCalls,
		postSignedRequest,
		serverUrl,
		nextHome,
		openHome,
		startSignIn,
		stopServer: () => app.stop(),
	};
}

async function startConnectedServer(
	testContext: TestContext,
	userId: string,
	getLunchPlanForUser: GetLunchPlanForUser = async () => samplePlan(),
) {
	// Finish the sign-in before exercising refreshes or slow plan loads.
	let signingIn = true;
	const server = await startTestServer(testContext, async (slackUserId) =>
		signingIn ? samplePlan() : getLunchPlanForUser(slackUserId),
	);
	const { verifyCode, submitForm } = await server.startSignIn(userId);
	assert.equal((await submitForm(await verifyCode())).status, 200);
	signingIn = false;
	server.slackApiCalls.length = 0;
	return server;
}

test("the server requires FUELR_MODE=sample to start", async () => {
	for (const invalidMode of [undefined, "typo", "live"]) {
		await assert.rejects(
			() => createService({ ...testEnvironment, FUELR_MODE: invalidMode }),
			/FUELR_MODE/,
		);
	}
});

test("the server requires an HTTPS origin for links from Slack", async () => {
	for (const publicUrl of [
		undefined,
		"<PUBLIC_HTTPS_URL>",
		"http://fuelr.test",
		"https://user@fuelr.test",
		"https://fuelr.test/slack/events",
		"https://fuelr.test?redirect=elsewhere",
		"https://fuelr.test#fragment",
	]) {
		await assert.rejects(
			createService({ ...testEnvironment, FUELR_PUBLIC_URL: publicUrl }),
			/FUELR_PUBLIC_URL/,
		);
	}
});

test("the server rejects missing or blank Slack credentials", async () => {
	for (const invalidCredential of [undefined, " "]) {
		await assert.rejects(
			() =>
				createService({
					...testEnvironment,
					SLACK_BOT_TOKEN: invalidCredential,
				}),
			/SLACK_BOT_TOKEN/,
		);
		await assert.rejects(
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
		await startConnectedServer(testContext, "U1", () => pendingPlan.promise);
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

test("Home introduces fuelr and protects lunches from old buttons before sign-in", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => samplePlan());
	const { openHome, nextHome, postSignedRequest } = await startTestServer(
		testContext,
		loadPlan,
	);
	const welcome = await openHome("U1");
	const welcomeText = JSON.stringify(welcome);
	assert.match(welcomeText, /Plan office lunches on Feedr/);
	assert.match(welcomeText, /Sample data/);
	assert.doesNotMatch(welcomeText, /Chicken bowl/);
	assert.deepEqual(
		homeButtons(welcome).map((button) => button.text.text),
		["Connect Feedr"],
	);
	const connect = buttonClick(
		homeButton(welcome, "Connect Feedr"),
		"U1",
		"start",
	);
	assert.equal((await postSignedRequest(connect, "bad-signature")).status, 401);
	const otherWorkspace = { ...connect, team: { ...connect.team, id: "T2" } };
	assert.equal((await postSignedRequest(otherWorkspace)).status, 401);

	const previousPlan = homeView(samplePlan(), "sample", planLoadedAt);
	for (const label of ["Refresh", "Review order", "Help"]) {
		const click = buttonClick(homeButton(previousPlan, label), "U1", "old");
		assert.deepEqual(await nextHome("U1", click), welcome);
	}
	assert.equal(loadPlan.mock.callCount(), 0);
});

test("verifying the Slack code opens a sample sign-in without requesting credentials or loading lunches", async (testContext) => {
	const loadPlan = testContext.mock.fn(async (_userId: string) => samplePlan());
	const { startSignIn, openHome, slackApiCalls } = await startTestServer(
		testContext,
		loadPlan,
	);
	const { browserUrl, code, submitForm, prompt } = await startSignIn("U1");
	const firstVisit = await fetch(browserUrl);
	assert.equal(firstVisit.status, 200);
	assert.equal(firstVisit.headers.get("cache-control"), "no-store");
	const form = await firstVisit.text();
	assert.match(form, /Sample data/);
	assert.match(form, /name="code"/);
	assert.doesNotMatch(form, /type="password"/);
	// A six-digit code can coincidentally match a colour in the stylesheet.
	assert(!form.slice(form.indexOf("<body>")).includes(code));
	assert.equal((await fetch(browserUrl)).status, 200);
	assert.deepEqual(await openHome("U1"), prompt);
	assert.equal(loadPlan.mock.callCount(), 0);

	const submissions = await Promise.all([
		submitForm({ action: "verify", code }),
		submitForm({ action: "verify", code }),
	]);
	assert.deepEqual(submissions.map(({ status }) => status).sort(), [200, 410]);
	const sampleForm = await submissions.find((response) => response.ok)?.text();
	assert(sampleForm);
	assert.match(sampleForm, /Sign in to Feedr/);
	assert.match(sampleForm, /alex.morgan@example\.com/);
	assert.match(sampleForm, /type="email"[^>]* disabled/);
	assert.match(sampleForm, /type="password"[^>]* disabled/);
	assert.doesNotMatch(sampleForm, /name="(?:email|password)"/);
	const { browserToken } = sampleSignInFields(sampleForm);
	assert.equal((await fetch(browserUrl)).status, 410);
	const pendingHome = await openHome("U1");
	assert.match(JSON.stringify(pendingHome), /Finish signing in/);
	homeButton(pendingHome, "Cancel");
	assert(!JSON.stringify(slackApiCalls).includes(browserToken));
	assert.equal(loadPlan.mock.callCount(), 0);
});

test("a browser sign-in opens only the initiating user’s plan, exactly once", async (testContext) => {
	const loadPlan = testContext.mock.fn(async (_userId: string) => samplePlan());
	const { startSignIn, openHome, slackApiCalls } = await startTestServer(
		testContext,
		loadPlan,
	);
	const { browserUrl, submitForm, verifyCode } = await startSignIn("U1");
	const otherUser = await startSignIn("U2");
	assert.notEqual(otherUser.browserUrl, browserUrl);
	const signIn = await verifyCode();
	const submissions = await Promise.all([
		submitForm(signIn),
		submitForm(signIn),
	]);
	assert.deepEqual(submissions.map(({ status }) => status).sort(), [200, 410]);
	const confirmation = await submissions
		.find((response) => response.ok)
		?.text();
	assert(confirmation);
	assert.match(confirmation, /Sample account connected/);
	assert.match(confirmation, /Alex Morgan/);
	assert.match(confirmation, /Example Company · London office/);
	assert.match(confirmation, /Return to Slack to see your lunch plan/);
	assert.doesNotMatch(confirmation, /credit|place an order/i);
	assert.match(confirmation, /slack:\/\/app\?team=T1&amp;id=A1&amp;tab=home/);
	assert.equal((await fetch(browserUrl)).status, 410);
	assert.deepEqual(
		loadPlan.mock.calls.map((call) => call.arguments),
		[["U1"]],
	);
	const lastCall = slackApiCalls.at(-1);
	assert.partialDeepStrictEqual(lastCall, {
		method: "views.publish",
		args: { user_id: "U1" },
	});
	assert.match(JSON.stringify(lastCall?.args.view), /Chicken bowl/);
	assert.deepEqual(await openHome("U2"), otherUser.prompt);
	assert.match(JSON.stringify(await openHome("U1")), /Chicken bowl/);
});

test("only the verified browser form for this attempt can finish or cancel sign-in", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => samplePlan());
	const { startSignIn } = await startTestServer(testContext, loadPlan);
	const first = await startSignIn("U1");
	const second = await startSignIn("U2");
	const firstForm = await first.verifyCode();
	assert.equal((await second.submitForm(firstForm)).status, 410);
	const secondForm = await second.verifyCode();
	assert.equal((await second.submitForm(firstForm)).status, 410);
	assert.equal((await second.submitForm({ action: "cancel" })).status, 410);
	assert.equal(
		(await second.submitForm({ ...firstForm, action: "cancel" })).status,
		410,
	);
	assert.equal(
		(await second.submitForm(secondForm, "https://other.test")).status,
		403,
	);
	assert.equal((await second.submitForm({ action: "sign-in" })).status, 400);
	assert.equal(loadPlan.mock.callCount(), 0);
	assert.equal((await second.submitForm(secondForm)).status, 200);
	assert.equal(loadPlan.mock.callCount(), 1);
});

test("a forwarded link, incomplete form, or cross-site submission cannot connect an account", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => samplePlan());
	const { startSignIn } = await startTestServer(testContext, loadPlan);
	const { submitForm, code } = await startSignIn("U1");
	const correct = { action: "verify", code };
	assert.equal((await submitForm(correct, "https://other.test")).status, 403);
	assert.equal((await submitForm({ action: "verify" })).status, 400);
	assert.equal((await submitForm({ action: "approve", code })).status, 400);
	const oversized = await submitForm({
		action: "verify",
		code: "9".repeat(1100),
	});
	assert.equal(oversized.status, 400);
	assert.doesNotMatch(await oversized.text(), /999999/);
	const wrongCode = code === "123456" ? "654321" : "123456";
	const response = await submitForm({ action: "verify", code: wrongCode });
	assert.equal(response.status, 422);
	assert.match(await response.text(), /Try again/);
	assert.equal(loadPlan.mock.callCount(), 0);
	assert.equal((await submitForm(correct)).status, 200);
});

test("a failed Home update leaves sign-in complete and keeps private details out of logs", async (testContext) => {
	const logError = testContext.mock.method(console, "error", () => {});
	const loadPlan = testContext.mock.fn(async () => samplePlan());
	loadPlan.mock.mockImplementationOnce(async () => {
		throw new Error("private account details");
	});
	const { startSignIn, openHome } = await startTestServer(
		testContext,
		loadPlan,
	);
	const { code, submitForm, verifyCode } = await startSignIn("U1");
	const submission = await verifyCode();
	assert.equal((await submitForm(submission)).status, 200);
	assert.equal((await submitForm(submission)).status, 410);
	assert.match(JSON.stringify(await openHome("U1")), /Chicken bowl/);
	const logs = JSON.stringify(
		logError.mock.calls.map((call) => call.arguments),
	);
	assert.doesNotMatch(logs, /private account details/);
	assert(!logs.includes(code));
	assert(!logs.includes(submission.browserToken));
});

test("too many incorrect codes invalidate the link and offer a fresh sign-in in Slack", async (testContext) => {
	const { startSignIn } = await startTestServer(testContext);
	const { code, browserUrl, submitForm } = await startSignIn("U1");
	const wrongCode = code === "000000" ? "111111" : "000000";
	for (let attempt = 1; attempt <= 5; attempt++) {
		const response = await submitForm({ action: "verify", code: wrongCode });
		assert.equal(response.status, attempt === 5 ? 429 : 422);
	}
	assert.equal((await submitForm({ action: "verify", code })).status, 410);
	assert.notEqual(
		(await startSignIn("U1", "Try again")).browserUrl,
		browserUrl,
	);
});

test("cancelling in Slack only affects the matching user and sign-in attempt", async (testContext) => {
	const { startSignIn, nextHome } = await startTestServer(testContext);
	const first = await startSignIn("U1");
	const cancel = homeButton(first.prompt, "Cancel");
	await nextHome("U2", buttonClick(cancel, "U2", "other"));
	assert.equal((await fetch(first.browserUrl)).status, 200);
	const cancelled = await nextHome("U1", buttonClick(cancel, "U1", "cancel"));
	assert.match(JSON.stringify(cancelled), /Sign-in cancelled/);
	assert.deepEqual(
		homeButtons(cancelled).map((button) => button.text.text),
		["Try again"],
	);
	const second = await startSignIn("U1", "Try again");
	assert.equal(
		(await first.submitForm({ action: "verify", code: first.code })).status,
		410,
	);
	await nextHome("U1", buttonClick(cancel, "U1", "stale"));
	const sampleForm = await second.verifyCode();
	assert.equal((await second.submitForm(sampleForm)).status, 200);
});

test("cancelling in the browser or letting the code expire allows a fresh attempt", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { startSignIn, slackApiCalls } = await startTestServer(testContext);
	const first = await startSignIn("U1");
	const cancelled = await first.submitForm({ action: "cancel" });
	assert.match(await cancelled.text(), /Sign-in cancelled/);
	assert.equal((await fetch(first.browserUrl)).status, 410);
	const second = await startSignIn("U1", "Try again");
	testContext.mock.timers.tick(10 * 60_000);
	assert.equal((await fetch(second.browserUrl)).status, 410);
	const expired = await second.submitForm({
		action: "verify",
		code: second.code,
	});
	assert.equal(expired.status, 410);
	assert.match(await expired.text(), /expired/);
	assert.match(JSON.stringify(slackApiCalls.at(-1)?.args.view), /expired/);
	const third = await startSignIn("U1", "Try again");
	assert.equal((await third.submitForm(await third.verifyCode())).status, 200);
});

test("cancelling from Slack or the browser invalidates an open Feedr form", async (testContext) => {
	const { startSignIn, openHome, nextHome } =
		await startTestServer(testContext);
	const first = await startSignIn("U1");
	const firstForm = await first.verifyCode();
	const cancel = homeButton(await openHome("U1"), "Cancel");
	await nextHome("U1", buttonClick(cancel, "U1", "cancel"));
	assert.equal((await first.submitForm(firstForm)).status, 410);
	const second = await startSignIn("U1", "Try again");
	const secondForm = await second.verifyCode();
	const cancelled = await second.submitForm({
		...secondForm,
		action: "cancel",
	});
	assert.match(await cancelled.text(), /Sign-in cancelled/);
	assert.equal((await second.submitForm(secondForm)).status, 410);
	homeButton(await openHome("U1"), "Try again");
});

test("verifying the code does not extend the sign-in deadline", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { startSignIn, openHome } = await startTestServer(testContext);
	const { submitForm, verifyCode } = await startSignIn("U1");
	testContext.mock.timers.tick(9 * 60_000);
	const sampleForm = await verifyCode();
	testContext.mock.timers.tick(60_000);
	const expired = await submitForm(sampleForm);
	assert.equal(expired.status, 410);
	assert.match(await expired.text(), /expired/);
	homeButton(await openHome("U1"), "Try again");
});

test("opening an expired link from a stale Home view immediately offers Try again", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { startSignIn, nextHome } = await startTestServer(testContext);
	const { prompt, browserUrl } = await startSignIn("U1");
	testContext.mock.timers.tick(10 * 60_000);
	const openBrowser = homeButton(prompt, "Continue in browser");
	const updated = await nextHome("U1", buttonClick(openBrowser, "U1", "stale"));
	assert.match(JSON.stringify(updated), /expired/);
	homeButton(updated, "Try again");
	assert.equal((await fetch(browserUrl)).status, 410);
});

test("Home publishes the sample plan to the visitor and Help opens a dialog", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { postSignedRequest, slackApiCalls } = await startConnectedServer(
		testContext,
		"U1",
	);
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
	const { postSignedRequest, slackApiCalls } = await startConnectedServer(
		testContext,
		"U1",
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
	const { postSignedRequest, slackApiCalls } = await startConnectedServer(
		testContext,
		"U2",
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
	const { postSignedRequest, slackApiCalls } = await startConnectedServer(
		testContext,
		"U2",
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
