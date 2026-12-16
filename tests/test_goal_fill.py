"""How the goals of a lunch steer the sides, drinks, and paid extras."""

from contextlib import closing

import pytest

from fuelr import store
from fuelr.goals import Goal

MAXIMIZE_PROTEIN = Goal("protein_g", "maximize", None, 1)
MINIMIZE_CALORIES = Goal("kcal", "minimize", None, 1)


@pytest.fixture
def save_goal(db_path, fake_feedr):
    """Saves a goal for the user of the test's temporary database."""

    def save(goal: Goal, foods: tuple[str, ...] = ()) -> None:
        with closing(store.connect()) as db:
            assert store.save_profile(
                db,
                fake_feedr.user["id"],
                store.Profile(),
                store.Profile(foods_not_eaten=foods, goals=(goal,)),
            )

    return save


def _add_item(fake_feedr, category, name, price, protein=0, kcal=100):
    item = fake_feedr.add_menu_item(category, name, price)
    fake_feedr.item_details[item["liveMenuItem"]["_id"]] = {
        "macros_protein": protein,
        "macros_kcal": kcal,
    }
    return item


def _add_extras(fake_feedr, pick, *extras, maximum=1):
    """Gives a pick just one optional group of paid extras."""
    groups = fake_feedr.add_option_groups(pick)
    del groups[0]
    del pick["liveMenuItem"]["options"][0]
    group = groups[0]
    group["name"] = "Extras"
    group["maxQty"] = maximum
    group["items"] = [
        {
            "_id": f"64c0ffee00000000000005{number:02}",
            "price": price,
            "item": {"name": name, "allergens": ["none"], "dietaries": ["vegan"]},
        }
        for number, (name, price) in enumerate(extras)
    ]
    return group["items"]


def test_goals_can_favour_two_sides_over_a_drink_and_a_side_or_a_pricier_side(
    fuelr, fake_feedr, fake_openai, save_goal
):
    # The beef leaves £3.05. Two sides together add 23 g of protein.
    save_goal(MAXIMIZE_PROTEIN)
    _add_item(fake_feedr, "side", "Bean salad", 125, 12)
    _add_item(fake_feedr, "side", "Pea soup", 125, 11)
    _add_item(fake_feedr, "drink", "Fruit juice", 150, 2)
    _add_item(fake_feedr, "side", "Falafel", 305, 20)
    _add_item(fake_feedr, "side", "Peanut sauce", 100, 25)
    fake_openai.sides_not_eaten_on_their_own.add("Peanut sauce")

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Bean salad" in out and "Pea soup" in out
    assert "£17.45  Total" in out and "43 g" in out
    assert "Fruit juice" not in out and "Falafel" not in out
    assert "Peanut sauce" not in out


def test_the_fill_still_uses_the_credit_when_every_addition_increases_calories(
    fuelr, fake_feedr, save_goal
):
    save_goal(MINIMIZE_CALORIES)
    _add_item(fake_feedr, "side", "Potato salad", 305, kcal=300)
    _add_item(fake_feedr, "side", "Green salad", 150, kcal=60)
    _add_item(fake_feedr, "drink", "Peach juice", 145, kcal=120)

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Green salad" in out and "Peach juice" in out
    assert "Potato salad" not in out and "£17.90  Total" in out


def test_a_light_side_competes_together_with_the_drink_that_would_follow_it(
    fuelr, fake_feedr, save_goal
):
    save_goal(MINIMIZE_CALORIES)
    _add_item(fake_feedr, "side", "Bean salad", 305, kcal=100)
    _add_item(fake_feedr, "side", "Cucumber", 100, kcal=20)
    _add_item(fake_feedr, "drink", "Milkshake", 200, kcal=300)

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Bean salad" in out and "£18.00  Total" in out
    assert "Cucumber" not in out and "Milkshake" not in out


def test_a_tie_favours_a_balanced_pair_then_the_price_and_menu_order(
    fuelr, fake_feedr, save_goal
):
    save_goal(MAXIMIZE_PROTEIN)
    _add_item(fake_feedr, "side", "Brownie", 305)
    _add_item(fake_feedr, "side", "Cucumber", 100)
    _add_item(fake_feedr, "side", "Slaw", 125)
    _add_item(fake_feedr, "side", "Carrots", 125)
    _add_item(fake_feedr, "drink", "Lime water", 150)

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Slaw" in out and "Lime water" in out
    assert "Brownie" not in out and "Carrots" not in out and "Cucumber" not in out


def test_a_paid_extra_and_a_drink_can_beat_a_side(
    fuelr, fake_feedr, fake_openai, save_goal
):
    save_goal(MAXIMIZE_PROTEIN)
    beef = fake_feedr.menu_items()[1]
    _add_extras(fake_feedr, beef, ("Extra brisket", 205), ("Ham", 50))
    fake_openai.estimates["Extra brisket"] = {"protein_g": 18}
    fake_openai.estimates["Ham"] = {"protein_g": 3}
    _add_item(fake_feedr, "side", "Cheese", 305, 20)
    _add_item(fake_feedr, "drink", "Milk", 95, 6)

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Extras: Extra brisket" in out and "Milk" in out
    assert "Cheese" not in out and "Ham" not in out
    assert "£17.95  Total" in out and "~44 g" in out
    assert len(fake_feedr.sent("OptionGroups")) == 1
    with closing(store.connect()) as db:
        (saved,) = store.load_lunch_proposals(db, fake_feedr.user["id"])
    main, drink = saved.picks
    assert [choice.name for choice in main.option_choices] == ["Extra brisket"]
    assert main.total_price_pence + drink.total_price_pence == 1795


