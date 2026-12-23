import "./check-node-version.ts";
import { once } from "node:events";
import { ExpressReceiver, LogLevel } from "@slack/bolt";
import { sampleSignInRouter } from "#src/browser/sample-sign-in.ts";
import { SignIns } from "#src/sign-in.ts";
import { createSlackApp, type GetLunchPlanForUser } from "#src/slack/app.ts";
import { samplePlan } from "./sample-plan.ts";

export interface ServerEnvironment {
	FUELR_MODE: "sample";
	FUELR_PUBLIC_URL: string;
	SLACK_BOT_TOKEN: string;
	SLACK_SIGNING_SECRET: string;
}

type RawServerEnvironment = { [Key in keyof ServerEnvironment]?: string };

export async function createService(
	env: RawServerEnvironment,
	getLunchPlanForUser: GetLunchPlanForUser = async () => samplePlan(),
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

	const signIns = new SignIns();
	const slack = await createSlackApp({
		receiver,
		botToken,
		mode,
		getLunchPlanForUser,
		signIns,
		publicOrigin: publicUrl.origin,
	});
	receiver.router.use(
		"/connect",
		sampleSignInRouter(signIns, publicUrl.origin, slack),
	);
	return slack;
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
