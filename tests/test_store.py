"""The standing changes that fuelr saves for each Feedr user."""

from contextlib import closing

import pytest

from fuelr import store


def test_reading_an_empty_profile_does_not_add_the_user(db_path):
    with closing(store.connect()) as db:
        assert store.load_profile(db, "user-1") == store.Profile()
        assert db.execute("SELECT user_id FROM users").fetchall() == []


def test_a_change_replaces_only_the_profile_of_the_user_who_agreed_to_it(db_path):
    first_profile = store.Profile(
        foods_not_eaten=("pork", "jalapeños"),
        drinks_not_drunk=("orange juice",),
        goals=(
            store.Goal("protein_g", "maximize", 150, 1),
            store.Goal("kcal", "minimize", None, 1),
            store.Goal("fat_g", "target", 67.5, 2),
        ),
    )
    changed_profile = store.Profile(drinks_not_drunk=("coffee",))
    with closing(store.connect()) as db:
        assert store.save_profile(db, "user-1", store.Profile(), first_profile)
        assert store.save_profile(db, "user-2", store.Profile(), first_profile)
        assert store.save_profile(db, "user-1", first_profile, changed_profile)

    with closing(store.connect()) as db:
        assert store.load_profile(db, "user-1") == changed_profile
        assert store.load_profile(db, "user-2") == first_profile


@pytest.mark.parametrize(
    ("nutrient", "aim", "amount", "priority"),
    [
        ("fibre_g", "target", 30, 1),
        ("kcal", "limit", 2000, 1),
        ("protein_g", "target", None, 1),
        ("fat_g", "minimize", 0, 1),
        ("carbs_g", "target", -1, 1),
        ("kcal", "maximize", float("inf"), 1),
        ("protein_g", "target", float("nan"), 1),
        ("kcal", "target", True, 1),
        ("kcal", "target", "2000", 1),
        ("carbs_g", "minimize", None, 0),
        ("fat_g", "maximize", None, 1.5),
        ("kcal", "minimize", None, True),
    ],
)
def test_a_goal_needs_a_supported_nutrient_aim_amount_and_priority(
    nutrient, aim, amount, priority
):
    with pytest.raises(ValueError):
        store.Goal(nutrient, aim, amount, priority)


def test_a_profile_has_at_most_one_goal_for_each_nutrient():
    with pytest.raises(ValueError):
        store.Profile(
            goals=(
                store.Goal("protein_g", "maximize", None, 1),
                store.Goal("protein_g", "target", 150, 2),
            )
        )


@pytest.mark.parametrize("names", [("pork", " "), (None,), "coffee"])
def test_a_profile_needs_a_name_for_each_food_and_drink(names):
    with pytest.raises(ValueError):
        store.Profile(foods_not_eaten=names)
    with pytest.raises(ValueError):
        store.Profile(drinks_not_drunk=names)
