import {
	App,
	AuthorizationError,
	type BlockButtonAction,
	LogLevel,
	type Receiver,
	webApi,
} from "@slack/bolt";
import type { LunchPlan } from "#src/lunch-plan.ts";
import type { SignIns } from "#src/sign-in.ts";
import type { PlanMode } from "./format.ts";
import {
	homeHelp,
	homeHelpAction,
	homeView,
	refreshPlanAction,
	reviewOrderAction,
} from "./home.ts";
import { orderReviewView } from "./order-review.ts";
import {
	cancelSignInAction,
	connectFeedrAction,
	openSignInAction,
	signInView,
} from "./sign-in.ts";

export type GetLunchPlanForUser = (userId: string) => Promise<LunchPlan>;

interface SlackOptions {
	receiver: Receiver;
	botToken: string;
	mode: PlanMode;
	getLunchPlanForUser: GetLunchPlanForUser;
	signIns: SignIns;
	publicOrigin: string;
}

export async function createSlackApp({
	receiver,
	botToken,
	mode,
	getLunchPlanForUser,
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
	if (!bot.team_id || !bot.bot_id || !bot.user_id) {
		throw new Error("Expected a Slack bot installed in one workspace.");
	}

	const app = new App({
		receiver,
		logLevel: LogLevel.ERROR,
		convoStore: false,
		authorize: async ({ teamId }, body) => {
			// Bolt may derive teamId from an authorization inside the event.
			if (
				teamId !== bot.team_id ||
				(body && "event" in body && body.team_id !== bot.team_id)
			) {
				throw new Error("Unexpected Slack workspace.");
			}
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

	async function publishHome(userId: string) {
		const state = signIns.getState(userId);
		const view =
			state.status === "connected"
				? homeView(await getLunchPlanForUser(userId), mode, new Date())
				: signInView(state, publicOrigin);
		await client.views.publish({ user_id: userId, view });
	}

	app.event("app_home_opened", async ({ event }) => {
		if (event.tab !== "home") return;
		await publishHome(event.user);
	});

	app.action<BlockButtonAction>(connectFeedrAction, async ({ ack, body }) => {
		await ack();
		signIns.start(body.user.id, body.api_app_id);
		await publishHome(body.user.id);
	});

	// The user may have left Home open past the code's expiry.
	app.action<BlockButtonAction>(openSignInAction, async ({ ack, body }) => {
		await ack();
		if (signIns.getState(body.user.id).status !== "awaiting-code") {
			await publishHome(body.user.id);
		}
	});

	app.action<BlockButtonAction>(
		cancelSignInAction,
		async ({ ack, action, body }) => {
			await ack();
			signIns.cancel(body.user.id, action.value);
			await publishHome(body.user.id);
		},
	);

	app.action<BlockButtonAction>(refreshPlanAction, async ({ ack, body }) => {
		await ack();
		await publishHome(body.user.id);
	});

	app.action<BlockButtonAction>(
		reviewOrderAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const userId = body.user.id;
			if (signIns.getState(userId).status !== "connected") {
				return publishHome(userId);
			}
			const plan = await getLunchPlanForUser(userId);
			await client.views.open({
				trigger_id: body.trigger_id,
				view: orderReviewView(plan, action.value, mode),
			});
		},
	);

	app.action<BlockButtonAction>(
		homeHelpAction,
		async ({ ack, body, client }) => {
			await ack();
			if (signIns.getState(body.user.id).status !== "connected") {
				return publishHome(body.user.id);
			}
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
		teamId: bot.team_id,
		publishHome,
		start: app.start.bind(app),
		async stop() {
			await app.stop();
			await Promise.allSettled(activeListeners);
		},
	};
}
