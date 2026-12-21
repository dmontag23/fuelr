import type { HomeView, KnownBlock } from "@slack/types";

type LunchDay = { date: Temporal.PlainDate } & (
	| { status: "waiting-for-menu" }
	| {
			status: "draft" | "ordered";
			vendor: string;
			items: readonly { name: string; options?: readonly string[] }[];
			totalPence: number;
	  }
);

export interface LunchPlan {
	office: string;
	days: readonly LunchDay[];
}

const pounds = new Intl.NumberFormat("en-GB", {
	style: "currency",
	currency: "GBP",
	trailingZeroDisplay: "stripIfInteger",
});
const list = new Intl.ListFormat("en");

function describeDay(day: LunchDay): string {
	const date = day.date.toLocaleString("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
	});

	if (day.status === "waiting-for-menu") {
		const weekday = day.date.toLocaleString("en-GB", { weekday: "long" });
		return `${date} · Waiting for menu\nFeedr hasn’t published ${weekday}’s menu yet.`;
	}

	const status = day.status === "draft" ? "Draft order" : "Ordered on Feedr";
	const items = day.items.map(({ name, options }) =>
		options?.length ? `${name} with ${list.format(options)}` : name,
	);
	const total = pounds.format(day.totalPence / 100);
	return `${date} · ${status}\n${day.vendor} · ${list.format(items)}, ${total}`;
}

export function homeView(plan: LunchPlan, mode: "sample" | "live"): HomeView {
	const office =
		mode === "sample" ? `${plan.office} · Sample data` : plan.office;
	const blocks: KnownBlock[] = [
		{ type: "header", text: { type: "plain_text", text: "Lunch plan" } },
		{ type: "context", elements: [{ type: "plain_text", text: office }] },
	];

	for (const day of plan.days) {
		blocks.push(
			{ type: "divider" },
			{ type: "section", text: { type: "plain_text", text: describeDay(day) } },
		);
	}

	return { type: "home", blocks };
}
