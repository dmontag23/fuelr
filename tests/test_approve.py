"""`fuelr approve`, run end to end against fake Cognito, Feedr, and Keychain
dependencies.
"""

import json
import sqlite3
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from lunch_table import ONE_ITEM, THREE_ITEMS, TWO_ITEMS, lunch_table

from fuelr import cli

# The lunch day in the fixtures, and the day after it, as Feedr names the days.
MONDAY = "2026-12-14T00:00:00.000Z"
TUESDAY = "2026-12-15T00:00:00.000Z"
SAVED_TOKEN = ("fuelr", "feedr-refresh-token")
OPENAI_API_KEY = ("fuelr", "openai-api-key")

BEEF_AND_LEMONADE_ON_MONDAY = "Mon 14 Dec · Example Kitchen\n" + lunch_table(
    (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
    ("  £1.50  Lemonade", ONE_ITEM),
    (" £16.45  Total · £18.00 credit", TWO_ITEMS),
)
BEEF_AND_SALAD_FROM_FEEDR_ON_MONDAY = "Mon 14 Dec · Example Kitchen\n" + lunch_table(
    (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
    ("  £1.55  Roast squash and lentil salad\n         (ordered on Feedr)", ONE_ITEM),
    (" £16.50  Total · £18.00 credit", TWO_ITEMS),
)

# What `approve` prints when Feedr has ordered the lunch that `propose` proposes
# for the lunch day in the fixtures. A test reads the output through pytest,
# which is not a terminal, so the output has no styles.
BEEF_ORDERED_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    " £14.95  Slow-cooked beef with mash\n"
    " £14.95  ordered and paid by your credit\n"
)
BEEF_ORDERED_ON_TUESDAY = BEEF_ORDERED_ON_MONDAY.replace("Mon 14 Dec", "Tue 15 Dec")
# The ids that the fixtures give to the option group "Served with" and to
# its first choice, "Steamed rice".
SERVED_WITH_ID = "64c0ffee0000000000000301"
STEAMED_RICE_ID = "64c0ffee0000000000000401"
BEEF_NOT_ORDERED_WITH_PROPOSED_OPTIONS = (
    "Mon 14 Dec\n"
    "  Not ordered, because Slow-cooked beef with mash can no longer be ordered "
    "with the proposed options. Run `fuelr propose` for a new lunch proposal.\n"
)
NOTHING_TO_APPROVE = (
    "There is nothing to approve. Run `fuelr propose` for new lunch proposals.\n"
)
ORDER_NOT_CONFIRMED_ON_MONDAY = (
    "Mon 14 Dec\n"
    "  Feedr has not confirmed the order. Look at your orders on Feedr's "
    "website before you run `fuelr approve` again.\n"
)
# Feedr's response to a request from a session that has ended.
SESSION_HAS_ENDED = (
    200,
    {
        "errors": [
            {"message": "Not signed in", "extensions": {"code": "UNAUTHENTICATED"}}
        ]
    },
)


@pytest.fixture
def fuelr(capsys, fake_feedr, keychain, db_path) -> Callable[..., tuple[int, str, str]]:
    """Runs a fuelr command for a user who has signed in, with the OpenAI API key
    that the operator configured.

    Returns (exit code, stdout, stderr).
    """
    keychain[SAVED_TOKEN] = "refresh-token-1"
    keychain[OPENAI_API_KEY] = "sk-made-up-key"

    def run(*arguments: str) -> tuple[int, str, str]:
        code = cli.main(list(arguments))
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return run


def saved_lunches(db_path: Path) -> list[tuple[str, str, list[str]]]:
    """The day, the status, and the names of the picks of each saved lunch."""
    db = sqlite3.connect(db_path)
    try:
        return [
            (date, status, [pick["name"] for pick in json.loads(picks)])
            for date, status, picks in db.execute(
                "SELECT date, status, picks FROM lunch_proposals ORDER BY date"
            )
        ]
    finally:
        db.close()


def order_item_ids(db_path: Path) -> list[int]:
    """Feedr's ids for the items that fuelr has saved as ordered for Monday."""
    db = sqlite3.connect(db_path)
    try:
        ((saved,),) = db.execute(
            "SELECT order_item_ids FROM lunch_proposals WHERE date = '2026-12-14'"
        )
    finally:
        db.close()
    return json.loads(saved or "[]")


def not_ordered(day: str, explanation: str) -> str:
    """What `approve` prints for a lunch that `approve` did not order."""
    return f"{day}\n  Not ordered, because {explanation}\n"


def beef(fake_feedr, day: str = MONDAY) -> dict:
    return fake_feedr.menu_items(day)[1]


def test_approve_orders_the_proposed_lunch(fuelr, db_path):
    fuelr("propose")

    code, out, err = fuelr("approve")

    assert (code, out, err) == (0, BEEF_ORDERED_ON_MONDAY, "")
    assert saved_lunches(db_path) == [
        ("2026-12-14", "ordered", ["Slow-cooked beef with mash"])
    ]
    # fuelr saves Feedr's id for the beef, which Feedr's confirmation of the
    # order gives.
    assert order_item_ids(db_path) == [7000001]


def test_approve_orders_two_of_one_item(fuelr, fake_feedr, fake_openai):
    lemonade = fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fake_feedr.add_option_groups(lemonade)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")

    code, out, err = fuelr("approve")

    assert (code, err) == (0, "")
    assert "  £3.00  2 × Lemonade\n" in out
    (order,) = fake_feedr.orders()
    _, lemonade_in_order = order["items"]
    # Feedr's web app sends an item that the user ordered two of with the
    # quantity 2, and each option choice with the quantity 1.
    assert lemonade_in_order["coreId"] == lemonade["liveMenuItem"]["_id"]
    assert lemonade_in_order["quantity"] == 2
    assert [option["quantity"] for option in lemonade_in_order["options"]] == [1]


def test_approve_skips_a_day_with_no_lunch(fuelr, fake_feedr):
    # The credit of the day covers no main.
    fake_feedr.meal_service()["availableSubsidy"] = 1.55
    fuelr("propose")

    code, out, _ = fuelr("approve")
    named_code, _, named_err = fuelr("approve", "14")

    assert (code, out) == (
        0,
        "There is nothing to approve. Run `fuelr propose` for new lunch proposals.\n",
    )
    assert (named_code, named_err) == (
        1,
        "fuelr has no lunch proposal to approve for day 14 of the month. "
        "Run `fuelr propose` to see the lunch proposals.\n",
    )
    assert fake_feedr.orders() == []


def test_approve_needs_no_openai_api_key(fuelr, fake_feedr, fake_openai, keychain):
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fuelr("propose")
    requests_sent_by_propose = len(fake_openai.requests)
    del keychain[OPENAI_API_KEY]

    code, _, err = fuelr("approve")

    assert (code, err) == (0, "")
    assert len(fake_openai.requests) == requests_sent_by_propose


def test_approve_sends_the_requests_feedr_expects(fuelr, fake_feedr):
    fuelr("propose")
    fake_feedr.requests.clear()

    fuelr("approve")

    assert fake_feedr.sent("InitiateAuth") == []
    assert len(fake_feedr.sent("GetTokensFromRefreshToken")) == 1
    # `approve` reads the user's Feedr profile and the menu of the day again.
    assert len(fake_feedr.sent("LunchDays")) == 1
    assert len(fake_feedr.sent("Menu")) == 1

    (place_order,) = fake_feedr.sent("PlaceOrder")
    assert "initiateCCOrder(input: $input) { progressId }" in " ".join(
        json.loads(place_order.content)["query"].split()
    )
    assert fake_feedr.orders() == [
        {
            "date": "2026-12-14T00:00:00Z",
            "meal": "lunch",
            "timeslotStart": "2026-12-14T12:00:00.000Z",
            "paymentCurrency": "GBP",
            "items": [
                {
                    "coreId": "64c0ffee0000000000000102",
                    "variationId": "64c0ffee0000000000000202",
                    "quantity": 1,
                    "submenuId": "50001",
                    "vendorLocationId": "4001",
                    "options": [],
                }
            ],
            "orderSource": "WEB",
        }
    ]

    (order_progress,) = fake_feedr.sent("OrderProgress")
    sent = json.loads(order_progress.content)
    assert sent["variables"] == {"progressId": "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"}
    assert (
        "ccOrderProgress(progressId: $progressId) { continuationUri detail status }"
        in " ".join(sent["query"].split())
    )

    (order_confirmation,) = fake_feedr.sent("OrderConfirmation")
    sent = json.loads(order_confirmation.content)
    assert sent["variables"] == {"transactionId": "12345a678b9"}
    assert (
        "ccOrderByTransaction(transactionId: $transactionId) "
        "{ subsidyCreditsUsed subtotal itemsByVendor { items { id } } }"
        in " ".join(sent["query"].split())
    )

    assert all(
        r.headers["User-Agent"].startswith("fuelr/") for r in fake_feedr.requests
    )


def test_approve_asks_feedr_again_until_feedr_has_placed_the_order(fuelr, fake_feedr):
    fuelr("propose")
    fake_feedr.order_progress = [
        fake_feedr.order_in_progress,
        fake_feedr.order_in_progress,
        fake_feedr.order_placed,
    ]

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, BEEF_ORDERED_ON_MONDAY)
    assert len(fake_feedr.sent("OrderProgress")) == 3


def test_approve_orders_every_proposed_lunch_when_the_user_names_no_day(
    fuelr, fake_feedr, db_path
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, BEEF_ORDERED_ON_MONDAY + "\n" + BEEF_ORDERED_ON_TUESDAY)
    assert [order["date"] for order in fake_feedr.orders()] == [
        "2026-12-14T00:00:00Z",
        "2026-12-15T00:00:00Z",
    ]
    assert [(date, status) for date, status, _ in saved_lunches(db_path)] == [
        ("2026-12-14", "ordered"),
        ("2026-12-15", "ordered"),
    ]


