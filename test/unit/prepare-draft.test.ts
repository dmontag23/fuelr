import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type FeedrTimeSlot,
	feedrLunchCalendar,
	readLunchCalendar,
} from "#src/feedr/lunch-calendar.ts";
import { draftSnapshot, priceLunch } from "#src/lunch/plan.ts";
import { prepareDraft } from "#src/lunch/prepare-draft.ts";
import type { FeedrProfile } from "#src/lunch/restrictions.ts";
import { homeHelp, homeView } from "#src/slack/home.ts";
import {
	availabilitySummary,
	lunchDetailsView,
} from "#src/slack/lunch-availability.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";
import { wednesdayMenu } from "../simulated-feedr-api-responses.ts";
import {
	exampleKitchen,
	kitchenMenu,
	lunchDelivery,
	parkDeli,
} from "../simulated-feedr-menu.ts";

const noRestrictions = {
	allergies: [],
	dietaryPreferences: [],
} satisfies FeedrProfile;

function scheduledLunch(...timeslots: FeedrTimeSlot[]) {
	const [day] = readLunchCalendar(
		feedrLunchCalendar.parse([
			{ ...wednesdayMenu, lunch: { ...wednesdayMenu.lunch, timeslots } },
		]),
		"Europe/London",
		Temporal.Instant.from("2026-12-23T09:00:00Z"),
	);
	assert(day?.status === "scheduled");
	return day;
}

function lunchScreens(day: ReturnType<typeof prepareDraft>) {
	assert(day.status === "scheduled");
	const plan = { account: createSampleLunchPlan().account, days: [day] };
	return {
		home: JSON.stringify(homeView(plan, new Date())),
		details: JSON.stringify(lunchDetailsView(plan.account, day)),
	};
}

test("without a goal, fuelr picks the first suitable main and the cheapest required choices, even when a later main costs less", () => {
	const { kitchen, salad, rice, extras } = kitchenMenu();
	salad.quantityRemaining = 1;
	rice.price = 50;
	extras.minQty = 1;
	const lunch = scheduledLunch(lunchDelivery(kitchen));
	const draft = prepareDraft({ ...lunch, creditPence: 1400 }, noRestrictions);
	assert(draft.status === "draft");
	assert.deepEqual(
		draft.items.map((item) => item.name),
		["Chicken bowl"],
	);
	assert.deepEqual(
		draft.items[0]?.options?.map((choice) => choice.name),
		["Greens", "Cheese"],
	);
	assert.equal(priceLunch(draft.items).totalPence, 1400);

	const replacement = prepareDraft(
		{ ...lunch, creditPence: 1399 },
		noRestrictions,
		{ previousDraft: draftSnapshot(draft) },
	);
	assert(replacement.status === "draft");
	assert.deepEqual(
		replacement.items.map((item) => item.name),
		["Lentil salad"],
	);
});

test("Home and Lunch details name the allergen listed in every available main across both vendors", () => {
	const day = prepareDraft(
		scheduledLunch(lunchDelivery(exampleKitchen, parkDeli)),
		{
			allergies: ["soybeans"],
			dietaryPreferences: [],
		},
	);
	assert(day.status === "scheduled");
	const { account } = createSampleLunchPlan();
	for (const view of [
		availabilitySummary(day),
		lunchDetailsView(account, day),
	]) {
		assert.match(
			JSON.stringify(view),
			/The menu lists soybeans in every available main/,
		);
		assert.doesNotMatch(JSON.stringify(view), /Soybeans listed/);
	}
});

test("Lunch details explains once when every available main lacks the Kosher label", () => {
	const { details } = lunchScreens(
		prepareDraft(scheduledLunch(lunchDelivery(exampleKitchen, parkDeli)), {
			allergies: [],
			dietaryPreferences: ["kosher"],
		}),
	);
	assert.match(details, /No available main is labelled Kosher/);
	assert.equal(details.match(/Kosher/g)?.length, 1);
});

test("Lunch details keeps both counts when every main lists soybeans and lacks the Halal label", () => {
	const { details } = lunchScreens(
		prepareDraft(scheduledLunch(lunchDelivery(exampleKitchen, parkDeli)), {
			allergies: ["soybeans"],
			dietaryPreferences: ["halal"],
		}),
	);
	assert.match(details, /Soybeans listed · 2 of 2 mains/);
	assert.match(details, /Not labelled Halal · 2 of 2 mains/);
});

