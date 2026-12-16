"""Choosing whether to switch the main of a lunch that the user has edited."""

from contextlib import closing

import pytest

from fuelr import store

CHICKEN = "Roast chicken with rice and greens"
BEEF = "Slow-cooked beef with mash"
PROTEIN = {
    "nutrient": "protein_g",
    "aim": "maximize",
    "daily_amount": None,
    "priority": 1,
}
SUGGESTION = (
    f"{CHICKEN} (£11.95) fits your goals better than {BEEF}, with 23 g more protein."
)
QUESTION = f"Switch the main on Mon 14 Dec to {CHICKEN} (£11.95)? [y/N]"
SWITCHED = f"Switched from {BEEF} to {CHICKEN} after your goal change."


def saved_lunch(fake_feedr) -> store.SavedLunchProposal:
    with closing(store.connect()) as db:
        (lunch,) = store.load_lunch_proposals(db, str(fake_feedr.user["id"]))
    return lunch


@pytest.fixture
def chicken(fake_feedr):
    """The chicken has more protein than either of the other mains."""
    chicken = fake_feedr.menu_items()[0]
    fake_feedr.item_details[chicken["liveMenuItem"]["_id"]] = {"macros_protein": 43}
    return chicken


def propose_before_chicken_returns(fuelr, fake_openai, type_into_terminal, chicken):
    """An ordinary edit can now offer the chicken, which was sold out."""
    chicken["quantityRemaining"] = 0
    fake_openai.message_requests = {"asks_about_day": False, "goals": [PROTEIN]}
    type_into_terminal("y\n")
    assert fuelr("ask", "Maximize protein")[0] == 0
    fake_openai.message_requests = {}
    assert BEEF in fuelr("propose")[1]
    chicken["quantityRemaining"] = 10


def test_changing_goals_repicks_an_untouched_lunch_and_keeps_the_food_checks(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken
):
    fake_openai.message_requests = {
        "asks_about_day": False,
        "foods_not_eaten": ["pork"],
    }
    type_into_terminal("y\n")
    fuelr("ask", "I don't eat pork")
    assert BEEF in fuelr("propose")[1]
    fake_openai.requests.clear()
    fake_openai.message_requests = {"asks_about_day": False, "goals": [PROTEIN]}
    type_into_terminal("yes\nyes\n")

    code, out, err = fuelr("ask", "Maximize protein")

    assert (code, err) == (0, "")
    assert "Profile saved." in out and SWITCHED in out
    assert "Switch the main" not in out
    assert saved_lunch(fake_feedr).picks[0].name == CHICKEN
    fake_openai.message_requests = {
        "asks_about_day": False,
        "goals_to_remove": ["protein_g"],
    }
    assert BEEF in fuelr("ask", "Remove my protein goal")[1]
    assert saved_lunch(fake_feedr).picks[0].name == BEEF
    assert fake_openai.sent("check menu") == []


@pytest.mark.parametrize("named_main", [False, True])
def test_changing_goals_switches_only_a_main_that_fuelr_picked_on_an_edited_day(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken, named_main
):
    fake_feedr.add_menu_item("side", "Pea salad", 175)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "number_of_drinks": 0,
        "included_items": [{"item": BEEF, "quantity": 1}] if named_main else [],
    }
    fuelr("ask", "No drinks on Monday" + (", keep the beef" if named_main else ""))
    fake_openai.message_requests = {"asks_about_day": False, "goals": [PROTEIN]}
    type_into_terminal("y\n")

    code, out, err = fuelr("ask", "Maximize protein")

    assert (code, err) == (0, "")
    assert "Switch the main" not in out
    assert (SWITCHED in out) == (not named_main)
    expected = [BEEF if named_main else CHICKEN, "Pea salad"]
    assert [p.name for p in saved_lunch(fake_feedr).picks] == expected
    assert SWITCHED not in fuelr("propose")[1]
    assert [p.name for p in saved_lunch(fake_feedr).picks] == expected


