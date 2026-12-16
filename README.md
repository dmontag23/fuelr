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

## Use

```sh
fuelr login
```

Asks for your Feedr email and password, signs you in, and saves the session.

```sh
fuelr propose
```

Proposes a lunch for each lunch day that is open for ordering and has no order yet. fuelr picks the main that uses the most of your credit. fuelr then fills the credit that the main leaves with sides and drinks: one side and one drink at a time, for as long as another side or drink fits.

fuelr leaves out sides that you would eat only with other food, such as sauces, dips, dressings, and garnishes. An OpenAI model judges which sides those are. fuelr sends OpenAI the names and the short descriptions of the sides on the menus, and nothing about you.

Every proposed item has none of the allergens set in your Feedr profile and fits every dietary preference set in your Feedr profile. Where Feedr makes you choose an option for an item, such as a base or a sauce, fuelr takes the first choice that passes the same two checks. fuelr adds no option that Feedr lets you leave out, such as an extra filling.

When no main on a day's menu can be proposed, fuelr says why. fuelr saves the proposals and does not place any order.

For a day whose lunch fuelr has ordered, `fuelr propose` shows each item that you have since ordered for that day on Feedr's website, and `fuelr approve` asks whether to keep it.

When you order for a day on Feedr's website, and fuelr has not placed an order on that same day, `fuelr propose` proposes no lunch for that day. The items that you ordered become that day's lunch, which you can change with `fuelr ask`.

```sh
fuelr ask "<message>"
```

Use `ask` to see or change your fuelr profile, even when there are no lunches to order.

- `fuelr ask "Show my profile"`
- `fuelr ask "I don't eat pork or drink orange juice"`
- `fuelr ask "I aim for 2,000 kcal and 150 g of protein a day"`
- `fuelr ask "I eat pork again. Remove my calorie goal"`

fuelr shows exactly what it would save. Type `y` or `yes` in the terminal to save it. You can keep separate lists of foods and drinks you avoid, and set daily goals for calories, protein, carbs, and fat. You can aim for a particular amount, as much as possible, or as little as possible, and say which goals matter most.

**The saved profile does not affect which lunches fuelr picks yet.** Set allergies, intolerances, and dietary preferences in your Feedr profile.

To ask about a menu or change a lunch, name the day. You can include a profile change in the same message. Your change to the lunch still applies if you decline the profile change.

- `fuelr ask "What other mains are there on Tuesday?"`
- `fuelr ask "Swap the main for the beef on Tuesday"`
- `fuelr ask "Two lemonades on the 17th"`
- `fuelr ask "Another side instead of the drink on Wednesday"`
- `fuelr ask "Which bases does the steak come with on Tuesday?"`
- `fuelr ask "Focaccia instead of the greens with the steak on Tuesday"`
- `fuelr ask "Go back to the original lunch on Tuesday"`
- `fuelr ask "No lunch on Thursday, I'm out with friends"`

fuelr keeps each change for its day, so `fuelr propose` makes that day's lunch with the change again. A change keeps the rest of the lunch as you saw it, the main included, and fuelr adds nothing that you don't ask for. When a change leaves credit, `fuelr ask` lists the sides and drinks that fit it and asks whether to add them. `fuelr propose` lists them too, and fuelr adds them if you ask. An item or an option that you ask for still has to pass the checks of your Feedr profile and fit the credit that the rest of the lunch leaves, and fuelr says why when it does not. To make room, say what the item replaces, for example `fuelr ask "Another drink instead of the slaw on Wednesday"`.

When an item of a changed lunch can no longer be ordered, for example because it has sold out, fuelr says so. fuelr proposes another main in place of the main, so that the lunch keeps a main, and another side or drink in place of a side or drink that fuelr picked. fuelr proposes nothing in place of a side or drink that you asked for. When the item can be ordered again before your next change to that day, the item comes back.

You can also change a lunch that fuelr has ordered, or ask for no lunch that day. Your order on Feedr stays as it is until you run `fuelr approve` for the day.

If you cancel part of an ordered lunch on Feedr's website, fuelr keeps the items that are still ordered. For example, if you cancel your lemonade and then ask for a side, fuelr adds the side without ordering the lemonade again. You can ask for the lemonade again if you change your mind.

When a lunch that fuelr has ordered also has items that you ordered on Feedr's website, `fuelr ask` and `fuelr approve` first ask whether to keep each item. An item that you keep is part of the lunch and counts against your credit, and fuelr makes the rest of the lunch around it. fuelr cancels an item that you don't keep, and you can cancel a kept item later, for example `fuelr ask "Cancel the Coke on Thursday"`. fuelr asks once for each item.

For a day on which you ordered on Feedr's website, and fuelr did not place an order on that same day, the items that you ordered are that day's lunch. You can change that lunch like any other, for example `fuelr ask "Cancel my Coke on Thursday"`, `fuelr ask "Add a side on Thursday"`, or `fuelr ask "Swap my main for the beef on Thursday"`. fuelr keeps without asking each item that you order for that day on Feedr's website, and adds only what you ask for: no main, side, or drink of its own, even after you cancel your main.

For `ask`, fuelr sends OpenAI your message, today's date, and the lunch dates you can ask about. For a question or change about one lunch, it also sends the day's menu, credit, lunch, earlier changes, the relevant options, and your saved fuelr profile. fuelr never sends OpenAI the allergies or dietary preferences it reads from Feedr.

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

- **Keychain:** two items with the service name `fuelr`. fuelr uses the item with the account name `feedr-refresh-token` to renew your Feedr session without your password, and the item with the account name `openai-api-key` to use OpenAI's API. macOS may ask whether Python can use an item. Choose Always Allow.
- **Database:** `~/Library/Application Support/fuelr/fuelr.db`, a SQLite file with the proposed lunches, the changes that you asked for with `fuelr ask` and the lunch that each change kept, Feedr's ids for the items that fuelr ordered, your answers about the items that you ordered on Feedr's website, the days on which you ordered on Feedr's website, and whether each side that fuelr has found on a menu is eaten on its own.

The database also holds the foods, drinks, and daily goals you confirmed for your Feedr account. fuelr saves neither the messages themselves nor any pending profile changes. Your password goes to Feedr's sign-in service and is never saved.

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
