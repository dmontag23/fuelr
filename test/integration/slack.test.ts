import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHmac, hash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { type TestContext, test } from "node:test";
import { format, promisify } from "node:util";
import {
	type BasicElementAction,
	type BlockAction,
	type BlockButtonAction,
	type BlockOverflowAction,
	type BlockStaticSelectAction,
	type EnvelopedEvent,
	type ViewClosedAction,
	type ViewSubmitAction,
	webApi,
} from "@slack/bolt";
import type {
	AnyBlock,
	AppHomeOpenedEvent,
	Button,
	HomeView,
	ModalView,
	NumberInput,
} from "@slack/types";
import { sql } from "kysely";
import {
	type ConnectedAccount,
	createAccountAccess,
	type LoadLunchPlan,
} from "#src/accounts/account-access.ts";
import {
	deriveProfileCheckKey,
	importFeedrSessionKey,
} from "#src/accounts/feedr-session-encryption.ts";
import type { SignInSubmission } from "#src/accounts/sign-in.ts";
import { openDatabase } from "#src/database/postgres.ts";
import type { FeedrAccountData } from "#src/feedr/account.ts";
import type { FeedrLunchCalendar } from "#src/feedr/lunch-calendar.ts";
import type { FeedrReceiptData } from "#src/feedr/order-receipt.ts";
import { createLunchPlanLoader } from "#src/lunch/load-plan.ts";
import type { LunchPlan, NutritionGoal } from "#src/lunch/plan.ts";
import { createService, type ServerEnvironment } from "#src/server.ts";
import { homeView, lunchDetailsAction } from "#src/slack/home.ts";
import { lunchDetailsView } from "#src/slack/lunch-availability.ts";
import { goalEditorId } from "#src/slack/nutrition-goals.ts";
import manifest from "../../slack-manifest.json" with { type: "json" };
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";
import {
	alexAtAnotherCompany,
	alexFeedrUser,
	cognitoTokenResponse,
	cognitoTokens,
	type FeedrOrderItem,
	feedrAccountResponse,
	feedrCredentials,
	orderedChickenBowl,
	orderedWater,
	samFeedrUser,
	simulateApiResponses,
	wednesdayDelivery,
	wednesdayMenu,
	wednesdayOrders,
} from "../simulated-feedr-api-responses.ts";
import {
	bowlOnReceipt,
	mondayReceipt,
	orderProgress,
	purchaseStarted,
	receiptResponse,
	receiptResponses,
	tuesdayReceipt,
} from "../simulated-feedr-checkout.ts";
import {
	categoryPage,
	exampleKitchen,
	feedrMenuData,
	feedrMenuResponse,
	kitchenMenu,
	lunchDelivery,
	lunchOnDate,
	menuDelivery,
	menusWithNutrition,
	parkDeli,
} from "../simulated-feedr-menu.ts";
import { nutritionResponse } from "../simulated-nutrition-response.ts";
import { createTestDatabase } from "./database.ts";

type NumberInputAction = BlockAction<
	BasicElementAction<NumberInput["type"]> & { value: string }
>;

type SlackRequestPayload =
	| (Pick<
			ViewSubmitAction,
			"type" | "user" | "team" | "api_app_id" | "trigger_id"
	  > & {
			view: Pick<
				ViewSubmitAction["view"],
				"id" | "callback_id" | "private_metadata" | "external_id"
			> &
				Partial<Pick<ViewSubmitAction["view"], "state">>;
	  })
	| (Pick<
			ViewClosedAction,
			"type" | "user" | "team" | "api_app_id" | "is_cleared"
	  > & {
			view: Pick<
				ViewClosedAction["view"],
				| "id"
				| "callback_id"
				| "private_metadata"
				| "external_id"
				| "previous_view_id"
			>;
	  })
	| Pick<
			EnvelopedEvent<AppHomeOpenedEvent>,
			"type" | "team_id" | "api_app_id" | "event" | "authorizations"
	  >
	| (Pick<
			| BlockButtonAction
			| BlockOverflowAction
			| BlockStaticSelectAction
			| NumberInputAction,
			| "type"
			| "team"
			| "user"
			| "trigger_id"
			| "actions"
			| "message"
			| "channel"
			| "api_app_id"
			| "state"
	  > & {
			view?: Pick<
				NonNullable<BlockButtonAction["view"]>,
				"private_metadata" | "hash" | "external_id"
			> &
				Partial<
					Pick<
						NonNullable<BlockButtonAction["view"]>,
						"id" | "type" | "previous_view_id" | "callback_id"
					>
				>;
	  })
	| { type: "url_verification"; challenge: string };

const testEnvironment = {
	FUELR_SESSION_KEY: randomBytes(32).toString("hex"),
	FUELR_PUBLIC_URL: "https://fuelr.test",
	SLACK_APP_ID: "A1",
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

function buttonsInBlock(block: AnyBlock): Button[] {
	if (block.type === "layout" && "rows" in block)
		return block.rows.flatMap((row) =>
			row.items.flatMap((item) => buttonsInBlock(item.block)),
		);
	if (block.type === "container" && "child_blocks" in block)
		return block.child_blocks.flatMap(buttonsInBlock);
	if (block.type === "actions" && "elements" in block)
		return block.elements.filter((element) => element.type === "button");
	if (
		block.type === "section" &&
		"accessory" in block &&
		block.accessory?.type === "button"
	)
		return [block.accessory];
	return [];
}

function homeButtons(view: HomeView) {
	return view.blocks.flatMap(buttonsInBlock);
}

function homeButton(view: HomeView, label: string): Button {
	const button = homeButtons(view).find(
		(button) =>
			button.text.text === label || button.accessibility_label === label,
	);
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
		view: {
			type: view.type,
			private_metadata: view.private_metadata,
			hash: "original-home",
		},
	} satisfies SlackRequestPayload;
}

function dialogButtonClick(view: ModalView, label: string) {
	const button = view.blocks
		.flatMap(buttonsInBlock)
		.find(
			(button) =>
				button.text.text === label || button.accessibility_label === label,
		);
	assert(button, `The Slack dialog needs a ${label} button.`);
	const isItemDetails = view.title.text === "Item details";
	return {
		...buttonClick(button, "U1", "dialog-trigger"),
		view: {
			type: view.type,
			id:
				view.callback_id === goalEditorId ||
				label === "Plan this day" ||
				label === "Full menu" ||
				label === "Nutrition for this lunch"
					? "V1"
					: isItemDetails
						? "item-dialog"
						: "menu-dialog",
			previous_view_id: isItemDetails ? "menu-dialog" : undefined,
			callback_id: view.callback_id,
			hash: "current-dialog",
			private_metadata: view.private_metadata ?? "",
			external_id: view.external_id,
		},
	} satisfies SlackRequestPayload;
}

function placeOrderPayload(dialog: ModalView, userId = "U1") {
	assert.match(dialog.submit?.text ?? "", /^Place (order|\d+ orders)$/);
	assert(dialog.callback_id && dialog.external_id && dialog.private_metadata);
	return {
		type: "view_submission",
		api_app_id: "A1",
		trigger_id: "place-order",
		team: { id: "T1", domain: "test-workspace" },
		user: { id: userId, name: "Alex" },
		view: {
			id: "V1",
			callback_id: dialog.callback_id,
			external_id: dialog.external_id,
			private_metadata: dialog.private_metadata,
		},
	} satisfies SlackRequestPayload;
}

function saveGoalsPayload(
	editor: ModalView,
	values: ViewSubmitAction["view"]["state"]["values"] = {},
) {
	assert.equal(editor.submit?.text, "Save");
	return modalSubmission(editor, values);
}

function saveOfficeDaysPayload(editor: ModalView, weekdays: string[]) {
	assert.equal(editor.submit?.text, "Save");
	return checkboxSubmission(editor, weekdays);
}

function checkboxSubmission(editor: ModalView, labels: string[]) {
	const input = editor.blocks[0];
	assert(
		input?.type === "input" &&
			"element" in input &&
			input.element.type === "checkboxes",
	);
	const selected = input.element.options
		.filter((option) => labels.includes(option.text.text))
		.map(({ text, value }) => {
			assert(text.type === "plain_text" && value);
			return { text, value };
		});
	assert.equal(selected.length, labels.length);
	assert(input.block_id && input.element.action_id);
	return modalSubmission(editor, {
		[input.block_id]: {
			[input.element.action_id]: {
				type: "checkboxes",
				selected_options: selected,
			},
		},
	});
}

function saveDraftOrderSchedulePayload(editor: ModalView, time: string) {
	const input = editor.blocks.find((block) => block.type === "input");
	assert(input?.type === "input" && input.block_id && "element" in input);
	assert(input.element.type === "timepicker" && input.element.action_id);
	return modalSubmission(editor, {
		[input.block_id]: {
			[input.element.action_id]: { type: "timepicker", selected_time: time },
		},
	});
}

function modalSubmission(
	editor: ModalView,
	values: ViewSubmitAction["view"]["state"]["values"],
) {
	assert(editor.callback_id && editor.private_metadata);
	return {
		type: "view_submission",
		api_app_id: "A1",
		trigger_id: "submit-form",
		team: { id: "T1", domain: "test-workspace" },
		user: { id: "U1", name: "Alex" },
		view: {
			id: "V1",
			callback_id: editor.callback_id,
			private_metadata: editor.private_metadata,
			state: { values },
		},
	} satisfies SlackRequestPayload;
}

function lunchDialogClosedPayload(
	dialog: ModalView,
	screen: "review" | "menu" | "item" | "nutrition",
	action: "back" | "close",
) {
	assert(dialog.notify_on_close && dialog.callback_id);
	return {
		type: "view_closed",
		api_app_id: "A1",
		team: { id: "T1", domain: "test-workspace" },
		user: { id: "U1", name: "Alex" },
		is_cleared: action === "close",
		view: {
			id: {
				review: "V1",
				menu: "menu-dialog",
				item: "item-dialog",
				nutrition: "nutrition-dialog",
			}[screen],
			previous_view_id: {
				review: null,
				menu: "V1",
				item: "menu-dialog",
				nutrition: "V1",
			}[screen],
			callback_id: dialog.callback_id,
			private_metadata: dialog.private_metadata ?? "",
			external_id: dialog.external_id,
		},
	} satisfies SlackRequestPayload;
}

function selectDialogOption(view: ModalView, optionLabel: string) {
	const picker = view.blocks
		.flatMap((block) => {
			if (block.type === "actions" && "elements" in block)
				return block.elements.filter(
					(element) => element.type === "static_select",
				);
			if (
				block.type === "section" &&
				"accessory" in block &&
				block.accessory?.type === "static_select"
			)
				return [block.accessory];
			return [];
		})
		.find((element) =>
			element.options?.some((option) =>
				option.text.text.startsWith(optionLabel),
			),
		);
	const option = picker?.options?.find((option) =>
		option.text.text.startsWith(optionLabel),
	);
	assert(picker?.action_id && option?.value);
	return {
		type: "block_actions",
		api_app_id: "A1",
		user: { id: "U1", username: "test-user" },
		team: { id: "T1", domain: "test-workspace" },
		trigger_id: "select-option",
		view: {
			id: view.callback_id === goalEditorId ? "V1" : "menu-dialog",
			callback_id: view.callback_id,
			hash: "current-dialog",
			private_metadata: view.private_metadata ?? "",
		},
		actions: [
			{
				type: "static_select",
				action_id: picker.action_id,
				action_ts: "1797843601.000001",
				block_id: "select-block",
				selected_option: { text: option.text, value: option.value },
			},
		],
	} satisfies SlackRequestPayload;
}

function feedrSignInFields(form: string) {
	const browserToken = form.match(/name="browserToken" value="([^"]+)"/)?.[1];
	assert(
		browserToken,
		"Verifying a Slack code should open the Feedr sign-in form",
	);
	assert.match(form, /name="action" value="sign-in"/);
	assert.doesNotMatch(form, /slack:\/\/|Back to Slack/);
	assert.match(form, /encrypted session.*orders you confirm/);
	assert.match(form, /password.*never stores/);
	assert.match(form, /name="email" type="email"/);
	assert.match(form, /name="password" type="password"/);
	return {
		action: "sign-in",
		browserToken,
		...feedrCredentials,
	} satisfies SignInSubmission;
}

function feedrSignInResponses(user: FeedrAccountData = alexFeedrUser) {
	return [cognitoTokenResponse(), feedrAccountResponse(user)];
}

async function startTestServer(
	testContext: TestContext,
	{
		loadLunchPlan,
		openAIResponses,
		feedrResponses = feedrSignInResponses(),
	}: {
		loadLunchPlan?: LoadLunchPlan;
		openAIResponses?: (Response | Promise<Response>)[];
		feedrResponses?: (Response | Promise<Response>)[];
	} = {},
) {
	let rejectedViewChange:
		| { method: "views.update" | "views.publish"; error: string }
		| undefined;
	const { feedrRequests, openAIRequests } = simulateApiResponses(
		testContext,
		[...feedrResponses],
		openAIResponses?.slice(),
	);
	const messagePosts: Extract<
		webApi.ChatPostMessageArguments,
		{ blocks: AnyBlock[] }
	>[] = [];
	const messageEdits: webApi.ChatUpdateArguments[] = [];
	const historyRequests: webApi.ConversationsHistoryArguments[] = [];
	const postResults: (Error | Promise<webApi.ChatPostMessageResponse>)[] = [];
	const historyResults: (Error | webApi.ConversationsHistoryResponse)[] = [];
	const editErrors: Error[] = [];
	const slackApiCalls: {
		method: string;
		args:
			| webApi.ViewsPublishArguments
			| webApi.ViewsPushArguments
			| webApi.ViewsOpenArguments
			| webApi.ViewsUpdateArguments;
	}[] = [];
	testContext.mock.method(
		webApi.WebClient.prototype,
		"apiCall",
		async function (
			this: webApi.WebClient,
			...[method, args]:
				| ["auth.test", webApi.AuthTestArguments?]
				| ["chat.postMessage", webApi.ChatPostMessageArguments]
				| ["chat.update", webApi.ChatUpdateArguments]
				| ["conversations.history", webApi.ConversationsHistoryArguments]
				| ["views.publish", webApi.ViewsPublishArguments]
				| ["views.open", webApi.ViewsOpenArguments]
				| ["views.push", webApi.ViewsPushArguments]
				| ["views.update", webApi.ViewsUpdateArguments]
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
			if (method === "chat.postMessage") {
				assert("blocks" in args);
				messagePosts.push(args);
				const result = postResults.shift();
				if (result instanceof Error) throw result;
				return (
					result ??
					({
						ok: true,
						channel: args.channel,
						ts: `1797584400.00000${messagePosts.length}`,
					} satisfies webApi.ChatPostMessageResponse)
				);
			}
			if (method === "conversations.history") {
				historyRequests.push(args);
				const result = historyResults.shift();
				if (result instanceof Error) throw result;
				assert(result, "Unexpected request for Slack message history");
				return result;
			}
			if (method === "chat.update") {
				messageEdits.push(args);
				const error = editErrors.shift();
				if (error) throw error;
				if (
					!("text" in args && args.text) &&
					!("blocks" in args && args.blocks?.length)
				)
					throw new webApi.WebAPIPlatformError({ ok: false, error: "no_text" });
				return {
					ok: true,
					ts: args.ts,
					channel: args.channel,
				} satisfies webApi.ChatUpdateResponse;
			}
			// The Slack SDK accepts containers in every view, but Slack rejects them in modals.
			if (args.view.type === "modal")
				assert.doesNotMatch(
					JSON.stringify(args.view.blocks),
					/"type":"container"/,
				);
			slackApiCalls.push({ method, args });
			if (method === rejectedViewChange?.method) {
				const { error } = rejectedViewChange;
				rejectedViewChange = undefined;
				throw new webApi.WebAPIPlatformError({ ok: false, error });
			}
			if (method === "views.push")
				return {
					ok: true,
					view: { id: "menu-dialog", hash: "loading-menu" },
				} satisfies webApi.ViewsPushResponse;
			if (method === "views.open")
				return {
					ok: true,
					view: { id: "V1" },
				} satisfies webApi.ViewsOpenResponse;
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
			OPENAI_API_KEY: openAIResponses ? "test-key" : undefined,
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
		const isInteraction =
			payload.type === "block_actions" ||
			payload.type === "view_closed" ||
			payload.type === "view_submission";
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

	async function openGoalEditor(
		home: HomeView,
		scope: "defaults" | "first lunch" = "defaults",
	) {
		const openEditor =
			scope === "first lunch"
				? homeButtonClick(home, "Edit nutrition goals")
				: homeButtonClick(
						await nextHome("U1", homeButtonClick(home, "Settings")),
						"Nutrition goals",
					);
		const nextCall = slackApiCalls.length;
		await postSignedRequest(openEditor);
		await testContext.waitFor(() => assert(slackApiCalls[nextCall + 1]));
		const editor = slackApiCalls[nextCall + 1]?.args.view;
		assert(editor?.type === "modal" && editor.title.text === "Nutrition goals");
		return editor;
	}

	async function openScheduleSetting(
		home: HomeView,
		setting: "Office days" | "Draft order schedule",
	) {
		const settings = await nextHome("U1", homeButtonClick(home, "Settings"));
		const nextCall = slackApiCalls.length;
		await postSignedRequest(homeButtonClick(settings, setting));
		await testContext.waitFor(() => assert(slackApiCalls[nextCall]));
		const editor = slackApiCalls[nextCall]?.args.view;
		assert(editor?.type === "modal" && editor.title.text === setting);
		return editor;
	}

	async function openFeedrProfile(settings: HomeView) {
		const nextCall = slackApiCalls.length;
		const response = await postSignedRequest(
			homeButtonClick(settings, "Feedr profile"),
		);
		assert.equal(response.status, 200);
		await testContext.waitFor(() => assert(slackApiCalls[nextCall + 1]));
		assert.equal(slackApiCalls[nextCall]?.method, "views.open");
		const profile = slackApiCalls[nextCall + 1];
		assert(
			profile?.method === "views.update" && profile.args.view.type === "modal",
		);
		assert.equal(profile.args.view.submit, undefined);
		assert.equal(profile.args.view.private_metadata, undefined);
		return JSON.stringify(profile.args.view);
	}

	async function openOrderDatePicker(home: HomeView) {
		const nextCall = slackApiCalls.length;
		await postSignedRequest(homeButtonClick(home, "Choose dates to review"));
		await testContext.waitFor(() => assert(slackApiCalls[nextCall]));
		const picker = slackApiCalls[nextCall]?.args.view;
		assert(picker?.type === "modal" && picker.submit?.text === "Review orders");
		return picker;
	}

	async function openLunchDialog(
		home: HomeView,
		label:
			| "View details"
			| "View order"
			| "Review order"
			| "Review all new orders",
	) {
		const nextCall = slackApiCalls.length;
		const response = await postSignedRequest(homeButtonClick(home, label));
		assert.equal(response.status, 200);
		await testContext.waitFor(() => assert(slackApiCalls[nextCall + 2]));
		const details = slackApiCalls[nextCall + 1];
		assert(
			details?.method === "views.update" && details.args.view.type === "modal",
		);
		const refreshedHome = slackApiCalls[nextCall + 2];
		assert(
			refreshedHome?.method === "views.publish" &&
				"user_id" in refreshedHome.args &&
				refreshedHome.args.view.type === "home",
		);
		assert.equal(refreshedHome.args.hash, "original-home");
		return { dialog: details.args.view, home: refreshedHome.args.view };
	}

	async function nextDialog(
		payload: SlackRequestPayload & { view: { id: string } },
		method: "views.push" | "views.update",
		afterLoadingMenu = false,
	) {
		const nextCall = slackApiCalls.length;
		assert.equal((await postSignedRequest(payload)).status, 200);
		const index = afterLoadingMenu ? nextCall + 1 : nextCall;
		await testContext.waitFor(() => assert(slackApiCalls[index]));
		if (afterLoadingMenu) {
			assert.equal(slackApiCalls[nextCall]?.method, "views.push");
			assert.match(
				JSON.stringify(slackApiCalls[nextCall]?.args.view),
				/Getting the menu/,
			);
		}
		const dialog = slackApiCalls[index];
		assert(dialog?.method === method && dialog.args.view.type === "modal");
		if (method === "views.update") {
			assert("view_id" in dialog.args);
			assert.equal(
				dialog.args.view_id,
				afterLoadingMenu ? "menu-dialog" : payload.view.id,
			);
			const expectedHash = afterLoadingMenu ? "loading-menu" : "current-dialog";
			assert.equal(
				dialog.args.hash,
				payload.type === "view_submission" ? undefined : expectedHash,
			);
		}
		return dialog.args.view;
	}

	async function planDayFromDialog(dialog: ModalView) {
		const nextCall = slackApiCalls.length;
		const updated = await nextDialog(
			dialogButtonClick(dialog, "Plan this day"),
			"views.update",
		);
		await testContext.waitFor(() => assert(slackApiCalls[nextCall + 1]));
		const home = slackApiCalls[nextCall + 1];
		assert(
			home?.method === "views.publish" &&
				"user_id" in home.args &&
				home.args.view.type === "home",
		);
		assert.equal(home.args.hash, undefined, "A dialog hash cannot update Home");
		return { dialog: updated, home: home.args.view };
	}

	function openMenu(dialog: ModalView) {
		return nextDialog(
			dialogButtonClick(dialog, "Full menu"),
			"views.update",
			true,
		);
	}

	function openLunchNutrition(dialog: ModalView) {
		return nextDialog(
			dialogButtonClick(dialog, "Nutrition for this lunch"),
			"views.push",
		);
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
		} satisfies SignInSubmission;
		async function verifyCode() {
			const response = await submitForm(verification);
			assert.equal(response.status, 200);
			return feedrSignInFields(await response.text());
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

	async function connectMember(
		slackUserId: string,
		email = feedrCredentials.email,
	) {
		const signIn = await startSignIn(slackUserId);
		const submission = {
			...(await signIn.verifyCode()),
			email,
		} satisfies SignInSubmission;
		assert.equal((await signIn.submitForm(submission)).status, 200);
		const home = slackApiCalls.at(-1)?.args.view;
		assert(home?.type === "home" && home.private_metadata);
		return home;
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
		feedrRequests,
		openAIRequests,
		slackApiCalls,
		messagePosts,
		messageEdits,
		historyRequests,
		postResults,
		historyResults,
		editErrors,
		postSignedRequest,
		databaseUrl,
		get serverUrl() {
			return serverUrl;
		},
		nextHome,
		openHome,
		openFeedrProfile,
		openGoalEditor,
		openOfficeDays: (home: HomeView) =>
			openScheduleSetting(home, "Office days"),
		openDraftOrderSchedule: (home: HomeView) =>
			openScheduleSetting(home, "Draft order schedule"),
		openLunchDialog,
		openOrderDatePicker,
		planDayFromDialog,
		openLunchNutrition,
		rejectNextViewUpdate(
			error: string,
			method: "views.update" | "views.publish" = "views.update",
		) {
			rejectedViewChange = { method, error };
		},
		openMenu,
		nextDialog,
		signInFromHome,
		startSignIn,
		connectMember,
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
	loadLunchPlan: LoadLunchPlan = async (account) =>
		createSampleLunchPlan(account.userId),
	additionalFeedrResponses: Response[] = [],
) {
	// Finish the sign-in before exercising refreshes or slow plan loads.
	let connectedAccount: ConnectedAccount | undefined;
	const server = await startTestServer(testContext, {
		feedrResponses: [...feedrSignInResponses(), ...additionalFeedrResponses],
		async loadLunchPlan(account, saveFeedrSession, verifiedUser) {
			if (connectedAccount)
				return loadLunchPlan(account, saveFeedrSession, verifiedUser);
			connectedAccount = account;
			return createSampleLunchPlan(account.userId);
		},
	});
	const home = await server.connectMember(userId);
	assert(connectedAccount);
	const linkId = home.private_metadata;
	assert(linkId);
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

const runProcess = promisify(execFile);

test("fuelr rejects a port outside the allowed range before it needs Slack credentials", async () => {
	await assert.rejects(
		runProcess(process.execPath, ["src/server.ts"], { env: { PORT: "65536" } }),
		/PORT must be an integer between 1 and 65535/,
	);
});

async function findAvailablePort() {
	await using listener = createServer();
	listener.listen(0);
	await once(listener, "listening");
	const address = listener.address();
	assert(address && typeof address !== "string");
	return address.port;
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
	test(`the running fuelr server exits cleanly on ${signal}`, async (testContext) => {
		const environment = {
			...testEnvironment,
			DATABASE_URL: await createTestDatabase(testContext),
			PORT: String(await findAvailablePort()),
		} satisfies ServerEnvironment & { PORT: string };
		const server = runProcess(
			process.execPath,
			["--import", "./test/simulated-slack-authentication.ts", "src/server.ts"],
			{ env: environment, timeout: 15_000, killSignal: "SIGKILL" },
		);
		async function signalRunningServer() {
			await testContext.waitFor(
				async () => {
					const response = await fetch(
						`http://127.0.0.1:${environment.PORT}/health`,
						{
							headers: { connection: "close" },
						},
					);
					assert.equal(response.status, 200);
				},
				{ timeout: 10_000 },
			);
			assert(server.child.kill(signal));
		}

		try {
			await Promise.all([server, signalRunningServer()]);
		} finally {
			if (!server.child.killed) server.child.kill("SIGKILL");
		}
	});
}

test("fuelr refuses to start without a valid HTTPS address for the sign-in links in Slack", async () => {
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

test("fuelr refuses to start with a missing Slack app ID, a placeholder, or a bot ID", async () => {
	for (const appId of [undefined, " ", "<SLACK_APP_ID>", "B1"]) {
		await assert.rejects(
			createService({ ...testEnvironment, SLACK_APP_ID: appId }),
			/SLACK_APP_ID/,
		);
	}
});

test("fuelr refuses to start if the Slack bot token or signing secret is missing or blank", async () => {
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

test("fuelr reports an invalid Feedr session key or database URL without printing the database password", async () => {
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

test("if Slack rejects the bot token, fuelr reports the problem without showing the token", async (testContext) => {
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

test("the health check confirms fuelr is running without loading a lunch plan or contacting Slack", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { serverUrl, slackApiCalls } = await startTestServer(testContext, {
		loadLunchPlan: loadPlan,
	});

	const response = await fetch(`${serverUrl}/health`);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { status: "ok" });
	assert.equal(loadPlan.mock.callCount(), 0);
	assert.deepEqual(slackApiCalls, []);
});

test("during shutdown, fuelr stops accepting new requests and finishes updating Slack Home", async (testContext) => {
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

test("fuelr answers Slack’s request to verify the event URL only if the signature is valid", async (testContext) => {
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

test("if a signed-out user clicks an old lunch plan button, Home shows “Connect Feedr” without loading lunches", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { openHome, nextHome, postSignedRequest } = await startTestServer(
		testContext,
		{ loadLunchPlan: loadPlan },
	);
	const welcome = await openHome("U1");
	const welcomeText = JSON.stringify(welcome);
	assert.match(welcomeText, /Plan office lunches on Feedr/);
	assert.match(welcomeText, /every day at 09:00 in your office’s time zone/);
	assert.match(welcomeText, /browser.*code.*Slack account/);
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

	const previousPlan = homeView(createSampleLunchPlan(), planLoadedAt);
	for (const label of ["Refresh plan", "Review order", "Settings", "Help"]) {
		const click = buttonClick(homeButton(previousPlan, label), "U1", "old");
		assert.deepEqual(await nextHome("U1", click), welcome);
	}
	assert.equal(loadPlan.mock.callCount(), 0);
});

test("if the browser opens before Slack reports a click on “Connect Feedr”, Home still shows the sign-in code", async (testContext) => {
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

test("fuelr accepts spaces around a pasted sign-in code from Slack but rejects extra words", async (testContext) => {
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
	feedrSignInFields(await pastedCode.text());
});

test("if two browsers submit the same code at once, only one can open the Feedr sign-in form", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { startSignIn, openHome, slackApiCalls, feedrRequests } =
		await startTestServer(testContext, { loadLunchPlan: loadPlan });
	const { browserUrl, code, displayedCode, submitForm } =
		await startSignIn("U1");
	const firstVisit = await fetch(browserUrl);
	assert.equal(firstVisit.status, 200);
	assert.equal(firstVisit.headers.get("cache-control"), "no-store");
	const form = await firstVisit.text();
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
	const signInForm = await submissions.find((response) => response.ok)?.text();
	assert(signInForm);
	assert.match(signInForm, /Sign in to Feedr/);
	const { browserToken } = feedrSignInFields(signInForm);
	assert.equal(feedrRequests.length, 0);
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

test("on mobile, the browser tries to open Slack after a successful sign-in and offers a link back if the user cancels", async (testContext) => {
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

test("if the user submits the same sign-in form twice, fuelr loads their lunch plan once and shows it only to them", async (testContext) => {
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
	const { startSignIn, openHome, slackApiCalls } = await startTestServer(
		testContext,
		{ loadLunchPlan: loadPlan },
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

test("when fuelr restarts, it keeps existing Feedr connections and cancels unfinished sign-ins", async (testContext) => {
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
	const server = await startConnectedServer(testContext, "U1", loadPlan);
	const refresh = server.planButtonClick("Refresh plan", "before-restart");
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

test("after sign-in, fuelr ignores old sign-in buttons and buttons that don’t identify the linked Slack account", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const server = await startTestServer(testContext, {
		loadLunchPlan: loadPlan,
	});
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
		homeButton(home, "Refresh plan"),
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

test("once a Slack member connects Feedr, neither an older form nor another member can replace that connection", async (testContext) => {
	const server = await startTestServer(testContext, {
		feedrResponses: [...feedrSignInResponses(), ...feedrSignInResponses()],
	});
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
	await accounts.connect(owner, {
		companyId: alexFeedrUser.account.id,
		userId: alexFeedrUser.id,
		timeZone: alexFeedrUser.accountLocation.timezone,
		feedrSession: "original-session",
	});
	const originalLink = (await accounts.currentLink(owner))?.linkId;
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
	assert.equal((await accounts.currentLink(owner))?.linkId, originalLink);
});

test("if PostgreSQL can’t save the Feedr connection, the user stays signed out and can try again", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const server = await startTestServer(testContext, {
		loadLunchPlan: loadPlan,
		feedrResponses: [...feedrSignInResponses(), ...feedrSignInResponses()],
	});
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

test("if fuelr starts with the wrong encryption key, restoring the original key makes the lunch plan available again", async (testContext) => {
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
	assert.match(
		readLog(),
		/Could not load lunch data from the connected Feedr account/,
	);
	assert(!readLog().includes(wrongKey));
	assert(!readLog().includes(testEnvironment.FUELR_SESSION_KEY));
	await server.restartServer();
	const retry = homeButtonClick(unavailable, "Try again", "U1", "retry");
	const restored = await server.nextHome("U1", retry);
	assert.equal(restored.private_metadata, server.linkId);
	homeButton(restored, "Review order");
});

test("fuelr rejects attempts to finish or cancel a Feedr sign-in with another Slack member’s form", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { startSignIn } = await startTestServer(testContext, {
		loadLunchPlan: loadPlan,
	});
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

test("fuelr rejects missing or incorrect sign-in codes and codes submitted from another website", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { startSignIn } = await startTestServer(testContext, {
		loadLunchPlan: loadPlan,
	});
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

test("if Slack rejects the Home update after Feedr sign-in, the browser confirms success and reopening Home shows the connected account", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const server = await startTestServer(testContext, {
		loadLunchPlan: async () => createSampleLunchPlan(),
	});
	const signIn = await server.startSignIn("U1");
	const signInForm = await signIn.verifyCode();
	server.rejectNextViewUpdate("internal_error", "views.publish");

	const confirmation = await signIn.submitForm(signInForm);
	assert.equal(confirmation.status, 200);
	await checkSlackReturnAfterSignIn(confirmation);
	assert.match(readLog(), /Could not update Slack Home during sign-in/);
	assert.equal((await signIn.submitForm(signInForm)).status, 410);
	assert.match(
		JSON.stringify(await server.openHome("U1")),
		/Connected as Alex Morgan.*Chicken bowl/,
	);
});

test("if the lunch plan fails to load just after sign-in, the user stays connected and fuelr logs no private details", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const loadPlan = testContext.mock.fn(async (_account: ConnectedAccount) =>
		createSampleLunchPlan(),
	);
	loadPlan.mock.mockImplementationOnce(async (account) => {
		throw new Error(`private account details ${account.feedrSession}`);
	});
	const { startSignIn, openHome } = await startTestServer(testContext, {
		loadLunchPlan: loadPlan,
	});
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

test("five wrong codes disable the sign-in link even if the user reopens Home between attempts", async (testContext) => {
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

test("the Cancel button in Slack cannot stop another user’s sign-in or a newer sign-in by the same user", async (testContext) => {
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
	const signInForm = await second.verifyCode();
	assert.equal((await second.submitForm(signInForm)).status, 200);
});

test("if the user cancels before entering the Slack code or the code expires, Home offers a new sign-in link", async (testContext) => {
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

test("when the user cancels the Feedr sign-in form, the form stops working and Home offers “Try again”", async (testContext) => {
	const { startSignIn, openHome } = await startTestServer(testContext);
	const { submitForm, verifyCode } = await startSignIn("U1");
	const form = await verifyCode();
	const cancelled = await submitForm({ ...form, action: "cancel" });
	assert.match(await cancelled.text(), /Sign-in cancelled/);
	assert.equal((await submitForm(form)).status, 410);
	homeButton(await openHome("U1"), "Try again");
});

test("Slack shows the same code on both devices and shows its original expiry in the viewer’s time zone throughout sign-in", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { startSignIn, openHome } = await startTestServer(testContext);
	const { prompt, submitForm, verifyCode } = await startSignIn("U1");
	const expiry = new Date("2026-12-18T09:10:00Z");
	const slackTime = `<!date^${expiry.getTime() / 1000}^{time}|${expiry.toUTCString()}>`;
	assert.partialDeepStrictEqual(prompt.blocks, [
		{
			type: "context",
			elements: [{ type: "mrkdwn", text: `Code expires at ${slackTime}` }],
		},
	]);
	testContext.mock.timers.tick(9 * 60_000);
	assert.deepEqual(await openHome("U1"), prompt);
	const signInForm = await verifyCode();
	assert.partialDeepStrictEqual((await openHome("U1")).blocks, [
		{
			type: "context",
			elements: [{ type: "mrkdwn", text: `Finish by ${slackTime}` }],
		},
	]);
	testContext.mock.timers.tick(60_000);
	const expired = await submitForm(signInForm);
	assert.equal(expired.status, 410);
	assert.match(await expired.text(), /expired/);
	homeButton(await openHome("U1"), "Try again");
});

test("when the user clicks an expired “Connect Feedr” link, Home shows “Try again” with a new sign-in link", async (testContext) => {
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

test("fuelr verifies the Slack code, checks the email format, and requires a password before contacting Feedr", async (testContext) => {
	const server = await startTestServer(testContext);
	const signIn = await server.startSignIn("U1");
	const unverified = await signIn.submitForm({
		action: "sign-in",
		browserToken: "a".repeat(43),
		...feedrCredentials,
	});
	assert.equal(unverified.status, 410);
	const form = await signIn.verifyCode();
	const invalidSubmissions: Record<string, string>[] = [
		{ ...form, email: "invalid" },
		{ ...form, password: "" },
		{ ...form, companyId: "other-company" },
		{
			action: "sign-in",
			browserToken: form.browserToken,
			sampleAccount: "alex",
		},
	];
	for (const invalidFields of invalidSubmissions) {
		assert.equal((await signIn.submitForm(invalidFields)).status, 400);
	}
	assert.equal(server.feedrRequests.length, 0);
	assert.equal((await signIn.submitForm(form)).status, 200);
});

test("Home shows the name, company, and office verified by Feedr, even after fuelr restarts", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const server = await startTestServer(testContext, {
		feedrResponses: [...feedrSignInResponses(), feedrAccountResponse()],
	});
	const signIn = await server.startSignIn("U1");
	const form = await signIn.verifyCode();
	const connected = await signIn.submitForm(form);
	assert.equal(connected.status, 200);
	const successPage = await checkSlackReturnAfterSignIn(connected);
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home" && home.private_metadata);
	assert.match(
		JSON.stringify(home),
		/Alex Morgan · Example Company · London office/,
	);
	assert.match(JSON.stringify(home), /No lunches to show/);
	assert.doesNotMatch(
		JSON.stringify(home),
		/Review order|Example Kitchen|Chicken bowl|Lentil salad/,
	);
	assert.equal(
		server.feedrRequests.length,
		2,
		"The first Home view should reuse the identity checked at sign-in",
	);
	assert.equal((await signIn.submitForm(form)).status, 410);
	await server.restartServer();
	const restoredHome = await server.openHome("U1");
	assert.equal(restoredHome.private_metadata, home.private_metadata);
	assert.match(
		JSON.stringify(restoredHome),
		/Alex Morgan · Example Company · London office/,
	);
	assert.equal(server.feedrRequests.length, 3);

	await using database = await openDatabase(server.databaseUrl);
	const rows = await database.selectFrom("account").selectAll().execute();
	assert.equal(rows.length, 1);
	const [account] = rows;
	assert.equal(account?.feedr_company_id, alexFeedrUser.account.id);
	assert.equal(account?.feedr_user_id, alexFeedrUser.id);
	assert(account?.encrypted_feedr_session);
	const output = [
		readLog(),
		JSON.stringify(server.slackApiCalls),
		successPage,
		JSON.stringify(rows),
		account.encrypted_feedr_session.toString(),
	].join("\n");
	for (const secret of [
		form.browserToken,
		feedrCredentials.email,
		feedrCredentials.password,
		cognitoTokens.AccessToken,
		cognitoTokens.IdToken,
		cognitoTokens.RefreshToken,
	]) {
		assert(!output.includes(secret));
	}
});

test("if the user submits the sign-in form twice, fuelr sends the password once and ignores any reply after the link expires", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const pendingProfile = Promise.withResolvers<Response>();
	const server = await startTestServer(testContext, {
		feedrResponses: [cognitoTokenResponse(), pendingProfile.promise],
	});
	const signIn = await server.startSignIn("U1");
	const form = await signIn.verifyCode();
	const firstSubmission = signIn.submitForm(form);
	try {
		await testContext.waitFor(() =>
			assert.equal(server.feedrRequests.length, 2),
		);
		assert.equal((await signIn.submitForm(form)).status, 410);
		testContext.mock.timers.tick(10 * 60_000);
	} finally {
		pendingProfile.resolve(feedrAccountResponse());
	}
	assert.equal((await firstSubmission).status, 410);
	assert.equal(server.feedrRequests.length, 2);
	const retry = await server.startSignIn("U1", "Try again");
	assert.match(JSON.stringify(retry.prompt), /expired/);
	assert.notEqual(retry.browserUrl, signIn.browserUrl);
});

test("if Feedr rejects the email or password, the user stays signed out and Home offers a new code", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const server = await startTestServer(testContext, {
		feedrResponses: [
			Response.json(
				{
					__type: "NotAuthorizedException",
					message: feedrCredentials.password,
				},
				{ status: 400 },
			),
		],
	});
	const signIn = await server.startSignIn("U1");
	const refused = await signIn.submitForm(await signIn.verifyCode());
	assert.equal(refused.status, 401);
	const retry = await server.startSignIn("U1", "Try again");
	assert.notEqual(retry.browserUrl, signIn.browserUrl);
	assert.match(JSON.stringify(retry.prompt), /didn’t accept/);
	const messages = [
		readLog(),
		await refused.text(),
		JSON.stringify(server.slackApiCalls),
	].join("\n");
	assert(!messages.includes(feedrCredentials.password));
	assert(!messages.includes(feedrCredentials.email));
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("account").select("id").execute(),
		[],
	);
});

test("if Feedr omits the company ID during an account switch, the original account stays connected even after a restart", async (testContext) => {
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			cognitoTokenResponse(),
			Response.json({
				data: { me: { ...samFeedrUser, account: { name: "Example Company" } } },
			}),
			feedrAccountResponse(),
		],
	});
	const originalHome = await server.connectMember("U1");
	const accountSwitch = await server.startFeedrAccountSwitch(originalHome);
	const submission = {
		...(await accountSwitch.verifyCode()),
		email: "sam.patel@example.com",
	} satisfies SignInSubmission;
	const failedSwitch = await accountSwitch.submitForm(submission);
	assert.equal(failedSwitch.status, 503);
	const retry = await server.startSignIn("U1", "Try again");
	homeButton(retry.prompt, "Cancel switch");

	await server.restartServer();
	const restoredHome = await server.openHome("U1");
	assert.equal(restoredHome.private_metadata, originalHome.private_metadata);
	assert.match(JSON.stringify(restoredHome), /Alex Morgan/);
	assert.doesNotMatch(JSON.stringify(restoredHome), /Sam Patel/);
});

test("a Slack member can switch between Feedr accounts at different companies even if both have the same user ID", async (testContext) => {
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			...feedrSignInResponses(alexAtAnotherCompany),
			feedrAccountResponse(alexAtAnotherCompany),
		],
	});
	const originalHome = await server.connectMember("U1");
	assert.match(JSON.stringify(originalHome), /Example Company · London office/);

	const accountSwitch = await server.startFeedrAccountSwitch(originalHome);
	const form = await accountSwitch.verifyCode();
	assert.equal((await accountSwitch.submitForm(form)).status, 200);
	const newHome = server.slackApiCalls.at(-1)?.args.view;
	assert(newHome?.type === "home" && newHome.private_metadata);
	assert.notEqual(newHome.private_metadata, originalHome.private_metadata);
	assert.match(JSON.stringify(newHome), /Test Bookshop · York/);

	await server.restartServer();
	const restoredHome = await server.openHome("U1");
	assert.equal(restoredHome.private_metadata, newHome.private_metadata);
	assert.match(JSON.stringify(restoredHome), /Test Bookshop · York/);
	assert.doesNotMatch(
		JSON.stringify(restoredHome),
		/Example Company|London office/,
	);
});

test("when Feedr requires another sign-in step, the browser directs the user to Feedr and Slack offers another sign-in attempt", async (testContext) => {
	const server = await startTestServer(testContext, {
		feedrResponses: [Response.json({ ChallengeName: "SOFTWARE_TOKEN_MFA" })],
	});
	const signIn = await server.startSignIn("U1");
	const refused = await signIn.submitForm(await signIn.verifyCode());
	assert.equal(refused.status, 403);
	assert.match(
		await refused.text(),
		/Feedr requires an extra sign-in step.*fuelr supports email and password sign-in only.*Open Feedr directly/s,
	);
	const retry = await server.startSignIn("U1", "Try again");
	assert.match(
		JSON.stringify(retry.prompt),
		/Feedr requires another sign-in step/,
	);
	assert.equal(server.feedrRequests.length, 1);
});

test("cancelling reconnection keeps the lunch plan private until the user signs back in and preserves their private update preference", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountBeforePurchase),
			new Response(null, { status: 401 }),
			Response.json({ __type: "NotAuthorizedException" }, { status: 400 }),
			...feedrSignInResponses(accountBeforePurchase),
		],
	});
	const plan = await server.connectMember("U1");
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(plan, "Settings"),
	);
	const muted = await server.nextHome(
		"U1",
		homeButtonClick(settings, "Turn off updates"),
	);
	assert.match(JSON.stringify(muted), /Private lunch updates · Off/);

	const reconnect = await server.startSignIn("U1", "Reconnect Feedr");
	const signInForm = await reconnect.verifyCode();
	const cancelled = await reconnect.submitForm({
		...signInForm,
		action: "cancel",
	});
	assert.match(await cancelled.text(), /Reconnection cancelled/);
	assert.equal((await reconnect.submitForm(signInForm)).status, 410);
	const expiredHome = await server.nextHome(
		"U1",
		homeButtonClick(plan, "Refresh plan"),
	);
	homeButton(expiredHome, "Reconnect Feedr");
	assert.doesNotMatch(JSON.stringify(expiredHome), /Alex Morgan|Chicken bowl/);
	assert.equal(server.feedrRequests.length, 4);

	const retry = await server.startSignIn("U1", "Reconnect Feedr");
	assert.equal((await retry.submitForm(await retry.verifyCode())).status, 200);
	const restoredPlan = server.slackApiCalls.at(-1)?.args.view;
	assert(restoredPlan?.type === "home");
	assert.match(JSON.stringify(restoredPlan), /Chicken bowl/);
	const restoredSettings = await server.nextHome(
		"U1",
		homeButtonClick(restoredPlan, "Settings"),
	);
	assert.match(JSON.stringify(restoredSettings), /Private lunch updates · Off/);
});

test("after a Feedr session expires, the same Slack member must sign back in to the same Feedr account", async (testContext) => {
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			new Response(null, { status: 401 }),
			Response.json({ __type: "NotAuthorizedException" }, { status: 400 }),
			...feedrSignInResponses(),
			...feedrSignInResponses(samFeedrUser),
			...feedrSignInResponses(alexAtAnotherCompany),
			...feedrSignInResponses({ ...alexFeedrUser, fullName: "Alex Hill" }),
		],
	});
	await server.connectMember("U1");
	await using database = await openDatabase(server.databaseUrl);
	const readAccountConnection = () =>
		database
			.selectFrom("account")
			.select([
				"id",
				"feedr_company_id",
				"feedr_user_id",
				"slack_workspace_id",
				"slack_user_id",
				"slack_link_id",
				"slack_linked_at",
				"encrypted_feedr_session",
			])
			.executeTakeFirstOrThrow();
	const original = await readAccountConnection();
	assert(original.slack_link_id && original.encrypted_feedr_session);
	const reconnect = await server.startSignIn("U1", "Reconnect Feedr");
	assert.match(
		JSON.stringify(reconnect.prompt),
		/expired.*paused.*same Feedr account/,
	);
	assert(homeButton(reconnect.prompt, "Disconnect Feedr").confirm);
	assert.equal(server.feedrRequests.length, 4);
	assert.deepEqual(await readAccountConnection(), {
		...original,
		encrypted_feedr_session: null,
	});

	await server.restartServer();
	const secondMember = await server.startSignIn("U2");
	const claimed = await secondMember.submitForm(
		await secondMember.verifyCode(),
	);
	assert.equal(claimed.status, 409);
	assert.match(await claimed.text(), /already connected/);

	const originalMember = await server.startSignIn("U1", "Reconnect Feedr");
	const wrongAccount = await originalMember.submitForm(
		await originalMember.verifyCode(),
	);
	assert.equal(wrongAccount.status, 409);
	const otherCompany = await server.startSignIn("U1", "Try again");
	const otherCompanyForm = await otherCompany.verifyCode();
	assert.equal((await otherCompany.submitForm(otherCompanyForm)).status, 409);
	const retry = await server.startSignIn("U1", "Try again");
	assert.match(JSON.stringify(retry.prompt), /different Feedr account/);
	assert.deepEqual(await readAccountConnection(), {
		...original,
		encrypted_feedr_session: null,
	});
	assert.equal((await retry.submitForm(await retry.verifyCode())).status, 200);
	const restoredHome = server.slackApiCalls.at(-1)?.args.view;
	assert.equal(restoredHome?.private_metadata, original.slack_link_id);
	assert.match(JSON.stringify(restoredHome), /Alex Hill/);
	const restored = await readAccountConnection();
	assert(restored.encrypted_feedr_session);
	assert.deepEqual(restored, {
		...original,
		encrypted_feedr_session: restored.encrypted_feedr_session,
	});
});

test("if Feedr is unavailable just after renewing a session, fuelr still uses the new session after a restart", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const renewedTokens = {
		...cognitoTokens,
		AccessToken: "renewed-access",
		IdToken: "renewed-id",
		RefreshToken: "rotated-refresh",
	};
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			new Response(null, { status: 401 }),
			cognitoTokenResponse(renewedTokens),
			new Response("private error details", { status: 503 }),
			new Response(null, { status: 401 }),
			cognitoTokenResponse(),
			feedrAccountResponse(),
		],
	});
	await server.connectMember("U1");
	const unavailable = await server.openHome("U1");
	assert.match(JSON.stringify(unavailable), /still connected/);
	homeButton(unavailable, "Try again");
	await server.restartServer();
	const restored = await server.openHome("U1");
	assert.equal(restored.private_metadata, unavailable.private_metadata);
	assert.match(JSON.stringify(restored), /Alex Morgan/);
	assert.equal(
		server.feedrRequests[5]?.headers.get("cookie"),
		"cognitoIdTokenProd=renewed-id; cognitoAccessTokenProd=renewed-access",
	);
	assert.partialDeepStrictEqual(await server.feedrRequests[6]?.json(), {
		RefreshToken: renewedTokens.RefreshToken,
	});
	assert.doesNotMatch(
		readLog(),
		/private error details|rotated-refresh|renewed-access|Alex Morgan/,
	);
});

test("Signing in and choosing Refresh plan both check Feedr, and View details checks the selected delivery again", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse({
				...alexFeedrUser,
				upcomingCcMenus: [
					{ date: wednesdayMenu.date, lunch: { menuIsPublished: false } },
				],
			}),
			feedrAccountResponse({
				...alexFeedrUser,
				upcomingCcMenus: [wednesdayMenu],
			}),
			feedrAccountResponse({
				...alexFeedrUser,
				upcomingCcMenus: [
					{ date: "2026-12-22T00:00:00Z", lunch: null },
					{
						date: wednesdayMenu.date,
						lunch: {
							...wednesdayMenu.lunch,
							availableSubsidy: 1.55,
							timeslots: [{ ...wednesdayDelivery, ordersAreOpen: false }],
						},
					},
				],
			}),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /Wed 23 Dec.*Waiting for menu/);
	const refreshed = await server.nextHome(
		"U1",
		homeButtonClick(home, "Refresh plan"),
	);
	assert.match(
		JSON.stringify(refreshed),
		/1 day to review.*⚠️ No lunch planned.*Feedr lists only sides or drinks.*Order by 10:00.*Example Kitchen · £18 credit left/,
	);
	assert.doesNotMatch(
		JSON.stringify(refreshed),
		/Review order|Ordered on Feedr/,
	);
	const { dialog: details } = await server.openLunchDialog(
		refreshed,
		"View details",
	);
	assert.match(
		JSON.stringify(details),
		/Wed 23 Dec · London office.*£1\.55 credit left.*isn’t accepting orders/,
	);
	assert.equal(server.feedrRequests.length, 4);
});

const lunchWithMains = {
	...wednesdayMenu,
	lunch: {
		...wednesdayMenu.lunch,
		timeslots: [lunchDelivery(exampleKitchen, parkDeli)],
	},
};

const accountWithMains = {
	...alexFeedrUser,
	upcomingCcMenus: [lunchWithMains],
} satisfies FeedrAccountData;

test("when Monday’s menu fails, Home hides Monday’s draft, prepares Tuesday’s, and checks both dates on Try again", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const monday = lunchOnDate("2026-12-21", exampleKitchen);
	const tuesday = lunchOnDate("2026-12-22", parkDeli);
	const missingMondayMenu = () =>
		Response.json({
			data: { me: { ...alexFeedrUser, upcomingCcMenus: [monday, tuesday] } },
			errors: [{ path: ["me", "upcomingCcMenus", 0, "lunch"] }],
		});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses({ ...alexFeedrUser, upcomingCcMenus: [monday] }),
			missingMondayMenu(),
			missingMondayMenu(),
			feedrAccountResponse({
				...alexFeedrUser,
				upcomingCcMenus: [lunchOnDate("2026-12-21", parkDeli), tuesday],
			}),
		],
	});
	await server.connectMember("U1");
	testContext.mock.timers.tick(60 * 60_000);
	await server.restartServer();
	const plan = await server.openHome("U1");
	assert.match(
		JSON.stringify(plan),
		/1 day to review.*Mon 21 Dec.*Couldn’t check lunch.*Tue 22 Dec.*Chicken wrap/,
	);
	assert.doesNotMatch(
		JSON.stringify(plan),
		/Chicken bowl|Last checked|automatically/,
	);
	assert.equal(homeButton(plan, "View details").value, "2026-12-21");
	assert.equal(homeButton(plan, "Review order").value, "2026-12-22");
	const { dialog, home } = await server.openLunchDialog(plan, "View details");
	assert.match(
		JSON.stringify(dialog),
		/couldn’t check Monday’s lunch.*Try again/,
	);
	assert.doesNotMatch(
		JSON.stringify(dialog),
		/Chicken bowl|Last checked|Review order/,
	);
	assert.equal(dialog.submit, undefined);
	assert.deepEqual(dialog.blocks.flatMap(buttonsInBlock), []);
	const recovered = await server.nextHome(
		"U1",
		homeButtonClick(home, "Try again"),
	);
	assert.match(
		JSON.stringify(recovered),
		/2 days to review.*Mon 21 Dec.*Chicken wrap/,
	);
	assert.doesNotMatch(JSON.stringify(recovered), /Chicken bowl|Try again/);
	assert.equal(server.feedrRequests.length, 5);
});

test("a missing calendar entry does not move Tuesday’s credit error onto Wednesday’s lunch", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const monday = lunchOnDate("2026-12-21", exampleKitchen);
	const tuesday = lunchOnDate("2026-12-22", parkDeli);
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses({
				...alexFeedrUser,
				upcomingCcMenus: [monday, tuesday],
			}),
			Response.json({
				data: {
					me: {
						...alexFeedrUser,
						upcomingCcMenus: [null, tuesday, lunchWithMains],
					},
				},
				errors: [
					{ path: ["me", "upcomingCcMenus", 0] },
					{ path: ["me", "upcomingCcMenus", 1, "lunch", "availableSubsidy"] },
				],
			}),
		],
	});
	await server.connectMember("U1");
	const plan = await server.openHome("U1");
	assert.match(
		JSON.stringify(plan),
		/Mon 21 Dec.*Couldn’t check lunch.*Tue 22 Dec.*how much lunch credit.*Wed 23 Dec/,
	);
	assert.deepEqual(
		homeButtons(plan)
			.filter((button) => button.action_id === lunchDetailsAction)
			.map((button) => [button.value, button.accessibility_label]),
		[
			["2026-12-21", "View details for Mon 21 Dec"],
			["2026-12-22", "View details for Tue 22 Dec"],
			["2026-12-23", "Review order for Wed 23 Dec"],
		],
	);
});