def test_a_goal_for_one_edited_day_switches_the_main_and_shows_the_lunch_target(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken
):
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    fuelr("ask", "No drinks on Monday")
    fake_openai.reply_about_day = {
        "goals": [PROTEIN | {"aim": "target", "daily_amount": 129}]
    }
    type_into_terminal("n\n")

    code, out, err = fuelr("ask", "Target 43 g protein at lunch on Monday")

    assert (code, err) == (0, "")
    assert "target 129 g of protein a day (43 g at lunch)" in out
    assert SWITCHED in out and "Switch the main" not in out
    assert saved_lunch(fake_feedr).picks[0].name == CHICKEN
    assert SWITCHED not in fuelr("propose")[1]
    assert saved_lunch(fake_feedr).picks[0].name == CHICKEN


def test_resetting_the_lunch_restores_the_original_main_without_a_goal_change_notice(
    fuelr, fake_openai, chicken
):
    original = fuelr("propose")
    assert BEEF in original[1]
    fake_openai.reply_about_day = {"goals": [PROTEIN]}
    assert SWITCHED in fuelr("ask", "Maximize protein on Monday")[1]

    fake_openai.reply_about_day = {"forget_earlier_changes": True}
    assert fuelr("ask", "Go back to the original lunch on Monday") == original
    assert fuelr("propose") == original


def test_an_automatic_switch_keeps_a_paid_base_and_remains_fuelrs_choice(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken
):
    fake_feedr.add_option_groups(chicken)
    fake_openai.estimates["Roast vegetables"] = {"protein_g": 12}
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    fuelr("ask", "No drinks on Monday")
    fake_openai.message_requests = {"asks_about_day": False, "goals": [PROTEIN]}
    type_into_terminal("y\ny\n")

    assert SWITCHED in fuelr("ask", "Maximize protein")[1]
    main = saved_lunch(fake_feedr).overrides.included_items[0]
    assert main.picked_by_fuelr
    assert main.option_groups[0].choices[0].name == "Roast vegetables"
    assert "Roast vegetables" in fuelr("propose")[1]
    fake_openai.message_requests = {
        "asks_about_day": False,
        "goals": [PROTEIN | {"aim": "minimize"}],
    }
    assert f"Switched from {CHICKEN} to {BEEF}" in fuelr("ask", "Minimize protein")[1]
    assert saved_lunch(fake_feedr).picks[0].name == BEEF


@pytest.mark.parametrize("answer", ["n\n", "\n", "maybe\n", ""])
def test_only_yes_switches_a_kept_main_and_explicitly_keeping_it_stops_the_question(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken, answer
):
    propose_before_chicken_returns(fuelr, fake_openai, type_into_terminal, chicken)
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    type_into_terminal(answer)

    code, out, err = fuelr("ask", "No drinks on Monday")

    assert (code, err) == (0, "")
    assert SUGGESTION in out and QUESTION in out
    before = saved_lunch(fake_feedr)
    assert before.picks[0].name == BEEF
    type_into_terminal("y\n")
    out = fuelr("propose")[1]
    assert SUGGESTION + " fuelr switches to it if you ask." in out
    assert QUESTION not in out
    assert saved_lunch(fake_feedr) == before
    fake_openai.reply_about_day = {"included_items": [{"item": BEEF, "quantity": 1}]}
    assert QUESTION not in fuelr("ask", "Keep Monday's main")[1]
    assert not saved_lunch(fake_feedr).overrides.included_items[0].picked_by_fuelr
    assert SUGGESTION not in fuelr("propose")[1]


