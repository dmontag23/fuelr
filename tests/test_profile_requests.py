"""Requests that `ask` handles locally before reading a Feedr profile."""

import pytest

from fuelr import feedr
from fuelr.profile_requests import Request, parse_request


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        ("Show my Feedr profile", Request("show")),
        ("What are my dietary restrictions?", Request("show")),
        ("What dietary restrictions can I set?", Request("list")),
        ("Which allergies does Feedr support?", Request("list")),
        ("Edit my Feedr profile", Request("edit")),
        ("Please update my allergies", Request("edit")),
        (
            "I'm allergic to peanuts",
            Request("change", add_allergens=frozenset({"peanuts"})),
        ),
        (
            "I have a tree nut allergy",
            Request("change", add_allergens=frozenset({"nuts"})),
        ),
        (
            "I have an allergy to sesame",
            Request("change", add_allergens=frozenset({"sesame"})),
        ),
        (
            "Remove my peanut allergy",
            Request("change", remove_allergens=frozenset({"peanuts"})),
        ),
        (
            "I’m now vegetarian.",
            Request("change", add_labels=frozenset({"vegetarian"})),
        ),
        ("I'm no longer vegan", Request("change", remove_labels=frozenset({"vegan"}))),
        ("I am vegan now", Request("change", add_labels=frozenset({"vegan"}))),
        (
            "I am no longer allergic to egg",
            Request("change", remove_allergens=frozenset({"eggs"})),
        ),
        (
            "Add sesame to my Feedr allergies",
            Request("change", add_allergens=frozenset({"sesame"})),
        ),
        (
            "Remove milk from my allergens",
            Request("change", remove_allergens=frozenset({"milk"})),
        ),
        (
            "Turn on no added refined sugar",
            Request("change", add_labels=frozenset({"noRefinedSugar"})),
        ),
        (
            "Turn off halal on Feedr",
            Request("change", remove_labels=frozenset({"halal"})),
        ),
        (
            "I am allergic to peanuts, sesame, and tree nuts",
            Request("change", add_allergens=frozenset({"peanuts", "sesame", "nuts"})),
        ),
        (
            "Remove halal and kosher from my dietary preferences",
            Request("change", remove_labels=frozenset({"halal", "kosher"})),
        ),
    ],
)
def test_explicit_feedr_requests(message, expected):
    assert parse_request(message) == expected


def test_feedrs_allergen_names_are_all_available_without_guessing():
    for key, name in feedr.ALLERGEN_NAMES_IN_WEB_APP.items():
        assert parse_request(f"I'm allergic to {name}") == Request(
            "change", add_allergens=frozenset({key})
        )


@pytest.mark.parametrize(
    "message",
    [
        "I'm allergic to nuts",
        "Set my dietary preference to halal",
        "I'm allergic to dairy",
        "I'm allergic to shellfish",
        "I’m lactose intolerant",
        "I have a gluten intolerance",
        "I have an allergy to bananas",
        "Am I allergic to peanuts?",
        "I'm allergic to peanuts?",
        "I may be allergic to eggs",
        "I'm allergic to milk and shellfish",
        "I'm allergic to peanuts and now vegan",
        "I am no longer vegetarian, I'm vegan",
        "I'm vegan or vegetarian",
        "I am allergic to sesame. No lunch on Thursday.",
        "I'm vegan and allergic to peanuts",
        "Remove peanuts and add sesame to my Feedr allergies",
        "Remove peanuts to my Feedr allergies",
        "Add nuts to my allergens",
        "Add sesame to my dietary preferences",
        "Remove all my allergies",
        "I am no longer allergic to peanuts or sesame",
    ],
)
def test_uncertain_requests_never_change_part_of_a_profile(message):
    assert parse_request(message) == Request("clarify")


@pytest.mark.parametrize(
    "message",
    [
        "Show my profile",
        "I don't eat peanuts",
        "I avoid tree nuts",
        "I drink milk again",
        "No sesame on Monday",
        "I’m aiming for 50 g of protein at lunch",
        "Show me the vegan options for Tuesday",
        "What allergens does the salad contain?",
        "I want a vegetarian lunch on Thursday",
        "I’m vegan just on Tuesday",
        "Turn off reminders",
        "Add a vegan brownie",
    ],
)
def test_normal_profile_and_menu_messages_still_reach_ask(message):
    assert parse_request(message) is None
