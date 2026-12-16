"""Tests for `fuelr ask`, run end to end against the fakes in conftest.py.

The menu in the fixtures has three mains: the chicken at £11.95, the beef at
£14.95, and the salad at £8.95. The credit is £18.00, so `propose` proposes the
beef, which leaves £3.05 of the credit.
"""

import json
import re
import sqlite3
from collections.abc import Callable, Collection, Sequence
from contextlib import closing
from pathlib import Path

import pytest
from lunch_table import (
    FOUR_ITEMS,
    ITEM_WITH_CHOICE,
    ITEM_WITH_TWO_CHOICES,
    MIXED_ESTIMATES,
    NO_FIGURES,
    ONE_CHOICE,
    ONE_ITEM,
    THREE_ITEMS,
    TWO_ITEMS,
    lunch_table,
)

from fuelr import cli

MONDAY = "2026-12-14T00:00:00.000Z"
TUESDAY = "2026-12-15T00:00:00.000Z"
SAVED_TOKEN = ("fuelr", "feedr-refresh-token")
OPENAI_API_KEY = ("fuelr", "openai-api-key")

CHICKEN = "Roast chicken with rice and greens"
BEEF = "Slow-cooked beef with mash"
SALAD = "Roast squash and lentil salad"
NUTRITION_FOR_ONE_ITEM = "  400 kcal · 20 g protein · 35 g carbs · 20 g fat\n"
BEEF_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    " £14.95  Slow-cooked beef with mash\n"
    " £14.95  of your £18.00 credit\n"
    f"{NUTRITION_FOR_ONE_ITEM}"
)
CHICKEN_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    " £11.95  Roast chicken with rice and greens\n"
    " £11.95  of your £18.00 credit\n"
    f"{NUTRITION_FOR_ONE_ITEM}"
)
CHICKEN_ORDERED_ON_FEEDR = (
    " £11.95  Roast chicken with rice and greens\n         (ordered on Feedr)"
)
BEEF_AND_LEMONADE_ON_MONDAY = "Mon 14 Dec · Example Kitchen\n" + lunch_table(
    (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
    ("  £1.50  Lemonade", ONE_ITEM),
    (" £16.45  Total · £18.00 credit", TWO_ITEMS),
)
BEEF_AND_SLAW_ON_MONDAY = "Mon 14 Dec · Example Kitchen\n" + lunch_table(
    (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
    ("  £1.25  Crunchy slaw", ONE_ITEM),
    (" £16.20  Total · £18.00 credit", TWO_ITEMS),
)
BEEF_WITH_SLAW_AND_LEMONADE_ON_MONDAY = "Mon 14 Dec · Example Kitchen\n" + lunch_table(
    (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
    ("  £1.25  Crunchy slaw", ONE_ITEM),
    ("  £1.50  Lemonade", ONE_ITEM),
    (" £17.70  Total · £18.00 credit", THREE_ITEMS),
)
BEEF_WITH_SLAW_AND_GARLIC_BREAD_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    + lunch_table(
        (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
        ("  £1.25  Crunchy slaw", ONE_ITEM),
        ("  £1.00  Garlic bread", ONE_ITEM),
        (" £17.20  Total · £18.00 credit", THREE_ITEMS),
    )
)
BEEF_WITH_VEGETABLES_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    + lunch_table(
        (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
        ("  £0.75    Served with: Roast vegetables", ONE_CHOICE),
        (" £15.70  Total · £18.00 credit", ITEM_WITH_CHOICE),
    )
    + MIXED_ESTIMATES
)
CHICKEN_FROM_FEEDR_AND_LEMONADE_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    + lunch_table(
        (CHICKEN_ORDERED_ON_FEEDR, ONE_ITEM),
        ("  £1.50  Lemonade", ONE_ITEM),
        (" £13.45  Total · £18.00 credit", TWO_ITEMS),
    )
)
# The beef with the option groups in the fixtures, after `propose` has made the
# choice that "Served with" needs.
BEEF_WITH_RICE_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    + lunch_table(
        (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
        ("           Served with: Steamed rice", ONE_CHOICE),
        (" £14.95  Total · £18.00 credit", ITEM_WITH_CHOICE),
    )
    + MIXED_ESTIMATES
)
CHICKEN_CORE_ID = "64c0ffee0000000000000101"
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
    included_items: Sequence[tuple[str, str, str, int]] = (),
    left_out_items: Sequence[tuple[str, str]] = (),
    number_of_sides: int | None = None,
    number_of_drinks: int | None = None,
    option_groups: Sequence[dict] = (),
    no_lunch: bool = False,
    picked_by_fuelr: Collection[str] = (),
) -> dict:
    """Saved overrides with the core ids, the names, and the categories of the
    items.

    `option_groups` are the option groups that the user chose from, saved with
    the first included item. `picked_by_fuelr` holds the core ids of the
    included items that fuelr picked and that a change kept in the lunch.
    """
    return {
        "included_items": [
            {
                "core_id": core_id,
                "name": name,
                "category": category,
                "quantity": quantity,
                "option_groups": list(option_groups) if number == 0 else [],
                "picked_by_fuelr": core_id in picked_by_fuelr,
            }
            for number, (core_id, name, category, quantity) in enumerate(included_items)
        ],
        "left_out_items": [
            {"core_id": core_id, "name": name} for core_id, name in left_out_items
        ],
        "number_of_sides": number_of_sides,
        "number_of_drinks": number_of_drinks,
        "no_lunch": no_lunch,
    }


def test_ask_answers_a_question_about_the_menu_of_a_day(fuelr, fake_openai, db_path):
    fuelr("propose")
    saved = saved_lunches(db_path)
    answer = f"Monday also has the {CHICKEN} at £11.95 and the {SALAD} at £8.95."
    fake_openai.reply_about_day = {"answer": answer}

    code, out, err = fuelr("ask", "Which other mains are there on Monday?")

    assert (code, out, err) == (0, f"{answer}\n", "")
    assert saved_lunches(db_path) == saved


def test_the_full_menu_shows_each_serving_and_shared_choices_without_changing_lunch(
    fuelr, fake_feedr, fake_openai, db_path
):
    chicken, beef, salad = fake_feedr.menu_items()
    fake_feedr.add_option_groups(chicken)
    fake_feedr.add_option_groups(beef)
    fake_feedr.add_menu_item("side", "Crunchy slaw", 125)
    drink = fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fake_feedr.item_details[drink["liveMenuItem"]["_id"]] = {
        "macros_kcal": 80,
        "macros_protein": 0,
        "macros_carbs": 20,
        "macros_fat": None,
    }
    assert fuelr("propose")[0] == 0
    saved = saved_lunches(db_path)
    # Feedr has since sold out of the salad, and the user has ordered a drink
    # on the website. Browsing the menu should leave the proposal alone.
    salad["quantityRemaining"] = 0
    fake_feedr.order_on_website(drink)
    fake_feedr.requests.clear()
    fake_openai.requests.clear()
    fake_openai.message_requests = {"show_full_menu": True}

    code, out, err = fuelr("ask", "Show me the full menu for Monday")

    assert (code, err) == (0, "")
    assert out.startswith("Mon 14 Dec · Full menu\n")
    assert "Per serving" in out
    assert "Example Kitchen · Mains" in out
    assert f" £11.95  {CHICKEN:<36}{ONE_ITEM}\n" in out
    assert f" £14.95  {BEEF:<36}{ONE_ITEM}\n" in out
    assert f"  £8.95  {SALAD:<36}{ONE_ITEM}\n         (sold out)\n" in out
    assert f"Options for {CHICKEN} and {BEEF}\n" in out
    for name in (
        "Steamed rice",
        "Roast vegetables",
        "Buttered couscous",
        "Peppercorn sauce",
    ):
        assert out.count(name) == 1
        assert f"         {name:<36}{ONE_CHOICE}\n" in out
    assert "Example Kitchen · Sides" in out
    assert f"{'  £1.25  Crunchy slaw':<45}{ONE_ITEM}\n" in out
    assert "Example Kitchen · Drinks" in out
    assert "£1.50 Lemonade 80 0 g 20 g ~0 g" in " ".join(out.split())
    assert out.endswith(MIXED_ESTIMATES)
    assert "Total" not in out
    assert saved_lunches(db_path) == saved
    assert fake_feedr.sent("PlaceOrder") == fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("OptionGroups") == []
    assert len(fake_openai.sent("find day")) == 1
    assert fake_openai.sent("check menu") == fake_openai.sent("reply about day") == []


def test_the_full_menu_estimates_only_new_choices_and_leaves_out_old_ones(
    fuelr, fake_feedr, fake_openai
):
    group, _ = beef_with_option_groups(fake_feedr)
    fuelr("propose")
    group["items"][0]["item"]["name"] = "Spiced lentils"
    fake_openai.requests.clear()
    fake_openai.estimates["Spiced lentils"] = {"kcal": 163}
    fake_openai.message_requests = {"show_full_menu": True}

    code, out, err = fuelr("ask", "Show all of Monday's menu with macros")

    assert (code, err) == (0, "")
    assert f"Options for {BEEF}\n" in out
    assert "Spiced lentils ~163" in " ".join(out.split())
    assert "Steamed rice" not in out
    assert fuelr("ask", "Show all of Monday's menu with macros")[1] == out
    (request,) = fake_openai.inputs("check menu")
    assert [item["name"] for item in request["items"]] == ["Spiced lentils"]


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
    schema = find_day["text"]["format"]["schema"]
    assert schema["type"] == "object"
    assert schema["additionalProperties"] is False
    assert schema["required"] == list(schema["properties"])
    assert schema["properties"]["show_full_menu"] == {"type": "boolean"}
    assert schema["properties"]["days"] == {
        "type": "array",
        "items": {"type": "string", "enum": ["day_1", "day_2"]},
    }
    assert "first lunch day on that weekday" in find_day["instructions"]


def test_ask_sends_the_model_the_menu_and_the_lunch_of_the_day(
    fuelr, fake_feedr, fake_openai
):
    slaw = fake_feedr.add_menu_item(
        "side",
        "Crunchy slaw",
        175,
        description="Shredded cabbage and carrot in a light mayonnaise.",
    )
    slaw["liveMenuItem"]["allergens"] = ["sulphur", "eggs"]
    slaw["liveMenuItem"]["dietaries"] = ["vegetarian"]
    lemonade = fake_feedr.add_menu_item("drink", "Lemonade", 150)
    lemonade["liveMenuItem"]["allergens"] = []
    lemonade["quantityRemaining"] = 0
    fuelr("propose")
    fake_openai.reply_about_day = {"answer": "The slaw has eggs and sulphites."}

    fuelr("ask", "What is in the slaw on Monday?")

    (reply_about_day,) = fake_openai.sent("reply about day")
    given = json.loads(reply_about_day["input"])
    assert given["profile"] == {
        "foods_not_eaten": [],
        "drinks_not_drunk": [],
        "goals": [],
    }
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
        {
            "item": "item_2",
            "quantity": 1,
            "options": [],
            "ordered_on_feedr_website": False,
        },
        {
            "item": "item_4",
            "quantity": 1,
            "options": [],
            "ordered_on_feedr_website": False,
        },
    ]
    assert given["earlier_changes"] == {
        "included_items": [],
        "left_out_items": [],
        "number_of_sides": None,
        "number_of_drinks": None,
        "no_lunch": False,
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
            "no_lunch": {"type": ["boolean", "null"]},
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
            "no_lunch",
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
    (given,) = fake_openai.inputs("find day")
    assert given["lunch_days"] == []
    assert fake_openai.sent("reply about day") == []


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
                included_items=[(CHICKEN_CORE_ID, CHICKEN, "main", 1)],
                left_out_items=[(BEEF_CORE_ID, BEEF)],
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


def test_ask_leaves_out_an_item_and_suggests_a_side_for_the_credit_left(
    fuelr, fake_feedr, fake_openai, db_path
):
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fake_feedr.add_menu_item("side", "Garlic bread", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"left_out_items": ["Crunchy slaw"]}

    code, out, _ = fuelr("ask", "No slaw on Monday")

    # fuelr adds no item that the user did not ask for.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £14.95  of your £18.00 credit\n"
        f"{NUTRITION_FOR_ONE_ITEM}"
        "  £3.05 of your credit is left, enough for Garlic bread (£1.50), which "
        "fuelr adds if you ask.\n",
    )
    # A later run of `propose` does not add the garlic bread either.
    assert fuelr("propose")[1] == out
    ((*_, picks, _),) = saved_lunches(db_path)
    assert picks == [(BEEF, 1)]


