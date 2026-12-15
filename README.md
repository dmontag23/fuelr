# fuelr

Picks and orders your weekly Feedr lunches to fit your nutrition goals.

Feedr has no public API, so fuelr makes the same requests as Feedr's web app.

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

When no main on a day's menu can be proposed, fuelr says why. fuelr saves the proposals and orders nothing.

```sh
fuelr ask "<message>"
```

Answers a question about the menu of one day, or changes the lunch of one day. Name the day in the message, for example:

- `fuelr ask "What other mains are there on Tuesday?"`
- `fuelr ask "Swap the main for the beef on Tuesday"`
- `fuelr ask "Two lemonades on the 17th"`
- `fuelr ask "Another side instead of the drink on Wednesday"`
- `fuelr ask "Which bases does the steak come with on Tuesday?"`
- `fuelr ask "Focaccia instead of the greens with the steak on Tuesday"`
- `fuelr ask "Go back to the original lunch on Tuesday"`

fuelr keeps each change for its day, so `fuelr propose` makes that day's lunch with the change again. An item or an option that you ask for still has to pass the checks of your Feedr profile and fit your credit, and fuelr says why when it does not. fuelr cannot change a lunch that already has an order on Feedr yet.

fuelr sends OpenAI your message, the day's menu, the day's lunch, and the options of the items that your message is about, and nothing about your Feedr profile.

```sh
fuelr approve
```

Orders every proposed lunch. To order only some of the lunches, name their days of the month: `fuelr approve 17 21` orders the next lunches on the 17th and the 21st.

Before fuelr orders a lunch, fuelr reads the menu of the day again. fuelr does not order a lunch that it would no longer propose, for example because the main has sold out or the lunch now costs more than your credit, and does not order for a day that already has an order on Feedr. For each lunch, fuelr says what it ordered and what your credit paid, or why it ordered nothing.

fuelr cannot cancel an order yet. To cancel an order, use Feedr's website.

## What fuelr saves on your Mac

- **Keychain:** two items with the service name `fuelr`. fuelr uses the item with the account name `feedr-refresh-token` to renew your Feedr session without your password, and the item with the account name `openai-api-key` to use OpenAI's API. macOS may ask whether Python can use an item. Choose Always Allow.
- **Database:** `~/Library/Application Support/fuelr/fuelr.db`, a SQLite file with the proposed lunches, the changes that you asked for with `fuelr ask`, the lunches that fuelr ordered, and whether each side that fuelr has found on a menu is eaten on its own.

Your password goes to Feedr's sign-in service and is never saved.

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
