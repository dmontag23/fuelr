import { z } from "zod";
import type {
	VerifiedFeedrAccount,
	VerifiedFeedrUser,
} from "#src/accounts/account-access.ts";
import { type FeedrSession, signInWithPassword } from "./authentication.ts";
import { fetchFeedrQuery, readWithFeedrSession } from "./graphql.ts";
import {
	feedrLunchCalendar,
	officeTimeZone,
	readLunchCalendar,
} from "./lunch-calendar.ts";
import { completeCalendarMains } from "./lunch-menu.ts";
import { feedrOrderPage, readLunchOrders } from "./lunch-orders.ts";
import { menuItemFilters, menuOfferFields } from "./menu-offers.ts";
import { discardFailedNutritionField, nutritionFields } from "./nutrition.ts";
import {
	discardFailedProfileField,
	feedrProfile,
	feedrProfileData,
	profileSelection,
} from "./profile.ts";

const requiredText = z.string().trim().min(1);
const feedrUser = feedrProfileData.extend({
	fullName: requiredText,
	account: z.object({ id: requiredText, name: requiredText }),
	wallet: z.object({ balance: z.number() }).nullish().catch(undefined),
	subsidySettings: z
		.object({ unlimitedSubsidy: z.boolean() })
		.nullish()
		.catch(undefined),
	accountLocation: z.object({
		id: requiredText,
		label: requiredText,
		timezone: officeTimeZone,
	}),
	upcomingCcMenus: z
		.array(feedrLunchCalendar.element.nullable().catch(null))
		.optional()
		.catch(undefined),
	ccOrders: feedrOrderPage.optional().catch(undefined),
});

export type FeedrAccountData = z.input<typeof feedrUser>;

interface OrderPeriod {
	periodStart: string;
	periodEnd: string;
}

