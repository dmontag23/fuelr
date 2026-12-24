import { randomBytes, randomInt } from "node:crypto";
import type {
	AccountAccess,
	SignInResult,
	SlackMember,
	VerifiedFeedrAccount,
} from "./account-access.ts";

export interface SlackHomeTarget {
	member: SlackMember;
	appId: string;
}

interface PendingSignIn {
	target: SlackHomeTarget;
	expectedLinkId?: string;
	linkToken: string;
	expiresAt: number;
	step:
		| { code: string; attemptsLeft: number; retryReason?: SignInFailure }
		| { browserToken: string }
		| { savingFeedrConnection: true };
}

function hasExpired(signIn: PendingSignIn) {
	return Date.now() >= signIn.expiresAt;
}

type SignInFailure =
	| "cancelled"
	| "expired"
	| "too-many-attempts"
	| "already-linked"
	| "save-failed";

export interface SignInUpdate {
	target: SlackHomeTarget;
	expectedLinkId?: string;
	status: SignInResult | SignInFailure | "awaiting-feedr";
}

export type SignInPrompt =
	| { status: "saving-feedr-connection" }
	| {
			status: "awaiting-code";
			linkToken: string;
			expiresAt: number;
			code: string;
			retryReason?: SignInFailure;
	  }
	| { status: "awaiting-feedr"; linkToken: string; expiresAt: number };

export type SignInSubmission =
	| { action: "verify"; code: string }
	| { action: "cancel"; browserToken?: string }
	| {
			action: "sign-in";
			browserToken: string;
			verifyAccount: (member: SlackMember) => VerifiedFeedrAccount;
	  };

// Each installation serves one workspace. Only pending attempts and retry prompts live here.
export class SignIns {
	readonly #connect: AccountAccess["connect"];
	#statesBySlackUser = new Map<string, PendingSignIn>();
	#pendingByLinkToken = new Map<string, PendingSignIn>();

	constructor(connect: AccountAccess["connect"]) {
		this.#connect = connect;
	}

	pendingFeedrAccountSwitchLinkId(slackUserId: string) {
		return this.#statesBySlackUser.get(slackUserId)?.expectedLinkId;
	}

	// Home needs a working link before Slack delivers the button click. Reopening
	// Home on a second device must leave the first browser's code and deadline intact.
	getPrompt(target: SlackHomeTarget, expectedLinkId?: string): SignInPrompt {
		let state = this.#statesBySlackUser.get(target.member.userId);
		if (!state || state.expectedLinkId !== expectedLinkId) {
			if (state) this.#pendingByLinkToken.delete(state.linkToken);
			state = this.#issueLink(target, expectedLinkId);
		}
		if ("savingFeedrConnection" in state.step)
			return { status: "saving-feedr-connection" };
		if (hasExpired(state)) {
			this.#pendingByLinkToken.delete(state.linkToken);
			state = this.#issueLink(target, expectedLinkId, "expired");
		}

		// Slack never receives the token that completes the browser sign-in.
		const { linkToken, expiresAt, step } = state;
		return "code" in step
			? {
					status: "awaiting-code",
					linkToken,
					expiresAt,
					code: step.code,
					retryReason: step.retryReason,
				}
			: { status: "awaiting-feedr", linkToken, expiresAt };
	}

	#issueLink(
		target: SlackHomeTarget,
		expectedLinkId?: string,
		retryReason?: SignInFailure,
	) {
		const signIn: PendingSignIn = {
			target,
			expectedLinkId,
			linkToken: randomBytes(32).toString("base64url"),
			expiresAt: Date.now() + 10 * 60_000,
			step: {
				code: randomInt(1_000_000).toString().padStart(6, "0"),
				attemptsLeft: 5,
				retryReason,
			},
		};
		this.#statesBySlackUser.set(target.member.userId, signIn);
		this.#pendingByLinkToken.set(signIn.linkToken, signIn);
		return signIn;
	}

	cancel(slackUserId: string, linkToken: string | undefined) {
		const signIn = linkToken && this.#pendingByLinkToken.get(linkToken);
		if (signIn && signIn.target.member.userId === slackUserId) {
			return this.#finish(signIn, "cancelled");
		}
	}

	isLinkActive(linkToken: string) {
		const signIn = this.#pendingByLinkToken.get(linkToken);
		return !!signIn && "code" in signIn.step && !hasExpired(signIn);
	}

	async submit(linkToken: string, submission: SignInSubmission) {
		const signIn = this.#pendingByLinkToken.get(linkToken);
		if (!signIn) return { status: "unavailable" } as const;
		if (hasExpired(signIn)) return this.#finish(signIn, "expired");

		const { step } = signIn;
		if ("browserToken" in submission) {
			if (
				!("browserToken" in step) ||
				submission.browserToken !== step.browserToken
			) {
				return { status: "unavailable" } as const;
			}
			if (submission.action === "cancel")
				return this.#finish(signIn, "cancelled");

			// Invalidate the link before saving so a double click can't connect twice.
			this.#pendingByLinkToken.delete(linkToken);
			signIn.step = { savingFeedrConnection: true };
			try {
				const { member } = signIn.target;
				const account = submission.verifyAccount(member);
				return this.#finish(
					signIn,
					await this.#connect(member, account, signIn.expectedLinkId),
				);
			} catch {
				console.error("Could not save the Feedr account.");
				return this.#finish(signIn, "save-failed");
			}
		}

		if (!("code" in step)) {
			return { status: "unavailable" } as const;
		}
		if (submission.action === "cancel")
			return this.#finish(signIn, "cancelled");
		if (submission.code !== step.code) {
			step.attemptsLeft -= 1;
			if (!step.attemptsLeft) {
				return this.#finish(signIn, "too-many-attempts");
			}
			return { status: "wrong-code" } as const;
		}

		// Retire the code immediately so only the first browser can finish signing in.
		const browserToken = randomBytes(32).toString("base64url");
		signIn.step = { browserToken };
		return {
			status: "awaiting-feedr",
			target: signIn.target,
			expectedLinkId: signIn.expectedLinkId,
			browserToken,
		} as const;
	}

	#finish(signIn: PendingSignIn, status: SignInResult | SignInFailure) {
		this.#pendingByLinkToken.delete(signIn.linkToken);
		const slackUserId = signIn.target.member.userId;
		const { target, expectedLinkId } = signIn;
		if (this.#statesBySlackUser.get(slackUserId) !== signIn) {
			return { status: "superseded", target, expectedLinkId } as const;
		}
		if (
			status === "connected" ||
			status === "superseded" ||
			(status === "cancelled" && expectedLinkId)
		) {
			this.#statesBySlackUser.delete(slackUserId);
		} else {
			this.#issueLink(target, expectedLinkId, status);
		}
		return { status, target, expectedLinkId };
	}
}