test("when different allergens rule out the mains, Home shows one warning and Lunch details counts each allergen across vendors", () => {
	const { kitchen, bowl, salad } = kitchenMenu();
	bowl.liveMenuItem.allergens = ["soybeans", "milk"];
	salad.quantityRemaining = 1;
	salad.liveMenuItem.allergens = ["milk"];
	const { home, details } = lunchScreens(
		prepareDraft(scheduledLunch(lunchDelivery(kitchen, parkDeli)), {
			allergies: ["soybeans", "milk", "peanuts"],
			dietaryPreferences: [],
		}),
	);
	assert.match(
		home,
		/1 day to review.*⚠️ No lunch planned.*All 3 available mains list at least one of your allergens.*Order by 10:00.*£18 credit left.*View details/,
	);
	assert.doesNotMatch(home, /Open for orders|Review order/);
	assert.match(JSON.stringify(homeHelp), /⚠️ No lunch planned.*View details/);
	assert.match(details, /Soybeans listed · 2 of 3 mains/);
	assert.match(details, /Milk listed · 2 of 3 mains/);
	assert.doesNotMatch(details, /peanuts/i);
	assert.match(details, /Full menu/);
});

test("Lunch details names each missing dietary label without counting sold-out dishes or preferences that every main meets", () => {
	const { kitchen, bowl } = kitchenMenu();
	bowl.liveMenuItem.dietaries = ["vegan", "vegetarian"];
	const deli = structuredClone(parkDeli);
	const [wrap] = deli.main.items;
	assert(wrap);
	wrap.liveMenuItem.dietaries = ["halal", "vegetarian"];
	const { home, details } = lunchScreens(
		prepareDraft(scheduledLunch(lunchDelivery(kitchen, deli)), {
			allergies: [],
			dietaryPreferences: ["halal", "vegan", "vegetarian"],
		}),
	);
	assert.match(
		home,
		/No lunch planned.*Your dietary preferences on Feedr include Halal and Vegan. No main has both labels/,
	);
	assert.match(details, /Not labelled Halal · 1 main/);
	assert.match(details, /Not labelled Vegan · 1 main/);
	assert.doesNotMatch(details, /Vegetarian/);
});

test("when the bowl is labelled Kosher but neither required base is, Lunch details distinguishes the bases from the unlabelled wrap", () => {
	const { kitchen, bowl } = kitchenMenu();
	bowl.liveMenuItem.dietaries = ["kosher"];
	const day = prepareDraft(scheduledLunch(lunchDelivery(kitchen, parkDeli)), {
		allergies: [],
		dietaryPreferences: ["kosher"],
	});
	assert(day.status === "scheduled");
	const { home, details } = lunchScreens(day);
	assert.doesNotMatch(home, /No available main is labelled Kosher/);
	assert.match(details, /No suitable choice for Base · 1 main/);
	assert.match(details, /Rice · Not labelled Kosher/);
	assert.match(details, /Greens · Not labelled Kosher/);
	assert.match(details, /Not labelled Kosher · 1 main/);
});

test("when one vendor omits allergen information, Home doesn’t claim every main contains soybeans", () => {
	const { kitchen, bowl } = kitchenMenu();
	bowl.liveMenuItem.allergens = [];
	const day = prepareDraft(scheduledLunch(lunchDelivery(kitchen, parkDeli)), {
		allergies: ["soybeans"],
		dietaryPreferences: [],
	});
	assert(day.status === "scheduled");
	const { home, details } = lunchScreens(day);
	assert.doesNotMatch(home, /soybeans/);
	assert.match(details, /Allergen information missing · 1 main/);
	assert.match(details, /Soybeans listed · 1 main/);
});

test("when Feedr omits a vendor’s identity, Home doesn’t apply the other vendor’s exclusions to the whole day", () => {
	const delivery = lunchDelivery(exampleKitchen, parkDeli);
	const deli = delivery.vendorMenus?.[1];
	assert(deli);
	deli.vendor = null;
	const { home } = lunchScreens(
		prepareDraft(scheduledLunch(delivery), {
			allergies: [],
			dietaryPreferences: ["kosher"],
		}),
	);
	assert.match(home, /Couldn’t check lunch.*full list of mains/);
	assert.doesNotMatch(home, /No lunch planned|No available main/);
});

