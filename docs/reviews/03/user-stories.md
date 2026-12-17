# Ordering lunch with fuelr

Proposed experience for Slack and the terminal · Review 03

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

### 01 · See your lunches after signing in

Open a direct message with fuelr in Slack or run `fuelr` in the terminal. **Connect Feedr** opens a separate sign-in screen. fuelr never asks for your password in Slack. If sign-in fails, fuelr explains why and offers **Try again**.

After signing in, you see your name, company, and office. fuelr reads the office menus and your orders from Feedr. **Lunch plan** shows what fuelr proposes, {==what Feedr has accepted==}{>>by "accepted", you mean what Feedr has already ordered?<<}, and which days still need a menu. Suppose you already ordered a salad for Tuesday.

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

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-account"></a>

## Delivery times, accounts, and privacy

### 04 · Identify the delivery date and time

“Today” and “tomorrow” use the office’s local date. If it’s Sunday where you are and Monday in London, asking about today’s lunch opens **Mon 21 Dec · London office**.

Feedr lists the vendors and dishes for each delivery time. With one delivery at 12:30, fuelr uses that menu automatically. Imagine an office with a second lunch sitting at 13:00. The bowl might be available at 12:30 and only the salad at 13:00.

{==If Feedr accepts orders for both deliveries, fuelr asks you to choose a time.==}{>>I am presuming that there is a 1-1 relationship between the vendor and the delivery time, is that correct? Or can may vendors share the same delivery time?<br><br>In any case, how much does the end user really care about the delivery time? Presumably, delivery times around lunch will be close to one another. I think the end user just wants to be able to pick what they want for lunch that day, and Feedr/fuelr should take care of figuring out which items are ordered from which vendors. From fuelr's perspective, I think there's only ever "one lunch" in a day, even if items in that lunch are split across multiple vendors. Does that make sense, is that good UX? Or is it not?<<} Choose 13:00 and fuelr prepares a draft order using only the 13:00 menu.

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

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-week"></a>

## Planning lunches for your office days

### 07 · Take Tuesdays off your office schedule

Initially, fuelr prepares draft orders for every day Feedr offers lunch. In **Office days**, select Monday, Tuesday, and Wednesday. For an extra day in the office, select Thursday and choose **Plan this day**.

Remove Tuesday from **Office days**. fuelr removes Tuesday’s draft orders from **Review all new orders** and stops preparing new ones for Tuesdays. For any Tuesday lunches already ordered, fuelr asks about each affected date.

“Your £11 Lentil salad is still ordered on Feedr for Tue 22 Dec. Would you like to keep the order or {==review a cancellation==}{>>nit: This is weird phrasing. We should just ask the user if they want to keep or cancel.<<}?”

