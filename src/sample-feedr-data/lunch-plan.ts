import type { LunchPlan } from "#src/lunch-plan.ts";
import { sampleFeedrAccount } from "./account.ts";

export function createSampleLunchPlan(): LunchPlan {
	return {
		office: sampleFeedrAccount.office,
		days: [
			{
				date: Temporal.PlainDate.from("2026-12-21"),
				status: "draft",
				vendor: "Example Kitchen",
				deliveryStart: Temporal.PlainTime.from("12:30"),
				deliveryEnd: Temporal.PlainTime.from("13:00"),
				items: [
					{
						name: "Chicken bowl",
						quantity: 1,
						unitPricePence: 1300,
						options: [
							{ name: "Rice", optionGroup: "base", unitPricePence: 0 },
							{ name: "Extra chicken", unitPricePence: 200 },
						],
					},
				],
				creditPence: 1800,
				nutritionGoals: [{ nutrient: "protein", target: 50 }],
				nutritionTotals: {
					calories: { amount: 686, estimated: true },
					protein: { amount: 50, estimated: true },
					carbs: { amount: 72, estimated: true },
					fat: { amount: 22, estimated: true },
				},
			},
			{
				date: Temporal.PlainDate.from("2026-12-22"),
				status: "ordered",
				vendor: "Example Kitchen",
				items: [{ name: "Lentil salad", quantity: 1, unitPricePence: 1100 }],
			},
			{
				date: Temporal.PlainDate.from("2026-12-23"),
				status: "waiting-for-menu",
			},
		],
	};
}
