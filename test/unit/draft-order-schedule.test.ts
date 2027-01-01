import assert from "node:assert/strict";
import { test } from "node:test";
import { nextDraftOrderCheck } from "#src/lunch/draft-order-schedule.ts";
import { draftOrderScheduleResultView } from "#src/slack/draft-order-schedule.ts";

test("The draft order schedule stays at 09:00 in London across both clock changes", (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2027-03-27T08:59:59Z"),
	});
	const nextCheck = () =>
		nextDraftOrderCheck("09:00", "Europe/London")?.toISOString();
	assert.equal(nextCheck(), "2027-03-27T09:00:00.000Z");
	testContext.mock.timers.tick(1000);
	assert.equal(nextCheck(), "2027-03-28T08:00:00.000Z");
	testContext.mock.timers.setTime(Date.parse("2027-10-30T08:00Z"));
	assert.equal(nextCheck(), "2027-10-31T09:00:00.000Z");
});

test("A draft order check at 01:30 in London runs an hour later when the clocks skip 01:30 and only once when they repeat it", (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2027-03-28T00:00Z"),
	});
	const nextCheck = () =>
		nextDraftOrderCheck("01:30", "Europe/London")?.toISOString();
	assert.equal(nextCheck(), "2027-03-28T01:30:00.000Z");
	testContext.mock.timers.setTime(Date.parse("2027-10-31T00:00Z"));
	assert.equal(nextCheck(), "2027-10-31T00:30:00.000Z");
	testContext.mock.timers.tick(30 * 60_000);
	assert.equal(nextCheck(), "2027-11-01T01:30:00.000Z");
});

test("Slack confirms the saved 01:30 schedule even on the day London skips 01:30", (testContext) => {
	testContext.mock.timers.enable({
		apis: ["Date"],
		now: new Date("2027-03-28T00:00Z"),
	});
	const schedule = { time: "01:30", timeZone: "Europe/London" };
	const confirmation = draftOrderScheduleResultView(schedule, schedule);
	const message = confirmation.blocks.find(
		(block) => block.type === "rich_text",
	);
	assert(message && message.type === "rich_text" && "elements" in message);
	const section = message.elements.find(
		(element) => element.type === "rich_text_section",
	);
	const clock = section?.elements.find((element) => element.type === "date");
	assert(clock);
	const displayedTime = Temporal.Instant.fromEpochMilliseconds(
		clock.timestamp * 1000,
	)
		.toZonedDateTimeISO(schedule.timeZone)
		.toPlainTime();
	assert(displayedTime.equals(schedule.time));
});
