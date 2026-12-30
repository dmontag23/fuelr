import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ModalView } from "@slack/types";
import {
	type NutritionGoal,
	type NutritionGoalChanges,
	nutritionGoalsSchema,
} from "#src/lunch/plan.ts";
import { submittedGoals } from "#src/slack/goal-editor.ts";
import {
	editGoalsView,
	goalEditorView,
	savedGoalsView,
	updateGoalsView,
} from "#src/slack/nutrition-goals.ts";
import { createSampleLunchPlan } from "../sample-lunch-plan.ts";

const linkId = randomUUID();
const proteinGoal = { nutrient: "protein", target: 45 } satisfies NutritionGoal;
const monday = "2026-12-21";

function editGoals(
	view: ModalView,
	action: string,
	value?: string,
	amounts: Record<string, string> = {},
) {
	assert(view.private_metadata);
	const fields = Object.fromEntries(
		Object.entries(amounts).map(([id, amount]) => [
			id,
			{ goal_amount: { value: amount } },
		]),
	);
	const nextView = updateGoalsView(
		view.private_metadata,
		fields,
		action,
		value,
	);
	assert(nextView?.private_metadata);
	return nextView;
}

test("A lunch with no goals offers four nutrients and lets the user opt out of defaults", () => {
	const view = editGoalsView(linkId, createSampleLunchPlan(), monday);
	assert.equal(view.title.text, "Nutrition goals");
	const buttons = view.blocks.flatMap((block) =>
		block.type === "actions" && "elements" in block
			? block.elements.filter((element) => element.type === "button")
			: [],
	);
	assert.deepEqual(
		buttons.map((button) => button.text.text),
		["Calories", "Protein", "Carbs", "Fat", "Ignore goals for this lunch"],
	);
	assert.match(
		JSON.stringify(view.blocks),
		/Any default goals you set will apply to Mon 21 Dec/,
	);
	assert.doesNotMatch(
		JSON.stringify(view.blocks),
		/Use default goals|Move up|All lunches|first goal/,
	);
	for (const button of buttons) {
		assert(button.action_id);
		if (button.action_id === "goal_ignore_defaults") continue;
		const firstGoal = editGoals(view, button.action_id, button.value);
		const input = firstGoal.blocks.find((block) => block.type === "input");
		assert(
			input && "element" in input && input.element.type === "number_input",
		);
		assert(input.label?.text.startsWith(button.text.text));
		assert.match(JSON.stringify(firstGoal.blocks), /Clear custom goals/);
		assert.doesNotMatch(
			JSON.stringify(firstGoal.blocks),
			/Move up|Ignore goals|first goal/,
		);
	}
});

test("Switching a lunch from the default protein target to a calorie target keeps the default for other dates", () => {
	const plan = createSampleLunchPlan();
	plan.defaultNutritionGoals = [proteinGoal];
	const inherited = editGoalsView(linkId, plan, monday);
	const twoGoals = editGoals(inherited, "goal_add", "calories", {
		[`${monday}_protein`]: "45",
	});
	assert.match(
		JSON.stringify(twoGoals.blocks),
		/1\. Protein.*2\. Calories.*Move up/,
	);
	const calories = editGoals(twoGoals, "goal_remove", "protein", {
		[`${monday}_protein`]: "45",
		[`${monday}_calories`]: "500",
	});
	assert.match(
		JSON.stringify(calories.blocks),
		/Default goals · \*45 g protein\*.*Use default goals/,
	);
	assert.doesNotMatch(
		JSON.stringify(calories.blocks),
		/Ignore goals|goal_remove|Move up/,
	);
	assert(calories.private_metadata);
	const saved = submittedGoals(calories.private_metadata, {
		[`${monday}_calories`]: { goal_amount: { value: "500" } },
	});
	assert.deepEqual(saved?.changes?.byDate.get(monday), {
		previousGoals: null,
		goals: [{ nutrient: "calories", target: 500 }],
	});
	assert.equal(saved?.changes?.defaults, undefined);
});

