import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ModalView } from "@slack/types";
import { type NutritionGoal, nutritionGoalsSchema } from "#src/lunch/plan.ts";
import {
	editGoalsView,
	savedGoalsView,
	submittedGoals,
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

test("Slack keeps typed targets, including zero, when the user reorders goals or changes how to compare lunches", () => {
	const view = editGoalsView(linkId, createSampleLunchPlan());
	const protein = editGoals(view, "goal_add", "protein");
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
	assert.doesNotMatch(JSON.stringify(reordered.blocks), /Add a goal/);
	assert.match(
		JSON.stringify(reordered.blocks),
		/1\. Fat.*"initial_value":"0".*2\. Protein.*"initial_value":"42.5"/,
	);
	assert(reordered.private_metadata);
	assert.deepEqual(
		submittedGoals(reordered.private_metadata, {
			all_protein: { goal_amount: { value: "42.5" } },
			all_fat: { goal_amount: { value: "0" } },
		})?.change?.goals,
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
		/Changes to “All lunches” won’t affect this date/,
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
		const change = submittedGoals(updated.private_metadata, amounts)?.change;
		assert.equal(change?.lunch?.date, monday);
		assert.deepEqual(change.previousGoals, firstDay.nutritionGoals);
		assert.deepEqual(change.goals, [
			{ nutrient: "calories", target: "maximise" },
			{ nutrient: "protein", target: 42.5 },
		]);
	}
});

test("Slack distinguishes a day without goals from a day that follows All lunches", () => {
	const plan = createSampleLunchPlan();
	plan.defaultNutritionGoals = [proteinGoal];
	const view = editGoalsView(linkId, plan);
	const date = editGoals(view, "goal_scope", monday, { all_protein: "45" });
	assert.doesNotMatch(JSON.stringify(date.blocks), /Custom goals|Goals off/);
	const withoutGoals = editGoals(date, "goal_remove", "protein");
	assert(withoutGoals.private_metadata);
	const lunch = {
		officeId: plan.account.officeId,
		date: monday,
		hadOwnGoals: false,
	};
	assert.deepEqual(submittedGoals(withoutGoals.private_metadata, {}), {
		linkId,
		change: { previousGoals: [proteinGoal], goals: [], lunch },
	});
	const firstDay = plan.days[0];
	assert(firstDay);
	firstDay.hasOwnGoals = true;
	firstDay.nutritionGoals = [];
	const current = editGoals(editGoalsView(linkId, plan), "goal_scope", monday, {
		all_protein: "45",
	});
	assert.match(
		JSON.stringify(current.blocks),
		/Mon 21 Dec · Goals off.*Clear Monday’s goal change.*No goals/,
	);
	const restored = editGoals(current, "goal_restore");
	assert(restored.private_metadata);
	assert.match(JSON.stringify(restored.blocks), /45 g protein/);
	assert.deepEqual(submittedGoals(restored.private_metadata, {})?.change, {
		previousGoals: [],
		goals: null,
		lunch: { ...lunch, hadOwnGoals: true },
	});
});

test("Choosing another lunch in Slack cannot silently discard an unsaved target", () => {
	const plan = createSampleLunchPlan();
	plan.defaultNutritionGoals = [proteinGoal];
	const view = editGoals(editGoalsView(linkId, plan), "goal_scope", monday, {
		all_protein: "40",
	});
	assert.match(
		JSON.stringify(view.blocks),
		/Save or cancel your changes to All lunches.*"initial_value":"40"/,
	);
});

test("Slack asks for a valid target before saving and refuses duplicate or unsupported goals", () => {
	const view = editGoals(
		editGoalsView(linkId, createSampleLunchPlan()),
		"goal_add",
		"protein",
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
		assert(submission?.errors?.all_protein);
		assert.equal(submission.change, undefined);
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

test("After saving a goal for Monday, Slack shows Monday’s food, cost, and protein without unrelated nutrition", () => {
	const plan = createSampleLunchPlan();
	const view = savedGoalsView(plan, {
		lunch: {
			date: monday,
			officeId: plan.account.officeId,
			hadOwnGoals: false,
		},
		previousGoals: [],
		goals: [{ nutrient: "protein", target: 50 }],
	});
	assert.match(
		JSON.stringify(view.blocks),
		/Mon 21 Dec.*50 g protein.*£15.*Chicken bowl.*Rice and Extra chicken.*~50 g protein/,
	);
	assert.doesNotMatch(JSON.stringify(view.blocks), /kcal|carbs|fat/);
});

test("Slack can open and edit a month of lunches when every date has four priorities", () => {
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
	const view = editGoalsView(linkId, {
		...plan,
		days,
		defaultNutritionGoals: priorities,
	});
	assert(view.private_metadata && view.private_metadata.length <= 3000);
	const daily = editGoals(view, "goal_scope", monday);
	assert(daily.private_metadata && daily.private_metadata.length <= 3000);
	const reordered = editGoals(daily, "goal_move_up", "calories");
	assert(reordered.private_metadata);
	const change = submittedGoals(reordered.private_metadata, {})?.change;
	assert.deepEqual(change?.previousGoals, priorities);
	assert.equal(change?.goals?.[0]?.nutrient, "calories");
});
