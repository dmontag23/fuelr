# How should fuelr balance nutrition goals?

**Decision for [scenario 54](../user-stories.md#case-54).** Each goal narrows the choice. When several lunches come close on every goal, compare them in priority order. [How the planner chooses lunch](../application-logic.md#which-lunch-wins)

## What changes for lunch?

With **exact ties**, the second goal decides only when two lunches match the first equally well. **A fixed trade** accepts up to a 10% loss on the first goal for at least a 10% gain on the second, then picks the best second result. **Shortlisting** gives each goal a turn and lets the highest priority settle close calls.

| Vendor     |        Exact ties |     A fixed trade | Shortlist by priority |
| ---------- | ----------------: | ----------------: | --------------------: |
| Yolk       |   50 g · 785 kcal |   47 g · 627 kcal | **49.7 g · 649 kcal** |
| Baked Bird | 50 g · 1,105 kcal | 45.4 g · 765 kcal | **47.7 g · 829 kcal** |
| atis       |   624 kcal · 15 g |   735 kcal · 40 g |   **735 kcal · 40 g** |

**Aim for 50 g protein → Minimise calories.** At Yolk, missing by 0.3 g saves 136 kcal. Dropping to 47 g saves only another 22 kcal. At Baked Bird, adding cucumbers to the wrap brings it 2.3 g closer to the target for 64 kcal.

**Aim for 650 kcal → Maximise protein.** At atis, the 624 kcal lunch is closer to 650. The 735 kcal lunch is 59 kcal further from the target but adds 25 g of protein.

## How the shortlist works

Start with lunches that respect the user’s choices, dietary restrictions, and credit limit. If the first goal is a number, [check estimates against published totals](nutrition-estimates.md#when-should-an-estimate-change-lunch) before setting any limits. For each goal, compare only the lunches still in the running. This follows the [principle of optimising goals in priority order](https://docs.gurobi.com/projects/optimizer/en/current/features/multiobjective.html#hierarchical-objectives).

- **Aim for** starts with the smallest gap to the target. Allow that gap to grow by up to 10% of the target. At atis, the smallest gap is 26 kcal. Add 65 kcal for a maximum gap of 91 kcal.
- **Maximise** keeps lunches with at least 90% of the highest amount left.
- **Minimise** keeps lunches with at most 110% of the lowest amount left.

Later goals can only narrow the shortlist. Compare the finalists in the original priority order, this time without an allowance.

This changes some **Maximise protein → Minimise calories** choices too. Suppose the highest-protein lunch has 800 kcal and the lowest calorie count on the shortlist is 725. The 800 kcal lunch exceeds the new limit of 797.5 kcal. The fixed trade would keep it because the saving falls short of 10%.

## Can a third goal change the result?

At Eat Activ, **Aim for 50 g protein → Minimise calories** keeps lunches with 45–55 g protein, then those with at most 664.4 kcal. Both lunches qualify. The steak wins on protein.

| Lunch                    | Protein | Calories |  Carbs |
| ------------------------ | ------: | -------: | -----: |
| Steak                    |    50 g | 604 kcal | 58.8 g |
| Tuna with nuts and seeds |  47.8 g | 658 kcal | 36.6 g |

Adding **Minimise carbs** selects the tuna. It gives up 2.2 g of protein and adds 54 kcal to cut 22.2 g of carbs.

**Why the full menu gives a different answer.** The comparison excluded labels with large discrepancies. On the full Eat Activ menu, Grilled Halloumi lists 51 kcal, but its macros imply 108.2 kcal. fuelr [flags the discrepancy](nutrition-estimates.md#can-a-model-fix-a-bad-label) and uses the published figures. Adding it to the Activ Goats Cheese Salad gives 51 g protein, 626 kcal, and 33.2 g carbs for £14.90. That puts the carb limit at 36.52 g, just below the tuna’s 36.6 g. The salad wins.

Across ten sets of goals on 18 menus, the third and fourth goals changed **0 of 180 lunches** when they only broke exact ties. Shortlisting for every goal changed **61**. Both higher priorities got worse in **41**, including the steak example.

Across another 2,160 comparisons (five sets of four goals × 24 priority orders × 18 menus), adding goals never widened an earlier limit.

## Why 10%?

The test used [18 menus from 12 vendors](nutrition-estimates.md#what-happens-with-several-goals-and-menu-options), £18 credit, and no dietary restrictions. Each menu had [13 targets](nutrition-estimates.md#test-design). The second goal was to minimise calories after a target in grams, or maximise protein after a calorie target. The mean gap gives each nutrient equal weight. Savings and gains are relative to exact ties and include unchanged lunches.

| Rule                 | Mean gap to first target | Calories saved (180 cases) | Extra protein (54 cases) |
| -------------------- | -----------------------: | -------------------------: | -----------------------: |
| Exact ties           |                    14.0% |                     0 kcal |                      0 g |
| A fixed trade        |                    17.0% |                   153 kcal |                   14.9 g |
| Shortlist at 5%      |                    15.1% |                   121 kcal |                   10.0 g |
| **Shortlist at 10%** |                **16.3%** |               **149 kcal** |               **14.0 g** |
| Shortlist at 15%     |                    17.1% |                   164 kcal |                   13.9 g |

At 5%, the 624 kcal lunch won at atis. At 15%, all three opening examples stayed the same as at 10%, but the average miss grew.

**Maximise protein → Minimise calories.** Compared with exact ties, shortlisting changed 8 of 18 lunches. Those eight saved 177 kcal on average for 3.1 g less protein. The [fixed trade](nutrition-estimates.md#how-much-protein-is-worth-giving-up-for-fewer-calories) saved 207 kcal for 5.2 g. Shortlisting kept more of the first priority while still giving the second a say.

**Two numeric goals.** Across 2,268 comparisons (126 pairs per menu), both results came within 10% of their targets 199 times with exact ties, 641 with the shortlist, and 702 with the fixed trade. The shortlist kept the first result within 10% more often than the fixed trade did (1,387 vs 1,352).

**Estimates.** For a numeric first goal, the test screened each estimate using the [published total comparison](nutrition-estimates.md#when-should-an-estimate-change-lunch) before shortlisting. Across 3,705 comparisons against withheld labels, the first target’s mean gap was 23.84% with exact ties, 24.76% with the shortlist, and 27.79% with the shortlist and no screening. Of the 1,723 lunches that changed with screening, 1,600 improved on the second goal, and 49 got worse on both.

Several menus repeated the same dishes. These comparisons show which lunches each rule picks. They cannot establish what most users prefer.
