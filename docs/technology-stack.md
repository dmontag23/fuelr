# Running fuelr as a Slack app

**Technology stack · 23 December 2026** · [Architecture](architecture.md) · [User stories](user-stories.md#review-index)

Each company runs its own installation for one Slack workspace. It needs an HTTPS address, an always-on application process, PostgreSQL, and a place to store secrets. Users need only Slack and a browser for sign-in.

[Ownership](#ownership) · [Technology choices](#choices) · [Slack integration](#slack) · [Office time](#office-time) · [Stored data](#data) · [Checks](#proof) · [Checkout](#checkout)

<a id="ownership"></a>

## Who operates each installation?

Each company creates an internal app from the same [Slack manifest]. Keep development, test, and production installations separate. Automated tests simulate Feedr responses. A manual sign-in through Slack connects an authorised Feedr account in the selected installation.

A member can link a Feedr account from a different company. The workspace’s installation stores the encrypted session for whichever account the member connects.

| Reuse at both companies                                               | Keep separate at each company                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Code, container image, Slack manifest, database migrations, and tests | Slack app, database, Feedr sessions, credentials, logs, and backups |

Hosting everyone together saves one deployment. It also makes one operator responsible for both companies’ data. Separate installations let either team upgrade or shut down independently.

**Before inviting users**, confirm that the company uses Feedr, approves the handling of Feedr sessions, and has named an operator. Give at least two continuing maintainers access. Slack may [uninstall an app when the installer leaves][Slack lifecycle]. Check the team can deploy, rotate secrets, and restore a backup independently.

Keep the service portable. Each team chooses its host, secret manager, and whether to enable OpenAI nutrition estimates. An approved operator can promote the tested image unchanged, supplying the target installation’s configuration.

<a id="choices"></a>

## Why these tools?

| What fuelr needs                 | Decision                                                      | Why                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slack and the sign-in page       | TypeScript, [Node.js 26][Node.js 26 LTS], and Slack Bolt      | Bolt handles signed Slack interactions. Its [Express receiver] also serves the short-lived sign-in flow and health check.                                      |
| Feedr requests                   | Node’s [fetch] and [Zod]                                      | Validate incoming data. A missing price must never become £0.                                                                                                  |
| Reviews and pending changes      | Managed PostgreSQL with [Kysely] for queries and [migrations] | A short [transaction] lets only one confirmation mark a change as pending.                                                                                     |
| Daily preparation                | One timer inside the service                                  | Use Node’s [Temporal date and time API][Temporal] with the office’s time zone, such as `Europe/London`. Record due work in PostgreSQL so it survives restarts. |
| Messages and nutrition estimates | An optional language service                                  | fuelr checks the model’s suggestions. [Menus and buttons](user-stories.md#case-06) work without it.                                                            |
| Deployment                       | One [container image]                                         | Each team supplies its own configuration. The shared code needs no company-specific packages.                                                                  |

**Why TypeScript?** TypeScript checks views, events, and interactions against the Slack SDK’s types. Validate incoming payloads at runtime. Keep Slack-specific types at the edge so the planner can be tested directly with the [example menu](user-stories.md#review-example). Pin the exact Node.js version in [`.nvmrc`](../.nvmrc) for development, CI, and the container.

**Why PostgreSQL?** [SQLite] would work with one process and a persistent disk. PostgreSQL gives concurrent requests a common place to claim a confirmation, supports managed backups, and lets the host replace the application container independently.

**Why one timer?** Due times and unfinished work already live in PostgreSQL. A check for due rows handles daily runs, retries, and recovery. A separate scheduler couldn’t determine whether Feedr accepted an order after a lost reply.

<a id="slack"></a>

## How does Slack reach fuelr?

Use [signed HTTPS requests] at `/slack/events`. Check the app and workspace, validate incoming data, and identify the member from Slack. Serve browser sign-in at `/connect/` on the same host. The browser gets no reusable Feedr session. Use `/health` for the host’s own checks.

| Need                        | Slack support                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A private plan              | On [`app_home_opened`](https://docs.slack.dev/reference/events/app_home_opened/), check for the Home tab. [Publish the view](https://docs.slack.dev/reference/methods/views.publish/) for that member. Publish after saved changes too. Prevent a slower refresh from replacing a newer view.                                                                |
| Questions and replies       | Enable the writable [Messages tab](https://docs.slack.dev/reference/app-manifest/). Subscribe to [`message.im`](https://docs.slack.dev/reference/events/message.im/) with `im:history`. Use `chat:write` to answer in the private thread. Ignore bot echoes and message edits. Deduplicate [Events API](https://docs.slack.dev/apis/events-api/) deliveries. |
| Mentions in shared channels | Subscribe to [`app_mention`](https://docs.slack.dev/reference/events/app_mention/) with `app_mentions:read` when introducing the private redirect. A mention gets a link to the private conversation. No channel history access is needed.                                                                                                                   |
| Previews and confirmations  | [Acknowledge][Slack acknowledgement] promptly. An ordinary message gets a button to open a [dialog](https://docs.slack.dev/surfaces/modals/). Use the button’s [single-use trigger](https://docs.slack.dev/interactivity/handling-user-interaction/) within three seconds. Open a loading view first if needed.                                              |
| Private updates             | [Post to the app’s DM](https://docs.slack.dev/reference/methods/chat.postMessage/) and respect [retry delays](https://docs.slack.dev/apis/web-api/rate-limits/). Save the message reference to [remove obsolete actions](https://docs.slack.dev/reference/methods/chat.update/).                                                                             |

Add each permission with its first use. Keep credentials, personal facts, and order terms out of button values. Use opaque references and verify their ownership on every action.

**If a summary’s delivery is uncertain**, use the private conversation ID from Slack and an opaque group reference in a [block ID](https://docs.slack.dev/reference/block-kit/blocks/actions-block/) to find fuelr’s own message in [DM history](https://docs.slack.dev/reference/methods/conversations.history/). Limit the lookup to that send window. Discard the contents after checking. Verify this recovery path in Slack before relying on it. A lost acknowledgement can still leave delivery uncertain, so keep Home up to date independently.

<a id="office-time"></a>

## What happens when you travel?

[Daily preparation](user-stories.md#case-08), “today”, and [ordering deadlines][Feedr deadlines] follow the delivery office. Store the chosen local time and the office’s time zone. Recalculate the next run using the local date so 09:00 stays at 09:00 through clock changes.

In the [New York example](user-stories.md#case-09), the 09:02 London summary arrives in Slack at 04:02 in New York. Slack’s [notification schedule][Slack quiet hours] and [time zone settings][Slack time zone] control when devices alert the user. Ending quiet hours does not trigger a second message from fuelr.

The [delivery step](application-logic.md#notifications) runs after preparation. A future setting to delay a summary could change when delivery is due, then recheck its contents before sending. The planner would still follow the office clock.

<a id="data"></a>

## What should survive a restart?

The [data model](data-model.md#tables) specifies what to retain and when to remove it. Each installation encrypts its reusable Feedr sessions with a [separate key] outside the database. Keep passwords, tokens, request bodies, and private lunch and profile details out of [logs]. Never send saved Feedr restrictions to the language service.

A restart may end an unfinished sign-in or editor preview. It must preserve a saved draft, a thread’s date, the exact terms of an open review, pending messages, and evidence of any write that might have reached Feedr.

<a id="proof"></a>

## How do we check the integration?

Test the lunch rules with the [Node test runner], simulated Feedr, and a controlled clock. Test transactions against real PostgreSQL. Exercise the Slack boundary with signed event fixtures and a test app in Slack.

| Try this                                                  | Expected result                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Open Home, then Messages, as two members.                 | Each sees only their own plan. Opening Messages doesn’t count as reading Home. |
| Replay a message or double-submit a review.               | One edit or one order attempt.                                                 |
| Delay a morning message and open Home.                    | Changes shown in Home are omitted on retry.                                    |
| Drop Feedr’s reply and restart.                           | fuelr [checks the order](user-stories.md#case-46) without resubmitting it.     |
| Run the same image against two independent installations. | A sign-in link or Slack action from one grants no access to the other.         |

<a id="checkout"></a>

## How does fuelr decide whether to order?

**Working assumption for the first release.** Users have £0 in personal credits. fuelr counts only the employer allowance. It never requests a top-up or a card payment.

After you confirm the [£15 Chicken bowl](user-stories.md#case-34), fuelr rechecks the price and remaining allowance. Assume the rest of your review still matches.

| What Feedr shows                                  | What fuelr does                                                 |
| ------------------------------------------------- | --------------------------------------------------------------- |
| £18 of employer credit                            | Submit the £15 order once. Expect £3 left and £0 personal cost. |
| £14 of employer credit                            | Stop and show the £1 shortfall. Offer **Open Feedr**.           |
| Price or credit unavailable, or payment requested | Stop. Keep the draft available for review.                      |

For a [replacement](user-stories.md#case-42), check expected credit before cancelling anything, then check the actual credit again before ordering.

**What remains uncertain?** Credit could change after the last check. [Feedr’s terms, section 1.4][Feedr terms] say the user owes any excess. We don’t know whether Feedr would reject the order in that case.

fuelr checks the receipt for personal credits used and any amount due. It shows any unexpected cost. If the reply goes missing, it [checks the order without resending it](user-stories.md#case-46).

[Slack manifest]: https://docs.slack.dev/app-manifests/
[Slack lifecycle]: https://docs.slack.dev/app-management/distribution/#uninstalling-apps
[Node.js 26 LTS]: https://nodejs.org/en/about/previous-releases
[Express receiver]: https://docs.slack.dev/tools/bolt-js/concepts/custom-routes/
[fetch]: https://nodejs.org/api/globals.html#fetch
[Zod]: https://zod.dev/
[Kysely]: https://kysely.dev/docs/getting-started
[migrations]: https://kysely.dev/docs/migrations
[transaction]: https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS
[Temporal]: https://nodejs.org/en/blog/release/v26.0.0
[container image]: https://docs.docker.com/learn/content/what-is-a-container/
[SQLite]: https://www.sqlite.org/whentouse.html
[signed HTTPS requests]: https://docs.slack.dev/authentication/verifying-requests-from-slack/
[Slack acknowledgement]: https://docs.slack.dev/tools/bolt-js/concepts/acknowledge/
[separate key]: https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html#separation-of-keys-and-data
[logs]: https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#data-to-exclude
[Node test runner]: https://nodejs.org/api/test.html
[Slack quiet hours]: https://slack.com/help/articles/214908388-Pause-your-Slack-notifications
[Slack time zone]: https://slack.com/help/articles/219889247-Manage-your-time-zone-preferences
[Feedr deadlines]: https://feedrhelp.zendesk.com/hc/en-us/articles/38202699809169-How-ordering-deadlines-work
[Feedr terms]: https://feedr.co/en-gb/about/terms-and-conditions

<!-- Review notes · 18 December 2026

Ownership
I agree with this, let's solidify this decision.

Preparation time
I just thought about this now - should we give the user the ability to use the local time on their Mac too? Or perhaps instead of fixing it to a location, particularly if they are traveling? Or the the best UX to always use the location of the office where lunch will be delivered?

Checkout
How do I resolve this? If it's via a .har file, what do I need to do on Feedr?
-->
