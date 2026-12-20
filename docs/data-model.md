# What does fuelr need to remember?

**Data model · Approved 18 December 2026** · Updated 20 December 2026 · [User stories](user-stories.md#review-index) · [Domain model](domain-model.md) · [Application logic](application-logic.md#operations) · [Technology stack](technology-stack.md#data)

[Tables](#tables) · [Slack threads](#slack-threads) · [One lunch](#lunch) · [One review](#review) · [After confirmation](#results) · [Notifications](#updates) · [What to forget](#retention) · [Database details](#postgres) · [Review checks](#checks)

On Friday you review [Monday’s £15 Chicken bowl](user-stories.md#case-34) in Slack. You add £1 Water in the terminal. Then fuelr restarts.

| Open this             | What you should see              | Where the answer comes from |
| --------------------- | -------------------------------- | --------------------------- |
| **Lunch plan**        | Bowl and Water, £16              | The latest saved proposal   |
| The old Slack message | You reviewed the bowl alone, £15 | The original review         |
| Feedr                 | No order yet                     | Feedr’s current orders      |

Pressing the [old £15 button](user-stories.md#case-38) opens a fresh £16 review. It sends nothing.

**Save what fuelr would otherwise lose.** Feedr knows what you ordered. Only fuelr knows you want Water and that the review you opened didn’t include it. Fetch menus, prices, available credit, orders, and restrictions from Feedr when you need them.

<a id="tables"></a>

## How the six tables fit together

```mermaid
flowchart LR
  accTitle: How a Slack thread points to one lunch
  accDescr: An account has connections, lunches, and review parts. A Slack thread links one connection to one lunch. A lunch can have several threads, updates, and review parts.
  account["Account"] -->|uses| link["Connection<br/>Slack or terminal"]
  account -->|has| lunch["Lunch<br/>One day at one office"]
  link -->|Slack only| thread["Slack thread"]
  lunch -->|can appear in| thread
  account -->|owns| part["Review part<br/>One lunch or profile"]
  lunch -.->|food changes only| part
  lunch -->|can produce| notice["Lunch update<br/>Read and delivery status"]
```

| Table            | What one row represents                                      | Example                                                               |
| ---------------- | ------------------------------------------------------------ | --------------------------------------------------------------------- |
| **Account**      | One verified Feedr account and its fuelr settings            | You want 50 g of protein at lunch.                                    |
| **Connection**   | One private sign-in                                          | Slack and two computers give you three connections to your account.   |
| **Lunch**        | One account, office, and local delivery date                 | Your latest Monday proposal costs £16.                                |
| **Slack thread** | One private thread with a default lunch                      | Two threads can point to Monday and switch dates independently.       |
| **Review part**  | The terms and result for one lunch or one profile change     | Monday’s part says **Ordered**. Tuesday’s says **Waiting for Feedr**. |
| **Lunch update** | One change to tell you about, with separate delivery results | Slack received the summary. Your computer was offline.                |

**One confirmation can cover several dates.** Each date gets its own row under the same review ID. A profile change gets one row for both lists. It has no lunch, which is why the link from Lunch is dotted.

<details>
<summary>See how two reviews fit in three rows</summary>

| Review ID | Part | What you reviewed                | What happened                  |
| --------- | ---- | -------------------------------- | ------------------------------ |
| 42        | 1    | Mon 21 Dec · Order the £15 bowl  | Feedr accepted the bowl.       |
| 42        | 2    | Tue 22 Dec · Order the £11 salad | No reply. Check Tuesday again. |
| 43        | 1    | Add Sesame and remove Halal      | You haven’t confirmed.         |

**Place orders for Mon 21 and Tue 22 Dec** refers to review 42. Pressing it again shows both results. It can’t order the bowl again. Review 43 has its own confirmation.

</details>

### What do Slack and the terminal share?

Your Slack identity and each signed-in computer open the same account. Save Greens in Slack and the terminal shows Greens. If you say “Add Water” in a new terminal session, fuelr asks which date you mean, even if you have [Monday’s editor or thread](user-stories.md#case-03) open in Slack.

The editor holds unsaved choices. **Save draft order** changes the shared lunch. **Review order** creates a fixed review. You can open that review in either interface. Only its confirmation can place an order.

<a id="slack-threads"></a>

### Which lunch does a Slack reply refer to?

You [ask about Monday](user-stories.md#case-03) in Slack. Later, fuelr sends a [replacement notification](user-stories.md#case-09) for Monday. You can ask “What’s my lunch now?” in either thread. Both point to Monday’s current lunch, even after a restart.

Keep one row when the [latest request](application-logic.md#check) concerns one lunch. Ask “What about Tuesday?” in the first thread and fuelr links that thread to Tuesday. The notification thread still points to Monday.

Compare both days in the first thread and fuelr removes its row. The next time you ask about adding Water, fuelr asks “Which date?” Reply “Tuesday” and fuelr saves a new link to Tuesday. That thread still refers to Tuesday after a restart.

**Why remember a revision?** Suppose you add Water to Monday, then say “I meant Tuesday.” Offer **Undo Monday’s edit** only if that edit is still current. Keep the revision number from the edit on the thread until your next request. The [undo details](#lunch) stay with Monday. There’s no transcript or second copy of the draft.

<a id="lunch"></a>

## What belongs to Monday?

Take the [£17 lunch](user-stories.md#case-28) with Lentil salad, Peas, Orange slaw, and Water. It has 48 g of protein. Your goal is 50 g. What should happen when the Chicken bowl comes back?

| Who chose the food?                    | What fuelr does                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| You chose Water. fuelr chose the rest. | Keep Water. Switch to the bowl with Rice and Extra chicken for £16 in total and ~50 g of protein. |
| You chose Water **and the salad**.     | Keep both. Reconsider the sides.                                                                  |

**Record who picked the vendor, each item, its quantity, and each option.** Asking for two portions sets the total at two. Allowing repeated sides lets fuelr choose how many.

<details>
<summary>Exactly what to keep for a lunch</summary>

| Keep                                                                                | Why                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Office and local date                                                               | Create a row when there’s something to remember, such as a proposal, an order, a thread link, an exception, or an unfinished check. Otherwise a date waiting for a menu can come straight from Feedr.       |
| Whether to follow the usual schedule, plan, skip, or wait after a full cancellation | [Skipping Monday](user-stories.md#case-33) preserves your choices. After a [website cancellation](user-stories.md#case-44), wait for **Plan this day**. A later website order is always visible.            |
| Only this date’s exceptions                                                         | “No chicken”, “Cheese is fine”, a chosen vendor, a goal change, and repeated sides on or off. Removing an exception reveals the current account setting. A strict rule survives even when there’s no draft. |
| One current proposal and why it changed                                             | Remember requests to spend spare credit and whether a snack is “for now” or “only this”. A suggested snack or unaccepted alternative stays outside the proposal.                                            |
| One previous edit                                                                   | [Undo](user-stories.md#case-32) tries to restore the previous choices against current availability. Reset clears the day’s choices. Neither restores an old order.                                          |
| Last checked food and time                                                          | Show the [09:00 draft](user-stories.md#case-11) if the 10:00 read fails. Track which vendors and deliveries were checked, when, and which still need a retry. Pause changes to an unchecked lunch.          |
| Placed items and their Feedr cancellation groups as last observed                   | Detect website edits and substitutions. Two Waters may have one cancellation ID or two. Keep warnings on ordered Rice even if the proposal now uses Greens.                                                 |

Keep the vendor, delivery, Feedr item and option references, names, quantities, and prices for selected food. Two bowls with different bases count as two portions of the same main. Keep each combination of options separately. Water from two vendors represents two offers.

Keep the nutrition figures available for selected food, including ordered food that might [disappear from the menu](user-stories.md#case-21). For each figure keep the serving, source, and which options it includes. A vendor’s zero, an estimate, and an unknown value have different meanings. Calculate totals from the portions once.

</details>

<a id="review"></a>

## Why keep the exact review?

You’ve ordered Tuesday’s £11 Lentil salad. You open a £13 review to add Peas for £2. Before confirming, you add Water. [Where you added it](user-stories.md#case-40) matters.

| Where did you add Water? | Feedr now has   | What a new confirmation would order | Total |
| ------------------------ | --------------- | ----------------------------------- | ----- |
| Feedr’s website          | Salad and Water | Peas for £2                         | £14   |
| The terminal             | Salad           | Peas and Water for £3               | £14   |

**The same total can authorise different purchases.** The £13 review stays fixed. Pressing its button orders nothing in either case.

A new draft lists the whole lunch. For an existing order, record just the changes you want against the last order fuelr saw. Here the only change is “one portion of Peas in total”. Buy Peas on the website and there’s nothing left to add. Cancel Water online and it stays cancelled.

For [two Waters](user-stories.md#case-41), store the total you want. If one is ordered and you want two, buy one more after confirmation. A request to remove Water sets the desired quantity to zero. Discarding the proposed change leaves the order alone.

<details>
<summary>Which details make two reviews different?</summary>

- **Food.** Keep the office, date, vendor, delivery window, existing items and cancellation groups, what to keep, cancel, and order, options, quantities, prices, employer credit, total, and expected personal cost. Include the replacement risk you saw. Store money as whole pence.
- **Profile.** Save the two lists as checked and the two lists you want. If Feedr already has both requested lists, send nothing. If the lists changed another way, show a new review.
- **Confirmation.** Compare the terms with the latest proposal and fresh Feedr facts. A [price drop](user-stories.md#case-36) or a different vendor’s £1 Water needs a new review. Moving Rice down the menu doesn’t. Recheck restrictions, stock, limits, cancellation rights, and [employer credit](technology-stack.md#checkout) even when the terms are unchanged.

</details>

<a id="results"></a>

## What if Feedr’s reply goes missing?

You confirm Monday and Tuesday together. Feedr accepts Monday. The service stops before you see Tuesday’s result.

| Last evidence saved for Tuesday                  | What happens when fuelr restarts                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| The request never started                        | Show **Order not sent**. You can review Tuesday alone.                                      |
| Feedr refused because ordering closed            | Show **Ordering ended · No order placed**.                                                  |
| The request could have reached Feedr             | Show **Waiting for Feedr**. Check again without resending. Block another order for Tuesday. |
| Feedr accepted the bowl but didn’t mention Water | Show the bowl as ordered. Keep checking Water.                                              |
| Feedr accepted both items but omitted the price  | Show **Ordered on Feedr** and keep checking the final amount.                               |

Monday stays ordered throughout. An empty order list alone can’t resolve [an uncertain request](user-stories.md#case-46).

**A replacement takes several steps.** Save the result of each cancellation before proceeding. If Feedr cancels your £15 bowl and the £11 salad sells out, you still have the [£1 Water](user-stories.md#case-48). The review shows the salad you wanted. The result shows it was never ordered.

**A profile change affects every date.** Until fuelr can read both lists back, pause new orders across the account. If Feedr verifies Sesame but Tuesday’s menu won’t load, [only Tuesday stays blocked](user-stories.md#case-64). Retry the missing read. Never repeat the save automatically.

<a id="updates"></a>

## Who still needs a message?

At 09:02 two drafts are ready. Save the lunches and their two updates together. Give both updates the same group ID so each enabled channel gets **one summary**. The drafts appear in **Lunch plan** even with both channels off.

Suppose Slack accepts the message while your chosen computer is offline. Read both updates in **Lunch plan** on your phone. When the computer reconnects, there’s nothing left to send. Reading just Monday’s update leaves Tuesday’s alert pending.

**You can sign in on several computers.** Choose [one for desktop alerts](user-stories.md#case-09). When you move alerts, only pending and future messages follow. The service tracks one delivery to Slack and one to your chosen computer.

Before sending, leave out read and outdated changes. Check that the account is connected and the channel is still enabled. Record on the lunch when fuelr [offers a returning main](user-stories.md#case-31), so clearing messages can’t trigger a second offer.

[Preparation follows the office clock](technology-stack.md#office-time). Delivery starts as soon as drafts are ready. A future “09:00 wherever I am” setting would change only when the service sends the summary.

<a id="retention"></a>

## What does fuelr forget?

| When                                        | What fuelr can let go of                                                                                                                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| After checking Feedr                        | Full menus, unselected options, stock counts, current credit balances, and raw replies. Keep the amounts shown in a review. Recheck Feedr before acting.                                                        |
| When you leave an editor                    | The unsaved choices and the question you were answering. No transcript is needed.                                                                                                                               |
| When a Slack request covers several lunches | Remove the link for that thread. A summary covering several dates starts without one. Save a new link as soon as a request identifies one lunch, including when you answer “Which date?”                        |
| When an update is read or superseded        | Any outstanding delivery for that update. Keep current warnings with the ordered food.                                                                                                                          |
| When a profile review closes or is verified | Its detailed before and after lists. Keep unresolved changes until both lists can be checked.                                                                                                                   |
| After the delivery day                      | Remove thread links. Release choices, the last edit, food, and updates once results settle. Keep the lunch ID while a shared review refers to it. Retire that review after its last date and final result.      |

[**Disconnect Feedr**](user-stories.md#case-05) removes access from both interfaces, discards unsent alerts, and disables old buttons. Keep saved preferences, upcoming drafts, date choices, and evidence of unfinished requests. Recheck when the same account reconnects. Daily preparation and alerts stay off. If the sign-in simply expires, those settings stay as they were.

If a review no longer exists, its button can’t send a request. Offer a fresh review if the action is still available.

<a id="postgres"></a>

## Database details

<a id="feedr-session"></a>

### Why keep the Feedr session in PostgreSQL?

**Each company’s secret store holds its encryption key.** The service uses that key to encrypt each person’s Feedr session before saving it on their account. fuelr never stores your Feedr password.

When you [disconnect](user-stories.md#case-05), fuelr can clear the session, remove your connections, and stop scheduled preparation in [one transaction](https://www.postgresql.org/docs/current/tutorial-transactions.html). Keeping a separate secret for every user would require coordinating that change across two systems.

[Keeping the key separate](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html#separation-of-keys-and-data) means a database copy alone won’t give someone a usable session. The running service still needs access to prepare lunch while your computer is off.

<details>
<summary>Keys, fields, and relationships for the six PostgreSQL tables</summary>

Each [installation](technology-stack.md#ownership) has a separate database. Every private lookup starts with the account verified through the connection. A link to a lunch or review is never proof of identity.

| Table          | Identify one row by                                               | Other fields                                                                                                                                                                                                                                                                               |
| -------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `account`      | Account ID. Unique Feedr company and user ID pair.                | Active office and time zone, [encrypted Feedr session](#feedr-session), settings, revision, profile check, preparation time and next run, next read retry                                                                                                                                  |
| `connection`   | Account and connection IDs. Unique channel and identity pair.     | Whether this connection receives alerts. Identify Slack by workspace and user. Identify a computer by its sign-in token verifier.                                                                                                                                                          |
| `lunch`        | Account and lunch IDs. Unique office and date within the account. | Local date, office ID, revision, day rule, exceptions, proposal, undo, last check and time, next read retry, returning main already offered                                                                                                                                                |
| `slack_thread` | Private conversation ID and original message timestamp            | Account ID, connection ID, lunch ID, and the resulting lunch revision if the previous message edited the draft. Several threads may refer to the same lunch.                                                                                                                               |
| `review_part`  | Account ID, review ID, and part number                            | Kind of change, lunch ID for food, fixed terms, confirmation time, state, progress by step and item, next check time                                                                                                                                                                       |
| `lunch_update` | Account and update IDs                                            | Lunch ID, group ID, reason and affected selections, read time, Slack and desktop delivery status, next retry                                                                                                                                                                               |

Use [foreign keys](https://www.postgresql.org/docs/current/ddl-constraints.html#DDL-CONSTRAINTS-FK) that include the account ID. Every review part and update belongs to an account. A reference to a lunch must match both the account and lunch IDs.

**Slack threads.** Each installation serves one workspace. Identify a thread by its private conversation ID and the [original message’s timestamp](https://docs.slack.dev/messaging/retrieving-messages/) (`thread_ts` on replies). Match the active Slack connection, account, and office before using the lunch. If there’s no valid link, ask for the missing date.

Each thread row references both the connection and the lunch. Include the same account ID in both foreign keys. [Delete the link automatically](https://www.postgresql.org/docs/current/ddl-constraints.html#DDL-CONSTRAINTS-FK) if either record is deleted. Switching accounts replaces the connection and removes its old links.

**Undo after a correction.** Compare the saved revision with Monday’s current revision before switching the link. Clear the saved revision when switching. Bind the button to Monday’s lunch and the matching revision. Check both again when pressed. If Monday has since changed in the terminal, show Monday’s latest draft and leave both lunches alone.

**Alert destinations.** Allow at most one selected connection per account and channel. Move the selection in one transaction. Track each channel as off, pending, sent, or stopped. Retry a failed delivery only for that channel. Recheck the selected connection before sending.

**Review parts.** Save the whole group in one transaction. New orders can cover several lunches, each once. A change or cancellation covers one. A profile review has one part and no lunch ID. Validate this shape before saving. Never append parts or edit their terms later. A part starts open. Closing an unconfirmed review closes all its parts. Once confirmed, track each part as active, uncertain, or finished.

**Settings.** Store usual office days, food rules by item, ingredient, or category, goals in priority order with a target or direction, and three repeat switches. A missing daily switch inherits the account setting. An explicit off overrides an account’s on. Keep the hour in office time. Use absolute times for the next run, retries, and recorded events. Advance the next run when the scheduled work is saved.

**Feedr profile.** Read both lists from Feedr for planning. To detect changes on the website, keep a fingerprint of the last verified lists. Compute it from the account ID and sorted selections in each list using a key held outside the database. If it changes or is missing, recheck affected dates. Save any outstanding checks with the new fingerprint. Only open or unresolved profile reviews need copies of both lists.

**Private data.** Follow the [session and logging rules](technology-stack.md#data). Keep profile review contents and warnings private. Never pass saved Feedr restrictions to the language service. Use a new connection ID when switching accounts so callbacks tied to the old connection can’t be reused.

**Storage types.** Use ordinary columns for keys, dates, times, revisions, and states the service filters on. Use small [JSONB values](https://www.postgresql.org/docs/current/datatype-json.html#JSON-DOC-DESIGN) for settings, choices, selected food, fixed terms, and step results. Validate their shape with Zod. Keep fixed terms separate from mutable progress.

</details>

<details>
<summary>How to prevent two confirmations from ordering twice</summary>

1. **Check before taking a lock.** Verify the account and review. If it’s closed, stop. If already confirmed, show the outcome so far. Otherwise read Feedr, keeping track of the account and lunch revisions used.
2. **Make one short decision in PostgreSQL.** [Lock the account row](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS) first. Recheck the connection, revisions, and outstanding work. Load every part for this account and review ID. Only an entirely open group can start. Record one confirmation time across the group. Mark eligible parts active and the others unsent with reasons. A second press sees the results.
3. **Record each request before sending it.** Mark the step as possibly sent and commit. Only the caller that marked it can send the request. Release the lock before calling Feedr. Keep Feedr’s progress, transaction, and cancellation references as they arrive.
4. **Record the outcome.** Track accepted, refused, uncertain, and unsent quantities per step. Keep actual amounts separate, including personal credits used and any amount due. If interrupted, recheck anything that might have been sent. Mark steps that never started as unsent.

Use [partial unique indexes](https://www.postgresql.org/docs/current/indexes-partial.html) to allow at most one active or uncertain change per lunch and one active or uncertain profile change per account. Check conflicts across those two scopes under the account lock. A profile save and an order mustn’t start together. An unverified profile blocks new orders. An uncertain lunch blocks that date. Another date in the same review can proceed.

Use the account lock for all writes that could invalidate a confirmation. Increment revisions when relevant choices, orders, or settings change. If a revision changed during a read, check again against current data. Ask for fresh approval only if the terms changed. The same check prevents the timer from overwriting a more recent edit or announcing a discarded result.

The database can prevent two callers from starting the same change. It can’t prove whether Feedr received a request when the service stopped between recording and sending it. Treat that gap as uncertain.

</details>

<a id="checks"></a>

## Review checks

For a short review, try [disconnecting](user-stories.md#case-05), [editing the same lunch in two places](user-stories.md#case-40), and [losing a reply](user-stories.md#case-46). In each case, check what must still be there after a restart and what fuelr must read again.

<details>
<summary>Check the model against all 64 scenarios</summary>

| Scenarios                                                                                                                                                                           | Area                     | What to check                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| [01](user-stories.md#case-01) [02](user-stories.md#case-02) [03](user-stories.md#case-03) [04](user-stories.md#case-04) [05](user-stories.md#case-05) [06](user-stories.md#case-06) | Sign-in and privacy      | Compare days in one thread, choose Tuesday, and restart. Check the other thread still uses Monday. Switching accounts disables old links.    |
| [07](user-stories.md#case-07) [08](user-stories.md#case-08) [09](user-stories.md#case-09)                                                                                           | Office days and alerts   | Remove Tuesdays and keep an existing order. Move alerts between two computers with one alert waiting. Read it in Lunch plan before delivery. |
| [10](user-stories.md#case-10) [11](user-stories.md#case-11)                                                                                                                         | Missing information      | Fail one vendor’s check. Keep the earlier draft with its time and retry only missing reads.                                                  |
| [12](user-stories.md#case-12) [13](user-stories.md#case-13) [14](user-stories.md#case-14) [15](user-stories.md#case-15) [16](user-stories.md#case-16)                               | Planning                 | Compare the £15 bowl with a request to spend the last £3. An offered snack stays out of the draft until accepted.                            |
| [17](user-stories.md#case-17) [18](user-stories.md#case-18) [19](user-stories.md#case-19) [20](user-stories.md#case-20) [21](user-stories.md#case-21)                               | Nutrition                | Count Rice once, show which figures were estimated, and distinguish 0 g from an unknown value.                                               |
| [22](user-stories.md#case-22) [23](user-stories.md#case-23) [24](user-stories.md#case-24) [25](user-stories.md#case-25) [26](user-stories.md#case-26)                               | Editing                  | Give two bowls different bases. Decline a suggested swap and check the saved draft hasn’t changed.                                           |
| [27](user-stories.md#case-27) [28](user-stories.md#case-28) [29](user-stories.md#case-29) [30](user-stories.md#case-30)                                                             | Replacements             | Keep your Water, improve fuelr’s pick, and explain both replacements in one update. A price cut alone stays quiet.                           |
| [31](user-stories.md#case-31) [32](user-stories.md#case-32) [33](user-stories.md#case-33)                                                                                           | Returning mains and undo | Offer a main once after a snack “for now”. Try undo, reset, and skip separately.                                                             |
| [34](user-stories.md#case-34) [35](user-stories.md#case-35) [36](user-stories.md#case-36) [37](user-stories.md#case-37) [38](user-stories.md#case-38)                               | Confirmation             | Edit a £15 review in the other interface. The stale button sends nothing. Confirm the new £16 review twice. Only one request can start.      |
| [39](user-stories.md#case-39) [40](user-stories.md#case-40) [41](user-stories.md#case-41) [42](user-stories.md#case-42)                                                             | Website and terminal     | Compare the two £14 reviews. Try reducing two separately ordered Waters, then two grouped Waters.                                            |
| [43](user-stories.md#case-43) [44](user-stories.md#case-44) [45](user-stories.md#case-45)                                                                                           | Cancellations            | Cancel Water online. A later change must leave it off. Selling out alone never cancels an order.                                             |
| [46](user-stories.md#case-46) [47](user-stories.md#case-47) [48](user-stories.md#case-48) [49](user-stories.md#case-49)                                                             | Partial results          | Lose the reply after ordering. Restart. Keep confirmed items, recheck the rest, and identify steps never sent.                               |
| [50](user-stories.md#case-50) [51](user-stories.md#case-51) [52](user-stories.md#case-52)                                                                                           | Tastes                   | Avoid the drink, then the ingredient. Declining a lasting rule leaves the one-day edit intact.                                               |
| [53](user-stories.md#case-53) [54](user-stories.md#case-54) [55](user-stories.md#case-55) [56](user-stories.md#case-56) [57](user-stories.md#case-57)                               | Goals and repeats        | Save a Monday goal or repeat exception. Clear it and check the latest account setting takes effect.                                          |
| [58](user-stories.md#case-58) [59](user-stories.md#case-59) [60](user-stories.md#case-60)                                                                                           | Profile review           | Add Sesame and remove Halal. Only Sesame changes. Verify both lists before offering another review.                                          |
| [61](user-stories.md#case-61) [62](user-stories.md#case-62) [63](user-stories.md#case-63) [64](user-stories.md#case-64)                                                             | Profile effects          | Recheck after adding and removing restrictions. Warn about ordered Rice even with Greens proposed. Retry an unavailable Tuesday separately.  |

</details>

[Back to the tables](#tables) · [Scenario index](user-stories.md#review-index)

<!-- Review notes · 18 December 2026

Feedr session storage
I thought this would have been in the secret store. But if it's better design to have it here, let's do that. Just curious to know why.
-->
