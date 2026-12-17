# Ordering lunch with fuelr

Proposed experience for Slack and the terminal · [Review 04 · What changed](#review-changes)

<a id="review-stories"></a>

## Three everyday journeys

### 1. Order lunch without reading every menu

On Friday I open **Lunch plan**. Monday’s **draft order** is the lunch fuelr proposes for me. It’s a £15 Chicken bowl with Rice and Extra chicken. fuelr hasn’t sent the order to Feedr.

I choose **Review order** to see the food, delivery time, office, and cost. **Place order** sends my order to Feedr. Once Feedr accepts my order, I see **Mon 21 Dec · Ordered on Feedr**.

### 2. Change just Tuesday’s lunch

I already ordered Tuesday’s Lentil salad. I ask “Add Peas on Tuesday.” fuelr shows me the cost.

| Tuesday 22 Dec           | Food                    | My £18 credit         |
| ------------------------ | ----------------------- | --------------------- |
| Already ordered on Feedr | Keep the Lentil salad   | £11 already used      |
| Proposed addition        | Add one portion of Peas | £2 extra              |
| New total if I agree     | Lentil salad and Peas   | £13 in total, £5 left |

If I choose **Add Peas for £2**, fuelr orders only the Peas. If I close the review, fuelr sends nothing. My salad stays ordered in both cases.

### 3. Tell fuelr what to remember

I say “I don’t drink orange juice” and choose **Save in fuelr**. Future draft orders can include slaw made with orange juice but won’t include Orange juice as a drink.

To add a Sesame allergy to my Feedr account, I select Sesame in **Feedr profile**, review the change, and choose **Save changes on Feedr**. Saving my profile leaves existing orders unchanged.

## Review by topic

Each scenario uses the [example menu](#review-example). Comment on a sentence or quote the scenario number.

**Plan** · [Sign in](#review-start) · [Delivery times and privacy](#review-account) · [Office days and notifications](#review-week) · [Missing lunches](#review-missing)

**Choose** · [How fuelr picks](#review-picks) · [Menu and nutrition](#review-menu) · [Edit a draft order](#review-edit) · [Replacements](#review-draft) · [Skip or reset](#review-reset)

**Order** · [Place an order](#review-order) · [Edit an order](#review-change) · [Cancel an order](#review-cancel) · [Order problems](#review-problems)

**Remember** · [Tastes and goals](#review-goals) · [Edit Feedr profile](#review-profile) · [Effects on lunch](#review-effects)

<a id="review-example"></a>

## The example menu

It’s Friday 18 December 2026. Our fictional vendor, Example Kitchen, delivers to the London office at 12:30. Monday is 21 December. Each scenario starts fresh. Unless specified, you have **£18 daily credit**, a **50 g protein goal** for lunch, no restrictions, and no orders.

### Food, drinks, allergens, and dietary labels

| Item         | Price | Allergens | Dietary labels               | kcal | Protein | Carbs | Fat  |
| ------------ | ----- | --------- | ---------------------------- | ---- | ------- | ----- | ---- |
| Chicken bowl | £13   | Soybeans  | None                         | 410  | 30 g    | 32 g  | 18 g |
| Lentil salad | £11   | None      | Halal, Vegan, and Vegetarian | 500  | 40 g    | 58 g  | 12 g |
| Orange slaw  | £3    | Mustard   | None                         | 100  | 2 g     | 14 g  | 4 g  |
| Peas         | £2    | None      | Halal, Vegan, and Vegetarian | 80   | 6 g     | 14 g  | 0 g  |
| Chilli dip   | £0.50 | None      | None                         | 20   | 0 g     | 5 g   | 0 g  |
| Orange juice | £2    | None      | None                         | 88   | 1 g     | 21 g  | 0 g  |
| Water        | £1    | None      | Halal, Vegan, and Vegetarian | 0    | 0 g     | 0 g   | 0 g  |

The bowl and salad are mains. Orange slaw and Peas are sides. The slaw dressing contains orange juice. Chilli dip is a condiment.

### Bases and extras for the Chicken bowl

The £13 price includes one base. Choose Rice or Greens. Extra chicken and Cheese are optional. The bowl’s nutrition figures exclude the base and extras.

| Choice        | Extra cost | Allergens | Dietary labels | kcal | Protein | Carbs | Fat  |
| ------------- | ---------- | --------- | -------------- | ---- | ------- | ----- | ---- |
| Rice          | £0         | Sesame    | None           | ~176 | ~4 g    | ~40 g | ~0 g |
| Greens        | £0         | None      | None           | ~40  | ~2 g    | ~8 g  | ~0 g |
| Extra chicken | £2         | None      | None           | ~100 | ~16 g   | ~0 g  | ~4 g |
| Cheese        | £1         | Milk      | None           | ~56  | ~5 g    | ~0 g  | ~4 g |

**None** under Allergens means the vendor declared no allergens. If the vendor omitted allergen information, fuelr would show **Unknown**.

Figures are per serving. **~** marks a fuelr estimate. Other figures come from Feedr.

[Back to stories](#review-stories)

<a id="review-start"></a>

## Finding a lunch in Slack or the terminal

<a id="case-01"></a>

### 01 · See your lunches after signing in

Open a direct message with fuelr in Slack or run `fuelr` in the terminal. **Connect Feedr** opens a separate sign-in screen. fuelr never asks for your password in Slack. If sign-in fails, fuelr explains why and offers **Try again**.

After signing in, you see your name, company, and office. fuelr reads the office menus and your orders from Feedr. **Lunch plan** shows what fuelr proposes, what you’ve already ordered on Feedr, and which days still need a menu. Suppose you already ordered a salad for Tuesday.

| Delivery date | Status           | What you see in Lunch plan                    |
| ------------- | ---------------- | --------------------------------------------- |
| Mon 21 Dec    | Draft order      | Chicken bowl with Rice and Extra chicken, £15 |
| Tue 22 Dec    | Ordered on Feedr | Lentil salad, £11                             |
| Wed 23 Dec    | Waiting for menu | Feedr hasn’t published Wednesday’s menu yet.  |

You can set your usual office days and nutrition goals now or later. **Help** lists the actions available on the screen you’re using.

### 02 · Change Monday’s base in Slack and see the change in the terminal

In Slack, select **Mon 21 Dec** in **Lunch plan**, then **Edit draft order**. Under **Chicken bowl**, change **Base** from Rice to Greens. Choose **Save draft order**.

Open the terminal with the same Feedr account. Monday’s draft order now shows Chicken bowl with Greens and Extra chicken, still £15. fuelr hasn’t sent Monday’s order to Feedr. In both Slack and the terminal, you can edit the draft order, read the menu, or review the exact order before sending it to Feedr.

### 03 · Tell fuelr which Monday and which item you mean

In a new message, “Add Water” prompts “Which date?” If you say “Monday” and Feedr lists two Mondays, fuelr asks “Mon 21 Dec or Mon 28 Dec?” Neither draft order changes until you choose.

Choosing **Edit draft order** for 21 December opens a reply box or terminal prompt labelled **Editing Mon 21 Dec**. “Add Water” in that prompt adds one Water to Monday’s draft order for £1. **Done** ends the edit. fuelr never infers a date from the last lunch you viewed.

If you type “Add orange” in Monday’s editor, fuelr asks “Orange juice or Orange slaw?” before adding anything.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-account"></a>

## Delivery times, accounts, and privacy

<a id="case-04"></a>

### 04 · Choose food for one lunch each day

“Today” and “tomorrow” use the office’s local date. If it’s Sunday where you are and Monday in London, asking about today’s lunch opens **Mon 21 Dec · London office**.

Monday has one menu. You pick the £15 bowl with Rice and Extra chicken from Example Kitchen and £1 Water from another vendor. If Feedr allows both in the 12:30 delivery, you see one £16 lunch with both vendors listed. You don’t have to choose a time.

What if the bowl comes at 12:30 and Water is only available at 13:00? If fuelr can confirm that Feedr allows both, you see both times before ordering. Otherwise, fuelr keeps your bowl, explains why it couldn’t add Water, and offers drinks available at 12:30.

### 05 · Reconnect, switch accounts, or disconnect

Open fuelr again on Monday. If Feedr still recognises you, **Lunch plan** opens. Otherwise choose **Reconnect Feedr** to sign in again.

Suppose you review Monday’s £15 lunch, then switch accounts before pressing **Place order**. fuelr disables the **Place order** button in the first account’s review. Open **Lunch plan** again to see draft orders, orders on Feedr, and settings for the new account.

Choosing **Disconnect Feedr** turns off **Prepare draft orders daily** for the disconnected account. fuelr stops all notifications for that account and discards any notifications it hasn’t sent. Existing orders stay on Feedr.

### 06 · Choose food when fuelr can’t interpret messages

Normally, “Make Monday lighter” prompts “Fewer calories or fewer items?” If the language service is unavailable, fuelr says “I can’t interpret messages or estimate new nutrition figures right now.”

You can still use **Full menu** and **Edit draft order**. Suppose you avoid orange juice in food. If fuelr can’t check the slaw dressing against that preference, it leaves the slaw out of Monday’s draft order and explains why.

### What information stays private?

In a shared Slack channel, fuelr replies with a link to a private conversation. It never posts lunch or profile details in the channel.

**Privacy** describes what fuelr stores and sends. fuelr doesn’t send the language service your saved Feedr allergies or dietary preferences. The service may receive details you type into a message. You can change either list in **Feedr profile** without typing a message.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-week"></a>

## Planning lunches for your office days

<a id="case-07"></a>

### 07 · Take Tuesdays off your office schedule

Initially, fuelr prepares draft orders for every day Feedr offers lunch. In **Office days**, select Monday, Tuesday, and Wednesday. For an extra day in the office, select Thursday and choose **Plan this day**.

Remove Tuesday from **Office days**. fuelr removes Tuesday’s draft orders from **Review all new orders** and stops preparing new ones for Tuesdays. For any Tuesday lunches already ordered, fuelr asks about each affected date.

“You’ve ordered a Lentil salad for Tue 22 Dec, £11. Keep or cancel this order?”

The same message offers **Keep order** and **Confirm cancellation**. Only **Confirm cancellation** asks Feedr to cancel the salad. Closing the question keeps it. If Feedr no longer allows cancellation, fuelr tells you the salad stays ordered.

<a id="case-08"></a>

### 08 · Set the time fuelr prepares draft orders

Turn on **Prepare draft orders daily** and choose **09:00 London time**. At 09:00, fuelr starts reading upcoming menus and orders from Feedr. For each office day when Feedr accepts orders and you haven’t already ordered or skipped lunch, fuelr prepares a draft order. It keeps the food you chose if it’s still available and looks for a better match to your goals for the rest. It never orders automatically.

If you change the start time to 08:30 and the change fails, fuelr reports the actual schedule. For example, “I couldn’t save 08:30. I’ll still prepare draft orders at 09:00.”

Turning off **Prepare draft orders daily** stops the scheduled preparation. If you sign in, open **Lunch plan**, or choose **Prepare draft orders now**, fuelr still prepares draft orders using the latest Feedr menus.

<a id="case-09"></a>

### 09 · Get one notification for all new or changed lunches

{==Choose a Slack direct message or a computer notification==}{>>Does it have to be one or the other? If using the CLI, the user may want a computer notification. If using Slack, a Slack one. If using both, perhaps they want both?<<}. Suppose ordering opens for Monday and Tuesday overnight. fuelr starts preparing draft orders at 09:00 and finishes at 09:02. At 09:02, you get one message.

“Two draft orders are ready to review. Mon 21 Dec · Chicken bowl · £15. Tue 22 Dec · Chicken bowl · £15.”

The message also lists any replacements and explains what changed. If you start preparing draft orders yourself, you see the summary where you asked, without a separate alert.

If nothing changes tomorrow, fuelr stays quiet. If delivery of the message fails, fuelr tries again unless you’ve read the new draft orders in **Lunch plan**. Reading or missing the message never places an order.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-missing"></a>

## Why a draft order is missing

### 10 · Find out whether you can still order Wednesday’s lunch

A **published menu** means Feedr has released the menu for that date. **Open for ordering** means Feedr is accepting orders for a particular delivery right now. You can sometimes read a menu after ordering has ended.

Open **Wed 23 Dec** in **Lunch plan**. Here are six possible explanations for a missing draft order.

| What fuelr learns from Feedr                     | What fuelr tells you                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| No lunch service                                 | “Your office has no lunch delivery on Wednesday.”                                                  |
| Menu unpublished                                 | “Feedr hasn’t published Wednesday’s menu yet.”                                                     |
| Menu published without a delivery time           | “Feedr hasn’t listed a delivery time. I need a time to find the vendors and dishes for Wednesday.” |
| Delivery listed without dishes                   | “The 12:30 menu has no items yet.”                                                                 |
| Feedr isn’t accepting orders and gives no reason | “Feedr isn’t accepting orders for Wednesday’s 12:30 delivery right now.”                           |
| Ordering deadline passed                         | “Ordering for Wednesday’s 12:30 delivery has ended. You have no order on Feedr.”                   |

fuelr shows a deadline only if Feedr supplies one. If Wednesday’s menu becomes available and Feedr accepts orders, fuelr prepares Wednesday’s draft order at your scheduled time or when you next open **Lunch plan**, whichever comes first.

<a id="case-11"></a>

### 11 · Open Monday’s lunch when Feedr isn’t responding

At 09:00, fuelr prepared Monday’s £15 draft order. At 10:00, you open **Lunch plan**. Feedr returns Tuesday’s menu but doesn’t respond for Monday.

“I couldn’t reach Feedr for Monday. You’re seeing the 09:00 draft order. I can’t tell whether the menu, prices, your credit, or your orders have changed since 09:00. I haven’t sent an order or cancellation request.”

You can read the earlier draft order. **Try again** asks Feedr for Monday’s menu, stock, credit, order status, and cancellation options. Until fuelr can verify those details, it won’t place or cancel an order for Monday. Meanwhile, fuelr can prepare Tuesday’s draft order from Tuesday’s menu.

If the connection failed after fuelr sent an order, fuelr first tries to find out whether Feedr accepted the order. See scenario 46.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-picks"></a>

## How fuelr chooses a draft order

### 12 · Ask why Monday’s draft order includes Extra chicken

You have £18 of credit and a goal of 50 g of protein. Ask “Why spend £2 on Extra chicken?”

| Lunch                                    | Price | Protein | Difference from 50 g |
| ---------------------------------------- | ----- | ------- | -------------------- |
| Chicken bowl with Rice                   | £13   | ~34 g   | About 16 g short     |
| Chicken bowl with Rice and Extra chicken | £15   | ~50 g   | On target            |
| Lentil salad, Peas, and Orange juice     | £15   | 47 g    | 3 g short            |

fuelr compares complete lunches that fit your credit and restrictions. Each includes one main and its required choices. fuelr considers optional extras, up to one side, and up to one drink together. It stops when no addition improves the fit.

Ties favour fewer additions, then lower cost, then menu order. You can request extra portions or condiments yourself.

### 13 · Start without a nutrition goal

fuelr chooses the first suitable main with the cheapest required choices. Both bases are free, so fuelr picks Rice, the first base listed. Monday’s draft order is a Chicken bowl with Rice for £13.

### 14 · See what the remaining £3 could buy

Choose **£3 left · What fits?** on Monday’s £15 Chicken bowl with Rice and Extra chicken. Water costs £1 more and keeps protein at ~50 g. Orange slaw costs £3 more and raises protein to ~52 g. Close the list to keep the £15 draft order.

### 15 · Ask fuelr to spend the rest of Monday’s credit

Say “Use the rest of Monday’s credit.” fuelr keeps the £15 bowl with Rice and Extra chicken and uses as much of the remaining £3 as possible. Orange slaw costs £3. Peas and Water together also cost £3. Slaw brings lunch to ~52 g of protein, closer to 50 g than ~56 g with Peas and Water. fuelr adds slaw to Monday’s draft order for a total of £18. If nothing fits, fuelr shows the unused credit.

<a id="case-16"></a>

### 16 · See what you can get when credit is tight

You have £13. The salad and Peas cost £13 and give you 46 g of protein, closer to 50 g than the bowl with Rice at ~34 g. If both bases cost £1 extra, even the cheapest bowl costs £14. fuelr rules it out and still proposes the salad and Peas.

With £10, you see “The cheapest main is £11. Would you like Peas and Orange juice for £4?” This snack only appears in **Review all new orders** if you choose it. Say “Just Peas” for a £2 draft order. Scenario 31 shows what happens if a main becomes affordable.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-menu"></a>

## Reading the menu and the nutrition figures

### 17 · See all the choices for Monday’s Chicken bowl

Select **Mon 21 Dec**, then **Full menu**. You can browse even if you skipped Monday or already ordered. You see each vendor’s descriptions, prices, allergens, dietary labels, and nutrition figures. Every choice shows its extra cost, including **Extra chicken +£2**.

fuelr marks an unavailable salad **Sold out**. If you asked for no Cheese on Monday, fuelr marks the Cheese option **Excluded for Monday**. You can still choose the bowl without Cheese.

### 18 · Compare the bases before changing your draft order

Ask “Which base has fewer carbs?” fuelr answers “The Greens base has about 8 g of carbs. Rice has about 40 g. Either choice is included in the £13 price.” Your draft order stays the same.

If Monday’s draft order is the bowl with Rice and Extra chicken, say “Use Greens instead of Rice.” The bowl with Greens and Extra chicken still costs £15 and has about 40 g of carbs in total.

### 19 · See where the numbers come from

Open Monday’s draft order. Feedr supplied the figures for the bowl. fuelr estimated the figures for Rice and Extra chicken. The **~** marks each estimate and every total that includes an estimate.

| Monday’s draft order | Price | kcal | Protein | Carbs | Fat   |
| -------------------- | ----- | ---- | ------- | ----- | ----- |
| Chicken bowl         | £13   | 410  | 30 g    | 32 g  | 18 g  |
| Rice                 | £0    | ~176 | ~4 g    | ~40 g | ~0 g  |
| Extra chicken        | £2    | ~100 | ~16 g   | ~0 g  | ~4 g  |
| Total                | £15   | ~686 | ~50 g   | ~72 g | ~22 g |

### 20 · See the figures for two drinks

Choose two Orange juices. Both drinks together cost £4 and provide 176 kcal, 2 g of protein, 42 g of carbs, and 0 g of fat. fuelr uses the vendor’s latest figures, including zeroes. On narrow screens, the figures appear under the drink name.

<a id="case-21"></a>

### 21 · Tell an estimate from a missing total

In scenario 19, the vendor’s 30 g of protein excludes Rice, so the total is ~50 g. If the 30 g included Rice, the total would be ~46 g. If fuelr can’t tell whether to count Rice, it shows **Protein total unavailable**. The price is still £15.

A vendor can remove the bowl from the menu while Feedr still lists your order. fuelr uses any figures it has for that bowl. A figure is unavailable only if fuelr can’t calculate or estimate it.

For a protein goal, fuelr prefers lunches with known or estimated protein. If none have figures, it explains why it chose the first suitable main.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-edit"></a>

## Editing a draft order for one day

### 22 · Replace the main and keep the drink

Monday’s £16 draft order includes a Chicken bowl with Rice and Extra chicken, plus Water. “Swap the bowl for Lentil salad” removes the bowl, base, and extras. The new draft order is salad and Water for £12. If the salad has sold out, fuelr explains why the £16 draft order hasn’t changed. Editing a draft order never sends the order to Feedr.

### 23 · Choose one base and change the extras

Start with the £15 Chicken bowl with Rice and Extra chicken. “Greens instead of Rice” changes only the base. “No extras” then removes Extra chicken, leaving the bowl with Greens for £13.

Request both bases and fuelr asks “The bowl comes with one base. Rice or Greens?” The current base stays selected until you answer. You can omit a base only if the vendor makes it optional.

### 24 · Build a draft order from mains, sides, drinks, or any combination

In **Editing Mon 21 Dec**, each request below replaces the whole draft order.

| Your request                     | New draft order                                   | Total  |
| -------------------------------- | ------------------------------------------------- | ------ |
| “Just a side of Peas.”           | One portion of Peas                               | £2     |
| “Only Water.”                    | One Water                                         | £1     |
| “Only the salad.”                | One Lentil salad                                  | £11    |
| “Salad, both drinks, and dip.”   | Lentil salad, Orange juice, Water, and Chilli dip | £14.50 |
| “Both mains.” (£24 credit today) | Chicken bowl with Rice, plus Lentil salad         | £24    |

With one Water in the draft order, “Two Waters” means two in total. “One more Water” then raises the quantity to three. “Remove one” brings the quantity back to two.

### 25 · Ask for more than the credit or stock allows

Ask for two Orange juices with the Chicken bowl, Rice, and Extra chicken. fuelr asks “That would cost £19. Remove Extra chicken to add both juices for £17?” Accept to revise the draft order or decline to keep the £15 lunch.

If Feedr lists only one juice left in stock, fuelr asks “Add one for £2?” Your draft order includes no juice unless you agree. The same rule applies to mains and sides. If Feedr gives no stock count, fuelr explains that the requested quantity is unconfirmed.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-draft"></a>

## Keeping or replacing food in a draft order

### 26 · Decide whether to change drinks to afford Cheese

Your draft order is a Chicken bowl with Rice, Orange slaw, and Orange juice for £18. Ask for Cheese. fuelr explains “Cheese costs £1 extra. Replace the £2 Orange juice with £1 Water to keep the total at £18?”

If you agree, Monday’s £18 draft order now includes the bowl with Rice and Cheese, slaw, and Water. Decline to keep the original £18 lunch. If the price changes while you decide, fuelr shows the new total and asks again.

### 27 · Keep chicken out of Monday’s lunch

Say “No chicken on Monday.” fuelr excludes the Chicken bowl and Extra chicken. Monday’s draft order becomes Lentil salad, Peas, and Orange juice for £15. If the salad sells out, you see “No main meets your request.” Chicken stays excluded until you change the request.

If you’d said “I’d like the salad” without excluding chicken, fuelr could still propose the bowl when the salad sold out.

<a id="case-28"></a>

### 28 · Get a better lunch when the menu changes

fuelr picked Lentil salad and Peas. You chose Water. That’s £14 for 46 g of protein. Suppose the bowl returns to the menu or drops from £17 to £13. Either way, you get one message.

“I kept your Water and replaced the salad and Peas with a Chicken bowl with Rice and Extra chicken. Monday’s draft order now costs £16 and meets your 50 g protein goal.”

While your draft is still available, fuelr changes its picks only for a better match to your goals. If you chose the salad, it stays. A £1 drop for the same food lowers the total without an alert. **Pick again** compares the menu on request.

### 29 · Replace a main that fuelr picked

Monday’s draft order is the Chicken bowl with Rice and Extra chicken. When the bowl sells out, fuelr compares complete lunches again and sends a notification.

“Monday’s Chicken bowl sold out. Your new draft order is Lentil salad, Peas, and Orange juice. The total is £15 for 47 g of protein. Nothing has been ordered on Feedr.”

<a id="case-30"></a>

### 30 · Find out when a choice you made is unavailable

You chose Rice for Monday’s Chicken bowl with Extra chicken, £15 in total. Rice sells out. fuelr sends one notification covering both changes.

“Rice sold out. I replaced Rice with Greens and added Orange slaw to reach your 50 g protein goal. The bowl still includes Extra chicken. Monday’s new total is £18.”

If you said “Only a Chicken bowl with Rice will do,” fuelr tells you it can’t prepare a draft order until Rice returns or you change your request.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-reset"></a>

## Skipping a lunch or starting again

<a id="case-31"></a>

### 31 · Choose a snack or wait for a main

The bowl sells out and the salad rises to £19. fuelr removes the old draft order and tells you why.

“No main fits Monday’s £18 credit. Would you like Peas and Orange juice for £4?” Until you choose a snack, Monday stays out of **Review all new orders**. If no side fits either, fuelr shows what’s available and waits for a main.

Suppose the salad returns to £11 before you order.

- **No reply.** fuelr tells you it has prepared a £15 draft order with salad, Peas, and Orange juice.
- **You chose a snack.** fuelr keeps your draft order and asks once whether to add the salad. If you chose Peas and Water, adding the salad would raise Monday’s total from £3 to £14.
- **“Only Peas and Water.”** fuelr keeps your £3 draft order and sends no alert about mains.

If you’ve already ordered, {==a returning main doesn’t change your order or trigger an alert==}{>>Do you think it should trigger an alert, just in case a user wants to change their order now that the main is back? If the answer is yet, I think the alert should only happen if ordering is still open for this day.<<}.

<a id="case-32"></a>

### 32 · Undo an edit, choose a different lunch, or clear Monday’s rules

Open **My preferences → Mon 21 Dec**. You see your usual 50 g protein goal and two rules for Monday only, “Minimise carbs first” and “No drinks”. Your last edit switched Rice to Greens in the £15 bowl with Extra chicken.

| What you choose    | What happens to Monday’s draft order                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| **Undo last edit** | fuelr restores Rice. If Rice has sold out, fuelr keeps Greens and explains why.                                                  |
| **Pick again**     | fuelr keeps Monday’s goal and excludes drinks when choosing again. The £15 bowl with Greens and Extra chicken still fits best.   |
| **Reset Monday**   | fuelr clears Monday’s choices and rules. Your usual 50 g protein goal gives you a Chicken bowl with Rice and Extra chicken, £15. |

After **Reset Monday**, fuelr shows “Monday reset” and the new draft order. None of these actions changes your usual settings or any order on Feedr.

<a id="case-33"></a>

### 33 · Skip one Monday without changing your usual office days

Say “No lunch on Monday 21 December.” If you haven’t ordered, fuelr marks 21 December **Skipped**, removes the draft order from **Review all new orders**, and stops draft order notifications for that date. Future Mondays stay on your office schedule.

If you change your mind, choose **Plan this day**. fuelr restores your choices where available and explains any replacements.

If you’ve ordered, fuelr lists the food and cost. Choose **Keep order** or **Confirm cancellation**. Monday stays **Ordered on Feedr** until Feedr confirms the cancellation.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-order"></a>

## Sending an order to Feedr

<a id="case-34"></a>

### 34 · Review one lunch before placing the order

“Order Monday’s lunch” opens this review.

**Mon 21 Dec 2026 · London office · 12:30 · Example Kitchen**

| Food to order    | Quantity | Cost     |
| ---------------- | -------- | -------- |
| Chicken bowl     | 1        | £13      |
| Rice as the base | 1        | Included |
| Extra chicken    | 1        | £2       |
| Total            |          | £15      |

**£15 of credit used · £3 of credit left · £0 to pay yourself**

**Place order** sends the order. Closing the review or saying “yes” elsewhere sends nothing. Once Feedr confirms your order, you see the food and actual cost.

With £14 credit, fuelr won’t order. You’re £1 short. Choose **Open Feedr** to order and pay there if your account allows it.

If Feedr reports a personal charge after placing the order, fuelr shows the amount and offers **Contact Feedr**. Don’t order the lunch again.

### 35 · Order Monday and Tuesday together

Select dates or choose **Review all new orders**. You see the food, delivery details, and cost for each date once. If Wednesday has no menu, fuelr explains why and offers **Place orders for Mon 21 and Tue 22 Dec**. This action can’t change or cancel existing orders. If no draft orders are ready, there’s no **Place order** button.

### 36 · Review a new price

While you review Monday’s £15 bowl, the vendor adds a £1 charge for Rice. fuelr says “Monday now costs £16. Review the new price.” Even a price drop needs your agreement. If the total exceeds your credit, fuelr looks for a new lunch. fuelr won’t order unless it can verify you owe £0.

<a id="case-37"></a>

### 37 · Review a new choice before ordering

fuelr rechecks your account, orders, credit, restrictions, and menu. Suppose the £13 bowl with Rice now requires an extra. fuelr proposes Extra chicken. You review the £15 draft before ordering.

If the vendor changes the product but keeps the name Rice, fuelr asks again. Moving Rice down the menu changes nothing. If food sells out, fuelr looks for a replacement. If the delivery time disappears or ordering closes, fuelr can’t order that lunch. Other dates you confirmed can proceed.

<a id="case-38"></a>

### 38 · Place the order after an edit

Review the £15 bowl in Slack and add Water in the terminal. **Place order** in the old Slack message opens the £16 review. Only **Place order** in that review sends the order. Try again and you see **Waiting for Feedr** or **Ordered on Feedr**. fuelr orders once.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-change"></a>

## Changing or cancelling food already ordered

### 39 · Add a drink to an order you placed on the website

Order just Peas on Feedr’s website. fuelr shows **Ordered on Feedr · Peas · £2**. You can browse the menu without answering any questions about the Peas.

Ask to add Water. The review shows Peas already ordered for £2, one Water to add for £1, and a new total of £3. Choose **Add Water for £1** to order only Water. The Peas stay ordered.

<a id="case-40"></a>

### 40 · Order something on Feedr while a review is open

You ordered Tuesday’s £11 salad. In Slack, fuelr asks “Add Peas for £2? New total £13.” Before answering, you order Water on Feedr’s website. Return to Slack and press **Add Peas for £2**. fuelr shows the new total before ordering any Peas.

| Tuesday’s order                                   | Credit   |
| ------------------------------------------------- | -------- |
| Already ordered on Feedr · Lentil salad and Water | £12 used |
| Add Peas                                          | £2 extra |
| New total if you add Peas                         | £14      |

Choose **Add Peas for £2** in the new review or **Discard change**. The salad and Water stay ordered either way. If you ordered Peas online instead, fuelr shows the Peas as ordered and won’t order them again.

### 41 · Reduce two Waters to one

With one Water ordered, “Make that two Waters” proposes adding one Water for £1. After Feedr accepts the extra Water, ask to remove one.

If the Waters were ordered separately, the review shows one cancellation, leaving one Water at £1. If Feedr grouped both Waters, you see **Cancel both Waters and order one**. fuelr warns that you could lose both if the new order fails.

<a id="case-42"></a>

### 42 · Change an ordered bowl from Rice to Greens

You’ve ordered a £15 Chicken bowl with Rice and Extra chicken. Ask for Greens instead. fuelr checks whether Feedr allows cancellation and whether the new bowl is available, meets your restrictions, and fits your credit after cancellation.

“Both bowls cost £15 and include Extra chicken. I need to cancel the bowl with Rice to free up enough credit. I can’t reserve the bowl with Greens. If it sells out in between, you could lose your main.”

Choose **Keep order** or **Cancel and replace**. If you choose to replace it, fuelr checks again immediately before cancelling. If any check fails, it keeps your bowl. Otherwise, fuelr waits for Feedr to confirm the cancellation before ordering the new bowl. See scenario 48.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-cancel"></a>

## Cancelling lunch and seeing what remains ordered

<a id="case-43"></a>

### 43 · Cancel the whole lunch or just one item

You ordered a Lentil salad for £11 through fuelr and Water for £1 on the Feedr website. **Cancel Monday’s order** lists both items and the £12 total. Choose **Keep order** or **Confirm cancellation**. Closing the question or emptying a draft order cancels nothing.

fuelr checks both items first. If the salad can’t be cancelled, fuelr keeps both and asks whether to cancel just the £1 Water.

Suppose both items can be cancelled when you confirm. Feedr cancels the Water but then refuses to cancel the salad. You see “Water cancelled. Your £11 salad is still ordered.” fuelr stops at the first refusal or missing reply and shows the result for each item.

<a id="case-44"></a>

### 44 · Cancel on Feedr’s website while fuelr has a proposed change

Feedr shows a Lentil salad and Water ordered for Monday, £12 in total. You’ve asked fuelr to add Peas for £2 but haven’t agreed to the £14 total yet. Now cancel the Water on Feedr’s website.

Go back to the £14 review in Slack and press **Add Peas for £2**. fuelr shows the salad still ordered for £11 and asks “Add Peas for £2? New total £13.” Only agreeing to the £13 total orders Peas. Water stays off the order.

Cancel the whole order on the website and fuelr shows **Cancelled on Feedr**. Earlier reviews can’t restore that order. Choose **Plan this day** if you want a fresh draft order. Any later website order appears in **Lunch plan**, even if you previously skipped Monday.

<a id="case-45"></a>

### 45 · Find out whether a sold-out bowl is still coming

Open Monday’s order in **Lunch plan** after the last Chicken bowl sells out.

| What happened                             | What you see in fuelr                                                                                                                                      |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The bowl sold out before you could order. | “Feedr didn’t accept Monday’s order.” You can review a new draft order with salad.                                                                         |
| You ordered before the bowl sold out.     | “Your £15 bowl with Rice and Extra chicken is still ordered. It’s sold out. If you cancel, you may not get it back.” Adding Water leaves the bowl ordered. |

A vendor might later be unable to supply the bowl. If Feedr changes your order, fuelr sends a notification. For example, “Feedr now lists Lentil salad instead of your Chicken bowl for Monday.”

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-problems"></a>

## Finding out whether an order went through

<a id="case-46"></a>

### 46 · Lose the connection after pressing Place order

The terminal closes just after you send Monday’s order. Reopen fuelr and you see “I’m finding out whether Feedr placed Monday’s order. Don’t order again.”

fuelr asks Feedr for the result and reads Monday’s orders. If Feedr rejects the request or reports **error** for that order, you can review a fresh draft order. A lost reply, a delay, or an empty order list doesn’t mean the order failed. You can browse, but fuelr won’t send another order for Monday until it knows the result.

### 47 · Receive only part of the receipt

If Feedr accepts your bowl and Water without reporting the price, you see **Ordered on Feedr · Waiting for the final amount**. If Feedr confirms only the bowl, you see both items listed.

| Item         | What fuelr knows                                                  |
| ------------ | ----------------------------------------------------------------- |
| Chicken bowl | Feedr accepted the bowl.                                          |
| Water        | fuelr is still waiting to learn whether Feedr accepted the Water. |

fuelr won’t resend either item automatically. If the result stays unclear, **Contact Feedr** opens a message with the order details for you to review before sending.

<a id="case-48"></a>

### 48 · Find out what remains after a failed replacement

You want to swap your £15 bowl for an £11 salad and keep your £1 Water. Choose **Cancel and replace**.

- **Before cancellation.** fuelr checks the salad again. If it’s sold out, fuelr cancels nothing. If Feedr refuses to cancel the bowl, the bowl and Water also stay ordered for £16.
- **No reply to the cancellation.** fuelr waits to find out whether Feedr cancelled the bowl. It won’t order the salad while the result is unclear.
- **After cancellation.** The salad sells out before Feedr accepts the new order. “Feedr cancelled the bowl. The salad sold out. Only Water is still ordered, £1.” You can review another lunch if ordering is still open.

### 49 · Confirm two dates and get different results

You chose **Place orders for Mon 21 and Tue 22 Dec**. Feedr accepted Monday’s lunch but refused Tuesday’s because the deadline passed. In **Lunch plan**, you see **Monday · Ordered on Feedr** and **Tuesday · Ordering ended · No order placed**.

If the connection failed before fuelr sent Tuesday’s request, you see **Tuesday · Order not sent** instead. Reconnect to review Tuesday alone. Monday’s order stays on Feedr.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-goals"></a>

## Choosing tastes and nutrition goals

<a id="case-50"></a>

### 50 · Tell fuelr what to avoid in future draft orders

Open **My preferences**. Choose **Usual settings** to change or clear preferences for every lunch. Choose **Mon 21 Dec** to see or edit Monday’s exceptions alongside your usual settings.

| What you say                                 | What fuelr excludes                                               |
| -------------------------------------------- | ----------------------------------------------------------------- |
| “I don’t drink orange juice.”                | Only the drink. Orange slaw is still allowed.                     |
| “Avoid orange juice in all food and drinks.” | Both the drink and the slaw, because the dressing contains juice. |

Choose **Save in fuelr** to revise your draft orders. Your Feedr profile and orders stay unchanged.

### 51 · Make an exception to a taste preference for one day

You normally avoid Cheese. “Cheese is fine on Monday” allows Cheese that day. “Add Cheese on Monday” adds Cheese for £1. A Milk allergy on Feedr blocks both requests because the vendor lists milk in Cheese.

<a id="case-52"></a>

### 52 · Save a target or a priority for every lunch

Under {==**Usual settings**==}{>>"Usual settings" is a bit of a strange, name, can we change "usual" to a word that's more indicative of what these settings actually are?<<}, say “Aim for 150 g of protein a day.” fuelr asks “Use 50 g for lunch?” Adjust the amount before saving.

Or say “Maximise protein, then minimise carbs.” Choose **Save in fuelr**. For each lunch, fuelr looks for the most protein and breaks ties with fewer carbs. The £18 bowl with Rice, Extra chicken, Cheese, and Peas gives you ~61 g of protein.

You can add, reorder, or remove goals for calories, protein, carbs, and fat. fuelr can’t track fibre or guarantee a strict calorie limit.

### 53 · Put one goal first

Say “Minimise carbs on Monday.” fuelr looks for the lunch with the fewest carbs. If two meals have the same carbs, fuelr uses your 50 g protein goal to decide. The bowl with Greens and Extra chicken has ~40 g of carbs with or without Cheese. Without Cheese, ~48 g of protein is closer to 50 g than ~53 g with Cheese. If goals have equal priority, fuelr asks which matters more.

### 54 · Change the target for Monday only

Lower Monday’s target from 50 g to 40 g. fuelr explains “I switched Monday’s draft order to Lentil salad, £11, to match your 40 g target.” If you chose the bowl yourself and left the rest to fuelr, you get the bowl with Rice and Peas for ~40 g at £15. **Use my usual goals** removes Monday’s goal changes.

### 55 · Ask for a one-day change and a lasting preference together

Monday’s draft order includes Water. “No drinks on Monday and stop choosing chicken for me” removes Water. fuelr asks “Avoid chicken in future draft orders?” Decline and Monday’s draft order still excludes drinks. Agree and fuelr excludes chicken from Monday’s draft order and future draft orders.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)

<a id="review-profile"></a>

## Changing allergies and dietary preferences on Feedr

### 56 · Select several settings without saving anything yet

Open **Feedr profile** in the terminal or a private Slack conversation. Choose **Edit** to see all allergies and dietary preferences, with your selections marked. You don’t need a lunch menu.

Tick several boxes in Slack or use the arrow keys and Space in the terminal. Alternatively, say “I’m allergic to sesame.” fuelr opens the editor with Sesame selected. You can still make other changes before saving.

If you say “nuts,” fuelr asks “Peanuts, tree nuts, or both?” If Feedr doesn’t offer a setting you requested, fuelr explains which part it couldn’t apply. Nothing is saved while you’re deciding.

### 57 · Decide exactly what to save on Feedr

Your Feedr account currently lists no allergies and one dietary preference, Halal. Select Sesame and clear Halal. Choose **Review changes**.

| Feedr profile       | Saved on Feedr now | After saving |
| ------------------- | ------------------ | ------------ |
| Allergies           | None               | Sesame       |
| Dietary preferences | Halal              | None         |

“Add Sesame to your allergies and remove Halal from your dietary preferences on Feedr? This won’t change any orders you’ve placed.”

Choose **Save changes on Feedr** to request both changes or **Discard changes** to keep the current settings. If your Feedr profile changed online during the review, fuelr shows the latest settings for a fresh review. If Feedr already has the requested settings, fuelr sends nothing.

### 58 · Find out which changes Feedr actually saved

You ask fuelr to add Sesame and remove Halal. After you save, fuelr reads your allergies and dietary preferences from Feedr again, even if Feedr’s first reply was lost.

- **Both changes saved.** “Your allergy list now includes Sesame. You have no dietary preferences on Feedr.”
- **One change saved.** “Feedr added Sesame. Halal is still selected.” You can review removing Halal again on its own.
- **Result unknown.** “I can’t read your Feedr profile right now. I’ll try reading it again before letting you place another order.”

fuelr never repeats the save request automatically.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-effects"></a>

## How a Feedr profile change affects lunch

### 59 · See which draft orders changed

fuelr has proposed the £15 Chicken bowl with Rice and Extra chicken for Monday, Tuesday, and Wednesday. Make these changes in order.

| Change on Feedr        | Draft orders reviewed | Draft orders changed | What you see                                                                     |
| ---------------------- | --------------------- | -------------------- | -------------------------------------------------------------------------------- |
| Add Halal              | 3                     | 3                    | Each lunch becomes Lentil salad and Peas for £13. Both items are labelled Halal. |
| Remove Halal           | 3                     | 3                    | fuelr restores the £15 bowl with Rice and Extra chicken for all three days.      |
| Add Milk as an allergy | 3                     | 0                    | The vendor lists milk only in Cheese. None of the bowls includes Cheese.         |

Adding or removing a restriction triggers a review of every draft order and proposed change, including when you edit your profile on Feedr. fuelr keeps choices that still fit and leaves skipped days alone.

### 60 · See why a dish or option is excluded

A Sesame allergy rules out Rice. fuelr proposes the bowl with Greens, Extra chicken, and slaw for £18. If the vendor omits allergen information for Greens, fuelr can’t use either base and excludes the bowl.

Neither main is labelled Kosher. Remove Kosher and fuelr prepares draft orders again for days that had no suitable lunch. All items and options must meet every Feedr restriction.

### 61 · Check an existing order against a new allergy

Add Sesame after ordering a Chicken bowl with Rice. fuelr warns “The vendor lists sesame in the Rice you ordered for Monday. Your order on Feedr hasn’t changed.” A proposed change to Greens doesn’t hide the warning about Rice.

Open Monday’s order to review a change or contact Feedr. fuelr warns you about website orders and orders you can’t edit. If you remove one restriction, fuelr still checks orders against your remaining restrictions.

### 62 · Know what was saved if a menu won’t load

“Feedr saved your Sesame allergy. I couldn’t check Tuesday’s order for sesame because the menu didn’t load.” fuelr still reviews Monday’s lunch. It retries reading Tuesday’s menu and blocks new Tuesday orders until it can check the food against your restrictions. It won’t repeat the profile change.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-changes"></a>

## What changed in Review 04

You can comment here and stop after the five decisions. Each number opens the full example.

### Five decisions to review

**One lunch per day** · [04](#case-04)

Pick food from Monday’s menu without choosing a time first. You see one total and each vendor’s delivery time. If Feedr can’t combine the bowl and Water, fuelr keeps the bowl and offers another drink.

**A snack when no main fits** · [16](#case-16) · [31](#case-31)

fuelr suggests Peas and Orange juice for £4. To avoid counting a snack as lunch, **Review all new orders** includes it only if you choose it. When a main returns, fuelr prepares a full lunch if you waited, or offers to add the main once if you chose a snack. “Only Peas and Water” stops that alert.

**One message for new and improved drafts** · [08](#case-08) · [09](#case-09) · [28](#case-28) · [30](#case-30)

You chose Water. fuelr picked the salad. When the bowl becomes affordable and fits your goal better, fuelr keeps Water and switches to the bowl. One message covers all new drafts and explains each replacement that morning. A price drop for the same food changes the total without an alert.

**The order you approve** · [34](#case-34) · [37](#case-37) · [38](#case-38) · [40](#case-40) · [44](#case-44)

If the vendor now requires an extra, fuelr proposes Extra chicken and asks you to approve the new total. The old Slack button opens that review. If you’re £1 short, fuelr sends nothing and offers to open Feedr so you can decide whether to pay there.

**Keeping or cancelling an order** · [07](#case-07) · [33](#case-33) · [42](#case-42) · [43](#case-43) · [48](#case-48)

You can confirm cancellation in the message listing the food and cost. To swap the bowl for salad, you first see a warning. The salad could sell out after you cancel. If you agree, fuelr checks the salad again just before cancelling the bowl.

### Changes you can skip

- [32](#case-32) · [50](#case-50) · [52](#case-52) · See Monday’s rules before resetting. Save “Maximise protein, then minimise carbs” for every lunch.
- [01](#case-01) · [11](#case-11) · [21](#case-21) · Distinguish an order from a draft, a previous menu from a live one, and an estimate from a missing figure.
- [45](#case-45) · [46](#case-46) · See why your order can still include a sold-out bowl and why a lost reply leaves the order uncertain.

The menu and the other 37 scenarios are unchanged. [What we could verify about Feedr](#review-evidence)

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-evidence"></a>

## {==What we could verify about Feedr==}{>>Are you able to do some deep research on the internet to try and determine the answers to the remaining questions about Feedr we have yet to verify?<<}

These answers explain the examples in Review 04. You can skip this page when reviewing the five decisions.

### Can several vendors share one delivery time?

[Feedr’s example at Fresha](https://uk.feedr.co/en-gb-blog/a-lunch-with-sam-tugman-and-daniel-brazier-from-fresha) shows that two vendors can offer lunch on the same day. The menu fuelr reads groups vendors by delivery time. Our recorded lunches had one vendor and one time each.

We haven’t verified whether two vendors can share one time or whether one order can include several vendors or delivery times. Scenario 04 lets you choose food first and shows any limits before you order.

### Can I pay the extra £1 on Feedr?

[Feedr’s terms, section 1.4](https://feedr.co/en-gb/about/terms-and-conditions) describe paying the balance when an order exceeds your credit. Your employer’s settings can limit that option. In scenario 34, you can open Feedr to see whether you can pay. If Feedr has already charged you, placing the order again could buy a second lunch.

### Why might Feedr show a different lunch later?

Selling the last bowl changes what someone can buy. Your existing order can still include the bowl. If the vendor later can’t supply it, [Feedr’s terms, section 4.2](https://feedr.co/en-gb/about/terms-and-conditions) allow for a replacement or cancellation. Scenario 45 only reports a change if Feedr actually shows one on your order.

### How can fuelr tell an order failed?

Feedr can reject the request outright or report an error for that specific order. Both fuelr and Feedr’s website recognise the order status **error**. We haven’t seen that error in a live order. If the connection drops, the order might still go through. That’s why scenario 46 waits for a definite result.

### Why can’t fuelr buy the salad first?

In scenario 48, your £15 bowl and £1 Water leave £2 of your £18 credit. The salad costs £11. fuelr needs the credit from cancelling the bowl. Feedr takes a separate request for each cancellation and another for the new order. We found no way to reserve the salad during the swap.

That’s why fuelr explains the risk before you agree, checks the salad again just before cancelling the bowl, and tells you exactly what remains ordered if the swap fails.

[Back to stories](#review-stories) · [Example menu](#review-example) · [Back to changes](#review-changes)
