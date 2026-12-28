import { z } from "zod";
import {
	type LunchAvailability,
	type LunchDelivery,
	orderingStatus,
} from "#src/lunch/availability.ts";
import { menuCategories } from "#src/lunch/menu.ts";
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
	side: categoryPage.optional().catch(undefined),
	drink: categoryPage.optional().catch(undefined),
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

type VendorMenu = z.output<typeof vendorMenu>;

function hasItems(menu: VendorMenu) {
	return menuCategories.some(
		(category) => (menu[category]?.pageInfo.count ?? 0) > 0,
	);
}

function hasEveryCategory(menu: VendorMenu) {
	return menuCategories.every((category) => menu[category]);
}

function completeCategory(page: VendorMenu["main"]) {
	if (
		page?.pageInfo.offset !== 0 ||
		page.pageInfo.hasMore ||
		page.items.length !== page.pageInfo.count ||
		new Set(page.items.map((item) => item.id)).size !== page.items.length
	)
		return;
	return page.items.map(readMenuItem);
}

function deliveryVendors(menus: VendorMenu[]) {
	return menus.flatMap((menu) => {
		const { vendor } = menu;
		if (hasEveryCategory(menu) && !hasItems(menu)) return [];
		// Dropping an unidentified vendor could make the other vendors look
		// like the entire menu when fuelr explains why it found no main.
		const pricesInPounds = vendor?.currency === "GBP";
		return [
			{
				id: vendor?.id,
				name: vendor?.companyName || undefined,
				mains: pricesInPounds ? completeCategory(menu.main) : undefined,
				sides: pricesInPounds ? completeCategory(menu.side) : undefined,
				drinks: pricesInPounds ? completeCategory(menu.drink) : undefined,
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
						: slot.vendorMenus?.every(hasEveryCategory)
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