async function fetchLunchPlanPage(
	session: FeedrSession,
	period: OrderPeriod,
	offset: number,
) {
	const result = await fetchFeedrQuery(session, {
		operationName: "FuelrLunchPlan",
		query: `query FuelrLunchPlan($main: CCMenuItemFilters!, $otherItems: CCMenuItemFilters!, $orders: CCUserOrderQueryInput!, $includeCalendar: Boolean!) {
			me {
				id fullName account { id name } accountLocation { id label timezone }
				wallet { balance }
				subsidySettings { unlimitedSubsidy }
				${profileSelection}
				ccOrders(input: $orders) {
					pageInfo { offset count hasMore }
					orders {
						date meal
						items {
							id name qty price
							accountLocation { id }
							vendor { id companyName }
							ccSupplierOrder { arrivalTime arrivalTimeEnd }
							liveMenuItem { coreLiveItem {
								_id allergens dietaries ${nutritionFields}
								options { name minQty items { price item { _id name } } }
							} }
							options { items { id name qty unitPrice liveMenuItem { _id allergens dietaries ${nutritionFields} } } }
						}
					}
				}
				upcomingCcMenus @include(if: $includeCalendar) {
					date
					lunch {
						menuIsPublished availableSubsidy
						orderedItems(input: {acrossAllLocations: false}) { items { id } }
						timeslots {
							startTime endTime ordersAreOpen ordersCloseTime
							vendorMenus(input: {}) {
								vendor { id companyName currency }
								main: menuItems(limit: 200, filters: $main) {
									pageInfo { offset count hasMore }
									items { ${menuOfferFields} }
								}
								otherItems: menuItems(limit: 200, filters: $otherItems) {
									pageInfo { count }
									items { quantityRemaining liveMenuItem { _id } }
								}
							}
						}
					}
				}
			}
		}`,
		variables: {
			orders: { ...period, limit: 50, offset },
			includeCalendar: offset === 0,
			main: menuItemFilters("main"),
			otherItems: menuItemFilters("side", "drink"),
		},
	});
	if (result === "unauthenticated") return result;
	const user = feedrUser.parse(result.me);
	const errors = result.errors?.filter(
		({ path }) => !discardFailedNutritionField(user, path),
	);
	// A failed lunch check must not prevent sign-in or imply a cancellation.
	for (const { path } of errors ?? []) {
		if (discardFailedProfileField(user, path)) continue;
		if (
			path?.[0] === "me" &&
			(path[1] === "wallet" || path[1] === "subsidySettings")
		) {
			user[path[1]] = undefined;
			continue;
		}
		if (path?.[0] === "me" && path[1] === "ccOrders") {
			const order =
				path[2] === "orders" && typeof path[3] === "number"
					? user.ccOrders?.orders[path[3]]
					: undefined;
			const item =
				path[4] === "items" && typeof path[5] === "number"
					? order?.items?.[path[5]]
					: undefined;
			const option =
				path[6] === "options" &&
				path[7] === "items" &&
				typeof path[8] === "number"
					? item?.options.items[path[8]]
					: undefined;
			const food =
				path[6] === "options"
					? option?.liveMenuItem
					: item?.liveMenuItem?.coreLiveItem;
			const label = path.at(-1);
			if (option && path[9] === "unitPrice") option.unitPrice = undefined;
			else if (option?.liveMenuItem && path[10] === "_id")
				option.liveMenuItem._id = undefined;
			else if (item?.liveMenuItem?.coreLiveItem && path[8] === "options")
				item.liveMenuItem.coreLiveItem.options = undefined;
			else if (food && (label === "allergens" || label === "dietaries"))
				food[label] = undefined;
			else if (item && path[6] === "price") item.price = undefined;
			else if (item && path[6] === "liveMenuItem")
				item.liveMenuItem = undefined;
			else if (option && path[9] === "liveMenuItem")
				option.liveMenuItem = undefined;
			else if (order) order.items = undefined;
			else user.ccOrders = undefined;
			continue;
		}
		if (path?.[0] !== "me" || path[1] !== "upcomingCcMenus")
			throw new Error("Feedr did not confirm the account.");
		const day =
			typeof path[2] === "number" ? user.upcomingCcMenus?.[path[2]] : undefined;
		if (!day) {
			if (typeof path[2] !== "number") user.upcomingCcMenus = undefined;
			continue;
		}
		const slot =
			typeof path[5] === "number" ? day.lunch?.timeslots?.[path[5]] : undefined;
		const menu =
			typeof path[7] === "number" ? slot?.vendorMenus?.[path[7]] : undefined;
		if (day.lunch && path[4] === "availableSubsidy")
			day.lunch.availableSubsidy = undefined;
		else if (menu && path[8] === "main") menu.main = undefined;
		else if (menu && path[8] === "otherItems") menu.otherItems = undefined;
		else if (menu) {
			menu.vendor = undefined;
			menu.main = undefined;
		} else day.lunch = undefined;
	}
	// Feedr identifies failed fields by array index, so remove invalid dates
	// only after matching the errors to their dates and vendors.
	return {
		...user,
		upcomingCcMenus: user.upcomingCcMenus?.filter((day) => day !== null),
		hasLunchReadErrors: Boolean(
			errors?.length || user.upcomingCcMenus?.includes(null),
		),
	};
}

async function readAllOrderPages(
	session: FeedrSession,
	user: Exclude<
		Awaited<ReturnType<typeof fetchLunchPlanPage>>,
		"unauthenticated"
	>,
	period: OrderPeriod,
	checkedAt: Date,
) {
	let page = user.ccOrders;
	if (!page) return;
	const count = page.pageInfo.count;
	const orders: typeof page.orders = [];
	while (page) {
		if (page.pageInfo.offset !== orders.length || page.pageInfo.count !== count)
			return;
		orders.push(...page.orders);
		if (!page.pageInfo.hasMore) {
			if (orders.length !== count) return;
			return readLunchOrders(
				orders,
				user.upcomingCcMenus,
				user.accountLocation,
				checkedAt,
				period.periodEnd,
			);
		}
		if (!page.orders.length || orders.length >= count) return;
		const nextPage = await fetchLunchPlanPage(session, period, orders.length);
		if (
			nextPage === "unauthenticated" ||
			nextPage.id !== user.id ||
			nextPage.account.id !== user.account.id ||
			nextPage.accountLocation.id !== user.accountLocation.id
		)
			return;
		if (nextPage.hasLunchReadErrors) user.hasLunchReadErrors = true;
		page = nextPage.ccOrders;
	}
}