def test_ask_adds_two_of_one_item(fuelr, fake_feedr, fake_openai, db_path):
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }

    code, out, _ = fuelr("ask", "Another lemonade on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £3.00  2 × Lemonade", TWO_ITEMS),
            (" £17.95  Total · £18.00 credit", THREE_ITEMS),
        ),
    )
    ((*_, picks, _),) = saved_lunches(db_path)
    assert picks == [(BEEF, 1), ("Lemonade", 2)]


def test_the_breakdown_counts_one_choice_for_each_serving_of_a_side(
    fuelr, fake_feedr, fake_openai
):
    side = fake_feedr.add_menu_item("side", "Savoury wrap", 125)
    fake_feedr.add_option_groups(side)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Savoury wrap", "quantity": 2}]
    }

    code, out, err = fuelr("ask", "Two savoury wraps on Monday")

    assert (code, err) == (0, "")
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £2.50  2 × Savoury wrap", TWO_ITEMS),
            (
                "           Served with: Steamed rice",
                "  ~200     ~10 g     ~22 g     ~8 g",
            ),
            (" £17.45  Total · £18.00 credit", " ~1400     ~70 g    ~127 g    ~68 g"),
        )
        + MIXED_ESTIMATES
    )


def test_ask_leaves_out_an_item_that_the_user_wants_none_of(
    fuelr, fake_feedr, fake_openai, db_path
):
    lemonade = fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 0}]
    }

    code, out, _ = fuelr("ask", "No lemonade on Monday")

    assert (code, out) == (0, BEEF_ON_MONDAY)
    ((*_, saved_overrides),) = saved_lunches(db_path)
    # The beef, which fuelr picked, stays the main of the lunch.
    assert saved_overrides == overrides(
        included_items=[(BEEF_CORE_ID, BEEF, "main", 1)],
        left_out_items=[(lemonade["liveMenuItem"]["_id"], "Lemonade")],
        picked_by_fuelr=[BEEF_CORE_ID],
    )


def test_ask_changes_the_lunch_by_category(fuelr, fake_feedr, fake_openai):
    fake_feedr.add_menu_item("side", "Crunchy slaw", 125)
    fake_feedr.add_menu_item("side", "Garlic bread", 100)
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    # The slaw and the lemonade use the most of the £3.05 that the beef leaves.
    assert fuelr("propose")[1] == (BEEF_WITH_SLAW_AND_LEMONADE_ON_MONDAY)
    fake_openai.reply_about_day = {"number_of_sides": 2, "number_of_drinks": 0}

    code, out, _ = fuelr("ask", "Another side instead of the drink on Monday")

    assert (code, out) == (
        0,
        BEEF_WITH_SLAW_AND_GARLIC_BREAD_ON_MONDAY,
    )


@pytest.mark.parametrize(
    ("message", "reply", "picks", "items_kept"),
    [
        ("No drink on Monday", {"number_of_drinks": 0}, [(BEEF, 1)], []),
        # The lemonades that the user asked for stay before the orange juice
        # that fuelr picked.
        (
            "Only one drink on Monday",
            {"number_of_drinks": 1},
            [(BEEF, 1), ("Lemonade", 1)],
            [("Lemonade", 1)],
        ),
        (
            "Only two drinks on Monday",
            {"number_of_drinks": 2},
            [(BEEF, 1), ("Lemonade", 2)],
            [("Lemonade", 2)],
        ),
        (
            "An orange juice and no other drink on Monday",
            {
                "included_items": [{"item": "Orange juice", "quantity": 1}],
                "number_of_drinks": 1,
            },
            [(BEEF, 1), ("Orange juice", 1)],
            [("Orange juice", 1)],
        ),
        # A number of sides leaves the drinks as they are.
        (
            "No side on Monday",
            {"number_of_sides": 0},
            [(BEEF, 1), ("Orange juice", 1), ("Lemonade", 2)],
            [("Orange juice", 1), ("Lemonade", 2)],
        ),
    ],
)
def test_a_number_of_drinks_also_applies_to_the_drinks_that_the_lunch_keeps(
    fuelr, fake_feedr, fake_openai, db_path, message, reply, picks, items_kept
):
    # `propose` picks the orange juice and a lemonade. "Two lemonades" keeps
    # the orange juice, and the lunch then has three drinks, which cost £5.95
    # of the £6.00 that the beef leaves.
    fake_feedr.meal_service()["availableSubsidy"] = 20.95
    core_ids = {
        name: fake_feedr.add_menu_item("drink", name, price_pence)["liveMenuItem"][
            "_id"
        ]
        for name, price_pence in [("Lemonade", 150), ("Orange juice", 295)]
    }
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    fake_openai.reply_about_day = reply

    code, _, _ = fuelr("ask", message)

    assert code == 0
    ((*_, saved_picks, saved_overrides),) = saved_lunches(db_path)
    assert saved_picks == picks
    # The orange juice stays an item that fuelr picked until a message names
    # the orange juice. The beef, which fuelr picked, stays the main.
    asks_for_orange_juice = "included_items" in reply
    assert saved_overrides == overrides(
        included_items=[(BEEF_CORE_ID, BEEF, "main", 1)]
        + [(core_ids[name], name, "drink", quantity) for name, quantity in items_kept],
        number_of_sides=reply.get("number_of_sides"),
        number_of_drinks=reply.get("number_of_drinks"),
        picked_by_fuelr=[BEEF_CORE_ID]
        + ([] if asks_for_orange_juice else [core_ids["Orange juice"]]),
    )


def add_sides_and_drinks_for_another_drink(fake_feedr) -> None:
    """Adds three sides and two drinks to the menu.

    `propose` picks the slaw and the lemonade, the pair that uses the most of the
    £3.05 that the beef leaves, which leaves £0.30. The fries and the lemonade
    together cost more than £3.05.
    """
    fake_feedr.add_menu_item("side", "Crunchy slaw", 125)
    fake_feedr.add_menu_item("side", "Fries", 250)
    fake_feedr.add_menu_item("side", "Garlic bread", 100)
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fake_feedr.add_menu_item("drink", "Sparkling water", 100)


@pytest.mark.parametrize(
    ("message", "reply", "lunch"),
    [
        # The slaw stays, and fuelr suggests the garlic bread for the credit
        # that the lemonade leaves. The fries would use more of the credit than
        # the slaw without the lemonade, but the fries do not fit beside the
        # slaw.
        (
            "No drink on Monday",
            {"number_of_drinks": 0},
            f"{BEEF_AND_SLAW_ON_MONDAY}"
            "  £1.80 of your credit is left, enough for Garlic bread (£1.00), "
            "which fuelr adds if you ask.\n",
        ),
        # The slaw and the lemonade stay, and no other drink fits the £0.30
        # that they leave.
        (
            "Another drink on Monday",
            {"number_of_drinks": 2},
            f"{BEEF_WITH_SLAW_AND_LEMONADE_ON_MONDAY}"
            "  Another drink was not added, because no other drink that fuelr "
            "can propose to you fits the £0.30 left of your credit.\n",
        ),
    ],
)
def test_ask_keeps_the_sides_and_drinks_that_the_message_does_not_mention(
    fuelr, fake_feedr, fake_openai, message, reply, lunch
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = reply

    code, out, _ = fuelr("ask", message)

    assert (code, out) == (0, lunch)


def test_going_back_to_the_original_lunch_fills_the_credit_again(
    fuelr, fake_feedr, fake_openai
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    original_lunch = fuelr("propose")[1]
    fake_openai.reply_about_day = {"left_out_items": ["Crunchy slaw", "Lemonade"]}
    assert fuelr("ask", "No slaw and no lemonade on Monday")[1] == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £14.95  of your £18.00 credit\n"
        f"{NUTRITION_FOR_ONE_ITEM}"
        "  £3.05 of your credit is left, enough for Garlic bread (£1.00) and "
        "Sparkling water (£1.00), which fuelr adds if you ask.\n"
    )
    fake_openai.reply_about_day = {"forget_earlier_changes": True}

    code, out, _ = fuelr("ask", "Go back to the original lunch on Monday")

    assert (code, out) == (0, original_lunch)


def test_the_fill_adds_the_drinks_that_the_user_asked_for_before_a_side(
    fuelr, fake_feedr, fake_openai
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "left_out_items": ["Crunchy slaw"],
        "number_of_drinks": 2,
    }

    code, out, _ = fuelr("ask", "Another drink instead of the slaw on Monday")

    # The lemonade leaves £1.55, which fits the water or the garlic bread but
    # not both. A balanced fill would add the garlic bread first, because the
    # lunch has fewer sides than drinks.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £1.50  Lemonade", ONE_ITEM),
            ("  £1.00  Sparkling water", ONE_ITEM),
            (" £17.45  Total · £18.00 credit", THREE_ITEMS),
        ),
    )


@pytest.mark.parametrize(
    ("message", "reply", "explanation"),
    [
        (
            "A side on Monday",
            {"number_of_sides": 1},
            "No side was added, because no side that fuelr can propose to you "
            "fits the £1.55 left of your credit.",
        ),
        (
            "Three drinks on Monday",
            {"number_of_drinks": 3},
            "2 more drinks were not added, because no other drink that fuelr can "
            "propose to you fits the £1.55 left of your credit.",
        ),
    ],
)
def test_ask_says_why_the_lunch_has_fewer_sides_or_drinks_than_asked_for(
    fuelr, fake_feedr, fake_openai, message, reply, explanation
):
    # The menu has no side and one drink, the lemonade.
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = reply

    code, out, _ = fuelr("ask", message)

    assert (code, out) == (
        0,
        f"{BEEF_AND_LEMONADE_ON_MONDAY}  {explanation}\n",
    )


