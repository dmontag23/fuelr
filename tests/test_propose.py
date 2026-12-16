"""`fuelr propose`, run end to end against fake Cognito, Feedr, and Keychain
dependencies.
"""

import copy
import json
import sqlite3
import sys
from collections.abc import Callable
from pathlib import Path

import keyring.errors
import pytest

from fuelr import cli, feedr

# The lunch day in the fixtures, and the day after it, as Feedr names the days.
MONDAY = "2026-12-14T00:00:00.000Z"
TUESDAY = "2026-12-15T00:00:00.000Z"
SAVED_TOKEN = ("fuelr", "feedr-refresh-token")
OPENAI_API_KEY = ("fuelr", "openai-api-key")

# What `propose` prints for the lunch day in the fixtures. The beef is the most
# expensive of the three mains, and the credit of £18.00 covers the beef. A test
# reads the output through pytest, which is not a terminal, so the output has
# no styles.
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
SALAD_ON_MONDAY = (
    "Mon 14 Dec · Example Kitchen\n"
    "  £8.95  Roast squash and lentil salad\n"
    "  £8.95  of your £18.00 credit\n"
)
# The ids that the fixtures give to the beef, to the option group "Served
# with", and to the first two choices of the option group.
BEEF_CORE_ID = "64c0ffee0000000000000102"
SERVED_WITH_ID = "64c0ffee0000000000000301"
STEAMED_RICE_ID = "64c0ffee0000000000000401"
ROAST_VEGETABLES_ID = "64c0ffee0000000000000402"
NOTHING_TO_PROPOSE = (
    "There is nothing to propose. No lunch day is open for ordering, "
    "or every open lunch day already has an order.\n"
)


@pytest.fixture
def propose(
    capsys, fake_feedr, keychain, db_path
) -> Callable[[], tuple[int, str, str]]:
    """Runs `fuelr propose` for a user who has signed in, with the OpenAI API key
    that the operator configured.

    Returns (exit code, stdout, stderr).
    """
    keychain[SAVED_TOKEN] = "refresh-token-1"
    keychain[OPENAI_API_KEY] = "sk-made-up-key"

    def run() -> tuple[int, str, str]:
        code = cli.main(["propose"])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return run


def lunch_proposals(db_path: Path) -> list[tuple]:
    """The saved lunch proposals, with the picks read from JSON."""
    db = sqlite3.connect(db_path)
    try:
        return [
            (user_id, date, feedr_date, status, credit_pence, json.loads(picks))
            for user_id, date, feedr_date, status, credit_pence, picks in db.execute(
                "SELECT user_id, date, feedr_date, status, credit_pence, picks"
                " FROM lunch_proposals ORDER BY date"
            )
        ]
    finally:
        db.close()


def ordered_by_user(db_path: Path) -> list[bool]:
    """Whether the user ordered on the day of each saved lunch proposal on
    Feedr's website, and fuelr did not place an order on that same day.
    """
    db = sqlite3.connect(db_path)
    try:
        return [
            bool(value)
            for (value,) in db.execute(
                "SELECT ordered_by_user FROM lunch_proposals ORDER BY date"
            )
        ]
    finally:
        db.close()


def side_judgements(db_path: Path) -> list[tuple[str, bool]]:
    """The saved judgements of sides, in the order that they were saved."""
    db = sqlite3.connect(db_path)
    try:
        return [
            (name, bool(is_eaten_on_its_own))
            for name, is_eaten_on_its_own in db.execute(
                "SELECT name, is_eaten_on_its_own FROM items ORDER BY rowid"
            )
        ]
    finally:
        db.close()


def chicken(fake_feedr) -> dict:
    return fake_feedr.menu_items()[0]


def beef(fake_feedr) -> dict:
    return fake_feedr.menu_items()[1]


def salad(fake_feedr) -> dict:
    return fake_feedr.menu_items()[2]


def give_every_choice_an_allergen(option_group: dict, allergen: str) -> None:
    """Makes every choice of an option group list one allergen."""
    for choice in option_group["items"]:
        choice["item"]["allergens"] = [allergen]


def test_propose_picks_the_main_that_uses_the_most_credit(propose, db_path):
    code, out, err = propose()

    assert (code, out, err) == (0, BEEF_ON_MONDAY, "")
    assert lunch_proposals(db_path) == [
        (
            "10001",
            "2026-12-14",
            MONDAY,
            "proposed",
            1800,
            [
                {
                    "core_id": "64c0ffee0000000000000102",
                    "name": "Slow-cooked beef with mash",
                    "vendor_name": "Example Kitchen",
                    "category": "main",
                    "price_pence": 1495,
                    "option_choices": [],
                    "quantity": 1,
                }
            ],
        )
    ]


def test_propose_sends_the_requests_feedr_expects(propose, fake_feedr):
    propose()

    assert fake_feedr.sent("InitiateAuth") == []
    (renewal,) = fake_feedr.sent("GetTokensFromRefreshToken")
    assert json.loads(renewal.content)["RefreshToken"] == "refresh-token-1"

    (lunch_days,) = fake_feedr.sent("LunchDays")
    assert lunch_days.headers["Cookie"] == (
        "cognitoIdTokenProd=id-token-renewed; "
        "cognitoAccessTokenProd=access-token-renewed"
    )
    query = json.loads(lunch_days.content)["query"]
    assert "allergens { celery cereals crustaceans eggs fish lupin milk" in query
    assert "dietaryPreferences { vegan vegetarian halal kosher refinedSugar }" in query
    assert "upcomingCcMenus { date lunch { menuIsPublished" in query

    # `propose` reads the menu of a day in one request.
    (menu,) = fake_feedr.sent("Menu")
    assert [
        json.loads(request.content)["operationName"]
        for request in fake_feedr.requests
        if str(request.url) == feedr.GRAPHQL_URL
    ] == ["LunchDays", "Menu"]
    assert json.loads(menu.content)["variables"] == {
        "meal": "lunch",
        "date": MONDAY,
        "filters": {
            "menuItemType": ["main", "side", "drink"],
            "dietaries": [],
            "allergens": [],
        },
    }
    query = " ".join(json.loads(menu.content)["query"].split())
    assert "ccMenu(input: {meal: $meal, date: $date})" in query
    assert "timeslots { startTime ordersAreOpen vendorMenus(input: {})" in query
    assert "vendor { id companyName currency }" in query
    assert (
        "menuItems(limit: 200, filters: $filters) "
        "{ items { submenuId vendorLocationId quantityRemaining"
    ) in query
    assert "liveVariation { _id priceCustomerFacing }" in query
    # The menu request also reads the items that the user has ordered for the
    # day, with the argument that Feedr's web app sends.
    assert (
        "orderedItems(input: {acrossAllLocations: true}) "
        "{ items { id name qty amountSubsidised canCancel options { items { name } } "
        "liveMenuItem { coreLiveItem { _id } } } }"
    ) in query
    assert (
        "liveMenuItem { _id name shortDescription isActive dietaries allergens "
        "options { minQty } variations { type varType } }"
    ) in query

    # No main in the fixtures needs an option choice.
    assert fake_feedr.sent("OptionGroups") == []

    assert all(
        r.headers["User-Agent"].startswith("fuelr/") for r in fake_feedr.requests
    )