def test_approve_orders_only_the_lunch_of_a_day_that_the_user_names(
    fuelr, fake_feedr, db_path
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")

    code, out, _ = fuelr("approve", "15")

    assert (code, out) == (0, BEEF_ORDERED_ON_TUESDAY)
    assert [order["date"] for order in fake_feedr.orders()] == ["2026-12-15T00:00:00Z"]
    assert [(date, status) for date, status, _ in saved_lunches(db_path)] == [
        ("2026-12-14", "proposed"),
        ("2026-12-15", "ordered"),
    ]


def test_approve_orders_the_lunches_of_several_named_days_in_the_order_of_the_days(
    fuelr, fake_feedr
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")

    code, out, _ = fuelr("approve", "15", "14")

    assert (code, out) == (0, BEEF_ORDERED_ON_MONDAY + "\n" + BEEF_ORDERED_ON_TUESDAY)


def test_a_day_of_the_month_names_the_next_lunch_on_that_day(
    fuelr, fake_feedr, db_path
):
    # Feedr lists Monday 14 December 2026 and Thursday 14 January 2027.
    fake_feedr.add_lunch_day(
        "2027-01-14T00:00:00.000Z", delivery_start="2027-01-14T12:00:00.000Z"
    )
    fuelr("propose")

    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (0, BEEF_ORDERED_ON_MONDAY)
    assert [(date, status) for date, status, _ in saved_lunches(db_path)] == [
        ("2026-12-14", "ordered"),
        ("2027-01-14", "proposed"),
    ]


def test_approve_orders_nothing_when_a_named_day_has_no_lunch_proposal(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")

    code, out, err = fuelr("approve", "14", "16")

    assert (code, out) == (1, "")
    assert err == (
        "fuelr has no lunch proposal to approve for day 16 of the month. "
        "Run `fuelr propose` to see the lunch proposals.\n"
    )
    assert fake_feedr.sent("PlaceOrder") == []
    assert saved_lunches(db_path) == [
        ("2026-12-14", "proposed", ["Slow-cooked beef with mash"])
    ]


def test_approve_says_so_when_there_is_nothing_to_approve(fuelr, fake_feedr):
    code, out, err = fuelr("approve")

    assert (code, out, err) == (0, NOTHING_TO_APPROVE, "")
    assert fake_feedr.sent("PlaceOrder") == []


def test_a_lunch_that_approve_ordered_is_not_ordered_again(fuelr, fake_feedr):
    fuelr("propose")
    fuelr("approve")

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, NOTHING_TO_APPROVE)
    assert len(fake_feedr.sent("PlaceOrder")) == 1


def test_approve_orders_a_main_at_the_price_that_feedr_gives_now(fuelr, fake_feedr):
    fuelr("propose")
    beef(fake_feedr)["liveVariation"]["priceCustomerFacing"] = 1395

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £13.95  Slow-cooked beef with mash\n"
        " £13.95  ordered and paid by your credit\n"
    )


def test_approve_does_not_order_for_a_day_that_already_has_an_order_on_feedr(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    # The user orders Monday's lunch on Feedr's website.
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "the day already has an order on Feedr: Roast chicken with rice and greens.",
    )
    assert fake_feedr.sent("PlaceOrder") == []
    # The chicken that the user ordered becomes the lunch of the day, so a later
    # run of `approve` does not order the lunch that `propose` proposed either.
    assert saved_lunches(db_path) == [("2026-12-14", "ordered", [])]
    assert fuelr("approve")[:2] == (0, NOTHING_TO_APPROVE)


def test_approve_does_not_order_for_a_day_that_feedr_no_longer_lists(fuelr, fake_feedr):
    fuelr("propose")
    fake_feedr.user["upcomingCcMenus"].clear()

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered("Mon 14 Dec", "ordering for the day has closed.")
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_for_a_day_that_is_closed_for_ordering(
    fuelr, fake_feedr
):
    fuelr("propose")
    fake_feedr.meal_service()["timeslots"][0]["ordersAreOpen"] = False

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered("Mon 14 Dec", "ordering for the day has closed.")
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_a_main_that_is_no_longer_on_the_menu(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    del fake_feedr.menu_items()[1]

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "Slow-cooked beef with mash is no longer on the menu. "
        "Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


def test_approve_does_not_order_a_main_that_has_sold_out(fuelr, fake_feedr):
    fuelr("propose")
    beef(fake_feedr)["quantityRemaining"] = 0

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "Slow-cooked beef with mash is sold out. "
        "Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_a_main_with_an_allergen_that_the_user_has_since_set(
    fuelr, fake_feedr
):
    fuelr("propose")
    fake_feedr.user["allergens"]["mustard"] = True

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "Slow-cooked beef with mash contains mustard. "
        "Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_a_main_without_the_label_of_a_preference_set_since(
    fuelr, fake_feedr
):
    fuelr("propose")
    fake_feedr.user["dietaryPreferences"]["vegetarian"] = True

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "Slow-cooked beef with mash is not a Vegetarian main. "
        "Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_a_main_that_now_costs_more_than_the_credit(
    fuelr, fake_feedr
):
    fuelr("propose")
    fake_feedr.meal_service()["availableSubsidy"] = 9

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "Slow-cooked beef with mash costs more than your credit of £9.00. "
        "Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_orders_a_lunch_with_a_side_a_drink_and_an_option_choice(
    fuelr, fake_feedr, db_path
):
    fake_feedr.add_option_groups(beef(fake_feedr))
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)
    fuelr("propose")

    code, out, err = fuelr("approve")

    assert (code, err) == (0, "")
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "           Served with: Steamed rice\n"
        "  £1.75  Seasonal greens\n"
        "  £1.25  Sparkling water\n"
        " £17.95  ordered and paid by your credit\n"
    )
    # The three items go to Feedr in one order.
    (order,) = fake_feedr.orders()
    assert order["items"] == [
        {
            "coreId": "64c0ffee0000000000000102",
            "variationId": "64c0ffee0000000000000202",
            "quantity": 1,
            "submenuId": "50001",
            "vendorLocationId": "4001",
            "options": [
                {
                    "optionCategoryId": SERVED_WITH_ID,
                    "optionItemId": STEAMED_RICE_ID,
                    "quantity": 1,
                }
            ],
        },
        {
            "coreId": "64c0ffee0000000000000104",
            "variationId": "64c0ffee0000000000000204",
            "quantity": 1,
            "submenuId": "50001",
            "vendorLocationId": "4001",
            "options": [],
        },
        {
            "coreId": "64c0ffee0000000000000105",
            "variationId": "64c0ffee0000000000000205",
            "quantity": 1,
            "submenuId": "50001",
            "vendorLocationId": "4001",
            "options": [],
        },
    ]
    assert saved_lunches(db_path) == [
        (
            "2026-12-14",
            "ordered",
            ["Slow-cooked beef with mash", "Seasonal greens", "Sparkling water"],
        )
    ]


def test_approve_reads_the_option_groups_only_of_a_pick_with_option_choices(
    fuelr, fake_feedr
):
    fake_feedr.add_option_groups(beef(fake_feedr))
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fuelr("propose")
    fake_feedr.requests.clear()

    fuelr("approve")

    (option_groups,) = fake_feedr.sent("OptionGroups")
    assert json.loads(option_groups.content)["variables"] == {
        "vendorId": "2001",
        "itemId": "64c0ffee0000000000000102",
    }


def test_approve_orders_a_proposed_option_choice_that_feedr_no_longer_lists_first(
    fuelr, fake_feedr
):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    fuelr("propose")
    # The vendor moves "Steamed rice" from the first place to the last place.
    served_with["items"].append(served_with["items"].pop(0))

    code, out, _ = fuelr("approve")

    assert code == 0
    assert "           Served with: Steamed rice\n" in out
    (order,) = fake_feedr.orders()
    assert [option["optionItemId"] for option in order["items"][0]["options"]] == [
        STEAMED_RICE_ID
    ]


def test_approve_orders_an_option_choice_at_the_price_that_feedr_gives_now(
    fuelr, fake_feedr
):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    fuelr("propose")
    served_with["items"][0]["price"] = 60

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £0.60    Served with: Steamed rice\n"
        " £15.55  ordered and paid by your credit\n"
    )


def test_approve_does_not_order_when_feedr_no_longer_offers_a_proposed_option_choice(
    fuelr, fake_feedr, db_path
):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    fuelr("propose")
    del served_with["items"][0]

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == BEEF_NOT_ORDERED_WITH_PROPOSED_OPTIONS
    assert fake_feedr.sent("PlaceOrder") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


