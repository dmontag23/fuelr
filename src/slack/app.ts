import {
	App,
	AuthorizationError,
	type BlockAction,
	type BlockButtonAction,
	type BlockOverflowAction,
	type BlockStaticSelectAction,
	LogLevel,
	type Receiver,
	type ViewClosedAction,
	type ViewSubmitAction,
	webApi,
} from "@slack/bolt";
import type { HomeView, ModalView } from "@slack/types";
import type { Kysely } from "kysely";
import { z } from "zod";
import type {
	AccountAccess,
	FeedrLink,
	SlackMember,
	VerifiedFeedrUser,
} from "#src/accounts/account-access.ts";
import type { SignIns, SignInUpdate } from "#src/accounts/sign-in.ts";
import type { Database } from "#src/database/postgres.ts";
import type { ScheduledDraftOrderResult } from "#src/lunch/draft-order-schedule.ts";
import type { EstimateNutrition } from "#src/lunch/nutrition-estimates.ts";
import type {
	SingleDayChange,
	WeeklyScheduleChange,
} from "#src/lunch/office-days.ts";
import type { OrderReviews } from "#src/lunch/order-reviews.ts";
import {
	type DraftLunch,
	isReadyToOrder,
	type LunchDay,
	type LunchPlan,
	type NutritionGoalChanges,
} from "#src/lunch/plan.ts";
import { createLunchUpdateDelivery } from "./deliver-lunch-updates.ts";
import { parseSlackJson, updateDialog } from "./dialog.ts";
import {
	draftOrderScheduleAction,
	draftOrderScheduleChange,
	draftOrderScheduleLabel,
	draftOrderScheduleResultView,
	draftOrderScheduleView,
	turnOffDraftOrderScheduleAction,
} from "./draft-order-schedule.ts";
import { planContext } from "./format.ts";
import { submittedGoals } from "./goal-editor.ts";
import {
	chooseOrderDatesView,
	chosenOrderDates,
	groupOrderReview,
	orderResultsView,
} from "./group-order-review.ts";
import {
	chooseOrderDatesAction,
	homeHelp,
	homeHelpAction,
	homeView,
	lunchDetailsAction,
	planUnavailableView,
	refreshPlanAction,
	reviewAllOrdersAction,
	settingsAction,
} from "./home.ts";
import { lunchDetailsView } from "./lunch-availability.ts";
import {
	lunchUpdateMenuAction,
	openLunchPlanAction,
	outdatedLunchUpdateNotice,
	reviewLunchUpdateAction,
	turnOffUpdatesAction,
	turnOnUpdatesAction,
} from "./lunch-updates.ts";
import { registerMenuActions } from "./menu-actions.ts";
import {
	editGoalsAction,
	editGoalsView,
	goalEditorId,
	goalEditorView,
	goalMessage,
	nutritionGoalsLabel,
	savedGoalsView,
	updateGoalsView,
} from "./nutrition-goals.ts";
import {
	changeDayPlanAction,
	officeDaysAction,
	officeDaysLabel,
	officeDaysView,
	readDayPlanChange,
	savedOfficeDaysView,
	submittedOfficeDays,
} from "./office-days.ts";
import { orderDates, readReviewContext } from "./order-review.ts";
import {
	confirmationSummary,
	openFeedrLink,
	purchaseView,
} from "./purchase.ts";
import {
	disconnectFeedrAction,
	feedrProfileAction,
	feedrProfileView,
	privacyAction,
	privacyView,
	settingsView,
	switchFeedrAccountAction,
} from "./settings.ts";
import {
	cancelSignInAction,
	connectFeedrAction,
	draftOrderSchedulePausedView,
	signInView,
} from "./sign-in.ts";

interface SlackOptions {
	database: Kysely<Database>;
	receiver: Receiver;
	appId: string;
	botToken: string;
	accounts: Pick<
		AccountAccess,
		| "getMemberPlan"
		| "markLunchUpdatesSeen"
		| "setPrivateLunchUpdates"
		| "getOfficeDays"
		| "getDraftOrderSchedule"
		| "saveDraftOrderSchedule"
		| "saveLunchSettings"
		| "getMemberMenu"
		| "getMemberProfile"
		| "currentLink"
		| "disconnect"
	>;
	orderReviews: OrderReviews;
	estimateNutrition?: EstimateNutrition;
	signIns: SignIns;
	publicOrigin: string;
}

type LunchSelection = { date: string } | { dates: string[] | "all" };

interface HomeRequest {
	member: SlackMember;
	expectedLinkId?: string;
	verifiedUser?: VerifiedFeedrUser;
	homeHash?: string;
	dayChange?: SingleDayChange;
}

function lunchDialogMessage(text: string, title = "Lunch plan"): ModalView {
	return {
		type: "modal",
		title: { type: "plain_text", text: title },
		close: { type: "plain_text", text: "Close" },
		blocks: [planContext(text)],
	};
}

