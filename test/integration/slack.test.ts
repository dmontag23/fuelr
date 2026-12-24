import assert from "node:assert/strict";
import { createHmac, hash, randomBytes } from "node:crypto";
import { type TestContext, test } from "node:test";
import { format } from "node:util";
import {
	type BlockButtonAction,
	type EnvelopedEvent,
	webApi,
} from "@slack/bolt";
import type { AppHomeOpenedEvent, Button, HomeView } from "@slack/types";
import { sql } from "kysely";
import {
	type ConnectedAccount,
	createAccountAccess,
	type LoadLunchPlan,
} from "#src/accounts/account-access.ts";
import { importFeedrSessionKey } from "#src/accounts/feedr-session-encryption.ts";
import type { SampleSignInSubmission } from "#src/browser/sample-feedr-sign-in.ts";
import { openDatabase } from "#src/database/postgres.ts";
import type { LunchPlan } from "#src/lunch-plan.ts";
import { signInToSampleFeedr } from "#src/sample-feedr-data/account.ts";
import { createSampleLunchPlan } from "#src/sample-feedr-data/lunch-plan.ts";
import { createService, type ServerEnvironment } from "#src/server.ts";
import { homeView } from "#src/slack/home.ts";
import { orderReviewView } from "#src/slack/order-review.ts";
import manifest from "../../slack-manifest.json" with { type: "json" };
import { createTestDatabase } from "./database.ts";

type SlackRequestPayload =
	| Pick<
			EnvelopedEvent<AppHomeOpenedEvent>,
			"type" | "team_id" | "api_app_id" | "event" | "authorizations"
	  >
	| (Pick<
			BlockButtonAction,
			"type" | "team" | "user" | "trigger_id" | "actions" | "api_app_id"
	  > & {
			view?: Pick<NonNullable<BlockButtonAction["view"]>, "private_metadata">;
	  })
	| { type: "url_verification"; challenge: string };

const testEnvironment = {
	FUELR_SESSION_KEY: randomBytes(32).toString("hex"),
	FUELR_MODE: "sample",
	FUELR_PUBLIC_URL: "https://fuelr.test",
	SLACK_SIGNING_SECRET: "test-signing-secret",
	SLACK_BOT_TOKEN: "test-bot-token",
} satisfies Omit<ServerEnvironment, "DATABASE_URL">;

const planLoadedAt = new Date("2026-12-18T09:00:00Z");

function captureErrorLog(testContext: TestContext) {
	const logError = testContext.mock.method(console, "error", () => {});
	// Include exception messages and stacks, which JSON.stringify omits.
	return () =>
		logError.mock.calls.map((call) => format(...call.arguments)).join("\n");
}

