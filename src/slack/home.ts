import type {
	Button,
	ContainerBlock,
	ContextBlock,
	HeaderBlock,
	HomeView,
	KnownBlock,
	LayoutBlock,
	ModalView,
	SectionBlock,
} from "@slack/types";
import { type LunchDay, type LunchPlan, priceLunch } from "#src/lunch-plan.ts";
import {
	formatDeliveryDate,
	formatItemDescription,
	formatPrice,
	formatSlackTime,
	planContext,
} from "./format.ts";

export const homeHelpAction = "home_help";
export const refreshPlanAction = "refresh_plan";
export const reviewOrderAction = "review_order";
export const settingsAction = "settings";

const settingsButton = {
	type: "button",
	action_id: settingsAction,
	text: { type: "plain_text", text: "Settings" },
} satisfies Button;

export const planUnavailableView = {
	type: "home",
	blocks: [
		{
			type: "section",
			text: {
				type: "plain_text",
				text: "Couldn’t load your lunch plan. Your account is still connected.",
			},
		},
		{
			type: "actions",
			elements: [
				{
					type: "button",
					action_id: refreshPlanAction,
					text: { type: "plain_text", text: "Try again" },
				},
				settingsButton,
			],
		},
	],
} satisfies HomeView;

const statusLabels = {
	draft: "📝 Draft order",
	ordered: "✅ Ordered on Feedr",
	"waiting-for-menu": "⏳ Waiting for menu",
} satisfies Record<LunchDay["status"], string>;

export const homeHelp = {
	type: "modal",
	title: { type: "plain_text", text: "Lunch plan help" },
	close: { type: "plain_text", text: "Close" },
	blocks: [
		{
			type: "section",
			text: {
				type: "plain_text",
				text: "fuelr helps you plan lunches on Feedr. Each date shows when lunch will arrive at your office.",
			},
		},
		{
			type: "section",
			text: {
				type: "mrkdwn",
				text: [
					`*${statusLabels.draft}*\nThis is a suggestion. You haven’t ordered it yet.`,
					`*${statusLabels.ordered}*\nFeedr has confirmed your order for this date.`,
					`*${statusLabels["waiting-for-menu"]}*\nFeedr hasn’t shared the menu for this date yet.`,
				].join("\n\n"),
			},
		},
	],
} satisfies ModalView;

function planHeading(days: readonly LunchDay[]) {
	const drafts = days.filter((day) => day.status === "draft").length;
	if (drafts)
		return `🍱 Lunch plan · ${drafts} day${drafts > 1 ? "s" : ""} to review`;
	if (days.length && days.every((day) => day.status === "ordered")) {
		return "🎉 Lunch plan · All ordered";
	}
	return "🍱 Lunch plan";
}

function lunchDetails(day: LunchDay): (SectionBlock | ContextBlock)[] {
	if (day.status === "waiting-for-menu") {
		return [
			{
				type: "context",
				elements: [
					{ type: "plain_text", text: "Feedr hasn’t posted the menu yet." },
				],
			},
		];
	}
	const items = day.items.map(({ name, quantity, options }) => {
		const item = quantity === 1 ? name : `${quantity} × ${name}`;
		return formatItemDescription(item, options);
	});
	const { totalPence } = priceLunch(day.items);
	return [
		{
			type: "section",
			text: { type: "plain_text", text: items.join("\n") },
		},
		{
			type: "context",
			elements: [
				{
					type: "plain_text",
					text: `${day.vendor} · ${formatPrice(totalPence)}`,
				},
			],
		},
	];
}

function lunchRow(days: readonly LunchDay[]): LayoutBlock {
	const cards: ContainerBlock[] = [];
	const fallback: (SectionBlock | ContextBlock)[] = [];
	for (const day of days) {
		const date = formatDeliveryDate(day.date);
		const status = statusLabels[day.status];
		const details = lunchDetails(day);
		const card: ContainerBlock = {
			type: "container",
			width: "full",
			title: { type: "plain_text", text: date },
			subtitle: { type: "plain_text", text: status, emoji: true },
			child_blocks: [...details],
		};
		// Older Slack clients replace the whole row with its fallback blocks.
		const heading: SectionBlock = {
			type: "section",
			text: { type: "mrkdwn", text: `*${date}* · ${status}` },
		};
		if (day.status === "draft") {
			const reviewButton: Button = {
				type: "button",
				action_id: reviewOrderAction,
				text: { type: "plain_text", text: "Review order" },
				accessibility_label: `Review order for ${date}`,
				value: day.date.toString(),
				style: "primary",
			};
			card.child_blocks.push({ type: "actions", elements: [reviewButton] });
			heading.accessory = reviewButton;
		}
		cards.push(card);
		fallback.push(heading, ...details);
	}
	return {
		type: "layout",
		label: "Lunches by date",
		rows: [{ items: cards.map((block) => ({ block })) }],
		fallback,
	};
}

export function homeView(plan: LunchPlan, refreshedAt: Date) {
	// TODO: Remove `& { level: 1 }` when @slack/types declares HeaderBlock.level.
	// https://docs.slack.dev/tools/node-slack-sdk/reference/types/interfaces/HeaderBlock/
	const heading = {
		type: "header",
		level: 1,
		text: { type: "plain_text", text: planHeading(plan.days), emoji: true },
	} satisfies HeaderBlock & { level: 1 };
	const { name, company, office } = plan.account;
	const blocks: KnownBlock[] = [
		heading,
		planContext(`✅ Connected as ${name} · ${company} · ${office}`),
	];

	if (!plan.days.length) {
		blocks.push({
			type: "section",
			text: { type: "plain_text", text: "No lunches to show yet." },
		});
	}

	// Slack fits up to three items per row and stacks them on mobile.
	for (let index = 0; index < plan.days.length; index += 3) {
		blocks.push(lunchRow(plan.days.slice(index, index + 3)));
	}

	blocks.push({ type: "divider" });
	blocks.push({
		type: "actions",
		elements: [
			{
				type: "button",
				action_id: refreshPlanAction,
				text: { type: "plain_text", text: "Refresh" },
			},
			settingsButton,
			{
				type: "button",
				action_id: homeHelpAction,
				text: { type: "plain_text", text: "Help" },
			},
		],
	});

	blocks.push({
		type: "context",
		elements: [
			{
				type: "mrkdwn",
				text: `Refreshed at ${formatSlackTime(refreshedAt)}`,
			},
		],
	});

	return { type: "home", blocks } satisfies HomeView;
}