test("when only Example Kitchen loads, fuelr keeps the Park Deli draft until Feedr confirms the wrap has sold out", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const monday = lunchOnDate("2026-12-21", parkDeli, exampleKitchen);
	const menuWithWrap = { ...alexFeedrUser, upcomingCcMenus: [monday] };
	const menuWithoutWrap = structuredClone(menuWithWrap);
	const wrap =
		menuWithoutWrap.upcomingCcMenus[0]?.lunch.timeslots[0]?.vendorMenus?.[0]
			?.main?.items[0];
	assert(wrap);
	wrap.quantityRemaining = 0;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(menuWithWrap),
			Response.json({
				data: { me: menuWithoutWrap },
				errors: [
					{
						path: [
							"me",
							"upcomingCcMenus",
							0,
							"lunch",
							"timeslots",
							0,
							"vendorMenus",
							0,
							"main",
						],
					},
				],
			}),
			feedrAccountResponse({
				...alexFeedrUser,
				upcomingCcMenus: [lunchOnDate("2026-12-21", exampleKitchen, parkDeli)],
			}),
			feedrAccountResponse(menuWithoutWrap),
		],
	});
	const plan = await server.connectMember("U1");
	assert.match(JSON.stringify(plan), /Chicken wrap/);
	const partialPlan = await server.nextHome(
		"U1",
		homeButtonClick(plan, "Refresh plan"),
	);
	assert.match(
		JSON.stringify(partialPlan),
		/Couldn’t check lunch.*Only Example Kitchen’s menu loaded/,
	);
	assert.doesNotMatch(
		JSON.stringify(partialPlan),
		/Chicken bowl|Chicken wrap|Review order|day to review/,
	);
	const recovered = await server.nextHome(
		"U1",
		homeButtonClick(partialPlan, "Try again"),
	);
	// Example Kitchen now appears first. A fresh draft would choose its bowl.
	assert.match(JSON.stringify(recovered), /Chicken wrap.*Review order/);
	assert.doesNotMatch(JSON.stringify(recovered), /Chicken bowl|Try again/);
	const replacement = await server.nextHome(
		"U1",
		homeButtonClick(recovered, "Refresh plan"),
	);
	assert.match(JSON.stringify(replacement), /Chicken bowl.*Review order/);
	assert.doesNotMatch(JSON.stringify(replacement), /Chicken wrap|Try again/);
});

test("during a Feedr outage, Home keeps Settings available and waits for the user to retry, even after a restart", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	testContext.mock.timers.enable({
		apis: ["Date", "setInterval"],
		now: planLoadedAt,
	});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountWithMains),
			new Response(null, { status: 503 }),
			feedrAccountResponse(accountWithMains),
		],
	});
	const plan = await server.connectMember("U1");
	assert.match(JSON.stringify(plan), /Chicken bowl/);
	const unavailable = await server.nextHome(
		"U1",
		homeButtonClick(plan, "Refresh plan"),
	);
	assert.match(
		JSON.stringify(unavailable),
		/Couldn’t load your lunch plan.*still connected/,
	);
	assert.deepEqual(
		homeButtons(unavailable).map((button) => button.text.text),
		["Try again", "Settings"],
	);
	assert.doesNotMatch(
		JSON.stringify(unavailable),
		/Chicken bowl|Review order|Last checked|automatically|Connect Feedr/,
	);
	assert.doesNotMatch(readLog(), /Chicken bowl|Alex Morgan|test-access-token/);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(unavailable, "Settings"),
	);
	assert(homeButton(settings, "Disconnect Feedr").confirm);
	const publishedViews = server.slackApiCalls.length;
	testContext.mock.timers.tick(5 * 60_000);
	await server.restartServer();
	testContext.mock.timers.tick(5 * 60_000);
	assert.equal(server.feedrRequests.length, 3);
	assert.equal(server.slackApiCalls.length, publishedViews);
	const recovered = await server.nextHome(
		"U1",
		homeButtonClick(settings, "Back to lunch plan"),
	);
	assert.match(
		JSON.stringify(recovered),
		/Chicken bowl.*Review order.*Refresh plan/,
	);
	assert.equal(server.feedrRequests.length, 4);
});

for (const { testName, lateResponse } of [
	{
		testName:
			"a late Feedr reply can’t replace a newer lunch or publish the old draft on Slack",
		lateResponse: () => feedrAccountResponse(accountWithMains),
	},
	{
		testName:
			"when a newer refresh succeeds, a delayed Feedr error can’t replace the lunch plan on Slack",
		lateResponse: () => new Response(null, { status: 503 }),
	},
]) {
	test(testName, async (testContext) => {
		testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
		const delayedPlan = Promise.withResolvers<Response>();
		const server = await startTestServer(testContext, {
			feedrResponses: [
				...feedrSignInResponses(accountWithMains),
				delayedPlan.promise,
				feedrAccountResponse({
					...alexFeedrUser,
					upcomingCcMenus: [lunchOnDate("2026-12-23", parkDeli)],
				}),
			],
		});
		const home = await server.connectMember("U1");
		const callsBeforeRefresh = server.slackApiCalls.length;
		await using database = await openDatabase(server.databaseUrl);
		const otherService = createAccountAccess(
			database,
			await importFeedrSessionKey(testEnvironment.FUELR_SESSION_KEY),
			createLunchPlanLoader(
				database,
				deriveProfileCheckKey(testEnvironment.FUELR_SESSION_KEY),
			),
		);
		try {
			await server.postSignedRequest(homeButtonClick(home, "Refresh plan"));
			await testContext.waitFor(() =>
				assert.equal(server.feedrRequests.length, 3),
			);
			testContext.mock.timers.tick(60_000);
			const newerPlan = await otherService.getMemberPlan({
				workspaceId: "T1",
				userId: "U1",
			});
			assert.equal(newerPlan.status, "ready");
		} finally {
			delayedPlan.resolve(lateResponse());
		}
		await server.stopServer();
		const savedLunch = await database
			.selectFrom("lunch")
			.select("draft_order")
			.executeTakeFirstOrThrow();
		assert.equal(savedLunch.draft_order?.vendor, "Park Deli");
		assert.equal(server.slackApiCalls.length, callsBeforeRefresh);
	});
}

const lunchToOrder = lunchOnDate("2026-12-23", exampleKitchen);
const accountBeforePurchase = {
	...alexFeedrUser,
	upcomingCcMenus: [lunchToOrder],
} satisfies FeedrAccountData;
const wednesdayReceipt = { ...mondayReceipt, date: wednesdayMenu.date };
const accountAfterPurchase = {
	...accountBeforePurchase,
	upcomingCcMenus: [
		{ ...lunchToOrder, lunch: { ...lunchToOrder.lunch, availableSubsidy: 5 } },
	],
	ccOrders: wednesdayOrders({
		...orderedChickenBowl,
		price: 13,
		options: { items: orderedChickenBowl.options.items.slice(0, 1) },
	}),
} satisfies FeedrAccountData;

const mondayAndTuesdayLunches = {
	...alexFeedrUser,
	upcomingCcMenus: [
		lunchOnDate("2026-12-21", exampleKitchen),
		lunchOnDate("2026-12-22", parkDeli),
		{ date: wednesdayMenu.date, lunch: { menuIsPublished: false } },
	],
} satisfies FeedrAccountData;

async function openGroupReview(
	testContext: TestContext,
	...responses: (Response | Promise<Response>)[]
) {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(mondayAndTuesdayLunches),
			feedrAccountResponse(mondayAndTuesdayLunches),
			...responses,
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(
		home,
		"Review all new orders",
	);
	assert.equal(dialog.submit?.text, "Place 2 orders");
	server.slackApiCalls.length = 0;
	server.feedrRequests.length = 0;
	return { ...server, review: dialog, home };
}

test("Review all new orders shows each lunch, explains Wednesday’s missing menu, and places only the two reviewed orders", async (testContext) => {
	const server = await openGroupReview(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		...receiptResponses(),
		...receiptResponses(tuesdayReceipt),
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	const review = JSON.stringify(server.review.blocks).replaceAll("*", "");
	assert.match(
		review,
		/Mon 21 Dec 2026 · 12:30–13:00.*Example Kitchen → London office.*1 × Chicken bowl · £13.*Rice.*Included.*£13 total.*£5 of £18 credit left/,
	);
	assert.match(
		review,
		/Tue 22 Dec 2026 · 12:30–13:00.*Park Deli → London office.*1 × Chicken wrap · £14.*£14 total.*£4 of £18 credit left/,
	);
	assert.match(
		review,
		/Not included.*Wed 23 Dec.*Waiting for menu.*Ordering for Mon 21 Dec and Tue 22 Dec/,
	);
	const actions = server.review.blocks.flatMap(buttonsInBlock);
	assert.deepEqual(
		actions.map((button) => button.text.text),
		[
			"Nutrition for this lunch",
			"Full menu",
			"Nutrition for this lunch",
			"Full menu",
		],
	);
	const nutrition = await server.openLunchNutrition(server.review);
	assert.match(JSON.stringify(nutrition), /Chicken bowl.*410 kcal.*Rice/);
	await server.postSignedRequest(
		lunchDialogClosedPayload(nutrition, "nutrition", "back"),
	);
	assert.equal(server.feedrRequests.length, 0);
	server.slackApiCalls.length = 0;
	const response = await server.postSignedRequest(
		placeOrderPayload(server.review),
	);
	assert.match(await response.text(), /Checking each order/);
	await server.stopServer();
	const [home, results] = server.slackApiCalls.map((call) => call.args.view);
	assert(home?.type === "home" && results?.type === "modal");
	assert.doesNotMatch(
		JSON.stringify(home),
		/Review all new orders|Choose dates|Review order/,
	);
	assert.match(
		JSON.stringify(home),
		/Mon 21 Dec.*Ordered on Feedr.*Tue 22 Dec.*Ordered on Feedr.*Wed 23 Dec.*Waiting for menu/,
	);
	assert.equal(results.submit, undefined);
	assert.match(
		JSON.stringify(results),
		/Mon 21 Dec.*Ordered on Feedr.*Chicken bowl.*£13 total.*Tue 22 Dec.*Ordered on Feedr.*Chicken wrap.*£14 total/,
	);
	assert.doesNotMatch(JSON.stringify(results), /Wed 23 Dec|Review order/);
});

const weekBeforeThursdayMenu = {
	...alexFeedrUser,
	upcomingCcMenus: [
		lunchOnDate("2026-12-21", exampleKitchen),
		lunchOnDate("2026-12-22", parkDeli),
		{
			...wednesdayMenu,
			lunch: { ...wednesdayMenu.lunch, availableSubsidy: 17 },
		},
	],
	ccOrders: wednesdayOrders(orderedWater),
} satisfies FeedrAccountData;
const weekWithWednesdayOrder = {
	...weekBeforeThursdayMenu,
	upcomingCcMenus: [
		...weekBeforeThursdayMenu.upcomingCcMenus,
		lunchOnDate("2026-12-24", exampleKitchen),
	],
} satisfies FeedrAccountData;

test("When the user selects Tuesday to review, fuelr orders only Tuesday and leaves Wednesday’s order and Thursday’s new draft alone", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(weekBeforeThursdayMenu),
			feedrAccountResponse(weekWithWednesdayOrder),
			feedrAccountResponse(weekWithWednesdayOrder),
			...receiptResponses(tuesdayReceipt),
			feedrAccountResponse(weekWithWednesdayOrder),
		],
	});
	const home = await server.connectMember("U1");
	const picker = await server.openOrderDatePicker(home);
	assert.match(JSON.stringify(picker), /Mon 21 Dec.*Tue 22 Dec/);
	assert.doesNotMatch(JSON.stringify(picker), /Wed 23 Dec|Thu 24 Dec/);
	const empty = await server.postSignedRequest(checkboxSubmission(picker, []));
	assert.match(await empty.text(), /Choose at least one date/);
	const review = await server.nextDialog(
		checkboxSubmission(picker, ["Tue 22 Dec"]),
		"views.update",
	);
	assert.equal(review.submit?.text, "Place order");
	assert.match(JSON.stringify(review), /Tue 22 Dec.*Chicken wrap/);
	assert.doesNotMatch(
		JSON.stringify(review),
		/Mon 21 Dec|Wed 23 Dec|Thu 24 Dec/,
	);
	await server.postSignedRequest(placeOrderPayload(review));
	await server.stopServer();
	const afterOrder = server.slackApiCalls.at(-2)?.args.view;
	assert(afterOrder?.type === "home");
	assert.match(
		JSON.stringify(afterOrder),
		/Mon 21 Dec.*Draft order.*Tue 22 Dec.*Ordered on Feedr.*Chicken wrap.*Wed 23 Dec.*Ordered on Feedr.*Water.*Thu 24 Dec.*Draft order/,
	);
	const purchases = (
		await Promise.all(server.feedrRequests.map((request) => request.text()))
	).filter((request) => request.includes("mutation FuelrPlaceOrder"));
	assert.equal(purchases.length, 1);
	assert.match(purchases[0] ?? "", /"date":"2026-12-22T00:00:00Z"/);
});

