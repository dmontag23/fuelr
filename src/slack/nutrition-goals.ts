import type { ActionsBlock, Button, KnownBlock, ModalView } from "@slack/types";
import { type Nutrient, nutrients } from "#src/lunch/nutrition.ts";
import {
	type LunchPlan,
	type NutritionGoalChanges,
	priceLunch,
} from "#src/lunch/plan.ts";
import {
	boldText,
	formatDeliveryDate,
	formatItemDescription,
	formatPrice,
	optionList,
	planContext,
	richTextBlock,
} from "./format.ts";
import {
	amountBlockId,
	changeGoalEditor,
	displayedGoals,
	encodeGoalEditor,
	type GoalEditor,
	type GoalInput,
	goalsForDate,
	openGoalEditor,
} from "./goal-editor.ts";
import { draftGoalSummary } from "./nutrition.ts";

export const editGoalsAction = "edit_goals";
export const editGoalsLabel = "Edit nutrition goals";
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

function plainText(text: string) {
	return { type: "plain_text", text } as const;
}

function selectOption(text: string, value: string) {
	return { text: plainText(text), value };
}

function removeGoalButton(nutrient: Nutrient): Button {
	return {
		type: "button",
		action_id: "goal_remove",
		text: plainText("Remove"),
		accessibility_label: `Remove ${nutrient} goal`,
		value: nutrient,
	};
}