const appHomeOpenedPayload = {
	type: "event_callback",
	api_app_id: "A1",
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

function signInCodeOnHome(view: HomeView) {
	const codeParagraph = view.blocks
		.flatMap((block) =>
			block.type === "rich_text" && "elements" in block ? block.elements : [],
		)
		.find((element) => element.type === "rich_text_section");
	if (codeParagraph?.elements.length !== 1) return;
	const code = codeParagraph.elements[0];
	if (code?.type === "text" && code.style?.bold) return code.text;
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

function homeButtonClick(
	view: HomeView,
	label: string,
	userId = "U1",
	triggerId = "home-button",
) {
	assert(
		view.private_metadata,
		"Connected views must identify their Slack link",
	);
	return {
		...buttonClick(homeButton(view, label), userId, triggerId),
		view: { private_metadata: view.private_metadata },
	} satisfies SlackRequestPayload;
}

function sampleFeedrSignInFields(form: string) {
	const browserToken = form.match(/name="browserToken" value="([^"]+)"/)?.[1];
	assert(
		browserToken,
		"Verifying a Slack code should open the Feedr sign-in form",
	);
	assert.match(form, /name="action" value="sign-in"/);
	assert.doesNotMatch(form, /slack:\/\/|Back to Slack/);
	assert.match(form, /<option value="alex">alex\.morgan@example\.com/);
	assert.match(form, /<option value="sam">sam\.patel@example\.com/);
	return {
		action: "sign-in",
		browserToken,
		sampleAccount: "alex",
	} satisfies SampleSignInSubmission;
}

async function startTestServer(
	testContext: TestContext,
	loadLunchPlan?: LoadLunchPlan,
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

	let app: Awaited<ReturnType<typeof createService>> | undefined;
	async function stopServer() {
		await app?.stop();
		app = undefined;
	}
	testContext.after(stopServer);
	const databaseUrl = await createTestDatabase(testContext);
	async function startServer(
		feedrSessionKey = testEnvironment.FUELR_SESSION_KEY,
	) {
		const environment = {
			...testEnvironment,
			DATABASE_URL: databaseUrl,
			FUELR_SESSION_KEY: feedrSessionKey,
		} satisfies ServerEnvironment;
		app = await createService(environment, loadLunchPlan);
		const server = await app.start({ host: "127.0.0.1", port: 0 });
		const address = server.address();
		assert(address && typeof address === "object");
		return `http://127.0.0.1:${address.port}`;
	}
	let serverUrl = await startServer();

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

	function signInFromHome(prompt: HomeView, label: string) {
		const openBrowser = homeButton(prompt, label);
		assert(openBrowser.url, `${label} should open the browser directly`);
		const link = new URL(openBrowser.url);
		assert.equal(link.origin, testEnvironment.FUELR_PUBLIC_URL);
		assert.match(link.pathname, /^\/connect\/[A-Za-z0-9_-]{43}$/);
		assert.equal(link.search, "");
		assert.equal(link.hash, "");
		const displayedCode = signInCodeOnHome(prompt);
		assert(
			displayedCode,
			"Home should show the sign-in code in bold on its own line",
		);
		assert.match(
			displayedCode,
			/^\d{3} \d{3}$/,
			"Home should show the code in two groups of three digits",
		);
		const code = displayedCode.replace(" ", "");

		function submitForm(
			fields: Record<string, string>,
			headers?: { Origin?: string; "User-Agent"?: string },
		) {
			return fetch(serverUrl + link.pathname, {
				method: "POST",
				headers: { Origin: link.origin, ...headers },
				body: new URLSearchParams(fields),
			});
		}

		const verification = {
			action: "verify",
			code,
		} satisfies SampleSignInSubmission;
		async function verifyCode() {
			const response = await submitForm(verification);
			assert.equal(response.status, 200);
			return sampleFeedrSignInFields(await response.text());
		}

		return {
			browserUrl: serverUrl + link.pathname,
			code,
			displayedCode,
			prompt,
			submitForm,
			verifyCode,
		};
	}

	async function startSignIn(userId: string, label = "Connect Feedr") {
		return signInFromHome(await openHome(userId), label);
	}

	async function startFeedrAccountSwitch(plan: HomeView) {
		const settings = await nextHome("U1", homeButtonClick(plan, "Settings"));
		const prompt = await nextHome(
			"U1",
			homeButtonClick(settings, "Switch account"),
		);
		return { ...signInFromHome(prompt, "Switch in browser"), settings };
	}

	return {
		slackApiCalls,
		postSignedRequest,
		databaseUrl,
		get serverUrl() {
			return serverUrl;
		},
		nextHome,
		openHome,
		startSignIn,
		startFeedrAccountSwitch,
		stopServer,
		async restartServer(feedrSessionKey?: string) {
			await stopServer();
			serverUrl = await startServer(feedrSessionKey);
		},
	};
}

async function startConnectedServer(
	testContext: TestContext,
	userId: string,
	loadLunchPlan: LoadLunchPlan = async () => createSampleLunchPlan(),
) {
	// Finish the sign-in before exercising refreshes or slow plan loads.
	let connectedAccount: ConnectedAccount | undefined;
	const server = await startTestServer(testContext, async (account) => {
		if (connectedAccount) return loadLunchPlan(account);
		connectedAccount = account;
		return createSampleLunchPlan();
	});
	const { verifyCode, submitForm } = await server.startSignIn(userId);
	assert.equal((await submitForm(await verifyCode())).status, 200);
	assert(connectedAccount);
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home" && home.private_metadata);
	const linkId = home.private_metadata;
	const planButtonClick = (label: string, triggerId: string) =>
		homeButtonClick(home, label, userId, triggerId);
	server.slackApiCalls.length = 0;
	return Object.assign(server, {
		planButtonClick,
		home,
		linkId,
		accountId: connectedAccount.accountId,
	});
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

test("the server rejects an invalid Feedr session key or database URL without including secrets", async () => {
	for (const key of [
		undefined,
		"a".repeat(63),
		"x".repeat(64),
		"a".repeat(66),
	]) {
		await assert.rejects(
			createService({ ...testEnvironment, FUELR_SESSION_KEY: key }),
			/FUELR_SESSION_KEY/,
		);
	}
	for (const url of [
		undefined,
		"https://fuelr.test",
		"postgres://localhost/",
		"postgres://fuelr:private-password@127.0.0.1:1/fuelr_test",
	]) {
		await assert.rejects(
			createService({ ...testEnvironment, DATABASE_URL: url }),
			(error: Error) => {
				assert.match(error.message, /DATABASE_URL/);
				assert.doesNotMatch(error.stack ?? "", /private-password/);
				return true;
			},
		);
	}
});

test("the server reports failed Slack bot verification without exposing the token", async (testContext) => {
	testContext.mock.method(webApi.WebClient.prototype, "apiCall", async () => {
		throw new Error(`Rejected ${testEnvironment.SLACK_BOT_TOKEN}`);
	});
	const databaseUrl = await createTestDatabase(testContext);
	await assert.rejects(
		createService({ ...testEnvironment, DATABASE_URL: databaseUrl }),
		(error: Error) => {
			assert.match(error.message, /SLACK_BOT_TOKEN/);
			assert(!error.message.includes(testEnvironment.SLACK_BOT_TOKEN));
			return true;
		},
	);
});

test("the health check reports readiness without loading a lunch or contacting Slack", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { serverUrl, slackApiCalls } = await startTestServer(
		testContext,
		loadPlan,
	);

	const response = await fetch(`${serverUrl}/health`);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { status: "ok" });
	assert.equal(loadPlan.mock.callCount(), 0);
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

	pendingPlan.resolve(createSampleLunchPlan());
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
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { openHome, nextHome, postSignedRequest } = await startTestServer(
		testContext,
		loadPlan,
	);
	const welcome = await openHome("U1");
	const welcomeText = JSON.stringify(welcome);
	assert.match(welcomeText, /Plan office lunches on Feedr/);
	assert.match(welcomeText, /browser.*code.*Slack account/);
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

	const previousPlan = homeView(
		createSampleLunchPlan(),
		"sample",
		planLoadedAt,
	);
	for (const label of ["Refresh", "Review order", "Settings", "Help"]) {
		const click = buttonClick(homeButton(previousPlan, label), "U1", "old");
		assert.deepEqual(await nextHome("U1", click), welcome);
	}
	assert.equal(loadPlan.mock.callCount(), 0);
});

test("Connect Feedr opens the browser immediately and leaves the code visible when Slack delivers the click", async (testContext) => {
	const server = await startTestServer(testContext);
	const { browserUrl, prompt } = await server.startSignIn("U1");
	const page = await fetch(browserUrl);
	assert.equal(page.status, 200);
	assert.match(await page.text(), /name="code"/);
	const click = buttonClick(
		homeButton(prompt, "Connect Feedr"),
		"U1",
		"connect",
	);
	assert.equal((await server.postSignedRequest(click)).status, 200);
	await server.stopServer();
	assert.equal(
		server.slackApiCalls.length,
		1,
		"The click should not replace Home",
	);
});

