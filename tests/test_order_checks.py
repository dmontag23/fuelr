"""Read-only checks of items already ordered when a Feedr profile changes."""

from datetime import date

import pytest

from fuelr import feedr, order_checks

SESSION = feedr.Session("id-token", "access-token", "refresh-token")
MONDAY = date(2026, 12, 14)
BEEF = "Slow-cooked beef with mash"


def check_orders() -> list[order_checks.OrderWarning]:
    with feedr.client() as http:
        user = feedr.canteen_user(http, SESSION)
        return order_checks.check_orders(http, SESSION, user)


def test_checks_every_placed_item_even_after_ordering_closes(
    fuelr, fake_feedr, fake_openai
):
    assert fuelr("propose")[0] == 0
    assert fuelr("approve")[0] == 0
    cookie = fake_feedr.add_menu_item("side", "Cookie", 150)
    cookie["liveMenuItem"]["allergens"] = ["mustard"]
    fake_feedr.order_on_website(cookie)["canCancel"] = False
    fake_feedr.meal_service()["timeslots"][0]["ordersAreOpen"] = False
    fake_feedr.add_lunch_day("2026-12-15T00:00:00.000Z", "2026-12-15T12:00:00.000Z")
    fake_feedr.user["allergens"]["mustard"] = True
    fake_feedr.requests.clear()
    fake_openai.requests.clear()

    warnings = check_orders()

    assert [warning.item_name for warning in warnings] == [BEEF, "Cookie"]
    assert all(
        warning.day == MONDAY and "allergen" in warning.reason for warning in warnings
    )
    assert len(fake_feedr.sent("Menu")) == 1
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")
    assert not fake_openai.requests


def test_stock_credit_and_unchosen_options_do_not_affect_an_existing_order(fake_feedr):
    beef = fake_feedr.menu_items()[1]
    fake_feedr.add_option_groups(beef)
    fake_feedr.order_on_website(beef, option_choice_names=("Steamed rice",))
    beef["quantityRemaining"] = 0
    fake_feedr.meal_service()["availableSubsidy"] = 0
    fake_feedr.user["allergens"]["milk"] = True
    fake_feedr.user["dietaryPreferences"]["halal"] = True

    assert check_orders() == []
    assert len(fake_feedr.sent("OptionGroups")) == 1


def test_an_ordered_choice_has_its_own_allergens_and_dietary_labels(fake_feedr):
    beef = fake_feedr.menu_items()[1]
    group, _ = fake_feedr.add_option_groups(beef)
    group["items"][0]["item"]["dietaries"] = ["vegan"]
    fake_feedr.order_on_website(
        beef, option_choice_names=("Steamed rice", "Peppercorn sauce")
    )
    fake_feedr.user["allergens"]["milk"] = True
    fake_feedr.user["dietaryPreferences"]["halal"] = True

    rice, sauce = check_orders()

    assert rice.item_name == f"{BEEF} (Steamed rice)"
    assert "dietary labels" in rice.reason
    assert sauce.item_name == f"{BEEF} (Peppercorn sauce)"
    assert "allergen" in sauce.reason
    assert len(fake_feedr.sent("OptionGroups")) == 1


@pytest.mark.parametrize("problem", ["removed", "ambiguous", "no groups"])
def test_cannot_guess_which_choice_was_ordered(fake_feedr, problem):
    beef = fake_feedr.menu_items()[1]
    group, sauce = fake_feedr.add_option_groups(beef)
    fake_feedr.order_on_website(beef, option_choice_names=("Steamed rice",))
    if problem == "removed":
        del group["items"][0]
    elif problem == "ambiguous":
        sauce["items"][0]["item"]["name"] = "Steamed rice"
    else:
        beef["liveMenuItem"]["options"] = []
    fake_feedr.user["allergens"]["milk"] = True

    (warning,) = check_orders()

    assert warning.item_name == f"{BEEF} (Steamed rice)"
    assert "could not match" in warning.reason


@pytest.mark.parametrize(
    ("allergens", "reason"), [([], "no allergen information"), (["other"], "recognise")]
)
def test_warns_when_the_vendor_did_not_give_usable_allergens(
    fake_feedr, allergens, reason
):
    beef = fake_feedr.menu_items()[1]
    fake_feedr.order_on_website(beef)
    beef["liveMenuItem"]["allergens"] = allergens
    fake_feedr.user["allergens"]["milk"] = True

    (warning,) = check_orders()

    assert warning.item_name == BEEF
    assert reason in warning.reason


def test_warns_when_the_ordered_item_has_left_the_menu(fake_feedr):
    beef = fake_feedr.menu_items()[1]
    fake_feedr.order_on_website(beef)
    beef["liveMenuItem"]["isActive"] = False
    fake_feedr.user["dietaryPreferences"]["vegan"] = True

    (warning,) = check_orders()

    assert warning.day == MONDAY
    assert warning.item_name == BEEF
    assert "could not match" in warning.reason


def test_a_missing_menu_does_not_hide_a_conflict_on_another_day(fake_feedr):
    fake_feedr.user["dietaryPreferences"]["vegan"] = True
    fake_feedr.order_on_website(fake_feedr.menu_items()[1])
    fake_feedr.meal_service()["timeslots"] = []
    tuesday = "2026-12-15T00:00:00.000Z"
    fake_feedr.add_lunch_day(tuesday, "2026-12-15T12:00:00.000Z")
    fake_feedr.order_on_website(fake_feedr.menu_items(tuesday)[1], day=tuesday)

    missing, conflict = check_orders()

    assert missing.day is None and missing.item_name is None
    assert "no menu" in missing.reason
    assert conflict.day == date(2026, 12, 15)
    assert conflict.item_name == BEEF
    assert "dietary labels" in conflict.reason


def test_an_order_feedr_no_longer_lists_cannot_be_checked(fake_feedr):
    fake_feedr.user["allergens"]["milk"] = True
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    with feedr.client() as http:
        user = feedr.canteen_user(http, SESSION)
        fake_feedr.cancel_on_website()
        (warning,) = order_checks.check_orders(http, SESSION, user)
    assert warning.day == MONDAY
    assert warning.item_name is None
    assert "did not list" in warning.reason


def test_no_restrictions_need_no_menu_checks(fake_feedr):
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    assert check_orders() == []
    assert not fake_feedr.sent("Menu")
