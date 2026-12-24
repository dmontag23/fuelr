import "./check-node-version.ts";
import { once } from "node:events";
import { ExpressReceiver, LogLevel } from "@slack/bolt";
import {
	createAccountAccess,
	type LoadLunchPlan,
} from "#src/accounts/account-access.ts";
import { importFeedrSessionKey } from "#src/accounts/feedr-session-encryption.ts";
import { SignIns } from "#src/accounts/sign-in.ts";
import { sampleFeedrSignInRouter } from "#src/browser/sample-feedr-sign-in.ts";
import { openDatabase } from "#src/database/postgres.ts";
import { signInToSampleFeedr } from "#src/sample-feedr-data/account.ts";
import { createSampleLunchPlan } from "#src/sample-feedr-data/lunch-plan.ts";
import { createSlackApp } from "#src/slack/app.ts";

export interface ServerEnvironment {
	DATABASE_URL: string;
	FUELR_SESSION_KEY: string;
	FUELR_MODE: "sample";
	FUELR_PUBLIC_URL: string;
	SLACK_BOT_TOKEN: string;
	SLACK_SIGNING_SECRET: string;
}

type RawServerEnvironment = { [Key in keyof ServerEnvironment]?: string };

export async function createService(
	env: RawServerEnvironment,
	loadLunchPlan: LoadLunchPlan = async () => createSampleLunchPlan(),
) {
	const mode = env.FUELR_MODE;
	if (mode !== "sample") {
		throw new Error("Set FUELR_MODE=sample to run fuelr with example lunches.");
	}
	const botToken = env.SLACK_BOT_TOKEN?.trim();
	const signingSecret = env.SLACK_SIGNING_SECRET?.trim();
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
	const accounts = createAccountAccess(
		database,
		feedrSessionKey,
		loadLunchPlan,
	);
	const signIns = new SignIns((member) =>
		accounts.connect(member, signInToSampleFeedr(member)),
	);
	const slack = await createSlackApp({
		receiver,
		botToken,
		mode,
		accounts,
		signIns,
		publicOrigin: publicUrl.origin,
	}).catch(async (error) => {
		await database.destroy();
		throw error;
	});
	receiver.router.use(
		"/connect",
		sampleFeedrSignInRouter(signIns, publicUrl.origin, slack),
	);
	return {
		start: slack.start,
		async stop() {
			try {
				await slack.stop();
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