@pytest.mark.parametrize("maximum", [1, 2, None])
def test_extras_respect_the_group_limit_and_filters_and_are_never_repeated(
    fuelr, fake_feedr, fake_openai, save_goal, maximum
):
    save_goal(MAXIMIZE_PROTEIN, ("pork",))
    fake_feedr.user["allergens"]["milk"] = True
    fake_openai.excluded_names.add("Ham")
    choices = _add_extras(
        fake_feedr,
        fake_feedr.menu_items()[1],
        ("Tofu", 75),
        ("Beans", 75),
        ("Cheese", 75),
        ("Ham", 75),
        ("Garnish", 0),
        ("Steak", 306),
        maximum=maximum,
    )
    choices[2]["item"]["allergens"] = ["milk"]
    for choice, grams in zip(choices, (7, 10, 15, 18, 19, 25), strict=True):
        fake_openai.estimates[choice["item"]["name"]] = {"protein_g": grams}

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert out.count("Extras: Beans") == 1
    assert out.count("Extras: Tofu") == (0 if maximum == 1 else 1)
    assert all(name not in out for name in ("Cheese", "Ham", "Garnish", "Steak"))
    assert len(fake_feedr.sent("OptionGroups")) == 1


def test_a_side_competes_with_its_required_choice_and_the_choice_must_fit(
    fuelr, fake_feedr, fake_openai, save_goal
):
    save_goal(MAXIMIZE_PROTEIN)
    side = _add_item(fake_feedr, "side", "Small bowl", 230, 9)
    group, _ = fake_feedr.add_option_groups(side)
    group["items"][2]["price"] = 76
    fake_openai.estimates["Steamed rice"] = {"protein_g": 1}
    fake_openai.estimates["Roast vegetables"] = {"protein_g": 10}
    fake_openai.estimates["Buttered couscous"] = {"protein_g": 15}
    _add_item(fake_feedr, "side", "Pasta", 300, 17)

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Small bowl" in out and "Served with: Roast vegetables" in out
    assert "Pasta" not in out and "£18.00  Total" in out
    # One request checks the beef for extras and one reads the bowl's bases.
    assert len(fake_feedr.sent("OptionGroups")) == 2


def test_the_fill_spends_the_last_of_the_credit_on_a_paid_extra(
    fuelr, fake_feedr, save_goal
):
    save_goal(MINIMIZE_CALORIES)
    _add_extras(fake_feedr, fake_feedr.menu_items()[1], ("Extra chicken", 305))

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Extras: Extra chicken" in out and "£18.00  Total" in out


def test_the_fill_chooses_the_best_total_when_a_side_competes_with_a_pair(
    fuelr, fake_feedr, save_goal
):
    save_goal(Goal("kcal", "target", 1800, 1))
    _add_item(fake_feedr, "side", "Egg salad", 305, kcal=200)
    _add_item(fake_feedr, "side", "Broth", 100, kcal=120)
    _add_item(fake_feedr, "drink", "Juice", 175, kcal=150)

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Egg salad" in out and "£18.00  Total" in out
    assert "Broth" not in out and "Juice" not in out


def test_a_requested_number_of_drinks_comes_before_the_goal(
    fuelr, fake_feedr, fake_openai, save_goal
):
    save_goal(MAXIMIZE_PROTEIN)
    assert fuelr("propose")[0] == 0
    _add_item(fake_feedr, "drink", "Large smoothie", 195, 30)
    for name in ("Apple juice", "Iced tea", "Oat milk"):
        _add_item(fake_feedr, "drink", name, 100, 2)
    fake_openai.reply_about_day = {"number_of_drinks": 3}

    code, out, err = fuelr("ask", "Three drinks on Monday")

    assert (code, err) == (0, "")
    assert all(name in out for name in ("Apple juice", "Iced tea", "Oat milk"))
    assert "Large smoothie" not in out and "£17.95  Total" in out


def test_a_changed_lunch_gets_suggestions_and_no_new_extra(
    fuelr, fake_feedr, fake_openai, save_goal
):
    save_goal(MAXIMIZE_PROTEIN)
    assert fuelr("propose")[0] == 0
    _add_extras(fake_feedr, fake_feedr.menu_items()[1], ("Extra beef", 200))
    fake_openai.estimates["Extra beef"] = {"protein_g": 25}
    _add_item(fake_feedr, "side", "Lentils", 250, 9)
    _add_item(fake_feedr, "side", "Slaw", 305, 4)
    fake_openai.reply_about_day = {"number_of_drinks": 0}

    code, out, err = fuelr("ask", "No drink on Monday")

    assert (code, err) == (0, "")
    assert "Lentils (£2.50)" in out and "Slaw" not in out
    assert "Extra beef" not in out
    with closing(store.connect()) as db:
        (saved,) = store.load_lunch_proposals(db, fake_feedr.user["id"])
    (main,) = saved.picks
    assert main.option_choices == [] and main.total_price_pence == 1495


def test_two_extras_can_together_beat_a_single_side(
    fuelr, fake_feedr, fake_openai, save_goal
):
    save_goal(MAXIMIZE_PROTEIN)
    _add_item(fake_feedr, "side", "Egg salad", 305, protein=15)
    _add_extras(
        fake_feedr, fake_feedr.menu_items()[1], ("Tofu", 150), ("Beans", 150), maximum=2
    )
    fake_openai.estimates["Tofu"] = {"protein_g": 10}
    fake_openai.estimates["Beans"] = {"protein_g": 9}

    code, out, err = fuelr("propose")

    assert (code, err) == (0, "")
    assert "Extras: Tofu" in out and "Extras: Beans" in out
    assert "£17.95  Total" in out and "~39 g" in out
    assert "Egg salad" not in out
