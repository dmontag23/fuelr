import type { Button, HomeView, RichTextBlock } from "@slack/types";
import type { FeedrLink } from "#src/accounts/account-access.ts";
import { type SignInPrompt, signInPurpose } from "#src/accounts/sign-in.ts";
import { defaultDraftOrderScheduleTime } from "#src/lunch/draft-order-schedule.ts";
import { formatViewerTime } from "./format.ts";
import { disconnectFeedrButton } from "./settings.ts";

export const connectFeedrAction = "connect_feedr";
export const cancelSignInAction = "cancel_sign_in";

// Wait until the user returns before issuing a short-lived sign-in code.
export const draftOrderSchedulePausedView = {
	type: "home",
	blocks: [
		{
			type: "section",
			text: {
				type: "plain_text",
				text: "Your Feedr sign-in expired. Reconnect the same account so fuelr can prepare draft orders each day.",
			},
		},
		{
			type: "actions",
			elements: [
				{
					type: "button",
					action_id: connectFeedrAction,
					text: { type: "plain_text", text: "Reconnect Feedr" },
					style: "primary",
				},
				disconnectFeedrButton,
			],
		},
	],
} satisfies HomeView;

const retryMessages = {
	"invalid-credentials": "Feedr didn’t accept that email and password.",
	"additional-step":
		"Feedr requires another sign-in step that fuelr doesn’t support.",
	"feedr-unavailable": "Couldn’t verify your Feedr account. Try again later.",
	"different-account":
		"That’s a different Feedr account. Your original account is still linked.",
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
	expectedLink?: FeedrLink,
): HomeView {
	const purpose = signInPurpose(expectedLink);
	let heading = {
		connect: "Connect Feedr",
		switch: "Switch Feedr accounts",
		reconnect: "Reconnect Feedr",
	}[purpose];
	let instructions =
		purpose === "switch"
			? "Switching Feedr accounts…"
			: "Saving your Feedr connection…";
	let deadline: string | undefined;
	const buttons: Button[] = [];

	if (prompt.status === "awaiting-code") {
		const { retryReason } = prompt;
		if (purpose === "reconnect") {
			const reason = retryReason
				? retryMessages[retryReason]
				: "Your Feedr sign-in expired. Lunch planning is paused.";
			instructions =
				reason +
				"\n\nEnter this code in your browser, then sign in to the same Feedr account.";
		} else if (purpose === "switch") {
			instructions = [
				retryReason && retryMessages[retryReason],
				"Switching disconnects your current Feedr account. If you switch back, fuelr restores its draft order schedule and remembers whether you want private lunch updates.",
				"Enter this code in your browser, then enter the email and password for another Feedr account.",
			]
				.filter(Boolean)
				.join("\n\n");
		} else if (retryReason) {
			instructions = `${retryMessages[retryReason]}\n\nWhen you try again, your browser will ask for this new code to confirm your Slack account.`;
		} else {
			heading = "🍱 Welcome to fuelr";
			instructions = `Plan office lunches on Feedr. For new accounts, fuelr prepares draft orders every day at ${defaultDraftOrderScheduleTime} in your office’s time zone. You’ll review each order before it’s placed on Feedr.\n\nPrivate lunch updates are on by default. You’ll get one message with any new or changed lunches. Turn updates off in *Settings* at any time.\n\nWhen you connect Feedr, your browser will ask for a code to confirm this Slack account is yours.`;
		}
		deadline = `Code expires at ${formatViewerTime(new Date(prompt.expiresAt))}`;
		const buttonLabel = {
			connect: "Connect Feedr",
			switch: "Switch in browser",
			reconnect: "Reconnect Feedr",
		}[purpose];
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
		if (purpose === "reconnect") buttons.push(disconnectFeedrButton);
	} else if (prompt.status === "awaiting-feedr") {
		instructions =
			purpose === "switch"
				? "Enter the other Feedr account’s email and password in your browser."
				: "Finish signing in to Feedr in your browser.";
		instructions += " If you closed the tab, cancel and try again.";
		deadline = `Finish by ${formatViewerTime(new Date(prompt.expiresAt))}`;
	}
	if (
		prompt.status !== "saving-feedr-connection" &&
		(purpose === "switch" || prompt.status === "awaiting-feedr")
	) {
		buttons.push({
			type: "button",
			action_id: cancelSignInAction,
			text: {
				type: "plain_text",
				text: purpose === "switch" ? "Cancel switch" : "Cancel",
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
	if (deadline)
		view.blocks.push({
			type: "context",
			elements: [{ type: "mrkdwn", text: deadline }],
		});
	return view;
}
