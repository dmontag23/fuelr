import { hash } from "node:crypto";
import { type ErrorRequestHandler, Router, urlencoded } from "express";
import type {
	SignInSubmission,
	SignIns,
	SlackHomeTarget,
} from "#src/accounts/sign-in.ts";
import { sampleFeedrAccount } from "#src/sample-feedr-data/account.ts";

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
header { display: flex; align-items: center; justify-content: space-between; color: #10654d }
strong { font-size: 1.35rem; letter-spacing: -.05em }
small { background: #edf6ef; padding: .2rem .6rem; border-radius: .5rem }
h1 { margin: 1.6rem 0 .4rem; font-size: 1.55rem; letter-spacing: -.03em; text-wrap: balance }
p { margin: 0 0 1.25rem; color: #465852 }
label { font-weight: 600 }
input, button, a { display: block; width: 100%; padding: .75rem; border-radius: .55rem; font: inherit; text-align: center }
input { border: 1px solid #647d73; margin: .45rem 0 1.2rem }
input[name=code] { font-size: 1.4rem; letter-spacing: .3em }
input:disabled { text-align: left; color: #465852; background: #f4f7f4; border-color: #dce5df; opacity: 1 }
button, a { border: 0; background: #10654d; color: white; cursor: pointer; text-decoration: none; font-weight: 600 }
button:hover, a:hover { background: #0c513e }
button[value=cancel] { margin-top: .35rem; color: #10654d; background: white }
button[hidden] { display: none }
[role=alert] { color: #a1281b; margin: 0 0 .75rem }
@media (max-width: 28rem) { main { margin: 1rem; padding: 1.25rem } }
</style>
</head>
<body><main>
<header><strong>fuelr</strong><small>Sample data</small></header>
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
const codeScriptHash = hash("sha256", checkCodeOnEntry, "base64");

function slackCodeForm(wrongCode = false) {
	return page(
		"Confirm your Slack account",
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

function sampleFeedrAccountForm(browserToken: string) {
	// Sample fields have no names and can't be edited or submitted.
	return page(
		"Sign in to Feedr",
		`
<p>${sampleFeedrAccount.name}’s sample details are already filled in. Nothing will be sent to Feedr.</p>
<form method="post" autocomplete="off">
<input type="hidden" name="browserToken" value="${browserToken}">
<label for="email">Email</label>
<input id="email" type="email" value="${sampleFeedrAccount.email}" disabled>
<label for="password">Password</label>
<input id="password" type="password" placeholder="••••••••" disabled>
<button name="action" value="sign-in">Sign in</button>
<button name="action" value="cancel">Cancel</button>
</form>`,
	);
}

const unavailable = page(
	"This link is no longer active",
	"<p>If you already entered your code, return to the original tab to finish. Otherwise, open fuelr’s Home tab in Slack to start again.</p>",
);

const signInFailures = {
	cancelled: { status: 200, heading: "Sign-in cancelled" },
	expired: { status: 410, heading: "Your sign-in expired" },
	"too-many-attempts": { status: 429, heading: "Too many incorrect codes" },
	"save-failed": { status: 503, heading: "Couldn’t confirm your connection" },
	"already-linked": {
		status: 409,
		heading: "This Feedr account is already connected to fuelr",
	},
};

interface SlackHome {
	publishHome: (target: SlackHomeTarget) => Promise<void>;
	showSignInIfDisconnected: (target: SlackHomeTarget) => Promise<void>;
}

function parseSubmission(body: unknown): SignInSubmission | undefined {
	if (!body || typeof body !== "object" || !("action" in body)) return;
	if ("browserToken" in body) {
		if (
			(body.action === "sign-in" || body.action === "cancel") &&
			typeof body.browserToken === "string" &&
			/^[A-Za-z0-9_-]{43}$/.test(body.browserToken)
		) {
			return { action: body.action, browserToken: body.browserToken };
		}
		return;
	}
	if (body.action === "cancel") return { action: "cancel" };
	if (
		body.action === "verify" &&
		"code" in body &&
		typeof body.code === "string" &&
		slackCodePattern.test(body.code)
	) {
		return { action: "verify", code: body.code.trim().replace(" ", "") };
	}
}

export function sampleFeedrSignInRouter(
	signIns: SignIns,
	publicOrigin: string,
	slack: SlackHome,
) {
	const router = Router();
	router.use((_request, response, next) => {
		response.set({
			"Cache-Control": "no-store",
			"Referrer-Policy": "strict-origin",
			"Content-Security-Policy": `default-src 'none'; script-src 'sha256-${codeScriptHash}'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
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
		urlencoded({ extended: false, limit: "1kb", parameterLimit: 2 }),
		async (request, response) => {
			if (request.get("origin") !== publicOrigin) {
				response.sendStatus(403);
				return;
			}
			const submission = parseSubmission(request.body);
			if (!submission) {
				response.sendStatus(400);
				return;
			}

			const result = await signIns.submit(request.params.linkToken, submission);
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
							"Your Slack account is already connected",
							"<p>This sign-in is out of date. Open fuelr’s Home tab in Slack to see your current plan.</p>",
						),
					);
				return;
			}

			// A failed Home update must not undo the result or make the link reusable.
			const updateHome =
				result.status === "connected"
					? slack.publishHome
					: slack.showSignInIfDisconnected;
			await updateHome(result.target).catch(() => {
				console.error("Could not update Slack Home during sign-in.");
			});
			if (result.status === "awaiting-feedr") {
				response.send(sampleFeedrAccountForm(result.browserToken));
				return;
			}
			// Mobile browsers can ignore slack:// links. Desktop can go straight
			// to fuelr's Home tab in the workspace that started this sign-in.
			const mobileBrowser = /\b(?:Mobile|Android|iPhone|iPad)\b/i.test(
				request.get("User-Agent") ?? "",
			);
			const slackUrl = mobileBrowser
				? "https://slack.com/app/open"
				: `slack://app?team=${encodeURIComponent(result.target.member.workspaceId)}&amp;id=${encodeURIComponent(result.target.appId)}&amp;tab=home`;
			const returnLink = `<a href="${slackUrl}">Back to Slack</a>`;
			if (result.status === "connected") {
				response.send(
					page(
						"Sample account connected ✓",
						`
<p><b>${sampleFeedrAccount.name}</b><br>${sampleFeedrAccount.company} · ${sampleFeedrAccount.office}</p>
<p>You’re all set. Open <b>fuelr → Home</b> in Slack to see your lunch plan.</p>
${returnLink}`,
					),
				);
				return;
			}
			const failure = signInFailures[result.status];
			const nextStep =
				result.status === "already-linked"
					? "Disconnect it in the original Slack account first. If you can’t access that account, contact your workspace administrator."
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
