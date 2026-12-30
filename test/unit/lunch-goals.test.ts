import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryPage, readMenuItem } from "#src/feedr/menu-offers.ts";
import type { LunchAvailability } from "#src/lunch/availability.ts";
import { lunchNutrition, type NutritionFigures } from "#src/lunch/nutrition.ts";
import {
	draftSnapshot,
	type NutritionGoal,
	priceLunch,
} from "#src/lunch/plan.ts";
import { prepareDraft } from "#src/lunch/prepare-draft.ts";
import type { FeedrProfile } from "#src/lunch/restrictions.ts";
import { exampleKitchen, parkDeli } from "../simulated-feedr-menu.ts";

const noRestrictions = {
	allergies: [],
	dietaryPreferences: [],
} satisfies FeedrProfile;
const aimForProtein = (grams: number): NutritionGoal => ({
	nutrient: "protein",
	target: grams,
});
const mostProtein = {
	nutrient: "protein",
	target: "maximise",
} satisfies NutritionGoal;
const fewestCalories = {
	nutrient: "calories",
	target: "minimise",
} satisfies NutritionGoal;
const fewestCarbs = {
	nutrient: "carbs",
	target: "minimise",
} satisfies NutritionGoal;

function figures(
	calories: number,
	protein: number,
	carbs: number,
	fat: number,
	estimated = false,
): NutritionFigures {
	return {
		calories: { amount: calories, estimated },
		protein: { amount: protein, estimated },
		carbs: { amount: carbs, estimated },
		fat: { amount: fat, estimated },
	};
}

function mondayMenu() {
	function vendorMenu(menu: typeof exampleKitchen) {
		return {
			id: menu.vendor.id,
			name: menu.vendor.companyName,
			mains: categoryPage.parse(menu.main).items.map(readMenuItem),
			sides: categoryPage.parse(menu.side).items.map(readMenuItem),
			drinks: categoryPage.parse(menu.drink).items.map(readMenuItem),
		};
	}

	const kitchen = vendorMenu(exampleKitchen);
	const deli = vendorMenu(parkDeli);
	const [bowl, salad] = kitchen.mains;
	const [wrap] = deli.mains;
	const [slaw, peas, dip] = kitchen.sides;
	const [juice, water] = kitchen.drinks;
	const [bases, extras] = bowl?.options ?? [];
	const [rice, greens] = bases?.choices ?? [];
	const [chicken, cheese] = extras?.choices ?? [];
	assert(bowl && salad && wrap && slaw && peas && dip && juice && water);
	assert(bases && extras && rice && greens && chicken && cheese);
	salad.stock = "in-stock";
	salad.quantityRemaining = 20;
	salad.nutritionPerServing = figures(500, 40, 58, 12);
	wrap.nutritionPerServing = figures(600, 45, 60, 20);
	slaw.nutritionPerServing = figures(100, 2, 14, 4);
	peas.nutritionPerServing = figures(80, 6, 14, 0);
	dip.nutritionPerServing = figures(20, 0, 5, 0);
	water.nutritionPerServing = figures(0, 0, 0, 0);
	rice.nutritionPerServing = figures(176, 4, 40, 0, true);
	greens.nutritionPerServing = figures(40, 2, 8, 0, true);
	chicken.nutritionPerServing = figures(100, 16, 0, 4, true);
	cheese.nutritionPerServing = figures(56, 5, 0, 4, true);
	for (const option of [rice, greens, chicken, cheese]) {
		option.nutritionContribution = {
			calories: "additional",
			protein: "additional",
			carbs: "additional",
			fat: "additional",
		};
	}

	const day = {
		status: "scheduled",
		date: Temporal.PlainDate.from("2026-12-21"),
		feedrMenuDate: Temporal.Instant.from("2026-12-21T00:00:00Z"),
		creditPence: 1800,
		deliveries: [
			{
				status: "open",
				start: Temporal.PlainTime.from("12:30"),
				end: Temporal.PlainTime.from("13:00"),
				vendors: [kitchen, deli],
			},
		],
	} satisfies Extract<LunchAvailability, { status: "scheduled" }>;
	return {
		day,
		kitchen,
		deli,
		bowl,
		salad,
		wrap,
		peas,
		dip,
		juice,
		water,
		bases,
		extras,
		rice,
		greens,
		chicken,
		cheese,
	};
}

function saladAndWrapOnly() {
	const { day, kitchen, deli, salad, wrap } = mondayMenu();
	kitchen.mains = [salad];
	kitchen.sides = [];
	kitchen.drinks = [];
	deli.drinks = [];
	return { day, salad, wrap };
}

