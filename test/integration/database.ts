import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { Client } from "pg";

// Never accept the service's DATABASE_URL. Only create and drop isolated local databases.
export async function createTestDatabase(testContext: TestContext) {
	const url = new URL("postgresql://fuelr:local-only@127.0.0.1:5432/postgres");
	const admin = new Client({ connectionString: url.href });
	await admin.connect();
	const databaseName = `fuelr_test_${randomUUID().replaceAll("-", "")}`;
	testContext.after(async () => {
		try {
			await admin.query(`DROP DATABASE IF EXISTS ${databaseName}`);
		} finally {
			await admin.end();
		}
	});
	await admin.query(`CREATE DATABASE ${databaseName}`);
	url.pathname = databaseName;
	return url.href;
}
