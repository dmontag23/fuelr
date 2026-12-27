import type { LunchAvailability } from "./availability.ts";
import type { LunchOrderDay } from "./orders.ts";

interface PricedItem {
	name: string;
	optionGroup?: string;
	unitPricePence: number;
}

interface LunchItem extends PricedItem {
	quantity: number;
	options?: readonly PricedItem[];
}

type Nutrient = "calories" | "protein" | "carbs" | "fat";

// Numeric targets and totals use kcal for calories and grams for everything else.
interface NutritionGoal {
	nutrient: Nutrient;
	target: number | "maximise" | "minimise";
}

interface NutritionTotal {
	amount: number;
	estimated: boolean;
}

export interface DraftLunch {
	status: "draft";
	date: Temporal.PlainDate;
	feedrMenuDate: Temporal.Instant;
	vendor: string;
	items: readonly LunchItem[];
	deliveryStart: Temporal.PlainTime;
	deliveryEnd: Temporal.PlainTime;
	creditPence: number;
	// The first goal has the highest priority.
	nutritionGoals: readonly NutritionGoal[];
	nutritionTotals: Partial<Record<Nutrient, NutritionTotal>>;
}

export type LunchDay = DraftLunch | LunchOrderDay | LunchAvailability;

export interface LunchPlan {
	account: {
		name: string;
		company: string;
		office: string;
		officeId: string;
	};
	days: readonly LunchDay[];
}

function priceLunchItem(item: LunchItem) {
	const priceSelection = (selection: PricedItem) => ({
		name: selection.name,
		optionGroup: selection.optionGroup,
		quantity: item.quantity,
		costPence: item.quantity * selection.unitPricePence,
	});
	return {
		...priceSelection(item),
		options: (item.options ?? []).map(priceSelection),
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
