import type { LunchAvailability, LunchDelivery } from "./availability.ts";
import {
	lunchNutrition,
	type NutritionFigures,
	nutrients,
	type OptionContribution,
} from "./nutrition.ts";
import {
	type FeedrProfile,
	type FoodConflict,
	type FoodLabels,
	foodConflicts,
} from "./restrictions.ts";
import type { ReviewedLunch } from "./reviewed-lunch.ts";
import type { FeedrPurchaseEvidence } from "./submit-purchase.ts";

// Feedr cancels all portions with the same order item ID together.
export interface OrderedItem extends FoodLabels {
	feedrOrderItemId: number;
	menuItemId?: string;
	name: string;
	quantity: number;
	costPence?: number;
	nutritionPerServing?: NutritionFigures;
	options: readonly (FoodLabels & {
		id: number;
		name: string;
		quantity: number;
		costPence?: number;
		nutritionPerServing?: NutritionFigures;
		nutritionContribution?: OptionContribution;
	})[];
	vendor?: { id: string; name: string };
	// Local times at the delivery office, stored as ISO times in PostgreSQL.
	delivery?: { start: string; end: string };
}

// A receipt connects each reviewed dish and option to its permanent order
// line, even if the vendor removes it before it appears in order history.
export function receiptItems(
	review: ReviewedLunch,
	receipt: NonNullable<FeedrPurchaseEvidence["receipt"]>,
): OrderedItem[] {
	const items: OrderedItem[] = [];
	for (const line of receipt.acceptedItems) {
		const dish = review.draft.items[line.reviewItemIndex];
		if (!dish) return [];
		const options: OrderedItem["options"][number][] = [];
		for (const [index, choice] of line.options.entries()) {
			const option = dish.options?.[index];
			if (!option) return [];
			options.push({
				id: choice.feedrOrderOptionId,
				name: option.name,
				quantity: line.quantity,
				costPence:
					choice.unitPricePence === undefined
						? undefined
						: line.quantity * choice.unitPricePence,
				nutritionPerServing: option.nutritionPerServing,
				nutritionContribution: option.nutritionContribution,
			});
		}
		items.push({
			feedrOrderItemId: line.feedrOrderItemId,
			menuItemId: dish.feedrItemId,
			name: dish.name,
			quantity: line.quantity,
			costPence: line.costPence,
			nutritionPerServing: dish.nutritionPerServing,
			options,
		});
	}
	return items;
}

export type OrderCheckProblem = "unknown" | "office-unknown";

export interface LunchOrderHistory {
	throughDate: Temporal.PlainDate;
	itemsByDate: ReadonlyMap<string, readonly OrderedItem[] | OrderCheckProblem>;
	soldOutOrderItemIds: ReadonlySet<number>;
}

interface AcceptedOrder {
	status: "ordered";
	items: readonly OrderedItem[];
}

export type LunchOrder = AcceptedOrder | { status: "cancelled" };

export interface OrderedFoodWarning {
	foodName: string;
	conflict: FoodConflict;
}

function checkOrderedFood(
	items: readonly OrderedItem[],
	profile: FeedrProfile,
): OrderedFoodWarning[] {
	return items.flatMap((item) =>
		[item, ...item.options].flatMap((food) =>
			foodConflicts(food, profile).map((conflict) => ({
				foodName: food.name,
				conflict,
			})),
		),
	);
}

export type LunchOrderDay = {
	date: Temporal.PlainDate;
	feedrMenuDate?: Temporal.Instant;
	creditPence?: number;
} & (
	| (AcceptedOrder & {
			foodWarnings: readonly OrderedFoodWarning[];
			orderingStatus: LunchDelivery["status"];
			previousItems?: readonly OrderedItem[];
			soldOutOrderItemIds: ReadonlySet<number>;
	  })
	| { status: "cancelled" }
	| {
			status: "order-unknown";
			foodWarnings: readonly OrderedFoodWarning[];
			problem: OrderCheckProblem;
	  }
);

function orderedDeliveryStatus(
	availability: LunchAvailability | undefined,
	items: readonly OrderedItem[],
): LunchDelivery["status"] {
	if (availability?.status !== "scheduled") return "unknown";
	const vendorId = items[0]?.vendor?.id;
	const delivery = availability.deliveries.find(
		({ start, end, vendors }) =>
			vendors.some((vendor) => vendor.id === vendorId) &&
			items.every(
				(item) =>
					item.vendor?.id === vendorId &&
					item.delivery?.start === start.toString() &&
					item.delivery.end === end?.toString(),
			),
	);
	return delivery?.status ?? "unknown";
}

// A vendor may remove a dish after checkout. A new estimate must never
// replace a figure Feedr published for the same order.
function orderNutrition(
	current: NutritionFigures | undefined,
	previous: NutritionFigures | undefined,
	keepEstimates: boolean,
) {
	if (!previous) return current;
	const figures: NutritionFigures = {};
	for (const nutrient of nutrients) {
		const latest = current?.[nutrient];
		const saved = previous[nutrient];
		const figure = latest && !latest.estimated ? latest : (saved ?? latest);
		if (figure && (keepEstimates || !figure.estimated))
			figures[nutrient] = figure;
	}
	return Object.keys(figures).length ? figures : undefined;
}