test("the browser accepts the grouped code from Home with surrounding whitespace but rejects extra text", async (testContext) => {
	const { startSignIn } = await startTestServer(testContext);
	const { displayedCode, submitForm } = await startSignIn("U1");
	const invalidPaste = await submitForm({
		action: "verify",
		code: `Code ${displayedCode}`,
	});
	assert.equal(invalidPaste.status, 400);
	const pastedCode = await submitForm({
		action: "verify",
		code: ` \n${displayedCode}\u00a0`,
	});
	assert.equal(pastedCode.status, 200);
	sampleFeedrSignInFields(await pastedCode.text());
});

test("verifying the Slack code opens a sample sign-in without requesting credentials or loading lunches", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { startSignIn, openHome, slackApiCalls } = await startTestServer(
		testContext,
		loadPlan,
	);
	const { browserUrl, code, displayedCode, submitForm } =
		await startSignIn("U1");
	const firstVisit = await fetch(browserUrl);
	assert.equal(firstVisit.status, 200);
	assert.equal(firstVisit.headers.get("cache-control"), "no-store");
	const form = await firstVisit.text();
	assert.match(form, /Sample data/);
	assert.match(form, /fuelr.*Home.*Slack/);
	assert.match(form, /name="code"/);
	assert.doesNotMatch(form, /type="password"/);
	// A six-digit code can coincidentally match a colour in the stylesheet.
	const pageBody = form.slice(form.indexOf("<body>"));
	assert(!pageBody.includes(code));
	assert(!pageBody.includes(displayedCode));
	assert.equal((await fetch(browserUrl)).status, 200);
	assert.equal(loadPlan.mock.callCount(), 0);

	const submissions = await Promise.all([
		submitForm({ action: "verify", code: displayedCode }),
		submitForm({ action: "verify", code }),
	]);
	assert.deepEqual(submissions.map(({ status }) => status).sort(), [200, 410]);
	const sampleForm = await submissions.find((response) => response.ok)?.text();
	assert(sampleForm);
	assert.match(sampleForm, /Sign in to Feedr/);
	assert.match(sampleForm, /alex.morgan@example\.com/);
	assert.match(sampleForm, /<select [^>]*name="sampleAccount"/);
	assert.doesNotMatch(sampleForm, /type="email"/);
	assert.match(sampleForm, /type="password"[^>]* disabled/);
	assert.doesNotMatch(sampleForm, /name="(?:email|password)"/);
	const { browserToken } = sampleFeedrSignInFields(sampleForm);
	assert.equal((await fetch(browserUrl)).status, 410);
	const pendingHome = await openHome("U1");
	assert.match(JSON.stringify(pendingHome), /Finish signing in/);
	assert(!JSON.stringify(pendingHome).includes(displayedCode));
	homeButton(pendingHome, "Cancel");
	assert(!JSON.stringify(slackApiCalls).includes(browserToken));
	assert.equal(loadPlan.mock.callCount(), 0);
});

async function checkSlackReturnAfterSignIn(response: Response) {
	const page = await response.text();
	assert.match(page, /Feedr connected ✓/);
	assert.match(page, /Open fuelr’s Home tab in Slack/);
	assert.doesNotMatch(page, /Opening Slack/);
	assert.doesNotMatch(
		page,
		/Alex Morgan|Sam Patel|Example Company|@example\.com/,
	);
	const openSlackHomeScript = page.match(
		/<script data-slack-home="slack:\/\/app\?team=T1&amp;id=A1&amp;tab=home">([\s\S]*?)<\/script>/,
	)?.[1];
	assert(
		openSlackHomeScript,
		"The sign-in page should try to open fuelr Home in the original workspace",
	);
	const contentSecurityPolicy = response.headers.get("content-security-policy");
	assert(
		contentSecurityPolicy?.includes(
			`'sha256-${hash("sha256", openSlackHomeScript, "base64")}'`,
		),
		"The browser must be allowed to run the return script",
	);
	return page;
}

