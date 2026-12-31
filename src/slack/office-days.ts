import type { Button, ModalView } from "@slack/types";
import { z } from "zod";
import {
	isPlannedDay,
	officeDaysSchema,
	type SingleDayChange,
	singleDayChangeSchema,
	type WeeklyScheduleChange,
} from "#src/lunch/office-days.ts";
import { orderTotalPence } from "#src/lunch/orders.ts";
import type { LunchDay, LunchPlan } from "#src/lunch/plan.ts";
import { parseSlackJson } from "./dialog.ts";
import {
	boldText,
	formatDeliveryDate,
	formatPrice,
	optionList,
	planContext,
	richTextBlock,
} from "./format.ts";
import { describeOrderedItem } from "./lunch-order.ts";

export const officeDaysAction = "office_days";
export const officeDaysLabel = "Office days";
export const changeDayPlanAction = "change_day_plan";
export const skippedLabel = "⏭️ Skipped";
export const offScheduleLabel = "📅 Not an office day";

const weekdays = [
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
	"Sunday",
];

const weekdayOptions = weekdays.map((name, index) => ({
	text: { type: "plain_text" as const, text: name },
	value: String(index + 1),
}));

export function officeDaysView(
	linkId: string,
	officeDays: readonly number[],
): ModalView {
	const selectedWeekdays = weekdayOptions.filter(({ value }) =>
		officeDays.includes(Number(value)),
	);
	return {
		type: "modal",
		callback_id: officeDaysAction,
		private_metadata: JSON.stringify({ linkId, officeDays }),
		title: { type: "plain_text", text: officeDaysLabel },
		close: { type: "plain_text", text: "Cancel" },
		submit: { type: "plain_text", text: "Save" },
		blocks: [
			{
				type: "input",
				block_id: "week",
				optional: true,
				label: {
					type: "plain_text",
					text: "Which days should fuelr plan lunch each week?",
				},
				element: {
					type: "checkboxes",
					action_id: "weekdays",
					options: weekdayOptions,
					...(selectedWeekdays.length && { initial_options: selectedWeekdays }),
				},
				hint: {
					type: "plain_text",
					text: "If you leave every day unchecked, fuelr only prepares draft lunch orders for dates you add with “Plan this day” on Home.",
				},
			},
			planContext(
				"Even if you change your weekly schedule, fuelr will still suggest lunch for dates you added via “Plan this day” on Home. It won’t suggest lunch for dates you skipped. Orders on Feedr won’t change.",
			),
		],
	};
}

const savedWeek = z.object({ linkId: z.uuid(), officeDays: officeDaysSchema });
const submittedWeek = z.object({
	week: z.object({
		weekdays: z.object({
			type: z.literal("checkboxes"),
			selected_options: z
				.array(z.object({ value: z.string().regex(/^[1-7]$/) }))
				.transform((options) => options.map(({ value }) => Number(value)))
				.pipe(officeDaysSchema),
		}),
	}),
});

export function submittedOfficeDays(metadata: string, values: unknown) {
	const saved = savedWeek.safeParse(parseSlackJson(metadata));
	const input = submittedWeek.safeParse(values);
	if (!saved.success || !input.success) return;
	return {
		linkId: saved.data.linkId,
		changes: {
			previousOfficeDays: saved.data.officeDays,
			officeDays: input.data.week.weekdays.selected_options,
		} satisfies WeeklyScheduleChange,
	};
}

function describeWeek(officeDays: readonly number[]) {
	if (officeDays.length === 7) return "Monday to Sunday";
	if (officeDays.length === 5 && officeDays.every((day) => day <= 5))
		return "Monday to Friday";
	if (!officeDays.length) return "No regular office days";
	const names = weekdays.filter((_, index) => officeDays.includes(index + 1));
	return optionList.format(names);
}

export function savedOfficeDaysView(
	plan: LunchPlan,
	changes: WeeklyScheduleChange,
): ModalView {
	const view: ModalView = {
		type: "modal",
		title: { type: "plain_text", text: "Office days saved" },
		close: { type: "plain_text", text: "Close" },
		blocks: [richTextBlock([boldText(describeWeek(changes.officeDays))])],
	};
	for (const day of plan.days) {
		if (
			day.status !== "ordered" ||
			!changes.previousOfficeDays.includes(day.date.dayOfWeek) ||
			changes.officeDays.includes(day.date.dayOfWeek)
		)
			continue;
		const total = orderTotalPence(day.items);
		const cost = total === undefined ? "" : ` · ${formatPrice(total)}`;
		const items = day.items.map((item) => describeOrderedItem(item));
		view.blocks.push(
			richTextBlock([
				boldText(
					`${formatDeliveryDate(day.date)} · Still ordered on Feedr${cost}`,
				),
				{ type: "text", text: `\n${items.join("\n")}` },
			]),
		);
	}
	if (plan.hasFailedChecks)
		view.blocks.push(
			planContext(
				"fuelr couldn’t check every lunch. Choose Try again on Home.",
			),
		);
	if (!changes.officeDays.length)
		view.blocks.push(
			planContext("To add a lunch, choose Plan this day on Home."),
		);
	return view;
}

export function readDayPlanChange(value: string | undefined) {
	return singleDayChangeSchema.safeParse(parseSlackJson(value)).data;
}

export function dayPlanButton(
	officeId: string,
	day: LunchDay,
): Button | undefined {
	if (!day.schedule) return;
	const label = isPlannedDay(day.schedule) ? "Skip this day" : "Plan this day";
	return {
		type: "button",
		action_id: changeDayPlanAction,
		text: { type: "plain_text", text: label },
		accessibility_label: `${label} · ${formatDeliveryDate(day.date)}`,
		value: JSON.stringify({
			officeId,
			date: day.date.toString(),
			previousSchedule: day.schedule,
		} satisfies SingleDayChange),
	};
}