function goalControls(
	editor: GoalEditor,
	goal: GoalInput,
	index: number,
	focusNutrient?: Nutrient,
) {
	const { nutrient, target } = goal;
	const hasMultipleGoals = displayedGoals(editor).length > 1;
	const name = nutrientNames[nutrient];
	const mode = typeof target === "string" ? target : "aim";
	const blocks: KnownBlock[] = [
		{ type: "divider" },
		{
			type: "section",
			text: {
				type: "mrkdwn",
				text: hasMultipleGoals ? `*${index + 1}. ${name}*` : `*${name}*`,
			},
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
		const invalid = editor.invalidAmounts?.includes(nutrient);
		blocks.push({
			type: "input",
			block_id: amountBlockId(editor, nutrient),
			label: plainText(`${name} per lunch (${unit})`),
			...(invalid && {
				hint: plainText("⚠️ Enter zero or a positive number."),
				dispatch_action: true,
			}),
			element: {
				type: "number_input",
				action_id: "goal_amount",
				is_decimal_allowed: true,
				min_value: "0",
				...(focusNutrient === nutrient && { focus_on_load: true }),
				...(invalid && {
					dispatch_action_config: {
						trigger_actions_on: ["on_character_entered"],
					},
				}),
				...(typeof target === "number" && { initial_value: String(target) }),
			},
		});
	}
	if (hasMultipleGoals) {
		const buttons = [removeGoalButton(nutrient)];
		if (index > 0)
			buttons.unshift({
				type: "button",
				action_id: "goal_move_up",
				text: plainText("Move up"),
				accessibility_label: `Move ${nutrient} up one priority`,
				value: nutrient,
			});
		blocks.push({ type: "actions", elements: buttons });
	}
	return blocks;
}

function goalScopeLabel(scope: string) {
	return scope === "all"
		? "Default goals"
		: formatDeliveryDate(Temporal.PlainDate.from(scope));
}

function describeGoals(goals: readonly GoalInput[]) {
	return goals
		.map(({ nutrient, target }) => {
			if (target === null) return `${nutrientNames[nutrient]} target missing`;
			if (typeof target === "string") return `${goalModes[target]} ${nutrient}`;
			return nutrient === "calories"
				? `${target} kcal`
				: `${target} g ${nutrient}`;
		})
		.join(", then ");
}

export function goalEditorView(
	editor: GoalEditor,
	focusNutrient?: Nutrient,
): ModalView {
	const { scope, lunches, edits } = editor;
	const goals = displayedGoals(editor);
	const defaults = edits.all ?? editor.defaults;
	const customGoals = scope === "all" ? null : goalsForDate(editor, scope);
	const defaultOption = selectOption(goalScopeLabel("all"), "all");
	const dateOptions = Object.keys(lunches).map((date) => {
		const customGoals = goalsForDate(editor, date);
		if (!customGoals) return selectOption(goalScopeLabel(date), date);
		const source = customGoals.length ? "Custom goals" : "No goals";
		return selectOption(`${goalScopeLabel(date)} · ${source}`, date);
	});
	const blocks: KnownBlock[] = [
		{
			type: "section",
			text: { type: "mrkdwn", text: "*Editing*" },
			accessory: {
				type: "static_select",
				action_id: "goal_scope",
				options: [defaultOption, ...dateOptions],
				initial_option:
					dateOptions.find((option) => option.value === scope) ?? defaultOption,
			},
		},
	];
	const otherEdits = Object.keys(edits).filter((other) => other !== scope);
	if (otherEdits.length) {
		const labels = otherEdits.map((other) =>
			other === "all" ? "your default goals" : goalScopeLabel(other),
		);
		blocks.push(
			planContext(`Saving will also update ${optionList.format(labels)}.`),
		);
	}
	if (scope === "all") {
		blocks.push(
			goals.length
				? planContext(
						"These goals apply to every lunch unless you change them for a date.",
					)
				: richTextBlock([boldText("Choose a goal for every lunch.")]),
		);
	} else {
		const date = goalScopeLabel(scope);
		const defaultSummary = defaults.length
			? `Default goals · *${describeGoals(defaults)}*\n`
			: "";
		const explanation = goals.length
			? `Changes here apply only to ${date}.`
			: customGoals
				? `Default goals won’t apply to ${date}.`
				: `Any default goals you set will apply to ${date}.`;
		blocks.push({
			type: "section",
			text: { type: "mrkdwn", text: defaultSummary + explanation },
		});
	}
	if (goals.length > 1)
		blocks.push({
			type: "section",
			text: plainText(
				"Put your most important goal first. If several lunches meet that goal about equally well, fuelr uses your next goal to narrow the lunch choice. If several lunches still qualify after all your goals have been applied, fuelr picks the best match for your first goal.",
			),
		});
	for (const [index, goal] of goals.entries())
		blocks.push(...goalControls(editor, goal, index, focusNutrient));
	const available = nutrients.filter(
		(nutrient) => !goals.some((goal) => goal.nutrient === nutrient),
	);
	const actions: ActionsBlock = {
		type: "actions",
		elements: [],
	};
	if (!goals.length) {
		for (const nutrient of available)
			actions.elements.push({
				type: "button",
				action_id: `goal_add_${nutrient}`,
				text: plainText(nutrientNames[nutrient]),
			});
	} else if (available.length) {
		actions.elements.push({
			type: "static_select",
			action_id: "goal_add",
			placeholder: plainText("Add another goal"),
			options: available.map((nutrient) =>
				selectOption(nutrientNames[nutrient], nutrient),
			),
		});
	}
	// On a date, “Remove” could mean restoring the usual goals or ignoring them.
	if (scope === "all") {
		if (goals.length === 1 && goals[0])
			actions.elements.push(removeGoalButton(goals[0].nutrient));
	} else if (customGoals) {
		actions.elements.push({
			type: "button",
			action_id: "goal_restore",
			text: plainText(
				defaults.length
					? "Use default goals"
					: customGoals.length
						? "Clear custom goals"
						: "Allow default goals",
			),
		});
	} else {
		actions.elements.push({
			type: "button",
			action_id: "goal_ignore_defaults",
			text: plainText("Ignore goals for this lunch"),
		});
	}
	if (actions.elements.length) blocks.push(actions);
	return {
		type: "modal",
		callback_id: goalEditorId,
		private_metadata: encodeGoalEditor(editor),
		title: plainText("Nutrition goals"),
		submit: plainText("Save goals"),
		close: plainText("Cancel"),
		blocks,
	};
}

export function editGoalsView(linkId: string, plan: LunchPlan, scope = "all") {
	const editor = openGoalEditor(linkId, plan, scope);
	return editor
		? goalEditorView(editor)
		: goalMessage(
				"This lunch is no longer on your plan. Close this dialog and choose Refresh plan on Home.",
			);
}

export function updateGoalsView(
	metadata: string,
	values: Record<string, unknown> | undefined,
	action: string,
	value?: string,
) {
	const editor = changeGoalEditor(metadata, values, action, value);
	if (editor) return goalEditorView(editor);
}

export function goalMessage(
	text: string,
	title = "Nutrition goals",
): ModalView {
	return {
		type: "modal",
		title: plainText(title),
		close: plainText("Close"),
		blocks: [planContext(text)],
	};
}

export function savedGoalsView(
	plan: LunchPlan,
	changes: NutritionGoalChanges,
): ModalView {
	const summaries: string[] = [];
	if (changes.defaults)
		summaries.push(
			changes.defaults.length
				? `Default goals · *${describeGoals(changes.defaults)}*`
				: "*Default goals cleared*",
		);
	for (const [date, { goals, previousGoals }] of changes.byDate) {
		let summary: string;
		if (goals)
			summary = describeGoals(goals) || "No nutrition goals for this lunch";
		else if (plan.defaultNutritionGoals?.length)
			summary = `Using default goals (${describeGoals(plan.defaultNutritionGoals)})`;
		else
			summary = previousGoals?.length
				? "Custom goals cleared"
				: "Any default goals you set will apply";
		summaries.push(`${goalScopeLabel(date)} · *${summary}*`);
	}
	const view: ModalView = {
		type: "modal",
		title: plainText("Goals saved"),
		close: plainText("Close"),
		blocks: [
			{ type: "section", text: { type: "mrkdwn", text: summaries.join("\n") } },
		],
	};
	const updatedDrafts: KnownBlock[] = [];
	const notices: KnownBlock[] = [];
	for (const day of plan.days) {
		const date = day.date.toString();
		const changed = plan.changedDraftDates?.has(date);
		if (!changed && !changes.byDate.has(date)) continue;
		const label = formatDeliveryDate(day.date);
		if (day.status === "draft") {
			if (!changed) continue;
			const { lines, totalPence } = priceLunch(day.items);
			const items = lines.map((item) =>
				formatItemDescription(
					item.quantity === 1 ? item.name : `${item.quantity} × ${item.name}`,
					item.options,
				),
			);
			const nutrition = draftGoalSummary(day);
			updatedDrafts.push(
				richTextBlock([
					boldText(`${label} · ${formatPrice(totalPence)}`),
					...(nutrition
						? [{ type: "text" as const, text: ` · ${nutrition}` }]
						: []),
					{ type: "text", text: `\n${items.join("\n")}` },
				]),
			);
		} else if (day.status === "ordered") {
			notices.push(
				planContext(`Your order on Feedr for ${label} stays the same.`),
			);
		} else if (day.status === "waiting-for-menu") {
			notices.push(
				planContext(`Feedr hasn’t published the menu for ${label} yet.`),
			);
		} else if (changed) {
			notices.push(
				planContext(
					`There’s no longer a draft order for ${label}. Check Home for details.`,
				),
			);
		}
	}
	if (updatedDrafts.length) {
		view.blocks.push(
			{ type: "divider" },
			richTextBlock([boldText("Updated draft orders")]),
			...updatedDrafts,
		);
	} else if (!notices.length && !plan.hasFailedChecks) {
		view.blocks.push(richTextBlock([boldText("No draft orders changed.")]));
	}
	view.blocks.push(...notices);
	if (plan.hasFailedChecks)
		view.blocks.push(
			planContext(
				"fuelr couldn’t check every lunch. Choose Try again on Home.",
			),
		);
	return view;
}
