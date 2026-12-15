"""Tests for `fuelr ask`, run end to end against the fakes in conftest.py.

The menu in the fixtures has three mains: the chicken at £11.95, the beef at
£14.95, and the salad at £8.95. The credit is £18.00, so `propose` proposes the
beef, which leaves £3.05 of the credit.
"""

import copy
import json
import re
import sqlite3
from collections.abc import Callable, Sequence
from pathlib import Path

import pytest

from fuelr import cli

MONDAY = "2026-12-14T00:00:00.000Z"
TUESDAY = "2026-12-15T00:00:00.000Z"
SAVED_TOKEN = ("fuelr", "feedr-refresh-token")
OPENAI_API_KEY = ("fuelr", "openai-api-key")

CHICKEN = "Roast chicken with rice and greens"
BEEF = "Slow-cooked beef with mash"
SALAD = "Roast squash and lentil salad"
BEEF_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    " £14.95  Slow-cooked beef with mash\n"
    " £14.95  of your £18.00 credit\n"
)
CHICKEN_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    " £11.95  Roast chicken with rice and greens\n"
    " £11.95  of your £18.00 credit\n"
)
# The beef with the option groups in the fixtures, after `propose` has made the
# choice that "Served with" needs.
BEEF_WITH_RICE_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    " £14.95  Slow-cooked beef with mash\n"
    "           Served with: Steamed rice\n"
    " £14.95  of your £18.00 credit\n"
)
BEEF_CORE_ID = "64c0ffee0000000000000102"
SERVED_WITH_ID = "64c0ffee0000000000000301"
ADD_A_SAUCE_ID = "64c0ffee0000000000000302"
ROAST_VEGETABLES_ID = "64c0ffee0000000000000402"
PEPPERCORN_SAUCE_ID = "64c0ffee0000000000000404"


@pytest.fixture
def fuelr(capsys, fake_feedr, keychain, db_path) -> Callable[..., tuple[int, str, str]]:
    """Runs a fuelr command for a user who has signed in, with the OpenAI API key
    that the operator configured.

    Returns (exit code, stdout, stderr).
    """
    keychain[SAVED_TOKEN] = "refresh-token-1"
    keychain[OPENAI_API_KEY] = "sk-made-up-key"

    def run(*arguments: str) -> tuple[int, str, str]:
        code = cli.main(list(arguments))
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return run


def saved_lunches(db_path: Path) -> list[tuple]:
    """The day, the status, the picks, and the overrides of each saved lunch.

    Each pick is the name of the item and the quantity. The overrides are read
    from JSON, and are None when the user asked for no change.
    """
    db = sqlite3.connect(db_path)
    try:
        return [
            (
                date,
                status,
                [(pick["name"], pick["quantity"]) for pick in json.loads(picks)],
                None if overrides is None else json.loads(overrides),
            )
            for date, status, picks, overrides in db.execute(
                "SELECT date, status, picks, overrides FROM lunch_proposals"
                " ORDER BY date"
            )
        ]
    finally:
        db.close()


def overrides(
    included_items: Sequence[tuple[str, str, int]] = (),
    left_out_items: Sequence[tuple[str, str]] = (),
    number_of_sides: int | None = None,
    number_of_drinks: int | None = None,
    option_groups: Sequence[dict] = (),
) -> dict:
    """Saved overrides with the item ids and the names of the items.

    `option_groups` are the option groups that the user chose from, saved with
    the first included item.
    """
    return {
        "included_items": [
            {
                "item_id": item_id,
                "name": name,
                "quantity": quantity,
                "option_groups": list(option_groups) if number == 0 else [],
            }
            for number, (item_id, name, quantity) in enumerate(included_items)
        ],
        "left_out_items": [
            {"item_id": item_id, "name": name} for item_id, name in left_out_items
        ],
        "number_of_sides": number_of_sides,
        "number_of_drinks": number_of_drinks,
    }


def test_ask_answers_a_question_about_the_menu_of_a_day(fuelr, fake_openai, db_path):
    fuelr("propose")
    saved = saved_lunches(db_path)
    answer = f"Monday also has the {CHICKEN} at £11.95 and the {SALAD} at £8.95."
    fake_openai.reply_about_day = {"answer": answer}

    code, out, err = fuelr("ask", "Which other mains are there on Monday?")

    assert (code, out, err) == (0, f"{answer}\n", "")
    assert saved_lunches(db_path) == saved


