"""Checks lunch proposals once for the daily macOS job."""

import subprocess
import sys
from collections import Counter

from fuelr import core, feedr

_NOTIFICATION_SCRIPT = """\
on run argv
    display notification (item 2 of argv) with title (item 1 of argv)
end run
"""


def _describe_change(change: core.ProposalChange) -> str:
    """Names the items that changed, including a new choice on the same main."""
    if not change.after:
        if change.before:
            return f"No replacement is available for {change.before[0]}."
        return "No lunch could be proposed."
    if not change.before:
        return f"Proposed {change.after[0]}."

    before = Counter(change.before)
    after = Counter(change.after)
    removed = " + ".join((before - after).elements())
    added = " + ".join((after - before).elements())
    if removed and added:
        return f"Switched from {removed} to {added}."
    if removed:
        return f"Removed {removed}."
    if added:
        return f"Added {added}."
    return "Your lunch proposal changed."


def _describe_days(changes: list[core.ProposalChange]) -> str:
    """Names each day to review, even when two weeks have open lunch days."""
    days = [f"{change.day:%a} {change.day.day} {change.day:%b}" for change in changes]
    if len(days) <= 2:
        return " and ".join(days)
    return ", ".join(days[:-1]) + f", and {days[-1]}"


def _describe_changes(changes: list[core.ProposalChange]) -> tuple[str, str]:
    """Gives the title and message of one notification for the whole run."""
    replacements = [change for change in changes if change.before is not None]
    new_days = [change for change in changes if change.before is None]
    title = "fuelr · Lunch proposals"
    summary = []
    # Describe the replacement even when a new week's menu has appeared
    # on the same day.
    if len(changes) == 1 or len(replacements) == 1:
        (change,) = replacements or changes
        title = f"fuelr · {_describe_days([change])}"
        summary.append(_describe_change(change))
    elif replacements:
        days = _describe_days(replacements)
        summary.append(f"{len(replacements)} proposals changed ({days}).")
    if len(changes) > 1 and new_days:
        count = len(new_days)
        noun = "day" if count == 1 else "days"
        summary.append(f"{count} new lunch {noun} ({_describe_days(new_days)}).")
    message = " ".join(summary).replace("\x00", " ")
    return title, f"{' '.join(message.split())} Run fuelr propose to review."


def main() -> int:
    """Checks the menu and notifies the user only of changes or a failed check."""
    try:
        changes = core.daily_proposals()
    except core.NotSignedIn, feedr.SignInRequired:
        title = "fuelr · Sign in to Feedr"
        message = "Run fuelr login to resume daily lunch checks."
        status = 1
    except Exception:
        # A server's error can include part of an API key. Leave the details
        # out of the notification and the output that launchd can record.
        title = "fuelr · Lunch check failed"
        message = "Run fuelr propose to check your lunches and see what went wrong."
        status = 1
    else:
        if not changes:
            return 0
        title, message = _describe_changes(changes)
        status = 0

    # Pass names from the menu as arguments. A quote in a vendor's item name
    # must never be read as part of the AppleScript.
    try:
        subprocess.run(
            ["/usr/bin/osascript", "-", title, message],
            input=_NOTIFICATION_SCRIPT,
            text=True,
            capture_output=True,
            check=True,
            timeout=10,
        )
    except OSError, subprocess.SubprocessError, ValueError:
        print("fuelr could not show a macOS notification.", file=sys.stderr)
        return 1
    return status


if __name__ == "__main__":
    raise SystemExit(main())
