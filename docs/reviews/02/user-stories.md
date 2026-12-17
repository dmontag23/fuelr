# Lunch with fuelr

Proposed experience for Slack and the terminal · Review 02

**fuelr prepares lunch. You decide what gets ordered.** {==A **draft** hasn’t been sent==}{>>sent to Feedr?<<}. **Ordered** means Feedr accepted your lunch. If you edit an order, you see the proposed change beside {==it==}{>>beside the ordered lunch? What does "beside" mean?<<}.

<a id="review-stories"></a>

## Three everyday journeys

### 1. Get lunch sorted for the week

I want to order lunches I like without reading every menu.

On Friday I see Monday’s draft. A Chicken bowl with Rice and Extra chicken uses £15 of my £18 credit and gives me about 50 g of protein. Tuesday’s Lentil salad is ordered. Wednesday’s menu isn’t out yet.

I choose **Review order** for Monday. I see the food, delivery details and £0 to pay. I choose **Place order**. Feedr confirms and Monday says **Ordered**. If I close the review instead, nothing is sent.

### 2. Change one day

I want to change Tuesday’s lunch just this once.

I ask “Add Peas on Tuesday.” I see {==**Ordered · Lentil salad · £11** and **Draft change · Salad and Peas · £13**==}{>>Is it clear that the £13 is the new total, and not the cost of the peas, to the user? Also, is it clear that peas are the addition, and that the salad stays as "ordered"?<<}. I review the extra £2 and choose **Add Peas to order**. Feedr confirms.

### 3. Tell fuelr what to remember

I want my usual choices to apply without repeating them every week.

I say “I don’t drink orange juice.” I see **Avoid as a drink · Orange juice**. I choose **Save for future lunches**. fuelr checks my drafts again. It can still pick slaw made with orange juice. Existing orders stay put. {==Feedr allergy changes have their own confirmation==}{>>Their own confirmation of what?<<}.

## How to review

