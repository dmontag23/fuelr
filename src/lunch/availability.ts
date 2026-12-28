import type { MenuItem } from "./menu.ts";
import type {
	FoodConflict,
	MissingProfileSettings,
	RequiredChoiceShortage,
} from "./restrictions.ts";

export type MainExclusion =
	| { reason: "sold-out" }
	| { reason: "food-labels"; conflicts: readonly FoodConflict[] }
	| RequiredChoiceShortage
	| { reason: "over-credit"; pricePence: number };

export type DraftCheckProblem =
	| "delivery"
	| "menu"
	| "stock"
	| "options"
	| "price"
	| "credit"
	| MissingProfileSettings;

export type LunchAvailability = {
	date: Temporal.PlainDate;
	creditPence?: number;
} & (
	| {
			status:
				| "no-service"
				| "waiting-for-menu"
				| "waiting-for-time"
				| "unknown";
	  }
	| {
			status: "scheduled";
			deliveries: readonly LunchDelivery[];
			feedrMenuDate: Temporal.Instant;
			noDraftReason?:
				| { unchecked: DraftCheckProblem }
				| { excludedMains: readonly MainExclusion[] };
	  }
);

export interface LunchDelivery {
	start: Temporal.PlainTime;
	end?: Temporal.PlainTime;
	deadline?: Temporal.ZonedDateTime;
	vendors: readonly {
		id?: string;
		name?: string;
		mains?: readonly MenuItem[];
		sides?: readonly MenuItem[];
		drinks?: readonly MenuItem[];
	}[];
	status: "open" | "empty-menu" | "not-accepting-orders" | "ended" | "unknown";
}

export function orderingStatus(
	now: Temporal.Instant,
	delivery: {
		deadline?: Temporal.ZonedDateTime;
		ordersAreOpen?: boolean;
		hasMenuItems?: boolean;
	},
): LunchDelivery["status"] {
	const { deadline, ordersAreOpen, hasMenuItems } = delivery;
	if (deadline && Temporal.Instant.compare(now, deadline.toInstant()) >= 0)
		return "ended";
	if (hasMenuItems === false) return "empty-menu";
	// Feedr can stop accepting orders before the deadline.
	if (ordersAreOpen === false) return "not-accepting-orders";
	if (ordersAreOpen && hasMenuItems) return "open";
	return "unknown";
}
