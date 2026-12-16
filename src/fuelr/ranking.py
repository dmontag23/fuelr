"""Compares the amounts in possible lunches with the user's nutrition goals."""

import math
from collections.abc import Callable, Sequence
from itertools import groupby
from statistics import fmean

from fuelr import feedr
from fuelr.goals import Goal
from fuelr.nutrition import ItemNutrition, LunchNutrition, Nutrition


def _priorities(
    standing: tuple[Goal, ...], for_day: tuple[Goal, ...]
) -> list[tuple[Goal, ...]]:
    """A goal for today replaces the standing goal for the same nutrient."""
    replaced = {goal.nutrient for goal in for_day}
    remaining = [goal for goal in standing if goal.nutrient not in replaced]
    priorities = []
    # Even the last priority for the day comes before the first standing one.
    for goals in (for_day, remaining):
        ordered = sorted(goals, key=lambda goal: goal.priority)
        for _, group in groupby(ordered, key=lambda goal: goal.priority):
            priorities.append(tuple(group))
    return priorities


class Ranking:
    """Uses the same lunch amounts for mains, choices, and additions to a lunch."""

    def __init__(
        self,
        standing: tuple[Goal, ...],
        for_day: tuple[Goal, ...],
        mains: list[Nutrition],
        figures_for_pick: Callable[[feedr.OrderItem], ItemNutrition],
        kept: tuple[ItemNutrition, ...],
    ):
        self._priorities = _priorities(standing, for_day)
        self._figures_for_pick = figures_for_pick
        self._kept = kept
        self._amounts = {}
        for group in self._priorities:
            for goal in group:
                amount = goal.lunch_amount
                if amount is None:
                    values = [getattr(main, goal.nutrient) for main in mains]
                    amount = fmean(values) if values else 0
                # A day can have no main, or no main with e.g. any fat. In
                # that case compare grams directly when choosing a side.
                self._amounts[goal.nutrient] = amount or 1

    def total(self, picks: Sequence[feedr.OrderItem]) -> Nutrition | None:
        """Counts the items the user keeps in every comparison of whole lunches."""
        return LunchNutrition(
            tuple(self._figures_for_pick(pick) for pick in picks), self._kept
        ).total

    def _score(self, goal: Goal, figures: Nutrition) -> float:
        share = getattr(figures, goal.nutrient) / self._amounts[goal.nutrient]
        if goal.aim == "maximize":
            return share
        if goal.aim == "minimize":
            return -share
        return -abs(share - 1)

    def _cutoff(self, index: int, best: float) -> float:
        # Only a lower priority can trade away up to 10% of the best
        # score. Take the absolute value because a penalty is negative.
        if index + 1 == len(self._priorities):
            return best
        return best - abs(best) * 0.1

    def best[T](
        self, candidates: Sequence[T], key: Callable[[T], Sequence[feedr.OrderItem]]
    ) -> T:
        """Chooses the best lunch, taking the first in the event of a tie.

        The caller puts candidates in the order to use when the goals tie,
        e.g. mains from the highest price to the lowest. A choice can be
        missing its figures if the vendor just added it. Prefer a known
        lunch to guessing that the new choice adds no calories.
        """
        known = [
            (candidate, total)
            for candidate in candidates
            if (total := self.total(key(candidate))) is not None
        ]
        if not known:
            return candidates[0]
        for index, group in enumerate(self._priorities):
            if len(known) == 1:
                break
            scores = [
                sum(self._score(goal, total) for goal in group) for _, total in known
            ]
            cutoff = self._cutoff(index, max(scores))
            known = [
                pair
                for pair, score in zip(known, scores, strict=True)
                if score >= cutoff or math.isclose(score, cutoff, abs_tol=1e-12)
            ]
        return known[0][0]

    def improvement(
        self, current: list[feedr.OrderItem], alternative: list[feedr.OrderItem]
    ) -> tuple[str, float, bool] | None:
        """Names the nutrient that most favours a switch at the deciding priority."""
        before = self.total(current)
        after = self.total(alternative)
        if before is None or after is None:
            return None
        for index, group in enumerate(self._priorities):
            old = sum(self._score(goal, before) for goal in group)
            new = sum(self._score(goal, after) for goal in group)
            cutoff = self._cutoff(index, max(old, new))
            if min(old, new) >= cutoff or math.isclose(
                min(old, new), cutoff, abs_tol=1e-12
            ):
                continue
            if old > new:
                return None
            goal = max(
                group, key=lambda g: self._score(g, after) - self._score(g, before)
            )
            name = goal.nutrient
            return (
                name,
                getattr(after, name) - getattr(before, name),
                name in before.estimated or name in after.estimated,
            )
        return None