def test_ask_sends_the_model_the_message_and_the_lunch_days(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")
    fake_openai.reply_about_day = {"answer": "Monday has three mains."}

    fuelr("ask", "What is on the menu on Monday?")

    (find_day,) = fake_openai.sent("find day")
    given = json.loads(find_day["input"])
    assert given["message"] == "What is on the menu on Monday?"
    assert given["lunch_days"] == [
        {"key": "day_1", "date": "Monday 14 December 2026"},
        {"key": "day_2", "date": "Tuesday 15 December 2026"},
    ]
    # Today's date at the office changes with the day on which the test runs.
    assert re.fullmatch(r"[A-Z][a-z]+day \d{1,2} [A-Z][a-z]+ \d{4}", given["today"])
    assert find_day["text"]["format"]["schema"] == {
        "type": "object",
        "properties": {
            "days": {
                "type": "array",
                "items": {"type": "string", "enum": ["day_1", "day_2"]},
            }
        },
        "required": ["days"],
        "additionalProperties": False,
    }
    assert "first lunch day on that weekday" in find_day["instructions"]


def test_ask_sends_the_model_the_menu_and_the_lunch_of_the_day(
    fuelr, fake_feedr, fake_openai
):
    slaw = fake_feedr.add_menu_item(
        "sides",
        "Crunchy slaw",
        175,
        description="Shredded cabbage and carrot in a light mayonnaise.",
    )
    slaw["liveMenuItem"]["allergens"] = ["sulphur", "eggs"]
    slaw["liveMenuItem"]["dietaries"] = ["vegetarian"]
    lemonade = fake_feedr.add_menu_item("drinks", "Lemonade", 150)
    lemonade["liveMenuItem"]["allergens"] = []
    lemonade["quantityRemaining"] = 0
    fuelr("propose")
    fake_openai.reply_about_day = {"answer": "The slaw has eggs and sulphites."}

    fuelr("ask", "What is in the slaw on Monday?")

    (reply_about_day,) = fake_openai.sent("reply about day")
    given = json.loads(reply_about_day["input"])
    assert given["message"] == "What is in the slaw on Monday?"
    assert given["day"] == "Monday 14 December 2026"
    assert given["credit"] == "£18.00"
    assert given["menu"] == [
        {
            "key": "item_1",
            "category": "main",
            "name": CHICKEN,
            "description": "Roast chicken thigh with jasmine rice and steamed greens.",
            "price": "£11.95",
            "allergens": ["celery", "milk"],
            "dietary_labels": ["halal"],
            "sold_out": False,
            "has_options": False,
        },
        {
            "key": "item_2",
            "category": "main",
            "name": BEEF,
            "description": "Slow-cooked beef with mash and gravy.",
            "price": "£14.95",
            # The model gets the names that Feedr's web app gives to the
            # allergens.
            "allergens": ["cereals containing gluten", "mustard", "soybeans"],
            "dietary_labels": ["halal", "noDairy"],
            "sold_out": False,
            # The beef in the fixtures has an option group that the user can
            # leave empty.
            "has_options": True,
        },
        {
            "key": "item_3",
            "category": "main",
            "name": SALAD,
            "description": "Roast squash and lentil salad",
            "price": "£8.95",
            "allergens": [],
            "dietary_labels": ["noDairy", "noGluten", "vegan", "vegetarian"],
            "sold_out": False,
            "has_options": False,
        },
        {
            "key": "item_4",
            "category": "side",
            "name": "Crunchy slaw",
            "description": "Shredded cabbage and carrot in a light mayonnaise.",
            "price": "£1.75",
            "allergens": ["eggs", "sulphites"],
            "dietary_labels": ["vegetarian"],
            "sold_out": False,
            "has_options": False,
        },
        {
            "key": "item_5",
            "category": "drink",
            "name": "Lemonade",
            "description": "",
            "price": "£1.50",
            # An empty list means that the vendor entered nothing.
            "allergens": None,
            "dietary_labels": [],
            "sold_out": True,
            "has_options": False,
        },
    ]
    assert given["lunch"] == [
        {"item": "item_2", "quantity": 1, "options": []},
        {"item": "item_4", "quantity": 1, "options": []},
    ]
    assert given["earlier_changes"] == {
        "included_items": [],
        "left_out_items": [],
        "number_of_sides": None,
        "number_of_drinks": None,
    }
    item_keys = ["item_1", "item_2", "item_3", "item_4", "item_5"]
    assert reply_about_day["text"]["format"]["schema"] == {
        "type": "object",
        "properties": {
            "answer": {"type": "string"},
            "included_items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "item": {"type": "string", "enum": item_keys},
                        "quantity": {"type": "integer"},
                    },
                    "required": ["item", "quantity"],
                    "additionalProperties": False,
                },
            },
            "left_out_items": {
                "type": "array",
                "items": {"type": "string", "enum": item_keys},
            },
            "number_of_sides": {"type": ["integer", "null"]},
            "number_of_drinks": {"type": ["integer", "null"]},
            "forget_earlier_changes": {"type": "boolean"},
            # Only an item with options can be opened.
            "items_to_open": {
                "type": "array",
                "items": {"type": "string", "enum": ["item_2"]},
            },
        },
        "required": [
            "answer",
            "included_items",
            "left_out_items",
            "number_of_sides",
            "number_of_drinks",
            "forget_earlier_changes",
            "items_to_open",
        ],
        "additionalProperties": False,
    }
    assert (
        "never say that an item or a choice is safe"
        in (reply_about_day["instructions"])
    )


