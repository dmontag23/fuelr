import assert from "node:assert/strict";
import { test } from "node:test";
import type { VerifiedFeedrAccount } from "#src/accounts/account-access.ts";
import {
	type FeedrAccountData,
	readConnectedFeedrUser,
	signInToFeedr,
} from "#src/feedr/account.ts";
import type { FeedrSession } from "#src/feedr/authentication.ts";
import { readConnectedProfile } from "#src/feedr/profile.ts";
import { prepareDraft } from "#src/lunch/prepare-draft.ts";
import { feedrProfileView } from "#src/slack/settings.ts";
import {
	alexFeedrUser,
	cognitoTokenResponse,
	cognitoTokens,
	feedrAccountResponse,
	feedrCredentials,
	simulateFeedrApiResponses,
	wednesdayMenu,
} from "../simulated-feedr-api-responses.ts";
import {
	categoryPage,
	exampleKitchen,
	feedrMenuResponse,
	lunchDelivery,
	menuDelivery,
} from "../simulated-feedr-menu.ts";

test("fuelr sends the password only to Cognito, then checks the user, office, calendar, and orders in one Feedr request", async (testContext) => {
	const requests = simulateFeedrApiResponses(
		testContext,
		cognitoTokenResponse(),
		feedrAccountResponse(),
	);
	const account = await signInToFeedr(
		feedrCredentials.email,
		feedrCredentials.password,
	);
	assert.equal(requests.length, 2);
	const [signIn, profile] = requests;
	assert(signIn && profile);
	for (const request of requests) {
		assert.equal(request.method, "POST");
		assert.equal(request.redirect, "error");
	}
	assert.equal(signIn.url, "https://cognito-idp.eu-west-1.amazonaws.com/");
	assert.equal(
		signIn.headers.get("X-Amz-Target"),
		"AWSCognitoIdentityProviderService.InitiateAuth",
	);
	assert.equal(
		signIn.headers.get("Content-Type"),
		"application/x-amz-json-1.1",
	);
	assert.deepEqual(await signIn.json(), {
		ClientId: "5kva6s5oi7lma6342v6o9ql9il",
		AuthFlow: "USER_PASSWORD_AUTH",
		AuthParameters: {
			USERNAME: feedrCredentials.email,
			PASSWORD: feedrCredentials.password,
		},
	});
	assert.equal(profile.url, "https://feedr.co/api/graphql");
	assert.equal(
		profile.headers.get("Cookie"),
		"cognitoIdTokenProd=test-id-token; cognitoAccessTokenProd=test-access-token",
	);
	const requestBody = await profile.text();
	assert(!requestBody.includes(feedrCredentials.password));
	assert(!requestBody.includes(feedrCredentials.email));
	assert(!requestBody.includes(cognitoTokens.RefreshToken));
	const { query, variables } = JSON.parse(requestBody);
	assert(typeof query === "string");
	assert.match(query, /ccOrders\(input: \$orders\)/);
	assert.match(query, /ccSupplierOrder\s*{\s*arrivalTime arrivalTimeEnd/);
	assert.match(query, /options\s*{\s*items\s*{\s*id name qty/);
	const offerFields = query.split("fragment MenuOffer on CCMenuItem")[1];
	assert(offerFields);
	const offerFieldNames = new Set(offerFields.match(/\w+/g));
	for (const field of [
		"description",
		"shortDescription",
		"macros_kcal",
		"macros_protein",
		"macros_carbs",
		"macros_fat",
		"priceCustomerFacing",
		"orderLimit",
		"quantityRemaining",
		"minQty",
		"maxQty",
		"price",
		"isActive",
		"allergens",
		"dietaries",
	]) {
		assert(
			offerFieldNames.has(field),
			`Missing ${field} on the calendar’s menu items`,
		);
	}
	assert.match(
		query.replace(/\s+/g, " "),
		/me\s*{ id fullName account { id name } accountLocation { id label timezone }/,
	);
	const calendarFields = new Set(query.match(/\w+/g));
	for (const field of [
		"upcomingCcMenus",
		"date",
		"lunch",
		"menuIsPublished",
		"availableSubsidy",
		"timeslots",
		"startTime",
		"endTime",
		"ordersAreOpen",
		"ordersCloseTime",
		"vendorMenus",
		"menuItems",
		"pageInfo",
		"count",
	]) {
		assert(calendarFields.has(field), `Feedr needs to return ${field}`);
	}
	for (const category of ["main", "side", "drink"]) {
		assert.match(
			query,
			new RegExp(
				`${category}: menuItems\\([^)]*filters: \\$${category}\\)[^:]*?\\.\\.\\.MenuOffer`,
			),
		);
		assert.deepEqual(variables[category], {
			menuItemType: [category],
			dietaries: [],
			allergens: [],
		});
	}
	assert(typeof account === "object");
	assert.partialDeepStrictEqual(account.verifiedUser, {
		userId: "91",
		name: "Alex Morgan",
		companyId: "25",
		company: "Example Company",
		officeId: "44",
		office: "London office",
		timeZone: "Europe/London",
		lunchCalendar: [],
	});
	assert.equal(account.verifiedUser.lunchOrders?.itemsByDate.size, 0);
	assert(!account.feedrSession.includes(feedrCredentials.password));
	assert(!account.feedrSession.includes(feedrCredentials.email));
});

test("fuelr finds a main, a side, and a drink on a later menu page without mixing deliveries", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-23T09:00:00Z"),
	});
	const [bowl, soldOutSalad] = exampleKitchen.main.items;
	assert(bowl && soldOutSalad);
	const firstPage = lunchDelivery({
		...exampleKitchen,
		main: categoryPage([soldOutSalad], 0, 2),
		side: categoryPage(exampleKitchen.side.items.slice(0, 1), 0, 2),
		drink: categoryPage(exampleKitchen.drink.items.slice(0, 1), 0, 2),
	});
	const account = {
		...alexFeedrUser,
		upcomingCcMenus: [
			{
				...wednesdayMenu,
				lunch: { ...wednesdayMenu.lunch, timeslots: [firstPage] },
			},
		],
	} satisfies FeedrAccountData;
	const nextPage = {
		...menuDelivery,
		vendorMenus: [
			{
				...exampleKitchen,
				main: categoryPage([bowl], 1, 2),
				side: categoryPage(exampleKitchen.side.items.slice(1, 2), 1, 2),
				drink: categoryPage(exampleKitchen.drink.items.slice(1), 1, 2),
			},
		],
	};
	const requests = simulateFeedrApiResponses(
		testContext,
		cognitoTokenResponse(),
		feedrAccountResponse(account),
		feedrMenuResponse(nextPage),
		cognitoTokenResponse(),
		feedrAccountResponse(account),
		feedrMenuResponse({ ...nextPage, endTime: "2026-12-23T13:30:00Z" }),
	);
	async function loadWednesdayLunch() {
		const signIn = await signInToFeedr(
			feedrCredentials.email,
			feedrCredentials.password,
		);
		assert(typeof signIn === "object");
		const day = signIn.verifiedUser.lunchCalendar?.[0];
		assert(day?.status === "scheduled");
		return day;
	}
	const loaded = await loadWednesdayLunch();
	const vendor = loaded.deliveries[0]?.vendors[0];
	assert.equal(vendor?.sides?.at(1)?.name, "Peas");
	assert.equal(vendor?.drinks?.at(1)?.name, "Water");
	const profile = { allergies: [], dietaryPreferences: [] };
	const draft = prepareDraft(loaded, profile);
	assert(draft.status === "draft");
	assert.equal(draft.items[0]?.name, "Chicken bowl");
	assert.partialDeepStrictEqual(await requests[2]?.json(), {
		variables: { date: wednesdayMenu.date, offset: 1 },
	});
	const changedDelivery = await loadWednesdayLunch();
	assert.equal(changedDelivery.deliveries[0]?.status, "unknown");
	assert.equal(prepareDraft(changedDelivery, profile).status, "scheduled");
	assert.equal(requests.length, 6);
});

test("fuelr stops sign-in if Feedr requires another step or returns invalid session or account details", async (testContext) => {
	const office = alexFeedrUser.accountLocation;
	const invalidSessions = [
		{ ...cognitoTokens, RefreshToken: undefined },
		{ ...cognitoTokens, RefreshToken: " " },
		{ ...cognitoTokens, IdToken: "invalid;cookie" },
	];
	const incompleteProfiles = [
		{ data: { me: { ...alexFeedrUser, id: "" } } },
		{ data: { me: { ...alexFeedrUser, fullName: " " } } },
		{
			data: { me: { ...alexFeedrUser, account: { name: "Example Company" } } },
		},
		{ data: { me: { ...alexFeedrUser, accountLocation: null } } },
		{
			data: {
				me: { ...alexFeedrUser, accountLocation: { ...office, id: null } },
			},
		},
		{
			data: {
				me: { ...alexFeedrUser, accountLocation: { ...office, label: "" } },
			},
		},
		{
			data: {
				me: {
					...alexFeedrUser,
					accountLocation: { ...office, timezone: "+01:00" },
				},
			},
		},
		{
			data: {
				me: {
					...alexFeedrUser,
					accountLocation: { ...office, timezone: "Not/AZone" },
				},
			},
		},
		{ data: { me: alexFeedrUser }, errors: [{ message: "Partial response" }] },
	];
	const requests = simulateFeedrApiResponses(
		testContext,
		Response.json({ ChallengeName: "SOFTWARE_TOKEN_MFA" }),
		...invalidSessions.map(cognitoTokenResponse),
		...incompleteProfiles.flatMap((profile) => [
			cognitoTokenResponse(),
			Response.json(profile),
		]),
	);
	const signIn = () =>
		signInToFeedr(feedrCredentials.email, feedrCredentials.password);
	assert.equal(await signIn(), "additional-step");
	for (const session of invalidSessions) {
		assert.equal(await signIn(), "feedr-unavailable", JSON.stringify(session));
	}
	assert.equal(requests.length, 1 + invalidSessions.length);
	for (const profile of incompleteProfiles) {
		assert.equal(await signIn(), "feedr-unavailable", JSON.stringify(profile));
	}
	assert.equal(
		requests.length,
		1 + invalidSessions.length + 2 * incompleteProfiles.length,
	);
});

function connectedAccount(expiresAt: number): VerifiedFeedrAccount {
	return {
		companyId: alexFeedrUser.account.id,
		userId: alexFeedrUser.id,
		feedrSession: JSON.stringify({
			accessToken: cognitoTokens.AccessToken,
			idToken: cognitoTokens.IdToken,
			refreshToken: cognitoTokens.RefreshToken,
			expiresAt,
		} satisfies FeedrSession),
	};
}

test("Feedr profile distinguishes an incomplete allergy list from no allergies and still shows verified dietary preferences", async (testContext) => {
	const { sesame, ...otherAllergies } = alexFeedrUser.allergens;
	const me = {
		...alexFeedrUser,
		dietaryPreferences: {
			...alexFeedrUser.dietaryPreferences,
			vegetarian: true,
		},
	} satisfies FeedrAccountData;
	simulateFeedrApiResponses(
		testContext,
		Response.json({ data: { me: { ...me, allergens: otherAllergies } } }),
		Response.json({
			data: {
				me: { ...me, allergens: { ...otherAllergies, sesame: String(sesame) } },
			},
		}),
	);
	const account = connectedAccount(Date.now() + 60000);
	for (const problem of ["missing setting", "text instead of a Boolean"]) {
		const profile = await readConnectedProfile(account, async () =>
			assert.fail("The Feedr session is still valid."),
		);
		assert(profile !== "session-expired");
		assert.match(
			JSON.stringify(feedrProfileView(profile)),
			/Allergies.*Unavailable.*Dietary preferences.*Vegetarian/,
			problem,
		);
	}
});

test("when Feedr can’t confirm Monday’s lunch or Wednesday’s credit, fuelr still shows Wednesday’s delivery", async (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2026-12-21T08:00:00Z"),
	});
	const me = {
		...alexFeedrUser,
		upcomingCcMenus: [
			{ date: "2026-12-21T00:00:00Z", lunch: null },
			{ date: "2026-12-22T00:00:00Z", lunch: null },
			wednesdayMenu,
		],
	} satisfies FeedrAccountData;
	simulateFeedrApiResponses(
		testContext,
		Response.json({
			data: { me },
			errors: [
				{ path: ["me", "upcomingCcMenus", 0, "lunch"] },
				{ path: ["me", "upcomingCcMenus", 2, "lunch", "availableSubsidy"] },
			],
		}),
	);
	const user = await readConnectedFeedrUser(
		connectedAccount(Date.now() + 60_000),
		async () => {},
	);
	assert(typeof user === "object" && user.lunchCalendar);
	assert.deepEqual(
		user.lunchCalendar.map((day) => day.status),
		["unknown", "no-service", "scheduled"],
	);
	const wednesday = user.lunchCalendar[2];
	assert(wednesday?.status === "scheduled");
	assert.equal(wednesday.creditPence, undefined);
	assert.equal(wednesday.deliveries[0]?.status, "open");
});

