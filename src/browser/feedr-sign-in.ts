import { hash } from "node:crypto";
import { type ErrorRequestHandler, Router, urlencoded } from "express";
import { z } from "zod";
import type { FeedrLink } from "#src/accounts/account-access.ts";
import {
	type SignInSubmission,
	type SignIns,
	type SignInUpdate,
	signInPurpose,
} from "#src/accounts/sign-in.ts";

function page(heading: string, content: string) {
	return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading} · fuelr</title>
<style>
* { box-sizing: border-box }
body { margin: 0; background: #f4f7f4; color: #192d27; font: 1rem/1.5 system-ui, sans-serif }
main { max-width: 26rem; margin: 10vh auto 0; padding: 2rem; border: 1px solid #dce5df; border-radius: 1rem; background: white }
header { color: #10654d }
strong { font-size: 1.35rem; letter-spacing: -.05em }
h1 { margin: 1.6rem 0 .4rem; font-size: 1.55rem; letter-spacing: -.03em; text-wrap: balance }
p { margin: 0 0 1.25rem; color: #465852 }
label { font-weight: 600 }
input, button, a { display: block; width: 100%; padding: .75rem; border-radius: .55rem; font: inherit; text-align: center }
input { border: 1px solid #647d73; margin: .45rem 0 1.2rem }
input[type=email], input[type=password] { text-align: left; background: white; color: inherit }
input[name=code] { font-size: 1.4rem; letter-spacing: .3em }
button, a { border: 0; background: #10654d; color: white; cursor: pointer; text-decoration: none; font-weight: 600 }
button:hover, a:hover { background: #0c513e }
button[value=cancel] { margin-top: .35rem; color: #10654d; background: white }
button[hidden] { display: none }
[role=alert] { color: #a1281b; margin: 0 0 .75rem }
@media (max-width: 28rem) { main { margin: 1rem; padding: 1.25rem } }
</style>
</head>
<body><main>
<header><strong>fuelr</strong></header>
<h1>${heading}</h1>
${content}
</main></body></html>`;
}

// A selection can include whitespace around the code or a space between groups of three.
const slackCodePattern = /^\s*[0-9]{3} ?[0-9]{3}\s*$/;

// Keep a regular submit button when the browser can't advance automatically.
const checkCodeOnEntry = `
const code = document.getElementById("code");
const verifyButton = document.getElementById("verify");
const instructions = document.getElementById("instructions");
if (code.form.requestSubmit) {
	verifyButton.hidden = true;
	code.addEventListener("input", () => {
		if (code.validity.valid) code.form.requestSubmit(verifyButton);
	});
	code.form.addEventListener("submit", (event) => {
		if (event.submitter === verifyButton) instructions.textContent = "Checking your code…";
	});
}
`;

const openSlackHomeScript =
	"window.location.assign(document.currentScript.dataset.slackHome);";

const allowedScripts = [checkCodeOnEntry, openSlackHomeScript]
	.map((script) => `'sha256-${hash("sha256", script, "base64")}'`)
	.join(" ");

function slackCodeForm(wrongCode = false) {
	return page(
		"Confirm it’s you",
		`
<p id="instructions" role="status">Enter the code from fuelr's Home screen in Slack.</p>
<form method="post">
<label for="code">6-digit code</label>
<input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="${slackCodePattern.source}" aria-describedby="instructions${wrongCode ? " error" : ""}" required autofocus${wrongCode ? ' aria-invalid="true"' : ""}>
${wrongCode ? '<p id="error" role="alert">That code didn’t match. Check the code in Slack and try again.</p>' : ""}
<button id="verify" name="action" value="verify">${wrongCode ? "Try again" : "Continue"}</button>
<button name="action" value="cancel" formnovalidate>Cancel</button>
</form>
<script>${checkCodeOnEntry}</script>`,
	);
}

function feedrAccountForm(browserToken: string, expectedLink?: FeedrLink) {
	const purpose = signInPurpose(expectedLink);
	const { heading, submitLabel } = {
		connect: { heading: "Sign in to Feedr", submitLabel: "Sign in" },
		switch: { heading: "Switch Feedr accounts", submitLabel: "Switch account" },
		reconnect: { heading: "Reconnect Feedr", submitLabel: "Reconnect Feedr" },
	}[purpose];
	const tokenField = `<input type="hidden" name="browserToken" value="${browserToken}">`;
	return page(
		heading,
		`
${purpose === "reconnect" ? "<p>Use the same Feedr account you connected in Slack.</p>" : ""}
<p>fuelr keeps an encrypted session to prepare lunches and place orders you confirm. It sends your password to Feedr’s sign-in service. Fuelr never stores your password.</p>
<form method="post">
${tokenField}
<label for="email">Feedr email</label>
<input id="email" name="email" type="email" autocomplete="username" required autofocus>
<label for="password">Feedr password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<button name="action" value="sign-in">${submitLabel}</button>
</form>
<form method="post">
${tokenField}
<button name="action" value="cancel">${purpose === "switch" ? "Cancel switch" : "Cancel"}</button>
</form>`,
	);
}

const signInFailures = {
	"invalid-credentials": {
		status: 401,
		heading: "Feedr didn’t accept that email and password",
	},
	"additional-step": {
		status: 403,
		heading: "Feedr requires an extra sign-in step",
	},
	"feedr-unavailable": {
		status: 503,
		heading: "Couldn’t verify your Feedr account",
	},
	"different-account": {
		status: 409,
		heading: "Reconnect with your original Feedr account",
	},
	cancelled: { status: 200, heading: "Sign-in cancelled" },
	expired: { status: 410, heading: "This link expired" },
	"too-many-attempts": { status: 429, heading: "Too many incorrect codes" },
	"save-failed": { status: 503, heading: "Couldn’t confirm your connection" },
	"already-linked": {
		status: 409,
		heading: "This Feedr account is already connected to fuelr",
	},
};

const browserToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const browserSubmission = z.discriminatedUnion("action", [
	z.strictObject({
		action: z.literal("verify"),
		code: z
			.string()
			.regex(slackCodePattern)
			.transform((code) => code.trim().replace(" ", "")),
	}),
	z.object({
		action: z.literal("cancel"),
		browserToken: browserToken.optional(),
	}),
	z.strictObject({
		action: z.literal("sign-in"),
		browserToken,
		email: z
			.string()
			.trim()
			.pipe(z.email({ pattern: z.regexes.html5Email })),
		password: z.string().min(1),
	}),
]) satisfies z.ZodType<SignInSubmission>;

export function feedrSignInRouter(
	signIns: SignIns,
	publicOrigin: string,
	updateSignInHome: (update: SignInUpdate) => Promise<void>,
) {
	const router = Router();
	const unavailable = page(
		"This link is no longer active",
		"<p>If you already entered your code, return to the original tab to finish. Otherwise, open fuelr’s Home tab in Slack to start again.</p>",
	);
	router.use((_request, response, next) => {
		response.set({
			"Cache-Control": "no-store",
			"Referrer-Policy": "strict-origin",
			"Content-Security-Policy": `default-src 'none'; script-src ${allowedScripts}; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
		});
		next();
	});
	router.get("/:linkToken", (request, response) => {
		// Link previews and page reloads must never consume a sign-in.
		if (!signIns.isLinkActive(request.params.linkToken)) {
			response.status(410).send(unavailable);
			return;
		}
		response.send(slackCodeForm());
	});
	router.post(
		"/:linkToken",
		urlencoded({ extended: false, limit: "8kb", parameterLimit: 4 }),
		async (request, response) => {
			if (request.get("origin") !== publicOrigin) {
				response.sendStatus(403);
				return;
			}
			const submission = browserSubmission.safeParse(request.body);
			if (!submission.success) {
				response.sendStatus(400);
				return;
			}

			const result = await signIns.submit(
				request.params.linkToken,
				submission.data,
			);
			if (result.status === "unavailable") {
				response.status(410).send(unavailable);
				return;
			}
			if (result.status === "wrong-code") {
				response.status(422).send(slackCodeForm(true));
				return;
			}
			if (result.status === "superseded") {
				response
					.status(410)
					.send(
						page(
							"This link is out of date",
							"<p>Open fuelr’s Home tab in Slack to check your connection.</p>",
						),
					);
				return;
			}

			// A failed Home update must not undo the result or make the link reusable.
			await updateSignInHome(result).catch(() => {
				console.error("Could not update Slack Home during sign-in.");
			});
			const purpose = signInPurpose(result.expectedLink);
			if (result.status === "awaiting-feedr") {
				response.send(
					feedrAccountForm(result.browserToken, result.expectedLink),
				);
				return;
			}
			const slackHomeUrl = `slack://app?team=${encodeURIComponent(result.target.member.workspaceId)}&amp;id=${encodeURIComponent(result.target.appId)}&amp;tab=home`;
			// Safari can ignore the automatic return. A tap on Slack’s HTTPS
			// link can still open the app, so show the next step immediately.
			const isMobileBrowser = /\b(?:Mobile|Android|iPhone|iPad)\b/i.test(
				request.get("User-Agent") ?? "",
			);
			const backToSlackUrl = isMobileBrowser
				? "https://slack.com/app/open"
				: slackHomeUrl;
			const returnLink = `<a href="${backToSlackUrl}">Back to Slack</a>`;
			if (result.status === "connected") {
				response.send(
					page(
						"Feedr connected ✓",
						`
<p>Open fuelr’s Home tab in Slack to see your lunch plan.</p>
${returnLink}
<script data-slack-home="${slackHomeUrl}">${openSlackHomeScript}</script>`,
					),
				);
				return;
			}
			if (purpose === "switch" && result.status === "cancelled") {
				response.send(
					page(
						"Switch cancelled",
						`<p>Your original Feedr account is still connected.</p>${returnLink}`,
					),
				);
				return;
			}
			if (purpose === "reconnect" && result.status === "cancelled") {
				response.send(
					page(
						"Reconnection cancelled",
						`<p>Open fuelr’s Home tab in Slack when you’re ready to reconnect.</p>${returnLink}`,
					),
				);
				return;
			}
			const failure = signInFailures[result.status];
			const nextStep =
				result.status === "already-linked"
					? "Disconnect it in the original Slack account first. If you can’t access that account, contact your workspace administrator."
					: result.status === "additional-step"
						? "fuelr supports email and password sign-in only. Open Feedr directly to continue."
						: "Return to fuelr’s Home tab in Slack for a new code, then choose <b>Try again</b>.";
			response
				.status(failure.status)
				.send(page(failure.heading, `<p>${nextStep}</p>${returnLink}`));
		},
	);
	// Keep malformed form data out of Express error responses and logs.
	const invalidForm: ErrorRequestHandler = (
		_error,
		_request,
		response,
		_next,
	) => {
		response.sendStatus(400);
	};
	router.use(invalidForm);
	return router;
}
