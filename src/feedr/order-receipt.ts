import { z } from "zod";
import { type LunchItem, priceLunch } from "#src/lunch/plan.ts";
import type { ReviewedLunch } from "#src/lunch/reviewed-lunch.ts";
import { feedrDateTime, poundsToPence } from "./lunch-calendar.ts";

const requiredText = z.string().trim().min(1);
const receiptPrice = z
	.number()
	.nonnegative()
	.nullish()
	.catch(undefined)
	.transform(poundsToPence);
const receiptOption = z.object({
	id: z.int().positive(),
	name: requiredText,
	qty: z.int().positive(),
	unitPrice: receiptPrice,
	liveMenuItem: z.object({ _id: requiredText }),
});
const receiptItem = z.object({
	id: z.int().positive(),
	name: requiredText,
	qty: z.int().positive(),
	price: receiptPrice,
	accountLocation: z.object({ id: requiredText }),
	liveMenuItem: z.object({ coreLiveItem: z.object({ _id: requiredText }) }),
	options: z.object({ items: z.array(receiptOption) }),
});

const receiptTime = z.iso
	.time()
	.transform((time) => Temporal.PlainTime.from(time).toString());
const feedrReceipt = z.object({
	reference: requiredText,
	date: feedrDateTime,
	meal: z.literal("lunch"),
	timeSlot: z.object({ start: receiptTime, end: receiptTime.nullable() }),
	currency: z.literal("GBP"),
	subtotal: receiptPrice,
	subsidyCreditsUsed: receiptPrice,
	personalCreditsUsed: receiptPrice,
	total: receiptPrice,
	itemsByVendor: z.array(
		z.object({
			vendor: z.object({ id: requiredText }),
			// One incomplete line must not hide a second item Feedr did confirm.
			items: z.array(receiptItem.nullable().catch(null)),
		}),
	),
});

export type FeedrReceiptData = z.input<typeof feedrReceipt>;

type ReceiptItem = z.output<typeof receiptItem>;

function matchReceiptOptions(item: LunchItem, receiptLine: ReceiptItem) {
	const choices = item.options ?? [];
	const unmatchedOptions = [...receiptLine.options.items];
	if (choices.length !== unmatchedOptions.length) return;
	const matchedOptions = [];
	for (const choice of choices) {
		const optionIndex = unmatchedOptions.findIndex(
			(option) =>
				option.liveMenuItem._id === choice.feedrItemId &&
				option.name === choice.name,
		);
		const option = unmatchedOptions[optionIndex];
		// Checkout sends each choice once per dish. The receipt counts
		// that choice across all portions on this line.
		if (!option || option.qty !== receiptLine.qty) return;
		unmatchedOptions.splice(optionIndex, 1);
		matchedOptions.push({
			feedrOrderOptionId: option.id,
			unitPricePence: option.unitPrice,
		});
	}
	return matchedOptions;
}

// Feedr can list the bowls in a different order. Their bases distinguish
// a bowl with Rice from one with Greens, even when they cost the same.
function matchReceiptItem(
	line: ReceiptItem,
	reviewItems: readonly LunchItem[],
	remainingPortions: number[],
) {
	for (const [reviewItemIndex, item] of reviewItems.entries()) {
		const portionsLeft = remainingPortions[reviewItemIndex];
		if (
			!portionsLeft ||
			portionsLeft < line.qty ||
			item.feedrItemId !== line.liveMenuItem.coreLiveItem._id ||
			item.name !== line.name
		)
			continue;
		const options = matchReceiptOptions(item, line);
		if (!options) continue;
		remainingPortions[reviewItemIndex] = portionsLeft - line.qty;
		return {
			reviewItemIndex,
			feedrOrderItemId: line.id,
			quantity: line.qty,
			costPence: line.price,
			options,
		};
	}
}

export function checkFeedrReceipt(
	data: unknown,
	transactionId: string,
	officeId: string,
	{ draft, feedrMenuDate }: ReviewedLunch,
) {
	const parsed = feedrReceipt.safeParse(data);
	if (!parsed.success) return;
	const receipt = parsed.data;
	if (
		receipt.reference !== transactionId ||
		!receipt.date.equals(feedrMenuDate) ||
		receipt.timeSlot.start !== draft.deliveryStart ||
		(receipt.timeSlot.end ?? undefined) !== draft.deliveryEnd
	)
		return;

	const remainingPortions = draft.items.map((item) => item.quantity);
	const acceptedItems = [];
	const seenOrderItemIds = new Set<number>();
	let receiptItemCount = 0;
	for (const { vendor, items } of receipt.itemsByVendor) {
		receiptItemCount += items.length;
		if (vendor.id !== draft.vendorId) continue;
		for (const line of items) {
			if (
				!line ||
				line.accountLocation.id !== officeId ||
				seenOrderItemIds.has(line.id)
			)
				continue;
			seenOrderItemIds.add(line.id);
			const acceptedItem = matchReceiptItem(
				line,
				draft.items,
				remainingPortions,
			);
			if (acceptedItem) acceptedItems.push(acceptedItem);
		}
	}

	const amounts = {
		subtotalPence: receipt.subtotal,
		employerCreditUsedPence: receipt.subsidyCreditsUsed,
		personalCreditUsedPence: receipt.personalCreditsUsed,
		amountDuePence: receipt.total,
	};
	const evidence = { acceptedItems, ...amounts };
	if (
		acceptedItems.length !== receiptItemCount ||
		remainingPortions.some((quantity) => quantity > 0)
	)
		return { status: "pending", receipt: evidence } as const;
	if (
		Object.values(amounts).includes(undefined) ||
		acceptedItems.some(
			(item) =>
				item.costPence === undefined ||
				item.options.some((option) => option.unitPricePence === undefined),
		)
	)
		return { status: "awaiting-price", receipt: evidence } as const;

	// Feedr’s line price already covers every portion and its extras.
	const itemPriceChanged = acceptedItems.some(
		({ reviewItemIndex, quantity, costPence, options }) => {
			const item = draft.items[reviewItemIndex];
			return (
				!item ||
				costPence !== priceLunch([{ ...item, quantity }]).totalPence ||
				options.some(
					(option, optionIndex) =>
						option.unitPricePence !==
						item.options?.[optionIndex]?.unitPricePence,
				)
			);
		},
	);
	if (
		itemPriceChanged ||
		receipt.subtotal !== priceLunch(draft.items).totalPence ||
		receipt.subsidyCreditsUsed !== receipt.subtotal ||
		receipt.personalCreditsUsed !== 0 ||
		receipt.total !== 0
	)
		return { status: "unexpected-cost", receipt: evidence } as const;
	return { status: "ordered", receipt: evidence } as const;
}

export type CheckedReceipt = NonNullable<ReturnType<typeof checkFeedrReceipt>>;
