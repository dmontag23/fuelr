# Pilot study of six nutrition models

29 December 2026 · [Current recommendation and expanded comparison](nutrition-estimates.md)

**The pilot favoured GPT-6 Luna with reasoning off.** It improved 99 of 147 lunch choices compared with leaving missing figures blank. It completed the uncached comparison in about seven seconds and had the lowest estimated cost. A larger study later found that a different model could meet the same deadline with more requests running in parallel.

The question was whether one hosted model could help fuelr fill gaps in a menu. Only the menu text and available nutrition figures went to the model. The planner retained control of the budget, dietary checks, option rules, and lunch selection.

## How the shortlist was chosen

The alternatives had to work with the same sparse inputs. A vendor may list “Grilled Chicken Rice Bowl” and a few ingredients, with neither weights nor a recipe. The main criteria were how close the resulting lunch came to the goal, how often the model could answer, how long the user waited in Slack, and cost. A single hosted model also avoids running an inference service at each company.

- The pilot tested three fast models and three more expensive alternatives on the same menus across three providers.
- Other candidates included [Mistral Small](https://docs.mistral.ai/models/mistral-small-4-0-26-03), [Groq’s structured models](https://console.groq.com/docs/structured-outputs), [DeepSeek](https://api-docs.deepseek.com/guides/json_mode/), [Qwen](https://www.alibabacloud.com/help/en/model-studio/model-pricing), [Amazon Nova](https://docs.aws.amazon.com/nova/latest/userguide/prompting-structured-output.html), [Cohere](https://docs.cohere.com/v2/docs/command-a), and [xAI](https://docs.x.ai/developers/rest-api-reference/inference/responses). No published comparison covered these lunches. The pilot made no inference about the other models’ accuracy.
- [Edamam’s recipe analysis](https://developer.edamam.com/edamam-docs-nutrition-api) can calculate nutrition from ingredient amounts. For the incomplete menus, estimating those amounts would still be necessary. Another service would add a separate request and another source of variation.

The app uses [structured output](https://developers.openai.com/api/docs/guides/structured-outputs) and checks the response before matching estimates to food. It requests `store: false`. [OpenAI’s data controls](https://developers.openai.com/api/docs/guides/your-data) distinguish response storage from abuse monitoring. This setting alone does not guarantee zero retention.

## Would the user get closer to their goal?

For each lunch the planner made two picks. One used only the figures left visible to it. The other also used estimates. The vendor’s original figures supplied the score for both choices. A win means a smaller absolute gap to the goal. A loss means the estimates made the result worse. A tie can include a different lunch with the same gap.

| Model and rate source                                                               | Closer | Tied | Further | Time for 139 foods | Returned in 8 s | Cost for 139 foods |
| ----------------------------------------------------------------------------------- | -----: | ---: | ------: | -----------------: | --------------: | -----------------: |
| [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)              |     99 |    5 |      43 |             7.10 s |             139 |           $0.00244 |
| [Claude Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview)   |     93 |    3 |      51 |             6.73 s |             139 |           $0.00398 |
| [Gemini 3.5 Flash Lite](https://ai.google.dev/gemini-api/docs/pricing)              |    101 |    5 |      41 |             5.61 s |             139 |           $0.01854 |
| [GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra)        |     97 |   10 |      40 |            14.21 s |              80 |           $0.02565 |
| [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)            |    110 |    4 |      33 |            15.85 s |              60 |           $0.06002 |
| [Claude Sonnet 5.6](https://platform.claude.com/docs/en/models/sonnet-5-6/overview) |    106 |    8 |      33 |            10.34 s |             100 |           $0.08474 |

**The decision depends on the time budget.** Sol won the most comparisons when allowed to finish, but returned 60 of 139 foods inside the app’s eight-second limit on this run. Flash Lite was fastest and won two more comparisons than Luna. Two out of 147 is too small a difference to establish it as more accurate. Luna had a smaller average miss on calorie goals and lower costs. Haiku was fast, with strong protein results, but missed calorie targets by more.

- **Menus.** Slim Chickens, Eat Activ, and Salad Project supplied 136 foods with known calories. Another test left only calories visible for 89 foods. A separate test covered 45 menu options. Menu text and available figures were the only food data sent. User goals, dietary profiles, and evaluation scores stayed local.
- **Planner.** The same 49 scenarios ran three times with £18 of credit. The target values were 500, 650, and 800 kcal, 30, 40, 45, and 50 g protein, 40, 60, and 80 g carbs, and 15, 25, and 35 g fat where labels were available. Both versions used the same condiment rules and excluded optional extras and dishes requiring a choice. The blind test removed explicit protein amounts from dish names.
- **Time and cost.** A separate uncached run used 139 distinct incomplete entries from Coqfighter, Banh Mi Bay, and Franco Manca. Batches held up to ten foods with four requests in flight. The time column measures one full run per model. The eight-second column counts returned entries, including intentional blanks. The scoring above used completed responses. Cost is in US dollars from observed token counts at the linked standard rates, excluding gateway adjustments. It estimates the cost of one uncached menu run. The main comparison runs across all providers add up to about $1.28 before extra probes.
- **Routing.** OpenAI was tested directly, Claude and Gemini through a gateway. Latencies include those paths. In an additional check using Luna through the OpenAI SDK, the cold request took 7.87 s. Re-reading freshly parsed copies of those menus took 1 ms. The model left “Remove sauces” blank. Restarting the service clears the in-memory cache and can produce different estimates.

## How far off were the estimates?

Median absolute error per serving against vendor figures. A smaller number is better. The second protein column lets the model see the published calories.

| Model                 | Main kcal | Main protein | Protein with kcal shown | Option kcal |
| --------------------- | --------: | -----------: | ----------------------: | ----------: |
| GPT-6 Luna            |     115.5 |        9.7 g |                   6.8 g |        39.0 |
| Claude Haiku 5.5      |     135.2 |       11.3 g |                   7.0 g |        35.5 |
| Gemini 3.5 Flash Lite |     140.0 |        9.8 g |                   5.0 g |        40.0 |
| GPT-6.1 Terra         |     114.5 |        7.7 g |                   3.7 g |        35.0 |
| GPT-6.2 Sol           |     111.0 |        5.8 g |                   4.0 g |        44.0 |
| Claude Sonnet 5.6     |     119.0 |        9.0 g |                   5.0 g |        34.0 |

There were 132 main calorie observations, 93 main protein observations in each condition, and 45 option calorie observations per model. Haiku returned 86 of 93 protein estimates when calories were visible, and 40 of 45 option estimates. The medians use answered cases.

**The errors can be large.** Luna’s 90th-percentile miss was 529 kcal for a main. On the 147 planner comparisons it made 43 choices worse. Vendor figures also contain errors. One 338 kcal bowl listed 500 g of carbs. Removing that dish changed Luna’s result to 100 closer, 5 ties, and 42 further away. These are menu benchmarks against published labels, with repeated scenarios on a small number of vendors. They cannot establish the actual contents of a meal.

## How did batch size affect Luna?

The comparison above used identical 10-food batches across providers. A second test measured the effect of several menus changing at once. Six Feedr menus had **236 distinct entries** needing at least one figure.

| Foods per request | Simultaneous requests | Time to finish the first refresh                     |
| ----------------: | --------------------: | ---------------------------------------------------- |
|                10 |                     4 | Hit the 8 s limit. 159 entries had complete figures. |
|                16 |                     6 | Hit the 8 s limit. 220 entries had complete figures. |
|                10 |                     8 | 6.49–7.16 s                                          |
|            **12** |                 **8** | **6.32–6.61 s**                                      |
|                15 |                     8 | 5.49–5.84 s                                          |

**The pilot settled on 12 foods per request and up to eight requests at once.** At 15, Luna left four custom salads blank in two of three blind runs. At 12 it answered all 270 inputs in each of three runs. In the separate six-menu test, 235 and 236 entries received complete figures. An unanswered field stays unavailable. Successful estimates are reused, and a failed request can be retried on the next refresh.

A repeat with those settings gave **97 closer, 5 tied, and 45 further away** on the same 147 comparisons. The median main errors were about 134 kcal and 9.8 g protein, or 6 g protein with calories visible. This variation is why the app always identifies estimates and never uses a model to settle whether a vendor included an option in the base dish.

## Should a model decide which sides are condiments?

The manually classified sample covered 147 items, including 107 from six Feedr vendors and 40 from [LEON](https://leon.co/menu/all-day/), [Nando’s](https://www.nandos.co.uk/food/menu/), and [Honest Burgers](https://www.honestburgers.co.uk/wp-content/uploads/2026/09/MENU_4_0926.pdf#page=2). The set included 58 condiments and 89 genuine sides. A missed condiment can turn into a standalone sauce in an automatic lunch. A misclassified side can disappear from automatic picks.

| Method                | Condiments missed | Genuine sides wrongly ruled out |
| --------------------- | ----------------: | ------------------------------: |
| Existing rules        |                 7 |                               0 |
| GPT-6 Luna            |                 0 |                               0 |
| Claude Haiku 5.5      |                 4 |                               0 |
| Gemini 3.5 Flash Lite |                 0 |                               3 |
| GPT-6.1 Terra         |                 2 |                               8 |
| GPT-6.2 Sol           |                 1 |                               4 |
| Claude Sonnet 5.6     |                 3 |                               0 |

Luna caught all seven misses, including PERinaise and Chilli Jam. Its classification run cost about $0.00045 with a median request time of 1.48 s. Replaying the Feedr goal cases with these decisions gave the same lunch choices.

In a deliberately difficult example from Nando’s, the main was a 332 kcal Chicken Butterfly and the 12 sides included five missed condiments. With illustrative prices of £12 for the main and £2 per side, five of 11 targeted lunches changed. At 393 kcal, the existing rules chose Chilli Jam alone alongside the chicken. With the model’s labels the planner chose Grilled Pineapple and a Herby Pickle Bowl, for 404 kcal. These prices and goals are test inputs.

**The pilot favoured keeping the rules.** The model helped with unfamiliar items, but the extra classification step changed none of the measured Feedr picks. The [larger study of sauces and garnishes](nutrition-estimates.md#should-a-model-identify-condiments) tested this conclusion across 41 Feedr vendors.
