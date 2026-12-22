import type { LunchPlan } from "#src/slack/home.ts";

export function samplePlan(): LunchPlan {
	return {
		office: "London office",
		days: [
			{
				date: Temporal.PlainDate.from("2026-12-21"),
				status: "draft",
				vendor: "Example Kitchen",
				items: [{ name: "Chicken bowl", options: ["Rice", "Extra chicken"] }],
				totalPence: 1500,
			},
			{
				date: Temporal.PlainDate.from("2026-12-22"),
				status: "ordered",
				vendor: "Example Kitchen",
				items: [{ name: "Lentil salad" }],
				totalPence: 1100,
			},
			{
				date: Temporal.PlainDate.from("2026-12-23"),
				status: "waiting-for-menu",
			},
		],
	};
}