@pytest.mark.parametrize(
    "variations",
    [
        # The variation with the `varType` "gm" has no `type`.
        [{"type": None, "varType": "gm"}, {"type": "drink", "varType": "cc"}],
        [
            {"type": "drink", "varType": "cc"},
            {"type": None, "varType": "gm"},
            {"type": "drink", "varType": "cc"},
        ],
        [{"type": "drink", "varType": "cc"}],
    ],
    ids=["gm first", "two cc variations", "no gm variation"],
)
def test_propose_reads_the_category_of_an_item_from_the_items_cc_variations(
    propose, fake_feedr, db_path, variations
):
    lemonade = fake_feedr.add_menu_item("drink", "Lemonade", 150)
    lemonade["liveMenuItem"]["variations"] = variations

    code, out, _ = propose()

    assert (code, out) == (
        0,
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.50  Lemonade\n"
        " £16.45  of your £18.00 credit\n",
    )
    ((*_, picks),) = lunch_proposals(db_path)
    assert [(pick["name"], pick["category"]) for pick in picks] == [
        ("Slow-cooked beef with mash", "main"),
        ("Lemonade", "drink"),
    ]


def test_propose_makes_a_lunch_proposal_for_each_open_lunch_day(
    propose, fake_feedr, db_path
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fake_feedr.meal_service(TUESDAY)["availableSubsidy"] = 9.5

    code, out, _ = propose()

    assert code == 0
    assert out == (
        BEEF_ON_MONDAY + "\n"
        "Tue 15 Dec · Example Kitchen\n"
        "  £8.95  Roast squash and lentil salad\n"
        "  £8.95  of your £9.50 credit\n"
    )
    assert [
        (date, feedr_date, status, credit)
        for _, date, feedr_date, status, credit, _ in lunch_proposals(db_path)
    ] == [
        ("2026-12-14", MONDAY, "proposed", 1800),
        ("2026-12-15", TUESDAY, "proposed", 950),
    ]


def test_propose_styles_its_output_for_a_terminal(propose, fake_feedr, monkeypatch):
    # The credit of the second lunch day covers no main, so the output has one
    # lunch proposal and one day with no lunch.
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fake_feedr.meal_service(TUESDAY)["availableSubsidy"] = 1.55
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True)
    monkeypatch.delenv("NO_COLOR", raising=False)

    code, out, _ = propose()

    bold, bold_green, green = "\x1b[1m", "\x1b[1;32m", "\x1b[32m"
    yellow, cyan, end = "\x1b[33m", "\x1b[36m", "\x1b[0m"
    assert code == 0
    assert out == (
        f"{bold}Mon 14 Dec{end} · {cyan}Example Kitchen{end}\n"
        " £14.95  Slow-cooked beef with mash\n"
        f"{bold_green} £14.95{end}  {green}of your £18.00 credit{end}\n"
        "\n"
        f"{bold}Tue 15 Dec{end}\n"
        f"  {yellow}No lunch proposed, "
        f"because every main costs more than your credit of £1.55.{end}\n"
    )


def test_propose_prints_plain_text_in_a_terminal_for_a_user_who_set_no_color(
    propose, monkeypatch
):
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True)
    monkeypatch.setenv("NO_COLOR", "1")

    code, out, _ = propose()

    assert (code, out) == (0, BEEF_ON_MONDAY)


def test_a_main_with_one_of_the_users_allergens_is_left_out(propose, fake_feedr):
    fake_feedr.user["allergens"]["mustard"] = True

    code, out, _ = propose()

    assert (code, out) == (0, CHICKEN_ON_MONDAY)


def test_a_main_with_no_allergen_data_is_left_out_for_a_user_with_allergens(
    propose, fake_feedr
):
    fake_feedr.user["allergens"]["fish"] = True
    beef(fake_feedr)["liveMenuItem"]["allergens"] = []

    code, out, _ = propose()

    assert (code, out) == (0, CHICKEN_ON_MONDAY)


def test_a_main_with_an_unknown_allergen_name_is_left_out_for_a_user_with_allergens(
    propose, fake_feedr
):
    fake_feedr.user["allergens"]["fish"] = True
    beef(fake_feedr)["liveMenuItem"]["allergens"] = ["gluten"]

    code, out, _ = propose()

    assert (code, out) == (0, CHICKEN_ON_MONDAY)


def test_a_main_with_no_allergen_data_can_be_proposed_to_a_user_without_allergens(
    propose, fake_feedr
):
    beef(fake_feedr)["liveMenuItem"]["allergens"] = []

    code, out, _ = propose()

    assert (code, out) == (0, BEEF_ON_MONDAY)


def test_a_main_without_the_label_of_a_dietary_preference_is_left_out(
    propose, fake_feedr
):
    fake_feedr.user["dietaryPreferences"]["vegetarian"] = True

    code, out, _ = propose()

    assert (code, out) == (0, SALAD_ON_MONDAY)


def test_the_refined_sugar_preference_needs_the_label_no_refined_sugar(
    propose, fake_feedr
):
    fake_feedr.user["dietaryPreferences"]["refinedSugar"] = True
    chicken(fake_feedr)["liveMenuItem"]["dietaries"].append("noRefinedSugar")

    code, out, _ = propose()

    assert (code, out) == (0, CHICKEN_ON_MONDAY)


def test_a_main_needs_the_label_of_every_dietary_preference_of_the_user(
    propose, fake_feedr
):
    # The chicken and the beef are halal and not vegetarian. The salad is
    # vegetarian and not halal.
    fake_feedr.user["dietaryPreferences"]["halal"] = True
    fake_feedr.user["dietaryPreferences"]["vegetarian"] = True

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because the menu has no Vegetarian and Halal mains.\n"
    )


def test_a_main_with_no_dietary_labels_can_be_proposed_to_a_user_without_preferences(
    propose, fake_feedr
):
    beef(fake_feedr)["liveMenuItem"]["dietaries"] = []

    code, out, _ = propose()

    assert (code, out) == (0, BEEF_ON_MONDAY)


