"""Calories and macros for one serving, and for a whole lunch."""

import math
from dataclasses import dataclass

from fuelr import feedr

_KCAL_PER_GRAM = {"protein_g": 4, "carbs_g": 4, "fat_g": 9}


@dataclass(frozen=True)
class Nutrition:
    """The amounts in a serving or a lunch, with the estimates marked."""

    kcal: float
    protein_g: float
    carbs_g: float
    fat_g: float
    estimated: frozenset[str]

    def __post_init__(self) -> None:
        for amount in (self.kcal, self.protein_g, self.carbs_g, self.fat_g):
            if type(amount) not in (float, int) or not 0 <= amount < math.inf:
                raise ValueError("A nutrient amount must be finite and nonnegative.")

    def for_quantity(self, quantity: int) -> Nutrition:
        """Gives the amounts for all servings of this item or option choice."""
        return Nutrition(
            self.kcal * quantity,
            self.protein_g * quantity,
            self.carbs_g * quantity,
            self.fat_g * quantity,
            self.estimated,
        )


@dataclass(frozen=True)
class ItemNutrition:
    """The amounts for the item and for each choice, in the order of the choices."""

    item: Nutrition | None
    choices: tuple[Nutrition | None, ...]


@dataclass(frozen=True)
class LunchNutrition:
    """The amounts for the picks and the items the user keeps, in proposal order."""

    picks: tuple[ItemNutrition, ...] = ()
    kept: tuple[ItemNutrition, ...] = ()

    @property
    def total(self) -> Nutrition | None:
        """Gives a total only when the lunch has figures for every item and choice."""
        if not self.picks and not self.kept:
            return None
        kcal = protein = carbs = fat = 0.0
        estimated = set()
        for row in self.picks + self.kept:
            for figures in (row.item, *row.choices):
                if figures is None:
                    return None
                kcal += figures.kcal
                protein += figures.protein_g
                carbs += figures.carbs_g
                fat += figures.fat_g
                estimated.update(figures.estimated)
        return Nutrition(kcal, protein, carbs, fat, frozenset(estimated))


def figures_to_estimate(details: feedr.ItemDetails) -> list[str]:
    """Names just the figures the vendor has left out.

    When the vendor gives calories, the model divides the calories between
    the missing macros. With only one missing macro the division is known.
    """
    missing = [name for name in _KCAL_PER_GRAM if getattr(details, name) is None]
    if details.kcal is None:
        return ["kcal", *missing]
    if details.kcal == 0 or len(missing) <= 1:
        return []
    return [name.removesuffix("_g") + "_share" for name in missing]


def nutrition_of_serving(details: feedr.ItemDetails, estimates: dict) -> Nutrition:
    """Keeps the vendor's figures and works out the missing figures."""
    kcal = details.kcal if details.kcal is not None else estimates["kcal"]
    estimated = {"kcal"} if details.kcal is None else set()
    grams = {}
    missing = []
    for name in _KCAL_PER_GRAM:
        amount = getattr(details, name)
        if amount is None:
            estimated.add(name)
            if details.kcal is None:
                amount = estimates[name]
            else:
                missing.append(name)
                continue
        grams[name] = amount

    if missing:
        # The shares can add up to e.g. 99 after rounding. Divide by the
        # sum so that converting the grams back to calories gives Feedr's
        # calories. Do not round the grams until the lunch is printed.
        remaining = max(
            0,
            kcal - sum(amount * _KCAL_PER_GRAM[name] for name, amount in grams.items()),
        )
        shares = {
            name: estimates.get(name.removesuffix("_g") + "_share", 1)
            for name in missing
        }
        total = sum(shares.values())
        if not math.isfinite(total) or (remaining and not total):
            raise ValueError("The shares must divide the remaining calories.")
        for name, share in shares.items():
            grams[name] = (
                (share / total) * remaining / _KCAL_PER_GRAM[name] if total else 0
            )
    return Nutrition(kcal=kcal, estimated=frozenset(estimated), **grams)
