import { z } from "zod";
import type { VerifiedFeedrAccount } from "#src/accounts/account-access.ts";
import {
	allergyCodes,
	dietaryPreferenceCodes,
	type FeedrProfile,
} from "#src/lunch/restrictions.ts";
import { fetchFeedrQuery, readWithFeedrSession } from "./graphql.ts";

// Use the menu's label for the matching profile setting.
const dietaryFields = dietaryPreferenceCodes.map((code) =>
	code === "noRefinedSugar" ? "noRefinedSugar: refinedSugar" : code,
);
export const profileSelection = `
	allergens { ${allergyCodes.join(" ")} }
	dietaryPreferences { ${dietaryFields.join(" ")} }
`;

function selectedSettings<const Code extends string>(codes: readonly Code[]) {
	return z
		.record(z.enum(codes), z.boolean())
		.transform((flags) => codes.filter((code) => flags[code]))
		.optional()
		.catch(undefined);
}

export const feedrProfileData = z.object({
	id: z.string().trim().min(1),
	account: z.object({ id: z.string().trim().min(1) }),
	allergens: selectedSettings(allergyCodes),
	dietaryPreferences: selectedSettings(dietaryPreferenceCodes),
});

type FeedrProfileData = z.output<typeof feedrProfileData>;

// A failed settings read shouldn't hide the other list, a menu, or an accepted order.
export function discardFailedProfileField(
	user: FeedrProfileData,
	path?: (string | number)[],
) {
	if (path?.[0] !== "me") return false;
	if (path[1] === "allergens") user.allergens = undefined;
	else if (path[1] === "dietaryPreferences")
		user.dietaryPreferences = undefined;
	else return false;
	return true;
}

export function feedrProfile(user: FeedrProfileData): FeedrProfile {
	return {
		allergies: user.allergens,
		dietaryPreferences: user.dietaryPreferences,
	};
}

export function readConnectedProfile(
	account: VerifiedFeedrAccount,
	saveFeedrSession: (session: string) => Promise<void>,
) {
	return readWithFeedrSession<FeedrProfile>(
		account.feedrSession,
		saveFeedrSession,
		async (session) => {
			const result = await fetchFeedrQuery(session, {
				operationName: "FuelrFeedrProfile",
				query: `query FuelrFeedrProfile { me { id account { id } ${profileSelection} } }`,
				variables: {},
			});
			if (result === "unauthenticated") return result;
			const user = feedrProfileData.parse(result.me);
			if (
				user.id !== account.userId ||
				user.account.id !== account.companyId ||
				result.errors?.some(
					({ path }) => !discardFailedProfileField(user, path),
				)
			)
				throw new Error("Feedr did not confirm the connected profile.");
			return feedrProfile(user);
		},
	);
}
