import type { Button, HomeView } from "@slack/types";
import { planContext } from "./format.ts";
import { refreshPlanAction } from "./home.ts";

export const switchFeedrAccountAction = "switch_account";
export const disconnectFeedrAction = "disconnect_feedr";

export const disconnectFeedrButton = {
	type: "button",
	action_id: disconnectFeedrAction,
	text: { type: "plain_text", text: "Disconnect Feedr" },
	confirm: {
		title: { type: "plain_text", text: "Disconnect Feedr?" },
		text: {
			type: "plain_text",
			text: "This disconnects Feedr from fuelr on Slack. Once you confirm, daily meal drafts and notifications will stop for your current Feedr account. Your preferences, upcoming drafts, and skipped days are saved. Orders already on Feedr stay as they are.",
		},
		confirm: { type: "plain_text", text: "Disconnect Feedr" },
		deny: { type: "plain_text", text: "Cancel" },
		style: "danger",
	},
} satisfies Button;

export const settingsView = {
	type: "home",
	blocks: [
		{ type: "header", text: { type: "plain_text", text: "Settings" } },
		planContext("Feedr connected"),
		{
			type: "actions",
			elements: [
				{
					type: "button",
					action_id: switchFeedrAccountAction,
					text: { type: "plain_text", text: "Switch account" },
				},
				disconnectFeedrButton,
			],
		},
		{ type: "divider" },
		{
			type: "actions",
			elements: [
				{
					type: "button",
					action_id: refreshPlanAction,
					text: { type: "plain_text", text: "Back to lunch plan" },
				},
			],
		},
	],
} satisfies HomeView;