async function readFeedrAccount(session: FeedrSession) {
	const checkedAt = new Date(Date.now());
	const now = Temporal.Instant.fromEpochMilliseconds(checkedAt.getTime());
	// The first request also discovers the office time zone. Include the start
	// of today in every zone, then discard earlier dates in office time.
	const period = {
		periodStart: now.subtract({ hours: 26 }).toString(),
		periodEnd: now
			.toZonedDateTimeISO("UTC")
			.add({ months: 6 })
			.toInstant()
			.toString(),
	};
	const user = await fetchLunchPlanPage(session, period, 0);
	if (user === "unauthenticated") return user;
	const timeZone = user.accountLocation.timezone;
	const calendar = user.upcomingCcMenus;
	for (const day of calendar ?? [])
		await completeCalendarMains(session, user, day);
	// A failed page must never turn a previously accepted order into a cancellation.
	const lunchOrders = await readAllOrderPages(
		session,
		user,
		period,
		checkedAt,
	).catch(() => undefined);
	return {
		userId: user.id,
		name: user.fullName,
		companyId: user.account.id,
		company: user.account.name,
		officeId: user.accountLocation.id,
		office: user.accountLocation.label,
		timeZone,
		profile: feedrProfile(user),
		checkoutProblem:
			(user.wallet?.balance ?? 0) > 0
				? "personal-credit"
				: user.wallet?.balance !== 0 ||
						user.subsidySettings?.unlimitedSubsidy !== false
					? "credit-settings"
					: undefined,
		hasLunchReadErrors: user.hasLunchReadErrors,
		lunchCalendar:
			calendar &&
			readLunchCalendar(
				calendar,
				timeZone,
				Temporal.Instant.fromEpochMilliseconds(Date.now()),
			),
		lunchOrders,
	} satisfies VerifiedFeedrUser;
}

export type FeedrSignInFailure =
	"invalid-credentials" | "additional-step" | "feedr-unavailable";

export async function signInToFeedr(
	email: string,
	password: string,
): Promise<
	{ verifiedUser: VerifiedFeedrUser; feedrSession: string } | FeedrSignInFailure
> {
	try {
		const session = await signInWithPassword(email, password);
		if (session === "rejected") return "invalid-credentials";
		if (session === "additional-step") return session;
		const user = await readFeedrAccount(session);
		if (user === "unauthenticated") return "feedr-unavailable";
		return { verifiedUser: user, feedrSession: JSON.stringify(session) };
	} catch {
		// Provider errors can contain account details. Only report the failed operation.
		return "feedr-unavailable";
	}
}

function matchesConnectedAccount(
	user: VerifiedFeedrUser,
	account: VerifiedFeedrAccount,
) {
	return user.userId === account.userId && user.companyId === account.companyId;
}

export async function readFeedrUserAndSession(
	account: VerifiedFeedrAccount,
	saveFeedrSession: (session: string) => Promise<void>,
) {
	return readWithFeedrSession(
		account.feedrSession,
		saveFeedrSession,
		async (session) => {
			const user = await readFeedrAccount(session);
			if (user === "unauthenticated") return user;
			if (!matchesConnectedAccount(user, account))
				return "session-expired" as const;
			return { user, session };
		},
	);
}

export async function readConnectedFeedrUser(
	account: VerifiedFeedrAccount,
	saveFeedrSession: (session: string) => Promise<void>,
	verifiedUser?: VerifiedFeedrUser,
): Promise<VerifiedFeedrUser | "session-expired"> {
	// Sign-in just checked this user. Later visits always check Feedr again.
	if (verifiedUser)
		return matchesConnectedAccount(verifiedUser, account)
			? verifiedUser
			: "session-expired";
	const connected = await readFeedrUserAndSession(account, saveFeedrSession);
	return connected === "session-expired" ? connected : connected.user;
}