test("mobile sign-in always offers Back to Slack and tries to open Slack only after Feedr connects", async (testContext) => {
	const { startSignIn } = await startTestServer(testContext);
	const iPhoneSignIn = await startSignIn("U1");
	const successfulSignInResponse = await iPhoneSignIn.submitForm(
		await iPhoneSignIn.verifyCode(),
		{
			"User-Agent":
				"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1",
		},
	);
	const androidSignIn = await startSignIn("U2");
	const cancelledSignInResponse = await androidSignIn.submitForm(
		{ action: "cancel" },
		{
			"User-Agent":
				"Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0 Mobile Safari/537.36",
		},
	);
	assert.equal(successfulSignInResponse.status, 200);
	assert.equal(cancelledSignInResponse.status, 200);
	const successPage = await checkSlackReturnAfterSignIn(
		successfulSignInResponse,
	);
	const cancellationPage = await cancelledSignInResponse.text();
	assert.doesNotMatch(cancellationPage, /<script|slack:\/\//);
	for (const page of [successPage, cancellationPage]) {
		assert(
			page.includes('href="https://slack.com/app/open">Back to Slack</a>'),
		);
	}
});

test("a browser sign-in opens only the initiating user’s plan, exactly once", async (testContext) => {
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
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
	const successfulSignIn = submissions.find((response) => response.ok);
	assert(successfulSignIn);
	const confirmation = await checkSlackReturnAfterSignIn(successfulSignIn);
	assert(!confirmation.includes(signIn.browserToken));
	assert.doesNotMatch(confirmation, /credit|place an order/i);
	assert(
		confirmation.includes(
			'href="slack://app?team=T1&amp;id=A1&amp;tab=home">Back to Slack</a>',
		),
	);
	assert.equal((await fetch(browserUrl)).status, 410);
	assert.equal(loadPlan.mock.callCount(), 1);
	const signedInAccount = loadPlan.mock.calls[0]?.arguments[0];
	assert(signedInAccount);
	const lastCall = slackApiCalls.at(-1);
	assert.partialDeepStrictEqual(lastCall, {
		method: "views.publish",
		args: { user_id: "U1" },
	});
	const confirmedAccount =
		/Connected as Alex Morgan · Example Company · London office.*Chicken bowl/;
	assert.match(JSON.stringify(lastCall?.args.view), confirmedAccount);
	assert.deepEqual(await openHome("U2"), otherUser.prompt);
	assert.match(JSON.stringify(await openHome("U1")), confirmedAccount);
	assert.deepEqual(loadPlan.mock.calls[1]?.arguments[0], signedInAccount);
});

test("a restart restores the member’s plan and buttons but expires unfinished sign-ins", async (testContext) => {
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
	const server = await startConnectedServer(testContext, "U1", loadPlan);
	const refresh = server.planButtonClick("Refresh", "before-restart");
	const pending = await server.startSignIn("U2");
	const form = await pending.verifyCode();
	await server.restartServer();
	assert.equal((await pending.submitForm(form)).status, 410);
	homeButton(await server.openHome("U2"), "Connect Feedr");
	homeButton(await server.openHome("U1"), "Review order");
	homeButton(await server.nextHome("U1", refresh), "Review order");
	const restored = loadPlan.mock.calls.map((call) => call.arguments[0]);
	assert.deepEqual(
		restored.map((account) => account.accountId),
		[server.accountId, server.accountId],
	);
	assert(
		restored[0] &&
			!JSON.stringify(server.slackApiCalls).includes(restored[0].feedrSession),
	);
});

test("old sign-in controls and buttons missing a link cannot load or replace the connected plan", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const server = await startTestServer(testContext, loadPlan);
	const attempt = await server.startSignIn("U1");
	const form = await attempt.verifyCode();
	const pending = await server.openHome("U1");
	assert.equal((await attempt.submitForm(form)).status, 200);
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	const publishedViews = server.slackApiCalls.length;
	const obsoleteButtons = [
		homeButton(attempt.prompt, "Connect Feedr"),
		homeButton(pending, "Cancel"),
		homeButton(home, "Refresh"),
		homeButton(home, "Review order"),
		homeButton(home, "Settings"),
		homeButton(home, "Help"),
	];
	for (const button of obsoleteButtons) {
		const response = await server.postSignedRequest(
			buttonClick(button, "U1", "old"),
		);
		assert.equal(response.status, 200);
	}
	await server.stopServer();
	assert.equal(loadPlan.mock.callCount(), 1);
	assert.equal(server.slackApiCalls.length, publishedViews);
});

test("a late sign-in or a second member’s claim leaves the existing connection private and unchanged", async (testContext) => {
	const server = await startTestServer(testContext);
	const owner = { workspaceId: "T1", userId: "UORIGINALOWNER" };
	const pending = await server.startSignIn(owner.userId);
	const form = await pending.verifyCode();
	await using database = await openDatabase(server.databaseUrl);
	const accounts = createAccountAccess(
		database,
		await importFeedrSessionKey(testEnvironment.FUELR_SESSION_KEY),
		async () => createSampleLunchPlan(),
	);
	// While the first tab is open, the owner connects the account U2 will try to claim.
	await accounts.connect(
		owner,
		signInToSampleFeedr({ workspaceId: "T1", userId: "U2" }),
	);
	const originalLink = await accounts.currentLinkId(owner);
	assert(originalLink);
	const late = await pending.submitForm(form);
	assert.equal(late.status, 410);
	assert.match(await late.text(), /out of date/);

	const other = await server.startSignIn("U2");
	const refused = await other.submitForm(await other.verifyCode());
	assert.equal(refused.status, 409);
	const home = await server.openHome("U2");
	for (const message of [await refused.text(), JSON.stringify(home)]) {
		assert.match(message, /already connected to fuelr/);
		assert.match(message, /workspace administrator/);
		assert(!message.includes(owner.userId));
		assert.doesNotMatch(message, /Chicken bowl/);
		assert(!message.includes(originalLink));
	}
	homeButton(home, "Try again");
	assert.equal(await accounts.currentLinkId(owner), originalLink);
});

test("if PostgreSQL can’t save the Feedr connection, the user stays signed out and can try again", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const server = await startTestServer(testContext, loadPlan);
	const signInAttempt = await server.startSignIn("U1");
	const signInForm = await signInAttempt.verifyCode();
	await using database = await openDatabase(server.databaseUrl);
	// Reject the Feedr connection when PostgreSQL commits the transaction,
	// after the account insert appears to have succeeded.
	await sql`alter table account add constraint reject_feedr_connection
		foreign key (slack_link_id) references account (id) deferrable initially deferred`.execute(
		database,
	);
	const failedSignInResponse = await signInAttempt.submitForm(signInForm);
	assert.equal(failedSignInResponse.status, 503);
	const failurePage = await failedSignInResponse.text();
	assert.match(failurePage, /Couldn’t confirm your connection/);
	assert.doesNotMatch(failurePage, /<script|Feedr connected/);
	assert.equal((await signInAttempt.submitForm(signInForm)).status, 410);
	homeButton(await server.openHome("U1"), "Try again");
	assert.equal(loadPlan.mock.callCount(), 0);
	assert.doesNotMatch(readLog(), /reject_feedr_connection|U1/);
	for (const secret of [
		signInForm.browserToken,
		signInAttempt.code,
		testEnvironment.FUELR_SESSION_KEY,
	]) {
		assert(!readLog().includes(secret));
	}
	await database.schema
		.alterTable("account")
		.dropConstraint("reject_feedr_connection")
		.execute();
	const signInRetry = await server.startSignIn("U1", "Try again");
	assert.equal(
		(await signInRetry.submitForm(await signInRetry.verifyCode())).status,
		200,
	);
	assert.equal(loadPlan.mock.callCount(), 1);
});

