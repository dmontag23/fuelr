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
		.addColumn("slack_dm_channel_id", "text")
		.addColumn("slack_link_id", "uuid")
		.addColumn("slack_linked_at", "timestamptz")
		.addColumn("encrypted_feedr_session", "bytea")
		.addColumn("feedr_profile_fingerprint", "bytea")
		.addColumn("office_time_zone", "text", (column) => column.notNull())
		.addColumn("draft_order_schedule_time", "time")
		.addColumn("next_draft_order_check_at", "timestamptz")
		.addColumn("private_lunch_updates_enabled", "boolean", (column) =>
			column.notNull().defaultTo(true),
		)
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
			"slack_dm_requires_link",
			sql`slack_dm_channel_id is null or slack_link_id is not null`,
		)
		.addCheckConstraint(
			"feedr_session_requires_link",
			sql`encrypted_feedr_session is null or slack_link_id is not null`,
		)
		.addCheckConstraint(
			"draft_order_check_matches_schedule_and_session",
			sql`(next_draft_order_check_at is not null) =
				(draft_order_schedule_time is not null and encrypted_feedr_session is not null)`,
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

	await database.schema
		.createIndex("due_draft_order_checks")
		.on("account")
		.columns(["slack_workspace_id", "next_draft_order_check_at"])
		.where("next_draft_order_check_at", "is not", null)
		.execute();
}
