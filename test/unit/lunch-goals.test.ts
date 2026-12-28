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

test("With a 50 g protein goal, fuelr picks the bowl with Extra chicken and leaves £3 unspent", () => {
	const { day } = mondayMenu();
	const draft = expectDraft(
		prepareDraft(day, noRestrictions, { nutritionGoals: [aimForProtein(50)] }),
		1500,
		["Chicken bowl", "Rice", "Extra chicken"],
	);
	const { totals } = lunchNutrition(priceLunch(draft.items).lines);
	assert.deepEqual(totals, figures(686, 50, 72, 22, true));
});

test("When credit drops to £13, fuelr replaces the bowl with salad and Peas. At £10 it leaves the day open", () => {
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

test("Maximising protein uses both extras and Peas. Prioritising fewer carbs changes the base and leaves out Peas", () => {
	const { day } = mondayMenu();
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [mostProtein, fewestCarbs],
		}),
		1800,
		["Chicken bowl", "Rice", "Extra chicken", "Cheese", "Peas"],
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

test("When the bowl sells out, fuelr combines two different sides and a drink to get 49 g of protein", () => {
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

test("When the protein target rises, fuelr keeps the user's Water and replaces the salad with a bowl", () => {
	const { day, water } = mondayMenu();
	const chosenItems = [{ feedrOfferId: water.id, quantity: 1 }];
	const original = expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [aimForProtein(40)],
			chosenItems,
		}),
		1200,
		["Lentil salad", "Water"],
	);
	expectDraft(
		prepareDraft(day, noRestrictions, {
			nutritionGoals: [aimForProtein(50)],
			chosenItems,
			previousDraft: draftSnapshot(original),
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
	expectDraft(prepareDraft(day, noRestrictions, preferences), 1600, [
		"Chicken bowl",
		"Rice",
		"Cheese",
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

test("A saved lunch wins a tie at its current price until a better lunch becomes available", () => {
	const { day, cheese, bowl, peas } = mondayMenu();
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
	const { day, extras, chicken } = mondayMenu();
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
	const { day, rice, greens } = mondayMenu();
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
