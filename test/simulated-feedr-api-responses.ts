import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { FeedrAccountData } from "#src/feedr/account.ts";
import type { CognitoTokens } from "#src/feedr/authentication.ts";
import type {
	FeedrLunchCalendar,
	FeedrTimeSlot,
} from "#src/feedr/lunch-calendar.ts";

export type FeedrOrderPage = NonNullable<FeedrAccountData["ccOrders"]>;
export type FeedrOrderItem = NonNullable<
	FeedrOrderPage["orders"][number]["items"]
>[number];

export const emptyCategory = {
	pageInfo: { count: 0, offset: 0, hasMore: false },
	items: [],
};

export const wednesdayDelivery = {
	startTime: "2026-12-23T12:30:00.000Z",
	endTime: "2026-12-23T13:00:00.000Z",
	ordersCloseTime: "2026-12-23T10:00:00.000Z",
	ordersAreOpen: true,
	vendorMenus: [
		{
			vendor: {
				id: "kitchen",
				companyName: "Example Kitchen",
				currency: "GBP",
			},
			main: emptyCategory,
			side: emptyCategory,
			drink: {
				pageInfo: { count: 1, offset: 0, hasMore: false },
				items: [
					{
						id: "water",
						submenuId: "123",
						vendorLocationId: "456",
						quantityRemaining: 20,
						liveVariation: {
							_id: "variation-water",
							priceCustomerFacing: 100,
							orderLimit: null,
						},
						liveMenuItem: {
							_id: "water",
							name: "Water",
							allergens: ["none"],
							dietaries: [],
							isActive: true,
							options: [],
						},
					},
				],
			},
		},
	],
} satisfies FeedrTimeSlot;

export const wednesdayMenu = {
	date: "2026-12-23T00:00:00.000Z",
	lunch: {
		menuIsPublished: true,
		availableSubsidy: 18,
		timeslots: [wednesdayDelivery],
	},
} satisfies FeedrLunchCalendar[number];

export const alexFeedrUser = {
	id: "91",
	fullName: "Alex Morgan",
	account: { id: "25", name: "Example Company" },
	wallet: { balance: 0 },
	subsidySettings: { unlimitedSubsidy: false },
	allergens: {
		celery: false,
		cereals: false,
		crustaceans: false,
		eggs: false,
		fish: false,
		lupin: false,
		milk: false,
		molluscs: false,
		mustard: false,
		nuts: false,
		peanuts: false,
		sesame: false,
		soybeans: false,
		sulphur: false,
	},
	dietaryPreferences: {
		vegan: false,
		vegetarian: false,
		halal: false,
		kosher: false,
		noRefinedSugar: false,
	},
	accountLocation: {
		id: "44",
		label: "London office",
		timezone: "Europe/London",
	},
	upcomingCcMenus: [],
	ccOrders: {
		pageInfo: { offset: 0, count: 0, hasMore: false },
		orders: [],
	},
} satisfies FeedrAccountData;

export const orderedChickenBowl = {
	id: 101,
	name: "Chicken bowl",
	qty: 1,
	price: 15,
	accountLocation: { id: alexFeedrUser.accountLocation.id },
	vendor: { id: "kitchen", companyName: "Example Kitchen" },
	ccSupplierOrder: {
		arrivalTime: wednesdayDelivery.startTime,
		arrivalTimeEnd: wednesdayDelivery.endTime,
	},
	liveMenuItem: {
		coreLiveItem: { _id: "bowl", allergens: ["soybeans"], dietaries: [] },
	},
	options: {
		items: [
			{
				id: 301,
				name: "Rice",
				qty: 1,
				unitPrice: 0,
				liveMenuItem: {
					_id: "rice-item",
					allergens: ["sesame"],
					dietaries: [],
				},
			},
			{
				id: 302,
				name: "Extra chicken",
				qty: 1,
				unitPrice: 2,
				liveMenuItem: {
					_id: "chicken-item",
					allergens: ["none"],
					dietaries: [],
				},
			},
		],
	},
} satisfies FeedrOrderItem;

export const orderedWater = {
	...orderedChickenBowl,
	id: 102,
	name: "Water",
	price: 1,
	liveMenuItem: {
		coreLiveItem: {
			_id: "water",
			allergens: ["none"],
			dietaries: ["halal", "vegan", "vegetarian"],
		},
	},
	options: { items: [] },
} satisfies FeedrOrderItem;

export function wednesdayOrders(...items: FeedrOrderItem[]): FeedrOrderPage {
	const orders = items.length
		? [{ date: wednesdayMenu.date, meal: "lunch", items }]
		: [];
	return {
		pageInfo: { offset: 0, count: orders.length, hasMore: false },
		orders,
	};
}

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
	return simulateApiResponses(testContext, responses).feedrRequests;
}

export function simulateApiResponses(
	testContext: TestContext,
	feedrResponses: (Response | Promise<Response>)[],
	openAIResponses: (Response | Promise<Response>)[] = [],
) {
	const feedrRequests: Request[] = [];
	const openAIRequests: Request[] = [];
	const localFetch = globalThis.fetch;
	testContext.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			const request = new Request(...args);
			if (new URL(request.url).hostname === "127.0.0.1")
				return localFetch(request);
			// Never send a test password or a test session to the real service.
			const isOpenAI = new URL(request.url).hostname === "api.openai.com";
			(isOpenAI ? openAIRequests : feedrRequests).push(request);
			const response = (isOpenAI ? openAIResponses : feedrResponses).shift();
			assert(response, "Unexpected external request");
			return response;
		},
	);
	return { feedrRequests, openAIRequests };
}
