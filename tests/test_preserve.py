"""What a later run of `propose` keeps of the lunch the user has seen."""

from contextlib import closing
from dataclasses import asdict
from datetime import date

import pytest

from fuelr import core, store
from fuelr.goals import Goal

MONDAY = date(2026, 12, 14)
TUESDAY = date(2026, 12, 15)
BEEF = "Slow-cooked beef with mash"
CHICKEN = "Roast chicken with rice and greens"


def saved_lunch(fake_feedr) -> store.SavedLunchProposal:
    with closing(store.connect()) as db:
        (lunch,) = store.load_lunch_proposals(db, str(fake_feedr.user["id"]))
    return lunch


def test_the_next_run_keeps_the_whole_lunch_and_picks_for_new_days(fuelr, fake_feedr):
    _, beef, _ = fake_feedr.menu_items()
    beef["quantityRemaining"] = 0
    fake_feedr.add_menu_item("side", "Greens", 175)
    fake_feedr.add_menu_item("drink", "Water", 125)
    code, out, err = fuelr("propose")
    assert (code, err) == (0, "")
    original = saved_lunch(fake_feedr)
    assert [pick.name for pick in original.picks] == [CHICKEN, "Greens", "Water"]

    # The beef would win now. Even keeping the chicken, the new side would
    # fit the credit left after the greens and the water.
    beef["quantityRemaining"] = 120
    fake_feedr.add_menu_item("side", "Slaw", 305)
    assert fuelr("propose") == (0, out, "")
    assert saved_lunch(fake_feedr) == original

    fake_feedr.add_lunch_day(
        "2026-12-15T00:00:00.000Z", delivery_start="2026-12-15T12:00:00.000Z"
    )
    assert core.daily_proposals() == [core.ProposalChange(TUESDAY, None, (BEEF,))]
    assert core.daily_proposals() == []
    code, both_days, err = fuelr("propose")
    assert (code, err) == (0, "")
    assert both_days.startswith(out)
    with closing(store.connect()) as db:
        monday, tuesday = store.load_lunch_proposals(db, str(fake_feedr.user["id"]))
    assert monday == original
    assert tuesday.picks[0].name == BEEF
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


def test_the_saved_choice_stays_when_feedr_lists_it_last_and_changes_the_price(
    fuelr, fake_feedr
):
    _, beef, _ = fake_feedr.menu_items()
    group, _ = fake_feedr.add_option_groups(beef)
    assert "Steamed rice" in fuelr("propose")[1]
    (main,) = saved_lunch(fake_feedr).picks
    group["items"].reverse()
    group["items"][-1]["price"] = 50
    beef["liveVariation"]["priceCustomerFacing"] = 1050

    assert core.daily_proposals() == []
    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Steamed rice" in out and "£11.00" in out
    (kept,) = saved_lunch(fake_feedr).picks
    assert kept.core_id == main.core_id
    assert kept.option_choices[0].choice_id == main.option_choices[0].choice_id
    assert kept.total_price_pence == 1100


def test_a_different_choice_with_the_same_name_is_still_a_replacement(
    fuelr, fake_feedr
):
    _, beef, _ = fake_feedr.menu_items()
    group, _ = fake_feedr.add_option_groups(beef)
    assert "Steamed rice" in fuelr("propose")[1]
    group["items"][0]["_id"] = "another-serving-of-rice"

    (change,) = core.daily_proposals()
    assert change.day == MONDAY
    assert change.before == change.after == (f"{BEEF} (Steamed rice)",)
    assert core.daily_proposals() == []


def test_a_lost_choice_keeps_the_main_and_the_drink(fuelr, fake_feedr):
    _, beef, _ = fake_feedr.menu_items()
    group, _ = fake_feedr.add_option_groups(beef)
    fake_feedr.add_menu_item("drink", "Water", 125)
    assert "Steamed rice" in fuelr("propose")[1]
    del group["items"][0]
    fake_feedr.add_menu_item("main", "Steak plate", 1650)

    assert core.daily_proposals() == [
        core.ProposalChange(
            MONDAY,
            (f"{BEEF} (Steamed rice)", "Water"),
            (f"{BEEF} (Roast vegetables)", "Water"),
        )
    ]
    assert core.daily_proposals() == []
    assert "Roast vegetables" in fuelr("propose")[1]
    main, drink = saved_lunch(fake_feedr).picks
    assert (main.name, drink.name) == (BEEF, "Water")
    assert [choice.name for choice in main.option_choices] == ["Roast vegetables"]


def test_a_vendor_removing_every_base_keeps_the_same_main(fuelr, fake_feedr):
    _, beef, _ = fake_feedr.menu_items()
    fake_feedr.add_option_groups(beef)
    assert "Steamed rice" in fuelr("propose")[1]
    beef["liveMenuItem"]["options"] = []
    fake_feedr.option_groups.clear()
    fake_feedr.requests.clear()

    assert core.daily_proposals() == [
        core.ProposalChange(MONDAY, (f"{BEEF} (Steamed rice)",), (BEEF,))
    ]
    assert not fake_feedr.sent("OptionGroups")
    assert core.daily_proposals() == []


