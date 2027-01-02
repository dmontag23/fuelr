import "./check-node-version.ts";
import { once } from "node:events";
import { ExpressReceiver, LogLevel } from "@slack/bolt";
import {
	createAccountAccess,
	type LoadLunchPlan,
} from "#src/accounts/account-access.ts";
import {
	deriveProfileCheckKey,
	importFeedrSessionKey,
} from "#src/accounts/feedr-session-encryption.ts";
import { SignIns } from "#src/accounts/sign-in.ts";
import { feedrSignInRouter } from "#src/browser/feedr-sign-in.ts";
import { openDatabase } from "#src/database/postgres.ts";
import { checkDuePurchases } from "#src/lunch/check-purchases.ts";
import { prepareDueDraftOrders } from "#src/lunch/draft-order-schedule.ts";
import { createLunchPlanLoader } from "#src/lunch/load-plan.ts";
import { createOrderReviews } from "#src/lunch/order-reviews.ts";
import { createNutritionEstimator } from "#src/openai/nutrition.ts";
import { createSlackApp } from "#src/slack/app.ts";

export interface ServerEnvironment {
	DATABASE_URL: string;
	FUELR_SESSION_KEY: string;
	FUELR_PUBLIC_URL: string;
	OPENAI_API_KEY?: string;
	SLACK_APP_ID: string;
	SLACK_BOT_TOKEN: string;
	SLACK_SIGNING_SECRET: string;
}

type RawServerEnvironment = { [Key in keyof ServerEnvironment]?: string };

export async function createService(
	env: RawServerEnvironment,
	loadLunchPlan?: LoadLunchPlan,
) {
	const appId = env.SLACK_APP_ID?.trim();
	const botToken = env.SLACK_BOT_TOKEN?.trim();
	const signingSecret = env.SLACK_SIGNING_SECRET?.trim();
	if (!appId || !/^A[A-Z0-9]+$/.test(appId))
		throw new Error(
			"Set SLACK_APP_ID to the App ID from Slack’s Basic Information page.",
		);
	if (!botToken) throw new Error("SLACK_BOT_TOKEN is required.");
	if (!signingSecret) throw new Error("SLACK_SIGNING_SECRET is required.");
	const publicUrl = URL.parse(env.FUELR_PUBLIC_URL ?? "");
	if (
		publicUrl?.protocol !== "https:" ||
		publicUrl.href !== `${publicUrl.origin}/`
	) {
		throw new Error(
			"Set FUELR_PUBLIC_URL to the public HTTPS address without a path.",
		);
	}

	const receiver = new ExpressReceiver({
		signingSecret,
		logLevel: LogLevel.ERROR,
	});
	receiver.router.get("/health", (_request, response) => {
		response.json({ status: "ok" });
	});

	const feedrSessionKey = await importFeedrSessionKey(env.FUELR_SESSION_KEY);
	const database = await openDatabase(env.DATABASE_URL);
	const openAIKey = env.OPENAI_API_KEY?.trim();
	const estimateNutrition = openAIKey
		? createNutritionEstimator(openAIKey)
		: undefined;
	const accounts = createAccountAccess(
		database,
		feedrSessionKey,
		loadLunchPlan ??
			createLunchPlanLoader(
				database,
				deriveProfileCheckKey(env.FUELR_SESSION_KEY),
				estimateNutrition,
			),
	);
	const signIns = new SignIns(accounts.connect);
	const slack = await createSlackApp({
		database,
		receiver,
		appId,
		botToken,
		accounts,
		estimateNutrition,
		orderReviews: createOrderReviews(database, accounts),
		signIns,
		publicOrigin: publicUrl.origin,
	}).catch(async (error) => {
		await database.destroy();
		throw error;
	});
	receiver.router.use(
		"/connect",
		feedrSignInRouter(
			signIns,
			publicUrl.origin,
			slack.homeUrl,
			slack.updateSignInHome,
		),
	);
	let workTimer: NodeJS.Timeout | undefined;
	let purchaseChecks: Promise<void> | undefined;
	let privateLunchDeliveries: Promise<void> | undefined;
	let scheduledDraftOrderChecks: Promise<void> | undefined;
	function checkDueWork() {
		// Slow menu reads must not delay a check for an order Feedr may have accepted.
		purchaseChecks ??= checkDuePurchases(
			database,
			accounts,
			slack.workspaceId,
			slack.refreshPurchaseHome,
		)
			.catch(() => console.error("Could not finish checking Feedr orders."))
			.finally(() => {
				purchaseChecks = undefined;
			});
		privateLunchDeliveries ??= slack
			.deliverLunchUpdates()
			.catch(() =>
				console.error("Could not check pending private lunch updates."),
			)
			.finally(() => {
				privateLunchDeliveries = undefined;
			});
		scheduledDraftOrderChecks ??= prepareDueDraftOrders(
			database,
			accounts,
			slack.workspaceId,
			slack.publishScheduledLunchPlan,
		)
			.catch(() =>
				console.error(
					"Could not load the draft order schedules due for a check.",
				),
			)
			.finally(() => {
				scheduledDraftOrderChecks = undefined;
			});
	}

	return {
		async start(...args: Parameters<typeof slack.start>) {
			const server = await slack.start(...args);
			checkDueWork();
			workTimer = setInterval(checkDueWork, 2000).unref();
			return server;
		},
		async stop() {
			clearInterval(workTimer);
			try {
				await Promise.all([
					slack.stop(),
					purchaseChecks,
					privateLunchDeliveries,
					scheduledDraftOrderChecks,
				]);
			} finally {
				await database.destroy();
			}
		},
	};
}

if (import.meta.main) {
	const port = Number(process.env.PORT ?? 3000);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error("PORT must be an integer between 1 and 65535.");
	}
	const app = await createService(process.env);
	await app.start(port);
	console.log(`fuelr is listening on port ${port}.`);

	await Promise.race([once(process, "SIGTERM"), once(process, "SIGINT")]);
	await app.stop();
}