def test_propose_makes_the_option_choice_that_a_main_needs(
    propose, fake_feedr, db_path
):
    fake_feedr.add_option_groups(beef(fake_feedr))

    code, out, err = propose()

    # "Served with" needs one choice, and "Steamed rice" is the choice that
    # Feedr lists first. "Add a sauce" can be left empty.
    assert (code, err) == (0, "")
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "           Served with: Steamed rice\n"
        " £14.95  of your £18.00 credit\n"
    )
    ((*_, picks),) = lunch_proposals(db_path)
    assert picks == [
        {
            "core_id": "64c0ffee0000000000000102",
            "name": "Slow-cooked beef with mash",
            "vendor_name": "Example Kitchen",
            "category": "main",
            "price_pence": 1495,
            "option_choices": [
                {
                    "group_id": SERVED_WITH_ID,
                    "choice_id": STEAMED_RICE_ID,
                    "group_name": "Served with",
                    "name": "Steamed rice",
                    "price_pence": 0,
                }
            ],
            "quantity": 1,
        }
    ]


def test_propose_asks_feedr_for_the_option_groups_of_a_main_as_feedr_expects(
    propose, fake_feedr
):
    fake_feedr.add_option_groups(beef(fake_feedr))

    propose()

    (option_groups,) = fake_feedr.sent("OptionGroups")
    sent = json.loads(option_groups.content)
    assert sent["variables"] == {"vendorId": "2001", "itemId": BEEF_CORE_ID}
    assert (
        "vendor(id: $vendorId) { liveMenuItem(id: $itemId) { options "
        "{ _id name minQty maxQty items { _id price "
        "item { name dietaries allergens } } } } }"
    ) in " ".join(sent["query"].split())


def test_propose_asks_for_the_option_groups_only_of_a_main_that_propose_tries(
    propose, fake_feedr
):
    # The beef costs the most, so `propose` tries the beef first, and the beef
    # can be proposed. `propose` therefore never tries the chicken.
    fake_feedr.add_option_groups(beef(fake_feedr))
    fake_feedr.add_option_groups(chicken(fake_feedr))

    propose()

    (option_groups,) = fake_feedr.sent("OptionGroups")
    assert json.loads(option_groups.content)["variables"]["itemId"] == BEEF_CORE_ID


def test_an_option_choice_with_a_price_adds_to_the_price_of_the_lunch(
    propose, fake_feedr, db_path
):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    # "Roast vegetables" costs £0.75, and is now the choice that Feedr lists
    # first.
    del served_with["items"][0]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £0.75    Served with: Roast vegetables\n"
        " £15.70  of your £18.00 credit\n"
    )
    ((*_, picks),) = lunch_proposals(db_path)
    assert [pick["price_pence"] for pick in picks] == [1495]
    assert [
        (option_choice["choice_id"], option_choice["price_pence"])
        for option_choice in picks[0]["option_choices"]
    ] == [(ROAST_VEGETABLES_ID, 75)]


@pytest.mark.parametrize(
    ("allergens", "dietary_labels"),
    [
        # The choice lists sesame, which is one of the user's allergens.
        (["sesame"], ["halal"]),
        # The vendor entered no allergens for the choice.
        ([], ["halal"]),
        # The choice lists an allergen under a name that fuelr does not know.
        (["sesame seeds"], ["halal"]),
        # The choice does not have the label of the user's dietary preference.
        (["none"], ["vegan"]),
    ],
)
def test_an_option_choice_that_cannot_be_proposed_to_the_user_is_skipped(
    propose, fake_feedr, allergens, dietary_labels
):
    fake_feedr.user["allergens"]["sesame"] = True
    fake_feedr.user["dietaryPreferences"]["halal"] = True
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    steamed_rice = served_with["items"][0]["item"]
    steamed_rice["allergens"] = allergens
    steamed_rice["dietaries"] = dietary_labels

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £0.75    Served with: Roast vegetables\n"
        " £15.70  of your £18.00 credit\n"
    )


def test_an_option_choice_with_no_allergen_data_fits_a_user_without_allergens(
    propose, fake_feedr
):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    served_with["items"][0]["item"]["allergens"] = []

    code, out, _ = propose()

    assert code == 0
    assert "           Served with: Steamed rice\n" in out


def test_propose_takes_as_many_choices_as_an_option_group_needs(propose, fake_feedr):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    served_with["minQty"] = 2

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "           Served with: Steamed rice\n"
        "  £0.75    Served with: Roast vegetables\n"
        " £15.70  of your £18.00 credit\n"
    )


def test_a_main_is_left_out_when_no_choice_of_a_required_option_fits_the_user(
    propose, fake_feedr
):
    fake_feedr.user["allergens"]["sesame"] = True
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    give_every_choice_an_allergen(served_with, "sesame")

    code, out, _ = propose()

    assert (code, out) == (0, CHICKEN_ON_MONDAY)


def test_a_main_is_left_out_when_a_required_option_has_too_few_choices(
    propose, fake_feedr
):
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    served_with["minQty"] = 4

    code, out, _ = propose()

    assert (code, out) == (0, CHICKEN_ON_MONDAY)


def test_a_main_is_left_out_when_an_option_choice_takes_the_price_above_the_credit(
    propose, fake_feedr
):
    fake_feedr.meal_service()["availableSubsidy"] = 15.5
    served_with, _ = fake_feedr.add_option_groups(beef(fake_feedr))
    # The beef costs £14.95, and with "Roast vegetables" £15.70.
    del served_with["items"][0]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £11.95  Roast chicken with rice and greens\n"
        " £11.95  of your £15.50 credit\n"
    )


def test_option_groups_that_fuelr_cannot_read_are_reported(
    propose, fake_feedr, db_path
):
    fake_feedr.add_option_groups(beef(fake_feedr))
    fake_feedr.option_groups[BEEF_CORE_ID] = (200, {"data": {"vendor": None}})

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by Feedr.\n"
    assert lunch_proposals(db_path) == []


def test_a_main_that_costs_more_than_the_credit_is_left_out(propose, fake_feedr):
    fake_feedr.meal_service()["availableSubsidy"] = 11.95

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £11.95  Roast chicken with rice and greens\n"
        " £11.95  of your £11.95 credit\n"
    )


def test_a_main_that_is_sold_out_or_not_active_is_left_out(propose, fake_feedr):
    beef(fake_feedr)["quantityRemaining"] = 0
    chicken(fake_feedr)["liveMenuItem"]["isActive"] = False

    code, out, _ = propose()

    assert (code, out) == (0, SALAD_ON_MONDAY)


def test_the_main_listed_first_is_picked_when_two_mains_cost_the_same(
    propose, fake_feedr
):
    chicken(fake_feedr)["liveVariation"]["priceCustomerFacing"] = 1495

    code, out, _ = propose()

    assert code == 0
    assert " £14.95  Roast chicken with rice and greens\n" in out


