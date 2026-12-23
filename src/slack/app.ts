import {
	App,
	AuthorizationError,
	type BlockButtonAction,
	LogLevel,
	type Receiver,
	webApi,
} from "@slack/bolt";
import type { LunchPlan } from "#src/lunch-plan.ts";
import type { PlanMode } from "./format.ts";
import {
	homeHelp,
	homeHelpAction,
	homeView,
	refreshPlanAction,
	reviewOrderAction,
} from "./home.ts";
import { orderReviewView } from "./order-review.ts";

export type GetLunchPlanForUser = (userId: string) => Promise<LunchPlan>;

interface SlackOptions {
	receiver: Receiver;
	botToken: string;
	mode: PlanMode;
	getLunchPlanForUser: GetLunchPlanForUser;
}

export async function createSlackApp({
	receiver,
	botToken,
	mode,
	getLunchPlanForUser,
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

	async function publishLunchPlan(client: webApi.WebClient, userId: string) {
		const plan = await getLunchPlanForUser(userId);
		await client.views.publish({
			user_id: userId,
			view: homeView(plan, mode, new Date()),
		});
	}

	app.event("app_home_opened", async ({ event, client }) => {
		if (event.tab !== "home") return;
		await publishLunchPlan(client, event.user);
	});

	app.action<BlockButtonAction>(
		refreshPlanAction,
		async ({ ack, body, client }) => {
			await ack();
			await publishLunchPlan(client, body.user.id);
		},
	);

	app.action<BlockButtonAction>(
		reviewOrderAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const plan = await getLunchPlanForUser(body.user.id);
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
		start: app.start.bind(app),
		async stop() {
			await app.stop();
			await Promise.allSettled(activeListeners);
		},
	};
}
