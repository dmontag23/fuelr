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
});

export type FeedrAccountData = z.infer<typeof feedrUser>;

const accountResponse = z.object({
	data: z.object({ me: feedrUser.nullish() }).nullish(),
	errors: z
		.array(
			z.object({
				extensions: z.object({ code: z.string().optional() }).optional(),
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
			operationName: "FuelrAccount",
			query: `query FuelrAccount {
				me { id fullName account { id name } accountLocation { id label timezone } }
			}`,
			variables: {},
		}),
		redirect: "error",
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status === 401) return "unauthenticated";
	if (!response.ok) throw new Error("Feedr account request failed.");
	const { data, errors } = accountResponse.parse(await response.json());
	if (errors?.some((error) => error.extensions?.code === "UNAUTHENTICATED"))
		return "unauthenticated";
	if (errors?.length || !data?.me)
		throw new Error("Feedr did not confirm the account.");
	const user = data.me;
	return {
		userId: user.id,
		name: user.fullName,
		companyId: user.account.id,
		company: user.account.name,
		officeId: user.accountLocation.id,
		office: user.accountLocation.label,
		timeZone: user.accountLocation.timezone,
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
	const { name, company, office } = user;
	return { account: { name, company, office }, days: [] };
};
