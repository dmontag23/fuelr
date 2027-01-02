import type { Kysely } from "kysely";

export async function up(database: Kysely<unknown>) {
	// A draft lunch order can disappear without a replacement. Its update must survive
	// even when there is nothing left to store in the lunch table.
	await database.schema
		.createTable("lunch_update")
		.addColumn("account_id", "uuid", (column) =>
			column.notNull().references("account.id"),
		)
		.addColumn("feedr_office_id", "text", (column) => column.notNull())
		.addColumn("delivery_date", "date", (column) => column.notNull())
		.addColumn("notification_group_id", "uuid", (column) => column.notNull())
		.addColumn("lunch_change", "jsonb", (column) => column.notNull())
		.addPrimaryKeyConstraint("one_pending_update_per_lunch", [
			"account_id",
			"feedr_office_id",
			"delivery_date",
		])
		.execute();
}