const wrapOrderedOnTuesday = {
	...orderedChickenBowl,
	id: 103,
	name: "Chicken wrap",
	price: 14,
	vendor: { id: "park", companyName: "Park Deli" },
	ccSupplierOrder: {
		arrivalTime: "2026-12-22T12:30:00Z",
		arrivalTimeEnd: "2026-12-22T13:00:00Z",
	},
	liveMenuItem: {
		coreLiveItem: {
			_id: "Chicken wrap",
			allergens: ["soybeans"],
			dietaries: [],
		},
	},
	options: { items: [] },
} satisfies FeedrOrderItem;

function weekWithTuesdayOrder(items: FeedrOrderItem[] | undefined) {
	const week = structuredClone(weekWithWednesdayOrder);
	const tuesday = week.upcomingCcMenus[1];
	assert(tuesday);
	tuesday.lunch.availableSubsidy = 4;
	week.ccOrders.orders.push({ date: tuesday.date, meal: "lunch", items });
	week.ccOrders.pageInfo.count++;
	return week;
}

for (const [change, tuesdayStatus, expectedResult] of [
	[
		"the user orders Tuesday directly on Feedr",
		"ordered",
		/Tue 22 Dec · ✅ Ordered on Feedr.*Chicken wrap.*£14 total/,
	],
	[
		"Feedr omits the items in Tuesday’s order",
		"unverified",
		/Tue 22 Dec · .*Couldn’t check order.*Check Home before ordering again/,
	],
	[
		"the user skips Tuesday on another device",
		"skipped",
		/Tue 22 Dec · ⏭️ Skipped.*Order not sent/,
	],
] as const) {
	test(`if ${change} during a group review, fuelr orders only Monday and leaves Thursday’s draft alone`, async (testContext) => {
		testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
		const original = weekWithWednesdayOrder;
		const orderItems =
			tuesdayStatus === "ordered" ? [wrapOrderedOnTuesday] : undefined;
		const latest =
			tuesdayStatus === "skipped" ? original : weekWithTuesdayOrder(orderItems);
		const server = await startTestServer(testContext, {
			feedrResponses: [
				...feedrSignInResponses(original),
				feedrAccountResponse(original),
				...(tuesdayStatus === "skipped"
					? [feedrAccountResponse(original)]
					: []),
				feedrAccountResponse(latest),
				...receiptResponses(),
				feedrAccountResponse(latest),
			],
		});
		const home = await server.connectMember("U1");
		const picker = await server.openOrderDatePicker(home);
		const review = await server.nextDialog(
			checkboxSubmission(picker, ["Mon 21 Dec", "Tue 22 Dec"]),
			"views.update",
		);
		assert.equal(review.submit?.text, "Place 2 orders");
		if (tuesdayStatus === "skipped")
			await server.nextHome(
				"U1",
				homeButtonClick(home, "Skip this day · Tue 22 Dec"),
			);
		await server.postSignedRequest(placeOrderPayload(review));
		await server.stopServer();
		const results = server.slackApiCalls.at(-1)?.args.view;
		assert(results?.type === "modal" && !results.submit);
		assert.match(
			JSON.stringify(results),
			/Mon 21 Dec · ✅ Ordered on Feedr.*Chicken bowl.*£13 total/,
		);
		assert.match(JSON.stringify(results), expectedResult);
		assert.deepEqual(results.blocks.flatMap(buttonsInBlock), []);
		assert.doesNotMatch(JSON.stringify(results), /Thu 24 Dec/);
		const plan = server.slackApiCalls.at(-2)?.args.view;
		assert(plan?.type === "home");
		assert.match(
			JSON.stringify(plan),
			/Wed 23 Dec.*Ordered on Feedr.*Water.*Thu 24 Dec.*Draft order.*Chicken bowl/,
		);
		assert.doesNotMatch(
			JSON.stringify(plan),
			/Review all new orders|Choose dates/,
		);
		const requests = await Promise.all(
			server.feedrRequests.map((request) => request.text()),
		);
		const purchases = requests.filter((request) =>
			request.includes("mutation FuelrPlaceOrder"),
		);
		assert.equal(purchases.length, 1);
		assert.match(purchases[0] ?? "", /"date":"2026-12-21T00:00:00Z"/);
	});
}

test("If a new nutrition goal changes Monday’s lunch and the user skips Tuesday then adds it back, the old review orders only Thursday", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { kitchen, deli } = menusWithNutrition();
	const thursday = lunchOnDate("2026-12-24", kitchen);
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", kitchen),
			lunchOnDate("2026-12-22", deli),
			thursday,
		],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(user),
			...Array.from({ length: 6 }, () => feedrAccountResponse(user)),
			...receiptResponses({ ...mondayReceipt, date: thursday.date }),
			feedrAccountResponse(user),
		],
	});
	const home = await server.connectMember("U1");
	const { dialog, home: latestHome } = await server.openLunchDialog(
		home,
		"Review all new orders",
	);
	assert.equal(dialog.submit?.text, "Place 3 orders");
	assert.match(
		JSON.stringify(dialog),
		/Mon 21 Dec.*Chicken bowl.*Tue 22 Dec.*Chicken wrap/,
	);

	server.slackApiCalls.length = 0;
	await server.postSignedRequest(
		homeButtonClick(latestHome, "Edit nutrition goals"),
	);
	await testContext.waitFor(() => assert(server.slackApiCalls[1]));
	const editor = server.slackApiCalls[1]?.args.view;
	assert(editor?.type === "modal");
	const mondayProtein = await server.nextDialog(
		dialogButtonClick(editor, "Protein"),
		"views.update",
	);
	const savedIndex = server.slackApiCalls.length;
	await server.postSignedRequest(
		saveGoalsPayload(mondayProtein, {
			"2026-12-21_protein": {
				goal_amount: { type: "number_input", value: "40" },
			},
		}),
	);
	await testContext.waitFor(() => assert(server.slackApiCalls[savedIndex + 1]));
	const changed = server.slackApiCalls[savedIndex + 1]?.args.view;
	assert(changed?.type === "home");
	assert.match(JSON.stringify(changed), /Mon 21 Dec.*Lentil salad/);
	const skipped = await server.nextHome(
		"U1",
		homeButtonClick(changed, "Skip this day · Tue 22 Dec"),
	);
	const restored = await server.nextHome(
		"U1",
		homeButtonClick(skipped, "Plan this day · Tue 22 Dec"),
	);
	assert.match(JSON.stringify(restored), /Tue 22 Dec.*Chicken wrap/);

	server.slackApiCalls.length = 0;
	await server.postSignedRequest(placeOrderPayload(dialog));
	await server.stopServer();
	const results = server.slackApiCalls[1]?.args.view;
	assert(results?.type === "modal" && !results.submit);
	assert.match(
		JSON.stringify(results),
		/Mon 21 Dec · ⚠️ Not ordered.*Your lunch changed.*Review Mon 21 Dec.*Tue 22 Dec · ⚠️ Order not sent.*Review Tue 22 Dec.*Thu 24 Dec · ✅ Ordered on Feedr/,
	);
	assert.doesNotMatch(JSON.stringify(results), /Review Thu/);
	const requests = await Promise.all(
		server.feedrRequests.map((request) => request.text()),
	);
	const purchases = requests.filter((request) =>
		request.includes("mutation FuelrPlaceOrder"),
	);
	assert.equal(purchases.length, 1);
	assert.match(purchases[0] ?? "", /"date":"2026-12-24T00:00:00Z"/);
});

test("When Tuesday’s price changes, Slack keeps Monday’s receipt and offers a fresh review for Tuesday alone", async (testContext) => {
	const changed = structuredClone(mondayAndTuesdayLunches);
	const tuesday = changed.upcomingCcMenus[1]?.lunch;
	assert(tuesday?.menuIsPublished);
	const wrap = tuesday.timeslots[0]?.vendorMenus?.[0]?.main?.items[0];
	assert(wrap);
	wrap.liveVariation.priceCustomerFacing = 1500;
	const server = await openGroupReview(
		testContext,
		feedrAccountResponse(changed),
		...receiptResponses(),
		feedrAccountResponse(changed),
		feedrAccountResponse(changed),
	);
	await server.postSignedRequest(placeOrderPayload(server.review));
	await testContext.waitFor(() => assert(server.slackApiCalls[1]));
	const results = server.slackApiCalls[1]?.args.view;
	assert(results?.type === "modal" && !results.submit);
	assert.match(
		JSON.stringify(results),
		/Mon 21 Dec · ✅ Ordered on Feedr.*Tue 22 Dec · ⚠️ Not ordered.*Tuesday now costs £15.*Review Tue 22 Dec/,
	);
	assert.doesNotMatch(JSON.stringify(results), /Review Mon/);
	const freshReview = await server.nextDialog(
		dialogButtonClick(results, "Review Tue 22 Dec"),
		"views.update",
	);
	assert.notEqual(freshReview.external_id, server.review.external_id);
	assert.equal(freshReview.submit?.text, "Place order");
	assert.match(JSON.stringify(freshReview), /Tue 22 Dec.*Chicken wrap.*£15/);
	assert.doesNotMatch(JSON.stringify(freshReview), /Mon 21 Dec|Chicken bowl/);
	await server.stopServer();
	assert.equal(server.feedrRequests.length, 6);
});

test("When Tuesday’s only main sells out, Slack explains why Monday was ordered alone and offers no retry", async (testContext) => {
	const soldOutDeli = structuredClone(parkDeli);
	const wrap = soldOutDeli.main.items[0];
	assert(wrap);
	wrap.quantityRemaining = 0;
	const updatedMenu = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", exampleKitchen),
			lunchOnDate("2026-12-22", soldOutDeli),
		],
	} satisfies FeedrAccountData;
	const server = await openGroupReview(
		testContext,
		feedrAccountResponse(updatedMenu),
		...receiptResponses(),
		feedrAccountResponse(updatedMenu),
	);
	await server.postSignedRequest(placeOrderPayload(server.review));
	await server.stopServer();
	const results = server.slackApiCalls[1]?.args.view;
	assert(results?.type === "modal" && !results.submit);
	assert.match(
		JSON.stringify(results),
		/Mon 21 Dec · ✅ Ordered on Feedr.*Tue 22 Dec · ⚠️ Not ordered.*All mains are sold out/,
	);
	assert.deepEqual(results.blocks.flatMap(buttonsInBlock), []);
	assert.equal(server.feedrRequests.length, 5);
});

test("When Feedr accepts Monday and refuses Tuesday after the deadline, Home and the results show that Tuesday has no order", async (testContext) => {
	const afterDeadline = structuredClone(mondayAndTuesdayLunches);
	const tuesday = afterDeadline.upcomingCcMenus[1]?.lunch;
	assert(tuesday?.menuIsPublished);
	const delivery = tuesday.timeslots[0];
	assert(delivery);
	delivery.ordersCloseTime = planLoadedAt.toISOString();
	const server = await openGroupReview(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		...receiptResponses(),
		Response.json({
			errors: [{ extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
		}),
		feedrAccountResponse(afterDeadline),
	);
	await server.postSignedRequest(placeOrderPayload(server.review));
	await server.stopServer();
	const [home, results] = server.slackApiCalls.map((call) => call.args.view);
	assert(home?.type === "home" && results?.type === "modal");
	for (const view of [home, results]) {
		assert.match(
			JSON.stringify(view),
			/Mon 21 Dec.*Ordered on Feedr.*Tue 22 Dec.*Ordering ended.*No order placed/,
		);
		assert.doesNotMatch(
			JSON.stringify(view),
			/Review Tue|Review order|Place order/,
		);
	}
});

test("If Feedr is down before checkout, Home and Order results say neither order was sent and offer a fresh review for each date", async (testContext) => {
	const server = await openGroupReview(
		testContext,
		new Response(null, { status: 503 }),
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	captureErrorLog(testContext);
	await server.postSignedRequest(placeOrderPayload(server.review));
	await server.stopServer();
	const [home, results] = server.slackApiCalls.map((call) => call.args.view);
	assert(home?.type === "home" && results?.type === "modal");
	for (const view of [home, results]) {
		assert.match(
			JSON.stringify(view),
			/Mon 21 Dec.*Order not sent.*Tue 22 Dec.*Order not sent/,
		);
	}
	assert.deepEqual(
		results.blocks.flatMap(buttonsInBlock).map((button) => button.text.text),
		["Review Mon 21 Dec", "Review Tue 22 Dec"],
	);
	assert.equal(server.feedrRequests.length, 2);
	for (const request of server.feedrRequests)
		assert.doesNotMatch(await request.text(), /\bmutation\b/);
});

test("If Feedr can’t reload the plan after checkout, Slack keeps Monday’s receipt and warns against repeating Tuesday’s purchase", async (testContext) => {
	const server = await openGroupReview(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		...receiptResponses(),
		new Response(null, { status: 503 }),
		new Response(null, { status: 503 }),
	);
	captureErrorLog(testContext);
	await server.postSignedRequest(placeOrderPayload(server.review));
	await server.stopServer();
	const results = server.slackApiCalls.at(-1)?.args.view;
	assert(results?.type === "modal" && !results.submit);
	assert.match(
		JSON.stringify(results),
		/Mon 21 Dec · ✅ Ordered on Feedr.*Chicken bowl.*£13 total.*Tue 22 Dec · ⏳ Waiting for Feedr.*Don’t order again/,
	);
	assert.deepEqual(results.blocks.flatMap(buttonsInBlock), []);
	assert.equal(server.feedrRequests.length, 6);
});

test("Closing the full menu from a group review discards both dates and leaves a separate review open", async (testContext) => {
	const server = await openGroupReview(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrMenuResponse({
			...menuDelivery,
			startTime: "2026-12-21T12:30:00Z",
			endTime: "2026-12-21T13:00:00Z",
			vendorMenus: [exampleKitchen],
		}),
	);
	const phone = await server.openLunchDialog(server.home, "Review order");
	const menu = await server.openMenu(server.review);
	assert.match(JSON.stringify(menu), /Mon 21 Dec.*Chicken bowl/);
	await server.postSignedRequest(
		lunchDialogClosedPayload(menu, "menu", "close"),
	);
	await server.stopServer();
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("review_part").select("review_id").execute(),
		[{ review_id: phone.dialog.external_id }],
	);
});

test("If Feedr no longer allows checkout for any date, the old Review all new orders button explains why and cannot place orders", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(mondayAndTuesdayLunches),
			feedrAccountResponse({
				...mondayAndTuesdayLunches,
				wallet: { balance: 1 },
			}),
		],
	});
	const { home, dialog } = await server.openLunchDialog(
		await server.connectMember("U1"),
		"Review all new orders",
	);
	assert.equal(dialog.submit, undefined);
	assert.equal(dialog.external_id, undefined);
	assert.match(
		JSON.stringify(dialog),
		/No new orders are ready.*Mon 21 Dec.*personal Feedr wallet.*Tue 22 Dec.*personal Feedr wallet/,
	);
	assert.doesNotMatch(
		JSON.stringify(home),
		/Review all new orders|Choose dates/,
	);
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("review_part").select("review_id").execute(),
		[],
	);
});

test("if a group review is too large for Slack, fuelr asks for fewer dates without saving any review", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const firstDay = Temporal.PlainDate.from("2026-12-21");
	const account = {
		...alexFeedrUser,
		upcomingCcMenus: Array.from({ length: 28 }, (_, days) =>
			lunchOnDate(firstDay.add({ days }).toString(), exampleKitchen),
		),
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(account),
			feedrAccountResponse(account),
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(
		home,
		"Review all new orders",
	);
	assert.match(JSON.stringify(dialog), /choose fewer dates/);
	assert.equal(dialog.submit, undefined);
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("review_part").select("review_id").execute(),
		[],
	);
	for (const request of server.feedrRequests)
		assert.doesNotMatch(await request.text(), /mutation /);
});

test("Slack tells the user how to restart an unreadable date selection or an invalid order review without contacting Feedr", async (testContext) => {
	const server = await openGroupReview(testContext);
	const picker = await server.openOrderDatePicker(server.home);
	const selection = checkboxSubmission(picker, ["Mon 21 Dec"]);
	selection.view.private_metadata = "invalid";
	const chooseAgain = await server.postSignedRequest(selection);
	assert.match(
		await chooseAgain.text(),
		/Couldn’t read your dates.*choose dates again on Home/,
	);
	const order = placeOrderPayload(server.review);
	order.view.external_id = "invalid";
	const reviewAgain = await server.postSignedRequest(order);
	assert.match(
		await reviewAgain.text(),
		/review is no longer valid.*Open Home to review your lunch again/,
	);
	await server.stopServer();
	assert.equal(server.feedrRequests.length, 0);
});

async function openCheckout(
	testContext: TestContext,
	...responses: (Response | Promise<Response>)[]
) {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountBeforePurchase),
			feedrAccountResponse(accountBeforePurchase),
			...responses,
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(home, "Review order");
	const submission = placeOrderPayload(dialog);
	server.slackApiCalls.length = 0;
	server.feedrRequests.length = 0;
	return { ...server, submission, review: dialog };
}

test("Place order acknowledges Slack before checking Feedr, then shows the confirmed bowl and remaining credit on Home and in the dialog", async (testContext) => {
	const finalCheck = Promise.withResolvers<Response>();
	const server = await openCheckout(
		testContext,
		finalCheck.promise,
		...receiptResponses(wednesdayReceipt),
		feedrAccountResponse(accountAfterPurchase),
		feedrAccountResponse(accountAfterPurchase),
	);
	const draftNutrition = await server.openLunchNutrition(server.review);
	await server.postSignedRequest(
		lunchDialogClosedPayload(draftNutrition, "nutrition", "back"),
	);
	assert.equal(server.feedrRequests.length, 0);
	server.slackApiCalls.length = 0;
	const response = await server.postSignedRequest(server.submission);
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		response_action: "update",
		view: { type: "modal" },
	});
	await testContext.waitFor(() => assert.equal(server.feedrRequests.length, 1));
	assert.equal(server.slackApiCalls.length, 0);
	finalCheck.resolve(feedrAccountResponse(accountBeforePurchase));
	await testContext.waitFor(() => assert.equal(server.slackApiCalls.length, 2));
	const [home, receipt] = server.slackApiCalls;
	assert(home?.method === "views.publish" && home.args.view.type === "home");
	assert.match(
		JSON.stringify(home.args.view),
		/Ordered on Feedr.*Chicken bowl.*Rice.*£5 credit left.*View order/,
	);
	assert(
		receipt?.method === "views.update" && receipt.args.view.type === "modal",
	);
	assert.match(
		JSON.stringify(receipt.args.view),
		/Ordered on Feedr.*Chicken bowl.*Rice.*£13 total.*£5 credit left.*Nutrition for this lunch/,
	);
	assert.equal(receipt.args.view.submit, undefined);
	const nutrition = await server.openLunchNutrition(receipt.args.view);
	assert.match(JSON.stringify(nutrition), /Chicken bowl.*410 kcal.*Rice/);
	assert.equal(nutrition.submit, undefined);
	await server.postSignedRequest(server.submission);
	await server.stopServer();
	const requests = await Promise.all(
		server.feedrRequests.map((request) => request.text()),
	);
	assert.equal(requests.filter((body) => body.includes("mutation ")).length, 1);
	assert.match(
		JSON.stringify(server.slackApiCalls.at(-1)?.args.view),
		/Ordered on Feedr/,
	);
});

test("a personal Feedr balance leaves the draft available to browse without offering Place order", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const personalCredit = {
		...accountBeforePurchase,
		wallet: { balance: 5 },
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(personalCredit),
			feedrAccountResponse(personalCredit),
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(home, "Review order");
	assert.match(
		JSON.stringify(dialog),
		/Chicken bowl.*Full menu.*personal Feedr wallet.*Open Feedr/,
	);
	assert.equal(dialog.submit, undefined);
	assert.equal(dialog.external_id, undefined);
	await using database = await openDatabase(server.databaseUrl);
	assert.equal(
		await database
			.selectFrom("review_part")
			.select("review_id")
			.executeTakeFirst(),
		undefined,
	);
});

test("if Feedr uses personal credit and leaves money due, Slack shows both amounts and offers an email the user can review", async (testContext) => {
	const server = await openCheckout(
		testContext,
		feedrAccountResponse(accountBeforePurchase),
		...receiptResponses({
			...wednesdayReceipt,
			subsidyCreditsUsed: 11,
			personalCreditsUsed: 0.85,
			total: 1.15,
		}),
		feedrAccountResponse(accountAfterPurchase),
	);
	await server.postSignedRequest(server.submission);
	await server.stopServer();
	const [home, receipt] = server.slackApiCalls;
	for (const view of [home?.args.view, receipt?.args.view]) {
		assert.match(
			JSON.stringify(view),
			/Ordered on Feedr.*Don’t order again.*£0\.85 of personal credit used.*£1\.15 still due/,
		);
		assert.doesNotMatch(
			JSON.stringify(view),
			/Place order|Review order|You approved £13. Feedr reported £13/,
		);
	}
	const email = decodeURIComponent(JSON.stringify(receipt?.args.view));
	assert.match(
		email,
		/mailto:.*2026-12-23.*TEST123.*£13.*£0\.85.*£1\.15.*Chicken bowl.*Rice.*Contact Feedr/s,
	);
});

test("when the plan fails to load after checkout, Slack still shows the confirmed bowl, the amount due, and Contact Feedr", async (testContext) => {
	const server = await openCheckout(
		testContext,
		feedrAccountResponse(accountBeforePurchase),
		...receiptResponses({
			...wednesdayReceipt,
			subsidyCreditsUsed: 12,
			total: 1,
		}),
		new Response(null, { status: 503 }),
	);
	await server.postSignedRequest(server.submission);
	await testContext.waitFor(() => assert.equal(server.slackApiCalls.length, 2));
	const [home, receipt] = server.slackApiCalls;
	assert.match(
		JSON.stringify(home?.args.view),
		/Couldn’t load your lunch plan/,
	);
	assert.match(
		JSON.stringify(receipt?.args.view),
		/Ordered on Feedr.*£1 still due.*Chicken bowl.*£13.*Contact Feedr/,
	);
	assert.doesNotMatch(
		JSON.stringify(receipt?.args.view),
		/Place order|Review order|Full menu/,
	);
	assert(receipt?.args.view.type === "modal");
	const nutrition = await server.openLunchNutrition(receipt.args.view);
	assert.match(JSON.stringify(nutrition), /Chicken bowl.*410 kcal.*Rice/);
	assert.equal(nutrition.submit, undefined);
});

test("when Feedr confirms Wednesday’s bowl without the final price, Slack shows the food as ordered and never offers a second order", async (testContext) => {
	const server = await openCheckout(
		testContext,
		feedrAccountResponse(accountBeforePurchase),
		...receiptResponses({ ...wednesdayReceipt, total: null }),
		feedrAccountResponse(accountAfterPurchase),
	);
	await server.postSignedRequest(server.submission);
	await testContext.waitFor(() => assert.equal(server.slackApiCalls.length, 2));
	const [home, receipt] = server.slackApiCalls;
	for (const view of [home?.args.view, receipt?.args.view]) {
		assert.match(
			JSON.stringify(view),
			/Ordered on Feedr.*Waiting for the final amount/,
		);
		assert.doesNotMatch(
			JSON.stringify(view),
			/Place order|Review order|£13 total/,
		);
	}
	assert(receipt?.args.view.type === "modal");
	assert.match(
		JSON.stringify(receipt.args.view),
		/Chicken bowl.*Rice.*Contact Feedr/,
	);
	const nutrition = await server.openLunchNutrition(receipt.args.view);
	assert.match(JSON.stringify(nutrition), /Chicken bowl.*410 kcal.*Rice/);
	assert.equal(nutrition.submit, undefined);
});

test("a Slack submission from another member cannot order the reviewed lunch or see its contents", async (testContext) => {
	const server = await openCheckout(testContext);
	await server.postSignedRequest({
		...server.submission,
		user: { id: "U2", name: "Sam" },
	});
	await server.stopServer();
	assert.equal(server.feedrRequests.length, 0);
	assert.doesNotMatch(
		JSON.stringify(server.slackApiCalls),
		/Chicken bowl|Alex Morgan/,
	);
});

test("when Wednesday’s bowl rises to £14, Slack shows a new review and only that review can order the bowl", async (testContext) => {
	const updatedMenu = structuredClone(exampleKitchen);
	const bowl = updatedMenu.main.items[0];
	assert(bowl);
	bowl.liveVariation.priceCustomerFacing = 1400;
	const updatedAccount = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-23", updatedMenu)],
	};
	const server = await openCheckout(
		testContext,
		feedrAccountResponse(updatedAccount),
		feedrAccountResponse(updatedAccount),
	);
	await server.postSignedRequest(server.submission);
	await server.stopServer();
	const dialog = server.slackApiCalls.at(-1)?.args.view;
	assert(dialog?.type === "modal");
	assert.notEqual(dialog.external_id, server.submission.view.external_id);
	assert.match(
		JSON.stringify(dialog),
		/Wednesday now costs £14.*Review the new price/,
	);
	assert.equal(dialog.submit?.text, "Place order");
	assert.equal(server.feedrRequests.length, 2);
	for (const request of server.feedrRequests)
		assert.doesNotMatch(await request.text(), /mutation /);
});

function testBlockedCheckout(
	change: string,
	responses: Response[],
	expectedMessage: RegExp,
) {
	test(`when ${change} during review, Slack explains why fuelr didn’t send Wednesday’s order`, async (testContext) => {
		const server = await openCheckout(testContext, ...responses);
		await server.postSignedRequest(server.submission);
		await server.stopServer();
		const result = server.slackApiCalls.at(-1)?.args.view;
		assert(result?.type === "modal" && !result.submit);
		assert.match(JSON.stringify(result), expectedMessage);
		for (const request of server.feedrRequests)
			assert.doesNotMatch(await request.text(), /mutation /);
	});
}

function confirmationAndRefreshResponses(account: FeedrAccountData) {
	return [feedrAccountResponse(account), feedrAccountResponse(account)];
}

function wednesdayCheckoutResponses(
	changes: Partial<NonNullable<FeedrLunchCalendar[number]["lunch"]>>,
) {
	return confirmationAndRefreshResponses({
		...accountBeforePurchase,
		upcomingCcMenus: [
			{ ...lunchToOrder, lunch: { ...lunchToOrder.lunch, ...changes } },
		],
	});
}

testBlockedCheckout(
	"the user orders directly on Feedr",
	confirmationAndRefreshResponses(accountAfterPurchase),
	/Ordered on Feedr.*Chicken bowl.*£13 total.*£5 credit left/,
);

testBlockedCheckout(
	"the order deadline passes",
	wednesdayCheckoutResponses({
		timeslots: lunchToOrder.lunch.timeslots.map((delivery) => ({
			...delivery,
			ordersCloseTime: planLoadedAt.toISOString(),
		})),
	}),
	/Ordering ended\. No order placed/,
);

testBlockedCheckout(
	"employer credit drops to £12",
	wednesdayCheckoutResponses({ availableSubsidy: 12 }),
	/Order not placed.*full £13.*£12 left.*Open Feedr/,
);

testBlockedCheckout(
	"Feedr omits the remaining credit",
	wednesdayCheckoutResponses({ availableSubsidy: null }),
	/Order not placed.*remaining credit is unavailable.*Open Feedr/,
);

const menuWithoutRicePrice = kitchenMenu();
menuWithoutRicePrice.rice.price = null;
testBlockedCheckout(
	"Feedr omits the price of Rice",
	wednesdayCheckoutResponses({
		timeslots: lunchOnDate("2026-12-23", menuWithoutRicePrice.kitchen).lunch
			.timeslots,
	}),
	/Order not placed.*couldn’t confirm the price.*Open Feedr/,
);

testBlockedCheckout(
	"Feedr asks for payment",
	[
		new Response(null, { status: 402 }),
		feedrAccountResponse(accountBeforePurchase),
	],
	/Order not placed.*Feedr is asking you to pay.*Open Feedr/,
);

testBlockedCheckout(
	"the Feedr sign-in expires",
	[
		new Response(null, { status: 401 }),
		Response.json({ __type: "NotAuthorizedException" }, { status: 400 }),
	],
	/Order not sent.*Open Home to check your Feedr connection/,
);

test("after Slack closes and fuelr restarts, Home shows the order Feedr accepted without a second purchase", async (testContext) => {
	const server = await openCheckout(
		testContext,
		feedrAccountResponse(accountBeforePurchase),
		purchaseStarted(),
		orderProgress("in progress"),
		feedrAccountResponse(accountBeforePurchase),
		orderProgress("success", "/order/confirmation/cc?transactionId=TEST123"),
		receiptResponse(wednesdayReceipt),
		feedrAccountResponse(accountAfterPurchase),
	);
	await server.postSignedRequest(server.submission);
	await server.stopServer();
	const firstHome = server.slackApiCalls.find(
		(call) => call.method === "views.publish",
	);
	assert.match(
		JSON.stringify(firstHome?.args.view),
		/Checking Wednesday’s order on Feedr. Don’t order again/,
	);
	assert.doesNotMatch(
		JSON.stringify(firstHome?.args.view),
		/Review order|Place order/,
	);
	const dialog = server.slackApiCalls.find(
		(call) => call.method === "views.update",
	);
	assert.match(
		JSON.stringify(dialog?.args.view),
		/Chicken bowl.*Waiting for Feedr.*CC Orders.*mailto:.*Contact Feedr.*Full menu/,
	);
	await using database = await openDatabase(server.databaseUrl);
	await database
		.updateTable("review_part")
		.set({ next_feedr_purchase_status_check_at: sql<Date>`current_timestamp` })
		.where("review_id", "=", server.submission.view.external_id)
		.execute();
	server.slackApiCalls.length = 0;
	await server.restartServer();
	await testContext.waitFor(() => assert.equal(server.slackApiCalls.length, 1));
	const home = server.slackApiCalls[0];
	assert(
		home?.method === "views.publish" &&
			"user_id" in home.args &&
			home.args.user_id === "U1",
	);
	assert.match(
		JSON.stringify(home.args.view),
		/Ordered on Feedr.*Chicken bowl.*View order/,
	);
	const requests = await Promise.all(
		server.feedrRequests.map((request) => request.text()),
	);
	assert.equal(requests.filter((body) => body.includes("mutation ")).length, 1);
});

test("closing the Slack dialog while the review loads discards the review and keeps the draft", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountBeforePurchase),
			feedrAccountResponse(accountBeforePurchase),
		],
	});
	const home = await server.connectMember("U1");
	server.rejectNextViewUpdate("not_found");
	const { dialog } = await server.openLunchDialog(home, "Review order");
	assert(dialog.external_id);
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("review_part").selectAll().execute(),
		[],
	);
	const saved = await database
		.selectFrom("lunch")
		.select("draft_order")
		.executeTakeFirstOrThrow();
	assert.equal(saved.draft_order?.items[0]?.name, "Chicken bowl");
});

test("if Slack rejects one order review, fuelr explains what happened and keeps the draft and the other device’s review", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountBeforePurchase),
			feedrAccountResponse(accountBeforePurchase),
			feedrAccountResponse(accountBeforePurchase),
		],
	});
	const home = await server.connectMember("U1");
	const phone = await server.openLunchDialog(home, "Review order");
	server.rejectNextViewUpdate("invalid_arguments");
	await server.postSignedRequest(homeButtonClick(home, "Review order"));
	await server.stopServer();
	assert.match(readLog(), /invalid_arguments/);
	const message = server.slackApiCalls.at(-1)?.args.view;
	assert(message?.type === "modal");
	assert.match(
		JSON.stringify(message),
		/Slack couldn’t display this order review.*Home/,
	);
	assert.equal(message.submit, undefined);
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("review_part").select("review_id").execute(),
		[{ review_id: phone.dialog.external_id }],
	);
	const lunch = await database
		.selectFrom("lunch")
		.select("draft_order")
		.executeTakeFirstOrThrow();
	assert.equal(lunch.draft_order?.items[0]?.name, "Chicken bowl");
});

test("another Slack member cannot open nutrition from someone else’s lunch review", async (testContext) => {
	const server = await openCheckout(testContext);
	const click = dialogButtonClick(server.review, "Nutrition for this lunch");
	const denied = await server.nextDialog(
		{ ...click, user: { ...click.user, id: "U2" } },
		"views.push",
	);
	assert.equal(denied.title.text, "Nutrition for this lunch");
	assert.match(JSON.stringify(denied), /connection has changed/);
	assert.doesNotMatch(JSON.stringify(denied), /Chicken bowl|kcal/);
	assert.equal(server.feedrRequests.length, 0);
});

for (const screen of ["menu", "item", "nutrition"] as const) {
	const screenName = {
		menu: "Full menu",
		item: "Item details",
		nutrition: "Nutrition for this lunch",
	}[screen];
	test(`closing the whole dialog from ${screenName} discards only that review, even after fuelr restarts`, async (testContext) => {
		testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
		const server = await startTestServer(testContext, {
			feedrResponses: [
				...feedrSignInResponses(accountBeforePurchase),
				feedrAccountResponse(accountBeforePurchase),
				feedrAccountResponse(accountBeforePurchase),
				feedrMenuResponse(menuDelivery),
			],
		});
		const home = await server.connectMember("U1");
		const phoneReview = await server.openLunchDialog(home, "Review order");
		const laptopReview = await server.openLunchDialog(home, "Review order");
		const menu =
			screen === "nutrition"
				? await server.openLunchNutrition(laptopReview.dialog)
				: await server.openMenu(laptopReview.dialog);
		const visibleDialog =
			screen !== "item"
				? menu
				: await server.nextDialog(
						dialogButtonClick(menu, "Details for Chicken bowl"),
						"views.push",
					);
		await server.restartServer();
		const closeDialog = lunchDialogClosedPayload(
			visibleDialog,
			screen,
			"close",
		);
		assert.equal((await server.postSignedRequest(closeDialog)).status, 200);
		await server.stopServer();
		await using database = await openDatabase(server.databaseUrl);
		assert.deepEqual(
			await database.selectFrom("review_part").select("review_id").execute(),
			[{ review_id: phoneReview.dialog.external_id }],
		);
	});
}

