import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { nutrients } from "#src/lunch/nutrition.ts";
import {
	type DailyGoalChange,
	type LunchPlan,
	type NutritionGoalChanges,
	nutritionGoal,
	nutritionGoalsSchema,
} from "#src/lunch/plan.ts";
import { parseSlackJson } from "./dialog.ts";

// A blank amount is different from a target of zero.
const goalInput = nutritionGoal.extend({
	target: nutritionGoal.shape.target.nullable(),
});
export type GoalInput = z.infer<typeof goalInput>;

// Slack gives the whole dialog 3,000 characters of private metadata. Keep
// both the original priorities and edits for four weeks in that one dialog.
const goalPair = z.tuple([
	z.int().nonnegative().lt(nutrients.length),
	z.union([z.number().nonnegative(), z.literal(["min", "max"]), z.null()]),
]);
const goalInputs = z.codec(
	z.array(goalPair).max(nutrients.length),
	z
		.array(goalInput)
		.refine(
			(goals) =>
				new Set(goals.map((goal) => goal.nutrient)).size === goals.length,
		),
	{
		encode: (goals) =>
			goals.map<z.input<typeof goalPair>>(({ nutrient, target }) => [
				nutrients.indexOf(nutrient),
				target === "maximise" ? "max" : target === "minimise" ? "min" : target,
			]),
		decode: (pairs) =>
			pairs.map<GoalInput>(([index, target]) => ({
				nutrient: nutritionGoal.shape.nutrient.parse(nutrients[index]),
				target:
					target === "max"
						? "maximise"
						: target === "min"
							? "minimise"
							: target,
			})),
	},
);
const savedGoals = goalInputs.readonly().pipe(nutritionGoalsSchema);
const goalScope = z.union([z.literal("all"), z.iso.date()]);
const goalEditor = z
	.object({
		linkId: z.uuid(),
		officeId: z.string().min(1),
		defaults: savedGoals,
		lunches: z.record(z.iso.date(), savedGoals.nullable()),
		scope: goalScope,
		// Missing means unedited. null restores the defaults. [] ignores them for one day.
		edits: z.record(goalScope, goalInputs.nullable()),
		invalidAmounts: z.array(nutritionGoal.shape.nutrient).optional(),
		amountRevision: z.int().positive().optional(),
	})
	.refine(
		({ scope, lunches, edits }) =>
			edits.all !== null &&
			[scope, ...Object.keys(edits)].every(
				(key) => key === "all" || Object.hasOwn(lunches, key),
			),
	);
export type GoalEditor = z.infer<typeof goalEditor>;

export function openGoalEditor(
	linkId: string,
	plan: LunchPlan,
	scope: string,
): GoalEditor | undefined {
	const lunches = Object.fromEntries(
		plan.days.map((day) => [
			day.date.toString(),
			day.hasOwnGoals ? (day.nutritionGoals ?? []) : null,
		]),
	);
	if (scope !== "all" && !Object.hasOwn(lunches, scope)) return;
	return {
		linkId,
		officeId: plan.account.officeId,
		defaults: plan.defaultNutritionGoals ?? [],
		lunches,
		scope,
		edits: {},
	};
}

export function encodeGoalEditor(editor: GoalEditor) {
	return JSON.stringify(goalEditor.encode(editor));
}

export function goalsForDate(editor: GoalEditor, date: string) {
	return Object.hasOwn(editor.edits, date)
		? editor.edits[date]
		: editor.lunches[date];
}

export function displayedGoals(editor: GoalEditor): readonly GoalInput[] {
	return (
		goalsForDate(editor, editor.scope) ?? editor.edits.all ?? editor.defaults
	);
}

export function amountBlockId(editor: GoalEditor, nutrient: string) {
	const revision = editor.amountRevision ? `_${editor.amountRevision}` : "";
	return `${editor.scope}_${nutrient}${revision}`;
}

const decimalText = z
	.string()
	.trim()
	.regex(/^(?:\d+\.?\d*|\.\d+)$/)
	.transform(Number);
const goalAmountBlock = z.object({
	goal_amount: z.object({
		value: z.union([z.number(), decimalText]).pipe(z.number().nonnegative()),
	}),
});

function readEditor(
	metadata: string,
	values: Record<string, unknown> | undefined,
) {
	const form = goalEditor.safeParse(parseSlackJson(metadata));
	if (!form.success) return;
	const editor = form.data;
	// Only Aim for needs an amount. Slack can omit a blank number or send
	// an amount as either a string or a number when the user changes modes.
	const goals = displayedGoals(editor).map<GoalInput>(
		({ nutrient, target }) => {
			if (typeof target === "string") return { nutrient, target };
			const field = goalAmountBlock.safeParse(
				values?.[amountBlockId(editor, nutrient)],
			);
			return {
				nutrient,
				target: field.success ? field.data.goal_amount.value : null,
			};
		},
	);
	return { editor, goals };
}

