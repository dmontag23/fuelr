# Ordering lunch with fuelr

**Slack edition · 30 December 2026** · Based on the stories approved 17 December 2026

These three user stories and 64 review scenarios are the source of truth for how fuelr should work. If the current app or an earlier design differs, follow the behaviour described here.

[User stories](#review-stories) · [Scenario index](#review-index) · [Example menu](#review-example) · [Repeat portions](#repeat-portions) · [Feedr notes](#review-evidence)

<a id="review-stories"></a>

## Three everyday journeys

<a id="story-1"></a>

### 1. Order lunch without reading every menu

On Friday I get a private Slack notification saying Monday’s draft is ready. I can open it from the notification or find it in **Home** alongside my other lunches.

I choose **Review order**. It’s a Lentil salad with Peas, Orange slaw, and Orange juice from Example Kitchen. The lunch costs £18 and has 49 g of protein, 1 g below my goal. I can see where and when it will arrive.

I’m happy with the draft, so I choose **Place order**. Once Feedr accepts it, I see **Mon 21 Dec · Ordered on Feedr**.

<a id="story-2"></a>

### 2. Change just Tuesday’s lunch

I already ordered Tuesday’s Lentil salad. I ask “Add Peas on Tuesday.” fuelr shows me the cost.

| Tuesday 22 Dec           | Food                    | My £18 credit         |
| ------------------------ | ----------------------- | --------------------- |
| Already ordered on Feedr | Keep the Lentil salad   | £11 already used      |
| Proposed addition        | Add one portion of Peas | £2 extra              |
| New total if I agree     | Lentil salad and Peas   | £13 in total, £5 left |

If I choose **Add Peas for £2**, fuelr orders only the Peas. If I close the review, fuelr sends nothing. My salad stays ordered in both cases.

<a id="story-3"></a>

### 3. Tell fuelr what to remember

I say “I don’t drink orange juice” and choose **Save**. Future draft orders can include slaw made with orange juice but won’t include Orange juice as a drink.

I can [allow repeat portions](#repeat-portions) of mains, sides, or drinks for all lunches or for Monday alone. I still review the exact quantities before ordering.

To add a Sesame allergy to my Feedr account, I select Sesame in **Feedr profile**, review the change, and choose **Save changes on Feedr**. Saving my profile leaves existing orders unchanged.

<a id="review-index"></a>

## Scenario index

Choose a topic to browse or a number to open a specific scenario. Each scenario starts fresh with the [example menu](#review-example).

| Area         | Topic                                                           | Scenarios                                                                          |
| ------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **Plan**     | [Sign in and find your lunches](#review-start)                  | [01](#case-01) · [02](#case-02) · [03](#case-03)                                   |
|              | [Vendors, accounts, and privacy](#review-account)               | [04](#case-04) · [05](#case-05) · [06](#case-06)                                   |
|              | [Office days and notifications](#review-week)                   | [07](#case-07) · [08](#case-08) · [09](#case-09)                                   |
|              | [Missing drafts and unavailable menus](#review-missing)         | [10](#case-10) · [11](#case-11)                                                    |
| **Choose**   | [How fuelr chooses lunch](#review-picks)                        | [12](#case-12) · [13](#case-13) · [14](#case-14) · [15](#case-15) · [16](#case-16) |
|              | [Menus and nutrition](#review-menu)                             | [17](#case-17) · [18](#case-18) · [19](#case-19) · [20](#case-20) · [21](#case-21) |
|              | [Edit a draft or switch vendors](#review-edit)                  | [22](#case-22) · [23](#case-23) · [24](#case-24) · [25](#case-25)                  |
|              | [Keep or replace food in a draft](#review-draft)                | [26](#case-26) · [27](#case-27) · [28](#case-28) · [29](#case-29) · [30](#case-30) |
|              | [Wait for a main, reset, or skip a day](#review-reset)          | [31](#case-31) · [32](#case-32) · [33](#case-33)                                   |
| **Order**    | [Review and place orders](#review-order)                        | [34](#case-34) · [35](#case-35) · [36](#case-36) · [37](#case-37) · [38](#case-38) |
|              | [Change a placed order or switch vendors](#review-change)       | [39](#case-39) · [40](#case-40) · [41](#case-41) · [42](#case-42)                  |
|              | [Cancel items and check what remains](#review-cancel)           | [43](#case-43) · [44](#case-44) · [45](#case-45)                                   |
|              | [Check whether an order went through](#review-problems)         | [46](#case-46) · [47](#case-47) · [48](#case-48) · [49](#case-49)                  |
| **Remember** | [Foods and drinks to avoid](#review-tastes)                     | [50](#case-50) · [51](#case-51) · [52](#case-52)                                   |
|              | [Nutrition goals](#review-goals)                                | [53](#case-53) · [54](#case-54) · [55](#case-55)                                   |
|              | [Repeat portions for all lunches or one date](#repeat-portions) | [56](#case-56) · [57](#case-57)                                                    |
|              | [Allergies and dietary preferences on Feedr](#review-profile)   | [58](#case-58) · [59](#case-59) · [60](#case-60)                                   |
|              | [How a profile change affects lunch](#review-effects)           | [61](#case-61) · [62](#case-62) · [63](#case-63) · [64](#case-64)                  |

<a id="review-example"></a>

## The example menu

It’s Friday 18 December 2026. Monday is 21 December. Both fictional vendors deliver to the London office between 12:30 and 13:00. Each scenario starts fresh with **£18 daily employer credit**, **£0 in personal credits**, a **50 g protein goal**, no restrictions, no automatic repeats, and no orders unless stated otherwise.

With those settings, fuelr picks the [£18 salad lunch](#case-12). When a scenario starts with a **£15 Chicken bowl**, the user has already chosen the bowl with Rice and Extra chicken. These examples show how to edit or order a lunch the user picked.

### Who sells what?

**Example Kitchen** serves two mains (Chicken bowl and Lentil salad), two sides (Orange slaw and Peas), Chilli dip, Orange juice, and Water.

**Park Deli** serves one main (Chicken wrap) and Water. Both vendors charge £1 for Water.

| Item         | Price | Allergens | Dietary labels               | kcal | Protein | Carbs | Fat  |
| ------------ | ----- | --------- | ---------------------------- | ---- | ------- | ----- | ---- |
| Chicken bowl | £13   | Soybeans  | None                         | 410  | 30 g    | 32 g  | 18 g |
| Lentil salad | £11   | None      | Halal, Vegan, and Vegetarian | 500  | 40 g    | 58 g  | 12 g |
| Chicken wrap | £14   | Soybeans  | None                         | 600  | 45 g    | 60 g  | 20 g |
| Orange slaw  | £3    | Mustard   | None                         | 100  | 2 g     | 14 g  | 4 g  |
| Peas         | £2    | None      | Halal, Vegan, and Vegetarian | 80   | 6 g     | 14 g  | 0 g  |
| Chilli dip   | £0.50 | None      | None                         | 20   | 0 g     | 5 g   | 0 g  |
| Orange juice | £2    | None      | None                         | 88   | 1 g     | 21 g  | 0 g  |
| Water        | £1    | None      | Halal, Vegan, and Vegetarian | 0    | 0 g     | 0 g   | 0 g  |

Orange juice and Water are drinks. Orange slaw contains orange juice in the dressing. Chilli dip is a condiment.

### Bases and extras for the Chicken bowl

The £13 price includes one base. Choose Rice or Greens. Extra chicken and Cheese are optional. The bowl’s nutrition figures exclude the base and extras.

| Choice        | Extra cost | Allergens | Dietary labels | kcal | Protein | Carbs | Fat  |
| ------------- | ---------- | --------- | -------------- | ---- | ------- | ----- | ---- |
| Rice          | £0         | Sesame    | None           | ~176 | ~4 g    | ~40 g | ~0 g |
| Greens        | £0         | None      | None           | ~40  | ~2 g    | ~8 g  | ~0 g |
| Extra chicken | £2         | None      | None           | ~100 | ~16 g   | ~0 g  | ~4 g |
| Cheese        | £1         | Milk      | None           | ~56  | ~5 g    | ~0 g  | ~4 g |

**None** means the vendor declared no allergens. **Unknown** means it gave no information.

Figures are per serving. **~** marks a fuelr estimate. Other figures come from Feedr.

[Scenario index](#review-index) · [User stories](#review-stories)

<a id="review-start"></a>

## Finding a lunch in Slack

<a id="case-01"></a>

### 01 · See your lunches after signing in

In Slack, open **Apps → fuelr → Home**. Home explains that your browser will ask for a private code to confirm this Slack account is yours. The code appears in two groups of three digits.

Choose **Connect Feedr** to open your browser. Type the six digits without the space. If Slack allows copying, you can also paste the code as shown. If it matches, you’ll see the Feedr sign-in form. Never put a password in a Slack message.

If you check the code on another device, Home shows the same code while it’s valid. A forwarded link alone can’t connect an account. If the link expires or sign-in fails, Home explains what happened and shows a new code above **Try again**.

After you sign in to Feedr, your browser tries to open fuelr’s **Home** tab in Slack. If Slack doesn’t open, choose **Back to Slack**. In **Home**, check the name, company, and office above your lunches. Opening fuelr on a phone with the same Slack account takes you straight to the same plan.

- **Home** checks Feedr for changes and prepares new drafts when you visit. Choose **Refresh plan** below the lunches to check again. **Help** explains the statuses.
- **Messages** contains [private updates](#case-09) and [conversations about lunch](#case-03).
- **Dialogs** open from buttons in Home or Messages. Browse a menu, preview an edit, or confirm an order there.

You can start [without a nutrition goal](#case-13) or set one straight away.

Suppose the user set a 50 g protein goal and already ordered Tuesday’s salad on Feedr. Each date is the day lunch arrives.

| Delivery date | Status           | Lunch                                                                    | Next step        |
| ------------- | ---------------- | ------------------------------------------------------------------------ | ---------------- |
| Mon 21 Dec    | Draft order      | Example Kitchen · Lentil salad, Peas, Orange slaw, and Orange juice, £18 | **Review order** |
| Tue 22 Dec    | Ordered on Feedr | Example Kitchen · Lentil salad, £7 credit left                           | **View order**   |
| Wed 23 Dec    | Waiting for menu | Feedr hasn’t published Wednesday’s menu yet.                             | **View details** |

Home counts each date that needs review once. That includes a draft, an [order with a food warning](#case-63), or an open day when [fuelr can’t suggest a main](#case-16). A menu that hasn’t arrived yet or a check that failed keeps its own status.

While Example Kitchen is taking orders for Tuesday’s delivery, **Home** shows **£7 credit left**. In **View order**, the £11 total follows the items, with **£7 credit left** in bold underneath. If you spend the full allowance, both screens show **£0 credit left**.

Suppose you keep just the salad. Choose **Refresh plan** after ordering closes and the card shows **£11 total**. **View order** now highlights **£11 total**, with £7 unused credit underneath. Both screens also highlight the total if fuelr can’t confirm the balance or whether the vendor is still taking orders for that delivery.

The first time you connect a Feedr account, fuelr sets the [draft order schedule](#case-08) to 09:00 in your office’s time zone and turns on [private lunch updates](#case-09). You can change either setting, your office days, or your nutrition goals in **Home → Settings**.

<a id="case-02"></a>

### 02 · Preview a change before saving it

Start with the £15 Chicken bowl for Mon 21 Dec. On a laptop, choose **Home → Review order → Edit draft**. Change the base from Rice to Greens. The preview shows Greens. Open **Home** on a phone. Monday’s saved draft still says Rice.

Choose **Save draft order** on the laptop. [Monday’s review](#case-34) now shows the Chicken bowl with Greens and Extra chicken, still £15. The saved lunch in Home has changed too. Nothing has been ordered.

If you go back with unsaved changes, choose **Keep editing** or **Discard edits**. Discarding takes you back to where you started and leaves the saved lunch alone.

<a id="case-03"></a>

### 03 · Ask about lunch in a Slack thread

Each Slack thread follows your most recent lunch request. In **Messages**, ask “What’s for lunch on Mon 21 Dec?” fuelr answers in a thread. Your draft is a £15 Chicken bowl with Rice and Extra chicken. Choose **Reply in thread**.

> **You** · How much would it cost to add Water?
>
> **fuelr** · Mon 21 Dec · Water would add £1. Your draft still costs £15.
>
> **You** · Add Water.
>
> **fuelr** · Added Water to Mon 21 Dec. £16 · £2 left · **Undo last edit**

**Home** now shows Monday’s £16 draft. Looking at Tuesday in Home leaves this thread on Monday. When you return to the thread, fuelr uses Monday’s latest lunch.

**What if you meant Tuesday?** Start again just after asking about Monday. You’ve [chosen only the Lentil salad](#case-24) for Tuesday’s draft.

> **You** · Oh wait, I meant Tuesday, sorry.
>
> **fuelr** · This thread now covers Tue 22 Dec. Your draft is the £11 Lentil salad.
>
> **You** · How much protein does it have?
>
> **fuelr** · Tue 22 Dec · 40 g of protein.

Asking “What about Tuesday?” also switches this thread to Tuesday. If Feedr lists two Tuesdays, fuelr asks which one you mean. Your other threads and any [reviews](#case-34) you’ve already opened keep their original dates.

**What if you’d already added Water to Monday?** Correcting the day leaves both drafts alone. fuelr says “Water is still in Monday’s draft” and offers **Undo Monday’s edit**. That button removes Water from Monday and keeps the thread on Tuesday. If you’ve since saved a newer edit to Monday, the button can’t undo it.

**What if you compare lunches?** Ask “Which has more protein, Monday or Tuesday?” Monday’s bowl has about 50 g and Tuesday’s salad has 40 g. Your question covered both days, so neither becomes the default.

> **You** · How much would it cost to add Water?
>
> **fuelr** · Which date?
>
> **You** · Tuesday.
>
> **fuelr** · Tue 22 Dec · Water would bring your £11 salad to £12.
>
> **You** · Add Water.
>
> **fuelr** · Added Water to Tue 22 Dec. £12 · £6 left · **Undo last edit**

**What if you type “Add Water” somewhere else?** Start again with the £15 draft.

- **New direct message.** fuelr asks “Which date?” even if you just viewed Monday. If you say “Monday” and Feedr lists two Mondays, fuelr asks “Mon 21 Dec or Mon 28 Dec?” Nothing changes until the date is clear. “Add Water to my draft for Mon 21 Dec” updates the draft immediately.
- **Monday’s editor.** Choose **Type a change**, enter “Add Water”, and choose **Preview change**. The preview shows £16. The saved draft stays at £15 until you choose **Save draft order**.

Even when the date is clear, “Add orange” prompts “Orange juice or Orange slaw?” before anything changes.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-account"></a>

## Vendors, accounts, and privacy

<a id="case-04"></a>

### 04 · See which vendor best fits Monday’s goal

“Today” and “tomorrow” use the office’s local date. If it’s Sunday for the user but Monday at the London office, asking about today’s lunch opens **Mon 21 Dec · London office**.

Ordering deadlines and delivery windows use a 24-hour clock in the delivery office’s time zone. For a London lunch, the user sees **Order by 10:00** on Home and **12:30–13:00** in the review. Both times stay the same when the user opens Slack in Denver.

**Any vendor** is the default. fuelr compares whole lunches from every vendor still taking orders for Monday. Everything for Monday, including later additions, comes from one vendor in one delivery window. The user sees the vendor and delivery time on the draft.

With a 50 g protein goal, the user sees [Example Kitchen’s £18 salad lunch](#case-12). If only Park Deli is open, the draft shows its £14 Chicken wrap. Both menus are in **Full menu**. The user can choose a different vendor for Monday without changing Tuesday. See [scenario 22](#case-22).

<a id="case-05"></a>

### 05 · Reconnect, switch accounts, or disconnect

**Your sign-in expires.** fuelr pauses preparation and asks you to **Reconnect Feedr**. Sign back into the same account. fuelr checks Feedr and opens **Lunch plan**. Your preferences, draft order schedule, and notification settings stay as you left them.

**You switch Feedr accounts.** Leave Monday’s £15 review open on a laptop. On a phone, choose **Home → Settings → Switch account**. fuelr explains that switching disconnects your current Feedr account. Scheduled checks and private updates for that account stop until you switch back. If sign-in fails or you cancel, the current account stays connected. After a successful switch, your browser [takes you back to Slack](#case-01). Home shows the new account’s details and lunches. Each account keeps its own schedule and private update setting.

An old **Place order** button can’t place an order or fetch the first account’s details, even if you later switch back. Reply “Add Water” in the old thread. fuelr asks which date you mean. Neither lunch changes. Messages already delivered may still be visible in Slack.

**Another Slack account tries to connect.** One Feedr account can be linked to one Slack account at a time, on any number of devices. After signing in to Feedr, the second user sees “This Feedr account is already connected to fuelr. Disconnect it in the original Slack account first. If you can’t access that account, contact your workspace administrator.” Neither link changes. The message never names the other Slack user.

**You choose Disconnect Feedr.** Suppose you picked Water for Monday and skipped Wednesday. Before you disconnect, fuelr explains what will happen.

> Disconnecting pauses your draft order schedule and private lunch updates. When you reconnect, fuelr restores your settings, drafts, and skipped days. Orders already on Feedr stay as they are.

When you disconnect, fuelr removes its access to Feedr, disables old actions, and discards unsent updates. Reconnect the same account before Monday. fuelr checks Feedr again, keeps Water if it still fits, and leaves Wednesday skipped. You can review Monday’s lunch right away.

Suppose you chose **08:30** and turned off **Private lunch updates**. After you reconnect, fuelr prepares drafts at 08:30 without sending a message. If you left updates on, fuelr sends the next [summary](#case-09) to the Slack account you just connected. It never forwards old updates.

If you disconnected while an [order was uncertain](#case-46), fuelr checks what happened before letting you order again for that date.

<a id="case-06"></a>

### 06 · Choose food when fuelr can’t interpret messages

Normally, “Make Monday lighter” prompts “Fewer calories or fewer items?” If the language service is unavailable, the user sees “fuelr can’t interpret messages or estimate new nutrition figures right now.”

You can still use **Full menu** and **Edit draft**. Suppose you avoid orange juice in food. If fuelr can’t check the slaw dressing against that preference, it leaves the slaw out of Monday’s draft order and explains why.

### What information stays private?

If someone mentions fuelr in a shared Slack channel, fuelr replies with a link to a private conversation. It never posts lunch or profile details in the channel.

**Privacy** describes what fuelr stores and sends. fuelr doesn’t send the language service your saved Feedr allergies or dietary preferences. The service may receive details you type into a message. You can change either list in **Feedr profile** without typing a message.

For nutrition estimates, fuelr sends only the food’s name, category, description, and published nutrition. The request leaves out your goals, orders, and account details.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-week"></a>

## Planning lunches for your office days

<a id="case-07"></a>

### 07 · Take Tuesdays off your office schedule

Open **Home → Settings → Office days**. Monday to Friday are selected by default. If Feedr delivers lunch to your office at weekends, you can also select Saturday, Sunday, or both.

Select only Monday, Tuesday, and Wednesday, and choose **Save**. Coming in on Thursday 24 December as well? Choose **Plan this day** on Thursday’s card or in **View details**. Other Thursdays stay off the schedule. If your office days vary every week, clear all the checkboxes and use **Plan this day** for each date you want lunch.

Remove Tuesday from **Office days**. fuelr removes Tuesday’s draft orders from **Review all new orders** and stops preparing new ones for Tuesdays. For any Tuesday lunches already ordered, fuelr asks about each affected date.

“You’ve ordered a Lentil salad for Tue 22 Dec, £11. Keep or cancel this order?”

The same message offers **Keep order** and **Confirm cancellation**. Only **Confirm cancellation** asks Feedr to cancel the salad. Closing the question keeps it. If Feedr no longer allows cancellation, fuelr tells the user that the salad stays ordered.

<a id="case-08"></a>

### 08 · Set the time fuelr prepares draft orders

The first time you connect a Feedr account, fuelr starts preparing draft orders daily at **09:00**. If your lunch goes to the London office, fuelr prepares it at 09:00 in London, even when you travel or the clocks change. To change it, open **Home → Settings → Draft order schedule**, choose a time, and select **Save**.

At 09:00, fuelr checks upcoming menus and orders on Feedr. It prepares a draft for each office day when ordering is open and you haven’t already ordered or skipped lunch. It keeps the food you chose if it’s still available and looks for a better match to your goals for the rest. It never orders automatically.

**What if Feedr is down at 09:00?** fuelr retries the scheduled check even if Slack is closed. If only Tuesday’s menu fails, Monday’s draft is ready to review while fuelr tries again for Tuesday. Turning off the schedule stops those retries.

Slack’s time picker may show **9:00 AM**. fuelr confirms the saved schedule as **09:00 London time**. If the user tries to change the start time to 08:30 and the change fails, fuelr reports the actual schedule. For example, “Couldn’t save the change to 08:30 London time. fuelr will prepare draft orders every day at 09:00 London time.”

Choose **Turn off schedule** to stop the scheduled check. fuelr still prepares drafts from the latest Feedr menus when you sign in, open **Home**, or choose **Refresh plan**. These checks leave your schedule alone.

Suppose you set **08:30**, then [disconnect Feedr](#case-05). fuelr stops checking menus while you’re disconnected. Reconnect the same account at 09:15. Home shows your latest lunch plan right away, and the next scheduled check runs tomorrow at 08:30. If you chose **Turn off schedule** before disconnecting, the schedule stays off.

<a id="case-09"></a>

### 09 · Choose whether to get private lunch updates

Before you choose **Connect Feedr**, Home explains that private lunch updates are on by default. When a scheduled check finds new drafts, replacements, changes to orders, or new offers, fuelr sends one direct message. If nothing has changed, there’s no message. Slack controls which devices alert you.

Set the [draft order schedule](#case-08) to 09:00 London time. Ordering opens for Monday and Tuesday overnight. At 09:02, fuelr finishes preparing lunch. Home shows both drafts, and one message arrives in **Messages**.

> **2 draft orders ready**
>
> **Mon 21 Dec · Order by 10:00 London time**\
> Lentil salad, Peas, Orange slaw, and Orange juice · £18
>
> **Tue 22 Dec · Order by 10:00 London time**\
> Lentil salad, Peas, Orange slaw, and Orange juice · £18

Open the message on a phone or laptop. It’s the same message, even if you dismissed the banner. Choose [**Review both orders**](#case-35) to check Monday and Tuesday together. To review just Monday, choose **Open lunch plan** and select Monday.

The [next daily check](#case-08) finds that Monday’s salad sold out. A new message explains [what replaced it](#case-29). The earlier message loses its buttons. Above the original text, fuelr adds “This update is out of date. Check Home for your current lunch plan.” An [old review](#case-38) can’t order the replacement without your agreement.

**What if a placed order changes?** On Feedr, add £1 Water to Wednesday’s £15 Chicken bowl with Rice and Extra chicken. If that’s the only change, choose **View order** in the message. fuelr checks Feedr again and shows the bowl, Water, and the £16 total. If the message also includes Monday’s and Tuesday’s drafts, **Review both orders** covers just those two drafts. **Open lunch plan** shows all three lunches.

If neither day has a suitable main left, the phone notification reads “No lunch planned for Mon 21 Dec or Tue 22 Dec. Order by 10:00 London time each day.” The message lists each date and its deadline in bold. Open the lunch to see why it has no draft order. Later checks don’t repeat the same warning.

If Tuesday’s orders close on Monday, the message says **Tue 22 Dec · Order by Mon 21 Dec at 16:30 London time**. If Feedr gives no deadline for Tuesday, fuelr leaves the time off that date.

Try replying “What other mains are available?” in each [thread](#case-03).

- **09:02 summary.** fuelr asks “Which date?” Reply “Tuesday” to see Tuesday’s other mains. If you then say “Remove Orange juice”, fuelr updates Tue 22 Dec to £16 without asking again.
- **Replacement update.** It covers Monday alone, so fuelr shows Monday’s available mains straight away.

**What if the message fails?** Suppose Slack couldn’t accept the 09:02 message. If you opened Home and saw both drafts before the retry, there’s nothing left to send. If you reviewed only Monday, the retry covers Tuesday alone. fuelr leaves out any draft you skipped or ordered, any draft it replaced, and any date whose ordering deadline passed.

**What if you turn updates off?** Choose **••• → Turn off updates** beside the lunch buttons in a current message, or turn off **Private lunch updates** in **Home → Settings**. fuelr discards pending summaries and remembers your choice, even if you disconnect and reconnect. Draft orders still appear on schedule, Home still shows [warnings about ordered food](#case-63), and you still get replies and order results. Turn updates back on in Settings to hear about the next change.

Signing in, opening **Home**, or choosing **Refresh plan** shows the latest lunches without sending a separate message. Reading or missing a message never places an order.

**What if you’re in New York?** You [skip lunch on Monday 21 December](#case-33) and plan to return to London next week. Leave lunch updates on and [pause Slack notifications until 09:00 local time](technology-stack.md#office-time).

- **04:00 in New York** · It’s 09:00 in London. fuelr starts checking upcoming lunches, including Tuesday 29 December.
- **04:02** · Tuesday’s £18 salad lunch appears in **Lunch plan**. The summary is in your Slack DMs, and Slack silences the alert.
- **09:00** · Open the same message to review Tuesday’s draft. fuelr doesn’t send a second message when quiet hours end.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-missing"></a>

## Why a draft order is missing

<a id="case-10"></a>

### 10 · Find out whether you can still order Wednesday’s lunch

A **published menu** means Feedr has released the menu for that date. **Open for ordering** means Feedr is accepting orders for a particular delivery right now. You can sometimes read a menu after ordering has ended.

Open **Wed 23 Dec** in **Lunch plan**. Here are six possible explanations for a missing draft order.

| What fuelr learns from Feedr                     | What the user sees                                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| No lunch service                                 | “Your office has no lunch delivery on Wednesday.”                                                  |
| Menu unpublished                                 | “Feedr hasn’t published Wednesday’s menu yet.”                                                     |
| Menu published without a delivery time           | “Feedr hasn’t given a delivery time for Wednesday, so fuelr can’t show you the vendors or dishes.” |
| Delivery listed without dishes                   | “The 12:30 menu has no items yet.”                                                                 |
| Feedr isn’t accepting orders and gives no reason | “Feedr isn’t accepting orders for Wednesday’s 12:30 delivery right now.”                           |
| Ordering deadline passed                         | “Ordering for Wednesday’s 12:30 delivery has ended. You have no order on Feedr.”                   |

fuelr shows a deadline only if Feedr supplies one. If Wednesday’s menu becomes available and Feedr accepts orders, fuelr prepares Wednesday’s draft order at your scheduled time or when you next open **Lunch plan**, whichever comes first.

<a id="case-11"></a>

### 11 · Open the lunch plan when Feedr isn’t responding

At 09:00, fuelr prepared Monday’s £18 salad lunch. At 10:00, you open **Home**.

- **Feedr doesn’t respond.** Home says “Couldn’t load your lunch plan from Feedr. Your account is still connected. Try again in a few minutes.” Choose **Try again** to refresh the plan. **Settings** still lets you disconnect.
- **Only Monday’s menu fails.** Monday shows **Couldn’t check lunch**. The salad lunch stays saved, but you can’t review it or change an order for Monday until fuelr can check it. You can still review Tuesday’s lunch.
- **Only Park Deli’s menu fails.** Suppose you had a draft order for a Chicken wrap from Park Deli instead. You see “Only Example Kitchen’s menu loaded.” fuelr keeps the wrap saved until it can check whether it’s still available.

Choose **Try again** or reopen **Home**. If the salad is still available and fits your requirements, it reappears. If Feedr confirms it sold out, fuelr can [suggest a replacement](#case-29). A failed visit to Home never starts a background check.

**When does fuelr try again on its own?** If a [scheduled check](#case-08) was due, fuelr finishes it. If it already sent [an order](#case-46), a cancellation, or [a profile change](#case-60), it checks what happened without repeating the request.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-picks"></a>

## How fuelr chooses a draft order

<a id="case-12"></a>

### 12 · See why fuelr picks 49 g for a 50 g protein goal

Ask “Why the salad when the bowl has 50 g?” The vendor gives figures for every part of the £18 salad lunch. The £15 bowl looks closer, but 20 g of its protein comes from estimates.

| Lunch                                             | Price | Protein | Difference from 50 g |
| ------------------------------------------------- | ----- | ------- | -------------------- |
| Chicken bowl with Rice                            | £13   | ~34 g   | About 16 g short     |
| Chicken wrap                                      | £14   | 45 g    | 5 g short            |
| Lentil salad, Peas, Orange slaw, and Orange juice | £18   | 49 g    | 1 g short            |
| Chicken bowl with Rice and Extra chicken          | £15   | ~50 g   | About on target      |

**When is an estimate worth using?** The Rice and Extra chicken contribute about 20 g. To replace the best lunch with a published protein total, the bowl must bring you more than a quarter of that amount closer to your target. That’s more than 5 g here. The bowl gains just 1 g, so the salad wins.

If the salad sells out, the wrap is 5 g short of the target. The estimated bowl would improve on it by exactly 5 g, so the wrap wins. If the wrap also sells out, fuelr uses the best estimate available. You can always choose the bowl yourself.

**What can go in the draft?** fuelr starts with one main, chooses its required options, and considers extras. It can include any number of different sides and drinks from the same vendor and delivery window. Peas and Orange slaw can go together. So can Orange juice and Water. fuelr adds standalone sauces, dips, or garnishes only when you ask for them. A dish served with a garnish is still an option.

**How many of each?** By default, fuelr picks each item at most once per lunch. You can [allow repeat portions](#repeat-portions) separately for mains, sides, and drinks. With **Mains** on, fuelr can repeat the same main. Two Chicken bowls still count as two bowls even if one has Rice and the other has Greens. You can also [choose two different mains yourself](#case-24).

**Which lunch wins?** fuelr compares whole lunches that fit your credit and restrictions. It picks the best match for your goals and leaves credit unused when spending more wouldn’t help.

For a new draft, ties favour fewer additions, then lower cost, and then menu order. Each extra portion counts as one addition. At **45 g**, Park Deli’s £14 wrap wins with exactly 45 g of published protein and no extras.

<a id="case-13"></a>

### 13 · Start without a nutrition goal

fuelr chooses the first suitable main with the cheapest required choices. Both bases are free, so fuelr picks Rice, the first base listed. Monday’s draft order is a Chicken bowl with Rice for £13. Allowing repeats alone won’t add anything.

<a id="case-14"></a>

### 14 · See what the remaining £3 could buy

On Monday’s £15 bowl, choose **£3 left · What fits?** to see additions from Example Kitchen. Water costs £1 more and keeps protein at ~50 g. Orange juice and Water together cost £3 more and bring lunch to ~51 g. Orange slaw costs the same and brings it to ~52 g. Close the list to keep the £15 draft order.

<a id="case-15"></a>

### 15 · Ask fuelr to spend the rest of Monday’s credit

Say “Use the rest of Monday’s credit.” fuelr keeps your £15 bowl with Rice and Extra chicken. It spends as much of the remaining £3 as possible, then uses your goals to choose between equally priced additions. Each row starts with the same bowl.

| Your preferences              | What fuelr adds for £3 | Protein for the whole lunch |
| ----------------------------- | ---------------------- | --------------------------: |
| Default                       | Orange juice and Water |                       ~51 g |
| No drinks                     | Orange slaw            |                       ~52 g |
| [Drinks can repeat](#case-56) | 3 × Water              |                       ~50 g |

All three drafts cost £18. By default, Orange juice and Water together come closest to 50 g. Slaw would bring lunch to ~52 g, and Peas and Water would bring it to ~56 g. If nothing fits, fuelr shows the unused credit.

<a id="case-16"></a>

### 16 · See what you can get when credit is tight

You have £13. The salad and Peas cost £13 and give you 46 g of protein, closer to 50 g than the bowl with Rice at ~34 g. If both bases cost £1 extra, even the cheapest bowl costs £14. fuelr rules it out and still proposes the salad and Peas.

With **£10** credit, Monday shows **⚠️ No lunch planned**. The reason appears before the ordering deadline, vendor, and remaining credit. Choose **See options** to see that mains start at £11.

- **Choose from menu** opens the sides first. You can also see both vendors’ mains, why they’re over budget, and which drinks fit. You can save just Peas for £2, just Water for £1, or [any combination that fits](#case-24).
- **Use the £7 draft** saves Peas, Orange slaw, and Orange juice for you to review.
- [**Wait for a main**](#case-31) leaves Monday open.

Only a saved draft appears in **Review all new orders**. None of these choices places an order.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-menu"></a>

## Reading the menu and the nutrition figures

<a id="case-17"></a>

### 17 · Browse both menus without changing lunch

Open Monday’s lunch and choose **Full menu**. Browse both vendors by category, even if you’ve skipped Monday or already ordered. You can check delivery times, descriptions, prices, allergens, dietary labels, [nutrition](#case-18), and option costs like **Extra chicken +£2**.

Browse **Park Deli → Drinks**. Go back and your Example Kitchen draft is unchanged. Choose **Edit draft** from that menu instead and the editor opens on Park Deli’s drinks. You can preview the [vendor switch](#case-22) before saving.

fuelr marks an unavailable salad **Sold out**. A user who asked for no Cheese sees **Excluded for Monday** beside Cheese. They can still choose the bowl.

“Add Water” uses the current vendor. With no vendor chosen, fuelr takes the first identical offer on the menu, Example Kitchen’s £1 Water. If offers differ, fuelr asks the user to choose.

<a id="case-18"></a>

### 18 · Compare the bases before changing your draft order

In **Edit draft**, compare Rice and Greens. With a protein goal, the user sees about 4 g of protein for Rice and 2 g for Greens. Choose **All macros** to see calories, protein, carbs, and fat together under each choice. The names and selections stay in place.

In the editor and **Full menu**, fuelr initially shows just the figures for the user’s goals, in priority order. With no goals, choose **Show nutrition** to reveal the figures.

Or ask “Which base has fewer carbs?” fuelr answers “The Greens base has about 8 g of carbs. Rice has about 40 g. Either choice is included in the £13 price.” Your draft order stays the same.

If Monday’s draft order is the bowl with Rice and Extra chicken, say “Use Greens instead of Rice.” The bowl with Greens and Extra chicken still costs £15 and has about 40 g of carbs in total.

<a id="case-19"></a>

### 19 · See where the numbers come from

Open Monday’s £15 Chicken bowl, either as a draft or a placed order. Choose **Nutrition for this lunch** to see a breakdown for each item and option. Use [**Full menu**](#case-17) to compare other food.

Feedr supplied the figures for the bowl. fuelr estimated the figures for Rice and Extra chicken. The **~** marks each estimate and every total that includes an estimate.

| Monday’s draft order | Price | kcal | Protein | Carbs | Fat   |
| -------------------- | ----- | ---- | ------- | ----- | ----- |
| Chicken bowl         | £13   | 410  | 30 g    | 32 g  | 18 g  |
| Rice                 | £0    | ~176 | ~4 g    | ~40 g | ~0 g  |
| Extra chicken        | £2    | ~100 | ~16 g   | ~0 g  | ~4 g  |
| Total                | £15   | ~686 | ~50 g   | ~72 g | ~22 g |

<a id="case-20"></a>

### 20 · See the figures for two drinks

Choose two Orange juices. Both drinks together cost £4 and provide 176 kcal, 2 g of protein, 42 g of carbs, and 0 g of fat. fuelr uses the vendor’s latest figures, including zeroes. On narrow screens, the figures appear under the drink name.

<a id="case-21"></a>

### 21 · Tell an estimate from a missing total

In [scenario 19](#case-19), the vendor’s 30 g of protein excludes Rice, so the total is ~50 g. If the 30 g included Rice, the total would be ~46 g. If fuelr can’t tell whether to count Rice, it shows **Protein total unavailable**. The price is still £15.

Count food separately when the vendor offers it as an optional addition, like Extra chicken under **Extras** or **Add chicken**.

A vendor might require an answer to **Choose your topping**. If **No topping** is the only free answer and every topping costs extra, fuelr treats the toppings as additions. With the figures from [scenario 19](#case-19), **No topping** leaves the bowl with Rice at ~586 kcal. **Extra chicken** brings it to ~686 kcal.

A paid swap can replace food the vendor already counted. A free dressing offered alongside **No dressing** might already be part of the dish. In either case, fuelr shows the individual figures and withholds any total it can’t confirm.

A vendor can remove the bowl from the menu while Feedr still lists your order. fuelr uses any figures it has for that bowl. A figure is unavailable only if fuelr can’t calculate or estimate it.

If fuelr can’t estimate a missing amount, the user can still see the vendor’s figures. For a protein goal, fuelr compares the lunches that have a protein total, using [the rule in scenario 12](#case-12). If none have a total, it explains why it chose the first suitable main.

**What if the figures disagree?** Suppose the vendor lists 500 g of carbs for the 410 kcal bowl. The menu and lunch breakdown flag the discrepancy and keep the published values. When the review shows nutrition, it names the bowl in the warning. fuelr never guesses a correction.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-edit"></a>

## Editing a draft order for one day

<a id="case-22"></a>

### 22 · Choose a different main or vendor for Monday

The user added Water to Example Kitchen’s bowl with Rice and Extra chicken. That’s £16.

“Swap the bowl for Lentil salad” changes the draft to salad and Water for £12. If the salad has sold out, fuelr explains why it kept the £16 draft.

With **Change vendor → Park Deli**, the user sees the wrap and Water for £15. If the draft also included Peas, fuelr warns that switching vendors would remove them. **Save draft order** selects Park Deli for Monday. **Discard edits** keeps the £16 lunch. Neither places an order.

Choose **Change vendor → Any vendor** to compare both menus again.

<a id="case-23"></a>

### 23 · Choose one base and change the extras

Start with the £15 Chicken bowl with Rice and Extra chicken. “Greens instead of Rice” changes only the base. “No extras” then removes Extra chicken, leaving the bowl with Greens for £13.

Request both bases and fuelr asks “The bowl comes with one base. Rice or Greens?” The current base stays selected until you answer. You can omit a base only if the vendor makes it optional.

<a id="case-24"></a>

### 24 · Build a draft order from mains, sides, drinks, or any combination

Open Monday’s editor at Example Kitchen. Try each request on its own, then save the draft you want.

| Your request                   | New draft order                                   | Total  |
| ------------------------------ | ------------------------------------------------- | ------ |
| “Just a side of Peas.”         | One portion of Peas                               | £2     |
| “Only Water.”                  | One Water                                         | £1     |
| “Only the salad.”              | One Lentil salad                                  | £11    |
| “Salad, both drinks, and dip.” | Lentil salad, Orange juice, Water, and Chilli dip | £14.50 |
| “Bowl and salad.” (£24 credit) | Chicken bowl with Rice, plus Lentil salad         | £24    |

“Wrap and Peas” fits the £18 credit, but no vendor sells both. fuelr asks the user to choose between the wrap and a lunch with Peas before changing anything.

Under **Drinks**, change the quantity beside **Water** from one to two. The name stays the same and the price for two is £2. Saying “Two Waters” also means two in total. “One more Water” then raises the quantity to three. “Remove one” brings the quantity back to two.

“Two portions of Peas” sets the total at two for this lunch. It works with [automatic repeats](#repeat-portions) off. Even with repeats on, fuelr won’t add a third. Your saved settings stay the same.

<a id="case-25"></a>

### 25 · Ask for more than the credit or stock allows

Ask for two Orange juices with the Chicken bowl, Rice, and Extra chicken. fuelr asks “That would cost £19. Remove Extra chicken to add both juices for £17?” Accept to revise the draft order or decline to keep the £15 lunch.

If Feedr lists only one juice left in stock, fuelr asks “Add one for £2?” Your draft order includes no juice unless you agree. Credit, stock, and vendor limits apply to mains, sides, and drinks, even when you allow repeats. If Feedr gives no stock count, fuelr explains that the requested quantity is unconfirmed.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-draft"></a>

## Keeping or replacing food in a draft order

<a id="case-26"></a>

### 26 · Decide whether to change drinks to afford Cheese

Your draft order is a Chicken bowl with Rice, Orange slaw, and Orange juice for £18. Ask for Cheese. fuelr explains “Cheese costs £1 extra. Replace the £2 Orange juice with £1 Water to keep the total at £18?”

If you agree, Monday’s £18 draft order now includes the bowl with Rice and Cheese, slaw, and Water. Decline to keep the original £18 lunch. If the price changes while you decide, fuelr shows the new total and asks again.

<a id="case-27"></a>

### 27 · Keep chicken out of Monday’s lunch

“No chicken on Monday” excludes the bowl, wrap, and Extra chicken. The draft includes Lentil salad, Peas, Orange slaw, and Orange juice for £18. Both sides help bring the lunch to 49 g of protein. If the salad sells out, the user sees “No main meets your request.” Chicken stays excluded until the user changes the request.

“I’d like the salad” still allows fuelr to propose the bowl if the salad sells out.

<a id="case-28"></a>

### 28 · Get a better lunch when the menu changes

The user chose Water. fuelr picked Lentil salad, Peas, and Orange slaw. That’s £17 for 48 g of protein. The Chicken bowl returns to the menu at £13. With Rice, Extra chicken, and Water it would cost £16 and provide ~50 g. The [2 g improvement is too small](#case-12) to switch on estimates alone. Nothing changes.

Now the vendor publishes 4 g of protein for Rice and 16 g for Extra chicken. The bowl’s full 50 g is confirmed. The user receives one message.

“Monday’s draft still includes your Water. The Chicken bowl with Rice and Extra chicken replaces the salad, Peas, and slaw. Lunch now costs £16 and meets your 50 g protein goal.”

While the draft is still available, fuelr changes its picks only for a better match to the user’s goals. If the user chose the salad, it stays. A £1 drop for the same food lowers the total without an alert. **Pick again** compares the menu on request.

<a id="case-29"></a>

### 29 · See when fuelr will switch vendors for you

Monday’s Lentil salad sells out. fuelr switches to Park Deli’s £14 Chicken wrap. The wrap’s published 45 g wins over the [estimated 50 g bowl](#case-12).

The user adds Water. When the salad returns, the user sees “Monday’s lunch is now from Example Kitchen. Lentil salad, Peas, Orange slaw, and Water cost £17 and give you 48 g of protein, 3 g closer to your goal.” A tie keeps the draft unchanged.

fuelr keeps the food you chose while it’s available. If you chose Park Deli, the wrap stays. If it sells out, wait or choose **Any vendor**. fuelr never switches a placed order automatically.

<a id="case-30"></a>

### 30 · Find out when a choice you made is unavailable

You chose Rice for Monday’s Chicken bowl with Extra chicken, £15 in total. Rice sells out. fuelr sends one notification covering both changes.

“Rice sold out. Your bowl now comes with Greens and still includes Extra chicken. Orange slaw brings lunch up to your 50 g protein goal. Monday’s new total is £18.”

If the user said “Only a Chicken bowl with Rice will do,” fuelr explains that the draft must wait until Rice returns or the user changes the request.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-reset"></a>

## Skipping a lunch or starting again

<a id="case-31"></a>

### 31 · Find out when a main becomes available again

Both chicken dishes sell out. The salad rises to £19. fuelr removes Monday’s draft and explains “No main fits your £18 credit.”

Choose [**Wait for a main**](#case-16). **Lunch plan** shows **Mon 21 Dec · Waiting for a main**. Monday leaves the count of days to review and stays out of **Review all new orders**.

The confirmation depends on the user’s [draft order schedule](#case-08).

- **Scheduled for 09:00.** “fuelr will check again when you next open your lunch plan or at 09:00 London time, whichever comes first.”
- **Schedule turned off.** “fuelr will check again when you next open your lunch plan.”

At the next check, the salad is back to £11 and ordering is still open. The next step depends on the user’s earlier choice.

- **The user left Monday open.** fuelr proposes Lentil salad, Peas, Orange slaw, and Orange juice for £18 and notifies the user.
- **“Peas and Water for now.”** fuelr keeps the £3 draft and offers to add the £11 salad.
- **The user ordered that snack.** Choosing **Add salad for £11** brings Monday’s total to £14. Ignoring the offer keeps the £3 order.

If the wrap returns first, the user can’t add it to Example Kitchen’s Peas. With **Any vendor**, fuelr can offer **Review switch** to replace the snack with Park Deli’s wrap and Water, £15. If the user already ordered, this requires cancelling both items. See [scenario 42](#case-42).

The user receives one offer per date. Before sending or retrying it, fuelr checks that ordering is open, the lunch fits the user’s credit and restrictions, and any cancellations are possible. There’s no alert if the user said “Only Peas and Water” or already has a main.

<a id="case-32"></a>

### 32 · Undo an edit, choose a different lunch, or clear Monday’s rules

The user’s [default nutrition goal](#case-53) is 50 g of protein. For **Mon 21 Dec** only, the user added “Minimise carbs first” and “No drinks”, then changed Rice to Greens in the £15 bowl with Extra chicken.

| User action        | What happens to Monday’s draft order                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Undo last edit** | fuelr restores Rice. If Rice has sold out, fuelr keeps Greens and explains why.                                                                                       |
| **Pick again**     | fuelr keeps Monday’s goal, drink rule, repeat settings, and any vendor the user chose. The £15 bowl with Greens and Extra chicken still fits best.                    |
| **Reset Monday**   | fuelr clears Monday’s choices and rules, including the vendor and any repeat exceptions. The default 50 g goal brings back the [£18 salad lunch](#case-12) with 49 g. |

After **Reset Monday**, fuelr shows “Monday reset” and the new draft order. These actions leave the user’s usual settings and existing orders on Feedr unchanged.

<a id="case-33"></a>

### 33 · Skip one Monday without changing your usual office days

On **Home**, choose **Skip this day** on Monday’s card, or say “No lunch on Monday 21 December.” If you haven’t ordered, fuelr marks 21 December **Skipped**, removes the draft order from **Review all new orders**, and stops draft order notifications for that date. Future Mondays stay on your office schedule.

Changing your weekly schedule keeps the dates you added and leaves skipped dates off the plan. To bring Monday back, choose **Plan this day** on the card or in **View details**. The dialog opens the new draft for review if one is ready. Even if the food is identical, you need a new review to order it.

If fuelr picked the original lunch, the card shows just the current suggestion. If you chose the Chicken bowl yourself, fuelr keeps it when possible. If the bowl sold out, fuelr [explains what changed and why](#case-30).

If you’ve ordered, fuelr lists the food and cost. Choose **Keep order** or **Confirm cancellation**. Monday stays **Ordered on Feedr** until Feedr confirms the cancellation.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-order"></a>

## Sending an order to Feedr

<a id="case-34"></a>

### 34 · Review one lunch before placing the order

The user has chosen the £15 Chicken bowl for Monday. They can choose **Review order** in **Lunch plan**, ask “Order Monday’s lunch”, or reply “Order it” in [Monday’s Slack thread](#case-03). In a conversation, fuelr offers **Review order** in its reply. Each route opens the latest draft.

**Mon 21 Dec 2026 · London office · 12:30–13:00 · Example Kitchen**

| Food to order    | Quantity | Cost     |
| ---------------- | -------- | -------- |
| Chicken bowl     | 1        | £13      |
| Rice as the base | 1        | Included |
| Extra chicken    | 1        | £2       |

**Lunch total · £15**\
£3 of your £18 credit remaining

**\~50 g protein · On target**

The review shows only the nutrition figures for the user’s goals. Each total covers the whole lunch, including any food being kept. With no goals, nutrition stays hidden until requested. [**Nutrition for this lunch**](#case-19) shows all four figures and the breakdown. A **\~** marks an estimate. [Missing totals](#case-21) say **Unavailable**.

For **Aim for**, a total within 10% of the goal counts as **🎯 On target**. For a 50 g protein goal, that includes 45 g through 55 g. The review shows **47.8 g protein · 🎯 On target (50 g)** and omits the parentheses for an exact match. Outside that range, the review shows **↑ Above** or **↓ Below**. For a goal of zero, only zero is on target.

**Edit draft** lets the user change the lunch. After [saving](#case-02), the user sees the updated items and total in the same review and can place the order there.

**Place order** tells fuelr to check the price and remaining employer credit again. If the £15 is still fully covered and the review still matches, fuelr sends the order. Closing the review or saying “yes” elsewhere sends nothing. Once Feedr confirms, the user sees **Mon 21 Dec · Ordered on Feedr**, the food, and the actual cost. **Lunch plan** now offers **View order**.

If fuelr can’t confirm that the available credit covers lunch, it stops before ordering and tells the user why.

- **Only £14 left.** The review shows “£1 over your £14 lunch credit” under **£15 total**. After choosing **Place order**, the user sees “Order not placed. Your employer credit must cover the full £15. You have £14 left.”
- **Price or credit unavailable.** fuelr names the missing figure. For example, “Order not placed. Your remaining credit is unavailable.”
- **Feedr asks for payment.** “Order not placed. Feedr is asking you to pay.”

The user can choose **Open Feedr** to decide there. fuelr never buys credits or asks Feedr to charge the user.

If Feedr reports a personal charge or an amount due after accepting the order, fuelr shows the amount and offers **Contact Feedr**. Don’t order the lunch again.

<a id="case-35"></a>

### 35 · Order Monday and Tuesday together

When at least two new orders are ready, open **Lunch plan → Review all new orders**. To review just Monday and Tuesday, use **Choose dates to review**, tick both dates, and choose **Review orders**. If Thursday’s draft becomes available while you’re choosing, it stays out of this review. Each draft also has its own **Review order** button.

On Friday, **Review all new orders** and **Review both orders** in [Friday’s message](#case-09) open the same review. Monday and Tuesday each have their own [order details](#case-34), including the cost, credit, and how the lunch fits your goals. **Not included** explains that Wednesday’s menu isn’t available yet.

The review lists **Mon 21 Dec and Tue 22 Dec** above **Place 2 orders**. Pressing it orders only those two lunches. It can’t change or cancel an existing order. If none of the selected lunches are still available, the review explains why and has no button to place an order.

<a id="case-36"></a>

### 36 · Review a new price

While you review Monday’s £15 bowl, the vendor adds a £1 charge for Rice. fuelr says “Monday now costs £16. Review the new price.” Even a price drop needs your agreement. If the total exceeds your credit, fuelr looks for a new lunch. fuelr only submits an order when employer credit covers the full price at the final check.

<a id="case-37"></a>

### 37 · Review a change before ordering

fuelr rechecks your account, orders, credit, restrictions, vendor, and menu. Suppose the £13 bowl with Rice now requires an extra. fuelr proposes Extra chicken. You review the £15 draft.

A change of vendor, delivery window, item, option, or quantity needs your approval, even for £1 Water with the same name. Moving Rice down the menu changes nothing. If a vendor sells out or closes, fuelr offers an alternative for review if one fits. Other dates you confirmed can proceed.

<a id="case-38"></a>

### 38 · Catch an edit made while a review was open

The user opens Monday’s £15 review on a laptop. In **Messages** on a phone, they ask “Add Water to Monday’s draft.” Home now shows £16. The open review still says £15.

Pressing **Place order** on the old review sends nothing. The user sees “Water was added to Monday’s draft. The total changed from £15 to £16.” Only **Place order** on the updated £16 review sends the order. A second press shows **Waiting for Feedr** or **Ordered on Feedr**. fuelr orders once.

**What if the user was still editing?** Starting from the £15 bowl, the user previews Greens on the laptop and adds Water in Messages on the phone. When they try to save, fuelr shows the bowl with Greens, Extra chicken, and Water for £16. The user decides whether to save both changes together. If the two edits conflict, fuelr shows the latest draft and asks the user to choose again.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-change"></a>

## Changing or cancelling food already ordered

<a id="case-39"></a>

### 39 · Add a drink to an order you placed on the website

Order just Peas on Feedr’s website. In **Messages**, ask “What did I order for Mon 21 Dec?” fuelr shows **Ordered on Feedr · Example Kitchen · Peas · £2**. You can browse both menus without answering any questions about the Peas.

Reply “Add Water” in [the same thread](#case-03). Both vendors sell Water. fuelr uses Example Kitchen because it already has your order. The review shows Peas at £2, Water at £1, and a new total of £3. Choose **Add Water for £1** to order just the Water. If only Park Deli has Water, fuelr explains you’d have to give up the Peas to switch.

<a id="case-40"></a>

### 40 · Order something on Feedr while a review is open

You ordered Tuesday’s £11 salad. In Slack, fuelr asks “Add Peas for £2? New total £13.” Before answering, you order Water on Feedr’s website. Return to Slack and press **Add Peas for £2**. fuelr shows the new total before ordering any Peas.

| Tuesday’s order                                   | Credit   |
| ------------------------------------------------- | -------- |
| Already ordered on Feedr · Lentil salad and Water | £12 used |
| Add Peas                                          | £2 extra |
| New total if you add Peas                         | £14      |

Choose **Add Peas for £2** in the new review or **Discard change**. The salad and Water stay ordered either way. If you ordered Peas online instead, fuelr shows the Peas as ordered and won’t order them again.

**What if you ask for Water in Messages instead?** Start again with the £11 salad ordered and the £13 review open. Ask “Add Water to Tuesday’s lunch.” Water joins the proposed Peas. Only the salad is ordered. Pressing the old button opens a fresh review. It shows **Add Peas and Water for £3**, bringing the total to the same £14. Confirm to order both, or discard the change to keep just the salad.

<a id="case-41"></a>

### 41 · Reduce two Waters to one

With one Water ordered, “Make that two Waters” proposes adding one Water for £1. After Feedr accepts the extra Water, ask to remove one.

If the Waters were ordered separately, the review shows one cancellation, leaving one Water at £1. If Feedr grouped both Waters, the user sees **Cancel both Waters and order one**. fuelr warns that the user could lose both if the new order fails.

<a id="case-42"></a>

### 42 · Replace an item or switch vendors after ordering

You’ve already ordered Monday’s lunch. Say “Use Greens.” To change the base, fuelr would need to cancel and reorder the bowl.

| Monday · Example Kitchen                             | Current cost | Proposed cost |
| ---------------------------------------------------- | -----------: | ------------: |
| Keep Water                                           |           £1 |            £1 |
| Cancel Chicken bowl with **Rice** and Extra chicken  |          £15 |             — |
| Order Chicken bowl with **Greens** and Extra chicken |            — |           £15 |
| **Lunch total**                                      |      **£16** |       **£16** |

If you say “Switch to Park Deli” instead, the review shows both vendors. You’d cancel the bowl and Water at Example Kitchen (−£16) and order a Chicken wrap and a new Water from Park Deli (+£15). The new total would be £15.

fuelr warns “The replacement can’t be reserved. It could sell out after your current order is cancelled.” Choose **Keep order** or **Cancel and replace**. Closing the review keeps the £16 order.

fuelr rechecks cancellation rights, availability, restrictions, and the credit you’ll have after cancellation. If any check fails, it cancels nothing. See [scenario 48](#case-48).

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-cancel"></a>

## Cancelling lunch and seeing what remains ordered

<a id="case-43"></a>

### 43 · Cancel the whole lunch or just one item

You ordered a Lentil salad for £11 through fuelr and Water for £1 on the Feedr website. **Cancel Monday’s order** lists both items and the £12 total. Choose **Keep order** or **Confirm cancellation**. Closing the question or emptying a draft order cancels nothing.

fuelr checks both items first. If the salad can’t be cancelled, fuelr keeps both and asks whether to cancel just the £1 Water. If you asked to switch vendors, it keeps both and explains why it can’t switch.

Suppose both items can be cancelled when the user confirms. Feedr cancels the Water but then refuses to cancel the salad. The user sees “Water cancelled. Your £11 salad is still ordered.” fuelr stops at the first refusal or missing reply and shows the result for each item.

<a id="case-44"></a>

### 44 · Cancel on Feedr’s website while fuelr has a proposed change

Feedr shows a Lentil salad and Water ordered for Monday, £12 in total. You’ve asked fuelr to add Peas for £2 but haven’t agreed to the £14 total yet. Now cancel the Water on Feedr’s website.

Go back to the £14 review in Slack and press **Add Peas for £2**. fuelr shows the salad still ordered for £11 and asks “Add Peas for £2? New total £13.” Only agreeing to the £13 total orders Peas. Water stays off the order.

Cancel the whole order on the website and fuelr shows **Cancelled on Feedr**. Earlier reviews can’t restore that order. While ordering is open, choose **Plan this day** on the card or in **View details** to request a new draft. The dialog shows the draft for review. Only **Place order** sends it to Feedr. If you’ve already placed a new order on the website, fuelr shows that order instead, even if you previously skipped Monday.

<a id="case-45"></a>

### 45 · Find out whether a sold-out bowl is still coming

Open Monday’s order in **Lunch plan** after the last Chicken bowl sells out.

| What happened                                  | What the user sees in fuelr                                                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The bowl sold out before the user could order. | “Feedr didn’t accept Monday’s order.” The user can review a new draft order with salad.                                                                    |
| The user ordered before the bowl sold out.     | “Your £15 bowl with Rice and Extra chicken is still ordered. It’s sold out. If you cancel, you may not get it back.” Adding Water leaves the bowl ordered. |

A vendor might later be unable to supply the bowl. If Feedr changes the order, fuelr notifies the user. For example, “Feedr now lists Lentil salad instead of your Chicken bowl for Monday.”

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-problems"></a>

## Finding out whether an order went through

<a id="case-46"></a>

### 46 · Lose the connection after pressing Place order

Slack closes just after fuelr sends Monday’s order to Feedr. On returning to **Home**, the user sees “Checking Monday’s order on Feedr. Don’t order again.”

If Feedr reports that it placed the order but couldn’t send the confirmation, the user sees **Ordered on Feedr**. If Feedr confirms it didn’t place the order, the user can review a fresh draft.

A delay, a lost reply, or an empty order list leaves the result uncertain. fuelr blocks a second order for Monday until Feedr confirms the result. The user can browse while fuelr checks again. They can also check **My Dashboard → CC Orders** on Feedr.

<a id="case-47"></a>

### 47 · Receive only part of the receipt

If Feedr accepts the bowl and Water without reporting the price, the user sees **Ordered on Feedr · Waiting for the final amount**. If Feedr confirms only the bowl, the receipt still lists both items.

| Item         | What fuelr knows                                                  |
| ------------ | ----------------------------------------------------------------- |
| Chicken bowl | Feedr accepted the bowl.                                          |
| Water        | fuelr is still waiting to learn whether Feedr accepted the Water. |

fuelr won’t resend either item automatically. If the result stays unclear, **Contact Feedr** opens a message with the order details for the user to review before sending.

<a id="case-48"></a>

### 48 · Find out what remains after a failed replacement

Swap the £15 bowl for an £11 salad and keep £1 Water. Choose **Cancel and replace**.

- **Before cancellation.** If the salad sells out or Feedr refuses to cancel the bowl, your £16 order stays intact.
- **No reply.** fuelr waits for Feedr to confirm cancellation before ordering anything.
- **After cancellation.** “The salad sold out. Feedr cancelled the bowl. Only Water is still ordered, £1.” Open the remaining order. You have £17 left. While ordering is open, **See what I can add** shows what fits alongside Water. You could add a main, a side, or a drink. [Review the addition](#case-39) before ordering it. Closing leaves just Water ordered.

For a switch, fuelr waits for Feedr to confirm both cancellations and enough credit for Park Deli. If only the bowl is cancelled, fuelr stops. “Only Water is still ordered, £1.” If the wrap sells out after both cancellations, the user sees “No lunch ordered for Monday.”

<a id="case-49"></a>

### 49 · Confirm two dates and get different results

The user chose **Place 2 orders** for Monday and Tuesday. Feedr accepted Monday’s lunch but refused Tuesday’s because the deadline passed. In **Order results** and **Lunch plan**, the user sees **Monday · Ordered on Feedr** and **Tuesday · Ordering ended · No order placed**.

If Tuesday’s price changed, **Review Tue 22 Dec** opens just Tuesday’s new review. If the connection failed before fuelr sent Tuesday’s request, the user sees **Tuesday · Order not sent**. After reconnecting, the user can review Tuesday alone. Monday’s order stays on Feedr in both cases.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-tastes"></a>

## Choosing what to avoid

<a id="case-50"></a>

### 50 · Tell fuelr what to avoid in future draft orders

Open **My preferences → All lunches** to change which foods fuelr avoids. Choose **Mon 21 Dec** to see or change just that day’s exceptions. To change a nutrition target, open [**Settings → Nutrition goals**](#case-53).

| What you say                                 | What fuelr excludes                                               |
| -------------------------------------------- | ----------------------------------------------------------------- |
| “I don’t drink orange juice.”                | Only the drink. Orange slaw is still allowed.                     |
| “Avoid orange juice in all food and drinks.” | Both the drink and the slaw, because the dressing contains juice. |
| “Never pick drinks.”                         | All drinks, including Water. Orange slaw still counts as a side.  |

Choose **Save** to update affected drafts and proposed changes. Your Feedr profile and placed orders stay unchanged. If you exclude drinks, [allowing repeat portions](#repeat-portions) won’t bring them back.

<a id="case-51"></a>

### 51 · Make an exception to a taste preference for one day

You normally avoid Cheese. “Cheese is fine on Monday” allows Cheese that day. “Add Cheese on Monday” adds Cheese for £1. A Milk allergy on Feedr blocks both requests because the vendor lists milk in Cheese.

<a id="case-52"></a>

### 52 · Ask for a one-day change and a lasting preference together

Monday’s draft order includes Water. “No drinks on Monday and stop choosing chicken for me” removes Water. fuelr asks “Avoid chicken in future draft orders?” Decline and Monday’s draft order still excludes drinks. Agree and fuelr excludes chicken from Monday’s draft order and future draft orders.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-goals"></a>

## Setting nutrition goals

<a id="case-53"></a>

### 53 · Save a target or a priority for every lunch

In Slack, open **Home → Settings → Nutrition goals**. The editor opens on **Default goals**. Choose **Protein**, leave **Aim for** selected, enter **45** grams per lunch, and choose **Save**. The user sees **45 g protein** above the draft orders that changed. If fuelr chose Monday’s lunch, the new draft is Park Deli’s £14 Chicken wrap.

Replace that goal with **Calories → Aim for → 500 kcal**. Monday’s draft changes to Example Kitchen’s £11 Lentil salad. The user now sees 500 kcal. After each save, fuelr shows which draft orders changed, or says if they all stayed the same. Placed orders stay as they are.

In **Messages**, you can also say “Aim for 150 g of protein a day.” fuelr asks “Use 50 g for lunch?” Adjust the amount before saving.

Try **Maximise protein** on its own. The £18 Chicken bowl with Rice, Extra chicken, Cheese, and Peas has ~61 g of protein and ~86 g of carbs.

Now add **Minimise carbs** as the second goal. fuelr switches Rice to Greens. The new lunch still costs £18. It gives up about 2 g of protein to cut about 32 g of carbs, leaving ~59 g of protein and ~54 g of carbs.

You can add, reorder, or remove goals for calories, protein, carbs, and fat. The first goal matters most. Your default goals apply to every lunch unless you [change a single day](#case-55). fuelr can’t track fibre or guarantee a strict calorie limit.

[See how allowing repeat portions affects a protein goal.](#case-57)

<a id="case-54"></a>

### 54 · Put one goal first

fuelr works down your list of goals. Each goal narrows the choice to lunches that come close to the best result so far. If several lunches remain, fuelr compares them in order, starting with your first goal. If you give two goals equal priority, fuelr asks which matters more.

Try **Maximise protein → Minimise carbs** on [Monday’s menu](#case-53).

1. **Protein.** The most protein available is ~61 g. Keep lunches with at least 90% of that amount (~54.9 g).
2. **Carbs.** Of those lunches, the lowest carb count is ~54 g. Keep lunches with up to 10% more (~59.4 g). The £18 bowl with Greens wins. The version with Rice has ~86 g of carbs.

Now try **Minimise carbs → Aim for 50 g protein**. Two versions of the Chicken bowl with Greens and Extra chicken make it through.

| Monday’s lunch | Carbs | Protein |   Fat | Price |
| -------------- | ----: | ------: | ----: | ----: |
| Without Cheese | ~40 g |   ~48 g | ~22 g |   £15 |
| With Cheese    | ~40 g |   ~53 g | ~26 g |   £16 |

**Aim for** allows an extra 10% of the target beyond the closest match. The closest lunch misses 50 g by ~2 g. Another lunch can miss by up to ~7 g (2 g + 5 g). Both qualify. They tie on carbs, so the closer protein match wins. The user gets the £15 bowl without Cheese.

Add **Aim for 26 g fat** as the third goal. The £16 bowl with Cheese hits the target. Without Cheese, the bowl falls ~4 g short, beyond the 2.6 g allowance. The user gets the bowl with Cheese. A later goal can’t bring back a lunch that missed an earlier limit.

<a id="case-55"></a>

### 55 · Change the target for Monday only

On Monday’s lunch card, choose **Edit nutrition goals**. The editor shows the default of **50 g protein** above an editable 50. Change it to 40 and choose **Save**. Only Monday changes. The user sees Monday’s £11 Lentil salad with 40 g of protein. If the user chose the bowl and left the rest to fuelr, the draft keeps the bowl and includes Rice and Peas for ~40 g at £15.

**Use default goals** brings back 50 g and links Monday to future changes to the default. If there are no defaults, **Clear custom goals** removes Monday’s targets. The user can choose a new target before saving.

Choose **Ignore goals for this lunch** to leave Monday out of the default goals. Even if the default later changes to 45 g, fuelr picks Monday’s lunch without a nutrition target. **Use default goals** makes Monday follow the 45 g target again.

The user can also choose **Ignore goals for this lunch** before setting any defaults. In that case, **Allow default goals** undoes the exception. Monday has no target until the user sets one.

The user can switch between dates and **Default goals** without losing edits. **Save** applies the changes together. If a target is missing, fuelr returns to that date and points to the amount to fix. **Cancel** discards all edits since opening the dialog.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="repeat-portions"></a>

## How many portions can fuelr pick?

<a id="case-56"></a>

### 56 · Allow repeat portions for all lunches or just one day

Open **My preferences → All lunches → Repeat portions**. All three settings are off by default.

**Which items can fuelr automatically choose more than once per lunch?**

- [ ] Mains
- [ ] Sides
- [ ] Drinks

Tick **Sides** or say “I’m happy having multiple portions of the same side.” Choose **Save**. Now fuelr can pick more than one portion of Peas if that helps meet your goal. **Mains** and **Drinks** stay off.

Open **My preferences → Mon 21 Dec → Repeat portions**. Try these changes in order, saving each one.

| What you choose                                | What fuelr can pick on Monday                                |
| ---------------------------------------------- | ------------------------------------------------------------ |
| Switch **Sides** off                           | Peas and Orange slaw together, but only one of each.         |
| Choose **Use All lunches** for **Sides**       | Monday follows your usual setting again, so Peas can repeat. |
| Say “Repeats of anything are fine this Monday” | More than one portion of the same main, side, or drink.      |

Tuesday still allows repeats only for sides. Under **All lunches**, say “I prefer variety” or clear all three boxes and save. Now fuelr picks each item at most once on Tuesday. Monday keeps its exception. You can have Peas on both days either way.

When you save, fuelr recalculates the affected drafts and proposed changes. Your Feedr profile and placed orders stay unchanged. You can [ask for an exact quantity](#case-24) without changing your settings.

<a id="case-57"></a>

### 57 · See when fuelr would choose three portions of Peas

Pick the Lentil salad as your main, exclude drinks, and set **Maximise protein**. Leave the rest to fuelr. Each row starts with £18 credit.

| Automatic repeats                | Draft order                             | Cost | Protein |
| -------------------------------- | --------------------------------------- | ---: | ------: |
| All off                          | Lentil salad, Peas, and Orange slaw     |  £16 |    48 g |
| Sides on                         | Lentil salad and 3 × Peas               |  £17 |    58 g |
| Sides on, only 2 × Peas in stock | Lentil salad, 2 × Peas, and Orange slaw |  £18 |    54 g |

**Why leave £1 unused?** Three portions of Peas cost £6 and add 18 g of protein. Two portions and slaw cost £7 and add only 14 g.

**What if fuelr picks the main too?** The [£18 Chicken bowl with Rice, Extra chicken, Cheese, and Peas](#case-53) wins at ~61 g. Even with **Sides** on, fuelr picks just one portion of Peas.

**What if you turn off repeated sides during the £17 review?** The draft returns to the £16 lunch in the first row. The old button opens the new review. Nothing gets ordered until you confirm it.

**What about mains?** Try £24 credit with **Mains** on and the same goal. Let fuelr pick the whole lunch. It chooses 2 × Lentil salad and one portion of Peas for £24 and 86 g of protein. The user sees both quantities before confirming.

**What about drinks?** In [scenario 15](#case-15), you allow drinks and ask to spend the last £3 on a £15 lunch. With a 50 g target, fuelr adds Orange juice and Water by default, or 3 × Water if drinks can repeat.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-profile"></a>

## Changing allergies and dietary preferences on Feedr

<a id="case-58"></a>

### 58 · Select several settings without saving anything yet

Choose **Home → Settings → Feedr profile**. You can also ask to see your profile in **Messages**. Choose **Edit** to see all allergies and dietary preferences, with your selections marked. You don’t need a lunch menu.

Tick several boxes. Alternatively, say “I’m allergic to sesame” in Messages and choose **Edit profile** in the reply. The editor opens with Sesame selected. You can still make other changes before saving.

If you say “nuts,” fuelr asks “Peanuts, tree nuts, or both?” If Feedr doesn’t offer a setting you requested, fuelr explains which part it couldn’t apply. Nothing is saved while you’re deciding.

<a id="case-59"></a>

### 59 · Decide exactly what to save on Feedr

Your Feedr account currently lists no allergies and one dietary preference, Halal. Select Sesame and clear Halal. Choose **Review changes**.

| Feedr profile       | Saved on Feedr now | After saving |
| ------------------- | ------------------ | ------------ |
| Allergies           | None               | Sesame       |
| Dietary preferences | Halal              | None         |

If the user ticks only Sesame, the review shows just the allergy change. Either way, the user sees “fuelr will recheck your drafts. Your placed orders will stay as they are.”

Choose **Save changes on Feedr** to request both changes or **Discard changes** to keep the current settings. If your Feedr profile changed online during the review, fuelr shows the latest settings for a fresh review. If Feedr already has the requested settings, fuelr sends nothing.

<a id="case-60"></a>

### 60 · Find out which changes Feedr actually saved

You ask fuelr to add Sesame and remove Halal. After you save, fuelr reads your allergies and dietary preferences from Feedr again, even if Feedr’s first reply was lost.

- **Both changes saved.** “Your allergy list now includes Sesame. You have no dietary preferences on Feedr.”
- **One change saved.** “Feedr added Sesame. Halal is still selected.” You can review removing Halal again on its own.
- **Result unknown.** “Your Feedr profile is unavailable. fuelr will check again before you can place another order.”

fuelr never repeats the save request automatically.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-effects"></a>

## How a Feedr profile change affects lunch

<a id="case-61"></a>

### 61 · See which draft orders changed

Monday, Tuesday, and Wednesday each have the [£18 salad lunch](#case-12). Make these changes in order.

| Change on Feedr        | Draft orders reviewed | Draft orders changed | What the user sees                                                               |
| ---------------------- | --------------------- | -------------------- | -------------------------------------------------------------------------------- |
| Add Halal              | 3                     | 3                    | Each lunch becomes Lentil salad and Peas for £13. Both items are labelled Halal. |
| Remove Halal           | 3                     | 3                    | Orange slaw and Orange juice return to all three lunches. Each now costs £18.    |
| Add Milk as an allergy | 3                     | 0                    | The vendor lists milk only in Cheese. None of these lunches includes Cheese.     |

Adding or removing a restriction triggers a review of every draft order and proposed change, including when you edit your profile on Feedr. fuelr keeps choices that still fit and leaves skipped days alone.

**What if you [allow repeated sides](#case-56)?** Try adding Halal again with **Sides** on. fuelr picks the salad and 2 × Peas for £15. At 52 g, that’s closer to 50 g than one portion (46 g) or three (58 g). Orange slaw still lacks a Halal label.

<a id="case-62"></a>

### 62 · See why a dish or option is excluded

You choose the Chicken bowl. Your Sesame allergy rules out Rice, so fuelr suggests Greens, Extra chicken, and Orange slaw for £18. If the vendor omits allergen information for Greens, fuelr can’t use either base and excludes the bowl.

Choose Park Deli for Monday, then add Halal. Only Water qualifies there. fuelr offers **Any vendor**. Select it to see Example Kitchen’s salad and Peas for £13.

Select Kosher. Monday shows **⚠️ No lunch planned** and “No available main is labelled Kosher.” Remove Kosher and fuelr prepares draft orders again for days that had no suitable lunch.

Suppose the salad sells out and the user has selected Soybeans and Halal. **Lunch details** shows “Soybeans listed · 2 of 2 mains” and “Not labelled Halal · 2 of 2 mains”. **Full menu** shows the reasons for each dish and required choice. If the vendor omits allergen information, fuelr says it’s missing and makes no claim about which allergens the dish contains.

<a id="case-63"></a>

### 63 · Check an existing order against a new allergy

Add Sesame after ordering a Chicken bowl with Rice. fuelr warns “The vendor lists sesame in the Rice you ordered for Monday. Your order on Feedr hasn’t changed.” A proposed change to Greens doesn’t hide the warning about Rice.

Open Monday’s order to review a change or contact Feedr. fuelr warns the user about website orders and orders that can’t be edited. If the user removes one restriction, fuelr still checks orders against the remaining restrictions.

<a id="case-64"></a>

### 64 · Know what was saved if a menu won’t load

“Feedr saved your Sesame allergy. Tuesday’s menu didn’t load, so fuelr couldn’t check that order for sesame.” fuelr still reviews Monday’s lunch. It retries reading Tuesday’s menu and blocks new Tuesday orders until it can check the food against the user’s restrictions. It won’t repeat the profile change.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)

<a id="review-evidence"></a>

## What we could verify about Feedr

These notes explain the evidence behind the scenarios and what remains uncertain about Feedr’s Cloud Canteen service as of 17 December 2026.

### Can several vendors deliver at the same time?

**Yes.** [Feedr’s calendar](https://cdn.prod.website-files.com/6734dc9c6684bfa6b305ed4b/677e4579fb4286d0a136b3b0_Screenshot%202025-01-08%20at%2009.28.46.webp) shows Coco di Mama and Marugame Udon sharing a 12:00–12:30 slot. Your office chooses the [delivery window](https://feedrhelp.zendesk.com/hc/en-us/articles/38221015737617-Delivery-windows-and-tracking-how-they-work). [Fresha’s staff](https://feedr.co/en-gb/c/blog/a-lunch-with-sam-tugman-and-daniel-brazier-from-fresha) can choose between two vendors for Friday lunch.

### Why does fuelr use one vendor per lunch?

**This is a fuelr design choice.** We couldn’t verify whether Feedr accepts both vendors in one order. [Feedr’s terms, section 1.1](https://feedr.co/en-gb/about/terms-and-conditions) describe a menu from one vendor. [Feedr’s web checkout](https://feedr.co/en-gb/canteen) records the vendor for each item and uses one delivery window for the whole basket.

### Can I add the salad after ordering a snack?

**Yes, if it’s available and ordering is open.** Feedr allows [additions](https://feedrvendors.zendesk.com/hc/en-gb/articles/24095686585361-What-is-the-difference-between-Catering-and-Cloud-Canteen) until [your company’s cut-off](https://feedrhelp.zendesk.com/hc/en-us/articles/38202699809169-How-ordering-deadlines-work). After that, you can’t add, replace, or cancel items.

### What if my bowl sells out after I order it?

A [sold-out notice](https://feedrhelp.zendesk.com/hc/en-us/articles/38202992321041-Why-does-my-meal-option-say-Sold-Out) leaves your existing order intact. If the vendor can’t supply it, [Feedr’s terms, section 4.2](https://feedr.co/en-gb/about/terms-and-conditions) allow a substitute at the same price or less, or a cancellation.

### Can I reserve the salad before cancelling the bowl?

We found no guarantee that Feedr will hold the salad. Feedr says to [cancel and reorder](https://feedrhelp.zendesk.com/hc/en-us/articles/38202237468049-How-to-edit-or-cancel-an-order) to replace an item. In [scenario 48](#case-48), the bowl and Water leave £2. The £11 salad needs credit from the cancellation. fuelr must check that the credit is available before ordering.

### Can I pay the extra £1 myself?

Feedr supports [card top-ups and daily or weekly allowances](https://feedrhelp.zendesk.com/hc/en-us/articles/38220959542929-Cloud-Canteen-vs-Catering). For now, fuelr [assumes your personal credit balance is zero](technology-stack.md#checkout) and uses only your remaining employer allowance. If you want to pay a difference, check the options directly on Feedr.

### Did my order fail if I didn’t get a confirmation?

**It may still have gone through.** [Feedr’s checkout](https://feedr.co/en-gb/canteen) distinguishes an order failure from a problem sending the confirmation. Check [My Dashboard → CC Orders](https://feedrhelp.zendesk.com/hc/en-us/articles/38203319946641-Navigating-your-Feedr-dashboard). Feedr’s website recognises the order status **error**. This status hasn’t appeared on a live fuelr order, so the exact message the user sees is still unknown.

**Feedr can also order for you.** Its [Autopilot](https://feedr.co/en-gb/our-tech) can place orders independently of fuelr. If you want to approve every lunch yourself, check whether it’s enabled on Feedr.

[Scenario index](#review-index) · [Example menu](#review-example) · [User stories](#review-stories)