test("Review order and Full menu show No topping without reporting missing nutrition for the plain bowl", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { kitchen, bowl, extras } = kitchenMenu();
	extras.name = "Choose your topping";
	extras.minQty = 1;
	extras.items.push({
		_id: "plain",
		price: 0,
		item: {
			_id: "no-topping",
			name: "No topping",
			isActive: true,
			allergens: ["none"],
			dietaries: [],
		},
	});
	bowl.liveMenuItem.options = [extras];
	const account = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-23", kitchen)],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(account),
			feedrAccountResponse(account),
			feedrMenuResponse({ ...menuDelivery, vendorMenus: [kitchen] }),
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(home, "Review order");
	assert.match(JSON.stringify(dialog), /Chicken bowl.*No topping.*£13/);
	const nutrition = await server.openLunchNutrition(dialog);
	assert.match(
		JSON.stringify(nutrition),
		/No topping.*£0.*Lunch total · £13.*410 kcal · 30 g protein · 32 g carbs · 18 g fat/,
	);
	assert.doesNotMatch(
		JSON.stringify(nutrition),
		/unavailable|already include|count the same food twice/i,
	);
	await server.postSignedRequest(
		lunchDialogClosedPayload(nutrition, "nutrition", "back"),
	);
	const menu = await server.openMenu(dialog);
	const mains = await server.nextDialog(
		dialogButtonClick(menu, "Show nutrition"),
		"views.update",
	);
	const details = await server.nextDialog(
		dialogButtonClick(mains, "Details for Chicken bowl"),
		"views.push",
	);
	assert.match(
		JSON.stringify(details),
		/Extra chicken.*Nutrition unavailable.*No topping/,
	);
	assert.doesNotMatch(
		JSON.stringify(details),
		/No topping.*Nutrition unavailable/,
	);
});

test("sign-in saves the £13 bowl with Rice, and a menu reorder after a restart keeps Rice in the review", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const kitchen = structuredClone(exampleKitchen);
	const bases = kitchen.main.items[0]?.liveMenuItem.options?.[0];
	assert(bases);
	bases.items.reverse();
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(accountBeforePurchase),
			feedrAccountResponse({
				...alexFeedrUser,
				upcomingCcMenus: [
					{
						...wednesdayMenu,
						lunch: {
							...wednesdayMenu.lunch,
							timeslots: [lunchDelivery(kitchen)],
						},
					},
				],
			}),
			feedrMenuResponse(menuDelivery),
		],
	});
	const home = await server.connectMember("U1");
	assert.equal(server.feedrRequests.length, 2);
	assert.match(
		JSON.stringify(home),
		/Wed 23 Dec.*Draft order.*Chicken bowl.*with Rice.*Example Kitchen · £13.*Order by 10:00.*Review order/,
	);
	assert.doesNotMatch(JSON.stringify(home), /Extra chicken|Peas|Water|Greens/);
	const deadline = {
		elements: [{ type: "plain_text", text: "Order by 10:00" }],
	};
	assert.partialDeepStrictEqual(home.blocks, [
		{
			type: "layout",
			rows: [{ items: [{ block: { child_blocks: [deadline] } }] }],
			fallback: [deadline],
		},
	]);
	await using database = await openDatabase(server.databaseUrl);
	const saved = await database
		.selectFrom("lunch")
		.selectAll()
		.executeTakeFirstOrThrow();
	assert.equal(saved.last_verified_feedr_order, null);
	assert.partialDeepStrictEqual(saved.draft_order, {
		vendorId: "kitchen",
		deliveryStart: "12:30:00",
		deliveryEnd: "13:00:00",
		items: [
			{
				feedrOfferId: "Chicken bowl",
				feedrItemId: "bowl",
				name: "Chicken bowl",
				quantity: 1,
				unitPricePence: 1300,
				options: [
					{
						feedrGroupId: "base",
						feedrOptionId: "rice",
						feedrItemId: "rice-item",
						name: "Rice",
						unitPricePence: 0,
					},
				],
			},
		],
	});
	assert.doesNotMatch(
		JSON.stringify(saved),
		/allergens|dietaries|quantityRemaining|Park Deli|Greens/,
	);

	await server.restartServer();
	const { dialog } = await server.openLunchDialog(home, "Review order");
	assert.match(
		JSON.stringify(dialog),
		/Review order.*12:30–13:00.*Example Kitchen.*1 × Chicken bowl.*with Rice.*£13.*£5 of £18 credit left/,
	);
	assert.doesNotMatch(JSON.stringify(dialog), /Greens/);
	assert.doesNotMatch(JSON.stringify(dialog.blocks), /protein|kcal/);
	const nutrition = await server.openLunchNutrition(dialog);
	assert.match(
		JSON.stringify(nutrition),
		/Nutrition for this lunch.*Chicken bowl.*410 kcal.*Rice.*Nutrition unavailable/,
	);
	assert.equal(nutrition.close?.text, "Back to lunch");
	assert.equal(nutrition.submit, undefined);
	const backFromNutrition = lunchDialogClosedPayload(
		nutrition,
		"nutrition",
		"back",
	);
	assert.equal((await server.postSignedRequest(backFromNutrition)).status, 200);
	assert.equal(dialog.submit?.text, "Place order");
	assert(
		dialog.notify_on_close &&
			dialog.callback_id &&
			dialog.external_id &&
			dialog.private_metadata,
	);
	const openReviews = database.selectFrom("review_part").selectAll();
	const review = await openReviews.executeTakeFirstOrThrow();
	assert.equal(review.review_id, dialog.external_id);
	assert.equal(review.confirmed_at, null);
	assert.deepEqual(review.review_snapshot, {
		draft: saved.draft_order,
		office: "London office",
		feedrMenuDate: "2026-12-23T00:00:00Z",
	});
	const fullMenu = await server.openMenu(dialog);
	assert.match(JSON.stringify(fullMenu), /Chicken bowl.*Lentil salad/);
	const itemDetails = await server.nextDialog(
		dialogButtonClick(fullMenu, "Details for Chicken bowl"),
		"views.push",
	);
	const backToMenu = lunchDialogClosedPayload(itemDetails, "item", "back");
	assert.equal((await server.postSignedRequest(backToMenu)).status, 200);
	const drinks = await server.nextDialog(
		dialogButtonClick(fullMenu, "Drinks (2)"),
		"views.update",
	);
	assert.match(JSON.stringify(drinks), /Orange juice/);
	const backToLunch = lunchDialogClosedPayload(drinks, "menu", "back");
	assert.equal((await server.postSignedRequest(backToLunch)).status, 200);
	await server.restartServer();
	assert.deepEqual(await openReviews.execute(), [review]);
	const closeReview = lunchDialogClosedPayload(dialog, "review", "close");
	assert.equal((await server.postSignedRequest(closeReview)).status, 200);
	await testContext.waitFor(async () =>
		assert.deepEqual(await openReviews.execute(), []),
	);
	assert.deepEqual(
		await database.selectFrom("lunch").selectAll().executeTakeFirst(),
		saved,
	);
	assert.equal(server.feedrRequests.length, 4);
});

test("adding or removing a restriction on Feedr changes the next draft, even after Kosher rules out every main", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(accountWithMains),
			feedrAccountResponse({
				...accountWithMains,
				allergens: { ...alexFeedrUser.allergens, sesame: true },
			}),
			feedrAccountResponse(accountWithMains),
			feedrAccountResponse({
				...accountWithMains,
				dietaryPreferences: {
					...alexFeedrUser.dietaryPreferences,
					kosher: true,
				},
			}),
			feedrAccountResponse(accountWithMains),
		],
	});
	const home = await server.connectMember("U1");
	const withoutRice = await server.nextHome(
		"U1",
		homeButtonClick(home, "Refresh plan"),
	);
	assert.match(JSON.stringify(withoutRice), /Chicken bowl.*with Greens/);
	assert.doesNotMatch(JSON.stringify(withoutRice), /Rice/);
	const withoutSesameRestriction = await server.openHome("U1");
	assert.match(
		JSON.stringify(withoutSesameRestriction),
		/Chicken bowl.*with Rice/,
	);
	const kosher = await server.openHome("U1");
	assert.match(
		JSON.stringify(kosher),
		/1 day to review.*⚠️ No lunch planned.*No available main is labelled Kosher.*Order by 10:00.*View details/,
	);
	assert.doesNotMatch(
		JSON.stringify(kosher),
		/Review order|Chicken bowl|Cancelled/,
	);
	await using database = await openDatabase(server.databaseUrl);
	const lunches = database.selectFrom("lunch").select("draft_order");
	assert.deepEqual(await lunches.execute(), []);
	const restored = await server.nextHome(
		"U1",
		homeButtonClick(kosher, "Refresh plan"),
	);
	assert.match(
		JSON.stringify(restored),
		/Chicken bowl.*with Rice.*Review order/,
	);
	assert.equal(
		(await lunches.executeTakeFirstOrThrow()).draft_order?.items[0]?.name,
		"Chicken bowl",
	);
	assert.equal(server.feedrRequests.length, 6);
});

test("when the deadline passes, opening the old draft shows that ordering ended and clears the draft without reporting a cancellation", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-23T09:59:00Z"),
	});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(accountWithMains),
			feedrAccountResponse(accountWithMains),
		],
	});
	const draft = await server.connectMember("U1");
	testContext.mock.timers.tick(60_000);
	const { dialog, home } = await server.openLunchDialog(draft, "Review order");
	assert.match(JSON.stringify(home), /Ordering ended/);
	assert.match(
		JSON.stringify(dialog),
		/Ordering for Wednesday.*has ended.*no order on Feedr/,
	);
	for (const view of [home, dialog]) {
		assert.doesNotMatch(
			JSON.stringify(view),
			/Review order|Cancelled|Chicken bowl/,
		);
	}
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("lunch").selectAll().execute(),
		[],
	);
});

test("after a profile change, fuelr updates Thursday’s draft and keeps Wednesday’s until it can check Wednesday’s vendor", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const twoLunches = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchWithMains,
			lunchOnDate("2026-12-24", exampleKitchen),
		],
	} satisfies FeedrAccountData;
	const failedMainsPath = [
		"me",
		"upcomingCcMenus",
		0,
		"lunch",
		"timeslots",
		0,
		"vendorMenus",
		0,
		"main",
	];
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse({
				...twoLunches,
				allergens: { ...alexFeedrUser.allergens, sesame: true },
			}),
			Response.json({
				data: { me: twoLunches },
				errors: [{ path: failedMainsPath }],
			}),
			feedrAccountResponse({ ...twoLunches, ccOrders: undefined }),
			feedrAccountResponse(twoLunches),
		],
	});
	await server.connectMember("U1");
	await using database = await openDatabase(server.databaseUrl);
	async function savedBases() {
		const lunches = await database
			.selectFrom("lunch")
			.select("draft_order")
			.orderBy("delivery_date")
			.execute();
		return lunches.map(
			({ draft_order }) => draft_order?.items[0]?.options?.[0]?.name,
		);
	}
	assert.deepEqual(await savedBases(), ["Greens", "Greens"]);
	const failedMenu = await server.openHome("U1");
	assert.match(
		JSON.stringify(failedMenu),
		/1 day to review.*Wed 23 Dec.*Couldn’t check lunch.*Only Park Deli’s menu loaded.*Thu 24 Dec.*with Rice/,
	);
	assert.doesNotMatch(
		JSON.stringify(failedMenu),
		/with Greens|Chicken wrap|Cancelled|No lunch planned/,
	);
	assert.deepEqual(await savedBases(), ["Greens", "Rice"]);
	const missingOrders = await server.openHome("U1");
	assert.doesNotMatch(JSON.stringify(missingOrders), /Review order|Cancelled/);
	assert.deepEqual(await savedBases(), ["Greens", "Rice"]);
	await server.openHome("U1");
	assert.deepEqual(await savedBases(), ["Rice", "Rice"]);
});

test("if the user orders on Feedr before opening a draft, Slack shows the order and keeps the day paused after a website cancellation", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(accountWithMains),
			feedrAccountResponse({
				...accountWithMains,
				ccOrders: wednesdayOrders(orderedWater),
			}),
			feedrAccountResponse(accountWithMains),
			feedrAccountResponse(accountWithMains),
		],
	});
	const draft = await server.connectMember("U1");
	const { dialog, home } = await server.openLunchDialog(draft, "Review order");
	for (const view of [dialog, home]) {
		assert.match(JSON.stringify(view), /Ordered on Feedr.*Water/);
		assert.doesNotMatch(JSON.stringify(view), /Review order|Chicken bowl/);
	}
	await using database = await openDatabase(server.databaseUrl);
	const lunch = database.selectFrom("lunch").selectAll();
	assert.equal((await lunch.executeTakeFirstOrThrow()).draft_order, null);
	await server.openHome("U1");
	await server.restartServer();
	const cancelled = await server.openHome("U1");
	assert.match(JSON.stringify(cancelled), /Cancelled on Feedr/);
	assert.doesNotMatch(JSON.stringify(cancelled), /Review order/);
	assert.deepEqual(
		(await lunch.executeTakeFirstOrThrow()).last_verified_feedr_order,
		{ status: "cancelled" },
	);
});

test("Settings shows the latest allergies and dietary preferences even when Feedr can’t load the lunch plan", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse({
				...alexFeedrUser,
				upcomingCcMenus: undefined,
				ccOrders: undefined,
			}),
			feedrAccountResponse({
				...alexFeedrUser,
				allergens: { ...alexFeedrUser.allergens, nuts: true, peanuts: true },
				dietaryPreferences: {
					...alexFeedrUser.dietaryPreferences,
					halal: true,
					noRefinedSugar: true,
				},
			}),
			feedrAccountResponse(),
			feedrAccountResponse({
				...samFeedrUser,
				allergens: { ...samFeedrUser.allergens, milk: true },
			}),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /Couldn’t load your lunch plan/);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	const openProfile = () => server.openFeedrProfile(settings);
	assert.match(
		await openProfile(),
		/Allergies.*Tree nuts and Peanuts.*Dietary preferences.*Halal and No added refined sugar/,
	);
	assert.match(
		await openProfile(),
		/Allergies.*None.*Dietary preferences.*None/,
	);
	const anotherAccount = await openProfile();
	assert.match(anotherAccount, /Couldn’t load your Feedr profile/);
	assert.doesNotMatch(anotherAccount, /Milk|Peanuts/);
	assert.doesNotMatch(readLog(), /Peanuts|Tree nuts|Milk|Halal|Sam Patel/);
	assert.equal(server.feedrRequests.length, 5);
	for (const request of server.feedrRequests.slice(2)) {
		const requestBody = await request.text();
		assert.match(
			requestBody,
			/"query":"query .*allergens.*dietaryPreferences.*noRefinedSugar: refinedSugar/,
		);
		assert.doesNotMatch(requestBody, /ccMenu|CcMenus|ccOrders|mutation/);
	}
});

test("when Feedr cannot confirm allergies, Settings keeps the dietary preferences and the placed order shows a warning until Feedr confirms no allergies", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const account = {
		...alexFeedrUser,
		dietaryPreferences: { ...alexFeedrUser.dietaryPreferences, halal: true },
		upcomingCcMenus: [wednesdayMenu],
		ccOrders: wednesdayOrders(orderedWater),
	} satisfies FeedrAccountData;
	function unverifiedAllergies() {
		return Response.json({
			data: { me: account },
			errors: [{ message: "Allergies unavailable", path: ["me", "allergens"] }],
		});
	}
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(account),
			unverifiedAllergies(),
			unverifiedAllergies(),
			unverifiedAllergies(),
			feedrAccountResponse(account),
		],
	});
	await server.connectMember("U1");
	const warning = await server.openHome("U1");
	assert.match(
		JSON.stringify(warning),
		/Ordered on Feedr.*Check your order.*couldn’t check your allergies/,
	);
	const { dialog } = await server.openLunchDialog(warning, "View order");
	assert.match(
		JSON.stringify(dialog),
		/couldn’t check your allergies on Feedr.*Try again.*Water/,
	);

	const settings = await server.nextHome(
		"U1",
		homeButtonClick(warning, "Settings"),
	);
	assert.match(
		await server.openFeedrProfile(settings),
		/Allergies.*Unavailable.*Dietary preferences.*Halal.*couldn’t check your allergies/,
	);

	const verified = JSON.stringify(await server.openHome("U1"));
	assert.match(verified, /All ordered.*Water/);
	assert.doesNotMatch(
		verified,
		/Check your order|couldn’t check your allergies/,
	);
});

test("if Feedr sign-in expires while the user opens their profile, Slack closes access to the profile and offers reconnection on Home", async (testContext) => {
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			new Response(null, { status: 401 }),
			Response.json({ __type: "NotAuthorizedException" }, { status: 400 }),
		],
	});
	const home = await server.connectMember("U1");
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	const nextCall = server.slackApiCalls.length;
	await server.postSignedRequest(homeButtonClick(settings, "Feedr profile"));
	await testContext.waitFor(() => assert(server.slackApiCalls[nextCall + 2]));
	const reconnect = server.slackApiCalls[nextCall + 1]?.args.view;
	assert(reconnect?.type === "home");
	homeButton(reconnect, "Reconnect Feedr");
	const profile = server.slackApiCalls[nextCall + 2]?.args.view;
	assert(profile?.type === "modal");
	assert.match(
		JSON.stringify(profile),
		/Feedr connection changed.*return to Home/,
	);
	assert.doesNotMatch(JSON.stringify(profile), /Allergies|Dietary preferences/);
});

test("after the deadline, Home flags the ordered Rice until the user removes the Sesame allergy or changes the order on Feedr", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-23T10:05:00Z"),
	});
	const originalOrder = {
		...alexFeedrUser,
		upcomingCcMenus: [wednesdayMenu],
		ccOrders: wednesdayOrders(orderedChickenBowl),
	} satisfies FeedrAccountData;
	const sesameAllergy = {
		...originalOrder,
		allergens: { ...alexFeedrUser.allergens, sesame: true },
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(originalOrder),
			feedrAccountResponse({
				...sesameAllergy,
				allergens: { ...sesameAllergy.allergens, milk: true },
			}),
			feedrAccountResponse(sesameAllergy),
			feedrAccountResponse({ ...sesameAllergy, ccOrders: undefined }),
			feedrAccountResponse(originalOrder),
			feedrAccountResponse(sesameAllergy),
			feedrAccountResponse({
				...sesameAllergy,
				ccOrders: wednesdayOrders(orderedWater),
			}),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /All ordered/);
	const warning = await server.nextHome(
		"U1",
		homeButtonClick(home, "Refresh plan"),
	);
	assert.match(
		JSON.stringify(warning),
		/1 day to review.*Ordered on Feedr.*⚠️ Check your order.*vendor lists at least one of your allergens/,
	);
	assert.doesNotMatch(JSON.stringify(warning), /sesame|milk|All ordered/i);
	const { dialog, home: afterReview } = await server.openLunchDialog(
		warning,
		"View order",
	);
	assert.match(
		JSON.stringify(dialog),
		/The vendor lists sesame in the Rice you ordered for Wednesday.*hasn’t changed your order.*£15 total/,
	);
	assert.match(JSON.stringify(afterReview), /⚠️ Check your order/);
	await using database = await openDatabase(server.databaseUrl);
	const savedOrder = await database
		.selectFrom("lunch")
		.select("last_verified_feedr_order")
		.executeTakeFirstOrThrow();
	assert.doesNotMatch(
		JSON.stringify(savedOrder),
		/profile|foodWarnings|allergies|dietaryPreferences/i,
	);
	await server.restartServer();
	const lastKnown = await server.openLunchDialog(afterReview, "View order");
	assert.match(JSON.stringify(lastKnown.home), /Check your last known order/);
	assert.doesNotMatch(JSON.stringify(lastKnown.home), /Rice|sesame|£15 total/i);
	assert.match(
		JSON.stringify(lastKnown.dialog),
		/last known order.*lists sesame in the Rice.*couldn’t verify your order/,
	);
	assert.doesNotMatch(JSON.stringify(await server.openHome("U1")), /⚠️/);
	assert.match(
		JSON.stringify(await server.openHome("U1")),
		/⚠️ Check your order/,
	);
	const changedOrder = await server.openHome("U1");
	assert.match(JSON.stringify(changedOrder), /Water/);
	assert.doesNotMatch(JSON.stringify(changedOrder), /⚠️/);
	for (const request of server.feedrRequests.slice(1))
		assert.match(await request.text(), /"query":"query /);
});

test("a Slack member can compare both vendors’ £1 Waters and the bowl’s options without changing the order or rereading the menu", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [wednesdayMenu],
		ccOrders: wednesdayOrders(orderedChickenBowl),
	};
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
			feedrMenuResponse(menuDelivery),
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(home, "View order");
	await using database = await openDatabase(server.databaseUrl);
	const savedLunch = () =>
		database.selectFrom("lunch").selectAll().executeTakeFirstOrThrow();
	const originalLunch = await savedLunch();
	const mains = await server.openMenu(dialog);
	assert.match(
		JSON.stringify(mains),
		/Wed 23 Dec.*Example Kitchen · 12:30–13:00.*Chicken bowl · £13/,
	);
	assert.equal(mains.close?.text, "Back to lunch");
	assert.equal(mains.submit, undefined);
	const bowl = await server.nextDialog(
		dialogButtonClick(mains, "Details for Chicken bowl"),
		"views.push",
	);
	assert.equal(bowl.close?.text, "Back to menu");
	const description = JSON.stringify(bowl);
	assert.match(
		description,
		/Grilled chicken.*Soybeans.*Base · Choose 1.*Rice.*Included.*Sesame.*Greens.*Included/,
	);
	assert.match(
		description,
		/Extras · Optional.*Extra chicken.*\+£2.*Cheese.*\+£1.*Milk.*Ingredients.*Chicken and soy sauce/,
	);
	const drinks = await server.nextDialog(
		dialogButtonClick(mains, "Drinks (2)"),
		"views.update",
	);
	assert.match(JSON.stringify(drinks), /Orange juice · £2.*Water · £1/);
	const deliDrinks = await server.nextDialog(
		selectDialogOption(drinks, "Park Deli"),
		"views.update",
	);
	assert.match(JSON.stringify(deliDrinks), /Water · £1/);
	assert.doesNotMatch(JSON.stringify(deliDrinks), /Orange juice|Chicken bowl/);
	const water = await server.nextDialog(
		dialogButtonClick(deliDrinks, "Details for Water"),
		"views.push",
	);
	assert.match(JSON.stringify(water), /Park Deli · 12:30–13:00.*Water · £1/);
	assert.equal(server.feedrRequests.length, 4);
	assert.deepEqual(await savedLunch(), originalLunch);
});

const wednesdayLunchAccount = {
	...alexFeedrUser,
	upcomingCcMenus: [wednesdayMenu],
} satisfies FeedrAccountData;

test("View order counts two portions of an estimated extra and keeps the published calories for both bowls", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const extra = orderedChickenBowl.options.items[1];
	assert(extra);
	const bowls = {
		...orderedChickenBowl,
		qty: 2,
		price: 30,
		liveMenuItem: {
			coreLiveItem: {
				_id: "bowl",
				macros_kcal: 410,
				options: [
					{
						name: "Extras",
						minQty: 0,
						items: [
							{ price: 200, item: { _id: "chicken-item", name: extra.name } },
						],
					},
				],
			},
		},
		options: { items: [{ ...extra, qty: 2 }] },
	} satisfies FeedrOrderItem;
	const user = {
		...wednesdayLunchAccount,
		ccOrders: wednesdayOrders(bowls),
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [...feedrSignInResponses(user), feedrAccountResponse(user)],
		openAIResponses: [
			nutritionResponse([
				{ index: 0, calories: null, protein: 30, carbs: 32, fat: 18 },
				{ index: 1, calories: 100, protein: 16, carbs: 0, fat: 4 },
			]),
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(home, "View order");
	const nutrition = await server.openLunchNutrition(dialog);
	assert.match(
		JSON.stringify(nutrition.blocks),
		/2 × Chicken bowl.*820 kcal · ~60 g protein.*2 × Extra chicken.*~200 kcal · ~32 g protein.*~1,020 kcal · ~92 g protein/,
	);
	assert.equal(server.openAIRequests.length, 1);
});

test("View order keeps the latest nutrition figures for two juices after a restart, without copying them to a replacement order", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const juices = {
		...orderedWater,
		name: "Orange juice",
		qty: 2,
		price: 4,
		liveMenuItem: {
			coreLiveItem: {
				_id: "juice",
				macros_kcal: 88,
				macros_protein: 1,
				macros_carbs: 21,
				macros_fat: 1,
			},
		},
	} satisfies FeedrOrderItem;
	const accountWithOrder = (order: FeedrOrderItem) => ({
		...wednesdayLunchAccount,
		ccOrders: wednesdayOrders(order),
	});
	const removedFromMenu = { ...juices, liveMenuItem: null };
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountWithOrder(juices)),
			feedrAccountResponse(
				accountWithOrder({
					...juices,
					liveMenuItem: { coreLiveItem: { _id: "juice", macros_fat: 0 } },
				}),
			),
			feedrAccountResponse(accountWithOrder(removedFromMenu)),
			feedrAccountResponse(accountWithOrder({ ...removedFromMenu, id: 103 })),
		],
	});
	const home = await server.connectMember("U1");
	const updated = await server.openLunchDialog(home, "View order");
	const juiceFigures =
		/Nutrition for this lunch.*2 × Orange juice.*£4.*176 kcal · 2 g protein · 42 g carbs · 0 g fat/;
	assert.doesNotMatch(JSON.stringify(updated.dialog), /kcal/);
	assert.match(
		JSON.stringify(await server.openLunchNutrition(updated.dialog)),
		juiceFigures,
	);
	await server.restartServer();
	const expired = await server.openLunchNutrition(updated.dialog);
	assert.equal(expired.title.text, "Nutrition for this lunch");
	assert.match(JSON.stringify(expired), /expired.*reopen the lunch/);
	assert.doesNotMatch(JSON.stringify(expired), /Orange juice|kcal/);
	const afterRestart = await server.openLunchDialog(updated.home, "View order");
	assert.match(
		JSON.stringify(await server.openLunchNutrition(afterRestart.dialog)),
		juiceFigures,
	);
	const replacement = await server.openLunchDialog(
		afterRestart.home,
		"View order",
	);
	const replacementNutrition = await server.openLunchNutrition(
		replacement.dialog,
	);
	assert.match(
		JSON.stringify(replacementNutrition),
		/2 × Orange juice.*£4.*Nutrition unavailable/,
	);
	assert.doesNotMatch(JSON.stringify(replacementNutrition), /176 kcal|0 g fat/);
	assert.match(
		JSON.stringify(await server.openLunchNutrition(afterRestart.dialog)),
		juiceFigures,
	);
});

async function openWednesdayLunchDetails(
	testContext: TestContext,
	...subsequentFeedrResponses: (Response | Promise<Response>)[]
) {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(wednesdayLunchAccount),
			feedrAccountResponse(wednesdayLunchAccount),
			...subsequentFeedrResponses,
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(home, "View details");
	return { server, dialog };
}

test("Full menu keeps nutrition visible across vendors and categories, and Item details can hide it independently", async (testContext) => {
	const { kitchen, rice } = kitchenMenu();
	rice.item.macros_kcal = 176;
	const { server, dialog } = await openWednesdayLunchDetails(
		testContext,
		feedrMenuResponse({ ...menuDelivery, vendorMenus: [kitchen, parkDeli] }),
	);
	const menu = await server.openMenu(dialog);
	assert.doesNotMatch(
		JSON.stringify(menu),
		/kcal|protein|Nutrition unavailable/,
	);
	const mains = await server.nextDialog(
		dialogButtonClick(menu, "Show nutrition"),
		"views.update",
	);
	assert.match(
		JSON.stringify(mains),
		/Chicken bowl · £13\\n410 kcal · 30 g protein · 32 g carbs · 18 g fat/,
	);
	const bowl = await server.nextDialog(
		dialogButtonClick(mains, "Details for Chicken bowl"),
		"views.push",
	);
	assert.match(
		JSON.stringify(bowl),
		/410 kcal.*Rice.*Included\\n176 kcal.*Greens.*Nutrition unavailable/,
	);
	const hidden = await server.nextDialog(
		dialogButtonClick(bowl, "Hide nutrition"),
		"views.update",
	);
	assert.match(
		JSON.stringify(hidden),
		/Show nutrition.*Chicken bowl.*Rice.*Greens/,
	);
	assert.doesNotMatch(JSON.stringify(hidden), /kcal|Nutrition unavailable/);
	const shown = await server.nextDialog(
		dialogButtonClick(hidden, "Show nutrition"),
		"views.update",
	);
	assert.deepEqual(shown, bowl);
	await server.postSignedRequest(
		lunchDialogClosedPayload(shown, "item", "back"),
	);
	const drinks = await server.nextDialog(
		dialogButtonClick(mains, "Drinks (2)"),
		"views.update",
	);
	assert.match(
		JSON.stringify(drinks),
		/Orange juice · £2\\n88 kcal · 1 g protein · 21 g carbs · 0 g fat/,
	);
	const deli = await server.nextDialog(
		selectDialogOption(drinks, "Park Deli"),
		"views.update",
	);
	assert.match(
		JSON.stringify(deli),
		/Hide nutrition.*Water · £1\\nNutrition unavailable/,
	);
	const drinksOnly = await server.nextDialog(
		dialogButtonClick(deli, "Hide nutrition"),
		"views.update",
	);
	assert.match(JSON.stringify(drinksOnly), /Show nutrition.*Water · £1/);
	assert.doesNotMatch(
		JSON.stringify(drinksOnly),
		/Nutrition unavailable|kcal|Orange juice/,
	);
	assert.equal(server.feedrRequests.length, 4);
});

test("if fuelr restarts while Item details is open, Show nutrition explains how to reopen the menu", async (testContext) => {
	const { server, dialog } = await openWednesdayLunchDetails(
		testContext,
		feedrMenuResponse(menuDelivery),
		feedrMenuResponse(menuDelivery),
	);
	const menu = await server.openMenu(dialog);
	const bowl = await server.nextDialog(
		dialogButtonClick(menu, "Details for Chicken bowl"),
		"views.push",
	);
	await server.restartServer();
	const expired = await server.nextDialog(
		dialogButtonClick(bowl, "Show nutrition"),
		"views.update",
	);
	assert.equal(expired.close?.text, "Back to menu");
	assert.match(
		JSON.stringify(expired),
		/menu has expired.*open Full menu again/,
	);
	assert.doesNotMatch(JSON.stringify(expired), /410 kcal/);
	const reopened = await server.openMenu(dialog);
	const nutrition = await server.nextDialog(
		dialogButtonClick(reopened, "Show nutrition"),
		"views.update",
	);
	assert.match(JSON.stringify(nutrition), /Chicken bowl.*410 kcal/);
});

test("Full menu separates page controls from item details and lets the user browse without another Feedr request", async (testContext) => {
	const water = parkDeli.drink.items[0];
	assert(water);
	const drinks = Array.from({ length: 21 }, (_, index) => ({
		...water,
		id: String(index),
		liveMenuItem: { ...water.liveMenuItem, name: `Water ${index + 1}` },
	}));
	const delivery = {
		...menuDelivery,
		vendorMenus: [
			{ ...parkDeli, main: categoryPage([]), drink: categoryPage(drinks) },
		],
	};
	const { server, dialog } = await openWednesdayLunchDetails(
		testContext,
		feedrMenuResponse(delivery),
	);
	const firstPage = await server.openMenu(dialog);
	assert.match(JSON.stringify(firstPage), /Water 10.*Drinks · 1–10 of 21/);
	assert.doesNotMatch(
		JSON.stringify(firstPage),
		/Menu categories|Water 11|Previous page/,
	);
	const secondPage = await server.nextDialog(
		dialogButtonClick(firstPage, "Next page →"),
		"views.update",
	);
	assert.partialDeepStrictEqual(secondPage.blocks.slice(-4), [
		{
			type: "section",
			accessory: { accessibility_label: "Details for Water 20" },
		},
		{ type: "divider" },
		{ type: "context", elements: [{ text: "Drinks · 11–20 of 21" }] },
		{
			type: "actions",
			elements: [
				{ text: { text: "← Previous page" } },
				{ text: { text: "Next page →" } },
			],
		},
	]);
	const secondPageWithNutrition = await server.nextDialog(
		dialogButtonClick(secondPage, "Show nutrition"),
		"views.update",
	);
	const lastPage = await server.nextDialog(
		dialogButtonClick(secondPageWithNutrition, "Next page →"),
		"views.update",
	);
	assert.match(
		JSON.stringify(lastPage),
		/Feedr hasn’t provided nutrition figures for these drinks.*Water 21.*Drinks · 21 of 21/,
	);
	assert.doesNotMatch(JSON.stringify(lastPage), /Next page/);
	const waterDetails = await server.nextDialog(
		dialogButtonClick(lastPage, "Details for Water 21"),
		"views.push",
	);
	assert.match(JSON.stringify(waterDetails), /Water 21 · £1/);
	const previousPage = await server.nextDialog(
		dialogButtonClick(lastPage, "← Previous page"),
		"views.update",
	);
	assert.deepEqual(previousPage, secondPageWithNutrition);
	assert.equal(server.feedrRequests.length, 4);
});