function expectDraft(
	lunch: ReturnType<typeof prepareDraft>,
	pricePence: number,
	names: string[],
) {
	assert(lunch.status === "draft");
	assert.deepEqual(
		lunch.items.flatMap((item) => [
			item.name,
			...(item.options ?? []).map((choice) => choice.name),
		]),
		names,
	);
	assert.equal(priceLunch(lunch.items).totalPence, pricePence);
	return lunch;
}

test("For 50 g of protein, fuelr prefers the published 49 g salad lunch to the estimated 50 g bowl", () => {
	const { day } = mondayMenu();
	const draft = expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(50)] }),
		1800,
		["Lentil salad", "Orange slaw", "Peas", "Orange juice"],
	);
	const { totals } = lunchNutrition(priceLunch(draft.items).lines);
	assert.deepEqual(totals, figures(768, 49, 107, 16));
});

test("The bowl’s estimated 20 g of protein must improve the match by more than 5 g, even across vendors", () => {
	const { day, kitchen, bowl, wrap } = mondayMenu();
	kitchen.mains = [bowl];
	kitchen.sides = [];
	const goals = { nutritionGoals: [aimForProtein(50), fewestCarbs] };
	expectDraft(prepareDraft(day, noRestrictions, goals), 1400, ["Chicken wrap"]);
	wrap.nutritionPerServing = figures(600, 44.9, 60, 20);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1500, [
		"Chicken bowl",
		"Rice",
		"Extra chicken",
	]);
});

test("A salad with 1 g of estimated protein can beat the published 48 g salad even when a less reliable bowl looks like an exact match", () => {
	const { day, kitchen, salad, peas } = mondayMenu();
	kitchen.drinks = [];
	kitchen.sides = [peas];
	salad.nutritionPerServing = figures(500, 48, 58, 12);
	peas.nutritionPerServing = figures(20, 1, 4, 0, true);
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(50)] }),
		1300,
		["Lentil salad", "Peas"],
	);
});

test("When the vendor includes Rice, only the estimated Extra chicken affects the protein comparison", () => {
	const { day, kitchen, bowl, rice, greens, wrap } = mondayMenu();
	kitchen.mains = [bowl];
	greens.stock = "sold-out";
	rice.nutritionContribution = { protein: "included" };
	wrap.nutritionPerServing = figures(600, 41.5, 60, 20);
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(46)] }),
		1500,
		["Chicken bowl", "Rice", "Extra chicken"],
	);
});

test("When credit drops to £13, fuelr keeps the salad and Peas. At £10 it leaves the day open", () => {
	const { day, rice, greens } = mondayMenu();
	const nutritionGoals = [aimForProtein(50)];
	const original = prepareDraft(day, noRestrictions, { nutritionGoals });
	assert(original.status === "draft");
	day.creditPence = 1300;
	const previousDraft = draftSnapshot(original);
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals, previousDraft }),
		1300,
		["Lentil salad", "Peas"],
	);
	rice.pricePence = greens.pricePence = 100;
	expectDraft(prepareDraft(day, noRestrictions, { nutritionGoals }), 1300, [
		"Lentil salad",
		"Peas",
	]);
	day.creditPence = 1000;
	assert.equal(
		prepareDraft(day, noRestrictions, { nutritionGoals }).status,
		"scheduled",
	);
});

test("A 45 g protein target favours the wrap with no extras. Changing the target to 500 kcal picks the salad", () => {
	const { day } = mondayMenu();
	const wrap = expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(45)] }),
		1400,
		["Chicken wrap"],
	);
	assert.equal(wrap.vendor, "Park Deli");
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [{ nutrient: "calories", target: 500 }],
			previousDraft: draftSnapshot(wrap),
		}),
		1100,
		["Lentil salad"],
	);
});

test("A second goal of fewer carbs changes Rice to Greens. Putting carbs first also removes Peas", () => {
	const { day } = mondayMenu();
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [mostProtein],
		}),
		1800,
		["Chicken bowl", "Rice", "Extra chicken", "Cheese", "Peas"],
	);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [mostProtein, fewestCarbs],
		}),
		1800,
		["Chicken bowl", "Greens", "Extra chicken", "Cheese", "Peas"],
	);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [fewestCarbs, mostProtein],
		}),
		1600,
		["Chicken bowl", "Greens", "Extra chicken", "Cheese"],
	);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [fewestCarbs, aimForProtein(50)],
		}),
		1500,
		["Chicken bowl", "Greens", "Extra chicken"],
	);
});