test("an unreadable Feedr session stays private and can be recovered with the original key", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const server = await startConnectedServer(testContext, "U1", loadPlan);
	const wrongKey = randomBytes(32).toString("hex");
	await server.restartServer(wrongKey);
	const unavailable = await server.openHome("U1");
	homeButton(unavailable, "Settings");
	assert.match(JSON.stringify(unavailable), /Couldn’t load your lunch plan/);
	assert.equal(unavailable.private_metadata, server.linkId);
	assert.doesNotMatch(
		JSON.stringify(unavailable),
		/Chicken bowl|Connect Feedr/,
	);
	assert.equal(loadPlan.mock.callCount(), 0);
	assert(!readLog().includes(wrongKey));
	assert(!readLog().includes(testEnvironment.FUELR_SESSION_KEY));
	await server.restartServer();
	const retry = {
		...buttonClick(homeButton(unavailable, "Try again"), "U1", "retry"),
		view: { private_metadata: unavailable.private_metadata },
	} satisfies SlackRequestPayload;
	const restored = await server.nextHome("U1", retry);
	assert.equal(restored.private_metadata, server.linkId);
	homeButton(restored, "Review order");
});

test("only the verified browser form for this attempt can finish or cancel sign-in", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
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
		(await second.submitForm(secondForm, { Origin: "https://other.test" }))
			.status,
		403,
	);
	assert.equal((await second.submitForm({ action: "sign-in" })).status, 400);
	assert.equal(loadPlan.mock.callCount(), 0);
	assert.equal((await second.submitForm(secondForm)).status, 200);
	assert.equal(loadPlan.mock.callCount(), 1);
});

test("a forwarded link, incomplete form, or cross-site submission cannot connect an account", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { startSignIn } = await startTestServer(testContext, loadPlan);
	const { submitForm, code } = await startSignIn("U1");
	const correct = { action: "verify", code };
	assert.equal(
		(await submitForm(correct, { Origin: "https://other.test" })).status,
		403,
	);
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
	const readLog = captureErrorLog(testContext);
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
	loadPlan.mock.mockImplementationOnce(async (account) => {
		throw new Error(`private account details ${account.feedrSession}`);
	});
	const { startSignIn, openHome } = await startTestServer(
		testContext,
		loadPlan,
	);
	const { code, submitForm, verifyCode } = await startSignIn("U1");
	const submission = await verifyCode();
	assert.equal((await submitForm(submission)).status, 200);
	assert.equal((await submitForm(submission)).status, 410);
	assert.match(
		JSON.stringify(await openHome("U1")),
		/Connected as Alex Morgan.*Chicken bowl/,
	);
	const logs = readLog();
	assert.doesNotMatch(logs, /private account details/);
	const feedrSession = loadPlan.mock.calls[0]?.arguments[0].feedrSession;
	assert(feedrSession && !logs.includes(feedrSession));
	assert(!logs.includes(code));
	assert(!logs.includes(submission.browserToken));
});

test("five incorrect codes invalidate the link even when the member revisits Home", async (testContext) => {
	const { startSignIn, openHome } = await startTestServer(testContext);
	const { code, browserUrl, submitForm } = await startSignIn("U1");
	const wrongCode = code === "000000" ? "111111" : "000000";
	for (let attempt = 1; attempt <= 5; attempt++) {
		const response = await submitForm({ action: "verify", code: wrongCode });
		assert.equal(response.status, attempt === 5 ? 429 : 422);
		if (attempt === 4) await openHome("U1");
	}
	assert.equal((await submitForm({ action: "verify", code })).status, 410);
	assert.notEqual(
		(await startSignIn("U1", "Try again")).browserUrl,
		browserUrl,
	);
});

