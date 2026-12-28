import { type Kysely, sql } from "kysely";

export async function up(database: Kysely<unknown>) {
	await database.schema
		.createTable("review_part")
		.addColumn("review_id", "uuid", (column) =>
			column.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("account_id", "uuid", (column) =>
			column.notNull().references("account.id"),
		)
		.addColumn("slack_link_id", "uuid", (column) => column.notNull())
		.addColumn("feedr_office_id", "text", (column) => column.notNull())
		.addColumn("delivery_date", "date", (column) => column.notNull())
		.addColumn("review_snapshot", "jsonb", (column) => column.notNull())
		.addColumn("confirmed_at", "timestamptz")
		.execute();

	// Two devices can open different reviews for the same lunch.
	await database.schema
		.createIndex("one_pending_order_per_lunch")
		.on("review_part")
		.columns(["account_id", "feedr_office_id", "delivery_date"])
		.unique()
		.where(sql<boolean>`confirmed_at is not null`)
		.execute();
}