test("when Full menu renews a Feedr sign-in, Home uses the new session without renewing it again", async (testContext) => {
	const renewal = Promise.withResolvers<Response>();
	const { server, dialog } = await openWednesdayLunchDetails(
		testContext,
		new Response(null, { status: 401 }),
		renewal.promise,
		feedrMenuResponse(menuDelivery),
		feedrAccountResponse(wednesdayLunchAccount),
	);
	const pendingMenu = server.openMenu(dialog);
	await testContext.waitFor(() => assert.equal(server.feedrRequests.length, 5));
	const response = await server.postSignedRequest(appHomeOpenedPayload);
	assert.equal(response.status, 200);
	renewal.resolve(
		cognitoTokenResponse({
			...cognitoTokens,
			IdToken: "renewed-id",
			AccessToken: "renewed-access",
		}),
	);
	const menu = await pendingMenu;
	assert.match(JSON.stringify(menu), /Chicken bowl/);
	await testContext.waitFor(() =>
		assert.equal(server.slackApiCalls.at(-1)?.method, "views.publish"),
	);
	assert.match(
		JSON.stringify(server.slackApiCalls.at(-1)?.args.view),
		/Example Kitchen/,
	);
	assert.equal(server.feedrRequests.length, 7);
	for (const request of server.feedrRequests.slice(-2)) {
		assert.equal(
			request.headers.get("cookie"),
			"cognitoIdTokenProd=renewed-id; cognitoAccessTokenProd=renewed-access",
		);
	}
});

for (const { missing, omit, reason, menuExplanation } of [
	{
		missing: "the main’s dietary labels",
		omit: ({ bowl }) => {
			bowl.liveMenuItem.dietaries = null;
		},
		reason: /no dietary information for any available main/,
		menuExplanation: /Dietary label information missing/,
	},
	{
		missing: "the main’s options",
		omit: ({ bowl }) => {
			bowl.liveMenuItem.options = null;
		},
		reason: /which choices a main requires/,
		menuExplanation: /Feedr didn’t provide the options for this item/,
	},
	{
		missing: "stock for the required base",
		omit: ({ rice }) => {
			rice.item.isActive = null;
		},
		reason: /whether a main or a required choice is in stock/,
		menuExplanation: /Feedr didn’t confirm which choices are in stock for Base/,
	},
	{
		missing: "the price of the required base",
		omit: ({ rice }) => {
			rice.price = null;
		},
		reason: /the price of a main or a required choice/,
		menuExplanation: /Rice.*Price unknown/,
	},
] satisfies {
	missing: string;
	omit: (menu: ReturnType<typeof kitchenMenu>) => void;
	reason: RegExp;
	menuExplanation: RegExp;
}[]) {
	test(`if Feedr omits ${missing}, Slack explains why the Chicken bowl cannot be a draft order`, async (testContext) => {
		testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
		const kitchenData = kitchenMenu();
		const { kitchen, bowl, bases, rice } = kitchenData;
		kitchen.main = categoryPage([bowl]);
		bases.items = [rice];
		bowl.liveMenuItem.dietaries = ["halal"];
		rice.item.dietaries = ["halal"];
		omit(kitchenData);
		const menu = feedrMenuData({ ...menuDelivery, vendorMenus: [kitchen] });
		menu.dietaryPreferences = {
			...alexFeedrUser.dietaryPreferences,
			halal: true,
		};
		const account = {
			...alexFeedrUser,
			dietaryPreferences: menu.dietaryPreferences,
			upcomingCcMenus: [lunchOnDate("2026-12-23", kitchen)],
		} satisfies FeedrAccountData;
		const server = await startTestServer(testContext, {
			feedrResponses: [
				...feedrSignInResponses(account),
				feedrAccountResponse(account),
				Response.json({ data: { me: menu } }),
			],
		});
		const home = await server.connectMember("U1");
		assert.doesNotMatch(JSON.stringify(home), /Draft order|Review order/);
		const { dialog } = await server.openLunchDialog(home, "View details");
		assert.match(JSON.stringify(dialog), reason);
		const fullMenu = await server.openMenu(dialog);
		const details = await server.nextDialog(
			dialogButtonClick(fullMenu, "Details for Chicken bowl"),
			"views.push",
		);
		assert.match(JSON.stringify(details.blocks), menuExplanation);
	});
}

test("if Feedr returns a partial menu, the user can go back to the lunch and try again", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const { server, dialog } = await openWednesdayLunchDetails(
		testContext,
		Response.json({
			data: { me: feedrMenuData(menuDelivery) },
			errors: [{ message: "private menu error", path: ["me", "ccMenu"] }],
		}),
		feedrMenuResponse(menuDelivery),
	);
	const unavailable = await server.openMenu(dialog);
	assert.equal(unavailable.close?.text, "Back to lunch");
	assert.match(
		JSON.stringify(unavailable),
		/Couldn’t load the menu.*Full menu again/,
	);
	assert.doesNotMatch(
		JSON.stringify(unavailable) + readLog(),
		/Chicken bowl|private menu error/,
	);
	assert.match(JSON.stringify(await server.openMenu(dialog)), /Chicken bowl/);
});

test("if the Feedr sign-in expires while opening Full menu, the user can reconnect from Home", async (testContext) => {
	const { server, dialog } = await openWednesdayLunchDetails(
		testContext,
		new Response(null, { status: 401 }),
		Response.json({ __type: "NotAuthorizedException" }, { status: 400 }),
	);
	assert.match(
		JSON.stringify(await server.openMenu(dialog)),
		/expired.*return to Home.*reconnect/,
	);
	homeButton(await server.openHome("U1"), "Reconnect Feedr");
	assert.equal(server.feedrRequests.length, 5);
});

for (const { hasProteinGoal, switchFeedrAccounts } of [
	{ hasProteinGoal: true, switchFeedrAccounts: true },
	{ hasProteinGoal: true, switchFeedrAccounts: false },
	{ hasProteinGoal: false, switchFeedrAccounts: false },
]) {
	const action = hasProteinGoal
		? "opening Full menu with a protein goal"
		: "choosing Show nutrition";
	const accountChange = switchFeedrAccounts
		? "switches Feedr accounts"
		: "disconnects Feedr";
	test(`if the user ${accountChange} while ${action}, Slack hides the old menu when the estimates arrive`, async (testContext) => {
		testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
		const estimates = Promise.withResolvers<Response>();
		testContext.after(() =>
			estimates.resolve(new Response(null, { status: 503 })),
		);
		// Only the wrap added when Full menu opens needs an estimate.
		const drinksOnly = structuredClone(parkDeli);
		drinksOnly.main = categoryPage([]);
		const water = drinksOnly.drink.items[0];
		assert(water);
		water.liveMenuItem.macros_kcal = 0;
		water.liveMenuItem.macros_protein = 0;
		water.liveMenuItem.macros_carbs = 0;
		water.liveMenuItem.macros_fat = 0;
		const account = {
			...alexFeedrUser,
			upcomingCcMenus: [lunchOnDate("2026-12-23", drinksOnly)],
		} satisfies FeedrAccountData;
		const server = await startTestServer(testContext, {
			feedrResponses: [
				...feedrSignInResponses(account),
				feedrAccountResponse(account),
				feedrMenuResponse({
					...menuDelivery,
					vendorMenus: [{ ...parkDeli, drink: drinksOnly.drink }],
				}),
				...(switchFeedrAccounts ? feedrSignInResponses(samFeedrUser) : []),
			],
			openAIResponses: [estimates.promise],
		});
		const home = await server.connectMember("U1");
		if (hasProteinGoal) {
			await using database = await openDatabase(server.databaseUrl);
			await database
				.updateTable("account")
				.set({
					nutrition_goals: JSON.stringify([
						{ nutrient: "protein", target: 50 },
					] satisfies NutritionGoal[]),
				})
				.execute();
		}
		const { dialog } = await server.openLunchDialog(home, "View details");
		assert.equal(server.openAIRequests.length, 0);
		if (hasProteinGoal) {
			await server.postSignedRequest(dialogButtonClick(dialog, "Full menu"));
		} else {
			const menu = await server.openMenu(dialog);
			await server.postSignedRequest(dialogButtonClick(menu, "Show nutrition"));
		}
		await testContext.waitFor(() =>
			assert.equal(server.openAIRequests.length, 1),
		);
		if (switchFeedrAccounts) {
			const accountSwitch = await server.startFeedrAccountSwitch(home);
			const form = {
				...(await accountSwitch.verifyCode()),
				email: "sam.patel@example.com",
			} satisfies SignInSubmission;
			assert.equal((await accountSwitch.submitForm(form)).status, 200);
			assert.match(JSON.stringify(server.slackApiCalls.at(-1)), /Sam Patel/);
		} else {
			const settings = await server.nextHome(
				"U1",
				homeButtonClick(home, "Settings"),
			);
			const disconnected = await server.nextHome(
				"U1",
				homeButtonClick(settings, "Disconnect Feedr"),
			);
			homeButton(disconnected, "Connect Feedr");
		}
		const nextView = server.slackApiCalls.length;
		estimates.resolve(
			nutritionResponse([
				{ index: 0, calories: 600, protein: 45, carbs: 60, fat: 20 },
			]),
		);
		await testContext.waitFor(() => assert(server.slackApiCalls[nextView]));
		const update = server.slackApiCalls[nextView];
		assert.equal(update?.method, "views.update");
		assert.match(
			JSON.stringify(update?.args.view),
			/Feedr connection has changed/,
		);
		assert.doesNotMatch(
			JSON.stringify(update?.args.view),
			/Chicken wrap|Park Deli|protein/,
		);
	});
}

test("an open menu stops showing item details if the Slack member disconnects Feedr on another device", async (testContext) => {
	const server = await startConnectedServer(testContext, "U1", undefined, [
		feedrMenuResponse({
			...menuDelivery,
			startTime: "2026-12-22T12:30:00Z",
			endTime: "2026-12-22T13:00:00Z",
		}),
	]);
	const { dialog } = await server.openLunchDialog(server.home, "View order");
	const menu = await server.openMenu(dialog);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(server.home, "Settings"),
	);
	await server.nextHome("U1", homeButtonClick(settings, "Disconnect Feedr"));
	const expired = await server.nextDialog(
		dialogButtonClick(menu, "Details for Chicken bowl"),
		"views.update",
	);
	assert.match(JSON.stringify(expired), /Feedr connection has changed/);
	assert.doesNotMatch(JSON.stringify(expired), /Chicken bowl/);
	assert.equal(server.feedrRequests.length, 3);
});

test("Home and View order highlight the total at the lunch deadline even if a later delivery is open", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-23T09:59:00Z"),
	});
	const laterDelivery = {
		...wednesdayDelivery,
		startTime: "2026-12-23T13:30:00Z",
		endTime: "2026-12-23T14:00:00Z",
		ordersCloseTime: "2026-12-23T11:00:00Z",
	};
	const accountWithOrder = {
		...alexFeedrUser,
		ccOrders: wednesdayOrders(orderedChickenBowl),
		upcomingCcMenus: [
			{
				...wednesdayMenu,
				lunch: {
					...wednesdayMenu.lunch,
					availableSubsidy: 3,
					timeslots: [wednesdayDelivery, laterDelivery],
				},
			},
		],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(accountWithOrder),
			feedrAccountResponse(accountWithOrder),
			feedrAccountResponse(accountWithOrder),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /Example Kitchen · £3 credit left/);
	const beforeDeadline = await server.openLunchDialog(home, "View order");
	assert.partialDeepStrictEqual(beforeDeadline.dialog.blocks, [
		{ text: { text: "£15 total\n*£3 credit left*" } },
	]);

	testContext.mock.timers.tick(60_000);
	const atDeadline = await server.openLunchDialog(
		beforeDeadline.home,
		"View order",
	);
	assert.match(JSON.stringify(atDeadline.home), /Example Kitchen · £15 total/);
	assert.partialDeepStrictEqual(atDeadline.dialog.blocks, [
		{ text: { text: "*£15 total*\n£3 unused credit" } },
	]);
});

test("Home finds an order missing from the calendar and View order confirms the bowl is still ordered after it sells out", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const user = {
		...alexFeedrUser,
		ccOrders: wednesdayOrders(orderedChickenBowl),
	};
	const kitchen = structuredClone(exampleKitchen);
	const bowl = kitchen.main.items[0];
	assert(bowl);
	bowl.quantityRemaining = 0;
	const delivery = lunchDelivery(kitchen);
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(user),
			feedrAccountResponse({
				...user,
				upcomingCcMenus: [
					{
						...wednesdayMenu,
						lunch: {
							...wednesdayMenu.lunch,
							availableSubsidy: 3,
							timeslots: [delivery],
						},
					},
				],
			}),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(
		JSON.stringify(home),
		/Wed 23 Dec.*Ordered on Feedr.*Chicken bowl.*Rice and Extra chicken.*Example Kitchen · £15/,
	);
	const { dialog: details } = await server.openLunchDialog(home, "View order");
	const text = JSON.stringify(details);
	assert.match(text, /Ordered on Feedr/);
	assert.match(text, /12:30–13:00/);
	assert.match(text, /Example Kitchen/);
	assert.match(text, /Chicken bowl.*Rice and Extra chicken/);
	assert.match(text, /still ordered.*sold out.*may not get it back/);
	assert.match(text, /£15 total.*£3 credit left/);
	assert.doesNotMatch(
		text,
		/Previously|Review order|Place order|Cancelled on Feedr/,
	);
	await using database = await openDatabase(server.databaseUrl);
	const lunch = await database
		.selectFrom("lunch")
		.selectAll()
		.executeTakeFirstOrThrow();
	assert.partialDeepStrictEqual(lunch.last_verified_feedr_order, {
		status: "ordered",
		items: [
			{
				feedrOrderItemId: 101,
				name: "Chicken bowl",
				costPence: 1500,
				menuItemId: "bowl",
				vendor: { id: "kitchen" },
				options: [
					{ id: 301, name: "Rice" },
					{ id: 302, name: "Extra chicken" },
				],
			},
		],
	});
	assert.doesNotMatch(
		JSON.stringify(lunch),
		/quantityRemaining|creditPence|soldOut|orderingStatus/,
	);
});

test("The draft order schedule starts at 09:00 in the delivery office’s time zone and shows the saved time after a failed or conflicting change", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext);
	const home = await server.connectMember("U1");
	const phone = await server.openDraftOrderSchedule(home);
	const mac = await server.openDraftOrderSchedule(home);
	assert.match(
		JSON.stringify(phone.blocks),
		/timepicker.*09:00.*Europe\/London.*London time.*even when you travel/,
	);
	const saveTime = (editor: ModalView, time: string) =>
		server.nextDialog(
			saveDraftOrderSchedulePayload(editor, time),
			"views.update",
		);
	await using database = await openDatabase(server.databaseUrl);
	await sql`alter table account add constraint reject_new_time check (draft_order_schedule_time <> '08:30')`.execute(
		database,
	);
	const failed = await saveTime(phone, "08:30");
	assert.match(
		JSON.stringify(failed),
		/Couldn’t save.*08:30 London time.*09:00 London time/,
	);
	const updated = await saveTime(mac, "17:21");
	assert.match(
		JSON.stringify(updated.blocks),
		/every day at .*17:21 London time/,
	);
	const stale = await saveTime(phone, "11:00");
	assert.match(
		JSON.stringify(stale),
		/Couldn’t save.*11:00 London time.*17:21 London time/,
	);
	const invalid = await saveTime(mac, "25:00");
	assert.match(JSON.stringify(invalid), /Changes not saved/);
	const schedule = await database
		.selectFrom("account")
		.select(["draft_order_schedule_time", "next_draft_order_check_at"])
		.executeTakeFirstOrThrow();
	assert.deepEqual(schedule, {
		draft_order_schedule_time: "17:21:00",
		next_draft_order_check_at: new Date("2026-12-18T17:21Z"),
	});
	assert.equal(server.feedrRequests.length, 2);
});

for (const [timeZone, clockLabel, nextCheck] of [
	["UTC", "UTC", "2026-12-18T17:21Z"],
	["Etc/GMT+7", "local time at your office", "2026-12-19T00:21Z"],
] as const) {
	test(`the schedule editor and confirmation describe ${timeZone} as “${clockLabel}” and save 17:21 in the office’s time zone`, async (testContext) => {
		testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
		const server = await startTestServer(testContext, {
			feedrResponses: feedrSignInResponses({
				...alexFeedrUser,
				accountLocation: {
					...alexFeedrUser.accountLocation,
					timezone: timeZone,
				},
			}),
		});
		const editor = await server.openDraftOrderSchedule(
			await server.connectMember("U1"),
		);
		const picker = editor.blocks[0];
		assert(
			picker?.type === "input" &&
				"element" in picker &&
				picker.element.type === "timepicker",
		);
		assert.equal(picker.element.timezone, timeZone);
		assert(
			JSON.stringify(editor.blocks).includes(
				`fuelr uses ${clockLabel} for this schedule`,
			),
		);
		const confirmation = await server.nextDialog(
			saveDraftOrderSchedulePayload(editor, "17:21"),
			"views.update",
		);
		assert(
			JSON.stringify(confirmation.blocks).includes(`17:21 ${clockLabel}.`),
		);
		await using database = await openDatabase(server.databaseUrl);
		const schedule = await database
			.selectFrom("account")
			.select("next_draft_order_check_at")
			.executeTakeFirstOrThrow();
		assert.deepEqual(schedule.next_draft_order_check_at, new Date(nextCheck));
	});
}

test("When Feedr changes the delivery office, 09:00 follows the new office and a form opened for the old office can’t change it", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const newYorkAccount = {
		...alexFeedrUser,
		accountLocation: {
			id: "45",
			label: "New York office",
			timezone: "America/New_York",
		},
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			feedrAccountResponse(newYorkAccount),
		],
	});
	const londonHome = await server.connectMember("U1");
	const londonEditor = await server.openDraftOrderSchedule(londonHome);
	const newYorkHome = await server.openHome("U1");
	assert.match(JSON.stringify(newYorkHome), /New York office/);
	const result = await server.nextDialog(
		saveDraftOrderSchedulePayload(londonEditor, "08:30"),
		"views.update",
	);
	assert.match(
		JSON.stringify(result.blocks),
		/Couldn’t save.*08:30.*London time.*09:00.*New York time/,
	);
	await using database = await openDatabase(server.databaseUrl);
	const schedule = await database
		.selectFrom("account")
		.select("next_draft_order_check_at")
		.executeTakeFirstOrThrow();
	assert.deepEqual(
		schedule.next_draft_order_check_at,
		new Date("2026-12-18T14:00Z"),
	);
});

type SlackTestServer = Awaited<ReturnType<typeof startTestServer>>;

function lunchMessageActions(
	message: SlackTestServer["messagePosts"][number] | undefined,
) {
	assert(message);
	const { channel } = message;
	const actions = message.blocks.find((block) => block.type === "actions");
	assert(actions && "elements" in actions && actions.block_id);
	const blockId = actions.block_id;
	const buttons = buttonsInBlock(actions);
	const menu = actions.elements.find((element) => element.type === "overflow");
	assert(menu?.action_id, "Lunch updates need a menu beside the lunch buttons");
	assert.deepEqual(
		menu.options.map((option) => option.text.text),
		["Turn off updates"],
	);
	const [turnOffUpdates] = menu.options;
	assert(turnOffUpdates?.value);
	const messageSource = {
		channel: { id: channel, name: "directmessage" },
		message: {
			type: "message",
			ts: "1797584400.000001",
			bot_id: "B1",
			user: "UBOT",
		},
	} satisfies Pick<BlockOverflowAction, "channel" | "message">;
	const turnOffUpdatesSelection = {
		...messageSource,
		type: "block_actions",
		api_app_id: "A1",
		team: { id: "T1", domain: "test-workspace" },
		user: { id: "U1", username: "test-user" },
		trigger_id: "message-menu",
		actions: [
			{
				type: "overflow",
				block_id: blockId,
				action_id: menu.action_id,
				action_ts: "1797843601.000001",
				selected_option: {
					text: turnOffUpdates.text,
					value: turnOffUpdates.value,
				},
			},
		],
	} satisfies SlackRequestPayload;
	function click(label: string, userId = "U1", ts = messageSource.message.ts) {
		const button = buttons.find((button) => button.text.text === label);
		assert(button, `The Slack message needs a ${label} button`);
		const payload = buttonClick(button, userId, "message-button");
		return {
			...payload,
			actions: payload.actions.map((action) => ({
				...action,
				block_id: blockId,
			})),
			channel: messageSource.channel,
			message: { ...messageSource.message, ts },
		} satisfies SlackRequestPayload;
	}
	return { click, buttons, blockId, turnOffUpdatesSelection };
}

function firstLunchUpdateInSlack(server: SlackTestServer) {
	const message = server.messagePosts[0];
	assert(message?.text);
	return {
		ok: true,
		messages: [
			{
				bot_id: "B1",
				ts: "1797584400.000001",
				text: message.text,
				blocks: [{ block_id: lunchMessageActions(message).blockId }],
			},
		],
	} satisfies webApi.ConversationsHistoryResponse;
}

function boldLunchUpdateLines(
	message: SlackTestServer["messagePosts"][number],
) {
	const headings: string[] = [];
	for (const block of message.blocks) {
		if (block.type !== "rich_text" || !("elements" in block)) continue;
		for (const section of block.elements) {
			if (section.type !== "rich_text_section") continue;
			for (const element of section.elements) {
				if (element.type === "text" && element.style?.bold)
					headings.push(element.text);
			}
		}
	}
	return headings;
}

async function openMessageReview(
	testContext: TestContext,
	server: SlackTestServer,
	click: SlackRequestPayload,
) {
	const nextCall = server.slackApiCalls.length;
	assert.equal((await server.postSignedRequest(click)).status, 200);
	return testContext.waitFor(() => {
		const review = server.slackApiCalls
			.slice(nextCall)
			.find((call) => call.method === "views.update")?.args.view;
		assert(review?.type === "modal");
		return review;
	});
}

async function connectBeforeDelivery(
	testContext: TestContext,
	...responses: (Response | Promise<Response>)[]
) {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse({ ...cognitoTokens, ExpiresIn: 7 * 86400 }),
			feedrAccountResponse(alexFeedrUser),
			...responses,
		],
	});
	await server.connectMember("U1");
	assert.match(
		JSON.stringify(server.slackApiCalls[0]?.args.view),
		/Private lunch updates are on by default/,
	);
	assert.equal(server.messagePosts.length, 0);
	async function restartAfter(milliseconds: number) {
		await server.stopServer();
		testContext.mock.timers.tick(milliseconds);
		await server.restartServer();
	}
	return { server, restartAfter };
}

test("after the user reconnects from a cached sign-in button, opening Home restores private lunch delivery", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse({ ...cognitoTokens, ExpiresIn: 7 * 86400 }),
			feedrAccountResponse(alexFeedrUser),
			feedrAccountResponse(alexFeedrUser),
			feedrAccountResponse(mondayAndTuesdayLunches),
		],
	});
	const { prompt } = await server.startSignIn("U1");
	await server.restartServer();
	const refreshed = await server.nextHome(
		"U1",
		buttonClick(homeButton(prompt, "Connect Feedr"), "U1", "before-restart"),
	);
	const signIn = server.signInFromHome(refreshed, "Connect Feedr");
	assert.equal(
		(await signIn.submitForm(await signIn.verifyCode())).status,
		200,
	);
	await server.openHome("U1");
	assert.equal(server.messagePosts.length, 0);
	await server.stopServer();
	testContext.mock.timers.tick(60_000);
	await server.restartServer();
	await server.stopServer();
	assert.deepEqual(
		server.messagePosts.map((message) => message.channel),
		["D1"],
	);
});

test("Friday’s private update opens Monday’s £18 salad lunch and only Place order sends it to Feedr", async (testContext) => {
	const { kitchen } = menusWithNutrition();
	const monday = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", kitchen)],
	} satisfies FeedrAccountData;
	const receipt = {
		...mondayReceipt,
		subtotal: 18,
		subsidyCreditsUsed: 18,
		itemsByVendor: [
			{
				vendor: { id: "kitchen" },
				items: ["Lentil salad", "Orange slaw", "Peas", "Orange juice"].map(
					(name, index) => ({
						...bowlOnReceipt,
						id: index + 1,
						name,
						price: [11, 3, 2, 2][index] ?? 0,
						liveMenuItem: { coreLiveItem: { _id: name } },
						options: { items: [] },
					}),
				),
			},
		],
	} satisfies FeedrReceiptData;
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(monday),
		feedrAccountResponse(monday),
		feedrAccountResponse(monday),
		...receiptResponses(receipt),
		feedrAccountResponse(monday),
	);
	await using database = await openDatabase(server.databaseUrl);
	await database
		.updateTable("account")
		.set({
			nutrition_goals: JSON.stringify([
				{ nutrient: "protein", target: 50 },
			] satisfies NutritionGoal[]),
		})
		.execute();
	await restartAfter(60_000);
	await testContext.waitFor(() => assert.equal(server.messagePosts.length, 1));
	const message = server.messagePosts[0];
	assert.equal(message?.channel, "D1");
	assert.equal(
		message.text,
		"Draft order ready.\nMon 21 Dec · Order by 10:00 London time · Lentil salad, Orange slaw, Peas, and Orange juice · £18.",
	);
	assert.deepEqual(boldLunchUpdateLines(message), [
		"Mon 21 Dec · Order by 10:00 London time",
	]);
	assert.match(
		JSON.stringify(message.blocks),
		/Mon 21 Dec.*10:00 London time.*Lentil salad, Orange slaw, Peas, and Orange juice · £18/,
	);
	const { click, buttons } = lunchMessageActions(message);
	assert.deepEqual(
		buttons.map((button) => button.text.text),
		["Review order", "Open lunch plan"],
	);
	assert.equal(buttons[1]?.url, "slack://app?team=T1&id=A1&tab=home");
	assert.equal(
		(await server.postSignedRequest(click("Open lunch plan"))).status,
		200,
	);
	const review = await openMessageReview(
		testContext,
		server,
		click("Review order"),
	);
	assert.equal(review.submit?.text, "Place order");
	assert.match(
		JSON.stringify(review),
		/Mon 21 Dec.*Example Kitchen.*Lentil salad.*Orange slaw.*Peas.*Orange juice.*£18.*49 g protein/,
	);
	assert.equal(server.feedrRequests.length, 4);
	server.slackApiCalls.length = 0;
	await server.postSignedRequest(placeOrderPayload(review));
	await server.stopServer();
	assert.match(
		JSON.stringify(server.slackApiCalls),
		/Ordered on Feedr.*Lentil salad/,
	);
	assert.equal(server.messagePosts.length, 1);
});

test("when a Feedr preference rules out both draft orders, fuelr sends one private warning without dietary details or a review button", async (testContext) => {
	const accountRequiringKosherMeals = {
		...mondayAndTuesdayLunches,
		dietaryPreferences: { ...alexFeedrUser.dietaryPreferences, kosher: true },
	} satisfies FeedrAccountData;
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse(accountRequiringKosherMeals),
		feedrAccountResponse(accountRequiringKosherMeals),
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	const home = await server.openHome("U1");
	assert.match(JSON.stringify(home.blocks), /Chicken bowl.*Chicken wrap/);
	assert.equal(server.messagePosts.length, 0);

	await restartAfter(60_000);
	await server.stopServer();
	const warning = server.messagePosts[0];
	assert(warning);
	assert.equal(
		warning.text,
		"No lunch planned for Mon 21 Dec or Tue 22 Dec. Order by 10:00 London time each day.",
	);
	assert.match(JSON.stringify(warning.blocks[0]), /⚠️ No lunch planned/);
	assert.deepEqual(boldLunchUpdateLines(warning), [
		"Mon 21 Dec · Order by 10:00 London time",
		"Tue 22 Dec · Order by 10:00 London time",
	]);
	assert.doesNotMatch(JSON.stringify(warning.blocks), /kosher/i);
	const { buttons } = lunchMessageActions(warning);
	assert.deepEqual(
		buttons.map((button) => button.text.text),
		["Open lunch plan"],
	);

	await restartAfter(86_400_000);
	await server.stopServer();
	const planWithoutDrafts = server.slackApiCalls.at(-1)?.args.view;
	assert(planWithoutDrafts?.type === "home");
	assert.match(JSON.stringify(planWithoutDrafts.blocks), /Kosher/);
	await restartAfter(0);
	const restored = await server.nextHome(
		"U1",
		homeButtonClick(planWithoutDrafts, "Refresh plan"),
	);
	assert.match(JSON.stringify(restored.blocks), /Chicken bowl.*Chicken wrap/);
	await server.stopServer();
	assert.equal(server.messagePosts.length, 1);
});

test("View order opens the changed Feedr order from a private message and stops working after the order changes again", async (testContext) => {
	const originalOrder = {
		...alexFeedrUser,
		upcomingCcMenus: [wednesdayMenu],
		ccOrders: wednesdayOrders(orderedChickenBowl),
	} satisfies FeedrAccountData;
	const orderWithWater = {
		...originalOrder,
		ccOrders: wednesdayOrders(orderedChickenBowl, orderedWater),
	} satisfies FeedrAccountData;
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(originalOrder),
		feedrAccountResponse(orderWithWater),
		feedrAccountResponse(orderWithWater),
		feedrAccountResponse(originalOrder),
	);
	await server.openHome("U1");
	await restartAfter(60_000);
	await restartAfter(0);
	const message = server.messagePosts[0];
	assert(message?.text);
	assert.match(message.text, /^Order changed on Feedr.*Wed 23 Dec.*Water/s);
	const { click, buttons } = lunchMessageActions(message);
	assert.deepEqual(
		buttons.map((button) => button.text.text),
		["View order"],
	);
	const receipt = await openMessageReview(
		testContext,
		server,
		click("View order"),
	);
	assert.equal(receipt.title.text, "Ordered on Feedr");
	assert.equal(receipt.submit, undefined);
	assert.match(
		JSON.stringify(receipt.blocks),
		/Wed 23 Dec.*Chicken bowl.*Water.*£16/s,
	);

	const staleReceipt = await openMessageReview(
		testContext,
		server,
		click("View order"),
	);
	assert.equal(staleReceipt.submit, undefined);
	assert.match(JSON.stringify(staleReceipt.blocks), /out of date.*Home/);
	assert.doesNotMatch(
		JSON.stringify(staleReceipt.blocks),
		/Chicken bowl|Water/,
	);
	assert.equal(server.messagePosts.length, 1);
});

test("when Feedr changes Wednesday’s order and cancels Thursday’s, the message offers the lunch plan instead of a single receipt", async (testContext) => {
	const thursday = lunchOnDate("2026-12-24", exampleKitchen);
	const thursdayLunch = {
		...orderedWater,
		id: 103,
		ccSupplierOrder: {
			arrivalTime: "2026-12-24T12:30:00Z",
			arrivalTimeEnd: "2026-12-24T13:00:00Z",
		},
	} satisfies FeedrOrderItem;
	const originalOrders = {
		...alexFeedrUser,
		upcomingCcMenus: [wednesdayMenu, thursday],
		ccOrders: {
			pageInfo: { offset: 0, count: 2, hasMore: false },
			orders: [
				{ date: wednesdayMenu.date, meal: "lunch", items: [orderedWater] },
				{ date: thursday.date, meal: "lunch", items: [thursdayLunch] },
			],
		},
	} satisfies FeedrAccountData;
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(originalOrders),
		feedrAccountResponse({
			...originalOrders,
			ccOrders: wednesdayOrders(orderedChickenBowl),
		}),
	);
	await server.openHome("U1");
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.messagePosts.length, 1);
	const [message] = server.messagePosts;
	assert.match(
		message?.text ?? "",
		/Wed 23 Dec.*Chicken bowl.*instead of Water.*Thu 24 Dec.*Cancelled on Feedr/s,
	);
	const { buttons } = lunchMessageActions(message);
	assert.deepEqual(
		buttons.map((button) => button.text.text),
		["Open lunch plan"],
	);
});

test("before Slack confirms delivery, only fuelr’s message can open a review and only verified drafts can be ordered", async (testContext) => {
	captureErrorLog(testContext);
	const updatedWeek = {
		...alexFeedrUser,
		upcomingCcMenus: [
			...mondayAndTuesdayLunches.upcomingCcMenus.slice(0, 2),
			wednesdayMenu,
			lunchOnDate("2026-12-24", exampleKitchen),
		],
		ccOrders: wednesdayOrders(orderedChickenBowl),
	} satisfies FeedrAccountData;
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse({
			...alexFeedrUser,
			ccOrders: wednesdayOrders(orderedWater),
		}),
		feedrAccountResponse(updatedWeek),
		new Response(null, { status: 503 }),
		feedrAccountResponse(updatedWeek),
	);
	await server.openHome("U1");
	server.postResults.push(Promise.resolve({ ok: true, channel: "D1" }));
	await restartAfter(60_000);
	await restartAfter(0);
	const message = server.messagePosts[0];
	assert(message?.text);
	assert.match(
		message.text,
		/Lunch plan updated.*Wed 23 Dec.*instead of Water/s,
	);
	const { buttons, click } = lunchMessageActions(message);
	assert.deepEqual(
		buttons.map((button) => button.text.text),
		["Review 3 orders", "Open lunch plan"],
	);
	const reviewClick = click("Review 3 orders");
	const otherBot = await openMessageReview(testContext, server, {
		...reviewClick,
		message: { ...reviewClick.message, bot_id: "B2" },
	});
	assert.equal(otherBot.submit, undefined);
	assert.match(JSON.stringify(otherBot.blocks), /out of date/);

	const offline = await openMessageReview(testContext, server, reviewClick);
	assert.equal(offline.submit, undefined);
	assert.match(JSON.stringify(offline.blocks), /Couldn’t check Feedr/);
	const review = await openMessageReview(testContext, server, reviewClick);
	assert.equal(review.submit?.text, "Place 3 orders");
	assert.match(
		JSON.stringify(review.blocks),
		/Mon 21 Dec.*Tue 22 Dec.*Thu 24 Dec/,
	);
	assert.equal(server.messagePosts.length, 1);
	assert.equal(server.historyRequests.length, 0);
});