def test_a_switch_keeps_the_other_items_and_then_offers_sides_at_the_new_price(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken
):
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fake_feedr.add_menu_item("side", "Pea salad", 375)
    propose_before_chicken_returns(fuelr, fake_openai, type_into_terminal, chicken)
    fake_openai.reply_about_day = {"number_of_drinks": 1}
    type_into_terminal("y\ny\n")

    code, out, err = fuelr("ask", "Only one drink on Monday")

    assert (code, err) == (0, "")
    assert out.index(QUESTION) < out.index(
        "£4.55 of your credit is left. Add Pea salad (£3.75) to Mon 14 Dec?"
    )
    assert out.count(QUESTION) == 1
    lunch = saved_lunch(fake_feedr)
    assert [p.name for p in lunch.picks] == [CHICKEN, "Lemonade", "Pea salad"]
    assert lunch.overrides.number_of_drinks == 1
    assert [
        p.name for p in lunch.overrides.included_items if not p.picked_by_fuelr
    ] == [CHICKEN, "Pea salad"]
    assert len(fake_openai.sent("reply about day")) == 1
    assert fake_feedr.orders() == []
    fuelr("propose")
    assert saved_lunch(fake_feedr) == lunch


def test_a_switch_accepts_the_choice_in_the_price_and_the_estimated_difference(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken
):
    fake_feedr.add_option_groups(chicken)
    fake_openai.estimates["Roast vegetables"] = {"protein_g": 12}
    propose_before_chicken_returns(fuelr, fake_openai, type_into_terminal, chicken)
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    type_into_terminal("y\n")

    code, out, err = fuelr("ask", "No drinks on Monday")

    assert (code, err) == (0, "")
    assert f"{CHICKEN} (Roast vegetables · £12.70)" in out
    assert "with ~35 g more protein." in out
    assert saved_lunch(fake_feedr).picks[0].option_choices[0].name == "Roast vegetables"


def test_a_switch_cannot_drop_a_side_when_the_menu_changes_before_the_yes(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken
):
    fake_feedr.add_menu_item("side", "Pea salad", 175)
    propose_before_chicken_returns(fuelr, fake_openai, type_into_terminal, chicken)
    fake_openai.reply_about_day = {"number_of_drinks": 0}

    def raise_the_price():
        chicken["liveVariation"]["priceCustomerFacing"] = 1795

    type_into_terminal("y\n", on_answer=raise_the_price)
    code, out, err = fuelr("ask", "No drinks on Monday")

    assert (code, err) == (0, "")
    assert QUESTION in out and "fuelr did not switch the main." in out
    assert [p.name for p in saved_lunch(fake_feedr).picks] == [BEEF, "Pea salad"]


def test_a_switch_that_would_cost_the_user_a_side_is_never_offered(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken
):
    fake_feedr.add_menu_item("side", "Pea salad", 175)
    chicken["liveVariation"]["priceCustomerFacing"] = 1795
    propose_before_chicken_returns(fuelr, fake_openai, type_into_terminal, chicken)
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    type_into_terminal("y\n")

    code, out, err = fuelr("ask", "No drinks on Monday")

    assert (code, err) == (0, "")
    assert "Switch the main" not in out and "fits your goals better" not in out
    assert [p.name for p in saved_lunch(fake_feedr).picks] == [BEEF, "Pea salad"]


def test_a_goal_change_leaves_an_order_alone_until_the_user_changes_the_day(
    fuelr, fake_feedr, fake_openai, type_into_terminal, chicken
):
    fuelr("propose")
    assert fuelr("approve")[0] == 0
    before = saved_lunch(fake_feedr)
    fake_feedr.requests.clear()
    fake_openai.message_requests = {"asks_about_day": False, "goals": [PROTEIN]}
    type_into_terminal("y\ny\n")
    assert QUESTION not in fuelr("ask", "Maximize protein")[1]
    assert saved_lunch(fake_feedr) == before
    assert fake_feedr.sent("Menu") == []
    fake_openai.message_requests = {}
    fake_openai.reply_about_day = {"number_of_drinks": 0}

    code, out, err = fuelr("ask", "No drinks on Monday")

    assert (code, err) == (0, "")
    assert QUESTION in out
    assert "Run `fuelr approve 14` to change it." in out
    assert saved_lunch(fake_feedr).picks[0].name == CHICKEN
    assert fake_feedr.sent("PlaceOrder") == fake_feedr.sent("CancelOrderItem") == []
