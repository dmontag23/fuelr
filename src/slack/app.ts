import {
	App,
	AuthorizationError,
	type BlockAction,
	ExpressReceiver,
	LogLevel,
	webApi,
} from "@slack/bolt";
import type { HomeView } from "@slack/types";
import { homeHelp, homeHelpAction } from "./home.ts";

interface SlackOptions {
	botToken: string;
	signingSecret: string;
	getHomeViewForUser: (userId: string) => Promise<HomeView>;
}

export async function createSlackApp({
	botToken,
	signingSecret,
	getHomeViewForUser,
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
		receiver: new ExpressReceiver({ signingSecret, logLevel: LogLevel.ERROR }),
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

	app.event("app_home_opened", async ({ event, client }) => {
		if (event.tab !== "home") return;
		await client.views.publish({
			user_id: event.user,
			view: await getHomeViewForUser(event.user),
		});
	});

	app.action<BlockAction>(homeHelpAction, async ({ ack, body, client }) => {
		await ack();
		await client.views.open({ trigger_id: body.trigger_id, view: homeHelp });
	});

	app.error(async (error) => {
		// Let Bolt reject unauthorized requests before it acknowledges them.
		if (error instanceof AuthorizationError) throw error;
		const code =
			error instanceof webApi.WebAPIPlatformError
				? error.data.error
				: error.code;
		console.error("Slack request failed.", code);
	});

	return app;
}
