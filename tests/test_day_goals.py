"""Goals that a message to `ask` gives to one lunch."""

from contextlib import closing
from dataclasses import asdict

import pytest

from fuelr import store
from fuelr.goals import Goal

PROTEIN = Goal("protein_g", "maximize", None, 1)
CALORIES = Goal("kcal", "minimize", None, 2)


def test_a_goal_applies_only_to_the_named_day_and_leaves_the_profile_alone(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_lunch_day(
        "2026-12-15T00:00:00.000Z", delivery_start="2026-12-15T12:00:00.000Z"
    )
    chicken, beef, salad = fake_feedr.menu_items()
    for item, kcal in ((chicken, 500), (beef, 760), (salad, 320)):
        fake_feedr.item_details[item["liveMenuItem"]["_id"]] = {"macros_kcal": kcal}
    user_id = str(fake_feedr.user["id"])
    profile = store.Profile(goals=(Goal("kcal", "maximize", None, 1),))
    with closing(store.connect()) as db:
        assert store.save_profile(db, user_id, store.Profile(), profile)
    assert fuelr("propose")[0] == 0
    fake_openai.reply_about_day = {"goals": [asdict(CALORIES)]}

    code, out, err = fuelr("ask", "Minimize calories on Monday")

    assert (code, err) == (0, "")
    assert "Goals for this day only\n    Priority 2: minimize calories" in out
    assert "£8.95  Roast squash and lentil salad" in out
    assert "Switch the main" not in out
    assert "Save this profile?" not in out
    again = fuelr("propose")[1]
    assert again.count("Goals for this day only") == 1
    assert "fits your goals better" not in again
    with closing(store.connect()) as db:
        monday, tuesday = store.load_lunch_proposals(db, user_id)
        assert store.load_profile(db, user_id) == profile
    assert monday.picks[0].name == salad["liveMenuItem"]["name"]
    assert tuesday.picks[0].name == beef["liveMenuItem"]["name"]
    assert monday.overrides.goals == (CALORIES,)
    assert not monday.overrides.included_items
    assert tuesday.overrides.goals == ()

    # A request to keep the main makes the main the user's choice.
    fake_openai.reply_about_day = {
        "included_items": [{"item": salad["liveMenuItem"]["name"], "quantity": 1}]
    }
    code, out, err = fuelr("ask", "Keep Monday's main")
    assert (code, err) == (0, "")
    assert "fits your goals better" not in out
    given = fake_openai.inputs("reply about day")[-1]
    assert given["earlier_changes"]["goals"] == [asdict(CALORIES)]
    fake_openai.reply_about_day = {"goals_to_remove": ["kcal"]}
    code, out, err = fuelr("ask", "Remove Monday's calorie goal")
    assert (code, err) == (0, "")
    assert "£8.95  Roast squash and lentil salad" in out
    assert "fits your goals better" not in fuelr("propose")[1]
    with closing(store.connect()) as db:
        monday, _ = store.load_lunch_proposals(db, user_id)
    assert not monday.overrides.goals
    assert not monday.overrides.included_items[0].picked_by_fuelr


def test_changing_only_goals_reconsiders_the_whole_lunch_until_an_item_is_edited(
    fuelr, fake_feedr, fake_openai
):
    # The beef leaves room for just one side. The cheaper side has more
    # protein, but the more expensive one uses the credit without a goal.
    fake_feedr.add_menu_item("side", "Garden salad", 305)
    beans = fake_feedr.add_menu_item("side", "Spiced beans", 250)
    fake_feedr.item_details[beans["liveMenuItem"]["_id"]] = {"macros_protein": 25}
    original = fuelr("propose")[1]
    assert "Garden salad" in original
    fake_openai.reply_about_day = {"goals": [asdict(PROTEIN)]}
    code, out, err = fuelr("ask", "Maximize protein on Monday")
    assert (code, err) == (0, "")
    assert "Spiced beans" in out and "Garden salad" not in out
    assert fuelr("propose")[1] == out
    fake_openai.reply_about_day = {"goals_to_remove": ["protein_g"]}
    assert fuelr("ask", "Use my usual goals on Monday") == (0, original, "")

    # An item change keeps the side the user saw, even across a goal change.
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    fuelr("ask", "No drink on Monday")
    fake_openai.reply_about_day = {"goals": [asdict(PROTEIN)]}
    code, out, err = fuelr("ask", "Maximize protein on Monday")
    assert (code, err) == (0, "")
    assert "Garden salad" in out and "Spiced beans" not in out
    assert fuelr("propose")[1] == out


def test_one_day_goals_survive_a_declined_profile_change_and_can_be_removed(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    user_id = str(fake_feedr.user["id"])
    profile = store.Profile(goals=(Goal("protein_g", "target", 150, 2),))
    with closing(store.connect()) as db:
        assert store.save_profile(db, user_id, store.Profile(), profile)
    fuelr("propose")
    fake_openai.message_requests = {"foods_not_eaten": ["pork"]}
    fake_openai.reply_about_day = {
        "goals": [asdict(PROTEIN) | {"aim": None}, asdict(CALORIES)],
        "number_of_drinks": 0,
    }
    type_into_terminal("no\n")
    code, out, err = fuelr(
        "ask",
        "On Monday only, put my protein target first, minimize calories second, "
        "and leave out drinks. I don't eat pork.",
    )
    assert (code, err) == (0, "")
    assert "Priority 1: target 150 g of protein a day" in out
    assert "Profile not saved." in out
    with closing(store.connect()) as db:
        (monday,) = store.load_lunch_proposals(db, user_id)
        assert store.load_profile(db, user_id) == profile
    assert monday.overrides.goals == (Goal("protein_g", "target", 150, 1), CALORIES)

    fake_openai.message_requests = {}
    fake_openai.reply_about_day = {
        "goals": [
            asdict(PROTEIN) | {"aim": None, "daily_amount": 165, "priority": None}
        ],
        "goals_to_remove": ["kcal"],
    }
    code, out, err = fuelr(
        "ask",
        "Remove Monday's calorie goal and change Monday's protein target to 165 g",
    )
    assert (code, err) == (0, "")
    assert "Priority 1: target 165 g of protein a day" in out
    assert "minimize calories" not in out
    fake_openai.reply_about_day = {"goals_to_remove": ["protein_g"]}
    fuelr("ask", "Use my usual goals for Monday")
    with closing(store.connect()) as db:
        (monday,) = store.load_lunch_proposals(db, user_id)
        assert store.load_profile(db, user_id) == profile
    assert monday.overrides.goals == ()
    assert monday.overrides.number_of_drinks == 0


def test_going_back_to_the_original_lunch_clears_a_goal_set_with_a_choice(
    fuelr, fake_feedr, fake_openai
):
    beef = fake_feedr.menu_items()[1]
    fake_feedr.add_option_groups(beef)
    original = fuelr("propose")[1]
    name = beef["liveMenuItem"]["name"]
    fake_openai.items_to_open = [name]
    fake_openai.reply_about_day = {
        "goals": [asdict(PROTEIN)],
        "included_items": [
            {
                "item": name,
                "quantity": 1,
                "option_groups": [
                    {"group": "Served with", "choices": ["Roast vegetables"]}
                ],
            }
        ],
    }
    code, out, err = fuelr(
        "ask", "On Monday maximize protein and use roast vegetables instead of rice"
    )
    assert (code, err) == (0, "")
    assert "Roast vegetables" in out
    assert "maximize protein" in out
    assert fuelr("propose")[1] == out
    fake_openai.items_to_open = []
    fake_openai.reply_about_day = {"forget_earlier_changes": True}
    assert fuelr("ask", "Go back to Monday's original lunch") == (0, original, "")
    assert fuelr("propose")[1] == original


def test_leaving_out_a_drink_keeps_the_paid_extra_that_fuelr_picked(
    fuelr, fake_feedr, fake_openai
):
    beef = fake_feedr.menu_items()[1]
    _, extra = fake_feedr.add_option_groups(beef)
    extra["name"] = "Extras"
    extra["items"][0]["item"]["name"] = "Extra beef"
    fake_openai.estimates["Extra beef"] = {"protein_g": 25}
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    with closing(store.connect()) as db:
        assert store.save_profile(
            db,
            str(fake_feedr.user["id"]),
            store.Profile(),
            store.Profile(goals=(PROTEIN,)),
        )
    original = fuelr("propose")[1]
    assert "Extras: Extra beef" in original and "Lemonade" in original
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    code, out, err = fuelr("ask", "No drink on Monday")
    assert (code, err) == (0, "")
    assert "Extras: Extra beef" in out and "Lemonade" not in out
    assert fuelr("propose")[1] == out


@pytest.mark.parametrize(
    "reply",
    [
        {"goals": "protein"},
        {"goals": [asdict(PROTEIN) | {"aim": "target"}]},
        {"goals": [asdict(PROTEIN) | {"priority": 0}]},
        {"goals": [asdict(PROTEIN), asdict(PROTEIN)]},
        {"goals": [asdict(PROTEIN)], "goals_to_remove": ["protein_g"]},
        {"goals_to_remove": ["fibre"]},
    ],
)
def test_an_invalid_goal_for_one_day_leaves_the_saved_lunch_unchanged(
    fuelr, fake_feedr, fake_openai, reply
):
    user_id = str(fake_feedr.user["id"])
    fuelr("propose")
    with closing(store.connect()) as db:
        before = store.load_lunch_proposals(db, user_id)
    fake_openai.reply_about_day = {"no_lunch": True, **reply}
    assert fuelr("ask", "Prioritize protein on Monday") == (
        1,
        "",
        "fuelr could not read the response sent by OpenAI.\n",
    )
    with closing(store.connect()) as db:
        assert store.load_lunch_proposals(db, user_id) == before
        assert store.load_profile(db, user_id) == store.Profile()