def test_approve_does_not_order_when_a_proposed_option_choice_no_longer_fits_the_user(
    fuelr, fake_feedr
):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    fuelr("propose")
    # The user sets sesame as an allergen, and the vendor declares sesame for
    # "Steamed rice".
    fake_feedr.user["allergens"]["sesame"] = True
    served_with["items"][0]["item"]["allergens"] = ["sesame"]

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, BEEF_NOT_ORDERED_WITH_PROPOSED_OPTIONS)
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_when_an_option_group_now_needs_more_choices(
    fuelr, fake_feedr
):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    fuelr("propose")
    served_with["minQty"] = 2

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, BEEF_NOT_ORDERED_WITH_PROPOSED_OPTIONS)
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_a_main_that_now_needs_an_option_choice(
    fuelr, fake_feedr
):
    fuelr("propose")
    fake_feedr.add_option_groups(beef(fake_feedr))

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, BEEF_NOT_ORDERED_WITH_PROPOSED_OPTIONS)
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_a_lunch_that_now_costs_more_than_the_credit(
    fuelr, fake_feedr
):
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    water = fake_feedr.add_menu_item("drink", "Sparkling water", 125)
    fuelr("propose")
    # The lunch cost £17.95 when fuelr proposed it. Each item still costs less
    # than the credit of £18.00.
    water["liveVariation"]["priceCustomerFacing"] = 135

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "the lunch costs £18.05, which is more than your credit of £18.00. "
        "Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_counts_the_option_choices_in_the_price_of_the_lunch(fuelr, fake_feedr):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    fuelr("propose")
    fake_feedr.meal_service()["availableSubsidy"] = 15
    served_with["items"][0]["price"] = 60

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "the lunch costs £15.55, which is more than your credit of £15.00. "
        "Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_a_lunch_with_a_side_that_is_no_longer_on_the_menu(
    fuelr, fake_feedr
):
    greens = fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fuelr("propose")
    fake_feedr.menu_items().remove(greens)

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "Seasonal greens is no longer on the menu. "
        "Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []


@pytest.mark.parametrize(
    ("category", "name", "why_not"),
    [
        ("side", "Seasonal greens", "Seasonal greens is not a Halal side"),
        ("drink", "Sparkling water", "Sparkling water is not a Halal drink"),
    ],
)
def test_approve_does_not_order_a_side_or_a_drink_without_the_label_of_a_preference(
    fuelr, fake_feedr, category, name, why_not
):
    fake_feedr.add_menu_item(category, name, 175)
    fuelr("propose")
    # The beef is halal. The vendor has put no dietary labels on the side and
    # the drink.
    fake_feedr.user["dietaryPreferences"]["halal"] = True

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec", f"{why_not}. Run `fuelr propose` for a new lunch proposal."
    )
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_order_a_lunch_with_a_drink_that_has_sold_out(
    fuelr, fake_feedr
):
    water = fake_feedr.add_menu_item("drink", "Sparkling water", 125)
    fuelr("propose")
    water["quantityRemaining"] = 0

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "Sparkling water is sold out. Run `fuelr propose` for a new lunch proposal.",
    )
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_says_so_when_feedr_refuses_the_order_request(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.place_order = (200, {"errors": [{"message": "Ordering has closed"}]})

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        "Feedr refused the order. Feedr returned an error: Ordering has closed.",
    )
    assert fake_feedr.sent("OrderProgress") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