// Keep only the missing figures for the same order line, never its old food labels.
function keepKnownNutrition(
	item: OrderedItem,
	previousItems: readonly OrderedItem[] | undefined,
	keepEstimates: boolean,
): OrderedItem {
	const previous = previousItems?.find(
		(candidate) =>
			candidate.feedrOrderItemId === item.feedrOrderItemId &&
			candidate.name === item.name &&
			(!candidate.menuItemId ||
				!item.menuItemId ||
				candidate.menuItemId === item.menuItemId),
	);
	if (!previous) return item;
	return {
		...item,
		nutritionPerServing: orderNutrition(
			item.nutritionPerServing,
			previous.nutritionPerServing,
			keepEstimates,
		),
		options: item.options.map((option) => {
			const oldChoice = previous.options.find(
				({ id, name }) => id === option.id && name === option.name,
			);
			if (!oldChoice) return option;
			return {
				...option,
				nutritionPerServing: orderNutrition(
					option.nutritionPerServing,
					oldChoice.nutritionPerServing,
					keepEstimates,
				),
				nutritionContribution:
					option.nutritionContribution ?? oldChoice.nutritionContribution,
			};
		}),
	};
}

export function reconcileLunchOrders(
	calendar: readonly LunchAvailability[] | undefined,
	history: LunchOrderHistory | undefined,
	previousOrders: ReadonlyMap<string, LunchOrder>,
	today: string,
	profile: FeedrProfile,
	receiptItemsByDate?: ReadonlyMap<string, readonly OrderedItem[]>,
	keepEstimates = true,
) {
	// An order placed on the website can be missing from the calendar.
	const availabilityByDate = new Map(
		calendar?.map((day) => [day.date.toString(), day]),
	);
	const dates = new Set([
		...availabilityByDate.keys(),
		...previousOrders.keys(),
		...(history?.itemsByDate.keys() ?? []),
	]);
	const days: (LunchAvailability | LunchOrderDay)[] = [];
	const verifiedOrders = new Map<string, LunchOrder>();
	for (const date of [...dates].sort()) {
		if (date < today) continue;
		const availability = availabilityByDate.get(date);
		const day = {
			date: Temporal.PlainDate.from(date),
			creditPence: availability?.creditPence,
			feedrMenuDate:
				availability?.status === "scheduled"
					? availability.feedrMenuDate
					: undefined,
		};
		const previousOrder = previousOrders.get(date);
		const items = history?.itemsByDate.get(date);
		if (
			!history ||
			typeof items === "string" ||
			date > history.throughDate.toString()
		) {
			days.push({
				...day,
				status: "order-unknown",
				problem: typeof items === "string" ? items : "unknown",
				foodWarnings:
					previousOrder?.status === "ordered"
						? checkOrderedFood(previousOrder.items, profile)
						: [],
			});
			continue;
		}
		if (items) {
			const previousItems =
				previousOrder?.status === "ordered" ? previousOrder.items : undefined;
			const order: AcceptedOrder = {
				status: "ordered",
				items: items.map((item) =>
					keepKnownNutrition(
						item,
						previousItems ?? receiptItemsByDate?.get(date),
						keepEstimates,
					),
				),
			};
			verifiedOrders.set(date, order);
			days.push({
				...day,
				...order,
				foodWarnings: checkOrderedFood(items, profile),
				orderingStatus: orderedDeliveryStatus(availability, items),
				previousItems,
				soldOutOrderItemIds: history.soldOutOrderItemIds,
			});
		} else if (previousOrder) {
			// Only a complete history can confirm a cancellation. Keep the day
			// paused until the user asks for a draft or orders on Feedr again.
			verifiedOrders.set(date, { status: "cancelled" });
			days.push({ ...day, status: "cancelled" });
		} else if (availability) {
			days.push(availability);
		}
	}
	return { days, verifiedOrders };
}

export function orderTotalPence(
	items: readonly Pick<OrderedItem, "costPence">[],
) {
	let total = 0;
	for (const item of items) {
		if (item.costPence === undefined) return;
		// Feedr's price already includes all portions and options in this group.
		total += item.costPence;
	}
	return total;
}

export function orderedLunchNutrition(items: readonly OrderedItem[]) {
	return lunchNutrition(
		items.map((item) => {
			// Feedr charges for the dish and its options together. Only split the
			// price when the receipt accounts for all of the option charges.
			const optionsPence = orderTotalPence(item.options);
			const basePence =
				item.costPence !== undefined &&
				optionsPence !== undefined &&
				item.costPence >= optionsPence
					? item.costPence - optionsPence
					: undefined;
			return { ...item, costPence: basePence };
		}),
	);
}
