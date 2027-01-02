import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type Insertable, sql, type Transaction } from "kysely";
import type { Database } from "#src/database/postgres.ts";
import { isPausedDay } from "./office-days.ts";
import type { LunchOrder, OrderedItem } from "./orders.ts";
import {
	draftCheckIncomplete,
	hasNoSuitableMain,
	isReadyToOrder,
	type LunchDay,
	type LunchItem,
	priceLunch,
	type SavedDraft,
} from "./plan.ts";

export interface LunchUpdateItem {
	name: string;
	quantity: number;
	options: readonly { name: string; quantity: number }[];
}

export type LunchChange =
	| { kind: "draft-ready" }
	| {
			kind: "draft-replaced";
			previousItems: LunchUpdateItem[];
			previousVendor?: string;
	  }
	| { kind: "draft-price-increased"; previousTotalPence: number }
	| { kind: "no-lunch-planned" }
	| { kind: "order-changed"; previousItems: LunchUpdateItem[] }
	| { kind: "order-cancelled" };

export interface PendingLunchUpdate {
	notificationGroupId: string;
	change: LunchChange;
}

// A replacement needs the old food names and portions. Leave profile
// checks, nutritional figures, and delivery details out of the update.
export function lunchUpdateItems(
	items: readonly (LunchItem | OrderedItem)[],
): LunchUpdateItem[] {
	return items.map((item) => ({
		name: item.name,
		quantity: item.quantity,
		options: (item.options ?? []).map((option) => ({
			name: option.name,
			quantity: "quantity" in option ? option.quantity : 1,
		})),
	}));
}

// Feedr can return the same dishes or options in a different order.
// Keep each dish with its own options when comparing two lunches.
function foodSelections(items: readonly LunchUpdateItem[]) {
	return items
		.map(({ name, quantity, options }) =>
			JSON.stringify([
				name,
				quantity,
				options.map((option) => [option.name, option.quantity]).sort(),
			]),
		)
		.sort();
}

export function sameLunchItems(
	previousItems: readonly LunchUpdateItem[],
	currentItems: readonly LunchUpdateItem[],
) {
	return isDeepStrictEqual(
		foodSelections(previousItems),
		foodSelections(currentItems),
	);
}

function lunchChange(
	day: LunchDay,
	previousDraft: SavedDraft | undefined,
	previousOrder: LunchOrder | undefined,
): LunchChange | undefined {
	if (day.status === "draft") {
		if (!previousDraft) return { kind: "draft-ready" };
		const previousItems = lunchUpdateItems(previousDraft.items);
		const changedVendor = previousDraft.vendorId !== day.vendorId;
		if (
			changedVendor ||
			!sameLunchItems(previousItems, lunchUpdateItems(day.items))
		)
			return {
				kind: "draft-replaced",
				previousItems,
				...(changedVendor && { previousVendor: previousDraft.vendor }),
			};
		const previousTotalPence = priceLunch(previousDraft.items).totalPence;
		if (priceLunch(day.items).totalPence > previousTotalPence)
			return { kind: "draft-price-increased", previousTotalPence };
	}
	if (previousDraft && hasNoSuitableMain(day))
		return { kind: "no-lunch-planned" };
	if (previousOrder?.status !== "ordered") return;
	if (day.status === "cancelled") return { kind: "order-cancelled" };
	if (
		day.status === "ordered" &&
		!sameLunchItems(previousOrder.items, day.items)
	)
		return {
			kind: "order-changed",
			previousItems: lunchUpdateItems(previousOrder.items),
		};
}

export function isLunchUpdateCurrent(
	change: LunchChange,
	day: LunchDay,
	now: number,
) {
	switch (change.kind) {
		case "order-changed":
			return day.status === "ordered";
		case "order-cancelled":
			return day.status === "cancelled";
		case "no-lunch-planned":
			return (
				day.status === "scheduled" &&
				hasNoSuitableMain(day) &&
				day.deliveries.some(
					(delivery) =>
						delivery.status === "open" &&
						(!delivery.deadline || delivery.deadline.epochMilliseconds > now),
				)
			);
		case "draft-ready":
		case "draft-replaced":
		case "draft-price-increased":
			return (
				isReadyToOrder(day) &&
				(!day.deadline || day.deadline.epochMilliseconds > now) &&
				(change.kind !== "draft-price-increased" ||
					priceLunch(day.items).totalPence > change.previousTotalPence)
			);
	}
}

interface LunchCheck {
	officeKey: { account_id: string; feedr_office_id: string };
	today: string;
	scheduled: boolean;
	updatesEnabled: boolean;
	savedDrafts: ReadonlyMap<string, SavedDraft>;
	previousOrders: ReadonlyMap<string, LunchOrder>;
}

export async function reconcileLunchUpdates(
	transaction: Transaction<Database>,
	days: LunchDay[],
	{
		officeKey,
		today,
		scheduled,
		updatesEnabled,
		savedDrafts,
		previousOrders,
	}: LunchCheck,
) {
	const pending = await transaction
		.selectFrom("lunch_update")
		.select([
			"feedr_office_id",
			sql<string>`to_char(delivery_date, 'YYYY-MM-DD')`.as("date"),
			"notification_group_id",
			"lunch_change",
		])
		.where("account_id", "=", officeKey.account_id)
		.forUpdate()
		.execute();
	const retainedByDate = new Map(
		pending
			.filter(
				(row) =>
					updatesEnabled &&
					row.feedr_office_id === officeKey.feedr_office_id &&
					row.date >= today,
			)
			.map((row) => [row.date, row]),
	);
	const newUpdates: Insertable<Database["lunch_update"]>[] = [];
	const canAnnounceChanges = scheduled && updatesEnabled;
	const notificationGroupId = randomUUID();
	const now = Date.now();
	for (const day of days) {
		const date = day.date.toString();
		const existing = retainedByDate.get(date);
		if (!existing && !canAnnounceChanges) continue;
		if (isPausedDay(day.schedule)) {
			retainedByDate.delete(date);
			continue;
		}
		// An incomplete check cannot confirm the change or retire it.
		if (draftCheckIncomplete(day)) continue;
		const change = lunchChange(
			day,
			savedDrafts.get(date),
			previousOrders.get(date),
		);
		if (
			!change &&
			existing &&
			isLunchUpdateCurrent(existing.lunch_change, day, now)
		) {
			day.pendingUpdate = {
				notificationGroupId: existing.notification_group_id,
				change: existing.lunch_change,
			};
			continue;
		}
		retainedByDate.delete(date);
		if (
			!canAnnounceChanges ||
			!change ||
			!isLunchUpdateCurrent(change, day, now)
		)
			continue;
		newUpdates.push({
			...officeKey,
			delivery_date: date,
			notification_group_id: notificationGroupId,
			lunch_change: JSON.stringify(change),
		});
		day.pendingUpdate = { notificationGroupId, change };
	}
	const obsolete = pending.filter(
		(row) => retainedByDate.get(row.date) !== row,
	);
	if (obsolete.length)
		await transaction
			.deleteFrom("lunch_update")
			.where("account_id", "=", officeKey.account_id)
			.where((where) =>
				where.or(
					obsolete.map((row) =>
						where.and({
							feedr_office_id: row.feedr_office_id,
							delivery_date: sql<Date>`${row.date}::date`,
						}),
					),
				),
			)
			.execute();
	if (newUpdates.length)
		await transaction.insertInto("lunch_update").values(newUpdates).execute();
}
