import type { Button, HomeView, ModalView } from "@slack/types";
import {
	type FeedrProfile,
	missingProfileSettings,
} from "#src/lunch/restrictions.ts";
import {
	draftOrderScheduleAction,
	draftOrderScheduleLabel,
} from "./draft-order-schedule.ts";
import { foodLabelName, profileSettingNames } from "./food-labels.ts";
import { boldText, optionList, planContext, richTextBlock } from "./format.ts";
import { refreshPlanAction } from "./home.ts";
import { editGoalsAction, nutritionGoalsLabel } from "./nutrition-goals.ts";
import { officeDaysAction, officeDaysLabel } from "./office-days.ts";

export const switchFeedrAccountAction = "switch_account";
export const disconnectFeedrAction = "disconnect_feedr";
export const feedrProfileAction = "feedr_profile";
export const privacyAction = "privacy";

export function privacyView(estimatesEnabled: boolean): ModalView {
	return {
		type: "modal",
		title: { type: "plain_text", text: "Privacy" },
		close: { type: "plain_text", text: "Close" },
		blocks: [
			richTextBlock([
				boldText("Your account"),
				{
					type: "text",
					text: "\nfuelr links your Slack and Feedr accounts and saves an encrypted Feedr session. It never saves your password. Disconnecting removes the session.",
				},
			]),
			richTextBlock([
				boldText("Your lunch plan"),
				{
					type: "text",
					text: "\nfuelr saves your office days, draft order schedule, nutrition goals, and details of draft and placed orders. It reads your allergies and dietary preferences from Feedr.",
				},
			]),
			richTextBlock([
				boldText("Nutrition estimates"),
				{
					type: "text",
					text: estimatesEnabled
						? "\nTo estimate missing figures, fuelr sends OpenAI menu item names, categories, descriptions, and published nutrition figures. It never sends OpenAI your account details, goals, saved allergies, or dietary preferences.\n\nNumbers that start with ~, like ~450 kcal, are estimates."
						: "\nEstimates are off. fuelr uses only the nutrition figures supplied by Feedr.",
				},
			]),
		],
	};
}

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
	const missing = missingProfileSettings(profile);
	if (missing)
		view.blocks.push(
			planContext(
				`fuelr couldn’t check ${profileSettingNames[missing]} on Feedr. Reopen Feedr profile to try again.`,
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
			text: "Disconnecting pauses your draft order schedule. When you reconnect, fuelr restores your schedule, preferences, drafts, and skipped days. Orders already on Feedr stay as they are.",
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
		{
			type: "actions",
			elements: [
				{
					type: "button",
					action_id: officeDaysAction,
					text: { type: "plain_text", text: officeDaysLabel },
				},
				{
					type: "button",
					action_id: draftOrderScheduleAction,
					text: { type: "plain_text", text: draftOrderScheduleLabel },
				},
				{
					type: "button",
					action_id: editGoalsAction,
					value: "all",
					text: { type: "plain_text", text: nutritionGoalsLabel },
				},
			],
		},
		{ type: "divider" },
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
				{
					type: "button",
					action_id: privacyAction,
					text: { type: "plain_text", text: "Privacy" },
				},
			],
		},
	],
} satisfies HomeView;
