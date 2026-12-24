import { randomBytes, randomInt } from "node:crypto";
import type { SignInResult, SlackMember } from "./account-access.ts";

export interface SlackHomeTarget {
	member: SlackMember;
	appId: string;
}

interface PendingSignIn {
	target: SlackHomeTarget;
	linkToken: string;
	expiresAt: number;
	verification:
		| { code: string; attemptsLeft: number; retryReason?: SignInFailure }
		| { browserToken: string };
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

export type SignInPrompt =
	| { status: "saving" }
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
	| { action: "cancel" }
	| { action: "sign-in" | "cancel"; browserToken: string };

// Each installation serves one workspace. Only pending attempts and retry prompts live here.
export class SignIns {
	readonly #connect: (member: SlackMember) => Promise<SignInResult>;
	#statesBySlackUser = new Map<
		string,
		PendingSignIn | "saving" | SignInFailure
	>();
	#pendingByLinkToken = new Map<string, PendingSignIn>();

	constructor(connect: (member: SlackMember) => Promise<SignInResult>) {
		this.#connect = connect;
	}

	// Home needs a working link before Slack delivers the button click. Reopening
	// Home on a second device must leave the first browser's code and deadline intact.
	getPrompt(target: SlackHomeTarget): SignInPrompt {
		let state = this.#statesBySlackUser.get(target.member.userId);
		if (state === "saving") return { status: "saving" };
		if (typeof state === "object" && hasExpired(state)) {
			this.#pendingByLinkToken.delete(state.linkToken);
			state = "expired";
		}
		if (typeof state !== "object") state = this.#issueLink(target, state);

		// Slack never receives the token that completes the browser sign-in.
		const { linkToken, expiresAt, verification } = state;
		return "code" in verification
			? {
					status: "awaiting-code",
					linkToken,
					expiresAt,
					code: verification.code,
					retryReason: verification.retryReason,
				}
			: { status: "awaiting-feedr", linkToken, expiresAt };
	}

	#issueLink(target: SlackHomeTarget, retryReason?: SignInFailure) {
		const signIn: PendingSignIn = {
			target,
			linkToken: randomBytes(32).toString("base64url"),
			expiresAt: Date.now() + 10 * 60_000,
			verification: {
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
			this.#finish(signIn, hasExpired(signIn) ? "expired" : "cancelled");
		}
	}

	isLinkActive(linkToken: string) {
		const signIn = this.#pendingByLinkToken.get(linkToken);
		return !!signIn && "code" in signIn.verification && !hasExpired(signIn);
	}

	async submit(linkToken: string, submission: SignInSubmission) {
		const signIn = this.#pendingByLinkToken.get(linkToken);
		if (!signIn) return { status: "unavailable" } as const;
		if (hasExpired(signIn)) return this.#finish(signIn, "expired");

		const { verification } = signIn;
		if ("browserToken" in submission) {
			if (
				!("browserToken" in verification) ||
				submission.browserToken !== verification.browserToken
			) {
				return { status: "unavailable" } as const;
			}
			if (submission.action === "cancel")
				return this.#finish(signIn, "cancelled");

			// Consume the form synchronously, before a duplicate request can arrive.
			this.#pendingByLinkToken.delete(linkToken);
			this.#statesBySlackUser.set(signIn.target.member.userId, "saving");
			try {
				return this.#finish(signIn, await this.#connect(signIn.target.member));
			} catch {
				console.error("Could not save the Feedr account.");
				return this.#finish(signIn, "save-failed");
			}
		}

		if (!("code" in verification)) {
			return { status: "unavailable" } as const;
		}
		if (submission.action === "cancel")
			return this.#finish(signIn, "cancelled");
		if (submission.code !== verification.code) {
			verification.attemptsLeft -= 1;
			if (!verification.attemptsLeft) {
				return this.#finish(signIn, "too-many-attempts");
			}
			return { status: "wrong-code" } as const;
		}

		// Replace the code before awaiting Slack, so only one form can win.
		const browserToken = randomBytes(32).toString("base64url");
		signIn.verification = { browserToken };
		return {
			status: "awaiting-feedr",
			target: signIn.target,
			browserToken,
		} as const;
	}

	#finish(signIn: PendingSignIn, status: SignInResult | SignInFailure) {
		this.#pendingByLinkToken.delete(signIn.linkToken);
		const slackUserId = signIn.target.member.userId;
		if (status === "connected" || status === "superseded") {
			this.#statesBySlackUser.delete(slackUserId);
		} else {
			this.#statesBySlackUser.set(slackUserId, status);
		}
		return { status, target: signIn.target };
	}
}
