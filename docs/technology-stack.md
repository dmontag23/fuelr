# What should fuelr run on?

**Technology stack · Approved 18 December 2026** · Updated 19 December 2026 · [User stories](user-stories.md#review-index) · [Architecture](architecture.md) · [Domain model](domain-model.md) · [Application logic](application-logic.md#operations)

**One codebase, two independent installations.** UnlikelyAI and Sierra will each run their own copy of fuelr. Each company controls its Slack app, service, database, and credentials.

[Ownership](#ownership) · [Technology choices](#choices) · [Office time](#office-time) · [Stored data](#data) · [Checks](#proof) · [£0 checkout](#checkout)

<a id="ownership"></a>

## Who operates each installation?

Assume one Slack workspace per company. Each team creates an internal app from the same [Slack manifest], a file describing the features and permissions.

| Reuse at both companies                                               | Keep separate at each company                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Code, container image, Slack manifest, database migrations, and tests | Slack app, database, Feedr sessions, credentials, logs, and backups |

Hosting everyone together saves one deployment. It also makes one operator responsible for both companies’ data. Separate installations let either team upgrade or shut down independently.

**At UnlikelyAI**, ask someone staying on the team to install the app and add a second collaborator. Slack may [uninstall the app when the installer leaves][Slack lifecycle]. Check that the team can deploy, rotate credentials, and restore a backup without your account. Until someone takes ownership, I’d use sample data.

**At Sierra**, confirm that the office uses Feedr and that the company allows the Slack app, storage of Feedr sessions, an always-on container, and PostgreSQL. Leave the hosting platform, secret manager, and language provider to each team.

<a id="choices"></a>

## Which tools will we use?

| What fuelr needs                      | Decision                                                      | Why                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Slack, sign-in page, and terminal API | TypeScript, [Node.js 26 LTS], and Slack Bolt                  | Bolt’s [Express receiver] can serve all three in one process.                                                                                                                                                                                                                                                                                                                                                                        |
| Terminal and desktop                  | A small TypeScript client                                     | The service plans lunch. A local helper delivers [desktop alerts](user-stories.md#case-09) with the terminal closed.                                                                                                                                                                                                                                                                                                                 |
| Feedr requests                        | Node’s [fetch] and [Zod]                                      | Validate incoming data. A missing price must never become £0.                                                                                                                                                                                                                                                                                                                                                                        |
| Reviews and pending changes           | Managed PostgreSQL with [Kysely] for queries and [migrations] | A short [transaction] lets only one confirmation mark a change as pending.                                                                                                                                                                                                                                                                                                                                                           |
| Daily preparation                     | One timer inside the service                                  | Use Node’s [Temporal date and time API][Temporal] with the office’s time zone, such as `Europe/London`. Record due work in PostgreSQL so it survives restarts.                                                                                                                                                                                                                                                                       |
| Messages and nutrition estimates      | An optional language service                                  | fuelr checks the model’s suggestions. [Menus and buttons](user-stories.md#case-06) work without it.                                                                                                                                                                                                                                                                                                                                  |
| Deployment                            | One [container image]                                         | Each team supplies its own configuration. The shared code needs no company-specific packages.                                                                                                                                                                                                                                                                                                                                        |

**Why TypeScript?** The service and terminal can share definitions of a draft and a review. Bolt already provides the HTTP routes we need. Python with FastAPI and [Bolt for Python] is a close alternative if the long-term maintainers prefer it.

**Why PostgreSQL?** [SQLite] would work on one machine with a persistent disk. Managed PostgreSQL can add a hosting bill. In return, we can use managed backups and replace the application container without moving a database file.

**Why just a timer?** A [workflow engine] can resume interrupted work. It still can’t tell us whether Feedr accepted an order before a connection failed. We need to record that uncertainty and check Feedr either way. The service’s timer can handle those checks.

**How does Slack reach fuelr?** Use [signed HTTPS requests]. [Acknowledge button presses within three seconds][Slack acknowledgement], then check Feedr. Only Feedr can confirm the order. If the company blocks inbound requests, [Socket Mode] lets fuelr connect out to Slack. The sign-in page and terminal API still need to be reachable by users.

<a id="office-time"></a>

## What happens when you travel?

**Prepare on office time. Send the summary when it’s ready.** The delivery office sets the time zone for [“today”](user-stories.md#case-04) and the daily start time. A 09:00 start stays at 09:00 through daylight saving changes. Travel leaves your office days and [ordering deadlines][Feedr deadlines] unchanged.

In the [New York example](user-stories.md#case-09), fuelr sends the summary at 09:02 in London. That’s 04:02 in New York. You can silence the alert while you sleep.

| Where | What to set |
| --- | --- |
| Slack | In **Preferences**, set your [notification schedule][Slack quiet hours] to start at 09:00 under **Working hours**. Under **Language & region**, turn on [Set time zone automatically][Slack time zone] so those hours follow you. |
| Mac | If you also use computer notifications, use [Focus][Mac Focus] to silence them overnight. |

Quiet hours can silence other notifications too. Without them, the alert could wake you at 04:02. With them, you can open the message when you wake up. Neither setting guarantees a fresh alert at 09:00.

**Could fuelr send just the summary at 09:00 wherever I am?** That would be a future setting. Slack supports [scheduled messages][Slack scheduled messages]. If [fuelr waits until 09:00 local time](application-logic.md#notifications), it can check whether you still need the message before sending it. That works for both Slack and desktop alerts. For now, fuelr needs only the office time zone and one timer.

<a id="data"></a>

## What should survive a restart?

The approved [data model](data-model.md) shows which records support these decisions and when fuelr can remove them.

Review a £15 bowl in Slack, add Water in the terminal, and restart fuelr. [The old button must open the £16 review](user-stories.md#case-38). Feedr has seen neither draft.

- **Keep what only fuelr knows.** Account links, [Slack thread links](data-model.md#slack-threads), preferences, schedules, the [last checked draft and timestamp](user-stories.md#case-11), edits, exact reviews, pending changes, results, and alert delivery status.
- **Recheck current facts.** Read menus, credit, restrictions, and orders from Feedr. Retain only the details needed to explain a draft, compare a review, or investigate an uncertain result.
- **Protect account access.** Encrypt reusable Feedr sessions with a [separate key] per installation. Store each key outside the database. Exclude credentials and personal details from [logs]. Never send saved Feedr restrictions to the language service.

<a id="proof"></a>

## How will we know this is enough?

Start with the [example menu](user-stories.md#review-example), a simulated Feedr service, and the [Node test runner].

| Try this                                                                                               | Expected result                                                                               |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| On 21 Dec, turn off your Mac in New York before [09:00 in London](user-stories.md#case-08).            | Start at 04:00 in New York. Send one DM when the draft is ready. No order is placed.          |
| Slack is down until 09:00 in New York. Open **Lunch plan** in the terminal at 08:00.                   | Tuesday’s draft is already there. Reading the update prevents a late DM when Slack returns.   |
| Add Water to the £15 bowl. Try the old button, then confirm the £16 review in both interfaces at once. | The old button orders nothing. The two confirmations send one order.                          |
| Let the simulator accept that order, drop its reply, and restart fuelr.                                | fuelr [checks the result](user-stories.md#case-46). It never automatically resends the order. |
| Run the same release in a second test workspace with its own database.                                 | A link or terminal session from the first installation grants no access to the second.        |

<a id="checkout"></a>

## How does fuelr decide whether to order?

**Working assumption for the first release.** Users have £0 in personal credits. fuelr counts only the employer allowance. It never requests a top-up or a card payment.

After you confirm the [£15 Chicken bowl](user-stories.md#case-34), fuelr rechecks the price and remaining allowance. Assume the rest of your review still matches.

| What Feedr shows | What fuelr does |
| --- | --- |
| £18 of employer credit | Submit the £15 order once. Expect £3 left and £0 personal cost. |
| £14 of employer credit | Stop and show the £1 shortfall. Offer **Open Feedr**. |
| Price or credit unavailable, or payment requested | Stop. Keep the draft available for review. |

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
[Bolt for Python]: https://docs.slack.dev/tools/bolt-python/reference/adapter/fastapi/index.html
[SQLite]: https://www.sqlite.org/whentouse.html
[workflow engine]: https://docs.dbos.dev/architecture
[signed HTTPS requests]: https://docs.slack.dev/authentication/verifying-requests-from-slack/
[Slack acknowledgement]: https://docs.slack.dev/tools/bolt-js/concepts/acknowledge/
[Socket Mode]: https://docs.slack.dev/apis/events-api/comparing-http-socket-mode/
[separate key]: https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html#separation-of-keys-and-data
[logs]: https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#data-to-exclude
[Node test runner]: https://nodejs.org/api/test.html
[Slack quiet hours]: https://slack.com/help/articles/214908388-Pause-your-Slack-notifications
[Slack time zone]: https://slack.com/help/articles/219889247-Manage-your-time-zone-preferences
[Mac Focus]: https://support.apple.com/en-gb/guide/mac-help/mchl613dc43f/27/mac/27
[Slack scheduled messages]: https://docs.slack.dev/reference/methods/chat.scheduleMessage/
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