@pytest.mark.parametrize("change", ["removed", "price", "new group"])
def test_a_free_base_keeps_the_drink_when_the_old_base_no_longer_fits(
    fuelr, fake_feedr, change
):
    _, beef, _ = fake_feedr.menu_items()
    fake_feedr.add_menu_item("drink", "Water", 300)
    if change == "new group":
        before = BEEF
        assert BEEF in fuelr("propose")[1]
        group, _ = fake_feedr.add_option_groups(beef)
    else:
        before = f"{BEEF} (Steamed rice)"
        group, _ = fake_feedr.add_option_groups(beef)
        assert "Steamed rice" in fuelr("propose")[1]
    main, water = saved_lunch(fake_feedr).picks
    if change == "removed":
        del group["items"][0]
    else:
        group["items"][0]["price"] = 75

    # The roast vegetables cost £0.75. The water leaves only £0.05, so
    # the free couscous is the only choice that keeps the whole lunch.
    assert core.daily_proposals() == [
        core.ProposalChange(
            MONDAY,
            (before, "Water"),
            (f"{BEEF} (Buttered couscous)", "Water"),
        )
    ]
    replacement, drink = saved_lunch(fake_feedr).picks
    assert replacement.core_id == main.core_id
    assert drink == water
    assert core.daily_proposals() == []


def test_the_daily_check_reports_a_replacement_once_and_retries_an_empty_day(
    fuelr, fake_feedr
):
    assert BEEF in fuelr("propose")[1]
    chicken, beef, salad = fake_feedr.menu_items()
    beef["quantityRemaining"] = 0
    assert core.daily_proposals() == [core.ProposalChange(MONDAY, (BEEF,), (CHICKEN,))]
    beef["quantityRemaining"] = 120
    assert core.daily_proposals() == []
    assert CHICKEN in fuelr("propose")[1]

    for item in (chicken, beef, salad):
        item["quantityRemaining"] = 0
    assert core.daily_proposals() == [core.ProposalChange(MONDAY, (CHICKEN,), ())]
    assert saved_lunch(fake_feedr).picks == []
    assert core.daily_proposals() == []

    beef["quantityRemaining"] = 120
    assert core.daily_proposals() == [core.ProposalChange(MONDAY, (), (BEEF,))]
    assert saved_lunch(fake_feedr).picks[0].name == BEEF
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


def test_the_daily_check_leaves_out_a_day_the_user_skipped(
    fuelr, fake_feedr, fake_openai
):
    assert core.daily_proposals() == [core.ProposalChange(MONDAY, None, (BEEF,))]
    fake_openai.reply_about_day = {"no_lunch": True}
    assert fuelr("ask", "No lunch on Monday")[0] == 0
    fake_feedr.add_menu_item("main", "Steak plate", 1650)

    assert core.daily_proposals() == []
    lunch = saved_lunch(fake_feedr)
    assert lunch.overrides.no_lunch
    assert not lunch.picks


def test_the_daily_check_leaves_an_order_from_feedrs_website_alone(fuelr, fake_feedr):
    assert BEEF in fuelr("propose")[1]
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])

    assert core.daily_proposals() == []
    lunch = saved_lunch(fake_feedr)
    assert lunch.ordered_by_user
    assert lunch.status is store.LunchProposalStatus.ORDERED
    assert core.daily_proposals() == []
    assert saved_lunch(fake_feedr) == lunch
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


def test_the_daily_check_keeps_approved_lunches_when_a_new_day_opens(fuelr, fake_feedr):
    assert fuelr("propose")[0] == 0
    assert fuelr("approve")[0] == 0
    ordered = saved_lunch(fake_feedr)
    assert ordered.status is store.LunchProposalStatus.ORDERED
    fake_feedr.requests.clear()
    fake_feedr.add_lunch_day(
        "2026-12-15T00:00:00.000Z", delivery_start="2026-12-15T12:00:00.000Z"
    )

    assert core.daily_proposals() == [core.ProposalChange(TUESDAY, None, (BEEF,))]
    assert core.daily_proposals() == []
    with closing(store.connect()) as db:
        monday, _ = store.load_lunch_proposals(db, str(fake_feedr.user["id"]))
    assert monday == ordered
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


def test_approve_cannot_run_during_the_daily_check(fuelr, fake_feedr, monkeypatch):
    assert fuelr("propose")[0] == 0
    fake_feedr.menu_items()[1]["quantityRemaining"] = 0
    check_menus = core._check_menus

    def approve_while_checking(*args):
        code, out, err = fuelr("approve")
        assert (code, out) == (1, "")
        assert "daily check" in err and "fuelr propose" in err
        return check_menus(*args)

    monkeypatch.setattr(core, "_check_menus", approve_while_checking)
    assert core.daily_proposals() == [core.ProposalChange(MONDAY, (BEEF,), (CHICKEN,))]
    monkeypatch.setattr(core, "_check_menus", check_menus)
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")
    assert CHICKEN in fuelr("propose")[1]


