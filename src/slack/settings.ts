import type {
	Button,
	ContainerBlock,
	HomeView,
	LayoutBlock,
	ModalView,
	SectionBlock,
} from "@slack/types";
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
import { homeHeading, refreshPlanAction } from "./home.ts";
import {
	turnOffUpdatesAction,
	turnOffUpdatesLabel,
	turnOnUpdatesAction,
} from "./lunch-updates.ts";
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
				boldText("Private lunch updates"),
				{
					type: "text",
					text: "\nfuelr remembers whether you want private lunch updates. If Slack doesn’t confirm delivery, fuelr checks its recent messages with you to avoid sending the same update twice. It also reads a previous update to remove outdated buttons without losing the message.",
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
			text: "Disconnecting pauses your draft order schedule and private lunch updates. When you reconnect, fuelr restores your schedule, preferences, drafts, and skipped days. Orders already on Feedr stay as they are.",
		},
		confirm: { type: "plain_text", text: "Disconnect Feedr" },
		deny: { type: "plain_text", text: "Cancel" },
		style: "danger",
	},
} satisfies Button;

function settingsButton(actionId: string, label: string): Button {
	return {
		type: "button",
		action_id: actionId,
		text: { type: "plain_text", text: label },
	};
}

function settingsCard(title: string, buttons: Button[], description?: string) {
	const card: ContainerBlock = {
		type: "container",
		width: "narrow",
		title: { type: "plain_text", text: title },
		child_blocks: [],
	};
	if (description)
		card.child_blocks.push({
			type: "section",
			text: { type: "plain_text", text: description },
		});
	for (const button of buttons)
		card.child_blocks.push({ type: "actions", elements: [button] });
	return { block: card };
}

function fallbackSetting(description: string, button: Button): SectionBlock {
	return {
		type: "section",
		text: { type: "mrkdwn", text: description },
		accessory: button,
	};
}

export function settingsView(updatesEnabled: boolean) {
	const officeDaysButton = settingsButton(officeDaysAction, officeDaysLabel);
	const scheduleButton = settingsButton(
		draftOrderScheduleAction,
		draftOrderScheduleLabel,
	);
	const goalsButton = {
		...settingsButton(editGoalsAction, nutritionGoalsLabel),
		value: "all",
	} satisfies Button;
	const updatesTitle = `Private lunch updates · ${updatesEnabled ? "On" : "Off"}`;
	const updatesDescription = updatesEnabled
		? "When fuelr prepares draft orders each day, you’ll get one message with any new or changed lunches."
		: "New and changed lunches still appear on Home. You won’t get a private message about them.";
	const updatesButton = updatesEnabled
		? settingsButton(turnOffUpdatesAction, turnOffUpdatesLabel)
		: settingsButton(turnOnUpdatesAction, "Turn on updates");
	const profileButton = settingsButton(feedrProfileAction, "Feedr profile");
	const switchAccountButton = settingsButton(
		switchFeedrAccountAction,
		"Switch account",
	);
	const settingsLayout = {
		type: "layout",
		label: "Lunch and account settings",
		rows: [
			{
				items: [
					settingsCard("Lunch planning", [
						officeDaysButton,
						scheduleButton,
						goalsButton,
					]),
					settingsCard(updatesTitle, [updatesButton], updatesDescription),
					settingsCard("Feedr account", [
						profileButton,
						switchAccountButton,
						disconnectFeedrButton,
					]),
				],
			},
		],
		// Older Slack clients need a separate section for each button.
		fallback: [
			fallbackSetting(
				"Choose which days you want lunch at the office.",
				officeDaysButton,
			),
			fallbackSetting(
				"Choose when fuelr prepares draft orders each day.",
				scheduleButton,
			),
			fallbackSetting("Set your default nutrition goals.", goalsButton),
			{ type: "divider" },
			fallbackSetting(
				`*${updatesTitle}*\n${updatesDescription}`,
				updatesButton,
			),
			{ type: "divider" },
			fallbackSetting(
				"See your allergies and dietary preferences.",
				profileButton,
			),
			fallbackSetting("Use a different Feedr account.", switchAccountButton),
			fallbackSetting(
				"Disconnect your Feedr account from Slack.",
				disconnectFeedrButton,
			),
		],
	} satisfies LayoutBlock;
	return {
		type: "home",
		blocks: [
			homeHeading("⚙️ Settings"),
			settingsLayout,
			{ type: "divider" },
			{
				type: "actions",
				elements: [
					settingsButton(refreshPlanAction, "Back to lunch plan"),
					settingsButton(privacyAction, "Privacy"),
				],
			},
		],
	} satisfies HomeView;
}