test("cancelling in Slack only affects the matching user and sign-in attempt", async (testContext) => {
	const { startSignIn, openHome, nextHome } =
		await startTestServer(testContext);
	const first = await startSignIn("U1");
	const firstForm = await first.verifyCode();
	const cancel = homeButton(await openHome("U1"), "Cancel");
	await nextHome("U2", buttonClick(cancel, "U2", "other"));
	homeButton(await openHome("U1"), "Cancel");
	const cancelled = await nextHome("U1", buttonClick(cancel, "U1", "cancel"));
	assert.match(JSON.stringify(cancelled), /Sign-in cancelled/);
	assert.deepEqual(
		homeButtons(cancelled).map((button) => button.text.text),
		["Try again"],
	);
	const second = await startSignIn("U1", "Try again");
	assert.equal((await first.submitForm(firstForm)).status, 410);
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

test("cancelling the Feedr form in the browser invalidates it and offers a retry in Home", async (testContext) => {
	const { startSignIn, openHome } = await startTestServer(testContext);
	const { submitForm, verifyCode } = await startSignIn("U1");
	const form = await verifyCode();
	const cancelled = await submitForm({ ...form, action: "cancel" });
	assert.match(await cancelled.text(), /Sign-in cancelled/);
	assert.equal((await submitForm(form)).status, 410);
	homeButton(await openHome("U1"), "Try again");
});

test("opening Home on another device preserves the code and verification keeps the original deadline", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { startSignIn, openHome } = await startTestServer(testContext);
	const { prompt, submitForm, verifyCode } = await startSignIn("U1");
	testContext.mock.timers.tick(9 * 60_000);
	assert.deepEqual(await openHome("U1"), prompt);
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
	const openBrowser = homeButton(prompt, "Connect Feedr");
	const updated = await nextHome("U1", buttonClick(openBrowser, "U1", "stale"));
	assert.match(JSON.stringify(updated), /expired/);
	const retry = homeButton(updated, "Try again");
	assert(retry.url);
	assert.notEqual(retry.url, openBrowser.url);
	assert.equal((await fetch(browserUrl)).status, 410);
});

test("Home publishes the sample plan to the visitor and Help opens a dialog", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { postSignedRequest, slackApiCalls, planButtonClick, linkId } =
		await startConnectedServer(testContext, "U1");
	const homeResponse = await postSignedRequest(appHomeOpenedPayload);
	assert.equal(homeResponse.status, 200);
	const expectedHomeView = {
		...homeView(createSampleLunchPlan(), "sample", planLoadedAt),
		private_metadata: linkId,
	};
	await testContext.waitFor(() =>
		assert.deepEqual(slackApiCalls, [
			{
				method: "views.publish",
				args: { user_id: "U1", view: expectedHomeView },
			},
		]),
	);

	const helpClick = planButtonClick("Help", "help-trigger");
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
	const plan = createSampleLunchPlan();
	let latestPlan: LunchPlan = {
		...plan,
		days: plan.days.filter((day) => day.status === "ordered"),
	};
	const loadPlan = testContext.mock.fn(
		async (_account: ConnectedAccount) => latestPlan,
	);
	const {
		postSignedRequest,
		slackApiCalls,
		planButtonClick,
		linkId,
		accountId,
	} = await startConnectedServer(testContext, "U1", loadPlan);
	const click = planButtonClick("Refresh", "refresh-trigger");
	assert.equal((await postSignedRequest(click)).status, 200);
	await testContext.waitFor(() => assert.equal(slackApiCalls.length, 1));
	assert.deepEqual(slackApiCalls[0], {
		method: "views.publish",
		args: {
			user_id: "U1",
			view: {
				...homeView(latestPlan, "sample", planLoadedAt),
				private_metadata: linkId,
			},
		},
	});

	latestPlan = plan;
	const nextVisit = new Date("2026-12-18T09:05:00Z");
	testContext.mock.timers.setTime(nextVisit.getTime());
	assert.equal((await postSignedRequest(appHomeOpenedPayload)).status, 200);
	await testContext.waitFor(() => assert.equal(slackApiCalls.length, 2));
	assert.deepEqual(slackApiCalls[1], {
		method: "views.publish",
		args: {
			user_id: "U1",
			view: {
				...homeView(plan, "sample", nextVisit),
				private_metadata: linkId,
			},
		},
	});
	assert.deepEqual(
		loadPlan.mock.calls.map((call) => call.arguments[0].accountId),
		[accountId, accountId],
	);
});

