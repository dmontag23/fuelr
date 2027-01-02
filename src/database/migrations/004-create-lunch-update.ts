import { type Kysely, sql } from "kysely";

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
		// When a lunch changes, keep only the reference needed to remove
		// buttons from a message that Slack may already have posted.
		.addColumn("lunch_change", "jsonb")
		.addColumn("unconfirmed_slack_post", "jsonb")
		.addColumn("slack_message_ts", "text")
		.addColumn("next_slack_action_at", "timestamptz")
		.addPrimaryKeyConstraint("one_update_per_date_in_message", [
			"notification_group_id",
			"delivery_date",
		])
		.addCheckConstraint(
			"unsent_lunch_update_has_next_action",
			sql`slack_message_ts is not null or next_slack_action_at is not null`,
		)
		.addCheckConstraint(
			"confirmed_message_has_no_pending_post",
			sql`slack_message_ts is null or unconfirmed_slack_post is null`,
		)
		.execute();

	await database.schema
		.createIndex("one_current_update_per_lunch")
		.unique()
		.on("lunch_update")
		.columns(["account_id", "feedr_office_id", "delivery_date"])
		.where(sql<boolean>`lunch_change is not null`)
		.execute();

	await database.schema
		.createIndex("due_slack_lunch_updates")
		.on("lunch_update")
		.column("next_slack_action_at")
		.where("next_slack_action_at", "is not", null)
		.execute();
}
