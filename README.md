# fuelr

Picks and orders your weekly Feedr lunches to fit your nutrition goals.

fuelr is unofficial. Feedr has no public API, so fuelr makes the same requests as Feedr's web app.

It is being built one command at a time. So far it can sign in.

## Install

fuelr runs on macOS and needs [uv](https://docs.astral.sh/uv/).

```sh
brew install uv
uv tool install git+https://github.com/dmontag23/fuelr
```

## Use

```sh
fuelr login
```

Asks for your Feedr email and password, signs you in and saves the session.

## What fuelr saves on your Mac

- **Keychain:** one item with the service name `fuelr` and the account name `feedr-refresh-token`. fuelr uses it to renew your Feedr session without your password. macOS may ask whether Python can use the item. Choose Always Allow.
- **Database:** `~/Library/Application Support/fuelr/fuelr.db`, a SQLite file with your settings.

Your password goes to Feedr's sign-in service and is never saved.

## Development

```sh
uv sync
uv run pytest
uv run fuelr login
```
