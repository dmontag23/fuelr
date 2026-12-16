"""How the user's priorities decide between mains and their required choices."""

from contextlib import closing

import pytest

from fuelr import store
from fuelr.goals import Goal


def set_goals(fake_feedr, *goals: Goal) -> None:
    with closing(store.connect()) as db:
        assert store.save_profile(
            db, str(fake_feedr.user["id"]), store.Profile(), store.Profile(goals=goals)
        )


def set_mains(fake_feedr, *amounts: tuple[float, float]) -> None:
    """Gives each main in the fixtures its own calories and protein."""
    for item, (kcal, protein) in zip(fake_feedr.menu_items(), amounts, strict=True):
        fake_feedr.item_details[item["liveMenuItem"]["_id"]] = {
            "macros_kcal": kcal,
            "macros_protein": protein,
        }


@pytest.mark.parametrize(
    ("goals", "winner"),
    [
        ((Goal("protein_g", "maximize", None, 1),), "Roast chicken"),
        ((Goal("kcal", "minimize", 2000, 1),), "Roast squash"),
        # Lunch aims at a third of 1,800 kcal. The beef would win on price.
        ((Goal("kcal", "target", 1800, 1),), "Roast chicken"),
        ((Goal("protein_g", "target", 132, 1),), "Roast squash"),
        # At 45 g the beef is exactly 10% below the best. The salad is just
        # outside that band, so the lower priority can never pick the salad.
        (
            (Goal("protein_g", "maximize", None, 1), Goal("kcal", "minimize", None, 2)),
            "Slow-cooked beef",
        ),
        # At equal priority both shares count. The salad saves more calories
        # than the protein it loses, whether measured against daily goals or
        # against today's mean.
        (
            (Goal("protein_g", "maximize", None, 1), Goal("kcal", "minimize", None, 1)),
            "Roast squash",
        ),
        (
            (Goal("protein_g", "maximize", 150, 1), Goal("kcal", "minimize", 1800, 1)),
            "Roast squash",
        ),
        # With the same priority and a smaller daily protein amount, every
        # gram of protein weighs more in the comparison.
        (
            (Goal("protein_g", "maximize", 30, 1), Goal("kcal", "minimize", 3000, 1)),
            "Roast chicken",
        ),
    ],
)
def test_goals_in_priority_order(fuelr, fake_feedr, fake_openai, goals, winner):
    set_goals(fake_feedr, *goals)
    set_mains(fake_feedr, (600, 50), (460, 45), (300, 44.9))

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert winner in out.splitlines()[1]
    assert fake_openai.requests == []


@pytest.mark.parametrize(
    ("chicken_price", "winner"), [(1195, "Slow-cooked beef"), (1495, "Roast chicken")]
)
def test_goals_that_tie_use_price_and_then_menu_order(
    fuelr, fake_feedr, chicken_price, winner
):
    set_goals(fake_feedr, Goal("fat_g", "minimize", None, 1))
    for item in fake_feedr.menu_items():
        fake_feedr.item_details[item["liveMenuItem"]["_id"]] = {"macros_fat": 0}
    fake_feedr.menu_items()[0]["liveVariation"]["priceCustomerFacing"] = chicken_price
    assert winner in fuelr("propose")[1]


def test_required_choices_are_counted_when_comparing_mains(
    fuelr, fake_feedr, fake_openai
):
    set_goals(fake_feedr, Goal("protein_g", "maximize", None, 1))
    set_mains(fake_feedr, (550, 25), (620, 40), (450, 35))
    chicken = fake_feedr.menu_items()[0]
    chicken["liveMenuItem"]["allergens"] = ["celery"]
    fake_feedr.add_option_groups(chicken)
    fake_openai.estimates["Roast vegetables"] = {"protein_g": 21}
    # A better choice that contains the user's allergen is never considered.
    fake_feedr.user["allergens"]["milk"] = True
    fake_openai.estimates["Buttered couscous"] = {"protein_g": 25}

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Roast chicken" in out and "Served with: Roast vegetables" in out
    assert "Buttered couscous" not in out
    assert "~46 g" in out
    assert len(fake_feedr.sent("OptionGroups")) == 1


