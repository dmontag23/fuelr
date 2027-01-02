import assert from "node:assert/strict";
import { test } from "node:test";
import manifest from "../../slack-manifest.json" with { type: "json" };

test("Slack can open fuelr Home and send button clicks to the same endpoint", () => {
	const { features, settings } = manifest;
	assert(features.bot_user.display_name);
	assert.equal(features.app_home.home_tab_enabled, true);
	assert(settings.event_subscriptions.bot_events.includes("app_home_opened"));
	assert.equal(settings.interactivity.is_enabled, true);
	assert.equal(
		settings.event_subscriptions.request_url,
		"<PUBLIC_HTTPS_URL>/slack/events",
	);
	assert.equal(
		settings.interactivity.request_url,
		settings.event_subscriptions.request_url,
	);
});

test("the Slack manifest enables read-only Messages and requests permission to send and check private lunch updates", () => {
	const appHome = manifest.features.app_home;
	assert.equal(appHome.messages_tab_enabled, true);
	assert.equal(appHome.messages_tab_read_only_enabled, true);
	const botScopes = manifest.oauth_config.scopes.bot;
	assert(botScopes.includes("chat:write"));
	assert(botScopes.includes("im:history"));
});
