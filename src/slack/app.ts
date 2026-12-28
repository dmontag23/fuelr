import {
	App,
	AuthorizationError,
	type BlockButtonAction,
	LogLevel,
	type Receiver,
	type ViewClosedAction,
	webApi,
} from "@slack/bolt";
import type { HomeView, ModalView } from "@slack/types";
import { z } from "zod";
import type {
	AccountAccess,
	FeedrLink,
	SlackMember,
	VerifiedFeedrUser,
} from "#src/accounts/account-access.ts";
import type {
	SignIns,
	SignInUpdate,
	SlackHomeTarget,
} from "#src/accounts/sign-in.ts";
import type { OrderReviews } from "#src/lunch/order-reviews.ts";
import type { LunchPlan } from "#src/lunch/plan.ts";
import { updateDialog } from "./dialog.ts";
import { planContext } from "./format.ts";
import {
	homeHelp,
	homeHelpAction,
	homeView,
	lunchDetailsAction,
	planUnavailableView,
	refreshPlanAction,
	settingsAction,
} from "./home.ts";
import { lunchDetailsView } from "./lunch-availability.ts";
import { registerMenuActions } from "./menu-actions.ts";
import {
	disconnectFeedrAction,
	feedrProfileAction,
	feedrProfileView,
	settingsView,
	switchFeedrAccountAction,
} from "./settings.ts";
import {
	cancelSignInAction,
	connectFeedrAction,
	signInView,
} from "./sign-in.ts";

interface SlackOptions {
	receiver: Receiver;
	botToken: string;
	accounts: Pick<
		AccountAccess,
		| "getMemberPlan"
		| "getMemberMenu"
		| "getMemberProfile"
		| "currentLink"
		| "disconnect"
	>;
	orderReviews: Pick<OrderReviews, "openOrderReview" | "closeOrderReview">;
	signIns: SignIns;
	publicOrigin: string;
}

interface HomeRequest {
	target: SlackHomeTarget;
	expectedLinkId?: string;
	verifiedUser?: VerifiedFeedrUser;
	homeHash?: string;
}

function lunchDialogMessage(text: string): ModalView {
	return {
		type: "modal",
		title: { type: "plain_text", text: "Lunch plan" },
		close: { type: "plain_text", text: "Close" },
		blocks: [planContext(text)],
	};
}

