import { type Kysely, sql } from "kysely";

export async function up(database: Kysely<unknown>) {
	await database.schema
		.createTable("account")
		.addColumn("id", "uuid", (column) =>
			column.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("feedr_company_id", "text", (column) => column.notNull())
		.addColumn("feedr_user_id", "text", (column) => column.notNull())
		.addColumn("slack_workspace_id", "text", (column) => column.notNull())
		.addColumn("slack_user_id", "text", (column) => column.notNull())
		.addColumn("slack_link_id", "uuid", (column) => column.notNull())
		.addColumn("slack_linked_at", "timestamptz", (column) =>
			column.notNull().defaultTo(sql`current_timestamp`),
		)
		.addColumn("encrypted_feedr_session", "bytea", (column) => column.notNull())
		.addUniqueConstraint("one_link_per_feedr_account", [
			"feedr_company_id",
			"feedr_user_id",
		])
		.addUniqueConstraint("one_link_per_slack_member", [
			"slack_workspace_id",
			"slack_user_id",
		])
		.execute();
}
