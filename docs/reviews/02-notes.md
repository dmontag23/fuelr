# Why these three journeys

Read [the proposed experience](../user-stories.md) first. These notes explain the choices behind it.

## What made the first draft hard to read

The [first review](01/user-stories.md) contains 95 comments. The comments touch 54 of its 89 cases, plus headings and tables. Four problems recur.

- **The starting point was missing.** P2 compressed several different reasons for a missing lunch into one paragraph. “Waiting for a delivery time” and “Closed” lead to different decisions. Case 10 shows them separately.
- **The reader had to translate technical terms.** In F5 you asked how “recalculated” differed from “changed”. Case 59 starts with three bowl drafts and shows how many became salads. It also shows a change where all three stayed bowls.
- **The same action had different consequences.** In W1–W7, a £1 Water could become lunch, trigger a question or be cancelled depending on who ordered first and which command opened the day. In cases 39–44, the same purchase always appears in the order. Reading the menu can never cancel it.
- **It was unclear who had to act next.** “Check Feedr” after a lost reply never told you what was already ordered or whether retrying would duplicate it. Cases 46–48 show what fuelr can establish, what it is checking and what it won’t send again.

## How I chose the boundaries

There are three reasons to come back. Get the week arranged, change a particular day or change what happens by default. Setup, questions and recovery belong to those journeys. One person can start in Slack and finish in the terminal. Review the first page on its own, then pick a section to challenge.

You chose automatic preparation and explicit confirmation. The other defaults below are recommendations. Similar products provide useful examples, though the choices still need testing with fuelr users.

**Stop when the lunch best fits the goal.** Show **£3 left · What fits?** beside the lunch. Let “Use the rest” mean this lunch only. [Baymard’s checkout tests](https://baymard.com/research-articles/product-recommendations-cart) found that irrelevant recommendations distract people from reviewing their order. I’d make extras easy to find without asking everyone to decline one.

**Let people order just a side or just a drink.** You verified on Feedr that both orders are possible without a main. In case 24, “Just Peas” and “Only Water” each give you exactly what you asked for. When fuelr chooses lunch, I’d still start with a main. If none fits, show the available sides and drinks and let the user decide. Picking Water automatically could hide that no meal was found.

**Separate a direct edit from a fresh choice.** Keep Water when swapping a main. Rebuild when a goal or restriction changes, or the draft no longer works. Preserve explicit choices where possible. A price drop alone updates the cost and keeps a valid pick so a familiar lunch won’t change each morning. [Eat This Much](https://help.eatthismuch.com/help/new-etm-ui) lets people retain meals when regenerating a plan. [Forkable](https://forkable.com/office-lunch) pairs automatic picks with a way to choose your own.

**Show one week in both places.** [ezCater](https://help.ezcater.io/en/articles/16866845-slack-integration) puts upcoming meals, browsing and reminders in Slack. I’d use the same dates and actions everywhere and send a single private reminder. A missed alert can cost someone lunch. That’s the trade-off for keeping consent explicit.

## Before simplifying the code

- Check the language service at setup. Keep menu selection and account controls available during failures. Report missing configuration to the operator. Never ask a Slack user for a service key.
- Use one order history per account and date. The [Feedr client](../../src/fuelr/feedr.py) reads orders and cancellation rights per item. Cancellation and replacement are separate requests. The two profile groups also save separately. Test partial success and lost replies before offering those actions across interfaces.
- Treat credit as a ceiling. [Feedr describes paying an excess](https://feedr.co/en-gb/about/terms-and-conditions) in section 1.4. My proposal keeps personal spending out of fuelr. Show the exact cost at review and recheck before sending.
- The client shows whether ordering is open. A reliable future deadline still needs verification. Until then, show only known times.
