"""What fuelr sends to Feedr to update a confirmed profile."""

import json

import pytest

from fuelr import feedr

SESSION = feedr.Session("id-token", "access-token", "refresh-token")


def test_the_allergen_request_sets_every_flag_and_leaves_dietary_preferences_alone(
    fake_feedr,
):
    fake_feedr.user["allergens"]["nuts"] = True
    fake_feedr.user["dietaryPreferences"]["halal"] = True
    allergens = frozenset({"peanuts", "sulphur"})
    with feedr.client() as http:
        feedr.update_user_allergens(http, SESSION, fake_feedr.user["id"], allergens)
        user = feedr.canteen_user(http, SESSION)

    (request,) = fake_feedr.sent("UpdateUserAllergens")
    sent = json.loads(request.content)
    assert " ".join(sent["query"].split()) == (
        "mutation UpdateUserAllergens($id: ID!, $input: UpdateUserAllergensInput!) "
        "{ updateUserAllergens(id: $id, input: $input) { celery cereals crustaceans "
        "eggs fish lupin milk molluscs mustard nuts peanuts sesame soybeans sulphur } }"
    )
    assert sent["variables"] == {
        "id": fake_feedr.user["id"],
        "input": {name: name in allergens for name in feedr.ALLERGENS},
    }
    assert user.allergens == allergens
    assert user.required_dietary_labels == {"halal"}
    assert not fake_feedr.sent("UpdateUserDietaryPreferences")


def test_dietary_preferences_use_the_profile_name_for_no_added_refined_sugar(
    fake_feedr,
):
    fake_feedr.user["dietaryPreferences"]["vegan"] = True
    fake_feedr.user["allergens"]["sesame"] = True
    labels = frozenset({"noRefinedSugar", "vegetarian"})
    with feedr.client() as http:
        feedr.update_user_dietary_preferences(
            http, SESSION, fake_feedr.user["id"], labels
        )
        user = feedr.canteen_user(http, SESSION)

    (request,) = fake_feedr.sent("UpdateUserDietaryPreferences")
    sent = json.loads(request.content)
    assert " ".join(sent["query"].split()) == (
        "mutation UpdateUserDietaryPreferences($id: ID!, "
        "$input: UpdateUserDietaryPreferencesInput!) "
        "{ updateUserDietaryPreferences(id: $id, input: $input) "
        "{ vegan vegetarian halal kosher refinedSugar } }"
    )
    assert sent["variables"] == {
        "id": fake_feedr.user["id"],
        "input": {
            "vegan": False,
            "vegetarian": True,
            "halal": False,
            "kosher": False,
            "refinedSugar": True,
        },
    }
    assert user.required_dietary_labels == labels
    assert user.allergens == {"sesame"}
    assert not fake_feedr.sent("UpdateUserAllergens")


def test_unrecognised_flags_cannot_clear_the_profile(fake_feedr):
    with feedr.client() as http:
        user_id = fake_feedr.user["id"]
        with pytest.raises(feedr.FeedrError):
            feedr.update_user_allergens(http, SESSION, user_id, frozenset({"beans"}))
        with pytest.raises(feedr.FeedrError):
            feedr.update_user_dietary_preferences(
                http, SESSION, user_id, frozenset({"refinedSugar"})
            )
    assert not fake_feedr.requests


@pytest.mark.parametrize("user_id", [None, "", " ", 0, True])
def test_a_profile_needs_a_user_id_before_it_can_be_read_or_changed(
    fake_feedr, user_id
):
    fake_feedr.user["id"] = user_id
    with feedr.client() as http:
        with pytest.raises(feedr.FeedrError):
            feedr.canteen_user(http, SESSION)
        with pytest.raises(feedr.FeedrError):
            feedr.update_user_allergens(http, SESSION, user_id, frozenset())
    assert not fake_feedr.sent("UpdateUserAllergens")


@pytest.mark.parametrize(
    ("field", "name"), [("allergens", "celery"), ("dietaryPreferences", "kosher")]
)
@pytest.mark.parametrize("invalid", [None, 0, "false"])
def test_reading_the_profile_requires_a_boolean_for_each_flag(
    fake_feedr, field, name, invalid
):
    fake_feedr.user[field][name] = invalid
    with feedr.client() as http, pytest.raises(feedr.FeedrError):
        feedr.canteen_user(http, SESSION)


@pytest.mark.parametrize("change", ["missing", "different", "numeric", "null"])
def test_a_profile_update_needs_every_confirmed_flag_in_the_reply(fake_feedr, change):
    flags = fake_feedr.user["allergens"].copy()
    if change == "missing":
        del flags["nuts"]
    elif change == "different":
        flags["nuts"] = True
    elif change == "numeric":
        flags["nuts"] = 0
    else:
        flags = None
    fake_feedr.update_user_allergens = (200, {"data": {"updateUserAllergens": flags}})

    with feedr.client() as http, pytest.raises(feedr.FeedrError):
        feedr.update_user_allergens(http, SESSION, fake_feedr.user["id"], frozenset())
    assert len(fake_feedr.sent("UpdateUserAllergens")) == 1
