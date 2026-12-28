import { isDeepStrictEqual } from "node:util";
import type { KnownBlock, ModalView } from "@slack/types";
import { z } from "zod";
import { type Nutrient, nutrients } from "#src/lunch/nutrition.ts";
import {
	type LunchPlan,
	type NutritionGoal,
	type NutritionGoalChange,
	nutritionGoal,
	nutritionGoalsSchema,
	priceLunch,
} from "#src/lunch/plan.ts";
import { parseSlackJson } from "./dialog.ts";
import {
	boldText,
	formatDeliveryDate,
	formatItemDescription,
	formatPrice,
	planContext,
	richTextBlock,
} from "./format.ts";
import { draftGoalSummary } from "./nutrition.ts";

export const editGoalsAction = "edit_goals";
export const goalEditorId = "nutrition_goals";
const nutrientNames = {
	calories: "Calories",
	protein: "Protein",
	carbs: "Carbs",
	fat: "Fat",
} satisfies Record<Nutrient, string>;

const goalModes = {
	aim: "Aim for",
	maximise: "Maximise",
	minimise: "Minimise",
};
// Slack limits a dialog’s private metadata to 3,000 characters. Store each
// date’s priorities as pairs so four goals per lunch still fit for four weeks.
const goalPair = z.tuple([
	nutritionGoal.shape.nutrient,
	nutritionGoal.shape.target,
]);
const dailyGoals = z.codec(z.array(goalPair), nutritionGoalsSchema, {
	encode: (goals) =>
		goals.map<z.input<typeof goalPair>>(({ nutrient, target }) => [
			nutrient,
			target,
		]),
	decode: (pairs) => pairs.map(([nutrient, target]) => ({ nutrient, target })),
});
const goalEditor = z.object({
	linkId: z.uuid(),
	officeId: z.string().min(1),
	defaultGoals: nutritionGoalsSchema,
	// A date without its own settings follows All lunches, even after a change on another device.
	lunches: z.record(z.iso.date(), dailyGoals.nullable()),
	date: z.iso.date().optional(),
	// A new target stays blank until the user enters an amount. Zero is a real target.
	goals: z
		.array(
			nutritionGoal.extend({ target: nutritionGoal.shape.target.nullable() }),
		)
		.max(nutrients.length),
	restoreDefaults: z.boolean().optional(),
});
type GoalEditor = z.infer<typeof goalEditor>;
type GoalInput = GoalEditor["goals"][number];

function goalScope(editor: GoalEditor) {
	return editor.date
		? formatDeliveryDate(Temporal.PlainDate.from(editor.date))
		: "All lunches";
}

function savedGoals({ date, lunches, defaultGoals }: GoalEditor) {
	return date ? (lunches[date] ?? defaultGoals) : defaultGoals;
}

function plainText(text: string) {
	return { type: "plain_text", text } as const;
}

function selectOption(text: string, value: string) {
	return { text: plainText(text), value };
}

function amountBlockId(editor: GoalEditor, nutrient: Nutrient) {
	return `${editor.date ?? "all"}_${nutrient}`;
}

function goalControls(editor: GoalEditor, goal: GoalInput, index: number) {
	const { nutrient, target } = goal;
	const name = nutrientNames[nutrient];
	const mode = typeof target === "string" ? target : "aim";
	const blocks: KnownBlock[] = [
		{ type: "divider" },
		{
			type: "section",
			text: { type: "mrkdwn", text: `*${index + 1}. ${name}*` },
			accessory: {
				type: "static_select",
				action_id: `goal_mode_${nutrient}`,
				initial_option: selectOption(goalModes[mode], mode),
				options: Object.entries(goalModes).map(([key, label]) =>
					selectOption(label, key),
				),
			},
		},
	];
	if (mode === "aim") {
		const unit = nutrient === "calories" ? "kcal" : "g";
		blocks.push({
			type: "input",
			block_id: amountBlockId(editor, nutrient),
			label: plainText(`${name} per lunch (${unit})`),
			element: {
				type: "number_input",
				action_id: "goal_amount",
				is_decimal_allowed: true,
				min_value: "0",
				...(typeof target === "number" && { initial_value: String(target) }),
			},
		});
	}
	blocks.push({
		type: "actions",
		elements: [
			...(index
				? [
						{
							type: "button" as const,
							action_id: "goal_move_up",
							text: plainText("Move up"),
							accessibility_label: `Move ${nutrient} up one priority`,
							value: nutrient,
						},
					]
				: []),
			{
				type: "button",
				action_id: "goal_remove",
				text: plainText("Remove"),
				accessibility_label: `Remove ${nutrient} goal`,
				value: nutrient,
			},
		],
	});
	return blocks;
}