test("A third goal of 26 g of fat adds Cheese after minimising carbs and aiming for 50 g of protein", () => {
	const { day } = mondayMenu();
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [
				fewestCarbs,
				aimForProtein(50),
				{ nutrient: "fat", target: 26 },
			],
		}),
		1600,
		["Chicken bowl", "Greens", "Extra chicken", "Cheese"],
	);
});

test("With protein first, 50 g beats 45 g at the 10% calorie limit, but 45 g wins just beyond it", () => {
	const { day, salad, wrap } = saladAndWrapOnly();
	const goals = { nutritionGoals: [mostProtein, fewestCalories] };
	salad.nutritionPerServing = figures(792, 50, 80, 30);
	wrap.nutritionPerServing = figures(720, 45, 67, 30);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1100, ["Lentil salad"]);
	salad.nutritionPerServing = figures(792.01, 50, 80, 30);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1400, ["Chicken wrap"]);
	wrap.nutritionPerServing = figures(720, 44.99, 67, 30);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1100, ["Lentil salad"]);
});

test("When two lunches have the same estimated protein, adding Minimise calories picks the one with fewer calories", () => {
	const { day, salad, wrap } = saladAndWrapOnly();
	salad.nutritionPerServing = figures(642, 69, 42, 22, true);
	wrap.nutritionPerServing = figures(628, 69, 43, 20, true);
	const firstDraft = expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [mostProtein] }),
		1100,
		["Lentil salad"],
	);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			previousDraft: draftSnapshot(firstDraft),
			nutritionGoals: [mostProtein, fewestCalories],
		}),
		1400,
		["Chicken wrap"],
	);
});

test("A missing calorie count on either lunch cannot justify giving up protein for fewer calories", () => {
	const { day, salad, wrap } = saladAndWrapOnly();
	const goals = { nutritionGoals: [mostProtein, fewestCalories] };
	salad.nutritionPerServing = figures(800, 50, 80, 30);
	wrap.nutritionPerServing = { protein: { amount: 45 } };
	expectDraft(prepareDraft(day, noRestrictions, goals), 1100, ["Lentil salad"]);
	salad.nutritionPerServing = { protein: { amount: 50 } };
	wrap.nutritionPerServing = figures(400, 45, 20, 10);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1100, ["Lentil salad"]);
});

test("For a 650 kcal target, a lunch can miss by 65 kcal more than the closest match to gain protein", () => {
	const { day, salad, wrap } = saladAndWrapOnly();
	const goals = {
		nutritionGoals: [{ nutrient: "calories", target: 650 }, mostProtein],
	} satisfies Parameters<typeof prepareDraft>[2];
	salad.nutritionPerServing = figures(624, 15, 80, 28);
	wrap.nutritionPerServing = figures(741, 40, 85, 27);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1400, ["Chicken wrap"]);
	wrap.nutritionPerServing = figures(741.01, 40, 85, 27);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1100, ["Lentil salad"]);
});

test("Swapping the 50 g protein and 500 kcal targets changes lunch when both dishes are within 10% of both targets", () => {
	const { day, salad, wrap } = saladAndWrapOnly();
	const goals = {
		nutritionGoals: [aimForProtein(50), { nutrient: "calories", target: 500 }],
	} satisfies Parameters<typeof prepareDraft>[2];
	salad.nutritionPerServing = figures(550, 50, 50, 17);
	wrap.nutritionPerServing = figures(500, 45, 50, 13);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1100, ["Lentil salad"]);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: goals.nutritionGoals.toReversed(),
		}),
		1400,
		["Chicken wrap"],
	);
	salad.nutritionPerServing = figures(551, 50, 50, 17);
	expectDraft(prepareDraft(day, noRestrictions, goals), 1400, ["Chicken wrap"]);
});

test("With 100 g of protein available, the calorie goal can favour 90 g but never 81 g, regardless of menu order", () => {
	const { day, kitchen, salad } = mondayMenu();
	kitchen.sides = [];
	kitchen.drinks = [];
	kitchen.mains = [100, 90, 81].map((grams, index) => ({
		...salad,
		id: String(grams),
		feedrItemId: String(grams),
		name: `Salad with ${grams} g protein`,
		nutritionPerServing: figures(1000 - 150 * index, grams, 50, 40),
	}));
	for (const mains of [kitchen.mains, kitchen.mains.toReversed()]) {
		kitchen.mains = mains;
		expectDraft(
			prepareDraft(day, noRestrictions, {
				nutritionGoals: [
					mostProtein,
					{ nutrient: "calories", target: "minimise" },
				],
			}),
			1100,
			["Salad with 90 g protein"],
		);
	}
});

