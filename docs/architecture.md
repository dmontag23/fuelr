# fuelr architecture

**Slack design · 23 December 2026** · [Three user journeys](user-stories.md#review-stories)

**Slack is where people plan, edit, and order lunch.** Each company runs one always-on fuelr service and one PostgreSQL database for its Slack workspace. A browser opens only to connect Feedr. Once connected, the user can open Slack on any device without setting up fuelr again.

## One company’s installation

```mermaid
flowchart LR
    accTitle: A single fuelr installation
    accDescr: The Slack app and a browser sign-in reach the same fuelr service. This service runs the timer and uses PostgreSQL, Feedr, and an optional language service. Only confirmed actions can change Feedr.

    slack["Slack<br/>Home, Messages,<br/>and dialogs"]
    browser["Browser<br/>Sign-in only"]
    subgraph service["fuelr service"]
        requests["Slack requests<br/>and replies"]
        timer["Daily timer<br/>and retries"]
        signin["Link accounts"]
        app["Check, plan,<br/>review, and apply"]
        requests <--> app
        timer --> app
        signin <--> app
    end
    slack <--> requests
    browser <--> signin
    app <--> feedr["Feedr"]
    app <--> db[("PostgreSQL")]
    app <-.-> language["Optional language<br/>service"]
```

The timer runs inside the service, even when every user’s device is off. Slack sends requests over HTTPS. **Connect Feedr** opens a short-lived link to the same service in a browser. Each [installation](technology-stack.md#ownership) has its own Slack app, database, keys, and Feedr sessions.

## Where does each action belong?

| In Slack                            | What the user can do                                          | What fuelr remembers                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [Home](user-stories.md#case-01)     | See all lunches, refresh, or change settings.                 | The current saved plan for the linked Feedr account.                                                                         |
| [Messages](user-stories.md#case-03) | Ask about Monday, add Water, or open a review from an update. | Which lunch the thread means. A clear draft edit takes effect immediately and offers **Undo**.                               |
| [A dialog](user-stories.md#case-02) | Try Greens, save the draft, and review the exact order.       | A preview stays private to the editor. **Save draft order** updates the plan. Only a separate confirmation can change Feedr. |

One Slack member can link to one Feedr account at a time. The [account](data-model.md#account) owns the lunches. A thread can switch from Monday to Tuesday, but a button issued for Monday always refers to Monday.

## What runs without the user?

The [office schedule](user-stories.md#case-08), a Home visit, and **Refresh plan** use the same checks and planner. The planner compares whole lunches, respects [choices the user made](domain-model.md#choices), and leaves placed orders alone. The service saves results before publishing Home.

A scheduled run can also produce [one private summary](user-stories.md#case-09). Slack handles notifications on each device. The service can retry a missed message without preparing lunch again. During a Slack outage, planning can continue. The user can still use Feedr directly. The next check reconciles any orders placed there.

## What makes an order safe to send?

Suppose the user reviews a £15 bowl on a laptop and adds £1 Water in Messages on a phone.

| Question                     | Authority          | Answer              |
| ---------------------------- | ------------------ | ------------------- |
| What did the user review?    | The fixed review   | Bowl, £15           |
| What does the user want now? | The saved proposal | Bowl and Water, £16 |
| What is already ordered?     | Feedr              | Nothing             |

Pressing **Place order** on the [£15 review](user-stories.md#case-38) opens the £16 review and sends nothing. When the user confirms £16, fuelr checks the account, the saved lunch, and the latest facts from Feedr, including credit. One database transaction lets only one confirmation proceed. If Feedr’s reply goes missing, the timer [checks the result](data-model.md#results) without repeating the purchase.

The same rule protects cancellations and profile changes. A message, a timer, and the [optional language service](user-stories.md#case-06) can never authorise a change on Feedr.

## Where to go next

| Question                                          | Document                                                  |
| ------------------------------------------------- | --------------------------------------------------------- |
| What should a user experience?                    | [User stories and examples](user-stories.md#review-index) |
| What belongs to an account, a lunch, or a review? | [Domain model](domain-model.md#account)                   |
| How does fuelr choose food or handle a conflict?  | [Application logic](application-logic.md#operations)      |
| What must survive a restart?                      | [Data model](data-model.md#tables)                        |
| How does each company run the service?            | [Technology stack](technology-stack.md#choices)           |
