import { promises as fs } from "node:fs";
import path from "node:path";
import { type Generated, Kysely, PostgresDialect } from "kysely";
import { FileMigrationProvider, Migrator } from "kysely/migration";
import { Pool } from "pg";

export interface Database {
	account: {
		id: Generated<string>;
		feedr_company_id: string;
		feedr_user_id: string;
		slack_workspace_id: string;
		slack_user_id: string;
		slack_link_id: string;
		slack_linked_at: Generated<Date>;
		encrypted_feedr_session: Buffer;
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