def test_propose_fills_the_rest_of_the_credit_with_a_side_and_a_drink(
    propose, fake_feedr, db_path
):
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)

    code, out, err = propose()

    assert (code, err) == (0, "")
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.75  Seasonal greens\n"
        "  £1.25  Sparkling water\n"
        " £17.95  of your £18.00 credit\n"
    )
    ((*_, picks),) = lunch_proposals(db_path)
    assert [(pick["name"], pick["price_pence"]) for pick in picks] == [
        ("Slow-cooked beef with mash", 1495),
        ("Seasonal greens", 175),
        ("Sparkling water", 125),
    ]


def test_propose_takes_the_side_and_the_drink_that_together_use_the_most_credit(
    propose, fake_feedr
):
    # The beef leaves £3.05 of the credit. The garlic bread and the apple juice
    # cost £3.05 together. The fries cost more than any other side, and no
    # drink fits the credit together with the fries.
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fake_feedr.add_menu_item("side", "Garlic bread", 225)
    fake_feedr.add_menu_item("side", "Fries", 250)
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)
    fake_feedr.add_menu_item("drink", "Apple juice", 80)

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £2.25  Garlic bread\n"
        "  £0.80  Apple juice\n"
        " £18.00  of your £18.00 credit\n"
    )


def test_the_side_listed_first_is_taken_when_two_pairs_cost_the_same(
    propose, fake_feedr
):
    # The greens with the water, and the flatbread with the lemonade, both cost
    # £3.00.
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fake_feedr.add_menu_item("side", "Flatbread", 150)
    fake_feedr.add_menu_item("drink", "Lemonade", 150)
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)

    code, out, _ = propose()

    assert code == 0
    assert "  £1.75  Seasonal greens\n  £1.25  Sparkling water\n" in out


def test_propose_takes_one_side_or_drink_when_no_side_and_drink_fit_together(
    propose, fake_feedr
):
    # The beef leaves £3.05 of the credit, and the cheapest side and drink cost
    # £3.50 together.
    fake_feedr.add_menu_item("side", "Garlic bread", 225)
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)
    fake_feedr.add_menu_item("drink", "Orange juice", 295)

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £2.95  Orange juice\n"
        " £17.90  of your £18.00 credit\n"
    )


def test_propose_keeps_adding_sides_and_drinks_while_another_one_fits(
    propose, fake_feedr
):
    # The beef leaves £10.05 of the credit.
    fake_feedr.meal_service()["availableSubsidy"] = 25
    fake_feedr.add_menu_item("side", "Flatbread", 100)
    fake_feedr.add_menu_item("side", "Garlic bread", 250)
    fake_feedr.add_menu_item("side", "Fries", 300)
    fake_feedr.add_menu_item("drink", "Sparkling water", 150)
    fake_feedr.add_menu_item("drink", "Orange juice", 200)

    code, out, _ = propose()

    # A side and a drink are added twice, each time the side and the drink that
    # cost the most together. The flatbread is the only item that is then left.
    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £3.00  Fries\n"
        "  £2.00  Orange juice\n"
        "  £2.50  Garlic bread\n"
        "  £1.50  Sparkling water\n"
        "  £1.00  Flatbread\n"
        " £24.95  of your £25.00 credit\n"
    )


def test_propose_adds_no_side_or_drink_that_costs_more_than_the_credit_that_is_left(
    propose, fake_feedr
):
    fake_feedr.add_menu_item("side", "Fries", 310)
    fake_feedr.add_menu_item("drink", "Orange juice", 306)

    code, out, _ = propose()

    assert (code, out) == (0, BEEF_ON_MONDAY)


def test_a_side_with_one_of_the_users_allergens_is_left_out(propose, fake_feedr):
    fake_feedr.user["allergens"]["sesame"] = True
    sesame_slaw = fake_feedr.add_menu_item("side", "Sesame slaw", 250)
    sesame_slaw["liveMenuItem"]["allergens"] = ["sesame"]
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)

    code, out, _ = propose()

    assert code == 0
    assert "Sesame slaw" not in out
    assert "  £1.75  Seasonal greens\n" in out


def test_a_drink_with_no_allergen_data_is_left_out_for_a_user_with_allergens(
    propose, fake_feedr
):
    fake_feedr.user["allergens"]["sesame"] = True
    smoothie = fake_feedr.add_menu_item("drink", "Green smoothie", 250)
    smoothie["liveMenuItem"]["allergens"] = []
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)

    code, out, _ = propose()

    assert code == 0
    assert "Green smoothie" not in out
    assert "  £1.25  Sparkling water\n" in out


def test_a_side_without_the_label_of_a_dietary_preference_is_left_out(
    propose, fake_feedr
):
    # The salad is the only vegetarian main, and leaves £9.05 of the credit.
    fake_feedr.user["dietaryPreferences"]["vegetarian"] = True
    fake_feedr.add_menu_item("side", "Chicken wings", 450)
    greens = fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    greens["liveMenuItem"]["dietaries"] = ["vegan", "vegetarian"]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        "  £8.95  Roast squash and lentil salad\n"
        "  £1.75  Seasonal greens\n"
        " £10.70  of your £18.00 credit\n"
    )


def test_a_side_or_a_drink_that_is_sold_out_or_not_active_is_left_out(
    propose, fake_feedr
):
    fake_feedr.add_menu_item("side", "Fries", 250)["quantityRemaining"] = 0
    lemonade = fake_feedr.add_menu_item("drink", "Lemonade", 150)
    lemonade["liveMenuItem"]["isActive"] = False

    code, out, _ = propose()

    assert (code, out) == (0, BEEF_ON_MONDAY)


def test_propose_makes_the_option_choice_that_a_side_needs(propose, fake_feedr):
    dumplings = fake_feedr.add_menu_item("side", "Vegetable dumplings", 250)
    fake_feedr.add_option_groups(dumplings)

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £2.50  Vegetable dumplings\n"
        "           Served with: Steamed rice\n"
        " £17.45  of your £18.00 credit\n"
    )


def test_propose_takes_another_side_when_no_option_choice_of_a_side_fits_the_user(
    propose, fake_feedr
):
    # The dumplings and the water use the most of the £3.05 that the beef
    # leaves, but every choice of a required option of the dumplings lists
    # sesame.
    fake_feedr.user["allergens"]["sesame"] = True
    dumplings = fake_feedr.add_menu_item("side", "Vegetable dumplings", 180)
    served_with, _ = fake_feedr.add_option_groups(dumplings)
    give_every_choice_an_allergen(served_with, "sesame")
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.75  Seasonal greens\n"
        "  £1.25  Sparkling water\n"
        " £17.95  of your £18.00 credit\n"
    )


