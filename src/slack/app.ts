import {
	App,
	AuthorizationError,
	type BlockButtonAction,
	LogLevel,
	type Receiver,
	webApi,
} from "@slack/bolt";
import type { AccountAccess } from "#src/accounts/account-access.ts";
import type {
	SignIns,
	SignInUpdate,
	SlackHomeTarget,
} from "#src/accounts/sign-in.ts";
import type { PlanMode } from "./format.ts";
import {
	homeHelp,
	homeHelpAction,
	homeView,
	planUnavailableView,
	refreshPlanAction,
	reviewOrderAction,
	settingsAction,
} from "./home.ts";
import { orderReviewView } from "./order-review.ts";
import {
	disconnectFeedrAction,
	settingsView,
	switchFeedrAccountAction,
} from "./settings.ts";
import {
	cancelSignInAction,
	connectFeedrAction,
	signInView,
} from "./sign-in.ts";

interface SlackOptions {
	receiver: Receiver;
	botToken: string;
	mode: PlanMode;
	accounts: Pick<
		AccountAccess,
		"getMemberPlan" | "currentLinkId" | "disconnect"
	>;
	signIns: SignIns;
	publicOrigin: string;
}

export async function createSlackApp({
	receiver,
	botToken,
	mode,
	accounts,
	signIns,
	publicOrigin,
}: SlackOptions) {
	// Identify the workspace once, without waiting for Slack's long retry cycle.
	const client = new webApi.WebClient(botToken, {
		timeout: 10_000,
		retryConfig: { retries: 0 },
		rejectRateLimitedCalls: true,
		logLevel: LogLevel.ERROR,
	});
	const bot = await client.auth.test().catch(() => {
		throw new Error(
			"Could not verify the Slack bot. Check SLACK_BOT_TOKEN and your connection.",
		);
	});
	if (
		typeof bot.team_id !== "string" ||
		!bot.team_id ||
		!bot.bot_id ||
		!bot.user_id
	) {
		throw new Error("Expected a Slack bot installed in one workspace.");
	}
	const workspaceId = bot.team_id;

	const app = new App({
		receiver,
		logLevel: LogLevel.ERROR,
		convoStore: false,
		authorize: async ({ teamId, userId }, body) => {
			// Bolt may derive teamId from an authorization inside the event.
			if (
				teamId !== workspaceId ||
				(body && "event" in body && body.team_id !== workspaceId)
			) {
				throw new Error("Unexpected Slack workspace.");
			}
			if (typeof userId !== "string" || !userId)
				throw new Error("Missing Slack member.");
			if (
				!body ||
				!("api_app_id" in body) ||
				typeof body.api_app_id !== "string" ||
				!body.api_app_id
			)
				throw new Error("Missing Slack app ID.");
			return { botToken, botId: bot.bot_id, botUserId: bot.user_id };
		},
	});

	// Bolt can acknowledge Slack before a listener finishes publishing its view.
	const activeListeners = new Set<Promise<void>>();
	app.use(({ next }) => {
		const listenerWork = next();
		activeListeners.add(listenerWork);
		return listenerWork.finally(() => activeListeners.delete(listenerWork));
	});

	function homeTarget(userId: string, appId: string): SlackHomeTarget {
		return { member: { workspaceId, userId }, appId };
	}

	function publishSignIn(target: SlackHomeTarget, expectedLinkId?: string) {
		const prompt = signIns.getPrompt(target, expectedLinkId);
		const isSwitchingFeedrAccounts = expectedLinkId !== undefined;
		return client.views.publish({
			user_id: target.member.userId,
			view: {
				...signInView(prompt, publicOrigin, isSwitchingFeedrAccounts),
				private_metadata: expectedLinkId,
			},
		});
	}

	// A delayed click or browser response must not restart a cancelled Feedr account switch.
	async function refreshSignIn(target: SlackHomeTarget) {
		const linkId = await accounts.currentLinkId(target.member);
		if (
			linkId &&
			linkId !== signIns.pendingFeedrAccountSwitchLinkId(target.member.userId)
		) {
			return false;
		}
		await publishSignIn(target, linkId);
		return true;
	}

	async function loadCurrentPlan(
		target: SlackHomeTarget,
		expectedLinkId?: string,
	) {
		const result = await accounts.getMemberPlan(target.member, expectedLinkId);
		if (result.status === "ready") return result;
		if (result.status === "signed-out") await publishSignIn(target);
		if (result.status === "unavailable") {
			await client.views.publish({
				user_id: target.member.userId,
				view: { ...planUnavailableView, private_metadata: result.linkId },
			});
		}
	}

	// An old view with no metadata must never act on the current link.
	function buttonLinkId(body: BlockButtonAction) {
		return body.view?.private_metadata ?? "";
	}

	async function getConnectionForButton(body: BlockButtonAction) {
		const target = homeTarget(body.user.id, body.api_app_id);
		const linkId = await accounts.currentLinkId(target.member);
		if (!linkId) {
			await publishSignIn(target);
			return;
		}
		if (buttonLinkId(body) === linkId) return { target, linkId };
	}

	async function publishHome(target: SlackHomeTarget, expectedLinkId?: string) {
		const result = await loadCurrentPlan(target, expectedLinkId);
		if (!result) return;
		await client.views.publish({
			user_id: target.member.userId,
			view: {
				...homeView(result.plan, mode, new Date()),
				private_metadata: result.linkId,
			},
		});
	}

	async function updateSignInHome({
		target,
		status,
		expectedLinkId,
	}: SignInUpdate) {
		if (status === "connected") {
			await publishHome(target);
		} else if (status === "cancelled" && expectedLinkId) {
			await publishHome(target, expectedLinkId);
		} else {
			await refreshSignIn(target);
		}
	}

	app.event("app_home_opened", async ({ event, body }) => {
		if (event.tab !== "home") return;
		const target = homeTarget(event.user, body.api_app_id);
		if (
			signIns.pendingFeedrAccountSwitchLinkId(event.user) &&
			(await refreshSignIn(target))
		)
			return;
		await publishHome(target);
	});

	// Slack opens the URL itself. Only a stale button needs Home to change.
	app.action<BlockButtonAction>(
		connectFeedrAction,
		async ({ ack, action, body }) => {
			await ack();
			if (!action.value || !signIns.isLinkActive(action.value)) {
				await refreshSignIn(homeTarget(body.user.id, body.api_app_id));
			}
		},
	);

	app.action<BlockButtonAction>(
		cancelSignInAction,
		async ({ ack, action, body }) => {
			await ack();
			const cancelledSignIn = signIns.cancel(body.user.id, action.value);
			if (cancelledSignIn) await updateSignInHome(cancelledSignIn);
			else await refreshSignIn(homeTarget(body.user.id, body.api_app_id));
		},
	);

	app.action<BlockButtonAction>(
		settingsAction,
		async ({ ack, action, body }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (!connection) return;
			await client.views.publish({
				user_id: body.user.id,
				view: {
					...settingsView(mode, action.value),
					private_metadata: connection.linkId,
				},
			});
		},
	);

	app.action<BlockButtonAction>(
		switchFeedrAccountAction,
		async ({ ack, body }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (connection) await publishSignIn(connection.target, connection.linkId);
		},
	);

	app.action<BlockButtonAction>(
		disconnectFeedrAction,
		async ({ ack, body }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (
				connection &&
				(await accounts.disconnect(connection.target.member, connection.linkId))
			) {
				await refreshSignIn(connection.target);
			}
		},
	);

	app.action<BlockButtonAction>(refreshPlanAction, async ({ ack, body }) => {
		await ack();
		await publishHome(
			homeTarget(body.user.id, body.api_app_id),
			buttonLinkId(body),
		);
	});

	app.action<BlockButtonAction>(
		reviewOrderAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const result = await loadCurrentPlan(
				homeTarget(body.user.id, body.api_app_id),
				buttonLinkId(body),
			);
			if (!result) return;
			await client.views.open({
				trigger_id: body.trigger_id,
				view: orderReviewView(result.plan, action.value, mode),
			});
		},
	);

	app.action<BlockButtonAction>(
		homeHelpAction,
		async ({ ack, body, client }) => {
			await ack();
			if (!(await getConnectionForButton(body))) return;
			await client.views.open({ trigger_id: body.trigger_id, view: homeHelp });
		},
	);

	app.error(async (error) => {
		// Let Bolt reject unauthorized requests before it acknowledges them.
		if (error instanceof AuthorizationError) throw error;
		const code =
			error instanceof webApi.WebAPIPlatformError
				? error.data.error
				: error.code;
		console.error("Slack request failed.", code);
	});

	return {
		updateSignInHome,
		start: app.start.bind(app),
		async stop() {
			await app.stop();
			await Promise.allSettled(activeListeners);
		},
	};
}