def test_ask_suggests_a_side_before_another_drink_for_a_lunch_with_two_drinks(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.meal_service()["availableSubsidy"] = 20.95
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    # The slaw and the orange juice join the menu after `propose`, so that the
    # lunch keeps no side and no orange juice.
    fake_feedr.add_menu_item("side", "Crunchy slaw", 100)
    fake_feedr.add_menu_item("drink", "Orange juice", 295)
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }

    code, out, _ = fuelr("ask", "Two lemonades on Monday")

    # The beef and two lemonades leave £3.00 of the credit. The orange juice
    # costs more than the slaw, but the lunch has two drinks and no side.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £3.00  2 × Lemonade", TWO_ITEMS),
            (" £17.95  Total · £20.95 credit", THREE_ITEMS),
        )
        + "  £3.00 of your credit is left, enough for Crunchy slaw (£1.00), which "
        "fuelr adds if you ask.\n",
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
    fries = fake_feedr.add_menu_item("side", "Fries", 250)
    fuelr("propose")
    change_fries(fries, fake_feedr.user)
    fake_openai.reply_about_day = {"included_items": [{"item": "Fries", "quantity": 1}]}

    code, out, _ = fuelr("ask", "Add fries on Monday")

    assert (code, out) == (0, f"{BEEF_ON_MONDAY}  {explanation}\n")
    # The change is saved as the user asked for it, after the beef that the
    # lunch keeps, so that `propose` adds the fries if the fries can be added
    # on a later run.
    ((*_, saved_overrides),) = saved_lunches(db_path)
    assert saved_overrides == overrides(
        included_items=[
            (BEEF_CORE_ID, BEEF, "main", 1),
            (fries["liveMenuItem"]["_id"], "Fries", "side", 1),
        ],
        picked_by_fuelr=[BEEF_CORE_ID],
    )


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
    slaw = fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    lemonade = fake_feedr.add_menu_item("drink", "Lemonade", 150)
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
        included_items=[
            (BEEF_CORE_ID, BEEF, "main", 1),
            (lemonade["liveMenuItem"]["_id"], "Lemonade", "drink", 2),
        ],
        left_out_items=[(slaw["liveMenuItem"]["_id"], "Crunchy slaw")],
        picked_by_fuelr=[BEEF_CORE_ID],
    )
    # The model is told about the earlier changes of the day. The beef that
    # fuelr picked and that "no slaw" kept is not one of them.
    _, given = fake_openai.inputs("reply about day")
    assert given["earlier_changes"] == {
        "included_items": [],
        "left_out_items": ["item_4"],
        "number_of_sides": None,
        "number_of_drinks": None,
        "no_lunch": False,
    }


def test_asking_for_an_item_that_the_user_left_out_adds_the_item_again(
    fuelr, fake_feedr, fake_openai, db_path
):
    # The beef leaves £4.05, which fits the slaw and the garlic bread.
    fake_feedr.meal_service()["availableSubsidy"] = 19.00
    slaw = fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    garlic_bread = fake_feedr.add_menu_item("side", "Garlic bread", 150)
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
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £1.50  Garlic bread", ONE_ITEM),
            ("  £1.75  Crunchy slaw", ONE_ITEM),
            (" £18.20  Total · £19.00 credit", THREE_ITEMS),
        ),
    )
    ((*_, saved_overrides),) = saved_lunches(db_path)
    assert saved_overrides == overrides(
        included_items=[
            (BEEF_CORE_ID, BEEF, "main", 1),
            (garlic_bread["liveMenuItem"]["_id"], "Garlic bread", "side", 1),
            (slaw["liveMenuItem"]["_id"], "Crunchy slaw", "side", 1),
        ],
        picked_by_fuelr=[BEEF_CORE_ID, garlic_bread["liveMenuItem"]["_id"]],
    )


def test_ask_does_not_remove_an_item_of_the_lunch_for_an_item_that_does_not_fit(
    fuelr, fake_feedr, fake_openai
):
    # The beef leaves £3.05, which fits the slaw or the garlic bread.
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fake_feedr.add_menu_item("side", "Garlic bread", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Garlic bread", "quantity": 1}]
    }

    code, out, _ = fuelr("ask", "Add the garlic bread on Monday")

    # The slaw, which `propose` picked, stays, because the message does not
    # mention the slaw.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £1.75  Crunchy slaw", ONE_ITEM),
            (" £16.70  Total · £18.00 credit", TWO_ITEMS),
        )
        + "  Garlic bread was not added, because Garlic bread costs more than the "
        "£1.30 left of your credit.\n",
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
    fries = fake_feedr.add_menu_item("side", "Fries", 250)
    fake_feedr.add_menu_item("side", "Garlic bread", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"included_items": [{"item": "Fries", "quantity": 1}]}
    fuelr("ask", "Fries on Monday")
    fries["quantityRemaining"] = 0

    code, out, _ = fuelr("propose")

    # fuelr suggests the garlic bread in place of the fries, and does not add
    # the garlic bread, because the user did not ask for it.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £14.95  of your £18.00 credit\n"
        f"{NUTRITION_FOR_ONE_ITEM}"
        "  Fries was not added, because Fries is sold out.\n"
        "  £3.05 of your credit is left, enough for Garlic bread (£1.50), which "
        "fuelr adds if you ask.\n",
    )


def test_ask_changes_a_lunch_ordered_on_feedr_s_website_after_propose(
    fuelr, fake_feedr, fake_openai, db_path
):
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    # The user orders the chicken for Monday on Feedr's website, and not the beef
    # and the lemonade that `propose` proposed.
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 1}]
    }

    code, out, _ = fuelr("ask", "A lemonade on Monday")

    # The chicken is the lunch of the day, which the lemonade is added to. `ask`
    # does not ask whether to keep the chicken.
    assert (code, out) == (
        0,
        f"{CHICKEN_FROM_FEEDR_AND_LEMONADE_ON_MONDAY}"
        "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )
    (given,) = fake_openai.inputs("reply about day")
    keys = {item["name"]: item["key"] for item in given["menu"]}
    assert given["lunch"] == [
        {
            "item": keys[CHICKEN],
            "quantity": 1,
            "options": [],
            "ordered_on_feedr_website": True,
        }
    ]
    assert [(status, picks) for _, status, picks, _ in saved_lunches(db_path)] == [
        ("proposed", [("Lemonade", 1)])
    ]


def test_ask_answers_a_question_about_a_day_that_has_an_order(
    fuelr, fake_feedr, fake_openai
):
    fuelr("propose")
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    fake_openai.reply_about_day = {"answer": "Monday has three mains."}

    code, out, _ = fuelr("ask", "What is on Monday?")

    assert (code, out) == (0, "Monday has three mains.\n")


def test_ask_changes_a_lunch_that_fuelr_has_ordered(
    fuelr, fake_feedr, fake_openai, db_path
):
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    fuelr("approve")
    fake_feedr.requests.clear()
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }

    code, out, _ = fuelr("ask", "Two lemonades on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £3.00  2 × Lemonade", TWO_ITEMS),
            (" £17.95  Total · £18.00 credit", THREE_ITEMS),
        )
        + "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )
    # The order leaves £1.55 of the credit. The model is told the credit of the
    # day without fuelr's order, because `approve` cancels the lemonade of the
    # order before `approve` orders the two lemonades.
    *_, given = fake_openai.inputs("reply about day")
    assert given["credit"] == "£18.00"
    # `ask` changes nothing on Feedr. `approve` changes the order.
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []
    assert [status for _, status, _, _ in saved_lunches(db_path)] == ["proposed"]


def test_ask_does_not_count_an_item_that_fuelr_has_ordered_as_sold_out(
    fuelr, fake_feedr, fake_openai
):
    fuelr("propose")
    fuelr("approve")
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    # The vendor can serve no more lunches that day. The beef that fuelr has
    # ordered stays the user's, because cancelling the beef would free the beef.
    for item in fake_feedr.menu_items():
        item["quantityRemaining"] = 0
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 1}]
    }

    code, out, _ = fuelr("ask", "A lemonade on Monday")

    # The lunch is still the lunch that fuelr ordered, so `ask` does not tell
    # the user to run `approve`.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £14.95  of your £18.00 credit\n"
        f"{NUTRITION_FOR_ONE_ITEM}"
        "  Lemonade was not added, because Lemonade is sold out.\n",
    )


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
    fake_feedr.menus[MONDAY] = (200, {"data": {"me": {"ccMenu": None}}})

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
        ' "forget_earlier_changes": false, "no_lunch": null}',
        '{"answer": "", "included_items": [], "left_out_items": [],'
        ' "number_of_sides": -1, "number_of_drinks": null,'
        ' "forget_earlier_changes": false, "no_lunch": null}',
        '{"answer": "", "included_items": [], "left_out_items": [],'
        ' "number_of_sides": null, "number_of_drinks": null,'
        ' "forget_earlier_changes": false, "no_lunch": "yes"}',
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
    fake_feedr.add_menu_item("side", "Mint chutney", 130)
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
    fake_feedr.add_menu_item("side", "Mint chutney", 130)
    fake_openai.sides_not_eaten_on_their_own = {"Mint chutney"}
    assert fuelr("propose")[1] == BEEF_ON_MONDAY
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Mint chutney", "quantity": 1}]
    }

    code, out, _ = fuelr("ask", "Add the chutney on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £1.30  Mint chutney", ONE_ITEM),
            (" £16.25  Total · £18.00 credit", TWO_ITEMS),
        ),
    )


def test_a_second_day_with_the_same_menu_keeps_its_own_changes(
    fuelr, fake_feedr, fake_openai, db_path
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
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
        {
            "item": "item_2",
            "quantity": 1,
            "options": ["Served with: Steamed rice"],
            "ordered_on_feedr_website": False,
        }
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
        BEEF_WITH_VEGETABLES_ON_MONDAY,
    )
    ((*_, saved_overrides),) = saved_lunches(db_path)
    assert saved_overrides == overrides(
        included_items=[(BEEF_CORE_ID, BEEF, "main", 1)],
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
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £0.75    Served with: Roast vegetables", ONE_CHOICE),
            ("  £1.00    Add a sauce: Peppercorn sauce", ONE_CHOICE),
            (" £16.70  Total · £18.00 credit", ITEM_WITH_TWO_CHOICES),
        )
        + MIXED_ESTIMATES,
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
        BEEF_WITH_VEGETABLES_ON_MONDAY,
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