def test_ask_joins_the_words_of_a_message_typed_without_quotes(fuelr, fake_openai):
    fuelr("propose")
    fake_openai.reply_about_day = {"answer": "Monday has three mains."}

    fuelr("ask", "what", "is", "on", "Monday")

    (given,) = fake_openai.inputs("find day")
    assert given["message"] == "what is on Monday"


def test_ask_asks_which_day_when_the_message_names_no_day(
    fuelr, fake_feedr, fake_openai, db_path
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")
    saved = saved_lunches(db_path)
    fake_openai.days_named = []

    code, out, err = fuelr("ask", "Swap the main for the chicken")

    assert (code, err) == (0, "")
    assert out == (
        "Which day do you mean? Name the day in your message, "
        "e.g. Mon 14 Dec or Tue 15 Dec.\n"
    )
    assert fake_openai.sent("reply about day") == []
    assert saved_lunches(db_path) == saved


def test_ask_asks_which_day_when_the_message_could_mean_two_days(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")
    fake_openai.days_named = ["Monday 14 December 2026", "Tuesday 15 December 2026"]

    code, out, _ = fuelr("ask", "Swap the main for the chicken next time")

    assert (code, out) == (
        0,
        "Which day do you mean, Mon 14 Dec or Tue 15 Dec? "
        "Name the date in your message.\n",
    )
    assert fake_openai.sent("reply about day") == []


def test_ask_offers_only_the_days_that_feedr_still_lists(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")
    # Monday has passed, and Feedr now lists Tuesday only.
    del fake_feedr.user["upcomingCcMenus"][0]
    fake_openai.days_named = ["Tuesday 15 December 2026"]
    fake_openai.reply_about_day = {"answer": "Tuesday has three mains."}

    code, out, _ = fuelr("ask", "What is on Tuesday?")

    assert (code, out) == (0, "Tuesday has three mains.\n")
    (given,) = fake_openai.inputs("find day")
    assert given["lunch_days"] == [{"key": "day_1", "date": "Tuesday 15 December 2026"}]


def test_ask_says_so_when_fuelr_has_no_lunch_day_to_ask_about(fuelr, fake_openai):
    code, out, _ = fuelr("ask", "What is on Monday?")

    assert (code, out) == (
        0,
        "fuelr has no lunch days to ask about. Run `fuelr propose` first.\n",
    )
    assert fake_openai.requests == []


def test_ask_swaps_the_main(fuelr, fake_openai, db_path):
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": CHICKEN, "quantity": 1}],
        "left_out_items": [BEEF],
    }

    code, out, err = fuelr("ask", "Swap the main for the chicken on Monday")

    assert (code, out, err) == (0, CHICKEN_ON_MONDAY, "")
    assert saved_lunches(db_path) == [
        (
            "2026-12-14",
            "proposed",
            [(CHICKEN, 1)],
            overrides(
                included_items=[("menu-item-chicken", CHICKEN, 1)],
                left_out_items=[("menu-item-beef", BEEF)],
            ),
        )
    ]


def test_ask_prints_the_answer_and_the_changed_lunch(fuelr, fake_openai):
    fuelr("propose")
    fake_openai.reply_about_day = {
        "answer": "The chicken costs £11.95.",
        "included_items": [{"item": CHICKEN, "quantity": 1}],
        "left_out_items": [BEEF],
    }

    code, out, _ = fuelr("ask", "How much is the chicken on Monday? Swap to it.")

    assert (code, out) == (0, f"The chicken costs £11.95.\n\n{CHICKEN_ON_MONDAY}")


def test_ask_leaves_out_an_item_and_fills_the_credit_again(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_menu_item("sides", "Crunchy slaw", 175)
    fake_feedr.add_menu_item("sides", "Garlic bread", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"left_out_items": ["Crunchy slaw"]}

    code, out, _ = fuelr("ask", "No slaw on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.50  Garlic bread\n"
        " £16.45  of your £18.00 credit\n",
    )


def test_ask_adds_two_of_one_item(fuelr, fake_feedr, fake_openai, db_path):
    fake_feedr.add_menu_item("drinks", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }

    code, out, _ = fuelr("ask", "Another lemonade on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £3.00  2 × Lemonade\n"
        " £17.95  of your £18.00 credit\n",
    )
    ((*_, picks, _),) = saved_lunches(db_path)
    assert picks == [(BEEF, 1), ("Lemonade", 2)]


def test_ask_leaves_out_an_item_that_the_user_wants_none_of(
    fuelr, fake_feedr, fake_openai, db_path
):
    lemonade = fake_feedr.add_menu_item("drinks", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 0}]
    }

    code, out, _ = fuelr("ask", "No lemonade on Monday")

    assert (code, out) == (0, BEEF_ON_MONDAY)
    ((*_, saved_overrides),) = saved_lunches(db_path)
    assert saved_overrides == overrides(left_out_items=[(lemonade["id"], "Lemonade")])


def test_ask_changes_the_lunch_by_category(fuelr, fake_feedr, fake_openai):
    fake_feedr.add_menu_item("sides", "Crunchy slaw", 125)
    fake_feedr.add_menu_item("sides", "Garlic bread", 100)
    fake_feedr.add_menu_item("drinks", "Lemonade", 150)
    # The slaw and the lemonade use the most of the £3.05 that the beef leaves.
    assert fuelr("propose")[1] == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.25  Crunchy slaw\n"
        "  £1.50  Lemonade\n"
        " £17.70  of your £18.00 credit\n"
    )
    fake_openai.reply_about_day = {"number_of_sides": 2, "number_of_drinks": 0}

    code, out, _ = fuelr("ask", "Another side instead of the drink on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.25  Crunchy slaw\n"
        "  £1.00  Garlic bread\n"
        " £17.20  of your £18.00 credit\n",
    )


