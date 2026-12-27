import type { Kysely } from "kysely";

export async function up(database: Kysely<unknown>) {
	await database.schema
		.createTable("lunch")
		.addColumn("account_id", "uuid", (column) =>
			column.notNull().references("account.id"),
		)
		.addColumn("feedr_office_id", "text", (column) => column.notNull())
		.addColumn("delivery_date", "date", (column) => column.notNull())
		.addColumn("last_verified_feedr_order", "jsonb", (column) =>
			column.notNull(),
		)
		.addColumn("feedr_order_last_verified_at", "timestamptz", (column) =>
			column.notNull(),
		)
		.addPrimaryKeyConstraint("one_lunch_per_office_date", [
			"account_id",
			"feedr_office_id",
			"delivery_date",
		])
		.execute();
}
