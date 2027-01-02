import type {
	ContextBlock,
	RichTextBlock,
	RichTextElement,
	RichTextText,
	SectionBlock,
} from "@slack/types";

export const optionList = new Intl.ListFormat("en");

export function formatItemDescription(
	title: string,
	options?: readonly { name: string }[],
) {
	if (!options?.length) return title;
	const choices = optionList.format(options.map((option) => option.name));
	return `${title}\nwith ${choices}`;
}

export function planContext(text: string): ContextBlock {
	return { type: "context", elements: [{ type: "plain_text", text }] };
}

export function plainTextSections(text: string): SectionBlock[] {
	// Long ingredient lists and warnings for several foods can exceed Slack’s limit.
	return (text.match(/[\s\S]{1,3000}/gu) ?? []).map((part) => ({
		type: "section",
		text: { type: "plain_text", text: part },
	}));
}

export function boldText(text: string): RichTextText {
	return { type: "text", text, style: { bold: true } };
}

export function richTextBlock(elements: RichTextElement[]): RichTextBlock {
	return {
		type: "rich_text",
		elements: [{ type: "rich_text_section", elements }],
	};
}

const pounds = new Intl.NumberFormat("en-GB", {
	style: "currency",
	currency: "GBP",
	trailingZeroDisplay: "stripIfInteger",
});

export function formatPrice(pence: number) {
	return pounds.format(pence / 100);
}

export function creditSummary({ creditPence }: { creditPence?: number }) {
	return creditPence === undefined
		? "Credit amount unknown"
		: `${formatPrice(creditPence)} credit left`;
}

export function formatViewerTime(date: Date) {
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

// Slack on iPhone can ignore the time zone on a date element and show the
// phone’s local time. Send office times as text so they stay the same abroad.
export function formatOfficeTime(time: Temporal.PlainTime) {
	return time.toString({ smallestUnit: "minute" });
}

export function officeTimeZoneLabel(timeZone: string) {
	if (timeZone.startsWith("Etc/")) return "local time at your office";
	if (!timeZone.includes("/")) return timeZone;
	const city = timeZone
		.slice(timeZone.lastIndexOf("/") + 1)
		.replaceAll("_", " ");
	return `${city} time`;
}

export function formatDeliveryWindow(
	start: Temporal.PlainTime,
	end?: Temporal.PlainTime,
) {
	const startTime = formatOfficeTime(start);
	return end ? `${startTime}–${formatOfficeTime(end)}` : startTime;
}
