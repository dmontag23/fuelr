import { randomBytes, randomInt } from "node:crypto";

interface PendingSignIn {
	linkToken: string;
	expiresAt: number;
	slackUserId: string;
	slackAppId: string;
	verification:
		| { code: string; attemptsLeft: number }
		| { browserToken: string };
}

function hasExpired(signIn: PendingSignIn) {
	return Date.now() >= signIn.expiresAt;
}

type SignInFailure = "cancelled" | "expired" | "too-many-attempts";

export type SignInPrompt =
	| { status: "welcome" | SignInFailure }
	| {
			status: "awaiting-code";
			linkToken: string;
			expiresAt: number;
			code: string;
	  }
	| { status: "awaiting-feedr"; linkToken: string; expiresAt: number };

export type SignInSubmission =
	| { action: "verify"; code: string }
	| { action: "cancel" }
	| { action: "sign-in" | "cancel"; browserToken: string };

// Each service accepts signed events from exactly one Slack workspace.
export class SignIns {
	#statesBySlackUser = new Map<
		string,
		PendingSignIn | { status: "connected" | SignInFailure }
	>();
	#pendingByLinkToken = new Map<string, PendingSignIn>();

	getState(slackUserId: string): SignInPrompt | { status: "connected" } {
		const state = this.#statesBySlackUser.get(slackUserId);
		if (!state) return { status: "welcome" };
		if ("status" in state) return state;
		if (hasExpired(state)) {
			this.#finish(state, "expired");
			return { status: "expired" };
		}

		// Slack never receives the token that completes the browser sign-in.
		const { linkToken, expiresAt, verification } = state;
		return "code" in verification
			? {
					status: "awaiting-code",
					linkToken,
					expiresAt,
					code: verification.code,
				}
			: { status: "awaiting-feedr", linkToken, expiresAt };
	}

	start(slackUserId: string, slackAppId: string) {
		const state = this.getState(slackUserId);
		if (state.status === "connected" || "linkToken" in state) return;

		const signIn: PendingSignIn = {
			linkToken: randomBytes(32).toString("base64url"),
			expiresAt: Date.now() + 10 * 60_000,
			slackUserId,
			slackAppId,
			verification: {
				code: randomInt(1_000_000).toString().padStart(6, "0"),
				attemptsLeft: 5,
			},
		};
		this.#statesBySlackUser.set(slackUserId, signIn);
		this.#pendingByLinkToken.set(signIn.linkToken, signIn);
	}

	cancel(slackUserId: string, linkToken: string | undefined) {
		const signIn = linkToken && this.#pendingByLinkToken.get(linkToken);
		if (signIn && signIn.slackUserId === slackUserId) {
			this.#finish(signIn, hasExpired(signIn) ? "expired" : "cancelled");
		}
	}

	isLinkActive(linkToken: string) {
		const signIn = this.#pendingByLinkToken.get(linkToken);
		return !!signIn && "code" in signIn.verification && !hasExpired(signIn);
	}

	submit(linkToken: string, submission: SignInSubmission) {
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
			return this.#finish(
				signIn,
				submission.action === "cancel" ? "cancelled" : "connected",
			);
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
			slackUserId: signIn.slackUserId,
			browserToken,
		} as const;
	}

	#finish(signIn: PendingSignIn, status: "connected" | SignInFailure) {
		this.#pendingByLinkToken.delete(signIn.linkToken);
		this.#statesBySlackUser.set(signIn.slackUserId, { status });
		return {
			status,
			slackUserId: signIn.slackUserId,
			slackAppId: signIn.slackAppId,
		};
	}
}