test("Minimising fat can cost 10% more carbs, but a zero carb target or minimum leaves no room for extra carbs", () => {
	const { day, salad, wrap } = saladAndWrapOnly();
	const leastFat = {
		nutrient: "fat",
		target: "minimise",
	} satisfies NutritionGoal;
	salad.nutritionPerServing = figures(500, 30, 40, 25);
	wrap.nutritionPerServing = figures(450, 45, 44, 10);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [fewestCarbs, leastFat],
		}),
		1400,
		["Chicken wrap"],
	);
	salad.nutritionPerServing = figures(500, 30, 0, 25);
	wrap.nutritionPerServing = figures(450, 45, 0.1, 10);
	for (const target of ["minimise", 0] as const) {
		expectDraft(
			prepareDraft(day, noRestrictions, {
				nutritionGoals: [{ nutrient: "carbs", target }, leastFat],
			}),
			1100,
			["Lentil salad"],
		);
	}
});

test("Adding a third goal to minimise carbs can change lunch even when the first two goals favour the same dish", () => {
	const { day, salad, wrap } = saladAndWrapOnly();
	salad.nutritionPerServing = figures(604, 50, 58.8, 19);
	wrap.nutritionPerServing = figures(658, 47.8, 36.6, 36);
	const nutritionGoals = [aimForProtein(50), fewestCalories];
	const original = expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals }),
		1100,
		["Lentil salad"],
	);
	nutritionGoals.push(fewestCarbs);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals,
			previousDraft: draftSnapshot(original),
		}),
		1400,
		["Chicken wrap"],
	);
	nutritionGoals.push({ nutrient: "fat", target: "minimise" });
	expectDraft(prepareDraft(day, noRestrictions, { nutritionGoals }), 1400, [
		"Chicken wrap",
	]);
});

test("A fourth goal to minimise fat decides between lunches that are close on protein, calories, and carbs", () => {
	const { day, salad, wrap } = saladAndWrapOnly();
	salad.nutritionPerServing = figures(600, 50, 44, 20);
	wrap.nutritionPerServing = figures(650, 48, 40, 12);
	const nutritionGoals = [aimForProtein(50), fewestCalories, fewestCarbs];
	expectDraft(prepareDraft(day, noRestrictions, { nutritionGoals }), 1100, [
		"Lentil salad",
	]);
	nutritionGoals.push({ nutrient: "fat", target: "minimise" });
	expectDraft(prepareDraft(day, noRestrictions, { nutritionGoals }), 1400, [
		"Chicken wrap",
	]);
});

test("When the bowl sells out, the 49 g salad lunch still beats the 45 g wrap", () => {
	const { day, bowl } = mondayMenu();
	bowl.stock = "sold-out";
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(50)] }),
		1800,
		["Lentil salad", "Orange slaw", "Peas", "Orange juice"],
	);
});

test("A user who picked the bowl keeps it when a 40 g protein target would otherwise switch lunch to the salad", () => {
	const { day, bowl } = mondayMenu();
	const nutritionGoals = [aimForProtein(40)];
	expectDraft(prepareDraft(day, noRestrictions, { nutritionGoals }), 1100, [
		"Lentil salad",
	]);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals,
			chosenItems: [{ feedrOfferId: bowl.id, quantity: 1 }],
		}),
		1500,
		["Chicken bowl", "Rice", "Peas"],
	);
});

test("With Water chosen, fuelr keeps the 48 g salad until the vendor confirms the bowl has 50 g of protein", () => {
	const { day, water, rice, chicken } = mondayMenu();
	const chosenItems = [{ feedrOfferId: water.id, quantity: 1 }];
	const original = expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [aimForProtein(40)],
			chosenItems,
		}),
		1200,
		["Lentil salad", "Water"],
	);
	const salad = expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [aimForProtein(50)],
			chosenItems,
			previousDraft: draftSnapshot(original),
		}),
		1700,
		["Lentil salad", "Water", "Orange slaw", "Peas"],
	);
	rice.nutritionPerServing = figures(176, 4, 40, 0);
	chicken.nutritionPerServing = figures(100, 16, 0, 4);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [aimForProtein(50)],
			chosenItems,
			previousDraft: draftSnapshot(salad),
		}),
		1600,
		["Chicken bowl", "Rice", "Extra chicken", "Water"],
	);
});