test("Slack keeps typed targets, including zero, when the user reorders goals or changes how to compare lunches", () => {
	const view = editGoalsView(linkId, createSampleLunchPlan());
	const protein = editGoals(view, "goal_add_protein");
	const targets = { all_protein: "42.5", all_fat: "0" };
	const fat = editGoals(protein, "goal_add", "fat", { all_protein: "42.5" });
	const carbs = editGoals(fat, "goal_add", "carbs", targets);
	const fewerCarbs = editGoals(carbs, "goal_mode_carbs", "minimise", targets);
	const calories = editGoals(fewerCarbs, "goal_add", "calories", targets);
	const moreCalories = editGoals(
		calories,
		"goal_mode_calories",
		"maximise",
		targets,
	);
	const reordered = editGoals(moreCalories, "goal_move_up", "fat", targets);
	assert.doesNotMatch(JSON.stringify(reordered.blocks), /Add another goal/);
	assert.match(
		JSON.stringify(reordered.blocks),
		/1\. Fat.*"initial_value":"0".*2\. Protein.*"initial_value":"42.5"/,
	);
	assert(reordered.private_metadata);
	assert.deepEqual(
		submittedGoals(reordered.private_metadata, {
			all_protein: { goal_amount: { value: "42.5" } },
			all_fat: { goal_amount: { value: "0" } },
		})?.changes?.defaults,
		[
			{ nutrient: "fat", target: 0 },
			{ nutrient: "protein", target: 42.5 },
			{ nutrient: "carbs", target: "minimise" },
			{ nutrient: "calories", target: "maximise" },
		],
	);
});

test("Switching a saved calorie target to Maximise in Slack keeps the other goals for that date", () => {
	const plan = createSampleLunchPlan();
	const firstDay = plan.days[0];
	assert(firstDay);
	firstDay.hasOwnGoals = true;
	firstDay.nutritionGoals = [
		{ nutrient: "calories", target: 982 },
		proteinGoal,
	];
	const editor = editGoals(editGoalsView(linkId, plan), "goal_scope", monday);
	assert(editor.private_metadata);
	assert.match(JSON.stringify(editor.blocks), /Mon 21 Dec · Custom goals/);
	assert.match(
		JSON.stringify(editor.blocks),
		/Changes here apply only to Mon 21 Dec/,
	);

	for (const value of ["982", 982, null]) {
		const amounts = {
			[`${monday}_calories`]: { goal_amount: { value } },
			[`${monday}_protein`]: { goal_amount: { value: 42.5 } },
		};
		const updated = updateGoalsView(
			editor.private_metadata,
			amounts,
			"goal_mode_calories",
			"maximise",
		);
		assert(updated?.private_metadata);
		assert.doesNotMatch(JSON.stringify(updated.blocks), /Calories per lunch/);
		assert.match(JSON.stringify(updated.blocks), /"initial_value":"42.5"/);
		const change = submittedGoals(
			updated.private_metadata,
			amounts,
		)?.changes?.byDate.get(monday);
		assert(change);
		assert.deepEqual(change.previousGoals, firstDay.nutritionGoals);
		assert.deepEqual(change.goals, [
			{ nutrient: "calories", target: "maximise" },
			{ nutrient: "protein", target: 42.5 },
		]);
	}
});