function recordGoalChange(editor: GoalEditor, goals: GoalInput[] | null) {
	const { scope, lunches, edits, defaults } = editor;
	const original = scope === "all" ? defaults : lunches[scope];
	if (isDeepStrictEqual(goals, original)) delete edits[scope];
	else edits[scope] = goals;
}

function recordGoalInputs(editor: GoalEditor, goals: GoalInput[]) {
	// With no defaults, both a lunch that follows them and one that ignores
	// them show an empty form. Only an explicit choice should change which it is.
	if (isDeepStrictEqual(goals, displayedGoals(editor))) return;
	const returnsToDefaults =
		editor.lunches[editor.scope] === null &&
		isDeepStrictEqual(goals, editor.edits.all ?? editor.defaults);
	recordGoalChange(editor, returnsToDefaults ? null : goals);
}

export function changeGoalEditor(
	metadata: string,
	values: Record<string, unknown> | undefined,
	action: string,
	value?: string,
) {
	const form = readEditor(metadata, values);
	if (!form) return;
	const { editor, goals } = form;
	if (action === "goal_scope") {
		if (!value || (value !== "all" && !Object.hasOwn(editor.lunches, value)))
			return;
		recordGoalInputs(editor, goals);
		delete editor.invalidAmounts;
		editor.scope = value;
		return editor;
	}
	if (action === "goal_restore" || action === "goal_ignore_defaults") {
		if (editor.scope === "all") return;
		const customGoals = goalsForDate(editor, editor.scope);
		if (action === "goal_restore" && !customGoals) return;
		if (action === "goal_ignore_defaults" && customGoals) return;
		recordGoalChange(editor, action === "goal_restore" ? null : []);
		delete editor.invalidAmounts;
		// Slack keeps typed amounts across view updates with the same input IDs.
		// Give the restored amounts fresh IDs so they actually replace the old ones.
		editor.amountRevision = (editor.amountRevision ?? 0) + 1;
		return editor;
	}
	if (action === "goal_amount") {
		// A failed save temporarily enables typing events. Only update Slack
		// once the field that sent the event has a valid amount.
		const correctedGoal = goals.find(
			({ nutrient }) => amountBlockId(editor, nutrient) === value,
		);
		if (
			!correctedGoal ||
			!editor.invalidAmounts?.includes(correctedGoal.nutrient) ||
			typeof correctedGoal.target !== "number"
		)
			return;
	} else if (action.startsWith("goal_mode_")) {
		const goal = goals.find(
			({ nutrient }) => action === `goal_mode_${nutrient}`,
		);
		if (
			!goal ||
			(value !== "aim" && value !== "minimise" && value !== "maximise")
		)
			return;
		if (value !== "aim") goal.target = value;
		else if (typeof goal.target === "string") goal.target = null;
	} else {
		// Each first-goal button needs a unique action ID. The menu for
		// subsequent goals sends the chosen nutrient as its value.
		const isFirstGoalButton = action.startsWith("goal_add_");
		const nutrient = nutritionGoal.shape.nutrient.safeParse(
			isFirstGoalButton ? action.slice("goal_add_".length) : value,
		);
		if (!nutrient.success) return;
		const index = goals.findIndex((goal) => goal.nutrient === nutrient.data);
		if ((action === "goal_add" || isFirstGoalButton) && index === -1) {
			goals.push({ nutrient: nutrient.data, target: null });
		} else if (action === "goal_remove" && index >= 0) {
			if (editor.scope !== "all" && goals.length === 1) return;
			goals.splice(index, 1);
		} else if (action === "goal_move_up" && index > 0) {
			const [promoted] = goals.splice(index, 1);
			if (promoted) goals.splice(index - 1, 0, promoted);
		} else return;
	}
	recordGoalInputs(editor, goals);
	if (editor.invalidAmounts) {
		editor.invalidAmounts = editor.invalidAmounts.filter((nutrient) =>
			goals.some((goal) => goal.nutrient === nutrient && goal.target === null),
		);
		if (!editor.invalidAmounts.length) delete editor.invalidAmounts;
	}
	return editor;
}

export function submittedGoals(
	metadata: string,
	values: Record<string, unknown>,
) {
	const form = readEditor(metadata, values);
	if (!form) return;
	const { editor, goals } = form;
	recordGoalInputs(editor, goals);
	const { linkId, officeId, defaults, lunches, edits } = editor;
	const byDate = new Map<string, DailyGoalChange>();
	const changes: NutritionGoalChanges = {
		officeId,
		previousDefaults: defaults,
		byDate,
	};
	for (const [scope, inputs] of Object.entries(edits)) {
		const valid = nutritionGoalsSchema.nullable().safeParse(inputs);
		if (!valid.success) {
			editor.scope = scope;
			editor.invalidAmounts = inputs
				?.filter(({ target }) => target === null)
				.map(({ nutrient }) => nutrient);
			return { invalidEditor: editor };
		}
		if (scope === "all") {
			if (valid.data) changes.defaults = valid.data;
		} else {
			byDate.set(scope, {
				previousGoals: lunches[scope] ?? null,
				goals: valid.data,
			});
		}
	}
	return { linkId, changes };
}