def test_propose_takes_another_side_when_an_option_choice_takes_a_side_above_the_credit(
    propose, fake_feedr
):
    # The dumplings cost £1.80, and with "Roast vegetables" £2.55. The
    # dumplings and the water then cost more than the £3.05 that the beef
    # leaves.
    dumplings = fake_feedr.add_menu_item("side", "Vegetable dumplings", 180)
    served_with, _ = fake_feedr.add_option_groups(dumplings)
    del served_with["items"][0]
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.75  Seasonal greens\n"
        "  £1.25  Sparkling water\n"
        " £17.95  of your £18.00 credit\n"
    )


def test_propose_asks_for_the_option_groups_only_of_a_side_that_propose_takes(
    propose, fake_feedr
):
    # The greens and the water use more of the credit than the dumplings and
    # the water, so `propose` never takes the dumplings.
    dumplings = fake_feedr.add_menu_item("side", "Vegetable dumplings", 150)
    fake_feedr.add_option_groups(dumplings)
    fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    fake_feedr.add_menu_item("drink", "Sparkling water", 125)

    code, out, _ = propose()

    assert code == 0
    assert "Vegetable dumplings" not in out
    assert fake_feedr.sent("OptionGroups") == []


def test_propose_leaves_out_a_side_that_is_eaten_only_with_other_food(
    propose, fake_feedr, fake_openai, db_path
):
    # The beef leaves £3.05 of the credit. Without the judgement of the model,
    # propose would take the slaw and then the chutney.
    fake_feedr.add_menu_item("side", "Mint chutney", 130)
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fake_openai.sides_not_eaten_on_their_own = {"Mint chutney"}

    code, out, err = propose()

    assert (code, err) == (0, "")
    assert out == (
        "Mon 14 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £1.75  Crunchy slaw\n"
        " £16.70  of your £18.00 credit\n"
    )
    assert side_judgements(db_path) == [("Mint chutney", False), ("Crunchy slaw", True)]


def test_propose_asks_the_model_to_judge_the_sides_of_a_menu(
    propose, fake_feedr, fake_openai
):
    fake_feedr.add_menu_item(
        "side",
        "Crunchy slaw",
        175,
        description="Shredded cabbage and carrot in a light mayonnaise.",
    )
    fake_feedr.add_menu_item("side", "Mint chutney", 130, description="Mint chutney")
    fake_feedr.add_menu_item("drink", "Apple juice", 80)

    propose()

    (request,) = fake_openai.requests
    assert request.headers["Authorization"] == "Bearer sk-made-up-key"
    assert request.headers["User-Agent"].startswith("fuelr/")
    body = json.loads(request.content)
    assert (body["model"], body["reasoning"], body["store"]) == (
        "gpt-6.1-terra",
        {"effort": "low"},
        False,
    )
    assert "eaten only with other food" in body["instructions"]
    # Only the sides are sent. Neither the mains nor the drinks are sent.
    assert json.loads(body["input"]) == [
        {
            "key": "side_1",
            "name": "Crunchy slaw",
            "description": "Shredded cabbage and carrot in a light mayonnaise.",
        },
        {"key": "side_2", "name": "Mint chutney", "description": "Mint chutney"},
    ]
    assert body["text"] == {
        "format": {
            "type": "json_schema",
            "name": "answer",
            "strict": True,
            "schema": {
                "type": "object",
                "properties": {
                    "side_1": {"type": "boolean"},
                    "side_2": {"type": "boolean"},
                },
                "required": ["side_1", "side_2"],
                "additionalProperties": False,
            },
        }
    }


def test_propose_sends_no_request_to_openai_for_a_menu_with_no_sides(
    propose, fake_feedr, fake_openai
):
    fake_feedr.add_menu_item("drink", "Apple juice", 80)

    code, _, _ = propose()

    assert code == 0
    assert fake_openai.requests == []


def test_the_model_judges_each_side_only_once(propose, fake_feedr, fake_openai):
    chutney = fake_feedr.add_menu_item("side", "Mint chutney", 130)
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fake_feedr.menu_items(TUESDAY).append(copy.deepcopy(chutney))
    fake_feedr.add_menu_item("side", "Mochi", 250, day=TUESDAY)
    fake_openai.sides_not_eaten_on_their_own = {"Mint chutney"}

    propose()
    code, out, _ = propose()

    # The request for Monday judges the chutney. The request for Tuesday judges
    # only the mochi, and the second run of propose sends no request.
    assert [[side["name"] for side in sides] for sides in fake_openai.sides_sent()] == [
        ["Mint chutney"],
        ["Mochi"],
    ]
    # The saved judgement leaves out the chutney on Tuesday too.
    assert code == 0
    assert out == (
        BEEF_ON_MONDAY + "\n"
        "Tue 15 Dec · Example Kitchen\n"
        " £14.95  Slow-cooked beef with mash\n"
        "  £2.50  Mochi\n"
        " £17.45  of your £18.00 credit\n"
    )


def test_the_judgements_of_a_menu_are_kept_when_openai_fails_for_a_later_menu(
    propose, fake_feedr, fake_openai, db_path
):
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    fake_feedr.add_menu_item("side", "Mochi", 250, day=TUESDAY)
    fake_openai.responses = [None, (500, {"error": {"message": "Server error"}})]

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "OpenAI returned an error: Server error\n"
    assert side_judgements(db_path) == [("Crunchy slaw", True)]
    assert lunch_proposals(db_path) == []

    code, _, _ = propose()

    assert code == 0
    assert [side["name"] for side in fake_openai.sides_sent()[-1]] == ["Mochi"]


def test_propose_proposes_no_sides_or_drinks_for_a_day_with_no_main(
    propose, fake_feedr, db_path
):
    fake_feedr.user["dietaryPreferences"]["kosher"] = True
    greens = fake_feedr.add_menu_item("side", "Seasonal greens", 175)
    greens["liveMenuItem"]["dietaries"] = ["kosher"]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n  No lunch proposed, because the menu has no Kosher mains.\n"
    )
    # The day is saved with no picks, so that the user can ask about the day.
    assert lunch_proposals(db_path) == [
        ("10001", "2026-12-14", MONDAY, "proposed", 1800, [])
    ]