test("Monday can ignore the default protein target for one lunch or follow the defaults again", () => {
	const plan = createSampleLunchPlan();
	plan.defaultNutritionGoals = [proteinGoal];
	const mondayEditor = editGoalsView(linkId, plan, monday);
	assert.match(
		JSON.stringify(mondayEditor.blocks),
		/Default goals · \*45 g protein\*.*only to Mon 21 Dec.*"initial_value":"45".*Ignore goals for this lunch/,
	);
	assert.doesNotMatch(
		JSON.stringify(mondayEditor.blocks),
		/goal_remove|goal_restore/,
	);
	const withoutGoals = editGoals(mondayEditor, "goal_ignore_defaults");
	assert(withoutGoals.private_metadata);
	assert.match(
		JSON.stringify(withoutGoals.blocks),
		/won’t apply to Mon 21 Dec.*Use default goals/,
	);
	assert.deepEqual(
		submittedGoals(withoutGoals.private_metadata, {})?.changes?.byDate.get(
			monday,
		),
		{
			previousGoals: null,
			goals: [],
		},
	);
	const firstDay = plan.days[0];
	assert(firstDay);
	firstDay.hasOwnGoals = true;
	firstDay.nutritionGoals = [];
	const current = editGoalsView(linkId, plan, monday);
	assert.match(
		JSON.stringify(current.blocks),
		/Mon 21 Dec · No goals.*45 g protein.*Use default goals/,
	);
	const restored = editGoals(current, "goal_restore");
	assert(restored.private_metadata);
	assert.match(
		JSON.stringify(restored.blocks),
		/"initial_value":"45".*Add another goal/,
	);
	const amount = restored.blocks.find(
		(block) => block.type === "input",
	)?.block_id;
	assert(amount);
	assert.deepEqual(
		submittedGoals(restored.private_metadata, {
			[amount]: { goal_amount: { value: "45" } },
		})?.changes?.byDate.get(monday),
		{
			previousGoals: [],
			goals: null,
		},
	);
});

test("Monday can ignore goals before any defaults exist, and the user can undo that choice before saving", () => {
	const mondayEditor = editGoalsView(linkId, createSampleLunchPlan(), monday);
	const ignored = editGoals(mondayEditor, "goal_ignore_defaults");
	assert(ignored.private_metadata);
	assert.deepEqual(
		submittedGoals(ignored.private_metadata, {})?.changes?.byDate.get(monday),
		{ previousGoals: null, goals: [] },
	);
	const restored = editGoals(ignored, "goal_restore");
	assert(restored.private_metadata);
	assert.equal(
		submittedGoals(restored.private_metadata, {})?.changes?.byDate.size,
		0,
	);
});

test("The user can undo “Ignore goals for this lunch” even after removing all default goals", () => {
	const plan = createSampleLunchPlan();
	const firstDay = plan.days[0];
	assert(firstDay);
	firstDay.hasOwnGoals = true;
	firstDay.nutritionGoals = [];
	const mondayEditor = editGoalsView(linkId, plan, monday);
	assert.match(JSON.stringify(mondayEditor.blocks), /Allow default goals/);
	const restored = editGoals(mondayEditor, "goal_restore");
	assert.match(
		JSON.stringify(restored.blocks),
		/Any default goals you set will apply to Mon 21 Dec/,
	);
	assert(restored.private_metadata);
	const changes = submittedGoals(restored.private_metadata, {})?.changes;
	assert(changes);
	assert.deepEqual(changes.byDate.get(monday), {
		previousGoals: [],
		goals: null,
	});
	assert.match(
		JSON.stringify(savedGoalsView(plan, changes).blocks),
		/Mon 21 Dec · \*Any default goals you set will apply\*.*No draft orders changed/,
	);
});