test("When only one portion of Peas is available or allowed, fuelr keeps the user's request for two and offers no draft", () => {
	const { day, kitchen, peas } = mondayMenu();
	const preferences = {
		chosenVendorId: kitchen.id,
		chosenItems: [{ feedrOfferId: peas.id, quantity: 2 }],
		nutritionGoals: [mostProtein],
	};
	const draft = expectDraft(
		prepareDraft(day, noRestrictions, preferences),
		1800,
		["Lentil salad", "Peas", "Orange slaw"],
	);
	assert.equal(draft.items[1]?.quantity, 2);
	peas.quantityRemaining = 1;
	assert.equal(
		prepareDraft(day, noRestrictions, preferences).status,
		"scheduled",
	);
	peas.quantityRemaining = 2;
	peas.orderLimit = 1;
	assert.equal(
		prepareDraft(day, noRestrictions, preferences).status,
		"scheduled",
	);
});

test("When a milk allergy rules out the user's choice of Cheese, fuelr leaves the lunch unplanned", () => {
	const { day, bowl, extras, cheese } = mondayMenu();
	const preferences = {
		nutritionGoals: [aimForProtein(39)],
		chosenItems: [
			{
				feedrOfferId: bowl.id,
				quantity: 1,
				options: [{ feedrGroupId: extras.id, feedrOptionId: cheese.id }],
			},
		],
	};
	const draft = expectDraft(
		prepareDraft(day, noRestrictions, preferences),
		1400,
		["Chicken bowl", "Cheese", "Rice"],
	);
	const updated = prepareDraft(
		day,
		{ allergies: ["milk"], dietaryPreferences: [] },
		{
			...preferences,
			previousDraft: draftSnapshot(draft),
			resetPreviousPick: true,
		},
	);
	assert.equal(updated.status, "scheduled");
});

test("A fixed vendor and base limit which lunches fuelr can suggest, even if another selection is closer", () => {
	const { day, kitchen, bowl, bases, greens } = mondayMenu();
	const preferences = {
		chosenVendorId: kitchen.id,
		nutritionGoals: [aimForProtein(45)],
	};
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1300, [
		"Lentil salad",
		"Peas",
	]);
	const exactBowl = {
		nutritionGoals: [aimForProtein(50)],
		chosenItems: [
			{
				feedrOfferId: bowl.id,
				quantity: 1,
				options: [{ feedrGroupId: bases.id, feedrOptionId: greens.id }],
			},
		],
	};
	expectDraft(prepareDraft(day, noRestrictions, exactBowl), 1800, [
		"Chicken bowl",
		"Greens",
		"Extra chicken",
		"Orange slaw",
	]);
	greens.stock = "sold-out";
	assert.equal(
		prepareDraft(day, noRestrictions, exactBowl).status,
		"scheduled",
	);
});

test("The user's allergies and dietary preferences apply to the base, extras, sides, and drinks", () => {
	const { day } = mondayMenu();
	const preferences = { nutritionGoals: [mostProtein] };
	expectDraft(
		prepareDraft(
			day,
			{ allergies: ["sesame", "milk"], dietaryPreferences: [] },
			preferences,
		),
		1700,
		["Chicken bowl", "Greens", "Extra chicken", "Peas"],
	);
	expectDraft(
		prepareDraft(
			day,
			{ allergies: [], dietaryPreferences: ["halal"] },
			preferences,
		),
		1300,
		["Lentil salad", "Peas"],
	);
});

test("A draft can include two different drinks, but two listings for the same drink only count once", () => {
	const { day, kitchen, salad, juice } = mondayMenu();
	kitchen.mains = [salad];
	kitchen.sides = [];
	const secondDrink = {
		...juice,
		name: "Apple juice",
		id: "apple",
		feedrItemId: "apple",
	};
	kitchen.drinks = [juice, secondDrink];
	const preferences = {
		nutritionGoals: [mostProtein],
		chosenVendorId: kitchen.id,
	};
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1500, [
		"Lentil salad",
		"Orange juice",
		"Apple juice",
	]);
	secondDrink.feedrItemId = juice.feedrItemId;
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1300, [
		"Lentil salad",
		"Orange juice",
	]);
});

test("A side needs a valid choice and enough credit for that choice before fuelr can add it", () => {
	const { day, kitchen, salad, peas, bases, rice, greens } = mondayMenu();
	const preferences = {
		nutritionGoals: [mostProtein],
		chosenVendorId: kitchen.id,
	};
	kitchen.mains = [salad];
	kitchen.sides = [peas];
	kitchen.drinks = [];
	peas.options = [bases];
	greens.stock = "sold-out";
	rice.pricePence = 100;
	day.creditPence = 1400;
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1400, [
		"Lentil salad",
		"Peas",
		"Rice",
	]);
	day.creditPence--;
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1100, [
		"Lentil salad",
	]);
	day.creditPence = 1400;
	expectDraft(
		prepareDraft(
			day,
			{ allergies: ["sesame"], dietaryPreferences: [] },
			preferences,
		),
		1100,
		["Lentil salad"],
	);
	rice.stock = "unknown";
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1100, [
		"Lentil salad",
	]);
});