function editorView(editor: GoalEditor, notice?: string): ModalView {
	const { date, lunches, goals, restoreDefaults } = editor;
	const allLunches = selectOption("All lunches", "all");
	const dateOptions = Object.entries(lunches).map(([day, customGoals]) => {
		const label = formatDeliveryDate(Temporal.PlainDate.from(day));
		if (!customGoals) return selectOption(label, day);
		return selectOption(
			`${label} · ${customGoals.length ? "Custom goals" : "Goals off"}`,
			day,
		);
	});
	const blocks: KnownBlock[] = [
		{
			type: "section",
			text: { type: "mrkdwn", text: "*Edit goals for*" },
			accessory: {
				type: "static_select",
				action_id: "goal_scope",
				options: [allLunches, ...dateOptions],
				initial_option:
					dateOptions.find((option) => option.value === date) ?? allLunches,
			},
		},
	];
	if (notice) blocks.push(planContext(notice));
	if (restoreDefaults) {
		const defaults =
			editor.defaultGoals.map(goalDescription).join(", then ") ||
			"No nutrition goals";
		blocks.push(
			planContext(
				`Save to use All lunches again for ${goalScope(editor)}. Current goals · ${defaults}`,
			),
		);
	} else {
		if (date && lunches[date]) {
			const weekday = Temporal.PlainDate.from(date).toLocaleString("en-GB", {
				weekday: "long",
			});
			blocks.push(
				planContext("Changes to “All lunches” won’t affect this date."),
			);
			blocks.push({
				type: "actions",
				elements: [
					{
						type: "button",
						action_id: "goal_restore",
						text: plainText(`Clear ${weekday}’s goal change`),
					},
				],
			});
		}
		if (goals.length > 1)
			blocks.push(
				planContext(
					"The first goal matters most. Each following goal breaks a tie.",
				),
			);
		if (!goals.length)
			blocks.push(
				planContext(
					"No goals. fuelr picks the first suitable main within your credit.",
				),
			);
		for (const [index, goal] of goals.entries())
			blocks.push(...goalControls(editor, goal, index));
		const available = nutrients.filter(
			(nutrient) => !goals.some((goal) => goal.nutrient === nutrient),
		);
		if (available.length) {
			blocks.push({
				type: "actions",
				elements: [
					{
						type: "static_select",
						action_id: "goal_add",
						placeholder: plainText("Add a goal"),
						options: available.map((nutrient) =>
							selectOption(nutrientNames[nutrient], nutrient),
						),
					},
				],
			});
		}
	}
	return {
		type: "modal",
		callback_id: goalEditorId,
		private_metadata: JSON.stringify(goalEditor.encode(editor)),
		title: plainText("Edit goals"),
		submit: plainText("Save goals"),
		close: plainText("Cancel"),
		blocks,
	};
}

export function editGoalsView(linkId: string, plan: LunchPlan) {
	const defaultGoals = plan.defaultNutritionGoals ?? [];
	return editorView({
		linkId,
		officeId: plan.account.officeId,
		defaultGoals,
		lunches: Object.fromEntries(
			plan.days.map((day) => [
				day.date.toString(),
				day.hasOwnGoals ? (day.nutritionGoals ?? []) : null,
			]),
		),
		goals: [...defaultGoals],
	});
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
	// A user can switch to Maximise or Minimise before entering an amount.
	// Only “Aim for” needs a valid amount when the user saves the goals.
	for (const goal of editor.goals) {
		if (typeof goal.target === "string") continue;
		const field = goalAmountBlock.safeParse(
			values?.[amountBlockId(editor, goal.nutrient)],
		);
		goal.target = field.success ? field.data.goal_amount.value : null;
	}
	return editor;
}

