import type {
	Button,
	ContainerBlock,
	HeaderBlock,
	HomeView,
	KnownBlock,
	LayoutBlock,
	ModalView,
	SectionBlock,
} from "@slack/types";
import { isPausedDay } from "#src/lunch/office-days.ts";
import {
	hasNoSuitableMain,
	isReadyToOrder,
	type LunchDay,
	type LunchItem,
	type LunchPlan,
	orderingEnded,
	priceLunch,
} from "#src/lunch/plan.ts";
import { draftOrderScheduleLabel } from "./draft-order-schedule.ts";
import {
	formatDeliveryDate,
	formatItemDescription,
	formatPrice,
	formatViewerTime,
	planContext,
} from "./format.ts";
import {
	availabilityLabels,
	availabilitySummary,
	formatOrderDeadline,
} from "./lunch-availability.ts";
import { orderLabels, orderSummary, showsOrderStatus } from "./lunch-order.ts";
import { noLunchPlannedLabel, partialMenuNotice } from "./missing-draft.ts";
import { draftGoalSummary, estimatesUnavailableMessage } from "./nutrition.ts";
import { editGoalsAction, nutritionGoalsLabel } from "./nutrition-goals.ts";
import {
	dayPlanButton,
	officeDaysLabel,
	offScheduleLabel,
	skippedLabel,
} from "./office-days.ts";
import {
	purchaseSummary,
	unsentOrderSummary,
	waitingForFeedr,
} from "./purchase.ts";

export const homeHelpAction = "home_help";
export const refreshPlanAction = "refresh_plan";
export const lunchDetailsAction = "lunch_details";
export const reviewAllOrdersAction = "review_all_orders";
export const chooseOrderDatesAction = "choose_order_dates";
const chooseOrderDatesLabel = "Choose dates to review";
export const settingsAction = "settings";
const editGoalsLabel = "Edit nutrition goals";

const settingsButton = {
	type: "button",
	action_id: settingsAction,
	text: { type: "plain_text", text: "Settings" },
} satisfies Button;

