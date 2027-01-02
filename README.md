# fuelr

fuelr is a Slack app for planning and ordering office lunches on Feedr. It prepares drafts automatically and sends each order to Feedr only after the user confirms it.

## Local development

Use npm with the exact Node.js version in [`.nvmrc`](.nvmrc). With nvm, run `nvm install` from the repository root on first setup and whenever the version changes. Run `nvm use` in each new terminal.

Use [Docker Compose](https://docs.docker.com/compose/install/) to run PostgreSQL locally.

- **Docker Desktop** includes Compose. Open the app and wait for Docker to start.
- If you use **Docker Engine on Linux** directly, make sure the engine is running and the Compose plugin is installed.

From the repository root, install dependencies, start PostgreSQL, and run the checks. These commands require no Slack or Feedr credentials.

```sh
npm ci
docker compose up -d --wait postgres
npm run check
```

`npm run check` runs Biome, the TypeScript compiler, and all tests. Tests use fictional accounts and lunches. They simulate Slack, Feedr, and OpenAI responses and exercise the same sign-in form and database schema as the running app. Use `npm run fix` to apply Biome’s automatic fixes.

| Command                    | Test files                      | Requires PostgreSQL |
| -------------------------- | ------------------------------- | ------------------- |
| `npm run test:unit`        | `test/unit/**/*.test.ts`        | No                  |
| `npm run test:integration` | `test/integration/**/*.test.ts` | Yes                 |
| `npm test`                 | `test/**/*.test.ts`             | Yes                 |

Compose runs PostgreSQL on `127.0.0.1:5432`. The integration tests create and drop their own databases on that instance and ignore the app’s `DATABASE_URL`. Stop PostgreSQL with `docker compose stop postgres` to keep local data between sessions.

### Production image

With Docker running, build the image from the repository root.

```sh
npm run build:image
```

CI builds the same image, compares its Node.js version with the runner’s, and runs `npm run test:integration` inside the container. To upgrade Node.js, change the full version in `.nvmrc`, run `nvm install`, repeat the local checks, and rebuild the image.

Point the host’s health check at `GET /health` on `PORT` (default `3000`). Once startup succeeds, it returns HTTP 200 and `{"status":"ok"}`. The check makes no external requests.

On `SIGTERM` or `SIGINT`, fuelr stops accepting new requests and waits for active Slack handlers and order checks to finish. The host sets the deadline for forced termination.

## Slack app setup

Use a Slack workspace where you can install a development app, or [create a test workspace](https://slack.com/help/articles/206845317-Create-a-Slack-workspace).

**Signing in from Slack connects a real Feedr account.** Use an authorised account with email and password sign-in. fuelr sends the password to Feedr’s sign-in service and stores the encrypted session. It reads the company and user IDs from Feedr. Never put a Feedr password in Slack or `.env`.

**Place order sends a real order.** If the result is unclear, fuelr keeps checking Feedr without submitting the order again. Keep the database and session key intact so checks can resume after a restart.

### Expose the local server over HTTPS

Slack sends events and button clicks to `/slack/events`. Browsers submit the sign-in form to `/connect/` on the same host. Use a company-approved HTTPS endpoint and disable request and response body capture on the tunnel, proxy, and any logging tools. Forward the endpoint to `http://127.0.0.1:3000`. If you set `PORT` in `.env`, use that port instead.

For example, install `cloudflared` (`brew install cloudflared` on macOS) and run a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) in a separate terminal. Check that the port is free first. The tunnel makes the service on that port publicly accessible.

```sh
cloudflared tunnel --url http://127.0.0.1:3000
```

Leave the tunnel running and copy the HTTPS address it prints.

### Register and install the Slack app

1. Open [Your Apps](https://api.slack.com/apps), choose **Create New App → From a manifest**, and select the test workspace.
2. Paste [`slack-manifest.json`](slack-manifest.json) into Slack’s JSON editor. In the pasted copy, replace both `<PUBLIC_HTTPS_URL>` placeholders with the HTTPS address printed by your tunnel, without a trailing slash. Keep `/slack/events` on both URLs.
3. Review the permissions and create the app. fuelr uses `chat:write` to send private lunch updates and remove outdated buttons. If Slack doesn’t confirm delivery, fuelr uses [`im:history`](https://docs.slack.dev/reference/methods/conversations.history/) to look for the original message in the app’s DM before retrying.
4. Under **OAuth & Permissions**, choose **Install to Workspace → Allow**.

For an existing app, update **App Manifest** with the same two request URLs. Reinstall the app after adding permissions and check that the token in `.env` still matches.

### Set the Slack app’s appearance

The [Slack manifest](https://docs.slack.dev/reference/app-manifest/#display) contains the descriptions and background colour for the app.

Under **Basic Information → Display Information**, upload [`assets/slack-icon.png`](assets/slack-icon.png) as the app icon. To change the icon, edit [the SVG](assets/slack-icon.svg) and export a 1024 × 1024 PNG.

### Configure and start fuelr

Create `.env` in the repository root. Git ignores this file. The database credentials below are for local development only.

```dotenv
FUELR_PUBLIC_URL=<PUBLIC_HTTPS_URL>
DATABASE_URL=postgresql://fuelr:local-only@127.0.0.1:5432/fuelr
FUELR_SESSION_KEY=<SESSION_KEY_HEX>
SLACK_APP_ID=<SLACK_APP_ID>
SLACK_BOT_TOKEN=<BOT_USER_OAUTH_TOKEN>
SLACK_SIGNING_SECRET=<SIGNING_SECRET>
```

Set `FUELR_PUBLIC_URL` to the same HTTPS address you used in the manifest, without `/slack/events`. In the same Slack app, copy the **App ID** (starts with `A`) and **Signing Secret** from **Basic Information → App Credentials**, and the **Bot User OAuth Token** from **OAuth & Permissions**.

fuelr uses `FUELR_SESSION_KEY` to encrypt Feedr sessions before storing them in PostgreSQL. It derives a separate key to detect changes to Feedr restrictions without storing the user’s allergy and dietary preference lists. Run `openssl rand -hex 32` once and replace `<SESSION_KEY_HEX>` with its output. Keep the key private and separate from the database. Changing or losing it makes saved sessions unreadable.

**Optional nutrition estimates.** Set `OPENAI_API_KEY` to an OpenAI project API key to estimate missing figures with [GPT-6.2 Sol](docs/evaluations/nutrition-estimates.md). This enables paid requests for the whole installation. fuelr sends menu names, categories, descriptions, and published nutrition figures to the model. It keeps credentials, account details, goals, and saved Feedr restrictions out of the model. Leave the key unset to use only Feedr’s figures.

Choose one way to run fuelr. Both use the same `.env` file and local PostgreSQL data. fuelr applies pending migrations before accepting requests.

**Run Node.js directly** for development. After [installing dependencies](#local-development), start PostgreSQL and fuelr.

```sh
docker compose up -d --wait postgres
npm start
```

**Run both services in Docker** to try the [production image](#production-image). Build it on first use and after code changes. Compose waits for PostgreSQL to accept connections before starting fuelr.

```sh
npm run build:image
docker compose up
```

Compose sets the database host to `postgres` inside Docker and forwards the local port (`PORT`, default `3000`) to fuelr. To run in the background and wait for `/health` to succeed, use `docker compose up -d --wait`. Stop both services with `docker compose stop`.

### Verify the integration

Once fuelr is listening, return to **App Manifest** in the Slack app settings and [verify the event request URL](https://docs.slack.dev/reference/app-manifest/#settings). Retry if Slack attempted verification before the server started.

Open **Apps → fuelr → Home** in Slack. Choose **Connect Feedr**, type or paste the private code from Home into the browser, and sign in to Feedr. If Slack doesn’t open automatically, choose **Back to Slack**. Check the name, company, and office in **Home**.

The connection applies to all devices signed in to the same Slack account and survives a restart. Use **Home → Settings** to switch accounts or disconnect.

Stop the tunnel before stopping fuelr. If the public address changes, update `FUELR_PUBLIC_URL` and restart fuelr. Update the request URLs under **Event Subscriptions** and **Interactivity & Shortcuts**, then verify the event URL again. The app and credentials can be reused.
