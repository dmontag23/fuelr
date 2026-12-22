# fuelr

fuelr is a TypeScript service for planning and ordering office lunches on Feedr. Slack and the terminal share one lunch plan per user. fuelr sends each order to Feedr only after the user confirms it.

## Local development

Use Node.js 26 and npm. fuelr uses Node’s built-in `Temporal` API for lunch dates. If you use nvm, run `nvm install` once from the repository root. In each new terminal, run `nvm use` from the repository to select the version in [`.nvmrc`](.nvmrc).

From the repository root, install dependencies and run the same checks as CI. These commands require no Slack or Feedr credentials.

```sh
npm ci
npm run check
```

This runs Biome, the TypeScript compiler, and the test suite. Use `npm test` to run just the tests or `npm run fix` to apply Biome’s automatic fixes.

## Slack app setup

To test fuelr in a real Slack workspace without a Feedr account, set `FUELR_MODE=sample` in `.env`. In **sample mode**, everyone sees the same [example lunch plan](src/sample-plan.ts), labelled **Sample data**. fuelr never contacts Feedr or places an order in this mode.

Use a Slack workspace where you can install apps, or [create a test workspace](https://slack.com/help/articles/206845317-Create-a-Slack-workspace).

### Expose the local server over HTTPS

Slack sends events and button clicks to the same public HTTPS endpoint, `/slack/events`. Forward an HTTPS address to `http://127.0.0.1:3000`. If you set `PORT` in `.env`, use that port instead.

For example, install `cloudflared` (`brew install cloudflared` on macOS) and run a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) in a separate terminal. Check that the port is free first. The tunnel makes the service on that port publicly accessible.

```sh
cloudflared tunnel --url http://127.0.0.1:3000
```

Leave the tunnel running and copy the HTTPS address it prints.

### Register and install the Slack app

1. Open [Your Apps](https://api.slack.com/apps), choose **Create New App → From a manifest**, and select the test workspace.
2. Paste the contents of [`slack-manifest.json`](slack-manifest.json) into the JSON editor. In the pasted copy, replace both occurrences of `https://fuelr.example.com` with the public HTTPS address, without a trailing slash. Keep the `/slack/events` path on each URL.
3. Review the permissions and create the app. [Slack requires at least one permission to enable Home](https://docs.slack.dev/surfaces/app-home/). The manifest requests `chat:write`, which lets fuelr send messages as itself.
4. Under **OAuth & Permissions**, choose **Install to Workspace → Allow**.

### Configure and start fuelr

Create `.env` in the repository root. Git ignores this file. Keep both credentials private.

```dotenv
FUELR_MODE=sample
SLACK_BOT_TOKEN=xoxb-replace-with-your-bot-token
SLACK_SIGNING_SECRET=replace-with-your-signing-secret
```

Copy the **Bot User OAuth Token** from **OAuth & Permissions** and the **Signing Secret** from **Basic Information → App Credentials**. Replace the placeholders in `.env`, then start the service.

```sh
npm start
```

### Verify the integration

Once fuelr is listening, return to **App Manifest** in the Slack app settings and [verify the event request URL](https://docs.slack.dev/reference/app-manifest/#settings). Retry if Slack attempted verification before the server started.

In Slack, open **Apps → fuelr**.

- **Home** shows **Sample data**, Monday’s draft, Tuesday’s order, and Wednesday’s unpublished menu.
- **Help** opens a dialog explaining the lunch statuses.
- **About** displays the app description.

Stop the tunnel before stopping fuelr. If the public address changes, update the request URLs under **Event Subscriptions** and **Interactivity & Shortcuts**, then verify the event URL again. The app and credentials can be reused.
