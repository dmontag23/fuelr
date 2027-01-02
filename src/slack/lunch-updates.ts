import type { webApi } from "@slack/bolt";
import type { Button, Overflow } from "@slack/types";
import {
	isLunchUpdateCurrent,
	type LunchChange,
	lunchUpdateItems,
} from "#src/lunch/lunch-updates.ts";
import { type LunchDay, type LunchPlan, priceLunch } from "#src/lunch/plan.ts";
import {
	boldText,
	formatDeliveryDate,
	formatPrice,
	officeTimeZoneLabel,
	plainTextSections,
	richTextBlock,
} from "./format.ts";
import { formatOrderDeadline } from "./lunch-availability.ts";
import { describeLunchItems } from "./lunch-order.ts";
import { noLunchPlannedLabel } from "./missing-draft.ts";

function orderDeadlines(day: LunchDay, now: number) {
	if (day.status === "draft" && day.deadline) return [day.deadline];
	if (day.status !== "scheduled") return [];
	return day.deliveries.flatMap(({ status, deadline }) =>
		status === "open" && deadline && deadline.epochMilliseconds > now
			? [deadline]
			: [],
	);
}

function describeChange(day: LunchDay, change: LunchChange) {
	if (day.status === "cancelled") return "Cancelled on Feedr";
	if (day.status === "ordered" && change.kind === "order-changed")
		return `Feedr now lists ${describeLunchItems(day.items)} instead of ${describeLunchItems(change.previousItems)}.`;
	if (day.status === "scheduled") return noLunchPlannedLabel;
	if (day.status !== "draft") return;
	const food = describeLunchItems(lunchUpdateItems(day.items));
	const price = formatPrice(priceLunch(day.items).totalPence);
	if (change.kind === "draft-replaced") {
		const previousFood = describeLunchItems(change.previousItems);
		return change.previousVendor
			? `${food} from ${day.vendor} · ${price}.\nReplaces ${previousFood} from ${change.previousVendor}`
			: `${food} · ${price}.\nReplaces ${previousFood}`;
	}
	if (change.kind === "draft-price-increased")
		return `${food} · Now ${price}, up from ${formatPrice(change.previousTotalPence)}`;
	return `${food} · ${price}`;
}

export function pendingLunchSummaries(
	plan: LunchPlan,
	includedDates?: ReadonlySet<string>,
) {
	const now = Date.now();
	const changes = plan.days.flatMap((day) => {
		if (
			!day.pendingUpdate ||
			(includedDates && !includedDates.has(day.date.toString()))
		)
			return [];
		const { notificationGroupId, change } = day.pendingUpdate;
		if (!isLunchUpdateCurrent(change, day, now)) return [];
		const description = describeChange(day, change);
		return description
			? [
					{
						notificationGroupId,
						date: day.date,
						status: day.status,
						deadlines: orderDeadlines(day, now),
						description,
					},
				]
			: [];
	});
	const groups = Map.groupBy(changes, (update) => update.notificationGroupId);
	return Array.from(groups, ([notificationGroupId, lunches]) => ({
		notificationGroupId,
		lunches,
	}));
}

export const reviewLunchUpdateAction = "review_lunch_update";
export const openLunchPlanAction = "open_lunch_plan";
export const lunchUpdateMenuAction = "lunch_update_menu";
export const turnOffUpdatesAction = "turn_off_lunch_updates";
export const turnOffUpdatesLabel = "Turn off updates";
export const turnOnUpdatesAction = "turn_on_lunch_updates";
export const outdatedLunchUpdateNotice =
	"This update is out of date. Check Home for your current lunch plan.";

type LunchSummary = ReturnType<typeof pendingLunchSummaries>[number];

