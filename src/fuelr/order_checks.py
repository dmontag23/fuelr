"""Checks items already ordered against the user's updated Feedr profile."""

from dataclasses import dataclass
from datetime import date

import httpx

from fuelr import feedr, picker


@dataclass(frozen=True)
class OrderWarning:
    """An item or order the user should review on Feedr."""

    day: date | None
    item_name: str | None
    reason: str
    request_failed: bool = False


def check_orders(
    http: httpx.Client, session: feedr.Session, user: feedr.CanteenUser
) -> list[OrderWarning]:
    """Checks every order on Feedr, even after ordering has closed.

    Feedr lists the items actually ordered, including items added on the
    website. The saved proposal can contain changes the user has yet to
    approve. Stock and remaining credit no longer matter for these items.
    """
    if not user.allergens and not user.required_dietary_labels:
        return []
    warnings = []
    for lunch_day in user.lunch_days:
        if not lunch_day.has_order:
            continue
        # One unreadable menu must not hide a conflict on another day.
        try:
            menu = feedr.day_menu(http, session, lunch_day)
        except feedr.FeedrError, httpx.HTTPError:
            warnings.append(
                OrderWarning(
                    None, None, "fuelr could not read the order.", request_failed=True
                )
            )
            continue
        if menu is None:
            # Only the delivery slot gives the local day of the order.
            warnings.append(
                OrderWarning(None, None, "Feedr has no menu for this order.")
            )
            continue
        day = menu.delivery_day(user.timezone)
        if not menu.ordered_items:
            warnings.append(
                OrderWarning(day, None, "Feedr did not list the items in this order.")
            )
        for ordered in menu.ordered_items:
            matches = [item for item in menu.items if item.core_id == ordered.core_id]
            if len(matches) != 1:
                warnings.append(
                    OrderWarning(
                        day,
                        ordered.name,
                        "fuelr could not match this item to the menu.",
                    )
                )
                continue
            (item,) = matches
            if reason := _profile_warning(item, user):
                warnings.append(OrderWarning(day, ordered.name, reason))
            if not ordered.option_choice_names:
                continue
            # Feedr gives only the names of the ordered choices. A name
            # that appears twice could refer to choices with different
            # allergen information, so never guess which one was ordered.
            try:
                groups = (
                    feedr.option_groups(http, session, item)
                    if item.has_option_groups
                    else []
                )
            except feedr.FeedrError, httpx.HTTPError:
                warnings.append(
                    OrderWarning(
                        day,
                        ordered.name,
                        "fuelr could not check the options.",
                        request_failed=True,
                    )
                )
                continue
            for name in ordered.option_choice_names:
                choices = [
                    choice
                    for group in groups
                    for choice in group.choices
                    if choice.name == name
                ]
                reason = (
                    _profile_warning(choices[0], user)
                    if len(choices) == 1
                    else "fuelr could not match this choice to a single menu option."
                )
                if reason:
                    warnings.append(
                        OrderWarning(day, f"{ordered.name} ({name})", reason)
                    )
    return warnings


def _profile_warning(
    item: feedr.MenuItem | feedr.OptionChoice, user: feedr.CanteenUser
) -> str | None:
    reason = picker.find_reason_about_allergens(item.allergens, user)
    if reason is picker.ReasonItemIsLeftOut.CONTAINS_ALLERGEN_OF_USER:
        names = [
            name
            for key, name in feedr.ALLERGEN_NAMES_IN_WEB_APP.items()
            if key in user.allergens and item.allergens and key in item.allergens
        ]
        return f"The vendor lists {', '.join(names)} among the allergens."
    if reason is picker.ReasonItemIsLeftOut.HAS_NO_ALLERGEN_DATA:
        return "The vendor gave no allergen information."
    if reason is picker.ReasonItemIsLeftOut.HAS_ALLERGEN_NAME_UNKNOWN_TO_FUELR:
        return "fuelr does not recognise one of the listed allergens."
    if missing := user.required_dietary_labels - item.dietary_labels:
        labels = [
            name
            for key, name in feedr.DIETARY_NAMES_IN_WEB_APP.items()
            if key in missing
        ]
        return f"The vendor's dietary labels do not include {', '.join(labels)}."
    return None