test("After clearing Monday’s custom target, the user can immediately type a different target or add another goal", () => {
	const plan = createSampleLunchPlan();
	const firstDay = plan.days[0];
	assert(firstDay);
	firstDay.hasOwnGoals = true;
	firstDay.nutritionGoals = [{ nutrient: "protein", target: 40 }];
	plan.defaultNutritionGoals = [proteinGoal];
	const restored = editGoals(
		editGoalsView(linkId, plan, monday),
		"goal_restore",
		undefined,
		{ [`${monday}_protein`]: "38" },
	);
	const amount = restored.blocks.find(
		(block) => block.type === "input",
	)?.block_id;
	assert(amount);
	assert.notEqual(amount, `${monday}_protein`);
	assert.match(JSON.stringify(restored.blocks), /"initial_value":"45"/);
	assert(restored.private_metadata);
	assert.deepEqual(
		submittedGoals(restored.private_metadata, {
			[amount]: { goal_amount: { value: "43" } },
		})?.changes?.byDate.get(monday),
		{
			previousGoals: firstDay.nutritionGoals,
			goals: [{ nutrient: "protein", target: 43 }],
		},
	);
	plan.defaultNutritionGoals = [];
	const empty = editGoals(editGoalsView(linkId, plan, monday), "goal_restore");
	assert.match(
		JSON.stringify(empty.blocks),
		/Any default goals you set will apply to Mon 21 Dec/,
	);
	assert.doesNotMatch(
		JSON.stringify(empty.blocks),
		/Current goals|Use default goals|goal_remove/,
	);
	assert(empty.private_metadata);
	assert.equal(
		submittedGoals(empty.private_metadata, {})?.changes?.byDate.get(monday)
			?.goals,
		null,
	);
	const added = editGoals(empty, "goal_add_calories");
	const maximise = editGoals(added, "goal_mode_calories", "maximise");
	assert(maximise.private_metadata);
	assert.deepEqual(
		submittedGoals(maximise.private_metadata, {})?.changes?.byDate.get(monday),
		{
			previousGoals: firstDay.nutritionGoals,
			goals: [{ nutrient: "calories", target: "maximise" }],
		},
	);
});

test("Monday previews unsaved default goals and follows them after saving unless the user edits Monday", () => {
	const plan = createSampleLunchPlan();
	plan.defaultNutritionGoals = [proteinGoal];
	const mondayEditor = editGoals(
		editGoalsView(linkId, plan),
		"goal_scope",
		monday,
		{ all_protein: "40" },
	);
	assert.match(
		JSON.stringify(mondayEditor.blocks),
		/Default goals · \*40 g protein\*.*"initial_value":"40"/,
	);
	assert(mondayEditor.private_metadata);
	const unedited = submittedGoals(mondayEditor.private_metadata, {
		[`${monday}_protein`]: { goal_amount: { value: 40 } },
	});
	assert.deepEqual(unedited?.changes?.defaults, [
		{ nutrient: "protein", target: 40 },
	]);
	assert.equal(unedited?.changes?.byDate.size, 0);
	const tuesdayEditor = editGoals(mondayEditor, "goal_scope", "2026-12-22", {
		[`${monday}_protein`]: "42.5",
	});
	assert.match(
		JSON.stringify(tuesdayEditor.blocks),
		/your default goals and Mon 21 Dec.*"initial_value":"40"/,
	);
	const mondayAgain = editGoals(tuesdayEditor, "goal_scope", monday, {
		"2026-12-22_protein": "0",
	});
	assert.match(JSON.stringify(mondayAgain.blocks), /"initial_value":"42.5"/);
	assert(mondayAgain.private_metadata);
	const submission = submittedGoals(mondayAgain.private_metadata, {
		[`${monday}_protein`]: { goal_amount: { value: "42.5" } },
	});
	assert.deepEqual(submission?.changes, {
		officeId: plan.account.officeId,
		previousDefaults: [proteinGoal],
		defaults: [{ nutrient: "protein", target: 40 }],
		byDate: new Map([
			[
				monday,
				{ previousGoals: null, goals: [{ nutrient: "protein", target: 42.5 }] },
			],
			[
				"2026-12-22",
				{ previousGoals: null, goals: [{ nutrient: "protein", target: 0 }] },
			],
		]),
	});
});

