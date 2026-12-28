import type { OptionContribution } from "#src/lunch/nutrition.ts";
import type { OrderedItem } from "#src/lunch/orders.ts";
import type { LunchPlan } from "#src/lunch/plan.ts";
import {
	alexFeedrUser,
	samFeedrUser,
} from "./simulated-feedr-api-responses.ts";

const excludedFromBowlFigures = {
	calories: "additional",
	protein: "additional",
	carbs: "additional",
	fat: "additional",
} satisfies OptionContribution;

export const orderedSalad = {
	feedrOrderItemId: 17,
	name: "Lentil salad",
	quantity: 1,
	options: [],
	vendor: { id: "kitchen", name: "Example Kitchen" },
	delivery: { start: "12:30:00", end: "13:00:00" },
	costPence: 1100,
} satisfies OrderedItem;

export function createSampleLunchPlan(feedrUserId?: string): LunchPlan {
	const user = feedrUserId === samFeedrUser.id ? samFeedrUser : alexFeedrUser;
	const account = {
		name: user.fullName,
		company: user.account.name,
		office: user.accountLocation.label,
		officeId: user.accountLocation.id,
	};
	if (user === samFeedrUser) {
		return {
			account,
			days: [
				{
					date: Temporal.PlainDate.from("2026-12-21"),
					feedrMenuDate: Temporal.Instant.from("2026-12-21T00:00:00Z"),
					status: "draft",
					vendorId: "park",
					vendor: "Park Deli",
					deliveryStart: Temporal.PlainTime.from("12:30"),
					deliveryEnd: Temporal.PlainTime.from("13:00"),
					items: [
						{
							feedrOfferId: "Chicken wrap",
							feedrItemId: "Chicken wrap",
							name: "Chicken wrap",
							quantity: 1,
							unitPricePence: 1400,
							nutritionPerServing: {
								calories: { amount: 600 },
								protein: { amount: 45 },
								carbs: { amount: 60 },
								fat: { amount: 20 },
							},
						},
					],
					creditPence: 1800,
					nutritionGoals: [],
				},
			],
		};
	}
	return {
		account,
		days: [
			{
				date: Temporal.PlainDate.from("2026-12-21"),
				feedrMenuDate: Temporal.Instant.from("2026-12-21T00:00:00Z"),
				status: "draft",
				vendorId: "kitchen",
				vendor: "Example Kitchen",
				deliveryStart: Temporal.PlainTime.from("12:30"),
				deliveryEnd: Temporal.PlainTime.from("13:00"),
				items: [
					{
						feedrOfferId: "Chicken bowl",
						feedrItemId: "bowl",
						name: "Chicken bowl",
						quantity: 1,
						unitPricePence: 1300,
						nutritionPerServing: {
							calories: { amount: 410 },
							protein: { amount: 30 },
							carbs: { amount: 32 },
							fat: { amount: 18 },
						},
						options: [
							{
								feedrGroupId: "base",
								feedrOptionId: "rice",
								feedrItemId: "rice-item",
								name: "Rice",
								optionGroup: "base",
								unitPricePence: 0,
								nutritionContribution: excludedFromBowlFigures,
								nutritionPerServing: {
									calories: { amount: 176, estimated: true },
									protein: { amount: 4, estimated: true },
									carbs: { amount: 40, estimated: true },
									fat: { amount: 0, estimated: true },
								},
							},
							{
								feedrGroupId: "extras",
								feedrOptionId: "chicken",
								feedrItemId: "chicken-item",
								name: "Extra chicken",
								unitPricePence: 200,
								nutritionContribution: excludedFromBowlFigures,
								nutritionPerServing: {
									calories: { amount: 100, estimated: true },
									protein: { amount: 16, estimated: true },
									carbs: { amount: 0, estimated: true },
									fat: { amount: 4, estimated: true },
								},
							},
						],
					},
				],
				creditPence: 1800,
				nutritionGoals: [{ nutrient: "protein", target: 50 }],
			},
			{
				date: Temporal.PlainDate.from("2026-12-22"),
				feedrMenuDate: Temporal.Instant.from("2026-12-22T00:00:00Z"),
				status: "ordered",
				foodWarnings: [],
				orderingStatus: "open",
				items: [orderedSalad],
				creditPence: 700,
				soldOutOrderItemIds: new Set(),
			},
			{
				date: Temporal.PlainDate.from("2026-12-23"),
				status: "waiting-for-menu",
			},
		],
	};
}
