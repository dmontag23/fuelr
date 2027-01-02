import { z } from "zod";
import type { LunchAvailability } from "./availability.ts";
import type { PendingLunchUpdate } from "./lunch-updates.ts";
import {
	nutrients,
	nutritionFigures,
	optionContribution,
} from "./nutrition.ts";
import type { LunchSchedule } from "./office-days.ts";
import type { LunchOrderDay, OrderedFoodWarning } from "./orders.ts";
import type { CheckoutProblem, ReviewedLunch } from "./reviewed-lunch.ts";
import type {
	FeedrPurchaseEvidence,
	PurchaseStatus,
} from "./submit-purchase.ts";

const pricedItem = z.object({
	// Receipts identify the food itself, even when checkout uses an option ID.
	feedrItemId: z.string().min(1),
	name: z.string().min(1),
	optionGroup: z.string().min(1).optional(),
	unitPricePence: z.int().nonnegative(),
	nutritionPerServing: nutritionFigures.optional(),
});

const lunchOption = pricedItem.extend({
	feedrGroupId: z.string().min(1),
	feedrOptionId: z.string().min(1),
	nutritionContribution: optionContribution.optional(),
});

const lunchItem = pricedItem.extend({
	feedrOfferId: z.string().min(1),
	quantity: z.int().positive(),
	options: z.array(lunchOption).readonly().optional(),
});

export const savedDraftSchema = z.object({
	vendorId: z.string().min(1),
	vendor: z.string().min(1),
	deliveryStart: z.iso.time(),
	deliveryEnd: z.iso.time().optional(),
	items: z.array(lunchItem).min(1).readonly(),
	creditPence: z.int().nonnegative(),
});

export type SavedDraft = z.output<typeof savedDraftSchema>;
export type LunchItem = z.output<typeof lunchItem>;
export type LunchOption = z.output<typeof lunchOption>;

// Feedr can correct a nutrition figure while a review is open. The food,
// delivery, and price still have to match what the user confirmed.
export function orderSelection(draft: SavedDraft) {
	return {
		...draft,
		items: draft.items.map(({ nutritionPerServing, options, ...item }) => ({
			...item,
			options: options?.map(
				({ nutritionPerServing, nutritionContribution, ...option }) => option,
			),
		})),
	};
}

export const nutritionGoal = z.object({
	nutrient: z.enum(nutrients),
	target: z.union([
		z.number().nonnegative(),
		z.literal(["maximise", "minimise"]),
	]),
});

export const nutritionGoalsSchema = z
	.array(nutritionGoal)
	.max(nutrients.length)
	.refine(
		(goals) =>
			new Set(goals.map((goal) => goal.nutrient)).size === goals.length,
	)
	.readonly();

export type NutritionGoal = z.output<typeof nutritionGoal>;

export interface DailyGoalChange {
	// null follows the default goals. An empty list ignores them for this date.
	previousGoals: readonly NutritionGoal[] | null;
	goals: readonly NutritionGoal[] | null;
}

export interface NutritionGoalChanges {
	officeId: string;
	previousDefaults: readonly NutritionGoal[];
	defaults?: readonly NutritionGoal[];
	byDate: ReadonlyMap<string, DailyGoalChange>;
}

export interface DraftLunch {
	status: "draft";
	checkoutProblem?: CheckoutProblem;
	date: Temporal.PlainDate;
	feedrMenuDate: Temporal.Instant;
	vendorId: string;
	vendor: string;
	items: readonly LunchItem[];
	deliveryStart: Temporal.PlainTime;
	deliveryEnd?: Temporal.PlainTime;
	deadline?: Temporal.ZonedDateTime;
	creditPence: number;
	// The first goal has the highest priority.
	nutritionGoals: readonly NutritionGoal[];
}

export function draftSnapshot(draft: DraftLunch): SavedDraft {
	return {
		vendorId: draft.vendorId,
		vendor: draft.vendor,
		deliveryStart: draft.deliveryStart.toString(),
		deliveryEnd: draft.deliveryEnd?.toString(),
		items: draft.items,
		creditPence: draft.creditPence,
	};
}

export interface PurchaseDay {
	status: "purchase";
	date: Temporal.PlainDate;
	feedrMenuDate?: Temporal.Instant;
	purchaseStatus: Exclude<PurchaseStatus, "not-sent" | "refused">;
	review: ReviewedLunch;
	evidence: FeedrPurchaseEvidence | null;
	foodWarnings: readonly OrderedFoodWarning[];
}

export type LunchDay = (
	| DraftLunch
	| LunchOrderDay
	| LunchAvailability
	| PurchaseDay
) & {
	// Only dates that can still be planned or skipped have a schedule here.
	schedule?: LunchSchedule;
	nutritionGoals?: readonly NutritionGoal[];
	hasOwnGoals?: boolean;
	previousAttempt?: "not-sent" | "refused";
	partialMenu?: { loadedVendorNames: readonly string[] };
	pendingUpdate?: PendingLunchUpdate;
};

export interface LunchPlan {
	account: {
		name: string;
		company: string;
		office: string;
		officeId: string;
	};
	days: readonly LunchDay[];
	defaultNutritionGoals?: readonly NutritionGoal[];
	changedDraftDates?: ReadonlySet<string>;
	hasFailedChecks?: boolean;
	estimatesUnavailable?: boolean;
}

export function draftCheckIncomplete(day: LunchDay) {
	if (day.status === "order-unknown" || day.status === "unknown") return true;
	if (day.status !== "scheduled") return false;
	return (
		(day.noDraftReason && "unchecked" in day.noDraftReason) ||
		day.deliveries.some((delivery) => delivery.status === "unknown")
	);
}

export function hasNoSuitableMain(day: LunchDay) {
	return (
		day.status === "scheduled" &&
		day.noDraftReason !== undefined &&
		"excludedMains" in day.noDraftReason
	);
}

export function orderingEnded(day: LunchDay) {
	return (
		day.status === "scheduled" &&
		day.deliveries.every((delivery) => delivery.status === "ended")
	);
}

export function isReadyToOrder(day: LunchDay): day is DraftLunch {
	return (
		day.status === "draft" &&
		!day.checkoutProblem &&
		priceLunch(day.items).totalPence <= day.creditPence
	);
}

function priceLunchItem(item: LunchItem) {
	const priceSelection = (selection: z.output<typeof pricedItem>) => ({
		name: selection.name,
		optionGroup: selection.optionGroup,
		quantity: item.quantity,
		costPence: item.quantity * selection.unitPricePence,
		nutritionPerServing: selection.nutritionPerServing,
	});
	return {
		...priceSelection(item),
		options: (item.options ?? []).map((option) => ({
			...priceSelection(option),
			nutritionContribution: option.nutritionContribution,
		})),
	};
}

export type PricedLunchItem = ReturnType<typeof priceLunchItem>;

export function priceLunch(items: readonly LunchItem[]) {
	const lines = items.map(priceLunchItem);
	const totalPence = lines
		.flatMap((line) => [line, ...line.options])
		.reduce((sum, line) => sum + line.costPence, 0);
	return { lines, totalPence };
}
