"""Viewing, confirming, and checking Feedr profile changes through `ask`."""

from contextlib import closing
from dataclasses import asdict

import httpx
import pytest

from fuelr import feedr, store
from fuelr.goals import Goal

MONDAY = "2026-12-14T00:00:00.000Z"
TUESDAY = "2026-12-15T00:00:00.000Z"
BEEF = "Slow-cooked beef with mash"
CHICKEN = "Roast chicken with rice and greens"
PROMPT = "Update your Feedr profile? [y/N]"


def saved_lunches(fake_feedr):
    with closing(store.connect()) as db:
        return store.load_lunch_proposals(db, fake_feedr.user["id"])


def assert_no_updates(fake_feedr):
    assert not fake_feedr.sent("UpdateUserAllergens")
    assert not fake_feedr.sent("UpdateUserDietaryPreferences")
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


def test_ask_lists_and_reads_feedr_settings_without_the_model_or_a_menu(
    fuelr, fake_feedr, fake_openai, keychain, db_path
):
    del keychain[("fuelr", "openai-api-key")]
    fake_feedr.user["upcomingCcMenus"] = []
    fake_feedr.user["allergens"].update(peanuts=True, nuts=True)
    fake_feedr.user["dietaryPreferences"]["refinedSugar"] = True

    code, out, err = fuelr("ask", "What dietary restrictions can I set?")
    assert (code, err) == (0, "")
    assert "Cereals containing gluten" in out and "Tree nuts" in out
    assert "Vegan, Vegetarian, Halal, Kosher, No added refined sugar" in out
    assert not fake_feedr.requests
    assert fuelr("ask", "Show my Feedr profile") == (
        0,
        "Your Feedr profile\n  Allergies: Tree nuts, Peanuts\n"
        "  Dietary preferences: No added refined sugar\n",
        "",
    )
    assert not fake_openai.requests
    assert not db_path.exists()
    assert_no_updates(fake_feedr)


@pytest.mark.parametrize("answer", [None, "", "\n", "n\n", "maybe\n"])
def test_only_an_explicit_yes_in_a_terminal_updates_feedr(
    fuelr, fake_feedr, fake_openai, type_into_terminal, answer
):
    if answer is not None:
        type_into_terminal(answer)
    code, out, err = fuelr("ask", "I'm allergic to peanuts")
    assert (code, err) == (0, "")
    assert "+ Peanuts" in out
    assert (PROMPT in out) == (answer is not None)
    assert out.endswith("Feedr profile unchanged.\n")
    assert not fake_openai.requests
    assert_no_updates(fake_feedr)


