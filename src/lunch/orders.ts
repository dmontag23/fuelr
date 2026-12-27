import type { LunchAvailability, LunchDelivery } from "./availability.ts";

// Feedr cancels all portions with the same order item ID together.
export interface OrderedItem {
	feedrOrderItemId: number;
	menuItemId?: string;
	name: string;
	quantity: number;
	costPence?: number;
	options: readonly { id: number; name: string; quantity: number }[];
	vendor?: { id: string; name: string };
	// Local times at the delivery office, stored as ISO times in PostgreSQL.
	delivery?: { start: string; end: string };
}

export type OrderCheckProblem = "unknown" | "office-unknown";

export interface LunchOrderHistory {
	checkedAt: Date;
	throughDate: Temporal.PlainDate;
	itemsByDate: ReadonlyMap<string, readonly OrderedItem[] | OrderCheckProblem>;
	soldOutOrderItemIds: ReadonlySet<number>;
}

interface AcceptedOrder {
	status: "ordered";
	items: readonly OrderedItem[];
}

export type LunchOrder = AcceptedOrder | { status: "cancelled" };

interface OrderCheck {
	checkedAt: Date;
	order: LunchOrder;
}

export type LunchOrderDay = {
	date: Temporal.PlainDate;
	feedrMenuDate?: Temporal.Instant;
	creditPence?: number;
} & (
	| (AcceptedOrder & {
			orderingStatus: LunchDelivery["status"];
			previousItems?: readonly OrderedItem[];
			soldOutOrderItemIds: ReadonlySet<number>;
	  })
	| { status: "cancelled" }
	| {
			status: "order-unknown";
			problem: OrderCheckProblem;
			lastCheck?: OrderCheck;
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

export function reconcileLunchOrders(
	calendar: readonly LunchAvailability[] | undefined,
	history: LunchOrderHistory | undefined,
	previousChecks: ReadonlyMap<string, OrderCheck>,
	today: string,
) {
	// An order placed on the website can be missing from the calendar.
	const availabilityByDate = new Map(
		calendar?.map((day) => [day.date.toString(), day]),
	);
	const dates = new Set([
		...availabilityByDate.keys(),
		...previousChecks.keys(),
		...(history?.itemsByDate.keys() ?? []),
	]);
	const days: (LunchAvailability | LunchOrderDay)[] = [];
	const verifiedOrders = new Map<string, OrderCheck>();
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
		const lastCheck = previousChecks.get(date);
		const items = history?.itemsByDate.get(date);
		if (
			!history ||
			typeof items === "string" ||
			date > history.throughDate.toString() ||
			(lastCheck && lastCheck.checkedAt > history.checkedAt)
		) {
			days.push({
				...day,
				status: "order-unknown",
				problem: typeof items === "string" ? items : "unknown",
				lastCheck,
			});
			continue;
		}
		if (items) {
			const order: AcceptedOrder = { status: "ordered", items };
			verifiedOrders.set(date, { order, checkedAt: history.checkedAt });
			days.push({
				...day,
				...order,
				orderingStatus: orderedDeliveryStatus(availability, items),
				previousItems:
					lastCheck?.order.status === "ordered"
						? lastCheck.order.items
						: undefined,
				soldOutOrderItemIds: history.soldOutOrderItemIds,
			});
		} else if (lastCheck) {
			// Only a complete history can confirm a cancellation. Keep the day
			// paused until the user asks for a draft or orders on Feedr again.
			verifiedOrders.set(date, {
				order: { status: "cancelled" },
				checkedAt: history.checkedAt,
			});
			days.push({ ...day, status: "cancelled" });
		} else if (availability) {
			days.push(availability);
		}
	}
	return { days, verifiedOrders };
}

export function orderTotalPence(items: readonly OrderedItem[]) {
	let total = 0;
	for (const item of items) {
		if (item.costPence === undefined) return;
		// Feedr's price already includes all portions and options in this group.
		total += item.costPence;
	}
	return total;
}
