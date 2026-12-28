import { z } from "zod";
import type { VerifiedFeedrAccount } from "#src/accounts/account-access.ts";
import {
	type LunchMenu,
	type MenuCategory,
	type MenuRequest,
	menuCategories,
	type VendorMenu,
} from "#src/lunch/menu.ts";
import type { FeedrSession } from "./authentication.ts";
import { fetchFeedrQuery, readWithFeedrSession } from "./graphql.ts";
import {
	feedrDateTime,
	type feedrLunchCalendar,
	officeTimeZone,
} from "./lunch-calendar.ts";
import {
	categoryPage,
	menuFilters,
	menuOfferFields,
	readMenuItem,
	vendorMenuFields,
} from "./menu-offers.ts";
import { discardFailedNutritionField } from "./nutrition.ts";
import {
	discardFailedProfileField,
	feedrProfile,
	feedrProfileData,
	profileSelection,
} from "./profile.ts";

const requiredText = z.string().trim().min(1);
const vendorMenuPage = z.object({
	vendor: z.object({
		id: requiredText,
		companyName: requiredText,
		currency: z.literal("GBP"),
	}),
	main: categoryPage,
	side: categoryPage,
	drink: categoryPage,
});
const delivery = z.object({
	startTime: feedrDateTime.nullable(),
	endTime: feedrDateTime.nullish(),
	vendorMenus: z.array(vendorMenuPage),
});
const menuResponse = feedrProfileData.extend({
	accountLocation: z.object({ id: requiredText, timezone: officeTimeZone }),
	ccMenu: z.object({
		mealServiceData: z.object({
			menuIsPublished: z.boolean(),
			timeslots: z.array(delivery).nullable(),
		}),
	}),
});

export type FeedrMenuData = z.input<typeof menuResponse>;

async function fetchMenuPage(
	session: FeedrSession,
	date: string,
	offset: number,
) {
	const result = await fetchFeedrQuery(session, {
		operationName: "FuelrLunchMenu",
		query: `query FuelrLunchMenu($date: DateTime!, $meal: Meal!, $offset: Int!, $main: CCMenuItemFilters!, $side: CCMenuItemFilters!, $drink: CCMenuItemFilters!) {
			me {
				id account { id } accountLocation { id timezone }
				${profileSelection}
				ccMenu(input: {date: $date, meal: $meal}) {
					mealServiceData {
						menuIsPublished
						timeslots {
							startTime endTime
							vendorMenus(input: {}) { ${vendorMenuFields} }
						}
					}
				}
			}
		}
		fragment MenuOffer on CCMenuItem {
			${menuOfferFields}
			liveMenuItem { ingredients }
		}`,
		variables: {
			date,
			meal: "lunch",
			offset,
			...menuFilters,
		},
	});
	if (result === "unauthenticated") return result;
	const user = menuResponse.parse(result.me);
	if (
		result.errors?.some(
			({ path }) =>
				!discardFailedProfileField(user, path) &&
				!discardFailedNutritionField(user, path),
		)
	)
		throw new Error("Feedr returned an incomplete menu.");
	return user;
}

function vendorPages(user: z.output<typeof menuResponse>) {
	const { menuIsPublished, timeslots } = user.ccMenu.mealServiceData;
	if (!menuIsPublished) return [];
	if (!timeslots) throw new Error("Feedr did not return delivery times.");
	return timeslots.flatMap(({ startTime, endTime, vendorMenus }) =>
		startTime
			? vendorMenus.map((menu) => ({ startTime, endTime, ...menu }))
			: [],
	);
}

type VendorPage = ReturnType<typeof vendorPages>[number];
type MenuPage = Pick<VendorPage, "startTime" | "endTime" | MenuCategory> & {
	vendor: { id: string };
};

function combineMenuPages(
	vendors: MenuPage[],
	pages: MenuPage[],
	offset: number,
) {
	if (vendors.length !== pages.length)
		throw new Error("The list of lunch vendors changed.");
	let nextOffset: number | undefined;
	for (const [index, page] of pages.entries()) {
		const menu = vendors[index];
		if (
			!menu ||
			menu.vendor.id !== page.vendor.id ||
			!menu.startTime.equals(page.startTime) ||
			menu.endTime?.toString() !== page.endTime?.toString()
		)
			throw new Error(
				"The lunch delivery or vendor changed between menu pages.",
			);
		for (const category of menuCategories) {
			const { items, pageInfo } = page[category];
			const collected = menu[category];
			if (offset > 0) {
				collected.items.push(...items);
				collected.pageInfo.hasMore = pageInfo.hasMore;
			}
			const received = collected.items.length;
			const moreItemsExpected = received < pageInfo.count;
			if (
				pageInfo.offset !== offset ||
				pageInfo.count !== collected.pageInfo.count ||
				received > pageInfo.count ||
				pageInfo.hasMore !== moreItemsExpected
			)
				throw new Error("Feedr returned inconsistent menu pages.");
			if (!moreItemsExpected) continue;
			// All categories in this query use the same offset. A shorter unfinished
			// page would skip dishes on the next request.
			if (
				!items.length ||
				(nextOffset !== undefined && nextOffset !== received)
			)
				throw new Error("Feedr did not return a complete menu page.");
			nextOffset = received;
		}
	}
	return nextOffset;
}

