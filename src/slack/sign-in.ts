import type { Button, HomeView } from "@slack/types";
import type { SignInPrompt } from "#src/sign-in.ts";
import { formatSlackTime } from "./format.ts";

export const connectFeedrAction = "connect_feedr";
export const openSignInAction = "open_sign_in";
export const cancelSignInAction = "cancel_sign_in";

const instructionsByStatus = {
	welcome:
		"Plan office lunches on Feedr. You’ll review each order before it’s placed.",
	cancelled: "Sign-in cancelled. No account was connected.",
	expired: "Your sign-in expired. Try again for a new code.",
	"too-many-attempts": "Too many incorrect codes. Try again for a new code.",
	"awaiting-feedr":
		"Finish signing in to the sample Feedr account in your browser. If you closed the tab, cancel and try again.",
};

function signInButtons(state: SignInPrompt, publicOrigin: string): Button[] {
	if ("linkToken" in state) {
		const cancelButton = {
			type: "button",
			action_id: cancelSignInAction,
			text: { type: "plain_text", text: "Cancel" },
			value: state.linkToken,
		} satisfies Button;
		if (state.status === "awaiting-feedr") return [cancelButton];
		return [
			{
				type: "button",
				action_id: openSignInAction,
				text: { type: "plain_text", text: "Continue in browser" },
				style: "primary",
				url: `${publicOrigin}/connect/${state.linkToken}`,
			},
			cancelButton,
		];
	}
	return [
		{
			type: "button",
			action_id: connectFeedrAction,
			text: {
				type: "plain_text",
				text: state.status === "welcome" ? "Connect Feedr" : "Try again",
			},
			style: "primary",
		},
	];
}

export function signInView(state: SignInPrompt, publicOrigin: string) {
	const pending = "linkToken" in state;
	const instructions =
		state.status === "awaiting-code"
			? `Enter this code in your browser to confirm your Slack account. Keep it private.\n\n*${state.code}*`
			: instructionsByStatus[state.status];
	const context = pending
		? `Sample data · Sign-in expires at ${formatSlackTime(new Date(state.expiresAt))}`
		: "Sample data · No real sign-in or orders";
	return {
		type: "home",
		blocks: [
			{
				type: "header",
				text: {
					type: "plain_text",
					text: pending ? "Connect Feedr" : "🍱 Welcome to fuelr",
					emoji: true,
				},
			},
			{ type: "section", text: { type: "mrkdwn", text: instructions } },
			{ type: "context", elements: [{ type: "mrkdwn", text: context }] },
			{ type: "actions", elements: signInButtons(state, publicOrigin) },
		],
	} satisfies HomeView;
}
