# fuelr CLI user stories

Eight stories and 89 review cases, all using one lunch menu.

**Review copy 01** · 16 December 2026 · Implementation `b38078c`

## Where to start

| Story | What I want to do                                        | Decisions to review                       |
| ----- | -------------------------------------------------------- | ----------------------------------------- |
| A     | [Sign in and get back in](#a--sign-in-and-get-back-in)   | Session, privacy, and failures            |
| P     | [Get lunch proposals](#p--get-lunch-proposals)           | Credit, replacements, and daily checks    |
| Q     | [Understand a lunch](#q--understand-a-lunch)             | Dates, menus, questions, and macros       |
| G     | [Personalise my picks](#g--personalise-my-picks)         | Foods, drinks, goals, and priorities      |
| F     | [Update my Feedr settings](#f--update-my-feedr-settings) | Allergies, diets, and order warnings      |
| E     | [Edit one lunch](#e--edit-one-lunch)                     | Items, choices, offers, skips, and resets |
| O     | [Authorise an order](#o--authorise-an-order)             | Place, change, cancel, and recover        |
| W     | [Reconcile website orders](#w--reconcile-website-orders) | Who ordered first and what stays          |

### How to review

Start with the [shared menu](#the-shared-menu). Each story groups the usual path and its edge cases under one goal. Reset to the shared menu for each case unless it names an earlier step.

Select the exact words in Word and choose **New Comment**. Save this copy with its comments. In chat or Markdown, quote the case ID, for example “E2 · I’d like to keep the juice here.” IDs stay with their cases through revisions.

### What changes on Feedr

**Only `approve` places or cancels lunch orders.** A confirmed Feedr profile edit writes to Feedr immediately. Other lunch edits stay on this Mac until approval. These examples use fictional data. Running the commands against your account affects your real lunches.

The behaviour comes from `src/fuelr` at the revision above. Examples were checked with simulated services. The model interprets ordinary messages, so wording and replies can vary. Each story points to the code that controls the outcome.

## The shared menu

Example Kitchen serves this menu on **Mon 14, Tue 15, and Mon 21 December 2026**. Imagine it is Friday 11 December at the office. Start with £18 credit per day, open ordering, everything in stock, no orders, and both profiles empty. For day requests, assume `uv run fuelr propose` has saved these lunches. Monday means the 14th.

| Menu item    | Price | Labels | Allergen | kcal | P   | C   | F   |
| ------------ | ----- | ------ | -------- | ---- | --- | --- | --- |
| Chicken bowl | £13   | —      | Soybeans | 410  | 30  | 32  | 18  |
| Lentil salad | £11   | HV     | —        | 500  | 40  | 58  | 12  |
| Orange slaw  | £3    | V      | Mustard  | 100  | 2   | 14  | 4   |
| Peas         | £2    | HV     | —        | 80   | 6   | 14  | 0   |
| Chilli dip   | £0.50 | V      | —        | 20   | 0   | 5   | 0   |
| Orange juice | £2    | V      | —        | 88   | 1   | 21  | 0   |
| Water        | £1    | HV     | —        | 0    | 0   | 0   | 0   |

The first two are mains, the next three are sides, and the last two are drinks. The slaw contains orange juice. Chilli dip is a condiment. H means Halal and V means both Vegan and Vegetarian. A dash means none declared, with allergen data provided. P, C, and F are grams of protein, carbs, and fat per serving.

### Chicken bowl options

Choose one base, Rice or Greens, and up to two different extras. The four rows below use estimated nutrition. The seven rows above use Feedr figures.

| Option        | Extra | Labels | Allergen | kcal | P   | C   | F   |
| ------------- | ----- | ------ | -------- | ---- | --- | --- | --- |
| Rice          | £0    | HV     | Sesame   | 176  | 4   | 40  | 0   |
| Greens        | £0    | HV     | —        | 40   | 2   | 8   | 0   |
| Extra chicken | £2    | —      | —        | 104  | 17  | 0   | 4   |
| Cheese        | £1    | Veg.   | Milk     | 56   | 5   | 0   | 4   |

Cheese carries only the Vegetarian label. Examples vary availability, credit, prices, or declarations without adding dishes.

**Default lunch** · Chicken bowl with Rice, Orange slaw, and Orange juice. £13 + £0 + £3 + £2 = **£18**. The total is ~774 kcal, ~37 g protein, ~107 g carbs, and ~22 g fat.

## A · Sign in and get back in

_I want to connect my Feedr account once so I can plan Monday’s lunch without giving fuelr my password every day._

### First use

**A1** Run `uv run fuelr login`. Enter your Feedr email and password at the prompts. fuelr hides the password, checks that it can renew the session, and shows your first name and company. Now run `uv run fuelr propose` to see Monday’s £18 lunch.

**A2** Run `uv run fuelr --help` or `uv run fuelr approve --help` to see valid inputs. An empty `ask` command or `approve Monday` prints usage help. `ask` also accepts separate words, as in `fuelr ask No drink on Monday`. Examples below use `fuelr` for `uv run fuelr`. A quoted request by itself means `fuelr ask "…"`.

**A3** {==Return on Monday.==}{>>Does this just mean "use any fuelr command again on Monday"?<<} fuelr renews the session and saves a replacement token if Feedr issues one. Sign in to a different Feedr account on the same Mac and proposals, personal preferences, and order decisions follow the account. The active sign-in changes.

### When a command stops

**A4** A wrong password, an extra authentication challenge, or a session Feedr cannot renew or identify prevents a new sign-in. For a missing, expired, or rejected session, run `fuelr login` again. If Keychain blocks access, review its prompt for Python.

**A5** {==A missing OpenAI key stops `propose`, the daily check, and ordinary `ask` requests, even with cached figures==}{>>Is it possible that the first time a missing OpenAI key would be caught then is during the daily scheduled run of propose? If so, should we catch it earlier? Ideally the OpenAI key is a piece of configuration, and it probably should be required to run the entire fuelr system, not just certain commands. Is this what's best for the user? Why or why not?<<}. Login, approval, and recognised Feedr profile reads work without it. A Feedr write can succeed even if a later recalculation needs the key. See F10.

**A6** If Monday’s menu cannot load, check connectivity or retry a temporary refusal. Invalid data, an API error, or an unreadable model answer can stop a command. Ctrl-C interrupts it. {==Check any earlier writes before retrying, especially O9–O11.==}{>>Is there a way to safeguard against this better so we don't have to rely on the user to check the writes before retrying? Relying on users is unreliable.<<}

### What stays on the Mac

**A7** Keychain holds the session token and configured API key. The local database keeps proposals, edits, order IDs and decisions, the fuelr profile, and reusable menu checks. fuelr does not save the password, chat history, or Feedr allergy and diet flags there.

_Code · cli.py main, login · core.py \_renew_saved_session · store.py · llm.py_

## P · Get lunch proposals

_I want a lunch for each open day that fits my credit and preferences so I can review the week before I spend anything._

### A new menu

**P1** Run `fuelr propose`. Each of the three days gets the £18 default lunch. No orders are placed. If only Monday is published, Monday appears alone. Run again as Tuesday and the following Monday open.

{==**P2**==}{>>Without examples, this story is very difficult for me to understand.<<} fuelr {==uses==}{>>"uses" in what sense?<<} the first delivery slot, the office’s local delivery date, and active items across its vendors. {==Days without lunch, publication, a slot, or open ordering are skipped==}{>>You mean on Feedr? What exactly do each of these items mean?<<}. A successful {==refresh==}{>>What is a refresh?<<} retires stale proposals and retains relevant order records. If nothing needs proposing, fuelr says so. Pending changes and website additions can still appear (O, W).

**P3** With no goals, the £13 bowl beats the £11 salad. Mains compete on their listed price, with menu order breaking a tie. The picker takes the first eligible choices needed to meet each minimum, here Rice, then checks the total price. {==It leaves optional extras off.==}{>>To come back to later: should it? Or would a better user experience be to add optional extras that help the user meet their goals? Nothing to change now, but want to brainstorm for when we begin suggesting changes to the user stories later.<<} {==A required choice can disqualify any item.==}{>>What does this mean? Like if a required choice pushes an item above the credit threshold it won't be ordered?<<}

**P4** With £16 credit on the first run, the bowl leaves £3. Peas and Water win together over slaw alone. {==fuelr favours a pair when counts are equal.==}{>>Should it? After the best user experience here, so tell me how you think this should work.<<} Otherwise it tries the category with fewer items first. It maximises spend within that choice, {==rechecks option costs==}{>>You mean the options for the main? If so, why does it recheck option costs for the main?<<}, and repeats without duplicating items. Chilli dip stays out unless requested.

### When there is no lunch

**P5** With £11 credit on the first run, only the salad fits. {==At £10 neither main fits. fuelr explains why, saves the empty proposal, and {==retries it later.==}{>>Is Feedr able to order a meal without a main? If so, would it be a better UX to try and add some sides/a drink?<<}==}{>>As a part of the scheduled run?<<} It never builds an automatic lunch from drinks and sides alone. You can still ask about that day. Choosing to skip it behaves differently (E12).

**P6** If the bowl sells out and salad rises to £19, the explanation can include both blockers. It distinguishes a menu without mains from one {==without the required labels==}{>>What required labels, what does this mean?<<}. For each matching main it reports the first failure across stock, allergens, {==local exclusions==}{>>Is this something the user said they didn't want for that day, or something else?<<}, cost, and required options. A zero or negative stock count means sold out. An absent count is treated as available. {==Positive stock is an availability check==}{>>What does this mean?<<}, with no guarantee that Feedr {==can supply a requested multiple==}{>>You mean the same of more than one item? Are you just talking about a main here? Or does this include sides and drinks as well?<<}.

_Code · core.py \_propose_lunches · feedr.py day_menu · picker.py \_pick_main, \_fill_credit_

## P · What changes on the next check

### Keep, replace, or retry

**P7** Run `fuelr propose` again after juice drops to £1. The same lunch now costs £17. {==Spare credit, a better item, or reordered bases alone leave valid picks intact.==}{>>Not to answer now, but should it? What would users expect to happen here, for propose to update the proposal or keep it the same, and why?<<} Separately, start with the £18 default and raise Rice to £1. Then fuelr can use Greens to keep the basket at £18.

**P8** If the bowl sells out, {==fuelr tries a main beside the existing sides and drinks first.==}{>>Should it, or would a user expect the meal to be built around the new main? Once again, why or why not?<<} Here salad, slaw, juice, and Peas cost £18. If no main fits beside them, it retries with the full credit. If fuelr chose the bowl and it returns, the replacement stays. An explicitly requested main can come back when eligible.

**P9** If slaw sells out, fuelr replaces its pick with Peas. Water also fits beside the juice, bringing the total to £18. If you specifically requested slaw, fuelr waits for it to return. The £15 bowl and juice remain, {==with Peas and Water suggested==}{>>Do you think it's confusing to effectively have two mechanisms, "proposals" and "suggestions" in fuelr? A proposal is effectively a suggestion, so do you think we should simplify things by having fuelr not wait for sold out items to return, and just replacing it with other items without the user having to confirm the swap? Why or why not?<<}. Drinks follow the same rule. A failed menu check leaves earlier proposals available.

### Apply restrictions to every item and choice

**P10** With both Vegan and Halal set, the salad, Peas, and Water have both labels. The slaw and juice lack Halal. An absent label fails a requirement even if the description sounds suitable. Without dietary settings, an unlabelled bowl can qualify.

**P11** With Sesame set, Rice is excluded. If the vendor also omits the allergen information for Greens or lists an unknown allergen there, the bowl cannot meet its base requirement. A declaration of no allergens is different from missing data. Without saved allergies, unknown or missing allergen data alone does not exclude an option.

**P12** Suppose Soybeans is now set on Feedr. If the saved bowl lists soybeans, milk, and an unknown allergen, the replacement explanation names only soybeans. A local food or drink exclusion can still rule out a choice. {==A new choice awaiting a relevant local check is withheld==}{>>What does this mean?<<}. Missing or invalid account flags, an unreadable menu, or an unknown item category can stop the run altogether.

_Code · core.py \_proposal_change · picker.py propose_lunch, find_reason_about_allergens_

## P · Set up the daily check

### Arrange the check

**P13** Run `uv run python -m fuelr.schedule install` from this checkout for a daily 09:00 check on this Mac. Repeat with `--time 08:30` to reschedule. It uses local time and that Python installation. Reinstall if it moves. Run `uv run python -m fuelr.daily` for one check now. Neither command orders lunch.

### What reaches your Mac

**P14** When Tuesday opens or Monday’s bowl sells out, expect one combined notification. It covers new days, changed picks, and changed quantities. A skipped day stays quiet. Use `fuelr propose` to review.

**P15** The daily job waits for active commands. A command started during it stops and asks you to review shortly. A failed check points to `fuelr login` or `fuelr propose` without exposing the underlying error in the notification. A failed notification leaves saved picks intact, {==with no repeat on an unchanged run.==}{>>What does this mean? Is there a repeat on a changed run?<<}

**P16** Run `uv run python -m fuelr.schedule uninstall` to stop checks. Repeat installs and removals are safe. Use a two-digit hour and minute from 00:00 to 23:59. Installation requires macOS and refuses to overwrite a symbolic link or unrelated job file. {==If loading a replacement fails==}{>>You mean a replacement daily schedule job via the install script?<<}, fuelr tries to restore the old job.

| Change since the last check    | What to expect                                                                                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tuesday’s menu opens           | A new lunch day to review                                                                                                                                                                                                                              |
| Rice is replaced by Greens     | A change even with the same main                                                                                                                                                                                                                       |
| New Rice ID with the same name | Still a change                                                                                                                                                                                                                                         |
| Both mains sell out            | {==No replacement==}{>>Does the user get notified of the no replacement? Also, see my question above on whether this is the correct UX.<<}, then silence until a change                                                                                |
| Salad comes back               | A new pick for the previously empty day                                                                                                                                                                                                                |
| Juice drops to £1              | {==Silence, as for nutrition or display order alone==}{>>Is this because the drop in price does not affect the lunch that fuelr would propose? If so then this makes sense, but if not flag what fuelr would propose as a result of the price drop.<<} |

_Code · core.py daily_proposals · store.py lunch_session · daily.py · schedule.py_

## Q · Understand a lunch

_I want to compare what I could eat with what fuelr chose, including the price and source of each nutrition figure._

### Ask about one day

**Q1** Run `fuelr ask "Show me the full menu for Monday"`. See the seven items by vendor and category, plus four bowl options. {==Prices and nutrition are per serving before options==}{>>What does this mean?<<}. {==Shared choice lists appear once.==}{>>What is a "shared choice list?"<<} {==The full menu shows option figures without surcharges==}{>>Should it have the surcharges for the options that have one? What's the expected UX from a user here?<<}. It leaves the lunch alone, even on a day awaiting website-order decisions.

**Q2** Ask “Which bases does Monday’s Chicken bowl come with, and how much is Extra chicken?” Expect Rice or Greens and a £2 extra. Ask about alternatives, descriptions, stock, vendor declarations, or the current basket. A question can include an edit. “Which base costs less? Give me Greens on Monday” should report the tie and change the base.

**Q3** The model is told to use the first Monday for “Monday”. “Next Monday” may need clarification between the 14th and 21st. Specify the date or week. {==Today and tomorrow use the office date==}{>>Not my local Mac date? Would that not be more correct? Or is there a reason not to do this?<<}. No day, several possible days, or an unavailable date prompts a choice. Only published, {==saved days==}{>>What's a "saved day"?<<} qualify. Run `propose` first if none exist.

**Q4** A saved day may be ordered, skipped, empty, or since closed. You can inspect an available menu, but closed ordering blocks edits. {==A missing slot gives no menu.==}{>>A missing slot where?<<} {==An empty menu gets its own message.==}{>>Meaning if the day is open for ordering but there is no menu, there is a message? Or does this mean something else?<<} Ambiguous or unknown items should {==prompt==}{>>prompt the user?<<} clarification. {==A general question may first require a website decision (W5)==}{>>I don't understand, what is an example?<<}. A message with no recognised question or change gets guidance.

### Where the answer comes from

**Q5** The full menu marks sold-out items and local exclusions on the item rows. {==Option rows have no exclusion markers==}{>>Does this mean the user cannot ask to exclude certain options? Shouldn't they be able to do this? What happens, for example, if one of the options is cheese, and the user has said they don't want to eat cheese on that day (assume the main has no cheese).<<}. {==Items outside Feedr preferences can appear.==}{>>What does this mean?<<} Use the full menu for numbers. {==The model answering a general question lacks the numeric nutrition table and your Feedr restrictions.==}{>>By design? Should it? Or should it have access to this information in order to be able to more effectively answer user quesitons? What's the most appropriate UX here? I guess you answer this below when you say follow up questions can have this information: is that correct, and if so, is this the best design? Why or why not?<<}

**Q6** Ordinary messages can go to OpenAI with today’s date and available days. Follow-up requests can include the menu, prices, credit, current lunch, earlier edits, saved fuelr profile, and the option groups needed. Unrecognised personal wording can go too. fuelr requests that OpenAI disable response storage. Use F1–F2 for private settings. A question alone makes no edit unless you also answer a website-order prompt.

_Code · core.py respond_to_message, \_ask_model_about_day · cli.py \_describe_full_menu_

## Q · Check the nutrition breakdown

### Follow the default lunch

**Q7** Run `fuelr propose`. Read the rows for Monday together. The price of Rice adds nothing to the total, but its estimated nutrition still counts.

| Monday       | Cost | kcal | Protein | Carbs  | Fat   |
| ------------ | ---- | ---- | ------- | ------ | ----- |
| Chicken bowl | £13  | 410  | 30 g    | 32 g   | 18 g  |
| Base · Rice  | £0   | ~176 | ~4 g    | ~40 g  | ~0 g  |
| Orange slaw  | £3   | 100  | 2 g     | 14 g   | 4 g   |
| Orange juice | £2   | 88   | 1 g     | 21 g   | 0 g   |
| Total        | £18  | ~774 | ~37 g   | ~107 g | ~22 g |

**Q8** An unmarked value came from Feedr. A tilde marks each estimate and the totals it affects. {==Choices==}{>>You mean choosing an option for a main? If so make this clear.<<} are added separately. If the vendor included Rice in the bowl’s figures, this can count it twice.

**Q9** Ask for “Two Orange juices instead of slaw on Monday.” The juice line becomes £4, 176 kcal, 2 g protein, 42 g carbs, and 0 g fat. Quantities multiply choices too. Totals use unrounded figures. One plain salad shows figures once. A narrow terminal stacks figures below names. Piped output and a non-empty `NO_COLOR` suppress styling.

### Missing data

**Q10** If slaw has calories, protein, and carbs but no fat, the remaining 36 kcal imply ~4 g fat. With more gaps, the model estimates shares of remaining calories, or the missing amounts when calories are absent. Known zeroes stay zero. {==Missing data for a kept website item or choice leaves known rows visible and the total unavailable.==}{>>What does this mean? Can you give an example?<<}

**Q11** Tuesday can reuse Monday’s figures and side classifications. fuelr checks for new choice names and refreshes exclusions after preference changes. It can send names, ingredients, descriptions, categories, available figures, and avoidance lists for missing checks. It does not send the account’s Feedr restriction flags. A vendor’s change under the same item ID may leave cached figures unchanged.

_Code · nutrition.py · menus.py MenuChecks · cli.py \_rows_of_lunch, \_nutrition_table_

## G · Personalise my picks

_I want fuelr to remember what I avoid and what I am aiming for, with the freedom to choose different goals for one day._

### Change my local profile

**G1** Run `fuelr ask "Show my profile"`. See foods, drinks, and goals, including empty lists. No open lunch is needed. Now ask “I don’t drink orange juice.” Review the full proposed profile and answer `y`. Monday’s drink becomes Water. The slaw stays and the lunch costs £17.

**G2** Start again and ask “Avoid orange juice as an ingredient in all food and drinks.” If recorded as a food, it excludes both juice and slaw. The bowl with Rice, Peas, and Water costs £16. A food exclusion also covers options. Avoiding Cheese leaves the bowl itself eligible. Check how the preview classifies your request. Ingredient matching uses a model and can miss ingredients. {==A day request cannot override a saved exclusion==}{>>So you're saying that, if I said earlier "I don't each cheese", but on pizza day, I say "It's okay for me to have cheese on pizza today", this would not work? If not, should it? Why or why not?<<} or Feedr restriction.

**G3** After G1, ask “I drink orange juice again” to clear that drink exclusion. Save several additions and removals together. Names ignore capitalisation. Other preferences remain. A repeated request with no effective change shows the existing profile without another save.

**G4** Ask “No drink on Monday. I don’t eat chicken.” The day’s edit uses the existing profile first. Decline the suggested Peas, then decline the profile change. Monday keeps the bowl without a drink. The standing change can still be offered if the day was ambiguous or the order needs a website decision.

### What a save does

**G5** Only `y` or `yes` in a terminal saves the preview. Enter, other input, end of input, or no interactive terminal declines. Nothing waits for confirmation in a later command. A day-specific edit needs no separate save.

**G6** Saving rechecks open, unordered proposals and shows changed lunches. Orders and skipped days stay put. Clearing an exclusion can bring a pick back. A failed check or concurrent change can block the save. Review the latest state and ask again. This protection applies to the local update. Feedr updates use F4–F10.

_Code · core.py \_read_profile_change, \_change_names, save_profile_change · menus.py_

## G · Choose by nutrition goals

### Set the aim and its scope

**G7** Ask “Aim for 150 g protein a day” and save. Lunch aims for 50 g. Salad, slaw, Peas, and juice give **49 g for £18**. You can target an amount, maximise, or minimise calories, protein, carbs, and fat. A goal steers a choice. A hard cap or a fibre goal is unsupported.

**G8** After G7, ask “{==Minimise carbs on Monday==}{>>If I understand correctly, this then becomes goal #1 for the day. But is 50g of protein still a #1 goal too since it's the standing goal? How would a normal user expect this situation to work?<<}.” Monday gets the bowl with Greens, Extra chicken, Cheese, and Water at £17 and ~40 g carbs. Tuesday keeps the standing goal. Day goals rank ahead of all standing goals and replace the same nutrient for that day. “Aim for 50 g protein at lunch on Monday” becomes 150 g per day. “Use my usual goals on Monday” clears day goals.

**G9** Ask “Maximise protein first, then minimise calories.” Change just an amount or a priority, tie two goals, or remove a named goal. A new goal defaults to priority one. Existing priorities carry over unless changed. Trying to reprioritise a goal that does not exist or making contradictory changes can stop the request.

### Why this combination wins

**G10** With only “Minimise calories on Monday”, the bowl with Greens starts at ~450 kcal. The picker continues even past a target if more fits. Here it reaches ~586 kcal with Cheese, Water, and Peas at £17. It compares mains with required choices first, then considers up to two additions per round, {==including two sides or paid extras==}{>>At what point will it consider paid extras? After sides and drinks have already been chosen? At the same time, by e.g. menu order? Something else?<<}. A single can compete if nothing fits beside it.

**G11** Targets favour closeness. Higher or lower aims favour the named direction. Scores use the lunch share of a stated amount or the average menu main for that nutrient. Equal priorities add together. A lower priority can choose within 10% of the best preceding score. An exact target score of zero leaves no room to trade. For example, if protein comes first, 40 g sets a 36 g threshold for a lower priority when maximising. The bowl with Rice has only ~34 g.

**G12** Known totals beat unknowns. Ties or wholly unknown totals use the existing order of {==candidates==}{>>What candidates, what does this mean?<<}. Mains favour price then menu order. Additions favour balance, then spend, then order. Requested counts come first. Kept items count in the comparison. See E9–E10 for switches.

_Code · goals.py · ranking.py Ranking · picker.py \_choose_option_choices, \_fill_by_goals_

## F · Update my Feedr settings

_I want to review the actual settings on my Feedr account, approve an exact change, and see what it means for my lunches._

### Inspect or change the account

**F1** Ask “What dietary restrictions can I set?” for the complete list, even when signed out. Ask “Show my Feedr profile” to read {==both groups==}{>>You mean both allergens and dietary restrictions? A lot of your sentences assume context the user reading this may not have, so stop doing this.<<} from the signed-in account. An empty group reads “None”. fuelr recognises these requests locally without a menu or model.

| Editor numbers | Settings in selection order                                |
| -------------- | ---------------------------------------------------------- |
| 1–5            | Celery, Cereals containing gluten, Crustaceans, Eggs, Fish |
| 6–10           | Lupin, Milk, Molluscs, Mustard, Tree nuts                  |
| 11–14          | Peanuts, Sesame, Soybeans, Sulphites                       |
| 15–19          | Vegan, Vegetarian, Halal, Kosher, No added refined sugar   |

**F2** Run `fuelr ask "Edit my Feedr profile"`. An `[x]` marks a selected setting. Choose `17` to preview switching Halal on or off. Enter, Ctrl-D, an invalid selection, {==several numbers==}{>>Should users be able to enter several numbers if they want to select or deselect multiple options at once? Also is this the best UX? Should the user be allowed to use the arrow keys and then press Enter on the options they want to select or deselect instead (or something better)?<<}, or no terminal leaves settings alone. Selecting by number keeps the setting name out of the command line.

**F3** Alternatively ask “I’m allergic to sesame and mustard” or “I’m no longer vegan.” A direct change can add or remove multiple recognised settings in one group. “Soy” maps to Soybeans. “Nuts” needs clarification. Unknown names, intolerances, and mixed allergy and lunch requests can direct you to the editor {==without a partial save==}{>>without a partial save of what?<<}. Send each group and direction separately. An unchanged selection needs no write.

**F4** Review additions, removals, unchanged settings in that group, and the resulting list. Only `y` or `yes` at **Update your Feedr profile?** authorises the write. fuelr checks the account and flags again, stops on a mismatch, updates the one group, and reads both back. It never retries the write automatically. {==A lost reply can still be verified==}{>>How? What does "be verified" mean?<<}. If verification fails, check Feedr before trying again.

_Code · profile_requests.py parse_request · cli.py \_answer_feedr_request · core.py save_feedr_profile_change_

## F · Review the effect on lunch

### Open proposals

**F5** Choose `17` in F2 and confirm Halal. Monday changes to Lentil salad, Peas, and Water for **£14**. Removing it through the same editor restores the **£18** default. Both directions recalculate all {==saved, published==}{>>What's the difference between saved, published, and open proposals? You're using terminology you have not defined.<<}, open proposals without orders, including ones with no eligible main. If all three days are open and untouched, each switch reports {==three recalculated and three changed==}{>>What's the difference between recalcuated and changed?<<}.

**F6** Confirm Sesame instead. Greens replaces Rice and the price stays £18. Mustard alone rules out slaw, so Peas and Water join the bowl and juice. Soybeans rules out the bowl. Kosher leaves no eligible main. Confirming Milk alone leaves the default unchanged because Cheese was never chosen. fuelr shows {==the count==}{>>The count of what?<<} and only the changed lunches, or says there are no open proposals.

**F7** Ask “No drink on Monday” and decline Peas before switching Halal on and off. On removal the slaw can return, but the drink stays out. Explicitly chosen mains stay if eligible. Automatic mains compete again {==around the items the edit retained==}{>>Why does the "edit retain" items? Shouldn't the whole lunch be recalcuated? Or this that bad UX? Or have I misunderstood?<<}. Skipped days and pending edits to orders stay untouched. An ordinary refresh after an external website change follows P7–P9.

### Placed orders and {==incomplete checks==}{>>What's an "incomplete check"?<<}

**F8** Suppose the default is already ordered. Confirm Sesame. Expect a warning for **Chicken bowl (Rice)**. fuelr checks actual ordered items and selected options, even after closing or on website orders. A pending switch to Greens does not hide the Rice warning. Stock, credit, and unchosen options are irrelevant. Clearing the last restriction needs no conflict check.

**F9** Missing required labels and incomplete allergen data can trigger warnings (P10–P12). A missing menu or item can prevent a check. If two choices are named Rice, fuelr flags the ambiguity. Warnings use the remaining restrictions even when you removed one. A failed request for Monday still allows Tuesday’s warnings. Review flagged orders on Feedr. This check never places, cancels, or repairs an order.

**F10** If a check fails after verification, the profile is already live. A failed proposal recalculation leaves the previous lunches saved. Run `fuelr propose` before approving and review what still fits. This routine check may keep valid picks. It does not replay a failed recalculation.

_Code · core.py \_recalculate_pending_lunches · order_checks.py check_orders · store.py save_refreshed_lunches_

## E · Edit one lunch

_I want to change Monday’s lunch without disturbing Tuesday or losing the parts of Monday I still want._

### Change the basket

**E1** Ask “Swap Monday’s main for Lentil salad.” The slaw and juice stay. {==Decline Peas==}{>>Why was peas offered? Is it not another side? the user asked about mains, not sides. Is it because there is extra budget for another side?<<} and the saved lunch costs £16. “No Chicken bowl on Monday” lets fuelr choose the alternative. {==If the requested salad has sold out, the bowl can stay==}{>>Even after the user said "no chicken bowl on Monday"? Is this the best UX? What would a typical user expect here?<<}. To keep a specific main, name it. With £24 credit, “On Monday keep the bowl and add the salad too, no sides or drinks” gives both mains.

**E2** Ask “Give me two Waters instead of Orange juice on Monday.” The bowl, Rice, slaw, and two Waters cost £18. Quantities are totals. Starting from the default, “Another Orange juice on Monday” means two. Remove a named item, ask for zero, or ask for it again to reverse the exclusion.

**E3** “Another side instead of the drink on Monday” gives slaw and Peas with the bowl for £18. “Two drinks and no sides on Monday” gives juice and Water for £16. Asking for three drinks that way reports the shortage. A category count uses distinct available picks. To repeat one item, specify its quantity.

**E4** When reducing a count, items named in the new edit take precedence, followed by whole website items you keep, earlier explicit choices, and automatic picks. Quantities count towards {==the limit==}{>>You mean the credit limit?<<}. An {==excess website line==}{>>What is this?<<} can be marked for cancellation (W7).

### Make room or accept a shortfall

**E5** “Add Peas on Monday” leaves the default lunch intact and explains that £0 remains. Asking for two juices while keeping slaw leaves only £2 for the £4 request. {==fuelr can offer one instead==}{>>And then the user confirms or rejects or something?<<}. “Two Orange juices instead of slaw on Monday” costs £17. The main and {==retained items==}{>>What do you mean by "retained items"?<<} take priority over a new side or drink.

**E6** “Chilli dip instead of Orange juice on Monday” gives the bowl, slaw, and dip for £16.50. You can explicitly request a condiment. Other eligibility checks still apply. {==Decline Water==}{>>Wait was the user asked about water? If so, why?<<} to leave the credit unused.

_Code · core.py \_apply_change, \_keep_lunch · picker.py propose_lunch, \_fill_credit_

## E · Choices, suggestions, and resets

### Choose the details

**E7** Ask “No drink on Monday”, decline Peas, then ask “Use Greens and add Extra chicken to Monday’s bowl.” The bowl and slaw cost £18. A later base change keeps the extra. “No extras on Monday” clears it. A main upgrade can displace an automatic drink. {==Adding Cheese to the default replaces juice with Water.==}{>>How? By asking the user and having them confirm?<<}

**E8** Request Rice and Greens together on Monday. The base allows one, {==so the first valid selection wins==}{>>Is the user notified of this? Are they asked to confirm? Does the change just happen? What is the best UX here?<<}. Required groups fill missing choices up to their minimum. An unavailable or excluded choice can be explained and replaced. If no base works, fuelr tries another main. If the vendor removes the requirement altogether, the bowl can stay without a base. If you have Milk set on Feedr, asking for Cheese leaves it off and explains why.

### Decide on suggestions

**E9** “No drink on Monday” leaves £2. Enter `y` to add Peas, or press Return to leave the £16 lunch. If you declined Peas, ask “Maximise protein on Monday.” Then fuelr can switch its bowl to salad, retain slaw, announce the switch once, and offer Peas. An explicitly kept bowl stays if eligible.

**E10** Start with a goal to minimise fat while salad is sold out. When it returns, ask “No drinks on Monday.” fuelr can offer the £11 salad with ~6 g less fat while keeping Peas. Accept to make it your choice. Decide separately whether to add slaw. A switch is offered only if the rest still fits.

{==**E11**==}{>>Without examples, this story is very difficult for me to understand.<<} Only `y` or `yes` accepts an offer. {==A changed proposal or price can block a switch==}{>>What does this mean?<<}. Declining a switch still allows a separate offer of sides and drinks. A suggested side that sells out is explained. No fitting addition means no question. Outside a terminal or on `propose`, offers never add items by themselves.

### Pause or start over

**E12** “No lunch on Monday” persists. “Lunch after all on Monday” restores earlier edits. Naming an item can reopen the day too. {==“Go back to the original lunch on Monday” clears day edits and goals==}{>>Clearing day edits makes sense. Does it make sense to also clear day goals? I'm not convinced, but maybe this is the best UX, I'm not sure.<<}, then picks again with current availability and standing goals. “Start again without juice on Monday” applies a new edit after the reset. {==Reset alone gives no goal-change message==}{>>Wait when DOES the user see a goal-change message? Have you mentioned that before?<<}. See O6 for orders.

_Code · core.py \_change_lunch_of_day, \_accept_suggestion · cli.py \_show_reply_about_day_

## O · Authorise an order

_I want to decide which lunches to order, know what will change on Feedr, and see what actually happened for each day._

### Choose the scope

**O1** Run {==`fuelr approve 14`==}{>>Would it be better UX to design the API in such a way that the input date is always unambiguous, even across months, but still keep it easy for users to provide this input somehow?<<} to order Monday’s bowl, Rice, slaw, and juice. With the example prices and successful confirmation, £18 is paid by credit. **There is no second confirmation for a normal order.** Read each result, including any personal charge Feedr reports.

**O2** Run `fuelr approve 15 14 14` to approve Monday and Tuesday once each, in date order. Numbers are days of the month. If the same number is available in two months, the first qualifying date wins. Including an unavailable number such as `16` stops the whole selection before any order.

**O3** With no day, `fuelr approve` processes all pending orders, edits, and cancellations. It skips unchanged placed orders and {==empty unplaced days==}{>>What is this?<<}. {==A named empty day==}{>>What is this?<<} with no order is unavailable. A named ordered day can show or {==reconcile==}{>>How?<<} an order. With nothing pending, fuelr says so. Review website additions first (W5).

### Checks before sending the order

**O4** Let the price of Rice rise to £1 after the £18 proposal. Approval blocks the £19 lunch. Run `fuelr propose` to review a new pick. Approval never substitutes Greens on its own. A price change within credit can go through. {==Choices can move in the list==}{>>What does this mean?<<} if their saved identities remain valid.

**O5** If Monday disappears, closes, {==loses its slot, or becomes unpublished,==}{>>What's the difference bewteen these two?<<} approval stops for that day. New items must still be in stock, eligible, and within credit. If your local profile changed and an addition needs checking, {==run `propose` before approving again==}{>>Is the user told to do this?<<}. A removed choice, a newly mandatory extra, or a tighter limit can block it. Approval uses saved checks without an OpenAI request.

**O6** Ask “No lunch on Monday” after ordering. The order stands until approval. Approve to cancel every cancellable item, including kept website items. If even one required removal cannot be cancelled, the precheck stops the whole change. {==**An empty edit==}{>>What is this?<<} can also cancel a fuelr order.** Ask “None of the mains on Monday” after ordering the default. {==Approving the empty result cancels the bowl, slaw, and juice==}{>>Is this because this is how Feedr works? If not, is this the best UX? Why or why not?<<}.

_Code · core.py approve_lunch_proposals, \_select_lunch_proposals, \_approve_lunch_proposal_

## O · Change an order or recover

### What stays ordered

**O7** After ordering the default, ask “Greens instead of Rice on Monday.” Review the change with `fuelr propose`, then run `fuelr approve 14`. fuelr cancels the Rice bowl and orders the Greens bowl. Slaw and juice stay ordered. A changed quantity also replaces the line. Dropping juice alone requires only cancellation. Undoing the edit before approving can leave nothing to do.

**O8** When approving the change in O7, {==an existing line matches on item, quantity, and choice names regardless of choice order.==}{>>What does this mean?<<} {==A matching line can stay even when sold out and keeps its actual credit cost.==}{>>Is this what a user would expect? Why or why not?<<} Before cancelling, fuelr checks the replacements and whole budget, including quantities, options, credit released by cancellations, and retained website items.

### Read the outcome for each day

**O9** Start with the default order. Ask to swap Monday’s bowl for salad and decline Peas. Approval cancels the bowl before ordering the salad. If a cancellation fails or Feedr refuses the replacement, earlier cancellations can stand. {==Review the listed removals and check Feedr==}{>>Is the user explicitly told to do this? I want to know how fuelr currently works, not what I should or should not be doing!<<}. A session refusal can require login. A failed Tuesday request never rolls back a successful Monday.

**O10** If Feedr explicitly rejects a new order, read the reason and resolve it before retrying. If the request or progress reply is lost, unreadable, unknown, or still pending after polling, {==**check Feedr before another approval**==}{>>Once again, don't tell me what to do, tell me how fuelr works! Is the user told this?! It's unclear!<<}. An unconfirmed order may have gone through.

{==**O11**==}{>>Very difficult to understand this without examples!<<} On a later read, fuelr compares unconfirmed items with the actual order, excluding previously answered website lines. A complete match avoids a duplicate. Missing picks can remain pending for another approval. A confirmed order with an unreadable receipt or missing IDs can still be placed. Check the reported cost or verify it on Feedr.

**O12** If approving several days, read the outcome printed for each one. A day-specific refusal can let the next day proceed. A connection or application error can stop the remaining run. A normal command exit alone does not establish that all lunches were ordered.

_Code · core.py \_change_order_of_day, \_read_order_of_day · feedr.py place_order · cli.py approve_

## W · Reconcile website orders

_I want fuelr to recognise orders I placed or changed on the website so I can keep the right items and avoid ordering them twice._

### I ordered on the website first

**W1** Order just Water on Feedr for Monday. Run `fuelr propose`. Water becomes that day’s lunch. {==No competing proposal appears.==}{>>Is this what a user would expect? Why or why not?<<} Bulk approval leaves it alone. {==`fuelr approve 14` can show it==}{>>What does this mean?<<}. {==A website checkout between proposal and first approval also prevents ordering the stale proposal==}{>>Example?<<}.

**W2** Continue W1. Ask “Add Peas on Monday.” Decline other suggestions and approve. Water and Peas cost £3. {==No automatic main appears==}{>>Does Feedr allow this?<<}. You can add or swap a main explicitly, cancel Water, or leave a drink alone. {==Reset keeps the website items==}{>>Does this mean cancel them on the website?<<}. Later website additions are kept automatically, even after fuelr adds something. A new item on the website counts against the credit available for pending changes.

### Compare the same £1 Water

| Situation                                     | Effect on the lunch                                                                                                                | What to do                                                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Water was the first order on Feedr            | No new lunch for that day                                                                                                          | Ask to add Peas, then approve                                                                                      |
| Water followed a fuelr order                  | {==An item waiting for an answer==}{>>What does this mean for the end user? Are they notified of this? What do they need to do?<<} | Decide whether to keep it (W5)                                                                                     |
| Water was cancelled, with Peas still ordered  | No automatic replacement on an unchanged order                                                                                     | Ask for Water again if wanted                                                                                      |
| Water was ordered after fuelr cancelled lunch | A new website order takes precedence                                                                                               | {==Review with `approve 14`==}{>>Why is the approve command being used for review? That seems counterintuitive.<<} |

### When the website replaces an order

**W3** Approve the default lunch, ask for no lunch, and approve the cancellation. Order Water on Feedr afterwards. The earlier skip does not cancel the new order. If all known fuelr items disappear and only website items remain on a settled day, those items become the lunch.

_Code · core.py \_read_order_of_day, \_save_lunch_ordered_by_user · store.py save_lunch_proposals_

## W · Handle changes after a fuelr order

### Decide about website additions

**W4** Ask for no drink, decline Peas, and approve the £16 Monday lunch. Add Water on the website. {==`fuelr propose` shows the unanswered item in place of the usual basket==}{>>Just the "unanswered item" (whatever this is, presumably the water?), or does it also show the basket with the water?<<}. Now bulk approval can find it. {==A named approval==}{>>What is this? Using the verb "named" is very confusing!!<<} can discover it sooner.

**W5** Continue W4. Ask a Monday question or approve the day. Enter keeps Water and brings the total to £17. {==Two separate Water lines get two questions. One line for two gets one.==}{>>No idea what this means.<<} Keeping both costs £18 in total. Only `n` or `no` declines. In `ask` that stages cancellation. In `approve` fuelr attempts cancellation immediately. Viewing just the full menu bypasses the questions.

**W6** If you press Ctrl-D at W5 or have no terminal, {==the unresolved day waits==}{>>Waits for what?<<}. {==A new item arriving during the questions can trigger another question==}{>>How?<<}. {==Vanished lines==}{>>What are "vanished lines"?<<} drop out. Other days can still be approved.

**W7** After keeping Water in W5, “Two Waters on Monday” adds just one. Kept items count towards credit, goals, and quantities. Reducing a two-Water line to one or changing a kept bowl’s base requires cancelling and replacing that line on approval. A kept main prevents an automatic second one. {==“Cancel Water on Monday” can reverse a keep==}{>>What is "a keep"?<<}. {==Asking for the identical line again==}{>>But users dont ask for "lines", they ask for meal products? I'm confused.<<} before approval can keep it without reordering. {==Reset==}{>>What is this? Going back to the first proposed lunch?<<} respects earlier website decisions.

### Handle website cancellations

**W8** Cancel juice on the website after the default order. Ask to add Peas and approve. The bowl and slaw stay for an £18 total with Peas. Juice stays off, even if you had set a drink count. You can request it again. If you cancelled the main and kept another item, a subsequent edit can leave lunch without a main.

**W9** Cancel the entire unchanged default order on the website. Named approval can report the empty day. The next proposal can pick the bowl again. If you had already saved an unapproved change to salad, approval can still place the edited lunch. Check for pending changes before approving.

_Code · core.py \_split_order_of_day, \_remove_cancelled_picks · cli.py \_ask_whether_to_keep_items_
