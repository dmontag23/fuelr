import type { ModalView, RichTextDate } from "@slack/types";
import { z } from "zod";
import { officeTimeZone } from "#src/feedr/lunch-calendar.ts";
import {
	type DraftOrderSchedule,
	defaultDraftOrderScheduleTime,
} from "#src/lunch/draft-order-schedule.ts";
import { parseSlackJson } from "./dialog.ts";
import { boldText, planContext, richTextBlock } from "./format.ts";

export const draftOrderScheduleAction = "draft_order_schedule";
export const turnOffDraftOrderScheduleAction = "turn_off_draft_order_schedule";
export const draftOrderScheduleLabel = "Draft order schedule";

function officeTimeZoneLabel(timeZone: string) {
	if (timeZone.startsWith("Etc/")) return "local time at your office";
	if (!timeZone.includes("/")) return timeZone;
	const city = timeZone
		.slice(timeZone.lastIndexOf("/") + 1)
		.replaceAll("_", " ");
	return `${city} time`;
}

function scheduleTimeMessage(message: string, time: string, timeZone: string) {
	// Slack needs a timestamp to use the member’s clock format. If the clocks
	// skip the saved minute today, use tomorrow to display the chosen time.
	const today = Temporal.Instant.fromEpochMilliseconds(Date.now())
		.toZonedDateTimeISO(timeZone)
		.toPlainDate();
	const officeTime = { timeZone, plainTime: time };
	let displayTime = today.toZonedDateTime(officeTime);
	if (!displayTime.toPlainTime().equals(time))
		displayTime = today.add({ days: 1 }).toZonedDateTime(officeTime);
	// Slack supports timezone on a date element. The SDK omits it from RichTextDate.
	// https://docs.slack.dev/reference/block-kit/block-elements/date-element/
	const slackTime = {
		type: "date",
		timestamp: displayTime.epochMilliseconds / 1000,
		format: "{time}",
		timezone: timeZone,
		fallback: time,
		style: { bold: true },
	} satisfies RichTextDate & { timezone: string };
	return richTextBlock([
		{ type: "text", text: `${message} ` },
		slackTime,
		boldText(` ${officeTimeZoneLabel(timeZone)}.`),
	]);
}

export function draftOrderScheduleView(
	linkId: string,
	schedule: DraftOrderSchedule,
): ModalView {
	const view: ModalView = {
		type: "modal",
		callback_id: draftOrderScheduleAction,
		private_metadata: JSON.stringify({ linkId, ...schedule }),
		title: { type: "plain_text", text: draftOrderScheduleLabel },
		close: { type: "plain_text", text: "Cancel" },
		submit: { type: "plain_text", text: schedule.time ? "Save" : "Turn on" },
		blocks: [
			{
				type: "input",
				block_id: "draft_order_schedule",
				label: { type: "plain_text", text: "Prepare draft orders daily at" },
				element: {
					type: "timepicker",
					action_id: "office_time",
					initial_time: schedule.time ?? defaultDraftOrderScheduleTime,
					timezone: schedule.timeZone,
				},
			},
			planContext(
				`fuelr uses ${officeTimeZoneLabel(schedule.timeZone)} for this schedule, even when you travel. You still confirm each order.`,
			),
		],
	};
	if (!schedule.time) {
		view.blocks.unshift(
			richTextBlock([boldText("Your draft order schedule is off.")]),
		);
	} else {
		view.blocks.push({
			type: "actions",
			elements: [
				{
					type: "button",
					action_id: turnOffDraftOrderScheduleAction,
					text: { type: "plain_text", text: "Turn off schedule" },
				},
			],
		});
	}
	return view;
}

const officeTime = z.iso.time({ precision: -1 });
const savedSchedule = z.object({
	linkId: z.uuid(),
	timeZone: officeTimeZone,
	time: officeTime.nullable(),
});
const submittedTime = z.object({
	draft_order_schedule: z.object({
		office_time: z.object({
			type: z.literal("timepicker"),
			selected_time: officeTime,
		}),
	}),
});

export function draftOrderScheduleChange(
	metadata: string,
	action: "turn-off" | { values: unknown },
) {
	const saved = savedSchedule.safeParse(parseSlackJson(metadata));
	if (!saved.success) return;
	const { linkId, ...previous } = saved.data;
	if (action === "turn-off") return { linkId, previous, time: null };
	const input = submittedTime.safeParse(action.values);
	if (input.success)
		return {
			linkId,
			previous,
			time: input.data.draft_order_schedule.office_time.selected_time,
		};
}

export function draftOrderScheduleResultView(
	requested: DraftOrderSchedule,
	current: DraftOrderSchedule | undefined,
): ModalView {
	const saved =
		current &&
		requested.time === current.time &&
		requested.timeZone === current.timeZone;
	const view: ModalView = {
		type: "modal",
		title: {
			type: "plain_text",
			text: saved ? draftOrderScheduleLabel : "Check your schedule",
		},
		close: { type: "plain_text", text: "Close" },
		blocks: [],
	};
	if (!current) {
		view.blocks.push(
			planContext(
				`fuelr couldn’t confirm the change. Check Home → Settings → ${draftOrderScheduleLabel}.`,
			),
		);
		return view;
	}
	if (!saved)
		view.blocks.push(
			requested.time
				? scheduleTimeMessage(
						"Couldn’t save the change to",
						requested.time,
						requested.timeZone,
					)
				: planContext("Couldn’t turn off your draft order schedule."),
		);
	if (current.time)
		view.blocks.push(
			scheduleTimeMessage(
				"fuelr will prepare draft orders every day at",
				current.time,
				current.timeZone,
			),
		);
	else
		view.blocks.push(
			richTextBlock([boldText("Your draft order schedule is off.")]),
			planContext(
				"Opening Home or choosing Refresh plan still prepares draft orders.",
			),
		);
	return view;
}
