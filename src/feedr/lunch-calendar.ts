import { z } from "zod";
import {
	type LunchAvailability,
	type LunchDelivery,
	orderingStatus,
} from "#src/lunch/availability.ts";
import { categoryPage, readMenuItem } from "./menu-offers.ts";

export const officeTimeZone = z
	.string()
	.trim()
	.min(1)
	.refine((timeZone) => {
		// An offset such as +01:00 can’t tell us when the office changes its clocks.
		if (/^[+-]/.test(timeZone)) return false;
		try {
			new Intl.DateTimeFormat("en", { timeZone });
			return true;
		} catch {
			return false;
		}
	});

export const feedrDateTime = z.string().transform((timestamp, context) => {
	try {
		return Temporal.Instant.from(timestamp);
	} catch {
		context.addIssue({ code: "custom", message: "Invalid Feedr timestamp." });
		return z.NEVER;
	}
});
const vendorMenu = z.object({
	vendor: z
		.object({
			id: z.string().trim().min(1),
			companyName: z.string().trim().nullish().catch(undefined),
			currency: z.string().nullish(),
		})
		.nullish(),
	main: categoryPage.optional().catch(undefined),
	otherItems: z
		.object({
			pageInfo: z.object({ count: z.int().nonnegative() }),
			items: z
				.array(
					z.object({
						quantityRemaining: z.int().nonnegative().nullable(),
						liveMenuItem: z.object({ _id: z.string().trim().min(1) }),
					}),
				)
				.optional()
				.catch(undefined),
		})
		.optional()
		.catch(undefined),
});
const timeSlot = z.object({
	startTime: feedrDateTime.nullable(),
	endTime: feedrDateTime.nullish(),
	ordersAreOpen: z.boolean().nullish(),
	ordersCloseTime: feedrDateTime.nullish(),
	// Keep a missing vendor in its original position so GraphQL errors still
	// refer to the right menu and the other vendors remain usable.
	vendorMenus: z.array(vendorMenu.catch({})).nullish().catch(undefined),
});
const lunchService = z.object({
	menuIsPublished: z.boolean(),
	availableSubsidy: z.number().nonnegative().nullish().catch(undefined),
	orderedItems: z
		.object({ items: z.array(z.object({ id: z.int().positive() })) })
		.nullish(),
	timeslots: z.array(timeSlot).nullish().catch(undefined),
});

export const feedrLunchCalendar = z.array(
	z.object({
		date: feedrDateTime,
		// An explicit null means no service. An unreadable lunch is still unknown.
		lunch: lunchService.nullish().catch(undefined),
	}),
);

export type FeedrTimeSlot = z.input<typeof timeSlot>;
export type FeedrLunchCalendar = z.input<typeof feedrLunchCalendar>;

function hasItems({ main, otherItems }: z.output<typeof vendorMenu>) {
	return (
		(main?.pageInfo.count ?? 0) > 0 || (otherItems?.pageInfo.count ?? 0) > 0
	);
}

function deliveryVendors(menus: z.output<typeof vendorMenu>[]) {
	return menus.flatMap((menu) => {
		const { vendor, main } = menu;
		if (main && menu.otherItems && !hasItems(menu)) return [];
		// Dropping an unidentified vendor could make the other vendors look
		// like the entire menu when fuelr explains why it found no main.
		const complete =
			vendor?.currency === "GBP" &&
			main &&
			main.pageInfo.offset === 0 &&
			!main.pageInfo.hasMore &&
			main.items.length === main.pageInfo.count &&
			new Set(main.items.map((item) => item.id)).size === main.items.length;
		return [
			{
				id: vendor?.id,
				name: vendor?.companyName || undefined,
				mains: complete ? main.items.map(readMenuItem) : undefined,
			},
		];
	});
}

// Feedr quotes both remaining credit and accepted order totals in pounds.
export function poundsToPence(pounds: number | null | undefined) {
	if (pounds == null) return;
	const pence = Math.round(pounds * 100);
	if (Number.isSafeInteger(pence) && pence / 100 === pounds) return pence;
}

export function readLunchCalendar(
	calendar: z.output<typeof feedrLunchCalendar>,
	timeZone: string,
	now: Temporal.Instant,
) {
	const today = now.toZonedDateTimeISO(timeZone).toPlainDate();

	function lunchOnDate({
		date: feedrMenuDate,
		lunch,
	}: z.output<typeof feedrLunchCalendar>[number]): LunchAvailability {
		const date = feedrMenuDate.toZonedDateTimeISO(timeZone).toPlainDate();
		if (lunch === null) return { date, status: "no-service" };
		if (!lunch) return { date, status: "unknown" };
		const day = { date, creditPence: poundsToPence(lunch.availableSubsidy) };
		if (!lunch.menuIsPublished) return { ...day, status: "waiting-for-menu" };
		if (!lunch.timeslots) return { ...day, status: "unknown" };

		const deliveries: LunchDelivery[] = [];
		for (const slot of lunch.timeslots) {
			if (!slot.startTime) continue;
			const start = slot.startTime.toZonedDateTimeISO(timeZone);
			const end = slot.endTime?.toZonedDateTimeISO(timeZone);
			if (
				!start.toPlainDate().equals(date) ||
				(end && Temporal.ZonedDateTime.compare(end, start) <= 0)
			)
				return { ...day, status: "unknown" };
			const deadline = slot.ordersCloseTime?.toZonedDateTimeISO(timeZone);
			deliveries.push({
				start: start.toPlainTime(),
				end: end?.toPlainTime(),
				deadline,
				vendors: deliveryVendors(slot.vendorMenus ?? []),
				status: orderingStatus(now, {
					deadline,
					ordersAreOpen: slot.ordersAreOpen ?? undefined,
					hasMenuItems: slot.vendorMenus?.some(hasItems)
						? true
						: slot.vendorMenus?.every((menu) => menu.main && menu.otherItems)
							? false
							: undefined,
				}),
			});
		}
		if (!deliveries.length) return { ...day, status: "waiting-for-time" };
		return { ...day, status: "scheduled", deliveries, feedrMenuDate };
	}

	return calendar
		.map(lunchOnDate)
		.filter((day) => Temporal.PlainDate.compare(day.date, today) >= 0)
		.sort((a, b) => Temporal.PlainDate.compare(a.date, b.date));
}
