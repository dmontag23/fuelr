import { z } from "zod";
import type { VerifiedFeedrAccount } from "#src/accounts/account-access.ts";
import {
	type LunchMenu,
	type MenuCategory,
	type MenuItem,
	type MenuRequest,
	menuCategories,
	type VendorMenu,
} from "#src/lunch/menu.ts";
import type { FeedrSession } from "./authentication.ts";
import { vendorFoodLabels } from "./food-labels.ts";
import { fetchFeedrQuery, readWithFeedrSession } from "./graphql.ts";
import { feedrDateTime, officeTimeZone } from "./lunch-calendar.ts";
import {
	discardFailedProfileField,
	feedrProfile,
	feedrProfileData,
	profileSelection,
} from "./profile.ts";

const requiredText = z.string().trim().min(1);
const optionalText = z.string().trim().nullish();
const quantity = z.int().nonnegative();
const pricePence = z.int().nonnegative().nullish().catch(undefined);
const menuFood = vendorFoodLabels.extend({ name: requiredText });

const menuOffer = z.object({
	id: requiredText,
	quantityRemaining: quantity.nullish(),
	liveVariation: z.object({
		priceCustomerFacing: pricePence,
		orderLimit: quantity.nullish(),
	}),
	liveMenuItem: menuFood.extend({
		isActive: z.boolean().nullish(),
		description: optionalText,
		shortDescription: optionalText,
		ingredients: optionalText,
		options: z
			.array(
				z.object({
					name: requiredText,
					minQty: quantity,
					maxQty: quantity.nullable(),
					items: z.array(z.object({ price: pricePence, item: menuFood })),
				}),
			)
			.nullish(),
	}),
});

const categoryPage = z.object({
	pageInfo: z.object({
		offset: quantity,
		count: quantity,
		hasMore: z.boolean(),
	}),
	items: z.array(menuOffer),
});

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

function menuItem({
	liveMenuItem,
	liveVariation,
	quantityRemaining,
}: z.output<typeof menuOffer>): MenuItem {
	const {
		name,
		description,
		shortDescription,
		ingredients,
		allergens,
		dietaries,
		options,
		isActive,
	} = liveMenuItem;
	const soldOut =
		isActive === false ||
		quantityRemaining === 0 ||
		liveVariation.orderLimit === 0;
	return {
		name,
		pricePence: liveVariation.priceCustomerFacing ?? undefined,
		description: description || shortDescription || undefined,
		ingredients: ingredients || undefined,
		allergens,
		dietaries,
		stock: soldOut
			? "sold-out"
			: isActive && quantityRemaining != null
				? "in-stock"
				: "unknown",
		orderLimit: liveVariation.orderLimit ?? undefined,
		options: options?.map((group) => ({
			name: group.name,
			minimum: group.minQty,
			maximum: group.maxQty ?? undefined,
			choices: group.items.map(({ price, item }) => ({
				name: item.name,
				pricePence: price ?? undefined,
				allergens: item.allergens,
				dietaries: item.dietaries,
			})),
		})),
	};
}

async function fetchMenuPage(
	session: FeedrSession,
	date: string,
	offset: number,
) {
	// Feedr's combined list can reorder items within a category.
	const filters = (category: MenuCategory) => ({
		menuItemType: [category],
		dietaries: [],
		allergens: [],
	});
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
			id quantityRemaining
			liveVariation { priceCustomerFacing orderLimit }
			liveMenuItem {
				name description shortDescription ingredients isActive allergens dietaries
				options { name minQty maxQty items { price item { name allergens dietaries } } }
			}
		}`,
		variables: {
			date,
			meal: "lunch",
			offset,
			main: filters("main"),
			side: filters("side"),
			drink: filters("drink"),
		},
	});
	if (result === "unauthenticated") return result;
	const user = menuResponse.parse(result.me);
	if (result.errors?.some(({ path }) => !discardFailedProfileField(user, path)))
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

function combineMenuPages(
	vendors: VendorPage[],
	pages: VendorPage[],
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
			if (offset > 0) collected.items.push(...items);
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
			main: main.items.map(menuItem),
			side: side.items.map(menuItem),
			drink: drink.items.map(menuItem),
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