def test_an_unclear_or_repeated_allergy_never_offers_to_write(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    type_into_terminal("yes\n")
    fake_feedr.user["allergens"]["peanuts"] = True
    assert "Edit my Feedr profile" in fuelr("ask", "I'm allergic to nuts")[1]
    assert not fake_feedr.requests
    assert "already match" in fuelr("ask", "I'm allergic to peanuts")[1]
    assert not fake_openai.requests
    assert_no_updates(fake_feedr)


def test_confirming_an_allergy_keeps_every_other_setting(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    fake_feedr.user["allergens"]["nuts"] = True
    fake_feedr.user["dietaryPreferences"]["halal"] = True
    type_into_terminal("yes\n", on_answer=lambda: assert_no_updates(fake_feedr))

    code, out, err = fuelr("ask", "I'm allergic to peanuts")
    assert (code, err) == (0, "")
    assert "Tree nuts (unchanged)" in out and "+ Peanuts" in out
    assert PROMPT in out and "updated and verified" in out
    assert "No open proposals to recalculate." in out
    assert len(fake_feedr.sent("LunchDays")) == 3
    assert len(fake_feedr.sent("UpdateUserAllergens")) == 1
    assert not fake_feedr.sent("UpdateUserDietaryPreferences")
    assert "Tree nuts, Peanuts" in fuelr("ask", "Show my Feedr profile")[1]
    assert fake_feedr.user["dietaryPreferences"]["halal"]
    assert not fake_openai.requests
    with closing(store.connect()) as db:
        assert db.execute("SELECT * FROM users").fetchall() == []


def test_the_selector_previews_a_removal_and_waits_for_confirmation(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    fake_feedr.user["allergens"]["celery"] = True
    type_into_terminal("1\nn\n")
    code, out, err = fuelr("ask", "Edit my Feedr profile")
    assert (code, err) == (0, "")
    assert "[x] Celery" in out and "- Celery (remove)" in out
    assert "After saving: None" in out and PROMPT in out
    assert_no_updates(fake_feedr)

    type_into_terminal("1\ny\n")
    assert "updated and verified" in fuelr("ask", "Edit my Feedr profile")[1]
    assert not fake_feedr.user["allergens"]["celery"]
    assert not fake_openai.requests


@pytest.mark.parametrize("answer", ["", "\n", "0\ny\n", "1 2\ny\n", "200\ny\n"])
def test_the_selector_does_not_guess_the_choice(
    fuelr, fake_feedr, type_into_terminal, answer
):
    type_into_terminal(answer)
    code, out, err = fuelr("ask", "Edit my Feedr profile")
    assert (code, err) == (0, "")
    assert PROMPT not in out and "unchanged" in out
    assert_no_updates(fake_feedr)


@pytest.mark.parametrize("account_changed", [True, False])
def test_a_different_account_or_setting_cancels_the_write(
    fuelr, fake_feedr, type_into_terminal, account_changed
):
    def change_profile():
        if account_changed:
            fake_feedr.user["id"] = "another-account"
        else:
            fake_feedr.user["allergens"]["milk"] = True

    type_into_terminal("yes\n", on_answer=change_profile)
    code, out, err = fuelr("ask", "I'm now vegetarian")
    assert code == 1 and PROMPT in out
    assert "Nothing was saved" in err
    assert_no_updates(fake_feedr)


def test_a_successful_mutation_is_not_enough_without_a_matching_read(
    fuelr, fake_feedr, type_into_terminal
):
    flags = fake_feedr.user["allergens"] | {"peanuts": True}
    fake_feedr.update_user_allergens = (200, {"data": {"updateUserAllergens": flags}})
    type_into_terminal("y\n")
    code, out, err = fuelr("ask", "I'm allergic to peanuts")
    assert code == 1 and "updated and verified" not in out
    assert "do not match" in err
    assert len(fake_feedr.sent("UpdateUserAllergens")) == 1
    assert not fake_feedr.sent("Menu")


def test_a_lost_reply_is_verified_without_repeating_the_write(
    fuelr, fake_feedr, type_into_terminal, monkeypatch
):
    update = feedr.update_user_allergens

    def drop_reply(*args):
        update(*args)
        raise httpx.ReadTimeout("lost reply")

    monkeypatch.setattr(feedr, "update_user_allergens", drop_reply)
    type_into_terminal("y\n")
    code, out, err = fuelr("ask", "I'm allergic to peanuts")
    assert (code, err) == (0, "")
    assert "updated and verified" in out
    assert len(fake_feedr.sent("UpdateUserAllergens")) == 1


def test_a_change_replaces_the_proposal_and_only_warns_for_the_placed_order(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    fake_feedr.add_lunch_day(TUESDAY, "2026-12-15T12:00:00.000Z")
    fake_feedr.add_menu_item("drink", "Water", 150)
    assert fuelr("propose")[0] == 0
    assert fuelr("approve", "15")[0] == 0
    original, ordered = saved_lunches(fake_feedr)
    assert original.picks[0].name == ordered.picks[0].name == BEEF
    fake_feedr.requests.clear()
    fake_openai.requests.clear()
    type_into_terminal("y\n")

    code, out, err = fuelr("ask", "I'm allergic to mustard")
    assert (code, err) == (0, "")
    assert "Review these orders" in out and f"Tue 15 Dec · {BEEF}" in out
    assert "Mon 14 Dec" in out and CHICKEN in out
    changed, unchanged = saved_lunches(fake_feedr)
    assert unchanged == ordered
    assert [pick.name for pick in changed.picks] == [CHICKEN, "Water"]
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")
    assert not fake_openai.requests


def test_relaxing_a_preference_reconsiders_an_available_lunch(
    fuelr, fake_feedr, type_into_terminal
):
    fake_feedr.user["dietaryPreferences"]["vegan"] = True
    assert fuelr("propose")[0] == 0
    (before,) = saved_lunches(fake_feedr)
    assert before.picks[0].name == "Roast squash and lentil salad"
    type_into_terminal("yes\n")
    code, out, err = fuelr("ask", "I'm no longer vegan")
    assert (code, err) == (0, "")
    assert "- Vegan (remove)" in out and "updated and verified" in out
    assert "Mon 14 Dec" in out and BEEF in out
    assert not fake_feedr.user["dietaryPreferences"]["vegan"]
    assert len(fake_feedr.sent("UpdateUserDietaryPreferences")) == 1
    assert not fake_feedr.sent("UpdateUserAllergens")
    (after,) = saved_lunches(fake_feedr)
    assert after.picks[0].name == BEEF


@pytest.mark.parametrize("beef_is_halal", [True, False])
def test_switching_halal_off_in_the_editor_rebuilds_the_whole_basket(
    fuelr, fake_feedr, type_into_terminal, beef_is_halal
):
    # The chicken is Halal. Neither the slaw nor the water carries the
    # label, and both fit beside either main within the day's credit.
    if not beef_is_halal:
        fake_feedr.menu_items()[1]["liveMenuItem"]["dietaries"].remove("halal")
    fake_feedr.add_menu_item("side", "Slaw", 175)
    fake_feedr.add_menu_item("drink", "Water", 125)
    assert fuelr("propose")[0] == 0
    (original,) = saved_lunches(fake_feedr)
    assert [pick.name for pick in original.picks] == [BEEF, "Slaw", "Water"]

    type_into_terminal("17\ny\n")
    code, out, err = fuelr("ask", "Edit my Feedr profile")
    assert (code, err) == (0, "")
    assert "+ Halal" in out and fake_feedr.user["dietaryPreferences"]["halal"]
    (restricted,) = saved_lunches(fake_feedr)
    assert [pick.name for pick in restricted.picks] == [
        BEEF if beef_is_halal else CHICKEN
    ]

    type_into_terminal("17\ny\n")
    code, out, err = fuelr("ask", "Edit my Feedr profile")
    assert (code, err) == (0, "")
    assert (
        "- Halal (remove)" in out and not fake_feedr.user["dietaryPreferences"]["halal"]
    )
    assert BEEF in out and "Slaw" in out and "Water" in out
    assert saved_lunches(fake_feedr) == [original]
    assert BEEF in fuelr("propose")[1]
    assert saved_lunches(fake_feedr) == [original]
    assert len(fake_feedr.sent("UpdateUserDietaryPreferences")) == 2
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


@pytest.mark.parametrize("keep_chicken", [False, True])
def test_removing_an_allergy_reconsiders_only_automatic_mains(
    fuelr, fake_feedr, fake_openai, type_into_terminal, keep_chicken
):
    fake_feedr.user["allergens"]["mustard"] = True
    assert CHICKEN in fuelr("propose")[1]
    if keep_chicken:
        fake_openai.reply_about_day = {
            "included_items": [{"item": CHICKEN, "quantity": 1}]
        }
        assert CHICKEN in fuelr("ask", "Keep the chicken on Monday")[1]
    (before,) = saved_lunches(fake_feedr)
    type_into_terminal("yes\n")

    code, out, err = fuelr("ask", "I'm no longer allergic to mustard")
    assert (code, err) == (0, "")
    assert "- Mustard (remove)" in out and not fake_feedr.user["allergens"]["mustard"]
    (after,) = saved_lunches(fake_feedr)
    if keep_chicken:
        assert after == before
        assert "Recalculated 1 proposed lunch. 0 changed." in out
        assert "Mon 14 Dec" not in out
    else:
        assert "Recalculated 1 proposed lunch. 1 changed." in out
        assert BEEF in out
        assert after.picks[0].name == BEEF
    assert len(fake_feedr.sent("UpdateUserAllergens")) == 1
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


def test_recalculating_an_edited_day_keeps_the_side_and_no_drink_request(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    fake_feedr.menu_items()[1]["liveMenuItem"]["dietaries"].remove("halal")
    fake_feedr.add_menu_item("side", "Slaw", 175)
    fake_feedr.add_menu_item("drink", "Water", 125)
    assert "Water" in fuelr("propose")[1]
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    assert fuelr("ask", "No drink on Monday")[0] == 0
    (edited,) = saved_lunches(fake_feedr)
    assert [pick.name for pick in edited.picks] == [BEEF, "Slaw"]

    type_into_terminal("y\n")
    assert fuelr("ask", "Turn on halal on Feedr")[0] == 0
    (restricted,) = saved_lunches(fake_feedr)
    assert [pick.name for pick in restricted.picks] == [CHICKEN]
    type_into_terminal("y\n")
    code, out, err = fuelr("ask", "Turn off halal on Feedr")
    assert (code, err) == (0, "")
    assert BEEF in out and "Slaw" in out
    assert saved_lunches(fake_feedr) == [edited]
    assert fuelr("propose")[0] == 0
    assert saved_lunches(fake_feedr) == [edited]


def test_removing_a_preference_ranks_newly_eligible_mains_by_the_days_goal(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    fake_feedr.user["dietaryPreferences"]["halal"] = True
    chicken, beef, salad = fake_feedr.menu_items()
    for item, protein in ((chicken, 40), (beef, 20), (salad, 50)):
        fake_feedr.item_details[item["liveMenuItem"]["_id"]] = {
            "macros_protein": protein
        }
    assert BEEF in fuelr("propose")[1]
    goal = Goal("protein_g", "maximize", None, 1)
    fake_openai.reply_about_day = {"goals": [asdict(goal)]}
    assert CHICKEN in fuelr("ask", "Maximize protein on Monday")[1]

    type_into_terminal("y\n")
    code, out, err = fuelr("ask", "Turn off halal on Feedr")
    assert (code, err) == (0, "")
    assert "Goals for this day only" in out and "after your goal change" not in out
    (lunch,) = saved_lunches(fake_feedr)
    assert lunch.picks[0].name == salad["liveMenuItem"]["name"]
    assert lunch.overrides.goals == (goal,)


def test_a_change_replaces_only_the_affected_base_and_preserves_a_skipped_day(
    fuelr, fake_feedr, type_into_terminal, fake_openai
):
    group, _ = fake_feedr.add_option_groups(fake_feedr.menu_items()[1])
    group["items"][0]["item"]["allergens"] = ["sesame"]
    fake_feedr.add_lunch_day(TUESDAY, "2026-12-15T12:00:00.000Z")
    assert "Steamed rice" in fuelr("propose")[1]
    fake_openai.message_requests = {"days": ["day_2"]}
    fake_openai.reply_about_day = {"no_lunch": True}
    assert fuelr("ask", "No lunch on Tuesday")[0] == 0
    monday, tuesday = saved_lunches(fake_feedr)
    assert tuesday.overrides.no_lunch
    type_into_terminal("y\n")

    code, out, err = fuelr("ask", "Add sesame to my Feedr allergies")
    assert (code, err) == (0, "")
    assert "Roast vegetables" in out and "Tue 15 Dec" not in out
    updated, skipped = saved_lunches(fake_feedr)
    assert skipped == tuesday
    assert updated.picks[0].core_id == monday.picks[0].core_id
    assert updated.picks[0].option_choices[0].name == "Roast vegetables"
    type_into_terminal("y\n")
    code, out, err = fuelr("ask", "Remove sesame from my Feedr allergies")
    assert (code, err) == (0, "")
    assert "Recalculated 1 proposed lunch. 1 changed." in out
    assert "Steamed rice" in out and "Tue 15 Dec" not in out
    assert saved_lunches(fake_feedr) == [monday, tuesday]
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


def test_a_failed_readback_does_not_claim_success_or_retry(
    fuelr, fake_feedr, type_into_terminal, monkeypatch
):
    update = feedr.update_user_allergens

    def lose_connection(*args):
        update(*args)
        fake_feedr.operations_without_response.add("LunchDays")

    monkeypatch.setattr(feedr, "update_user_allergens", lose_connection)
    type_into_terminal("y\n")
    code, out, err = fuelr("ask", "I'm allergic to peanuts")
    assert code == 1 and "updated and verified" not in out
    assert "could not confirm" in err
    assert len(fake_feedr.sent("UpdateUserAllergens")) == 1
    assert not fake_feedr.sent("Menu")


def test_no_matching_main_clears_the_proposal(fuelr, fake_feedr, type_into_terminal):
    assert BEEF in fuelr("propose")[1]
    type_into_terminal("yes\n")
    code, out, err = fuelr("ask", "Turn on kosher")
    assert (code, err) == (0, "")
    assert "No lunch proposed" in out
    assert not saved_lunches(fake_feedr)[0].picks
    type_into_terminal("y\n")
    code, out, err = fuelr("ask", "Turn off kosher")
    assert (code, err) == (0, "")
    assert BEEF in out
    assert saved_lunches(fake_feedr)[0].picks[0].name == BEEF


def test_failure_to_refresh_never_hides_an_order_warning_or_repeats_the_save(
    fuelr, fake_feedr, type_into_terminal
):
    fake_feedr.add_lunch_day(TUESDAY, "2026-12-15T12:00:00.000Z")
    assert fuelr("propose")[0] == 0
    before = saved_lunches(fake_feedr)
    fake_feedr.order_on_website(fake_feedr.menu_items(TUESDAY)[1], day=TUESDAY)
    fake_feedr.menus[MONDAY] = (503, {})
    type_into_terminal("y\n")

    code, out, err = fuelr("ask", "I'm now vegetarian")
    assert code == 1 and "updated and verified" in out
    assert f"Tue 15 Dec · {BEEF}" in out
    assert "fuelr propose" in err
    assert saved_lunches(fake_feedr) == before
    assert len(fake_feedr.sent("UpdateUserDietaryPreferences")) == 1
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


@pytest.mark.parametrize("failure", ["menu", "options"])
def test_a_failed_order_check_still_reports_conflicts_on_other_days(
    fuelr, fake_feedr, type_into_terminal, failure
):
    fake_feedr.add_lunch_day(TUESDAY, "2026-12-15T12:00:00.000Z")
    beef = fake_feedr.menu_items()[1]
    fake_feedr.add_option_groups(beef)
    fake_feedr.order_on_website(beef, option_choice_names=("Steamed rice",))
    fake_feedr.order_on_website(fake_feedr.menu_items(TUESDAY)[1], day=TUESDAY)
    if failure == "menu":
        fake_feedr.menus[MONDAY] = (503, {})
    else:
        fake_feedr.operations_without_response.add("OptionGroups")
    type_into_terminal("y\n")

    code, out, err = fuelr("ask", "I'm allergic to mustard")
    assert code == 1 and "updated and verified" in out
    assert f"Tue 15 Dec · {BEEF}" in out
    assert "could not check all placed orders" in err
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")