@pytest.mark.parametrize(
    ("dietary_preferences", "mains_in_words"),
    [
        (["kosher"], "Kosher mains"),
        (["vegetarian", "halal"], "Vegetarian and Halal mains"),
        (["vegan", "vegetarian", "kosher"], "Vegan, Vegetarian, and Kosher mains"),
        (["refinedSugar"], "mains with no added refined sugar"),
        (["halal", "refinedSugar"], "Halal mains with no added refined sugar"),
    ],
)
def test_propose_says_which_mains_the_menu_does_not_have(
    propose, fake_feedr, db_path, dietary_preferences, mains_in_words
):
    for dietary_preference in dietary_preferences:
        fake_feedr.user["dietaryPreferences"][dietary_preference] = True

    code, out, err = propose()

    assert (code, err) == (0, "")
    assert out == (
        f"Mon 14 Dec\n  No lunch proposed, because the menu has no {mains_in_words}.\n"
    )
    assert lunch_proposals(db_path) == [
        ("10001", "2026-12-14", MONDAY, "proposed", 1800, [])
    ]


def test_propose_says_so_when_every_main_costs_more_than_the_credit(
    propose, fake_feedr
):
    fake_feedr.meal_service()["availableSubsidy"] = 1.55

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, "
        "because every main costs more than your credit of £1.55.\n"
    )


def test_propose_says_so_when_no_choice_of_a_required_option_fits_the_user(
    propose, fake_feedr
):
    fake_feedr.user["allergens"]["sesame"] = True
    for item in fake_feedr.menu_items():
        served_with, _ = fake_feedr.add_option_groups(item)
        give_every_choice_an_allergen(served_with, "sesame")

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main has a required option "
        "with no choice that fits your Feedr profile.\n"
    )
    assert len(fake_feedr.sent("OptionGroups")) == 3


def test_propose_says_so_when_option_choices_take_every_main_above_the_credit(
    propose, fake_feedr
):
    # The salad is the only main that costs no more than the credit, and the
    # salad costs £9.70 with "Roast vegetables".
    fake_feedr.meal_service()["availableSubsidy"] = 9
    served_with, _ = fake_feedr.add_option_groups(salad(fake_feedr))
    del served_with["items"][0]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, "
        "because every main costs more than your credit of £9.00.\n"
    )


def test_propose_gives_the_reasons_for_the_mains_that_fit_the_dietary_preferences(
    propose, fake_feedr
):
    # The salad is the only vegetarian main. The chicken and the beef are in
    # stock, and they are not what keeps a lunch from the user.
    fake_feedr.user["dietaryPreferences"]["vegetarian"] = True
    salad(fake_feedr)["quantityRemaining"] = 0

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n  No lunch proposed, because every Vegetarian main is sold out.\n"
    )


def test_propose_gives_every_reason_that_leaves_a_main_out(propose, fake_feedr):
    fake_feedr.user["allergens"]["celery"] = True
    # The beef is sold out. The chicken and the salad list celery.
    beef(fake_feedr)["quantityRemaining"] = 0
    salad(fake_feedr)["liveMenuItem"]["allergens"] = ["celery"]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main is sold out or contains celery.\n"
    )


def test_propose_says_which_allergens_of_the_user_each_main_contains(
    propose, fake_feedr
):
    # Of the user's allergens, the chicken lists milk, the beef lists milk and
    # sesame, and the salad lists sesame.
    fake_feedr.user["allergens"]["milk"] = True
    fake_feedr.user["allergens"]["sesame"] = True
    beef(fake_feedr)["liveMenuItem"]["allergens"] = ["milk", "sesame"]
    salad(fake_feedr)["liveMenuItem"]["allergens"] = ["sesame"]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main "
        "contains milk, contains sesame, or contains milk and sesame.\n"
    )


def test_propose_names_three_allergens_of_the_user_that_one_main_contains(
    propose, fake_feedr
):
    for allergen in ("celery", "milk", "sesame"):
        fake_feedr.user["allergens"][allergen] = True
    for item in fake_feedr.menu_items():
        item["liveMenuItem"]["allergens"] = ["sesame", "milk", "celery"]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main contains celery, milk, and sesame.\n"
    )


def test_propose_separates_the_reasons_with_semicolons_when_a_reason_has_commas(
    propose, fake_feedr
):
    # The chicken lists celery and milk, the beef lists celery, milk, and
    # sesame, and every choice of a required option of the salad lists sesame.
    for allergen in ("celery", "milk", "sesame"):
        fake_feedr.user["allergens"][allergen] = True
    beef(fake_feedr)["liveMenuItem"]["allergens"] = ["celery", "milk", "sesame"]
    served_with, _ = fake_feedr.add_option_groups(salad(fake_feedr))
    give_every_choice_an_allergen(served_with, "sesame")

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main contains celery and milk; "
        "contains celery, milk, and sesame; "
        "or has a required option with no choice that fits your Feedr profile.\n"
    )


def test_propose_names_only_the_allergens_of_the_user_that_a_main_contains(
    propose, fake_feedr
):
    # The chicken lists celery and milk. The beef lists cereals, mustard, and
    # soybeans, and soybeans is not one of the user's allergens. No main lists
    # fish, which is one of the user's allergens.
    for allergen in ("celery", "cereals", "fish", "milk", "mustard", "sesame"):
        fake_feedr.user["allergens"][allergen] = True
    salad(fake_feedr)["liveMenuItem"]["allergens"] = ["sesame"]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main contains sesame, "
        "contains celery and milk, or contains cereals containing gluten and mustard.\n"
    )


def test_propose_does_not_name_the_allergens_of_a_main_that_is_sold_out(
    propose, fake_feedr
):
    # The beef is sold out and lists mustard. The chicken and the salad list
    # celery.
    fake_feedr.user["allergens"]["celery"] = True
    fake_feedr.user["allergens"]["mustard"] = True
    beef(fake_feedr)["quantityRemaining"] = 0
    salad(fake_feedr)["liveMenuItem"]["allergens"] = ["celery"]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main is sold out or contains celery.\n"
    )


@pytest.mark.parametrize(
    ("allergen", "allergen_in_words"),
    [
        ("milk", "milk"),
        ("cereals", "cereals containing gluten"),
        ("nuts", "tree nuts"),
        ("sulphur", "sulphites"),
    ],
)
def test_propose_names_an_allergen_as_the_feedr_web_app_names_the_allergen(
    propose, fake_feedr, allergen, allergen_in_words
):
    fake_feedr.user["allergens"][allergen] = True
    for item in fake_feedr.menu_items():
        item["liveMenuItem"]["allergens"] = [allergen]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        f"  No lunch proposed, because every main contains {allergen_in_words}.\n"
    )


def test_propose_names_the_allergen_of_a_main_that_also_lists_an_unknown_allergen_name(
    propose, fake_feedr
):
    fake_feedr.user["allergens"]["milk"] = True
    for item in fake_feedr.menu_items():
        item["liveMenuItem"]["allergens"] = ["gluten", "milk"]

    code, out, _ = propose()

    assert code == 0
    assert out == "Mon 14 Dec\n  No lunch proposed, because every main contains milk.\n"


