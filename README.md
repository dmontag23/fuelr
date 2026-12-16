# fuelr

Picks and orders your weekly Feedr lunches.

Feedr has no public API, so fuelr uses the API of Feedr's web app.

## Install

fuelr runs on macOS and needs [uv](https://docs.astral.sh/uv/). fuelr uses OpenAI's API. In a terminal, run

```sh
brew install uv
uv tool install git+https://github.com/dmontag23/fuelr
uvx keyring set fuelr openai-api-key
```

The last command asks for an OpenAI API key and saves the key in the macOS Keychain. To replace the key, run the last command again.

### Daily check on macOS

After signing in with `fuelr login`, you can have fuelr check Feedr each day at **9:00 am local time**. Run this once from the Mac account that uses fuelr.

```sh
"$(uv tool dir)/fuelr/bin/python" -m fuelr.schedule install
```

This installs a launchd job for your account. To set a different time, repeat the command with `--time 08:30`. The job uses the Python installation that ran the command. Run the installer again if you move or replace that installation.

The check proposes lunches as new days open, including when a week appears one day at a time. It checks existing proposals against the latest menus, credit, and preferences. A macOS notification tells you about new days, replacements, or a failed check. Unchanged lunches stay quiet. Allow notifications if macOS asks. If a notification fails, fuelr keeps the new proposals and does not repeat the alert on an unchanged run.

Run `fuelr propose` to review, and use `fuelr ask` for changes. **Only `fuelr approve` places or cancels orders.** The daily check waits for commands in progress. If a command starts during the check, fuelr asks you to review the lunches once the check finishes.

To run the job now and inspect its status, use

```sh
launchctl kickstart "gui/$(id -u)/com.github.dmontag23.fuelr.daily"
launchctl print "gui/$(id -u)/com.github.dmontag23.fuelr.daily"
```

Once the job finishes, look for `last exit code = 0`. If the check failed, run `fuelr propose` in a terminal to see the error. To remove the daily job, run

```sh
"$(uv tool dir)/fuelr/bin/python" -m fuelr.schedule uninstall
```

## Use

```sh
fuelr login
```

Asks for your Feedr email and password, signs you in, and saves the session.

```sh
fuelr propose
```

Proposes a lunch for each open day without an order. With no goals, fuelr picks the most expensive main that fits your credit, then adds sides and drinks in balanced pairs where possible.

With goals, fuelr compares mains with their required choices. It aims for one third of each daily target at lunch, so 150 g of protein a day means 50 g at lunch. A goal to maximize or minimize a nutrient favours more or less of it. When you give no amount, fuelr uses the average main on that day's menu to compare different nutrients.

Goals at the same priority count together. A lower priority decides between lunches within 10% of the best score at the preceding priority. If mains still tie, the higher price wins, then the earlier main on the menu.

After picking the main, fuelr compares sides, drinks, and paid extras such as extra chicken. It looks up to two additions ahead and keeps filling the basket as long as something fits, even if that takes lunch past a target. Goals take priority over balancing sides and drinks, and the lunch always stays within your credit.

fuelr leaves out sides you would eat only with other food, such as sauces, dips, dressings, and garnishes. It also checks the foods and drinks you avoid. A food applies to everything, including drinks. If you avoid dairy, fuelr leaves out milkshakes. If you avoid drinking orange juice, it can still pick a dessert made with orange juice.

fuelr checks the allergens and dietary labels the vendor declares against your Feedr profile. The same checks and your saved food and drink preferences apply to options. Without goals, fuelr takes the first fitting required choice and leaves optional extras out.

Each proposed lunch shows calories, protein, carbs, and fat for each item and selected option, followed by the total. The figures include the quantity shown. For a single item with no options, fuelr prints the figures once. In a narrow terminal, the figures appear below the names.

Feedr supplied the unmarked figures. A `~` means fuelr estimated that figure or part of that total. For example, `495 kcal · ~30 g protein · ~60 g carbs · ~15 g fat` means Feedr supplied the calories. fuelr adds selected options separately, so check whether a vendor already includes a base or garnish in its figures. If an item or choice from an existing order has no figures, fuelr shows what it knows and marks the total unavailable.

An OpenAI model checks the foods, drinks, and sides and estimates missing figures. For those checks, fuelr sends the model the relevant item names, categories, descriptions, ingredients, available nutrition figures, option names, and your saved lists of foods and drinks. It reuses the results on later menus.

When no main on a day's menu can be proposed, fuelr says why. fuelr saves the proposals and does not place any order.

Routine checks with `fuelr propose` and the daily job keep each lunch, including its option choices, while it still fits. A new main, a cheaper side, or a change to the menu order leaves the proposal alone. If something sells out or no longer fits, fuelr tries to replace it while keeping the rest of the lunch. You can change your goals or ask for a fresh pick with `fuelr ask "Go back to the original lunch on Thursday"`.

For a day whose lunch fuelr has ordered, `fuelr propose` shows each item that you have since ordered for that day on Feedr's website, and `fuelr approve` asks whether to keep it.

When you order for a day on Feedr's website, and fuelr has not placed an order on that same day, `fuelr propose` proposes no lunch for that day. The items that you ordered become that day's lunch, which you can change with `fuelr ask`.

```sh
fuelr ask "<message>"
```

Use `ask` to see or change your fuelr profile, even when there are no lunches to order.

- `fuelr ask "Show my profile"`
- `fuelr ask "I don't eat pork or drink orange juice"`
- `fuelr ask "I aim for 2,000 kcal and 150 g of protein a day"`
- `fuelr ask "Maximize protein first, then minimize calories"`
- `fuelr ask "I eat pork again. Remove my calorie goal"`

fuelr shows exactly what it would save. Type `y` or `yes` in the terminal to save it. You can keep separate lists of foods and drinks you avoid, and set daily goals for calories, protein, carbs, and fat. You can aim for a particular amount, as much as possible, or as little as possible, and say which goals matter most.

After you confirm a change to foods, drinks, or goals, fuelr checks your open, unordered proposals again and shows the lunches that changed. It leaves existing orders alone.

For a goal on just one day, run `fuelr ask "Maximize protein on Thursday"` or `fuelr ask "Aim for 50 g of protein at lunch on Thursday"`. The day's goals come first and replace your usual goals for the same nutrients. Use `fuelr ask "Use my usual goals on Thursday"` to clear them. These requests leave your saved profile alone.

When you change goals, fuelr can switch a main it picked and tells you what changed. On days where you edited the items, the new main must fit alongside the rest of the lunch. If you chose the main or explicitly asked to keep it, fuelr keeps it as long as it still passes the checks. For edits unrelated to goals, fuelr asks before switching to a better main, then offers any sides and drinks that fit.

### Feedr allergies and dietary preferences

To view or edit the settings on your Feedr account, run

```sh
fuelr ask "Show my Feedr profile"
fuelr ask "What dietary restrictions can I set?"
fuelr ask "Edit my Feedr profile"
```

The editor lists the 14 allergens and five dietary preferences supported by Feedr. An `[x]` marks an active setting. Choose a number to preview switching that setting on or off. Press Enter to cancel. The editor keeps the name of the setting out of your shell history.

You can also ask directly, for example `fuelr ask "I'm allergic to peanuts"`, `fuelr ask "Remove sesame from my Feedr allergies"`, `fuelr ask "I'm now vegetarian"`, or `fuelr ask "I'm no longer vegan"`. Ask about allergies and dietary preferences separately. Feedr has separate settings for peanuts and tree nuts. If you just say "nuts", fuelr asks you to choose.

Check the proposed additions, removals, and remaining settings. Only `y` or `yes` at **Update your Feedr profile?** saves a change. fuelr reads the account again before saving, stops if it has changed, and verifies the result on Feedr.

- **Open proposals** are recalculated whenever you add or remove a restriction through `fuelr ask`. fuelr considers newly eligible mains, options, sides, and drinks using your goals and credit. It respects your edits and skips days you asked to leave out. It reports how many lunches it recalculated and shows the ones that changed. If no main fits, fuelr clears the proposal and explains why.
- **Placed orders** stay unchanged. fuelr flags conflicts and any items or options it cannot check, including orders placed on the website. Review these orders on Feedr. If a check fails after the update, the settings are already saved. Run `fuelr propose` to refresh pending lunches.

The settings on Feedr are separate from your local food and drink preferences. For example, "I don't eat peanuts" changes your fuelr exclusions. It never sets a Feedr allergy. The model's reading of vendor descriptions can miss ingredients. The Feedr checks use the vendor's declarations for each item and option.

### Menus and lunch changes

After `fuelr propose`, run `fuelr ask "Show me the full menu for Thursday"` to compare the day's mains, sides, drinks, and options. The menu shows figures per serving and prices before options. It includes sold-out items and items outside your preferences. Viewing the menu leaves your proposal and order unchanged.

To ask about a menu or change a lunch, name the day. You can include a local fuelr profile change in the same message. Your change to the lunch still applies if you decline the profile change. Send Feedr settings requests separately.

- `fuelr ask "What other mains are there on Tuesday?"`
- `fuelr ask "Swap the main for the beef on Tuesday"`
- `fuelr ask "Two lemonades on the 17th"`
- `fuelr ask "Another side instead of the drink on Wednesday"`
- `fuelr ask "Which bases does the steak come with on Tuesday?"`
- `fuelr ask "Focaccia instead of the greens with the steak on Tuesday"`
- `fuelr ask "Go back to the original lunch on Tuesday"`
- `fuelr ask "No lunch on Thursday, I'm out with friends"`

fuelr keeps each change for its day, so `fuelr propose` makes that day's lunch with the change again. A change keeps the rest of the lunch as you saw it, the main included, and fuelr adds nothing that you don't ask for. When a change leaves credit, `fuelr ask` lists the sides and drinks that fit it and asks whether to add them. `fuelr propose` lists them too, and fuelr adds them if you ask. An item or an option that you ask for still has to pass the checks of your Feedr profile and fit the credit that the rest of the lunch leaves, and fuelr says why when it does not. To make room, say what the item replaces, for example `fuelr ask "Another drink instead of the slaw on Wednesday"`.

When a main becomes unavailable, fuelr tries to find another main. It also tries to replace a side or drink it picked. A replacement stays in the proposal while it still fits. If you explicitly requested an item, fuelr keeps trying to include it when it comes back. It leaves out a side or drink you requested while it is unavailable.

You can also change a lunch that fuelr has ordered, or ask for no lunch that day. Your order on Feedr stays as it is until you run `fuelr approve` for the day.

If you cancel part of an ordered lunch on Feedr's website, fuelr keeps the items that are still ordered. For example, if you cancel your lemonade and then ask for a side, fuelr adds the side without ordering the lemonade again. You can ask for the lemonade again if you change your mind.

When a lunch that fuelr has ordered also has items that you ordered on Feedr's website, `fuelr ask` and `fuelr approve` first ask whether to keep each item. An item that you keep is part of the lunch and counts against your credit, and fuelr makes the rest of the lunch around it. fuelr cancels an item that you don't keep, and you can cancel a kept item later, for example `fuelr ask "Cancel the Coke on Thursday"`. fuelr asks once for each item.

For a day on which you ordered on Feedr's website, and fuelr did not place an order on that same day, the items that you ordered are that day's lunch. You can change that lunch like any other, for example `fuelr ask "Cancel my Coke on Thursday"`, `fuelr ask "Add a side on Thursday"`, or `fuelr ask "Swap my main for the beef on Thursday"`. fuelr keeps without asking each item that you order for that day on Feedr's website, and adds only what you ask for: no main, side, or drink of its own, even after you cancel your main.

fuelr handles the editor and recognised Feedr settings requests locally. Other `ask` messages, including unrecognised phrasing, can go to OpenAI with today's date and the lunch dates you can ask about. Use the editor to keep sensitive details out of your message. For the full menu, fuelr runs any missing menu checks and prints the figures itself. For other questions and changes about a lunch, it also sends the day's menu, credit, lunch, earlier changes, the relevant options, and your saved fuelr profile. fuelr never sends OpenAI the allergies or dietary preferences it reads from Feedr.

```sh
fuelr approve
```

Orders every proposed lunch. To order only some of the lunches, name their days of the month: `fuelr approve 17 21` orders the next lunches on the 17th and the 21st.

Before fuelr orders a lunch, fuelr reads the menu of the day again. fuelr does not order a lunch that it would no longer propose, for example because the main has sold out or the lunch now costs more than your credit, and does not order the proposed lunch of a day on which you have since ordered on Feedr's website. For each lunch, fuelr says what it ordered and what your credit paid, or why it did not place an order.

For a lunch that fuelr has ordered and that you have changed with `fuelr ask`, `fuelr approve` changes your order on Feedr: fuelr cancels the items that the changed lunch no longer has, and orders the items that it adds. fuelr says which items it cancelled. After you ask for no lunch on a day, `fuelr approve` cancels every item of that day's order, the items that you kept included.

For a lunch that fuelr has ordered, `fuelr approve 17` asks whether to keep each item that you have since ordered for that day on Feedr's website, and cancels straight away an item that you don't keep. `fuelr approve` with no day does this for each day on which `fuelr propose` showed such an item.

For a day on which you ordered on Feedr's website, and fuelr did not place an order on that same day, `fuelr approve` orders and cancels what you asked for with `fuelr ask`, and otherwise leaves the day as it is. `fuelr approve 24` shows the items that you ordered for the 24th.

Once `fuelr approve` has cancelled your lunch, you can place a new order for the same day on Feedr's website. The earlier request for no lunch does not apply to the new order.

## What fuelr saves on your Mac

- The optional daily schedule lives in `~/Library/LaunchAgents/com.github.dmontag23.fuelr.daily.plist`. It contains the Python command and time. The job and the CLI use `fuelr.lock` next to the database to keep their runs apart.
- **Keychain:** two items with the service name `fuelr`. fuelr uses the item with the account name `feedr-refresh-token` to renew your Feedr session without your password, and the item with the account name `openai-api-key` to use OpenAI's API. macOS may ask whether Python can use an item. Choose Always Allow.
- **Database:** `~/Library/Application Support/fuelr/fuelr.db`, a SQLite file with the proposed lunches, the changes that you asked for with `fuelr ask` and the lunch that each change kept, Feedr's ids for the items that fuelr ordered, your answers about the items that you ordered on Feedr's website, the days on which you ordered on Feedr's website, and whether each side that fuelr has found on a menu is eaten on its own.

The database also holds your confirmed foods, drinks, and daily goals, the menu details and nutrition figures, which figures were estimated, and which items your lists rule out. fuelr saves neither the messages themselves nor any pending profile changes. Your password goes to Feedr's sign-in service and is never saved.

## Development

To setup the project, run

```sh
uv sync
uv run prek install
uv run fuelr
```

Tests can be run using

```sh
uv run pytest
```

The linter, the formatter, and the type checker can be run using

```sh
uv run ruff check
uv run ruff format
uv run ty check
```

`uv run prek install` adds a Git hook that runs these three checks before every commit. GitHub Actions runs the tests and these three checks on every pull request.

To check the current checkout against live menus, run `uv run python -m fuelr.daily` before `uv run fuelr propose`. A second check with the same lunches should be silent. To schedule this checkout, use `uv run python -m fuelr.schedule install` and keep the checkout and its virtual environment in place. To remove the job, use `uv run python -m fuelr.schedule uninstall`.
