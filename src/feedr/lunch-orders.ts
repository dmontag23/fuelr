import { z } from "zod";
import type {
	LunchOrderHistory,
	OrderCheckProblem,
	OrderedItem,
} from "#src/lunch/orders.ts";
import { vendorFoodLabels } from "./food-labels.ts";
import {
	feedrDateTime,
	type feedrLunchCalendar,
	poundsToPence,
} from "./lunch-calendar.ts";
import {
	feedrNutrition,
	nutritionOptionGroup,
	optionNutritionContribution,
	readNutritionPerServing,
} from "./nutrition.ts";

const requiredText = z.string().trim().min(1);
const feedrItemId = z.int().positive();
const orderFood = vendorFoodLabels.extend(feedrNutrition.shape);

const orderedItem = z.object({
	id: feedrItemId,
	name: requiredText,
	qty: z.int().positive(),
	price: z.number().nonnegative().nullish().catch(undefined),
	accountLocation: z.object({ id: requiredText }).nullish().catch(undefined),
	vendor: z
		.object({ id: requiredText, companyName: requiredText })
		.nullish()
		.catch(undefined),
	ccSupplierOrder: z
		.object({
			arrivalTime: feedrDateTime,
			arrivalTimeEnd: feedrDateTime,
		})
		.nullish()
		.catch(undefined),
	liveMenuItem: z
		.object({
			coreLiveItem: orderFood
				.extend({
					_id: requiredText,
					options: z.array(nutritionOptionGroup).nullish().catch(undefined),
				})
				.nullish(),
		})
		.nullish()
		.catch(undefined),
	options: z.object({
		items: z.array(
			z.object({
				id: feedrItemId,
				name: requiredText,
				qty: z.int().positive(),
				unitPrice: z.number().nonnegative().nullish().catch(undefined),
				liveMenuItem: orderFood
					.extend({ _id: requiredText.nullish().catch(undefined) })
					.nullish()
					.catch(undefined),
			}),
		),
	}),
});

export const feedrOrderPage = z.object({
	pageInfo: z.object({
		offset: z.int().nonnegative(),
		count: z.int().nonnegative(),
		hasMore: z.boolean(),
	}),
	orders: z.array(
		z.object({
			date: feedrDateTime,
			meal: requiredText,
			items: z.array(orderedItem).min(1).optional().catch(undefined),
		}),
	),
});

type FeedrOrder = z.output<typeof feedrOrderPage>["orders"][number];
type FeedrOrderItem = z.output<typeof orderedItem>;
type FeedrCalendar = z.output<typeof feedrLunchCalendar>;

function readOrderedChoices(item: FeedrOrderItem): OrderedItem["options"] {
	const groups = item.liveMenuItem?.coreLiveItem?.options;
	return item.options.items.map(
		({ id, name, qty, unitPrice, liveMenuItem }) => {
			const matches = groups?.filter((group) =>
				group.items.some((choice) => choice.item._id === liveMenuItem?._id),
			);
			const group = matches?.length === 1 ? matches[0] : undefined;
			const pricePence = poundsToPence(unitPrice);
			return {
				id,
				name,
				quantity: qty,
				costPence: pricePence === undefined ? undefined : pricePence * qty,
				allergens: liveMenuItem?.allergens,
				dietaries: liveMenuItem?.dietaries,
				nutritionPerServing: readNutritionPerServing(liveMenuItem),
				nutritionContribution:
					group && liveMenuItem?._id
						? optionNutritionContribution(group, liveMenuItem._id)
						: undefined,
			};
		},
	);
}

function orderedDelivery(
	supplierOrder: FeedrOrderItem["ccSupplierOrder"],
	date: Temporal.PlainDate,
	timeZone: string,
) {
	if (!supplierOrder) return;
	const start = supplierOrder.arrivalTime.toZonedDateTimeISO(timeZone);
	const end = supplierOrder.arrivalTimeEnd.toZonedDateTimeISO(timeZone);
	if (
		!start.toPlainDate().equals(date) ||
		!end.toPlainDate().equals(date) ||
		Temporal.ZonedDateTime.compare(end, start) <= 0
	)
		return;
	return {
		start: start.toPlainTime().toString(),
		end: end.toPlainTime().toString(),
	};
}