def test_a_new_main_must_fit_next_to_the_saved_side_and_drink(fuelr, fake_feedr):
    _, beef, _ = fake_feedr.menu_items()
    fake_feedr.add_menu_item("side", "Greens", 175)
    fake_feedr.add_menu_item("drink", "Water", 125)
    assert BEEF in fuelr("propose")[1]
    beef["quantityRemaining"] = 0
    fake_feedr.add_menu_item("main", "Steak plate", 1700)

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert f"{BEEF} is sold out, so fuelr proposes {CHICKEN} in its place." in out
    replacement = saved_lunch(fake_feedr)
    assert [pick.name for pick in replacement.picks] == [CHICKEN, "Greens", "Water"]
    assert not replacement.overrides.has_item_changes
    beef["quantityRemaining"] = 120
    assert BEEF not in fuelr("propose")[1]
    assert saved_lunch(fake_feedr) == replacement
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


def test_a_new_side_keeps_the_drink_and_leaves_out_sauces(
    fuelr, fake_feedr, fake_openai
):
    spinach = fake_feedr.add_menu_item("side", "Spinach", 175)
    fake_feedr.add_menu_item("drink", "Water", 125)
    assert "Spinach" in fuelr("propose")[1]
    spinach["quantityRemaining"] = 0
    fake_feedr.add_menu_item("side", "Slaw", 150)
    fake_feedr.add_menu_item("drink", "Lemonade", 155)
    fake_feedr.add_menu_item("side", "Garlic mayo", 180)
    fake_openai.sides_not_eaten_on_their_own.add("Garlic mayo")

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Spinach is sold out, so fuelr proposes Slaw in its place." in out
    lunch = saved_lunch(fake_feedr)
    assert {pick.name for pick in lunch.picks} == {BEEF, "Water", "Slaw"}
    assert not lunch.overrides.has_item_changes


@pytest.mark.parametrize("change", ["allergen", "credit", "removed"])
def test_the_main_must_still_pass_the_checks_of_propose(fuelr, fake_feedr, change):
    assert BEEF in fuelr("propose")[1]
    if change == "allergen":
        fake_feedr.user["allergens"]["mustard"] = True
    elif change == "credit":
        fake_feedr.meal_service()["availableSubsidy"] = 12
    else:
        del fake_feedr.menu_items()[1]

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert BEEF in out and f"fuelr proposes {CHICKEN} in its place." in out
    assert saved_lunch(fake_feedr).picks[0].name == CHICKEN


def test_a_replacement_keeps_the_quantity_and_leaves_out_the_main_the_user_refused(
    fuelr, fake_feedr, fake_openai
):
    _, beef, salad = fake_feedr.menu_items()
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    assert BEEF in fuelr("propose")[1]
    fake_openai.reply_about_day = {
        "left_out_items": [CHICKEN],
        "included_items": [{"item": "Lemonade", "quantity": 2}],
    }
    assert "2 × Lemonade" in fuelr("ask", "No chicken and two lemonades on Monday")[1]
    changes = saved_lunch(fake_feedr).overrides
    beef["quantityRemaining"] = 0

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "2 × Lemonade" in out
    lunch = saved_lunch(fake_feedr)
    main, drink = lunch.picks
    assert main.name == salad["liveMenuItem"]["name"]
    assert (drink.name, drink.quantity) == ("Lemonade", 2)
    assert lunch.overrides == changes


def test_a_day_goal_keeps_the_lunch_until_the_user_changes_the_goal(
    fuelr, fake_feedr, fake_openai
):
    assert BEEF in fuelr("propose")[1]
    protein = Goal("protein_g", "maximize", None, 1)
    fake_openai.reply_about_day = {"goals": [asdict(protein)]}
    assert BEEF in fuelr("ask", "Maximize protein on Monday")[1]
    fish = fake_feedr.add_menu_item("main", "Fish pie", 1200)
    fake_feedr.item_details[fish["liveMenuItem"]["_id"]] = {
        "macros_protein": 50,
        "macros_kcal": 300,
    }

    assert fuelr("propose")[0] == 0
    lunch = saved_lunch(fake_feedr)
    assert lunch.picks[0].name == BEEF
    assert lunch.overrides.goals == (protein,)
    assert not lunch.overrides.has_item_changes

    calories = Goal("kcal", "minimize", None, 1)
    fake_openai.reply_about_day = {
        "goals": [asdict(calories)],
        "goals_to_remove": ["protein_g"],
    }
    assert "Fish pie" in fuelr("ask", "Minimize calories instead on Monday")[1]
    assert saved_lunch(fake_feedr).picks[0].name == "Fish pie"
