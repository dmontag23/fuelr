import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { FeedrAccountData } from "#src/feedr/account.ts";
import type { CognitoTokens } from "#src/feedr/authentication.ts";

export const alexFeedrUser = {
	id: "91",
	fullName: "Alex Morgan",
	account: { id: "25", name: "Example Company" },
	accountLocation: {
		id: "44",
		label: "London office",
		timezone: "Europe/London",
	},
} satisfies FeedrAccountData;

export const samFeedrUser = {
	...alexFeedrUser,
	id: "92",
	fullName: "Sam Patel",
	accountLocation: {
		id: "46",
		label: "Manchester office",
		timezone: "Europe/London",
	},
} satisfies FeedrAccountData;

export const alexAtAnotherCompany = {
	...alexFeedrUser,
	account: { id: "26", name: "Test Bookshop" },
	accountLocation: { id: "45", label: "York", timezone: "Europe/London" },
} satisfies FeedrAccountData;

export const cognitoTokens = {
	AccessToken: "test-access-token",
	IdToken: "test-id-token",
	RefreshToken: "test-refresh-token",
	ExpiresIn: 18000,
} satisfies CognitoTokens;

export const feedrCredentials = {
	email: "alex.morgan@example.com",
	password: " test-only +&= password ",
};

export function cognitoTokenResponse(tokens: CognitoTokens = cognitoTokens) {
	return Response.json({ AuthenticationResult: tokens });
}

export function feedrAccountResponse(user: FeedrAccountData = alexFeedrUser) {
	return Response.json({ data: { me: user } });
}

export function simulateFeedrApiResponses(
	testContext: TestContext,
	...responses: (Response | Promise<Response>)[]
) {
	const requests: Request[] = [];
	const localFetch = globalThis.fetch;
	testContext.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			const request = new Request(...args);
			if (new URL(request.url).hostname === "127.0.0.1")
				return localFetch(request);
			// Never send a test password or a test session to the real service.
			requests.push(request);
			const response = responses.shift();
			assert(response, "Unexpected external request");
			return response;
		},
	);
	return requests;
}