export function planUnavailableView(
	message = "Couldn’t load your lunch plan from Feedr. Your account is still connected. Try again in a few minutes.",
) {
	return {
		type: "home",
		blocks: [
			{
				type: "section",
				text: {
					type: "plain_text",
					text: message,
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
}

const statusLabels = {
	draft: "📝 Draft order",
	purchase: waitingForFeedr,
	...orderLabels,
	...availabilityLabels,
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
				text: "fuelr helps you plan office lunches on Feedr. Your draft order schedule, delivery times, and ordering deadlines use your office’s time zone.",
			},
		},
		{
			type: "section",
			text: {
				type: "mrkdwn",
				text: [
					"*Refresh plan* checks Feedr for changes and prepares any new draft orders. It never places an order or sends a private update.",
					`When two or more draft orders are ready, use *Review all new orders* to check them together. Use *${chooseOrderDatesLabel}* to review just the lunches you select.`,
					`In *Settings → ${officeDaysLabel}*, choose which days of the week you want lunch at the office.`,
					`In *Settings → ${draftOrderScheduleLabel}*, choose when fuelr prepares draft orders each day, or turn the schedule off.`,
					"In *Settings → Private lunch updates*, turn messages about new or changed lunches on or off.",
					"On Home, choose *Plan this day* to request a draft lunch order or *Skip this day* if you don’t need lunch. Your choice applies only to the date on that card.",
					`Set your default goals in *Settings → ${nutritionGoalsLabel}*. To change them for one lunch, choose *${editGoalsLabel}* on its card.`,
					`*${statusLabels.draft}*\nfuelr checks your credit, allergies, and dietary preferences before suggesting a main. You haven’t ordered it yet.`,
					`*${noLunchPlannedLabel}*\nOrdering is open, but fuelr couldn’t suggest a main. Choose View details to see why and browse the menu.`,
					`*${waitingForFeedr}*\nfuelr is checking your order. Don’t order again. The result will appear on Home.`,
					`*${statusLabels.ordered}*\nFeedr has confirmed your order for this date.`,
					`*${skippedLabel}*\nYou skipped lunch for this date.`,
					`*${offScheduleLabel}*\nYou haven’t selected this day of the week in *${officeDaysLabel}*.`,
					`*${statusLabels.cancelled}*\nFeedr no longer lists the order. Choose Plan this day if you want a new draft order while ordering is open.`,
					`*${statusLabels["order-unknown"]}*\nChoose Try again to check the order on Feedr.`,
					`*${statusLabels.open}*\nFeedr is taking orders for this delivery.`,
					`*${statusLabels.scheduled}*\nChoose View details to check each delivery’s deadline.`,
					`*${statusLabels["no-service"]}*\nYour office has no lunch delivery that day.`,
					`*${statusLabels["waiting-for-menu"]}*\nFeedr hasn’t published the menu yet.`,
					`*${statusLabels["waiting-for-time"]}*\nThe menu is published, but there’s no delivery time yet.`,
					`*${statusLabels["empty-menu"]}*\nFeedr lists a delivery without any dishes.`,
					`*${statusLabels["not-accepting-orders"]}*\nFeedr isn’t taking orders for this delivery right now.`,
					`*${statusLabels.ended}*\nThe ordering deadline has passed.`,
					`*${statusLabels.unknown}*\nChoose Try again to check Feedr for missing details. You can still review the other days.`,
				].join("\n\n"),
			},
		},
	],
} satisfies ModalView;

function planHeading({ days, hasFailedChecks }: LunchPlan) {
	const daysToReview = days.filter(
		(day) =>
			day.status === "draft" ||
			hasNoSuitableMain(day) ||
			(day.status === "purchase" && day.purchaseStatus === "unexpected-cost") ||
			("foodWarnings" in day && day.foodWarnings.length > 0),
	).length;
	if (daysToReview)
		return `🍱 Lunch plan · ${daysToReview} day${daysToReview > 1 ? "s" : ""} to review`;
	if (
		!hasFailedChecks &&
		days.length &&
		days.every((day) => day.status === "ordered")
	) {
		return "🎉 Lunch plan · All ordered";
	}
	return "🍱 Lunch plan";
}

function describeDraftItem({ name, quantity, options }: LunchItem) {
	return formatItemDescription(
		quantity === 1 ? name : `${quantity} × ${name}`,
		options,
	);
}

export function lunchSummary(day: LunchDay) {
	if (day.status === "purchase") return purchaseSummary(day);
	if (showsOrderStatus(day)) return orderSummary(day);
	if (day.status !== "draft") {
		const summary = availabilitySummary(day);
		if (day.schedule === "skipped") return { ...summary, status: skippedLabel };
		if (day.schedule === "off-schedule")
			return { ...summary, status: offScheduleLabel };
		return summary;
	}
	const items = day.items.map(describeDraftItem);
	const { totalPence } = priceLunch(day.items);
	const goals = draftGoalSummary(day);
	const deadline = formatOrderDeadline(day.date, {
		deadline: day.deadline,
		status: "open",
	});
	return {
		status: statusLabels[day.status],
		details: [
			{
				type: "section",
				text: { type: "plain_text", text: items.join("\n") },
			} satisfies SectionBlock,
			planContext(`${day.vendor} · ${formatPrice(totalPence)}`),
			...(goals ? [planContext(goals)] : []),
			...(deadline ? [planContext(deadline)] : []),
		],
	};
}

function lunchRow(officeId: string, days: readonly LunchDay[]): LayoutBlock {
	const cards: ContainerBlock[] = [];
	const fallback: LayoutBlock["fallback"] = [];
	for (const day of days) {
		const date = formatDeliveryDate(day.date);
		const { status, details } = lunchSummary(day);
		if (orderingEnded(day) && !isPausedDay(day.schedule))
			details.unshift(planContext("No order placed."));
		else if (day.previousAttempt)
			details.unshift(
				planContext(unsentOrderSummary(day.previousAttempt).message),
			);
		const notice = partialMenuNotice(day);
		if (notice) details.push(planContext(notice));
		const card: ContainerBlock = {
			type: "container",
			// A full-width card stretches across the row when it's the only lunch.
			width: "narrow",
			title: { type: "plain_text", text: date },
			subtitle: { type: "plain_text", text: status, emoji: true },
			child_blocks: [...details],
		};
		// Older Slack clients replace the whole row with its fallback blocks.
		const heading: SectionBlock = {
			type: "section",
			text: { type: "mrkdwn", text: `*${date}* · ${status}` },
		};
		const isDraft = day.status === "draft";
		const label = isDraft
			? "Review order"
			: day.status === "ordered" || day.status === "purchase"
				? "View order"
				: "View details";
		const button: Button = {
			type: "button",
			action_id: lunchDetailsAction,
			text: { type: "plain_text", text: label },
			accessibility_label: `${label} for ${date}`,
			value: day.date.toString(),
			style: isDraft ? "primary" : undefined,
		};
		const actions = [button];
		heading.accessory = button;
		cards.push(card);
		fallback.push(heading, ...details);
		if (
			!isPausedDay(day.schedule) &&
			(isDraft ||
				day.status === "waiting-for-menu" ||
				day.status === "waiting-for-time" ||
				(day.status === "scheduled" &&
					day.deliveries.some((delivery) => delivery.status === "open")))
		) {
			const editGoals: Button = {
				type: "button",
				action_id: editGoalsAction,
				text: { type: "plain_text", text: editGoalsLabel },
				accessibility_label: `${editGoalsLabel} for ${date}`,
				value: day.date.toString(),
			};
			actions.push(editGoals);
			fallback.push({
				type: "section",
				text: { type: "plain_text", text: `Nutrition goals for ${date}` },
				accessory: editGoals,
			});
		}
		const dateButton = dayPlanButton(officeId, day);
		if (dateButton) {
			actions.push(dateButton);
			fallback.push({
				type: "section",
				text: { type: "plain_text", text: date },
				accessory: dateButton,
			});
		}
		card.child_blocks.push({ type: "actions", elements: actions });
	}
	return {
		type: "layout",
		label: "Lunches by date",
		rows: [{ items: cards.map((block) => ({ block })) }],
		fallback,
	};
}

export function homeHeading(text: string) {
	// TODO: Remove `& { level: 1 }` when @slack/types declares HeaderBlock.level.
	// https://docs.slack.dev/tools/node-slack-sdk/reference/types/interfaces/HeaderBlock/
	return {
		type: "header",
		level: 1,
		text: { type: "plain_text", text, emoji: true },
	} satisfies HeaderBlock & { level: 1 };
}

export function homeView(plan: LunchPlan, refreshedAt: Date) {
	if (!plan.days.length && plan.hasFailedChecks) return planUnavailableView();
	const { name, company, office } = plan.account;
	const blocks: KnownBlock[] = [
		homeHeading(planHeading(plan)),
		planContext(`Connected as ${name} · ${company} · ${office}`),
	];
	if (plan.estimatesUnavailable)
		blocks.push(planContext(estimatesUnavailableMessage));

	const drafts = plan.days.filter(isReadyToOrder);
	if (drafts.length > 1)
		blocks.push({
			type: "actions",
			elements: [
				{
					type: "button",
					action_id: reviewAllOrdersAction,
					text: { type: "plain_text", text: "Review all new orders" },
					style: "primary",
				},
				{
					type: "button",
					action_id: chooseOrderDatesAction,
					text: { type: "plain_text", text: chooseOrderDatesLabel },
					value: JSON.stringify(drafts.map((draft) => draft.date.toString())),
				},
			],
		});

	if (!plan.days.length) {
		blocks.push({
			type: "section",
			text: { type: "plain_text", text: "No lunches to show yet." },
		});
	}

	// Slack fits up to three items per row and stacks them on mobile.
	for (let index = 0; index < plan.days.length; index += 3) {
		blocks.push(
			lunchRow(plan.account.officeId, plan.days.slice(index, index + 3)),
		);
	}

	blocks.push({ type: "divider" });
	blocks.push({
		type: "actions",
		elements: [
			{
				type: "button",
				action_id: refreshPlanAction,
				text: {
					type: "plain_text",
					text: plan.hasFailedChecks ? "Try again" : "Refresh plan",
				},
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
				text: plan.hasFailedChecks
					? "Some lunch details didn’t load from Feedr."
					: `Refreshed at ${formatViewerTime(refreshedAt)}`,
			},
		],
	});

	return { type: "home", blocks } satisfies HomeView;
}