test("Saving several dates returns to the unfinished amount and clears its warning as soon as the user corrects it", () => {
	const mondayForm = editGoals(
		editGoalsView(linkId, createSampleLunchPlan(), monday),
		"goal_add_protein",
	);
	assert.doesNotMatch(
		JSON.stringify(mondayForm.blocks),
		/on_character_entered/,
	);
	const otherLunch = editGoals(mondayForm, "goal_scope", "2026-12-22");
	const tuesdayForm = editGoals(otherLunch, "goal_add_calories");
	assert(tuesdayForm.private_metadata);
	const failed = submittedGoals(tuesdayForm.private_metadata, {
		"2026-12-22_calories": { goal_amount: { value: "500" } },
	});
	assert(failed?.invalidEditor);
	assert.equal(failed.invalidEditor.scope, monday);
	const errorView = goalEditorView(failed.invalidEditor);
	assert.match(
		JSON.stringify(errorView.blocks),
		/Enter zero or a positive number.*on_character_entered/,
	);
	assert(errorView.private_metadata);
	const field = `${monday}_protein`;
	assert.equal(
		updateGoalsView(
			errorView.private_metadata,
			{ [field]: { goal_amount: { value: "-2" } } },
			"goal_amount",
			field,
		),
		undefined,
	);
	const corrected = editGoals(errorView, "goal_amount", field, {
		[field]: "42.5",
	});
	assert.doesNotMatch(
		JSON.stringify(corrected.blocks),
		/Enter zero or a positive number|on_character_entered/,
	);
	const newGoal = editGoals(corrected, "goal_add", "fat", { [field]: "42.5" });
	assert.doesNotMatch(JSON.stringify(newGoal.blocks), /on_character_entered/);
	assert(corrected.private_metadata);
	const result = submittedGoals(corrected.private_metadata, {
		[field]: { goal_amount: { value: "42.5" } },
	});
	assert.deepEqual(result?.changes?.byDate.get("2026-12-22")?.goals, [
		{ nutrient: "calories", target: 500 },
	]);
	assert.deepEqual(result?.changes?.byDate.get(monday)?.goals, [
		{ nutrient: "protein", target: 42.5 },
	]);
});

test("Slack asks for a valid target before saving and refuses duplicate or unsupported goals", () => {
	const view = editGoals(
		editGoalsView(linkId, createSampleLunchPlan()),
		"goal_add_protein",
	);
	assert(view.private_metadata);
	for (const value of [
		null,
		undefined,
		"",
		"-1",
		-1,
		"45 g",
		"1e9",
		"NaN",
		false,
	]) {
		const submission = submittedGoals(view.private_metadata, {
			all_protein: { goal_amount: { value } },
		});
		assert(submission?.invalidEditor);
		assert.equal(submission.changes, undefined);
	}
	assert.equal(
		updateGoalsView(view.private_metadata, {}, "goal_add", "protein"),
		undefined,
	);
	assert.equal(
		updateGoalsView(view.private_metadata, {}, "goal_add", "fibre"),
		undefined,
	);
	assert.equal(
		updateGoalsView(view.private_metadata, {}, "goal_scope", "2020-01-01"),
		undefined,
	);
	assert.equal(submittedGoals("not JSON", {}), undefined);
	assert.equal(
		nutritionGoalsSchema.safeParse([proteinGoal, proteinGoal]).success,
		false,
	);
});

test("An old nutrition button cannot change the default goals after the lunch date leaves the plan", () => {
	const expired = editGoalsView(linkId, createSampleLunchPlan(), "2026-01-05");
	assert.equal(expired.submit, undefined);
	assert.match(JSON.stringify(expired.blocks), /no longer on your plan/);
});

test("Saving an unchanged target for Monday keeps Monday linked to the default goals", () => {
	const plan = createSampleLunchPlan();
	plan.defaultNutritionGoals = [proteinGoal];
	const view = editGoalsView(linkId, plan, monday);
	assert(view.private_metadata);
	const result = submittedGoals(view.private_metadata, {
		[`${monday}_protein`]: { goal_amount: { value: "45" } },
	});
	assert(result?.changes);
	assert.equal(result.changes.byDate.size, 0);
	assert.equal(result.changes.defaults, undefined);
});

test("After saving a goal for Monday, Slack shows Monday’s food, cost, and protein without unrelated nutrition", () => {
	const plan = createSampleLunchPlan();
	const view = savedGoalsView(
		{ ...plan, changedDraftDates: new Set([monday]) },
		{
			officeId: plan.account.officeId,
			previousDefaults: [],
			byDate: new Map([
				[
					monday,
					{ previousGoals: null, goals: [{ nutrient: "protein", target: 50 }] },
				],
			]),
		},
	);
	assert.match(
		JSON.stringify(view.blocks),
		/Mon 21 Dec.*50 g protein.*£15.*~50 g protein.*Chicken bowl.*Rice and Extra chicken/,
	);
	assert.doesNotMatch(JSON.stringify(view.blocks), /kcal|carbs|fat/);
});