function lunchSummaryContent(lunches: LunchSummary["lunches"]) {
	const draftCount = lunches.filter((lunch) => lunch.status === "draft").length;
	const draftsOnly = draftCount === lunches.length;
	const allUnplanned = lunches.every((lunch) => lunch.status === "scheduled");
	const singleChangedOrder =
		lunches.length === 1 && lunches[0]?.status === "ordered";
	let title = "Lunch plan updated";
	if (allUnplanned) title = noLunchPlannedLabel;
	else if (singleChangedOrder) title = "Order changed on Feedr";
	else if (draftsOnly)
		title =
			draftCount === 1
				? "Draft order ready"
				: `${draftCount} draft orders ready`;

	const rows = lunches.map(({ date, status, deadlines, description }) => {
		const dateLabel = formatDeliveryDate(date);
		const deadlineLabels = new Set(
			deadlines.map(
				(deadline) =>
					`${formatOrderDeadline(date, { deadline, status: "open" })} ${officeTimeZoneLabel(deadline.timeZoneId)}`,
			),
		);
		const orderBy = [...deadlineLabels].join(" · ");
		const heading = [dateLabel];
		if (!draftsOnly && status === "draft") heading.push("Draft order");
		if (!allUnplanned && status === "scheduled") heading.push(description);
		if (orderBy) heading.push(orderBy);
		return {
			dateLabel,
			heading: heading.join(" · "),
			detail: status === "scheduled" ? "" : description,
			orderBy,
			canShareDeadline:
				deadlineLabels.size <= 1 &&
				deadlines.every((deadline) => deadline.toPlainDate().equals(date)),
		};
	});

	// A phone can turn every newline into a space. Keep the date and its
	// deadline together even when Slack displays the notification as one line.
	const sharedDeadline = rows[0]?.orderBy;
	let text: string;
	if (
		allUnplanned &&
		rows.every((row) => row.canShareDeadline && row.orderBy === sharedDeadline)
	) {
		const dates = new Intl.ListFormat("en", { type: "disjunction" }).format(
			rows.map((row) => row.dateLabel),
		);
		text = `No lunch planned for ${dates}.`;
		if (sharedDeadline)
			text += ` ${sharedDeadline}${rows.length > 1 ? " each day" : ""}.`;
	} else {
		const lines = rows.map(({ heading, detail }) =>
			detail ? `${heading} · ${detail}` : heading,
		);
		text = [title, ...lines]
			.map((line) => (line.endsWith(".") ? line : `${line}.`))
			.join("\n");
	}
	return {
		draftCount,
		singleChangedOrder,
		text,
		title,
		blocks: rows.flatMap(({ heading, detail }) => [
			richTextBlock([boldText(heading)]),
			...plainTextSections(detail),
		]),
	};
}

export function lunchUpdateMessage(
	{ notificationGroupId, lunches }: LunchSummary,
	{ channel, slackHomeUrl }: { channel: string; slackHomeUrl: string },
) {
	const { draftCount, singleChangedOrder, title, text, blocks } =
		lunchSummaryContent(lunches);
	const actions: (Button | Overflow)[] = [];
	if (draftCount) {
		const label =
			draftCount === 1
				? "Review order"
				: draftCount === 2
					? "Review both orders"
					: `Review ${draftCount} orders`;
		actions.push({
			type: "button",
			action_id: reviewLunchUpdateAction,
			style: "primary",
			text: { type: "plain_text", text: label },
		});
	}
	if (singleChangedOrder) {
		actions.push({
			type: "button",
			action_id: reviewLunchUpdateAction,
			text: { type: "plain_text", text: "View order" },
		});
	} else {
		actions.push({
			type: "button",
			action_id: openLunchPlanAction,
			text: { type: "plain_text", text: "Open lunch plan" },
			url: slackHomeUrl,
		});
	}
	actions.push({
		type: "overflow",
		action_id: lunchUpdateMenuAction,
		options: [
			{
				text: { type: "plain_text", text: turnOffUpdatesLabel },
				value: turnOffUpdatesAction,
			},
		],
	});
	return {
		channel,
		text,
		mrkdwn: false,
		unfurl_links: false,
		unfurl_media: false,
		blocks: [
			{ type: "header", text: { type: "plain_text", text: title } },
			...blocks,
			{ type: "actions", block_id: notificationGroupId, elements: actions },
		],
	} satisfies webApi.ChatPostMessageArguments;
}