test("after a lost Slack reply and a failed history check, fuelr finds the original message and places both reviewed lunches once", async (testContext) => {
	captureErrorLog(testContext);
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse(mondayAndTuesdayLunches),
		...receiptResponses(),
		...receiptResponses(tuesdayReceipt),
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	server.postResults.push(new Error("Lost reply"));
	await restartAfter(60_000);
	await server.stopServer();
	const { click, blockId } = lunchMessageActions(server.messagePosts[0]);
	assert.match(
		server.messagePosts[0]?.text ?? "",
		/2 draft orders ready.*Mon 21 Dec.*Tue 22 Dec/s,
	);
	server.historyResults.push(new Error("No reply from Slack"));
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.historyRequests.length, 1);
	assert.equal(server.messagePosts.length, 1);
	const original = {
		bot_id: "B1",
		ts: "1797584400.000001",
		blocks: [{ block_id: blockId }],
	};
	server.historyResults.push(
		{
			ok: true,
			has_more: true,
			response_metadata: { next_cursor: "page-2" },
			messages: [
				{ ...original, bot_id: "B2", ts: "1797584400.000009" },
				{ ...original, blocks: [] },
			],
		},
		{ ok: true, messages: [original], has_more: false },
	);
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.historyRequests.length, 3);
	assert.equal(server.historyRequests[2]?.cursor, "page-2");
	assert(server.historyRequests.every((request) => request.channel === "D1"));
	await using database = await openDatabase(server.databaseUrl);
	const delivered = await database
		.selectFrom("lunch_update")
		.select("slack_message_ts")
		.execute();
	assert.deepEqual(
		delivered.map((row) => row.slack_message_ts),
		[original.ts, original.ts],
	);
	await restartAfter(60_000);
	const review = await openMessageReview(
		testContext,
		server,
		click("Review both orders"),
	);
	assert.equal(review.submit?.text, "Place 2 orders");
	assert.match(
		JSON.stringify(review),
		/Mon 21 Dec.*Chicken bowl.*Tue 22 Dec.*Chicken wrap.*Not included.*Wed 23 Dec.*Waiting for menu/,
	);
	server.slackApiCalls.length = 0;
	await server.postSignedRequest(placeOrderPayload(review));
	await server.stopServer();
	assert.match(
		JSON.stringify(server.slackApiCalls),
		/Mon 21 Dec.*Ordered on Feedr.*Tue 22 Dec.*Ordered on Feedr/,
	);
	assert.equal(server.messagePosts.length, 1);
	assert.equal(server.historyRequests.length, 3);
});

const tuesdayDraftNotification =
	"Draft order ready.\nTue 22 Dec · Order by 10:00 London time · Chicken wrap · £14.";

test("after Slack refuses a summary, fuelr waits for Slack’s delay and sends only Tuesday if the user reviewed Monday", async (testContext) => {
	captureErrorLog(testContext);
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		...Array.from({ length: 3 }, () =>
			feedrAccountResponse(mondayAndTuesdayLunches),
		),
	);
	server.postResults.push(new webApi.WebAPIRateLimitedError(120));
	await restartAfter(60_000);
	await server.stopServer();
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	assert.match(server.messagePosts[0]?.text ?? "", /Mon 21 Dec.*Tue 22 Dec/s);
	await restartAfter(119_999);
	await server.postSignedRequest({
		...appHomeOpenedPayload,
		event: { ...appHomeOpenedPayload.event, tab: "messages" },
	});
	const { dialog } = await server.openLunchDialog(home, "Review order");
	assert.match(JSON.stringify(dialog), /Mon 21 Dec.*Chicken bowl/);
	assert.equal(server.messagePosts.length, 1);
	await restartAfter(1);
	await server.stopServer();
	assert.equal(server.messagePosts.length, 2);
	assert.equal(server.messagePosts[1]?.text, tuesdayDraftNotification);
	assert.equal(server.historyRequests.length, 0);
});

test("turning off updates while fuelr rechecks Feedr stops the retry before Slack receives another message", async (testContext) => {
	captureErrorLog(testContext);
	const pendingMenu = Promise.withResolvers<Response>();
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		pendingMenu.promise,
	);
	server.postResults.push(new webApi.WebAPIRateLimitedError(60));
	await restartAfter(60_000);
	await server.stopServer();
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	assert.equal(server.messagePosts.length, 1);
	const previousReads = server.feedrRequests.length;
	await restartAfter(60_000);
	try {
		await testContext.waitFor(() =>
			assert.equal(server.feedrRequests.length, previousReads + 1),
		);
		const settings = await server.nextHome(
			"U1",
			homeButtonClick(home, "Settings"),
		);
		const disabled = await server.nextHome(
			"U1",
			homeButtonClick(settings, "Turn off updates"),
		);
		assert.match(
			JSON.stringify(disabled.blocks),
			/Private lunch updates · Off/,
		);
	} finally {
		pendingMenu.resolve(feedrAccountResponse(mondayAndTuesdayLunches));
	}
	await server.stopServer();
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(await pendingLunchDates(database), []);
	assert.equal(server.messagePosts.length, 1);
});

test("after a disconnect, the next Slack account receives only newly prepared lunches in its own private conversation", async (testContext) => {
	captureErrorLog(testContext);
	const monday = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", exampleKitchen)],
	} satisfies FeedrAccountData;
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(monday),
		cognitoTokenResponse({ ...cognitoTokens, ExpiresIn: 7 * 86400 }),
		feedrAccountResponse(monday),
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	server.postResults.push(new webApi.WebAPIRateLimitedError(120));
	await restartAfter(60_000);
	await restartAfter(0);
	assert.equal(server.messagePosts[0]?.channel, "D1");
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	await server.nextHome("U1", homeButtonClick(settings, "Disconnect Feedr"));
	const newHome = await server.nextHome("U2", {
		...appHomeOpenedPayload,
		event: { ...appHomeOpenedPayload.event, user: "U2", channel: "D2" },
	});
	const signIn = server.signInFromHome(newHome, "Connect Feedr");
	assert.equal(
		(await signIn.submitForm(await signIn.verifyCode())).status,
		200,
	);
	await restartAfter(120_000);
	await server.stopServer();
	assert.equal(server.messagePosts.length, 1);
	await restartAfter(86_400_000 - 120_000);
	await server.stopServer();
	assert.equal(server.messagePosts.length, 2);
	assert.equal(server.messagePosts[1]?.channel, "D2");
	assert.equal(server.messagePosts[1]?.text, tuesdayDraftNotification);
});

test("if Feedr can only verify Tuesday on a retry, fuelr sends Tuesday now and Monday when its menu returns", async (testContext) => {
	captureErrorLog(testContext);
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse({
			...mondayAndTuesdayLunches,
			upcomingCcMenus: [
				{ date: "2026-12-21" },
				...mondayAndTuesdayLunches.upcomingCcMenus.slice(1),
			],
		}),
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	server.postResults.push(
		new webApi.WebAPIPlatformError({ ok: false, error: "missing_scope" }),
	);
	await restartAfter(60_000);
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.messagePosts[1]?.text, tuesdayDraftNotification);
	await restartAfter(60_000);
	await server.stopServer();
	assert.match(
		server.messagePosts[2]?.text ?? "",
		/^Draft order ready\.\nMon 21 Dec .*Chicken bowl/,
	);
	assert.doesNotMatch(server.messagePosts[2]?.text ?? "", /Tue 22 Dec/);
	assert.equal(server.historyRequests.length, 0);
});

test("fuelr retries a lost Slack post only after a complete history check finds no copy, and removes Monday at the exact order deadline", async (testContext) => {
	captureErrorLog(testContext);
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	server.postResults.push(new Error("Connection lost before Slack replied"));
	await restartAfter(60_000);
	await server.stopServer();
	await using database = await openDatabase(server.databaseUrl);
	await database
		.updateTable("account")
		.set({ draft_order_schedule_time: null, next_draft_order_check_at: null })
		.execute();
	const [original] = firstLunchUpdateInSlack(server).messages;
	assert(original);
	const incompleteReplies = [
		{ ok: true, has_more: true, messages: [] },
		{ ok: true },
		{ ok: true, messages: [{ ...original, ts: undefined }] },
	] satisfies webApi.ConversationsHistoryResponse[];
	for (const reply of incompleteReplies) {
		server.historyResults.push(reply);
		await restartAfter(60_000);
		await server.stopServer();
		assert.equal(server.messagePosts.length, 1);
	}
	server.historyResults.push({ ok: true, has_more: false, messages: [] });
	await restartAfter(Date.parse("2026-12-21T10:00Z") - Date.now());
	await server.stopServer();
	assert.equal(server.historyRequests.length, incompleteReplies.length + 1);
	assert.equal(server.messagePosts.length, 2);
	assert.equal(server.messagePosts[1]?.text, tuesdayDraftNotification);
	assert.deepEqual(await pendingLunchDates(database), ["Tue"]);
});

test("a private summary recovered after a Slack error loses its buttons at Monday’s deadline, even if the first edit fails", async (testContext) => {
	captureErrorLog(testContext);
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	server.postResults.push(
		new webApi.WebAPIPlatformError({ ok: false, error: "internal_error" }),
	);
	await restartAfter(60_000);
	await server.stopServer();
	const { blockId } = lunchMessageActions(server.messagePosts[0]);
	server.historyResults.push({
		ok: true,
		messages: [
			{
				bot_id: "B1",
				ts: "1797584400.000001",
				blocks: [{ block_id: blockId }],
			},
		],
	});
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.historyRequests.length, 1);
	await using database = await openDatabase(server.databaseUrl);
	await database
		.updateTable("account")
		.set({ draft_order_schedule_time: null, next_draft_order_check_at: null })
		.execute();
	await restartAfter(Date.parse("2026-12-21T09:59:59.999Z") - Date.now());
	await server.stopServer();
	assert.equal(server.messageEdits.length, 0);
	const original = firstLunchUpdateInSlack(server);
	server.historyResults.push(original, original);
	server.editErrors.push(new Error("Slack connection interrupted"));
	await restartAfter(1);
	await server.stopServer();
	assert.equal(server.messageEdits.length, 1);
	await restartAfter(60_000);
	await server.stopServer();
	const removeButtons = {
		channel: "D1",
		ts: "1797584400.000001",
		text: `This update is out of date. Check Home for your current lunch plan.\n\n${original.messages[0]?.text}`,
		blocks: [],
		parse: "none",
	} satisfies webApi.ChatUpdateArguments;
	assert.deepEqual(server.messageEdits, [removeButtons, removeButtons]);
	assert.equal(server.messagePosts.length, 1);
	assert.deepEqual(await pendingLunchDates(database), []);
});

test("skipping one of two lunches marks the original message as out of date and removes its buttons without sending a new message", async (testContext) => {
	captureErrorLog(testContext);
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	await restartAfter(60_000);
	await server.stopServer();
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	const update = firstLunchUpdateInSlack(server);
	const [original] = update.messages;
	assert(original);
	await restartAfter(0);
	const skipped = await server.nextHome(
		"U1",
		homeButtonClick(home, "Skip this day"),
	);
	assert.match(JSON.stringify(skipped.blocks), /Skipped.*Chicken wrap/);
	server.historyResults.push(
		new Error("Slack history unavailable"),
		{ ok: true, messages: [{ ...original, text: "" }] },
		update,
	);
	await restartAfter(0);
	await server.stopServer();
	assert.equal(server.messageEdits.length, 0);
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.messageEdits.length, 0);
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.historyRequests.length, 3);
	for (const request of server.historyRequests) {
		assert.partialDeepStrictEqual(request, {
			channel: "D1",
			oldest: original.ts,
			latest: original.ts,
			inclusive: true,
			limit: 1,
		});
	}
	assert.equal(server.messageEdits.length, 1);
	assert.partialDeepStrictEqual(server.messageEdits[0], {
		channel: "D1",
		ts: original.ts,
		text: `This update is out of date. Check Home for your current lunch plan.\n\n${original.text}`,
	});
	const [edit] = server.messageEdits;
	assert(edit && "blocks" in edit);
	assert.deepEqual(edit.blocks, []);
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(await pendingLunchDates(database), []);
	assert.equal(server.messagePosts.length, 1);
});

test("after a restart, fuelr leaves a private lunch update alone if Slack already removed its buttons", async (testContext) => {
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	await restartAfter(60_000);
	await server.stopServer();
	const [message] = firstLunchUpdateInSlack(server).messages;
	assert(message);
	server.historyResults.push({
		ok: true,
		messages: [{ ...message, blocks: [] }],
	});
	await using database = await openDatabase(server.databaseUrl);
	await database
		.updateTable("account")
		.set({ draft_order_schedule_time: null, next_draft_order_check_at: null })
		.execute();
	await restartAfter(Date.parse("2026-12-21T10:00Z") - Date.now());
	await server.stopServer();
	assert.deepEqual(await pendingLunchDates(database), []);
	assert.equal(server.historyRequests.length, 1);
	assert.equal(server.messageEdits.length, 0);
	assert.equal(server.messagePosts.length, 1);
});

test("when Slack no longer has a private lunch update, fuelr stops trying to remove its buttons", async (testContext) => {
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	await restartAfter(60_000);
	await server.stopServer();
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	await restartAfter(0);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	server.historyResults.push(firstLunchUpdateInSlack(server));
	server.editErrors.push(
		new webApi.WebAPIPlatformError({ ok: false, error: "message_not_found" }),
	);
	await server.nextHome("U1", homeButtonClick(settings, "Turn off updates"));
	await restartAfter(0);
	await server.stopServer();
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(await pendingLunchDates(database), []);
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.messageEdits.length, 1);
	assert.equal(server.messagePosts.length, 1);
});

test("if the user turns off updates while Slack accepts a summary, fuelr removes its buttons and never sends it again", async (testContext) => {
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	const slackReply = Promise.withResolvers<webApi.ChatPostMessageResponse>();
	server.postResults.push(slackReply.promise);
	try {
		await restartAfter(60_000);
		await testContext.waitFor(() => {
			assert.equal(server.messagePosts.length, 1);
			assert.match(
				JSON.stringify(server.slackApiCalls.at(-1)?.args.view),
				/Chicken bowl/,
			);
		});
		const home = server.slackApiCalls.at(-1)?.args.view;
		assert(home?.type === "home");
		const settings = await server.nextHome(
			"U1",
			homeButtonClick(home, "Settings"),
		);
		const disabled = await server.nextHome(
			"U1",
			homeButtonClick(settings, "Turn off updates"),
		);
		assert.match(
			JSON.stringify(disabled.blocks),
			/Private lunch updates · Off/,
		);
	} finally {
		slackReply.resolve({ ok: true, channel: "D1", ts: "1797584400.000001" });
	}
	server.historyResults.push(firstLunchUpdateInSlack(server));
	await restartAfter(0);
	await server.stopServer();
	assert.equal(server.messageEdits.length, 1);
	const [edit] = server.messageEdits;
	assert(edit && "blocks" in edit);
	assert.match(edit.text ?? "", /^This update is out of date.*Home/);
	assert.equal(edit.text?.split("\n\n")[1], server.messagePosts[0]?.text);
	assert.deepEqual(edit.blocks, []);
	await restartAfter(60_000);
	await server.stopServer();
	assert.equal(server.messagePosts.length, 1);
	assert.equal(server.historyRequests.length, 1);
});

test("turning off updates in a message menu keeps scheduled drafts, and turning updates back on in Settings sends only future changes", async (testContext) => {
	const monday = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", exampleKitchen)],
	} satisfies FeedrAccountData;
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(monday),
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse({
			...mondayAndTuesdayLunches,
			upcomingCcMenus: [
				...mondayAndTuesdayLunches.upcomingCcMenus.slice(0, 2),
				lunchOnDate("2026-12-23", exampleKitchen),
			],
		}),
	);
	await restartAfter(60_000);
	await testContext.waitFor(() => assert.equal(server.messagePosts.length, 1));
	const { turnOffUpdatesSelection } = lunchMessageActions(
		server.messagePosts[0],
	);
	await server.postSignedRequest(turnOffUpdatesSelection);
	await server.stopServer();
	assert.match(
		JSON.stringify(server.slackApiCalls.at(-1)),
		/Private lunch updates are off/,
	);
	server.historyResults.push(firstLunchUpdateInSlack(server));
	await restartAfter(86_400_000);
	await server.stopServer();
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	assert.match(JSON.stringify(home.blocks), /Chicken bowl.*Chicken wrap/);
	assert.equal(server.messagePosts.length, 1);
	assert.equal(server.messageEdits.length, 1);
	await restartAfter(0);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	assert.match(
		JSON.stringify(settings.blocks),
		/Private lunch updates · Off.*still appear on Home.*Turn on updates/,
	);
	const enabled = await server.nextHome(
		"U1",
		homeButtonClick(settings, "Turn on updates"),
	);
	assert.match(
		JSON.stringify(enabled.blocks),
		/Private lunch updates · On.*prepares draft orders each day.*one message.*new or changed lunches.*Turn off updates/,
	);
	const disabled = await server.nextHome(
		"U1",
		homeButtonClick(enabled, "Turn off updates"),
	);
	const restored = await server.nextHome(
		"U1",
		homeButtonClick(disabled, "Turn on updates"),
	);
	const nextCall = server.slackApiCalls.length;
	await server.postSignedRequest(turnOffUpdatesSelection);
	await testContext.waitFor(() =>
		assert.match(
			JSON.stringify(server.slackApiCalls[nextCall]?.args.view),
			/message is out of date/,
		),
	);
	await server.nextHome("U1", homeButtonClick(restored, "Back to lunch plan"));
	await restartAfter(86_400_000);
	await server.stopServer();
	assert.equal(server.messagePosts.length, 2);
	assert.match(
		server.messagePosts[1]?.text ?? "",
		/^Draft order ready\.\nWed 23 Dec/,
	);
});

test("an unrecognised menu choice in a private message leaves lunch updates on", async (testContext) => {
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
	);
	await restartAfter(60_000);
	await restartAfter(0);
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	const { turnOffUpdatesSelection } = lunchMessageActions(
		server.messagePosts[0],
	);
	await server.postSignedRequest({
		...turnOffUpdatesSelection,
		actions: turnOffUpdatesSelection.actions.map((action) => ({
			...action,
			selected_option: { ...action.selected_option, value: "unknown" },
		})),
	});
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	assert.match(JSON.stringify(settings), /Private lunch updates · On/);
});

test("after switching Feedr accounts, choosing Turn off updates in an old message leaves the new account’s updates on", async (testContext) => {
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		...feedrSignInResponses(samFeedrUser),
	);
	await restartAfter(60_000);
	await restartAfter(0);
	const home = server.slackApiCalls.at(-1)?.args.view;
	assert(home?.type === "home");
	const { turnOffUpdatesSelection } = lunchMessageActions(
		server.messagePosts[0],
	);
	const accountSwitch = await server.startFeedrAccountSwitch(home);
	const result = await accountSwitch.submitForm({
		...(await accountSwitch.verifyCode()),
		email: "sam.patel@example.com",
	});
	assert.equal(result.status, 200);
	const newHome = server.slackApiCalls.at(-1)?.args.view;
	assert(newHome?.type === "home");
	assert.match(JSON.stringify(newHome), /Sam Patel/);
	const nextCall = server.slackApiCalls.length;
	await server.postSignedRequest(turnOffUpdatesSelection);
	await testContext.waitFor(() =>
		assert.match(
			JSON.stringify(server.slackApiCalls[nextCall]?.args.view),
			/message is out of date/,
		),
	);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(newHome, "Settings"),
	);
	assert.match(JSON.stringify(settings), /Private lunch updates · On/);
});

test("an old private message cannot open a different member’s review, add a new date, or order a replacement", async (testContext) => {
	const newWednesday = lunchOnDate("2026-12-23", exampleKitchen);
	const threeLunches = [
		...mondayAndTuesdayLunches.upcomingCcMenus.slice(0, 2),
		newWednesday,
	];
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		feedrAccountResponse(mondayAndTuesdayLunches),
		feedrAccountResponse({ ...alexFeedrUser, upcomingCcMenus: threeLunches }),
		feedrAccountResponse({
			...alexFeedrUser,
			upcomingCcMenus: [
				lunchOnDate("2026-12-21", parkDeli),
				...threeLunches.slice(1),
			],
		}),
	);
	await restartAfter(60_000);
	await server.stopServer();
	await restartAfter(0);
	const { click } = lunchMessageActions(server.messagePosts[0]);
	const otherAppClick = { ...click("Review both orders"), api_app_id: "A2" };
	assert.equal((await server.postSignedRequest(otherAppClick)).status, 401);
	for (const staleClick of [
		click("Review both orders", "U2"),
		click("Review both orders", "U1", "1797584400.000002"),
		click("Review both orders", "U1", ""),
		{
			...click("Review both orders"),
			channel: { id: "D2", name: "directmessage" },
		},
	]) {
		const unavailable = await openMessageReview(
			testContext,
			server,
			staleClick,
		);
		assert.equal(unavailable.submit, undefined);
		assert.match(JSON.stringify(unavailable.blocks), /out of date/);
	}
	const original = await openMessageReview(
		testContext,
		server,
		click("Review both orders"),
	);
	assert.equal(original.submit?.text, "Place 2 orders");
	assert.doesNotMatch(JSON.stringify(original.blocks), /Wed 23 Dec/);
	const replacement = await openMessageReview(
		testContext,
		server,
		click("Review both orders"),
	);
	assert.equal(replacement.submit, undefined);
	assert.match(JSON.stringify(replacement.blocks), /out of date/);
	server.historyResults.push(firstLunchUpdateInSlack(server));
	await restartAfter(0);
	await server.stopServer();
	assert.equal(server.messageEdits.length, 1);
	assert.equal(server.messagePosts.length, 1);
	assert.equal(server.feedrRequests.length, 5);
});

async function prepareLunchUpdatesInSlack(testContext: TestContext) {
	captureErrorLog(testContext);
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const week = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", exampleKitchen),
			lunchOnDate("2026-12-22", parkDeli),
			wednesdayMenu,
		],
		ccOrders: wednesdayOrders(orderedChickenBowl),
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses({
				...alexFeedrUser,
				ccOrders: wednesdayOrders(orderedWater),
			}),
			...Array.from({ length: 5 }, () => feedrAccountResponse(week)),
		],
	});
	await server.connectMember("U1");
	await server.stopServer();
	server.postResults.push(new webApi.WebAPIRateLimitedError(60));
	const nextCall = server.slackApiCalls.length;
	testContext.mock.timers.tick(60_000);
	await server.restartServer();
	await testContext.waitFor(() =>
		assert(server.slackApiCalls[nextCall] && server.messagePosts.length === 1),
	);
	const home = server.slackApiCalls[nextCall]?.args.view;
	assert(home?.type === "home");
	return { server, home };
}

async function pendingLunchDates(
	database: Awaited<ReturnType<typeof openDatabase>>,
) {
	const updates = await database
		.selectFrom("lunch_update")
		.select(sql<string>`to_char(delivery_date, 'Dy')`.as("weekday"))
		.orderBy("delivery_date")
		.execute();
	return updates.map((update) => update.weekday);
}

test("closing a loading review leaves all lunch updates pending, viewing Monday clears only Monday, and Refresh plan clears the rest", async (testContext) => {
	const { server, home } = await prepareLunchUpdatesInSlack(testContext);
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(await pendingLunchDates(database), ["Mon", "Tue", "Wed"]);
	server.rejectNextViewUpdate("not_found");
	const closed = await server.openLunchDialog(home, "Review order");
	assert.deepEqual(await pendingLunchDates(database), ["Mon", "Tue", "Wed"]);

	const review = await server.openLunchDialog(closed.home, "Review order");
	assert.match(
		JSON.stringify(review.dialog.blocks),
		/Mon 21 Dec.*Chicken bowl/,
	);
	assert.deepEqual(await pendingLunchDates(database), ["Tue", "Wed"]);
	await server.nextHome("U1", homeButtonClick(review.home, "Refresh plan"));
	await testContext.waitFor(async () =>
		assert.deepEqual(await pendingLunchDates(database), []),
	);
});

test("Wednesday’s order change stays pending after a group review and a rejected refresh until Slack displays it on Home", async (testContext) => {
	const { server, home } = await prepareLunchUpdatesInSlack(testContext);
	await using database = await openDatabase(server.databaseUrl);
	const review = await server.openLunchDialog(home, "Review all new orders");
	assert.match(JSON.stringify(review.dialog.blocks), /Mon 21 Dec.*Tue 22 Dec/);
	assert.deepEqual(await pendingLunchDates(database), ["Wed"]);
	server.rejectNextViewUpdate("hash_conflict", "views.publish");
	await server.nextHome("U1", homeButtonClick(review.home, "Refresh plan"));
	assert.deepEqual(await pendingLunchDates(database), ["Wed"]);
	const changedOrder = await server.openHome("U1");
	assert.match(JSON.stringify(changedOrder.blocks), /Previously Water/);
	await testContext.waitFor(async () =>
		assert.deepEqual(await pendingLunchDates(database), []),
	);
	const seenOrder = await server.openHome("U1");
	assert.doesNotMatch(JSON.stringify(seenOrder.blocks), /Previously Water/);
});

test("skipping Monday and viewing Wednesday’s changed order leave only Tuesday’s lunch update pending", async (testContext) => {
	const { server, home } = await prepareLunchUpdatesInSlack(testContext);
	await using database = await openDatabase(server.databaseUrl);
	const skipped = await server.nextHome(
		"U1",
		homeButtonClick(home, "Skip this day · Mon 21 Dec"),
	);
	assert.match(JSON.stringify(skipped.blocks), /Mon 21 Dec.*Skipped/);
	assert.deepEqual(await pendingLunchDates(database), ["Tue", "Wed"]);
	const { dialog } = await server.openLunchDialog(skipped, "View order");
	assert.match(
		JSON.stringify(dialog.blocks),
		/Wed 23 Dec.*Chicken bowl.*Previously Water/,
	);
	assert.deepEqual(await pendingLunchDates(database), ["Tue"]);
});

test("A scheduled check saves Monday’s draft, keeps Wednesday’s order, and retries Tuesday’s missing menu after a restart without a visit to Home", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const monday = lunchOnDate("2026-12-21", exampleKitchen);
	const tuesday = lunchOnDate("2026-12-22", parkDeli);
	const week = {
		...alexFeedrUser,
		upcomingCcMenus: [monday, tuesday, wednesdayMenu],
		ccOrders: wednesdayOrders(orderedWater),
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			feedrAccountResponse({
				...week,
				upcomingCcMenus: [monday, { date: tuesday.date }, wednesdayMenu],
			}),
			feedrAccountResponse(week),
		],
	});
	const initial = await server.connectMember("U1");
	assert.doesNotMatch(JSON.stringify(initial), /Chicken bowl|Chicken wrap/);
	await using database = await openDatabase(server.databaseUrl);
	const nextCheck = async () =>
		(
			await database
				.selectFrom("account")
				.select("next_draft_order_check_at")
				.executeTakeFirstOrThrow()
		).next_draft_order_check_at;
	assert.deepEqual(await nextCheck(), new Date("2026-12-18T09:00Z"));
	await server.stopServer();
	testContext.mock.timers.tick(60_000);
	await server.restartServer();
	await server.stopServer();
	const partialHome = JSON.stringify(server.slackApiCalls.at(-1)?.args.view);
	assert.match(readLog(), /failedLunchChecks: 1.*failedHomeUpdates: 0/);
	assert.match(
		partialHome,
		/Mon 21 Dec.*Chicken bowl.*Tue 22 Dec.*Wed 23 Dec.*Ordered on Feedr.*Water/,
	);
	assert.doesNotMatch(partialHome, /Chicken wrap/);
	assert.equal(
		(
			await database
				.selectFrom("lunch")
				.select("draft_order")
				.where("draft_order", "is not", null)
				.execute()
		).length,
		1,
	);
	assert.deepEqual(await nextCheck(), new Date("2026-12-18T09:05Z"));

	testContext.mock.timers.tick(4 * 60_000);
	await server.restartServer();
	await server.stopServer();
	assert.equal(server.feedrRequests.length, 3);
	testContext.mock.timers.tick(60_000);
	await server.restartServer();
	await server.stopServer();
	assert.match(
		JSON.stringify(server.slackApiCalls.at(-1)?.args.view),
		/Mon 21 Dec.*Chicken bowl.*Tue 22 Dec.*Chicken wrap.*Wed 23 Dec.*Ordered on Feedr.*Water/,
	);
	assert.deepEqual(await nextCheck(), new Date("2026-12-19T09:00Z"));
	assert.equal(server.feedrRequests.length, 4);
	for (const request of server.feedrRequests.slice(1))
		assert.match(await request.text(), /"query":"query /);
});

test("when Monday’s cutoff passes during a menu outage, fuelr keeps retrying Tuesday until it has a draft, then waits until tomorrow", async (testContext) => {
	captureErrorLog(testContext);
	const monday = lunchOnDate("2026-12-21", exampleKitchen);
	const delivery = monday.lunch.timeslots[0];
	assert(delivery);
	delivery.ordersCloseTime = "2026-12-18T09:03:00Z";
	const tuesday = lunchOnDate("2026-12-22", parkDeli);
	const week = {
		...alexFeedrUser,
		upcomingCcMenus: [monday, tuesday],
	} satisfies FeedrAccountData;
	function missingMainMenus(...dayIndexes: number[]) {
		return Response.json({
			data: { me: week },
			errors: dayIndexes.map((index) => ({
				path: [
					"me",
					"upcomingCcMenus",
					index,
					"lunch",
					"timeslots",
					0,
					"vendorMenus",
					0,
					"main",
				],
			})),
		});
	}
	const { server, restartAfter } = await connectBeforeDelivery(
		testContext,
		missingMainMenus(0, 1),
		missingMainMenus(0, 1),
		missingMainMenus(0),
	);
	await using database = await openDatabase(server.databaseUrl);
	const schedule = database
		.selectFrom("account")
		.select("next_draft_order_check_at");
	async function checkAfter(minutes: number, expectedNextCheck: string) {
		await restartAfter(minutes * 60_000);
		await server.stopServer();
		const { next_draft_order_check_at } =
			await schedule.executeTakeFirstOrThrow();
		assert.deepEqual(next_draft_order_check_at, new Date(expectedNextCheck));
		return JSON.stringify(server.slackApiCalls.at(-1)?.args.view);
	}
	const beforeCutoff = await checkAfter(1, "2026-12-18T09:05Z");
	assert.doesNotMatch(beforeCutoff, /Ordering ended|Chicken bowl|Chicken wrap/);
	const afterCutoff = await checkAfter(5, "2026-12-18T09:10Z");
	assert.match(afterCutoff, /Mon 21 Dec.*Ordering ended.*Tue 22 Dec/);
	assert.doesNotMatch(afterCutoff, /Chicken bowl|Chicken wrap/);
	const tuesdayRecovered = await checkAfter(5, "2026-12-19T09:00Z");
	assert.match(
		tuesdayRecovered,
		/Mon 21 Dec.*Ordering ended.*Tue 22 Dec.*Draft order.*Chicken wrap/,
	);
	assert.doesNotMatch(tuesdayRecovered, /Chicken bowl/);
});

test("if the user cancels Tuesday’s order on Feedr while fuelr is stopped, restarting after 09:00 catches up once without replacing the order", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const original = weekWithTuesdayOrder([wrapOrderedOnTuesday]);
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(original),
			feedrAccountResponse(weekWithWednesdayOrder),
		],
	});
	const previousHome = await server.connectMember("U1");
	assert.match(
		JSON.stringify(previousHome),
		/Tue 22 Dec.*Ordered on Feedr.*Chicken wrap/,
	);
	await server.stopServer();
	testContext.mock.timers.tick(11 * 60_000);
	await server.restartServer();
	await server.stopServer();
	const updatedHome = server.slackApiCalls.at(-1)?.args.view;
	assert(updatedHome?.type === "home");
	assert.match(
		JSON.stringify(updatedHome),
		/Tue 22 Dec.*Cancelled on Feedr.*Plan this day.*Wed 23 Dec.*Ordered on Feedr.*Water.*Thu 24 Dec.*Draft order/,
	);
	assert.doesNotMatch(JSON.stringify(updatedHome), /Chicken wrap/);
	assert.equal(server.feedrRequests.length, 3);
	await using database = await openDatabase(server.databaseUrl);
	const schedule = database
		.selectFrom("account")
		.select(["plan_revision", "next_draft_order_check_at"]);
	const afterCatchUp = await schedule.executeTakeFirstOrThrow();
	assert.deepEqual(
		afterCatchUp.next_draft_order_check_at,
		new Date("2026-12-19T09:00Z"),
	);
	testContext.mock.timers.tick(15_000);
	await server.restartServer();
	await server.stopServer();
	assert.deepEqual(await schedule.executeTakeFirstOrThrow(), afterCatchUp);
	assert.equal(server.feedrRequests.length, 3);
});

