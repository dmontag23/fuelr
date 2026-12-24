import assert from "node:assert/strict";
import { test } from "node:test";

test("the server rejects a different Node.js patch and explains how to switch", async (testContext) => {
	const installedNodeVersion = process.versions.node;
	const nextPatchVersion = installedNodeVersion.replace(/\d+$/, (patch) =>
		String(Number(patch) + 1),
	);
	testContext.mock.property(process.versions, "node", nextPatchVersion);

	await assert.rejects(import("#src/server.ts"), (error: Error) => {
		assert.ok(error.message.includes(installedNodeVersion));
		assert.ok(error.message.includes(nextPatchVersion));
		assert.match(error.message, /nvm use/);
		return true;
	});
});
