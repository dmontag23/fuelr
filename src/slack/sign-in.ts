import type { Button, HomeView, RichTextBlock } from "@slack/types";
import type { SignInPrompt } from "#src/accounts/sign-in.ts";
import { formatSlackTime } from "./format.ts";

export const connectFeedrAction = "connect_feedr";
export const cancelSignInAction = "cancel_sign_in";

const retryMessages = {
	cancelled: "Sign-in cancelled. No account was connected.",
	expired: "The previous code expired.",
	"save-failed": "Couldn’t save your Feedr connection.",
	"already-linked":
		"This Feedr account is already connected to fuelr. Disconnect it in the original Slack account first. If you can’t access that account, contact your workspace administrator.",
	"too-many-attempts": "Too many incorrect codes.",
};

export function signInView(
	prompt: SignInPrompt,
	publicOrigin: string,
	isSwitchingFeedrAccounts: boolean,
): HomeView {
	let heading = isSwitchingFeedrAccounts
		? "Switch Feedr accounts"
		: "Connect Feedr";
	let instructions = isSwitchingFeedrAccounts
		? "Switching Feedr accounts…"
		: "Saving your Feedr connection…";
	let context = "Sample data";
	const buttons: Button[] = [];

	if (prompt.status === "awaiting-code") {
		const { retryReason } = prompt;
		if (isSwitchingFeedrAccounts) {
			instructions = [
				retryReason && retryMessages[retryReason],
				"When you complete the switch, fuelr will disconnect the Feedr account you’re leaving and turn off its daily meal drafts and notifications.",
				"Enter this code in your browser to confirm it’s you, then choose another Feedr account.",
			]
				.filter(Boolean)
				.join("\n\n");
		} else if (retryReason) {
			instructions = `${retryMessages[retryReason]}\n\nWhen you try again, your browser will ask for this new code to confirm your Slack account.`;
		} else {
			heading = "🍱 Welcome to fuelr";
			instructions =
				"Plan office lunches on Feedr. You’ll review each order before it’s placed.\n\nWhen you connect Feedr, your browser will ask for a code to confirm this Slack account is yours.";
		}
		context += ` · Code expires at ${formatSlackTime(new Date(prompt.expiresAt))}`;
		const buttonLabel = isSwitchingFeedrAccounts
			? "Switch in browser"
			: "Connect Feedr";
		buttons.push({
			type: "button",
			action_id: connectFeedrAction,
			text: {
				type: "plain_text",
				text: retryReason ? "Try again" : buttonLabel,
			},
			style: "primary",
			url: `${publicOrigin}/connect/${prompt.linkToken}`,
			value: prompt.linkToken,
		});
	} else if (prompt.status === "awaiting-feedr") {
		instructions = isSwitchingFeedrAccounts
			? "Choose another Feedr account in your browser."
			: "Finish signing in to Feedr in your browser.";
		instructions += " If you closed the tab, cancel and try again.";
		context += ` · Finish by ${formatSlackTime(new Date(prompt.expiresAt))}`;
	}
	if (
		prompt.status !== "saving-feedr-connection" &&
		(isSwitchingFeedrAccounts || prompt.status === "awaiting-feedr")
	) {
		buttons.push({
			type: "button",
			action_id: cancelSignInAction,
			text: {
				type: "plain_text",
				text: isSwitchingFeedrAccounts ? "Cancel switch" : "Cancel",
			},
			value: prompt.linkToken,
		});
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
	if (buttons.length) view.blocks.push({ type: "actions", elements: buttons });
	view.blocks.push({
		type: "context",
		elements: [{ type: "mrkdwn", text: context }],
	});
	return view;
}
