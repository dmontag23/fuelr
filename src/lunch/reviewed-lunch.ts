import { z } from "zod";
import type { VerifiedFeedrUser } from "#src/accounts/account-access.ts";
import type { MenuChoice, MenuItem } from "./menu.ts";
import { type LunchItem, priceLunch, savedDraftSchema } from "./plan.ts";
import {
	type FeedrProfile,
	foodConflicts,
	missingProfileSettings,
} from "./restrictions.ts";

export const reviewedLunchSchema = z.object({
	office: z.string().min(1),
	feedrMenuDate: z.iso.datetime(),
	draft: savedDraftSchema,
});

export type ReviewedLunch = z.output<typeof reviewedLunchSchema>;

function checkSelectedFood(
	selected: Pick<LunchItem, "feedrItemId" | "name" | "unitPricePence">,
	current: MenuChoice,
	profile: FeedrProfile,
) {
	if (current.stock === "unknown") return "unavailable";
	if (
		current.feedrItemId !== selected.feedrItemId ||
		current.name !== selected.name ||
		current.stock === "sold-out" ||
		foodConflicts(current, profile).length
	)
		return "review-changed";
	if (current.pricePence === undefined) return "price-unavailable";
	if (current.pricePence !== selected.unitPricePence) return "price-changed";
}

function checkReviewedOptions(
	item: LunchItem,
	offer: MenuItem,
	profile: FeedrProfile,
) {
	if (!offer.options) return "unavailable";
	const options = item.options ?? [];
	for (const group of offer.options) {
		const selected = options.filter(
			(option) => option.feedrGroupId === group.id,
		);
		if (
			selected.length < group.minimum ||
			(group.maximum !== undefined && selected.length > group.maximum) ||
			new Set(selected.map((option) => option.feedrOptionId)).size !==
				selected.length
		)
			return "review-changed";
	}
	for (const option of options) {
		const group = offer.options.find(
			(group) => group.id === option.feedrGroupId,
		);
		const choice = group?.choices.find(
			(choice) => choice.id === option.feedrOptionId,
		);
		if (!choice) return "review-changed";
		const problem = checkSelectedFood(option, choice, profile);
		if (problem) return problem;
	}
}

// Replanning here could substitute a different main or a cheaper option
// that the user never reviewed.
export function checkReviewedLunch(
	review: ReviewedLunch,
	officeId: string,
	deliveryDate: string,
	user: VerifiedFeedrUser,
) {
	const { draft, office, feedrMenuDate } = review;
	if (user.officeId !== officeId || user.office !== office)
		return "review-changed";
	const history = user.lunchOrders;
	if (!history || deliveryDate > history.throughDate.toString())
		return "unavailable";
	const ordered = history.itemsByDate.get(deliveryDate);
	if (typeof ordered === "string") return "unavailable";
	if (ordered) return "already-ordered";
	if (missingProfileSettings(user.profile)) return "unavailable";

	const dates = user.lunchCalendar?.filter(
		(day) => day.date.toString() === deliveryDate,
	);
	const day = dates?.[0];
	if (dates?.length !== 1 || day?.status !== "scheduled") return "unavailable";
	if (day.feedrMenuDate.toString() !== feedrMenuDate) return "review-changed";
	const deliveries = day.deliveries.filter(
		(delivery) =>
			delivery.start.toString() === draft.deliveryStart &&
			delivery.end?.toString() === draft.deliveryEnd,
	);
	const delivery = deliveries[0];
	if (deliveries.length !== 1 || !delivery) return "review-changed";
	if (delivery.status === "unknown") return "unavailable";
	if (
		delivery.status !== "open" ||
		(delivery.deadline && delivery.deadline.epochMilliseconds <= Date.now())
	)
		return "ordering-closed";

	const vendors = delivery.vendors.filter(
		(vendor) => vendor.id === draft.vendorId,
	);
	const vendor = vendors[0];
	if (vendors.length !== 1 || vendor?.name !== draft.vendor)
		return "review-changed";
	if (!vendor.mains) return "unavailable";
	const purchaseItems = [];
	const portionsByItem = new Map<string, { quantity: number; limit: number }>();
	for (const item of draft.items) {
		const offer = vendor.mains.find((main) => main.id === item.feedrOfferId);
		if (!offer) return "review-changed";
		const problem =
			checkSelectedFood(item, offer, user.profile) ??
			checkReviewedOptions(item, offer, user.profile);
		if (problem) return problem;

		if (offer.quantityRemaining === undefined) return "unavailable";
		// A bowl with Rice and a bowl with Greens count towards the same limit.
		const previous = portionsByItem.get(offer.feedrItemId);
		const quantity = (previous?.quantity ?? 0) + item.quantity;
		const limit = Math.min(
			offer.quantityRemaining,
			offer.orderLimit ?? Infinity,
			previous?.limit ?? Infinity,
		);
		if (quantity > limit) return "review-changed";
		portionsByItem.set(offer.feedrItemId, { quantity, limit });
		purchaseItems.push({
			...item,
			feedrVariationId: offer.feedrVariationId,
			feedrSubmenuId: offer.feedrSubmenuId,
			feedrVendorLocationId: offer.feedrVendorLocationId,
		});
	}
	if (day.creditPence === undefined) return "credit-unavailable";
	if (priceLunch(draft.items).totalPence > day.creditPence)
		return "insufficient-credit";
	if (day.creditPence !== draft.creditPence) return "review-changed";
	return {
		review,
		officeId,
		deliveryStart: day.date
			.toZonedDateTime({
				timeZone: user.timeZone,
				plainTime: delivery.start,
			})
			.toInstant(),
		items: purchaseItems,
	};
}

export type CheckedPurchase = Exclude<
	ReturnType<typeof checkReviewedLunch>,
	string
>;