test("A lunch can use sides only from the same vendor and delivery as the main", () => {
	const { day, kitchen, deli, peas } = mondayMenu();
	const [delivery] = day.deliveries;
	assert(delivery);
	kitchen.mains = [];
	day.deliveries.push({
		...delivery,
		start: Temporal.PlainTime.from("12:00"),
		vendors: [{ ...deli, mains: [], sides: [peas] }],
	});
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [mostProtein] }),
		1400,
		["Chicken wrap"],
	);
});

test("When the same menu becomes available at noon, fuelr keeps the draft’s 12:30 delivery", () => {
	const { day } = mondayMenu();
	const [delivery] = day.deliveries;
	assert(delivery);
	const nutritionGoals = [aimForProtein(50)];
	const draft = prepareDraft(day, noRestrictions, { nutritionGoals });
	assert(draft.status === "draft");
	day.deliveries.unshift({
		...delivery,
		start: Temporal.PlainTime.from("12:00"),
		end: Temporal.PlainTime.from("12:30"),
	});
	const refreshed = prepareDraft(day, noRestrictions, {
		nutritionGoals,
		previousDraft: draftSnapshot(draft),
	});
	assert(refreshed.status === "draft");
	assert.equal(refreshed.deliveryStart.toString(), "12:30:00");
});

test("When the user asks for a dip, fuelr adds it. Otherwise even an exact calorie match leaves it out", () => {
	const { day, kitchen, salad, dip } = mondayMenu();
	kitchen.mains = [salad];
	const nutritionGoals = [
		{ nutrient: "calories", target: 520 },
	] satisfies NutritionGoal[];
	expectDraft(prepareDraft(day, noRestrictions, { nutritionGoals }), 1100, [
		"Lentil salad",
	]);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals,
			chosenItems: [{ feedrOfferId: dip.id, quantity: 1 }],
		}),
		1150,
		["Lentil salad", "Chilli dip"],
	);
});

test("A saved lunch wins a tie between published figures until a better lunch becomes available", () => {
	const { day, cheese, bowl, peas, rice } = mondayMenu();
	rice.nutritionPerServing = figures(176, 4, 40, 0);
	cheese.nutritionPerServing = figures(56, 5, 0, 4);
	const nutritionGoals = [aimForProtein(45)];
	const original = prepareDraft(day, noRestrictions, {
		nutritionGoals,
		chosenItems: [{ feedrOfferId: bowl.id, quantity: 1 }],
	});
	assert(original.status === "draft");
	const previousDraft = draftSnapshot(original);
	cheese.pricePence = 150;
	expectDraft(
		prepareDraft(day, noRestrictions, { previousDraft, nutritionGoals }),
		1650,
		["Chicken bowl", "Rice", "Cheese", "Peas"],
	);
	peas.nutritionPerServing = { protein: { amount: 5 } };
	expectDraft(
		prepareDraft(day, noRestrictions, { previousDraft, nutritionGoals }),
		1400,
		["Chicken wrap"],
	);
});

test("When a vendor changes the order of the extras on the menu, the saved draft stays the same", () => {
	const { day, extras } = mondayMenu();
	const nutritionGoals = [mostProtein];
	const draft = prepareDraft(day, noRestrictions, { nutritionGoals });
	assert(draft.status === "draft");
	const previousDraft = draftSnapshot(draft);
	extras.choices = extras.choices.toReversed();
	const refreshed = prepareDraft(day, noRestrictions, {
		nutritionGoals,
		previousDraft,
	});
	assert(refreshed.status === "draft");
	assert.deepEqual(draftSnapshot(refreshed), previousDraft);
});

test("When a paid topping replaces No topping, fuelr counts the topping once and drops the opt-out", () => {
	const { day, extras, chicken, bowl, kitchen, deli } = mondayMenu();
	kitchen.mains = [bowl];
	deli.mains = [];
	const noTopping = {
		...chicken,
		name: "No topping",
		id: "none",
		pricePence: 0,
		nutritionPerServing: undefined,
		nutritionContribution: "no-food" as const,
	};
	extras.minimum = 1;
	extras.choices = [noTopping, chicken];
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(50)] }),
		1500,
		["Chicken bowl", "Rice", "Extra chicken"],
	);
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(34)] }),
		1300,
		["Chicken bowl", "Rice", "No topping"],
	);
});