def test_the_fill_adds_a_side_before_another_drink_when_the_user_asks_for_two_drinks(
    fuelr, fake_feedr, fake_openai
):
    # The beef and two lemonades leave £3.00 of the credit. The orange juice
    # costs more than the slaw, but the lunch has two drinks and no side.
    fake_feedr.meal_service()["availableSubsidy"] = 20.95
    fake_feedr.add_menu_item("sides", "Crunchy slaw", 100)
    fake_feedr.add_menu_item("drinks", "Lemonade", 150)
    fake_feedr.add_menu_item("drinks", "Orange juice", 295)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }

    code, out, _ = fuelr("ask", "Two lemonades on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £3.00  2 × Lemonade\n"
        "  £1.00  Crunchy slaw\n"
        " £18.95  of your £20.95 credit\n",
    )


@pytest.mark.parametrize(
    ("change_fries", "explanation"),
    [
        (
            lambda fries, user: fries.update(quantityRemaining=0),
            "Fries was not added, because Fries is sold out.",
        ),
        (
            lambda fries, user: (
                fries["liveMenuItem"].update(allergens=["sesame"]),
                user["allergens"].update(sesame=True),
            ),
            "Fries was not added, because Fries contains sesame.",
        ),
        (
            lambda fries, user: fries["liveVariation"].update(priceCustomerFacing=310),
            "Fries was not added, because Fries costs more than the £3.05 left "
            "of your credit.",
        ),
        (
            lambda fries, user: user["dietaryPreferences"].update(halal=True),
            "Fries was not added, because Fries is not a Halal side.",
        ),
    ],
)
def test_ask_says_why_an_item_that_the_user_asked_for_was_not_added(
    fuelr, fake_feedr, fake_openai, db_path, change_fries, explanation
):
    fries = fake_feedr.add_menu_item("sides", "Fries", 250)
    fuelr("propose")
    change_fries(fries, fake_feedr.user)
    fake_openai.reply_about_day = {"included_items": [{"item": "Fries", "quantity": 1}]}

    code, out, _ = fuelr("ask", "Add fries on Monday")

    assert (code, out) == (0, f"{BEEF_ON_MONDAY}  {explanation}\n")
    # The change is saved as the user asked for it, so that `propose` adds the
    # fries if the fries can be added on a later run.
    ((*_, saved_overrides),) = saved_lunches(db_path)
    assert saved_overrides == overrides(included_items=[(fries["id"], "Fries", 1)])


def test_ask_keeps_the_main_when_a_main_that_the_user_asked_for_is_sold_out(
    fuelr, fake_feedr, fake_openai
):
    fuelr("propose")
    fake_feedr.menu_items()[0]["quantityRemaining"] = 0
    fake_openai.reply_about_day = {"included_items": [{"item": CHICKEN, "quantity": 1}]}

    code, out, _ = fuelr("ask", "The chicken on Monday please")

    assert (code, out) == (
        0,
        f"{BEEF_ON_MONDAY}  {CHICKEN} was not added, because {CHICKEN} is sold out.\n",
    )


def test_ask_keeps_the_earlier_changes_of_the_day(
    fuelr, fake_feedr, fake_openai, db_path
):
    slaw = fake_feedr.add_menu_item("sides", "Crunchy slaw", 175)
    lemonade = fake_feedr.add_menu_item("drinks", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"left_out_items": ["Crunchy slaw"]}
    fuelr("ask", "No slaw on Monday")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }

    code, _, _ = fuelr("ask", "Two lemonades on Monday")

    assert code == 0
    ((*_, saved_overrides),) = saved_lunches(db_path)
    assert saved_overrides == overrides(
        included_items=[(lemonade["id"], "Lemonade", 2)],
        left_out_items=[(slaw["id"], "Crunchy slaw")],
    )
    # The model is told about the earlier changes of the day.
    _, given = fake_openai.inputs("reply about day")
    assert given["earlier_changes"] == {
        "included_items": [],
        "left_out_items": ["item_4"],
        "number_of_sides": None,
        "number_of_drinks": None,
    }


