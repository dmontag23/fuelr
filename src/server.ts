import "./check-node-version.ts";
import { once } from "node:events";
import { ExpressReceiver, LogLevel } from "@slack/bolt";
import { createSlackApp, type GetLunchPlanForUser } from "#src/slack/app.ts";
import { samplePlan } from "./sample-plan.ts";

export interface ServerEnvironment {
	FUELR_MODE: "sample";
	SLACK_BOT_TOKEN: string;
	SLACK_SIGNING_SECRET: string;
}

type RawServerEnvironment = { [Key in keyof ServerEnvironment]?: string };

export function createService(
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

	const receiver = new ExpressReceiver({
		signingSecret,
		logLevel: LogLevel.ERROR,
	});
	receiver.router.get("/health", (_request, response) => {
		response.json({ status: "ok" });
	});

	return createSlackApp({ receiver, botToken, mode, getLunchPlanForUser });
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
