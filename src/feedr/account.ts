import { z } from "zod";
import type {
	LoadLunchPlan,
	VerifiedFeedrUser,
} from "#src/accounts/account-access.ts";
import {
	type FeedrSession,
	readFeedrSession,
	refreshFeedrSession,
	signInWithPassword,
} from "./authentication.ts";
import { feedrLunchCalendar, readLunchCalendar } from "./lunch-calendar.ts";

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

async function readFeedrAccount(session: FeedrSession) {
	const response = await fetch("https://feedr.co/api/graphql", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: `cognitoIdTokenProd=${session.idToken}; cognitoAccessTokenProd=${session.accessToken}`,
		},
		body: JSON.stringify({
			operationName: "FuelrLunchPlan",
			query: `query FuelrLunchPlan($filters: CCMenuItemFilters!) {
				me {
					id fullName account { id name } accountLocation { id label timezone }
					upcomingCcMenus {
						date
						lunch {
							menuIsPublished availableSubsidy
							timeslots {
								startTime endTime ordersAreOpen ordersCloseTime
								vendorMenus(input: {}) {
									menuItems(limit: 1, filters: $filters) { pageInfo { count } }
								}
							}
						}
					}
				}
			}`,
			variables: {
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
	// A calendar error must not prevent sign-in or turn a failed read into “no service”.
	let calendar = user.upcomingCcMenus;
	for (const { path } of errors ?? []) {
		if (path?.[0] !== "me" || path[1] !== "upcomingCcMenus")
			throw new Error("Feedr did not confirm the account.");
		const day = typeof path[2] === "number" ? calendar?.[path[2]] : undefined;
		if (!day) calendar = undefined;
		else if (day.lunch === null) day.lunch = undefined;
	}
	const timeZone = user.accountLocation.timezone;
	return {
		userId: user.id,
		name: user.fullName,
		companyId: user.account.id,
		company: user.account.name,
		officeId: user.accountLocation.id,
		office: user.accountLocation.label,
		timeZone,
		lunchCalendar:
			calendar &&
			readLunchCalendar(
				calendar,
				timeZone,
				Temporal.Instant.fromEpochMilliseconds(Date.now()),
			),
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

export const loadFeedrLunchPlan: LoadLunchPlan = async (
	account,
	saveFeedrSession,
	verifiedUser,
) => {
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
	const { name, company, office, lunchCalendar } = user;
	if (!lunchCalendar) throw new Error("Feedr did not return a lunch calendar.");
	return { account: { name, company, office }, days: lunchCalendar };
};
