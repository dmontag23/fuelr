import { type Kysely, sql } from "kysely";

export async function up(database: Kysely<unknown>) {
	await database.schema
		.createTable("lunch")
		.addColumn("account_id", "uuid", (column) =>
			column.notNull().references("account.id"),
		)
		.addColumn("feedr_office_id", "text", (column) => column.notNull())
		.addColumn("delivery_date", "date", (column) => column.notNull())
		// A null value follows the account's weekly schedule.
		.addColumn("plan_lunch_on_date", "boolean")
		.addColumn("nutrition_goals_override", "jsonb")
		.addColumn("draft_order", "jsonb")
		.addColumn("last_verified_feedr_order", "jsonb")
		.addCheckConstraint(
			"lunch_has_food_or_preferences",
			sql`num_nonnulls(draft_order, last_verified_feedr_order) <= 1
				and num_nonnulls(draft_order, last_verified_feedr_order, nutrition_goals_override, plan_lunch_on_date) > 0`,
		)
		.addPrimaryKeyConstraint("one_lunch_per_office_date", [
			"account_id",
			"feedr_office_id",
			"delivery_date",
		])
		.execute();
}
