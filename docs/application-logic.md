# How fuelr handles a request

**Application logic · 23 December 2026** · [User stories](user-stories.md#review-index) · [Architecture](architecture.md) · [Domain model](domain-model.md)

The user has ordered Tuesday’s £11 Lentil salad. In Messages, they ask **“Add Peas on Tuesday.”** fuelr replies in the thread with the proposed £13 total and a button to review the change. The salad is still the only thing ordered.

Choosing **Add Peas for £2** on the current review authorises that purchase. The service checks the terms, sends the request to Feedr, and verifies what happened.

<a id="operations"></a>

## Four operations in one service

```mermaid
flowchart TB
    accTitle: How fuelr handles a change
    accDescr: The timer and Lunch plan check Feedr and plan lunches. Reviewing a lunch uses the plan. A profile review needs no menu. Only your confirmation can start a change on Feedr. The service checks Feedr before and after sending it.
    check["1 · Check Feedr"] --> plan["2 · Plan lunch"]
    plan --> review["3 · Review"]
    check -->|Profile change| review
    review -->|You confirm| apply["4 · Apply"]
    apply -->|Recheck before<br/>and after sending| check
```

| Operation             | What happens on Tuesday                                                       | Contact with Feedr         |
| --------------------- | ----------------------------------------------------------------------------- | -------------------------- |
| [1 · Check](#check)   | Find the ordered salad, £7 of credit left, and Peas at £2.                    | Read the relevant facts.   |
| [2 · Plan](#plan)     | Keep the salad and add Peas to the proposal.                                  | None.                      |
| [3 · Review](#review) | Show and save the £2 addition, £13 total, and £5 left.                        | None.                      |
| [4 · Apply](#apply)   | You choose **Add Peas for £2**. If the review still matches, order only Peas. | Recheck, send, and verify. |

Browsing a menu stops at **Check**. The daily timer uses **Check** and **Plan**. You can **Review** a profile change without planning a lunch. **Only Apply can change orders or settings on Feedr.**

[Slack actions](#inputs) · [Repeat portions](#saved-rules) · [Daily summary](#notifications) · [Feedr requests](#feedr) · [What needs verifying](#verify) · [Scenario checklist](#coverage)

<a id="inputs"></a>

## What does each Slack action mean?

Verify the request, workspace, member, and [current link](data-model.md#account) before using private data. Acknowledge Slack promptly. An acknowledgement only means fuelr received the interaction. If a dialog needs a slow read, open it from the button press and update it once the result is ready.

| Entry point                         | What fuelr does                                                                                                                                                                                                                          |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Connect Feedr**                   | Bind the browser sign-in to the requesting member. Verify Feedr before committing the link. On expiry, switching, or disconnecting, follow [the account rules](user-stories.md#case-05).                                                 |
| **Home** or **Refresh plan**        | Check upcoming dates and show the current results. Offer **Try again** if a check fails. Opening **Messages** doesn’t refresh the plan.                                                                                                  |
| Private message                     | Reply in its thread. A question reads the plan. A clear draft edit saves immediately and offers Undo. For an existing order, update only the proposed change. A request to order offers **Review order**. A typed “yes” can’t submit it. |
| **Edit draft** or **Type a change** | Keep a preview for this editor only. Discarding changes nothing. **Save draft order** commits the changes together and returns to the updated review.                                                                                    |
| **Save**                            | Save local settings. Reconsider the affected dates for changes to tastes, goals, repeats, or office days. A time or notification change ends there. On failure, show the actual saved settings.                                          |
| Confirmation on a review            | Run [Apply](#apply) for the exact review. Use the dates on the review, even if the thread has since changed.                                                                                                                             |
| Mention in a shared channel         | Offer only a link to the private conversation. Skip account lookup, food details, and language processing.                                                                                                                               |

Slack handles presentation. Pass the user’s requested action, account, and relevant date or review to the lunch logic. That logic needs no Slack blocks or device details. A clear request and a control use the same rules for eligibility, quantities, and cost.

**When a message is unclear**, ask for the missing choice. Keep the request in its thread until answered or expired. Use the optional language service only for interpretation and estimates. Keep saved Feedr restrictions private. If interpretation fails, [menus and controls still work](user-stories.md#case-06).

**When Slack retries an event**, recognise the same message and apply its effects at most once. Persist the [thread reference](data-model.md#slack-threads) and any edit together. A delayed reply from before an account switch must never affect the new account.

<a id="check"></a>

## 1 · Check what’s true now

Use the company and office on the [verified account](domain-model.md#account). Resolve “today” and “tomorrow” in the office’s time zone.

**Which lunch does [“Add Water”](user-stories.md#case-03) mean?** In Messages, use the date the user gives. If they leave it out, check where they asked.

- **In an editor**, change only that lunch’s preview. If the user names another day, ask them to open that date.
- **In a private Slack thread**, use the [linked lunch](data-model.md#slack-threads) if there is one. Read its current draft or order.
- **In a new direct message or a thread without a linked lunch**, ask “Which date?” Never guess from the last screen viewed.

**Which date should the next reply use?** Answer private Slack messages in their threads. Start with the dates in the opening message or [notification](user-stories.md#case-09). Then follow the latest lunch request in that thread. Treat any clarification as part of that request. Include the date in the reply.

- **One lunch.** Use its date for later replies. “What about Tuesday?” and “I meant Tuesday” both switch to Tuesday. Answering “Tuesday” to “Which date?” does the same. If two Tuesdays are possible, ask which one before acting.
- **Several lunches.** Clear the default, even if the answer singles out one day. After comparing Monday and Tuesday, ask for a date if the next request needs one.

Switching dates never repeats or reverses an edit. If the previous message changed Monday’s draft, mention what stayed on Monday and offer [Undo](user-stories.md#case-32) for that edit while it’s still current. Buttons and open reviews keep their original dates. Only an [explicit confirmation](#review) can change an order on Feedr.

Read just what’s needed. **Full menu** can show both vendors even on a skipped day. **Feedr profile** needs the two saved lists. **Lunch plan** checks upcoming dates, menus, orders, credit, and restrictions.

**Is the sold-out Chicken bowl still coming?** Check the order on Feedr. A sell-out only means the user can’t buy another bowl.

**If a view fails, the user decides when to try again.** When Feedr is unreachable, [Home](user-stories.md#case-11) offers **Try again** and **Settings**. If Monday alone fails, keep the saved lunch, hide unverified food, and continue with Tuesday. If only Park Deli fails, name the vendors that loaded and keep the saved wrap until it can be checked. A missing response cannot establish a sell-out or cancellation. Keep any food warning about the last known order clearly labelled.

**If fuelr has already accepted work, it follows up automatically.** Finish a [scheduled run](#notifications), recover a pending message, or [verify a change](#apply) that may have reached Feedr. A failed check before checkout never authorises a later purchase.

<a id="plan"></a>

## 2 · Plan only the lunches affected

For each date, the planner uses the latest check, your settings, the current lunch, and what changed. It returns a proposal or explains why there isn’t one. **Planning leaves existing orders alone.** If you add Sesame as an allergy, a proposed swap to Greens leaves the warning about ordered Rice visible.

| What starts planning?                                              | Which lunches need work?                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in, **Home**, **Refresh plan**, or the daily timer            | Check upcoming lunches. Prepare a draft on each office day when ordering is open and you haven’t ordered or skipped lunch.                                                                                                                                           |
| A change to goals, tastes, or repeat settings                      | Lower Monday’s goal from 50 g to 40 g. The £18 salad lunch becomes an £11 salad without sides or a drink. Tuesday keeps its 50 g goal.                                                                                                                               |
| An edit to one lunch                                               | Change only what you asked for on that date. If another change is needed to make it fit, offer it first.                                                                                                                                                             |
| A restriction added or removed on Feedr, including via the website | Once verified, recheck all drafts, proposed changes, and orders. Revisit eligible days without a draft. [Adding Halal](user-stories.md#case-61) changes three £18 salad lunches to salad and Peas at £13 each. Removing it brings back Orange slaw and Orange juice. |

### Why does fuelr sometimes add slaw?

In each example, you chose Monday’s £15 Chicken bowl with Rice and Extra chicken. Your goal is 50 g of protein.

| What happened                                                       | What the planner should do                                                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [You switched Rice to Greens](user-stories.md#case-02).             | Save the £15 bowl at ~48 g. Reopening it with unchanged information shows the same lunch.                  |
| [Rice sold out](user-stories.md#case-30).                           | Find a replacement. Greens and £3 Orange slaw bring lunch to £18 and ~50 g. Explain both changes together. |
| You said “Only a Chicken bowl with Rice will do” and Rice sold out. | Wait for Rice. Your rule still applies.                                                                    |

**What if the 09:00 check overlaps an edit?** Recheck the lunch and settings before committing. If they changed, compute again from the latest choices. Only the saved result can trigger an update.

**What if another edit wins while a dialog is open?** Compare the preview with its starting revision and the saved lunch. If Greens and Water can both fit, [show the £16 combination](user-stories.md#case-38) and ask before saving it. If the edits conflict, show the current choices and ask again. Never silently overwrite a newer change.

### What can the planner change?

- **Your picks.** Record who chose each item, quantity, option, and vendor. Keep the choices you made while they fit. You can request [two different mains, extra portions, or just Water](user-stories.md#case-24). A strict rule such as “No chicken on Monday” stays with the date even without a proposal.
- **fuelr’s picks.** Start a new draft with one main and its required options. Consider optional extras and any mix of different sides and drinks from the same vendor and delivery window. Leave standalone condiments and loose garnishes for the user to request. With **Mains** on, fuelr can repeat the same main.

<a id="saved-rules"></a>

### How many portions can fuelr choose?

1. **Read the settings for this date.** Automatic repeats are off by default for [mains, sides, and drinks](user-stories.md#case-56). For each category, use the date’s exception if there is one. Otherwise use the [account setting](domain-model.md#repeat-portions).
2. **Check what’s allowed.** Apply your restrictions to every item and option. “Never pick drinks” excludes Water and Orange juice even when repeated drinks are allowed. Check credit, stock, and vendor limits.
3. **Keep exact quantities.** “Two portions of Peas” means two in total, even with **Sides** off. If two won’t fit, ask before changing the quantity. The request leaves the settings alone.
4. **Compare the quantities that fit.** Count each item across the whole lunch, including food you’re keeping. [Two bowls with different bases](domain-model.md#repeat-portions) count as two portions of the same main. With **Sides** off, fuelr can pick Peas and Orange slaw together, once each. With **Sides** on, it can consider extra portions of either.

### Which lunch wins?

Compare whole lunches across all eligible vendors and delivery times. Keep the user’s choices, restrictions, and credit limit fixed throughout.

1. **Check estimates for a numeric first goal.** Compare each estimated total with the closest published total for that nutrient. Keep the estimate only if it closes the gap by more than a quarter of the estimated portion. With [20 g estimated](user-stories.md#case-12), the improvement must exceed 5 g. Skip this check if no lunch has a published total.
2. **Narrow the list in priority order.** For each goal, use only the lunches still in the running. **Maximise** keeps at least 90% of the highest amount. **Minimise** keeps up to 110% of the lowest. **Aim for** allows the smallest gap plus 10% of the target. Include lunches right on the limit. For a zero target, keep the closest match.
3. **Choose among the finalists.** Compare the goals in order again, this time using exact results. If every goal ties, keep the current draft if it’s among the tied lunches. Otherwise favour fewer additions, then lower cost, then menu order. Each extra portion counts as an addition.

**Missing figures.** Use known totals for the first goal. If no lunch has one, move to the next goal. A later goal can’t rule out the leading lunch when its total is missing. For example, if the highest-protein lunch has no calorie count, fuelr can’t tell whether switching saves calories. If every goal lacks figures, use the first suitable main.

[Scenario 54](user-stories.md#case-54) shows how adding a third goal changes lunch. [The evaluation](evaluations/goal-priorities.md) compares this rule with the alternatives.

### When should fuelr use the remaining credit?

- **Maximise protein.** When [you pick the salad and exclude drinks](user-stories.md#case-57), allowing repeated sides changes the £16 lunch with Peas and slaw (48 g) to a £17 lunch with 3 × Peas (58 g). Spending the last £1 wouldn’t help.
- **Use the rest of my credit.** [Keep the £15 bowl](user-stories.md#case-15) and spend as much of the £3 as possible. Use your goals to break ties. With a 50 g target and the default settings, Orange juice and Water together beat slaw.
- **No goal.** [Choose the first suitable main](user-stories.md#case-13) with the cheapest required options. Leave it at one serving even if repeats are allowed.

A saved preference applies to affected drafts and proposed changes. Reconsider quantities fuelr picked and keep those the user requested while they fit. Leave placed orders and the Feedr profile unchanged.

<a id="review"></a>

## 3 · Review exactly what would change

Compare the [current proposal](domain-model.md#proposal) with the food already ordered. Work out what to **keep, cancel, and order**. Suppose you want to reduce two Waters to one. If ordered separately, cancel one. If Feedr grouped them, the review must explain that you could lose both when cancelling and reordering one.

Save the [exact review](domain-model.md#review) under the account and link that opened it. Record the office, dates, vendors, deliveries, items, options, quantities, prices, available employer credit, and expected personal cost. Keep this copy fixed even when the proposal changes.

On each [order review](user-stories.md#case-34), show the lunch total and the remaining credit or shortfall. Only explain that employer credit must cover the full cost if the user tries to place an order that exceeds their credit. Keep the personal payment check internal unless it blocks the order or Feedr reports an unexpected cost.

For example, you open the £17 review for salad and 3 × Peas, then switch off repeated sides. fuelr now proposes the £16 lunch with Peas and Orange slaw. The old button opens that new review and orders nothing.

### What if the order changes while a review is open?

Compare the previous order with your latest proposal to identify what you asked for. Carry only the unfinished changes over to the new Feedr order. Water you cancelled on the website stays cancelled.

Each row starts with the ordered £11 salad and the £13 review for Peas open in Slack.

| What happened meanwhile      | What fuelr shows now                    | What a fresh confirmation would order |
| ---------------------------- | --------------------------------------- | ------------------------------------- |
| You bought Water on Feedr.   | Salad and Water ordered. New total £14. | Peas for £2.                          |
| You added Water in Messages. | Only salad ordered. New total £14.      | Peas and Water for £3.                |
| You bought Peas on Feedr.    | Salad and Peas ordered, £13.            | Nothing. You already have the Peas.   |

**The old button sends nothing in all three cases.** The first two reviews both total £14, yet they authorise different orders.

For a [profile review](user-stories.md#case-59), save both lists as they are and as you want them. If you already added Sesame and removed Halal on Feedr, there’s nothing to send. If the lists changed in another way, show a new review.

<a id="apply"></a>

## 4 · Apply only what you confirmed

Only the confirmation on the review gives permission. Closing it or typing “yes” elsewhere sends nothing.

1. **Find the review.** Check its owner, issuing link, and status. A closed or missing review never authorises a change. If already confirmed, show progress or the result.
2. **Check again.** Compare the exact terms with the latest proposal and fresh Feedr facts. If they differ, stop the affected change and show a fresh review. Even a price drop matters. Moving Rice down the menu doesn’t.
3. **Prevent duplicate orders.** In [one short transaction](data-model.md#postgres), recheck the link, revisions, and conflicting work. Claim the review once. Two open dialogs, a double press, or a repeated submission can’t start the same purchase twice.
4. **Send and verify.** Recheck quantities, stock, vendor limits, delivery, and restrictions. Compare the price of the food being added with the remaining employer credit. Stop if the price exceeds that credit, either amount is unknown, or Feedr asks for a personal payment. Record each step before sending and its result by date and item afterwards. Account for steps never sent.

| What you confirmed               | What fuelr does                                                                                                                                                                                                                                 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Place orders for Mon and Tue** | Apply the checks independently to each new order. Monday can proceed even if Tuesday needs another review or ordering has closed.                                                                                                               |
| **Confirm cancellation**         | Check cancellation rights for every affected item first. If all qualify, cancel one Feedr item at a time. Stop at the first refusal or missing reply. Show what remains ordered.                                                                |
| **Cancel and replace**           | Explain the sell-out risk during review. Check the replacement, restrictions, and expected credit before cancelling anything. Follow the cancellation steps above. Once all succeed, recheck the replacement and actual credit before ordering. |
| **Save changes on Feedr**        | Save the reviewed profile changes. Read both lists back even if the reply was lost. Report exactly what changed and run Plan using the verified lists.                                                                                          |

**If a reply goes missing, repeat Check only.** Even after a restart, use the saved details to find the outcome. Never resend an uncertain request. An empty order list alone can’t settle it.

- **Uncertain order or cancellation** blocks another order on that date.
- **Unverified profile** blocks new orders across the account. Once verified, a missing Tuesday menu blocks only Tuesday.

<a id="notifications"></a>

## When does fuelr send a private update?

**Remember each choice.** A new Feedr account starts with daily draft orders at 09:00 and private updates on. Disconnecting pauses checks and discards unsent messages. When the user reconnects, restore the saved schedule and update preference. Only future checks can trigger a new summary.

**Prepare and save.** The timer uses [office time](user-stories.md#case-08). It retries unfinished scheduled checks while the dates are still relevant and daily preparation is enabled. Save changed lunches and any [pending updates](data-model.md#updates) together. When the user signs in, opens **Home**, or chooses **Refresh plan**, show the updated plan in Home without sending a separate message.

**Send one summary.** With **Private lunch updates** on, combine new drafts, replacements, changes to placed orders, and eligible offers from one check. Keep multiple changes to one lunch together. A price drop alone stays quiet. For a notification covering just Monday, initialise the thread to Monday. A [two-day summary](user-stories.md#case-09) starts without a default date.

**Check again before each send or retry.** Use the current account link and settings. Drop changes already seen or superseded. Exclude a draft once the user skips the date, places an order, or misses the deadline. A [returning main offer](user-stories.md#case-31) can still apply to an ordered snack. Recheck availability, credit, restrictions, and any required cancellations first. Keep changes to placed orders and safety warnings distinct from draft reminders.

| Event                                                      | Delivery decision                                                                                                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Home, **Refresh plan**, or a current review shows a change | Treat the displayed version of each included lunch as seen. A background Home publication, an old review, or an opening of Messages never counts.                                                      |
| Slack accepts a private message                            | Save its reference and finish delivery. A muted phone or [quiet hours](technology-stack.md#office-time) never cause another send.                                                                      |
| Slack temporarily refuses delivery                         | Keep the pending dates. Retry after the delay Slack specifies, or back off if none is given. Filter again before retrying.                                                                             |
| The service loses Slack’s reply                            | Look for the group in the app’s recent DMs. If found, record delivery. If the check fails, retry the lookup while relevant. Resend only after checking for the original and filtering the dates again. |
| A draft changes after a message was sent                   | Remove obsolete buttons from the earlier message. Always recheck on click, even if updating the message failed. A thread keeps its current date.                                                       |
| Private updates are switched off                           | Drop pending summaries. Continue to show results of requested actions and warnings on affected orders.                                                                                                 |

**One timer handles due work.** After restart, resume scheduled preparation, pending deliveries, and checks on unresolved changes from the database. A summary is due as soon as preparation finishes. A future delivery schedule could change that time independently of the office schedule.

<a id="feedr"></a>

## Which Feedr requests can we avoid?

**Fetch the facts once per check.** Once fuelr has the bowl, both bases, and the extras, it can compare every combination locally. Ask Feedr again when you confirm.

The [API notes](feedr-api.md#operations-seen-in-the-recordings) describe earlier observations. The request combinations below are proposals to test.

| What you do                     | What to try                                                                                                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open **Lunch plan**             | Read the account, office, time zone, restrictions, and upcoming dates together. Group the dates that need menus. Include known future lunches and check for orders missing from the calendar. |
| Open Monday’s lunch             | Ask for delivery windows, vendors, all categories, stock, remaining credit, and ordered items together. Fetch missing details once per distinct item.                                         |
| Change a goal or repeat setting | Compare quantities using the current check. The same item details cover one portion or three.                                                                                                 |
| Edit your Feedr profile         | Read both lists together. Ticking boxes and previewing the changes need no requests. Recheck both lists when you confirm and after saving.                                                    |

<details>
<summary>Which calls can we combine, and which must stay separate?</summary>

**Reading from Feedr**

- **Known dates.** Try asking for Monday and Tuesday under separate names for `me.ccMenu` in one GraphQL query. Include the account fields from `me` when the dates are already known. If one date fails, keep the valid results for the others.
- **One menu.** [Past checks](feedr-api.md#confirmed-by-live-checks) returned the delivery slot and items together without a separate lookup for the start time. Check every window, vendor, and page. One combined item list changed the order used for ties, so try three category lists in one request if needed.
- **Item details.** Request options, ingredients, and nutrition [directly on each menu item](feedr-api.md#browsing-a-full-menu). Use the same [rules for counting choices](user-stories.md#case-21) in drafts and placed orders. Check the group’s name, required quantity, alternatives, and prices. Keep each published figure, including zero. Estimate missing figures when possible and mark them with **~**. An estimate can’t resolve whether the dish already includes an option.
- **Conflicting figures.** When all four figures are published, compare the listed calories with 4 kcal per gram of protein and carbs and 9 kcal per gram of fat. Flag differences over both 50 kcal and 25% of the listed calories. Keep the vendor’s figures. [Why flag only large differences?](evaluations/nutrition-estimates.md#can-a-model-fix-a-bad-label)
- **Existing orders.** The notes show a day query that includes orders across offices. Check the office, vendor, delivery, and cancellation groups before using those items. If necessary, read the relevant dates from [order history](feedr-api.md#reading-and-cancelling-orders), including all pages. An uncertain match can’t authorise a change.

**Changing Feedr**

- **New food.** The [recorded order flow](feedr-api.md#placing-an-order) sent several items for one delivery in a single `initiateCCOrder` request. Include the reviewed quantity for each selection. Save the progress ID, follow `ccOrderProgress`, and use the transaction ID for `ccOrderByTransaction`. Check each item and quantity on the receipt.
- **Portions with options.** Send two bowls with Rice as one line with quantity two and Rice selected once. [The receipt counts Rice twice](feedr-api.md#checking-purchase-receipts). A £2 extra on both bowls adds £4 to the line total. Send a bowl with Rice and a bowl with Greens as separate lines and match each by its choices, even if the receipt lists Greens first.
- **Cost.** Compare the cost of new food with the remaining employer credit (`availableSubsidy`). Convert the credit from pounds to pence before comparing. Exclude personal funds and omit `minimumPaymentValue` and `topupValue`. After checkout, check `personalCreditsUsed` and any amount still due. A £0 balance alone doesn’t establish who paid.
- **Cancellations.** Send `deleteCCOrderItem` for one item ID at a time so a refusal can stop the next cancellation. When estimating credit, add back only the subsidy on items being cancelled. Verify the actual balance afterwards.
- **Profile.** The [recorded saves](feedr-api.md#fuelrs-own-queries) sent all flags for each list separately. Test sending only the groups that changed, preserving untouched flags. A combined request would still need independent results for the two lists and a fresh read of both.

</details>

<a id="verify"></a>

### What can we assume about vendors and deliveries?

We can build and test with the [example menu](user-stories.md#review-example) while the exact Feedr response is unverified. Assume a day can have several delivery windows and each window can have several vendors. Compare each vendor’s menu separately within each window. Keep each lunch with one vendor in one window.

Example Kitchen and Park Deli both sell £1 Water for Monday’s 12:30–13:00 delivery. These are separate offers.

- **Starting a draft.** If you ask for Water before choosing a vendor, use the [first identical offer](user-stories.md#case-17). Ask if the offers differ.
- **Adding to an order.** If you already ordered Peas from Example Kitchen, add only its Water for that delivery. If that offer is unavailable, explain why [switching vendors would require a new review](user-stories.md#case-39).
- **Missing information.** If the menu can’t identify an existing order’s office, vendor, or window, check the order details. If it’s still ambiguous, explain what’s missing and leave the affected order alone. Other dates can proceed.

### What still needs verification?

- **Vendors and delivery windows.** When a suitable example is available, check how Feedr links each ordered item to its vendor and delivery. Until then, test two vendors in one window, the same vendor in two windows, and an order with no clear match.
- **Failed orders.** The website keeps checking after the status `error`. We haven’t verified whether the order can still succeed. [An uncertain result](user-stories.md#case-46) blocks another order for that date.
- **What if credit changes after the final check?** Feedr’s response is [unverified](feedr-api.md#not-yet-verified). We [assume an empty personal wallet](technology-stack.md#checkout) and can proceed with confirmed orders that pass the employer credit check. If the outcome is unclear, [check the order without resending](user-stories.md#case-46).

<a id="coverage"></a>

## Check the design against the 64 scenarios

Open a group to find the operation responsible for a decision. Each number links to the full example.

<a id="cases-01-11"></a>

<details>
<summary>01–11 · Finding lunch, signing in, and scheduling</summary>

| Scenario                                        | Operation     | What to check                                                                                                                                                                    |
| ----------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [01 · Sign in](user-stories.md#case-01)         | Check → Plan  | Offer **Connect Feedr** or **Try again**. Confirm the name, company, and office. Show **Refresh plan**, **Settings**, and **Help** below the lunches.                            |
| [02 · Save a draft](user-stories.md#case-02)    | Plan          | Preview Greens on a laptop. Home on a phone shows Rice until the save. Feedr still has no order.                                                                                 |
| [03 · Date and intent](user-stories.md#case-03) | Check → Plan  | Ask which Monday or orange item when unclear. A comparison clears the date. Answering “Tuesday” sets it for later replies. Undo targets the original edit. Editors only preview. |
| [04 · Office time](user-stories.md#case-04)     | Check → Plan  | “Today” follows London time. Compare both vendors and use only one vendor and delivery window per lunch.                                                                         |
| [05 · Change account](user-stories.md#case-05)  | Check         | Reject a second Slack member. Switching disables old buttons. On reconnect, recheck lunches and restore the saved schedule and update preference.                                |
| [06 · Privacy](user-stories.md#case-06)         | Check → Plan  | Use a private conversation. Explain what may be shared. If language help fails, allow manual edits, explain missing estimates, and omit slaw if its dressing can’t be checked.   |
| [07 · Office days](user-stories.md#case-07)     | Plan → Review | Start with Monday to Friday. Allow one extra Thursday. Removing Tuesdays excludes drafts. Each ordered Tuesday requires its own decision before cancellation.                    |
| [08 · Daily check](user-stories.md#case-08)     | Check → Plan  | Use 09:00 at the office even while traveling. If 08:30 fails to save, show 09:00. With daily preparation off, **Home** and **Refresh plan** still prepare drafts.                |
| [09 · Updates](user-stories.md#case-09)         | Plan          | Start with updates on. Group dates in one summary. Retry only current, unseen changes. No repeat after quiet hours or a manual refresh. Reading never orders food.               |
| [10 · Missing draft](user-stories.md#case-10)   | Check         | Distinguish no service, unpublished menu, missing time, no dishes, closed ordering, and a passed deadline. Show a deadline only if supplied.                                     |
| [11 · Incomplete data](user-stories.md#case-11) | Check         | Hide unverified food. Keep other dates usable. Let the user retry from Home. A failed visit schedules no work.                                                                   |

</details>

<a id="cases-12-21"></a>

<details>
<summary>12–21 · Choosing a lunch and explaining the menu</summary>

| Scenario                                          | Operation    | What to check                                                                                                                                                                                          |
| ------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [12 · Best fit](user-stories.md#case-12)          | Plan         | At 50 g, prefer the £18 salad lunch (49 g) to the £15 bowl (~50 g, including ~20 g estimated). At 45 g, choose the £14 wrap.                                                                           |
| [13 · No goal](user-stories.md#case-13)           | Plan         | Choose the first suitable main with the cheapest required options. Rice wins by menu order. The bowl stays £13 even if repeats are allowed.                                                            |
| [14 · Spare credit](user-stories.md#case-14)      | Check        | Show individual additions and combinations. Closing **What fits?** keeps the £15 bowl.                                                                                                                 |
| [15 · Use the rest](user-stories.md#case-15)      | Plan         | Spend £3 on Orange juice and Water (~51 g total). With drinks excluded, choose slaw (~52 g). With repeated drinks allowed, 3 × Water keeps the total at ~50 g. Show any remainder.                     |
| [16 · Tight budget](user-stories.md#case-16)      | Plan         | At £13 choose salad and Peas. At £10 offer Peas, Orange slaw, and Orange juice for £7. Wait for agreement before including a snack in a review.                                                        |
| [17 · Full menu](user-stories.md#case-17)         | Check        | Allow browsing on ordered or skipped days. Mark exclusions and sold-out items. Prefer the current vendor for Water, then the first identical offer. Ask if offers differ.                              |
| [18 · Compare bases](user-stories.md#case-18)     | Check → Plan | Comparing ~8 g and ~40 g of carbs changes nothing. Asking for Greens edits the base and leaves the total at £15.                                                                                       |
| [19 · Estimated figures](user-stories.md#case-19) | Check        | Separate vendor figures for the bowl from estimates for Rice and Extra chicken. Mark affected values and totals, including ~50 g of protein.                                                           |
| [20 · Quantities](user-stories.md#case-20)        | Check        | Two juices cost £4 and supply 176 kcal. Multiply per serving, preserve zeroes, and keep figures readable on narrow screens.                                                                            |
| [21 · Missing figures](user-stories.md#case-21)   | Check → Plan | Count each option once. If inclusion is unclear, withhold the affected total. Retain figures for orders no longer listed. Prefer usable figures, then explain the fallback to the first suitable main. |

</details>

<a id="cases-22-33"></a>

<details>
<summary>22–33 · Edits, replacements, and skipped days</summary>

| Scenario                                        | Operation     | What to check                                                                                                                                                                                          |
| ----------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [22 · Switch vendor](user-stories.md#case-22)   | Plan          | A main swap keeps Water where possible. Preview what a vendor change loses. Keep the old proposal if declined or unavailable. **Any vendor** reopens the choice.                                       |
| [23 · Required base](user-stories.md#case-23)   | Plan          | Ask Rice or Greens if both are requested. Removing extras leaves the required base in place.                                                                                                           |
| [24 · Any combination](user-stories.md#case-24) | Plan          | Allow just Water or two different mains at £24. Ask which vendor to use if choices conflict. “Two” sets the total and “one more” adds one, regardless of repeat settings.                              |
| [25 · Stock or budget](user-stories.md#case-25) | Plan          | Offer £17 without Extra chicken for two juices. Ask before reducing a requested quantity. Explain unknown stock. Repeat permission never overrides a vendor limit.                                     |
| [26 · Suggested swap](user-stories.md#case-26)  | Plan          | Offer Water to make room for Cheese. Declining leaves the original draft intact. A price change requires a new decision.                                                                               |
| [27 · Strict rule](user-stories.md#case-27)     | Plan          | With no chicken, pick the salad, both sides, and Orange juice (£18, 49 g). Keep the rule if the salad sells out. A simple preference for salad permits a swap.                                         |
| [28 · Better fit](user-stories.md#case-28)      | Plan          | Keep Water. Switch fuelr’s £17 salad lunch to the £16 bowl when the vendor confirms its 50 g of protein. Keep a salad the user chose. A lower price alone updates silently.                            |
| [29 · Vendor choice](user-stories.md#case-29)   | Plan          | After the £18 salad lunch sells out, switch to Park Deli only if the vendor is flexible. A tie keeps the draft. Offer **Any vendor** if needed.                                                        |
| [30 · Missing base](user-stories.md#case-30)    | Plan          | Replace sold-out Rice and explain both the new base and slaw in one update. Wait if Rice was mandatory.                                                                                                |
| [31 · Main returns](user-stories.md#case-31)    | Plan → Review | Waiting permits a new draft. “For now” permits one offer per date, rechecked before delivery or retry. “Only” or an existing main suppresses it. An ordered snack needs confirmation to add or switch. |
| [32 · Undo or reset](user-stories.md#case-32)   | Plan          | Undo only if the prior edit is still possible. **Pick again** keeps date rules and vendor. **Reset Monday** clears them, including repeat exceptions, and restores account defaults.                   |
| [33 · Skip](user-stories.md#case-33)            | Plan → Review | Suppress that date’s draft and alerts. **Plan this day** restores feasible choices. Keep ordered food unless cancellation is confirmed and succeeds.                                                   |

</details>

<a id="cases-34-45"></a>

<details>
<summary>34–45 · Ordering, changing, and cancelling food</summary>

| Scenario                                             | Operation      | What to check                                                                                                                                                                                    |
| ---------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [34 · Place order](user-stories.md#case-34)          | Review → Apply | Show the exact lunch, £15 total, and £3 of £18 remaining. Submit only after confirmation. Stop with £14, unknown coverage, or a payment request. Report any personal charge or amount due.       |
| [35 · Several dates](user-stories.md#case-35)        | Review         | Include only ready new orders. Omit dates without drafts. Hide the order action when none qualify.                                                                                               |
| [36 · Price changes](user-stories.md#case-36)        | Apply → Review | Even a £1 price drop needs approval. Look for another lunch if credit no longer covers the original.                                                                                             |
| [37 · Review changes](user-stories.md#case-37)       | Apply → Review | Changes to requirements, vendor, delivery, food, or quantities need review. Menu order alone doesn’t. Unaffected confirmed dates can proceed.                                                    |
| [38 · Old button](user-stories.md#case-38)           | Apply → Review | After Water is added, pressing the £15 button opens the £16 review. Confirming the new review twice sends just one order.                                                                        |
| [39 · Website order](user-stories.md#case-39)        | Review → Apply | With £2 Peas ordered, add £1 Water from that vendor only. Explain any switch before proposing it.                                                                                                |
| [40 · Same total](user-stories.md#case-40)           | Check → Review | The £14 review adds only Peas if Water was bought online. If Water was requested in Messages, review both additions. Existing Peas fulfil the request.                                           |
| [41 · Grouped portions](user-stories.md#case-41)     | Review         | Cancel one of two separate Waters. If grouped, warn that both must be cancelled before reordering one and both could be lost.                                                                    |
| [42 · Replace food](user-stories.md#case-42)         | Review → Apply | A base change keeps Water. A vendor switch replaces Water too. Show the risk before confirmation. If any prerequisite fails, cancel nothing.                                                     |
| [43 · Cancel some or all](user-stories.md#case-43)   | Apply          | Check all items first. If only Water is cancellable, offer it separately unless switching vendors. If a cancellation fails midway, stop and show what remains. Emptying a draft cancels nothing. |
| [44 · Website cancellation](user-stories.md#case-44) | Check → Review | Leave cancelled Water out of the new £13 review. After a full cancellation wait for **Plan this day**. Show later website orders even on skipped days.                                           |
| [45 · Sold out](user-stories.md#case-45)             | Check          | A sell-out leaves accepted food ordered. Explain the risk of cancelling. Notify the user if Feedr actually substitutes the meal.                                                                 |

</details>

<a id="cases-46-49"></a>

<details>
<summary>46–49 · Missing replies and partial results</summary>

| Scenario                                           | Operation     | What to check                                                                                                                                                  |
| -------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [46 · Lost reply](user-stories.md#case-46)         | Apply → Check | On restart, check the outcome. Allow browsing. Block another order for the date until an authoritative result arrives.                                         |
| [47 · Partial receipt](user-stories.md#case-47)    | Check         | Distinguish an accepted order awaiting a price from an item still awaiting acceptance. Offer **Contact Feedr** with a message the user reviews before sending. |
| [48 · Failed replacement](user-stories.md#case-48) | Apply → Check | Wait for confirmed cancellations. If salad then sells out, report only Water ordered. If both items were cancelled and the wrap sells out, report no lunch.    |
| [49 · Mixed results](user-stories.md#case-49)      | Apply → Check | Preserve Monday’s success. Distinguish a refused Tuesday from one never sent. Review Tuesday separately.                                                       |

</details>

<a id="cases-50-57"></a>

<details>
<summary>50–57 · Tastes, nutrition goals, and repeat portions</summary>

| Scenario                                                   | Operation     | What to check                                                                                                                                                                                                            |
| ---------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [50 · Foods to avoid](user-stories.md#case-50)             | Plan          | Avoiding Orange juice as a drink allows the slaw. Avoiding it as an ingredient excludes both. “Never pick drinks” excludes Water as well as Orange juice, even with repeats on.                                          |
| [51 · Day exception](user-stories.md#case-51)              | Plan          | Allowing Cheese differs from adding it. Neither request can override a Milk allergy.                                                                                                                                     |
| [52 · One day and future lunches](user-stories.md#case-52) | Plan          | Declining “Avoid chicken in future?” keeps Monday’s no-drinks rule. Accepting it excludes chicken on Monday and future days.                                                                                             |
| [53 · Nutrition goals](user-stories.md#case-53)            | Plan          | Ask whether 150 g a day means 50 g for lunch. Allow ranked goals for calories, protein, carbs, and fat. Adding Minimise carbs after Maximise protein switches Rice to Greens.                                            |
| [54 · Priority](user-stories.md#case-54)                   | Plan          | Minimise carbs, then aim for 50 g of protein. The £15 bowl wins. Adding a 26 g fat target brings back Cheese for £1.                                                                                                     |
| [55 · Monday only](user-stories.md#case-55)                | Plan          | At 40 g, choose the salad or keep your chosen bowl with Rice and Peas. Clearing the override restores 50 g.                                                                                                              |
| [56 · Repeat settings](user-stories.md#case-56)            | Plan          | Start with all three off. Allow repeated sides. Turn them off for Monday, restore the default, then allow all repeats for Monday. Clearing the account settings leaves Monday’s exception intact.                        |
| [57 · Portion counts](user-stories.md#case-57)             | Plan → Review | With salad and no drinks, check 48 g by default, 58 g with repeated sides, and 54 g with only 2 × Peas in stock. After repeats are disabled, the old button opens the £16 review. At £24, two salads and Peas give 86 g. |

</details>

<a id="cases-58-64"></a>

<details>
<summary>58–64 · Changing the Feedr profile and checking lunches</summary>

| Scenario                                       | Operation      | What to check                                                                                                                                                                     |
| ---------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [58 · Profile editor](user-stories.md#case-58) | Check          | Edit several selections privately without saving. Clarify “nuts” and report unavailable settings. No menu is required.                                                            |
| [59 · Exact profile](user-stories.md#case-59)  | Review → Apply | Check both lists. Show changes to each affected list. Discard sends nothing. Review online changes unless Feedr already has the requested settings.                               |
| [60 · Partial save](user-stories.md#case-60)   | Apply → Check  | Read both lists after saving. Report an unchanged Halal flag separately from a saved Sesame flag. Never retry a save automatically.                                               |
| [61 · Add or remove](user-stories.md#case-61)  | Check → Plan   | Check all three drafts in both directions. Halal changes three. Milk alone changes none. Keep compatible picks. With Halal and repeated sides, choose salad and 2 × Peas for £15. |
| [62 · Every option](user-stories.md#case-62)   | Plan           | Reject Greens with missing allergen data when checking Sesame. Offer **Any vendor** if Park Deli has no suitable main. Removing Kosher restores eligible dates.                   |
| [63 · Ordered food](user-stories.md#case-63)   | Check → Plan   | Warn about ordered Rice even with Greens proposed. Include website orders and closed orders. Recheck remaining restrictions after a removal.                                      |
| [64 · Missing menu](user-stories.md#case-64)   | Check → Plan   | Keep the verified profile. Retry Tuesday’s menu read, block new Tuesday orders, and let Monday proceed.                                                                           |

</details>

[Back to the four operations](#operations) · [Example menu](user-stories.md#review-example)

<!-- Review notes · 18 December 2026

Daily summary while travelling
A better example would be "send my summary at 09:00 local Mac time", which is really what the user would be after in this type of scenario. They get the notification at 9:00am regardless of where they are in the world.
-->
