# How fuelr represents a lunch

**Domain model · 23 December 2026** · [User stories](user-stories.md#review-stories) · [Example menu](user-stories.md#review-example) · [Architecture](architecture.md)

You’ve ordered Tuesday’s £11 Lentil salad. You’re considering adding Peas for £2. **The salad is ordered. The Peas are still a proposal.** Both belong to Tuesday’s lunch.

- Your [account](#account) owns your lunches and reviews.
- A [lunch](#lunch) brings together the facts and choices for one date.
- A [review](#review) records the exact change you considered and what happened if you confirmed it.

[Repeat portions](#repeat-portions) · [Review ownership](#review-ownership) · [Two £14 reviews](#shared-proposal) · [Worked examples](#coverage)

<a id="account"></a>

## 1. Account · What applies across dates?

A **Feedr account** owns the plan. A **Slack member** is the person using it in this workspace. The two are linked after [sign-in](user-stories.md#case-01). Opening Slack on a second device uses that same link.

```mermaid
flowchart LR
    accTitle: What belongs to an account and what belongs to one lunch
    accDescr: One Slack member can access one Feedr account at a time. The account has a Feedr profile, fuelr settings, and lunches. Each office date has its own choices, menus, credit, ordered food, and proposal.

    member["Slack member"] -.->|Can access one| account["Feedr account"]
    account --> settings["fuelr settings"]
    account -->|One per office date| lunch("Lunch")
    account --> profile["Feedr profile"]
    lunch --> choices["Your choices"]
    lunch --> menus["Menus and credit"]
    lunch --> order["Ordered food"]
    lunch --> proposal["Proposal"]
```

Each side can have at most one current link. Disconnecting breaks the link and stops automatic work. Reconnecting the same Feedr account restores its saved choices. [Switching accounts](user-stories.md#case-05) never moves one account’s lunches to another.

### Where does a Monday exception belong?

| Where the choice belongs      | Example                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account · fuelr settings      | You normally avoid Cheese and aim for 50 g of protein.                                                                                                        |
| Monday’s lunch · Your choices | [“Cheese is fine on Monday”](user-stories.md#case-51) allows Cheese that day. “Add Cheese” puts it in the proposal. Tuesday still uses your usual preference. |
| Account · Feedr profile       | A Milk allergy rules out Cheese on both days, even with Monday’s exception.                                                                                   |

Your usual office days, daily preparation time, [repeat settings](#repeat-portions), and preference for private lunch updates belong to the account. Preparation follows the delivery office’s clock.

**A lunch can change without a message.** For example, a price drop changes the draft total quietly. A [summary](user-stories.md#case-09) can announce several lunches at once. Turning updates off leaves those lunches available in Home.

Adding or removing a Feedr restriction prompts fuelr to check every draft and proposed change. Existing orders stay in place. If you add Sesame after ordering Rice, [the warning about Rice stays visible](user-stories.md#case-63) even while you consider switching to Greens.

<a id="review-ownership"></a>

### Who owns a review?

**Each review belongs to one account.** It can only be confirmed through the Slack link that opened it. The result stays with that account even after a disconnect.

```mermaid
flowchart LR
    accTitle: Accounts own both lunches and reviews
    accDescr: Each lunch and each review belongs to exactly one account. A review can cover no lunches for a profile change, one lunch for an order change, or one or more lunches for new orders.

    account["Account"] -->|owns 0 or more| review["Review"]
    account -->|owns 0 or more| lunch["Lunch"]
    review -.->|covers 0 or more| lunch
```

The solid arrows show what the account owns. The dotted arrow shows which of that account’s lunches a review covers.

| What you review                                     | Lunches covered | Example                            |
| --------------------------------------------------- | --------------- | ---------------------------------- |
| [A profile change](user-stories.md#case-59)         | None            | Add Sesame and remove Halal.       |
| [A change or cancellation](user-stories.md#case-40) | One             | Add Peas to Tuesday’s salad.       |
| [New orders](user-stories.md#case-35)               | One or more     | Order Monday and Tuesday together. |

<a id="lunch"></a>

## 2. Lunch · What’s happening on Tuesday?

There’s one lunch per **account, company, office, and delivery date**. The date follows the office’s time zone. Switching vendors changes the contents of the same lunch. **Lunch plan** shows all your dates, including those waiting for menus.

Here’s Tuesday 22 December 2026 at the London office.

| What matters     | Tuesday’s example                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------ |
| Menus and credit | Example Kitchen delivers 12:30–13:00. Peas cost £2. You have £7 of £18 left.               |
| Ordered food     | Feedr lists an £11 Lentil salad from Example Kitchen.                                      |
| Proposal         | Keep the salad. Add one portion of Peas (chosen by you). You’d spend £13 and have £5 left. |

**Your choices** hold date-specific rules, such as “Cheese is fine on Monday”. They still apply when the proposal contains no Cheese. The **proposal** records that you picked the Peas and how many you want.

<a id="proposal"></a>

### One way to describe every change

A lunch has at most **one saved proposal**. For a new order, that proposal is the draft. For an existing order, it records the changes still wanted. Comparing the proposal with what Feedr has already accepted tells fuelr what to **keep, cancel, and order**.

| In Slack                             | What it refers to                                                      | What it can change                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [A thread](user-stories.md#case-03)  | The latest lunch discussed there, if there’s just one                  | A clear request edits the proposal. Correcting the date changes where the next reply applies. |
| [An editor](user-stories.md#case-02) | A preview of one lunch, based on the saved proposal when editing began | Saving changes the proposal. Discarding leaves the saved lunch alone.                         |
| [A review](user-stories.md#case-38)  | The exact terms shown when it opened                                   | Confirming can change Feedr only if those terms are still current.                            |

Opening Tuesday in Home never moves a Monday thread, editor, or review. A thread can switch to Tuesday without moving a button that was issued for Monday.

Each row starts fresh. “Bowl” means the £13 Chicken bowl with Rice and £2 Extra chicken. The last four rows start with that bowl and £1 Water already ordered from Example Kitchen. Switching to Greens keeps Extra chicken.

| Your request                | Keep  | Cancel         | Order            | New total |
| --------------------------- | ----- | -------------- | ---------------- | --------: |
| Order Monday’s draft        | —     | —              | Bowl             |       £15 |
| Add Peas to Tuesday’s salad | Salad | —              | Peas             |       £13 |
| Cancel the Water            | Bowl  | Water          | —                |       £15 |
| Cancel everything           | —     | Bowl and Water | —                |        £0 |
| Switch Rice to Greens       | Water | Bowl with Rice | Bowl with Greens |       £16 |
| Switch to Park Deli         | —     | Bowl and Water | Wrap and Water   |       £15 |

- **Why buy Water again?** A lunch uses one vendor and one delivery window. The vendor and delivery are part of each menu offer. Park Deli’s [£1 Water](user-stories.md#case-42) is a different offer from Example Kitchen’s.
- **Why remember how Feedr grouped items?** If you ordered [two Waters](user-stories.md#case-41) separately, you can cancel just one. If grouped, you must cancel both and order one again. The review warns that you could lose both.

<a id="choices"></a>

### Which choices can fuelr change?

The proposal records who picked each item, quantity, option, and vendor. You can choose Water and leave the main to fuelr.

In [scenario 28](user-stories.md#case-28), Monday’s draft is Lentil salad, Peas, Orange slaw, and Water for £17. The vendor now confirms the Chicken bowl with Rice and Extra chicken has 50 g of protein. Who picked the salad determines whether it stays.

| You picked      | fuelr picked          | What happens when the vendor confirms the protein total                                      |
| --------------- | --------------------- | -------------------------------------------------------------------------------------------- |
| Water           | Salad, Peas, and slaw | Keep Water. Switch to the bowl with Rice and Extra chicken to reach 50 g of protein for £16. |
| Water and salad | Peas and slaw         | Keep the salad and Water while they still fit. fuelr can reconsider both sides.              |

If Rice sells out while the bowl is a draft, fuelr can replace it with Greens and explain why. If you said [“Only a Chicken bowl with Rice will do”](user-stories.md#case-30), fuelr waits. If you already ordered the bowl, [a sell-out leaves that order in place](user-stories.md#case-45).

**Picking food edits the proposal.** Switching Rice to Greens before ordering is [an edit you can undo](user-stories.md#case-32). After ordering, the same switch requires [cancelling the bowl and ordering it again](user-stories.md#case-42). You decide whether to take that risk by choosing **Cancel and replace** on the review.

<a id="repeat-portions"></a>

### Where does fuelr remember how many portions to pick?

[Allowing repeats](user-stories.md#case-56) lets fuelr decide how many portions to suggest. When you ask for **two portions**, you set the quantity. Suppose you’ve already ordered one portion of Peas for Monday.

| Where it belongs              | Example                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| Account · fuelr settings      | Mains, sides, and drinks each have a separate setting. All are off by default. You turn on **Sides**.   |
| Monday’s lunch · Your choices | You turn off repeated sides for Monday. Other dates still follow the account setting.                   |
| Monday’s lunch · Proposal     | You ask for **2 × Peas** in total. The proposal records two, chosen by you. Monday’s setting stays off. |
| Monday’s review               | One portion is already ordered. The review shows one more to order for £2.                              |

For each category, Monday can **use the account setting**, **allow repeats**, or **disallow repeats**. Clearing Monday’s exception restores the current account setting. “Never pick drinks” still excludes drinks even if you allow repeated drinks.

**What counts as the same item?** Two Chicken bowls with different bases still count as two bowls in one lunch. Each keeps its own options for pricing, nutrition, and ordering. A bowl on Tuesday counts towards Tuesday’s lunch alone.

<a id="review"></a>

## 3. Review · What am I agreeing to?

One lunch can appear in several reviews over time. Each **review** keeps a copy of what was ordered, what would change, the exact quantities, and the total you saw. When you confirm, fuelr checks that the proposal and the facts on Feedr still match the review. Closing it sends nothing.

For example, “Add Peas” edits Tuesday’s proposal. **Add Peas for £2** on the current review sends the request. The Peas count as ordered once Feedr accepts them.

```mermaid
flowchart LR
    accTitle: The parts of Tuesday's lunch
    accDescr: A £2 proposal for Peas and the £11 salad already ordered make a review for £13. If the review is still current and you confirm it, fuelr orders just the Peas and checks the result.

    subgraph day["Lunch · Tue 22 Dec"]
        order["Feedr order<br/>Salad · £11"]
        proposal["Proposal<br/>Add Peas · £2"]
    end
    order --> review["Review<br/>£11 + £2 = £13"]
    proposal --> review
    review -->|You confirm| action["Action<br/>Order only Peas"]
    action --> result["Result<br/>Peas accepted"]
```

<a id="shared-proposal"></a>

### Why can two £14 reviews mean different things?

Start with Tuesday’s £11 salad and the £13 review for Peas open in Slack. Before confirming, you add Water. What fuelr needs permission to order depends on [where you added it](user-stories.md#case-40).

| Where you added Water | Already ordered      | What needs your approval | Total |
| --------------------- | -------------------- | ------------------------ | ----: |
| On Feedr’s website    | Salad and Water, £12 | Peas, £2                 |   £14 |
| In Slack Messages     | Salad, £11           | Peas and Water, £3       |   £14 |

In both examples, the old button belongs to the £13 review. Pressing it opens a fresh £14 review and sends nothing. Confirming that review orders only Peas in the first example and both additions in the second.

If you’d bought Peas on Feedr instead of Water, fuelr would see that you already had the portion you wanted and send nothing.

<a id="results"></a>

### What if only part of a change succeeds?

The terms stay fixed. fuelr records the result beside each step you approved. Suppose you [replace the £15 bowl](user-stories.md#case-48) with an £11 salad and keep Water.

| What happens                       | Cancel bowl | Order salad | What remains ordered                |
| ---------------------------------- | ----------- | ----------- | ----------------------------------- |
| Salad sold out before cancellation | Not sent    | Not sent    | Bowl and Water, £16                 |
| Feedr refused cancellation         | Refused     | Not sent    | Bowl and Water, £16                 |
| Cancellation reply was lost        | Unknown     | Not sent    | Water, £1. Still checking the bowl. |
| Salad sold out after cancellation  | Accepted    | Not sent    | Water, £1                           |
| Both steps succeeded               | Accepted    | Accepted    | Salad and Water, £12                |

**Unknown means the request may have succeeded.** fuelr checks Feedr without repeating the request and blocks a second order for that date. An empty order list alone can’t settle it.

Each date and item in a review has its own result. [Monday can succeed even if Tuesday fails](user-stories.md#case-49).

For a **profile review**, Feedr might [add Sesame but leave Halal selected](user-stories.md#case-60). Until fuelr can verify both lists, it blocks new orders for every date.

<a id="coverage"></a>

## Try the distinctions

- [One account, two Slack devices](user-stories.md#case-02) · Which changes have been saved?
- [Two threads about Monday](user-stories.md#case-03) · Which dates do the next replies refer to?
- [Two identical lunches](user-stories.md#case-28) · Which choices can fuelr improve?
- [Two identical totals](user-stories.md#case-40) · Which food would actually be ordered?
- [One confirmation, two dates](user-stories.md#case-49) · What happens if only one order goes through?

The [scenario index](user-stories.md#review-index) covers all three journeys.

<!-- Review notes · 17 December 2026

Account and review ownership
From the diagrams below, it seems like there's a one-to-many relationship between an account and lunch, where one fuelr account will hold many lunches. How about the Review concept? Is it owned by anyone, or does it stand on its own somehow?

Cheese on Monday
Since "I can allow cheese on this Monday" is a "lunch specific override" of sorts, I would have expected this to be stored in "Your choices" instead of fuelr settings. Can you explain this to me?

Choices and proposals
How does this add any new information that differs from Proposal below?

Keep, cancel, and order
This distinction is very good!

Choosing and ordering
How are we keeping track of the user's picks? In Your choices? Does it simplify the model to assume that a user "choosing" a menu item actually means them ordering that item on Feedr? Two questions:
1. Does this help simplify the user stories, architecture, and domain model? Is this even possible, or is some of our most fundamental behavior predicated on this concept?
2. Is it good UX? Would a user expect this behavior? Why or why not? What are the tradeoffs?

One shared proposal
Let's do this.
-->
