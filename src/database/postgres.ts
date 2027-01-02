import { promises as fs } from "node:fs";
import path from "node:path";
import {
	type ColumnType,
	type Generated,
	type JSONColumnType,
	Kysely,
	PostgresDialect,
} from "kysely";
import { FileMigrationProvider, Migrator } from "kysely/migration";
import { Pool } from "pg";
import type { LunchChange } from "#src/lunch/lunch-updates.ts";
import type { LunchOrder } from "#src/lunch/orders.ts";
import type { NutritionGoal, SavedDraft } from "#src/lunch/plan.ts";
import type { ReviewedLunch } from "#src/lunch/reviewed-lunch.ts";
import type {
	FeedrPurchaseEvidence,
	PurchaseStatus,
} from "#src/lunch/submit-purchase.ts";

export interface Database {
	account: {
		id: Generated<string>;
		feedr_company_id: string;
		feedr_user_id: string;
		slack_workspace_id: string | null;
		slack_user_id: string | null;
		slack_dm_channel_id: string | null;
		slack_link_id: string | null;
		slack_linked_at: Date | null;
		encrypted_feedr_session: Buffer | null;
		feedr_profile_fingerprint: Buffer | null;
		office_time_zone: string;
		draft_order_schedule_time: string | null;
		next_draft_order_check_at: Date | null;
		private_lunch_updates_enabled: Generated<boolean>;
		office_days: Generated<readonly number[]>;
		plan_revision: Generated<number>;
		nutrition_goals: JSONColumnType<
			readonly NutritionGoal[],
			string | undefined,
			string
		>;
	};
	lunch: {
		account_id: string;
		feedr_office_id: string;
		delivery_date: ColumnType<Date, string, string>;
		plan_lunch_on_date: boolean | null;
		nutrition_goals_override: JSONColumnType<
			readonly NutritionGoal[] | null,
			string | null,
			string | null
		>;
		draft_order: JSONColumnType<
			SavedDraft | null,
			string | null,
			string | null
		>;
		last_verified_feedr_order: JSONColumnType<
			LunchOrder | null,
			string | null,
			string | null
		>;
	};
	lunch_update: {
		account_id: string;
		feedr_office_id: string;
		delivery_date: ColumnType<Date, string, string>;
		notification_group_id: string;
		lunch_change: JSONColumnType<LunchChange | null, string, null>;
		unconfirmed_slack_post: JSONColumnType<
			{
				startedAtMs: number;
				firstOrderDeadlineMs?: number;
			} | null,
			string | null,
			string | null
		>;
		slack_message_ts: string | null;
		next_slack_action_at: Date | null;
	};
	review_part: {
		review_id: string;
		account_id: string;
		slack_link_id: string;
		feedr_office_id: string;
		delivery_date: ColumnType<Date, string, string>;
		review_snapshot: JSONColumnType<ReviewedLunch, string, never>;
		confirmed_at: Date | null;
		feedr_purchase_status: PurchaseStatus | null;
		next_feedr_purchase_status_check_at: Date | null;
		feedr_purchase_evidence: JSONColumnType<
			FeedrPurchaseEvidence | null,
			string | null,
			string
		>;
	};
}

export async function openDatabase(databaseUrl: string | undefined) {
	const url = URL.parse(databaseUrl ?? "");
	if (
		!url?.hostname ||
		!["postgres:", "postgresql:"].includes(url.protocol) ||
		url.pathname.length < 2
	) {
		throw new Error(
			"Set DATABASE_URL to a PostgreSQL URL with a database name.",
		);
	}
	const pool = new Pool({
		connectionString: databaseUrl,
		connectionTimeoutMillis: 5000,
	});
	pool.on("error", () => console.error("Lost an idle PostgreSQL connection."));
	const database = new Kysely<Database>({
		dialect: new PostgresDialect({ pool }),
	});
	const migrator = new Migrator({
		db: database,
		provider: new FileMigrationProvider({
			fs,
			path,
			migrationFolder: path.join(import.meta.dirname, "migrations"),
		}),
	});
	const { error } = await migrator.migrateToLatest();
	if (error) {
		await database.destroy();
		// Database errors can include credentials or entire rows.
		throw new Error(
			"Could not initialise PostgreSQL. Check DATABASE_URL and migration permissions.",
		);
	}
	return database;
}
