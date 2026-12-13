# fuelr

Picks and orders your weekly Feedr lunches to fit your nutrition goals.

Feedr has no public API, so fuelr makes the same requests as Feedr's web app.

## Install

fuelr runs on macOS and needs [uv](https://docs.astral.sh/uv/). In a terminal, run

```sh
brew install uv
uv tool install git+https://github.com/dmontag23/fuelr
```

## Use

```sh
fuelr login
```

Asks for your Feedr email and password, signs you in, and saves the session.

## What fuelr saves on your Mac

- **Keychain:** one item with the service name `fuelr` and the account name `feedr-refresh-token`. fuelr uses it to renew your Feedr session without your password. macOS may ask whether Python can use the item. Choose Always Allow.
- **Database:** `~/Library/Application Support/fuelr/fuelr.db`, a SQLite file with your settings.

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