function isSoldOutForDelivery(
	item: FeedrOrderItem,
	lunch: FeedrCalendar[number]["lunch"],
) {
	const delivery = item.ccSupplierOrder;
	const vendorId = item.vendor?.id;
	const menuItemId = item.liveMenuItem?.coreLiveItem?._id;
	if (!delivery || !vendorId || !menuItemId) return false;
	const slot = lunch?.timeslots?.find(
		(slot) =>
			slot.startTime?.equals(delivery.arrivalTime) &&
			slot.endTime?.equals(delivery.arrivalTimeEnd),
	);
	const menu = slot?.vendorMenus?.find((menu) => menu.vendor?.id === vendorId);
	const matchesItem = (offer: { liveMenuItem: { _id: string } }) =>
		offer.liveMenuItem._id === menuItemId;
	const offer =
		menu?.main?.items.find(matchesItem) ??
		menu?.side?.items.find(matchesItem) ??
		menu?.drink?.items.find(matchesItem);
	// An item missing from a menu can still be part of an accepted order.
	return offer?.quantityRemaining === 0;
}

export function readLunchOrders(
	orders: readonly FeedrOrder[],
	calendar: FeedrCalendar | undefined,
	office: { id: string; timezone: string },
	checkedAt: Date,
	periodEnd: string,
): LunchOrderHistory {
	const timeZone = office.timezone;
	const today = Temporal.Instant.fromEpochMilliseconds(checkedAt.getTime())
		.toZonedDateTimeISO(timeZone)
		.toPlainDate();
	const menuByDate = new Map(
		calendar?.map(({ date, lunch }) => [
			date.toZonedDateTimeISO(timeZone).toPlainDate().toString(),
			lunch,
		]),
	);
	const itemsByDate = new Map<string, OrderedItem[] | OrderCheckProblem>();
	const soldOutOrderItemIds = new Set<number>();
	const seenItemIds = new Set<number>();
	for (const order of orders) {
		if (order.meal !== "lunch") continue;
		const date = order.date.toZonedDateTimeISO(timeZone).toPlainDate();
		if (Temporal.PlainDate.compare(date, today) < 0) continue;
		const dateKey = date.toString();
		const items = itemsByDate.get(dateKey) ?? [];
		if (typeof items === "string") continue;
		if (!order.items) {
			itemsByDate.set(dateKey, "unknown");
			continue;
		}
		if (order.items.some((item) => !item.accountLocation)) {
			itemsByDate.set(dateKey, "office-unknown");
			continue;
		}
		for (const item of order.items) {
			if (item.accountLocation?.id !== office.id) continue;
			// If pages overlap, another order may have moved past the page boundary.
			if (seenItemIds.has(item.id))
				throw new Error("Feedr repeated an order item.");
			seenItemIds.add(item.id);
			const delivery = orderedDelivery(item.ccSupplierOrder, date, timeZone);
			if (delivery && isSoldOutForDelivery(item, menuByDate.get(dateKey)))
				soldOutOrderItemIds.add(item.id);
			const orderedFood = item.liveMenuItem?.coreLiveItem;
			items.push({
				feedrOrderItemId: item.id,
				menuItemId: orderedFood?._id,
				allergens: orderedFood?.allergens,
				dietaries: orderedFood?.dietaries,
				name: item.name,
				quantity: item.qty,
				costPence: poundsToPence(item.price),
				nutritionPerServing: readNutritionPerServing(orderedFood),
				options: readOrderedChoices(item),
				vendor: item.vendor
					? { id: item.vendor.id, name: item.vendor.companyName }
					: undefined,
				delivery,
			});
		}
		if (items.length) itemsByDate.set(dateKey, items);
	}

	for (const [dateKey, lunch] of menuByDate) {
		const items = itemsByDate.get(dateKey);
		if (typeof items === "string") continue;
		// History can contain more orders than the calendar. The reverse could
		// mean history is incomplete, so don't report a cancellation.
		if (
			lunch?.orderedItems?.items.some(
				({ id }) => !items?.some((item) => item.feedrOrderItemId === id),
			)
		) {
			itemsByDate.set(dateKey, "unknown");
		}
	}
	const throughDate = Temporal.Instant.from(periodEnd)
		.toZonedDateTimeISO(timeZone)
		.toPlainDate()
		.subtract({ days: 1 });
	return { throughDate, itemsByDate, soldOutOrderItemIds };
}