def test_ask_keeps_to_the_saved_profile_when_the_user_names_an_option_choice(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    beef_with_option_groups(fake_feedr)
    fake_openai.message_requests = {
        "asks_about_day": False,
        "foods_not_eaten": ["butter"],
    }
    type_into_terminal("y\n")
    fuelr("ask", "I don't eat butter")
    fake_openai.excluded_names = {"Buttered couscous"}
    fuelr("propose")
    fake_openai.message_requests = {}
    fake_openai.items_to_open = [BEEF]
    fake_openai.reply_about_day = beef_with_choices(
        ("Served with", ["Buttered couscous"])
    )

    code, out, _ = fuelr("ask", "Couscous with the beef on Monday")

    assert (code, out) == (
        0,
        f"{BEEF_WITH_RICE_ON_MONDAY}  Buttered couscous was not chosen for "
        "Slow-cooked beef with mash, because Buttered couscous contains a food "
        "or drink you avoid.\n",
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
        fake_feedr.add_option_groups(fake_feedr.add_menu_item("side", name, 500))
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
        "no_lunch": None,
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


# "No lunch" for a day.

NO_LUNCH_ON_MONDAY = "Mon 14 Dec\n  No lunch, as you asked.\n"


def test_ask_sets_no_lunch_for_a_day(fuelr, fake_openai, db_path):
    fuelr("propose")
    fake_openai.reply_about_day = {"no_lunch": True}

    code, out, _ = fuelr("ask", "No lunch on Monday, I'm out with friends")

    assert (code, out) == (0, NO_LUNCH_ON_MONDAY)
    # The lunch from before stays saved for when the user asks for lunch again.
    assert saved_lunches(db_path) == [
        (
            "2026-12-14",
            "proposed",
            [],
            overrides(
                included_items=[(BEEF_CORE_ID, BEEF, "main", 1)],
                no_lunch=True,
                picked_by_fuelr=[BEEF_CORE_ID],
            ),
        )
    ]


def test_propose_keeps_no_lunch_for_the_day_on_later_runs(fuelr, fake_openai):
    fuelr("propose")
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday")

    code, out, _ = fuelr("propose")

    assert (code, out) == (0, NO_LUNCH_ON_MONDAY)


def test_ask_proposes_lunch_again_after_no_lunch(fuelr, fake_openai, db_path):
    fuelr("propose")
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday")
    fake_openai.reply_about_day = {"no_lunch": False}

    code, out, _ = fuelr("ask", "I'll have lunch on Monday after all")

    assert (code, out) == (0, BEEF_ON_MONDAY)
    assert saved_lunches(db_path) == [
        (
            "2026-12-14",
            "proposed",
            [(BEEF, 1)],
            overrides(
                included_items=[(BEEF_CORE_ID, BEEF, "main", 1)],
                picked_by_fuelr=[BEEF_CORE_ID],
            ),
        )
    ]


def test_asking_for_an_item_on_a_day_with_no_lunch_proposes_lunch_again(
    fuelr, fake_openai
):
    fuelr("propose")
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday")
    fake_openai.reply_about_day = {"included_items": [{"item": CHICKEN, "quantity": 1}]}

    code, out, _ = fuelr("ask", "The chicken on Monday")

    assert (code, out) == (0, CHICKEN_ON_MONDAY)


def test_ask_tells_the_model_that_the_user_asked_for_no_lunch(fuelr, fake_openai):
    fuelr("propose")
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday")
    fake_openai.reply_about_day = {"answer": "You asked for no lunch on Monday."}

    code, out, _ = fuelr("ask", "What is my lunch on Monday?")

    assert (code, out) == (0, "You asked for no lunch on Monday.\n")
    *_, given = fake_openai.inputs("reply about day")
    assert given["lunch"] == []
    assert given["earlier_changes"]["no_lunch"] is True


def keep_chicken_and_loaded_fries(fuelr, fake_feedr, fake_openai) -> tuple[dict, dict]:
    """Changes Monday's lunch to the chicken and the loaded fries, and returns the
    chicken and the beef in Feedr's own shape.

    The beef is sold out when `propose` runs, so `propose` proposes the chicken,
    the loaded fries, and a lemonade. "No drink" then keeps the chicken and the
    loaded fries, which cost £15.95 of the £18.00 credit. The beef is back in
    stock after the change.
    """
    chicken, beef, _ = fake_feedr.menu_items()
    beef["quantityRemaining"] = 0
    fake_feedr.add_menu_item("side", "Loaded fries", 400)
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    fuelr("ask", "No drink on Monday")
    beef["quantityRemaining"] = 120
    return chicken, beef


CHICKEN_AND_LOADED_FRIES_ON_MONDAY = "Mon 14 Dec · Example Kitchen\n" + lunch_table(
    (" £11.95  Roast chicken with rice and greens", ONE_ITEM),
    ("  £4.00  Loaded fries", ONE_ITEM),
    (" £15.95  Total · £18.00 credit", TWO_ITEMS),
)
# The lunch that `propose` proposes once the chicken has sold out. The beef
# fits the credit, but not next to the loaded fries.
SALAD_IN_PLACE_OF_CHICKEN_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    + lunch_table(
        ("  £8.95  Roast squash and lentil salad", ONE_ITEM),
        ("  £4.00  Loaded fries", ONE_ITEM),
        (" £12.95  Total · £18.00 credit", TWO_ITEMS),
    )
    + f"  {CHICKEN} is sold out, so fuelr proposes {SALAD} in its place.\n"
)


def test_a_changed_lunch_keeps_its_main_when_a_main_that_uses_more_credit_comes_back(
    fuelr, fake_feedr, fake_openai
):
    keep_chicken_and_loaded_fries(fuelr, fake_feedr, fake_openai)

    code, out, _ = fuelr("propose")

    # The beef would use more of the credit, but the lunch keeps the main that
    # the user saw when the user changed the lunch.
    assert (code, out) == (0, CHICKEN_AND_LOADED_FRIES_ON_MONDAY)


def test_fuelr_proposes_a_main_that_fits_next_to_the_sides_in_place_of_a_sold_out_main(
    fuelr, fake_feedr, fake_openai
):
    chicken, _ = keep_chicken_and_loaded_fries(fuelr, fake_feedr, fake_openai)
    chicken["quantityRemaining"] = 0

    code, out, _ = fuelr("propose")

    assert (code, out) == (0, SALAD_IN_PLACE_OF_CHICKEN_ON_MONDAY)
    # Each run says so while the chicken is sold out.
    assert fuelr("propose")[1] == SALAD_IN_PLACE_OF_CHICKEN_ON_MONDAY


def test_propose_reads_the_option_groups_of_an_item_once(
    fuelr, fake_feedr, fake_openai
):
    chicken, _ = keep_chicken_and_loaded_fries(fuelr, fake_feedr, fake_openai)
    (loaded_fries,) = [
        item
        for item in fake_feedr.menu_items()
        if item["liveMenuItem"]["name"] == "Loaded fries"
    ]
    fake_feedr.add_option_groups(loaded_fries)
    chicken["quantityRemaining"] = 0
    fake_feedr.requests.clear()

    fuelr("propose")

    # fuelr prepares the loaded fries twice: once to find the credit that the
    # loaded fries leave for a main in place of the chicken, and once to add
    # the loaded fries next to that main.
    assert len(fake_feedr.sent("OptionGroups")) == 1


def test_the_main_comes_back_when_the_main_is_back_in_stock(
    fuelr, fake_feedr, fake_openai
):
    chicken, _ = keep_chicken_and_loaded_fries(fuelr, fake_feedr, fake_openai)
    chicken["quantityRemaining"] = 0
    fuelr("propose")
    chicken["quantityRemaining"] = 120

    code, out, _ = fuelr("propose")

    assert (code, out) == (0, CHICKEN_AND_LOADED_FRIES_ON_MONDAY)


def test_a_change_keeps_the_main_that_fuelr_proposed_in_place_of_a_sold_out_main(
    fuelr, fake_feedr, fake_openai
):
    chicken, _ = keep_chicken_and_loaded_fries(fuelr, fake_feedr, fake_openai)
    chicken["quantityRemaining"] = 0
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Loaded fries", "quantity": 2}]
    }
    fuelr("ask", "Two loaded fries on Monday")
    chicken["quantityRemaining"] = 120

    code, out, _ = fuelr("propose")

    # The user saw the salad when the user changed the lunch, so the salad
    # stays when the chicken is back in stock.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            ("  £8.95  Roast squash and lentil salad", ONE_ITEM),
            ("  £8.00  2 × Loaded fries", TWO_ITEMS),
            (" £16.95  Total · £18.00 credit", THREE_ITEMS),
        ),
    )


def test_a_main_that_the_user_asked_for_comes_back_whenever_it_is_back_in_stock(
    fuelr, fake_feedr, fake_openai
):
    chicken = fake_feedr.menu_items()[0]
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": CHICKEN, "quantity": 1}],
        "left_out_items": [BEEF],
    }
    fuelr("ask", "The chicken instead of the beef on Monday")
    chicken["quantityRemaining"] = 0

    code, out, _ = fuelr("propose")

    # A lunch needs a main, so fuelr proposes the salad. The user left out the
    # beef.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            ("  £8.95  Roast squash and lentil salad", ONE_ITEM),
            ("  £1.50  Lemonade", ONE_ITEM),
            (" £10.45  Total · £18.00 credit", TWO_ITEMS),
        )
        + f"  {CHICKEN} is sold out, so fuelr proposes {SALAD} in its place.\n",
    )
    # A later change keeps the salad, and the user's request for the chicken
    # stays.
    fake_openai.reply_about_day = {
        "included_items": [{"item": "Lemonade", "quantity": 2}]
    }
    fuelr("ask", "Two lemonades on Monday")
    chicken["quantityRemaining"] = 120

    code, out, _ = fuelr("propose")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £11.95  Roast chicken with rice and greens", ONE_ITEM),
            ("  £3.00  2 × Lemonade", TWO_ITEMS),
            (" £14.95  Total · £18.00 credit", THREE_ITEMS),
        ),
    )


def test_fuelr_picks_from_every_main_when_no_main_fits_next_to_the_sides(
    fuelr, fake_feedr, fake_openai
):
    salad = fake_feedr.menu_items()[2]
    fake_feedr.add_menu_item("side", "Sharing platter", 900)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [
            {"item": SALAD, "quantity": 1},
            {"item": "Sharing platter", "quantity": 1},
        ],
        "left_out_items": [BEEF],
    }
    fuelr("ask", "The salad and the sharing platter instead of the beef on Monday")
    salad["quantityRemaining"] = 0

    code, out, _ = fuelr("propose")

    # The platter leaves £9.00 of the credit, and no main that the user has
    # not left out costs £9.00 or less.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £11.95  Roast chicken with rice and greens\n"
        " £11.95  of your £18.00 credit\n"
        f"{NUTRITION_FOR_ONE_ITEM}"
        f"  {SALAD} is sold out, so fuelr proposes {CHICKEN} in its place.\n"
        "  Sharing platter was not added, because Sharing platter costs more "
        "than the £6.05 left of your credit.\n",
    )


def test_a_main_that_fuelr_picks_after_not_the_main_stays_in_the_lunch(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"left_out_items": [BEEF]}

    code, out, _ = fuelr("ask", "Not the beef on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £11.95  Roast chicken with rice and greens", ONE_ITEM),
            ("  £1.50  Lemonade", ONE_ITEM),
            (" £13.45  Total · £18.00 credit", TWO_ITEMS),
        ),
    )
    # A main that uses more of the credit joins the menu, and the lunch keeps
    # the chicken.
    fake_feedr.add_menu_item("main", "Steak plate", 1500)
    assert fuelr("propose")[1] == out


