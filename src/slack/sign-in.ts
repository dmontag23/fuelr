import type { Button, HomeView, RichTextBlock } from "@slack/types";
import type { SignInPrompt } from "#src/accounts/sign-in.ts";
import { formatSlackTime } from "./format.ts";

export const connectFeedrAction = "connect_feedr";
export const cancelSignInAction = "cancel_sign_in";

const retryMessages = {
	cancelled: "Sign-in cancelled. No account was connected.",
	expired: "Your sign-in expired.",
	"save-failed": "Couldn’t save your Feedr connection.",
	"already-linked":
		"This Feedr account is already connected to fuelr. Disconnect it in the original Slack account first. If you can’t access that account, contact your workspace administrator.",
	"too-many-attempts": "Too many incorrect codes.",
};

export function signInView(
	prompt: SignInPrompt,
	publicOrigin: string,
): HomeView {
	let heading = "Connect Feedr";
	let instructions = "Saving your Feedr connection…";
	let context = "Sample data";
	let button: Button | undefined;

	if (prompt.status === "awaiting-code") {
		const { retryReason } = prompt;
		const introduction = retryReason
			? retryMessages[retryReason]
			: "Plan office lunches on Feedr. You’ll review each order before it’s placed.";
		if (!retryReason) heading = "🍱 Welcome to fuelr";
		const codeExplanation = retryReason
			? "When you try again, your browser will ask for this new code to confirm your Slack account."
			: "When you connect Feedr, your browser will ask for a code to confirm this Slack account is yours.";
		instructions = `${introduction}\n\n${codeExplanation}`;
		context += ` · Code expires at ${formatSlackTime(new Date(prompt.expiresAt))}`;
		button = {
			type: "button",
			action_id: connectFeedrAction,
			text: {
				type: "plain_text",
				text: retryReason ? "Try again" : "Connect Feedr",
			},
			style: "primary",
			url: `${publicOrigin}/connect/${prompt.linkToken}`,
			value: prompt.linkToken,
		};
	} else if (prompt.status === "awaiting-feedr") {
		instructions =
			"Finish signing in to Feedr in your browser. If you closed the tab, cancel and try again.";
		context += ` · Sign-in expires at ${formatSlackTime(new Date(prompt.expiresAt))}`;
		button = {
			type: "button",
			action_id: cancelSignInAction,
			text: { type: "plain_text", text: "Cancel" },
			value: prompt.linkToken,
		};
	}

	const view: HomeView = {
		type: "home",
		blocks: [
			{
				type: "header",
				text: { type: "plain_text", text: heading, emoji: true },
			},
			{ type: "section", text: { type: "mrkdwn", text: instructions } },
		],
	};
	if (prompt.status === "awaiting-code") {
		const groupedCode = `${prompt.code.slice(0, 3)} ${prompt.code.slice(3)}`;
		view.blocks.push({
			type: "rich_text",
			elements: [
				{
					type: "rich_text_section",
					elements: [
						{ type: "text", text: groupedCode, style: { bold: true } },
					],
				},
			],
		} satisfies RichTextBlock);
	}
	if (button) view.blocks.push({ type: "actions", elements: [button] });
	view.blocks.push({
		type: "context",
		elements: [{ type: "mrkdwn", text: context }],
	});
	return view;
}
