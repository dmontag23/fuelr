"""Nutrition goals shared by the profile and the lunch of one day."""

import math
from dataclasses import dataclass

GOAL_NUTRIENTS = ("kcal", "protein_g", "carbs_g", "fat_g")
GOAL_AIMS = ("minimize", "maximize", "target")


@dataclass(frozen=True)
class Goal:
    """One of the user's goals, e.g. to eat 150 g of protein a day.

    Priority 1 comes first. Goals can share a priority.
    """

    nutrient: str
    aim: str
    daily_amount: int | float | None
    priority: int

    def __post_init__(self) -> None:
        if self.nutrient not in GOAL_NUTRIENTS:
            raise ValueError("Unknown nutrient")
        if self.aim not in GOAL_AIMS:
            raise ValueError("Unknown aim")
        if type(self.priority) is not int or self.priority < 1:
            raise ValueError("A priority must be a positive integer")
        amount = self.daily_amount
        if amount is None:
            if self.aim == "target":
                raise ValueError("A target needs a daily amount")
        elif type(amount) not in (int, float) or not 0 < amount < math.inf:
            raise ValueError("A daily amount must be a positive, finite number")

    @property
    def lunch_amount(self) -> float | None:
        """One third of the daily amount, when the user has given an amount."""
        return self.daily_amount / 3 if self.daily_amount is not None else None