def test_asking_for_an_item_that_the_user_left_out_adds_the_item_again(
    fuelr, fake_feedr, fake_openai, db_path
):
    slaw = fake_feedr.add_menu_item("sides", "Crunchy slaw", 175)
    fake_feedr.add_menu_item("sides", "Garlic bread", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"left_out_items": ["Crunchy slaw"]}
    fuelr("ask", "No slaw on Monday")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Crunchy slaw", "quantity": 1}]
    }

    code, out, _ = fuelr("ask", "Actually, the slaw on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.75  Crunchy slaw\n"
        " £16.70  of your £18.00 credit\n",
    )
    ((*_, saved_overrides),) = saved_lunches(db_path)
    assert saved_overrides == overrides(
        included_items=[(slaw["id"], "Crunchy slaw", 1)]
    )


def test_ask_forgets_the_earlier_changes_of_the_day(fuelr, fake_openai, db_path):
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": CHICKEN, "quantity": 1}],
        "left_out_items": [BEEF],
    }
    fuelr("ask", "Swap the main for the chicken on Monday")
    fake_openai.reply_about_day = {"forget_earlier_changes": True}

    code, out, _ = fuelr("ask", "Go back to the original lunch on Monday")

    assert (code, out) == (0, BEEF_ON_MONDAY)
    assert saved_lunches(db_path) == [("2026-12-14", "proposed", [(BEEF, 1)], None)]


def test_propose_keeps_the_changes_that_the_user_asked_for(fuelr, fake_openai, db_path):
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": CHICKEN, "quantity": 1}],
        "left_out_items": [BEEF],
    }
    fuelr("ask", "Swap the main for the chicken on Monday")
    saved = saved_lunches(db_path)

    code, out, _ = fuelr("propose")

    assert (code, out) == (0, CHICKEN_ON_MONDAY)
    assert saved_lunches(db_path) == saved


def test_propose_says_when_an_item_that_the_user_asked_for_can_no_longer_be_added(
    fuelr, fake_feedr, fake_openai
):
    fries = fake_feedr.add_menu_item("sides", "Fries", 250)
    fake_feedr.add_menu_item("sides", "Garlic bread", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"included_items": [{"item": "Fries", "quantity": 1}]}
    fuelr("ask", "Fries on Monday")
    fries["quantityRemaining"] = 0

    code, out, _ = fuelr("propose")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.50  Garlic bread\n"
        " £16.45  of your £18.00 credit\n"
        "  Fries was not added, because Fries is sold out.\n",
    )


def test_ask_does_not_change_a_day_that_has_an_order(
    fuelr, fake_feedr, fake_openai, db_path
):
    fuelr("propose")
    saved = saved_lunches(db_path)
    fake_feedr.user["upcomingCcMenus"][0]["lunch"]["orderedItems"]["orderPlaced"] = True
    fake_openai.reply_about_day = {"included_items": [{"item": CHICKEN, "quantity": 1}]}

    code, out, _ = fuelr("ask", "Swap the main for the chicken on Monday")

    assert (code, out) == (
        0,
        "fuelr did not change the lunch, because Mon 14 Dec already has an order "
        "on Feedr. To change the lunch, cancel the order on Feedr's website and "
        "ask again.\n",
    )
    assert saved_lunches(db_path) == saved


def test_ask_answers_a_question_about_a_day_that_has_an_order(
    fuelr, fake_feedr, fake_openai
):
    fuelr("propose")
    fake_feedr.user["upcomingCcMenus"][0]["lunch"]["orderedItems"]["orderPlaced"] = True
    fake_openai.reply_about_day = {"answer": "Monday has three mains."}

    code, out, _ = fuelr("ask", "What is on Monday?")

    assert (code, out) == (0, "Monday has three mains.\n")


def test_ask_does_not_change_a_day_whose_ordering_has_closed(
    fuelr, fake_feedr, fake_openai, db_path
):
    fuelr("propose")
    saved = saved_lunches(db_path)
    fake_feedr.meal_service()["timeslots"][0]["ordersAreOpen"] = False
    fake_openai.reply_about_day = {"included_items": [{"item": CHICKEN, "quantity": 1}]}

    code, out, _ = fuelr("ask", "Swap the main for the chicken on Monday")

    assert (code, out) == (
        0,
        "fuelr did not change the lunch, because ordering for Mon 14 Dec has closed.\n",
    )
    assert saved_lunches(db_path) == saved


def test_ask_says_so_when_feedr_has_no_menu_for_the_day(fuelr, fake_feedr, fake_openai):
    fuelr("propose")
    fake_feedr.delivery_slots[MONDAY] = (200, {"data": {"me": {"ccMenu": None}}})

    code, out, _ = fuelr("ask", "What is on Monday?")

    assert (code, out) == (0, "Feedr has no menu for Mon 14 Dec.\n")
    assert fake_openai.sent("reply about day") == []