def test_fuelr_proposes_another_side_in_place_of_a_side_that_fuelr_picked(
    fuelr, fake_feedr, fake_openai
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "left_out_items": ["Fries"],
        "number_of_drinks": 0,
    }
    fuelr("ask", "No drink and no fries on Monday")
    # The garlic mayo would use more of the credit than the garlic bread, but
    # the model judges the garlic mayo to be eaten only with other food.
    fake_feedr.add_menu_item("side", "Garlic mayo", 150)
    fake_openai.sides_not_eaten_on_their_own.add("Garlic mayo")
    (slaw,) = [
        item
        for item in fake_feedr.menu_items()
        if item["liveMenuItem"]["name"] == "Crunchy slaw"
    ]
    slaw["quantityRemaining"] = 0

    code, out, _ = fuelr("propose")

    # The fries would use the most of the credit, but the user left out the
    # fries.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £1.00  Garlic bread", ONE_ITEM),
            (" £15.95  Total · £18.00 credit", TWO_ITEMS),
        )
        + "  Crunchy slaw is sold out, so fuelr proposes Garlic bread in its place.\n",
    )


def test_fuelr_says_so_when_no_side_can_take_the_place_of_a_side_that_fuelr_picked(
    fuelr, fake_feedr, fake_openai
):
    slaw = fake_feedr.add_menu_item("side", "Crunchy slaw", 125)
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    fuelr("ask", "No drink on Monday")
    slaw["quantityRemaining"] = 0

    code, out, _ = fuelr("propose")

    assert (code, out) == (
        0,
        f"{BEEF_ON_MONDAY}  Crunchy slaw is sold out, and no other side that fuelr "
        "can propose to you fits the £3.05 left of your credit.\n",
    )


def test_the_drink_that_fuelr_picks_for_another_drink_stays_in_the_lunch(
    fuelr, fake_feedr, fake_openai
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "left_out_items": ["Crunchy slaw"],
        "number_of_drinks": 2,
    }
    lunch = fuelr("ask", "Another drink instead of the slaw on Monday")[1]
    # The orange juice would use more of the £1.55 that the lemonade leaves
    # than the sparkling water that fuelr picked.
    fake_feedr.add_menu_item("drink", "Orange juice", 155)

    assert fuelr("propose")[1] == lunch
    (water,) = [
        item
        for item in fake_feedr.menu_items()
        if item["liveMenuItem"]["name"] == "Sparkling water"
    ]
    water["quantityRemaining"] = 0
    assert fuelr("propose")[1] == (
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £1.50  Lemonade", ONE_ITEM),
            ("  £1.55  Orange juice", ONE_ITEM),
            (" £18.00  Total · £18.00 credit", THREE_ITEMS),
        )
        + "  Sparkling water is sold out, so fuelr proposes Orange juice in its "
        "place.\n"
    )


def test_fuelr_says_once_why_a_lunch_has_fewer_drinks_than_the_user_asked_for(
    fuelr, fake_feedr, fake_openai
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {
        "left_out_items": ["Crunchy slaw"],
        "number_of_drinks": 2,
    }
    fuelr("ask", "Another drink instead of the slaw on Monday")
    (water,) = [
        item
        for item in fake_feedr.menu_items()
        if item["liveMenuItem"]["name"] == "Sparkling water"
    ]
    water["quantityRemaining"] = 0

    code, out, _ = fuelr("propose")

    # The line about the sparkling water says why the lunch has one drink, so
    # there is no line about the second drink that the user asked for.
    assert (code, out) == (
        0,
        f"{BEEF_AND_LEMONADE_ON_MONDAY}"
        "  Sparkling water is sold out, and no other drink that fuelr can propose "
        "to you fits the £1.55 left of your credit.\n"
        "  £1.55 of your credit is left, enough for Garlic bread (£1.00), which "
        "fuelr adds if you ask.\n",
    )


def test_going_back_to_the_original_lunch_with_a_change_starts_from_that_lunch(
    fuelr, fake_feedr, fake_openai
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {"left_out_items": ["Crunchy slaw", "Lemonade"]}
    fuelr("ask", "No slaw and no lemonade on Monday")
    fake_openai.reply_about_day = {
        "forget_earlier_changes": True,
        "number_of_drinks": 0,
    }

    code, out, _ = fuelr("ask", "Go back to the original lunch on Monday, no drink")

    # The original lunch has the slaw and the lemonade.
    assert (code, out) == (
        0,
        f"{BEEF_AND_SLAW_ON_MONDAY}"
        "  £1.80 of your credit is left, enough for Garlic bread (£1.00), which "
        "fuelr adds if you ask.\n",
    )


def test_lunch_after_all_brings_back_the_lunch_from_before_no_lunch(
    fuelr, fake_feedr, fake_openai
):
    beef = fake_feedr.menu_items()[1]
    beef["quantityRemaining"] = 0
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fuelr("propose")
    fake_openai.reply_about_day = {"no_lunch": True}
    fuelr("ask", "No lunch on Monday")
    beef["quantityRemaining"] = 120
    fake_openai.reply_about_day = {"no_lunch": False}

    code, out, _ = fuelr("ask", "Lunch on Monday after all")

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £11.95  Roast chicken with rice and greens", ONE_ITEM),
            ("  £1.75  Crunchy slaw", ONE_ITEM),
            (" £13.70  Total · £18.00 credit", TWO_ITEMS),
        ),
    )


# Monday's lunch after "no drink", for the menu of
# `add_sides_and_drinks_for_another_drink`, with the question that `ask` asks in
# a terminal.
BEEF_AND_SLAW_WITH_QUESTION_ON_MONDAY = (
    f"{BEEF_AND_SLAW_ON_MONDAY}"
    "  £1.80 of your credit is left. Add Garlic bread (£1.00) to Mon 14 Dec? [y/N] "
)


