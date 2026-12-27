import type { Button, HomeView, ModalView } from "@slack/types";
import type { FeedrProfile } from "#src/lunch/restrictions.ts";
import { foodLabelName } from "./food-labels.ts";
import { boldText, optionList, planContext, richTextBlock } from "./format.ts";
import { refreshPlanAction } from "./home.ts";

export const switchFeedrAccountAction = "switch_account";
export const disconnectFeedrAction = "disconnect_feedr";
export const feedrProfileAction = "feedr_profile";

export function feedrProfileView(profile: FeedrProfile | string): ModalView {
	const view: ModalView = {
		type: "modal",
		title: { type: "plain_text", text: "Feedr profile" },
		close: { type: "plain_text", text: "Close" },
		blocks: [],
	};
	if (typeof profile === "string") {
		view.blocks.push(planContext(profile));
		return view;
	}
	for (const [title, settings] of [
		["Allergies", profile.allergies],
		["Dietary preferences", profile.dietaryPreferences],
	] as const) {
		const selected = settings
			? optionList.format(settings.map(foodLabelName)) || "None"
			: "Unavailable";
		view.blocks.push(
			richTextBlock([boldText(title), { type: "text", text: `\n${selected}` }]),
		);
	}
	if (!profile.allergies || !profile.dietaryPreferences)
		view.blocks.push(
			planContext(
				"Feedr didn’t return all your settings. Close this dialog and open Feedr profile again to retry.",
			),
		);
	return view;
}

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
					action_id: feedrProfileAction,
					text: { type: "plain_text", text: "Feedr profile" },
				},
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