test("a missing first vendor does not block a saved draft from the second vendor", () => {
	const draft = prepareDraft(
		scheduledLunch(lunchDelivery(parkDeli)),
		noRestrictions,
	);
	assert(draft.status === "draft");
	const delivery = lunchDelivery(exampleKitchen, parkDeli);
	const kitchen = delivery.vendorMenus?.[0];
	assert(kitchen);
	kitchen.vendor = null;
	const checked = prepareDraft(scheduledLunch(delivery), noRestrictions, {
		previousDraft: draftSnapshot(draft),
	});
	assert(checked.status === "draft");
	assert.equal(checked.vendor, "Park Deli");
});

test("when a bowl requires two extras, fuelr needs two distinct extras that meet the user’s dietary requirements", () => {
	const { kitchen, extras, rice } = kitchenMenu();
	rice.item.isActive = false;
	extras.minQty = 2;
	const bowlDelivery = () => scheduledLunch(lunchDelivery(kitchen));
	const draft = prepareDraft(bowlDelivery(), noRestrictions);
	assert(draft.status === "draft");
	assert.deepEqual(
		draft.items[0]?.options?.map((choice) => choice.name),
		["Greens", "Cheese", "Extra chicken"],
	);
	assert.equal(priceLunch(draft.items).totalPence, 1600);
	const { details } = lunchScreens(
		prepareDraft(bowlDelivery(), { ...noRestrictions, allergies: ["milk"] }),
	);
	assert.match(details, /Extras.*2 required.*1.*Cheese.*milk/);
	const [chicken] = extras.items;
	assert(chicken);
	extras.items = [chicken, chicken];
	assert.partialDeepStrictEqual(prepareDraft(bowlDelivery(), noRestrictions), {
		status: "scheduled",
		noDraftReason: { unchecked: "options" },
	});
});

test("when Rice contains sesame and Greens has no allergen information, fuelr skips the whole bowl for a user allergic to sesame", () => {
	const { kitchen, greens } = kitchenMenu();
	greens.item.allergens = [];
	const profile = {
		...noRestrictions,
		allergies: ["sesame"],
	} satisfies FeedrProfile;
	const { details } = lunchScreens(
		prepareDraft(scheduledLunch(lunchDelivery(kitchen)), profile),
	);
	assert.match(details, /Rice · Contains sesame/);
	assert.match(details, /Greens · Allergen information missing/);
	assert.doesNotMatch(details, /sesame in every available main/);
	const draft = prepareDraft(
		scheduledLunch(lunchDelivery(kitchen, parkDeli)),
		profile,
	);
	assert(draft.status === "draft");
	assert.equal(draft.vendor, "Park Deli");
	assert.deepEqual(
		draft.items.map((item) => item.name),
		["Chicken wrap"],
	);
});

test("when a vendor omits dietary information, fuelr doesn’t claim the mains lack a specific label", () => {
	const { kitchen, bowl } = kitchenMenu();
	bowl.liveMenuItem.dietaries = null;
	const { home, details } = lunchScreens(
		prepareDraft(scheduledLunch(lunchDelivery(kitchen)), {
			allergies: [],
			dietaryPreferences: ["vegan"],
		}),
	);
	assert.match(home, /menu gives no dietary information/);
	assert.doesNotMatch(details, /Vegan/);
});

test("when a cheaper main lists an allergen, Lunch details explains why only the more expensive main counts towards the minimum price", () => {
	const { kitchen, salad } = kitchenMenu();
	salad.quantityRemaining = 1;
	salad.liveMenuItem.allergens = ["milk"];
	const day = scheduledLunch(lunchDelivery(kitchen));
	const { home, details } = lunchScreens(
		prepareDraft(
			{ ...day, creditPence: 1200 },
			{ ...noRestrictions, allergies: ["milk"] },
		),
	);
	assert.match(home, /No lunch planned.*£13.*£12 credit left/);
	assert.match(details, /Milk listed · 1 main/);
	assert.match(details, /Over your credit limit · 1 main/);
});

test("if Feedr can’t confirm a second delivery is open, Home doesn’t say every main has been ruled out", () => {
	const lunch = scheduledLunch(lunchDelivery(exampleKitchen), {
		...lunchDelivery(parkDeli),
		startTime: "2026-12-23T13:30:00Z",
		endTime: "2026-12-23T14:00:00Z",
		ordersAreOpen: null,
	});
	const { home } = lunchScreens(
		prepareDraft(lunch, { ...noRestrictions, dietaryPreferences: ["kosher"] }),
	);
	assert.match(home, /Couldn’t check lunch.*delivery/);
	assert.doesNotMatch(home, /No lunch planned|No available main|day to review/);
});

