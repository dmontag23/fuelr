import type { ModalView, SectionBlock } from "@slack/types";
import type { OrderReviews } from "#src/lunch/order-reviews.ts";
import {
	type LunchDay,
	type PurchaseDay,
	priceLunch,
} from "#src/lunch/plan.ts";
import type { CheckoutProblem } from "#src/lunch/reviewed-lunch.ts";
import {
	formatDeliveryDate,
	formatItemDescription,
	formatPrice,
	plainTextSections,
	planContext,
} from "./format.ts";
import {
	orderLabels,
	orderWarningDetails,
	orderWarningSummary,
} from "./lunch-order.ts";

export const waitingForFeedr = "⏳ Waiting for Feedr";

const checkoutProblems = {
	"personal-credit":
		"There’s a balance in your personal Feedr wallet. fuelr can’t guarantee that Feedr will use only employer credit.",
	"credit-settings":
		"fuelr couldn’t verify your employer allowance and personal credit balance.",
	"multiple-menus":
		"fuelr can only order when there’s one vendor and one delivery time.",
	"delivery-time": "fuelr can’t verify the delivery time for this menu.",
	"option-quantities":
		"fuelr can’t verify how many portions of each option Feedr would add.",
} satisfies Record<CheckoutProblem, string>;

export const openFeedrLink = "<https://feedr.co/en-gb/canteen|Open Feedr>";

export function checkoutUnavailable(problem: CheckoutProblem): SectionBlock {
	return {
		type: "section",
		text: {
			type: "mrkdwn",
			text: `${checkoutProblems[problem]} ${openFeedrLink} to order there.`,
		},
	};
}

export function unsentOrderMessage(
	attempt: NonNullable<LunchDay["previousAttempt"]>,
) {
	return attempt === "not-sent"
		? "Order not sent. fuelr couldn’t finish checking your lunch. Review it again to place an order."
		: "Feedr didn’t accept your order.";
}

type OrderConfirmation = Awaited<
	ReturnType<OrderReviews["confirmOrderReview"]>
>;

export function confirmationMessage(
	result: OrderConfirmation,
	lunch?: LunchDay,
) {
	switch (result.status) {
		case "ordered":
			return "Ordered on Feedr.";
		case "already-ordered":
			return "You already have an order on Feedr for this date.";
		case "awaiting-price":
			return "Ordered on Feedr · Waiting for the final amount.";
		case "unexpected-cost":
			return "Feedr confirmed your order with a different cost. Check your receipt on Feedr. Don’t order again.";
		case "pending":
			return "Checking your order on Feedr. Don’t order again. Check Home for the result.";
		case "closed":
			return "This review has closed. Check Home for the latest order status.";
		case "not-sent":
		case "refused":
			return unsentOrderMessage(result.status);
		case "insufficient-credit":
			return result.creditPence !== undefined
				? `Order not placed. Your employer credit must cover the full ${formatPrice(result.totalPence)}. You have ${formatPrice(result.creditPence)} left.`
				: "Order not placed. Your remaining credit is unavailable.";
		case "price-unavailable":
			return "Order not placed. Feedr couldn’t confirm the price.";
		case "credit-unavailable":
			return "Order not placed. Your remaining credit is unavailable.";
		case "payment-required":
			return "Order not placed. Feedr is asking you to pay.";
		case "ordering-closed":
			return "Ordering ended. No order placed.";
		case "price-changed":
			if (lunch?.status === "draft") {
				const weekday = lunch.date.toLocaleString("en-GB", { weekday: "long" });
				return `${weekday} now costs ${formatPrice(priceLunch(lunch.items).totalPence)}. Review the new price.`;
			}
			return "Order not placed. The price changed.";
		case "review-changed":
			return lunch?.status === "draft"
				? "Your lunch changed. Review the updated order before placing it."
				: "Order not placed. The lunch you reviewed is no longer available.";
		case "signed-out":
		case "stale":
		case "session-expired":
			return "Order not placed. Open Home to check your Feedr connection.";
		case "unavailable":
			return "Order not placed. fuelr couldn’t verify your lunch with Feedr.";
		default:
			return `Order not placed. ${checkoutProblems[result.status]}`;
	}
}

function orderDetails(day: PurchaseDay) {
	const { purchaseStatus, evidence, review } = day;
	const weekday = day.date.toLocaleString("en-GB", { weekday: "long" });
	const receipt = evidence?.receipt;
	const costs = [];
	if (receipt?.personalCreditUsedPence)
		costs.push(
			`${formatPrice(receipt.personalCreditUsedPence)} of personal credit used`,
		);
	if (receipt?.amountDuePence)
		costs.push(`${formatPrice(receipt.amountDuePence)} still due`);
	const awaitingAcceptance =
		purchaseStatus === "pending" || purchaseStatus === "checking";
	let message: string;
	switch (purchaseStatus) {
		case "checking":
		case "pending":
			message = `Checking ${weekday}’s order on Feedr. Don’t order again.`;
			break;
		case "awaiting-price":
			message = "Waiting for the final amount.";
			break;
		case "unexpected-cost":
			{
				const reviewedTotal = priceLunch(review.draft.items).totalPence;
				const chargedTotal = receipt?.subtotalPence;
				message = "⚠️ Check your receipt. Don’t order again.";
				if (chargedTotal !== undefined && chargedTotal !== reviewedTotal)
					costs.unshift(
						`You approved ${formatPrice(reviewedTotal)}. Feedr reported ${formatPrice(chargedTotal)}.`,
					);
				if (!costs.length)
					costs.push("Feedr’s prices or credit use differ from your review.");
			}
			break;
		case "ordered":
			message = review.draft.items
				.map((item) =>
					formatItemDescription(
						`${item.quantity} × ${item.name}`,
						item.options,
					),
				)
				.join("\n");
	}
	return { awaitingAcceptance, message: [message, ...costs].join("\n") };
}