test("If the vendor may have included Rice, fuelr prefers a lunch with known protein even when the bowl looks closer", () => {
	const { day, rice, greens, chicken, cheese } = mondayMenu();
	chicken.nutritionPerServing = figures(100, 16, 0, 4);
	cheese.nutritionPerServing = figures(56, 5, 0, 4);
	rice.nutritionContribution = undefined;
	greens.stock = "sold-out";
	const nutritionGoals = [aimForProtein(50)];
	expectDraft(prepareDraft(day, noRestrictions, { nutritionGoals }), 1800, [
		"Lentil salad",
		"Orange slaw",
		"Peas",
		"Orange juice",
	]);
	rice.nutritionContribution = { protein: "included" };
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(51)] }),
		1600,
		["Chicken bowl", "Rice", "Extra chicken", "Cheese"],
	);
});

test("If no main has protein figures, fuelr uses the next goal or falls back to the first affordable main", () => {
	const { day, bowl, salad, wrap, rice } = mondayMenu();
	for (const main of [bowl, salad, wrap]) {
		delete main.nutritionPerServing?.protein;
	}
	rice.pricePence = 100;
	const saladDraft = expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [mostProtein, { nutrient: "fat", target: "minimise" }],
		}),
		1100,
		["Lentil salad"],
	);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			previousDraft: draftSnapshot(saladDraft),
			nutritionGoals: [mostProtein],
		}),
		1300,
		["Chicken bowl", "Greens"],
	);
});

test("A known zero beats missing nutrition when minimising fat. Ties go to the cheaper main, then the first listed", () => {
	const { day, bowl, salad, wrap } = mondayMenu();
	const preferences = {
		nutritionGoals: [{ nutrient: "fat", target: "minimise" }],
	} satisfies Parameters<typeof prepareDraft>[2];
	delete bowl.nutritionPerServing?.fat;
	salad.nutritionPerServing = { fat: { amount: 0 } };
	wrap.nutritionPerServing = { fat: { amount: 0 } };
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1100, [
		"Lentil salad",
	]);
	salad.pricePence = 1400;
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1400, [
		"Lentil salad",
	]);
	salad.pricePence = 1401;
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1400, [
		"Chicken wrap",
	]);
});

test("When Feedr omits a vendor’s sides, fuelr cannot assume the saved Peas are gone", () => {
	const { day, kitchen, peas } = mondayMenu();
	const [delivery] = day.deliveries;
	assert(delivery);
	const nutritionGoals = [mostProtein];
	const draft = prepareDraft(day, noRestrictions, { nutritionGoals });
	assert(draft.status === "draft");
	assert(draft.items.some((item) => item.feedrOfferId === peas.id));
	const preferences = { nutritionGoals, previousDraft: draftSnapshot(draft) };
	const partial = {
		...day,
		deliveries: [{ ...delivery, vendors: [{ ...kitchen, sides: undefined }] }],
	};
	const missingSides = prepareDraft(partial, noRestrictions, preferences);
	assert(missingSides.status === "scheduled");
	assert.deepEqual(missingSides.noDraftReason, { unchecked: "menu" });

	peas.stock = "unknown";
	const missingStock = prepareDraft(day, noRestrictions, preferences);
	assert(missingStock.status === "scheduled");
	assert.deepEqual(missingStock.noDraftReason, { unchecked: "stock" });

	kitchen.sides = [];
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1800, [
		"Chicken bowl",
		"Rice",
		"Extra chicken",
		"Cheese",
		"Orange juice",
	]);
});

test("A side can improve a bowl 5 g below target even when an equally close bowl 5 g above target comes first", () => {
	const { day, extras, rice, greens, peas } = mondayMenu();
	extras.choices = [];
	rice.nutritionPerServing = { protein: { amount: 25 } };
	greens.nutritionPerServing = { protein: { amount: 15 } };
	peas.nutritionPerServing = { protein: { amount: 5 } };
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(50)] }),
		1500,
		["Chicken bowl", "Greens", "Peas"],
	);
});

test("When many free extras give the same protein, fuelr stops at the target and uses menu order to break the tie", () => {
	const { day, extras, chicken } = mondayMenu();
	day.creditPence = 1300;
	extras.choices = Array.from({ length: 32 }, (_, i) => ({
		...chicken,
		id: String(i),
		feedrItemId: String(i),
		name: `Topping ${i + 1}`,
		pricePence: 0,
		nutritionPerServing: { protein: { amount: 1 } },
	}));
	extras.maximum = 32;
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(50)] }),
		1300,
		[
			"Chicken bowl",
			"Rice",
			...extras.choices.slice(0, 16).map((choice) => choice.name),
		],
	);
});