test("The save confirmation distinguishes unchanged food from lunches that Feedr couldn’t check", () => {
	const plan = createSampleLunchPlan();
	const change = {
		officeId: plan.account.officeId,
		previousDefaults: [],
		defaults: [proteinGoal],
		byDate: new Map(),
	} satisfies NutritionGoalChanges;
	const unchanged = savedGoalsView(plan, change);
	assert.match(
		JSON.stringify(unchanged.blocks),
		/45 g protein.*No draft orders changed/,
	);
	assert.doesNotMatch(
		JSON.stringify(unchanged.blocks),
		/Chicken bowl|Updated draft orders/,
	);
	const incomplete = savedGoalsView({ ...plan, hasFailedChecks: true }, change);
	assert.match(JSON.stringify(incomplete.blocks), /Try again on Home/);
	assert.doesNotMatch(
		JSON.stringify(incomplete.blocks),
		/No draft orders changed/,
	);
});

test("Saving goals for a placed order and an unpublished menu explains each date without claiming a new draft", () => {
	const plan = createSampleLunchPlan();
	const dayChange = { previousGoals: null, goals: [proteinGoal] };
	const saved = savedGoalsView(plan, {
		officeId: plan.account.officeId,
		previousDefaults: [],
		byDate: new Map([
			["2026-12-22", dayChange],
			["2026-12-23", dayChange],
		]),
	});
	assert.match(
		JSON.stringify(saved.blocks),
		/order on Feedr for Tue 22 Dec stays the same.*hasn’t published the menu for Wed 23 Dec/,
	);
	assert.doesNotMatch(
		JSON.stringify(saved.blocks),
		/Updated draft orders|No draft orders changed/,
	);
});

test("Slack can edit all four priorities on every date in a month of lunches before saving", () => {
	const plan = createSampleLunchPlan();
	const priorities = [
		{ nutrient: "protein", target: "maximise" },
		{ nutrient: "calories", target: "minimise" },
		{ nutrient: "fat", target: "minimise" },
		{ nutrient: "carbs", target: "maximise" },
	] satisfies NutritionGoal[];
	const days = Array.from({ length: 20 }, (_, index) => ({
		date: Temporal.PlainDate.from(monday).add({ days: index }),
		status: "waiting-for-menu" as const,
		hasOwnGoals: true,
		nutritionGoals: priorities,
	}));
	let view = editGoalsView(linkId, {
		...plan,
		days,
		defaultNutritionGoals: priorities,
	});
	assert(view.private_metadata && view.private_metadata.length <= 3000);
	for (const { date } of days) {
		view = editGoals(view, "goal_scope", date.toString());
		view = editGoals(view, "goal_move_up", "calories");
		assert(view.private_metadata && view.private_metadata.length <= 3000);
	}
	assert(view.private_metadata);
	const changes = submittedGoals(view.private_metadata, {})?.changes;
	assert.equal(changes?.byDate.size, days.length);
	for (const { date } of days) {
		const change = changes?.byDate.get(date.toString());
		assert.deepEqual(change?.previousGoals, priorities);
		assert.equal(change?.goals?.[0]?.nutrient, "calories");
	}
});

test("The nutrition editor explains how fuelr chooses between lunches that meet a goal about equally well", () => {
	const plan = createSampleLunchPlan();
	const fewestCalories = {
		nutrient: "calories",
		target: "minimise",
	} satisfies NutritionGoal;
	for (const target of [50, "maximise"] as const) {
		plan.defaultNutritionGoals = [
			{ nutrient: "protein", target },
			fewestCalories,
			{ nutrient: "fat", target: "minimise" },
		];
		assert.match(
			JSON.stringify(editGoalsView(linkId, plan).blocks),
			/most important goal first.*next goal.*best match for your first goal/,
		);
	}
});
