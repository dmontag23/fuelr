# Implementing fuelr for Slack

Start with the [Slack app setup](../README.md#slack-app-setup). Use fictional accounts and lunches in automated tests. For manual checks in Slack, sign in with an authorised Feedr account.

**Build towards one confirmed order first.** In [scenario 13](user-stories.md#case-13), a user with no nutrition goal gets a £13 Chicken bowl with Rice. That lunch lets a reviewer test sign-in, planning, confirmation, and recovery together before the app needs estimates, an editor, or Messages.

| In order               | What becomes possible                                   |
| ---------------------- | ------------------------------------------------------- |
| [B2–B4](#connect)      | Return to the right account on any device.              |
| [C1–C6](#first-draft)  | Open Home and get a suitable draft from the real menu.  |
| [D1–D4](#order)        | Confirm one order and verify what Feedr accepted.       |
| [E1–E4](#goals)        | Get a lunch that fits ranked nutrition goals.           |
| [F1–F4](#edit)         | Change a draft without losing other choices.            |
| [G1–G3](#conversation) | Ask about lunch and make edits in a private thread.     |
| [H1–H5](#morning)      | Prepare lunches on schedule and review several at once. |
| [I1–I4](#changes)      | Add to, cancel, or replace an existing order.           |
| [J1–J3](#preferences)  | Set food rules, allow repeats, and use spare credit.    |
| [K1–K2](#profile)      | Update allergies and dietary preferences on Feedr.      |

## How to use this plan

Each numbered heading is one proposed PR. Its check gives a concrete example. The linked [scenarios](user-stories.md#review-index) define the full behaviour. Use the [example menu](user-stories.md#review-example) unless a live check is specified.

- **Keep a decision and its proof together.** A two-date confirmation includes the result for each date. Recovering a lost receipt gets a separate PR because testing it requires interrupting the service.
- **Adjust the boundaries as the code takes shape.** Split a PR if a second decision could ship independently and needs different evidence. Combine adjacent steps if one would only prepare unused code for the next.
- **Include only what the outcome needs.** Add each permission, migration, and [retention rule](data-model.md#retention) with its first use. Extend earlier checks when a new feature affects them. Keep unfinished actions out of Slack.
- **Verify each change.** Run `npm run check`. Use signed Slack requests, simulated Feedr responses, a controlled clock, and real PostgreSQL for concurrency. CI needs no live credentials. For a visible change, include a short Slack walkthrough and expected result in the PR. A focused automated test is enough for an internal decision or failure.
- **Keep live changes separate from merging.** Use the [live checks](#live-checks) before enabling each type of Feedr change. [Hosting](#handover) can proceed independently.

<a id="connect"></a>

## B · Connect one Slack member to one Feedr account

<a id="b2"></a>

### B2 · Connect once and return on any device

**Connect Feedr** opens the browser directly from Home. After signing in, the same Slack member can return on any device, even after a service restart.

- Show a private code beside the sign-in link in Home. Keep the code out of the URL. A browser can open before the Slack click arrives. A second visit to Home must preserve the code and its expiry. Only one browser can complete sign-in.
- Use the verified Feedr company and user IDs to identify the [account](data-model.md#account). Save the current Slack workspace, member, fresh link ID, and encrypted session together. Keep the key outside the database.
- Introduce PostgreSQL with just the `account` migration. Enforce one active link in each direction. Check the link before using an old action or publishing a result. Reject a late sign-in if the link has changed. Report success only after the transaction commits.
- Run the migration and tests on a fresh database in CI. Race two members for one account. Only one succeeds. Test workspace isolation and check that neither the database nor logs contain a plaintext session.

**Slack check**

Choose **Connect Feedr** once. Type or paste the code from Home and sign in. Restart the service and open Home on a second device. The same member sees the plan. Another member sees **Connect Feedr**. [01](user-stories.md#case-01) · [05](user-stories.md#case-05)

### B3 · Disconnect or switch accounts

Both actions retire the current link on every device. A switch verifies the target before replacing the link in one transaction. Disconnect removes the session. Keep saved choices with the Feedr account. When adding schedules and messages, verify that disconnecting stops both and reconnecting leaves them off.

- Cancel a switch and keep A. Switch A → B → A. A button issued before the first switch can no longer open the plan. Disconnect on a phone and check that the laptop loses access too. [05](user-stories.md#case-05)

### B4 · Sign in to Feedr and recover from expiry

Verify the real sign-in flow with an authorised account. Keep the Slack code check and the company-controlled sign-in page. Explain what access is used for. Verify the returned identity, company, office, and time zone. Keep passwords out of Slack, storage, and logs.

- Switch to an account at another company. Home shows the new company. Expire that session and check that only the same Feedr company and user can restore the link. [01](user-stories.md#case-01) · [05](user-stories.md#case-05) · [06](user-stories.md#case-06)

<a id="first-draft"></a>

## C · Prepare the first draft in Home

Validate each [Feedr read](application-logic.md#feedr) where it enters fuelr. A missing answer stays unknown. Check combined requests against separate reads before relying on them.

### C1 · Show when and where lunch is available

Read the office calendar, delivery windows, ordering status, and remaining employer credit. Use office time for dates and whole pence for costs. Show a deadline only when supplied.

- Set the clock to Sunday in New York and Monday in London. Check the six availability states. A 50p dip against £18 leaves 1,750 pence. Missing credit stays unknown. [04](user-stories.md#case-04) · [10](user-stories.md#case-10)

### C2 · Show what Feedr has already accepted

Check order history for relevant dates, including orders missing from the calendar. Keep the observed items and cancellation groups on the [lunch](data-model.md#lunch). Resolve the office, vendor, and delivery before allowing changes.

- Find a website order missing from the calendar. Sell out its bowl, substitute it, then cancel it online. Only the last two events change the order. After a full cancellation, wait for **Plan this day** before preparing a replacement. [39](user-stories.md#case-39) · [44](user-stories.md#case-44) · [45](user-stories.md#case-45)

### C3 · Browse a delivery’s full menu

Show every vendor, category, and page in menu order. Open an item to see stock, ingredients, labels, required choices, and extra charges. Fetch each offer’s details once per check.

- Find both vendors’ £1 Waters, open the bowl, compare its included bases and £2 extra, then go back. The lunch stays unchanged. [17](user-stories.md#case-17) · [23](user-stories.md#case-23)

### C4 · Explain which food fits the Feedr profile

Show allergies and dietary preferences in **Feedr profile** even when the menu is unavailable. Apply restrictions to every item and option. Flag affected orders, including closed ones. Keep the warning until the ordered food or the restriction changes.

- Add Sesame on Feedr. Rice is excluded. If Greens has unknown allergen information, neither base qualifies. A previously ordered bowl with Rice still carries a warning. [58](user-stories.md#case-58) · [62](user-stories.md#case-62) · [63](user-stories.md#case-63)

### C5 · Save a suitable lunch without a goal

When the user signs in, opens **Home**, or chooses **Refresh plan**, choose the first suitable main and cheapest required choices within credit. Stay with one vendor and delivery. Recheck affected days when restrictions change in either direction.

- Get the £13 bowl with Rice. Add Kosher on the simulated website. Home counts **No lunch planned** once and explains why. Check that **Lunch details** names the restrictions when different mains fail for different reasons. Remove Kosher and get the bowl back. Never prepare a new order for an ordered or closed date. [01](user-stories.md#case-01) · [13](user-stories.md#case-13) · [62](user-stories.md#case-62)

### C6 · Keep other dates usable when a check fails

Keep the last verified lunch and check time. Block changes to unchecked food. **Try again** and the service timer retry missing reads. A late result cannot overwrite a newer lunch or Home view.

- Lose Monday’s menu at 10:00. Show its 09:00 draft and prepare Tuesday. Lose only Park Deli’s menu and keep its draft until the next successful check. [11](user-stories.md#case-11) · [64](user-stories.md#case-64)

<a id="order"></a>

## D · Place one order from Home

Use simulated checkout through D3. An order can reach Feedr only after [the checkout checks](#live-checks) pass.

### D1 · Detect changes to a reviewed lunch

Bind the [exact terms](data-model.md#review) to the current account and link in `review_part`. Compare them with the saved proposal and a fresh Feedr check. Return a new review if the terms changed. Test this decision before enabling the confirmation button.

- Recheck the £13 bowl. A £1 price drop or a different delivery requires a new review. Moving Rice down the menu changes nothing. Unknown credit and payment requests block checkout. [34](user-stories.md#case-34) · [36](user-stories.md#case-36) · [37](user-stories.md#case-37) · [38](user-stories.md#case-38)

### D2 · Accept a confirmation once

Accept **Place order** only for a current, fully covered review. In one short PostgreSQL transaction, recheck ownership and revisions, then let one confirmation proceed. Record the attempt before sending. Show the result on Home. Closing the review sends nothing.

- Race two current reviews, then repeat the winning press. The simulator sees one purchase. With only £12 left for the bowl, it sees none and the user sees the £1 shortfall. [34](user-stories.md#case-34) · [38](user-stories.md#case-38)

### D3 · Resolve a missing or partial receipt

Save progress per item. The timer checks [uncertain results](data-model.md#results) without repeating a purchase, including after restart or reconnection. Block further purchases on that date until acceptance is known. Offer **Contact Feedr** with a message the user can review.

- Interrupt checkout before and after recording the attempt. Distinguish unsent food, missing acceptance, and an accepted order awaiting its price. Empty history cannot settle an uncertain purchase. Tuesday still works. [05](user-stories.md#case-05) · [46](user-stories.md#case-46) · [47](user-stories.md#case-47)

### D4 · Send a confirmed order to Feedr

Use the same order flow for Feedr’s checkout request, progress lookup, and receipt. Omit payments and top-ups. Check the actual items, quantities, options, employer credit used, and any unexpected amount due.

- Replay sanitised responses through the real request code. Verify the £13 order, a lost reply, and an unexpected personal charge. None of those responses can trigger a second purchase. [34](user-stories.md#case-34) · [46](user-stories.md#case-46) · [47](user-stories.md#case-47)

<a id="goals"></a>

## E · Match the user’s nutrition goals

### E1 · Explain the figures for each portion

Show **Nutrition for this lunch** and the same figures in **Full menu**. Track what each figure includes. Keep known figures for ordered food that disappears from the menu.

- Two juices cost £4 and supply 176 kcal and zero fat. Count each option once. Withhold only the affected total if the vendor’s figures might already include Rice. Check the breakdown on a phone. [18](user-stories.md#case-18) · [19](user-stories.md#case-19) · [20](user-stories.md#case-20) · [21](user-stories.md#case-21)

### E2 · Fill gaps with labelled estimates

Introduce the optional language service for missing figures. Mark estimates and totals that use them. Explain data use in **Privacy** and keep saved restrictions out of requests.

- With the example estimates, the bowl with Rice and Extra chicken has about 686 kcal and 50 g of protein. Disable estimates. The vendor’s figures stay available. Missing figures say **Unavailable**. [06](user-stories.md#case-06) · [19](user-stories.md#case-19) · [21](user-stories.md#case-21)

### E3 · Choose the best whole lunch

Let the user set or remove a lunch target in **Settings → Edit goals**. Store it as the first entry in the account’s goal list. Compare whole lunches across vendors, including required options, extras, and any mix of distinct sides and drinks. Apply the [tie rules](application-logic.md#saved-rules) and explain any fallback for missing figures.

- Set a 50 g protein goal and get the £15 bowl. At £13 credit, get salad and Peas. With £18 restored, a 45 g goal picks the £14 wrap and a 500 kcal goal picks the £11 salad. [12](user-stories.md#case-12) · [13](user-stories.md#case-13) · [16](user-stories.md#case-16) · [21](user-stories.md#case-21) · [53](user-stories.md#case-53)

### E4 · Set priorities for all lunches or one date

Rank goals for calories, protein, carbs, and fat. For each, choose a target, maximise it, or minimise it. Reconsider affected drafts. Reviews show only the active goals in priority order.

- Override Monday’s 50 g target with 40 g. Monday gets the salad. Tuesday keeps the bowl. Clear the exception and reverse two priorities. Remove all goals and check that nutrition stays hidden until requested. [53](user-stories.md#case-53) · [54](user-stories.md#case-54) · [55](user-stories.md#case-55)

<a id="edit"></a>

## F · Edit a draft in a Slack dialog

### F1 · Save a change without overwriting another edit

Start with the bowl’s base and extras. Keep previews private. On save, remember who picked each option and show a fresh review in the same dialog. Compare concurrent edits with the starting draft and ask before combining them.

- Preview Greens on a laptop. A phone still shows Rice. Discard, then try saving. Start a refresh before saving Greens. Finish it afterwards. Greens stays selected and no slaw is added. [02](user-stories.md#case-02) · [18](user-stories.md#case-18) · [23](user-stories.md#case-23) · [38](user-stories.md#case-38)

### F2 · Choose exact items and portions

Allow any mix from one vendor and delivery, including no main. Record who chose each item, quantity, and option. Keep portions with different bases distinct.

- Save just Water, two Waters, or two mains at £24. Add Water during the Greens preview. Approve the combined £16 lunch. An open £15 review can no longer place it. [20](user-stories.md#case-20) · [24](user-stories.md#case-24) · [38](user-stories.md#case-38)

### F3 · Keep the user’s picks when the menu changes

Preview a main or vendor change, including lost items. Respect a fixed vendor. **Pick again** keeps it. **Any vendor** reopens the choice. On refresh, replace fuelr’s picks if they become unavailable or another lunch better fits the goals. Explain replacements together.

- Preview the loss of Peas on switching to Park Deli. With **Any vendor**, bring back the bowl. Keep the user’s Water and replace only a salad fuelr picked. Sell out Rice and explain the switch to Greens and slaw. A tie keeps the draft. [22](user-stories.md#case-22) · [28](user-stories.md#case-28) · [29](user-stories.md#case-29) · [30](user-stories.md#case-30)

### F4 · Ask before changing another item

When a change exceeds credit, stock, or vendor limits, offer a feasible alternative and recheck it before saving. Explain unknown stock. Declining leaves the draft intact.

- Ask for two juices with the £15 bowl. Offer £17 without Extra chicken. Try the Cheese and Water swap, change the price before accepting, and check that the user gets a new choice. [25](user-stories.md#case-25) · [26](user-stories.md#case-26)

<a id="conversation"></a>

## G · Use private Slack conversations

Messages reuse the same lunch decisions as Home. A message can request a review. Only a button on that review can authorise a change on Feedr.

### G1 · Answer a lunch question privately

Enable writable Messages and the [Slack events and scopes](technology-stack.md#slack) for private replies and shared mentions. Answer explicit questions in their thread. Ignore repeated deliveries, bot echoes, and message edits. Shared mentions get only a private link.

- Compare Monday’s bases privately. Mention fuelr in a channel and verify that no account lookup or language request occurs. Disable interpretation and use the menu instead. [03](user-stories.md#case-03) · [06](user-stories.md#case-06) · [18](user-stories.md#case-18)

### G2 · Resolve the date and missing choices in each thread

Persist [thread context](data-model.md#slack-threads) in `slack_thread`. A correction changes the default date. A comparison clears it. Expire unanswered clarifications and discard the conversation text. Old threads lose their default on an account switch.

- Compare two dates, ask what Water costs, answer “Tuesday”, then restart. The next question still means Tuesday. A different thread is unchanged. A new conversation has no default. [03](user-stories.md#case-03) · [05](user-stories.md#case-05) · [17](user-stories.md#case-17)

### G3 · Apply a clear request once

Save a clear draft request and its Slack event reference together. Offer **Undo last edit** for the latest saved change from either Messages or the editor. Recheck availability before restoring it. **Type a change** affects only the editor preview. Use buttons for **Save goals** and **Review order**.

- Clarify “Add orange” before editing. Replay “Add Water” after a restart. Only one Water appears. Correct Monday to Tuesday, then undo Monday’s edit. “Order it” offers a review for Tuesday. “Yes” orders nothing. [02](user-stories.md#case-02) · [03](user-stories.md#case-03) · [32](user-stories.md#case-32) · [34](user-stories.md#case-34) · [38](user-stories.md#case-38) · [53](user-stories.md#case-53)

<a id="morning"></a>

## H · Prepare and review several days

This completes the [first everyday journey](user-stories.md#story-1). The user can go from a scheduled Slack update to a confirmed lunch.

### H1 · Plan only the requested office days

Set regular days, add a one-off date, skip a lunch, or restore it with **Plan this day**. Preserve feasible choices. Removing an office day leaves existing orders visible.

- Remove Tuesdays, skip one Monday, and add one Thursday. Check that Tuesday’s draft disappears and an ordered Tuesday stays visible. [07](user-stories.md#case-07) · [33](user-stories.md#case-33)

### H2 · Confirm several new orders together

Group only ready new orders. Give each date its own review part and result. Hide the action if none qualify. Keep changes to existing orders separate.

- Review Monday and Tuesday. Explain why Wednesday is missing. Keep Monday’s success if Tuesday changes, Feedr refuses it, or its request never starts. Show the reason for Tuesday and offer a new review when eligible. [35](user-stories.md#case-35) · [37](user-stories.md#case-37) · [49](user-stories.md#case-49)

### H3 · Run preparation on office time

Let the user set a daily time at the [delivery office](technology-stack.md#office-time). Run due checks on the existing timer and save the next run with the result. Expiry pauses preparation. A failed settings save keeps the previous time.

- Check 09:00 London time across a clock change and restart while the user is in New York. Save Greens during the run. Check that the saved edit wins. Turn preparation off and verify that opening Home still checks lunches. [04](user-stories.md#case-04) · [05](user-stories.md#case-05) · [08](user-stories.md#case-08) · [28](user-stories.md#case-28)

### H4 · Decide what still merits one private update

For an opted-in account, group changes from one scheduled check. Include a lost draft once if no main can replace it. Keep dietary details in the lunch itself. Save `lunch_update` rows with the lunches. Filter out seen and obsolete versions. Manual checks stay quiet. Verify the summary in simulation before enabling delivery.

- Include a base change and slaw together. Keep a website substitution. Omit price drops and skipped drafts. Publishing Home in the background leaves both dates pending. Reviewing Monday leaves only Tuesday. [09](user-stories.md#case-09) · [28](user-stories.md#case-28) · [30](user-stories.md#case-30) · [33](user-stories.md#case-33) · [45](user-stories.md#case-45)

### H5 · Deliver the summary and recover interrupted sends

Enable **Private lunch updates** with [delivery recovery](data-model.md#updates). Only a single-date message sets the thread’s date. Retire obsolete buttons and filter again on retry. If Slack’s reply is lost, check for the original message before resending. Switching off updates or disconnecting discards pending deliveries.

- Interrupt delivery after Slack accepts the summary. Find the original in the test app’s DM. Open both orders from it and confirm in the simulator. Test a refusal, a failed lookup, and turning updates off. Quiet hours never trigger another send. [03](user-stories.md#case-03) · [05](user-stories.md#case-05) · [09](user-stories.md#case-09) · [35](user-stories.md#case-35)

<a id="changes"></a>

## I · Change an order that already exists

Each confirmation here covers one lunch. Reuse the checks, attempt records, and recovery from D. Verify each new kind of change in the simulator before enabling it on Feedr.

### I1 · Order only the missing portions

For an [existing order](user-stories.md#story-2), compare requested quantities with Feedr’s latest order for that vendor and delivery. Carry forward only unfinished changes and respect website cancellations. Reapply relevant settings and check the exact additions even when the new total matches.

- Start with an ordered salad and a proposal for Peas. Water bought online leaves £2 to order. Water added in Messages leaves £3. Both lunches total £14. Buying Peas online fulfils that request. [39](user-stories.md#case-39) · [40](user-stories.md#case-40) · [44](user-stories.md#case-44)

### I2 · Cancel some or all of a lunch

Offer a separate cancellation review for each affected order, including when the user skips an office day. Check all cancellation rights first. Offer a smaller cancellation separately if possible. Send one item at a time and stop at the first refusal or missing reply.

- Cancel one of two separately ordered Waters. In a separate test, refuse the second step of a full cancellation. Show what remains and verify that a repeated press cannot cancel anything else. [07](user-stories.md#case-07) · [33](user-stories.md#case-33) · [41](user-stories.md#case-41) · [43](user-stories.md#case-43) · [48](user-stories.md#case-48)

### I3 · Replace food without assuming the new order will succeed

Explain grouped portions and the risk of losing food. Check the replacement and expected credit before cancelling. After all cancellations succeed, check stock and actual credit again before ordering.

- Try reducing two grouped Waters to one. Check the warning that both could be lost. If salad sells out after cancelling the bowl, Water remains. If the wrap sells out after both items are cancelled, no lunch remains. [41](user-stories.md#case-41) · [42](user-stories.md#case-42) · [48](user-stories.md#case-48)

### I4 · Offer a main when it becomes available

On **No lunch planned** days, change **View details** to **See options**. Keep the explanation and let the user choose sides or drinks, accept a suggested draft, or wait. Waiting removes the day from the review count. Recheck each offer before sending or retrying it, including credit and cancellation rights. Reuse addition and replacement reviews for ordered snacks.

- With £10 credit, check that the £7 suggestion stays out of the review until saved. Raise credit to £18. Waiting for a main produces a draft. A snack “for now” gets one offer. A snack chosen as the whole lunch gets none. Ignoring an offer leaves any order intact. [16](user-stories.md#case-16) · [31](user-stories.md#case-31)

<a id="preferences"></a>

## J · Remember how the user likes lunch

The [third journey](user-stories.md#story-3) separates preferences saved in fuelr from the Feedr profile in K.

### J1 · Give a food rule the right scope

Apply an exclusion to an item, ingredient, or category. A lasting preference needs **Save in fuelr**. Reconsider affected drafts and proposed changes. Leave out food whose ingredients cannot be checked against an exclusion. A date exception can override a taste. Feedr restrictions still apply. **Pick again** keeps date rules. **Reset Monday** clears all of Monday’s choices and exceptions.

- Avoid Orange juice as a drink, then as an ingredient. Only the latter excludes slaw. Decline a lasting rule and keep the one-day edit. A strict exclusion survives a sell-out. [06](user-stories.md#case-06) · [27](user-stories.md#case-27) · [32](user-stories.md#case-32) · [50](user-stories.md#case-50) · [51](user-stories.md#case-51) · [52](user-stories.md#case-52)

### J2 · Allow automatic repeats by category

Start with distinct items. Apply each day’s choice for mains, sides, and drinks over the saved defaults. Count repeats across all options. Explicit quantities still win. Recheck any open review.

- Choose the salad, exclude drinks, and maximise protein. Allow repeated sides for £17 and 58 g with three portions of Peas. Turn them off for Monday. Its old button opens the £16 review. Tuesday still allows repeats. [56](user-stories.md#case-56) · [57](user-stories.md#case-57)

### J3 · Show what fits and use spare credit on request

Compare the same eligible combinations for **What fits?** and “Spend the rest”. Keep the existing food, maximise the credit used only when asked, and break ties by goal fit.

- Browse £3 of additions and close without changing lunch. Ask to spend it. Compare juice and Water, slaw when drinks are excluded, and three Waters when repeated drinks are allowed. [14](user-stories.md#case-14) · [15](user-stories.md#case-15)

<a id="profile"></a>

## K · Update the Feedr profile

### K1 · Review the intended profile change

Edit both lists privately from Settings or Messages. Clarify ambiguous requests. Show only changes, recheck both lists, and handle competing website edits. A profile review needs no menu.

- Ask about “nuts” and check the clarification. Select Sesame and remove Halal. Discard and verify that nothing was sent. Repeat after Feedr already has both changes. No save is needed. [58](user-stories.md#case-58) · [59](user-stories.md#case-59)

### K2 · Save and verify each list independently

Send only changed lists after **Save changes on Feedr**. Preserve untouched flags. Prevent an order and profile save from starting together. Block new orders until both lists are verified. Recheck drafts, proposed changes, and orders after additions and removals. Retry reads only.

- Save Sesame but fail to remove Halal. Report each result. Keep the warning on ordered Rice even with Greens proposed. Verify that adding and removing Halal changes all three example drafts. Once the profile is known, a failed Tuesday menu blocks only Tuesday. [59](user-stories.md#case-59) · [60](user-stories.md#case-60) · [61](user-stories.md#case-61) · [62](user-stories.md#case-62) · [63](user-stories.md#case-63) · [64](user-stories.md#case-64)

<a id="live-checks"></a>

## Before enabling a live action

These checks belong to the PR that introduces the action. Simulate failures and keep unverified combinations disabled for real accounts. Use an authorised account for live checks. Only confirm a change the user intends to keep.

| Action           | Evidence to review                                                                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign in and read | Compare each read with Feedr as it is introduced. Check identity, both lists, deliveries, menu order, options, orders, and employer credit. Keep recordings and secrets out of Git.                                                     |
| Place an order   | Verify [coverage and payment behaviour](technology-stack.md#checkout), including the empty personal wallet assumption. Check the receipt against each reviewed portion and option. Confirm once and check the result without resending. |
| Change an order  | Verify the [vendor, window, and cancellation groups](application-logic.md#verify). Prove a failed cancellation stops the sequence and a replacement requires fresh credit.                                                              |
| Save the profile | Check both lists after a single-list save, a partial result, and a lost reply. Confirm that retries cannot send a second save.                                                                                                          |

<a id="handover"></a>

## Before sharing an installation

A7 is a deferred rehearsal, separate from the product PRs. Each company decides when to host the service and promote a release.

- Test each [installation](technology-stack.md#ownership) with its own Slack app, database, and key. A link, action, or session from another installation must fail.
- Rehearse the migration and a restore with writes disabled. Check that settled data expires and unresolved results survive. Reconcile pending work before enabling writes. Rolling back the app cannot undo a Feedr order.
- Have a second maintainer verify deployment, credential rotation, recovery, and support for a lost Slack account. Promote the same tested image digest with the target installation’s settings.