test("Review order acknowledges the click and opens the visitor’s latest draft for the selected date", async (testContext) => {
	const plan = createSampleLunchPlan();
	const pendingPlan = Promise.withResolvers<LunchPlan>();
	const loadPlan = testContext.mock.fn(
		(_account: ConnectedAccount) => pendingPlan.promise,
	);
	const { postSignedRequest, slackApiCalls, planButtonClick, accountId } =
		await startConnectedServer(testContext, "U2", loadPlan);
	const click = planButtonClick("Review order", "review-trigger");
	assert.equal((await postSignedRequest(click)).status, 200);
	await testContext.waitFor(() =>
		assert.equal(loadPlan.mock.calls[0]?.arguments[0].accountId, accountId),
	);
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

test("disconnecting one Slack member leaves another member’s copy of the same sample account connected", async (testContext) => {
	const server = await startTestServer(testContext);
	async function signInAsSam(slackUserId: string) {
		const signInAttempt = await server.startSignIn(slackUserId);
		const submission = {
			...(await signInAttempt.verifyCode()),
			sampleAccount: "sam",
		} satisfies SampleSignInSubmission;
		assert.equal((await signInAttempt.submitForm(submission)).status, 200);
		const plan = server.slackApiCalls.at(-1)?.args.view;
		assert(plan?.type === "home" && plan.private_metadata);
		assert.match(JSON.stringify(plan), /Manchester office.*Chicken wrap/);
		return plan;
	}
	const firstMemberHome = await signInAsSam("U1");
	const secondMemberHome = await signInAsSam("U2");
	assert.notEqual(
		firstMemberHome.private_metadata,
		secondMemberHome.private_metadata,
	);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(firstMemberHome, "Settings"),
	);
	const signedOutHome = await server.nextHome(
		"U1",
		homeButtonClick(settings, "Disconnect Feedr"),
	);
	homeButton(signedOutHome, "Connect Feedr");
	const secondMemberHomeAfterDisconnect = await server.openHome("U2");
	assert.equal(
		secondMemberHomeAfterDisconnect.private_metadata,
		secondMemberHome.private_metadata,
	);
	assert.match(JSON.stringify(secondMemberHomeAfterDisconnect), /Chicken wrap/);
});

test("Slack and the browser explain how to switch Feedr accounts while the original account stays connected", async (testContext) => {
	const server = await startConnectedServer(testContext, "U1");
	const accountSwitch = await server.startFeedrAccountSwitch(server.home);
	const slackInstructions = JSON.stringify(accountSwitch.prompt);
	assert.match(
		slackInstructions,
		/complete the switch.*disconnect the Feedr account you’re leaving/,
	);
	assert.match(
		slackInstructions,
		/turn off.*daily meal drafts and notifications/,
	);
	homeButton(accountSwitch.prompt, "Cancel switch");
	assert.match(
		slackInstructions,
		/code in your browser.*another Feedr account/,
	);
	const verificationResponse = await accountSwitch.submitForm({
		action: "verify",
		code: accountSwitch.code,
	} satisfies SampleSignInSubmission);
	assert.equal(verificationResponse.status, 200);
	const accountForm = await verificationResponse.text();
	assert.match(accountForm, />Switch account<\/button>/);
	const homeDuringAccountSwitch = await server.openHome("U1");
	homeButton(homeDuringAccountSwitch, "Cancel switch");
	for (const screen of [
		slackInstructions,
		accountForm,
		JSON.stringify(homeDuringAccountSwitch),
	]) {
		assert.doesNotMatch(screen, /sign(?:ing)? in/i);
	}
});

test("switching back to the original Feedr account restores its lunch plan and leaves old Slack buttons inactive", async (testContext) => {
	const loadPlan = testContext.mock.fn(async (account: ConnectedAccount) =>
		createSampleLunchPlan(account.userId),
	);
	const server = await startConnectedServer(testContext, "U1", loadPlan);
	const switchToSam = await server.startFeedrAccountSwitch(server.home);
	assert.deepEqual(await server.openHome("U1"), switchToSam.prompt);
	const accountForm = await switchToSam.verifyCode();
	const invalidAccountResponse = await switchToSam.submitForm({
		...accountForm,
		sampleAccount: "unknown",
	});
	assert.equal(invalidAccountResponse.status, 400);
	const switchToSamResponse = await switchToSam.submitForm({
		...accountForm,
		sampleAccount: "sam",
	});
	assert.equal(switchToSamResponse.status, 200);
	await checkSlackReturnAfterSignIn(switchToSamResponse);
	const samHome = server.slackApiCalls.at(-1)?.args.view;
	assert(samHome?.type === "home");
	for (const plan of [samHome, await server.openHome("U1")]) {
		assert.match(
			JSON.stringify(plan),
			/Connected as Sam Patel · Example Company · Manchester office.*Chicken wrap/,
		);
		assert.doesNotMatch(
			JSON.stringify(plan),
			/Alex Morgan|London office|Chicken bowl/,
		);
	}
	assert.notEqual(samHome.private_metadata, server.linkId);
	assert.notEqual(
		loadPlan.mock.calls[0]?.arguments[0].accountId,
		server.accountId,
	);

	const switchBackToAlex = await server.startFeedrAccountSwitch(samHome);
	const switchToAlexResponse = await switchBackToAlex.submitForm(
		await switchBackToAlex.verifyCode(),
	);
	assert.equal(switchToAlexResponse.status, 200);
	const alexHome = server.slackApiCalls.at(-1)?.args.view;
	assert(alexHome?.type === "home" && alexHome.private_metadata);
	assert.notEqual(alexHome.private_metadata, server.linkId);
	assert.match(
		JSON.stringify(alexHome),
		/Alex Morgan.*London office.*Chicken bowl/,
	);
	assert.doesNotMatch(JSON.stringify(alexHome), /Sam Patel|Manchester office/);
	assert.equal(
		loadPlan.mock.calls.at(-1)?.arguments[0].accountId,
		server.accountId,
	);
	const slackCallsBeforeOldClicks = server.slackApiCalls.length;
	const planLoadsBeforeOldClicks = loadPlan.mock.callCount();
	for (const click of [
		server.planButtonClick("Refresh", "stale"),
		server.planButtonClick("Review order", "stale"),
		server.planButtonClick("Help", "stale"),
		server.planButtonClick("Settings", "stale"),
		homeButtonClick(switchToSam.settings, "Switch account"),
		homeButtonClick(switchToSam.settings, "Disconnect Feedr"),
	]) {
		assert.equal((await server.postSignedRequest(click)).status, 200);
	}
	await server.stopServer();
	assert.equal(loadPlan.mock.callCount(), planLoadsBeforeOldClicks);
	assert.equal(server.slackApiCalls.length, slackCallsBeforeOldClicks);
});

test("cancelling a Feedr account switch keeps the original account connected and disables the sign-in link", async (testContext) => {
	const server = await startConnectedServer(testContext, "U1");
	const switchCancelledInSlack = await server.startFeedrAccountSwitch(
		server.home,
	);
	const originalHome = await server.nextHome(
		"U1",
		homeButtonClick(switchCancelledInSlack.prompt, "Cancel switch"),
	);
	assert.equal(originalHome.private_metadata, server.linkId);
	assert.equal((await fetch(switchCancelledInSlack.browserUrl)).status, 410);
	const switchCancelledInBrowser =
		await server.startFeedrAccountSwitch(originalHome);
	const accountForm = await switchCancelledInBrowser.verifyCode();
	const cancellationResponse = await switchCancelledInBrowser.submitForm({
		...accountForm,
		action: "cancel",
	});
	const cancellationPage = await cancellationResponse.text();
	assert.doesNotMatch(cancellationPage, /<script/);
	assert.match(
		cancellationPage,
		/Switch cancelled[\s\S]*original Feedr account is still connected/,
	);
	assert.equal(
		(await switchCancelledInBrowser.submitForm(accountForm)).status,
		410,
	);
	assert.equal(
		server.slackApiCalls.at(-1)?.args.view.private_metadata,
		server.linkId,
	);
	homeButton(await server.openHome("U1"), "Review order");
});

test("fuelr blocks a switch to another member’s Feedr account without revealing who owns it", async (testContext) => {
	const server = await startConnectedServer(testContext, "U1");
	await using database = await openDatabase(server.databaseUrl);
	const accounts = createAccountAccess(
		database,
		await importFeedrSessionKey(testEnvironment.FUELR_SESSION_KEY),
		async () => createSampleLunchPlan(),
	);
	const member = { workspaceId: "T1", userId: "U1" };
	const owner = { ...member, userId: "UORIGINALOWNER" };
	await accounts.connect(owner, signInToSampleFeedr(member, "sam"));
	const ownerLinkId = await accounts.currentLinkId(owner);
	assert(ownerLinkId);
	const accountSwitch = await server.startFeedrAccountSwitch(server.home);
	const refusedSwitchResponse = await accountSwitch.submitForm({
		...(await accountSwitch.verifyCode()),
		sampleAccount: "sam",
	});
	assert.equal(refusedSwitchResponse.status, 409);
	const switchRetry = await server.startSignIn("U1", "Try again");
	assert.notEqual(switchRetry.browserUrl, accountSwitch.browserUrl);
	for (const message of [
		await refusedSwitchResponse.text(),
		JSON.stringify(switchRetry.prompt),
	]) {
		assert.match(message, /already connected to fuelr/);
		assert(!message.includes(ownerLinkId));
		assert(!message.includes(owner.userId));
		assert.doesNotMatch(message, /Chicken wrap|Sam Patel|<script/);
	}
	const originalHome = await server.nextHome(
		"U1",
		homeButtonClick(switchRetry.prompt, "Cancel switch"),
	);
	assert.equal(originalHome.private_metadata, server.linkId);
	assert.equal(await accounts.currentLinkId(owner), ownerLinkId);
});

test("disconnecting Feedr cancels a pending account switch and disables old lunch buttons on other devices", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const server = await startConnectedServer(testContext, "U1", loadPlan);
	const { settings, verifyCode, submitForm } =
		await server.startFeedrAccountSwitch(server.home);
	const accountForm = await verifyCode();
	const disconnectConfirmation = homeButton(
		settings,
		"Disconnect Feedr",
	).confirm;
	assert(disconnectConfirmation);
	assert.match(disconnectConfirmation.text.text, /disconnects Feedr.*Slack/);
	assert.match(
		disconnectConfirmation.text.text,
		/confirm.*daily meal drafts and notifications.*your current Feedr account/,
	);
	assert.match(
		disconnectConfirmation.text.text,
		/saved.*Orders already on Feedr stay/,
	);
	assert.equal(disconnectConfirmation.confirm?.text, "Disconnect Feedr");
	const signedOutHome = await server.nextHome(
		"U1",
		homeButtonClick(settings, "Disconnect Feedr"),
	);
	homeButton(signedOutHome, "Connect Feedr");
	assert.equal((await submitForm(accountForm)).status, 410);
	const oldReviewClick = server.planButtonClick("Review order", "old-laptop");
	assert.deepEqual(await server.nextHome("U1", oldReviewClick), signedOutHome);
	await server.restartServer();
	homeButton(await server.openHome("U1"), "Connect Feedr");
	assert.equal(loadPlan.mock.callCount(), 0);
});