test("when Feedr doesn’t confirm stock for the only remaining base, fuelr asks the user to refresh instead of blaming an allergy", () => {
	const { kitchen, greens } = kitchenMenu();
	greens.item.isActive = null;
	const { home, details } = lunchScreens(
		prepareDraft(scheduledLunch(lunchDelivery(kitchen)), {
			...noRestrictions,
			allergies: ["sesame"],
		}),
	);
	assert.match(home, /Couldn’t check lunch.*required choice is in stock/);
	assert.match(details, /Choose Try again on Home/);
	assert.doesNotMatch(home, /No lunch planned|sesame/);
});

test("when the early delivery has no bases left, fuelr can only suggest the bowl for a later open delivery", () => {
	const { kitchen, bases } = kitchenMenu();
	for (const base of bases.items) base.item.isActive = false;
	const early = lunchDelivery(kitchen);
	const late = {
		...lunchDelivery(exampleKitchen),
		startTime: "2026-12-23T13:30:00Z",
		endTime: "2026-12-23T14:00:00Z",
	};
	const draft = prepareDraft(scheduledLunch(early, late), noRestrictions);
	assert(draft.status === "draft");
	assert.equal(draft.deliveryStart.toString(), "13:30:00");
	assert.equal(draft.items[0]?.options?.[0]?.name, "Rice");
	const closed = { ...late, ordersAreOpen: false };
	const { details } = lunchScreens(
		prepareDraft(scheduledLunch(early, closed), noRestrictions, {
			previousDraft: draftSnapshot(draft),
		}),
	);
	assert.match(details, /Base.*1 required.*0 in stock/);
});

test("when Feedr omits part of the profile or the credit, Home explains which check failed without counting a missing lunch", () => {
	const day = scheduledLunch(lunchDelivery(exampleKitchen));
	for (const [result, reason] of [
		[
			prepareDraft(day, { allergies: [], dietaryPreferences: undefined }),
			/your dietary preferences/,
		],
		[
			prepareDraft(day, { allergies: undefined, dietaryPreferences: [] }),
			/your allergies/,
		],
		[
			prepareDraft(day, {
				allergies: undefined,
				dietaryPreferences: undefined,
			}),
			/your allergies and dietary preferences/,
		],
		[
			prepareDraft({ ...day, creditPence: undefined }, noRestrictions),
			/how much lunch credit/,
		],
	] as const) {
		const { home, details } = lunchScreens(result);
		assert.match(home, reason);
		assert.doesNotMatch(home, /No lunch planned|day to review|Open for orders/);
		assert.match(details, /Choose Try again on Home/);
	}
});

test("Home warns when a main exceeds the remaining credit, and Lunch details gives the lowest price including required choices", () => {
	const day = scheduledLunch(lunchDelivery(exampleKitchen));
	for (const creditPence of [0, 1299]) {
		const { home, details } = lunchScreens(
			prepareDraft({ ...day, creditPence }, noRestrictions),
		);
		assert.match(
			home,
			/1 day to review.*No lunch planned.*No main fits your £(0|12.99) credit/,
		);
		assert.match(details, /£13.*required choices/);
	}
});

test("fuelr never substitutes sides or drinks for a sold-out main or a dish with unverified stock or prices", () => {
	const { kitchen, bowl, bases } = kitchenMenu();
	const prepareKitchenLunch = () =>
		prepareDraft(scheduledLunch(lunchDelivery(kitchen)), noRestrictions);
	bowl.liveVariation.orderLimit = 0;
	assert.match(
		lunchScreens(prepareKitchenLunch()).home,
		/No lunch planned.*sold out/,
	);
	bowl.liveVariation.orderLimit = null;
	bowl.quantityRemaining = null;
	const stockCheck = lunchScreens(prepareKitchenLunch());
	assert.match(stockCheck.home, /Couldn’t check lunch.*in stock/);
	assert.doesNotMatch(stockCheck.home, /No lunch planned|sold out/);
	bowl.quantityRemaining = 1;
	for (const base of bases.items) base.price = null;
	const priceCheck = lunchScreens(prepareKitchenLunch());
	assert.match(priceCheck.home, /Couldn’t check lunch.*price/);
	assert.doesNotMatch(priceCheck.home, /No lunch planned|sold out/);
});