Try any case with the [example menu](#review-example). Comment on a sentence in VS Code or Word, or quote its case number. Each case stands alone.

**Plan** · [Getting started](#review-start) · [Week](#review-week) · [Why this lunch](#review-picks) · [Menu](#review-menu) · [Place an order](#review-order)

**Change** · [One day](#review-edit) · [Draft changes](#review-draft) · [An order](#review-change) · [Order problems](#review-problems)

**Remember** · [Tastes and goals](#review-goals) · [Feedr profile](#review-profile)

<a id="review-example"></a>

## The example menu

It’s Friday 18 December 2026. Example Kitchen delivers at **12:30 to the London office**. Each case starts fresh. Monday is the 21st. Unless the case says otherwise, you have **£18 per day**, a **50 g protein** goal, no restrictions and no orders.

| Item         | Price | kcal | Protein | Carbs | Fat  |
| ------------ | ----- | ---- | ------- | ----- | ---- |
| Chicken bowl | £13   | 410  | 30 g    | 32 g  | 18 g |
| Lentil salad | £11   | 500  | 40 g    | 58 g  | 12 g |
| Orange slaw  | £3    | 100  | 2 g     | 14 g  | 4 g  |
| Peas         | £2    | 80   | 6 g     | 14 g  | 0 g  |
| Chilli dip   | £0.50 | 20   | 0 g     | 5 g   | 0 g  |
| Orange juice | £2    | 88   | 1 g     | 21 g  | 0 g  |
| Water        | £1    | 0    | 0 g     | 0 g   | 0 g  |

The bowl and salad are mains. Slaw and Peas are sides. Chilli dip is a condiment. Figures are per serving. This fictional menu lists the bowl before adding its base or extras.

### What comes with the bowl?

Choose exactly one base, Rice or Greens, included in the price. Extra chicken and Cheese are optional. You can have either, both, or neither.

| Choice        | Add to price | kcal | Protein | Carbs | Fat  |
| ------------- | ------------ | ---- | ------- | ----- | ---- |
| Rice          | £0           | ~176 | ~4 g    | ~40 g | ~0 g |
| Greens        | £0           | ~40  | ~2 g    | ~8 g  | ~0 g |
| Extra chicken | £2           | ~100 | ~16 g   | ~0 g  | ~4 g |
| Cheese        | £1           | ~56  | ~5 g    | ~0 g  | ~4 g |

An unmarked figure comes from Feedr. **~ means estimated.** The bowl with Rice and Extra chicken costs **£15** and totals **~686 kcal, ~50 g protein, ~72 g carbs and ~22 g fat**.

### {==What does the vendor declare==}{>>This says nothing about allergens or dietary preferences, which is what this section is really about. It's also more helpful to see this information as a part of the table above instead of in words here.<<}?

The bowl lists soybeans, Rice lists sesame, Cheese lists milk and the slaw lists mustard. The other items declare no allergens. Slaw contains orange juice. Only the salad, {==Peas and Water==}{>>ALWAYS USE THE OXFORD COMMA!<<} have dietary labels. {==Each carries Halal, Vegan and Vegetarian==}{>>nit: weird phrasing. I know what you mean from context clues, but each what? Also dishes don't "carry" anything, bad verb, choose another.<<}.

[Back to stories](#review-stories)

<a id="review-start"></a>

## Opening fuelr

_You can start with the menu and use buttons or keys throughout. Typing a request is optional._

### 01 · Connect once

Open a private Slack chat with fuelr or run `fuelr` in the terminal. Choose **Connect Feedr** and sign in privately. You see your name, company and office, {==then your week==}{>>Like the meals for the week? What exactly does this mean?<<}. You can set goals now or later. If sign-in fails, you see the reason and **Try again**. You never paste a password or service key into chat.

### 02 · Continue somewhere else

{==Choose Greens in Slack==}{>>Be more specific. As in, choose Greens as the base option for the chicken bowl on Monday? Then the draft order for Monday has been updated with the chicken bowl + greens after the user does this?<<}. Link the same account in the terminal and Monday already has {==Greens==}{>>As a part of the draft order?<<}. Choose {==the same actions==}{>>What actions?<<} by button or keyboard. **Help** lists what you can do. If you ask in a shared channel, fuelr replies with a private link. It never posts your lunch or allergies there.

### 03 · Find the right day

Ask “What’s for lunch on Monday?” If both 21 and 28 December are available, choose **Mon 21 Dec** or **Mon 28 Dec**. {==If you’re already looking at the 21st==}{>>How does fuelr determine this?<<}, “Add Water” applies there. Ask for “orange” and fuelr asks “Orange juice or Orange slaw?” It changes nothing until you answer.

### 04 · Find the right delivery time

It’s Monday in London and Sunday where you are. “Today” shows Monday because lunch arrives in London. {==If Feedr offers two delivery times, choose one==}{>>Why would Feedr do this? What is the situation, I don't understand this line.<<}. Every review shows the full date, office and local time, such as **Mon 21 Dec 2026 · London · 12:30**.

### 05 · Come back or switch accounts

Open fuelr on Monday. You go straight to your week unless your session expired. In that case choose **Reconnect Feedr**. Signing in as someone else shows only their lunches and settings. {==An old confirmation==}{>>What is a "confirmation". Like an old order? I don't understand this.<<} cannot spend the new account’s credit. {==**Disconnect** stops checks==}{>>What checks?<<} and {==alerts==}{>>How?<<} for {==that account==}{>>The account that ws disconnected?<<}.

**Privacy** shows what fuelr remembers and which messages go to a language service. Use the menu and profile editor to avoid sending a free-text request. fuelr {==doesn’t send your saved Feedr allergy settings to the language service==}{>>Good. Is this also true of dietary preferences?<<}.

### 06 · When messages don’t work

“Make Monday lighter” could mean fewer calories or fewer items. fuelr asks which. If the language service is down at setup or later, you see “Choose from the menu or use Settings. {==I can’t interpret messages or estimate new nutrition figures==}{>>This should be "I can’t interpret messages or estimate new nutrition figures right now".<<}.” You can still browse and order by hand. If fuelr can’t check a food against your restrictions, {==that food stays out==}{>>Stays out of what? The draft order for Monday presumably? Or something else?<<}.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-week"></a>

## Getting the week ready

_Checking the week prepares drafts. Only you can send them to Feedr._

### 07 · Choose your office days

Start with every day Feedr offers lunch. Set your usual days to Monday through Wednesday. When fuelr checks, it prepares drafts for {==those days that are open for ordering==}{>>Define "open for ordering". This means the menu is out on Feedr?<<}. You can open Thursday and choose **Plan this day**. {==Taking a day off the schedule leaves orders visible and unchanged==}{>>Is this the best UX, or what a user would expect? If they took a day off of the schedule, presumably they won't be in the office that day, so should we at least ask them if they want to cancel their order for that day? Or cancel it for them? What is the best UX here?<<}.

### 08 · Set the daily check

{==Choose **09:00 London**==}{>>Is this the time for the alert?<<} and one place for alerts, such as Slack or a computer notification. {==If a move to 08:30 fails==}{>>A move of what?<<}, you see whether the 09:00 {==check==}{>>Can we standardize on terminiology here? I don't think "check" is the right word. This is the daily job that proposes a meal, is that correct? If so, can we call it something that more closely indicates what its purpose is?<<} still runs. Pause or resume checks whenever you like. Connecting, opening your week and **Check now** {==still fetch lunches==}{>>Just fetch? Or actively propose, for example if a new menu has become available for a day?<<} while paused.

### {==09 · Know when to look==}{>>When to look for what?<<}

One private update says “Monday’s bowl sold out. Tuesday’s ready.” {==No repeat for an unchanged week==}{>>No repeat what? Notification?<<}. A failed alert gets another delivery attempt {==unless you’ve already opened the update==}{>>Is an "update" the same as an "alert"? And this means that I can open a failed alert?<<}. If you miss the ordering deadline, you see **Closed · nothing ordered**. Silence never counts as consent.

### 10 · Find out why there’s no draft

Open Wednesday to see why lunch isn’t ready.

| What Feedr shows                    | What you see                                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No lunch service that day           | No delivery on Wednesday.                                                                                                                                                                  |
| Lunch scheduled, menu still hidden  | Waiting for Wednesday’s menu.                                                                                                                                                              |
| {==Menu available, no delivery time | Waiting for a delivery time.==}{>>Why is it important to have a delivery time before the draft? Does the draft menu or the vendor depend on a confirmed delivery time?<<}                  |
| No items on the menu                | The menu is empty.                                                                                                                                                                         |
| Ordering has ended                  | {==Closed==}{>>While I know what you mean, could you be more explicit to the end user about what exactly is closed? I presume it's ordering.<<}. You can still view the menu if available. |

When Wednesday opens, the next check prepares a draft and tells you. fuelr shows a deadline only if Feedr supplies one.

### 11 · Feedr isn’t responding

Open Monday during an outage. “Last checked at 09:00. {==I can’t confirm availability right now.==}{>>Is availability the only thing you can't confirm? Or is there a more appropriate message to say to the user here?<<}” You can read the last lunch. No order or cancellation can be sent {==until fuelr checks again==}{>>checks what again?<<}. {==Tuesday can still update==}{>>update what?<<} if its menu loads.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-picks"></a>

## How fuelr picks lunch

_fuelr starts with a main when it chooses. You can order any mix of mains, sides or drinks, including just one item._

### 12 · Ask “Why this bowl?”

“Extra chicken brings the bowl up to your 50 g target for £2 more. The closest lunch with salad comes to 47 g.”

| Lunch                            | Cost | Protein | How close? |
| -------------------------------- | ---- | ------- | ---------- |
| Bowl with Rice                   | £13  | ~34 g   | 16 g short |
| Bowl with Rice and Extra chicken | £15  | ~50 g   | On target  |
| Salad with Peas and Orange juice | £15  | 47 g    | 3 g short  |

Within your credit and restrictions, fuelr compares whole lunches. It considers a main, its required choices, optional extras, up to one side and one drink together. It stops when nothing improves the fit. Ties favour fewer additions, then lower cost, then menu order. Condiments and repeats are by request.

### 13 · Start without a goal

Skip goals at setup. You get the first suitable main on the menu with the cheapest required choices. Here it’s the Chicken bowl with Rice, £13. Both bases are free, so Rice comes first. Nothing else is added.

### 14 · Explore the £3 left

On the £15 lunch choose **£3 left · What fits?** You see what you could add, the cost and the effect. Water costs £1 and keeps protein at ~50 g. Orange slaw costs £3 and brings it to ~52 g. Close the list and the £15 draft stays put. You never have to turn down extras to continue.

### 15 · Spend the rest today

Say “Use the rest of Monday’s credit.” Keeping the bowl as it is, fuelr spends as much of the £3 as possible, then picks the closest fit. Slaw wins at ~52 g over Peas and Water at ~56 g. Monday’s draft is £18. Tuesday still stops at the best fit. If nothing fits, fuelr shows how much credit will go unused.

### 16 · Count every cost

With £13 credit, salad and Peas give 46 g. If both bases cost £1 extra, even a plain bowl needs £14. The required base counts towards the price.

With £10 you see “No main fits. The cheapest is £11. Sides and drinks are available.” Choose **What fits?** to browse. Say “Just Peas” to get a £2 draft. If you do nothing, fuelr checks for a main again next time.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-menu"></a>

## Reading the menu

_You can ask about any lunch without making a decision about it._

### 17 · See every choice

Open Monday and choose **Full menu**, even if you’ve skipped lunch or ordered already. You see each vendor’s descriptions, prices, nutrition and dietary labels. Each dish shows every choice and surcharge, including **Extra chicken +£2**. A sold-out salad says **Sold out**. If you said “No cheese on Monday,” the Cheese option says **Excluded for Monday**. The bowl is still available.

### 18 · Ask a question

“Which base has fewer carbs?” gets “Greens, about 8 g compared with about 40 g for Rice. Both are included.” Nothing changes. Add “Use Greens” and your £15 draft now has Greens and Extra chicken, about 40 g carbs in total. No need to make a draft before asking about the menu.

### 19 · Check the numbers

Open the £15 draft. Each item and choice has its own row. A free base still counts towards nutrition. Only estimated values and the totals using them get a **~**.

| Your lunch    | Cost | kcal | Protein | Carbs | Fat   |
| ------------- | ---- | ---- | ------- | ----- | ----- |
| Chicken bowl  | £13  | 410  | 30 g    | 32 g  | 18 g  |
| Rice          | £0   | ~176 | ~4 g    | ~40 g | ~0 g  |
| Extra chicken | £2   | ~100 | ~16 g   | ~0 g  | ~4 g  |
| Total         | £15  | ~686 | ~50 g   | ~72 g | ~22 g |

### 20 · Check a quantity

Two Orange juices show £4, 176 kcal, 2 g protein, 42 g carbs and 0 g fat. On a small screen you see the same figures under the item name. A reported zero stays zero. If the vendor changes a recipe, fuelr uses the new figures.

### 21 · Deal with missing figures

If the vendor says the bowl already includes Rice, fuelr counts it once. If that’s unclear, fuelr shows the known figures and **Total unavailable**. The same applies if an ordered choice has disappeared and its nutrition is unknown. When comparing lunches, fuelr prefers one it can assess. If none have figures, it explains why it chose the first suitable main.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-edit"></a>

## Editing one day

_A direct edit changes just what you ask for. If something else must go, you decide first._

### 22 · Swap the main

Monday’s draft has the bowl, Rice, Extra chicken and Water, £16. “Swap the bowl for Lentil salad” gives salad and Water, £12. Rice and Extra chicken belonged to the bowl. Water stays. fuelr doesn’t ask about Peas. If salad is sold out, you see why the swap failed and keep the original draft.

### 23 · Change the options

On the £15 bowl, “Greens instead of Rice” keeps Extra chicken. “No extras” removes it. “Rice and Greens” gets “The bowl comes with one base. Which would you like?” Until you choose, the draft stays put. If the vendor stops requiring a base, fuelr can leave it off.

### 24 · Choose any mix of mains, sides and drinks

“Just Peas” gives you a £2 draft. “Only Water” gives you a £1 draft. “Two Waters instead” makes it £2. “One more Water” means three in total. “Remove one” leaves two. No main is added.

“Just the salad” gives you the £11 main alone. “Add two different drinks” adds Orange juice and Water for £14 total. Add Chilli dip for 50p more. With £24 credit you can ask for both mains alone, the salad and the bowl with Rice.

### 25 · Resolve a shortfall

Ask for two Orange juices with the £15 bowl. “That would cost £19. Remove Extra chicken and add both juices for £17?” Accept to edit the draft or decline to keep the £15 bowl.

If only one juice is left, fuelr asks “Add one for £2?” Ignore it and you get no juice. The same stock check applies to mains and sides. If stock is unknown, fuelr says Feedr must confirm availability.

### 26 · Make room deliberately

Your £18 draft has the bowl with Rice, slaw and Orange juice. “Add Cheese” gets “You need £1 more. Swap juice for Water to keep the total at £18?” Nothing is removed unless you agree. A price change while you decide gets a fresh offer.

### 27 · Say what must stay out

“No chicken on Monday” rules out the bowl and Extra chicken. If the salad then sells out, you see **No matching main**. The bowl can’t come back unless you lift the exclusion. Simply asking for salad would still let fuelr offer chicken as an alternative.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-draft"></a>

## When a draft changes

_fuelr keeps a lunch that still works, including just Peas if that’s what you asked for. If it can’t keep your lunch, it tells you why._

### 28 · A cheaper or better lunch appears

The bowl drops from £13 to £12. Your draft with Rice and Extra chicken now costs £14. You see the new price when you open Monday. There’s no extra alert. Even if a better match returns, a routine check keeps a lunch you can still order. Choose **Pick again** to compare it with the new menu.

### 29 · Something fuelr chose sells out

“Chicken bowl sold out. Monday is now Lentil salad, Peas and Orange juice, £15, 47 g protein.” fuelr checks the whole menu again. If only Rice sells out, the best fit is now the bowl with Greens, Extra chicken and slaw, £18, ~50 g. You get one new draft to review.

### 30 · Something you chose sells out

You specifically asked for Rice and the vendor runs out. Monday’s draft now shows Greens and slaw with the bowl and Extra chicken, £18. Your review highlights **You chose Rice. Only Greens is available.** Review it once like any other draft, change it or skip. Say “Only the bowl with Rice will do” and you see **No match** until Rice returns or you change your request.

### 31 · Neither main works

The bowl is sold out and the salad now costs £19. You get one alert explaining both problems. You can order sides or drinks yourself. If you wait, fuelr prepares lunch and tells you when salad returns to £11. It never orders a replacement on its own.

### 32 · Undo or start over

After changing Rice to Greens, **Undo** brings back Rice if it still fits. If it’s sold out, you keep Greens and see why. **Pick again** chooses the food afresh using Monday’s goals and exclusions. “Reset Monday to my usual settings” also clears those one-day rules. You see **Monday reset** and the new lunch. Your usual settings stay the same.

### 33 · Skip Monday

“No lunch on Monday” puts the draft aside and stops reminders for that date. **Plan Monday again** restores your choices and checks them against the current menu. If food is already ordered, you see a separate cancellation review. Walking away leaves the order in place.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-order"></a>

## Placing an order

_Your confirmation covers only the food, cost and dates you reviewed._

### 34 · Review one day

Say “Order Monday’s lunch.” You get a review, even if you’ve asked before.

**Mon 21 Dec 2026 · London office · 12:30 · Example Kitchen**

Chicken bowl £13 · Rice included · Extra chicken £2 · Quantity 1

**£15 credit used · £3 left · £0 to pay**

Only **Place order** sends this lunch. Going back, closing the terminal or replying “yes” outside that review leaves the draft untouched. Once Feedr confirms, you see the food and actual cost. Any unexpected charge is flagged with a way to contact Feedr.

### 35 · Review several days

Select Monday and Tuesday, or **Review all new lunches**. Each appears once, with its own food and cost. This excludes orders you’ve placed, edits to them and cancellations. If you include Wednesday but its menu isn’t out, the review makes that clear. The final action reads **Place orders for Mon 21 and Tue 22 Dec**. No ready days means nothing to confirm.

### 36 · The price changes while you decide

After you open the £15 review, Rice goes up £1. “Monday now costs £16. Nothing sent.” Review the new price even though it still fits. If the total exceeds your credit, you see a revised draft or why nothing fits. If fuelr can’t verify that you’ll pay £0, it won’t send the order.

### 37 · The food changes while you decide

Before sending, fuelr checks the account, order, delivery, credit, food and restrictions again. If the vendor replaces Rice with a different product also called Rice, you must review it again. Simply moving Rice down the menu changes nothing. A new required choice, a sold-out item, a lost delivery time or a closed day stops that date. You see why. Other dates you confirmed can still go ahead.

### 38 · Confirm in two places

Press **Place order** in Slack, then confirm the same lunch in the terminal. If fuelr is still waiting, you see **Checking with Feedr**. If Feedr has accepted it, you see **Ordered**. Only one order is sent. Editing a draft in either place also invalidates any earlier review.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-change"></a>

## Changing an order

_What Feedr has already accepted stays visible beside any changes you’re considering._

### 39 · See the whole order

Order just Peas on the Feedr website. Monday shows **Ordered · Peas · £2**. You can read the menu without answering questions. fuelr never adds a main on its own. Ask for Water and you see **Draft change · Peas and Water · £3** beside the order.

### 40 · Edit after the website changes

You’re about to add Peas to an ordered £11 salad. You order Water on the website first. The old review stops. “Water added on Feedr. Ordered £12. With Peas £14.” Review again or **Discard change**. Both keep the Water. If you added Peas online instead, fuelr shows them once. There’s nothing left to send.

### 41 · Change a quantity

With one Water ordered, “Make that two Waters” adds one for £1. After confirming both, ask to go back to one. If Feedr can cancel one, the review shows just that. If they must be cancelled together, you see **Cancel both Waters and order one**. You could lose both if the new order fails.

### 42 · Change a base

Ask for Greens instead of Rice on the ordered £15 bowl. fuelr checks availability, cancellation rights and the credit you’d get back before cancelling anything. “I need to cancel the Rice bowl before ordering the Greens bowl with Extra chicken. If the new order fails, you could lose the bowl.” Review the £15 replacement, then choose **Cancel and replace** or keep Rice. Other ordered items stay put.

### 43 · Cancel lunch

Choose **Cancel Monday’s order**. The review lists everything to cancel, including website purchases. Only **Confirm cancellation** cancels it. If even one item can’t be cancelled, fuelr stops before touching the others. You can still cancel an individual item such as Water if Feedr allows it. Removing everything from a draft never cancels an order.

### 44 · Remove something on Feedr

You ordered salad and Water. Cancel Water on the website. When you open Monday the salad is still ordered. Water stays off the order. Cancel everything and Monday shows **Cancelled**. An old review can’t put the meal back. Choose **Plan Monday again** for a fresh draft. A later website order always appears, even on a skipped day. If Feedr reports a different meal than the one you confirmed, fuelr alerts you and shows what changed.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-problems"></a>

## When an order goes wrong

_You should always be able to tell what’s ordered, what failed and what fuelr is still checking._

### 45 · Feedr rejects the order

Try to order Monday’s bowl after the last one sells. Feedr declines it. You see **Nothing ordered** and a new salad draft. You can review that lunch or leave it.

If Feedr already accepted your bowl before it sold out, you still see **Ordered** at the cost you actually paid. You can add Water without reordering the bowl.

### 46 · The reply never arrives

Your terminal closes just after you confirm. Reopen fuelr. “I’m checking whether Feedr accepted Monday’s order. You don’t need to retry.” fuelr checks progress and the actual order. You can browse. You can’t send a second order for Monday while the outcome is unknown. A missing reply doesn’t mean the order failed. If Feedr confirms the order, the draft becomes **Ordered**. If it confirms a failure, you can review a fresh draft.

### 47 · Only part of the answer comes back

You confirmed a bowl and Water. If Feedr confirms everything but the receipt is missing, you see **Ordered · amount being checked**. If Feedr only confirms the bowl, you see **Ordered · Chicken bowl** and **Checking · Water**. fuelr never sends the whole order again. If the result stays unclear, **Contact support** opens a message with the order details for you to review.

### 48 · A replacement fails halfway

You ordered the bowl and Water. You agree to swap the bowl for salad. Feedr cancels the bowl, then refuses the salad. “Only Water is still ordered, £1. Your bowl was cancelled. The salad sold out.” You can review another lunch if ordering is open. If Feedr refuses the cancellation instead, both original items remain. A missing reply pauses the replacement. If several items were being cancelled, each shows its own result.

### 49 · One day succeeds and another fails

You confirmed Monday and Tuesday together. Monday says **Ordered · £15**. Tuesday says **Closed · nothing ordered**. Monday stands. If the connection failed before Tuesday was sent, you see **Tuesday · not sent** instead. Reconnect and review only Tuesday. fuelr won’t reorder Monday.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-goals"></a>

## Setting tastes and goals

_A request for Monday lasts one day. Saving a preference applies it to future lunches._

### 50 · Decide what fuelr remembers

Open **My preferences** to see your usual foods, drinks and goals. “I avoid orange juice in everything” excludes both the drink and slaw. “I don’t drink orange juice” excludes just the drink. Review the difference before saving. You can change or clear any choice here. fuelr checks the new choices against all your drafts. Orders and Feedr settings stay unchanged.

### 51 · Make a one-day exception

You usually avoid Cheese. “Cheese is fine on Monday” allows it that day. “Add Cheese on Monday” puts it in the bowl. A Milk allergy on Feedr blocks both requests and fuelr says why. A day’s exception never changes an allergy or dietary requirement.

### 52 · Set a lunch goal

“Aim for 150 g protein a day” gets “Use 50 g for lunch?” You can change the share before saving. Set a target, prefer more or prefer less for protein, calories, carbs or fat. “Always stay under 700 kcal” gets “I can aim lower, but can’t guarantee a limit.” Fibre isn’t tracked.

### 53 · Decide which goal comes first

“Minimise carbs on Monday” puts carbs first and your usual 50 g protein target second. The bowl with Greens and Extra chicken has ~40 g carbs and ~48 g protein. Adding Cheese keeps carbs level but brings protein to ~53 g, further away. Other days still aim for 50 g first. The second goal only breaks ties in the first. If you give equal priority to both goals, fuelr asks which matters more.

### 54 · Change your mind

“Aim for 40 g protein on Monday” replaces Monday’s 50 g target. You see “I switched the bowl to Lentil salad, £11, to match your new 40 g target.” If you chose the bowl yourself, Rice and Peas bring it to ~40 g for £15. **Use my usual goals** clears just Monday’s goals. Reorder or remove goals in settings.

### 55 · Ask for two things

Monday’s draft includes Water. Say “No drinks on Monday and stop choosing chicken for me.” Water comes off the draft. fuelr asks “Avoid chicken in future lunches?” Decline and Monday still has no drinks. If it’s unclear whether you mean one day or always, fuelr asks first.

[Back to stories](#review-stories) · [Example menu](#review-example)

<a id="review-profile"></a>

## Updating Feedr

_Saving a Feedr profile changes your account. It never places, edits or cancels an order._

### 56 · See or edit allergies and dietary requirements

Open **Feedr profile** privately, even without a menu. You see both lists, including unselected choices. “I’m allergic to sesame” opens the same editor with Sesame selected. Tick several changes in Slack or use arrows and Space in the terminal. “Nuts” gets “Peanuts, tree nuts or both?” Nothing is saved while any part is unclear. Unsupported changes are explained before saving anything.

### 57 · Confirm the exact update

With Halal selected, review **Add Sesame · Remove Halal** and the resulting lists. Back discards the edit. Only **Update Feedr profile** changes Feedr. If someone changed it online since you opened it, fuelr shows the latest values for a fresh review. Unchanged settings need no update.

### 58 · Find out what Feedr saved

After you confirm adding Sesame and removing Halal, fuelr reads both lists again. A lost reply can still be verified this way. If you see “Sesame added. Halal is still on,” review the remaining change separately. While uncertain, fuelr keeps checking and pauses new orders.

### 59 · Add or remove a requirement

Start with three bowl drafts. Add Halal. “3 drafts checked. All 3 changed to Lentil salad and Peas, £13 each.” Remove Halal. All three return to the £15 bowl. Add Milk alone. “3 checked. None changed.” The bowl had no Cheese. fuelr keeps your skips and any choices that still fit. It also checks draft changes to orders. Edits made on Feedr get the same treatment.

### 60 · Check every part of lunch

A Sesame allergy excludes Rice. If Greens has no allergen information, neither base works. With Kosher selected, neither main has the required label. Removing it brings back options even on days with no draft. All choices must meet every Feedr requirement. You can inspect the vendor’s declarations.

### 61 · Warn about orders

Add Sesame after ordering. “Monday’s ordered Rice lists sesame. Your order hasn’t changed.” A draft with Greens doesn’t hide the warning. Open the order to change it or contact Feedr. Warnings still appear after closing and for restrictions that remain after a removal.

### 62 · A check fails after saving

“Sesame saved. I couldn’t check Tuesday’s order because its menu didn’t load.” Monday still updates. You can’t order an unchecked draft. fuelr retries the check without saving your profile again.

[Back to stories](#review-stories) · [Example menu](#review-example)