Choose **Keep order** or {==**Review cancellation**==}{>>Do you think it's necessary or better UX to have a review cancellation step before confirm cancellation, or could we just skip to confirm cancellation? Why or why not?<<}. Only **Confirm cancellation** asks Feedr to cancel the salad. Closing the question keeps the order. If Feedr no longer allows cancellation, fuelr tells you the salad remains ordered.

### 08 · Set the time fuelr prepares draft orders

Turn on **Prepare draft orders daily** and choose **09:00 London time**. At 09:00, fuelr starts reading upcoming menus and orders from Feedr. For each office day when Feedr accepts orders and you haven’t already ordered or skipped lunch, fuelr prepares a draft order. It keeps available choices, replaces unavailable items, and never sends an order automatically.

If you change the start time to 08:30 and the change fails, fuelr reports the actual schedule. For example, “I couldn’t save 08:30. I’ll still prepare draft orders at 09:00.”

Turning off **Prepare draft orders daily** stops the scheduled preparation. If you sign in, open **Lunch plan**, or choose **Prepare draft orders now**, fuelr still reads the latest Feedr menus, creates missing draft orders, and replaces unavailable items.

### {==09 · Get notified when a draft order changes==}{>>These are great! What happens when 2 menus have opened since the last notification and there's 2 new draft orders ready for the user to review? Do they get a single notification? 2 notifications? No notifications?<<}

Choose a Slack direct message or a computer notification. Suppose fuelr starts preparing draft orders at 09:00 and finishes at 09:02. At 09:02, you receive one notification.

“Monday’s Chicken bowl sold out. I’ve prepared a new draft order with Lentil salad, Peas, and Orange juice for £15. Tuesday’s draft order is ready for review.”

If fuelr finds the same draft orders at 09:00 the next day, it sends no repeat notification. If Slack fails to deliver today’s notification, fuelr tries to send it again unless you’ve already read the new draft orders in **Lunch plan**. Neither reading nor missing the notification places an order.

[Back to stories](#review-stories) · [Example menu](#review-example)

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

### 11 · Open Monday’s lunch when Feedr isn’t responding

At 09:00, fuelr prepared Monday’s £15 draft order. At 10:00, you open **Lunch plan**. Feedr returns Tuesday’s menu but doesn’t respond for Monday.

“I couldn’t reach Feedr for Monday. You’re seeing the 09:00 draft order. {==I can’t verify the menu, prices, credit, or orders on Feedr.==}{>>nit: this is slightly confusing. Maybe you should tell the user you can't verify if any of these things have changed since the draft order? Because you did presumably verify them when creating the draft order.<<} I haven’t sent an order or cancellation request.”

You can read the earlier draft order. **Try again** asks Feedr for Monday’s menu, stock, credit, order status, and cancellation options. Until fuelr can verify those details, it won’t place or cancel an order for Monday. Meanwhile, fuelr can prepare Tuesday’s draft order from Tuesday’s menu.

If the connection failed after fuelr sent an order, fuelr first tries to find out whether Feedr accepted the order. See scenario 46.

[Back to stories](#review-stories) · [Example menu](#review-example)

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

### 16 · Order a side when no main fits your credit

With £13, fuelr proposes salad and Peas. The 46 g of protein is closer to 50 g than the bowl with Rice at ~34 g. {==If both bases cost £1 extra, the cheapest bowl would cost £14.==}{>>And so because it's over the credit limit, fuelr doesn't order it or something? What is the consequence here?<<}

{==With £10, fuelr says “The cheapest main is £11. Would you like to see sides and drinks?” Say “Just Peas” for a £2 draft order. Otherwise fuelr looks for an affordable main the next time it prepares draft orders.==}{>>While I don't believe we'd ever run into this situation, presumably the user would like to have something instead of nothing on a lunch day if all mains are too expensive. Is that true? And if so, should fuelr make a draft menu from snacks and a drink? Or is that too complicated, bad UX, a bad idea, etc. Why or why not?<<}

[Back to stories](#review-stories) · [Example menu](#review-example)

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

### 21 · Find out why a total is missing

Suppose the vendor starts reporting nutrition for the bowl with Rice included. fuelr counts Rice once. If the vendor doesn’t say whether Rice is included, fuelr shows the known figures and {==**Total unavailable**==}{>>But would it not show the estimated total, and in 19 above? I don't understand Total unavailable, how does that work with estimated figures?<<}. {==An ordered item that disappears from the menu==}{>>As in I order it on Feedr, it stays ordered, but then for some reason it is still ordered but not on the menu? Would this ever happen? And why does it leave the total unknown if it does?<<} can also leave the total unknown.

If you have a protein goal, fuelr prefers meals with known or estimated protein. If all figures are missing, fuelr explains why it chose the first suitable main.

[Back to stories](#review-stories) · [Example menu](#review-example)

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

### 28 · Keep an available lunch when prices fall

The vendor cuts the price of the Chicken bowl from £13 to £12. Your draft order with Rice and Extra chicken now costs £14 instead of £15. fuelr shows the new cost in **Lunch plan** without sending a notification for the price drop alone. {==If another dish becomes available, fuelr keeps your existing draft order.==}{>>Do you think this is the best experience for the user, or what they would expect? Would they want a system that could automatically optimize their menu for them when the price drops? Because otherwise they may not know that they could get a better option. Why is this suggestion better UX, or why is it not?<br><br>Basically, what I'm asking is should this work like case 29 below?<<} Choose **Pick again** to compare the current menu.

### 29 · Replace a main that fuelr picked

Monday’s draft order is the Chicken bowl with Rice and Extra chicken. When the bowl sells out, fuelr compares complete lunches again and sends a notification.

“Monday’s Chicken bowl sold out. Your new draft order is Lentil salad, Peas, and Orange juice. The total is £15 for 47 g of protein. Nothing has been ordered on Feedr.”

### 30 · Find out when a choice you made is unavailable

You chose Rice for Monday’s Chicken bowl with Extra chicken, £15 in total. Rice sells out. {==fuelr highlights both changes in the new draft order.==}{>>Does the user also get a notification as in case 29 above? Should they? Why or why not?<<}

“Rice sold out. I replaced Rice with Greens and added Orange slaw to reach your 50 g protein goal. The bowl still includes Extra chicken. Monday’s new total is £18.”

If you said “Only a Chicken bowl with Rice will do,” fuelr leaves Monday without a draft order until Rice returns or you change your request.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-reset"></a>

## Skipping a lunch or starting again

### 31 · Decide what to do when neither main is available

The Chicken bowl has sold out. The vendor now charges £19 for the Lentil salad. Monday’s credit is £18. fuelr removes the unavailable draft order from the list of orders you can place and sends one notification.

“Monday has no draft order. The Chicken bowl sold out, and the Lentil salad costs £1 more than your credit. {==You can choose sides or drinks, or wait for a main.”==}{>>Same question about whether it's better UX to fill the sides and a drink in for a user into a draft order automaticall.y<<}

{==If you ask for Peas and Water, your £3 draft order stays in place even if the salad returns to £11==}{>>Do you still get notified by fuelr if the salad returns? If not, should you? Why or why not?<<}. {==If you wait,==}{>>Meaning you don't ask for the Peas and Water?<<} fuelr notifies you when the salad returns to £11. Your new draft order includes salad, Peas, and Orange juice for £15.

### 32 · Undo an edit, choose a different lunch, or clear Monday’s rules

You asked for as few carbs as possible and no drinks on Monday. Your last edit changed Rice to Greens in a £15 draft order for the Chicken bowl with Extra chicken.

| What you choose                                                                                                   | What happens to Monday’s draft order                                                                                             |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Undo last edit**                                                                                                | fuelr restores Rice. If Rice has sold out, fuelr keeps Greens and explains why.                                                  |
| **Pick again**                                                                                                    | fuelr keeps Monday’s goal and excludes drinks when choosing again. The £15 bowl with Greens and Extra chicken still fits best.   |
| {==**Reset Monday**==}{>>Is there a way for a user to see Monday's rules so they know what they are resetting?<<} | fuelr clears Monday’s choices and rules. Your usual 50 g protein goal gives you a Chicken bowl with Rice and Extra chicken, £15. |

After **Reset Monday**, fuelr shows “Monday reset” and the new draft order. None of these actions changes your usual settings or any order on Feedr.

### 33 · Skip one Monday without changing your usual office days

Say “No lunch on Monday 21 December.” If you haven’t ordered, fuelr marks 21 December **Skipped**, removes the draft order from **Review all new orders**, and stops draft order notifications for that date. Future Mondays stay on your office schedule.

If you change your mind, choose **Plan this day**. fuelr restores your choices where available and explains any replacements.

If you’ve already ordered lunch, fuelr offers **Review cancellation**. The date stays **Ordered on Feedr** unless you choose **Confirm cancellation** and Feedr accepts the cancellation.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-order"></a>

## Sending an order to Feedr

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

Only **Place order** sends the order to Feedr. Closing the review or saying “yes” elsewhere leaves the draft order in fuelr. Once Feedr accepts the order, you see the food and actual cost. If Feedr reports a personal charge, fuelr highlights the amount and offers {==**Contact Feedr**==}{>>Should this actually be a redirection to Feedr's website, where the user will probably need to place the order themselves and pay themselves? They should be able to do that on Feedr's website.<<}.

### 35 · Order Monday and Tuesday together

Select dates or choose **Review all new orders**. You see the food, delivery details, and cost for each date once. If Wednesday has no menu, fuelr explains why and offers **Place orders for Mon 21 and Tue 22 Dec**. This action can’t change or cancel existing orders. If no draft orders are ready, there’s no **Place order** button.

### 36 · Review a new price

While you review Monday’s £15 bowl, the vendor adds a £1 charge for Rice. fuelr says “Monday now costs £16. Review the new price.” Even a price drop needs your agreement. If the total exceeds your credit, fuelr looks for a new lunch. fuelr won’t order unless it can verify you owe £0.

### 37 · Respond to a change in the menu or delivery

Before ordering, fuelr verifies your account, orders, credit, restrictions, and menu. Replacing Rice with a different product called Rice requires a new review. Moving the same Rice down the menu changes nothing. A new required choice, a sold-out item, a missing delivery time, or the end of ordering {==stops that day’s order==}{>>Good. Does an event like a new required choice also offer a new draft order to the user? Should it? Why or why not?<<}. Other dates you confirmed can proceed.

### 38 · Prevent a duplicate order

Choose **Place order** in Slack, then try in the terminal. You see **Waiting for Feedr** or **Ordered on Feedr**. fuelr sends only one order. {==Editing the draft order disables earlier order buttons.==}{>>I don't fully understand this. If this is true, how does a user ever order anything? Presumably they will be editing draft orders frequently, and if that disabled the button to order, then they can never order?<<}

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-change"></a>

## Changing or cancelling food already ordered

### 39 · Add a drink to an order you placed on the website

Order just Peas on Feedr’s website. fuelr shows **Ordered on Feedr · Peas · £2**. You can browse the menu without answering any questions about the Peas.

Ask to add Water. The review shows Peas already ordered for £2, one Water to add for £1, and a new total of £3. Choose **Add Water for £1** to order only Water. The Peas stay ordered.

### 40 · Order something on Feedr while a review is open

You’ve ordered an £11 Lentil salad for Tuesday. {==While reviewing the £2 cost of adding Peas,==}{>>Where, on some type of review screen? If so, why is it important to disable the Add peas button? Presumably the user wouldn't be seeing that because they're already reviewing the added peas?<<} you order Water on Feedr’s website. fuelr disables the earlier **Add Peas for £2** button and shows the revised costs.

| Tuesday’s order                                   | Credit   |
| ------------------------------------------------- | -------- |
| Already ordered on Feedr · Lentil salad and Water | £12 used |
| Add Peas                                          | £2 extra |
| New total if you add Peas                         | £14      |

Choose **Add Peas for £2** in the new review or **Discard change**. The salad and Water stay ordered either way. If you ordered Peas online instead, fuelr shows the Peas as ordered and won’t order them again.

### 41 · Reduce two Waters to one

With one Water ordered, “Make that two Waters” proposes adding one Water for £1. After Feedr accepts the extra Water, ask to remove one.

If the Waters were ordered separately, the review shows one cancellation, leaving one Water at £1. If Feedr grouped both Waters, you see **Cancel both Waters and order one**. fuelr warns that you could lose both if the new order fails.

### 42 · Change an ordered bowl from Rice to Greens

You ordered a Chicken bowl with Rice and Extra chicken for £15. Ask for Greens instead. fuelr verifies that you can cancel the bowl, order the replacement, and cover the cost with the credit you’d get back.

“I need to cancel your £15 bowl with Rice before ordering the £15 bowl with Greens. Both bowls include Extra chicken. If Feedr refuses the new order, you could lose your bowl.”

Choose **Cancel and replace** to accept the risk, or keep your original bowl. Any other items you ordered stay on Feedr.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-cancel"></a>

## Cancelling lunch and seeing what remains ordered

### 43 · Cancel the whole lunch or just one item

You ordered a Lentil salad for £11 through fuelr and Water for £1 on the Feedr website. Select **Cancel Monday’s order**. The review lists the salad and Water, £12 in total.

**Confirm cancellation** asks Feedr to cancel both items. If Feedr reports that the salad can’t be cancelled, fuelr stops before cancelling the Water. If the Water can still be cancelled, choose **Cancel Water** to review just that £1 cancellation.

Emptying a draft order never cancels an order on Feedr. If you close a cancellation review, fuelr sends no cancellation request.

### 44 · Cancel on Feedr’s website while fuelr has a proposed change

Feedr shows a Lentil salad and Water ordered for Monday, £12 in total. You’ve asked fuelr to add Peas for £2 but haven’t agreed to the £14 total yet. Now cancel the Water on Feedr’s website.

The next time fuelr reads Monday’s order, you see the salad still ordered for £11. {==fuelr disables the **Add Peas for £2** button in the £14 review==}{>>Same question about why disabiling this is important.<<}. Adding Peas now costs £2 extra for a new total of £13. Water stays off the order.

Cancel the whole order on the website and fuelr shows **Cancelled on Feedr**. Earlier reviews can’t restore that order. Choose **Plan this day** if you want a fresh draft order. Any later website order appears in **Lunch plan**, even if you previously skipped Monday.

### 45 · Find out whether a sold-out bowl is still coming

Open Monday’s order in **Lunch plan** after the last Chicken bowl sells out.

| What happened                                       | What you see in fuelr                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feedr refused the order because the bowl sold out.  | “Feedr didn’t accept Monday’s order.” You can review a new draft order with salad.                                                                                                                                                                                                                                                                                                                                          |
| Feedr accepted your order before the bowl sold out. | “Ordered on Feedr · Chicken bowl with Rice and Extra chicken · £15.” {==You can add Water without buying the bowl again.==}{>>This message will be confusing to the user if they don't know the bowl has sold out. Instead, it may be prudent to warn them that if the cancel their bowl, it may sell out again quickly and they may not be able to get it back. What do you think? Feel free to push back on this idea.<<} |

{==If Feedr later reports a different lunch from the one you ordered==}{>>In what scenario would this happen?<<}, fuelr sends a notification explaining what changed.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-problems"></a>

## Finding out whether an order went through

### 46 · Lose the connection after pressing Place order

The terminal closes just after you send Monday’s order to Feedr. When you reopen fuelr, you see the status of your order.

“I sent Monday’s order to Feedr. I’m finding out whether Feedr accepted the order. You don’t need to order again.”

fuelr asks Feedr for the result and reads Monday’s orders. You can browse, but fuelr blocks a second order until the result is known. An empty order list doesn’t prove the request failed. {==If Feedr confirms the order failed==}{>>How would Feedr confirm this? Is it actually able to do that?<<}, you can review a fresh draft order.

### 47 · Receive only part of the receipt

If Feedr accepts your bowl and Water without reporting the price, you see **Ordered on Feedr · Waiting for the final amount**. If Feedr confirms only the bowl, you see both items listed.

| Item         | What fuelr knows                                                  |
| ------------ | ----------------------------------------------------------------- |
| Chicken bowl | Feedr accepted the bowl.                                          |
| Water        | fuelr is still waiting to learn whether Feedr accepted the Water. |

fuelr won’t resend either item automatically. If the result stays unclear, **Contact Feedr** opens a message with the order details for you to review before sending.

### 48 · Find out what remains after a failed replacement

You agreed to swap an ordered bowl for salad and keep your Water. The replacement fails.

“Only Water is still ordered, £1. {==Feedr cancelled your Chicken bowl. The Lentil salad sold out==}{>>Should we cancel the order before checking that the replacement will fail? That seems like it could lead to a poor user experience, e.g. now they have no main for the day. What is really the best thing to do for the user in this scenario?<<}.” You can review a different lunch if Feedr still accepts orders.

If Feedr refuses to cancel the bowl, the bowl and Water remain ordered. If the cancellation reply is missing, fuelr waits for the result before attempting a replacement. {==If you cancel several items, you see a result for each item.==}{>>How does canceling several times factor into this?<<}

### 49 · Confirm two dates and get different results

You chose **Place orders for Mon 21 and Tue 22 Dec**. Feedr accepted Monday’s lunch but refused Tuesday’s because the deadline passed. In **Lunch plan**, you see **Monday · Ordered on Feedr** and **Tuesday · Ordering ended · No order placed**.

If the connection failed before fuelr sent Tuesday’s request, you see **Tuesday · Order not sent** instead. Reconnect to review Tuesday alone. Monday’s order stays on Feedr.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-goals"></a>

## Choosing tastes and nutrition goals

### 50 · Tell fuelr what to avoid in future draft orders

{==Open **My preferences** to set, change, or clear your food and drink preferences==}{>>Related to some question I've already asked: does this show preferences for a single day too, or just "long standing" i.e. permanent preferences?<<}. You can also add, reorder, or remove nutrition goals. Review which foods and drinks fuelr will exclude.

| What you say                                 | What fuelr excludes                                               |
| -------------------------------------------- | ----------------------------------------------------------------- |
| “I don’t drink orange juice.”                | Only the drink. Orange slaw is still allowed.                     |
| “Avoid orange juice in all food and drinks.” | Both the drink and the slaw, because the dressing contains juice. |

Choose **Save in fuelr** to revise your draft orders. Your Feedr profile and orders stay unchanged.

### 51 · Make an exception to a taste preference for one day

You normally avoid Cheese. “Cheese is fine on Monday” allows Cheese that day. “Add Cheese on Monday” adds Cheese for £1. A Milk allergy on Feedr blocks both requests because the vendor lists milk in Cheese.

### {==52 · Choose a lunch target

Say “Aim for 150 g of protein a day.” fuelr asks “Use 50 g for lunch?” Adjust the amount before saving. For calories, protein, carbs, and fat, you can set targets or ask for more or less. fuelr can’t track fibre or guarantee a strict calorie limit.==}{>>Are you also able to choose whether to have a target that persists across all days that tells fuelr to e.g. maximize protein, and then minimize carbs? If not, we need something like that as well.<<}

### 53 · Put one goal first

Say “Minimise carbs on Monday.” fuelr looks for the lunch with the fewest carbs. If two meals have the same carbs, fuelr uses your 50 g protein goal to decide. The bowl with Greens and Extra chicken has ~40 g of carbs with or without Cheese. Without Cheese, ~48 g of protein is closer to 50 g than ~53 g with Cheese. If goals have equal priority, fuelr asks which matters more.

### 54 · Change the target for Monday only

Lower Monday’s target from 50 g to 40 g. fuelr explains “I switched Monday’s draft order to Lentil salad, £11, to match your 40 g target.” If you chose the bowl yourself and left the rest to fuelr, you get the bowl with Rice and Peas for ~40 g at £15. **Use my usual goals** removes Monday’s goal changes.

### 55 · Ask for a one-day change and a lasting preference together

Monday’s draft order includes Water. “No drinks on Monday and stop choosing chicken for me” removes Water. fuelr asks “Avoid chicken in future draft orders?” Decline and Monday’s draft order still excludes drinks. Agree and fuelr excludes chicken from Monday’s draft order and future draft orders.

[Back to stories](#review-stories) · [Example menu](#review-example)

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
