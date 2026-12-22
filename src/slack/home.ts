import type { HomeView, KnownBlock, ModalView } from "@slack/types";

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

export const homeHelpAction = "home_help";

export const homeHelp: ModalView = {
	type: "modal",
	title: { type: "plain_text", text: "Lunch plan help" },
	close: { type: "plain_text", text: "Close" },
	blocks: [
		{
			type: "section",
			text: {
				type: "mrkdwn",
				text: "fuelr helps you plan office lunches on Feedr. Each date is a delivery day. Reopen *Home* to refresh your plan.",
			},
		},
		{
			type: "section",
			text: {
				type: "mrkdwn",
				text: [
					"*Draft order* — A suggested lunch. Nothing has been ordered yet.",
					"*Ordered on Feedr* — You already have an order for this day.",
					"*Waiting for menu* — Feedr hasn’t published the menu for this day yet.",
				].join("\n\n"),
			},
		},
	],
};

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

	blocks.push({
		type: "actions",
		elements: [
			{
				type: "button",
				action_id: homeHelpAction,
				text: { type: "plain_text", text: "Help" },
			},
		],
	});

	return { type: "home", blocks };
}