def test_approve_tells_a_user_whose_session_ends_before_the_order_to_run_login(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.place_order = SESSION_HAS_ENDED

    code, out, err = fuelr("approve")

    assert (code, out) == (1, "")
    assert err == "Your Feedr session has ended. Run `fuelr login`.\n"
    assert fake_feedr.sent("OrderProgress") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


def test_an_order_request_that_gets_no_response_is_not_reported_as_refused(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    # The connection drops after fuelr has sent the order request, so Feedr
    # could have received the order request.
    fake_feedr.operations_without_response = {"PlaceOrder"}

    code, out, err = fuelr("approve")

    assert (code, out, err) == (0, ORDER_NOT_CONFIRMED_ON_MONDAY, "")
    assert fake_feedr.sent("OrderProgress") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["unconfirmed"]


@pytest.mark.parametrize(
    "place_order",
    [
        # A server in front of Feedr's API gives up waiting for Feedr's API.
        (504, "<html><title>Gateway time-out</title></html>"),
        (200, {"data": {"initiateCCOrder": None}}),
    ],
)
def test_an_order_request_whose_response_fuelr_cannot_read_is_not_reported_as_refused(
    fuelr, fake_feedr, place_order
):
    fuelr("propose")
    fake_feedr.place_order = place_order

    code, out, err = fuelr("approve")

    assert (code, out, err) == (0, ORDER_NOT_CONFIRMED_ON_MONDAY, "")
    assert fake_feedr.sent("OrderProgress") == []


@pytest.mark.parametrize(
    ("detail", "error_message"),
    [
        # Feedr's web app reads the error message for the status "error" from
        # the `errorMessage` of a `detail` that is the text of a JSON object,
        # and of a `detail` that is an object.
        ('{"errorMessage": "Not enough credit"}', "Not enough credit"),
        ({"errorMessage": "Not enough credit"}, "Not enough credit"),
        ("Not enough credit", "Not enough credit"),
        ("", "no details given"),
    ],
)
def test_approve_says_so_when_feedr_does_not_place_the_order(
    fuelr, fake_feedr, db_path, detail, error_message
):
    fuelr("propose")
    failed = {"continuationUri": "", "detail": detail, "status": "error"}
    fake_feedr.order_progress = [
        fake_feedr.order_in_progress,
        (200, {"data": {"ccOrderProgress": failed}}),
    ]

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered(
        "Mon 14 Dec",
        f"Feedr refused the order. Feedr returned an error: {error_message}.",
    )
    assert fake_feedr.sent("OrderConfirmation") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


def test_an_order_with_a_status_that_fuelr_does_not_know_is_not_reported_as_refused(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    # "queued" is a made-up status. Feedr could still place an order with a
    # status that fuelr does not know, so fuelr asks again, as fuelr does for
    # the status "in progress".
    queued = {"continuationUri": "", "detail": "Queued", "status": "queued"}
    fake_feedr.order_progress = [(200, {"data": {"ccOrderProgress": queued}})]

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, ORDER_NOT_CONFIRMED_ON_MONDAY)
    assert len(fake_feedr.sent("OrderProgress")) == 30
    assert [status for _, status, _ in saved_lunches(db_path)] == ["unconfirmed"]


def test_approve_says_so_when_feedr_does_not_confirm_the_order(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.order_progress = [fake_feedr.order_in_progress]

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, ORDER_NOT_CONFIRMED_ON_MONDAY)
    assert len(fake_feedr.sent("OrderProgress")) == 30
    assert [status for _, status, _ in saved_lunches(db_path)] == ["unconfirmed"]


@pytest.mark.parametrize(
    "order_progress",
    [
        (500, {"errors": [{"message": "Internal error"}]}),
        (200, {"data": {"ccOrderProgress": None}}),
        SESSION_HAS_ENDED,
    ],
)
def test_an_order_whose_progress_fuelr_cannot_read_is_not_reported_as_refused(
    fuelr, fake_feedr, db_path, order_progress
):
    fuelr("propose")
    fake_feedr.order_progress = [order_progress]

    code, out, err = fuelr("approve")

    assert (code, out, err) == (0, ORDER_NOT_CONFIRMED_ON_MONDAY, "")
    assert len(fake_feedr.sent("OrderProgress")) == 1
    assert [status for _, status, _ in saved_lunches(db_path)] == ["unconfirmed"]


def test_an_order_is_not_reported_as_refused_when_the_connection_drops_after_the_order(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.operations_without_response = {"OrderProgress"}

    code, out, err = fuelr("approve")

    assert (code, out, err) == (0, ORDER_NOT_CONFIRMED_ON_MONDAY, "")
    assert [status for _, status, _ in saved_lunches(db_path)] == ["unconfirmed"]


@pytest.mark.parametrize(
    "order_confirmation",
    [
        (500, {"errors": [{"message": "Internal error"}]}),
        (200, {"data": {"ccOrderByTransaction": None}}),
    ],
)
def test_a_lunch_is_ordered_even_when_fuelr_cannot_read_feedr_s_confirmation(
    fuelr, fake_feedr, db_path, order_confirmation
):
    fuelr("propose")
    fake_feedr.order_confirmation = order_confirmation

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £14.95  ordered\n"
        "  fuelr could not read what Feedr charged for the order. "
        "Look at the order on Feedr's website.\n"
    )
    # fuelr does not know Feedr's id for the beef until a later read of the
    # order of the day finds the beef.
    assert [status for _, status, _ in saved_lunches(db_path)] == ["unconfirmed"]
    assert order_item_ids(db_path) == []


def test_a_lunch_is_ordered_even_when_feedr_gives_no_id_for_the_order(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    placed = fake_feedr.order_placed[1]["data"]["ccOrderProgress"]
    placed["continuationUri"] = "/order/confirmation/cc"

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out.endswith(
        " £14.95  ordered\n"
        "  fuelr could not read what Feedr charged for the order. "
        "Look at the order on Feedr's website.\n"
    )
    assert fake_feedr.sent("OrderConfirmation") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["unconfirmed"]


def test_approve_tells_the_user_what_feedr_charges_to_the_user(fuelr, fake_feedr):
    fuelr("propose")
    # The credit of the day paid £10.00 of the order.
    fake_feedr.order_confirmation = (
        200,
        {
            "data": {
                "ccOrderByTransaction": {
                    "subsidyCreditsUsed": 10,
                    "subtotal": 14.95,
                    "itemsByVendor": [{"items": [{"id": 7000001}]}],
                }
            }
        },
    )

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £10.00  ordered and paid by your credit\n"
        "  £4.95  charged to you\n"
    )


def test_approve_styles_its_output_for_a_terminal(fuelr, fake_feedr, monkeypatch):
    # The user orders Tuesday's lunch on Feedr's website after `propose`, so
    # the output has one ordered lunch and one lunch that is not ordered.
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")
    fake_feedr.order_on_website(fake_feedr.menu_items(TUESDAY)[0], TUESDAY)
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True)
    monkeypatch.delenv("NO_COLOR", raising=False)

    code, out, _ = fuelr("approve")

    bold, bold_green, green = "\x1b[1m", "\x1b[1;32m", "\x1b[32m"
    yellow, cyan, end = "\x1b[33m", "\x1b[36m", "\x1b[0m"
    assert code == 0
    assert out == (
        f"{bold}Mon 14 Dec{end} · {cyan}Example Kitchen{end}\n"
        " £14.95  Slow-cooked beef with mash\n"
        f"{bold_green} £14.95{end}  {green}ordered and paid by your credit{end}\n"
        "\n"
        f"{bold}Tue 15 Dec{end}\n"
        f"  {yellow}Not ordered, because the day already has an order on Feedr: "
        f"Roast chicken with rice and greens.{end}\n"
    )


def test_approve_prints_an_order_that_feedr_placed_before_a_later_request_fails(
    fuelr, fake_feedr, db_path
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")
    fake_feedr.menus[TUESDAY] = (500, {"errors": [{"message": "Internal error"}]})

    code, out, err = fuelr("approve")

    assert code == 1
    assert out == BEEF_ORDERED_ON_MONDAY
    assert err == "Feedr returned an error: Internal error. Try again in a minute.\n"
    assert [(date, status) for date, status, _ in saved_lunches(db_path)] == [
        ("2026-12-14", "ordered"),
        ("2026-12-15", "proposed"),
    ]


def test_approve_tells_a_user_who_has_not_signed_in_to_run_login(
    fuelr, fake_feedr, keychain
):
    del keychain[SAVED_TOKEN]

    code, out, err = fuelr("approve")

    assert (code, out) == (1, "")
    assert err == "You are not signed in to Feedr. Run `fuelr login`.\n"
    assert fake_feedr.requests == []


def test_propose_keeps_the_lunch_that_approve_ordered(fuelr, db_path):
    fuelr("propose")
    fuelr("approve")

    code, out, _ = fuelr("propose")

    assert code == 0
    assert out == (
        "There is nothing to propose. No lunch day is open for ordering, "
        "or every open lunch day already has an order.\n"
    )
    assert saved_lunches(db_path) == [
        ("2026-12-14", "ordered", ["Slow-cooked beef with mash"])
    ]


def test_propose_proposes_again_for_a_day_whose_order_the_user_cancelled_on_feedr(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fuelr("approve")
    # The user cancels the order on Feedr's website, and the beef sells out.
    fake_feedr.cancel_on_website()
    beef(fake_feedr)["quantityRemaining"] = 0

    code, _, _ = fuelr("propose")

    assert code == 0
    assert saved_lunches(db_path) == [
        ("2026-12-14", "proposed", ["Roast chicken with rice and greens"])
    ]


def test_propose_replaces_an_ordered_lunch_whose_order_was_cancelled_when_no_main_fits(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fuelr("approve")
    # The user cancels the order on Feedr's website, and every main sells out.
    fake_feedr.cancel_on_website()
    for item in fake_feedr.menu_items():
        item["quantityRemaining"] = 0

    code, _, _ = fuelr("propose")

    # The ordered lunch is replaced by a lunch proposal with no picks.
    assert code == 0
    assert saved_lunches(db_path) == [("2026-12-14", "proposed", [])]


def test_propose_removes_the_ordered_lunch_of_a_day_that_feedr_no_longer_lists(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fuelr("approve")
    # Monday has passed, and Feedr now lists Tuesday only.
    fake_feedr.user["upcomingCcMenus"].clear()
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")

    code, _, _ = fuelr("propose")

    assert code == 0
    assert saved_lunches(db_path) == [
        ("2026-12-15", "proposed", ["Slow-cooked beef with mash"])
    ]


# What `approve` does after the user changes a lunch that fuelr has ordered.

LEMONADE = "Lemonade"
# The `core_id` that `add_menu_item` gives to the first item that a test adds.
LEMONADE_CORE_ID = "64c0ffee0000000000000104"
BEEF_CORE_ID = "64c0ffee0000000000000102"
# What `propose` and `approve` print for Monday when Monday's order has the
# salad, which the user ordered on Feedr's website, and fuelr cannot ask whether
# to keep the salad.
SALAD_TO_ASK_ABOUT_ON_MONDAY = (
    "Mon 14 Dec\n"
    "  Your order on Feedr also has Roast squash and lentil salad, which fuelr "
    "did not order. `fuelr approve 14` asks whether to keep it.\n"
)
# The question that `approve` asks about the salad.
KEEP_SALAD_ON_MONDAY = (
    "Your order on Feedr for Mon 14 Dec has Roast squash and lentil salad, which "
    "fuelr did not order. Keep it? [Y/n] "
)
# What `approve` prints for the order of the beef and the lemonade, which fuelr
# ordered, with the salad, which the user ordered on Feedr's website and keeps.
# The salad used the £1.55 of the credit that the beef and the lemonade left.
BEEF_LEMONADE_AND_KEPT_SALAD_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    " £14.95  Slow-cooked beef with mash\n"
    "  £1.50  Lemonade\n"
    "  £1.55  Roast squash and lentil salad, which you ordered on Feedr's website\n"
    " £18.00  ordered and paid by your credit\n"
)


def order_beef_and_lemonade(fuelr, fake_feedr) -> dict:
    """Has fuelr order the beef and a lemonade for Monday.

    The beef costs £14.95 and the lemonade £1.50, so the order leaves £1.55 of
    the credit. Returns the lemonade in Feedr's own shape.
    """
    lemonade = fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fuelr("propose")
    fuelr("approve")
    return lemonade


def cancel_lemonade_on_website(fake_feedr) -> None:
    """Has the user cancel only the lemonade on Feedr's website."""
    (lemonade,) = [
        item for item in fake_feedr.ordered_items[MONDAY] if item["name"] == LEMONADE
    ]
    fake_feedr.cancel_on_website(item_id=lemonade["id"])


def items_ordered_by_fuelr(db_path: Path, fake_feedr) -> list[tuple[str, int]]:
    """The name and the quantity of each item that Feedr lists for Monday and
    that fuelr has saved as an item that fuelr ordered.
    """
    ids = order_item_ids(db_path)
    return [
        (item["name"], item["qty"])
        for item in fake_feedr.ordered_items.get(MONDAY, [])
        if item["id"] in ids
    ]


def saved_answers(db_path: Path) -> tuple[list[int], list[int]]:
    """Feedr's ids for the items of Monday's order that fuelr did not order: the
    items that the user keeps, and the items that the user asked fuelr to
    cancel.
    """
    db = sqlite3.connect(db_path)
    try:
        ((kept, to_cancel),) = db.execute(
            "SELECT kept_order_item_ids, order_item_ids_to_cancel"
            " FROM lunch_proposals WHERE date = '2026-12-14'"
        )
    finally:
        db.close()
    return json.loads(kept or "[]"), json.loads(to_cancel or "[]")


def test_approve_changes_an_order_after_the_user_changes_the_lunch(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    fake_feedr.requests.clear()

    code, out, err = fuelr("approve")

    assert (code, err) == (0, "")
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £3.00  2 × Lemonade\n"
        " £17.95  ordered and paid by your credit\n"
        "  fuelr cancelled Lemonade.\n"
    )
    # fuelr keeps the beef, cancels the one lemonade, and orders two lemonades.
    (cancel,) = fake_feedr.sent("CancelOrderItem")
    assert json.loads(cancel.content)["variables"] == {"id": 7000002}
    assert "deleteCCOrderItem(id: $id) { id }" in " ".join(
        json.loads(cancel.content)["query"].split()
    )
    *_, order = fake_feedr.orders()
    assert [(item["coreId"], item["quantity"]) for item in order["items"]] == [
        (LEMONADE_CORE_ID, 2)
    ]
    assert saved_lunches(db_path) == [
        ("2026-12-14", "ordered", ["Slow-cooked beef with mash", LEMONADE])
    ]
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [
        ("Slow-cooked beef with mash", 1),
        (LEMONADE, 2),
    ]


def test_approve_orders_an_ordered_item_again_with_the_option_choices_of_a_change(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_option_groups(beef(fake_feedr))
    fuelr("propose")
    fuelr("approve")
    fake_openai.items_to_open = ["Slow-cooked beef with mash"]
    fake_openai.reply_about_day = {
        "included_items": [
            {
                "item": "Slow-cooked beef with mash",
                "quantity": 1,
                "option_groups": [
                    {"group": "Served with", "choices": ["Roast vegetables"]}
                ],
            }
        ]
    }
    fuelr("ask", "Roast vegetables instead of the rice on Monday")

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £0.75    Served with: Roast vegetables\n"
        " £15.70  ordered and paid by your credit\n"
        "  fuelr cancelled Slow-cooked beef with mash (Steamed rice).\n"
    )
    *_, order = fake_feedr.orders()
    assert [item["coreId"] for item in order["items"]] == [BEEF_CORE_ID]


def test_approve_prints_the_names_that_feedr_gives_without_spaces_around_them(
    fuelr, fake_feedr, fake_openai
):
    beef_item = beef(fake_feedr)
    beef_item["liveMenuItem"]["name"] = "Slow-cooked beef with mash "
    served_with, _ = fake_feedr.add_option_groups(beef_item)
    served_with["items"][0]["item"]["name"] = "Steamed rice "
    fuelr("propose")
    fuelr("approve")
    fake_openai.items_to_open = ["Slow-cooked beef with mash"]
    fake_openai.reply_about_day = {
        "included_items": [
            {
                "item": "Slow-cooked beef with mash",
                "quantity": 1,
                "option_groups": [
                    {"group": "Served with", "choices": ["Roast vegetables"]}
                ],
            }
        ]
    }
    fuelr("ask", "Roast vegetables instead of the rice on Monday")

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £0.75    Served with: Roast vegetables\n"
        " £15.70  ordered and paid by your credit\n"
        "  fuelr cancelled Slow-cooked beef with mash (Steamed rice).\n"
    )


def test_approve_cancels_an_item_that_the_user_removed_and_orders_nothing(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {"left_out_items": [LEMONADE]}
    fuelr("ask", "No lemonade on Monday")

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £14.95  ordered and paid by your credit\n"
        "  fuelr cancelled Lemonade.\n"
    )
    assert len(fake_feedr.orders()) == 1
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [
        ("Slow-cooked beef with mash", 1)
    ]


def test_approve_cancels_the_whole_order_when_the_changed_lunch_has_no_main(
    fuelr, fake_feedr, fake_openai, db_path
):
    fuelr("propose")
    fuelr("approve")
    fake_openai.reply_about_day = {
        "left_out_items": [
            "Roast chicken with rice and greens",
            "Slow-cooked beef with mash",
            "Roast squash and lentil salad",
        ]
    }
    fuelr("ask", "None of the mains on Monday")

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == "Mon 14 Dec\n  fuelr cancelled Slow-cooked beef with mash.\n"
    assert fake_feedr.ordered_items[MONDAY] == []
    assert saved_lunches(db_path) == [("2026-12-14", "ordered", [])]
    assert items_ordered_by_fuelr(db_path, fake_feedr) == []


def test_approve_keeps_the_ordered_main_when_a_main_that_uses_more_credit_comes_back(
    fuelr, fake_feedr, fake_openai
):
    beef_item = beef(fake_feedr)
    beef_item["quantityRemaining"] = 0
    fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fuelr("propose")
    fuelr("approve")
    beef_item["quantityRemaining"] = 120
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    fuelr("ask", "No drink on Monday")

    code, out, _ = fuelr("approve")

    # The beef would use more of the credit, but "no drink" changes only the
    # drink of the lunch that fuelr ordered.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £11.95  Roast chicken with rice and greens\n"
        " £11.95  ordered and paid by your credit\n"
        "  fuelr cancelled Lemonade.\n",
    )
    assert fake_feedr.sent("PlaceOrder")[1:] == []


def test_ask_keeps_the_day_ordered_when_the_changed_lunch_is_the_ordered_lunch(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    ids = order_item_ids(db_path)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    fake_openai.reply_about_day = {"forget_earlier_changes": True}

    ask_code, ask_out, _ = fuelr("ask", "Go back to the original lunch on Monday")
    fake_feedr.requests.clear()
    code, out, _ = fuelr("approve")

    assert (ask_code, ask_out) == (
        0,
        BEEF_AND_LEMONADE_ON_MONDAY,
    )
    assert [status for _, status, _ in saved_lunches(db_path)] == ["ordered"]
    assert order_item_ids(db_path) == ids
    assert (code, out) == (
        0,
        "There is nothing to approve. Run `fuelr propose` for new lunch proposals.\n",
    )
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_shows_only_the_items_left_after_the_user_cancels_one_on_the_website(
    fuelr, fake_feedr, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    cancel_lemonade_on_website(fake_feedr)
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (0, BEEF_ORDERED_ON_MONDAY)
    assert saved_lunches(db_path) == [
        ("2026-12-14", "ordered", ["Slow-cooked beef with mash"])
    ]
    assert order_item_ids(db_path) == [fake_feedr.ordered_items[MONDAY][0]["id"]]
    assert fake_feedr.sent("PlaceOrder") == []
    assert fake_feedr.sent("CancelOrderItem") == []


def test_approve_after_the_whole_lunch_was_cancelled_does_not_exclude_its_items(
    fuelr, fake_feedr
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.cancel_on_website()
    fake_feedr.requests.clear()

    assert fuelr("approve", "14")[:2] == (
        0,
        "Mon 14 Dec\n  You have no order on Feedr for this day.\n",
    )
    assert fake_feedr.orders() == []
    code, out, _ = fuelr("propose")
    assert code == 0
    assert "Slow-cooked beef with mash" in out
    assert "Lemonade" in out


def test_a_cancelled_drink_is_not_replaced_to_reach_an_earlier_number_of_drinks(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 1}
    fuelr("ask", "One drink on Monday")
    fuelr("approve")
    cancel_lemonade_on_website(fake_feedr)
    fake_feedr.add_menu_item("drink", "Coke", 50)
    fake_feedr.requests.clear()

    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_sides": 0}
    fuelr("ask", "No sides on Monday")
    assert fuelr("approve", "14")[:2] == (0, BEEF_ORDERED_ON_MONDAY)
    assert fake_feedr.sent("PlaceOrder") == []

    # The user can still ask for the cancelled drink again.
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 1}]
    }
    fuelr("ask", "Add the lemonade on Monday after all")
    fuelr("approve", "14")
    (order,) = fake_feedr.orders()
    assert [item["coreId"] for item in order["items"]] == [LEMONADE_CORE_ID]


def test_a_change_keeps_the_lunch_without_a_main_after_a_website_cancellation(
    fuelr, fake_feedr, fake_openai
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    main, lemonade = fake_feedr.ordered_items[MONDAY]
    fake_feedr.cancel_on_website(item_id=main["id"])
    fake_feedr.requests.clear()
    fake_openai.reply_about_day = {"number_of_sides": 0}

    fuelr("ask", "No sides on Monday")
    fuelr("approve", "14")

    assert fake_feedr.ordered_items[MONDAY] == [lemonade]
    assert fake_feedr.sent("PlaceOrder") == []
    assert fake_feedr.sent("CancelOrderItem") == []


def test_approve_orders_a_changed_lunch_whose_order_the_user_cancelled_on_feedr(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    fake_feedr.cancel_on_website()

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £3.00  2 × Lemonade\n"
        " £17.95  ordered and paid by your credit\n"
    )
    assert fake_feedr.sent("CancelOrderItem") == []
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [
        ("Slow-cooked beef with mash", 1),
        (LEMONADE, 2),
    ]


def test_approve_without_a_terminal_leaves_a_day_with_an_item_to_ask_about(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    # The user adds the salad to the order on Feedr's website.
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve")

    # The output of pytest is not a terminal, so `approve` cannot ask whether to
    # keep the salad, and does not make the change of the day.
    assert (code, out) == (0, SALAD_TO_ASK_ABOUT_ON_MONDAY)
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []
    assert saved_answers(db_path) == ([], [])


def test_approve_does_not_change_an_order_with_an_item_that_cannot_be_cancelled(
    fuelr, fake_feedr, fake_openai
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    _, lemonade_ordered = fake_feedr.ordered_items[MONDAY]
    lemonade_ordered["canCancel"] = False
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  Your order was not changed, because Feedr no longer lets you cancel "
        "Lemonade.\n"
    )
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_does_not_change_an_order_into_a_lunch_above_the_credit(
    fuelr, fake_feedr, fake_openai
):
    lemonade = order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    lemonade["liveVariation"]["priceCustomerFacing"] = 160
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve")

    # The credit of the lunch is the £1.55 that the order leaves, and the £16.45
    # of the order, which cancelling the order gives back.
    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  Your order was not changed, because the lunch costs £18.15, which is "
        "more than your credit of £18.00. Run `fuelr propose` for a new lunch "
        "proposal.\n"
    )
    assert fake_feedr.sent("CancelOrderItem") == []


def test_approve_says_so_when_feedr_does_not_cancel_an_item(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    fake_feedr.cancel_order_item = (
        200,
        {"errors": [{"message": "Too late to cancel"}]},
    )

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  Your order was not changed, because Feedr did not cancel Lemonade. "
        "Feedr returned an error: Too late to cancel.\n"
    )
    assert len(fake_feedr.orders()) == 1
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [
        ("Slow-cooked beef with mash", 1),
        (LEMONADE, 1),
    ]


def test_approve_says_what_it_cancelled_when_feedr_then_refuses_the_order(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    accepted_order = fake_feedr.place_order
    fake_feedr.place_order = (200, {"errors": [{"message": "Ordering has closed"}]})

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  fuelr cancelled Lemonade.\n"
        "  The rest of the change was not made, because Feedr refused the order. "
        "Feedr returned an error: Ordering has closed.\n"
    )
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [
        ("Slow-cooked beef with mash", 1)
    ]
    # A later run of `approve` orders the two lemonades and cancels nothing.
    fake_feedr.place_order = accepted_order
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £3.00  2 × Lemonade\n"
        " £17.95  ordered and paid by your credit\n"
    )
    assert fake_feedr.sent("CancelOrderItem") == []


def test_approve_does_not_order_again_an_order_that_feedr_placed_without_saying_so(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.operations_without_response = {"OrderProgress"}
    fuelr("approve")
    # Feedr placed the order, and fuelr did not hear back.
    fake_feedr.place_latest_order()
    fake_feedr.operations_without_response = set()

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, BEEF_ORDERED_ON_MONDAY)
    assert len(fake_feedr.orders()) == 1
    assert saved_lunches(db_path) == [
        ("2026-12-14", "ordered", ["Slow-cooked beef with mash"])
    ]
    # fuelr takes the beef that Feedr lists as the beef of the order that fuelr
    # sent, and saves Feedr's id for the beef.
    assert order_item_ids(db_path) == [7000001]


def test_approve_orders_again_an_unconfirmed_order_that_feedr_did_not_place(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.operations_without_response = {"OrderProgress"}
    fuelr("approve")
    # Feedr did not place the order.
    fake_feedr.operations_without_response = set()

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, BEEF_ORDERED_ON_MONDAY)
    assert len(fake_feedr.orders()) == 2
    assert order_item_ids(db_path) == [7000001]


def test_propose_finds_the_items_of_an_order_whose_confirmation_fuelr_cannot_read(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.order_confirmation = (500, {"errors": [{"message": "Internal error"}]})
    fuelr("approve")

    code, out, _ = fuelr("propose")

    # Feedr has placed the order, so `propose` proposes nothing for the day,
    # and saves Feedr's id for the beef.
    assert (code, out) == (
        0,
        "There is nothing to propose. No lunch day is open for ordering, "
        "or every open lunch day already has an order.\n",
    )
    assert saved_lunches(db_path) == [
        ("2026-12-14", "ordered", ["Slow-cooked beef with mash"])
    ]
    assert order_item_ids(db_path) == [7000001]


def test_approve_tells_an_item_that_fuelr_ordered_from_the_same_item_ordered_on_feedr(
    fuelr, fake_feedr, type_into_terminal
):
    beef_item = beef(fake_feedr)
    fake_feedr.add_option_groups(beef_item)
    fuelr("propose")
    fuelr("approve")
    # The user orders a second beef, with other option choices, on Feedr's
    # website.
    fake_feedr.order_on_website(beef_item, option_choice_names=("Roast vegetables",))
    type_into_terminal("n\n")

    code, out, _ = fuelr("approve", "14")

    # fuelr knows the beef with rice by Feedr's id, so fuelr asks about the beef
    # that fuelr did not order, and cancels only that beef.
    assert (code, out) == (
        0,
        "Your order on Feedr for Mon 14 Dec has Slow-cooked beef with mash "
        "(Roast vegetables), which fuelr did not order. Keep it? [Y/n] "
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "           Served with: Steamed rice\n"
        " £14.95  ordered and paid by your credit\n"
        "  fuelr cancelled Slow-cooked beef with mash (Roast vegetables).\n",
    )
    (cancel_order_item,) = fake_feedr.sent("CancelOrderItem")
    assert json.loads(cancel_order_item.content)["variables"]["id"] == 7000002


# What `approve` does for a day for which the user asked for no lunch.


def test_approve_cancels_the_order_of_a_day_with_no_lunch(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {"no_lunch": True}

    ask_code, ask_out, _ = fuelr("ask", "No lunch on Monday, I'm out with friends")
    code, out, _ = fuelr("approve")

    assert (ask_code, ask_out) == (
        0,
        "Mon 14 Dec\n"
        "  No lunch, as you asked.\n"
        "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to cancel it.\n",
    )
    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  fuelr cancelled Slow-cooked beef with mash.\n"
        "  fuelr cancelled Lemonade.\n"
    )
    assert fake_feedr.ordered_items[MONDAY] == []
    assert fake_feedr.meal_service()["availableSubsidy"] == 18
    assert saved_lunches(db_path) == [("2026-12-14", "ordered", [])]
    assert order_item_ids(db_path) == []


def test_approve_cancels_nothing_when_feedr_fails_to_return_the_menu(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday, I'm out with friends")
    fake_feedr.menus[MONDAY] = (
        200,
        {
            "errors": [
                {"message": "HTTP fetch failed from 'menu-manager': 502: Bad Gateway"}
            ]
        },
    )

    code, out, err = fuelr("approve")

    assert (code, out) == (1, "")
    assert err == (
        "Feedr returned an error: HTTP fetch failed from 'menu-manager': "
        "502: Bad Gateway. Try again in a minute.\n"
    )
    assert fake_feedr.sent("CancelOrderItem") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [
        ("Slow-cooked beef with mash", 1),
        (LEMONADE, 1),
    ]


def test_approve_orders_nothing_for_a_day_with_no_lunch(fuelr, fake_feedr, fake_openai):
    fuelr("propose")
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday")

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, NOTHING_TO_APPROVE)
    assert fake_feedr.sent("PlaceOrder") == []


def test_propose_makes_the_changed_lunch_of_an_ordered_day_again(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    beef(fake_feedr)["liveVariation"]["priceCustomerFacing"] = 1395

    code, out, _ = fuelr("propose")

    # The lunch follows the menu, as a lunch proposal for a day without an order
    # does, and keeps the change. The credit is the credit of the day without
    # fuelr's order.
    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £13.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £3.00  2 × Lemonade", TWO_ITEMS),
            (" £16.95  Total · £18.00 credit", THREE_ITEMS),
        )
    )
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [
        ("Slow-cooked beef with mash", 1),
        (LEMONADE, 1),
    ]


def test_propose_keeps_the_changed_lunch_of_a_day_with_an_item_to_ask_about(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    saved = saved_lunches(db_path)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])

    code, out, _ = fuelr("propose")

    # `propose` cannot ask whether to keep the salad, so the lunch stays as the
    # user changed it.
    assert (code, out) == (0, SALAD_TO_ASK_ABOUT_ON_MONDAY)
    assert saved_lunches(db_path) == saved
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [
        ("Slow-cooked beef with mash", 1),
        (LEMONADE, 1),
    ]


def test_approve_prints_an_unconfirmed_order_that_feedr_placed_beside_the_user_s_item(
    fuelr, fake_feedr, type_into_terminal
):
    fuelr("propose")
    fake_feedr.operations_without_response = {"OrderProgress"}
    fuelr("approve")
    # Feedr placed the order, and fuelr did not hear back. The user then adds
    # the salad on Feedr's website.
    fake_feedr.place_latest_order()
    fake_feedr.operations_without_response = set()
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    type_into_terminal("y\n")

    code, out, _ = fuelr("approve")

    # fuelr takes the beef as the beef of the order that fuelr sent, and asks
    # about the salad. The order of the day is then the lunch with the salad,
    # so nothing has to change.
    assert (code, out) == (
        0,
        KEEP_SALAD_ON_MONDAY + "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £3.05  Roast squash and lentil salad, which you ordered on Feedr's "
        "website\n"
        " £18.00  ordered and paid by your credit\n",
    )
    assert len(fake_feedr.orders()) == 1
    assert fake_feedr.sent("CancelOrderItem") == []


# What `propose` and `approve` do for items that the user ordered on Feedr's
# website for a day whose lunch fuelr ordered.


@pytest.mark.parametrize("answer", ["y\n", "Yes\n", "\n"])
def test_approve_keeps_an_item_that_fuelr_did_not_order_when_the_user_says_so(
    fuelr, fake_feedr, type_into_terminal, db_path, answer
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    salad = fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    fake_feedr.requests.clear()
    type_into_terminal(answer)

    code, out, _ = fuelr("approve", "14")

    # The salad joins the lunch, and the order of the day stays as it is.
    assert (code, out) == (
        0,
        KEEP_SALAD_ON_MONDAY + BEEF_LEMONADE_AND_KEPT_SALAD_ON_MONDAY,
    )
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []
    assert saved_answers(db_path) == ([salad["id"]], [])


@pytest.mark.parametrize("answer", ["n\n", "No\n"])
def test_approve_cancels_an_item_that_fuelr_did_not_order_when_the_user_says_so(
    fuelr, fake_feedr, type_into_terminal, answer
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    salad = fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    fake_feedr.requests.clear()
    type_into_terminal(answer)

    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (
        0,
        KEEP_SALAD_ON_MONDAY + "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.50  Lemonade\n"
        " £16.45  ordered and paid by your credit\n"
        "  fuelr cancelled Roast squash and lentil salad.\n",
    )
    (cancel_order_item,) = fake_feedr.sent("CancelOrderItem")
    assert json.loads(cancel_order_item.content)["variables"]["id"] == salad["id"]
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_asks_about_each_item_once(fuelr, fake_feedr, type_into_terminal):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    type_into_terminal("y\n")
    fuelr("approve", "14")
    # The user then orders a Coke on Feedr's website. The credit is used up, so
    # the user pays for the Coke.
    coke = fake_feedr.add_menu_item("drink", "Coke", 235)
    fake_feedr.order_on_website(coke)
    type_into_terminal("n\n")

    code, out, _ = fuelr("approve", "14")

    # `approve` asks about the Coke, and not about the salad again.
    assert (code, out) == (
        0,
        "Your order on Feedr for Mon 14 Dec has Coke, which fuelr did not order. "
        "Keep it? [Y/n] "
        + BEEF_LEMONADE_AND_KEPT_SALAD_ON_MONDAY
        + "  fuelr cancelled Coke.\n",
    )


def test_approve_asks_about_an_item_that_the_user_ordered_while_fuelr_asked(
    fuelr, fake_feedr, type_into_terminal
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    coke = fake_feedr.add_menu_item("drink", "Coke", 235)
    # The user orders the Coke on Feedr's website while `approve` asks about the
    # salad.
    items_to_order = [coke]
    type_into_terminal(
        "y\nn\n",
        on_answer=lambda: (
            items_to_order and fake_feedr.order_on_website(items_to_order.pop())
        ),
    )

    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (
        0,
        KEEP_SALAD_ON_MONDAY + "Your order on Feedr for Mon 14 Dec has Coke, which "
        "fuelr did not order. Keep it? [Y/n] "
        + BEEF_LEMONADE_AND_KEPT_SALAD_ON_MONDAY
        + "  fuelr cancelled Coke.\n",
    )


def test_approve_leaves_the_day_when_the_user_gives_no_answer(
    fuelr, fake_feedr, type_into_terminal, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    fake_feedr.requests.clear()
    # The user presses Ctrl-D.
    type_into_terminal("")

    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (0, f"{KEEP_SALAD_ON_MONDAY}\n{SALAD_TO_ASK_ABOUT_ON_MONDAY}")
    assert fake_feedr.sent("CancelOrderItem") == []
    assert saved_answers(db_path) == ([], [])


def test_approve_with_no_day_skips_a_day_whose_lunch_fuelr_ordered(
    fuelr, fake_feedr, type_into_terminal
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    type_into_terminal("y\n")

    code, out, _ = fuelr("approve")

    # `approve` with no day orders the lunch proposals that the user has not
    # approved, and the lunch of Monday is ordered. `propose` finds the salad.
    assert (code, out) == (0, NOTHING_TO_APPROVE)


def test_propose_shows_an_item_that_fuelr_did_not_order_in_place_of_the_lunch(
    fuelr, fake_feedr, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    fake_feedr.requests.clear()

    code, out, _ = fuelr("propose")

    # The lunch stays as fuelr ordered the lunch, and is proposed again, so that
    # `approve` with no day asks about the salad.
    assert (code, out) == (0, SALAD_TO_ASK_ABOUT_ON_MONDAY)
    assert saved_lunches(db_path) == [
        ("2026-12-14", "proposed", ["Slow-cooked beef with mash", LEMONADE])
    ]
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_with_no_day_asks_about_an_item_that_propose_found(
    fuelr, fake_feedr, type_into_terminal, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    fuelr("propose")
    type_into_terminal("y\n")

    code, out, _ = fuelr("approve")

    assert (code, out) == (
        0,
        KEEP_SALAD_ON_MONDAY + BEEF_LEMONADE_AND_KEPT_SALAD_ON_MONDAY,
    )
    assert [status for _, status, _ in saved_lunches(db_path)] == ["ordered"]


def test_propose_proposes_nothing_for_an_ordered_day_after_the_user_answers(
    fuelr, fake_feedr, type_into_terminal
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    type_into_terminal("y\n")
    fuelr("approve", "14")

    code, out, _ = fuelr("propose")

    # The order of the day is the lunch, so `propose` proposes nothing.
    assert (code, out) == (
        0,
        "There is nothing to propose. No lunch day is open for ordering, "
        "or every open lunch day already has an order.\n",
    )


def test_approve_cancels_the_items_that_the_user_keeps_on_a_day_with_no_lunch(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    type_into_terminal("y\n")
    fuelr("approve", "14")
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday")

    code, out, _ = fuelr("approve")

    assert (code, out) == (
        0,
        "Mon 14 Dec\n"
        "  fuelr cancelled Slow-cooked beef with mash.\n"
        "  fuelr cancelled Lemonade.\n"
        "  fuelr cancelled Roast squash and lentil salad.\n",
    )
    assert fake_feedr.ordered_items[MONDAY] == []


def test_approve_does_not_change_the_order_when_an_item_not_kept_cannot_be_cancelled(
    fuelr, fake_feedr, type_into_terminal
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    salad = fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    salad["canCancel"] = False
    type_into_terminal("n\n")

    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (
        0,
        KEEP_SALAD_ON_MONDAY + "Mon 14 Dec\n"
        "  Your order was not changed, because Feedr no longer lets you cancel "
        "Roast squash and lentil salad.\n",
    )
    assert fake_feedr.sent("CancelOrderItem") == []


def keep_salad_on_monday(fuelr, fake_feedr, type_into_terminal) -> dict:
    """Has fuelr order the beef and a lemonade for Monday, and then has the user
    order the salad on Feedr's website and keep the salad when `approve` asks.

    Returns the salad as an ordered item in Feedr's own shape.
    """
    order_beef_and_lemonade(fuelr, fake_feedr)
    salad = fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    type_into_terminal("y\n")
    fuelr("approve", "14")
    return salad


def test_approve_cancels_an_item_that_the_user_kept_and_then_left_out(
    fuelr, fake_feedr, fake_openai, type_into_terminal, db_path
):
    salad = keep_salad_on_monday(fuelr, fake_feedr, type_into_terminal)
    fake_openai.reply_about_day = {"left_out_items": ["Roast squash and lentil salad"]}
    fuelr("ask", "Cancel the salad on Monday")
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.50  Lemonade\n"
        " £16.45  ordered and paid by your credit\n"
        "  fuelr cancelled Roast squash and lentil salad.\n",
    )
    (cancel_order_item,) = fake_feedr.sent("CancelOrderItem")
    assert json.loads(cancel_order_item.content)["variables"]["id"] == salad["id"]
    assert saved_answers(db_path) == ([], [salad["id"]])


def test_propose_makes_a_changed_lunch_around_an_item_that_the_user_keeps(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    keep_salad_on_monday(fuelr, fake_feedr, type_into_terminal)
    fake_openai.reply_about_day = {"left_out_items": [LEMONADE]}
    fuelr("ask", "No lemonade on Monday")

    code, out, _ = fuelr("propose")

    assert (code, out) == (
        0,
        BEEF_AND_SALAD_FROM_FEEDR_ON_MONDAY,
    )


def test_approve_keeps_an_item_that_the_user_keeps_when_approve_changes_the_order(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    keep_salad_on_monday(fuelr, fake_feedr, type_into_terminal)
    fake_openai.reply_about_day = {"left_out_items": [LEMONADE]}
    fuelr("ask", "No lemonade on Monday")
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.55  Roast squash and lentil salad, which you ordered on Feedr's "
        "website\n"
        " £16.50  ordered and paid by your credit\n"
        "  fuelr cancelled Lemonade.\n",
    )
    assert len(fake_feedr.sent("CancelOrderItem")) == 1
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_keeps_an_item_that_the_user_asked_to_cancel_and_then_asked_for(
    fuelr, fake_feedr, fake_openai, type_into_terminal, db_path
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    coke = fake_feedr.add_menu_item("drink", "Coke", 50)
    ordered_coke = fake_feedr.order_on_website(coke)
    # The user does not keep the Coke when `ask` asks, and then asks for the
    # Coke before `approve` cancels the Coke.
    type_into_terminal("n\n")
    fake_openai.reply_about_day = {"answer": "Monday has Lemonade and Coke."}
    fuelr("ask", "Which drinks are there on Monday?")
    fake_openai.reply_about_day = {"included_items": [{"item": "Coke", "quantity": 1}]}
    fuelr("ask", "Keep the Coke on Monday after all")
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve")

    # The order keeps the Coke, which is now an item that fuelr ordered.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.50  Lemonade\n"
        "  £0.50  Coke\n"
        " £16.95  ordered and paid by your credit\n",
    )
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []
    assert ordered_coke["id"] in order_item_ids(db_path)


def test_propose_keeps_the_lunch_after_feedr_does_not_cancel_an_item_not_kept(
    fuelr, fake_feedr, type_into_terminal
):
    order_beef_and_lemonade(fuelr, fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    fake_feedr.cancel_order_item = (200, {"errors": [{"message": "Too late"}]})
    type_into_terminal("n\n")
    fuelr("approve", "14")
    fake_feedr.cancel_order_item = None
    # A main comes on the menu that uses more of the credit than the beef.
    fake_feedr.add_menu_item("main", "Lobster roll", 1700)

    code, out, _ = fuelr("propose")

    # Feedr did not cancel the salad, so the day is proposed again. The lunch
    # stays as the user saw the lunch when the user answered.
    assert (code, out) == (
        0,
        BEEF_AND_LEMONADE_ON_MONDAY,
    )


def test_the_items_that_the_user_keeps_use_the_credit_of_the_day(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    keep_salad_on_monday(fuelr, fake_feedr, type_into_terminal)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }

    code, out, _ = fuelr("ask", "Two lemonades on Monday")

    # The salad used £1.55 of the credit, so two lemonades no longer fit next to
    # the beef. The answer to keep the salad left the terminal with no input,
    # so the question about the credit left gets no answer.
    assert (code, out) == (
        0,
        f"{BEEF_AND_SALAD_FROM_FEEDR_ON_MONDAY}"
        "  2 × Lemonade was not added, because 2 × Lemonade costs more than the "
        "£1.50 left of your credit.\n"
        "  £1.50 of your credit is left. Add Lemonade (£1.50) to Mon 14 Dec? [y/N] "
        "\n"
        "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )


def test_an_item_that_the_user_keeps_is_not_an_item_of_an_unconfirmed_order(
    fuelr, fake_feedr, fake_openai, type_into_terminal, db_path
):
    fuelr("propose")
    fuelr("approve")
    lemonade = fake_feedr.add_menu_item("drink", LEMONADE, 150)
    kept_lemonade = fake_feedr.order_on_website(lemonade)
    type_into_terminal("y\n")
    fuelr("approve", "14")
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 2}]
    }
    fuelr("ask", "Another lemonade on Monday")
    # Feedr places the order of the second lemonade, and fuelr does not hear
    # back.
    fake_feedr.operations_without_response = {"OrderProgress"}
    fuelr("approve")
    fake_feedr.place_latest_order()
    fake_feedr.operations_without_response = set()

    code, out, _ = fuelr("approve")

    # fuelr takes the lemonade that Feedr placed as the lemonade of the order
    # that fuelr sent, and not the lemonade that the user keeps, which Feedr
    # lists first.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.50  Lemonade\n"
        "  £1.50  Lemonade, which you ordered on Feedr's website\n"
        " £17.95  ordered and paid by your credit\n",
    )
    assert kept_lemonade["id"] not in order_item_ids(db_path)
    assert saved_answers(db_path) == ([kept_lemonade["id"]], [])


# What `approve` does for a day on which the user ordered on Feedr's website, and
# fuelr did not place an order on that same day.

COKE = "Coke"
# The Coke is the second item that `order_chicken_on_website` adds to the menu.
COKE_CORE_ID = "64c0ffee0000000000000105"
# What `approve` prints for Monday after the user ordered the chicken on Feedr's
# website, and fuelr ordered a lemonade that the user asked for.
CHICKEN_AND_LEMONADE_ORDERED_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    " £11.95  Roast chicken with rice and greens, which you ordered on Feedr's "
    "website\n"
    "  £1.50  Lemonade\n"
    " £13.45  ordered and paid by your credit\n"
)


def order_chicken_on_website(fuelr, fake_feedr) -> dict:
    """Has the user order the chicken for Monday on Feedr's website, and has
    `propose` save the chicken as the lunch of the day.

    The chicken costs £11.95, so the order leaves £6.05 of the credit. The menu
    also has a lemonade at £1.50 and a Coke at £0.50. Returns the chicken as an
    ordered item in Feedr's own shape.
    """
    fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fake_feedr.add_menu_item("drink", COKE, 50)
    chicken = fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    fuelr("propose")
    return chicken


def order_lemonade_for_chicken_ordered_on_website(
    fuelr, fake_feedr, fake_openai
) -> None:
    """Has the user order the chicken for Monday on Feedr's website, and then has
    fuelr order a lemonade that the user asks for.
    """
    order_chicken_on_website(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 1}]
    }
    fuelr("ask", "A lemonade on Monday")
    fuelr("approve", "14")


def test_approve_without_a_day_changes_nothing_for_a_lunch_ordered_on_the_website(
    fuelr, fake_feedr
):
    order_chicken_on_website(fuelr, fake_feedr)
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, NOTHING_TO_APPROVE)
    assert fake_feedr.sent("Menu") == []


def test_approve_for_a_day_shows_the_lunch_ordered_on_feedr_s_website(
    fuelr, fake_feedr
):
    order_chicken_on_website(fuelr, fake_feedr)
    fake_feedr.requests.clear()

    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (
        0,
        "Mon 14 Dec\n"
        " £11.95  Roast chicken with rice and greens, which you ordered on Feedr's "
        "website\n"
        " £11.95  ordered and paid by your credit\n",
    )
    assert fake_feedr.sent("PlaceOrder") == []
    assert fake_feedr.sent("CancelOrderItem") == []


def test_approve_orders_an_item_that_the_user_asked_for_a_lunch_ordered_on_the_website(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_chicken_on_website(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 1}]
    }
    fuelr("ask", "A lemonade on Monday")

    code, out, _ = fuelr("approve", "14")

    # fuelr orders the lemonade alone, and the chicken stays ordered.
    assert (code, out) == (0, CHICKEN_AND_LEMONADE_ORDERED_ON_MONDAY)
    (order,) = fake_feedr.orders()
    assert [item["coreId"] for item in order["items"]] == [LEMONADE_CORE_ID]
    assert fake_feedr.sent("CancelOrderItem") == []
    assert items_ordered_by_fuelr(db_path, fake_feedr) == [(LEMONADE, 1)]


def test_a_change_does_not_order_again_a_drink_the_user_cancelled_on_the_website(
    fuelr, fake_feedr, fake_openai
):
    order_lemonade_for_chicken_ordered_on_website(fuelr, fake_feedr, fake_openai)
    cancel_lemonade_on_website(fake_feedr)
    fake_feedr.requests.clear()
    fake_openai.reply_about_day = {"included_items": [{"item": COKE, "quantity": 1}]}

    ask_code, ask_out, _ = fuelr("ask", "Add a Coke on Monday")
    code, out, _ = fuelr("approve", "14")

    assert (ask_code, ask_out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (
                " £11.95  Roast chicken with rice and greens\n"
                "         (ordered on Feedr)",
                ONE_ITEM,
            ),
            ("  £0.50  Coke", ONE_ITEM),
            (" £12.45  Total · £18.00 credit", TWO_ITEMS),
        )
        + "\nYour order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £11.95  Roast chicken with rice and greens, which you ordered on Feedr's "
        "website\n"
        "  £0.50  Coke\n"
        " £12.45  ordered and paid by your credit\n",
    )
    (order,) = fake_feedr.orders()
    assert [(item["coreId"], item["quantity"]) for item in order["items"]] == [
        (COKE_CORE_ID, 1)
    ]
    assert fake_feedr.sent("CancelOrderItem") == []


def test_approve_keeps_without_asking_an_item_added_to_a_lunch_ordered_on_the_website(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    order_lemonade_for_chicken_ordered_on_website(fuelr, fake_feedr, fake_openai)
    # After fuelr ordered the lemonade, the user orders a Coke on Feedr's
    # website too.
    coke = next(
        item for item in fake_feedr.menu_items() if item["liveMenuItem"]["name"] == COKE
    )
    fake_feedr.order_on_website(coke)
    fake_feedr.requests.clear()
    type_into_terminal("n\n")

    code, out, _ = fuelr("approve", "14")

    # The user ordered the lunch of the day, so fuelr keeps the Coke without
    # asking.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £11.95  Roast chicken with rice and greens, which you ordered on Feedr's "
        "website\n"
        "  £0.50  Coke, which you ordered on Feedr's website\n"
        "  £1.50  Lemonade\n"
        " £13.95  ordered and paid by your credit\n",
    )
    assert fake_feedr.sent("CancelOrderItem") == []


def test_approve_cancels_an_item_of_a_lunch_ordered_on_the_website_when_asked(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_chicken_on_website(fuelr, fake_feedr)
    lemonade = next(
        item
        for item in fake_feedr.menu_items()
        if item["liveMenuItem"]["name"] == LEMONADE
    )
    ordered_lemonade = fake_feedr.order_on_website(lemonade)
    fake_openai.reply_about_day = {"left_out_items": [LEMONADE]}
    fuelr("ask", "No lemonade on Monday")

    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (
        0,
        "Mon 14 Dec\n"
        " £11.95  Roast chicken with rice and greens, which you ordered on Feedr's "
        "website\n"
        " £11.95  ordered and paid by your credit\n"
        "  fuelr cancelled Lemonade.\n",
    )
    (cancel_order_item,) = fake_feedr.sent("CancelOrderItem")
    assert (
        json.loads(cancel_order_item.content)["variables"]["id"]
        == (ordered_lemonade["id"])
    )
    assert fake_feedr.orders() == []


@pytest.mark.parametrize("propose_again", [False, True])
def test_approve_keeps_a_new_website_order_after_cancelling_the_previous_lunch(
    fuelr, fake_feedr, fake_openai, propose_again
):
    order_lemonade_for_chicken_ordered_on_website(fuelr, fake_feedr, fake_openai)
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday")
    fuelr("approve", "14")
    assert fake_feedr.ordered_items[MONDAY] == []

    # The user orders the beef before the next run of `propose`. The earlier
    # request for no lunch cancelled the chicken and the lemonade only.
    ordered_beef = fake_feedr.order_on_website(beef(fake_feedr))
    fake_feedr.requests.clear()
    if propose_again:
        fuelr("propose")
    code, out, _ = fuelr("approve", "14")

    assert (code, out) == (
        0,
        "Mon 14 Dec\n"
        " £14.95  Slow-cooked beef with mash, which you ordered on Feedr's website\n"
        " £14.95  ordered and paid by your credit\n",
    )
    assert fake_feedr.ordered_items[MONDAY] == [ordered_beef]
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []


def test_approve_says_your_order_was_not_changed_when_ordering_has_closed(
    fuelr, fake_feedr, fake_openai
):
    order_chicken_on_website(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 1}]
    }
    fuelr("ask", "A lemonade on Monday")
    fake_feedr.meal_service()["timeslots"][0]["ordersAreOpen"] = False

    code, out, _ = fuelr("approve")

    # The chicken stays ordered, so `approve` does not say that the lunch was not
    # ordered.
    assert (code, out) == (
        0,
        "Mon 14 Dec\n"
        "  Your order was not changed, because ordering for the day has closed.\n",
    )


def test_approve_says_your_order_was_not_changed_when_an_item_has_sold_out(
    fuelr, fake_feedr, fake_openai
):
    order_chicken_on_website(fuelr, fake_feedr)
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 1}]
    }
    fuelr("ask", "A lemonade on Monday")
    lemonade = next(
        item
        for item in fake_feedr.menu_items()
        if item["liveMenuItem"]["name"] == LEMONADE
    )
    lemonade["quantityRemaining"] = 0

    code, out, _ = fuelr("approve")

    # The chicken stays ordered, so `approve` does not say that the lunch was not
    # ordered.
    assert (code, out) == (
        0,
        "Mon 14 Dec\n"
        "  Your order was not changed, because Lemonade is sold out. "
        "Run `fuelr propose` for a new lunch proposal.\n",
    )


