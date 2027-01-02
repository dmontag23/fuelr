# What must fuelr remember?

**Data model · 23 December 2026** · [Architecture](architecture.md) · [User stories](user-stories.md#review-index)

Start with a restart. The user has reviewed a £15 bowl on a laptop and added Water in Messages on a phone. The old review is still open. fuelr needs to recover the £16 draft, recognise the £15 review, and check with Feedr whether anything has been ordered. A copy of the Slack conversation would answer none of those questions reliably.

[Account](#account) · [Lunch](#lunch) · [Thread](#slack-threads) · [Review](#review) · [Results](#results) · [Updates](#updates) · [Retention](#retention) · [PostgreSQL](#postgres) · [Checks](#checks)

<a id="tables"></a>

## Five tables in one installation

```mermaid
flowchart LR
    accTitle: The data that survives a restart
    accDescr: An account can link to one Slack member. It owns lunches, threads, and review parts. Each update belongs to a lunch. A thread may point to one lunch. A profile review has no lunch.

    account["Account<br/>Feedr identity, Slack link,<br/>and preferences"]
    lunch["Lunch<br/>One office date"]
    thread["Slack thread<br/>Current conversation"]
    part["Review part<br/>Terms and result"]
    update["Lunch update<br/>One change to announce"]

    account -->|owns| lunch
    account -->|owns| thread
    account -->|owns| part
    thread -.->|May refer to| lunch
    part -.->|Food only| lunch
    lunch -->|Produces| update
```

| Row            | Question it answers                                        | Example                                                                        |
| -------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `account`      | Whose plan and settings apply?                             | This Slack member connected a verified Feedr account with a 50 g protein goal. |
| `lunch`        | What does the user want on this date?                      | Monday’s draft now includes Water, £16.                                        |
| `slack_thread` | Which lunch does “Add Water” refer to here?                | The user switched this conversation from Monday to Tuesday.                    |
| `review_part`  | What could this confirmation authorise, and what happened? | The Monday part covered a £15 bowl. It’s out of date.                          |
| `lunch_update` | Which changes still need a private message?                | The user has seen Monday’s change. Tuesday’s update is still due.              |

A Feedr account can have many lunches. A lunch can appear in many reviews and conversations. **An account has at most one Slack link**, so the account row can hold it directly. Slack handles devices. A second device adds no rows.

<a id="account"></a>

## How does a Slack member find their plan?

Start with a verified Slack workspace and member. The current link identifies the account. Use the verified Feedr company and user IDs to find the same account after sign-in, even if the user’s email or office changed.

| [What happened](user-stories.md#case-05)                | What to keep or change                                                                                                                                                            |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First verified sign-in                                  | Create the Slack link and encrypt the Feedr session. Set [daily draft orders](user-stories.md#case-08) to 09:00 in the delivery office’s time zone. Enable private lunch updates. |
| The session expires                                     | Invalidate the session. Keep the link, settings, and lunches. Pause work that needs Feedr until the same account reconnects.                                                      |
| A second Slack member tries to connect the same account | Refuse the link. Keep both members’ existing state private and unchanged.                                                                                                         |
| The user disconnects                                    | Remove the link and session. Clear the next check. Keep the schedule and update preference. Discard unsent messages and threads. Invalidate Undo and close unconfirmed reviews.   |
| The user switches accounts                              | Verify the target first. Disconnect the old account and link the new one in one transaction. On failure, keep the old link.                                                       |
| The user reconnects after disconnecting                 | Issue a new link ID. Restore saved choices and recheck unfinished work. Resume the schedule and private updates only if each was enabled. Never resend old updates.               |

**Why keep a link ID?** A member can switch from account A to B and back to A. Checking just the member and account would make a button from the first visit valid again. Bind actions to the link that issued them. Reject a mismatched link before showing any private details. A link ID is never proof of identity.

Discard pending sign-ins on restart. A short-lived link and code can be issued again. A successful sign-in must survive a restart. Never overwrite a newer link with a late sign-in result.

<a id="lunch"></a>

## What belongs to Monday?

Take the [£17 lunch](user-stories.md#case-28) with Lentil salad, Peas, Orange slaw, and Water. It has 48 g of protein. Your goal is 50 g. What happens when the vendor confirms that the Chicken bowl with Rice and Extra chicken has 50 g of protein?

| Who chose the food?                    | What fuelr does                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------ |
| You chose Water. fuelr chose the rest. | Keep Water. Switch to the bowl with Rice and Extra chicken for £16 in total and 50 g of protein. |
| You chose Water **and the salad**.     | Keep both. Reconsider the sides.                                                                 |

**Record who picked the vendor, each item, its quantity, and each option.** Asking for two portions sets the total at two. Allowing repeated sides lets fuelr choose how many.

<details>
<summary>Exactly what to keep for a lunch</summary>

| Keep                                                                                | Why                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Office and local date                                                               | Create a row when there’s something to remember, such as a proposal, an order, a thread link, or an exception. Otherwise a date waiting for a menu can come straight from Feedr.                            |
| Whether to follow the usual schedule, plan, skip, or wait after a full cancellation | [Skipping Monday](user-stories.md#case-33) preserves your choices. After a [website cancellation](user-stories.md#case-44), wait for **Plan this day**. A later website order is always visible.            |
| Only this date’s exceptions                                                         | “No chicken”, “Cheese is fine”, a chosen vendor, a goal change, and repeated sides on or off. Removing an exception reveals the current account setting. A strict rule survives even when there’s no draft. |
| One current proposal and why it changed                                             | Remember requests to spend spare credit and whether a snack is “for now” or “only this”. A suggested snack or unaccepted alternative stays outside the proposal.                                            |
| One previous edit                                                                   | [Undo](user-stories.md#case-32) tries to restore the previous choices against current availability. Reset clears the day’s choices. Neither restores an old order.                                          |
| Placed items and their Feedr cancellation groups as last observed                   | Detect website edits and substitutions. Two Waters may have one cancellation ID or two. Keep warnings on ordered Rice even if the proposal now uses Greens.                                                 |

Keep the vendor, delivery, Feedr item and option references, names, quantities, and prices for selected food. Two bowls with different bases count as two portions of the same main. Keep each combination of options separately. Water from two vendors represents two offers.

Keep the nutrition figures available for selected food, including ordered food that might [disappear from the menu](user-stories.md#case-21). For each figure keep the serving, source, and which options it includes. A vendor’s zero, an estimate, and an unknown value have different meanings. Calculate totals from the portions once.

</details>

<a id="slack-threads"></a>

## Which lunch does a Slack reply refer to?

Identify a private thread by its conversation ID and the [root message timestamp](https://docs.slack.dev/messaging/retrieving-messages/). A reply supplies that root as `thread_ts`. Look up the row under the current account and link. Use the linked lunch only if it still belongs to the active office and date range.

| [In one thread](user-stories.md#case-03)        | What survives a restart                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| “Add Water to Monday’s draft.”                  | Monday’s lunch ID and the revision produced by this edit.                             |
| “I meant Tuesday.”                              | Tuesday’s lunch ID. The Undo button still identifies Monday and the revision to undo. |
| “Compare Monday and Tuesday.”                   | No default date. A new request must identify its lunch.                               |
| “What would Water cost?” followed by “Tuesday.” | Tuesday’s lunch ID. The answer to “Which date?” completes that request.               |

Another thread can still point to Monday. Opening Home changes neither thread. Resolve a link against the latest saved lunch every time. An old Undo can only reverse its own edit if that revision is still current.

Keep only the current date reference, a short-lived clarification if needed, and enough information to recognise a repeated Slack event. Save a message’s edit and its processing marker in the same transaction. Retain the marker even if a comparison clears the default date. Keep just the missing choice and the interpreted request while awaiting clarification. Discard them after an answer or expiry. Once a thread has no active date, pending question, or recent delivery to recognise, remove its row. There’s no need for a transcript.

<a id="review"></a>

## Why keep the exact review?

You’ve ordered Tuesday’s £11 Lentil salad. You open a £13 review to add Peas for £2. Before confirming, you add Water. [Where you added it](user-stories.md#case-40) matters.

| Where did you add Water? | Feedr now has   | What a new confirmation would order | Total |
| ------------------------ | --------------- | ----------------------------------- | ----- |
| Feedr’s website          | Salad and Water | Peas for £2                         | £14   |
| Slack Messages           | Salad           | Peas and Water for £3               | £14   |

**The same total can authorise different purchases.** The £13 review stays fixed. Pressing its button orders nothing in either case.

A new draft lists the whole lunch. For an existing order, record just the changes you want against the last order fuelr saw. Here the only change is “one portion of Peas in total”. Buy Peas on the website and there’s nothing left to add. Cancel Water online and it stays cancelled.

For [two Waters](user-stories.md#case-41), store the total you want. If one is ordered and you want two, buy one more after confirmation. A request to remove Water sets the desired quantity to zero. Discarding the proposed change leaves the order alone.

<details>
<summary>Which details make two reviews different?</summary>

- **Food.** Keep the office, date, vendor, delivery window, existing items and cancellation groups, what to keep, cancel, and order, options, quantities, prices, employer credit, total, and expected personal cost. Include the replacement risk you saw. Store money as whole pence.
- **Profile.** Save the two lists as checked and the two lists you want. If Feedr already has both requested lists, send nothing. If the lists changed another way, show a new review.
- **Confirmation.** Compare the terms with the latest proposal and fresh Feedr facts. A [price drop](user-stories.md#case-36) or a different vendor’s £1 Water needs a new review. Moving Rice down the menu doesn’t. Recheck restrictions, stock, limits, cancellation rights, and [employer credit](technology-stack.md#checkout) even when the terms are unchanged.

</details>

**One confirmation can cover several dates.** Each date gets its own part under the same review ID. A profile change gets one part for both lists. It has no lunch.

<details>
<summary>See how two reviews fit in three rows</summary>

| Review ID | Delivery date | What you reviewed           | What happened                  |
| --------- | ------------- | --------------------------- | ------------------------------ |
| 42        | Mon 21 Dec    | Order the £15 bowl          | Feedr accepted the bowl.       |
| 42        | Tue 22 Dec    | Order the £11 salad         | No reply. Check Tuesday again. |
| 43        | None          | Add Sesame and remove Halal | You haven’t confirmed.         |

**Place 2 orders** refers to review 42. Pressing it again shows both results. It can’t order the bowl again. Review 43 has its own confirmation.

</details>

<a id="results"></a>

## What if Feedr’s reply goes missing?

The user confirms Monday and Tuesday together. Feedr accepts Monday. The service stops before the user sees Tuesday’s result.

| Last evidence saved for Tuesday                  | What happens when fuelr restarts                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| The request never started                        | Show **Order not sent**. The user can review Tuesday alone.                                 |
| Feedr refused because ordering closed            | Show **Ordering ended · No order placed**.                                                  |
| The request could have reached Feedr             | Show **Waiting for Feedr**. Check again without resending. Block another order for Tuesday. |
| Feedr accepted the bowl but didn’t mention Water | Show the bowl as ordered. Keep checking Water.                                              |
| Feedr accepted both items but omitted the price  | Show **Ordered on Feedr** and keep checking the final amount.                               |

Monday stays ordered throughout. An empty order list alone can’t resolve [an uncertain request](user-stories.md#case-46).

**A replacement takes several steps.** Save the result of each cancellation before proceeding. If Feedr cancels your £15 bowl and the £11 salad sells out, you still have the [£1 Water](user-stories.md#case-48). The review shows the salad you wanted. The result shows it was never ordered.

**A profile change affects every date.** Until fuelr can read both lists back, pause new orders across the account. If Feedr verifies Sesame but Tuesday’s menu won’t load, [only Tuesday stays blocked](user-stories.md#case-64). Retry the missing read. Never repeat the save automatically.

<a id="updates"></a>

## Who still needs a message?

At 09:02 two drafts are ready. In the same transaction that saves the lunches, record two updates with one group ID. One send covers the dates in the group that still matter. There is one Slack destination.

| What happens before or after the send              | What to keep                                                                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Slack refuses the send temporarily                 | Both updates are pending with a retry time.                                                                          |
| The user reviews Monday’s new draft before a retry | Drop Monday from the pending summary. Tuesday can still be sent.                                                     |
| Slack accepts the summary                          | Keep the message timestamp on each included date. The Slack link identifies the private conversation.                |
| A later change replaces Monday’s draft             | Retire the old message’s outdated buttons and announce the change once. An old click still checks the current lunch. |
| The user switches off updates                      | Drop pending updates. Leave saved lunches, warnings, and direct replies alone.                                       |

To remove outdated buttons, fuelr reads the original message from Slack using its timestamp. It adds a note above the original text directing the user to Home and removes the buttons. The database needs no copy of the message.

**Why separate updates from threads?** A summary starts with two dates. The user can turn its thread into a conversation about Tuesday. If Monday changes, fuelr must still be able to find the original summary. Pending updates also exist before there’s a Slack message to reply to.

Keep evidence of a [returning main offer](user-stories.md#case-31) on the lunch so clearing old updates can’t cause a second offer. For retry and outage behaviour see [sending the summary](application-logic.md#notifications).

<a id="retention"></a>

## What does fuelr forget?

| When                                                          | What fuelr can let go of                                                                                                                                                                       |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| After checking Feedr                                          | Full menus, unselected options, stock counts, current credit balances, and raw replies. Keep the amounts shown in a review. Recheck Feedr before acting.                                       |
| When an editor closes                                         | The unsaved choices. Only a successful save commits an editor’s choices.                                                                                                                       |
| When an update becomes irrelevant                             | Its pending delivery. Keep any reference still needed to retire a stale button. Keep warnings with ordered food.                                                                               |
| When a profile review closes unused or its result is verified | The detailed before and after lists. Keep unresolved changes until both lists can be checked.                                                                                                  |
| After the delivery day                                        | Clear that date from threads. Release settled lunch details, previous edits, and updates. Keep the lunch ID while a review refers to it. Retire a review after its last date and final result. |

**Keep preferences, upcoming lunches, skipped dates, and evidence of unresolved requests after disconnecting.** Stop issuing new requests on the old link. A response already on its way can still settle its recorded attempt. On reconnect, check the outcome before allowing a conflicting change. A missing or closed review can never authorise a request.

<a id="postgres"></a>

## PostgreSQL details

<a id="feedr-session"></a>

### Why keep the Feedr session here?

The service needs an active Feedr session to prepare lunch while the user is away. Encrypt the session before storing it. Each installation keeps its [key outside the database](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html#separation-of-keys-and-data). Never store the password.

Keeping the encrypted session on the account lets [one transaction](https://www.postgresql.org/docs/current/tutorial-transactions.html) clear access, pause scheduled checks, and discard pending messages. A secret store entry per person would require coordinating two systems.

<details>
<summary>Keys and constraints for the five tables</summary>

Each [installation](technology-stack.md#ownership) uses one Slack app in one workspace. Configure `SLACK_APP_ID` once and get the workspace ID from the bot token at startup. Check Slack’s signature, app ID, and workspace ID before looking up a member. Verify the actor and current link for callbacks. Bind sign-in completion to the same member and the original sign-in attempt.

| Table          | Key and uniqueness                                                                                   | Other data, added with the feature that uses it                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account`      | Account ID. Unique Feedr company and user pair. Unique Slack workspace and member pair while linked. | Slack link ID and start time, private conversation ID, encrypted Feedr session, preferences, plan revision, profile check, office time zone, draft order schedule, next check, and private update preference. |
| `lunch`        | Account and lunch IDs. Unique office and local delivery date within that account.                    | Revision, day rule, exceptions, proposal, previous edit, last observed Feedr order and cancellation groups, and whether a returning main has been offered.                                                    |
| `slack_thread` | Private conversation ID and root message timestamp.                                                  | Account, current link ID, optional lunch ID, revision for the last edit, pending clarification and expiry, and last processed message reference.                                                              |
| `review_part`  | Review ID and delivery date for food. A profile review has only a review ID.                         | Account ID, link ID at opening, kind, office for food, fixed terms, confirmation time, state, progress by step and item, and next check time.                                                                 |
| `lunch_update` | Notification group ID and delivery date. One current change per account, office, and date.           | Account and office IDs, change, unconfirmed Slack post and its earliest order deadline, next Slack action time, and Slack message timestamp once sent.                                                        |

**Overlapping plan checks.** The laptop starts refresh 12. Before Feedr replies, the phone starts refresh 13. The account’s `plan_revision` is now 13. Only refresh 13 can save its result. Take a [short lock](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS) when checking the revision and saving, so a slow Feedr request can’t hold up a disconnect. Use [Slack’s view hash](https://docs.slack.dev/reference/methods/views.publish/) from the request to avoid overwriting a newer Home screen.

**What changes a revision?** Advance the account’s plan revision when a refresh starts or a change makes a pending refresh obsolete. Advance a lunch’s revision only when that lunch changes. Refreshing an unchanged plan leaves **Undo** available. An open review still depends on the exact terms the user saw.

**If Feedr doesn’t respond.** A [failed refresh](user-stories.md#case-11) leaves the affected lunch intact. There’s no copy of the screen or retry time to store. Only scheduled preparation, pending messages, and unfinished changes need recovery after a restart.

**Account links.** The workspace, member, link ID, and start time are either all present or all absent. Clear the private conversation ID on disconnect. A usable session requires a link. Expiry can leave a link without a session. Lock the accounts involved in a switch in a consistent order. Enforce both uniqueness rules in PostgreSQL so two simultaneous sign-ins cannot take the same account. Before committing a refresh, publishing Home, or sending an update, verify that the same link is still active. An earlier request can’t restore a disconnected session.

**Ownership.** Include the account ID in each [foreign key](https://www.postgresql.org/docs/current/ddl-constraints.html#DDL-CONSTRAINTS-FK) to a lunch. A thread must also match the account’s active link. Delete its row before clearing that link. Review parts reference the durable account. Their recorded link ID is historical, so removing the link cannot erase evidence of an order.

**Messages.** Reject events from before the current link. Keep Slack timestamps as exact identifiers. For a user message, check its identity and order within the thread before committing a change. A repeated or older delivery can’t overwrite a newer decision.

**Summaries.** Keep the latest relevant change per lunch in the group. Claim all eligible rows in the group and record the send attempt before contacting Slack. After acceptance, record the same private message reference on all included rows. Initialise the thread’s default only for a one-date summary. If delivery is [uncertain](technology-stack.md#slack), check for the group in that private conversation. Retrying a draft notification and verifying a purchase are separate operations.

**Reviews.** Save the whole group in one transaction. New orders can cover several lunches, each once. A change or cancellation covers one. A profile review has one part and no lunch ID. Validate this shape before saving. Never append parts or edit their terms later. Closing an unconfirmed review closes all its parts. Once confirmed, track each part as active, uncertain, or finished.

**Settings.** Store usual office days, food rules by item, ingredient, or category, goals in priority order with a target or direction, and three repeat switches. A missing daily switch inherits the account setting. An explicit off overrides an account’s on. Keep the local time in `draft_order_schedule_time` even when the user disconnects. A null time means the user turned the schedule off. Set `next_draft_order_check_at` only when the account has both a saved time and an active Feedr session. Recalculate the next check in the delivery office’s time zone on reconnect. When a check starts, reserve a retry five minutes later in case the server stops. A successful check replaces that retry with the next scheduled time.

**Feedr profile.** Read both lists from Feedr for planning. To detect changes on the website, keep a fingerprint of the last verified lists. Compute it from the account ID and sorted selections in each list using a key held outside the database. If it changes or is missing, recheck affected dates. If an affected draft could not be checked, leave the fingerprint unset so the next check will reconsider it. Only open or unresolved profile reviews need copies of both lists.

**Private data.** Follow the [session and logging rules](technology-stack.md#data). Keep profile reviews and warnings private. Never pass saved Feedr restrictions to the language service.

**Storage types.** Use ordinary columns for keys, dates, times, revisions, and states the service filters on. Use small [JSONB values](https://www.postgresql.org/docs/current/datatype-json.html#JSON-DOC-DESIGN) for settings, choices, selected food, fixed terms, and step results. Validate their shape with Zod. Keep fixed terms separate from mutable progress.

</details>

<details>
<summary>How to prevent two confirmations from ordering twice</summary>

1. **Claim the review once.** [Lock the account row](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS) and check the Slack link. Load the review’s remaining dates. If the review has closed, stop. If already confirmed, show the results so far. Otherwise set one confirmation time for all eligible dates and commit. A purchase in progress on another device blocks only its own date.
2. **Check Feedr.** Read the calendar and orders together for all the dates. Leave the database unlocked while waiting for Feedr.
3. **Record each request before sending it.** For each date, recheck the link, plan revision, deadline, and reviewed lunch. Mark the request as possibly sent in the same transaction. Commit before contacting Feedr. Only the caller that marked it can send the request. Keep Feedr’s progress, transaction, and cancellation references as they arrive.
4. **Record the outcome.** Track accepted, refused, uncertain, and unsent quantities per step. Keep actual amounts separate, including personal credits used and any amount due. If interrupted, recheck anything that might have been sent. Mark steps that never started as unsent.

Use [partial unique indexes](https://www.postgresql.org/docs/current/indexes-partial.html) to allow at most one active or uncertain change per lunch and one active or uncertain profile change per account. Check conflicts across those two scopes under the account lock. A profile save and an order mustn’t start together. An unverified profile blocks new orders. An uncertain lunch blocks that date. Another date in the same review can proceed.

Use the account lock for all writes that could invalidate a confirmation. Increment revisions when relevant choices, orders, or settings change. If a revision changed during a read, check again against current data. Ask for fresh approval only if the terms changed. The same check prevents the timer from overwriting a more recent edit or announcing a discarded result.

The database can prevent two callers from starting the same change. It can’t prove whether Feedr received a request when the service stopped between recording and sending it. Treat that gap as uncertain.

</details>

<a id="checks"></a>

## Review checks

Test the boundaries with real PostgreSQL and simulated Feedr replies.

1. [Connect and switch](user-stories.md#case-05). Race two Slack members for one account. Exactly one succeeds. Switch A → B → A. Old actions cannot access the restored plan.
2. [Edit from Messages](user-stories.md#case-03). Replay “Add Water” after a restart. Only one Water is added. Change the thread’s date and try Undo.
3. [Miss a summary](user-stories.md#case-09). Fail delivery, view Monday, and restart. Only Tuesday can still be sent.
4. [Confirm together](user-stories.md#case-38). Race two buttons for Monday’s current draft. Feedr receives one order.
5. [Lose a reply](user-stories.md#case-46). Disconnect and reconnect with an uncertain result. Check Feedr without repeating the purchase.

<!-- Review notes · 18 December 2026

Feedr session storage
I thought this would have been in the secret store. But if it's better design to have it here, let's do that. Just curious to know why.
-->