test("when fuelr renews an expired access token, it keeps the existing refresh token if Cognito sends no replacement", async (testContext) => {
	const requests = simulateFeedrApiResponses(
		testContext,
		cognitoTokenResponse({
			AccessToken: "renewed-access",
			IdToken: "renewed-id",
			ExpiresIn: 3600,
		}),
		feedrAccountResponse(),
	);
	const saveFeedrSession = testContext.mock.fn(async (_session: string) => {});
	const user = await readConnectedFeedrUser(
		connectedAccount(Date.now() - 1),
		saveFeedrSession,
	);
	assert(typeof user === "object" && user.name === alexFeedrUser.fullName);
	assert.equal(requests.length, 2);
	const [refresh, profile] = requests;
	assert(refresh && profile);
	assert.equal(
		refresh.headers.get("X-Amz-Target"),
		"AWSCognitoIdentityProviderService.GetTokensFromRefreshToken",
	);
	assert.deepEqual(await refresh.json(), {
		ClientId: "5kva6s5oi7lma6342v6o9ql9il",
		RefreshToken: cognitoTokens.RefreshToken,
	});
	assert.equal(
		profile.headers.get("cookie"),
		"cognitoIdTokenProd=renewed-id; cognitoAccessTokenProd=renewed-access",
	);
	const savedSession = saveFeedrSession.mock.calls[0]?.arguments[0];
	assert(savedSession);
	assert.equal(
		JSON.parse(savedSession).refreshToken,
		cognitoTokens.RefreshToken,
	);
});

test("fuelr treats the sign-in session as expired if Feedr returns a different user ID or company ID", async (testContext) => {
	const requests = simulateFeedrApiResponses(
		testContext,
		feedrAccountResponse({ ...alexFeedrUser, id: "92" }),
		Response.json({ errors: [{ extensions: { code: "UNAUTHENTICATED" } }] }),
		cognitoTokenResponse(),
		feedrAccountResponse({
			...alexFeedrUser,
			account: { ...alexFeedrUser.account, id: "26" },
		}),
	);
	const account = connectedAccount(Date.now() + 60_000);
	for (let attempt = 0; attempt < 2; attempt++) {
		assert.equal(
			await readConnectedFeedrUser(account, async () => {}),
			"session-expired",
		);
	}
	assert.equal(requests.length, 4);
});
