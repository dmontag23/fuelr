import assert from "node:assert/strict";
import { mock } from "node:test";
import { webApi } from "@slack/bolt";

// The server process starts with an empty database. Its only Slack call is to verify the bot token.
mock.method(webApi.WebClient.prototype, "apiCall", async (method: string) => {
	assert.equal(method, "auth.test");
	return {
		ok: true,
		team_id: "T1",
		bot_id: "B1",
		user_id: "UBOT",
	} satisfies webApi.AuthTestResponse;
});
