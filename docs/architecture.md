# fuelr architecture

**Approved 17 December 2026** · Updated 19 December 2026 · [User stories and review scenarios](user-stories.md#review-index)

**Each company runs one always-on service and one database.** UnlikelyAI and Sierra use the same code in [separate installations](technology-stack.md#ownership). Each has its own Slack app, Feedr sessions, and data.

The diagram shows one company’s installation. Slack and the terminal share the same lunch plan. The service prepares lunches and answers Slack messages while your computer is off.

```mermaid
flowchart LR
    accTitle: Where fuelr runs
    accDescr: The terminal and desktop notifications share your computer. The daily timer and lunch planner run in one shared service that also handles Slack. Only changes you confirm go to Feedr.

    subgraph computer["Your computer"]
        terminal["Terminal"]
        alerts["Desktop<br/>notifications"]
    end
    subgraph service["Shared fuelr service"]
        timer["Daily timer"] --> app("Prepare drafts<br/>Review changes<br/>Track results")
    end

    db[("Database")] <--> app
    language["Language service"] <-.-> app
    feedr["Feedr"] <--> app
    app <--> terminal
    app --> alerts
    app <--> slack["Slack app<br/>Home and Messages"]
```

**The daily timer runs inside the shared service.** It uses your chosen start time in the delivery office’s time zone. If you choose [09:00 London time](user-stories.md#case-08), fuelr starts then even if you’re in New York with your laptop off.

**Your computer handles two separate tasks.** You use the terminal to interact with fuelr. Desktop notifications can reach you while the terminal is closed. You can sign in on several computers and [choose one for desktop alerts](user-stories.md#case-09). Slack messages have their own switch.

**Changes on Feedr require your confirmation.** The service can check menus, credit, orders, and your profile in the background. It can place an order, cancel food, or update your profile only when you confirm the exact change.

## How the three [approved stories](user-stories.md#review-stories) shape the design

### 1. [Order lunch without reading every menu](user-stories.md#story-1)

A separate sign-in screen links Slack or the terminal to your Feedr account. The service protects each account’s Feedr session. It keeps lunches separate by account, company, office, and the office’s local date.

Opening **Lunch plan** runs the same planner as the daily check. It compares [whole lunches](user-stories.md#case-12) that fit your credit, restrictions, and [repeat settings](#repeat-portions). Each lunch uses one vendor and delivery window. The planner keeps [the food and quantities you chose](user-stories.md#case-28) whenever they still fit.

**Why save the review separately from the draft?** Suppose you review Monday’s £15 bowl in Slack, then add Water for £1 in the terminal.

| What you need to know       | Where fuelr looks     | Answer              |
| --------------------------- | --------------------- | ------------------- |
| What did I review in Slack? | The saved review      | Bowl, £15           |
| What’s in my draft now?     | The shared lunch plan | Bowl and Water, £16 |
| What have I ordered?        | Feedr                 | Nothing yet         |

The old button opens a [new £16 review](user-stories.md#case-38). Nothing gets ordered. Even when the draft matches, fuelr rechecks Feedr for changes such as a [new price](user-stories.md#case-36) or an [order you placed online](user-stories.md#case-40). Before sending the order, the service checks that [employer credit covers the full price](technology-stack.md#checkout).

### 2. [Change just Tuesday’s lunch](user-stories.md#story-2)

The user asks to add Peas to an £11 salad they already ordered. fuelr shows a £13 total. Choosing **Add Peas for £2** orders only the Peas.

Before sending, fuelr rechecks Feedr. A single database transaction marks the change as pending only if the review is still current and no conflicting change is underway. Even if the user confirms in Slack and the terminal at once, fuelr sends the £2 addition only once. It tracks the result for [each date](user-stories.md#case-49) and [each item](user-stories.md#case-47).

- **Feedr’s reply goes missing.** Even after a restart, fuelr [checks the order](user-stories.md#case-46) without sending it again. An empty order list leaves the result uncertain. The user can browse while fuelr blocks another order for that date.
- **A replacement needs a cancellation.** fuelr checks both steps before starting. It waits for Feedr to confirm the cancellations, then checks credit and availability again. If the replacement [sells out](user-stories.md#case-48), the user sees exactly what remains ordered.

### 3. [Tell fuelr what to remember](user-stories.md#story-3)

<a id="repeat-portions"></a>

The shared database stores your tastes, nutrition goals, [repeat settings](user-stories.md#case-56), and exceptions for individual dates. Slack, the terminal, and the timer all use the same settings.

Suppose you allow repeated sides in Slack, then switch them off for Monday in the terminal. The service revisits Monday’s draft. If it [changes the quantities](user-stories.md#case-57), both interfaces show the new draft and require a fresh review. Other dates, your Feedr profile, and placed orders stay as they were.

**Save changes on Feedr** updates allergies or dietary preferences. fuelr reads the profile back to find out [what actually changed](user-stories.md#case-60).

When fuelr sees that you’ve added or removed a restriction, even on Feedr’s website, it rechecks every draft and proposed change. It warns about affected orders and leaves them in place. If only Tuesday’s menu is missing, [Monday can still proceed](user-stories.md#case-64).

## How to keep the system simple

- **Use one timer.** It starts daily planning, checks for changes on Feedr, and retries failed reads and alerts.
- **Separate planning from [sending the summary](application-logic.md#notifications).** Both interfaces can show a draft as soon as the service saves it. The service tracks delivery to Slack and the computer separately. It can retry a message without running the planner again.
- **Fetch only what an action needs.** Read account details once per refresh, group dates where Feedr allows it, and compare lunches using the menus already fetched. Comparing one, two, or three portions of Peas needs just one set of item details. The profile editor works without fetching a menu. The exact requests depend on what Feedr supports.
- **Keep the [language service](user-stories.md#case-06) optional.** It interprets messages and estimates missing nutrition figures. It can receive text you type. fuelr applies your saved Feedr restrictions itself and never sends them to the language service. If that service is unavailable, menus and buttons still work. The planner leaves out food it can’t check against your preferences.

**The trade-off** is that an outage of the shared service affects both interfaces. The database lets fuelr resume checking unfinished actions when the service returns.

The [technology stack](technology-stack.md#choices) is agreed. We still need to decide how desktop notifications reach the computer and which Feedr requests we can combine.

<details>
<summary>Check the design against all 64 scenarios</summary>

| Scenarios                                                             | What the service needs to remember between requests                                                                                                                                      |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [01–06 · Accounts and privacy](user-stories.md#review-start)          | Which account each interface uses, which lunch an editor or [Slack thread](data-model.md#slack-threads) refers to, and which reviews expire on account changes.                          |
| [07–09 · Planning and alerts](user-stories.md#review-week)            | Office days, exceptions, preparation time, office time zone, enabled destinations, and which updates were read or delivered. Disconnecting stops the schedule and clears pending alerts. |
| [10–11 · Missing information](user-stories.md#review-missing)         | When each date and vendor was last checked. Old information can be shown with its timestamp but can’t authorise an order or cancellation.                                                |
| [12–16 · Choosing lunch](user-stories.md#review-picks)                | The goal, allowed quantities, choices, and reason for the current draft, including whether you opted into a snack or asked to use spare credit.                                          |
| [17–21 · Menus and nutrition](user-stories.md#review-menu)            | Figures per serving, which options they include, and which values came from Feedr, were estimated, or are missing.                                                                       |
| [22–33 · Edits, replacements, and skips](user-stories.md#review-edit) | Your vendor, quantities, choices, strict rules, last edit for undo, skipped dates, and whether fuelr already offered a returning main.                                                   |
| [34–38 · Placing orders](user-stories.md#review-order)                | Who reviewed which dates, office, vendors, delivery windows, items, options, quantities, and prices.                                                                                     |
| [39–45 · Changing orders](user-stories.md#review-change)              | The items Feedr grouped together, what stays ordered, and the exact additions or cancellations you approved.                                                                             |
| [46–49 · Uncertain results](user-stories.md#review-problems)          | Which steps were never sent, which need checking, and what Feedr accepted or refused for each item and date.                                                                             |
| [50–52 · Tastes](user-stories.md#review-tastes)                       | Whether to avoid a particular item, an ingredient, or a category, and which dates that applies to.                                                                                       |
| [53–55 · Nutrition goals](user-stories.md#review-goals)               | The target or direction for each goal, their order of priority, and any changes for a date.                                                                                              |
| [56–57 · Repeat portions](user-stories.md#repeat-portions)            | Which categories can repeat, any exceptions for the date, and the exact quantities in the draft and review.                                                                              |
| [58–64 · Feedr profile](user-stories.md#review-profile)               | The changes under review, what Feedr verified, and which lunches still need checking. An unverified profile blocks new orders across all dates.                                          |

</details>