test("Turning off the draft order schedule stops a retry after a Feedr outage and leaves Home and Refresh plan working", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const monday = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", exampleKitchen)],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			new Response(null, { status: 503 }),
			feedrAccountResponse(monday),
			feedrAccountResponse(monday),
			feedrAccountResponse(monday),
		],
	});
	const initial = await server.connectMember("U1");
	const editor = await server.openDraftOrderSchedule(initial);
	await server.stopServer();
	testContext.mock.timers.tick(60_000);
	await server.restartServer();
	await testContext.waitFor(() =>
		assert.match(
			JSON.stringify(server.slackApiCalls.at(-1)?.args.view),
			/try again in a few minutes/,
		),
	);
	const disabled = await server.nextDialog(
		dialogButtonClick(editor, "Turn off schedule"),
		"views.update",
	);
	assert.match(readLog(), /failedLunchChecks: 1.*failedHomeUpdates: 0/);
	assert.doesNotMatch(readLog(), /Could not load lunch data/);
	assert.match(
		JSON.stringify(disabled.blocks),
		/Your draft order schedule is off.*open Home or choose Refresh plan.*private lunch update/,
	);
	await server.stopServer();
	testContext.mock.timers.tick(5 * 60_000);
	await server.restartServer();
	const home = await server.openHome("U1");
	assert.match(JSON.stringify(home.blocks), /Chicken bowl/);
	const refreshed = await server.nextHome(
		"U1",
		homeButtonClick(home, "Refresh plan"),
	);
	assert.match(JSON.stringify(refreshed.blocks), /Chicken bowl/);
	assert.equal(server.feedrRequests.length, 5);
	const off = await server.openDraftOrderSchedule(refreshed);
	assert.match(JSON.stringify(off.blocks), /Your draft order schedule is off/);
	assert.equal(off.submit?.text, "Turn on");
	const enabled = await server.nextDialog(
		saveDraftOrderSchedulePayload(off, "09:15"),
		"views.update",
	);
	assert.match(
		JSON.stringify(enabled.blocks),
		/every day at .*09:15.*London time/,
	);
	await server.nextHome("U1", homeButtonClick(refreshed, "Refresh plan"));
	await using database = await openDatabase(server.databaseUrl);
	const schedule = await database
		.selectFrom("account")
		.select("next_draft_order_check_at")
		.executeTakeFirstOrThrow();
	assert.deepEqual(
		schedule.next_draft_order_check_at,
		new Date("2026-12-18T09:15Z"),
	);
});

test("Skipping Monday while the daily check is running updates Home and a missing menu for that skipped day does not start a retry", async (testContext) => {
	captureErrorLog(testContext);
	testContext.mock.timers.enable({
		apis: ["Date", "setInterval"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const monday = lunchOnDate("2026-12-21", exampleKitchen);
	const week = {
		...alexFeedrUser,
		upcomingCcMenus: [monday],
	} satisfies FeedrAccountData;
	const pendingMenu = Promise.withResolvers<Response>();
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(week),
			pendingMenu.promise,
			feedrAccountResponse(week),
			feedrAccountResponse({
				...week,
				upcomingCcMenus: [{ date: monday.date }],
			}),
		],
	});
	const initial = await server.connectMember("U1");
	const firstUpdate = server.slackApiCalls.length;
	testContext.mock.timers.tick(60_000);
	try {
		await testContext.waitFor(() =>
			assert.equal(server.feedrRequests.length, 3),
		);
		await server.postSignedRequest(homeButtonClick(initial, "Skip this day"));
	} finally {
		pendingMenu.resolve(feedrAccountResponse(week));
	}
	await testContext.waitFor(() =>
		assert(server.slackApiCalls[firstUpdate + 1]),
	);
	const latest = server.slackApiCalls.at(-1);
	assert(latest?.method === "views.publish" && "user_id" in latest.args);
	assert.equal(latest.args.hash, undefined);
	assert.match(
		JSON.stringify(latest.args.view),
		/Mon 21 Dec.*Skipped.*Plan this day/,
	);
	assert.doesNotMatch(JSON.stringify(latest.args.view), /Review order/);
	const editor = await server.openDraftOrderSchedule(initial);
	await server.nextDialog(
		saveDraftOrderSchedulePayload(editor, "09:01"),
		"views.update",
	);
	testContext.mock.timers.tick(60_000);
	await server.stopServer();
	assert.equal(server.feedrRequests.length, 5);
	await using database = await openDatabase(server.databaseUrl);
	const schedule = await database
		.selectFrom("account")
		.select("next_draft_order_check_at")
		.executeTakeFirstOrThrow();
	assert.deepEqual(
		schedule.next_draft_order_check_at,
		new Date("2026-12-19T09:01Z"),
	);
	const lunch = await database
		.selectFrom("lunch")
		.select("plan_lunch_on_date")
		.executeTakeFirstOrThrow();
	assert.equal(lunch.plan_lunch_on_date, false);
});

test("Moving the daily check to 09:05 while Feedr replies at 09:00 discards the old drafts even when the new time matches the retry", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date", "setInterval"],
		now: new Date("2026-12-18T08:59Z"),
	});
	const pendingMenu = Promise.withResolvers<Response>();
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			pendingMenu.promise,
			feedrAccountResponse(accountWithMains),
		],
	});
	const home = await server.connectMember("U1");
	const editor = await server.openDraftOrderSchedule(home);
	testContext.mock.timers.tick(60_000);
	try {
		await testContext.waitFor(() =>
			assert.equal(server.feedrRequests.length, 3),
		);
		await server.nextDialog(
			saveDraftOrderSchedulePayload(editor, "09:05"),
			"views.update",
		);
	} finally {
		pendingMenu.resolve(feedrAccountResponse(accountWithMains));
	}
	await server.stopServer();
	assert.equal(server.slackApiCalls.at(-1)?.method, "views.update");
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("lunch").select("draft_order").execute(),
		[],
	);
	testContext.mock.timers.tick(5 * 60_000);
	await server.restartServer();
	await server.stopServer();
	assert.match(
		JSON.stringify(server.slackApiCalls.at(-1)?.args.view),
		/Chicken bowl.*Review order/,
	);
});

test("after reconnecting Feedr, fuelr ignores an old schedule form and prepares draft orders at the saved time", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date", "setInterval"],
		now: planLoadedAt,
	});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			...feedrSignInResponses(),
			feedrAccountResponse(accountWithMains),
		],
	});
	const home = await server.connectMember("U1");
	const editor = await server.openDraftOrderSchedule(home);
	await server.nextDialog(
		saveDraftOrderSchedulePayload(editor, "09:01"),
		"views.update",
	);
	const scheduleBeforeDisconnect = await server.openDraftOrderSchedule(home);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	await server.nextHome("U1", homeButtonClick(settings, "Disconnect Feedr"));
	const reconnectedHome = await server.connectMember("U1");
	assert.doesNotMatch(JSON.stringify(reconnectedHome), /Chicken bowl/);
	const rejectedChange = await server.nextDialog(
		saveDraftOrderSchedulePayload(scheduleBeforeDisconnect, "10:00"),
		"views.update",
	);
	assert.equal(rejectedChange.title.text, "Check your schedule");
	testContext.mock.timers.tick(60_000);
	await server.stopServer();
	assert.match(
		JSON.stringify(server.slackApiCalls.at(-1)?.args.view),
		/Chicken bowl.*Review order/,
	);
});

test("if the user turned off scheduled draft orders, reconnecting Feedr leaves the schedule off", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			...feedrSignInResponses(accountWithMains),
		],
	});
	const home = await server.connectMember("U1");
	const editor = await server.openDraftOrderSchedule(home);
	await server.nextDialog(
		dialogButtonClick(editor, "Turn off schedule"),
		"views.update",
	);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	await server.nextHome("U1", homeButtonClick(settings, "Disconnect Feedr"));
	const reconnectedHome = await server.connectMember("U1");
	assert.match(JSON.stringify(reconnectedHome), /Chicken bowl.*Review order/);
	const schedule = await server.openDraftOrderSchedule(reconnectedHome);
	assert.equal(schedule.submit?.text, "Turn on");
	assert.match(
		JSON.stringify(schedule.blocks),
		/Your draft order schedule is off/,
	);
});

test("An expired Feedr sign-in pauses daily checks until the user reconnects and keeps the time they chose", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date", "setInterval"],
		now: planLoadedAt,
	});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			new Response(null, { status: 401 }),
			Response.json({ __type: "NotAuthorizedException" }, { status: 400 }),
			...feedrSignInResponses(accountWithMains),
		],
	});
	const home = await server.connectMember("U1");
	const editor = await server.openDraftOrderSchedule(home);
	await server.nextDialog(
		saveDraftOrderSchedulePayload(editor, "09:01"),
		"views.update",
	);
	testContext.mock.timers.tick(60_000);
	await server.stopServer();
	const paused = server.slackApiCalls.at(-1)?.args.view;
	assert(paused?.type === "home");
	assert.match(JSON.stringify(paused), /sign-in expired.*Reconnect Feedr/);
	assert.equal(homeButton(paused, "Reconnect Feedr").url, undefined);
	await using database = await openDatabase(server.databaseUrl);
	const schedule = database
		.selectFrom("account")
		.select(["draft_order_schedule_time", "next_draft_order_check_at"]);
	assert.deepEqual(await schedule.executeTakeFirstOrThrow(), {
		draft_order_schedule_time: "09:01:00",
		next_draft_order_check_at: null,
	});
	testContext.mock.timers.tick(5 * 60_000);
	await server.restartServer();
	const reconnectPrompt = await server.nextHome(
		"U1",
		homeButtonClick(paused, "Reconnect Feedr"),
	);
	const reconnect = server.signInFromHome(reconnectPrompt, "Reconnect Feedr");
	assert.equal(server.feedrRequests.length, 4);
	assert.equal(
		(await reconnect.submitForm(await reconnect.verifyCode())).status,
		200,
	);
	assert.match(
		JSON.stringify(server.slackApiCalls.at(-1)?.args.view),
		/Chicken bowl/,
	);
	assert.deepEqual(await schedule.executeTakeFirstOrThrow(), {
		draft_order_schedule_time: "09:01:00",
		next_draft_order_check_at: new Date("2026-12-19T09:01Z"),
	});
});

test("Weekend deliveries start off the schedule and can be added for one date or every week", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const weekend = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-19", exampleKitchen),
			lunchOnDate("2026-12-20", parkDeli),
		],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(weekend),
			...Array.from({ length: 4 }, () => feedrAccountResponse(weekend)),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(
		JSON.stringify(home.blocks),
		/Sat 19 Dec.*Not an office day.*Sun 20 Dec.*Not an office day/,
	);
	assert.doesNotMatch(JSON.stringify(home.blocks), /Review order/);

	const saturday = await server.openLunchDialog(home, "View details");
	const planned = await server.planDayFromDialog(saturday.dialog);
	assert.match(JSON.stringify(planned.dialog), /Review order.*Chicken bowl/);
	assert.match(
		JSON.stringify(planned.home),
		/Sat 19 Dec.*Draft order.*Sun 20 Dec.*Not an office day/,
	);

	const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
	async function setOfficeDays(
		plan: HomeView,
		days: string[],
		expectedSummary: string,
	) {
		const editor = await server.openOfficeDays(plan);
		const nextCall = server.slackApiCalls.length;
		await server.postSignedRequest(saveOfficeDaysPayload(editor, days));
		await testContext.waitFor(() => assert(server.slackApiCalls[nextCall + 1]));
		const confirmation = server.slackApiCalls[nextCall]?.args.view;
		assert(
			confirmation?.type === "modal" &&
				JSON.stringify(confirmation.blocks).includes(expectedSummary),
		);
		const updated = server.slackApiCalls[nextCall + 1]?.args.view;
		assert(updated?.type === "home");
		return updated;
	}
	const allDays = await setOfficeDays(
		planned.home,
		[...weekdays, "Saturday", "Sunday"],
		"Monday to Sunday",
	);
	assert.match(
		JSON.stringify(allDays),
		/Sat 19 Dec.*Chicken bowl.*Sun 20 Dec.*Chicken wrap/,
	);
	const weekdaysOnly = await setOfficeDays(
		allDays,
		weekdays,
		"Monday to Friday",
	);
	assert.match(
		JSON.stringify(weekdaysOnly),
		/Sat 19 Dec.*Chicken bowl.*Sun 20 Dec.*Not an office day/,
	);
});

test("saving Monday as the only office day while its menu is unavailable keeps Wednesday’s order and offers a retry", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const week = weekWithWednesdayOrder;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(week),
			Response.json({
				data: { me: week },
				errors: [{ path: ["me", "upcomingCcMenus", 0, "lunch"] }],
			}),
			feedrAccountResponse(week),
		],
	});
	const plan = await server.connectMember("U1");
	assert.match(JSON.stringify(plan), /Tue 22 Dec.*Chicken wrap/);
	const editor = await server.openOfficeDays(plan);
	const nextCall = server.slackApiCalls.length;
	await server.postSignedRequest(saveOfficeDaysPayload(editor, ["Monday"]));
	await testContext.waitFor(() => assert(server.slackApiCalls[nextCall + 1]));
	const confirmation = server.slackApiCalls[nextCall]?.args.view;
	assert.match(
		JSON.stringify(confirmation),
		/Office days saved.*Monday.*Wed 23 Dec.*Still ordered on Feedr · £1.*Water.*Try again on Home/,
	);
	const partialPlan = server.slackApiCalls[nextCall + 1]?.args.view;
	assert(partialPlan?.type === "home");
	assert.match(
		JSON.stringify(partialPlan),
		/Mon 21 Dec.*Couldn’t check lunch.*Tue 22 Dec.*Not an office day.*Wed 23 Dec.*Ordered on Feedr.*Water/,
	);
	const recovered = await server.nextHome(
		"U1",
		homeButtonClick(partialPlan, "Try again"),
	);
	assert.match(
		JSON.stringify(recovered),
		/Mon 21 Dec.*Chicken bowl.*Tue 22 Dec.*Not an office day.*Wed 23 Dec.*Ordered on Feedr.*Water/,
	);
	assert.doesNotMatch(JSON.stringify(recovered), /Chicken wrap|Try again/);
});

for (const setting of ["office days", "nutrition goals"] as const) {
	test(`saving ${setting} without edits leaves Wednesday’s draft order unchanged and makes no further Feedr requests`, async (testContext) => {
		testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
		const server = await startTestServer(testContext, {
			feedrResponses: [
				...feedrSignInResponses(accountBeforePurchase),
				feedrAccountResponse(accountBeforePurchase),
			],
		});
		const plan = await server.connectMember("U1");
		await using database = await openDatabase(server.databaseUrl);
		let submission: ReturnType<typeof modalSubmission>;
		if (setting === "office days") {
			submission = saveOfficeDaysPayload(await server.openOfficeDays(plan), [
				"Monday",
				"Tuesday",
				"Wednesday",
				"Thursday",
				"Friday",
			]);
		} else {
			const defaultGoals = [
				{ nutrient: "protein", target: 45 },
			] satisfies NutritionGoal[];
			await database
				.updateTable("account")
				.set({ nutrition_goals: JSON.stringify(defaultGoals) })
				.execute();
			const wednesday = await server.openGoalEditor(plan, "first lunch");
			assert.match(
				JSON.stringify(wednesday.blocks),
				/Wed 23 Dec.*"initial_value":"45"/,
			);
			submission = saveGoalsPayload(wednesday, {
				"2026-12-23_protein": {
					goal_amount: { type: "number_input", value: "45" },
				},
			});
		}
		const savedPlan = database
			.selectFrom("lunch")
			.innerJoin("account", "account.id", "lunch.account_id")
			.select([
				"office_days",
				"nutrition_goals",
				"plan_revision",
				"draft_order",
				"nutrition_goals_override",
			]);
		const beforeSave = await savedPlan.executeTakeFirstOrThrow();
		assert(beforeSave.draft_order);
		assert.equal(beforeSave.nutrition_goals_override, null);
		const feedrReads = server.feedrRequests.length;
		const result = await server.postSignedRequest(submission);
		assert.equal(result.status, 200);
		assert.equal(await result.text(), "");
		await server.stopServer();
		assert.equal(server.feedrRequests.length, feedrReads);
		assert.deepEqual(await savedPlan.executeTakeFirstOrThrow(), beforeSave);
	});
}

test("Clearing all office days removes draft orders, keeps Wednesday’s Feedr order visible, and lets the user add one Monday", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", exampleKitchen),
			lunchOnDate("2026-12-23", exampleKitchen),
			lunchOnDate("2026-12-28", parkDeli),
		],
		ccOrders: wednesdayOrders(orderedWater),
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
		],
	});
	const home = await server.connectMember("U1");
	assert.equal(
		homeButtons(home).filter((button) => button.text.text === "Skip this day")
			.length,
		2,
	);
	const mac = await server.openOfficeDays(home);
	const phone = await server.openOfficeDays(home);
	const week = mac.blocks[0];
	assert(
		week?.type === "input" &&
			"element" in week &&
			week.element.type === "checkboxes",
	);
	assert.deepEqual(
		week.element.initial_options?.map((option) => option.text.text),
		["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
	);
	const saveIndex = server.slackApiCalls.length;
	const response = await server.postSignedRequest(
		saveOfficeDaysPayload(phone, []),
	);
	assert.equal(response.status, 200);
	await testContext.waitFor(() => assert(server.slackApiCalls[saveIndex + 1]));
	const confirmation = server.slackApiCalls[saveIndex]?.args.view;
	assert(confirmation?.type === "modal");
	assert.match(
		JSON.stringify(confirmation.blocks),
		/No regular office days.*Wed 23 Dec.*Still ordered on Feedr · £1.*Water/,
	);
	const noOfficeDays = server.slackApiCalls[saveIndex + 1]?.args.view;
	assert(noOfficeDays?.type === "home");
	assert.match(
		JSON.stringify(noOfficeDays.blocks),
		/Mon 21 Dec.*Not an office day.*Wed 23 Dec.*Ordered on Feedr.*Water.*Mon 28 Dec.*Not an office day/,
	);
	assert.doesNotMatch(
		JSON.stringify(noOfficeDays.blocks),
		/Review order|Skip this day|Chicken bowl|Chicken wrap/,
	);
	const macSaveIndex = server.slackApiCalls.length;
	await server.postSignedRequest(saveOfficeDaysPayload(mac, ["Monday"]));
	await testContext.waitFor(() => assert(server.slackApiCalls[macSaveIndex]));
	assert.match(
		JSON.stringify(server.slackApiCalls[macSaveIndex]?.args.view),
		/Changes not saved.*out of date.*Office days/,
	);
	const oneMonday = await server.nextHome(
		"U1",
		homeButtonClick(noOfficeDays, "Plan this day · Mon 21 Dec"),
	);
	assert.match(
		JSON.stringify(oneMonday.blocks),
		/Mon 21 Dec.*Chicken bowl.*Review order.*Wed 23 Dec.*Water.*Mon 28 Dec.*Not an office day/,
	);
	await server.restartServer();
	const afterRestart = await server.openHome("U1");
	assert.match(
		JSON.stringify(afterRestart.blocks),
		/Mon 21 Dec.*Chicken bowl.*Mon 28 Dec.*Not an office day/,
	);
	const saved = await server.openOfficeDays(afterRestart);
	assert.doesNotMatch(JSON.stringify(saved.blocks), /initial_options/);
});

test("A skipped Monday stays off the plan until the user restores it, even if another device repeats Skip this day", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const monday = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-21", exampleKitchen)],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(monday),
			...Array.from({ length: 4 }, () => feedrAccountResponse(monday)),
			feedrAccountResponse({
				...monday,
				upcomingCcMenus: [lunchOnDate("2026-12-21", parkDeli)],
			}),
		],
	});
	const home = await server.connectMember("U1");
	const skip = homeButtonClick(home, "Skip this day");
	const skipped = await server.nextHome("U1", skip);
	assert.match(
		JSON.stringify(skipped.blocks),
		/Skipped.*View details.*Plan this day/,
	);
	assert.doesNotMatch(
		JSON.stringify(skipped.blocks),
		/Chicken bowl|Review order|Edit nutrition goals/,
	);
	const stillSkipped = await server.nextHome("U1", skip);
	const { dialog, home: refreshed } = await server.openLunchDialog(
		stillSkipped,
		"View details",
	);
	assert.match(
		JSON.stringify(dialog.blocks),
		/skipped lunch.*Plan this day.*Full menu/,
	);
	const restored = await server.nextHome(
		"U1",
		homeButtonClick(refreshed, "Plan this day"),
	);
	assert.match(JSON.stringify(restored.blocks), /Chicken wrap.*Review order/);
	assert.doesNotMatch(
		JSON.stringify(restored.blocks),
		/Chicken bowl|Example Kitchen|Previous draft order/,
	);
});

const accountAwaitingWednesdayMenu = {
	...alexFeedrUser,
	upcomingCcMenus: [
		{ date: wednesdayMenu.date, lunch: { menuIsPublished: false } },
	],
} satisfies FeedrAccountData;

test("When the user restores Wednesday before Feedr publishes the menu, Slack shows Waiting for menu without offering a review", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountAwaitingWednesdayMenu),
			...Array.from({ length: 3 }, () =>
				feedrAccountResponse(accountAwaitingWednesdayMenu),
			),
		],
	});
	const home = await server.connectMember("U1");
	const skipped = await server.nextHome(
		"U1",
		homeButtonClick(home, "Skip this day"),
	);
	const details = await server.openLunchDialog(skipped, "View details");
	assert.doesNotMatch(JSON.stringify(details.dialog.blocks), /Full menu/);
	const restored = await server.planDayFromDialog(details.dialog);
	assert.match(
		JSON.stringify(restored.home),
		/Waiting for menu.*Skip this day/,
	);
	assert.match(
		JSON.stringify(restored.dialog),
		/Feedr hasn’t published Wednesday’s menu/,
	);
	assert.doesNotMatch(
		JSON.stringify(restored),
		/Plan this day|Full menu|Place order|Review order/,
	);
});

test("Skipping Wednesday before its menu appears prevents a draft but still shows a lunch ordered on Feedr", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountAwaitingWednesdayMenu),
			feedrAccountResponse(accountAwaitingWednesdayMenu),
			feedrAccountResponse(accountBeforePurchase),
			feedrAccountResponse(accountAfterPurchase),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home.blocks), /Waiting for menu/);
	const skipped = await server.nextHome(
		"U1",
		homeButtonClick(home, "Skip this day"),
	);
	assert.match(JSON.stringify(skipped.blocks), /Skipped.*Plan this day/);
	const published = await server.openHome("U1");
	assert.match(
		JSON.stringify(published.blocks),
		/Skipped.*Order by.*Plan this day/,
	);
	assert.doesNotMatch(
		JSON.stringify(published.blocks),
		/Review order|day to review/,
	);
	const ordered = await server.openHome("U1");
	assert.match(
		JSON.stringify(ordered.blocks),
		/Ordered on Feedr.*Chicken bowl.*£5 credit left/,
	);
	assert.doesNotMatch(
		JSON.stringify(ordered.blocks),
		/Skipped|Plan this day|Skip this day/,
	);
});

test("A missing weekday selection in Slack’s request or a failed Feedr check leaves the user’s office days unchanged", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountBeforePurchase),
			new Response(null, { status: 503 }),
			new Response(null, { status: 503 }),
			feedrAccountResponse(accountBeforePurchase),
		],
	});
	const home = await server.connectMember("U1");
	const editor = await server.openOfficeDays(home);
	const incomplete = await server.postSignedRequest(
		modalSubmission(editor, {}),
	);
	assert.match(
		await incomplete.text(),
		/Changes not saved.*reopen Settings → Office days/,
	);
	const retryEditor = await server.openOfficeDays(home);
	const saveIndex = server.slackApiCalls.length;
	await server.postSignedRequest(
		saveOfficeDaysPayload(retryEditor, ["Monday"]),
	);
	await testContext.waitFor(() => assert(server.slackApiCalls[saveIndex]));
	assert.match(
		JSON.stringify(server.slackApiCalls[saveIndex]?.args.view),
		/Changes not saved.*couldn’t check Feedr.*Office days/,
	);
	const unavailable = await server.nextHome(
		"U1",
		homeButtonClick(home, "Skip this day"),
	);
	assert.match(
		JSON.stringify(unavailable.blocks),
		/Couldn’t check Feedr.*hasn’t changed.*Try again/,
	);
	const recovered = await server.nextHome(
		"U1",
		homeButtonClick(unavailable, "Try again"),
	);
	assert.match(
		JSON.stringify(recovered.blocks),
		/Wed 23 Dec.*Draft order.*Chicken bowl.*Skip this day/,
	);
});

test("Plan this day in a cancellation dialog opens a fresh review and leaves the order unplaced", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountAfterPurchase),
			feedrAccountResponse(accountBeforePurchase),
			feedrAccountResponse(accountBeforePurchase),
		],
	});
	const home = await server.connectMember("U1");
	const cancellation = await server.openLunchDialog(home, "View order");
	assert.equal(cancellation.dialog.title.text, "Cancelled on Feedr");
	assert.deepEqual(
		cancellation.dialog.blocks
			.flatMap(buttonsInBlock)
			.map((button) => button.text.text),
		["Plan this day", "Full menu"],
	);
	assert.equal(cancellation.dialog.submit, undefined);
	const replacement = await server.planDayFromDialog(cancellation.dialog);
	assert.equal(replacement.dialog.title.text, "Review order");
	assert.equal(replacement.dialog.submit?.text, "Place order");
	assert(replacement.dialog.external_id);
	assert.match(
		JSON.stringify(replacement.dialog.blocks),
		/Chicken bowl.*Rice.*£13/,
	);
	assert.doesNotMatch(
		JSON.stringify(replacement.dialog.blocks),
		/Plan this day|Skip this day/,
	);
	assert.match(
		JSON.stringify(replacement.home),
		/Draft order.*Chicken bowl.*Review order/,
	);
	for (const request of server.feedrRequests.slice(1))
		assert.match(await request.text(), /"query":"query /);
});

test("When the deadline passes, a cancellation dialog no longer offers to plan a replacement lunch", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-23T09:59:59Z"),
	});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountAfterPurchase),
			feedrAccountResponse(accountBeforePurchase),
		],
	});
	const home = await server.connectMember("U1");
	testContext.mock.timers.setTime(Date.parse("2026-12-23T10:00:00Z"));
	const cancellation = await server.openLunchDialog(home, "View order");
	assert.equal(cancellation.dialog.title.text, "Cancelled on Feedr");
	assert.doesNotMatch(
		JSON.stringify(cancellation),
		/Plan this day|Skip this day|Place order/,
	);
});

test("A lunch cancelled on Feedr gets a replacement draft only after the user chooses Plan this day", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountAfterPurchase),
			...Array.from({ length: 3 }, () =>
				feedrAccountResponse(accountBeforePurchase),
			),
		],
	});
	const home = await server.connectMember("U1");
	const cancellation = await server.nextHome(
		"U1",
		homeButtonClick(home, "Refresh plan"),
	);
	assert.match(
		JSON.stringify(cancellation.blocks),
		/Cancelled on Feedr.*Plan this day/,
	);
	const replacement = await server.nextHome(
		"U1",
		homeButtonClick(cancellation, "Plan this day"),
	);
	assert.match(
		JSON.stringify(replacement.blocks),
		/Draft order.*Chicken bowl.*Review order/,
	);
	assert.doesNotMatch(
		JSON.stringify((await server.openHome("U1")).blocks),
		/Cancelled on Feedr/,
	);
	for (const request of server.feedrRequests.slice(1))
		assert.match(await request.text(), /"query":"query /);
});

test("After a substitution, cancellation, and restart, an old Plan this day button shows the new Feedr order", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const salad = {
		...orderedChickenBowl,
		id: 103,
		name: "Lentil salad",
		price: 11,
		liveMenuItem: null,
		options: { items: [] },
	};
	const cancelled = { ...alexFeedrUser, upcomingCcMenus: [wednesdayMenu] };
	const newOrder = {
		...alexFeedrUser,
		ccOrders: wednesdayOrders(orderedWater),
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse({
				...alexFeedrUser,
				ccOrders: wednesdayOrders(orderedChickenBowl),
			}),
			feedrAccountResponse({
				...alexFeedrUser,
				ccOrders: wednesdayOrders(salad),
			}),
			feedrAccountResponse(cancelled),
			feedrAccountResponse(cancelled),
			feedrAccountResponse(newOrder),
			feedrAccountResponse(newOrder),
		],
	});
	const home = await server.connectMember("U1");
	const nextHome = await server.nextHome(
		"U1",
		homeButtonClick(home, "Refresh plan"),
	);
	assert.match(
		JSON.stringify(nextHome),
		/Ordered on Feedr.*Lentil salad.*£11.*Previously.*Chicken bowl/,
	);
	const cancellation = await server.openLunchDialog(nextHome, "View order");
	assert.match(JSON.stringify(cancellation.dialog), /Cancelled on Feedr/);
	assert.match(JSON.stringify(cancellation.home), /Cancelled on Feedr/);
	assert.doesNotMatch(
		JSON.stringify(cancellation.home),
		/Lentil salad|View order/,
	);
	await server.restartServer();
	const afterRestart = await server.openHome("U1");
	assert.match(JSON.stringify(afterRestart), /Wed 23 Dec.*Cancelled on Feedr/);
	assert.doesNotMatch(
		JSON.stringify(afterRestart),
		/Review order|View order|Open for orders|Lentil salad/,
	);
	const { dialog: order, home: laterOrder } = await server.planDayFromDialog(
		cancellation.dialog,
	);
	assert.equal(order.title.text, "Ordered on Feedr");
	assert.match(JSON.stringify(order.blocks), /Water · £1/);
	assert.doesNotMatch(
		JSON.stringify(order),
		/Plan this day|Place order|Review order/,
	);
	assert.match(
		JSON.stringify(laterOrder),
		/Wed 23 Dec.*Ordered on Feedr.*Water.*£1/,
	);
	assert.doesNotMatch(
		JSON.stringify(laterOrder),
		/Cancelled on Feedr|Lentil salad/,
	);
	for (const request of server.feedrRequests.slice(1)) {
		assert.match(await request.text(), /"query":"query /);
	}
});

for (const hasMore of [false, true]) {
	const historyProblem = hasMore
		? "an empty page that promises more orders"
		: "a final page with fewer orders than promised";
	test(`when Feedr returns ${historyProblem}, Home keeps Wednesday’s order unverified and offers no second purchase`, async (testContext) => {
		testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
		const expectedOrders = 3;
		const firstPage = {
			...accountBeforePurchase,
			ccOrders: {
				pageInfo: { offset: 0, count: expectedOrders, hasMore: true },
				orders: [
					{
						date: mondayReceipt.date,
						meal: "breakfast",
						items: [orderedWater],
					},
				],
			},
		} satisfies FeedrAccountData;
		const server = await startTestServer(testContext, {
			feedrResponses: [
				...feedrSignInResponses(accountAfterPurchase),
				feedrAccountResponse(firstPage),
				feedrAccountResponse({
					...firstPage,
					ccOrders: {
						pageInfo: { offset: 1, count: expectedOrders, hasMore },
						orders: hasMore
							? []
							: [
									{
										date: tuesdayReceipt.date,
										meal: "breakfast",
										items: [wrapOrderedOnTuesday],
									},
								],
					},
				}),
				feedrAccountResponse(accountAfterPurchase),
			],
		});
		const original = await server.connectMember("U1");
		assert.match(JSON.stringify(original), /Ordered on Feedr.*Chicken bowl/);
		const unchecked = await server.openHome("U1");
		assert.match(JSON.stringify(unchecked), /Wed 23 Dec.*Couldn’t check order/);
		assert.doesNotMatch(
			JSON.stringify(unchecked),
			/Cancelled|Draft order|Review order|Plan this day/,
		);
		const recovered = await server.openHome("U1");
		assert.match(JSON.stringify(recovered), /Ordered on Feedr.*Chicken bowl/);
		assert.equal(server.feedrRequests.length, 5);
		for (const request of server.feedrRequests.slice(1))
			assert.doesNotMatch(await request.text(), /mutation /);
	});
}

test("fuelr hides an unverified order and keeps its saved items until Feedr confirms what’s still ordered", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const waterPair = { ...orderedWater, qty: 2, price: 2 };
	const user = {
		...alexFeedrUser,
		ccOrders: wednesdayOrders(waterPair, orderedChickenBowl),
	};
	const partialResponse = () =>
		Response.json({
			data: { me: user },
			errors: [{ path: ["me", "ccOrders", "orders", 0, "items"] }],
		});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(user),
			partialResponse(),
			feedrAccountResponse({ ...alexFeedrUser, ccOrders: undefined }),
			feedrAccountResponse({
				...alexFeedrUser,
				ccOrders: wednesdayOrders(waterPair),
			}),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /2 × Water.*Chicken bowl.*£17/);
	testContext.mock.timers.tick(60_000);
	const unchecked = await server.openHome("U1");
	assert.match(JSON.stringify(unchecked), /Couldn’t check order/);
	const { dialog: details } = await server.openLunchDialog(
		unchecked,
		"View details",
	);
	assert.match(
		JSON.stringify(details),
		/couldn’t verify your order.*Try again/,
	);
	assert.doesNotMatch(
		JSON.stringify(details),
		/Last checked|Chicken bowl|Water|Cancelled on Feedr|no order on Feedr/,
	);
	await using database = await openDatabase(server.databaseUrl);
	const readSavedLunch = () =>
		database
			.selectFrom("lunch")
			.select("last_verified_feedr_order")
			.executeTakeFirstOrThrow();
	const lunchAfterFailedCheck = await readSavedLunch();
	assert.partialDeepStrictEqual(
		lunchAfterFailedCheck.last_verified_feedr_order,
		{
			status: "ordered",
			items: [
				{ feedrOrderItemId: 102, quantity: 2, costPence: 200 },
				{ feedrOrderItemId: 101 },
			],
		},
	);
	const latest = await server.openHome("U1");
	assert.match(
		JSON.stringify(latest),
		/Ordered on Feedr.*2 × Water.*Example Kitchen · £2/,
	);
	const lunchAfterSuccessfulCheck = await readSavedLunch();
	const updatedOrder = lunchAfterSuccessfulCheck.last_verified_feedr_order;
	assert.equal(updatedOrder?.status, "ordered");
	assert.deepEqual(
		updatedOrder.items.map((item) => item.feedrOrderItemId),
		[102],
	);
});

test("fuelr keeps an order through its delivery day and removes it on the next day’s check", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-23T23:59:00Z"),
	});
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse({
				...alexFeedrUser,
				ccOrders: wednesdayOrders(orderedWater),
			}),
			feedrAccountResponse(),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /Wed 23 Dec.*Ordered on Feedr.*Water/);
	await using database = await openDatabase(server.databaseUrl);
	const lunches = database.selectFrom("lunch").selectAll();
	assert.equal((await lunches.execute()).length, 1);
	testContext.mock.timers.tick(60_000);
	const nextMorning = await server.openHome("U1");
	assert.doesNotMatch(
		JSON.stringify(nextMorning),
		/Wed 23 Dec|Water|Cancelled on Feedr/,
	);
	assert.deepEqual(await lunches.execute(), []);
});

