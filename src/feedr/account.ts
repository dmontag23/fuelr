import { z } from "zod";
import type {
	VerifiedFeedrAccount,
	VerifiedFeedrUser,
} from "#src/accounts/account-access.ts";
import {
	type FeedrSession,
	readFeedrSession,
	refreshFeedrSession,
	signInWithPassword,
} from "./authentication.ts";
import { feedrLunchCalendar, readLunchCalendar } from "./lunch-calendar.ts";
import { feedrOrderPage, readLunchOrders } from "./lunch-orders.ts";

const requiredText = z.string().trim().min(1);
const officeTimeZone = requiredText.refine((timeZone) => {
	// An offset such as +01:00 can’t tell us when the office changes its clocks.
	if (/^[+-]/.test(timeZone)) return false;
	try {
		new Intl.DateTimeFormat("en", { timeZone });
		return true;
	} catch {
		return false;
	}
});

const feedrUser = z.object({
	id: requiredText,
	fullName: requiredText,
	account: z.object({ id: requiredText, name: requiredText }),
	accountLocation: z.object({
		id: requiredText,
		label: requiredText,
		timezone: officeTimeZone,
	}),
	upcomingCcMenus: feedrLunchCalendar.optional().catch(undefined),
	ccOrders: feedrOrderPage.optional().catch(undefined),
});

export type FeedrAccountData = z.input<typeof feedrUser>;

const accountResponse = z.object({
	data: z.object({ me: feedrUser.nullish() }).nullish(),
	errors: z
		.array(
			z.object({
				extensions: z.object({ code: z.string().optional() }).optional(),
				path: z.array(z.union([z.string(), z.int()])).optional(),
			}),
		)
		.optional(),
});

interface OrderPeriod {
	periodStart: string;
	periodEnd: string;
}

async function fetchLunchPlanPage(
	session: FeedrSession,
	period: OrderPeriod,
	offset: number,
) {
	const response = await fetch("https://feedr.co/api/graphql", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `cognitoIdTokenProd=${session.idToken}; cognitoAccessTokenProd=${session.accessToken}`,
		},
		body: JSON.stringify({
			operationName: "FuelrLunchPlan",
			query: `query FuelrLunchPlan($filters: CCMenuItemFilters!, $orders: CCUserOrderQueryInput!, $includeCalendar: Boolean!) {
				me {
					id fullName account { id name } accountLocation { id label timezone }
					ccOrders(input: $orders) {
						pageInfo { offset count hasMore }
						orders {
							date meal
							items {
								id name qty price
								accountLocation { id }
								vendor { id companyName }
								ccSupplierOrder { arrivalTime arrivalTimeEnd }
								liveMenuItem { coreLiveItem { _id } }
								options { items { id name qty } }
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
									vendor { id }
									menuItems(limit: 200, filters: $filters) {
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
				filters: {
					menuItemType: ["main", "side", "drink"],
					dietaries: [],
					allergens: [],
				},
			},
		}),
		redirect: "error",
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status === 401) return "unauthenticated";
	if (!response.ok) throw new Error("Feedr account request failed.");
	const { data, errors } = accountResponse.parse(await response.json());
	if (errors?.some((error) => error.extensions?.code === "UNAUTHENTICATED"))
		return "unauthenticated";
	if (!data?.me) throw new Error("Feedr did not confirm the account.");
	const user = data.me;
	// A failed lunch check must not prevent sign-in or imply a cancellation.
	for (const { path } of errors ?? []) {
		if (path?.[0] === "me" && path[1] === "ccOrders") {
			const order =
				path[2] === "orders" && typeof path[3] === "number"
					? user.ccOrders?.orders[path[3]]
					: undefined;
			const item =
				path[4] === "items" && typeof path[5] === "number"
					? order?.items?.[path[5]]
					: undefined;
			if (item && path[6] === "price") item.price = undefined;
			else if (order) order.items = undefined;
			else user.ccOrders = undefined;
			continue;
		}
		if (path?.[0] !== "me" || path[1] !== "upcomingCcMenus")
			throw new Error("Feedr did not confirm the account.");
		const day =
			typeof path[2] === "number" ? user.upcomingCcMenus?.[path[2]] : undefined;
		if (!day) user.upcomingCcMenus = undefined;
		else if (day.lunch === null) day.lunch = undefined;
	}
	return user;
}

async function readAllOrderPages(
	session: FeedrSession,
	user: z.output<typeof feedrUser>,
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
	return {
		userId: user.id,
		name: user.fullName,
		companyId: user.account.id,
		company: user.account.name,
		officeId: user.accountLocation.id,
		office: user.accountLocation.label,
		timeZone,
		lunchCalendar: calendar && readLunchCalendar(calendar, timeZone, now),
		// A failed page must never turn a previously accepted order into a cancellation.
		lunchOrders: await readAllOrderPages(
			session,
			user,
			period,
			checkedAt,
		).catch(() => undefined),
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

export async function readConnectedFeedrUser(
	account: VerifiedFeedrAccount,
	saveFeedrSession: (session: string) => Promise<void>,
	verifiedUser?: VerifiedFeedrUser,
): Promise<VerifiedFeedrUser | "session-expired"> {
	const session = readFeedrSession(account.feedrSession);
	// Sign-in just checked this user. Later visits always check Feedr again.
	let user: VerifiedFeedrUser | "unauthenticated" =
		verifiedUser ??
		(session.expiresAt <= Date.now() + 30_000
			? "unauthenticated"
			: await readFeedrAccount(session));
	if (user === "unauthenticated") {
		const renewedSession = await refreshFeedrSession(session);
		if (typeof renewedSession === "string") return "session-expired";
		// Save a rotated token before another request can fail and lose it.
		await saveFeedrSession(JSON.stringify(renewedSession));
		user = await readFeedrAccount(renewedSession);
	}
	if (
		user === "unauthenticated" ||
		user.userId !== account.userId ||
		user.companyId !== account.companyId
	)
		return "session-expired";
	return user;
}