def test_a_new_profile_needs_a_check_before_approve_changes_an_existing_order(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    fuelr("propose")
    assert fuelr("approve")[1] == BEEF_ORDERED_ON_MONDAY
    fake_openai.reply_about_day = {
        "included_items": [
            {"item": "Roast chicken with rice and greens", "quantity": 1}
        ],
        "left_out_items": ["Slow-cooked beef with mash"],
    }
    assert fuelr("ask", "Swap the beef for chicken on Monday")[0] == 0
    fake_openai.message_requests = {
        "asks_about_day": False,
        "foods_not_eaten": ["pork"],
    }
    type_into_terminal("y\n")
    assert "Profile saved." in fuelr("ask", "I don't eat pork")[1]
    fake_feedr.requests.clear()
    fake_openai.requests.clear()

    code, out, err = fuelr("approve", "14")

    assert (code, err) == (0, "")
    assert "has yet to check Roast chicken with rice and greens" in out
    assert "Run `fuelr propose`" in out
    assert fake_openai.requests == []
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []

    # A new proposal checks the pending replacement against the profile.
    assert "Roast chicken" in fuelr("propose")[1]
    fake_openai.requests.clear()
    assert "ordered and paid by your credit" in fuelr("approve", "14")[1]
    assert fake_openai.requests == []
    assert len(fake_feedr.sent("CancelOrderItem")) == 1
    assert len(fake_feedr.sent("PlaceOrder")) == 1