def test_propose_gives_the_three_reasons_about_allergens_in_the_order_of_the_checks(
    propose, fake_feedr
):
    # The chicken lists milk. The beef has no allergen data. The salad lists
    # "gluten", which is not one of Feedr's names for the fourteen allergens.
    fake_feedr.user["allergens"]["milk"] = True
    beef(fake_feedr)["liveMenuItem"]["allergens"] = []
    salad(fake_feedr)["liveMenuItem"]["allergens"] = ["gluten"]

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main contains milk, "
        "has no allergen information, "
        "or lists an allergen under a name that fuelr does not know.\n"
    )


def test_propose_gives_three_reasons_in_the_order_of_the_checks(propose, fake_feedr):
    # The beef is sold out. The chicken costs more than the credit. Every
    # choice of a required option of the salad lists sesame.
    fake_feedr.user["allergens"]["sesame"] = True
    beef(fake_feedr)["quantityRemaining"] = 0
    fake_feedr.meal_service()["availableSubsidy"] = 9
    served_with, _ = fake_feedr.add_option_groups(salad(fake_feedr))
    give_every_choice_an_allergen(served_with, "sesame")

    code, out, _ = propose()

    assert code == 0
    assert out == (
        "Mon 14 Dec\n"
        "  No lunch proposed, because every main is sold out, "
        "costs more than your credit of £9.00, "
        "or has a required option with no choice that fits your Feedr profile.\n"
    )


def test_propose_says_so_when_the_menu_has_no_mains(propose, fake_feedr):
    for item in fake_feedr.menu_items():
        item["liveMenuItem"]["isActive"] = False

    code, out, _ = propose()

    assert (code, out) == (
        0,
        "Mon 14 Dec\n  No lunch proposed, because the menu has no mains.\n",
    )


def test_propose_saves_the_lunch_of_a_day_that_the_user_ordered_on_feedr_s_website(
    propose, fake_feedr, db_path
):
    fake_feedr.order_on_website(chicken(fake_feedr))

    code, out, _ = propose()

    # `propose` proposes no lunch for the day, and saves the chicken as the
    # lunch of the day, with the credit of the day without the chicken.
    assert (code, out) == (0, NOTHING_TO_PROPOSE)
    assert len(fake_feedr.sent("Menu")) == 1
    assert lunch_proposals(db_path) == [
        ("10001", "2026-12-14", MONDAY, "ordered", 1800, [])
    ]


def test_propose_does_not_read_again_the_menu_of_a_lunch_ordered_on_feedr_s_website(
    propose, fake_feedr, db_path
):
    fake_feedr.order_on_website(chicken(fake_feedr))
    propose()
    saved = lunch_proposals(db_path)
    fake_feedr.requests.clear()

    code, out, _ = propose()

    # The chicken stays the lunch of the day, and `propose` needs nothing from
    # the menu of the day.
    assert (code, out) == (0, NOTHING_TO_PROPOSE)
    assert fake_feedr.sent("Menu") == []
    assert lunch_proposals(db_path) == saved


def test_propose_proposes_a_lunch_after_the_user_cancels_on_feedr_s_website(
    propose, fake_feedr, db_path
):
    fake_feedr.order_on_website(chicken(fake_feedr))
    propose()
    # The user cancels the chicken on Feedr's website, so the day has no order.
    fake_feedr.cancel_on_website()

    code, out, _ = propose()

    # The day is a day without an order again, so `propose` proposes the beef.
    assert (code, out) == (0, BEEF_ON_MONDAY)
    assert ordered_by_user(db_path) == [False]


def test_a_day_whose_menu_is_not_published_is_skipped(propose, fake_feedr):
    fake_feedr.user["upcomingCcMenus"][0]["lunch"]["menuIsPublished"] = False

    code, out, _ = propose()

    assert (code, out) == (0, NOTHING_TO_PROPOSE)
    assert fake_feedr.sent("Menu") == []


def test_a_day_with_no_lunch_is_skipped(propose, fake_feedr):
    fake_feedr.user["upcomingCcMenus"][0]["lunch"] = None

    code, out, _ = propose()

    assert (code, out) == (0, NOTHING_TO_PROPOSE)


def test_a_day_with_no_delivery_slot_is_skipped(propose, fake_feedr):
    fake_feedr.meal_service()["timeslots"] = []

    code, out, _ = propose()

    assert (code, out) == (0, NOTHING_TO_PROPOSE)


def test_a_day_that_is_closed_for_ordering_is_skipped(propose, fake_feedr):
    fake_feedr.meal_service()["timeslots"][0]["ordersAreOpen"] = False

    code, out, _ = propose()

    assert (code, out) == (0, NOTHING_TO_PROPOSE)


def test_the_delivery_day_is_the_day_at_the_users_office(propose, fake_feedr, db_path):
    # A lunch at 12:00 on Tuesday in Auckland starts at 23:00 on Monday in UTC.
    fake_feedr.user["accountLocation"]["timezone"] = "Pacific/Auckland"
    fake_feedr.meal_service()["timeslots"][0]["startTime"] = "2026-12-14T23:00:00.000Z"

    code, out, _ = propose()

    assert code == 0
    assert out.startswith("Tue 15 Dec · Example Kitchen\n")
    assert [
        (date, feedr_date) for _, date, feedr_date, *_ in lunch_proposals(db_path)
    ] == [("2026-12-15", MONDAY)]


def test_propose_replaces_the_lunch_proposals_of_an_earlier_run(
    propose, fake_feedr, db_path
):
    fake_feedr.add_lunch_day(TUESDAY, delivery_start="2026-12-15T12:00:00.000Z")
    propose()
    # Between the two runs, the user orders Monday's lunch on Feedr's website,
    # and Tuesday's credit goes down.
    fake_feedr.order_on_website(chicken(fake_feedr))
    fake_feedr.meal_service(TUESDAY)["availableSubsidy"] = 12

    code, _, _ = propose()

    # The chicken that the user ordered replaces Monday's lunch proposal.
    assert code == 0
    assert [
        (date, credit, [pick["name"] for pick in picks])
        for _, date, _, _, credit, picks in lunch_proposals(db_path)
    ] == [
        ("2026-12-14", 1800, []),
        ("2026-12-15", 1200, ["Roast chicken with rice and greens"]),
    ]


def test_a_failed_run_keeps_the_lunch_proposals_of_the_earlier_run(
    propose, fake_feedr, db_path
):
    propose()
    saved = lunch_proposals(db_path)
    fake_feedr.menus[MONDAY] = (500, {"errors": [{"message": "Internal error"}]})

    code, _, err = propose()

    assert code == 1
    assert err == "Feedr returned an error: Internal error. Try again in a minute.\n"
    assert lunch_proposals(db_path) == saved