test("fuelr only adds a loose topping as a side when the user asks for it", () => {
	const { day, kitchen, salad, dip } = mondayMenu();
	kitchen.mains = [salad];
	const preferences = {
		nutritionGoals: [{ nutrient: "calories", target: 520 }],
	} satisfies Parameters<typeof prepareDraft>[2];
	for (const name of [
		"Fresh chillies",
		"Coriander",
		"Crispy onions",
		"Pot of pickled jalapeños",
		"Grated cheddar cheese",
	]) {
		kitchen.sides = [{ ...dip, name, description: "" }];
		expectDraft(prepareDraft(day, noRestrictions, preferences), 1100, [
			"Lentil salad",
		]);
		expectDraft(
			prepareDraft(day, noRestrictions, {
				...preferences,
				chosenItems: [{ feedrOfferId: dip.id, quantity: 1 }],
			}),
			1150,
			["Lentil salad", name],
		);
	}
});

test("fuelr skips condiments sold as sides, but can still pick a side served with sauce", () => {
	const { day, kitchen, salad, dip } = mondayMenu();
	kitchen.mains = [salad];
	salad.description =
		"Lentils with green goddess dressing or peppercorn sauce.";
	const preferences = {
		nutritionGoals: [{ nutrient: "calories", target: 520 }],
	} satisfies Parameters<typeof prepareDraft>[2];
	for (const [name, description] of [
		["Ranch", "House dipping sauce - Ranch"],
		["Habanero Jam", "House Sauce: Habanero Jam"],
		["Green Goddess", "Basil, mint, and olive oil."],
		["Mint + yoghurt dressing", ""],
		["Extra Caesar Dressing Pot [80ml]", ""],
		["Spicy Mayo 2oz", ""],
		["Harissa Pot", ""],
		["Live Sriracha Pot", ""],
		["Sweet Chilli Cream Cheese Spread (250g)", ""],
		["Homemade Gravy made with roasted onions", ""],
		["Pot of Salsa", ""],
		["Large Pot of Sour Cream", ""],
		["Pot of Guacamole", ""],
		["Tzatziki: a Greek Delight", "Homemade tzatziki dip."],
	] as const) {
		kitchen.sides = [{ ...dip, name, description }];
		expectDraft(prepareDraft(day, noRestrictions, preferences), 1100, [
			"Lentil salad",
		]);
	}
	for (const name of [
		"Wings with hot sauce",
		"Harissa roasted potatoes",
		"Wings with sriracha",
		"Dumplings in chilli oil",
		"Mash & Gravy",
		"Broccoli w/ Nori Dressing",
		"Paneer Pakora Bites + Sauce Pot",
		"Sea salt & malt vinegar crisps",
		"Crisps - Salt & Vinegar",
		"Tortilla chips + large pot of guacamole",
		"Hummus",
		"Crispy onion rings",
		"Coriander rice",
		"Chilli fries",
		"Corn",
	]) {
		kitchen.sides = [
			{ ...dip, name, description: "Served with a dipping sauce." },
		];
		expectDraft(prepareDraft(day, noRestrictions, preferences), 1150, [
			"Lentil salad",
			name,
		]);
	}
});

test("fuelr skips the vendor’s dipping sauce but can still pick a different side with the same name", () => {
	const { day, kitchen, salad, peas, dip, extras, cheese } = mondayMenu();
	kitchen.mains = [salad];
	const hummus = { ...dip, name: "Hummus" };
	const dips = {
		...extras,
		name: "Choose your dips",
		choices: [
			{ ...cheese, name: hummus.name, feedrItemId: hummus.feedrItemId },
		],
	};
	kitchen.sides = [hummus, { ...peas, name: "Flatbread", options: [dips] }];
	const preferences = {
		nutritionGoals: [{ nutrient: "calories", target: 520 }],
	} satisfies Parameters<typeof prepareDraft>[2];
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1100, [
		"Lentil salad",
	]);

	hummus.feedrItemId = "separate-portion";
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1150, [
		"Lentil salad",
		"Hummus",
	]);
});

test("When Ranch is in an optional group of dips, fuelr leaves it out even if it would reach the target", () => {
	const { day, extras, chicken } = mondayMenu();
	extras.name = "Extra dips";
	extras.choices = [{ ...chicken, name: "Ranch" }];
	expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(50)] }),
		1800,
		["Lentil salad", "Orange slaw", "Peas", "Orange juice"],
	);
});
