# fuelr architecture

[Three user journeys](user-stories.md#review-stories) · [Implementation plan](implementation-plan.md)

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
        timer["Daily preparation<br/>and recovery"]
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

Slack sends requests over HTTPS. **Connect Feedr** opens a short-lived link to the same service in a browser. Each [installation](technology-stack.md#ownership) has its own Slack app, database, keys, and Feedr sessions.

### Why one service and one database?

The user can close Slack on Friday and still expect a lunch update on Monday. That needs a service that runs independently of the user’s devices. Running the timer inside that service lets a scheduled check and a Home visit use the same planner.

Two copies of the service can overlap during a deployment. Both need to agree on which confirmation can order lunch. PostgreSQL can make that decision and record the attempt together. It can also save a new draft and its pending notification together. Moving delivery to a separate queue would introduce a second place to keep in sync.

## Where does each action belong?

| In Slack                            | What the user can do                                          | What fuelr remembers                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [Home](user-stories.md#case-01)     | See all lunches, refresh, or change settings.                 | The current saved plan for the linked Feedr account.                                                                         |
| [Messages](user-stories.md#case-03) | Ask about Monday, add Water, or open a review from an update. | Which lunch the thread means. A clear draft edit takes effect immediately and offers **Undo**.                               |
| [A dialog](user-stories.md#case-02) | Try Greens, save the draft, and review the exact order.       | A preview stays private to the editor. **Save draft order** updates the plan. Only a separate confirmation can change Feedr. |

One Slack member can link to one Feedr account at a time. The [account](data-model.md#account) owns the lunches. A thread can switch from Monday to Tuesday, but a button issued for Monday always refers to Monday.

## What happens if a request fails?

The planner checks current menus, credit, orders, and restrictions. It respects [choices the user made](domain-model.md#choices) and leaves placed orders alone. The reason for the check determines who retries it.

| What failed                                                      | Who acts next?                                                                  | What survives a restart?                                 |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------- |
| [Monday’s lunch won’t load in Home](user-stories.md#case-11)     | The user can choose **Try again** or reopen Home. Tuesday still works.          | The saved lunch stays intact. No retry is scheduled.     |
| [Monday’s scheduled preparation](user-stories.md#case-08)        | The timer retries while preparation is enabled and the lunch is still relevant. | The account’s next run.                                  |
| [Slack didn’t confirm a private update](user-stories.md#case-09) | The timer checks for the original message before sending anything again.        | Which changes still need a message.                      |
| [Feedr didn’t confirm an order](user-stories.md#case-46)         | The timer checks what Feedr accepted. It never sends the order again.           | The confirmed terms, attempted steps, and known results. |

The service stores due work [with the account, update, or review](data-model.md#tables). It can finish preparing lunches during a Slack outage. If the user orders on Feedr directly, the next check picks that up.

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
