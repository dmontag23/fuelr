# Estimating missing nutrition and choosing lunch

29–30 December 2026 · [Six-model pilot](nutrition-pilot.md) · [All 16 models](#model-results) · [Test design](#test-design)

**Use GPT-6.2 Sol with low reasoning effort.** Across 941 lunch choices, Sol reduced the average gap to the user’s goal from Luna’s 31.0% to 29.0%. Gemini 4 Carbon scored 28.8%, but the winner changed when each restaurant counted equally. Sol works with fuelr’s OpenAI integration and completed six menus within the eight-second deadline in three trials.

**How fuelr uses the numbers makes a bigger difference than which finalist supplies them.** For a [numeric target](#when-should-an-estimate-change-lunch), requiring a clear improvement before replacing a lunch with published figures cut Sol’s mean gap from 29.0% to 25.9%. A [follow-up study](goal-priorities.md) found that narrowing the choice at each goal lets the third and fourth goals influence lunch, too.

Estimates are optional for the installation. Each user gets the same behaviour without having to configure a model. Without a key, or if the model fails, fuelr keeps Feedr’s figures and leaves missing amounts unavailable. The user sees **~** beside estimates.

[Lunch examples](#what-would-the-user-get-for-lunch) · [Vendor research](#should-fuelr-search-restaurant-websites) · [Label checks](#can-a-model-fix-a-bad-label) · [Speed and cost](#can-parallel-calls-keep-slack-responsive) · [Condiments](#should-a-model-identify-condiments) · [All four nutrients](#how-accurate-were-individual-servings)

## Do estimates actually help?

**Both planners see the same gaps.** One leaves them blank. The other can fill them with estimates. The test then looks up the withheld figures to see which lunch came closer.

For a 45 g protein goal, a lunch listed at 36 g misses by 9 g, or 20%. The table averages that percentage across cases, giving calories, protein, carbs, and fat equal weight. Lower is better. This measures the lunch the planner chose. Individual food estimates are scored separately.

| What fuelr could see                |   Cases | Leave gaps blank |      Luna |       Sol |    Carbon |
| ----------------------------------- | ------: | ---------------: | --------: | --------: | --------: |
| No nutrition figures                |     177 |            49.4% |     39.0% |     36.8% |     36.2% |
| Calories only, with a goal in grams |     120 |            52.9% |     37.4% |     30.2% |     30.7% |
| Figures for sides and drinks only   |     145 |            48.4% |     34.1% |     32.0% |     32.4% |
| Figures for mains only              |     145 |            16.3% |     17.1% |     16.2% |     16.3% |
| Figures for alternating items       |     354 |        **24.5%** |     30.4% |     29.8% |     29.1% |
| **All cases**                       | **941** |        **35.0%** | **31.0%** | **29.0%** | **28.8%** |

The table averages three runs per model. The 941 cases reuse dishes across 19 menus. The results measure agreement with labels. Actual portions can differ. With every tested figure visible, the gap was still 14.8% because the menu and budget limit what the user can get.

Two examples from Sol’s first run show why coverage matters.

- **No protein figures at Olive + Squash.** Without estimates, fuelr chose the Mapo Tofu Bowl (27.02 g). Sol estimated 44 g for the Chicken Tahini Bowl. Its label said 49.91 g. For a 45 g goal, the miss fell from about 18 g to 5 g.
- **Some protein figures at Papa-Dum.** For the same goal, the Paneer Tikka Wrap already had 38.7 g. Sol estimated 39 g for Chicken Masala Curry. For a predicted gain of just 0.3 g, fuelr switched to a dish that actually listed 27.4 g.

## What about genuinely missing figures?

Across 175 Feedr lunch dates covering 43 vendors, **83 had no calories for any main** and 102 had no main with all four figures. Hiding known labels makes a fair comparison possible, but restaurants that publish nothing may cook or portion food differently. The examples below use actual gaps.

**Franco Manca.** Feedr listed calories for two of eight pizzas. With an 800 kcal goal, the planner chose the 1,380 kcal Mezzaluna without estimates. Luna, Sol, and Carbon picked the Margherita. The [restaurant menu](https://www.francomanca.co.uk/menu/) lists it at 784 kcal. That’s encouraging, though the office recipe could differ. The Tre Porcellini illustrates the risk at 1,593 kcal on Feedr and 1,358 on the restaurant menu.

**Packaged foods.** Eleven missing entries could be matched to the manufacturer’s UK pack size. Sol’s average absolute misses were 4.3 kcal, 0.23 g protein, 1.34 g carbs, and 0.25 g fat. Luna did better on calories at 2.4 kcal. Six drinks and five bars are much easier to identify than a restaurant serving. The [pack comparisons](#pack-sources) stay out of the planner scores.

## When should an estimate change lunch?

The same three runs of Sol were scored under four rules and a baseline with no estimates. The last two columns are average counts out of 941 cases, rounded to whole numbers. “Worse” compares the choice with leaving missing figures blank.

| Decision for a numeric goal                                  |  Mean gap | Within 10% of goal | Worse |
| ------------------------------------------------------------ | --------: | -----------------: | ----: |
| Leave missing figures blank                                  |     35.0% |                319 |     — |
| Treat estimates like published amounts                       |     29.0% |                320 |   329 |
| Use estimates only if no fully labelled lunch is available   |     27.1% |                367 |   125 |
| Keep the fully labelled lunch if it’s within 10% of the goal |     26.9% |            **398** |   206 |
| Require a clear improvement before switching                 | **25.9%** |                383 |   171 |

“Fully labelled” means the whole lunch has a published amount for the nutrient being compared. This test compared the closest estimate with the best fully labelled lunch. The estimate had to reduce the gap by **more than a quarter of the amount estimated for that nutrient**. The [planner](../application-logic.md#which-lunch-wins) applies that check to each candidate when the first goal is a numeric target. If every total is estimated, all of them can compete. The user still sees the original figures.

In the Papa-Dum example, a gain of 0.3 g falls short of the 9.75 g margin on an estimated 39 g. The wrap wins. The margin sets a threshold for changing lunch. It tells us nothing about the range in which the true value falls. Using an eighth or half also helped (26.3% and 26.1%). In another 1,416 cases, the test hid roughly one in four foods, then reversed which foods were hidden. With fewer gaps the rule was level with leaving blanks (19.1% each). With more gaps it improved the score from 33.6% to 27.5%.

**Does the result depend on the model?** The same rule helped all five finalists. With the margin, the average gaps were 25.9% for Sol, 26.0% for Terra, 26.1% for Carbon and Astra, and 27.8% for Luna. The differences among the top four are small.

**[Scenario 12](../user-stories.md#case-12) now favours the £18 Lentil salad.** For a 50 g protein goal, the £15 Chicken bowl with Rice and Extra chicken has ~50 g. Rice and Extra chicken account for an estimated 20 g, so the margin is 5 g. The Lentil salad with Peas, Orange slaw, and Orange juice has a published 49 g. The bowl improves on that by just 1 g.

### What happens with several goals and menu options?

**The 25% rule helped on whole lunches too.** A second test used fresh estimates from Sol and the same 13 targets. After a calorie target the next goal was to maximise protein. After a protein, carbohydrate, or fat target it was to minimise calories. The score measures the first goal against the hidden labels. In this test, the second goal only broke exact ties. The [follow-up study](goal-priorities.md#why-10) measures the cost of giving later goals more influence.

| When can an estimate displace a published total? | Mean gap to the first goal |
| ------------------------------------------------ | -------------------------: |
| Leave missing figures blank                      |                     28.16% |
| Allow any improvement                            |                     28.32% |
| Require more than 12.5% of the estimated portion |                     24.56% |
| **Require more than 25%**                        |                 **23.84%** |
| Require more than 50%                            |                     23.85% |
| Always prefer a published total when available   |                     24.79% |

Of 3,705 comparisons, the 25% rule brought 814 lunches closer and moved 182 further away than treating all figures alike. The rest had the same gap. The 50% rule scored almost identically. A quarter is the smaller change to the way fuelr chooses lunches, and it also worked well in the first test.

**Where the gaps occur matters.** With every main hidden, estimates reduced the mean miss from 44.45% to 34.93%. With only the options hidden, leaving blanks scored 2.50%, the 25% rule scored 2.83%, and accepting every estimate scored 6.66%. The policy reduces the risk of an unnecessary change. It can still make a particular lunch worse.

The test retained 321 priced listings, including 177 mains, from 18 menus across 12 vendors. It required at least two affordable mains with all four figures. It excluded suspect labels and choices whose contribution to the dish was unclear. Of the 321 listings, 47 offered choices, including five that required an answer. Each run allowed £18, assumed stock, and used no dietary restrictions.

For each menu the test hid all figures, just the mains, just the sides and drinks, and each of two alternating sets of foods. Five menus also allowed an options-only test. That gives 95 sets of gaps × 13 targets × three runs. Each nutrient had equal weight in the mean. Many comparisons share the same dishes. This measures the effect of a rule on the test menus, with limited evidence for required choices.

## How much protein is worth giving up for fewer calories?

**The first experiment used a fixed trade.** Start with the highest-protein lunch. Allow at most 10% less protein for at least 10% fewer calories. Pick the lowest-calorie lunch that qualifies. An exact tie on protein goes to the lower calorie count. The [final rule](goal-priorities.md#how-the-shortlist-works) instead measures the calorie limit from the lowest calorie count among the remaining lunches.

Under the fixed trade for **Maximise protein → Minimise calories**, a lunch with 60 g and 800 kcal sets the limits at 54 g and 720 kcal. A 54 g, 720 kcal lunch qualifies. A 53 g, 600 kcal lunch gives up too much protein. A 59 g, 790 kcal lunch saves too few calories. Both lunches need figures for both goals to establish a saving.

On 18 fully labelled menus, adding Minimise calories as an exact tie-breaker changed only two lunches compared with maximising protein alone. The table compares each alternative with that exact tie-breaker. Averages cover only the lunches that changed.

| Maximum protein loss | Minimum calorie saving | Lunches changed | Mean protein given up | Mean calories saved |
| -------------------: | ---------------------: | --------------: | --------------------: | ------------------: |
|                   5% |                    Any |         9 of 18 |                 2.5 g |            102 kcal |
|                  10% |                    Any |         9 of 18 |                 5.2 g |            200 kcal |
|                   5% |                    10% |         5 of 18 |                 2.5 g |            146 kcal |
|              **10%** |                **10%** |     **8 of 18** |             **5.2 g** |        **207 kcal** |

**When some figures were estimates**, the 10% rule changed 165 of 285 choices. Against the withheld labels, those lunches saved an average of 205 kcal for 3.3 g less protein. All 165 saved some calories, 127 met both limits, and 22 lost more than 10% of their protein. Without the minimum saving, 12 of 189 changes saved no calories. The limits apply to the figures available when fuelr prepares the draft. They cannot guarantee what a serving contains.

The 285 choices use the same 95 sets of gaps and three runs as the numeric test. They measure protein followed by calories. The [comparison of goal priorities](goal-priorities.md) covers other combinations.

### What would the user get for lunch?

These examples used the fixed trade and actual menu prices with £18 of employer credit and no dietary restrictions. They include published figures that the controlled comparison excluded and one run of the estimator for missing values. They describe draft orders. No orders were placed in this comparison.

| Vendor        | Exact tie-breaker                                                                                            | With the fixed trade                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Eat Activ     | Activ Goats Cheese Salad, Grilled Chicken Fillet, and Mediterranean Flat Bread · £17.78 · 97.4 g · 925 kcal  | Same salad and chicken, without the bread · £16.53 · 92 g · 780 kcal                      |
| Salad Project | Miso Salmon with Chopped honey mustard chicken and a Barebells protein bar · £17.71 · 76.44 g · 1,119.1 kcal | The SP Caesar with Honey Mustard Chicken and the same bar · £17.71 · 72.63 g · 910.6 kcal |
| Slim Chickens | Honey BBQ Sandwich and Mac & Cheese · £17.42 · ~52 g · 1,174 kcal                                            | Classic Chicken Sandwich and Mac & Cheese · £15.92 · ~48 g · 1,028 kcal                   |

The Eat Activ fillet is also an example of a [label that warrants a warning](#can-a-model-fix-a-bad-label). Its published protein, carbs, and fat imply 276.5 kcal, compared with the listed 205 kcal. Both lunches use the same published figures.

## Which model would make the best lunches?

The four leading models and Luna ran twice more. Each run started with fresh estimates. The last column counts how often all three runs chose the same items, out of 941 cases. The lunch can change even when two picks are similarly close to the target.

| Model           |  Run 1 |  Run 2 |  Run 3 |   Mean | Same lunch all 3 runs |
| --------------- | -----: | -----: | -----: | -----: | --------------------: |
| Gemini 4 Carbon | 28.33% | 29.32% | 28.67% | 28.77% |                   444 |
| GPT-6.2 Sol     | 27.76% | 29.66% | 29.53% | 28.98% |                   453 |
| GPT-6.1 Terra   | 29.12% | 28.44% | 30.02% | 29.20% |                   418 |
| GPT-6.3 Astra   | 28.92% | 29.27% | 29.42% | 29.20% |                   509 |
| GPT-6 Luna      | 31.54% | 31.17% | 30.22% | 30.98% |                   392 |

**How much does the restaurant mix matter?** Giving each restaurant equal weight put Astra first (26.27%), then Terra (26.44%), Sol (26.51%), and Carbon (26.70%). A second check drew 19 restaurants at random 10,000 times, allowing repeats and keeping each restaurant’s cases together. Sol beat Carbon in 40% of those samples and Luna in 97%. Requiring the clear improvement above helped Sol in all 10,000 samples. This checks sensitivity to the restaurants already tested. It can’t predict performance at a new restaurant.

- **Does extra reasoning or a second opinion help?** One run of Sol at medium effort scored 29.71%. Averaging each estimate from Sol, Carbon, and Astra scored 28.43% over three rounds. That small gain would need three model calls per batch and two providers.
- **What about Maximise and Minimise?** A separate test compared the amount of one nutrient in the selected lunch across 291 cases per run. Across three runs, Sol improved 605 maximisation choices and worsened 112. It improved 358 minimisation choices and worsened 108. The remaining 156 and 407 tied, respectively. These tests are separate from the numeric targets above.

## Can parallel calls keep Slack responsive?

With the eight-second deadline lifted, Sol took 13.4–14.4 seconds for the same six menus with eight simultaneous requests, and 9.5–11.3 seconds with 12. The chosen settings allow up to 20 simultaneous requests across a running instance, 12 foods per request, and eight seconds per refresh. The timing test covered one refresh at a time. Multiple users requesting different menus can exhaust the time available.

With the instruction to [respect exclusions](#should-fuelr-search-restaurant-websites) and a 2,400-token output limit, three fresh runs through fuelr’s OpenAI client took **5.60, 5.21, and 5.29 seconds**. Of 236 foods, 236, 235, and 236 had all four figures. No published amount changed. Reading the same menus again took about 1 ms from the in-memory cache. Three further uncached runs completed all 236 entries in 6.15, 5.58, and 5.51 seconds.

For comparison, these are separate API tests on the same 236 incomplete entries across six menus, using 20 requests and the original instruction. Counts include valid responses with intentionally blank fields.

| Model           | Seconds per run | Foods returned in 8 s | Approx. cost per run |
| --------------- | --------------: | --------------------: | -------------------: |
| Gemini 4 Carbon |  6.7, 7.1, 23.7 |         236, 236, 228 |               $0.189 |
| GPT-6.2 Sol     |   5.4, 5.5, 6.0 |         236, 236, 236 |               $0.092 |
| GPT-6.1 Terra   |   5.6, 5.9, 5.3 |         236, 236, 236 |               $0.042 |
| GPT-6.3 Astra   |   6.4, 6.6, 7.2 |         224, 224, 224 |               $0.320 |
| GPT-6 Luna      |   2.6, 2.6, 2.4 |         224, 224, 224 |               $0.004 |

Luna and Astra repeatedly lost one batch containing “Remove sauces” and “Remove cheese”. A diagnostic run found negative calories. The app’s stricter schema forbids negative amounts. Luna returned valid batches with the app’s SDK in three separate runs at the pilot settings.

Costs use observed token counts and [OpenAI](https://developers.openai.com/api/docs/pricing) and [Gemini](https://aistudio.google.com/docs/pricing) rates, before gateway adjustments. The timings include the network path. OpenAI ran directly and Gemini through a gateway, so Carbon’s slow run can’t be attributed to the model alone.

## Should fuelr search restaurant websites?

**fuelr uses only the menu text and figures from Feedr.** The model gets the name, category, menu description (including any weights or ingredients supplied), and published nutrition. It gets no restaurant name, account information, restrictions, or goals. Sol can use [web search](https://developers.openai.com/api/docs/guides/tools-web-search) when a request explicitly enables it.

Three alternatives were tested.

- **Name the restaurant.** On six unlabelled Franco Manca pizzas, adding the vendor cut Sol’s average calorie miss against the public menu from 82 to 59 kcal. Across the wider planner test it didn’t help consistently. Two runs with vendor names averaged 29.4%, against 29.0% without.
- **Search official sources.** On 53 dishes across nine vendors, Sol found 13 potential per-serving matches. Seven were [pizzas](https://www.francomanca.co.uk/menu/), four were [bagels](https://www.bbagel.co.uk/_files/ugd/427cce_918ccf61474546619c22dcc3828916d1.pdf?index=true#page=2), one was a [Caesar bowl](https://www.saladproject.co.uk/pages/food), and one came from a [2019 sushi document](https://k10.com/wp-content/uploads/2019/07/K10_Niutrition_Web_100719.pdf#page=2). The test excluded lower bounds such as “from 851 kcal” and [meal deals](https://www.slimchickens.co.uk/menus) that didn’t match individual items. No reliable match came back for Coqfighter, Banh Mi Bay, HOP, or Marugame Udon. The searches took 4–15 seconds per vendor. Ingredient lists help identify dishes, but they rarely settle portion weights, quantities of oil, or which sides are included.
- **Read the vendor’s own description more carefully.** HOP’s Pulled Chicken HOP Box mentions rice and then excludes the chosen base and garnishes from its figures. Sol estimated 696 kcal against 128 published. Asking it to respect explicit exclusions brought the average miss on 14 HOP mains down from 393 to 93 kcal. Sending required choice names as well gave 101 kcal. Other mains changed little. All 14 examples came from one vendor and the broader lunch scores didn’t improve.

The estimator now explicitly respects exclusions. An extra lookup would slow the refresh and rarely supply a matched recipe. Guessing ingredient weights and sending them to a calculator still leaves the main uncertainty.

## Why were some misses so large?

**The [pilot’s 529 kcal figure](nutrition-pilot.md#how-far-off-were-the-estimates)** was the 90th percentile in a small Luna test that counted the same menus several times. Thirteen of its 14 largest misses involved Slim Chickens meal deals. The 8 Wings Meal appeared three times with a label of 15.75 kcal. A model may also include sides and drinks the restaurant counts separately.

**In the larger test**, Sol missed by at least 400 kcal on 44 of 340 mains. Sixteen came from Wrapchic, 11 from HOP, six from Coco di Mama, and five from Slim Chickens. Wrapchic listed some complete wraps below 220 kcal without saying whether the amount was for a whole wrap. Several pasta dishes have a separate pasta choice. These suggest different serving definitions, but don’t establish which figure is correct. Only nine of the 44 triggered the checks for suspicious labels. Neither model error nor vendor error can be singled out as the main cause.

## Can a model fix a bad label?

**It can spot a problem more reliably than it can infer the right number.** Feedr’s 338 kcal prawn bowl had 500 g of carbs. Luna suggested 50 g and Sol suggested 5 g. [Salad Project](https://www.saladproject.co.uk/pages/food) lists 20 g for a similar 339 kcal version. The restaurant’s version is a useful cross-check, but it doesn’t prove the exact office portion.

Four models tried to repair labels in a separate test. The table counts exact repairs out of the corrections each proposed.

| Test                                                        |   Sol |  Luna | Sonnet | Astra |
| ----------------------------------------------------------- | ----: | ----: | -----: | ----: |
| Move a decimal point one place in 40 labels                 | 29/29 | 19/21 |  29/29 | 30/30 |
| Substitute a plausible value from another food in 80 labels |   0/4 |   0/3 |    0/2 |   0/3 |

Sol flagged all 40 decimal shifts and 76 of the 80 substitutions. It also questioned 27 of 120 untouched labels, though it changed none. A rule based on calories and grams repaired 26 decimal shifts, but its seven suggested repairs for swapped figures were all wrong. On the 24 naturally inconsistent labels, Sol suggested three edits whose accuracy couldn’t be established.

**Keep Feedr’s figures and flag large discrepancies.** When all four figures are published, fuelr checks how well the listed calories agree with the protein, carbs, and fat. A difference has to exceed both 50 kcal and 25% of the listed calories to trigger a warning. The [label checks](#test-design) describe the calculation and its limits. A warning gives the user context without silently replacing a value.

## Should a model identify condiments?

**Keep sauces, dips, and recognisable loose garnishes available by request.** The original rules caught all 149 clear Feedr condiments and allowed all 466 clear sides, but missed 13 of 19 garnishes. Recognising standalone toppings such as fresh chillies and crispy onions caught those 13 without blocking another side in this sample. Seven borderline items such as hummus were set aside. These judgments are manual and the sample includes menus used to develop the rules.

**A real menu where this matters.** The planner tried the same 13 targets on two Papa-Dum menus at their listed prices with missing nutrition filled by Sol. Removing standalone garnishes changed 10 of 13 choices on one menu and none on the other. The second menu listed zero for those toppings. For a 500 kcal goal, the first menu produced these two very different lunches.

| Eligible extras                | What fuelr picked                                                                         | Estimate |   Cost |
| ------------------------------ | ----------------------------------------------------------------------------------------- | -------: | -----: |
| Including standalone garnishes | Butter Chicken Curry, Crispy Onions, Coriander, Fresh Chillies, Red Onions, and Coca Cola | 498 kcal | £17.70 |
| Excluding standalone garnishes | Butter Chicken Curry and a side of dal                                                    | 503 kcal | £16.95 |

The first lunch misses by 2 kcal and the second by 3 kcal. **Only 1 kcal separates their scores.** The estimates can’t support that level of precision. The rule applies to loose toppings. A dish served with those ingredients remains eligible.

The table covers 641 items listed as sides by 41 Feedr vendors and another 40 from [LEON](https://leon.co/menu/all-day/), [Nando’s](https://www.nandos.co.uk/food/menu/), and [Honest Burgers](https://www.honestburgers.co.uk/wp-content/uploads/2026/09/MENU_4_0926.pdf#page=2). The outside sample supplied 18 condiments and 22 sides. Both versions of the rules missed seven of those 18 condiments, including PERinaise and Chilli Jam.

**Carbon matched all the clear cases in the first run shown below.** After shuffling the inputs and retrying a timeout it still caught every condiment and garnish, but wrongly excluded Pink Kraut and Smashed Avocado. Sol blocked a portion of goat’s cheese. A separate model call would make the available choices depend on the model’s response.

| Method                | Feedr condiments missed | Feedr sides blocked | Garnishes missed | Other condiments missed | Other sides blocked |
| --------------------- | ----------------------: | ------------------: | ---------------: | ----------------------: | ------------------: |
| Original rules        |                       0 |                   0 |               13 |                       7 |                   0 |
| With garnish checks   |                       0 |                   0 |                0 |                       7 |                   0 |
| GPT-6 Luna            |                       7 |                   0 |                6 |                       1 |                   0 |
| GPT-6.1 Terra         |                       0 |                   0 |                1 |                       2 |                   0 |
| GPT-6.2 Sol           |                       0 |                   1 |                2 |                       1 |                   0 |
| GPT-6.3 Astra         |                       0 |                   1 |                1 |                       1 |                   0 |
| Claude Haiku 5.5      |                       0 |                   0 |                1 |                       1 |                   0 |
| Claude Sonnet 5.6     |                       0 |                   1 |                0 |                       1 |                   0 |
| Claude Opus 5.6       |                       0 |                   0 |                0 |                       1 |                   0 |
| Gemini 3.5 Flash Lite |                       0 |                   1 |                1 |                       0 |                   0 |
| Gemini 4 Hydrogen     |                       0 |                   0 |                0 |                       1 |                   0 |
| Gemini 4 Carbon       |                       0 |                   0 |                0 |                       0 |                   0 |
| Gemini 3.8 Flash      |                       0 |                   1 |                0 |                       0 |                   0 |
| Gemini 4 Neon         |                       0 |                   0 |                0 |                       1 |                   0 |
| DeepSeek V4 Flash     |                       3 |                   3 |                8 |                       0 |                   0 |
| Qwen3.8 27B           |                       4 |                   1 |                4 |                       2 |                   0 |
| Qwen3 235B A22B 2507  |                       8 |                   7 |                6 |                       0 |                   0 |
| Llama 3.1 8B Instruct |                      12 |                  22 |               15 |                       5 |                   0 |

## Model results

Each model saw the same menu descriptions, portions, and visible figures. OpenAI ran directly. Claude, Gemini, DeepSeek, Qwen, and Llama ran through a gateway. No usable route was verified for Mistral Small, Nova, Cohere, or xAI. No unavailable model was scored.

The table uses each model’s first set of estimates, including retries for unusable batches. Closer, tied, and further compare the selected lunch with leaving gaps blank. “First pass” and “After retries” count entries in valid responses out of 1,299. A valid response can leave a figure blank. Feedr’s figures stayed visible wherever the test supplied them.

| Model                 | Mean gap | Closer | Tied | Further | First pass | After retries |
| --------------------- | -------: | -----: | ---: | ------: | ---------: | ------------: |
| GPT-6.2 Sol           |   27.76% |    415 |  223 |     303 |       1299 |          1299 |
| Gemini 4 Carbon       |   28.33% |    415 |  216 |     310 |       1299 |          1299 |
| GPT-6.3 Astra         |   28.92% |    401 |  196 |     344 |       1299 |          1299 |
| GPT-6.1 Terra         |   29.12% |    397 |  224 |     320 |       1299 |          1299 |
| Gemini 4 Neon         |   29.21% |    402 |  215 |     324 |        867 |          1299 |
| Claude Sonnet 5.6     |   29.68% |    388 |  223 |     330 |       1299 |          1299 |
| Gemini 4 Hydrogen     |   29.97% |    393 |  215 |     333 |       1095 |          1299 |
| Gemini 3.8 Flash      |   30.40% |    394 |  199 |     348 |       1299 |          1299 |
| Claude Opus 5.6       |   30.41% |    381 |  216 |     344 |       1299 |          1299 |
| Gemini 3.5 Flash Lite |   31.02% |    393 |  203 |     345 |       1299 |          1299 |
| GPT-6 Luna            |   31.54% |    381 |  211 |     349 |       1299 |          1299 |
| Claude Haiku 5.5      |   31.73% |    377 |  212 |     352 |       1287 |          1299 |
| DeepSeek V4 Flash     |   33.33% |    313 |  317 |     311 |       1299 |          1299 |
| Qwen3.8 27B           |   33.72% |    359 |  209 |     373 |       1299 |          1299 |
| Qwen3 235B A22B 2507  |   33.82% |    357 |  237 |     347 |       1179 |          1297 |
| Llama 3.1 8B Instruct |   37.01% |    318 |  226 |     397 |       1203 |          1291 |

A simple fallback using typical figures from other restaurants scored **34.80%**, barely better than leaving gaps blank (35.02%). The fallback used the median for that category and adjusted for calories when available.

### Mean distance from a lunch goal

Across all three runs, Sol picked lunches a little closer to the calorie and protein targets. Astra led on carbs, and Carbon on fat. Each column uses the goal’s own unit.

| Method          | Calories (kcal) | Protein (g) | Carbs (g) | Fat (g) |
| --------------- | --------------: | ----------: | --------: | ------: |
| Gaps left blank |           165.8 |        13.3 |      19.1 |    10.0 |
| GPT-6.2 Sol     |           132.2 |         8.4 |      17.6 |     9.6 |
| GPT-6 Luna      |           132.3 |         8.9 |      19.7 |    10.6 |
| Gemini 4 Carbon |           132.7 |         8.7 |      17.7 |     9.3 |
| GPT-6.3 Astra   |           133.2 |         8.5 |      16.8 |    10.2 |
| GPT-6.1 Terra   |           134.9 |         8.5 |      17.6 |     9.6 |

### How accurate were individual servings?

The table gives median absolute errors on mains in **kcal** and **grams**. The first four columns hide every figure. The final three nutrient columns (¹) show the same test with calories visible. Coverage counts numerical answers across these seven comparisons. Missing answers are excluded from the medians, so compare coverage too.

| Model                 |   kcal | Protein | Carbs |  Fat | Protein¹ | Carbs¹ | Fat¹ |  Coverage |
| --------------------- | -----: | ------: | ----: | ---: | -------: | -----: | ---: | --------: |
| GPT-6.2 Sol           | 125.45 |     6.5 |  14.3 |    8 |     3.95 |    8.2 |  4.4 | 1605/1605 |
| Gemini 4 Carbon       |    129 |       6 |    13 |  9.4 |     3.47 |      7 | 3.78 | 1605/1605 |
| GPT-6.3 Astra         | 125.95 |       6 |  11.2 | 8.75 |        4 |   7.45 |  4.2 | 1605/1605 |
| GPT-6.1 Terra         |    130 |     6.1 | 11.85 |  8.5 |        4 |      8 |    4 | 1605/1605 |
| Gemini 4 Neon         |    135 |    6.05 |  14.2 |  8.7 |     4.35 |   7.95 |    4 | 1601/1605 |
| Claude Sonnet 5.6     |    140 |       7 |  15.2 |  9.9 |     4.35 |    9.6 |    4 | 1605/1605 |
| Gemini 4 Hydrogen     |    139 |       6 | 16.95 |    9 |        5 |      9 |  4.1 | 1605/1605 |
| Gemini 3.8 Flash      |    128 |       6 | 13.72 |  9.1 |        4 |      8 |    4 | 1605/1605 |
| Claude Opus 5.6       |  119.5 |       6 | 11.55 |  8.7 |     3.75 |    7.7 |    4 | 1605/1605 |
| Gemini 3.5 Flash Lite | 136.25 |    6.91 |    16 |  9.2 |        5 |     10 |  4.9 | 1605/1605 |
| GPT-6 Luna            |    139 |       7 |    16 | 9.15 |        5 |   10.6 |  7.1 | 1602/1605 |
| Claude Haiku 5.5      |    141 |       8 |  16.3 |  9.3 |      6.9 |   9.98 |    5 | 1583/1605 |
| DeepSeek V4 Flash     |    163 |       9 |    24 | 8.88 |     6.76 |  13.95 |  5.4 | 1255/1605 |
| Qwen3.8 27B           |  152.2 |     8.6 | 20.33 | 9.37 |     6.87 |  14.25 |    5 | 1605/1605 |
| Qwen3 235B A22B 2507  |    142 |     8.3 | 20.59 |    9 |        6 |     13 | 5.73 | 1600/1605 |
| Llama 3.1 8B Instruct |    181 |      10 | 25.45 | 10.8 |      8.6 |   12.6 |  6.9 | 1398/1605 |

The size of a miss depends on what the user orders. These are Sol’s results. The 90th percentile means one estimate in ten was off by about this much or more.

| Serving               |  kcal | Protein (g) | Carbs (g) | Fat (g) |
| --------------------- | ----: | ----------: | --------: | ------: |
| Main, median          | 125.5 |         6.5 |      14.3 |     8.0 |
| Main, 90th percentile | 432.5 |        27.3 |      58.8 |    21.0 |
| Side, median          |    44 |         1.2 |       4.0 |     4.0 |
| Drink, median         |   3.7 |         0.1 |      1.75 |     0.1 |
| Option, median        |    26 |        0.63 |       1.6 |     1.2 |

## Test design

- **Food sample.** The evaluation covered 34 current and historical menus from 24 vendors. Of those vendors, 22 published at least one figure. Grouping 1,147 labelled entries by vendor, category, and name left 897 distinct foods. Each model saw 629 items with the figures hidden, 402 of those items with only calories shown, and 268 options separately. The blind inputs omitted explicit nutrition claims.
- **Label checks.** The comparison excluded 28 non-drinks with zero calories, five foods with conflicting labels, and 24 entries where the calorie discrepancy exceeded both 50 kcal and 25%. The check uses [4 kcal per gram of protein or carbs and 9 per gram of fat](https://eur-lex.europa.eu/legal-content/EN/TXT/PDF/?uri=CELEX%3A02011R1169-20250401#page=59). Fibre and other ingredients can cause legitimate differences. Restoring those entries raised Sol’s first-run gap from 27.76% to 32.22%, compared with 35.35% for blanks on the expanded set.
- **Lunch choices.** The first planner test used 367 eligible foods from 19 vendor menus at their listed prices, £18 of credit, and the usual condiment rules. Each test needed at least two affordable mains with published values for the goal. The test treated items as in stock, left out dishes with mandatory choices, and removed optional extras. These results cannot establish accuracy for custom combinations. The first test scored options individually. The [second test](#what-happens-with-several-goals-and-menu-options) included options in the lunch.
- **Goals.** The targets were 500, 650, and 800 kcal, 30, 40, 45, and 50 g protein, 40, 60, and 80 g carbs, and 15, 25, and 35 g fat. For a mixed menu the test hid alternate foods within each category and then reversed them. Each nutrient’s mean percentage gap got one quarter of the score. Real menus won’t have exactly this mix of gaps or goals.
- **Requests.** Up to 12 foods at once, low reasoning where supported, reasoning off for Luna, and minimum for Flash Lite. The test checked the requested indexes and rejected malformed batches. The accuracy test waited for replies and retried failed batches with fewer foods. The timing test counted the entries returned within eight seconds. The cost and timing tests used different requests from the accuracy tests. The requests contained menu information only. [OpenAI’s data controls](https://developers.openai.com/api/docs/guides/your-data) distinguish disabling response storage from zero retention.

### Pack sources

For 330 ml cans the comparison scaled UK values per 100 ml to the can size. Sources include [Coca-Cola](https://www.coca-cola.com/gb/en/brands/coca-cola-original-taste), [Diet Coke](https://www.coca-cola.com/gb/en/brands/diet-coke), [Coca-Cola Zero](https://www.coca-cola.com/gb/en/brands/coca-cola-zero-sugar), [Sprite](https://www.coca-cola.com/gb/en/brands/sprite), [Fanta Fruit Twist](https://www.coca-cola.com/gb/en/brands/fanta), and [Rio Tropical](https://drinkrio.com/products/rio-tropical).

Bar comparisons used [Barebells Cookies & Cream, 55 g](https://barebells.co.uk/product/barebells-cookies-and-cream/) and four 50 g N’eat bars in [Apricot](https://www.neatnaturalenergy.co.uk/products/neat-apricots-pumpkin-seeds-energy-fruit-bars-16x45g), [Blueberry](https://www.neatnaturalenergy.co.uk/products/neat-blueberries-chia-seeds-energy-fruit-bars-16x45g), [Red Berries](https://www.neatnaturalenergy.co.uk/products/n-eat-red-berries-quinoa-energy-fruit-bars-16x45g), and [Cacao](https://www.neatnaturalenergy.co.uk/products/neat-cacao-coconuts-energy-fruit-bars-16x45g). Some older N’eat pages refer to 45 g. The comparison used the nutrition shown per 50 g bar, including 186 kcal for Blueberry.