export function updateGoalsView(
	metadata: string,
	values: Record<string, unknown> | undefined,
	action: string,
	value?: string,
) {
	const editor = readEditor(metadata, values);
	if (!editor) return;
	if (action === "goal_scope") {
		if (!value || (value !== "all" && !(value in editor.lunches))) return;
		if (
			editor.restoreDefaults ||
			!isDeepStrictEqual(editor.goals, savedGoals(editor))
		)
			return editorView(
				editor,
				`Save or cancel your changes to ${goalScope(editor)} before editing other lunches.`,
			);
		editor.date = value === "all" ? undefined : value;
		editor.goals = [...savedGoals(editor)];
	} else if (action === "goal_restore") {
		if (!editor.date || !editor.lunches[editor.date]) return;
		editor.restoreDefaults = true;
		editor.goals = [];
	} else if (action.startsWith("goal_mode_")) {
		const goal = editor.goals.find(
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
		const nutrient = nutritionGoal.shape.nutrient.safeParse(value);
		if (!nutrient.success) return;
		const index = editor.goals.findIndex(
			(goal) => goal.nutrient === nutrient.data,
		);
		if (action === "goal_add" && index === -1) {
			editor.goals.push({ nutrient: nutrient.data, target: null });
		} else if (action === "goal_remove" && index >= 0) {
			editor.goals.splice(index, 1);
		} else if (action === "goal_move_up" && index > 0) {
			const [promoted] = editor.goals.splice(index, 1);
			if (promoted) editor.goals.splice(index - 1, 0, promoted);
		} else return;
	}
	return editorView(editor);
}

export function submittedGoals(
	metadata: string,
	values: Record<string, unknown>,
) {
	const editor = readEditor(metadata, values);
	if (!editor) return;
	const { date, goals, officeId, linkId } = editor;
	const errors: Record<string, string> = {};
	for (const { nutrient, target } of goals) {
		if (target === null)
			errors[amountBlockId(editor, nutrient)] =
				"Enter zero or a positive number.";
	}
	if (Object.keys(errors).length) return { errors };
	const validGoals = nutritionGoalsSchema.safeParse(goals);
	if (!validGoals.success) return;
	const change: NutritionGoalChange = {
		previousGoals: savedGoals(editor),
		goals: editor.restoreDefaults ? null : validGoals.data,
		lunch: date
			? { officeId, date, hadOwnGoals: !!editor.lunches[date] }
			: undefined,
	};
	return { linkId, change };
}

function goalDescription({ nutrient, target }: NutritionGoal) {
	if (typeof target === "string") return `${goalModes[target]} ${nutrient}`;
	return nutrient === "calories" ? `${target} kcal` : `${target} g ${nutrient}`;
}

export function goalMessage(text: string): ModalView {
	return {
		type: "modal",
		title: plainText("Nutrition goals"),
		close: plainText("Close"),
		blocks: [planContext(text)],
	};
}

export function savedGoalsView(
	plan: LunchPlan,
	change: NutritionGoalChange,
): ModalView {
	const date = change.lunch?.date;
	const goals = change.goals ?? plan.defaultNutritionGoals ?? [];
	const scope = date
		? formatDeliveryDate(Temporal.PlainDate.from(date))
		: "All lunches";
	const summary =
		goals.map(goalDescription).join(", then ") || "No nutrition goals";
	const view = goalMessage(`${scope} · ${summary}`);
	view.title = plainText("Goals saved");
	const day = plan.days.find((day) => day.date.toString() === date);
	if (day?.status === "draft") {
		const { lines, totalPence } = priceLunch(day.items);
		const items = lines.map((item) =>
			formatItemDescription(item.name, item.options),
		);
		view.blocks.push(
			richTextBlock([
				boldText(`Draft order · ${formatPrice(totalPence)}`),
				{ type: "text", text: `\n${items.join("\n")}` },
			]),
		);
		const nutrition = draftGoalSummary(day);
		if (nutrition) view.blocks.push(planContext(nutrition));
	} else if (day?.status === "ordered" || day?.status === "purchase") {
		view.blocks.push(planContext("Your order on Feedr stays the same."));
	} else if (plan.hasFailedChecks) {
		view.blocks.push(
			planContext(
				"fuelr couldn’t check every lunch. Choose Try again on Home.",
			),
		);
	} else if (!day) {
		view.blocks.push(
			planContext(
				"Check your draft orders on Home. Placed orders stay the same.",
			),
		);
	}
	return view;
}
