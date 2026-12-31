import { type Kysely, sql } from "kysely";

export async function up(database: Kysely<unknown>) {
	await database.schema
		.createTable("account")
		.addColumn("id", "uuid", (column) =>
			column.primaryKey().defaultTo(sql`gen_random_uuid()`),
		)
		.addColumn("feedr_company_id", "text", (column) => column.notNull())
		.addColumn("feedr_user_id", "text", (column) => column.notNull())
		.addColumn("slack_workspace_id", "text")
		.addColumn("slack_user_id", "text")
		.addColumn("slack_link_id", "uuid")
		.addColumn("slack_linked_at", "timestamptz")
		.addColumn("encrypted_feedr_session", "bytea")
		.addColumn("feedr_profile_fingerprint", "bytea")
		// ISO weekdays run from Monday (1) to Sunday (7).
		.addColumn("office_days", sql`smallint[]`, (column) =>
			column.notNull().defaultTo(sql`'{1,2,3,4,5}'::smallint[]`),
		)
		.addColumn("nutrition_goals", "jsonb", (column) =>
			column.notNull().defaultTo(sql`'[]'::jsonb`),
		)
		.addColumn("plan_revision", "integer", (column) =>
			column.notNull().defaultTo(0),
		)
		.addCheckConstraint(
			"complete_slack_link",
			sql`num_nonnulls(slack_workspace_id, slack_user_id, slack_link_id, slack_linked_at) in (0, 4)`,
		)
		.addCheckConstraint(
			"feedr_session_requires_link",
			sql`encrypted_feedr_session is null or slack_link_id is not null`,
		)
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