test("if the user disconnects Feedr while the lunch plan loads, fuelr sends no account or lunch details to Slack", async (testContext) => {
	const pendingPlan = Promise.withResolvers<LunchPlan>();
	const loadPlan = testContext.mock.fn(() => pendingPlan.promise);
	const server = await startConnectedServer(testContext, "U1", loadPlan);
	const settings = await server.nextHome(
		"U1",
		server.planButtonClick("Settings", "phone"),
	);
	try {
		assert.equal(
			(await server.postSignedRequest(appHomeOpenedPayload)).status,
			200,
		);
		await testContext.waitFor(() => assert.equal(loadPlan.mock.callCount(), 1));
		const signedOutHome = await server.nextHome(
			"U1",
			homeButtonClick(settings, "Disconnect Feedr"),
		);
		homeButton(signedOutHome, "Connect Feedr");
	} finally {
		pendingPlan.resolve(createSampleLunchPlan());
	}
	await server.stopServer();
	assert.equal(server.slackApiCalls.length, 2);
	assert.doesNotMatch(
		JSON.stringify(server.slackApiCalls),
		/Alex Morgan|Example Company|Chicken bowl/,
	);
});

test("Slack gets an acknowledgement while the visitor’s plan is still loading", async (testContext) => {
	const pendingPlan = Promise.withResolvers<LunchPlan>();
	const loadPlan = testContext.mock.fn(
		(_account: ConnectedAccount) => pendingPlan.promise,
	);
	const { postSignedRequest, slackApiCalls, accountId } =
		await startConnectedServer(testContext, "U2", loadPlan);
	const homeResponse = await postSignedRequest({
		...appHomeOpenedPayload,
		event: { ...appHomeOpenedPayload.event, user: "U2" },
	});
	assert.equal(homeResponse.status, 200);
	await testContext.waitFor(() =>
		assert.equal(loadPlan.mock.calls[0]?.arguments[0].accountId, accountId),
	);
	assert.equal(slackApiCalls.length, 0);

	pendingPlan.resolve(createSampleLunchPlan());
	await testContext.waitFor(() =>
		assert.partialDeepStrictEqual(slackApiCalls[0], {
			method: "views.publish",
			args: { user_id: "U2" },
		}),
	);
});

test("invalid signatures, missing app IDs, and other workspaces cannot open Home", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { postSignedRequest, slackApiCalls } = await startTestServer(
		testContext,
		loadPlan,
	);
	const invalidSignatureResponse = await postSignedRequest(
		appHomeOpenedPayload,
		"wrong-secret",
	);
	assert.equal(invalidSignatureResponse.status, 401);
	const missingAppId = { ...appHomeOpenedPayload, api_app_id: "" };
	assert.equal((await postSignedRequest(missingAppId)).status, 401);
	const otherWorkspacePayload = { ...appHomeOpenedPayload, team_id: "T2" };
	assert.equal((await postSignedRequest(otherWorkspacePayload)).status, 401);
	const mismatchedWorkspaceResponse = await postSignedRequest({
		...otherWorkspacePayload,
		authorizations: [
			{ team_id: "T1", enterprise_id: null, user_id: "UBOT", is_bot: true },
		],
	});
	assert.equal(mismatchedWorkspaceResponse.status, 401);
	assert.equal(loadPlan.mock.callCount(), 0);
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