def test_ask_answers_a_question_about_a_day_with_no_lunch(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.meal_service()["availableSubsidy"] = 1.55
    fuelr("propose")
    fake_openai.reply_about_day = {"answer": f"The cheapest main is the {SALAD}."}

    code, out, _ = fuelr("ask", "Which main is cheapest on Monday?")

    assert (code, out) == (0, f"The cheapest main is the {SALAD}.\n")
    (given,) = fake_openai.inputs("reply about day")
    assert given["lunch"] == []


def test_ask_says_so_when_the_message_has_no_question_and_no_change(fuelr, fake_openai):
    fuelr("propose")

    code, out, _ = fuelr("ask", "Monday")

    assert (code, out) == (
        0,
        "fuelr found no question and no change about Mon 14 Dec in your message.\n",
    )


def test_ask_needs_the_openai_api_key(fuelr, fake_feedr, fake_openai, keychain):
    fuelr("propose")
    del keychain[OPENAI_API_KEY]
    fake_feedr.requests.clear()

    code, out, err = fuelr("ask", "What is on Monday?")

    assert (code, out) == (1, "")
    assert err == (
        "An OpenAI API key has not been configured. "
        "The README's install steps explain how to configure one.\n"
    )
    assert fake_feedr.requests == []
    assert fake_openai.requests == []


@pytest.mark.parametrize(
    "answer",
    [
        '{"answer": 3}',
        '{"answer": "", "included_items": [{"item": "item_9", "quantity": 1}],'
        ' "left_out_items": [], "number_of_sides": null, "number_of_drinks": null,'
        ' "forget_earlier_changes": false}',
        '{"answer": "", "included_items": [], "left_out_items": [],'
        ' "number_of_sides": -1, "number_of_drinks": null,'
        ' "forget_earlier_changes": false}',
    ],
)
def test_an_answer_about_a_day_that_fuelr_cannot_read_is_reported(
    fuelr, fake_openai, db_path, answer
):
    fuelr("propose")
    saved = saved_lunches(db_path)
    fake_openai.responses = [None, (200, fake_openai.answer(answer))]

    code, out, err = fuelr("ask", "Swap the main on Monday")

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by OpenAI.\n"
    assert saved_lunches(db_path) == saved


def test_ask_judges_the_sides_of_the_day_before_ask_changes_the_lunch(
    fuelr, fake_feedr, fake_openai
):
    fuelr("propose")
    # The vendor adds a sauce to the menu after `propose` has run.
    fake_feedr.add_menu_item("sides", "Mint chutney", 130)
    fake_openai.sides_not_eaten_on_their_own = {"Mint chutney"}
    fake_openai.reply_about_day = {"forget_earlier_changes": True}

    code, out, _ = fuelr("ask", "Go back to the original lunch on Monday")

    assert (code, out) == (0, BEEF_ON_MONDAY)
    assert [[side["name"] for side in sides] for sides in fake_openai.sides_sent()] == [
        ["Mint chutney"]
    ]


def test_ask_can_add_a_side_that_is_eaten_only_with_other_food(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_menu_item("sides", "Mint chutney", 130)
    fake_openai.sides_not_eaten_on_their_own = {"Mint chutney"}
    assert fuelr("propose")[1] == BEEF_ON_MONDAY
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Mint chutney", "quantity": 1}]
    }

    code, out, _ = fuelr("ask", "Add the chutney on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.30  Mint chutney\n"
        " £16.25  of your £18.00 credit\n",
    )


def test_a_second_day_with_the_same_menu_keeps_its_own_changes(
    fuelr, fake_feedr, fake_openai, db_path
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fake_feedr.menus[TUESDAY] = (200, copy.deepcopy(fake_feedr.menus[MONDAY][1]))
    fuelr("propose")
    fake_openai.days_named = ["Tuesday 15 December 2026"]
    fake_openai.reply_about_day = {
        "included_items": [{"item": CHICKEN, "quantity": 1}],
        "left_out_items": [BEEF],
    }

    fuelr("ask", "Swap the main for the chicken on Tuesday")

    assert [(day, picks) for day, _, picks, _ in saved_lunches(db_path)] == [
        ("2026-12-14", [(BEEF, 1)]),
        ("2026-12-15", [(CHICKEN, 1)]),
    ]


def beef_with_option_groups(fake_feedr) -> list[dict]:
    """Gives the beef the option groups in the fixtures, and returns the groups."""
    return fake_feedr.add_option_groups(fake_feedr.menu_items()[1])


def beef_with_choices(*option_groups: tuple[str, list[str]]) -> dict:
    """The model's change that asks for the beef with choices from option groups."""
    return {
        "included_items": [
            {
                "item": BEEF,
                "quantity": 1,
                "option_groups": [
                    {"group": group, "choices": choices}
                    for group, choices in option_groups
                ],
            }
        ]
    }


def test_ask_opens_an_item_to_answer_a_question_about_its_options(
    fuelr, fake_feedr, fake_openai
):
    beef_with_option_groups(fake_feedr)
    fuelr("propose")
    fake_feedr.requests.clear()
    fake_openai.items_to_open = [BEEF]
    answer = (
        "The beef comes with steamed rice, roast vegetables for £0.75 more, or "
        "buttered couscous, and you can add peppercorn sauce for £1.00."
    )
    fake_openai.reply_about_day = {"answer": answer}

    code, out, _ = fuelr("ask", "What can the beef come with on Monday?")

    assert (code, out) == (0, f"{answer}\n")
    # `ask` reads the option groups of the beef, as Feedr's web app does when
    # the user opens the beef.
    (option_groups,) = fake_feedr.sent("OptionGroups")
    assert json.loads(option_groups.content)["variables"]["itemId"] == BEEF_CORE_ID
    first, second = fake_openai.sent("reply about day")
    first_given = json.loads(first["input"])
    assert "options" not in first_given
    assert first_given["lunch"] == [
        {"item": "item_2", "quantity": 1, "options": ["Served with: Steamed rice"]}
    ]
    assert json.loads(second["input"])["options"] == [
        {
            "item": "item_2",
            "option_groups": [
                {
                    "key": "group_1",
                    "name": "Served with",
                    "number_of_required_choices": 1,
                    "maximum_number_of_choices": 1,
                    "choices": [
                        {
                            "key": "choice_1",
                            "name": "Steamed rice",
                            "price": "£0.00",
                            "allergens": [],
                            "dietary_labels": ["halal", "vegan", "vegetarian"],
                        },
                        {
                            "key": "choice_2",
                            "name": "Roast vegetables",
                            "price": "£0.75",
                            "allergens": [],
                            "dietary_labels": ["halal", "vegan", "vegetarian"],
                        },
                        {
                            "key": "choice_3",
                            "name": "Buttered couscous",
                            "price": "£0.00",
                            "allergens": ["cereals containing gluten", "milk"],
                            "dietary_labels": ["halal", "vegetarian"],
                        },
                    ],
                },
                {
                    "key": "group_2",
                    "name": "Add a sauce",
                    "number_of_required_choices": 0,
                    "maximum_number_of_choices": 1,
                    "choices": [
                        {
                            "key": "choice_4",
                            "name": "Peppercorn sauce",
                            "price": "£1.00",
                            "allergens": ["milk"],
                            "dietary_labels": ["halal"],
                        }
                    ],
                },
            ],
        }
    ]
    # The second request offers no item to open, and offers the option groups
    # and the choices for a change. The schema gives only the form of their
    # keys, so the schema has the same size however many items are opened.
    properties = second["text"]["format"]["schema"]["properties"]
    assert "items_to_open" not in properties
    assert properties["included_items"]["items"]["properties"]["option_groups"] == {
        "type": "array",
        "items": {
            "type": "object",
            "properties": {
                "group": {"type": "string", "pattern": "^group_[0-9]+$"},
                "choices": {
                    "type": "array",
                    "items": {"type": "string", "pattern": "^choice_[0-9]+$"},
                },
            },
            "required": ["group", "choices"],
            "additionalProperties": False,
        },
    }


def test_ask_changes_an_option_of_an_item(fuelr, fake_feedr, fake_openai, db_path):
    beef_with_option_groups(fake_feedr)
    fuelr("propose")
    fake_openai.items_to_open = [BEEF]
    fake_openai.reply_about_day = beef_with_choices(
        ("Served with", ["Roast vegetables"])
    )

    code, out, _ = fuelr("ask", "Roast vegetables instead of the rice on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £0.75    Served with: Roast vegetables\n"
        " £15.70  of your £18.00 credit\n",
    )
    ((*_, saved_overrides),) = saved_lunches(db_path)
    assert saved_overrides == overrides(
        included_items=[("menu-item-beef", BEEF, 1)],
        option_groups=[
            {
                "group_id": SERVED_WITH_ID,
                "group_name": "Served with",
                "choices": [
                    {"choice_id": ROAST_VEGETABLES_ID, "name": "Roast vegetables"}
                ],
            }
        ],
    )


def test_a_change_to_one_option_group_keeps_the_choices_of_the_other_groups(
    fuelr, fake_feedr, fake_openai
):
    beef_with_option_groups(fake_feedr)
    fuelr("propose")
    fake_openai.items_to_open = [BEEF]
    fake_openai.reply_about_day = beef_with_choices(
        ("Add a sauce", ["Peppercorn sauce"])
    )
    fuelr("ask", "Add peppercorn sauce to the beef on Monday")
    fake_openai.reply_about_day = beef_with_choices(
        ("Served with", ["Roast vegetables"])
    )

    code, out, _ = fuelr("ask", "Roast vegetables instead of the rice on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £0.75    Served with: Roast vegetables\n"
        "  £1.00    Add a sauce: Peppercorn sauce\n"
        " £16.70  of your £18.00 credit\n",
    )
    # The model is told about the earlier choices of the user.
    *_, last = fake_openai.inputs("reply about day")
    assert last["earlier_changes"]["included_items"] == [
        {"item": "item_2", "quantity": 1, "options": ["Add a sauce: Peppercorn sauce"]}
    ]


def test_ask_removes_an_extra_that_the_user_asked_for(fuelr, fake_feedr, fake_openai):
    beef_with_option_groups(fake_feedr)
    fuelr("propose")
    fake_openai.items_to_open = [BEEF]
    fake_openai.reply_about_day = beef_with_choices(
        ("Add a sauce", ["Peppercorn sauce"])
    )
    fuelr("ask", "Add peppercorn sauce to the beef on Monday")
    fake_openai.reply_about_day = beef_with_choices(("Add a sauce", []))

    code, out, _ = fuelr("ask", "No sauce on Monday")

    assert (code, out) == (0, BEEF_WITH_RICE_ON_MONDAY)


def test_ask_keeps_to_the_maximum_number_of_choices_of_an_option_group(
    fuelr, fake_feedr, fake_openai
):
    beef_with_option_groups(fake_feedr)
    fuelr("propose")
    fake_openai.items_to_open = [BEEF]
    fake_openai.reply_about_day = beef_with_choices(
        ("Served with", ["Roast vegetables", "Buttered couscous"])
    )

    code, out, _ = fuelr("ask", "Vegetables and couscous with the beef on Monday")

    # "Served with" allows one choice, so the first choice is used.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £0.75    Served with: Roast vegetables\n"
        " £15.70  of your £18.00 credit\n",
    )


def test_ask_says_why_a_choice_that_the_user_asked_for_was_not_used(
    fuelr, fake_feedr, fake_openai
):
    beef_with_option_groups(fake_feedr)
    fake_feedr.user["allergens"]["milk"] = True
    fuelr("propose")
    fake_openai.items_to_open = [BEEF]
    fake_openai.reply_about_day = beef_with_choices(
        ("Served with", ["Buttered couscous"])
    )

    code, out, _ = fuelr("ask", "Couscous with the beef on Monday")

    assert (code, out) == (
        0,
        f"{BEEF_WITH_RICE_ON_MONDAY}  Buttered couscous was not chosen for "
        "Slow-cooked beef with mash, because Buttered couscous contains milk.\n",
    )


def test_propose_says_when_a_choice_that_the_user_asked_for_is_no_longer_offered(
    fuelr, fake_feedr, fake_openai
):
    option_groups = beef_with_option_groups(fake_feedr)
    fuelr("propose")
    fake_openai.items_to_open = [BEEF]
    fake_openai.reply_about_day = beef_with_choices(
        ("Served with", ["Roast vegetables"])
    )
    fuelr("ask", "Roast vegetables instead of the rice on Monday")
    # The vendor stops offering the roast vegetables.
    del option_groups[0]["items"][1]

    code, out, _ = fuelr("propose")

    assert (code, out) == (
        0,
        f"{BEEF_WITH_RICE_ON_MONDAY}  Roast vegetables was not chosen for "
        "Slow-cooked beef with mash, because Slow-cooked beef with mash is no "
        "longer offered with Roast vegetables.\n",
    )


def test_ask_opens_every_item_that_the_model_needs(fuelr, fake_feedr, fake_openai):
    names = [f"Barley bowl {number}" for number in range(1, 7)]
    for name in names:
        # The bowls cost more than the £3.05 that the beef leaves, so `propose`
        # reads none of the option groups of the bowls.
        fake_feedr.add_option_groups(fake_feedr.add_menu_item("sides", name, 500))
    fuelr("propose")
    fake_feedr.requests.clear()
    fake_openai.items_to_open = names
    fake_openai.reply_about_day = {"answer": "Each bowl comes with a choice of base."}

    code, _, _ = fuelr("ask", "What do the barley bowls come with on Monday?")

    assert code == 0
    assert len(fake_feedr.sent("OptionGroups")) == 6
    _, second = fake_openai.inputs("reply about day")
    assert [options["item"] for options in second["options"]] == [
        "item_4",
        "item_5",
        "item_6",
        "item_7",
        "item_8",
        "item_9",
    ]


@pytest.mark.parametrize(
    "option_group",
    [
        # The peppercorn sauce, choice_4, is a choice of "Add a sauce", group_2,
        # and not of "Served with", group_1.
        {"group": "group_1", "choices": ["choice_4"]},
        # fuelr sent four choices.
        {"group": "group_1", "choices": ["choice_5"]},
        # fuelr sent two option groups.
        {"group": "group_3", "choices": []},
    ],
    ids=["choice of another option group", "choice not sent", "option group not sent"],
)
def test_an_answer_with_an_unknown_option_group_or_choice_is_reported(
    fuelr, fake_feedr, fake_openai, db_path, option_group
):
    beef_with_option_groups(fake_feedr)
    fuelr("propose")
    saved = saved_lunches(db_path)
    no_change = {
        "answer": "",
        "included_items": [],
        "left_out_items": [],
        "number_of_sides": None,
        "number_of_drinks": None,
        "forget_earlier_changes": False,
    }
    beef_with_option_group = {
        "item": "item_2",
        "quantity": 1,
        "option_groups": [option_group],
    }
    fake_openai.responses = [
        None,
        (
            200,
            fake_openai.answer(json.dumps(no_change | {"items_to_open": ["item_2"]})),
        ),
        (
            200,
            fake_openai.answer(
                json.dumps(no_change | {"included_items": [beef_with_option_group]})
            ),
        ),
    ]

    code, out, err = fuelr("ask", "Peppercorn sauce as the side of the beef on Monday")

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by OpenAI.\n"
    assert saved_lunches(db_path) == saved