export function purchaseSummary(day: PurchaseDay) {
	const { awaitingAcceptance, message } = orderDetails(day);
	const warning = orderWarningSummary(day.foodWarnings);
	const total =
		day.purchaseStatus === "ordered"
			? day.evidence?.receipt?.subtotalPence
			: undefined;
	return {
		status: awaitingAcceptance ? waitingForFeedr : orderLabels.ordered,
		details: [
			...plainTextSections(message),
			...(warning ? [planContext(`⚠️ ${warning}`)] : []),
			planContext(
				total !== undefined
					? `${day.review.draft.vendor} · ${formatPrice(total)} total`
					: day.review.draft.vendor,
			),
		],
	};
}

function receiptLines(day: PurchaseDay) {
	return day.review.draft.items.map((item, index) => {
		const accepted =
			day.evidence?.receipt?.acceptedItems.filter(
				(line) => line.reviewItemIndex === index,
			) ?? [];
		const portions = accepted.reduce((total, line) => total + line.quantity, 0);
		const name = formatItemDescription(
			`${item.quantity} × ${item.name}`,
			item.options,
		);
		if (day.purchaseStatus === "pending") {
			if (!portions) return `${name}\nWaiting for Feedr to confirm this item.`;
			if (portions < item.quantity)
				return `${name}\nFeedr confirmed ${portions} of ${item.quantity}. Still checking the rest.`;
			return `${name}\nAccepted by Feedr.`;
		}
		if (
			accepted.length &&
			accepted.every((line) => line.costPence !== undefined)
		)
			return `${name} · ${formatPrice(accepted.reduce((sum, line) => sum + (line.costPence ?? 0), 0))}`;
		return name;
	});
}

function contactFeedrLink(day: PurchaseDay, food: string[]) {
	const { transactionId, receipt } = day.evidence ?? {};
	const subject = `Lunch on ${day.date}`;
	const request =
		"Could you confirm which items were ordered and how much was charged?";
	const body = [
		request,
		transactionId && `Order reference: ${transactionId}`,
		`${day.date} · ${day.review.draft.vendor} · ${day.review.office}`,
		`Reviewed total: ${formatPrice(priceLunch(day.review.draft.items).totalPence)}`,
		receipt?.subtotalPence !== undefined &&
			`Feedr subtotal: ${formatPrice(receipt.subtotalPence)}`,
		receipt?.personalCreditUsedPence &&
			`Personal credit used: ${formatPrice(receipt.personalCreditUsedPence)}`,
		receipt?.amountDuePence &&
			`Amount due: ${formatPrice(receipt.amountDuePence)}`,
		...food,
	]
		.filter(Boolean)
		.join("\n");
	// Leave room for the rest of the Slack section even if a dish has many options.
	const fullDetails = encodeURIComponent(body);
	const details =
		fullDetails.length <= 2600
			? fullDetails
			: encodeURIComponent(
					transactionId
						? `${request}\nOrder reference: ${transactionId}`
						: request,
				);
	return `<mailto:support.uk@feedr.co?subject=${encodeURIComponent(subject)}&amp;body=${details}|Contact Feedr>`;
}

export function purchaseView(day: PurchaseDay): ModalView {
	const { message, awaitingAcceptance } = orderDetails(day);
	const food = receiptLines(day);
	const { review, purchaseStatus } = day;
	const warnings = orderWarningDetails(
		day.foodWarnings,
		day.date.toLocaleString("en-GB", { weekday: "long" }),
	);
	const view: ModalView = {
		type: "modal",
		title: {
			type: "plain_text",
			text: awaitingAcceptance ? "Waiting for Feedr" : "Ordered on Feedr",
		},
		close: { type: "plain_text", text: "Close" },
		blocks: [
			planContext(
				`${formatDeliveryDate(day.date)} ${day.date.year} · ${review.draft.vendor} → ${review.office}`,
			),
			...plainTextSections([...warnings].join("\n")),
			...(purchaseStatus === "ordered" ? [] : plainTextSections(message)),
			...(awaitingAcceptance
				? [
						planContext(
							"You can close this window. The result will appear on Home.",
						),
					]
				: []),
			{ type: "divider" },
			...plainTextSections(food.join("\n\n")),
		],
	};
	if (
		purchaseStatus === "ordered" &&
		day.evidence?.receipt?.subtotalPence !== undefined
	)
		view.blocks.push(
			planContext(`${formatPrice(day.evidence.receipt.subtotalPence)} total`),
		);
	if (purchaseStatus !== "ordered" && purchaseStatus !== "checking") {
		view.blocks.push({
			type: "section",
			text: {
				type: "mrkdwn",
				text: `${openFeedrLink} → My Dashboard → CC Orders\n${contactFeedrLink(day, food)} · Opens an email for you to review.`,
			},
		});
	}
	return view;
}