test("if the user switches Feedr accounts while fuelr checks Wednesday’s lunch, the dialog hides the previous account’s details", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const pendingCalendar = Promise.withResolvers<Response>();
	const alexCalendar = { ...alexFeedrUser, upcomingCcMenus: [wednesdayMenu] };
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse(alexCalendar),
			pendingCalendar.promise,
			...feedrSignInResponses(samFeedrUser),
		],
	});
	const home = await server.connectMember("U1");
	try {
		const click = homeButtonClick(home, "View details");
		assert.equal((await server.postSignedRequest(click)).status, 200);
		await testContext.waitFor(() =>
			assert.equal(server.feedrRequests.length, 3),
		);
		assert.match(JSON.stringify(server.slackApiCalls.at(-1)), /Checking Feedr/);
		const accountSwitch = await server.startFeedrAccountSwitch(home);
		const form = {
			...(await accountSwitch.verifyCode()),
			email: "sam.patel@example.com",
		} satisfies SignInSubmission;
		assert.equal((await accountSwitch.submitForm(form)).status, 200);
		assert.match(JSON.stringify(server.slackApiCalls.at(-1)), /Sam Patel/);
	} finally {
		pendingCalendar.resolve(
			feedrAccountResponse({
				...alexCalendar,
				ccOrders: wednesdayOrders(orderedChickenBowl),
			}),
		);
	}
	await server.stopServer();
	const updatedDialog = server.slackApiCalls.at(-1);
	assert.equal(updatedDialog?.method, "views.update");
	assert.match(JSON.stringify(updatedDialog), /return to Home/);
	assert.doesNotMatch(
		JSON.stringify(updatedDialog),
		/London office|12:30|£18|Chicken bowl/,
	);
	await using database = await openDatabase(server.databaseUrl);
	assert.deepEqual(
		await database.selectFrom("lunch").selectAll().execute(),
		[],
	);
});

test("if Feedr omits the calendar, Home offers a retry without asking the user to sign in again", async (testContext) => {
	const readLog = captureErrorLog(testContext);
	const server = await startTestServer(testContext, {
		feedrResponses: [
			cognitoTokenResponse(),
			feedrAccountResponse({ ...alexFeedrUser, upcomingCcMenus: undefined }),
			feedrAccountResponse(),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /account is still connected/);
	assert.doesNotMatch(JSON.stringify(home), /No lunches|Connect Feedr/);
	const retriedHome = await server.nextHome(
		"U1",
		homeButtonClick(home, "Try again"),
	);
	assert.match(JSON.stringify(retriedHome), /Alex Morgan.*No lunches to show/);
	assert.doesNotMatch(readLog(), /Alex Morgan|test-access-token/);
});

test("Home shows the user’s lunch plan and Help opens the “Lunch plan help” dialog", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { postSignedRequest, slackApiCalls, planButtonClick, linkId } =
		await startConnectedServer(testContext, "U1");
	const homeResponse = await postSignedRequest(appHomeOpenedPayload);
	assert.equal(homeResponse.status, 200);
	const expectedHomeView = {
		...homeView(createSampleLunchPlan(), planLoadedAt),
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

test("Settings groups the buttons by task and keeps the same controls on older Slack clients", async (testContext) => {
	const server = await startConnectedServer(testContext, "U1");
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(server.home, "Settings"),
	);
	const layout = settings.blocks.find((block) => block.type === "layout");
	assert(layout?.type === "layout" && "rows" in layout);
	const groups = layout.rows.flatMap((row) =>
		row.items.map(({ block }) => {
			assert(block.type === "container");
			return {
				title: block.title?.text,
				buttons: buttonsInBlock(block).map((button) => button.text.text),
			};
		}),
	);
	assert.deepEqual(groups, [
		{
			title: "Lunch planning",
			buttons: ["Office days", "Draft order schedule", "Nutrition goals"],
		},
		{ title: "Private lunch updates · On", buttons: ["Turn off updates"] },
		{
			title: "Feedr account",
			buttons: ["Feedr profile", "Switch account", "Disconnect Feedr"],
		},
	]);
	assert.deepEqual(
		layout.fallback?.flatMap(buttonsInBlock),
		buttonsInBlock(layout),
	);
});

test("Settings lets the user return to Home without a second button for preparing drafts", async (testContext) => {
	const server = await startConnectedServer(testContext, "U1");
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(server.home, "Settings"),
	);
	assert.doesNotMatch(
		JSON.stringify(settings),
		/Prepare draft orders now|Refresh plan/,
	);
	const privacyIndex = server.slackApiCalls.length;
	await server.postSignedRequest(homeButtonClick(settings, "Privacy"));
	await testContext.waitFor(() => assert(server.slackApiCalls[privacyIndex]));
	const privacy = JSON.stringify(server.slackApiCalls[privacyIndex]?.args.view);
	assert.match(privacy, /Estimates are off/);
	assert.match(
		privacy,
		/Private lunch updates.*sending the same update twice.*remove outdated buttons/,
	);
	const home = await server.nextHome(
		"U1",
		homeButtonClick(settings, "Back to lunch plan"),
	);
	homeButton(home, "Refresh plan");
});

test("fuelr checks Feedr when the user chooses Refresh plan and again when the user reopens Home", async (testContext) => {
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
	const click = planButtonClick("Refresh plan", "refresh-trigger");
	assert.equal((await postSignedRequest(click)).status, 200);
	await testContext.waitFor(() => assert.equal(slackApiCalls.length, 1));
	assert.deepEqual(slackApiCalls[0], {
		method: "views.publish",
		args: {
			user_id: "U1",
			hash: "original-home",
			view: {
				...homeView(latestPlan, planLoadedAt),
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
				...homeView(plan, nextVisit),
				private_metadata: linkId,
			},
		},
	});
	assert.deepEqual(
		loadPlan.mock.calls.map((call) => call.arguments[0].accountId),
		[accountId, accountId],
	);
});

test("fuelr opens the review while Feedr is responding, then shows the latest draft for the selected date", async (testContext) => {
	const plan = createSampleLunchPlan();
	const pendingPlan = Promise.withResolvers<LunchPlan>();
	const loadPlan = testContext.mock.fn(
		(_account: ConnectedAccount) => pendingPlan.promise,
	);
	const {
		postSignedRequest,
		slackApiCalls,
		planButtonClick,
		accountId,
		linkId,
	} = await startConnectedServer(testContext, "U2", loadPlan);
	const click = planButtonClick("Review order", "review-trigger");
	assert.equal((await postSignedRequest(click)).status, 200);
	await testContext.waitFor(() =>
		assert.equal(loadPlan.mock.calls[0]?.arguments[0].accountId, accountId),
	);
	assert.partialDeepStrictEqual(slackApiCalls, [
		{
			method: "views.open",
			args: { trigger_id: "review-trigger", view: { type: "modal" } },
		},
	]);
	assert.match(JSON.stringify(slackApiCalls), /Checking Feedr/);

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
					{
						feedrOfferId: "Water",
						feedrItemId: "Water",
						name: "Water",
						quantity: 1,
						unitPricePence: 100,
					},
				],
			},
		],
	} satisfies LunchPlan;
	pendingPlan.resolve(updatedPlan);
	await testContext.waitFor(() => assert.equal(slackApiCalls.length, 3));
	assert.partialDeepStrictEqual(slackApiCalls[1], {
		method: "views.update",
		args: {
			view_id: "V1",
			view: {
				...lunchDetailsView(updatedPlan.account, updatedPlan.days[1]),
				private_metadata: linkId,
			},
		},
	});
});

test("if one Slack member disconnects Feedr, the other member’s account stays connected", async (testContext) => {
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			...feedrSignInResponses(samFeedrUser),
			feedrAccountResponse(samFeedrUser),
		],
	});
	const firstMemberHome = await server.connectMember("U1");
	const secondMemberHome = await server.connectMember(
		"U2",
		"sam.patel@example.com",
	);
	assert.match(JSON.stringify(firstMemberHome), /Alex Morgan/);
	assert.match(JSON.stringify(secondMemberHome), /Sam Patel/);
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
	assert.match(JSON.stringify(secondMemberHomeAfterDisconnect), /Sam Patel/);
});

test("Slack explains that switching back to a Feedr account restores its schedule and private update preference", async (testContext) => {
	const server = await startConnectedServer(testContext, "U1");
	const accountSwitch = await server.startFeedrAccountSwitch(server.home);
	const slackInstructions = JSON.stringify(accountSwitch.prompt);
	assert.match(
		slackInstructions,
		/Switching disconnects your current Feedr account/,
	);
	assert.match(
		slackInstructions,
		/switch back.*restores its draft order schedule.*private lunch updates/,
	);
	homeButton(accountSwitch.prompt, "Cancel switch");
	assert.match(
		slackInstructions,
		/code in your browser.*another Feedr account/,
	);
	const verificationResponse = await accountSwitch.submitForm({
		action: "verify",
		code: accountSwitch.code,
	} satisfies SignInSubmission);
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
	const server = await startConnectedServer(testContext, "U1", loadPlan, [
		...feedrSignInResponses(samFeedrUser),
		...feedrSignInResponses(),
	]);
	const switchToSam = await server.startFeedrAccountSwitch(server.home);
	assert.deepEqual(await server.openHome("U1"), switchToSam.prompt);
	const accountForm = await switchToSam.verifyCode();
	const switchToSamResponse = await switchToSam.submitForm({
		...accountForm,
		email: "sam.patel@example.com",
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
		server.planButtonClick("Refresh plan", "stale"),
		server.planButtonClick("Review order", "stale"),
		server.planButtonClick("View details", "stale"),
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
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(),
			...feedrSignInResponses(samFeedrUser),
			...feedrSignInResponses(samFeedrUser),
			feedrAccountResponse(),
			feedrAccountResponse(samFeedrUser),
		],
	});
	const ownerId = "UORIGINALOWNER";
	const email = "sam.patel@example.com";
	const firstMemberHome = await server.connectMember("U1");
	const ownerHome = await server.connectMember(ownerId, email);
	const ownerLinkId = ownerHome.private_metadata;
	assert(ownerLinkId);
	const accountSwitch = await server.startFeedrAccountSwitch(firstMemberHome);
	const refusedSwitchResponse = await accountSwitch.submitForm({
		...(await accountSwitch.verifyCode()),
		email,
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
		assert(!message.includes(ownerId));
		assert.doesNotMatch(message, /Chicken wrap|Sam Patel|<script/);
	}
	const originalHome = await server.nextHome(
		"U1",
		homeButtonClick(switchRetry.prompt, "Cancel switch"),
	);
	assert.equal(originalHome.private_metadata, firstMemberHome.private_metadata);
	assert.match(JSON.stringify(originalHome), /Alex Morgan/);
	const ownerHomeAfterRefusal = await server.openHome(ownerId);
	assert.equal(ownerHomeAfterRefusal.private_metadata, ownerLinkId);
	assert.match(JSON.stringify(ownerHomeAfterRefusal), /Sam Patel/);
});

test("if the user disconnects Feedr during an account switch, the switch stops and old review buttons show “Connect Feedr”", async (testContext) => {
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
	assert.match(
		disconnectConfirmation.text.text,
		/pauses your draft order schedule.*reconnect.*restores your schedule/,
	);
	assert.match(
		disconnectConfirmation.text.text,
		/skipped days.*Orders already on Feedr stay/,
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

test("when the user opens Home, fuelr replies to Slack before the lunch plan finishes loading", async (testContext) => {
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

test("fuelr rejects Home requests unless the signature, Slack app, and workspace all match", async (testContext) => {
	const loadPlan = testContext.mock.fn(async () => createSampleLunchPlan());
	const { postSignedRequest, slackApiCalls } = await startTestServer(
		testContext,
		{ loadLunchPlan: loadPlan },
	);
	const invalidSignatureResponse = await postSignedRequest(
		appHomeOpenedPayload,
		"wrong-secret",
	);
	assert.equal(invalidSignatureResponse.status, 401);
	for (const appId of ["", "A2"]) {
		const wrongApp = { ...appHomeOpenedPayload, api_app_id: appId };
		assert.equal((await postSignedRequest(wrongApp)).status, 401);
	}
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

test("opening the Messages tab in Slack does not refresh the lunch plan on Home", async (testContext) => {
	const { postSignedRequest, slackApiCalls } =
		await startTestServer(testContext);
	const messagesResponse = await postSignedRequest({
		...appHomeOpenedPayload,
		event: { ...appHomeOpenedPayload.event, tab: "messages" },
	});
	assert.equal(messagesResponse.status, 200);
	assert.deepEqual(slackApiCalls, []);
});

test("Slack lets the user maximise calories for one lunch without first entering a calorie target", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { kitchen } = menusWithNutrition();
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-22", kitchen)],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
		],
	});
	const editor = await server.openGoalEditor(await server.connectMember("U1"));
	const tuesdayEditor = await server.nextDialog(
		selectDialogOption(editor, "Tue 22 Dec"),
		"views.update",
	);
	const calorieEditor = await server.nextDialog(
		dialogButtonClick(tuesdayEditor, "Calories"),
		"views.update",
	);
	const calorieInput = calorieEditor.blocks.find(
		(block) => block.type === "input",
	);
	assert(
		calorieInput?.block_id &&
			"element" in calorieInput &&
			calorieInput.element.action_id,
	);
	const maximiseCaloriesEditor = await server.nextDialog(
		{
			...selectDialogOption(calorieEditor, "Maximise"),
			state: {
				values: {
					[calorieInput.block_id]: {
						[calorieInput.element.action_id]: { type: "number_input" },
					},
				},
			},
		},
		"views.update",
	);
	assert.doesNotMatch(
		JSON.stringify(maximiseCaloriesEditor.blocks),
		/Calories per lunch/,
	);
	const confirmationIndex = server.slackApiCalls.length;
	await server.postSignedRequest(saveGoalsPayload(maximiseCaloriesEditor));
	await testContext.waitFor(() =>
		assert(server.slackApiCalls[confirmationIndex + 1]),
	);
	assert.match(
		JSON.stringify(server.slackApiCalls[confirmationIndex]?.args.view.blocks),
		/Tue 22 Dec · \*Maximise calories\*.*588 kcal.*Lentil salad.*Orange juice/,
	);
});

test("Slack marks estimated protein on Home, in the review, and on the menu while keeping Feedr’s calories", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const deli = structuredClone(parkDeli);
	const wrap = deli.main.items[0];
	assert(wrap);
	wrap.liveMenuItem.macros_kcal = 600;
	const { bowl } = kitchenMenu();
	bowl.liveMenuItem.options = [];
	deli.main = categoryPage([bowl, wrap]);
	deli.drink = categoryPage([]);
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-23", deli)],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		openAIResponses: [
			nutritionResponse([
				{ index: 0, calories: null, protein: 45, carbs: 60, fat: 20 },
			]),
		],
		feedrResponses: [
			...feedrSignInResponses(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
			feedrMenuResponse({ ...menuDelivery, vendorMenus: [deli] }),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /Chicken bowl/);
	assert.equal(server.openAIRequests.length, 0);
	assert.doesNotMatch(JSON.stringify(home), /g protein/);
	const settings = await server.nextHome(
		"U1",
		homeButtonClick(home, "Settings"),
	);
	const privacyIndex = server.slackApiCalls.length;
	await server.postSignedRequest(homeButtonClick(settings, "Privacy"));
	await testContext.waitFor(() => assert(server.slackApiCalls[privacyIndex]));
	assert.match(
		JSON.stringify(server.slackApiCalls[privacyIndex]?.args.view),
		/OpenAI.*never sends.*saved allergies/,
	);

	const editor = await server.openGoalEditor(home);
	const proteinEditor = await server.nextDialog(
		dialogButtonClick(editor, "Protein"),
		"views.update",
	);
	const maximiseProtein = await server.nextDialog(
		selectDialogOption(proteinEditor, "Maximise"),
		"views.update",
	);
	const beforeSave = server.slackApiCalls.length;
	await server.postSignedRequest(saveGoalsPayload(maximiseProtein));
	await testContext.waitFor(() => assert(server.slackApiCalls[beforeSave + 1]));
	const updated = server.slackApiCalls[beforeSave + 1]?.args.view;
	assert(updated?.type === "home");
	assert.match(JSON.stringify(updated), /Chicken wrap.*~45 g protein/);
	const { dialog } = await server.openLunchDialog(updated, "Review order");
	assert.match(JSON.stringify(dialog.blocks), /~45 g protein.*estimate/);
	const nutrition = await server.openLunchNutrition(dialog);
	assert.match(
		JSON.stringify(nutrition.blocks),
		/600 kcal · ~45 g protein.*estimate/,
	);
	assert.doesNotMatch(JSON.stringify(nutrition.blocks), /~600 kcal/);
	const menu = await server.openMenu(dialog);
	assert.match(JSON.stringify(menu.blocks), /Chicken wrap.*~45 g protein/);
	const allMacros = await server.nextDialog(
		dialogButtonClick(menu, "All macros"),
		"views.update",
	);
	const details = await server.nextDialog(
		dialogButtonClick(allMacros, "Details for Chicken wrap"),
		"views.push",
	);
	assert.match(
		JSON.stringify(details.blocks),
		/600 kcal · ~45 g protein.*estimate/,
	);
	assert.equal(server.openAIRequests.length, 1);
});

test("Item details keeps the published calories and protein if estimates fail, and fills the missing figures when the user reopens the menu", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { deli } = menusWithNutrition();
	deli.drink = categoryPage([]);
	const delivery = { ...menuDelivery, vendorMenus: [deli] };
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(wednesdayLunchAccount),
			feedrAccountResponse(wednesdayLunchAccount),
			feedrMenuResponse(delivery),
			feedrMenuResponse(delivery),
		],
		openAIResponses: [
			new Response(null, { status: 503 }),
			nutritionResponse([
				{ index: 0, calories: null, protein: null, carbs: 52, fat: 18 },
			]),
		],
	});
	const home = await server.connectMember("U1");
	const { dialog } = await server.openLunchDialog(home, "View details");
	async function showWrapNutrition() {
		const menu = await server.openMenu(dialog);
		const wrap = await server.nextDialog(
			dialogButtonClick(menu, "Details for Chicken wrap"),
			"views.push",
		);
		assert.doesNotMatch(JSON.stringify(wrap.blocks), /couldn’t estimate|kcal/);
		const nutrition = await server.nextDialog(
			dialogButtonClick(wrap, "Show nutrition"),
			"views.update",
		);
		return { menu, nutrition };
	}
	const { menu, nutrition } = await showWrapNutrition();
	assert.match(
		JSON.stringify(nutrition.blocks),
		/couldn’t estimate.*550 kcal · 45 g protein.*unavailable/i,
	);
	const hidden = await server.nextDialog(
		dialogButtonClick(nutrition, "Hide nutrition"),
		"views.update",
	);
	assert.doesNotMatch(
		JSON.stringify(hidden.blocks),
		/couldn’t estimate|kcal|unavailable/i,
	);
	await server.postSignedRequest(
		lunchDialogClosedPayload(hidden, "item", "back"),
	);
	await server.postSignedRequest(
		lunchDialogClosedPayload(menu, "menu", "back"),
	);
	const retry = await showWrapNutrition();
	assert.match(
		JSON.stringify(retry.nutrition.blocks),
		/550 kcal · 45 g protein · ~52 g carbs · ~18 g fat/,
	);
	assert.doesNotMatch(
		JSON.stringify(retry.nutrition.blocks),
		/couldn’t estimate|~550|~45/,
	);
	assert.equal(server.openAIRequests.length, 2);
});

test("when estimates fail, Slack keeps the review and menu available and retries missing figures on the next refresh", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const deli = structuredClone(parkDeli);
	const wrap = deli.main.items[0];
	assert(wrap);
	wrap.liveMenuItem.macros_kcal = 600;
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-23", deli)],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		openAIResponses: [
			new Response(null, { status: 503 }),
			new Response(null, { status: 503 }),
			new Response(null, { status: 503 }),
			nutritionResponse([
				{ index: 0, calories: null, protein: 45, carbs: 60, fat: 20 },
			]),
		],
		feedrResponses: [
			...feedrSignInResponses(user),
			feedrAccountResponse(user),
			feedrMenuResponse({ ...menuDelivery, vendorMenus: [deli] }),
			feedrAccountResponse(user),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /couldn’t estimate.*Chicken wrap/);
	const { dialog } = await server.openLunchDialog(home, "Review order");
	assert.match(JSON.stringify(dialog), /Chicken wrap.*£14/);
	const menu = await server.openMenu(dialog);
	assert.equal(server.openAIRequests.length, 2);
	const figures = await server.nextDialog(
		dialogButtonClick(menu, "Show nutrition"),
		"views.update",
	);
	assert.match(
		JSON.stringify(figures.blocks),
		/couldn’t estimate.*Chicken wrap.*600 kcal/,
	);
	assert.doesNotMatch(JSON.stringify(figures.blocks), /~600|~45/);
	const refreshed = await server.openHome("U1");
	assert.doesNotMatch(JSON.stringify(refreshed), /couldn’t estimate/);
	assert.equal(server.openAIRequests.length, 4);
});

test("saving a protein target in Slack updates Home, the order review, and Full menu without placing an order", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { kitchen } = menusWithNutrition();
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [lunchOnDate("2026-12-23", kitchen)],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
			feedrMenuResponse({ ...menuDelivery, vendorMenus: [kitchen] }),
		],
	});
	const home = await server.connectMember("U1");
	assert.match(JSON.stringify(home), /Chicken bowl/);
	assert.doesNotMatch(JSON.stringify(home), /g protein/);
	const editor = await server.openGoalEditor(home);
	assert.equal(editor.title.text, "Nutrition goals");
	assert.match(
		JSON.stringify(editor.blocks),
		/initial_option.*Default goals.*Choose a goal/,
	);
	const withProtein = await server.nextDialog(
		dialogButtonClick(editor, "Protein"),
		"views.update",
	);
	const input = withProtein.blocks.find(
		(block) => block.type === "input" && "element" in block,
	);
	assert(input && "element" in input && input.element.type === "number_input");
	assert.equal(input.label?.text, "Protein per lunch (g)");
	const blockId = input.block_id;
	const amountAction = input.element.action_id;
	assert(blockId && amountAction);
	const proteinAmount = (value: string | null) => ({
		[blockId]: { [amountAction]: { type: "number_input", value } },
	});
	const readsBeforeTyping = server.feedrRequests.length;
	const incomplete = await server.postSignedRequest(
		saveGoalsPayload(withProtein, proteinAmount(null)),
	);
	const response = await incomplete.json();
	assert(
		response &&
			typeof response === "object" &&
			"response_action" in response &&
			response.response_action === "update",
	);
	assert(
		"view" in response &&
			response.view &&
			typeof response.view === "object" &&
			"private_metadata" in response.view &&
			typeof response.view.private_metadata === "string",
	);
	assert.match(
		JSON.stringify(response.view),
		/Enter zero or a positive number.*focus_on_load.*on_character_entered/,
	);
	const corrected = await server.nextDialog(
		{
			type: "block_actions",
			api_app_id: "A1",
			user: { id: "U1", username: "test-user" },
			team: { id: "T1", domain: "test-workspace" },
			trigger_id: "correct-amount",
			view: {
				id: "V1",
				callback_id: goalEditorId,
				hash: "current-dialog",
				private_metadata: response.view.private_metadata,
			},
			actions: [
				{
					type: "number_input",
					block_id: blockId,
					action_id: amountAction,
					action_ts: "1797843602.000001",
					value: "4",
				},
			],
			state: { values: proteinAmount("4") },
		},
		"views.update",
	);
	assert.doesNotMatch(
		JSON.stringify(corrected.blocks),
		/on_character_entered|Enter zero or a positive number/,
	);
	assert.equal(server.feedrRequests.length, readsBeforeTyping);
	const beforeSave = server.slackApiCalls.length;
	const saved = await server.postSignedRequest(
		saveGoalsPayload(corrected, proteinAmount("49")),
	);
	assert.partialDeepStrictEqual(await saved.json(), {
		response_action: "update",
	});
	await testContext.waitFor(() => assert(server.slackApiCalls[beforeSave + 1]));
	const updated = server.slackApiCalls[beforeSave + 1]?.args.view;
	assert(updated?.type === "home");
	assert.match(
		JSON.stringify(updated),
		/Lentil salad.*Orange slaw.*Peas.*Orange juice.*£18.*49 g protein/,
	);
	const { dialog } = await server.openLunchDialog(updated, "Review order");
	assert.match(JSON.stringify(dialog.blocks), /49 g protein.*On target/);
	assert.doesNotMatch(JSON.stringify(dialog.blocks), /kcal|g carbs|g fat/);
	const menu = await server.openMenu(dialog);
	assert.match(
		JSON.stringify(menu.blocks),
		/All macros.*Chicken bowl.*30 g protein/,
	);
	assert.doesNotMatch(JSON.stringify(menu.blocks), /410 kcal/);
	const allMacros = await server.nextDialog(
		dialogButtonClick(menu, "All macros"),
		"views.update",
	);
	assert.match(
		JSON.stringify(allMacros.blocks),
		/My goals.*410 kcal.*30 g protein/,
	);
	for (const request of server.feedrRequests)
		assert.doesNotMatch(await request.text(), /\bmutation\b/);
});

test("switching from Maximise calories back to Aim for asks for a new target, keeps the protein edit, and leaves saved goals intact until Save", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(accountBeforePurchase),
			feedrAccountResponse(accountBeforePurchase),
			feedrAccountResponse(accountBeforePurchase),
		],
	});
	const plan = await server.connectMember("U1");
	await using database = await openDatabase(server.databaseUrl);
	const original = [
		{ nutrient: "calories", target: 650 },
		{ nutrient: "protein", target: 45 },
	] satisfies NutritionGoal[];
	await database
		.updateTable("account")
		.set({ nutrition_goals: JSON.stringify(original) })
		.execute();
	const savedGoals = database.selectFrom("account").select("nutrition_goals");
	const editor = await server.openGoalEditor(plan);
	const proteinEdit = {
		all_protein: { goal_amount: { type: "number_input", value: "42.5" } },
	};
	const maximise = await server.nextDialog(
		{
			...selectDialogOption(editor, "Maximise"),
			state: {
				values: {
					...proteinEdit,
					all_calories: { goal_amount: { type: "number_input", value: "650" } },
				},
			},
		},
		"views.update",
	);
	const aim = await server.nextDialog(
		{
			...selectDialogOption(maximise, "Aim for"),
			state: { values: proteinEdit },
		},
		"views.update",
	);
	assert.match(
		JSON.stringify(aim.blocks),
		/Calories per lunch.*Protein per lunch.*"initial_value":"42.5"/,
	);
	assert.doesNotMatch(JSON.stringify(aim.blocks), /"initial_value":"650"/);
	const missingTarget = await server.postSignedRequest(
		saveGoalsPayload(aim, proteinEdit),
	);
	assert.match(await missingTarget.text(), /Enter zero or a positive number/);
	assert.deepEqual(
		(await savedGoals.executeTakeFirstOrThrow()).nutrition_goals,
		original,
	);

	const nextCall = server.slackApiCalls.length;
	await server.postSignedRequest(
		saveGoalsPayload(aim, {
			...proteinEdit,
			all_calories: { goal_amount: { type: "number_input", value: "600" } },
		}),
	);
	await testContext.waitFor(() => assert(server.slackApiCalls[nextCall + 1]));
	assert.deepEqual(
		(await savedGoals.executeTakeFirstOrThrow()).nutrition_goals,
		[
			{ nutrient: "calories", target: 600 },
			{ nutrient: "protein", target: 42.5 },
		],
	);
});

test("If the user turns off Monday’s goals on one device, Slack explains why an older edit cannot overwrite that choice", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { kitchen, deli } = menusWithNutrition();
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", kitchen, deli),
			lunchOnDate("2026-12-22", kitchen, deli),
		],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(user),
			...Array.from({ length: 6 }, () => feedrAccountResponse(user)),
		],
	});
	const home = await server.connectMember("U1");
	async function editMonday() {
		const editor = await server.openGoalEditor(home);
		return server.nextDialog(
			selectDialogOption(editor, "Mon 21 Dec"),
			"views.update",
		);
	}
	const macEditor = await server.nextDialog(
		dialogButtonClick(await editMonday(), "Protein"),
		"views.update",
	);
	const phoneEditor = await server.nextDialog(
		dialogButtonClick(await editMonday(), "Ignore goals for this lunch"),
		"views.update",
	);
	const phoneSaveIndex = server.slackApiCalls.length;
	await server.postSignedRequest(saveGoalsPayload(phoneEditor));
	await testContext.waitFor(() =>
		assert(server.slackApiCalls[phoneSaveIndex + 1]),
	);
	assert.match(
		JSON.stringify(server.slackApiCalls[phoneSaveIndex]?.args.view.blocks),
		/Mon 21 Dec.*No nutrition goals for this lunch.*No draft orders changed/,
	);

	const macSaveIndex = server.slackApiCalls.length;
	await server.postSignedRequest(
		saveGoalsPayload(macEditor, {
			"2026-12-21_protein": {
				goal_amount: { type: "number_input", value: "40" },
			},
		}),
	);
	await testContext.waitFor(() => assert(server.slackApiCalls[macSaveIndex]));
	const conflict = server.slackApiCalls[macSaveIndex]?.args.view;
	assert(conflict?.type === "modal");
	assert.equal(conflict.title.text, "Changes not saved");
	assert.match(
		JSON.stringify(conflict.blocks),
		/out of date.*reopen Settings → Nutrition goals/,
	);

	const defaults = await server.openGoalEditor(home);
	assert.match(JSON.stringify(defaults.blocks), /Mon 21 Dec · No goals/);
	const defaultProtein = await server.nextDialog(
		dialogButtonClick(defaults, "Protein"),
		"views.update",
	);
	const defaultSaveIndex = server.slackApiCalls.length;
	await server.postSignedRequest(
		saveGoalsPayload(defaultProtein, {
			all_protein: { goal_amount: { type: "number_input", value: "45" } },
		}),
	);
	await testContext.waitFor(() =>
		assert(server.slackApiCalls[defaultSaveIndex + 1]),
	);
	const updatedHome = server.slackApiCalls[defaultSaveIndex + 1]?.args.view;
	assert(updatedHome?.type === "home");
	assert.match(
		JSON.stringify(updatedHome.blocks),
		/Mon 21 Dec.*Chicken bowl.*Tue 22 Dec.*Chicken wrap.*45 g protein/,
	);
});

test("The user can set Monday’s target and the default target from Home, save once, and see both changed lunches", async (testContext) => {
	testContext.mock.timers.enable({ apis: ["Date"], now: planLoadedAt });
	const { kitchen, deli } = menusWithNutrition();
	const user = {
		...alexFeedrUser,
		upcomingCcMenus: [
			lunchOnDate("2026-12-21", kitchen, deli),
			lunchOnDate("2026-12-22", kitchen, deli),
		],
	} satisfies FeedrAccountData;
	const server = await startTestServer(testContext, {
		feedrResponses: [
			...feedrSignInResponses(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
			feedrAccountResponse(user),
		],
	});
	const home = await server.connectMember("U1");
	const monday = await server.openGoalEditor(home, "first lunch");
	assert.match(
		JSON.stringify(monday.blocks),
		/initial_option.*Mon 21 Dec.*Any default goals you set will apply to Mon 21 Dec/,
	);
	const mondayProtein = await server.nextDialog(
		dialogButtonClick(monday, "Protein"),
		"views.update",
	);
	const readsBeforeSwitchingDates = server.feedrRequests.length;
	const defaultGoalsEditor = await server.nextDialog(
		{
			...selectDialogOption(mondayProtein, "Default goals"),
			state: {
				values: {
					"2026-12-21_protein": {
						goal_amount: { type: "number_input", value: "40" },
					},
				},
			},
		},
		"views.update",
	);
	assert.match(
		JSON.stringify(defaultGoalsEditor.blocks),
		/Saving will also update Mon 21 Dec/,
	);
	const usualProtein = await server.nextDialog(
		dialogButtonClick(defaultGoalsEditor, "Protein"),
		"views.update",
	);
	assert.equal(server.feedrRequests.length, readsBeforeSwitchingDates);
	const confirmationIndex = server.slackApiCalls.length;
	const save = await server.postSignedRequest(
		saveGoalsPayload(usualProtein, {
			all_protein: { goal_amount: { type: "number_input", value: "45" } },
		}),
	);
	assert.equal(save.status, 200);
	await testContext.waitFor(() =>
		assert(server.slackApiCalls[confirmationIndex + 1]),
	);
	assert.equal(server.feedrRequests.length, readsBeforeSwitchingDates + 1);
	const confirmation = server.slackApiCalls[confirmationIndex]?.args.view;
	assert(confirmation?.type === "modal");
	assert.equal(confirmation.title.text, "Goals saved");
	assert.partialDeepStrictEqual(confirmation.blocks[0], {
		type: "section",
		text: {
			type: "mrkdwn",
			text: "Default goals · *45 g protein*\nMon 21 Dec · *40 g protein*",
		},
	});
	assert.match(
		JSON.stringify(confirmation.blocks),
		/Updated draft orders.*Mon 21 Dec · £11.*40 g protein.*Lentil salad.*Tue 22 Dec · £14.*45 g protein.*Chicken wrap/,
	);
	const refreshed = await server.openHome("U1");
	assert.match(
		JSON.stringify(refreshed.blocks),
		/Mon 21 Dec.*Lentil salad.*Tue 22 Dec.*Chicken wrap/,
	);
	for (const request of server.feedrRequests)
		assert.doesNotMatch(await request.text(), /\bmutation\b/);
});