def test_propose_stops_when_feedr_sends_no_allergens(propose, fake_feedr, db_path):
    fake_feedr.user["allergens"] = None

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by Feedr.\n"
    assert fake_feedr.sent("Menu") == []
    assert not db_path.exists()


def test_propose_stops_when_feedr_sends_no_dietary_preferences(
    propose, fake_feedr, db_path
):
    fake_feedr.user["dietaryPreferences"] = None

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by Feedr.\n"
    assert fake_feedr.sent("Menu") == []
    assert not db_path.exists()


def test_a_menu_that_fuelr_cannot_read_is_reported(propose, fake_feedr, db_path):
    del chicken(fake_feedr)["liveVariation"]

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by Feedr.\n"
    assert not db_path.exists()


@pytest.mark.parametrize(
    "variations",
    [
        # Only the variations with the `varType` "cc" give the category of an
        # item.
        [{"type": "main", "varType": "gm"}],
        [{"type": "main", "varType": "cc"}, {"type": "side", "varType": "cc"}],
    ],
    ids=["no cc variation", "two categories"],
)
def test_a_menu_item_without_one_category_is_reported(
    propose, fake_feedr, db_path, variations
):
    chicken(fake_feedr)["liveMenuItem"]["variations"] = variations

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by Feedr.\n"
    assert not db_path.exists()


def test_feedr_blocking_the_request_is_reported_with_its_status(propose, fake_feedr):
    fake_feedr.lunch_days = (403, "<html><title>Just a moment...</title></html>")

    code, _, err = propose()

    assert code == 1
    assert err == (
        "Feedr did not accept the request (HTTP 403). Try again in a minute.\n"
    )


def test_no_network_is_reported(propose, fake_feedr):
    fake_feedr.offline = True

    code, _, err = propose()

    assert code == 1
    assert err == "Could not reach Feedr. Check your connection and try again.\n"


def test_propose_saves_the_replacement_when_cognito_replaces_the_refresh_token(
    propose, fake_feedr, keychain
):
    fake_feedr.renewal[1]["AuthenticationResult"]["RefreshToken"] = "refresh-token-2"

    code, _, _ = propose()

    assert code == 0
    assert keychain[SAVED_TOKEN] == "refresh-token-2"


def test_propose_tells_a_user_who_has_not_signed_in_to_run_login(
    propose, fake_feedr, keychain, db_path
):
    del keychain[SAVED_TOKEN]

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "You are not signed in to Feedr. Run `fuelr login`.\n"
    assert fake_feedr.requests == []
    assert not db_path.exists()


def test_propose_tells_a_user_whose_session_has_ended_to_run_login(propose, fake_feedr):
    fake_feedr.renewal = (
        400,
        {"__type": "NotAuthorizedException", "message": "Refresh Token has expired"},
    )

    code, _, err = propose()

    assert code == 1
    assert err == "Your Feedr session has ended. Run `fuelr login`.\n"
    assert fake_feedr.sent("LunchDays") == []


def test_propose_tells_a_user_whom_feedr_does_not_recognise_to_run_login(
    propose, fake_feedr
):
    fake_feedr.lunch_days = (200, {"data": {"me": None}})

    code, _, err = propose()

    assert code == 1
    assert err == "Your Feedr session has ended. Run `fuelr login`.\n"


def test_propose_says_so_when_no_openai_api_key_is_configured(
    propose, fake_feedr, fake_openai, keychain, db_path
):
    del keychain[OPENAI_API_KEY]

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == (
        "An OpenAI API key has not been configured. "
        "The README's install steps explain how to configure one.\n"
    )
    assert fake_feedr.requests == []
    assert fake_openai.requests == []
    assert not db_path.exists()


def test_propose_keeps_the_saved_lunch_proposals_when_openai_refuses_the_key(
    propose, fake_feedr, fake_openai, db_path
):
    propose()
    saved = lunch_proposals(db_path)
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fake_openai.responses = [
        (
            401,
            {
                "error": {
                    "message": "Incorrect API key provided: sk-made-****-key.",
                    "type": "invalid_request_error",
                    "param": None,
                    "code": "invalid_api_key",
                }
            },
        )
    ]

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == (
        "OpenAI did not accept the configured API key: "
        "Incorrect API key provided: sk-made-****-key.\n"
        "The README's install steps explain how to replace the key.\n"
    )
    assert lunch_proposals(db_path) == saved


@pytest.mark.parametrize(
    ("status", "body", "message"),
    [
        (500, {"error": {"message": "Server error"}}, "Server error"),
        (502, "<html>Bad gateway</html>", "HTTP 502"),
    ],
)
def test_an_error_returned_by_openai_is_reported(
    propose, fake_feedr, fake_openai, db_path, status, body, message
):
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fake_openai.responses = [(status, body)]

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == f"OpenAI returned an error: {message}\n"
    assert side_judgements(db_path) == []
    assert lunch_proposals(db_path) == []


# The first answer was cut off before the answer was complete. The second and
# the third answers do not match the answer schema.
@pytest.mark.parametrize("answer", ['{"side_1": tr', '{"side_1": "yes"}', "[true]"])
def test_an_answer_that_fuelr_cannot_read_is_reported(
    propose, fake_feedr, fake_openai, db_path, answer
):
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fake_openai.responses = [(200, fake_openai.answer(answer))]

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by OpenAI.\n"
    assert side_judgements(db_path) == []
    assert lunch_proposals(db_path) == []


def test_a_refusal_by_the_model_is_reported(propose, fake_feedr, fake_openai):
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    refusal = fake_openai.answer("")
    (message,) = [item for item in refusal["output"] if item["type"] == "message"]
    message["content"] = [{"type": "refusal", "refusal": "I can't help with that."}]
    fake_openai.responses = [(200, refusal)]

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "fuelr could not read the response sent by OpenAI.\n"


def test_no_connection_to_openai_is_reported(propose, fake_feedr, fake_openai):
    fake_feedr.add_menu_item("side", "Crunchy slaw", 175)
    fake_openai.offline = True

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == "Could not reach OpenAI. Check your connection and try again.\n"


def test_a_keychain_that_refuses_access_is_reported(propose, monkeypatch):
    def refuse(service: str, account: str) -> str:
        raise keyring.errors.KeyringLocked("Can't get password from keychain")

    monkeypatch.setattr("keyring.get_password", refuse)

    code, out, err = propose()

    assert (code, out) == (1, "")
    assert err == (
        "fuelr could not use the macOS Keychain. "
        "If macOS asks whether Python can use the item, choose Always Allow.\n"
    )
