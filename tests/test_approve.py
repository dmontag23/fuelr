"""`fuelr approve`, run end to end against fake Cognito, Feedr, and Keychain
dependencies.
"""

import json
import sqlite3
import sys
from collections.abc import Callable
from pathlib import Path

import pytest

from fuelr import cli

# The lunch day in the fixtures, and the day after it, as Feedr names the days.
MONDAY = "2026-12-14T00:00:00.000Z"
TUESDAY = "2026-12-15T00:00:00.000Z"
SAVED_TOKEN = ("fuelr", "feedr-refresh-token")
OPENAI_API_KEY = ("fuelr", "openai-api-key")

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


def test_approve_orders_two_of_one_item(fuelr, fake_feedr, fake_openai):
    lemonade = fake_feedr.add_menu_item("drinks", "Lemonade", 150)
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
    fake_feedr.add_menu_item("sides", "Crunchy slaw", 175)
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
    assert len(fake_feedr.sent("DeliverySlots")) == 1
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

    (order_cost,) = fake_feedr.sent("OrderCost")
    sent = json.loads(order_cost.content)
    assert sent["variables"] == {"transactionId": "12345a678b9"}
    assert (
        "ccOrderByTransaction(transactionId: $transactionId) "
        "{ subsidyCreditsUsed subtotal }" in " ".join(sent["query"].split())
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
    fake_feedr.order_cost[1]["data"]["ccOrderByTransaction"] = {
        "subsidyCreditsUsed": 13.95,
        "subtotal": 13.95,
    }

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
    lunch = fake_feedr.user["upcomingCcMenus"][0]["lunch"]
    lunch["orderedItems"]["orderPlaced"] = True

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == not_ordered("Mon 14 Dec", "the day already has an order on Feedr.")
    assert fake_feedr.sent("PlaceOrder") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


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
    fake_feedr.add_menu_item("sides", "Seasonal greens", 175)
    fake_feedr.add_menu_item("drinks", "Sparkling water", 125)
    fake_feedr.order_cost[1]["data"]["ccOrderByTransaction"] = {
        "subsidyCreditsUsed": 17.95,
        "subtotal": 17.95,
    }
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
    fake_feedr.add_menu_item("sides", "Seasonal greens", 175)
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
    fake_feedr.order_cost[1]["data"]["ccOrderByTransaction"] = {
        "subsidyCreditsUsed": 15.55,
        "subtotal": 15.55,
    }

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
    fake_feedr.add_menu_item("sides", "Seasonal greens", 175)
    water = fake_feedr.add_menu_item("drinks", "Sparkling water", 125)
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
    fake_feedr.add_menu_item("sides", "Seasonal greens", 175)
    fuelr("propose")
    fake_feedr.menu_items(category="sides").clear()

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
        ("sides", "Seasonal greens", "Seasonal greens is not a Halal side"),
        ("drinks", "Sparkling water", "Sparkling water is not a Halal drink"),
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
    water = fake_feedr.add_menu_item("drinks", "Sparkling water", 125)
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
        "Feedr refused the order. Feedr returned an error: Ordering has closed",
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
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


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
        f"Feedr refused the order. Feedr returned an error: {error_message}",
    )
    assert fake_feedr.sent("OrderCost") == []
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
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


def test_approve_says_so_when_feedr_does_not_confirm_the_order(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.order_progress = [fake_feedr.order_in_progress]

    code, out, _ = fuelr("approve")

    assert (code, out) == (0, ORDER_NOT_CONFIRMED_ON_MONDAY)
    assert len(fake_feedr.sent("OrderProgress")) == 30
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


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
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


def test_an_order_is_not_reported_as_refused_when_the_connection_drops_after_the_order(
    fuelr, fake_feedr, db_path
):
    fuelr("propose")
    fake_feedr.operations_without_response = {"OrderProgress"}

    code, out, err = fuelr("approve")

    assert (code, out, err) == (0, ORDER_NOT_CONFIRMED_ON_MONDAY, "")
    assert [status for _, status, _ in saved_lunches(db_path)] == ["proposed"]


@pytest.mark.parametrize(
    "order_cost",
    [
        (500, {"errors": [{"message": "Internal error"}]}),
        (200, {"data": {"ccOrderByTransaction": None}}),
    ],
)
def test_a_lunch_is_ordered_even_when_fuelr_cannot_read_what_the_order_cost(
    fuelr, fake_feedr, db_path, order_cost
):
    fuelr("propose")
    fake_feedr.order_cost = order_cost

    code, out, _ = fuelr("approve")

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £14.95  ordered\n"
        "  fuelr could not read what Feedr charged for the order. "
        "Look at the order on Feedr's website.\n"
    )
    assert [status for _, status, _ in saved_lunches(db_path)] == ["ordered"]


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
    assert fake_feedr.sent("OrderCost") == []
    assert [status for _, status, _ in saved_lunches(db_path)] == ["ordered"]


def test_approve_tells_the_user_what_feedr_charges_to_the_user(fuelr, fake_feedr):
    fuelr("propose")
    # The credit of the day paid £10.00 of the order.
    fake_feedr.order_cost[1]["data"]["ccOrderByTransaction"] = {
        "subsidyCreditsUsed": 10,
        "subtotal": 14.95,
    }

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
    _, tuesday = fake_feedr.user["upcomingCcMenus"]
    tuesday["lunch"]["orderedItems"]["orderPlaced"] = True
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
        f"  {yellow}Not ordered, "
        f"because the day already has an order on Feedr.{end}\n"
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
    assert err == "Feedr returned an error: Internal error\n"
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
    lunch = fake_feedr.user["upcomingCcMenus"][0]["lunch"]
    lunch["orderedItems"]["orderPlaced"] = False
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
    lunch = fake_feedr.user["upcomingCcMenus"][0]["lunch"]
    lunch["orderedItems"]["orderPlaced"] = False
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
