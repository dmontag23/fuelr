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
	menuItemFilters,
	menuOfferFields,
	readMenuItem,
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
	// Feedr's combined list can reorder items within a category.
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
							vendorMenus(input: {}) {
								vendor { id companyName currency }
								main: menuItems(limit: 200, offset: $offset, filters: $main) {
									pageInfo { offset count hasMore }
									items { ...MenuOffer }
								}
								side: menuItems(limit: 200, offset: $offset, filters: $side) {
									pageInfo { offset count hasMore }
									items { ...MenuOffer }
								}
								drink: menuItems(limit: 200, offset: $offset, filters: $drink) {
									pageInfo { offset count hasMore }
									items { ...MenuOffer }
								}
							}
						}
					}
				}
			}
		}
		fragment MenuOffer on CCMenuItem {
			${menuOfferFields}
			liveMenuItem { description shortDescription ingredients }
		}`,
		variables: {
			date,
			meal: "lunch",
			offset,
			main: menuItemFilters("main"),
			side: menuItemFilters("side"),
			drink: menuItemFilters("drink"),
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
type MenuPage<Category extends MenuCategory> = Pick<
	VendorPage,
	"startTime" | "endTime" | Category
> & { vendor: { id: string } };

function combineMenuPages<Category extends MenuCategory>(
	vendors: MenuPage<Category>[],
	pages: MenuPage<Category>[],
	offset: number,
	categories: readonly Category[],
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
		for (const category of categories) {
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

// The calendar includes the first page of mains. Only a longer menu needs
// another request, starting at the first main the calendar didn't return.
export async function completeCalendarMains(
	session: FeedrSession,
	account: Pick<
		z.output<typeof menuResponse>,
		"id" | "account" | "accountLocation"
	>,
	day: z.output<typeof feedrLunchCalendar>[number],
) {
	const slots = day.lunch?.timeslots;
	if (!slots) return;
	const incompleteMenus = slots.flatMap(
		(slot) =>
			slot.vendorMenus?.filter(({ main }) => main?.pageInfo.hasMore) ?? [],
	);
	if (!incompleteMenus.length) return;
	const menus = slots.flatMap(({ startTime, endTime, vendorMenus }) =>
		(vendorMenus ?? []).flatMap(({ vendor, main }) =>
			startTime && vendor && main ? [{ startTime, endTime, vendor, main }] : [],
		),
	);
	try {
		let offset = combineMenuPages(menus, menus, 0, ["main"]);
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
			offset = combineMenuPages(menus, vendorPages(next), offset, ["main"]);
		}
	} catch {
		// Other vendors returned all of their mains in the original response.
		for (const menu of incompleteMenus) menu.main = undefined;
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
		const nextOffset = combineMenuPages(vendors, pages, offset, menuCategories);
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