def test_ask_adds_the_suggested_side_when_the_user_answers_yes(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    type_into_terminal("y\n")

    code, out, _ = fuelr("ask", "No drink on Monday")

    # The user's answer and the line break after the answer are in the
    # terminal, not in the output.
    assert (code, out) == (
        0,
        f"{BEEF_AND_SLAW_WITH_QUESTION_ON_MONDAY}\n"
        f"{BEEF_WITH_SLAW_AND_GARLIC_BREAD_ON_MONDAY}",
    )
    # The garlic bread is saved as an item that the user asked for.
    ((*_, saved_overrides),) = saved_lunches(db_path)
    slaw_core_id, garlic_bread_core_id = (
        item["liveMenuItem"]["_id"]
        for item in fake_feedr.menu_items()
        if item["liveMenuItem"]["name"] in ("Crunchy slaw", "Garlic bread")
    )
    assert saved_overrides == overrides(
        included_items=[
            (BEEF_CORE_ID, BEEF, "main", 1),
            (slaw_core_id, "Crunchy slaw", "side", 1),
            (garlic_bread_core_id, "Garlic bread", "side", 1),
        ],
        number_of_drinks=0,
        picked_by_fuelr=[BEEF_CORE_ID, slaw_core_id],
    )


@pytest.mark.parametrize("answer", ["n\n", "\n", "maybe\n"])
def test_ask_adds_nothing_when_the_user_does_not_answer_yes(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal, answer
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    type_into_terminal(answer)

    code, out, _ = fuelr("ask", "No drink on Monday")

    assert (code, out) == (0, BEEF_AND_SLAW_WITH_QUESTION_ON_MONDAY)
    ((*_, picks, _),) = saved_lunches(db_path)
    assert picks == [(BEEF, 1), ("Crunchy slaw", 1)]


def test_ask_takes_no_answer_as_no(fuelr, fake_feedr, fake_openai, type_into_terminal):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    # The user presses Ctrl-D, which ends the input.
    type_into_terminal("")

    code, out, _ = fuelr("ask", "No drink on Monday")

    assert (code, out) == (0, f"{BEEF_AND_SLAW_WITH_QUESTION_ON_MONDAY}\n")


def test_ask_asks_nothing_when_the_lunch_leaves_no_credit_for_a_suggestion(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 2}
    # Reading the empty input would print a line break.
    type_into_terminal("")

    code, out, _ = fuelr("ask", "Another drink on Monday")

    assert (code, out) == (
        0,
        f"{BEEF_WITH_SLAW_AND_LEMONADE_ON_MONDAY}"
        "  Another drink was not added, because no other drink that fuelr can "
        "propose to you fits the £0.30 left of your credit.\n",
    )


def test_ask_says_why_a_suggested_side_that_sold_out_meanwhile_was_not_added(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    (garlic_bread,) = [
        item
        for item in fake_feedr.menu_items()
        if item["liveMenuItem"]["name"] == "Garlic bread"
    ]
    type_into_terminal(
        "y\n", on_answer=lambda: garlic_bread.update(quantityRemaining=0)
    )

    code, out, _ = fuelr("ask", "No drink on Monday")

    assert (code, out) == (
        0,
        f"{BEEF_AND_SLAW_WITH_QUESTION_ON_MONDAY}\n"
        f"{BEEF_AND_SLAW_ON_MONDAY}"
        "  Garlic bread was not added, because Garlic bread is sold out.\n",
    )


@pytest.mark.parametrize(
    ("answer", "lunch"),
    [
        (
            "y\n",
            f"\n{BEEF_WITH_SLAW_AND_GARLIC_BREAD_ON_MONDAY}",
        ),
        ("n\n", ""),
    ],
)
def test_ask_tells_the_user_to_approve_a_change_to_an_ordered_lunch_after_the_question(
    fuelr, fake_feedr, fake_openai, type_into_terminal, answer, lunch
):
    add_sides_and_drinks_for_another_drink(fake_feedr)
    fuelr("propose")
    fuelr("approve")
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    type_into_terminal(answer)

    code, out, _ = fuelr("ask", "No drink on Monday")

    assert (code, out) == (
        0,
        f"{BEEF_AND_SLAW_WITH_QUESTION_ON_MONDAY}{lunch}\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )


# What `ask` does with items that the user ordered on Feedr's website for a day
# whose lunch fuelr ordered.

LEMONADE = "Lemonade"
COKE = "Coke"
# The question that `ask` asks about the Coke of `order_beef_and_lemonade_and_coke`.
KEEP_COKE_ON_MONDAY = (
    "Your order on Feedr for Mon 14 Dec has Coke, which fuelr did not order. "
    "Keep it? [Y/n] "
)


def order_beef_and_lemonade_and_coke(fuelr, fake_feedr) -> dict:
    """Has fuelr order the beef and a lemonade for Monday, and then has the user
    order a Coke on Feedr's website.

    The beef costs £14.95, the lemonade £1.50, and the Coke £0.50, so the order
    leaves £1.05 of the credit. Returns the Coke as an ordered item in Feedr's
    own shape.
    """
    fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fuelr("propose")
    fuelr("approve")
    coke = fake_feedr.add_menu_item("drink", COKE, 50)
    return fake_feedr.order_on_website(coke)


def test_ask_asks_whether_to_keep_an_item_that_fuelr_did_not_order_first(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    order_beef_and_lemonade_and_coke(fuelr, fake_feedr)
    fake_openai.reply_about_day = {"number_of_drinks": 1}
    type_into_terminal("y\n")

    code, out, _ = fuelr("ask", "Only one drink on Monday")

    # The Coke that the user keeps is the one drink of the lunch, so the lunch no
    # longer has the lemonade.
    assert (code, out) == (
        0,
        KEEP_COKE_ON_MONDAY
        + "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £0.50  Coke (ordered on Feedr)", ONE_ITEM),
            (" £15.45  Total · £18.00 credit", TWO_ITEMS),
        )
        + "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )
    # The model is told which item of the lunch the user ordered on Feedr's
    # website. The model is asked once to find the day.
    assert len(fake_openai.sent("find day")) == 1
    (given,) = fake_openai.inputs("reply about day")
    keys = {item["name"]: item["key"] for item in given["menu"]}
    assert given["lunch"] == [
        {
            "item": keys[BEEF],
            "quantity": 1,
            "options": [],
            "ordered_on_feedr_website": False,
        },
        {
            "item": keys[LEMONADE],
            "quantity": 1,
            "options": [],
            "ordered_on_feedr_website": False,
        },
        {
            "item": keys[COKE],
            "quantity": 1,
            "options": [],
            "ordered_on_feedr_website": True,
        },
    ]


def test_ask_without_a_terminal_changes_nothing_for_a_day_with_an_item_to_ask_about(
    fuelr, fake_feedr, fake_openai, db_path
):
    order_beef_and_lemonade_and_coke(fuelr, fake_feedr)
    saved = saved_lunches(db_path)
    fake_openai.reply_about_day = {"number_of_drinks": 1}

    code, out, _ = fuelr("ask", "Only one drink on Monday")

    assert (code, out) == (
        0,
        "Mon 14 Dec\n"
        "  Your order on Feedr also has Coke, which fuelr did not order. "
        "`fuelr approve 14` asks whether to keep it.\n",
    )
    assert fake_openai.sent("reply about day") == []
    assert saved_lunches(db_path) == saved


@pytest.mark.parametrize(
    ("answer", "lunch"),
    [
        (
            "y\n",
            "Mon 14 Dec · Example Kitchen\n"
            + lunch_table(
                (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
                ("  £1.50  Lemonade", ONE_ITEM),
                ("  £0.50  Coke (ordered on Feedr)", ONE_ITEM),
                (" £16.95  Total · £18.00 credit", THREE_ITEMS),
            ),
        ),
        # The user does not keep the Coke, which the next `approve` cancels.
        # fuelr does not suggest the Coke for the credit that cancelling the
        # Coke gives back.
        (
            "n\n",
            f"{BEEF_AND_LEMONADE_ON_MONDAY}"
            "\n"
            "Your order on Feedr has not changed yet. "
            "Run `fuelr approve 14` to change it.\n",
        ),
    ],
)
def test_ask_answers_a_question_and_shows_the_lunch_with_the_user_s_answer(
    fuelr, fake_feedr, fake_openai, type_into_terminal, answer, lunch
):
    order_beef_and_lemonade_and_coke(fuelr, fake_feedr)
    fake_openai.reply_about_day = {"answer": "Monday has Lemonade and Coke."}
    type_into_terminal(answer)

    code, out, _ = fuelr("ask", "Which drinks are there on Monday?")

    assert (code, out) == (
        0,
        f"{KEEP_COKE_ON_MONDAY}Monday has Lemonade and Coke.\n\n{lunch}",
    )


def test_ask_cancels_an_item_that_the_user_keeps_when_the_user_leaves_the_item_out(
    fuelr, fake_feedr, fake_openai, type_into_terminal, db_path
):
    order_beef_and_lemonade_and_coke(fuelr, fake_feedr)
    type_into_terminal("y\n")
    fuelr("approve", "14")
    fake_openai.reply_about_day = {"left_out_items": [COKE]}

    code, out, _ = fuelr("ask", "Cancel the Coke on Monday")

    assert (code, out) == (
        0,
        f"{BEEF_AND_LEMONADE_ON_MONDAY}"
        "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )
    assert [status for _, status, _, _ in saved_lunches(db_path)] == ["proposed"]


def test_no_drink_also_cancels_a_drink_that_the_user_keeps(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    order_beef_and_lemonade_and_coke(fuelr, fake_feedr)
    fake_openai.reply_about_day = {"number_of_drinks": 0}
    type_into_terminal("y\n")

    code, out, _ = fuelr("ask", "No drink on Monday")

    assert (code, out) == (
        0,
        KEEP_COKE_ON_MONDAY + BEEF_ON_MONDAY + "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )


def test_another_coke_adds_one_coke_to_the_coke_that_the_user_keeps(
    fuelr, fake_feedr, fake_openai, type_into_terminal, db_path
):
    order_beef_and_lemonade_and_coke(fuelr, fake_feedr)
    fake_openai.reply_about_day = {"included_items": [{"item": COKE, "quantity": 2}]}
    type_into_terminal("y\n")

    code, out, _ = fuelr("ask", "Another Coke on Monday")

    # The model gives the number of Cokes that the lunch should have, and the
    # lunch has the Coke that the user keeps, so fuelr adds one Coke.
    assert (code, out) == (
        0,
        KEEP_COKE_ON_MONDAY
        + "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
            ("  £1.50  Lemonade", ONE_ITEM),
            ("  £0.50  Coke", ONE_ITEM),
            ("  £0.50  Coke (ordered on Feedr)", ONE_ITEM),
            (" £17.45  Total · £18.00 credit", FOUR_ITEMS),
        )
        + "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )


@pytest.mark.parametrize(
    ("answer", "lunch"),
    [
        # The original lunch is the lunch that fuelr ordered, so the order needs
        # no change.
        (
            "y\n",
            "Mon 14 Dec · Example Kitchen\n"
            + lunch_table(
                (" £14.95  Slow-cooked beef with mash", ONE_ITEM),
                ("  £1.50  Lemonade", ONE_ITEM),
                ("  £0.50  Coke (ordered on Feedr)", ONE_ITEM),
                (" £16.95  Total · £18.00 credit", THREE_ITEMS),
            ),
        ),
        # The original lunch does not have the Coke that the user does not keep,
        # and fuelr does not pick the Coke for the credit that cancelling the
        # Coke gives back.
        (
            "n\n",
            f"{BEEF_AND_LEMONADE_ON_MONDAY}"
            "\n"
            "Your order on Feedr has not changed yet. "
            "Run `fuelr approve 14` to change it.\n",
        ),
    ],
)
def test_going_back_to_the_original_lunch_keeps_the_user_s_answers(
    fuelr, fake_feedr, fake_openai, type_into_terminal, answer, lunch
):
    order_beef_and_lemonade_and_coke(fuelr, fake_feedr)
    fake_openai.reply_about_day = {"left_out_items": [LEMONADE]}
    type_into_terminal(answer)
    fuelr("ask", "No lemonade on Monday")
    fake_openai.reply_about_day = {"forget_earlier_changes": True}

    code, out, _ = fuelr("ask", "Go back to the original lunch on Monday")

    # Going back to the original lunch forgets the changes of the day, and not
    # the answer to the question whether to keep the Coke.
    assert (code, out) == (0, lunch)


def test_fuelr_adds_no_main_to_a_lunch_whose_main_the_user_keeps(
    fuelr, fake_feedr, fake_openai, type_into_terminal
):
    fuelr("propose")
    fuelr("approve")
    # The user orders the salad on Feedr's website, which uses the £3.05 of the
    # credit that the beef leaves.
    fake_feedr.order_on_website(fake_feedr.menu_items()[2])
    fake_openai.reply_about_day = {"left_out_items": [BEEF]}
    type_into_terminal("y\n")

    code, out, _ = fuelr("ask", "Not the beef on Monday")

    assert (code, out) == (
        0,
        "Your order on Feedr for Mon 14 Dec has Roast squash and lentil salad, "
        "which fuelr did not order. Keep it? [Y/n] Mon 14 Dec\n"
        "  £3.05  Roast squash and lentil salad (ordered on Feedr)\n"
        "  £3.05  of your £18.00 credit\n"
        f"{NUTRITION_FOR_ONE_ITEM}"
        "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )


# What `ask` does for a day on which the user ordered on Feedr's website, and
# fuelr did not place an order on that same day.


def test_ask_adds_no_main_to_a_lunch_ordered_on_feedr_s_website(
    fuelr, fake_feedr, fake_openai
):
    lemonade = fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fake_feedr.add_menu_item("drink", COKE, 50)
    # The user orders only a lemonade for Monday on Feedr's website.
    fake_feedr.order_on_website(lemonade)
    fuelr("propose")
    fake_openai.reply_about_day = {"included_items": [{"item": COKE, "quantity": 1}]}

    code, out, _ = fuelr("ask", "A Coke on Monday")

    # fuelr adds the Coke that the user asked for, and no main.
    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        + lunch_table(
            ("  £1.50  Lemonade (ordered on Feedr)", ONE_ITEM),
            ("  £0.50  Coke", ONE_ITEM),
            ("  £2.00  Total · £18.00 credit", TWO_ITEMS),
        )
        + "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )


def test_going_back_to_the_original_lunch_keeps_only_what_the_user_ordered(
    fuelr, fake_feedr, fake_openai, db_path
):
    fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 1}]
    }
    fuelr("ask", "A lemonade on Monday")
    fake_openai.reply_about_day = {"forget_earlier_changes": True}

    code, out, _ = fuelr("ask", "Go back to the original lunch on Monday")

    # The original lunch is the chicken that the user ordered. fuelr suggests
    # the lemonade for the credit that is left, and does not add the lemonade.
    # Feedr's order is the lunch, so `ask` does not tell the user to run
    # `approve`.
    assert (code, out) == (
        0,
        "Mon 14 Dec\n"
        " £11.95  Roast chicken with rice and greens (ordered on Feedr)\n"
        " £11.95  of your £18.00 credit\n"
        f"{NUTRITION_FOR_ONE_ITEM}"
        "  £6.05 of your credit is left, enough for Lemonade (£1.50), which fuelr "
        "adds if you ask.\n",
    )
    assert saved_lunches(db_path) == [("2026-12-14", "ordered", [], None)]


def test_propose_shows_the_change_asked_for_a_lunch_ordered_on_feedr_s_website(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": LEMONADE, "quantity": 1}]
    }
    fuelr("ask", "A lemonade on Monday")

    code, out, _ = fuelr("propose")

    # `approve` has not ordered the lemonade yet, so `propose` shows the lunch.
    assert (code, out) == (
        0,
        CHICKEN_FROM_FEEDR_AND_LEMONADE_ON_MONDAY,
    )


def test_a_missing_choice_leaves_the_other_figures_of_a_kept_item_in_place(
    fuelr, fake_feedr, fake_openai
):
    beef_with_option_groups(fake_feedr)
    fake_feedr.order_on_website(
        fake_feedr.menu_items()[1],
        option_choice_names=("Discontinued grain mix", "Peppercorn sauce"),
    )
    fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fuelr("propose")
    fake_openai.reply_about_day = {"number_of_drinks": 1}

    code, out, err = fuelr("ask", "Add a drink on Monday")

    assert (code, err) == (0, "")
    assert f"           {'Discontinued grain mix':<34}{NO_FIGURES}\n" in out
    assert f"           {'Peppercorn sauce':<34}{ONE_CHOICE}\n" in out
    assert f"  £1.50  {'Lemonade':<36}{ONE_ITEM}\n" in out
    assert f" £16.45  {'Total · £18.00 credit':<36}{NO_FIGURES}\n" in out
    assert "Nutrition unavailable for this lunch." in out


@pytest.mark.parametrize(
    ("chicken_still_on_menu", "lunch"),
    [
        (True, CHICKEN_FROM_FEEDR_AND_LEMONADE_ON_MONDAY),
        (
            False,
            "Mon 14 Dec · Example Kitchen\n"
            + lunch_table(
                (CHICKEN_ORDERED_ON_FEEDR, NO_FIGURES),
                ("  £1.50  Lemonade", ONE_ITEM),
                (" £13.45  Total · £18.00 credit", NO_FIGURES),
            )
            + "  Nutrition unavailable for this lunch.\n",
        ),
    ],
)
def test_ask_adds_a_drink_that_the_user_asks_for_to_a_lunch_ordered_on_the_website(
    fuelr, fake_feedr, fake_openai, chicken_still_on_menu, lunch
):
    fake_feedr.add_menu_item("drink", LEMONADE, 150)
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    fuelr("propose")
    if not chicken_still_on_menu:
        del fake_feedr.menu_items()[0]
    fake_openai.reply_about_day = {"number_of_drinks": 1}

    code, out, _ = fuelr("ask", "Add a drink on Monday")

    assert (code, out) == (
        0,
        lunch + "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )


def test_ask_swaps_the_main_of_a_lunch_ordered_on_feedr_s_website(
    fuelr, fake_feedr, fake_openai
):
    fake_feedr.order_on_website(fake_feedr.menu_items()[0])
    fuelr("propose")
    fake_openai.reply_about_day = {
        "included_items": [{"item": BEEF, "quantity": 1}],
        "left_out_items": [CHICKEN],
    }

    code, out, _ = fuelr("ask", "Swap my main for the beef on Monday")

    # The beef can use the credit of the chicken, because `approve` cancels the
    # chicken before `approve` orders the beef.
    assert (code, out) == (
        0,
        BEEF_ON_MONDAY + "\n"
        "Your order on Feedr has not changed yet. "
        "Run `fuelr approve 14` to change it.\n",
    )
    assert fuelr("approve", "14")[:2] == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        " £14.95  ordered and paid by your credit\n"
        "  fuelr cancelled Roast chicken with rice and greens.\n",
    )


# Standing changes to the user's profile.

PROTEIN_GOAL = {
    "nutrient": "protein_g",
    "aim": "target",
    "daily_amount": 150,
    "priority": 1,
}
CALORIE_GOAL = {
    "nutrient": "kcal",
    "aim": "minimize",
    "daily_amount": 2000,
    "priority": 2,
}
SHOW_PROFILE = {"asks_about_day": False, "show_profile": True}
AVOID_BEEF = {"asks_about_day": False, "foods_not_eaten": ["beef"]}


def saved_profiles(db_path: Path) -> dict:
    """The profiles that fuelr has saved, by Feedr user id."""
    with closing(sqlite3.connect(db_path)) as db:
        return {
            user_id: {
                "foods_not_eaten": json.loads(foods),
                "drinks_not_drunk": json.loads(drinks),
                "goals": json.loads(goals),
            }
            for user_id, foods, drinks, goals in db.execute(
                "SELECT user_id, foods_not_eaten, drinks_not_drunk, goals FROM users"
            )
        }


def test_ask_shows_an_empty_profile_without_a_lunch_day_or_a_user_row(
    fuelr, fake_feedr, fake_openai, db_path
):
    fake_feedr.user["upcomingCcMenus"] = []
    fake_openai.message_requests = SHOW_PROFILE

    code, out, err = fuelr("ask", "Show my profile")

    assert (code, out, err) == (
        0,
        "Your saved fuelr profile\n"
        "  Foods you avoid: none\n"
        "  Drinks you avoid: none\n"
        "  Goals: none\n",
        "",
    )
    assert saved_profiles(db_path) == {}
    assert fake_feedr.sent("Menu") == []
    (request,) = fake_openai.sent()
    schema = request["text"]["format"]["schema"]
    assert schema["properties"]["days"] == {
        "type": "array",
        "items": {"type": "string"},
        "maxItems": 0,
    }
    goal = schema["properties"]["goals"]["items"]
    assert goal["required"] == ["nutrient", "aim", "daily_amount", "priority"]
    assert goal["additionalProperties"] is False
    assert goal["properties"]["nutrient"]["enum"] == [
        "kcal",
        "protein_g",
        "carbs_g",
        "fat_g",
    ]
    assert goal["properties"]["aim"]["enum"] == ["minimize", "maximize", "target", None]


def test_ask_shows_the_profile_before_saving_exactly_what_the_user_agrees_to(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal
):
    fake_feedr.user["upcomingCcMenus"] = []
    goals = [
        CALORIE_GOAL,
        PROTEIN_GOAL,
        {"nutrient": "carbs_g", "aim": "maximize", "daily_amount": None, "priority": 2},
    ]
    profile = {
        "foods_not_eaten": ["pork", "mushrooms"],
        "drinks_not_drunk": ["orange juice"],
        "goals": goals,
    }
    fake_openai.message_requests = {"asks_about_day": False, **profile}

    def before_answer():
        assert saved_profiles(db_path) == {}

    type_into_terminal(" YeS \n", on_answer=before_answer)
    code, out, err = fuelr(
        "ask",
        "I don't eat pork or mushrooms or drink orange juice. I weigh 85 kg. "
        "Target 150 g of protein a day first, then minimize calories (2,000 kcal "
        "a day) and maximize carbs.",
    )

    description = (
        "  Foods you avoid: pork and mushrooms\n"
        "  Drinks you avoid: orange juice\n"
        "  Goals:\n"
        "    Priority 1: target 150 g of protein a day\n"
        "    Priority 2: minimize calories (2,000 kcal a day)\n"
        "    Priority 2: maximize carbs\n\n"
        "fuelr does not use your goals to pick lunches yet.\n"
    )
    assert (code, out, err) == (
        0,
        "Your fuelr profile after this change\n"
        + description
        + "Save this profile? [y/N] Profile saved.\n",
        "",
    )
    assert saved_profiles(db_path) == {str(fake_feedr.user["id"]): profile}
    fake_openai.message_requests = SHOW_PROFILE
    assert fuelr("ask", "What have you saved about me?") == (
        0,
        "Your saved fuelr profile\n" + description,
        "",
    )
    assert fake_feedr.sent("Menu") == []
    assert fake_feedr.orders() == []
    assert len(fake_openai.requests) == 2
    assert "profile" not in fake_openai.inputs("find day")[1]


@pytest.mark.parametrize("answer", ["n\n", "\n", "maybe\n", "", None])
def test_ask_saves_nothing_without_a_yes_in_a_terminal(
    fuelr, fake_openai, db_path, type_into_terminal, answer
):
    fake_openai.message_requests = {
        "asks_about_day": False,
        "foods_not_eaten": ["pork"],
    }
    if answer is not None:
        type_into_terminal(answer)

    code, out, err = fuelr("ask", "I don't eat pork")

    assert (code, err) == (0, "")
    assert ("Save this profile?" in out) == (answer is not None)
    assert out.endswith("Profile not saved.\n")
    assert saved_profiles(db_path) == {}


def test_ask_changes_only_the_named_foods_drinks_and_goals(
    fuelr, fake_openai, db_path, type_into_terminal
):
    fake_openai.message_requests = {
        "asks_about_day": False,
        "foods_not_eaten": ["pork", "mushrooms"],
        "drinks_not_drunk": ["coffee", "orange juice"],
        "goals": [PROTEIN_GOAL, CALORIE_GOAL],
    }
    type_into_terminal("y\ny\ny\n")
    fuelr(
        "ask",
        "No pork, mushrooms, coffee, or orange juice. "
        "Target 150 g protein first, then minimize kcal at 2000 a day.",
    )
    new_goal = PROTEIN_GOAL | {"daily_amount": 165}
    fake_openai.message_requests = {
        "asks_about_day": False,
        "foods_eaten_again": ["Pork"],
        "foods_not_eaten": ["Mushrooms", " olives ", "olives"],
        "drinks_drunk_again": ["Coffee"],
        "goals": [new_goal],
    }

    code, out, _ = fuelr(
        "ask",
        "I eat pork and drink coffee again. "
        "No mushrooms or olives. Make my protein target 165 g a day.",
    )

    assert code == 0
    assert "Foods you avoid: mushrooms and olives" in out
    assert "Drinks you avoid: orange juice" in out
    (saved,) = saved_profiles(db_path).values()
    assert saved == {
        "foods_not_eaten": ["mushrooms", "olives"],
        "drinks_not_drunk": ["orange juice"],
        "goals": [new_goal, CALORIE_GOAL],
    }
    fake_openai.message_requests = {
        "asks_about_day": False,
        "goals_to_remove": ["kcal"],
    }
    fuelr("ask", "Remove my calorie goal")
    (saved,) = saved_profiles(db_path).values()
    assert saved["goals"] == [new_goal]
    fake_openai.message_requests = {
        "asks_about_day": False,
        "foods_not_eaten": ["Olives"],
    }
    _, out, _ = fuelr("ask", "I don't eat olives")
    assert "Your saved fuelr profile" in out
    assert "Save this profile?" not in out


def test_ask_keeps_the_other_parts_of_a_goal_when_one_part_changes(
    fuelr, fake_openai, db_path, type_into_terminal
):
    type_into_terminal("y\ny\ny\n")
    fake_openai.message_requests = {
        "asks_about_day": False,
        "goals": [PROTEIN_GOAL | {"priority": None}, CALORIE_GOAL],
    }
    fuelr("ask", "Target 150 g protein, then minimize calories (2,000 kcal a day).")
    fake_openai.message_requests["goals"] = [
        CALORIE_GOAL | {"aim": None, "daily_amount": 2200, "priority": None}
    ]
    fuelr("ask", "Change my daily calorie amount to 2,200.")
    (saved,) = saved_profiles(db_path).values()
    assert saved["goals"] == [PROTEIN_GOAL, CALORIE_GOAL | {"daily_amount": 2200}]

    fake_openai.message_requests["goals"] = [
        CALORIE_GOAL | {"aim": None, "daily_amount": None, "priority": 1}
    ]
    fuelr("ask", "Make calories my first priority too.")
    (saved,) = saved_profiles(db_path).values()
    assert saved["goals"] == [
        PROTEIN_GOAL,
        CALORIE_GOAL | {"daily_amount": 2200, "priority": 1},
    ]


def test_declining_a_standing_change_keeps_the_change_to_one_lunch(
    fuelr, fake_openai, db_path, type_into_terminal
):
    fuelr("propose")
    fake_openai.message_requests = {"goals": [PROTEIN_GOAL]}
    fake_openai.reply_about_day = {
        "included_items": [{"item": CHICKEN, "quantity": 1}],
        "left_out_items": [BEEF],
    }
    type_into_terminal("n\n")

    code, out, _ = fuelr(
        "ask", "Swap the beef for chicken on Monday. I aim for 150 g of protein a day."
    )

    assert code == 0
    assert out.startswith(CHICKEN_ON_MONDAY + "\nYour fuelr profile after this change")
    assert out.endswith("Profile not saved.\n")
    assert saved_profiles(db_path) == {}
    assert saved_lunches(db_path)[0][2] == [(CHICKEN, 1)]


def test_ask_offers_a_standing_change_even_when_the_lunch_day_is_unclear(
    fuelr, fake_openai, db_path, type_into_terminal
):
    fuelr("propose")
    before = saved_lunches(db_path)
    fake_openai.days_named = []
    fake_openai.message_requests = {"foods_not_eaten": ["pork"]}
    type_into_terminal("y\n")

    code, out, _ = fuelr("ask", "Swap the main. Also, I don't eat pork.")

    assert code == 0
    assert out.startswith("Which day do you mean?")
    assert out.endswith("Profile saved.\n")
    (saved,) = saved_profiles(db_path).values()
    assert saved["foods_not_eaten"] == ["pork"]
    assert saved_lunches(db_path) == before


def test_ask_keeps_the_standing_change_through_the_question_about_a_website_order(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal
):
    order_beef_and_lemonade_and_coke(fuelr, fake_feedr)
    fake_openai.message_requests = {"drinks_not_drunk": ["coffee"]}
    fake_openai.reply_about_day = {"answer": "There is lemonade or Coke."}
    type_into_terminal("y\ny\n")

    code, out, _ = fuelr(
        "ask", "Which drinks are there on Monday? I don't drink coffee."
    )

    assert code == 0
    assert out.startswith(KEEP_COKE_ON_MONDAY + "There is lemonade or Coke.")
    assert out.count("Save this profile?") == 1
    assert len(fake_openai.sent("find day")) == 1
    (saved,) = saved_profiles(db_path).values()
    assert saved["drinks_not_drunk"] == ["coffee"]


def test_only_the_saved_profile_goes_with_the_menu_and_the_options(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal
):
    beef_with_option_groups(fake_feedr)
    fuelr("propose")
    before = saved_lunches(db_path)
    fake_feedr.requests.clear()
    profile = {
        "foods_not_eaten": ["pork"],
        "drinks_not_drunk": ["coffee"],
        "goals": [PROTEIN_GOAL],
    }
    fake_openai.message_requests = {"asks_about_day": False, **profile}
    type_into_terminal("y\nn\n")
    fuelr("ask", "No pork or coffee. My target is 150 g of protein a day.")
    # The new foods and drinks apply to Monday's proposal. The beef still fits.
    assert len(fake_feedr.sent("Menu")) == 1
    assert saved_lunches(db_path) == before

    fake_feedr.user["allergens"]["sesame"] = True
    fake_openai.message_requests = {"foods_not_eaten": ["mushrooms"]}
    fake_openai.items_to_open = [BEEF]
    fake_openai.reply_about_day = {"answer": "The beef comes with steamed rice."}
    code, out, _ = fuelr(
        "ask", "What comes with the beef on Monday? I don't eat mushrooms."
    )

    assert code == 0
    assert "Foods you avoid: pork and mushrooms" in out
    first, second = fake_openai.inputs("reply about day")
    assert first["profile"] == second["profile"] == profile
    assert all("profile" not in request for request in fake_openai.inputs("find day"))
    assert saved_profiles(db_path) == {str(fake_feedr.user["id"]): profile}


def test_saving_a_food_to_avoid_checks_both_days_and_shows_only_the_changed_lunch(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")
    fake_openai.days_named = ["Tuesday 15 December 2026"]
    fake_openai.reply_about_day = {
        "included_items": [{"item": SALAD, "quantity": 1}],
        "left_out_items": [BEEF],
    }
    fuelr("ask", "Swap the beef for the salad on Tuesday")
    _, tuesday = saved_lunches(db_path)
    assert tuesday[2] == [(SALAD, 1)]
    fake_feedr.requests.clear()
    fake_openai.message_requests = AVOID_BEEF
    fake_openai.excluded_names = {BEEF}
    type_into_terminal("y\n")

    code, out, err = fuelr("ask", "I don't eat beef")

    assert (code, out, err) == (
        0,
        "Your fuelr profile after this change\n"
        "  Foods you avoid: beef\n"
        "  Drinks you avoid: none\n"
        "  Goals: none\n"
        "Save this profile? [y/N] Profile saved.\n\n" + CHICKEN_ON_MONDAY,
        "",
    )
    assert {
        json.loads(request.content)["variables"]["date"]
        for request in fake_feedr.sent("Menu")
    } == {MONDAY, TUESDAY}
    assert saved_lunches(db_path) == [
        ("2026-12-14", "proposed", [(CHICKEN, 1)], None),
        tuesday,
    ]


def test_saving_a_food_to_avoid_leaves_orders_by_fuelr_and_the_user_alone(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fuelr("propose")
    assert fuelr("approve", "14")[0] == 0
    # Tuesday still has a proposal on the Mac. Only Feedr knows about the order.
    fake_feedr.order_on_website(fake_feedr.menu_items(TUESDAY)[1], day=TUESDAY)
    before = saved_lunches(db_path)
    assert [status for _, status, _, _ in before] == ["ordered", "proposed"]
    fake_feedr.requests.clear()
    fake_openai.message_requests = AVOID_BEEF
    fake_openai.excluded_names = {BEEF}
    type_into_terminal("y\n")

    code, out, _ = fuelr("ask", "I don't eat beef")

    assert code == 0
    assert out.endswith("Profile saved.\n")
    assert saved_lunches(db_path) == before
    assert fake_feedr.sent("Menu") == []
    assert fake_feedr.sent("CancelOrderItem") == []
    assert fake_feedr.sent("PlaceOrder") == []


def test_a_failed_check_of_the_second_menu_leaves_the_profile_and_both_lunches_alone(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    # The curry gives Tuesday an item that Monday's check does not cover.
    fake_feedr.add_menu_item("main", "Bean curry", 1050, day=TUESDAY)
    fake_openai.message_requests = {
        "asks_about_day": False,
        "foods_not_eaten": ["pork"],
    }
    type_into_terminal("y\ny\n")
    fuelr("ask", "I don't eat pork")
    fuelr("propose")
    before = saved_lunches(db_path)
    assert [picks for _, _, picks, _ in before] == [[(BEEF, 1)], [(BEEF, 1)]]
    fake_openai.message_requests = AVOID_BEEF
    fake_openai.excluded_names = {BEEF}
    # OpenAI reads the message and rules out Monday's beef, then fails on Tuesday.
    fake_openai.responses = [None, None, (503, {})]

    code, out, err = fuelr("ask", "I don't eat beef either")

    assert code == 1
    assert out.endswith("Save this profile? [y/N] ")
    assert err == "OpenAI returned an error: HTTP 503\n"
    (saved,) = saved_profiles(db_path).values()
    assert saved["foods_not_eaten"] == ["pork"]
    assert saved_lunches(db_path) == before


def test_ask_leaves_allergies_intolerances_and_dietary_preferences_to_feedr(
    fuelr, fake_openai, db_path, type_into_terminal
):
    # Even if the model also suggests saving peanuts, the allergy belongs in
    # Feedr. There must be no question to which a yes would save it.
    fake_openai.message_requests = {
        "asks_about_day": False,
        "use_feedr_profile": True,
        "foods_not_eaten": ["peanuts"],
    }
    type_into_terminal("y\n")

    assert fuelr("ask", "I'm allergic to peanuts") == (
        0,
        "Set allergies, intolerances, and dietary preferences in your Feedr profile. "
        "Ask separately about foods or drinks you avoid.\n",
        "",
    )
    assert saved_profiles(db_path) == {}


def test_ask_does_not_turn_an_unsupported_limit_into_a_goal(
    fuelr, fake_openai, db_path, type_into_terminal
):
    fake_openai.message_requests = {"asks_about_day": False}
    type_into_terminal("y\n")

    code, out, _ = fuelr("ask", "Never go above 700 kcal")

    assert code == 0
    assert "fuelr does not support hard limits." in out
    assert saved_profiles(db_path) == {}


@pytest.mark.parametrize(
    "requests",
    [
        {"days": ["day_2"]},
        {"show_full_menu": "yes"},
        {"show_full_menu": True, "asks_about_day": False},
        {"show_profile": "yes"},
        {"foods_not_eaten": "pork"},
        {"drinks_not_drunk": [" "]},
        {"foods_not_eaten": ["pork\nSave this profile?"]},
        {"goals": [PROTEIN_GOAL | {"daily_amount": None}]},
        {"goals": [PROTEIN_GOAL, PROTEIN_GOAL]},
        {"goals": [PROTEIN_GOAL | {"weight": 85}]},
        {"goals_to_remove": ["fibre"]},
        {"goals": [PROTEIN_GOAL], "goals_to_remove": ["protein_g"]},
    ],
)
def test_ask_rejects_an_unreadable_standing_change_before_changing_a_lunch(
    fuelr, fake_openai, db_path, type_into_terminal, requests
):
    fuelr("propose")
    before = saved_lunches(db_path)
    fake_openai.message_requests = requests
    fake_openai.reply_about_day = {"no_lunch": True}
    type_into_terminal("y\n")

    assert fuelr("ask", "No lunch on Monday. I aim for 150 g protein a day.") == (
        1,
        "",
        "fuelr could not read the response sent by OpenAI.\n",
    )
    assert saved_profiles(db_path) == {}
    assert saved_lunches(db_path) == before
    assert fake_openai.sent("reply about day") == []


def test_a_yes_cannot_undo_a_profile_change_in_another_terminal(
    fuelr, fake_feedr, fake_openai, db_path, type_into_terminal
):
    fake_openai.message_requests = {"asks_about_day": False, "goals": [PROTEIN_GOAL]}

    def change_profile_in_another_terminal():
        with closing(sqlite3.connect(db_path)) as db, db:
            db.execute(
                "INSERT INTO users (user_id, foods_not_eaten, drinks_not_drunk, goals)"
                " VALUES (?, ?, '[]', '[]')",
                (str(fake_feedr.user["id"]), json.dumps(["pork"])),
            )

    type_into_terminal("y\n", on_answer=change_profile_in_another_terminal)
    code, _, err = fuelr("ask", "I aim for 150 g protein a day.")

    assert code == 1
    assert "Your profile changed while you were deciding." in err
    (saved,) = saved_profiles(db_path).values()
    assert saved["foods_not_eaten"] == ["pork"]
    assert saved["goals"] == []
