import type { LunchPlan } from "#src/lunch-plan.ts";
import {
	alexFeedrUser,
	samFeedrUser,
} from "./simulated-feedr-api-responses.ts";

export function createSampleLunchPlan(feedrUserId?: string): LunchPlan {
	const user = feedrUserId === samFeedrUser.id ? samFeedrUser : alexFeedrUser;
	const account = {
		name: user.fullName,
		company: user.account.name,
		office: user.accountLocation.label,
	};
	if (user === samFeedrUser) {
		return {
			account,
			days: [
				{
					date: Temporal.PlainDate.from("2026-12-21"),
					status: "draft",
					vendor: "Park Deli",
					deliveryStart: Temporal.PlainTime.from("12:30"),
					deliveryEnd: Temporal.PlainTime.from("13:00"),
					items: [{ name: "Chicken wrap", quantity: 1, unitPricePence: 1400 }],
					creditPence: 1800,
					nutritionGoals: [],
					nutritionTotals: {
						calories: { amount: 600, estimated: false },
						protein: { amount: 45, estimated: false },
						carbs: { amount: 60, estimated: false },
						fat: { amount: 20, estimated: false },
					},
				},
			],
		};
	}
	return {
		account,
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
