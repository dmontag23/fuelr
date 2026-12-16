"""The details that Feedr gives for each item of a menu."""

import json
from dataclasses import replace

import pytest

from fuelr import feedr

SESSION = feedr.Session("id-token", "access-token", "refresh-token")
MONDAY = feedr.LunchDay("2026-12-14T00:00:00.000Z", True, False)


def test_one_request_reads_distinct_items_from_several_vendors(fake_feedr):
    with feedr.client() as http:
        menu = feedr.day_menu(http, SESSION, MONDAY)
        assert menu is not None
        chicken, beef, salad = menu.items
        salad = replace(salad, vendor_id="2002")
        fake_feedr.item_details[chicken.core_id] = {"ingredients": "Chicken, rice"}
        fake_feedr.item_details[beef.core_id] = {"macros_kcal": 570}
        fake_feedr.item_details[salad.core_id] = {"description": "Squash and lentils"}

        details = feedr.item_details(http, SESSION, [chicken, salad, beef, chicken])

    assert details[chicken.core_id].ingredients == "Chicken, rice"
    assert details[beef.core_id].kcal == 570
    assert details[salad.core_id].description == "Squash and lentils"
    (request,) = fake_feedr.sent("ItemDetails")
    sent = json.loads(request.content)
    query = " ".join(sent["query"].split())
    assert query.count("vendor(id:") == 2
    assert query.count("liveMenuItem(id:") == 3
    assert sent["variables"] == {
        "vendor_0": chicken.vendor_id,
        "vendor_0_item_0": chicken.core_id,
        "vendor_0_item_1": beef.core_id,
        "vendor_1": salad.vendor_id,
        "vendor_1_item_0": salad.core_id,
    }
    assert "vendor_1: vendor(id: $vendor_1) {" in query
    assert (
        "vendor_1_item_0: liveMenuItem(id: $vendor_1_item_0) { "
        "description ingredients macros_kcal macros_protein macros_carbs macros_fat "
        "options { items { item { name } } } }"
    ) in query
    for name, value in sent["variables"].items():
        assert f"${name}: ID!" in query
        assert value not in query


def test_item_details_keep_zeroes_and_known_figures_when_other_figures_are_missing(
    fake_feedr,
):
    groups = fake_feedr.add_option_groups(fake_feedr.menu_items()[1])
    groups[0]["items"][0]["item"]["name"] = "Steamed rice "
    with feedr.client() as http:
        menu = feedr.day_menu(http, SESSION, MONDAY)
        assert menu is not None
        chicken, beef, _ = menu.items
        fake_feedr.item_details[chicken.core_id] = {
            "description": None,
            "ingredients": None,
            "macros_kcal": 0,
            "macros_protein": "0",
            "macros_carbs": None,
            "macros_fat": " ",
            "options": None,
        }
        fake_feedr.item_details[beef.core_id] = {
            "macros_kcal": "291",
            "macros_protein": 12,
            "macros_carbs": "20.9",
            "macros_fat": 17.7,
        }

        details = feedr.item_details(http, SESSION, [chicken, beef])

    assert details[chicken.core_id] == feedr.ItemDetails("", "", 0, 0, None, None)
    assert details[beef.core_id] == feedr.ItemDetails(
        "",
        "",
        291,
        12,
        20.9,
        17.7,
        ("Steamed rice", "Roast vegetables", "Buttered couscous", "Peppercorn sauce"),
    )
    assert fake_feedr.sent("OptionGroups") == []


def test_item_details_split_a_large_menu_across_requests_without_losing_items(
    fake_feedr,
):
    for number in range(50):
        fake_feedr.add_menu_item("drink", f"Drink {number}", 150)
    with feedr.client() as http:
        menu = feedr.day_menu(http, SESSION, MONDAY)
        assert menu is not None
        details = feedr.item_details(http, SESSION, menu.items)

    assert set(details) == {item.core_id for item in menu.items}
    assert len(fake_feedr.sent("ItemDetails")) == 2


def test_no_items_need_no_request(fake_feedr):
    with feedr.client() as http:
        assert feedr.item_details(http, SESSION, []) == {}
    assert fake_feedr.requests == []


@pytest.mark.parametrize("amount", [True, -1, "200 kcal", "NaN", "Infinity"])
def test_an_invalid_figure_is_reported_as_an_unreadable_response(fake_feedr, amount):
    with feedr.client() as http:
        menu = feedr.day_menu(http, SESSION, MONDAY)
        assert menu is not None
        fake_feedr.item_details[menu.items[0].core_id] = {"macros_kcal": amount}

        with pytest.raises(feedr.FeedrError, match="could not read"):
            feedr.item_details(http, SESSION, menu.items)