export async function createSlackApp({
	database,
	receiver,
	appId,
	botToken,
	accounts,
	orderReviews,
	estimateNutrition,
	signIns,
	publicOrigin,
}: SlackOptions) {
	// Identify the workspace once, without waiting for Slack's long retry cycle.
	const client = new webApi.WebClient(botToken, {
		timeout: 10_000,
		retryConfig: { retries: 0 },
		rejectRateLimitedCalls: true,
		logLevel: LogLevel.ERROR,
	});
	const bot = await client.auth.test().catch(() => {
		throw new Error(
			"Could not verify the Slack bot. Check SLACK_BOT_TOKEN and your connection.",
		);
	});
	if (
		typeof bot.team_id !== "string" ||
		!bot.team_id ||
		!bot.bot_id ||
		!bot.user_id
	) {
		throw new Error("Expected a Slack bot installed in one workspace.");
	}
	const workspaceId = bot.team_id;
	const slackHomeUrl = `slack://app?team=${encodeURIComponent(workspaceId)}&id=${encodeURIComponent(appId)}&tab=home`;
	const { deliverLunchUpdates, getLunchMessage } = createLunchUpdateDelivery(
		database,
		accounts,
		client,
		{ workspaceId, botId: bot.bot_id, slackHomeUrl },
	);

	const app = new App({
		receiver,
		logLevel: LogLevel.ERROR,
		convoStore: false,
		authorize: async ({ teamId, userId }, body) => {
			// Bolt may derive teamId from an authorization inside the event.
			if (
				teamId !== workspaceId ||
				(body && "event" in body && body.team_id !== workspaceId)
			) {
				throw new Error("Unexpected Slack workspace.");
			}
			if (typeof userId !== "string" || !userId)
				throw new Error("Missing Slack member.");
			if (!body || !("api_app_id" in body) || body.api_app_id !== appId)
				throw new Error("Unexpected Slack app ID.");
			return { botToken, botId: bot.bot_id, botUserId: bot.user_id };
		},
	});

	// Bolt can acknowledge Slack before a listener finishes publishing its view.
	const activeListeners = new Set<Promise<void>>();
	app.use(({ next }) => {
		const listenerWork = next();
		activeListeners.add(listenerWork);
		return listenerWork.finally(() => activeListeners.delete(listenerWork));
	});

	function slackMember(userId: string, dmChannelId?: string): SlackMember {
		return { workspaceId, userId, dmChannelId };
	}

	async function publishHomeView(
		userId: string,
		view: HomeView,
		homeHash?: string,
	) {
		try {
			await client.views.publish({
				user_id: userId,
				...(homeHash && { hash: homeHash }),
				view,
			});
			return true;
		} catch (error) {
			// The user may have opened Settings or refreshed Home while Feedr was responding.
			if (
				!(error instanceof webApi.WebAPIPlatformError) ||
				error.data.error !== "hash_conflict"
			)
				throw error;
			return false;
		}
	}

	function publishSignIn(
		member: SlackMember,
		expectedLink?: FeedrLink,
		homeHash?: string,
	) {
		const prompt = signIns.getPrompt(member, expectedLink);
		return publishHomeView(
			member.userId,
			{
				...signInView(prompt, publicOrigin, expectedLink),
				private_metadata: expectedLink?.linkId,
			},
			homeHash,
		);
	}

	// A delayed click or browser response must not restart a cancelled Feedr account switch.
	async function refreshSignIn(member: SlackMember) {
		const link = await accounts.currentLink(member);
		const pendingLink = signIns.pendingFeedrLink(member.userId);
		if (
			link &&
			!link.sessionExpired &&
			(link.linkId !== pendingLink?.linkId || pendingLink.sessionExpired)
		) {
			return false;
		}
		await publishSignIn(member, link);
		return true;
	}

	async function loadCurrentPlan({
		member,
		expectedLinkId,
		verifiedUser,
		homeHash,
		dayChange,
	}: HomeRequest) {
		const readPlan = () =>
			accounts.getMemberPlan(member, expectedLinkId, verifiedUser);
		let result =
			dayChange && expectedLinkId
				? await accounts.saveLunchSettings(member, expectedLinkId, dayChange)
				: await readPlan();
		// If the lunch changed on another device, show the new plan without
		// applying the old button to it.
		if (dayChange && result.status === "stale") result = await readPlan();
		if (result.status === "ready")
			return { plan: result.data, linkId: result.linkId };
		if (result.status === "signed-out")
			await publishSignIn(member, undefined, homeHash);
		if (result.status === "session-expired") {
			await publishSignIn(
				member,
				{
					linkId: result.linkId,
					sessionExpired: true,
				},
				homeHash,
			);
		}
		if (result.status === "unavailable") {
			await publishHomeView(
				member.userId,
				{
					...planUnavailableView(
						dayChange
							? "Couldn’t check Feedr. Your lunch hasn’t changed. Reload the plan, then choose the date again."
							: undefined,
					),
					private_metadata: result.linkId,
				},
				homeHash,
			);
		}
	}

	// An old view with no metadata must never act on the current link.
	function buttonLinkId(body: BlockButtonAction) {
		return body.view?.private_metadata ?? "";
	}

	async function getConnectionForButton(body: BlockButtonAction) {
		const member = slackMember(body.user.id);
		const link = await accounts.currentLink(member);
		if (!link) {
			await publishSignIn(member);
			return;
		}
		if (buttonLinkId(body) !== link.linkId) return;
		member.dmChannelId = link.dmChannelId;
		if (
			link.sessionExpired &&
			body.actions[0]?.action_id !== disconnectFeedrAction
		) {
			await publishSignIn(member, link);
			return;
		}
		return { member, feedrLink: link };
	}

	async function publishCheckedPlan(
		member: SlackMember,
		{ plan, linkId }: { plan: LunchPlan; linkId: string },
		homeHash?: string,
	) {
		return publishHomeView(
			member.userId,
			{ ...homeView(plan, new Date()), private_metadata: linkId },
			homeHash,
		);
	}

	async function publishHome(request: HomeRequest) {
		const result = await loadCurrentPlan(request);
		if (request.dayChange && signIns.pendingFeedrLink(request.member.userId))
			return;
		if (!result) return;
		const { member } = request;
		const published = await publishCheckedPlan(
			member,
			result,
			request.homeHash,
		);
		// Skipping Monday refreshes the cards, but the user may not have seen Tuesday.
		if (published && !request.dayChange)
			await accounts.markLunchUpdatesSeen(
				member,
				result.linkId,
				result.plan.days,
			);
	}

	async function refreshPurchaseHome(member: SlackMember, linkId: string) {
		const result = await accounts.getMemberPlan(member, linkId);
		if (result.status === "ready" && !signIns.pendingFeedrLink(member.userId))
			await publishCheckedPlan(member, { linkId, plan: result.data });
	}

	async function publishScheduledLunchPlan(
		member: SlackMember,
		result: ScheduledDraftOrderResult,
	) {
		if (result.status === "ready") {
			const publications = await Promise.allSettled([
				deliverLunchUpdates(result.data),
				!signIns.pendingFeedrLink(member.userId) &&
					publishCheckedPlan(member, {
						linkId: result.linkId,
						plan: result.data,
					}),
			]);
			for (const publication of publications) {
				if (publication.status === "rejected") throw publication.reason;
			}
			return;
		}
		if (signIns.pendingFeedrLink(member.userId)) return;
		if (result.status === "session-expired" || result.status === "unavailable")
			await publishHomeView(member.userId, {
				...(result.status === "session-expired"
					? draftOrderSchedulePausedView
					: planUnavailableView(
							"fuelr couldn’t load your lunch plan from Feedr. It will try again in a few minutes.",
						)),
				private_metadata: result.linkId,
			});
	}

	async function updateSignInHome({
		member,
		status,
		expectedLink,
		verifiedUser,
	}: SignInUpdate) {
		if (status === "connected") {
			await publishHome({ member, verifiedUser });
		} else if (status === "cancelled" && expectedLink) {
			await publishHome({ member, expectedLinkId: expectedLink.linkId });
		} else {
			await refreshSignIn(member);
		}
	}

	const addLunchNutrition = registerMenuActions(
		app,
		accounts,
		workspaceId,
		orderReviews.closeOrderReview,
		estimateNutrition,
	);

	app.event("app_home_opened", async ({ event }) => {
		if (event.tab !== "home") return;
		const member = slackMember(
			event.user,
			/^D[A-Z0-9]+$/.test(event.channel) ? event.channel : undefined,
		);
		if (signIns.pendingFeedrLink(event.user) && (await refreshSignIn(member)))
			return;
		const homeHash =
			event.view && "hash" in event.view && typeof event.view.hash === "string"
				? event.view.hash
				: undefined;
		await publishHome({ member, homeHash });
	});

	// Slack opens the URL itself. Only a stale button needs Home to change.
	app.action<BlockButtonAction>(
		connectFeedrAction,
		async ({ ack, action, body }) => {
			await ack();
			if (!action.value || !signIns.isLinkActive(action.value)) {
				await refreshSignIn(slackMember(body.user.id));
			}
		},
	);

	app.action<BlockButtonAction>(
		cancelSignInAction,
		async ({ ack, action, body }) => {
			await ack();
			const cancelledSignIn = signIns.cancel(body.user.id, action.value);
			if (cancelledSignIn) await updateSignInHome(cancelledSignIn);
			else await refreshSignIn(slackMember(body.user.id));
		},
	);

	app.action<BlockButtonAction>(openLunchPlanAction, async ({ ack }) => {
		await ack();
	});

	app.action<BlockOverflowAction>(
		lunchUpdateMenuAction,
		async ({ ack, body, action }) => {
			await ack();
			if (action.selected_option?.value !== turnOffUpdatesAction) return;
			const message = await getLunchMessage(body);
			const updatesTurnedOff =
				message &&
				(await accounts.setPrivateLunchUpdates(
					slackMember(body.user.id),
					message.linkId,
					false,
				));
			await client.views.open({
				trigger_id: body.trigger_id,
				view: lunchDialogMessage(
					updatesTurnedOff
						? "Private lunch updates are off. Your draft orders will still appear on Home."
						: "This message is out of date. Open Settings on Home to change your updates.",
					"Private lunch updates",
				),
			});
		},
	);

	for (const actionId of [
		settingsAction,
		turnOnUpdatesAction,
		turnOffUpdatesAction,
	]) {
		app.action<BlockButtonAction>(actionId, async ({ ack, body }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (!connection) return;
			const { linkId, privateLunchUpdatesEnabled } = connection.feedrLink;
			const enabled =
				actionId === settingsAction
					? privateLunchUpdatesEnabled
					: actionId === turnOnUpdatesAction;
			if (
				actionId !== settingsAction &&
				!(await accounts.setPrivateLunchUpdates(
					connection.member,
					linkId,
					enabled,
				))
			)
				return;
			await publishHomeView(body.user.id, {
				...settingsView(enabled),
				private_metadata: linkId,
			});
		});
	}

	app.action<BlockButtonAction>(officeDaysAction, async ({ ack, body }) => {
		await ack();
		const connection = await getConnectionForButton(body);
		if (!connection) return;
		const { linkId } = connection.feedrLink;
		const officeDays = await accounts.getOfficeDays(connection.member, linkId);
		if (!officeDays) return;
		await client.views.open({
			trigger_id: body.trigger_id,
			view: officeDaysView(linkId, officeDays),
		});
	});

	app.action<BlockButtonAction>(
		draftOrderScheduleAction,
		async ({ ack, body }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (!connection) return;
			const { linkId } = connection.feedrLink;
			const schedule = await accounts.getDraftOrderSchedule(
				connection.member,
				linkId,
			);
			if (!schedule) return;
			await client.views.open({
				trigger_id: body.trigger_id,
				view: draftOrderScheduleView(linkId, schedule),
			});
		},
	);

	async function saveDraftOrderSchedule(
		userId: string,
		viewId: string,
		change: ReturnType<typeof draftOrderScheduleChange>,
		hash?: string,
	) {
		if (!change) {
			await updateDialog(
				client,
				viewId,
				hash,
				lunchDialogMessage(
					`Close this dialog and reopen Settings → ${draftOrderScheduleLabel} to try again.`,
					"Changes not saved",
				),
			);
			return;
		}
		const { linkId, previous, time } = change;
		const current = await accounts
			.saveDraftOrderSchedule(slackMember(userId), linkId, previous, time)
			.catch(() => undefined);
		await updateDialog(
			client,
			viewId,
			hash,
			draftOrderScheduleResultView(
				{ timeZone: previous.timeZone, time },
				current,
			),
		);
	}

	app.view<ViewSubmitAction>(
		{ callback_id: draftOrderScheduleAction, type: "view_submission" },
		async ({ ack, body, view }) => {
			await ack({
				response_action: "update",
				view: lunchDialogMessage(
					"Saving your schedule…",
					draftOrderScheduleLabel,
				),
			});
			await saveDraftOrderSchedule(
				body.user.id,
				view.id,
				draftOrderScheduleChange(view.private_metadata, {
					values: view.state.values,
				}),
			);
		},
	);

	app.action<BlockButtonAction>(
		turnOffDraftOrderScheduleAction,
		async ({ ack, body }) => {
			await ack();
			if (body.view?.type !== "modal") return;
			await saveDraftOrderSchedule(
				body.user.id,
				body.view.id,
				draftOrderScheduleChange(body.view.private_metadata, "turn-off"),
				body.view.hash,
			);
		},
	);

	app.action<BlockButtonAction>(
		changeDayPlanAction,
		async ({ ack, body, action }) => {
			await ack();
			const dayChange = readDayPlanChange(action.value);
			const linkId = buttonLinkId(body);
			if (!dayChange || !linkId) return;
			const request = {
				member: slackMember(body.user.id),
				expectedLinkId: linkId,
				dayChange,
			} satisfies HomeRequest;
			if (body.view?.type === "modal") {
				await refreshLunchDialog(
					request,
					{ date: dayChange.date },
					body.view.id,
					body.view.hash,
				);
				return;
			}
			// A scheduled check can refresh Home while a skip is being saved.
			// Publish the new plan even when that replaced the original card.
			await publishHome(request);
		},
	);

	async function saveLunchSettings(
		member: SlackMember,
		viewId: string,
		linkId: string,
		changes: NutritionGoalChanges | WeeklyScheduleChange,
	) {
		const result = await accounts.saveLunchSettings(member, linkId, changes);
		if (result.status === "ready") {
			await updateDialog(
				client,
				viewId,
				undefined,
				"byDate" in changes
					? savedGoalsView(result.data, changes)
					: savedOfficeDaysView(result.data, changes),
			);
			if (!signIns.pendingFeedrLink(member.userId))
				await publishCheckedPlan(member, { plan: result.data, linkId });
			return;
		}
		if (result.status === "session-expired")
			await publishSignIn(member, { linkId, sessionExpired: true });
		const settingsName =
			"byDate" in changes ? nutritionGoalsLabel : officeDaysLabel;
		const message =
			result.status === "stale"
				? `This form is out of date. Close it and reopen Settings → ${settingsName}.`
				: result.status === "unavailable"
					? `fuelr couldn’t check Feedr. Reopen Settings → ${settingsName} to try again.`
					: "Reconnect Feedr from Home and try again.";
		await updateDialog(
			client,
			viewId,
			undefined,
			lunchDialogMessage(message, "Changes not saved"),
		);
	}

	app.view<ViewSubmitAction>(
		{ callback_id: officeDaysAction, type: "view_submission" },
		async ({ ack, body, view }) => {
			const submission = submittedOfficeDays(
				view.private_metadata,
				view.state.values,
			);
			if (!submission) {
				await ack({
					response_action: "update",
					view: lunchDialogMessage(
						`Close this dialog and reopen Settings → ${officeDaysLabel} to try again.`,
						"Changes not saved",
					),
				});
				return;
			}
			const { linkId, changes } = submission;
			if (changes.previousOfficeDays.join() === changes.officeDays.join()) {
				await ack();
				return;
			}
			await ack({
				response_action: "update",
				view: lunchDialogMessage(
					"Saving your office days and checking Feedr…",
					officeDaysLabel,
				),
			});
			await saveLunchSettings(
				slackMember(body.user.id),
				view.id,
				linkId,
				changes,
			);
		},
	);

	app.action<BlockButtonAction>(
		editGoalsAction,
		async ({ ack, body, action }) => {
			await ack();
			if (!action.value) return;
			const { view } = await client.views.open({
				trigger_id: body.trigger_id,
				view: goalMessage("Loading your goals…"),
			});
			if (!view?.id) throw new Error("Slack didn’t return a dialog ID.");
			const current = await loadCurrentPlan({
				member: slackMember(body.user.id),
				expectedLinkId: buttonLinkId(body),
			});
			await updateDialog(
				client,
				view.id,
				view.hash,
				current
					? editGoalsView(current.linkId, current.plan, action.value)
					: goalMessage(
							"Couldn’t load your goals. Close this dialog and check your connection on Home.",
						),
			);
		},
	);

	app.action<BlockAction>("goal_amount", async ({ ack, body, action }) => {
		await ack();
		const { view } = body;
		if (view?.callback_id !== goalEditorId) return;
		const corrected = updateGoalsView(
			view.private_metadata,
			body.state?.values ?? view.state?.values,
			action.action_id,
			action.block_id,
		);
		if (corrected) await updateDialog(client, view.id, view.hash, corrected);
	});

	app.action<BlockButtonAction | BlockStaticSelectAction>(
		/^goal_(?:scope|add(?:_\w+)?|mode_\w+|move_up|remove|restore|ignore_defaults)$/,
		async ({ ack, action, body }) => {
			await ack();
			const { view } = body;
			if (view?.callback_id !== goalEditorId) return;
			const value =
				action.type === "button" ? action.value : action.selected_option?.value;
			const updated = updateGoalsView(
				view.private_metadata,
				body.state?.values ?? view.state?.values,
				action.action_id,
				value,
			);
			await updateDialog(
				client,
				view.id,
				view.hash,
				updated ??
					goalMessage(
						`Couldn’t read these goals. Close this dialog and reopen Settings → ${nutritionGoalsLabel}.`,
					),
			);
		},
	);

	app.view<ViewSubmitAction>(
		{ callback_id: goalEditorId, type: "view_submission" },
		async ({ ack, body, view }) => {
			const submission = submittedGoals(
				view.private_metadata,
				view.state.values,
			);
			if (!submission) {
				await ack({
					response_action: "update",
					view: goalMessage(
						`Close this dialog and reopen Settings → ${nutritionGoalsLabel} to try again.`,
						"Changes not saved",
					),
				});
				return;
			}
			if (submission.invalidEditor) {
				const { invalidEditor } = submission;
				await ack({
					response_action: "update",
					view: goalEditorView(
						invalidEditor,
						invalidEditor.invalidAmounts?.[0],
					),
				});
				return;
			}
			const { linkId, changes } = submission;
			if (!changes.defaults && !changes.byDate.size) {
				await ack();
				return;
			}
			await ack({
				response_action: "update",
				view: goalMessage("Saving your goals and checking draft orders…"),
			});
			await saveLunchSettings(
				slackMember(body.user.id),
				view.id,
				linkId,
				changes,
			);
		},
	);

	app.action<BlockButtonAction>(
		privacyAction,
		async ({ ack, body, client }) => {
			await ack();
			await client.views.open({
				trigger_id: body.trigger_id,
				view: privacyView(!!estimateNutrition),
			});
		},
	);

	app.action<BlockButtonAction>(
		feedrProfileAction,
		async ({ ack, body, client }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (!connection) return;
			const { view } = await client.views.open({
				trigger_id: body.trigger_id,
				view: feedrProfileView("Checking Feedr…"),
			});
			if (!view?.id) throw new Error("Slack didn’t return a dialog ID.");
			const { member, feedrLink } = connection;
			const result = await accounts.getMemberProfile(member, feedrLink.linkId);
			if (result.status === "session-expired")
				await publishSignIn(member, {
					linkId: result.linkId,
					sessionExpired: true,
				});
			await updateDialog(
				client,
				view.id,
				view.hash,
				feedrProfileView(
					result.status === "ready"
						? result.data
						: result.status === "unavailable"
							? "Couldn’t load your Feedr profile. Close this dialog and try again."
							: "Your Feedr connection changed. Close this dialog and return to Home.",
				),
			);
		},
	);

	app.action<BlockButtonAction>(
		switchFeedrAccountAction,
		async ({ ack, body }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (connection)
				await publishSignIn(connection.member, connection.feedrLink);
		},
	);

	app.action<BlockButtonAction>(
		disconnectFeedrAction,
		async ({ ack, body }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (
				connection &&
				(await accounts.disconnect(
					connection.member,
					connection.feedrLink.linkId,
				))
			) {
				await refreshSignIn(connection.member);
			}
		},
	);

	app.action<BlockButtonAction>(refreshPlanAction, async ({ ack, body }) => {
		await ack();
		await publishHome({
			member: slackMember(body.user.id),
			expectedLinkId: buttonLinkId(body),
			homeHash: body.view?.hash,
		});
	});

	const reviewDialogId = "order_review";
	app.view<ViewClosedAction>(
		{ callback_id: reviewDialogId, type: "view_closed" },
		async ({ ack, body, view }) => {
			await ack();
			const reviewId = z.uuid().safeParse(view.external_id);
			const context = readReviewContext(view.private_metadata);
			if (!reviewId.success || !context) return;
			await orderReviews.closeOrderReview(
				{
					member: slackMember(body.user.id),
					linkId: context.linkId,
				},
				reviewId.data,
			);
		},
	);

	async function showLunchDialog(
		member: SlackMember,
		{ plan, linkId }: { plan: LunchPlan; linkId: string },
		selection: LunchSelection,
		viewId: string,
		hash?: string,
		notice?: string,
	) {
		function lunchReview(day: LunchDay | undefined, grouped = false) {
			const view = lunchDetailsView(plan.account, day, grouped);
			addLunchNutrition(view, day, linkId);
			return view;
		}
		let dialog: ModalView;
		let drafts: DraftLunch[];
		let displayedDays: LunchDay[];
		if ("date" in selection) {
			const day = plan.days.find(
				(lunch) => lunch.date.toString() === selection.date,
			);
			dialog = lunchReview(day);
			displayedDays = day ? [day] : [];
			drafts = day?.status === "draft" && !day.checkoutProblem ? [day] : [];
		} else {
			({ dialog, drafts } = groupOrderReview(
				plan,
				selection.dates,
				lunchReview,
			));
			displayedDays = drafts;
		}
		dialog.private_metadata =
			drafts.length > 1
				? JSON.stringify({
						linkId,
						dates: drafts.map((draft) => draft.date.toString()),
					})
				: linkId;
		if (notice)
			dialog.blocks.unshift({
				type: "section",
				text: { type: "plain_text", text: notice },
			});
		if (dialog.blocks.length > 100) {
			await updateDialog(
				client,
				viewId,
				hash,
				lunchDialogMessage(
					"These orders won’t fit in one Slack window. On Home, choose fewer dates to review together.",
				),
			);
			return;
		}
		if (!drafts.length) {
			if (await updateDialog(client, viewId, hash, dialog))
				await accounts.markLunchUpdatesSeen(member, linkId, displayedDays);
			return;
		}
		const owner = { member, linkId };
		const reviewId = await orderReviews.openOrderReview(
			owner,
			plan.account,
			...drafts,
		);
		if (!reviewId) {
			await updateDialog(
				client,
				viewId,
				hash,
				lunchDialogMessage(
					"Couldn’t check this lunch. Close this dialog and return to Home.",
				),
			);
			return;
		}
		let reviewDisplayed = false;
		try {
			reviewDisplayed = await updateDialog(client, viewId, hash, {
				...dialog,
				external_id: reviewId,
				callback_id: reviewDialogId,
				notify_on_close: true,
				submit: {
					type: "plain_text",
					text:
						drafts.length === 1
							? "Place order"
							: `Place ${drafts.length} orders`,
				},
			});
		} catch (error) {
			if (
				error instanceof webApi.WebAPIPlatformError &&
				error.data.error === "invalid_arguments"
			)
				await updateDialog(
					client,
					viewId,
					hash,
					lunchDialogMessage(
						"Slack couldn’t display this order review. Close this window and reopen the lunch from Home.",
					),
				);
			throw error;
		} finally {
			// Slack cannot report a close for a review it rejected.
			if (!reviewDisplayed)
				await orderReviews.closeOrderReview(owner, reviewId);
		}
		if (reviewDisplayed)
			await accounts.markLunchUpdatesSeen(member, linkId, displayedDays);
	}

	app.view<ViewSubmitAction>(
		{ callback_id: reviewDialogId, type: "view_submission" },
		async ({ ack, body, view }) => {
			const reviewId = z.uuid().safeParse(view.external_id);
			const context = readReviewContext(view.private_metadata);
			if (!reviewId.success || !context || !view.id) {
				await ack({
					response_action: "update",
					view: lunchDialogMessage(
						"This review is no longer valid. Open Home to review your lunch again.",
					),
				});
				return;
			}
			await ack({
				response_action: "update",
				view: lunchDialogMessage(
					context.dates
						? "Checking each order on Feedr. Don’t order again. You can close this window and check Home for the results."
						: "Checking your order on Feedr. Don’t order again. You can close this window and check Home for the result.",
				),
			});
			const member = slackMember(body.user.id);
			const owner = { member, linkId: context.linkId };
			const results = await orderReviews.confirmOrderReview(
				owner,
				reviewId.data,
			);
			const link = await accounts.currentLink(member);
			const [outcome] = results;
			if (link?.linkId !== owner.linkId || (!outcome && !context.dates)) {
				await updateDialog(
					client,
					view.id,
					undefined,
					lunchDialogMessage(
						"This review has closed. Check Home for the latest order status.",
					),
				);
				return;
			}
			const current = await loadCurrentPlan({
				member,
				expectedLinkId: owner.linkId,
			});
			if (current && !signIns.pendingFeedrLink(member.userId))
				await publishCheckedPlan(member, current);
			const days =
				current?.plan.days ??
				(await orderReviews.getPurchaseResults(owner, reviewId.data));
			if (context.dates) {
				await updateDialog(
					client,
					view.id,
					undefined,
					orderResultsView(owner.linkId, context.dates, results, days),
				);
				return;
			}
			if (!outcome) return;
			const day = days.find((lunch) => lunch.date.toString() === outcome.date);
			if (!current && day?.status === "purchase") {
				const receipt = purchaseView(day);
				receipt.private_metadata = owner.linkId;
				addLunchNutrition(receipt, day, owner.linkId);
				await updateDialog(client, view.id, undefined, receipt);
				return;
			}
			const message = confirmationSummary(outcome, day).message;
			const changed =
				outcome.status === "price-changed" ||
				outcome.status === "review-changed";
			if (
				current &&
				day &&
				(day.status === "purchase" ||
					day.status === "ordered" ||
					day.status === "cancelled" ||
					changed)
			) {
				await showLunchDialog(
					member,
					current,
					{ date: outcome.date },
					view.id,
					undefined,
					changed ? message : undefined,
				);
			} else {
				const resultView = lunchDialogMessage(message);
				if (
					[
						"payment-required",
						"insufficient-credit",
						"price-unavailable",
						"credit-unavailable",
					].includes(outcome.status)
				)
					resultView.blocks.push({
						type: "section",
						text: { type: "mrkdwn", text: openFeedrLink },
					});
				await updateDialog(client, view.id, undefined, resultView);
			}
		},
	);

	async function refreshLunchDialog(
		request: HomeRequest,
		selection: LunchSelection,
		viewId: string,
		dialogHash?: string,
	) {
		const result = await loadCurrentPlan(request);
		if (!result) {
			await updateDialog(
				client,
				viewId,
				dialogHash,
				lunchDialogMessage(
					"Couldn’t check this lunch. Close this dialog and return to Home.",
				),
			);
			return;
		}
		const { member } = request;
		await showLunchDialog(member, result, selection, viewId, dialogHash);
		// Keep the card behind the dialog in sync without interrupting an account switch.
		if (
			(request.homeHash || request.dayChange || "dates" in selection) &&
			!signIns.pendingFeedrLink(member.userId)
		)
			await publishCheckedPlan(member, result, request.homeHash);
	}

	app.action<BlockButtonAction>(
		chooseOrderDatesAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			const dates = orderDates.safeParse(parseSlackJson(action.value));
			if (!connection || !dates.success) return;
			await client.views.open({
				trigger_id: body.trigger_id,
				view: chooseOrderDatesView(connection.feedrLink.linkId, dates.data),
			});
		},
	);

	app.view<ViewSubmitAction>(
		{ callback_id: chooseOrderDatesAction, type: "view_submission" },
		async ({ ack, body, view }) => {
			const selection = chosenOrderDates(
				view.private_metadata,
				view.state.values,
			);
			if (!selection || !view.id) {
				await ack({
					response_action: "update",
					view: lunchDialogMessage(
						"Couldn’t read your dates. Close this window and choose dates again on Home.",
					),
				});
				return;
			}
			if (!selection.dates.length) {
				await ack({
					response_action: "errors",
					errors: { dates_0: "Choose at least one date." },
				});
				return;
			}
			await ack({
				response_action: "update",
				view: lunchDialogMessage("Checking Feedr…"),
			});
			await refreshLunchDialog(
				{
					member: slackMember(body.user.id),
					expectedLinkId: selection.linkId,
				},
				{ dates: selection.dates },
				view.id,
			);
		},
	);

	app.action<BlockButtonAction>(
		reviewLunchUpdateAction,
		async ({ ack, body }) => {
			await ack();
			const { view } = await client.views.open({
				trigger_id: body.trigger_id,
				view: lunchDialogMessage("Checking Feedr…"),
			});
			if (!view?.id) return;
			const message = await getLunchMessage(body);
			const member = slackMember(body.user.id, body.channel?.id);
			const lunchPlan =
				message &&
				(await loadCurrentPlan({ member, expectedLinkId: message.linkId }));
			if (
				!message?.datesToReview.length ||
				!lunchPlan ||
				!(await getLunchMessage(body))
			) {
				await updateDialog(
					client,
					view.id,
					view.hash,
					lunchDialogMessage(
						message && !lunchPlan
							? "Couldn’t check Feedr. Open Home to check your connection and try again."
							: outdatedLunchUpdateNotice,
					),
				);
				return;
			}
			const [firstDate, ...moreDates] = message.datesToReview;
			if (!firstDate) return;
			const selection = moreDates.length
				? {
						dates: lunchPlan.plan.days
							.filter(
								(day) =>
									!isReadyToOrder(day) ||
									message.datesToReview.includes(day.date.toString()),
							)
							.map((day) => day.date.toString()),
					}
				: { date: firstDate };
			await showLunchDialog(member, lunchPlan, selection, view.id, view.hash);
		},
	);

	for (const actionId of [lunchDetailsAction, reviewAllOrdersAction])
		app.action<BlockButtonAction>(
			actionId,
			async ({ ack, action, body, client }) => {
				await ack();
				const connection = await getConnectionForButton(body);
				if (!connection) return;
				let selection: LunchSelection;
				if (actionId === reviewAllOrdersAction) {
					selection = { dates: "all" };
				} else {
					const date = z.iso.date().safeParse(action.value);
					if (!date.success) return;
					selection = { date: date.data };
				}
				const request = {
					member: connection.member,
					expectedLinkId: connection.feedrLink.linkId,
				};
				if (body.view?.type === "modal") {
					await refreshLunchDialog(
						request,
						selection,
						body.view.id,
						body.view.hash,
					);
					return;
				}
				// Slack gives the app three seconds to open the dialog. Feedr can take longer.
				const { view } = await client.views.open({
					trigger_id: body.trigger_id,
					view: lunchDialogMessage("Checking Feedr…"),
				});
				if (!view?.id) throw new Error("Slack didn’t return a dialog ID.");
				await refreshLunchDialog(
					{
						...request,
						homeHash: body.view?.hash,
					},
					selection,
					view.id,
					view.hash,
				);
			},
		);

	app.action<BlockButtonAction>(
		homeHelpAction,
		async ({ ack, body, client }) => {
			await ack();
			if (!(await getConnectionForButton(body))) return;
			await client.views.open({ trigger_id: body.trigger_id, view: homeHelp });
		},
	);

	app.error(async (error) => {
		// Let Bolt reject unauthorized requests before it acknowledges them.
		if (error instanceof AuthorizationError) throw error;
		const code =
			error instanceof webApi.WebAPIPlatformError
				? error.data.error
				: error.code;
		console.error("Slack request failed.", code);
	});

	return {
		updateSignInHome,
		workspaceId,
		homeUrl: slackHomeUrl,
		refreshPurchaseHome,
		publishScheduledLunchPlan,
		deliverLunchUpdates,
		start: app.start.bind(app),
		async stop() {
			await app.stop();
			await Promise.allSettled(activeListeners);
		},
	};
}
