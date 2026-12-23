import type { ContextBlock } from "@slack/types";

export type PlanMode = "sample" | "live";

export const optionList = new Intl.ListFormat("en");

export function formatItemDescription(
	title: string,
	options?: readonly { name: string }[],
) {
	if (!options?.length) return title;
	const choices = optionList.format(options.map((option) => option.name));
	return `${title}\nwith ${choices}`;
}

export function planContext(label: string, mode: PlanMode): ContextBlock {
	const text = mode === "sample" ? `${label} · Sample data` : label;
	return { type: "context", elements: [{ type: "plain_text", text }] };
}

const pounds = new Intl.NumberFormat("en-GB", {
	style: "currency",
	currency: "GBP",
	trailingZeroDisplay: "stripIfInteger",
});

export function formatPrice(pence: number) {
	return pounds.format(pence / 100);
}

export function formatSlackTime(date: Date) {
	const seconds = Math.floor(date.getTime() / 1000);
	return `<!date^${seconds}^{time}|${date.toUTCString()}>`;
}

export function formatDeliveryDate(date: Temporal.PlainDate) {
	return date.toLocaleString("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
	});
}