// Most calendars already contain every item. Only fetch further pages
// when at least one category has more food to compare.
export async function completeCalendarMenu(
	session: FeedrSession,
	account: Pick<
		z.output<typeof menuResponse>,
		"id" | "account" | "accountLocation"
	>,
	day: z.output<typeof feedrLunchCalendar>[number],
) {
	const slots = day.lunch?.timeslots;
	if (!slots) return;
	const unfinishedCategories = slots.flatMap(({ vendorMenus }) =>
		(vendorMenus ?? []).flatMap((menu) =>
			menuCategories.flatMap((category) =>
				menu[category]?.pageInfo.hasMore ? [{ menu, category }] : [],
			),
		),
	);
	if (!unfinishedCategories.length) return;
	const menus = slots.flatMap(({ startTime, endTime, vendorMenus }) =>
		(vendorMenus ?? []).flatMap(({ vendor, main, side, drink }) =>
			startTime && vendor && main && side && drink
				? [{ startTime, endTime, vendor, main, side, drink }]
				: [],
		),
	);
	try {
		let offset = combineMenuPages(menus, menus, 0);
		while (offset !== undefined) {
			const next = await fetchMenuPage(
				session,
				day.date.toString({ fractionalSecondDigits: 3 }),
				offset,
			);
			if (
				next === "unauthenticated" ||
				next.id !== account.id ||
				next.account.id !== account.account.id ||
				next.accountLocation.id !== account.accountLocation.id ||
				next.accountLocation.timezone !== account.accountLocation.timezone
			)
				throw new Error("The Feedr account or delivery office changed.");
			offset = combineMenuPages(menus, vendorPages(next), offset);
		}
	} catch {
		for (const { menu, category } of unfinishedCategories)
			menu[category] = undefined;
	}
}

function vendorMenu(
	{ vendor, startTime, endTime, main, side, drink }: VendorPage,
	date: Temporal.PlainDate,
	timeZone: string,
): VendorMenu {
	const start = startTime.toZonedDateTimeISO(timeZone);
	const end = endTime?.toZonedDateTimeISO(timeZone);
	if (
		!start.toPlainDate().equals(date) ||
		(end && Temporal.ZonedDateTime.compare(end, start) <= 0)
	)
		throw new Error("Feedr returned an invalid lunch delivery time.");
	const offers = [...main.items, ...side.items, ...drink.items];
	if (new Set(offers.map((offer) => offer.id)).size !== offers.length)
		throw new Error("Feedr repeated a menu offer.");
	return {
		vendorName: vendor.companyName,
		deliveryStart: start.toPlainTime(),
		deliveryEnd: end?.toPlainTime(),
		items: {
			main: main.items.map(readMenuItem),
			side: side.items.map(readMenuItem),
			drink: drink.items.map(readMenuItem),
		},
	};
}

async function readMenu(
	session: FeedrSession,
	account: VerifiedFeedrAccount,
	request: MenuRequest,
) {
	let offset = 0;
	let vendors: VendorPage[] | undefined;
	let timeZone: string | undefined;
	let profile: LunchMenu["profile"];
	while (true) {
		const user = await fetchMenuPage(session, request.feedrMenuDate, offset);
		if (user === "unauthenticated") return user;
		timeZone ??= user.accountLocation.timezone;
		if (
			user.id !== account.userId ||
			user.account.id !== account.companyId ||
			user.accountLocation.id !== request.officeId ||
			user.accountLocation.timezone !== timeZone
		)
			throw new Error("The Feedr account or delivery office changed.");
		const pages = vendorPages(user);
		profile = feedrProfile(user);
		vendors ??= pages;
		const nextOffset = combineMenuPages(vendors, pages, offset);
		if (nextOffset === undefined) break;
		offset = nextOffset;
	}
	const date = Temporal.Instant.from(request.feedrMenuDate)
		.toZonedDateTimeISO(timeZone)
		.toPlainDate();
	return {
		date,
		profile,
		vendors: vendors.map((menu) => vendorMenu(menu, date, timeZone)),
	} satisfies LunchMenu;
}

export function readConnectedMenu(
	account: VerifiedFeedrAccount,
	saveFeedrSession: (session: string) => Promise<void>,
	request: MenuRequest,
) {
	return readWithFeedrSession<LunchMenu>(
		account.feedrSession,
		saveFeedrSession,
		(session) => readMenu(session, account, request),
	);
}
