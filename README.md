# fuelr

fuelr is a TypeScript service for planning and ordering office lunches on Feedr. Slack and the terminal share one lunch plan per user. fuelr sends each order to Feedr only after the user confirms it.

## Local development

Use npm with the exact Node.js version in [`.nvmrc`](.nvmrc). With nvm, run `nvm install` from the repository root on first setup and whenever the version changes. Run `nvm use` in each new terminal.

From the repository root, install dependencies and run the checks. These commands require no Slack or Feedr credentials.

```sh
npm ci
npm run check
```

This runs Biome, the TypeScript compiler, and the test suite. Use `npm test` to run just the tests or `npm run fix` to apply Biome’s automatic fixes.

### Production image

With Docker running, build the image from the repository root.

```sh
npm run build:image
```

CI builds the same image, compares its Node.js version with the runner’s, and runs the Slack integration tests inside the container. To upgrade Node.js, change the full version in `.nvmrc`, run `nvm install`, repeat the local checks, and rebuild the image.

Point the host’s health check at `GET /health` on `PORT` (default `3000`). Once startup succeeds, it returns HTTP 200 and `{"status":"ok"}`. The check makes no external requests.

On `SIGTERM` or `SIGINT`, fuelr stops accepting new requests and waits for active Slack handlers to finish. The host sets the deadline for forced termination.

## Slack app setup

To test fuelr in a real Slack workspace without a Feedr account, set `FUELR_MODE=sample` in `.env`. In **sample mode**, each Slack user connects to a fictional account through their browser and sees the same [example lunch plan](src/sample-plan.ts), labelled **Sample data**. fuelr never contacts Feedr or places an order in this mode.

Use a Slack workspace where you can install apps, or [create a test workspace](https://slack.com/help/articles/206845317-Create-a-Slack-workspace).

### Expose the local server over HTTPS

Slack sends events and button clicks to `/slack/events`. Browsers use `/connect/` links on the same host to open and submit the sign-in form. Forward an HTTPS address to `http://127.0.0.1:3000`. If you set `PORT` in `.env`, use that port instead.

For example, install `cloudflared` (`brew install cloudflared` on macOS) and run a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) in a separate terminal. Check that the port is free first. The tunnel makes the service on that port publicly accessible.

```sh
cloudflared tunnel --url http://127.0.0.1:3000
```

Leave the tunnel running and copy the HTTPS address it prints.

### Register and install the Slack app

1. Open [Your Apps](https://api.slack.com/apps), choose **Create New App → From a manifest**, and select the test workspace.
2. Paste [`slack-manifest.json`](slack-manifest.json) into Slack’s JSON editor. In the pasted copy, replace both `<PUBLIC_HTTPS_URL>` placeholders with the HTTPS address printed by your tunnel, without a trailing slash. Keep `/slack/events` on both URLs.
3. Review the permissions and create the app. [Slack requires at least one permission to enable Home](https://docs.slack.dev/surfaces/app-home/). The manifest requests `chat:write`, which lets fuelr send messages as itself.
4. Under **OAuth & Permissions**, choose **Install to Workspace → Allow**.

### Set the Slack app’s appearance

The [Slack manifest](https://docs.slack.dev/reference/app-manifest/#display) contains the descriptions and background colour for the app.

Under **Basic Information → Display Information**, upload [`assets/slack-icon.png`](assets/slack-icon.png) as the app icon. To change the icon, edit [the SVG](assets/slack-icon.svg) and export a 1024 × 1024 PNG.

### Configure and start fuelr

Create `.env` in the repository root. Git ignores this file. Keep both credentials private.

```dotenv
FUELR_MODE=sample
FUELR_PUBLIC_URL=<PUBLIC_HTTPS_URL>
SLACK_BOT_TOKEN=<BOT_USER_OAUTH_TOKEN>
SLACK_SIGNING_SECRET=<SIGNING_SECRET>
```

Set `FUELR_PUBLIC_URL` to the same HTTPS address you used in the manifest, without `/slack/events`. Copy the **Bot User OAuth Token** from **OAuth & Permissions** and the **Signing Secret** from **Basic Information → App Credentials**. Replace the placeholders in `.env`, then start the service.

```sh
npm start
```

To run fuelr in Docker instead, [build the image](#production-image) first. The build excludes `.env`, so pass it in when you start the container.

```sh
docker run --rm --env-file .env -p 127.0.0.1:3000:3000 fuelr
```

If you set `PORT` in `.env`, replace both occurrences of `3000` with that port.

### Verify the integration

Once fuelr is listening, return to **App Manifest** in the Slack app settings and [verify the event request URL](https://docs.slack.dev/reference/app-manifest/#settings). Retry if Slack attempted verification before the server started.

Open **Apps → fuelr → Home** in Slack and choose **Connect Feedr → Continue in browser**. Enter the private code from Home to confirm your Slack account. Select **Sign in** with the prefilled sample details, then **Back to Slack**. Check that Home shows the sample lunch plan.

Stop the tunnel before stopping fuelr. If the public address changes, update `FUELR_PUBLIC_URL` and restart fuelr. Update the request URLs under **Event Subscriptions** and **Interactivity & Shortcuts**, then verify the event URL again. The app and credentials can be reused.
