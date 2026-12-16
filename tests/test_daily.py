"""Checks the daily job without showing notifications on the test Mac."""

import subprocess
from datetime import date
from unittest.mock import Mock

import pytest

from fuelr import core, daily, feedr

MONDAY = date(2026, 12, 14)
TUESDAY = date(2026, 12, 15)
WEDNESDAY = date(2026, 12, 16)


@pytest.fixture
def daily_job(monkeypatch):
    """Supplies the changes for the day and records any call to osascript."""
    proposals = Mock()
    osascript = Mock()
    monkeypatch.setattr(core, "daily_proposals", proposals)
    monkeypatch.setattr(subprocess, "run", osascript)
    return proposals, osascript


def test_unchanged_proposals_need_no_notification(daily_job, capsys):
    proposals, osascript = daily_job
    proposals.return_value = []

    assert daily.main() == 0
    proposals.assert_called_once_with()
    osascript.assert_not_called()
    assert capsys.readouterr() == ("", "")


def test_a_sold_out_main_triggers_one_notification_and_no_order(
    fuelr, fake_feedr, monkeypatch
):
    osascript = Mock()
    monkeypatch.setattr(subprocess, "run", osascript)
    assert "Slow-cooked beef" in fuelr("propose")[1]
    _, beef, _ = fake_feedr.menu_items()
    beef["quantityRemaining"] = 0

    assert daily.main() == 0
    assert daily.main() == 0

    osascript.assert_called_once()
    message = osascript.call_args.args[0][-1]
    assert "Switched from Slow-cooked beef with mash to Roast chicken" in message
    assert not fake_feedr.sent("PlaceOrder")
    assert not fake_feedr.sent("CancelOrderItem")


@pytest.mark.parametrize(
    ("before", "after", "summary"),
    [
        (None, ("Chicken", "Slaw"), "Proposed Chicken."),
        (None, (), "No lunch could be proposed."),
        ((), ("Soup",), "Proposed Soup."),
        (("Chicken",), (), "No replacement is available for Chicken."),
        (("Chicken", "Slaw"), ("Chicken", "Chips"), "Switched from Slaw to Chips."),
        (
            ("Chicken", "Slaw", "Cola"),
            ("Fish", "Chips", "Cola"),
            "Switched from Chicken + Slaw to Fish + Chips.",
        ),
        (
            ("Chicken (Rice)", "Slaw"),
            ("Chicken (Noodles)", "Slaw"),
            "Switched from Chicken (Rice) to Chicken (Noodles).",
        ),
        (("Chicken",), ("Chicken", "Slaw"), "Added Slaw."),
        (("Chicken", "Slaw"), ("Chicken",), "Removed Slaw."),
        (("Chicken",), ("Chicken",), "Your lunch proposal changed."),
    ],
)
def test_one_changed_day_names_only_what_changed(
    daily_job, capsys, before, after, summary
):
    proposals, osascript = daily_job
    proposals.return_value = [core.ProposalChange(MONDAY, before, after)]

    assert daily.main() == 0
    proposals.assert_called_once_with()
    osascript.assert_called_once()
    assert osascript.call_args.args[0] == [
        "/usr/bin/osascript",
        "-",
        "fuelr · Mon 14 Dec",
        f"{summary} Run fuelr propose to review.",
    ]
    assert capsys.readouterr() == ("", "")


def test_menu_names_are_arguments_to_a_fixed_script(daily_job):
    proposals, osascript = daily_job
    item = 'Chef’s "Salt & Pepper" Chicken\nwith\x00Rice'
    proposals.return_value = [core.ProposalChange(MONDAY, None, (item,))]

    assert daily.main() == 0
    arguments = osascript.call_args.args[0]
    assert 'Chef’s "Salt & Pepper" Chicken with Rice' in arguments[-1]
    options = osascript.call_args.kwargs
    assert "Chef" not in options["input"]
    assert "display notification (item 2 of argv)" in options["input"]
    assert not options.get("shell")
    assert options["check"] and options["capture_output"]
    assert options["timeout"] > 0


def test_new_days_share_one_notification(daily_job):
    proposals, osascript = daily_job
    proposals.return_value = [
        core.ProposalChange(MONDAY, None, ("Pasta",)),
        core.ProposalChange(TUESDAY, None, ("Fish",)),
        core.ProposalChange(WEDNESDAY, None, ("Salad",)),
    ]

    assert daily.main() == 0
    osascript.assert_called_once()
    assert osascript.call_args.args[0][-1] == (
        "3 new lunch days (Mon 14 Dec, Tue 15 Dec, and Wed 16 Dec). "
        "Run fuelr propose to review."
    )


def test_a_replacement_is_named_even_when_a_new_day_opens(daily_job):
    proposals, osascript = daily_job
    proposals.return_value = [
        core.ProposalChange(MONDAY, None, ("Soup",)),
        core.ProposalChange(TUESDAY, ("Chicken",), ("Fish",)),
    ]

    assert daily.main() == 0
    osascript.assert_called_once()
    assert osascript.call_args.args[0][-2:] == [
        "fuelr · Tue 15 Dec",
        "Switched from Chicken to Fish. 1 new lunch day (Mon 14 Dec). "
        "Run fuelr propose to review.",
    ]


def test_multiple_replacements_share_one_summary_with_new_days(daily_job):
    proposals, osascript = daily_job
    proposals.return_value = [
        core.ProposalChange(MONDAY, ("Pasta",), ("Soup",)),
        core.ProposalChange(TUESDAY, ("Chicken",), ("Fish",)),
        core.ProposalChange(WEDNESDAY, None, ("Salad",)),
    ]

    assert daily.main() == 0
    osascript.assert_called_once()
    assert osascript.call_args.args[0][-1] == (
        "2 proposals changed (Mon 14 Dec and Tue 15 Dec). "
        "1 new lunch day (Wed 16 Dec). Run fuelr propose to review."
    )


@pytest.mark.parametrize(
    ("error", "command"),
    [
        (core.NotSignedIn("private details"), "fuelr login"),
        (feedr.SignInRequired("private details"), "fuelr login"),
        (RuntimeError("private details"), "fuelr propose"),
    ],
)
def test_failed_check_suggests_a_command_without_leaking_details(
    daily_job, capsys, error, command
):
    proposals, osascript = daily_job
    proposals.side_effect = error

    assert daily.main() == 1
    proposals.assert_called_once_with()
    osascript.assert_called_once()
    assert command in osascript.call_args.args[0][-1]
    assert "private details" not in str(osascript.call_args)
    assert capsys.readouterr() == ("", "")


@pytest.mark.parametrize(
    "error",
    [
        OSError("private details"),
        subprocess.TimeoutExpired("private details", 10),
        subprocess.CalledProcessError(1, "private details"),
    ],
)
@pytest.mark.parametrize("failed_check", [True, False])
def test_failed_notification_is_reported_once(daily_job, capsys, error, failed_check):
    proposals, osascript = daily_job
    if failed_check:
        proposals.side_effect = RuntimeError("private details")
    else:
        proposals.return_value = [core.ProposalChange(MONDAY, None, ("Soup",))]
    osascript.side_effect = error

    assert daily.main() == 1
    proposals.assert_called_once_with()
    osascript.assert_called_once()
    assert capsys.readouterr() == ("", "fuelr could not show a macOS notification.\n")
