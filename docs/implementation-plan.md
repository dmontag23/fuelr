# Implementing fuelr for Slack

Start with the [Slack app setup](../README.md#slack-app-setup). Use fictional accounts and lunches in automated tests. For manual checks in Slack, sign in with an authorised Feedr account.

**First prove that a user can order one lunch safely.** The [£13 bowl with Rice](user-stories.md#case-13) needs no nutrition goal, editing, or conversation. It tests the most consequential decision in fuelr. If Feedr stops responding after the user confirms the bowl, can fuelr tell whether it was ordered without buying it twice?

| In order               | What the user can do                                               |
| ---------------------- | ------------------------------------------------------------------ |
| [B2–B4](#connect)      | Connect Feedr once and return on any device.                       |
| [C1–C6](#first-draft)  | Review a suitable lunch from the real menu.                        |
| [D1–D3](#order)        | Confirm one order and find out what Feedr accepted.                |
| [E1–E4](#goals)        | Set nutrition goals and get a lunch that fits.                     |
| [F1–F5](#morning)      | Get a private Slack update on schedule and order from it.          |
| [G1–G4](#edit)         | Edit a draft in Home and keep those choices when the menu changes. |
| [H1–H4](#conversation) | Ask for a change in a thread and add to an existing order.         |
| [I1–I3](#changes)      | Cancel or replace ordered food and hear when a main returns.       |
| [J1–J3](#preferences)  | Set food rules, allow repeats, and use spare credit.               |
| [K1–K2](#profile)      | Update allergies and dietary preferences on Feedr.                 |

## Why this order?

- **[Order lunch](user-stories.md#story-1) by F5.** A user can open Friday’s private message, review Monday’s £18 salad lunch against a 50 g goal, and confirm it. The buttons use the same review as Home. Neither typing a reply nor building a custom lunch is required.
- **[Change Tuesday’s lunch](user-stories.md#story-2) by H4.** First let the user select exact portions in Home. Then make adding just the £2 Peas work on a placed order. A typed request can use those same decisions. Replacing an item comes later because it can also require a cancellation.
- **[Save preferences](user-stories.md#story-3) by K2.** Apply food rules to both drafts and proposed changes. Feedr restrictions already protect every lunch from C4. Saving a change to those restrictions through fuelr needs its own confirmation and recovery across all dates.

## How to use this plan

Each numbered heading is one proposed PR. The checks below are examples. The linked [scenarios](user-stories.md#review-index) define the full behaviour. Use the [example menu](user-stories.md#review-example) for automated checks and the current menu for live checks.

- **Keep a decision and its proof together.** A two-date confirmation includes the result for each date. Recovering a lost receipt gets a separate PR because testing it requires interrupting the service.
- **Adjust the boundaries as the code takes shape.** Split a PR if a second decision could ship independently and needs different evidence. Combine adjacent steps if one would only prepare unused code for the next.
- **Include only what the outcome needs.** Add each permission, migration, and [retention rule](data-model.md#retention) with its first use. Extend earlier checks when a new feature affects them. Keep unfinished actions out of Slack.
- **Decide who retries.** If lunch won’t load, the user tries again. After a restart, fuelr resumes checks on uncertain changes, scheduled runs, and pending private updates. If a change might have reached Feedr, check the result without sending the change again.
- **Verify each change.** Run `npm run check`. Use signed Slack requests, simulated Feedr responses, a controlled clock, and real PostgreSQL for concurrency. CI needs no live credentials.
- **Include live checks for every step.** Walk through every new or changed behaviour that can be tested on the running system, including edge cases and recovery. Give the starting conditions, actions, expected results, and cleanup. Identify anything that cannot be verified live and explain how it was tested.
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

Both actions retire the current link on every device. A switch verifies the target before replacing the link in one transaction. Disconnect removes the session and stops scheduled checks and private updates. Keep the user’s choices with the Feedr account, including the draft order schedule and private update setting.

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

### C6 · Keep other dates usable when a lunch won’t load

If Feedr is unreachable, offer **Try again** and **Settings**. If only part of the plan fails, keep saved lunches, hide unverified food, and leave other dates usable. Reopening Home also checks Feedr. A failed visit to Home never starts a background check.

- Lose Monday’s menu at 10:00. Hide its saved bowl and prepare Tuesday. Lose only Park Deli’s menu and verify that fuelr keeps the saved wrap until it can check again. [11](user-stories.md#case-11)
- Simulate a full outage, restart, and advance the clock. Verify that only a user action fetches the plan again. Return an older response last and check that it can’t overwrite newer lunches or a newer Slack screen.

<a id="order"></a>

## D · Place one order from Home

Start with a normal Feedr checkout the user intended to make. Check which details identify the purchase, what shows employer credit used, and what evidence remains if the reply is lost. Use sanitised examples in tests. Keep credentials, recordings, and personal data out of Git.

### D1 · Decide whether one confirmation can proceed

Save the [exact terms](data-model.md#review) in `review_part` when the user opens a review. On confirmation, check Feedr before locking the account. In one short transaction, check the Slack link, latest proposal, current terms, and any pending order. Allow one caller to proceed. Test this decision without sending a purchase.

- A £1 price drop or a different delivery requires a new review. Moving Rice down the menu changes nothing. If Feedr fails to respond, ask for a new confirmation when it’s available. [34](user-stories.md#case-34) · [36](user-stories.md#case-36) · [37](user-stories.md#case-37)
- Race two reviews of the £13 bowl, then repeat the winning press. Exactly one confirmation succeeds. Closing a review, missing credit, a payment request, or having only £12 left must allow none. [38](user-stories.md#case-38)

### D2 · Send one purchase and check what Feedr accepted

Record the attempt before making the request. Use the real checkout code with simulated HTTP responses. Omit payments and top-ups. Match the receipt to each item, quantity, option, and price. Record Feedr’s references, employer credit used, and any personal cost. Leave live checkout disabled.

- Verify a £13 order, a refusal, an unexpected amount due, and a receipt missing a portion or price. If the reply is lost, block another purchase for that date. Tuesday still works. [34](user-stories.md#case-34) · [46](user-stories.md#case-46) · [47](user-stories.md#case-47)

### D3 · Resolve interrupted orders and enable checkout

Start the service timer here. Once an order might have reached Feedr, the user can close Slack and still expect an answer. Save the next check time with the [uncertain order](data-model.md#results). After a restart or reconnection, check Feedr’s progress and order history without repeating the purchase. Show the result on Home. Offer **Contact Feedr** when the user needs help. Enable **Place order** only for combinations that pass the [live checks](#live-checks).

- Open the same draft on two devices. Press **Place order** on both at the same time. Repeat on another date, waiting for the first device to show **Ordered on Feedr** before confirming on the second. For each date, verify one order on Feedr and use automated tests to count outgoing purchase requests. [38](user-stories.md#case-38)
- Close Slack while fuelr checks the order. Check that Home shows the result when the user returns. [46](user-stories.md#case-46)
- Interrupt the service before and after it records that an order might have reached Feedr. After a restart or reconnection, distinguish an unsent order, an order awaiting confirmation, and an accepted order awaiting its price. An empty history cannot settle an uncertain purchase. [05](user-stories.md#case-05) · [46](user-stories.md#case-46) · [47](user-stories.md#case-47)

<a id="goals"></a>

## E · Match the user’s nutrition goals

### E1 · Explain Feedr’s figures for each portion

Show **Nutrition for this lunch** and the same figures in **Full menu**. Track what each figure includes. Keep known figures for ordered food that disappears from the menu.

- Two juices cost £4 and supply 176 kcal and zero fat. Count each option once. Withhold only the affected total if the vendor’s figures might already include Rice. Check the breakdown on a phone. [18](user-stories.md#case-18) · [19](user-stories.md#case-19) · [20](user-stories.md#case-20) · [21](user-stories.md#case-21)

### E2 · Choose the best whole lunch for a list of goals

Compare whole lunches across vendors, including required options, extras, and any mix of distinct sides and drinks. Honour exact choices. Compare goals in priority order, aiming for a target, maximising, or minimising each figure. Use the [same selection rule](application-logic.md#which-lunch-wins) across vendors. Test the planner with known, missing, and estimated figures before connecting the settings screen.

- With published figures, a 50 g protein goal picks the £18 salad lunch at 49 g. At £13 credit, get salad and Peas. With £18 restored, a 45 g goal picks the £14 wrap and a 500 kcal goal picks the £11 salad. [12](user-stories.md#case-12) · [13](user-stories.md#case-13) · [16](user-stories.md#case-16) · [21](user-stories.md#case-21) · [53](user-stories.md#case-53)

### E3 · Set default nutrition goals and change them for individual dates

Set default goals in **Settings → Nutrition goals**. Choose **Edit nutrition goals** on a lunch card to change one day. Let the user set, rank, or remove goals for calories, protein, carbs, and fat. Save edits to several dates together. Show the saved targets first, then the draft orders that changed. For lunches with goals, load sides and drinks alongside mains. Show active goals in priority order and explain when figures are missing. Recheck every item and option at checkout.

- Set a 45 g protein target for all lunches and 40 g for Monday. Monday gets the salad. Tuesday gets the wrap. Clear Monday’s override and check that both days get the wrap. Reverse two priorities. Remove all goals and check that nutrition stays hidden until requested. [53](user-stories.md#case-53) · [54](user-stories.md#case-54) · [55](user-stories.md#case-55)

#### Live checks for E2 and E3

E3 is the first chance to test the [E2 planner](../test/unit/lunch-goals.test.ts) in Slack. Cover every planner case the current Feedr menus allow. For each check, name the dates, goals, expected food and options, nutrition, price, and remaining credit. Include what stays unchanged and how to restore the starting settings.

- **Change goals.** Try a target, maximise, and minimise. Cover all four nutrients. Reverse two priorities, ignore the defaults for one lunch, restore the defaults, and remove all goals. Check other dates and placed orders each time.
- **Edit several dates.** Switch dates with an unfinished target. Save, correct the highlighted amount, and save once for all dates. Try Cancel. Change one of the same dates on another device and check that the older form saves none of its edits.
- **Compare whole lunches.** Check required choices, paid extras, opting out, and multiple distinct sides and drinks. Keep one vendor and delivery. Leave credit unused when spending more won’t help.
- **Distinguish a sauce from a side.** Set a target that a sauce sold separately would hit exactly. Check that the sauce stays in **Full menu** and out of the draft order. Then set a target that makes a side served with sauce the best choice. Check that fuelr picks the side.
- **Check close calls.** Try equal scores, a better alternative, exact credit, and too little credit. Check the [tie rules](application-logic.md#saved-rules). Refresh twice to verify that a tie keeps the saved food and delivery.
- **Check missing information.** Compare zero, missing figures, and choices the vendor might already have counted. Check the next goal and the fallback when no goal can be measured. Recheck after a restriction changes or stock returns.
- **Verify checkout.** Open a review on the Mac. Change a goal on the iPhone so the food changes. Try the old confirmation and verify no order on Feedr. Confirm the new lunch and match every portion, option, and credit deduction to one receipt.

List any cases the live menus couldn’t exercise and the automated checks covering them. Repeat the comparison with estimates in E4 and with the user’s own item, portion, option, and vendor choices in G1–G3. Include an explicit request for the sauce.

### E4 · Fill gaps with labelled estimates

Fill missing nutrition with an optional model. Mark estimates and totals that use them. Explain data use in **Privacy** and keep saved restrictions out of requests. See the [pilot](evaluations/nutrition-pilot.md) and [expanded comparison of 16 models](evaluations/nutrition-estimates.md).

- **Check what counts.** With the example estimates, the bowl with Rice and Extra chicken has about 686 kcal and 50 g of protein. Disable estimates. Published values, including zero, stay available. Missing figures say **Unavailable**. Check that a large calorie discrepancy triggers a warning and keeps the listed values. [06](user-stories.md#case-06) · [19](user-stories.md#case-19) · [21](user-stories.md#case-21)
- **Compare lunches.** With a 50 g protein target, the published 49 g salad lunch beats the estimated 50 g bowl. Check the [10% limits](evaluations/goal-priorities.md#how-the-shortlist-works) for each type of goal. Maximise protein, then minimise carbs. Greens replaces Rice at £18. Minimise carbs, aim for 50 g of protein, then add a 26 g fat target. Cheese takes the bowl from £15 to £16. Check that a fourth goal can change the result without relaxing the earlier limits. [12](user-stories.md#case-12) · [53](user-stories.md#case-53) · [54](user-stories.md#case-54)
- **Check the menu.** Leave standalone garnishes and sauces out of automatic picks. Keep them in the menu and allow sides served with sauce. Compare the [model and menu rules](evaluations/nutrition-estimates.md#should-a-model-identify-condiments) on unfamiliar menus.

<a id="morning"></a>

## F · Get a private update and order from it

### F1 · Plan only the requested office days

Start with Monday to Friday selected. Allow any combination of office days, including weekends. Skip a lunch on Home. Use **Plan this day** on Home or in **View details** to add one date, restore a skipped lunch, or request a new draft after cancelling an order. Removing an office day leaves existing orders visible.

- Check the default week, add Saturday, and remove Tuesday. Tuesday’s draft disappears. An ordered Tuesday stays visible. [07](user-stories.md#case-07)
- Restore a skipped Monday. After cancelling a lunch on Feedr, request a new draft from the cancellation dialog. Check that neither action places an order. [33](user-stories.md#case-33) · [44](user-stories.md#case-44)

### F2 · Schedule draft orders in the delivery office’s time zone

Start daily preparation at 09:00 in the [delivery office](technology-stack.md#office-time) when the user first connects Feedr. Let the user change the time or turn it off. Reuse the timer from D3. Save the next run with the result. A manual refresh leaves the schedule alone. If Feedr is unavailable, retry unfinished preparation while it is still useful. Keep successful dates available. An expired sign-in, a disconnect, or a switch to another account pauses scheduled checks. Reconnecting restores the saved time or leaves the schedule off if the user turned it off. A failed settings save keeps the previous time.

- Check 09:00 London time across a clock change and restart while the user is in New York. Skip Monday during the run. Check that Monday stays skipped. Turn preparation off and verify that opening Home still checks lunches. [04](user-stories.md#case-04) · [05](user-stories.md#case-05) · [08](user-stories.md#case-08) · [28](user-stories.md#case-28)
- Fail Tuesday’s menu at 09:00 and restart. Monday stays ready. Tuesday recovers without a Home visit. Repeat with daily preparation turned off before recovery and verify that the retry stops.
- Save 08:30, disconnect, and let 08:30 pass. Reconnect and check that Home loads immediately and the next scheduled check runs at 08:30 tomorrow. Switch accounts and back. Check that each account keeps its own time. Repeat with the schedule off. [05](user-stories.md#case-05) · [08](user-stories.md#case-08)

### F2a · Show the same office times on every device

Use a 24-hour clock in the delivery office’s time zone for ordering deadlines, delivery windows, and saved schedules. Send those times to Slack as text to prevent the phone from converting them to local time. Keep Slack’s native time picker. Show sign-in expiry and the last plan refresh in the device’s local time.

- From Denver, check the same London lunch on a Mac and an iPhone. Both show **Order by 10:00** on Home and **12:00–12:30** in the review and menu. Check a placed order, a deadline on the previous day, and two deliveries from the same vendor. [04](user-stories.md#case-04) · [10](user-stories.md#case-10) · [34](user-stories.md#case-34)
- Open the schedule on both devices. Save **5:21 PM** on the Mac. Try to save **11:00** from the form already open on the iPhone. Both should show **17:21 London time** as the saved schedule. [08](user-stories.md#case-08)

### F3 · Confirm several new orders together

Group only ready new orders. Give each date its own review part and result. Hide the action if none qualify. Keep changes to existing orders separate.

- Review Monday and Tuesday. Explain why Wednesday is missing. Keep Monday’s success if Tuesday changes, Feedr refuses it, or its request never starts. Show the reason for Tuesday and offer a new review when eligible. [35](user-stories.md#case-35) · [37](user-stories.md#case-37) · [49](user-stories.md#case-49)

### F4 · Decide which changes still need a message

For an account with updates enabled, group changes from a scheduled check. Include a lost draft once if no main can replace it. Keep dietary details in the lunch itself. Save `lunch_update` rows with the lunches. Filter out seen and obsolete versions. Manual checks stay quiet. Verify the summary in simulation before enabling delivery.

- Include two newly prepared lunches together. Keep a website substitution. Omit price drops and skipped drafts. Publishing Home in the background leaves both dates pending. Reviewing Monday leaves only Tuesday. [09](user-stories.md#case-09) · [28](user-stories.md#case-28) · [30](user-stories.md#case-30) · [33](user-stories.md#case-33) · [45](user-stories.md#case-45)

### F5 · Deliver the summary and recover interrupted sends

Turn on **Private lunch updates** the first time a user connects a Feedr account. Explain this on Home before sign-in. Offer **••• → Turn off updates** in each summary. Let the user turn updates on or off in **Settings**. Remember the choice for each Feedr account. Disconnecting or switching accounts discards pending updates. Reconnecting restores the saved choice for future updates only.

Enable the [read-only Messages tab](https://docs.slack.dev/reference/app-manifest/). Use `chat:write` to post one summary. Offer **View order** for a single changed order and **Open lunch plan** for multiple dates. A review button opens only the drafts in that message. Save the message reference with the included dates. Use `im:history` to [check the app’s DM](https://docs.slack.dev/reference/methods/conversations.history/) after a lost reply and to keep the original text when marking a message out of date. Before [retrying delivery](data-model.md#updates), check whether Slack already posted the message and which dates still need an update. Turning off updates discards pending deliveries.

- Follow [the first journey](user-stories.md#story-1) from Friday’s message to Monday’s confirmed £18 salad lunch. Interrupt delivery after Slack accepts a two-date summary. Find the original, open both lunches from it, and confirm in the simulator. Test a refusal, a failed lookup, and turning updates off. Quiet hours never trigger another send. [05](user-stories.md#case-05) · [09](user-stories.md#case-09) · [35](user-stories.md#case-35)
- Connect a new account. Check that sign-in sends no message. Have the next scheduled check prepare two new drafts and verify that one summary arrives. Disconnect with a summary pending, then reconnect. Only a new change should trigger a message, and only in the current Slack account. Turn updates off, switch accounts and back, and check that drafts still appear without a message. Turn updates back on and check the next change. [05](user-stories.md#case-05) · [09](user-stories.md#case-09)

The [live checks for deadlines and failed deliveries](#remaining-live-checks) are still open.

<a id="edit"></a>

## G · Edit a draft in a Slack dialog

### G1 · Save or undo a change without overwriting another edit

Start with the bowl’s base and extras. Keep previews private. On save, remember who picked each option and show a fresh review in the same dialog. Compare concurrent edits with the starting draft and ask before combining them. **Undo last edit** rechecks availability before restoring the previous draft.

- Preview Greens on a laptop. A phone still shows Rice. Discard, then try saving. Start a refresh before saving Greens. Finish it afterwards. Greens stays selected. Undo the change and verify that an older Undo button can’t reverse a later edit. [02](user-stories.md#case-02) · [18](user-stories.md#case-18) · [23](user-stories.md#case-23) · [32](user-stories.md#case-32) · [38](user-stories.md#case-38)

### G2 · Choose exact items and portions

Allow any mix from one vendor and delivery, including no main. Let the user choose from the menu even when fuelr found no suitable main. Block choices that exceed stock, credit, or vendor limits. Record who chose each item, quantity, and option. Keep portions with different bases distinct.

- Save just Water, two Waters, or two mains at £24. On a second device, add Water during the Greens preview. Approve the combined £16 lunch. An open £15 review can no longer place it. [20](user-stories.md#case-20) · [24](user-stories.md#case-24) · [38](user-stories.md#case-38)

### G3 · Keep the user’s picks when the menu changes

Preview a main or vendor change, including lost items. Respect a fixed vendor. **Pick again** keeps it. **Any vendor** reopens the choice. On refresh, replace fuelr’s picks if they become unavailable or another lunch better fits the goals. Explain replacements together. When the user restores a skipped lunch, explain why any item they chose had to change.

- Preview the loss of Peas on switching to Park Deli. With **Any vendor**, bring back the bowl and then publish its missing protein figures. Keep the user’s Water and replace only a salad fuelr picked. Sell out Rice and explain the switch to Greens and slaw. A tie keeps the draft. [22](user-stories.md#case-22) · [28](user-stories.md#case-28) · [29](user-stories.md#case-29) · [30](user-stories.md#case-30)
- Skip Monday, change the menu, and restore Monday. If fuelr picked the bowl, show only the new draft. If the user picked the bowl and it sold out, explain the replacement. [33](user-stories.md#case-33)

### G4 · Ask before changing another item

When a change exceeds credit, stock, or vendor limits, offer a feasible alternative and recheck it before saving. Explain unknown stock. Declining leaves the draft intact.

- Ask for two juices with the £15 bowl. Offer £17 without Extra chicken. Try the Cheese and Water swap, change the price before accepting, and check that the user gets a new choice. [25](user-stories.md#case-25) · [26](user-stories.md#case-26)

<a id="conversation"></a>

## H · Change Tuesday’s order from a Slack thread

### H1 · Add to a placed order from Home

Open an [existing order](user-stories.md#story-2) and use the editor to propose additions. Compare requested quantities with Feedr’s latest order for that vendor and delivery. Carry forward only unfinished changes and respect website cancellations. Reapply relevant settings and check the exact additions even when the new total matches.

- Start with an ordered salad and a proposal for Peas. Water bought online leaves £2 to order. Water added in the editor leaves £3. Both lunches total £14. Buying Peas online fulfils that request. [39](user-stories.md#case-39) · [40](user-stories.md#case-40) · [44](user-stories.md#case-44)

### H2 · Resolve the lunch in a private thread

Persist [thread context](data-model.md#slack-threads) in `slack_thread`. A reply to a single-date update starts on that date. A summary with several dates starts without a default. A correction changes the default date. A comparison clears it. Expire unanswered clarifications and discard the conversation text. Old threads lose their default on an account switch.

- Use simulated Slack events. Compare two dates, ask what Water costs, answer “Tuesday”, then restart. The next question still means Tuesday. A different thread is unchanged. A new conversation has no default. [03](user-stories.md#case-03) · [05](user-stories.md#case-05) · [17](user-stories.md#case-17)

### H3 · Answer lunch questions privately

Allow replies in Messages. Subscribe to [private messages and shared mentions](technology-stack.md#slack). Use the thread’s date, ask for any missing details, and answer in the same thread. Ignore repeated deliveries, bot echoes, and message edits. Shared mentions get only a private link.

- Compare Monday’s bases privately. Mention fuelr in a channel and verify that no account lookup or language request occurs. Disable interpretation and use the menu instead. [03](user-stories.md#case-03) · [06](user-stories.md#case-06) · [18](user-stories.md#case-18)
- Reply to a one-date update and a two-date summary. Only the second asks “Which date?” Then check that answering “Tuesday” sets the date for the next reply. [09](user-stories.md#case-09)

### H4 · Apply a clear request once

Save a clear draft request and its Slack event reference together. Reuse the editor’s checks and Undo. For a placed order, show the proposed change for confirmation. **Type a change** affects only the editor preview. Use **Save** to confirm nutrition goals and **Review order** to check the lunch.

- Clarify “Add orange” before editing. Replay “Add Water” after a restart. Only one Water appears. Correct Monday to Tuesday, then undo Monday’s edit. “Order it” offers a review for Tuesday. “Yes” orders nothing. [02](user-stories.md#case-02) · [03](user-stories.md#case-03) · [32](user-stories.md#case-32) · [34](user-stories.md#case-34) · [38](user-stories.md#case-38) · [53](user-stories.md#case-53)
- Follow [the second journey](user-stories.md#story-2). “Add Peas on Tuesday” opens a £2 addition to the ordered salad. Only **Add Peas for £2** can send it. Repeat H1’s Water comparison from Messages. [40](user-stories.md#case-40)

<a id="changes"></a>

## I · Cancel or replace food that’s already ordered

Each confirmation here covers one lunch. Reuse the checks, attempt records, and recovery from D. Verify each new kind of change in the simulator before enabling it on Feedr.

### I1 · Cancel some or all of a lunch

Offer a separate cancellation review for each affected order, including when the user skips an office day. Check all cancellation rights first. Offer a smaller cancellation separately if possible. Send one item at a time and stop at the first refusal or missing reply. If a reply is lost, use D3’s timer to verify the cancelled items without repeating the cancellation.

- Cancel one of two separately ordered Waters. In a separate test, refuse the second step of a full cancellation. Show what remains and verify that a repeated press cannot cancel anything else. [07](user-stories.md#case-07) · [33](user-stories.md#case-33) · [41](user-stories.md#case-41) · [43](user-stories.md#case-43) · [48](user-stories.md#case-48)

### I2 · Replace food without assuming the new order will succeed

Explain grouped portions and the risk of losing food. Check the replacement and expected credit before cancelling. After all cancellations succeed, check stock and actual credit again before ordering.

- Try reducing two grouped Waters to one. Check the warning that both could be lost. If salad sells out after cancelling the bowl, Water remains. If the wrap sells out after both items are cancelled, no lunch remains. [41](user-stories.md#case-41) · [42](user-stories.md#case-42) · [48](user-stories.md#case-48)

### I3 · Offer a main when it becomes available

On **No lunch planned** days, change **View details** to **See options**. Keep the manual choice of sides or drinks. Let the user accept a suggested draft or wait. Waiting removes the day from the review count. Recheck each offer before sending or retrying it, including credit and cancellation rights. Reuse addition and replacement reviews for ordered snacks.

- With £10 credit, check that the £7 suggestion stays out of the review until saved. Raise credit to £18. Waiting for a main produces a draft. A snack “for now” gets one offer. A snack chosen as the whole lunch gets none. Ignoring an offer leaves any order intact. [16](user-stories.md#case-16) · [31](user-stories.md#case-31)

<a id="preferences"></a>

## J · Remember how the user likes lunch

The [third journey](user-stories.md#story-3) separates preferences saved in fuelr from the Feedr profile in K.

### J1 · Give a food rule the right scope

Apply an exclusion to an item, ingredient, or category. Choose **Save** to keep a preference for future lunches. Reconsider affected drafts and proposed changes. Leave out food whose ingredients cannot be checked against an exclusion. A date exception can override a taste. Feedr restrictions still apply. **Pick again** keeps date rules. **Reset Monday** clears all of Monday’s choices and exceptions.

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

Send only changed lists after **Save changes on Feedr**. Preserve untouched flags. Prevent an order and profile save from starting together. Block new orders until both lists are verified. Recheck drafts, proposed changes, and orders after additions and removals. Resume unfinished checks after a restart, even when daily preparation is off. Never repeat the save automatically.

- Save Sesame but fail to remove Halal. Report each result. Keep the warning on ordered Rice even with Greens proposed. Verify that adding and removing Halal changes all three example drafts. Once the profile is known, a failed Tuesday menu blocks only Tuesday. [59](user-stories.md#case-59) · [60](user-stories.md#case-60) · [61](user-stories.md#case-61) · [62](user-stories.md#case-62) · [63](user-stories.md#case-63) · [64](user-stories.md#case-64)

<a id="remaining-live-checks"></a>

## Live checks to revisit after implementation

The automated tests cover these F4 and F5 cases. Both still need a live check in Slack. Use two draft orders with different deadlines. No purchase is needed.

- [ ] **A message has already arrived.** Open the message on a Mac and an iPhone. When the first deadline passes, check that the original text remains under an out-of-date notice and all controls disappear. No second message should arrive. Home should still let the user review the later lunch.
- [ ] **Slack refuses the message.** Use a fresh development app with `im:history` and no `chat:write`. Check that both dates stay pending after a restart and fuelr retries.
  - On an already open plan, review or skip one date. Only the other date should remain pending.
  - Try opening Home, turning off updates, and disconnecting in separate runs. Each should clear all pending dates. Reconnecting or turning updates back on should leave Messages empty.
  - Leave both dates pending without opening Home. After the first deadline, verify that only the later date remains pending. Restore `chat:write` and reinstall the app. Only the later lunch should arrive, exactly once. Restore the usual app and settings.

<a id="live-checks"></a>

## Before enabling a live action

These checks belong to the PR that introduces the action. Simulate failures that are hard to reproduce and keep unverified combinations disabled for real accounts. Use an authorised account for live checks. Explain how to undo temporary changes, including which orders to cancel.

| Action           | Evidence to review                                                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign in and read | Compare each read with Feedr as it is introduced. Check identity, both lists, deliveries, menu order, options, orders, and employer credit. Keep recordings and secrets out of Git.                                                 |
| Place an order   | Verify [coverage and payment behaviour](technology-stack.md#checkout), including the empty personal wallet assumption. Match the receipt to every reviewed portion and option. Check for duplicate purchases and credit deductions. |
| Change an order  | Verify the [vendor, window, and cancellation groups](application-logic.md#verify). Prove a failed cancellation stops the sequence and a replacement requires fresh credit.                                                          |
| Save the profile | Check both lists after a single-list save, a partial result, and a lost reply. Confirm that retries cannot send a second save.                                                                                                      |

<a id="handover"></a>

## Before sharing an installation

A7 is a deferred rehearsal, separate from the product PRs. Each company decides when to host the service and promote a release.

- Test each [installation](technology-stack.md#ownership) with its own Slack app, database, and key. A link, action, or session from another installation must fail.
- Rehearse the migration and a restore with writes disabled. Check that settled data expires and unresolved results survive. Reconcile pending work before enabling writes. Rolling back the app cannot undo a Feedr order.
- Have a second maintainer verify deployment, credential rotation, recovery, and support for a lost Slack account. Promote the same tested image digest with the target installation’s settings.
