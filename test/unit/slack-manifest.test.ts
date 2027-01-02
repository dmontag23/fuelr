import assert from "node:assert/strict";
import { test } from "node:test";
import manifest from "../../slack-manifest.json" with { type: "json" };

test("the Slack manifest enables read-only Messages and requests permission to send and check private lunch updates", () => {
	const appHome = manifest.features.app_home;
	assert.equal(appHome.messages_tab_enabled, true);
	assert.equal(appHome.messages_tab_read_only_enabled, true);
	const botScopes = manifest.oauth_config.scopes.bot;
	assert(botScopes.includes("chat:write"));
	assert(botScopes.includes("im:history"));
});