def test_two_required_groups_share_the_remaining_credit(fuelr, fake_feedr, fake_openai):
    set_goals(fake_feedr, Goal("protein_g", "maximize", 150, 1))
    fake_feedr.meal_service()["availableSubsidy"] = 15.95
    beef = fake_feedr.menu_items()[1]
    base, sauce = fake_feedr.add_option_groups(beef)
    base["minQty"] = base["maxQty"] = 2
    sauce["minQty"] = 1
    # The paid vegetables would leave too little for the mandatory sauce.
    fake_openai.estimates["Roast vegetables"] = {"protein_g": 30}

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Slow-cooked beef" in out and "Roast vegetables" not in out
    assert "Steamed rice" in out and "Buttered couscous" in out
    assert "Peppercorn sauce" in out and "£15.95  Total" in out
    assert len(fake_feedr.sent("OptionGroups")) == 1


def test_an_explicit_choice_stays_ahead_of_a_higher_scoring_one(
    fuelr, fake_feedr, fake_openai
):
    set_goals(fake_feedr, Goal("protein_g", "maximize", None, 1))
    beef = fake_feedr.menu_items()[1]
    fake_feedr.add_option_groups(beef)
    fake_openai.estimates["Roast vegetables"] = {"protein_g": 21}
    assert "Roast vegetables" in fuelr("propose")[1]
    name = beef["liveMenuItem"]["name"]
    fake_openai.items_to_open = [name]
    fake_openai.reply_about_day = {
        "included_items": [
            {
                "item": name,
                "quantity": 1,
                "option_groups": [
                    {"group": "Served with", "choices": ["Steamed rice"]}
                ],
            }
        ]
    }

    code, out, err = fuelr("ask", "Serve the beef with steamed rice on Monday")

    assert (code, err) == (0, "")
    assert "Served with: Steamed rice" in out and "Roast vegetables" not in out
    assert "Served with: Steamed rice" in fuelr("propose")[1]


def test_a_paid_base_cannot_take_credit_from_a_kept_side(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_option_groups(fake_feedr.menu_items()[1])
    fake_feedr.add_menu_item("side", "Cucumber salad", 305)
    fake_openai.estimates["Roast vegetables"] = {"protein_g": 18}
    assert "Cucumber salad" in fuelr("propose")[1]
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    fuelr("ask", "No drinks on Monday")
    fake_openai.reply_about_day = {
        "goals": [
            {
                "nutrient": "protein_g",
                "aim": "maximize",
                "daily_amount": None,
                "priority": None,
            }
        ]
    }

    code, out, err = fuelr("ask", "Maximize protein on Monday")

    assert (code, err) == (0, "")
    assert "Cucumber salad" in out and "Steamed rice" in out
    assert "Roast vegetables" not in out
    assert "£18.00  Total" in out
    assert fuelr("propose")[1] == out


def test_the_last_goal_for_the_day_still_precedes_the_first_standing_goal(
    fuelr, fake_feedr, fake_openai
):
    set_goals(fake_feedr, Goal("protein_g", "maximize", 150, 1))
    set_mains(fake_feedr, (420, 20), (700, 50), (450, 32))
    assert "Slow-cooked beef" in fuelr("propose")[1]
    # The salad is within 10% of the chicken's calories. The beef is
    # outside the band, even though the standing goal favours it.
    fake_openai.reply_about_day = {
        "goals": [
            {"nutrient": "kcal", "aim": "minimize", "daily_amount": None, "priority": 2}
        ]
    }

    code, out, err = fuelr("ask", "Minimize calories on Monday")

    assert (code, err) == (0, "")
    assert "Roast squash and lentil salad" in out.splitlines()[1]
    assert "Roast squash and lentil salad" in fuelr("propose")[1]