export async function createSlackApp({
	receiver,
	botToken,
	accounts,
	orderReviews,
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
			if (
				!body ||
				!("api_app_id" in body) ||
				typeof body.api_app_id !== "string" ||
				!body.api_app_id
			)
				throw new Error("Missing Slack app ID.");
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

	function homeTarget(userId: string, appId: string): SlackHomeTarget {
		return { member: { workspaceId, userId }, appId };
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
		} catch (error) {
			// The user may have opened Settings or refreshed Home while Feedr was responding.
			if (
				!(error instanceof webApi.WebAPIPlatformError) ||
				error.data.error !== "hash_conflict"
			)
				throw error;
		}
	}

	function publishSignIn(
		target: SlackHomeTarget,
		expectedLink?: FeedrLink,
		homeHash?: string,
	) {
		const prompt = signIns.getPrompt(target, expectedLink);
		return publishHomeView(
			target.member.userId,
			{
				...signInView(prompt, publicOrigin, expectedLink),
				private_metadata: expectedLink?.linkId,
			},
			homeHash,
		);
	}

	// A delayed click or browser response must not restart a cancelled Feedr account switch.
	async function refreshSignIn(target: SlackHomeTarget) {
		const link = await accounts.currentLink(target.member);
		const pendingLink = signIns.pendingFeedrLink(target.member.userId);
		if (
			link &&
			!link.sessionExpired &&
			(link.linkId !== pendingLink?.linkId || pendingLink.sessionExpired)
		) {
			return false;
		}
		await publishSignIn(target, link);
		return true;
	}

	async function loadCurrentPlan({
		target,
		expectedLinkId,
		verifiedUser,
		homeHash,
	}: HomeRequest) {
		const result = await accounts.getMemberPlan(
			target.member,
			expectedLinkId,
			verifiedUser,
		);
		if (result.status === "ready")
			return { plan: result.data, linkId: result.linkId };
		if (result.status === "signed-out")
			await publishSignIn(target, undefined, homeHash);
		if (result.status === "session-expired") {
			await publishSignIn(
				target,
				{
					linkId: result.linkId,
					sessionExpired: true,
				},
				homeHash,
			);
		}
		if (result.status === "unavailable") {
			await publishHomeView(
				target.member.userId,
				{ ...planUnavailableView, private_metadata: result.linkId },
				homeHash,
			);
		}
	}

	// An old view with no metadata must never act on the current link.
	function buttonLinkId(body: BlockButtonAction) {
		return body.view?.private_metadata ?? "";
	}

	async function getConnectionForButton(body: BlockButtonAction) {
		const target = homeTarget(body.user.id, body.api_app_id);
		const link = await accounts.currentLink(target.member);
		if (!link) {
			await publishSignIn(target);
			return;
		}
		if (buttonLinkId(body) !== link.linkId) return;
		if (
			link.sessionExpired &&
			body.actions[0]?.action_id !== disconnectFeedrAction
		) {
			await publishSignIn(target, link);
			return;
		}
		return { target, feedrLink: link };
	}

	async function publishCheckedPlan(
		member: SlackMember,
		{ plan, linkId }: { plan: LunchPlan; linkId: string },
		homeHash?: string,
	) {
		await publishHomeView(
			member.userId,
			{ ...homeView(plan, new Date()), private_metadata: linkId },
			homeHash,
		);
	}

	async function publishHome(request: HomeRequest) {
		const result = await loadCurrentPlan(request);
		if (result)
			await publishCheckedPlan(request.target.member, result, request.homeHash);
	}

	async function updateSignInHome({
		target,
		status,
		expectedLink,
		verifiedUser,
	}: SignInUpdate) {
		if (status === "connected") {
			await publishHome({ target, verifiedUser });
		} else if (status === "cancelled" && expectedLink) {
			await publishHome({ target, expectedLinkId: expectedLink.linkId });
		} else {
			await refreshSignIn(target);
		}
	}

	registerMenuActions(
		app,
		accounts,
		workspaceId,
		orderReviews.closeOrderReview,
	);

	app.event("app_home_opened", async ({ event, body }) => {
		if (event.tab !== "home") return;
		const target = homeTarget(event.user, body.api_app_id);
		if (signIns.pendingFeedrLink(event.user) && (await refreshSignIn(target)))
			return;
		const homeHash =
			event.view && "hash" in event.view && typeof event.view.hash === "string"
				? event.view.hash
				: undefined;
		await publishHome({ target, homeHash });
	});

	// Slack opens the URL itself. Only a stale button needs Home to change.
	app.action<BlockButtonAction>(
		connectFeedrAction,
		async ({ ack, action, body }) => {
			await ack();
			if (!action.value || !signIns.isLinkActive(action.value)) {
				await refreshSignIn(homeTarget(body.user.id, body.api_app_id));
			}
		},
	);

	app.action<BlockButtonAction>(
		cancelSignInAction,
		async ({ ack, action, body }) => {
			await ack();
			const cancelledSignIn = signIns.cancel(body.user.id, action.value);
			if (cancelledSignIn) await updateSignInHome(cancelledSignIn);
			else await refreshSignIn(homeTarget(body.user.id, body.api_app_id));
		},
	);

	app.action<BlockButtonAction>(settingsAction, async ({ ack, body }) => {
		await ack();
		const connection = await getConnectionForButton(body);
		if (!connection) return;
		await client.views.publish({
			user_id: body.user.id,
			view: {
				...settingsView,
				private_metadata: connection.feedrLink.linkId,
			},
		});
	});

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
			const { target, feedrLink } = connection;
			const result = await accounts.getMemberProfile(
				target.member,
				feedrLink.linkId,
			);
			if (result.status === "session-expired")
				await publishSignIn(target, {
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
				await publishSignIn(connection.target, connection.feedrLink);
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
					connection.target.member,
					connection.feedrLink.linkId,
				))
			) {
				await refreshSignIn(connection.target);
			}
		},
	);

	app.action<BlockButtonAction>(refreshPlanAction, async ({ ack, body }) => {
		await ack();
		await publishHome({
			target: homeTarget(body.user.id, body.api_app_id),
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
			const linkId = z.uuid().safeParse(view.private_metadata);
			if (!reviewId.success || !linkId.success) return;
			await orderReviews.closeOrderReview(
				{
					member: { workspaceId, userId: body.user.id },
					linkId: linkId.data,
				},
				reviewId.data,
			);
		},
	);

	app.action<BlockButtonAction>(
		lunchDetailsAction,
		async ({ ack, action, body, client }) => {
			await ack();
			const connection = await getConnectionForButton(body);
			if (!connection) return;
			// Slack gives the app three seconds to open the dialog. Feedr can take longer.
			const { view } = await client.views.open({
				trigger_id: body.trigger_id,
				view: lunchDialogMessage("Checking Feedr…"),
			});
			if (!view?.id) throw new Error("Slack didn’t return a dialog ID.");
			const result = await loadCurrentPlan({
				target: connection.target,
				expectedLinkId: connection.feedrLink.linkId,
				homeHash: body.view?.hash,
			});
			const unavailable = lunchDialogMessage(
				"Couldn’t check this lunch. Close this dialog and return to Home.",
			);
			if (!result) {
				await updateDialog(client, view.id, view.hash, unavailable);
				return;
			}
			const { plan, linkId } = result;
			const day = plan.days.find(
				(lunch) => lunch.date.toString() === action.value,
			);
			const dialog = lunchDetailsView(plan.account, day);
			dialog.private_metadata = linkId;
			if (day?.status === "draft") {
				const owner = { member: connection.target.member, linkId };
				const reviewId = await orderReviews.openOrderReview(
					owner,
					plan.account,
					day,
				);
				if (!reviewId) {
					await updateDialog(client, view.id, view.hash, unavailable);
					return;
				}
				const reviewDisplayed = await updateDialog(client, view.id, view.hash, {
					...dialog,
					external_id: reviewId,
					callback_id: reviewDialogId,
					notify_on_close: true,
				});
				if (!reviewDisplayed)
					await orderReviews.closeOrderReview(owner, reviewId);
			} else await updateDialog(client, view.id, view.hash, dialog);
			// If Feedr reports a change, the card behind the dialog should agree.
			if (body.view?.hash)
				await publishCheckedPlan(
					connection.target.member,
					result,
					body.view.hash,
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
		start: app.start.bind(app),
		async stop() {
			await app.stop();
			await Promise.allSettled(activeListeners);
		},
	};
}
