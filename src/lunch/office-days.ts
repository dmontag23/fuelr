import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { LunchAvailability } from "./availability.ts";
import type { LunchOrder, LunchOrderHistory } from "./orders.ts";

export const officeDaysSchema = z
	.array(z.int().min(1).max(7))
	.max(7)
	.refine((days) => new Set(days).size === days.length)
	.transform((days) => days.sort((a, b) => a - b));

export interface WeeklyScheduleChange {
	previousOfficeDays: readonly number[];
	officeDays: readonly number[];
}

const lunchSchedule = z.enum([
	"regular",
	"extra",
	"skipped",
	"off-schedule",
	"cancelled",
]);

export type LunchSchedule = z.infer<typeof lunchSchedule>;

export const singleDayChangeSchema = z.object({
	officeId: z.string().min(1),
	date: z.iso.date(),
	previousSchedule: lunchSchedule,
});

export type SingleDayChange = z.infer<typeof singleDayChangeSchema>;

export type OfficeDaysChange = WeeklyScheduleChange | SingleDayChange;

export function scheduleForDate(
	date: Temporal.PlainDate,
	officeDays: readonly number[],
	planLunchOnDate: boolean | null | undefined,
): LunchSchedule {
	if (planLunchOnDate === false) return "skipped";
	if (planLunchOnDate === true) return "extra";
	return officeDays.includes(date.dayOfWeek) ? "regular" : "off-schedule";
}

export function isPlannedDay(schedule: LunchSchedule | undefined) {
	return schedule === "regular" || schedule === "extra";
}

export function isPausedDay(schedule: LunchSchedule | undefined) {
	return schedule === "skipped" || schedule === "off-schedule";
}

function canChangeOfficeDay(day: LunchAvailability) {
	return (
		day.status === "waiting-for-menu" ||
		day.status === "waiting-for-time" ||
		(day.status === "scheduled" &&
			day.deliveries.some(
				(delivery) =>
					delivery.status !== "ended" && delivery.status !== "unknown",
			))
	);
}

export function planOfficeDays(
	previousOfficeDays: readonly number[],
	savedLunches: readonly { date: string; plan_lunch_on_date: boolean | null }[],
	calendar: readonly LunchAvailability[],
	history: LunchOrderHistory | undefined,
	previousOrders: ReadonlyMap<string, LunchOrder>,
	change?: OfficeDaysChange,
) {
	const weeklyChange = change && "officeDays" in change ? change : undefined;
	const oneDay = change && "date" in change ? change : undefined;
	if (
		weeklyChange &&
		!isDeepStrictEqual(previousOfficeDays, weeklyChange.previousOfficeDays)
	)
		return "stale";
	const officeDays = weeklyChange
		? officeDaysSchema.parse(weeklyChange.officeDays)
		: previousOfficeDays;
	const exceptions = new Map<string, boolean>();
	for (const lunch of savedLunches) {
		if (lunch.plan_lunch_on_date !== null)
			exceptions.set(lunch.date, lunch.plan_lunch_on_date);
	}
	const schedules = new Map<string, LunchSchedule>();
	for (const day of calendar) {
		const date = day.date.toString();
		// An order on Feedr always takes precedence over the office schedule.
		if (
			!canChangeOfficeDay(day) ||
			!history ||
			history.itemsByDate.has(date) ||
			Temporal.PlainDate.compare(day.date, history.throughDate) > 0
		)
			continue;
		const schedule = previousOrders.has(date)
			? "cancelled"
			: scheduleForDate(day.date, officeDays, exceptions.get(date));
		schedules.set(date, schedule);
	}
	if (oneDay) {
		const { date, previousSchedule } = oneDay;
		if (
			schedules.get(date) !== previousSchedule ||
			(previousSchedule === "cancelled" &&
				previousOrders.get(date)?.status !== "cancelled")
		)
			return "stale";
		const deliveryDate = Temporal.PlainDate.from(date);
		const planLunch = !isPlannedDay(previousSchedule);
		// Undoing a one-off change puts this date back on the usual schedule.
		if (planLunch === officeDays.includes(deliveryDate.dayOfWeek))
			exceptions.delete(date);
		else exceptions.set(date, planLunch);
		schedules.set(
			date,
			scheduleForDate(deliveryDate, officeDays, exceptions.get(date)),
		);
	}
	function shouldCloseReview(date: string) {
		if (oneDay) return date === oneDay.date;
		if (!weeklyChange || exceptions.has(date)) return false;
		const weekday = Temporal.PlainDate.from(date).dayOfWeek;
		return (
			previousOfficeDays.includes(weekday) && !officeDays.includes(weekday)
		);
	}
	return {
		officeDays,
		exceptions,
		schedules,
		weeklyChange,
		oneDay,
		shouldCloseReview,
	};
}
